import { app, BrowserWindow, dialog, globalShortcut, ipcMain, screen, shell } from 'electron';
import path from 'path';
import fs from 'fs';
import {
  AppSettings,
  GlossaryRule,
  OcrConfig,
  TranslationEntry,
  TranslationProviderId,
  UnityGameProfile,
} from '../shared/types';
import { detectEncryptedIl2CppMetadata, detectUnityGame } from './services/unityDetector';
import { ProfileStore } from './services/profileStore';
import {
  exportMToolManualTransJson,
  importExternalTranslations,
  TranslationHub,
} from './services/translationHub';
import { BridgeServer } from './services/bridgeServer';
import { GameLauncherService } from './services/gameLauncher';
import { SaveInspectorService, scanGameAssetsForEs3Passwords } from './services/saveInspector';
import { maskRichText, unmaskRichText } from './services/richTextMasker';
import { detectSteamMetaForExe, scanSteamUnityGames } from './services/steamScanner';
import { resolveGamePatchBrowseDir, UncensorPatchManager } from './services/uncensorPatchManager';
import { ScreenOcrService } from './services/screenOcrService';
import { OcrOverlayManager } from './services/ocrOverlayManager';
import {
  collectLegacyDataDirs,
  migrateLegacyDataDirs,
  resolvePersistentDataDir,
  scanHookedGamesInDir,
} from './services/dataStorage';

const APP_AUTHOR = 'ScarletCrusade';
const APP_REPO_URL = 'https://github.com/ScarletCrusade/UniTrans';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');

const PORTABLE_BASE_DIR = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(app.getPath('exe'));
const RESOLVED_STORAGE = resolvePersistentDataDir({
  appDataDir: app.getPath('appData'),
  isPackaged: app.isPackaged,
  portableBaseDir: PORTABLE_BASE_DIR,
  repoRoot: REPO_ROOT,
});
const DATA_DIR = RESOLVED_STORAGE.dataDir;
const DATA_STORAGE_MODE = RESOLVED_STORAGE.mode;

// Non-destructively migrate any legacy UniTransData (< v1.8.0) into persistent AppData storage
const LEGACY_DATA_DIRS = collectLegacyDataDirs(DATA_DIR, {
  appDataDir: app.getPath('appData'),
  portableBaseDir: PORTABLE_BASE_DIR,
  exeDir: path.dirname(app.getPath('exe')),
  repoRoot: REPO_ROOT,
});
const STARTUP_MIGRATION = migrateLegacyDataDirs(DATA_DIR, LEGACY_DATA_DIRS);
const PACKAGED_PLUGINS_DIR = app.isPackaged ? path.join(process.resourcesPath, 'plugins') : undefined;

const store = new ProfileStore(DATA_DIR);
const translationHub = new TranslationHub();
const bridge = new BridgeServer(store, translationHub);
const launcher = new GameLauncherService(store, REPO_ROOT, PACKAGED_PLUGINS_DIR);
const saveInspector = new SaveInspectorService(store);
const uncensorPatches = new UncensorPatchManager(store);
const screenOcr = new ScreenOcrService(store, translationHub);
const ocrOverlay = new OcrOverlayManager();

let mainWindow: BrowserWindow | null = null;

