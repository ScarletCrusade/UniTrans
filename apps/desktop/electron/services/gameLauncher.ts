import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import AdmZip from 'adm-zip';
import { AppSettings, RuntimeStatusInfo, UnityBackend, CpuArch, UnityGameProfile } from '../../shared/types';
import { ProfileStore } from './profileStore';
import { detectEncryptedIl2CppMetadata } from './unityDetector';

interface ManifestRecord {
  installedAt: string;
  backend: UnityBackend;
  arch: CpuArch;
  installedBepInEx: boolean;
  bepinexBuild?: number;
  addedPaths: string[];
}

// Official BepInEx release download URLs
// Note: Unity 6.2+ (6000.2.x, IL2CPP Metadata v31) requires BepInEx 6 >= be.794 to avoid
// GenericMethod_GetMethod_Hook AccessViolationException during IL2CPPChainloader startup.
export const BEPINEX_IL2CPP_BUILD = 794;

const BEPINEX_MONO_URLS: Record<'x64' | 'x86', string> = {
  x64: 'https://github.com/BepInEx/BepInEx/releases/download/v5.4.23.2/BepInEx_win_x64_5.4.23.2.zip',
  x86: 'https://github.com/BepInEx/BepInEx/releases/download/v5.4.23.2/BepInEx_win_x86_5.4.23.2.zip',
};

const BEPINEX_IL2CPP_URLS: Record<'x64' | 'x86', string> = {
  x64: 'https://builds.bepinex.dev/projects/bepinex_be/794/BepInEx-Unity.IL2CPP-win-x64-6.0.0-be.794%2B54792c7.zip',
  x86: 'https://builds.bepinex.dev/projects/bepinex_be/794/BepInEx-Unity.IL2CPP-win-x86-6.0.0-be.794%2B54792c7.zip',
};

/**
 * Handles BepInEx 5 (Mono) & BepInEx 6 (IL2CPP) runtime cache, non-destructive plugin deployment,
 * unitrans_runtime.json generation, clean uninstall/unhook, and game launching.
 */
export class GameLauncherService {
  private readonly runtimesDir: string;
  private readonly repoRoot: string;
  private readonly packagedPluginsDir?: string;

  constructor(private readonly store: ProfileStore, repoRoot: string, packagedPluginsDir?: string) {
    this.repoRoot = path.resolve(repoRoot);
    this.packagedPluginsDir = packagedPluginsDir;
    this.runtimesDir = path.join(this.store.baseDataDir, 'runtimes');
    fs.mkdirSync(this.runtimesDir, { recursive: true });
  }

  public getRuntimeZipPath(backend: 'mono' | 'il2cpp', arch: 'x64' | 'x86'): string {
    if (backend === 'il2cpp') {
      return path.join(this.runtimesDir, `bepinex-il2cpp-be${BEPINEX_IL2CPP_BUILD}-${arch}.zip`);
    }
    return path.join(this.runtimesDir, `bepinex-${backend}-${arch}.zip`);
  }

  public getCompiledPluginDir(backend: 'mono' | 'il2cpp'): string {
    if (this.packagedPluginsDir) {
      const packaged = path.join(this.packagedPluginsDir, backend);
      if (fs.existsSync(packaged)) return packaged;
    }
    if (backend === 'mono') {
      return path.join(this.repoRoot, 'plugins', 'UniTrans.Mono', 'bin', 'Release', 'netstandard2.0');
    }
    return path.join(this.repoRoot, 'plugins', 'UniTrans.IL2CPP', 'bin', 'Release', 'net6.0');
  }

