import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import path from 'path';
import fs from 'fs';
import {
  AppSettings,
  GlossaryRule,
  TranslationEntry,
  TranslationProviderId,
  UnityGameProfile,
} from '../shared/types';
import { detectUnityGame } from './services/unityDetector';
import { ProfileStore } from './services/profileStore';
import {
  exportMToolManualTransJson,
  importExternalTranslations,
  TranslationHub,
} from './services/translationHub';
import { BridgeServer } from './services/bridgeServer';
import { GameLauncherService } from './services/gameLauncher';
import { SaveInspectorService } from './services/saveInspector';

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');

function resolveDataDir(): string {
  if (!app.isPackaged) {
    return path.join(REPO_ROOT, 'data');
  }
  // Prefer portable folder next to UniTrans Studio.exe when writable; fallback to userData
  const portableBase = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(app.getPath('exe'));
  const portableData = path.join(portableBase, 'UniTransData');
  try {
    fs.mkdirSync(portableData, { recursive: true });
    return portableData;
  } catch {
    return path.join(app.getPath('userData'), 'UniTransData');
  }
}

const DATA_DIR = resolveDataDir();
const PACKAGED_PLUGINS_DIR = app.isPackaged ? path.join(process.resourcesPath, 'plugins') : undefined;

const store = new ProfileStore(DATA_DIR);
const translationHub = new TranslationHub();
const bridge = new BridgeServer(store, translationHub);
const launcher = new GameLauncherService(store, REPO_ROOT, PACKAGED_PLUGINS_DIR);
const saveInspector = new SaveInspectorService(store);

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

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Forward live Bridge events to renderer UI
bridge.on('game-connected', (status) => broadcast('bridge:game-connected', status));
bridge.on('game-disconnected', (gameId) => broadcast('bridge:game-disconnected', { gameId }));
bridge.on('heartbeat', (status) => broadcast('bridge:heartbeat', status));
bridge.on('text-captured', (ev) => broadcast('bridge:text-captured', ev));
bridge.on('log', (line) => broadcast('app:log', { time: new Date().toISOString(), message: line }));