function broadcast(channel: string, payload: any): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function createWindow(): void {
  const iconCandidate = app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(REPO_ROOT, 'apps', 'desktop', 'build', 'icon.png');

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1080,
    minHeight: 700,
    backgroundColor: '#0a0b10',
    icon: fs.existsSync(iconCandidate) ? iconCandidate : undefined,
    title: 'UniTrans Studio — Unity Translator & Managed Stat Editor',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);

  const isDev = process.argv.includes('--dev');
  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', '..', 'dist', 'index.html'));
  }

  mainWindow.webContents.once('did-finish-load', () => {
    if (
      STARTUP_MIGRATION.migratedGames > 0 ||
      STARTUP_MIGRATION.migratedProfiles > 0 ||
      STARTUP_MIGRATION.migratedRuntimes > 0 ||
      STARTUP_MIGRATION.migratedSettings
    ) {
      broadcast('app:log', {
        time: new Date().toISOString(),
        message: `[Storage] Auto-migrated legacy data into ${DATA_DIR} (${STARTUP_MIGRATION.migratedGames} game(s), ${STARTUP_MIGRATION.migratedProfiles} profile(s), ${STARTUP_MIGRATION.migratedRuntimes} runtime(s)).`,
      });
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Forward live Bridge events to renderer UI
bridge.on('game-connected', (status) => broadcast('bridge:game-connected', status));
bridge.on('game-disconnected', (gameId) => broadcast('bridge:game-disconnected', { gameId }));
bridge.on('heartbeat', (status) => broadcast('bridge:heartbeat', status));
bridge.on('text-captured', (ev) => broadcast('bridge:text-captured', ev));
bridge.on('es3-key-discovered', (ev) => broadcast('bridge:es3-key-discovered', ev));
bridge.on('log', (line) => broadcast('app:log', { time: new Date().toISOString(), message: line }));

// Forward live Screen OCR events to main window & transparent subtitle overlay
screenOcr.on('ocr-detected', (ev: { original: string; ocrLang: string; ocrMs: number }) => {
  ocrOverlay.setTranslatingPreview(ev.original, ev.ocrLang, ev.ocrMs);
});
screenOcr.on('result', (entry) => {
  ocrOverlay.updateSubtitleContent(entry);
  broadcast('ocr:result', entry);
});
screenOcr.on('status-changed', () => {
  broadcast('ocr:status', screenOcr.getStatus(ocrOverlay.isOverlayVisible()));
});
screenOcr.on('error', (errMsg: string) => {
  broadcast('app:log', { time: new Date().toISOString(), message: `[Screen OCR] ${errMsg}` });
});

function showOcrOverlayWithPersistence(): void {
  const cfg = screenOcr.getConfig();
  ocrOverlay.showSubtitleOverlay(cfg, (bounds) => {
    screenOcr.saveConfig({ overlayBounds: bounds });
  });
  broadcast('ocr:status', screenOcr.getStatus(true));
}

async function runOcrRegionSelection(): Promise<any> {
  const wasAuto = screenOcr.getStatus(ocrOverlay.isOverlayVisible()).autoRunning;
  if (wasAuto) screenOcr.stopAutoScan();
  const region = await ocrOverlay.selectScreenRegion();
  if (!region) {
    if (wasAuto) screenOcr.startAutoScan();
    return { canceled: true, config: screenOcr.getConfig(), status: screenOcr.getStatus(ocrOverlay.isOverlayVisible()) };
  }
  const nextCfg = screenOcr.saveConfig({ region });
  showOcrOverlayWithPersistence();
  ocrOverlay.setSubtitleMessage('Đang nhận diện & dịch vùng vừa chọn...');
  screenOcr.captureAndTranslateOnce(true).catch(() => {});
  if (wasAuto) screenOcr.startAutoScan();
  return { canceled: false, region, config: nextCfg, status: screenOcr.getStatus(ocrOverlay.isOverlayVisible()) };
}

function registerOcrGlobalShortcuts(): void {
  try {
    globalShortcut.register('Alt+Shift+O', () => {
      if (!ocrOverlay.isOverlayVisible()) showOcrOverlayWithPersistence();
      screenOcr.captureAndTranslateOnce(true).catch(() => {});
    });
    globalShortcut.register('Alt+Shift+A', () => {
      const st = screenOcr.getStatus(ocrOverlay.isOverlayVisible());
      if (st.autoRunning) {
        screenOcr.stopAutoScan();
      } else {
        if (!ocrOverlay.isOverlayVisible()) showOcrOverlayWithPersistence();
        try {
          screenOcr.startAutoScan();
        } catch (err: any) {
          broadcast('app:log', { time: new Date().toISOString(), message: `[Screen OCR] ${err?.message || err}` });
        }
      }
    });
    globalShortcut.register('Alt+Shift+S', () => {
      runOcrRegionSelection().catch(() => {});
    });
    globalShortcut.register('Alt+Shift+H', () => {
      if (ocrOverlay.isOverlayVisible()) {
        ocrOverlay.hideSubtitleOverlay();
      } else {
        showOcrOverlayWithPersistence();
      }
      broadcast('ocr:status', screenOcr.getStatus(ocrOverlay.isOverlayVisible()));
    });
    globalShortcut.register('Alt+Shift+L', () => {
      const cfg = screenOcr.getConfig();
      const next = screenOcr.saveConfig({ clickThrough: !cfg.clickThrough });
      ocrOverlay.applyOverlayStyle(next);
      broadcast('ocr:status', screenOcr.getStatus(ocrOverlay.isOverlayVisible()));
    });
  } catch {
    // ignore shortcut conflict if another app holds the hotkey
  }
}

function registerIpcHandlers(): void {
  // === App Metadata & Safe External Links ===
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    author: APP_AUTHOR,
    repoUrl: APP_REPO_URL,
    dataDir: DATA_DIR,
    storageMode: DATA_STORAGE_MODE,
  }));

  ipcMain.handle('app:open-data-dir', () => {
    if (DATA_DIR && fs.existsSync(DATA_DIR)) {
      shell.openPath(DATA_DIR);
      return true;
    }
    return false;
  });

  ipcMain.handle('app:open-external', async (_ev, url: string) => {
    if (typeof url !== 'string') return false;
    const trimmed = url.trim();
    if (
      !/^https:\/\//i.test(trimmed) &&
      !/^steam:\/\//i.test(trimmed) &&
      trimmed.toLowerCase() !== 'ms-settings:regionlanguage'
    ) {
      throw new Error('Blocked unsupported external URL scheme.');
    }
    await shell.openExternal(trimmed);
    return true;
  });

  // === Library & Detection ===
  ipcMain.handle('games:list', () => {
    const games = store.getGames();
    let dirty = false;
    for (const g of games) {
      if (!g.gameDir || !fs.existsSync(g.gameDir)) continue;
      const hasPlugin =
        fs.existsSync(path.join(g.gameDir, 'BepInEx', 'plugins', 'UniTrans', 'UniTrans.Mono.dll')) ||
        fs.existsSync(path.join(g.gameDir, 'BepInEx', 'plugins', 'UniTrans', 'UniTrans.IL2CPP.dll')) ||
        fs.existsSync(path.join(g.gameDir, 'unitrans_manifest.json'));
      const hasBep = fs.existsSync(path.join(g.gameDir, 'BepInEx'));
      const hasEncMeta = g.backend === 'il2cpp' && Boolean(g.dataDir) ? detectEncryptedIl2CppMetadata(g.dataDir) : false;
      if (g.hasUniTransPlugin !== hasPlugin || g.hasExistingBepInEx !== hasBep || Boolean(g.hasEncryptedMetadata) !== hasEncMeta) {
        g.hasUniTransPlugin = hasPlugin;
        g.hasExistingBepInEx = hasBep;
        g.hasEncryptedMetadata = hasEncMeta;
        dirty = true;
      }
    }
    if (dirty) store.saveGames(games);
    return games;
  });

  ipcMain.handle('games:scan-hooked', async (_ev, explicitDir?: string) => {
    let rootDir = explicitDir?.trim() || '';
    if (!rootDir) {
      const existing = store.getGames();
      const defaultPath =
        existing.length > 0 && fs.existsSync(path.dirname(existing[0].gameDir))
          ? path.dirname(existing[0].gameDir)
          : app.getPath('home');
      const opts: Electron.OpenDialogOptions = {
        title: 'Chọn thư mục chứa game Unity đã từng Hook',
        defaultPath,
        properties: ['openDirectory'],
      };
      const res = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts);
      if (res.canceled || res.filePaths.length === 0) {
        return {
          canceled: true,
          rootDir: '',
          foundCount: 0,
          addedCount: 0,
          alreadyCount: 0,
          addedNames: [],
          games: store.getGames(),
        };
      }
      rootDir = res.filePaths[0];
    }

    const existingSet = new Set(store.getGames().map((g) => g.exePath.toLowerCase()));
    const found = scanHookedGamesInDir(rootDir, existingSet);
    const settings = store.getSettings();
    const addedNames: string[] = [];
    let alreadyCount = 0;

    for (const cand of found) {
      if (cand.alreadyAdded) {
        alreadyCount++;
        continue;
      }
      const det = cand.detection;
      const rec = cand.recoveredRuntimeConfig;
      const profile: UnityGameProfile = {
        id: store.generateGameId(det.exePath),
        name: cand.name,
        exePath: det.exePath,
        gameDir: det.gameDir,
        dataDir: det.dataDir,
        backend: det.backend,
        arch: det.arch,
        unityVersion: det.unityVersion,
        companyName: det.companyName,
        productName: det.productName,
        persistentDataPath: det.estimatedSaveDir,
        hasExistingBepInEx: true,
        hasUniTransPlugin: true,
        hasXUnityConflict: det.hasXUnityConflict,
        hasEncryptedMetadata: det.hasEncryptedMetadata,
        steamAppId: cand.steamAppId,
        addedAt: new Date().toISOString(),
        runtimeConfig: {
          sourceLang: rec?.sourceLang || settings.sourceLang || 'ja',
          targetLang: rec?.targetLang || settings.targetLang || 'vi',
          translateNonJapanese: rec?.translateNonJapanese ?? false,
          translationEnabled: rec?.translationEnabled ?? true,
          autoResizeUi: rec?.autoResizeUi ?? true,
          forceFontOverride: rec?.forceFontOverride ?? false,
          unmosaicEnabled: rec?.unmosaicEnabled ?? false,
          fontOverrideName: rec?.fontOverrideName || 'Segoe UI',
          fontScale: rec?.fontScale || 1.0,
        },
      };
      store.upsertGame(profile);
      addedNames.push(profile.name);
    }

    if (addedNames.length > 0) {
      broadcast('app:log', {
        time: new Date().toISOString(),
        message: `[Recover] Found ${found.length} hooked Unity game(s) in "${rootDir}", restored ${addedNames.length}: ${addedNames.join(', ')}.`,
      });
    }

    return {
      canceled: false,
      rootDir,
      foundCount: found.length,
      addedCount: addedNames.length,
      alreadyCount,
      addedNames,
      games: store.getGames(),
    };
  });

  ipcMain.handle('games:scan-steam', async (_ev, extraDirs?: string[]) => {
    const existing = new Set(store.getGames().map((g) => g.exePath.toLowerCase()));
    return scanSteamUnityGames(existing, Array.isArray(extraDirs) ? extraDirs : []);
  });

  ipcMain.handle('games:pick-steam-dir', async () => {
    const opts: Electron.OpenDialogOptions = {
      title: 'Chọn thư mục Steam hoặc SteamLibrary (có chứa thư mục steamapps)',
      defaultPath: app.getPath('home'),
      properties: ['openDirectory'],
    };
    const res = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('games:pick-exe', async () => {
    const existing = store.getGames();
    const defaultPath =
      existing.length > 0 && fs.existsSync(path.dirname(existing[0].gameDir))
        ? path.dirname(existing[0].gameDir)
        : app.getPath('downloads');
    const opts: Electron.OpenDialogOptions = {
      title: 'Chọn file .exe của game Unity',
      defaultPath,
      filters: [{ name: 'Unity Game Executable', extensions: ['exe'] }],
      properties: ['openFile'],
    };
    const res = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('games:detect', (_ev, exePath: string) => {
    return detectUnityGame(exePath);
  });

  ipcMain.handle('games:add', (_ev, exePath: string, steamMeta?: { appId?: string; name?: string }) => {
    const det = detectUnityGame(exePath);
    if (!det.isUnity) {
      throw new Error(det.notes[0] || 'File đã chọn không phải game Unity hợp lệ.');
    }
    const autoSteam = steamMeta?.appId ? null : detectSteamMetaForExe(det.exePath);
    const resolvedSteamAppId = steamMeta?.appId || autoSteam?.appId || undefined;
    const resolvedName = steamMeta?.name?.trim() || autoSteam?.name?.trim() || det.gameName;

    const settings = store.getSettings();
    const profile: UnityGameProfile = {
      id: store.generateGameId(det.exePath),
      name: resolvedName,
      exePath: det.exePath,
      gameDir: det.gameDir,
      dataDir: det.dataDir,
      backend: det.backend,
      arch: det.arch,
      unityVersion: det.unityVersion,
      companyName: det.companyName,
      productName: det.productName,
      persistentDataPath: det.estimatedSaveDir,
      hasExistingBepInEx: det.hasExistingBepInEx,
      hasUniTransPlugin: det.hasUniTransPlugin,
      hasXUnityConflict: det.hasXUnityConflict,
      hasEncryptedMetadata: det.hasEncryptedMetadata,
      steamAppId: resolvedSteamAppId,
      addedAt: new Date().toISOString(),
      runtimeConfig: {
        sourceLang: settings.sourceLang || 'ja',
        targetLang: settings.targetLang || 'vi',
        translateNonJapanese: false,
        translationEnabled: true,
        autoResizeUi: true,
        forceFontOverride: false,
        unmosaicEnabled: false,
        fontOverrideName: 'Segoe UI',
        fontScale: 1.0,
      },
    };
    const games = store.upsertGame(profile);
    return { profile, detection: det, games };
  });

  ipcMain.handle('games:update', (_ev, profile: UnityGameProfile) => {
    const settings = store.getSettings();
    const activeSource = settings.sourceLang || profile.runtimeConfig.sourceLang || 'ja';
    const activeTarget = settings.targetLang || profile.runtimeConfig.targetLang || 'vi';
    const syncedProfile: UnityGameProfile = {
      ...profile,
      runtimeConfig: {
        ...profile.runtimeConfig,
        sourceLang: activeSource,
        targetLang: activeTarget,
        translateNonJapanese: activeSource !== 'ja' || profile.runtimeConfig.translateNonJapanese,
      },
    };
    const games = store.upsertGame(syncedProfile);
    launcher.syncRuntimeConfigOnDisk(syncedProfile, settings);
    // Push live runtime config update if game is currently running (never push stale targetLang!)
    bridge.sendOneWay(syncedProfile.id, {
      type: 'set_config',
      translationEnabled: syncedProfile.runtimeConfig.translationEnabled,
      autoResizeUi: syncedProfile.runtimeConfig.autoResizeUi,
      forceFontOverride: syncedProfile.runtimeConfig.forceFontOverride,
      unmosaicEnabled: Boolean(syncedProfile.runtimeConfig.unmosaicEnabled),
      fontOverrideName: syncedProfile.runtimeConfig.fontOverrideName,
      fontScale: syncedProfile.runtimeConfig.fontScale,
    });
    return games;
  });

  ipcMain.handle('games:install-unmosaic', async (_ev, gameId: string) => {
    const games = store.getGames();
    const game = games.find((g) => g.id === gameId);
    if (!game) throw new Error('Không tìm thấy game trong thư viện.');
    game.runtimeConfig.unmosaicEnabled = true;
    await launcher.prepareAndDeploy(game, (msg) =>
      broadcast('app:log', { time: new Date().toISOString(), message: msg })
    );
    game.hasUniTransPlugin = true;
    game.hasExistingBepInEx = true;
    store.saveGames(games);

    // If game is running live, activate & sweep immediately!
    let sweepResult: any = null;
    if (bridge.getSession(gameId)?.connected) {
      bridge.sendOneWay(gameId, { type: 'set_config', unmosaicEnabled: true });
      try {
        sweepResult = await bridge.sendRpc(gameId, { type: 'unmosaic_sweep' }, 10000);
      } catch {
        // ignore if sweep timed out
      }
    }
    return { ok: true, games: store.getGames(), sweepResult };
  });

  ipcMain.handle('games:restore-unmosaic', (_ev, gameId: string) => {
    const games = store.getGames();
    const game = games.find((g) => g.id === gameId);
    if (!game) throw new Error('Không tìm thấy game trong thư viện.');
    game.runtimeConfig.unmosaicEnabled = false;
    store.saveGames(games);
    launcher.syncUnmosaicFlagOnDisk(game, false);
    if (bridge.getSession(gameId)?.connected) {
      bridge.sendOneWay(gameId, { type: 'set_config', unmosaicEnabled: false });
    }
    return { ok: true, games: store.getGames() };
  });

  // === External Community Uncensor Patch Manager (with Auto-Backup & 1-Click Restore) ===
  ipcMain.handle('uncensor:list-patches', (_ev, gameId?: string) => {
    if (gameId) return uncensorPatches.listPatches(gameId);
    const map: Record<string, ReturnType<UncensorPatchManager['listPatches']>> = {};
    for (const g of store.getGames()) {
      const list = uncensorPatches.listPatches(g.id);
      if (list.length > 0) map[g.id] = list;
    }
    return map;
  });

  ipcMain.handle('uncensor:pick-patch-file', async (_ev, gameId?: string) => {
    const game = gameId ? store.getGames().find((g) => g.id === gameId) : undefined;
    const defaultPath = resolveGamePatchBrowseDir(game?.gameDir, app.getPath('downloads'));

    const opts: Electron.OpenDialogOptions = {
      title: 'Chọn file Patch Uncensor (.zip, .dll, .assets, .bundle...)',
      defaultPath,
      filters: [
        { name: 'Uncensor Patch Archives & Files', extensions: ['zip', 'dll', 'assets', 'bundle', 'unity3d', 'resource'] },
        { name: 'All Files', extensions: ['*'] },
      ],
      properties: ['openFile'],
    };
    const res = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('uncensor:pick-patch-folder', async (_ev, gameId?: string) => {
    const game = gameId ? store.getGames().find((g) => g.id === gameId) : undefined;
    const defaultPath = resolveGamePatchBrowseDir(game?.gameDir, app.getPath('downloads'));

    const opts: Electron.OpenDialogOptions = {
      title: 'Chọn thư mục chứa Patch Uncensor',
      defaultPath,
      properties: ['openDirectory'],
    };
    const res = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('uncensor:install-patch', (_ev, gameId: string, sourcePath: string) => {
    const game = store.getGames().find((g) => g.id === gameId);
    if (!game) throw new Error('Không tìm thấy game trong thư viện.');
    const summary = uncensorPatches.installFromSource(game, sourcePath);
    broadcast('app:log', {
      time: new Date().toISOString(),
      message: `[UncensorPatch] Installed "${summary.patchName}" (${summary.totalFiles} files: ${summary.overwrittenCount} backed up & overwritten, ${summary.addedCount} added).`,
    });
    return { summary, patches: uncensorPatches.listPatches(gameId) };
  });

  ipcMain.handle('uncensor:restore-patches', (_ev, gameId: string) => {
    const game = store.getGames().find((g) => g.id === gameId);
    if (!game) throw new Error('Không tìm thấy game trong thư viện.');
    const result = uncensorPatches.restoreAllPatches(game);
    broadcast('app:log', {
      time: new Date().toISOString(),
      message: `[UncensorPatch] Restored "${game.name}" to original state (${result.restoredFiles} original files restored, ${result.removedFiles} patch files removed).`,
    });
    return { ...result, patches: uncensorPatches.listPatches(gameId) };
  });

  ipcMain.handle('games:remove', (_ev, gameId: string) => store.removeGame(gameId));

  ipcMain.handle('games:open-folder', (_ev, dirPath: string) => {
    if (dirPath && fs.existsSync(dirPath)) {
      shell.openPath(dirPath);
    }
  });

  // === Runtime & Launch ===
  ipcMain.handle('runtime:status', () => launcher.getRuntimeStatus());

  ipcMain.handle('runtime:download', async (_ev, backend: 'mono' | 'il2cpp', arch: 'x64' | 'x86') => {
    await launcher.downloadBepInExRuntime(backend, arch, (msg) =>
      broadcast('app:log', { time: new Date().toISOString(), message: msg })
    );
    return launcher.getRuntimeStatus();
  });

  ipcMain.handle('runtime:import-zip', async (_ev, backend: 'mono' | 'il2cpp', arch: 'x64' | 'x86') => {
    const res = await dialog.showOpenDialog({
      title: `Chọn file ZIP BepInEx (${backend.toUpperCase()} ${arch})`,
      filters: [{ name: 'ZIP Archive', extensions: ['zip'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    launcher.importLocalRuntimeZip(backend, arch, res.filePaths[0]);
    return launcher.getRuntimeStatus();
  });

  ipcMain.handle('games:deploy-and-launch', async (_ev, gameId: string, options?: { directExe?: boolean }) => {
    const game = store.getGames().find((g) => g.id === gameId);
    if (!game) throw new Error('Không tìm thấy game trong thư viện.');
    await launcher.prepareAndDeploy(game, (msg) =>
      broadcast('app:log', { time: new Date().toISOString(), message: msg })
    );

    if (game.steamAppId && !options?.directExe) {
      try {
        broadcast('app:log', {
          time: new Date().toISOString(),
          message: `Launching via Valve Steam (steam://rungameid/${game.steamAppId})...`,
        });
        await shell.openExternal(`steam://rungameid/${game.steamAppId}`);
        launcher.markGameLaunched(game.id);
        return { ok: true, pid: 0, launchMode: 'steam', steamAppId: game.steamAppId, games: store.getGames() };
      } catch (err: any) {
        broadcast('app:log', {
          time: new Date().toISOString(),
          message: `Steam URI launch fallback to direct .exe (${err?.message || 'error'}).`,
        });
      }
    }

    const launchRes = launcher.launchGame(game, (exitCode) => {
      if (!bridge.getSession(game.id)?.connected) {
        const diag = launcher.diagnoseBepInExLaunchFailure(game.gameDir);
        broadcast('app:log', {
          time: new Date().toISOString(),
          message: diag
            ? `[Launch Diagnostic] ${game.name} exited (code ${exitCode ?? 'unknown'}): ${diag}`
            : `[Launch] ${game.name} exited (code ${exitCode ?? 'unknown'}) before connecting to IPC.`,
        });
      }
    });
    return { ok: true, pid: launchRes.pid, launchMode: 'direct', games: store.getGames() };
  });

  ipcMain.handle('games:clean-unhook', (_ev, gameId: string) => {
    const game = store.getGames().find((g) => g.id === gameId);
    if (!game) throw new Error('Không tìm thấy game.');
    const res = launcher.cleanUnhook(game);
    return { ...res, games: store.getGames() };
  });

  // === Live Bridge & Connection ===
  ipcMain.handle('bridge:connected-games', () => bridge.getConnectedGames());

  ipcMain.handle('bridge:sweep-ui', (_ev, gameId: string) =>
    bridge.sendRpc(gameId, { type: 'sweep_ui' })
  );

  ipcMain.handle('bridge:sweep-unmosaic', (_ev, gameId: string) =>
    bridge.sendRpc(gameId, { type: 'unmosaic_sweep' })
  );

  // === Translations & Glossary ===
  ipcMain.handle('translations:list', (_ev, gameId: string) => {
    const targetLang = store.getSettings().targetLang || 'vi';
    return store.getTranslations(gameId, targetLang);
  });

  ipcMain.handle('translations:update', (_ev, gameId: string, original: string, translated: string) => {
    const targetLang = store.getSettings().targetLang || 'vi';
    const existing = store.getTranslations(gameId, targetLang)[original];
    const entry: TranslationEntry = {
      original,
      translated,
      componentType: existing?.componentType || 'Manual',
      sceneName: existing?.sceneName || '',
      manual: true,
      updatedAt: new Date().toISOString(),
    };
    store.upsertTranslation(gameId, entry, targetLang);
    bridge.syncManualTranslationEntry(gameId, entry, targetLang);
    // Push live to running Unity game immediately!
    bridge.sendOneWay(gameId, {
      type: 'translation_result',
      targetLang,
      items: [{ key: original, translated, isFullText: true }],
    });
    return entry;
  });

  ipcMain.handle('translations:retranslate-items', async (_ev, gameId: string, originals: string[]) => {
    const settings = store.getSettings();
    const targetLang = settings.targetLang || 'vi';
    const glossary = store.getGlossary(gameId);
    const items = originals.map((o) => {
      const m = maskRichText(o);
      return { key: o, original: o, masked: m.maskedCore || o, maskObj: m };
    });
    const outputs = await translationHub.translateBatch(items, settings, glossary);
    const db = store.getTranslations(gameId, targetLang);
    const now = new Date().toISOString();
    const pushItems: Array<{ key: string; translated: string; isFullText: boolean }> = [];

    for (let i = 0; i < outputs.length; i++) {
      const out = outputs[i];
      const restored = unmaskRichText(items[i].maskObj, out.translated);
      db[out.key] = {
        original: out.key,
        translated: restored,
        componentType: db[out.key]?.componentType || 'Retranslated',
        sceneName: db[out.key]?.sceneName || '',
        manual: false,
        updatedAt: now,
      };
      pushItems.push({ key: out.key, translated: restored, isFullText: true });
    }
    store.saveTranslations(gameId, db, targetLang);
    bridge.invalidateTranslationCache(gameId, targetLang);
    bridge.sendOneWay(gameId, { type: 'translation_result', targetLang, items: pushItems });
    return db;
  });

  ipcMain.handle('translations:export-mtool', async (_ev, gameId: string) => {
    const targetLang = store.getSettings().targetLang || 'vi';
    const db = store.getTranslations(gameId, targetLang);
    const res = await dialog.showSaveDialog({
      title: 'Export MTool Translation File (ManualTransFile.json)',
      defaultPath: 'ManualTransFile.json',
      filters: [{ name: 'JSON Translation File', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return null;
    fs.writeFileSync(res.filePath, exportMToolManualTransJson(db), 'utf-8');
    return { path: res.filePath, count: Object.keys(db).length };
  });

  ipcMain.handle('translations:import-file', async (_ev, gameId: string) => {
    const targetLang = store.getSettings().targetLang || 'vi';
    const res = await dialog.showOpenDialog({
      title: 'Import Translation File (MTool ManualTransFile.json or XUnity .txt)',
      filters: [{ name: 'Translation Files', extensions: ['json', 'txt'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const raw = fs.readFileSync(res.filePaths[0], 'utf-8');
    const imported = importExternalTranslations(raw, path.basename(res.filePaths[0]));
    const db = { ...store.getTranslations(gameId, targetLang), ...imported };
    store.saveTranslations(gameId, db, targetLang);
    bridge.invalidateTranslationCache(gameId, targetLang);

    const flat: Record<string, string> = {};
    for (const [k, v] of Object.entries(db)) flat[k] = v.translated;
    bridge.sendOneWay(gameId, { type: 'reload_translations', entries: flat });
    return { importedCount: Object.keys(imported).length, totalCount: Object.keys(db).length, entries: db };
  });

  ipcMain.handle('glossary:get', (_ev, gameId: string) => store.getGlossary(gameId));
  ipcMain.handle('glossary:save', (_ev, gameId: string, rules: GlossaryRule[]) => {
    store.saveGlossary(gameId, rules);
    return rules;
  });

  // === Deep Managed Stat Scanner & Editor (Better than Cheat Engine!) ===
  ipcMain.handle('stats:search', (_ev, gameId: string, params: { query: string; preset: string; includeUi: boolean; hideConfigs?: boolean; maxResults?: number }) =>
    bridge.sendRpc(gameId, { type: 'stat_search', ...params }, 20000)
  );

  ipcMain.handle('stats:scan-first', (_ev, gameId: string, params: { mode: string; value: string; valueMax?: string; valueType: string; includeUi: boolean; hideConfigs?: boolean }) =>
    bridge.sendRpc(gameId, { type: 'stat_scan_first', ...params }, 25000)
  );

  ipcMain.handle('stats:scan-next', (_ev, gameId: string, params: { mode: string; value: string; valueMax?: string }) =>
    bridge.sendRpc(gameId, { type: 'stat_scan_next', ...params }, 20000)
  );

  ipcMain.handle('stats:scan-reset', (_ev, gameId: string) =>
    bridge.sendRpc(gameId, { type: 'stat_scan_reset' })
  );

  ipcMain.handle('stats:refresh', (_ev, gameId: string, ids: string[]) =>
    bridge.sendRpc(gameId, { type: 'stat_refresh', ids })
  );

  ipcMain.handle('stats:write', (_ev, gameId: string, id: string, value: string, useSetter: boolean) =>
    bridge.sendRpc(gameId, { type: 'stat_write', id, value, useSetter })
  );

  ipcMain.handle('stats:freeze', (_ev, gameId: string, id: string, value: string, enabled: boolean, useSetter: boolean) =>
    bridge.sendRpc(gameId, { type: 'stat_freeze', id, value, enabled, useSetter })
  );

  ipcMain.handle('stats:list-methods', (_ev, gameId: string, id: string) =>
    bridge.sendRpc(gameId, { type: 'stat_list_methods', id })
  );

  ipcMain.handle('stats:invoke-method', (_ev, gameId: string, id: string, methodName: string, args: string[]) =>
    bridge.sendRpc(gameId, { type: 'stat_invoke_method', id, methodName, args })
  );

  ipcMain.handle('stats:bookmarks-get', (_ev, gameId: string) => store.getStatBookmarks(gameId));
  ipcMain.handle('stats:bookmarks-save', (_ev, gameId: string, list: any[]) => {
    store.saveStatBookmarks(gameId, list);
    return list;
  });

  // === Harmony Runtime Method Patcher & Speedhack (Assembly-CSharp / IL2CPP) ===
  ipcMain.handle(
    'patch:search',
    (_ev, gameId: string, params: { query?: string; preset?: string; maxResults?: number }) =>
      bridge.sendRpc(gameId, { type: 'patch_search', ...params }, 20000)
  );

  ipcMain.handle(
    'patch:apply',
    async (
      _ev,
      gameId: string,
      params: { methodKey: string; action: string; numericValue: number; onlyPositive: boolean }
    ) => {
      const res = await bridge.sendRpc(gameId, { type: 'patch_apply', ...params }, 15000);
      if (res?.rule) {
        const existing = store.getHarmonyPatches(gameId).filter((r) => r.methodKey !== res.rule.methodKey);
        existing.unshift(res.rule);
        store.saveHarmonyPatches(gameId, existing);
      }
      return { ...res, savedPatches: store.getHarmonyPatches(gameId) };
    }
  );

  ipcMain.handle('patch:remove', async (_ev, gameId: string, methodKey: string) => {
    const remaining = store.getHarmonyPatches(gameId).filter((r) => r.methodKey !== methodKey);
    store.saveHarmonyPatches(gameId, remaining);
    if (bridge.getSession(gameId)?.connected) {
      const res = await bridge.sendRpc(gameId, { type: 'patch_remove', methodKey }, 10000);
      return { ...res, savedPatches: remaining };
    }
    return { activePatches: [], savedPatches: remaining, timeScale: 1.0 };
  });

  ipcMain.handle('patch:clear-all', async (_ev, gameId: string) => {
    store.saveHarmonyPatches(gameId, []);
    if (bridge.getSession(gameId)?.connected) {
      const res = await bridge.sendRpc(gameId, { type: 'patch_clear_all' }, 10000);
      return { ...res, savedPatches: [] };
    }
    return { removedCount: 0, activePatches: [], savedPatches: [], timeScale: 1.0 };
  });

  ipcMain.handle('patch:list-active', async (_ev, gameId: string) => {
    const savedPatches = store.getHarmonyPatches(gameId);
    if (bridge.getSession(gameId)?.connected) {
      try {
        const res = await bridge.sendRpc(gameId, { type: 'patch_list_active' }, 8000);
        return {
          activePatches: res?.activePatches || [],
          savedPatches,
          timeScale: res?.timeScale ?? 1.0,
        };
      } catch {
        // fallback to saved list
      }
    }
    return { activePatches: [], savedPatches, timeScale: 1.0 };
  });

  ipcMain.handle('patch:set-timescale', (_ev, gameId: string, timeScale: number) =>
    bridge.sendRpc(gameId, { type: 'patch_set_timescale', timeScale }, 8000)
  );

  const collectEs3Candidates = async (gameId?: string) => {
    const candidates: Array<{ password: string; source: string }> = [];
    const seen = new Set<string>();
    const push = (password: string, source: string) => {
      if (typeof password !== 'string' || seen.has(password)) return;
      seen.add(password);
      candidates.push({ password, source });
    };

    const game = gameId ? store.getGames().find((g) => g.id === gameId) : undefined;
    if (gameId) {
      for (const k of store.getEs3Keys(gameId)) push(k.password, k.source);
      const live = bridge.getSession(gameId);
      if (live?.connected) {
        try {
          const liveRes = await bridge.sendRpc<{ hasEs3?: boolean; keys?: Array<{ password: string; source: string }> }>(
            gameId,
            { type: 'es3_get_keys' },
            5000
          );
          for (const k of liveRes?.keys || []) {
            if (k?.password) {
              store.addEs3Key(gameId, k.password, k.source || 'Live Game');
              push(k.password, k.source || 'Live Game');
            }
          }
        } catch {
          // ignore if plugin doesn't support or timed out
        }
      }
    }

    if (game) {
      const fromAssets = scanGameAssetsForEs3Passwords(game.gameDir, game.dataDir);
      for (const a of fromAssets) push(a.password, a.source);
    }

    push('password', 'ES3 Default');
    if (game?.productName) push(game.productName, 'Game ProductName');
    if (game?.companyName) push(game.companyName, 'Game CompanyName');
    return candidates;
  };

  // === Save File & PlayerPrefs Editor (with Native Easy Save 3 Decrypt/Encrypt) ===
  ipcMain.handle('saves:list', (_ev, gameId: string) => {
    const game = store.getGames().find((g) => g.id === gameId);
    if (!game) return [];
    const liveSession = bridge.getSession(gameId);
    const saveDir = liveSession?.persistentDataPath || game.persistentDataPath || '';
    return saveInspector.listSaveFiles(game.gameDir, saveDir, game.dataDir);
  });

  ipcMain.handle('saves:pick-file', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Chọn file Save (.es3 / .sav / .save / .dat / .json)',
      filters: [
        { name: 'Unity Save Files', extensions: ['es3', 'sav', 'save', 'dat', 'json', 'txt', 'xml'] },
        { name: 'All Files', extensions: ['*'] },
      ],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const full = res.filePaths[0];
    const stat = fs.statSync(full);
    const format = saveInspector.detectSaveFormat(full);
    return {
      path: full,
      relativePath: path.basename(full),
      size: stat.size,
      modifiedAt: stat.mtime.toISOString(),
      format,
      editable: format !== 'binary',
    };
  });

  ipcMain.handle('saves:read', async (_ev, filePath: string, gameId?: string) => {
    const game = gameId ? store.getGames().find((g) => g.id === gameId) : undefined;
    const gameCtx = game ? { gameDir: game.gameDir, dataDir: game.dataDir } : undefined;
    const fmt = saveInspector.detectSaveFormat(filePath);
    if (fmt === 'es3-encrypted' || fmt === 'binary') {
      const candidates = await collectEs3Candidates(gameId);
      const res = saveInspector.readSaveFile(filePath, candidates, gameCtx);
      if (gameId && res.es3Decrypted && res.es3Password) {
        store.addEs3Key(gameId, res.es3Password, res.es3KeySource || 'Auto');
      }
      return res;
    }
    return saveInspector.readSaveFile(filePath, undefined, gameCtx);
  });

  ipcMain.handle('saves:es3-decrypt', (_ev, gameId: string, filePath: string, password: string) => {
    const res = saveInspector.tryDecryptEs3File(filePath, password);
    if (!res) {
      throw new Error('Sai mật khẩu Easy Save 3 hoặc file không phải định dạng ES3 AES-CBC.');
    }
    if (gameId) {
      store.addEs3Key(gameId, password, 'manual');
    }
    return res;
  });

  ipcMain.handle('saves:es3-find-keys', async (_ev, gameId: string, filePath?: string) => {
    const candidates = await collectEs3Candidates(gameId);
    let matched = null;
    if (filePath && fs.existsSync(filePath)) {
      const res = saveInspector.readSaveFile(filePath, candidates);
      if (res.es3Decrypted && res.es3Password) {
        matched = res;
        store.addEs3Key(gameId, res.es3Password, res.es3KeySource || 'Auto Scan');
      }
    }
    const gameConnected = Boolean(bridge.getSession(gameId)?.connected);
    return {
      candidates: candidates.filter((c) => c.source !== 'Game ProductName' && c.source !== 'Game CompanyName'),
      savedKeys: store.getEs3Keys(gameId),
      matched,
      gameConnected,
    };
  });

  ipcMain.handle('saves:es3-get-keys', (_ev, gameId: string) => store.getEs3Keys(gameId));

  ipcMain.handle('saves:export-decrypted', async (_ev, defaultName: string, content: string) => {
    const res = await dialog.showSaveDialog({
      title: 'Xuất file Save đã giải mã (JSON)',
      defaultPath: defaultName || 'SaveFile.decrypted.json',
      filters: [
        { name: 'JSON File', extensions: ['json', 'txt'] },
      ],
    });
    if (res.canceled || !res.filePath) return null;
    fs.writeFileSync(res.filePath, content, 'utf-8');
    return { path: res.filePath };
  });

  ipcMain.handle(
    'saves:write',
    (
      _ev,
      gameId: string,
      filePath: string,
      content: string,
      format: any,
      options?: {
        es3Password?: string;
        es3Compressed?: boolean;
        xorKey?: number;
        zlibKind?: 'zlib' | 'deflate' | 'brotli';
        base64Gzip?: boolean;
      }
    ) => saveInspector.writeSaveFileWithBackup(gameId, filePath, content, format, options)
  );

  ipcMain.handle('saves:backups', (_ev, gameId: string) => saveInspector.listBackups(gameId));

  ipcMain.handle('saves:restore', (_ev, gameId: string, backupId: string) =>
    saveInspector.restoreBackup(gameId, backupId)
  );

  ipcMain.handle('playerprefs:list', async (_ev, gameId: string) => {
    const game = store.getGames().find((g) => g.id === gameId);
    if (!game) return [];
    const live = bridge.getSession(gameId);
    const company = live?.companyName || game.companyName;
    const product = live?.productName || game.productName;
    return saveInspector.readPlayerPrefs(company, product);
  });

  ipcMain.handle('playerprefs:set', async (_ev, gameId: string, key: string, valueType: 'int' | 'float' | 'string', value: string) => {
    const live = bridge.getSession(gameId);
    if (live?.connected) {
      await bridge.sendRpc(gameId, { type: 'playerprefs_set', key, valueType, value });
      return { mode: 'live' };
    }
    const game = store.getGames().find((g) => g.id === gameId);
    if (!game) throw new Error('Không tìm thấy game.');
    await saveInspector.writePlayerPrefOffline(game.companyName, game.productName, key, valueType, value);
    return { mode: 'registry' };
  });

  // === Global App Settings & Provider Test ===
  ipcMain.handle('settings:get', () => store.getSettings());
  ipcMain.handle('settings:save', (_ev, next: AppSettings) => {
    const prev = store.getSettings();
    store.saveSettings(next);

    const langChanged = prev.sourceLang !== next.sourceLang || prev.targetLang !== next.targetLang;
    if (langChanged) {
      // Sync language config into stored game profiles, unitrans_runtime.json on disk & live games immediately!
      const games = store.getGames();
      for (const g of games) {
        g.runtimeConfig.sourceLang = next.sourceLang;
        g.runtimeConfig.targetLang = next.targetLang;
        g.runtimeConfig.translateNonJapanese = next.sourceLang !== 'ja';
        launcher.syncLanguageConfigOnDisk(g, next.sourceLang, next.targetLang);
      }
      store.saveGames(games);
      bridge.broadcastSettingsUpdate(next);
    }
    return next;
  });

  ipcMain.handle('settings:test-provider', (_ev, provider: TranslationProviderId, settings: AppSettings) =>
    translationHub.testConnection(provider, settings)
  );

  ipcMain.handle('settings:list-models', (_ev, provider: TranslationProviderId, settings: AppSettings) =>
    translationHub.listModels(provider, settings)
  );

  // === Screen OCR + Transparent Click-Through Overlay (Universal, Zero Injection!) ===
  ipcMain.handle('ocr:get-state', () => ({
    config: screenOcr.getConfig(),
    status: screenOcr.getStatus(ocrOverlay.isOverlayVisible()),
    history: screenOcr.getHistory(),
  }));

  ipcMain.handle('ocr:list-langs', () => screenOcr.listLanguages());

  ipcMain.handle('ocr:save-config', (_ev, patch: Partial<OcrConfig>) => {
    const next = screenOcr.saveConfig(patch || {});
    ocrOverlay.applyOverlayStyle(next);
    return {
      config: next,
      status: screenOcr.getStatus(ocrOverlay.isOverlayVisible()),
    };
  });

  ipcMain.handle('ocr:set-active-game', (_ev, gameId: string) => {
    screenOcr.setActiveGameId(gameId || '');
    return true;
  });

  ipcMain.handle('ocr:select-region', () => runOcrRegionSelection());

  ipcMain.handle('ocr:set-preset-region', (_ev, preset: 'bottom_dialogue' | 'center' | 'full_bottom') => {
    const display = screen.getPrimaryDisplay();
    const b = display.bounds;
    const sf = display.scaleFactor || 1;
    let dipRect: { x: number; y: number; width: number; height: number };
    if (preset === 'center') {
      dipRect = {
        x: Math.round(b.x + b.width * 0.2),
        y: Math.round(b.y + b.height * 0.35),
        width: Math.round(b.width * 0.6),
        height: Math.round(b.height * 0.3),
      };
    } else if (preset === 'full_bottom') {
      dipRect = {
        x: Math.round(b.x + b.width * 0.06),
        y: Math.round(b.y + b.height * 0.66),
        width: Math.round(b.width * 0.88),
        height: Math.round(b.height * 0.3),
      };
    } else {
      dipRect = {
        x: Math.round(b.x + b.width * 0.14),
        y: Math.round(b.y + b.height * 0.72),
        width: Math.round(b.width * 0.72),
        height: Math.round(b.height * 0.24),
      };
    }
    const phys = {
      x: Math.round(dipRect.x * sf),
      y: Math.round(dipRect.y * sf),
      width: Math.round(dipRect.width * sf),
      height: Math.round(dipRect.height * sf),
    };
    const next = screenOcr.saveConfig({
      region: { ...dipRect, scaleFactor: sf, physX: phys.x, physY: phys.y, physWidth: phys.width, physHeight: phys.height },
    });
    showOcrOverlayWithPersistence();
    return { config: next, status: screenOcr.getStatus(ocrOverlay.isOverlayVisible()) };
  });

  ipcMain.handle('ocr:capture-now', async () => {
    if (!ocrOverlay.isOverlayVisible()) showOcrOverlayWithPersistence();
    const entry = await screenOcr.captureAndTranslateOnce(true);
    return { entry, status: screenOcr.getStatus(ocrOverlay.isOverlayVisible()), history: screenOcr.getHistory() };
  });

  ipcMain.handle('ocr:toggle-auto', (_ev, enable?: boolean) => {
    const cur = screenOcr.getStatus(ocrOverlay.isOverlayVisible()).autoRunning;
    const nextOn = typeof enable === 'boolean' ? enable : !cur;
    if (nextOn) {
      if (!ocrOverlay.isOverlayVisible()) showOcrOverlayWithPersistence();
      screenOcr.startAutoScan();
    } else {
      screenOcr.stopAutoScan();
    }
    return screenOcr.getStatus(ocrOverlay.isOverlayVisible());
  });

  ipcMain.handle('ocr:toggle-overlay', (_ev, visible?: boolean) => {
    const cur = ocrOverlay.isOverlayVisible();
    const nextVis = typeof visible === 'boolean' ? visible : !cur;
    if (nextVis) showOcrOverlayWithPersistence();
    else ocrOverlay.hideSubtitleOverlay();
    const status = screenOcr.getStatus(ocrOverlay.isOverlayVisible());
    broadcast('ocr:status', status);
    return status;
  });

  ipcMain.handle('ocr:clear-history', () => {
    screenOcr.clearHistory();
    ocrOverlay.setSubtitleMessage('');
    return { history: [], status: screenOcr.getStatus(ocrOverlay.isOverlayVisible()) };
  });
}

app.whenReady().then(async () => {
  registerIpcHandlers();
  registerOcrGlobalShortcuts();
  const settings = store.getSettings();
  try {
    await bridge.start(settings.ipcPort || 39555);
  } catch (err: any) {
    console.error('[Bridge] Failed to bind default port:', err.message);
  }
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  screenOcr.dispose();
  ocrOverlay.dispose();
});

app.on('window-all-closed', () => {
  globalShortcut.unregisterAll();
  screenOcr.dispose();
  ocrOverlay.dispose();
  bridge.stop();
  if (process.platform !== 'darwin') app.quit();
});