  public getRuntimeStatus(): RuntimeStatusInfo {
    const monoDll = path.join(this.getCompiledPluginDir('mono'), 'UniTrans.Mono.dll');
    const il2cppDll = path.join(this.getCompiledPluginDir('il2cpp'), 'UniTrans.IL2CPP.dll');
    return {
      monoX64Ready: fs.existsSync(this.getRuntimeZipPath('mono', 'x64')),
      monoX86Ready: fs.existsSync(this.getRuntimeZipPath('mono', 'x86')),
      il2cppX64Ready: fs.existsSync(this.getRuntimeZipPath('il2cpp', 'x64')),
      il2cppX86Ready: fs.existsSync(this.getRuntimeZipPath('il2cpp', 'x86')),
      monoPluginBuilt: fs.existsSync(monoDll),
      il2cppPluginBuilt: fs.existsSync(il2cppDll),
    };
  }

  public async downloadBepInExRuntime(
    backend: 'mono' | 'il2cpp',
    arch: 'x64' | 'x86',
    onProgress?: (msg: string) => void
  ): Promise<string> {
    const dest = this.getRuntimeZipPath(backend, arch);
    const url = backend === 'mono' ? BEPINEX_MONO_URLS[arch] : BEPINEX_IL2CPP_URLS[arch];
    onProgress?.(`Đang tải BepInEx (${backend.toUpperCase()} ${arch}) từ ${url}...`);

    const resp = await fetch(url, { redirect: 'follow' });
    if (!resp.ok) {
      throw new Error(`Không thể tải BepInEx runtime (${resp.status}). Bạn có thể tải thủ công và dùng nút "Nhập file ZIP BepInEx".`);
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    fs.writeFileSync(dest, buf);
    onProgress?.(`Đã lưu runtime cache: ${path.basename(dest)} (${(buf.length / 1024 / 1024).toFixed(1)} MB)`);
    return dest;
  }

  public importLocalRuntimeZip(backend: 'mono' | 'il2cpp', arch: 'x64' | 'x86', sourceZip: string): string {
    const dest = this.getRuntimeZipPath(backend, arch);
    fs.copyFileSync(sourceZip, dest);
    return dest;
  }

  /**
   * Non-destructively installs BepInEx (if not already present) + UniTrans plugin DLLs + runtime config
   * into the target game directory, recording a clean uninstall manifest.
   */
  public async prepareAndDeploy(
    game: UnityGameProfile,
    onProgress?: (msg: string) => void
  ): Promise<{ deployedDll: string }> {
    const backend: 'mono' | 'il2cpp' = game.backend === 'il2cpp' ? 'il2cpp' : 'mono';
    const arch: 'x64' | 'x86' = game.arch === 'x86' ? 'x86' : 'x64';
    const gameDir = game.gameDir;

    // Pre-flight safety check: encrypted IL2CPP global-metadata.dat breaks BepInEx 6 Cpp2IL
    // and can trigger built-in AntiTamperChecker exits if winhttp.dll / BepInEx is injected.
    if (backend === 'il2cpp' && detectEncryptedIl2CppMetadata(game.dataDir)) {
      throw new Error(
        `Game "${game.name}" mã hóa file global-metadata.dat (Anti-Mod / Anti-Tamper). BepInEx 6 IL2CPP không thể hook game này và có thể làm game tự thoát. Hãy bấm "Gỡ Hook" nếu trước đó đã cài BepInEx.`
      );
    }

    const manifestPath = path.join(gameDir, 'unitrans_manifest.json');

    const addedPaths: string[] = [];
    let installedBepInEx = false;
    let existingManifest: ManifestRecord | null = null;
    if (fs.existsSync(manifestPath)) {
      try {
        existingManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as ManifestRecord;
      } catch {
        existingManifest = null;
      }
    }

    const bepInExDir = path.join(gameDir, 'BepInEx');
    const needsIl2CppUpgrade =
      backend === 'il2cpp' &&
      fs.existsSync(bepInExDir) &&
      existingManifest?.installedBepInEx === true &&
      (existingManifest.bepinexBuild ?? 0) < BEPINEX_IL2CPP_BUILD;

    if (!fs.existsSync(bepInExDir) || needsIl2CppUpgrade) {
      let zipPath = this.getRuntimeZipPath(backend, arch);
      if (!fs.existsSync(zipPath)) {
        zipPath = await this.downloadBepInExRuntime(backend, arch, onProgress);
      }

      if (needsIl2CppUpgrade) {
        onProgress?.(
          `Đang tự động nâng cấp BepInEx IL2CPP lên build ${BEPINEX_IL2CPP_BUILD} (hỗ trợ Unity 6.0–6.2+)...`
        );
        // Remove stale core/interop/dotnet from older BepInEx build while preserving plugins & user configs
        for (const stale of [
          path.join(bepInExDir, 'core'),
          path.join(bepInExDir, 'interop'),
          path.join(bepInExDir, 'unity-libs'),
          path.join(gameDir, 'dotnet'),
        ]) {
          if (fs.existsSync(stale)) {
            fs.rmSync(stale, { recursive: true, force: true });
          }
        }
      } else {
        onProgress?.(`Đang giải nén BepInEx ${backend.toUpperCase()} (${arch}) vào thư mục game...`);
      }

      const zip = new AdmZip(zipPath);
      for (const entry of zip.getEntries()) {
        const outPath = path.join(gameDir, entry.entryName);
        if (!fs.existsSync(outPath)) {
          addedPaths.push(entry.entryName);
        }
      }
      zip.extractAllTo(gameDir, true);
      installedBepInEx = true;
    } else {
      onProgress?.('Phát hiện BepInEx có sẵn trong game — giữ nguyên mods cũ và chỉ chèn UniTrans Plugin.');
    }

    // Copy compiled UniTrans plugin DLLs
    const srcPluginDir = this.getCompiledPluginDir(backend);
    const pluginDllName = backend === 'mono' ? 'UniTrans.Mono.dll' : 'UniTrans.IL2CPP.dll';
    const srcMainDll = path.join(srcPluginDir, pluginDllName);
    const srcCoreDll = path.join(srcPluginDir, 'UniTrans.Core.dll');

    if (!fs.existsSync(srcMainDll) || !fs.existsSync(srcCoreDll)) {
      throw new Error(
        `Chưa tìm thấy ${pluginDllName} đã biên dịch tại ${srcPluginDir}. Hãy chạy lệnh "npm run build:plugins" trước.`
      );
    }

    const targetPluginDir = path.join(bepInExDir, 'plugins', 'UniTrans');
    fs.mkdirSync(targetPluginDir, { recursive: true });

    fs.copyFileSync(srcMainDll, path.join(targetPluginDir, pluginDllName));
    fs.copyFileSync(srcCoreDll, path.join(targetPluginDir, 'UniTrans.Core.dll'));

    // Write live runtime config linking Unity game -> Desktop App IPC port & offline cache
    const settings = this.store.getSettings();
    const activeSource = settings.sourceLang || game.runtimeConfig.sourceLang || 'ja';
    const activeTarget = settings.targetLang || game.runtimeConfig.targetLang || 'vi';
    const runtimeCfg = {
      gameId: game.id,
      ipcHost: '127.0.0.1',
      ipcPort: settings.ipcPort || 39555,
      sourceLang: activeSource,
      targetLang: activeTarget,
      translateNonJapanese: activeSource !== 'ja' || game.runtimeConfig.translateNonJapanese,
      translationEnabled: game.runtimeConfig.translationEnabled,
      autoResizeUi: game.runtimeConfig.autoResizeUi,
      forceFontOverride: game.runtimeConfig.forceFontOverride,
      unmosaicEnabled: Boolean(game.runtimeConfig.unmosaicEnabled),
      fontOverrideName: game.runtimeConfig.fontOverrideName || 'Segoe UI',
      fontScale: game.runtimeConfig.fontScale || 1.0,
      localCachePath: this.store.getFlatCachePath(game.id, activeTarget),
      overlayVisible: false,
    };
    fs.writeFileSync(
      path.join(targetPluginDir, 'unitrans_runtime.json'),
      JSON.stringify(runtimeCfg, null, 2),
      'utf-8'
    );

    if (!existingManifest || needsIl2CppUpgrade) {
      const manifest: ManifestRecord = {
        installedAt: new Date().toISOString(),
        backend,
        arch,
        installedBepInEx: existingManifest ? existingManifest.installedBepInEx : installedBepInEx,
        bepinexBuild: backend === 'il2cpp' ? BEPINEX_IL2CPP_BUILD : undefined,
        addedPaths: existingManifest ? Array.from(new Set([...(existingManifest.addedPaths || []), ...addedPaths])) : addedPaths,
      };
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8');
    }

    onProgress?.(`Đã triển khai ${pluginDllName} thành công!`);
    return { deployedDll: path.join(targetPluginDir, pluginDllName) };
  }

  public markGameLaunched(gameId: string): void {
    const games = this.store.getGames();
    const match = games.find((g) => g.id === gameId);
    if (match) {
      match.lastPlayed = new Date().toISOString();
      match.hasUniTransPlugin = true;
      this.store.saveGames(games);
    }
  }

  public syncUnmosaicFlagOnDisk(game: UnityGameProfile, enabled: boolean): boolean {
    const cfgPath = path.join(game.gameDir, 'BepInEx', 'plugins', 'UniTrans', 'unitrans_runtime.json');
    if (!fs.existsSync(cfgPath)) return false;
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      cfg.unmosaicEnabled = enabled;
      fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf-8');
      return true;
    } catch {
      return false;
    }
  }