function registerIpcHandlers(): void {
  // === Library & Detection ===
  ipcMain.handle('games:list', () => store.getGames());

  ipcMain.handle('games:pick-exe', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Chọn file .exe của game Unity',
      filters: [{ name: 'Unity Game Executable', extensions: ['exe'] }],
      properties: ['openFile'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });

  ipcMain.handle('games:detect', (_ev, exePath: string) => {
    return detectUnityGame(exePath);
  });

  ipcMain.handle('games:add', (_ev, exePath: string) => {
    const det = detectUnityGame(exePath);
    if (!det.isUnity) {
      throw new Error(det.notes[0] || 'File đã chọn không phải game Unity hợp lệ.');
    }
    const settings = store.getSettings();
    const profile: UnityGameProfile = {
      id: store.generateGameId(det.exePath),
      name: det.gameName,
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
      addedAt: new Date().toISOString(),
      runtimeConfig: {
        sourceLang: settings.sourceLang || 'ja',
        targetLang: settings.targetLang || 'vi',
        translateNonJapanese: false,
        translationEnabled: true,
        autoResizeUi: true,
        forceFontOverride: false,
        fontOverrideName: 'Segoe UI',
        fontScale: 1.0,
      },
    };
    const games = store.upsertGame(profile);
    return { profile, detection: det, games };
  });

  ipcMain.handle('games:update', (_ev, profile: UnityGameProfile) => {
    const games = store.upsertGame(profile);
    // Push live runtime config update if game is currently running
    bridge.sendOneWay(profile.id, {
      type: 'set_config',
      ...profile.runtimeConfig,
    });
    return games;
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

  ipcMain.handle('games:deploy-and-launch', async (_ev, gameId: string) => {
    const game = store.getGames().find((g) => g.id === gameId);
    if (!game) throw new Error('Không tìm thấy game trong thư viện.');
    await launcher.prepareAndDeploy(game, (msg) =>
      broadcast('app:log', { time: new Date().toISOString(), message: msg })
    );
    const launchRes = launcher.launchGame(game);
    return { ok: true, pid: launchRes.pid, games: store.getGames() };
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

  // === Translations & Glossary ===
  ipcMain.handle('translations:list', (_ev, gameId: string) => store.getTranslations(gameId));

  ipcMain.handle('translations:update', (_ev, gameId: string, original: string, translated: string) => {
    const existing = store.getTranslations(gameId)[original];
    const entry: TranslationEntry = {
      original,
      translated,
      componentType: existing?.componentType || 'Manual',
      sceneName: existing?.sceneName || '',
      manual: true,
      updatedAt: new Date().toISOString(),
    };
    store.upsertTranslation(gameId, entry);
    bridge.syncManualTranslationEntry(gameId, entry);
    // Push live to running Unity game immediately!
    bridge.sendOneWay(gameId, {
      type: 'translation_result',
      items: [{ key: original, translated, isFullText: true }],
    });
    return entry;
  });

  ipcMain.handle('translations:retranslate-items', async (_ev, gameId: string, originals: string[]) => {
    const settings = store.getSettings();
    const glossary = store.getGlossary(gameId);
    const items = originals.map((o) => ({ key: o, original: o, masked: o }));
    const outputs = await translationHub.translateBatch(items, settings, glossary);
    const db = store.getTranslations(gameId);
    const now = new Date().toISOString();
    const pushItems: Array<{ key: string; translated: string; isFullText: boolean }> = [];

    for (const out of outputs) {
      db[out.key] = {
        original: out.key,
        translated: out.translated,
        componentType: db[out.key]?.componentType || 'Retranslated',
        sceneName: db[out.key]?.sceneName || '',
        manual: false,
        updatedAt: now,
      };
      pushItems.push({ key: out.key, translated: out.translated, isFullText: true });
    }
    store.saveTranslations(gameId, db);
    bridge.invalidateTranslationCache(gameId);
    bridge.sendOneWay(gameId, { type: 'translation_result', items: pushItems });
    return db;
  });

  ipcMain.handle('translations:export-mtool', async (_ev, gameId: string) => {
    const db = store.getTranslations(gameId);
    const res = await dialog.showSaveDialog({
      title: 'Xuất file dịch chuẩn MTool (ManualTransFile.json)',
      defaultPath: 'ManualTransFile.json',
      filters: [{ name: 'JSON Translation File', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return null;
    fs.writeFileSync(res.filePath, exportMToolManualTransJson(db), 'utf-8');
    return { path: res.filePath, count: Object.keys(db).length };
  });

  ipcMain.handle('translations:import-file', async (_ev, gameId: string) => {
    const res = await dialog.showOpenDialog({
      title: 'Nhập file dịch (MTool ManualTransFile.json hoặc XUnity .txt)',
      filters: [{ name: 'Translation Files', extensions: ['json', 'txt'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const raw = fs.readFileSync(res.filePaths[0], 'utf-8');
    const imported = importExternalTranslations(raw, path.basename(res.filePaths[0]));
    const db = { ...store.getTranslations(gameId), ...imported };
    store.saveTranslations(gameId, db);
    bridge.invalidateTranslationCache(gameId);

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
  ipcMain.handle('stats:search', (_ev, gameId: string, params: { query: string; preset: string; includeUi: boolean; maxResults?: number }) =>
    bridge.sendRpc(gameId, { type: 'stat_search', ...params }, 20000)
  );

  ipcMain.handle('stats:scan-first', (_ev, gameId: string, params: { mode: string; value: string; valueMax?: string; valueType: string; includeUi: boolean }) =>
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

  // === Save File & PlayerPrefs Editor ===
  ipcMain.handle('saves:list', (_ev, gameId: string) => {
    const game = store.getGames().find((g) => g.id === gameId);
    if (!game) return [];
    const liveSession = bridge.getSession(gameId);
    const saveDir = liveSession?.persistentDataPath || game.persistentDataPath || '';
    return saveInspector.listSaveFiles(game.gameDir, saveDir);
  });

  ipcMain.handle('saves:read', (_ev, filePath: string) => saveInspector.readSaveFile(filePath));

  ipcMain.handle('saves:write', (_ev, gameId: string, filePath: string, content: string, format: any) =>
    saveInspector.writeSaveFileWithBackup(gameId, filePath, content, format)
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
    store.saveSettings(next);
    return next;
  });

  ipcMain.handle('settings:test-provider', (_ev, provider: TranslationProviderId, settings: AppSettings) =>
    translationHub.testConnection(provider, settings)
  );
}

app.whenReady().then(async () => {
  registerIpcHandlers();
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

app.on('window-all-closed', () => {
  bridge.stop();
  if (process.platform !== 'darwin') app.quit();
});