  public syncLanguageConfigOnDisk(game: UnityGameProfile, sourceLang: string, targetLang: string): boolean {
    const cfgPath = path.join(game.gameDir, 'BepInEx', 'plugins', 'UniTrans', 'unitrans_runtime.json');
    if (!fs.existsSync(cfgPath)) return false;
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      cfg.sourceLang = sourceLang;
      cfg.targetLang = targetLang;
      cfg.translateNonJapanese = sourceLang !== 'ja';
      cfg.localCachePath = this.store.getFlatCachePath(game.id, targetLang);
      fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf-8');
      return true;
    } catch {
      return false;
    }
  }

  public syncRuntimeConfigOnDisk(game: UnityGameProfile, settings: AppSettings): boolean {
    const cfgPath = path.join(game.gameDir, 'BepInEx', 'plugins', 'UniTrans', 'unitrans_runtime.json');
    if (!fs.existsSync(cfgPath)) return false;
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      const activeSource = settings.sourceLang || game.runtimeConfig.sourceLang || 'ja';
      const activeTarget = settings.targetLang || game.runtimeConfig.targetLang || 'vi';
      cfg.sourceLang = activeSource;
      cfg.targetLang = activeTarget;
      cfg.translateNonJapanese = activeSource !== 'ja' || game.runtimeConfig.translateNonJapanese;
      cfg.translationEnabled = game.runtimeConfig.translationEnabled;
      cfg.autoResizeUi = game.runtimeConfig.autoResizeUi;
      cfg.forceFontOverride = game.runtimeConfig.forceFontOverride;
      cfg.unmosaicEnabled = Boolean(game.runtimeConfig.unmosaicEnabled);
      cfg.fontOverrideName = game.runtimeConfig.fontOverrideName || 'Segoe UI';
      cfg.fontScale = game.runtimeConfig.fontScale || 1.0;
      cfg.localCachePath = this.store.getFlatCachePath(game.id, activeTarget);
      fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf-8');
      return true;
    } catch {
      return false;
    }
  }

  public diagnoseBepInExLaunchFailure(gameDir: string): string | null {
    const outLog = path.join(gameDir, 'BepInEx', 'LogOutput.log');
    const errLog = path.join(gameDir, 'BepInEx', 'ErrorLog.log');
    let text = '';
    try {
      if (fs.existsSync(outLog)) text += fs.readFileSync(outLog, 'utf-8');
      if (fs.existsSync(errLog)) text += '\n' + fs.readFileSync(errLog, 'utf-8');
    } catch {
      return null;
    }
    if (!text) return null;

    if (/Invalid or corrupt metadata|magic number check failed/i.test(text)) {
      return 'BepInEx 6 báo lỗi giải mã global-metadata.dat (game mã hóa metadata / Anti-Mod). Hãy bấm "Gỡ Hook" để trả game về nguyên gốc.';
    }
    if (/AccessViolationException|GenericMethod_GetMethod_Hook/i.test(text)) {
      return 'BepInEx IL2CPP gặp lỗi tương thích Unity runtime (AccessViolation). Hãy kiểm tra phiên bản BepInEx trong thư mục game.';
    }
    if (/Unable to execute IL2CPP chainloader|Could not load file or assembly 'UnityEngine\.CoreModule'/i.test(text)) {
      return 'BepInEx IL2CPP không thể khởi chạy Chainloader (thiếu interop assemblies).';
    }
    const fatalMatch = text.match(/\[Fatal\s*:[^\]]+\]\s*(.+)/i);
    if (fatalMatch) {
      return `BepInEx Fatal: ${fatalMatch[1].trim()}`;
    }
    return null;
  }

  public launchGame(
    game: UnityGameProfile,
    onEarlyExit?: (code: number | null) => void
  ): { pid: number; launchMode: 'direct' } {
    if (!fs.existsSync(game.exePath)) {
      throw new Error(`Không tìm thấy file game: ${game.exePath}`);
    }
    const launchedAt = Date.now();
    const child = spawn(game.exePath, [], {
      cwd: game.gameDir,
      detached: true,
      stdio: 'ignore',
    });
    if (onEarlyExit) {
      child.once('exit', (code) => {
        if (Date.now() - launchedAt <= 35000) {
          onEarlyExit(code);
        }
      });
    }
    child.unref();

    this.markGameLaunched(game.id);
    return { pid: child.pid || 0, launchMode: 'direct' };
  }

  /**
   * Cleanly removes ONLY files installed by UniTrans Studio so the game folder returns to pristine state.
   */
  public cleanUnhook(game: UnityGameProfile): { removedCount: number } {
    const gameDir = game.gameDir;
    const manifestPath = path.join(gameDir, 'unitrans_manifest.json');
    let removedCount = 0;

    // Always remove UniTrans plugin subfolder
    const uniTransPluginDir = path.join(gameDir, 'BepInEx', 'plugins', 'UniTrans');
    if (fs.existsSync(uniTransPluginDir)) {
      fs.rmSync(uniTransPluginDir, { recursive: true, force: true });
      removedCount++;
    }

    if (fs.existsSync(manifestPath)) {
      try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as ManifestRecord;
        if (manifest.installedBepInEx) {
          // Remove Doorstop & BepInEx files that UniTrans added (preserve game's own changelog.txt unless we added it!)
          const addedSet = new Set((manifest.addedPaths || []).map((p) => p.replace(/\\/g, '/').toLowerCase()));
          const topCleanup = [
            'winhttp.dll',
            'doorstop_config.ini',
            '.doorstop_version',
            'BepInEx',
            'dotnet',
          ];
          if (addedSet.has('changelog.txt')) {
            topCleanup.push('changelog.txt');
          }
          for (const item of topCleanup) {
            const full = path.join(gameDir, item);
            if (fs.existsSync(full)) {
              fs.rmSync(full, { recursive: true, force: true });
              removedCount++;
            }
          }
        }
      } catch {
        // ignore
      }
      fs.rmSync(manifestPath, { force: true });
    }

    const games = this.store.getGames();
    const match = games.find((g) => g.id === game.id);
    if (match) {
      match.hasUniTransPlugin = false;
      match.hasExistingBepInEx = fs.existsSync(path.join(gameDir, 'BepInEx'));
      this.store.saveGames(games);
    }

    return { removedCount };
  }
}
