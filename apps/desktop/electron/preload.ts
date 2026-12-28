import { contextBridge, ipcRenderer, webUtils } from 'electron';

const api = {
  getPathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return (file as any).path || '';
    }
  },

  // App Info & Safe External Links
  getAppInfo: () => ipcRenderer.invoke('app:info'),
  openDataDir: () => ipcRenderer.invoke('app:open-data-dir'),
  openExternal: (url: string) => ipcRenderer.invoke('app:open-external', url),

  // Library & Detection
  listGames: () => ipcRenderer.invoke('games:list'),
  scanHookedGames: (explicitDir?: string) => ipcRenderer.invoke('games:scan-hooked', explicitDir),
  scanSteamGames: (extraDirs?: string[]) => ipcRenderer.invoke('games:scan-steam', extraDirs),
  pickSteamDir: () => ipcRenderer.invoke('games:pick-steam-dir'),
  pickExe: () => ipcRenderer.invoke('games:pick-exe'),
  detectGame: (exePath: string) => ipcRenderer.invoke('games:detect', exePath),
  addGame: (exePath: string, steamMeta?: { appId?: string; name?: string }) =>
    ipcRenderer.invoke('games:add', exePath, steamMeta),
  updateGame: (profile: any) => ipcRenderer.invoke('games:update', profile),
  removeGame: (gameId: string) => ipcRenderer.invoke('games:remove', gameId),
  openFolder: (dirPath: string) => ipcRenderer.invoke('games:open-folder', dirPath),

  // Runtime & Launch
  getRuntimeStatus: () => ipcRenderer.invoke('runtime:status'),
  downloadRuntime: (backend: 'mono' | 'il2cpp', arch: 'x64' | 'x86') =>
    ipcRenderer.invoke('runtime:download', backend, arch),
  importRuntimeZip: (backend: 'mono' | 'il2cpp', arch: 'x64' | 'x86') =>
    ipcRenderer.invoke('runtime:import-zip', backend, arch),
  deployAndLaunch: (gameId: string, options?: { directExe?: boolean }) =>
    ipcRenderer.invoke('games:deploy-and-launch', gameId, options),
  cleanUnhook: (gameId: string) => ipcRenderer.invoke('games:clean-unhook', gameId),
  installUnmosaic: (gameId: string) => ipcRenderer.invoke('games:install-unmosaic', gameId),
  restoreUnmosaic: (gameId: string) => ipcRenderer.invoke('games:restore-unmosaic', gameId),

  // External Uncensor Patch Manager (with Auto-Backup & Restore)
  listUncensorPatches: (gameId?: string) => ipcRenderer.invoke('uncensor:list-patches', gameId),
  pickUncensorPatchFile: (gameId?: string) => ipcRenderer.invoke('uncensor:pick-patch-file', gameId),
  pickUncensorPatchFolder: (gameId?: string) => ipcRenderer.invoke('uncensor:pick-patch-folder', gameId),
  installUncensorPatch: (gameId: string, sourcePath: string) =>
    ipcRenderer.invoke('uncensor:install-patch', gameId, sourcePath),
  restoreUncensorPatches: (gameId: string) => ipcRenderer.invoke('uncensor:restore-patches', gameId),

  // Live Bridge
  getConnectedGames: () => ipcRenderer.invoke('bridge:connected-games'),
  sweepUi: (gameId: string) => ipcRenderer.invoke('bridge:sweep-ui', gameId),
  sweepUnmosaic: (gameId: string) => ipcRenderer.invoke('bridge:sweep-unmosaic', gameId),

  // Translations & Glossary
  listTranslations: (gameId: string) => ipcRenderer.invoke('translations:list', gameId),
  updateTranslation: (gameId: string, original: string, translated: string) =>
    ipcRenderer.invoke('translations:update', gameId, original, translated),
  retranslateItems: (gameId: string, originals: string[]) =>
    ipcRenderer.invoke('translations:retranslate-items', gameId, originals),
  exportMToolJson: (gameId: string) => ipcRenderer.invoke('translations:export-mtool', gameId),
  importTranslationFile: (gameId: string) => ipcRenderer.invoke('translations:import-file', gameId),
  getGlossary: (gameId: string) => ipcRenderer.invoke('glossary:get', gameId),
  saveGlossary: (gameId: string, rules: any[]) => ipcRenderer.invoke('glossary:save', gameId, rules),

  // Managed Stat Scanner & Editor
  searchStats: (gameId: string, params: any) => ipcRenderer.invoke('stats:search', gameId, params),
  firstScanStats: (gameId: string, params: any) => ipcRenderer.invoke('stats:scan-first', gameId, params),
  nextScanStats: (gameId: string, params: any) => ipcRenderer.invoke('stats:scan-next', gameId, params),
  resetScanStats: (gameId: string) => ipcRenderer.invoke('stats:scan-reset', gameId),
  refreshStats: (gameId: string, ids: string[]) => ipcRenderer.invoke('stats:refresh', gameId, ids),
  writeStat: (gameId: string, id: string, value: string, useSetter: boolean) =>
    ipcRenderer.invoke('stats:write', gameId, id, value, useSetter),
  freezeStat: (gameId: string, id: string, value: string, enabled: boolean, useSetter: boolean) =>
    ipcRenderer.invoke('stats:freeze', gameId, id, value, enabled, useSetter),
  listStatMethods: (gameId: string, id: string) => ipcRenderer.invoke('stats:list-methods', gameId, id),
  invokeStatMethod: (gameId: string, id: string, methodName: string, args: string[]) =>
    ipcRenderer.invoke('stats:invoke-method', gameId, id, methodName, args),
  getStatBookmarks: (gameId: string) => ipcRenderer.invoke('stats:bookmarks-get', gameId),
  saveStatBookmarks: (gameId: string, list: any[]) => ipcRenderer.invoke('stats:bookmarks-save', gameId, list),

  // Harmony Runtime Method Patcher & Speedhack (Assembly-CSharp / IL2CPP)
  searchHarmonyMethods: (gameId: string, params: { query?: string; preset?: string; maxResults?: number }) =>
    ipcRenderer.invoke('patch:search', gameId, params),
  applyHarmonyPatch: (
    gameId: string,
    params: { methodKey: string; action: string; numericValue: number; onlyPositive: boolean }
  ) => ipcRenderer.invoke('patch:apply', gameId, params),
  removeHarmonyPatch: (gameId: string, methodKey: string) =>
    ipcRenderer.invoke('patch:remove', gameId, methodKey),
  clearAllHarmonyPatches: (gameId: string) => ipcRenderer.invoke('patch:clear-all', gameId),
  listActiveHarmonyPatches: (gameId: string) => ipcRenderer.invoke('patch:list-active', gameId),
  setGameTimeScale: (gameId: string, timeScale: number) =>
    ipcRenderer.invoke('patch:set-timescale', gameId, timeScale),

  // Save Inspector, Easy Save 3 (.es3) Decrypt/Encrypt & PlayerPrefs
  listSaveFiles: (gameId: string) => ipcRenderer.invoke('saves:list', gameId),
  pickSaveFile: () => ipcRenderer.invoke('saves:pick-file'),
  readSaveFile: (filePath: string, gameId?: string) => ipcRenderer.invoke('saves:read', filePath, gameId),
  decryptEs3File: (gameId: string, filePath: string, password: string) =>
    ipcRenderer.invoke('saves:es3-decrypt', gameId, filePath, password),
  findEs3Keys: (gameId: string, filePath?: string) =>
    ipcRenderer.invoke('saves:es3-find-keys', gameId, filePath),
  getEs3Keys: (gameId: string) => ipcRenderer.invoke('saves:es3-get-keys', gameId),
  exportDecryptedSave: (defaultName: string, content: string) =>
    ipcRenderer.invoke('saves:export-decrypted', defaultName, content),
  writeSaveFile: (
    gameId: string,
    filePath: string,
    content: string,
    format: string,
    options?: {
      es3Password?: string;
      es3Compressed?: boolean;
      xorKey?: number;
      zlibKind?: 'zlib' | 'deflate' | 'brotli';
      base64Gzip?: boolean;
    }
  ) => ipcRenderer.invoke('saves:write', gameId, filePath, content, format, options),
  listSaveBackups: (gameId: string) => ipcRenderer.invoke('saves:backups', gameId),
  restoreSaveBackup: (gameId: string, backupId: string) =>
    ipcRenderer.invoke('saves:restore', gameId, backupId),
  listPlayerPrefs: (gameId: string) => ipcRenderer.invoke('playerprefs:list', gameId),
  setPlayerPref: (gameId: string, key: string, valueType: 'int' | 'float' | 'string', value: string) =>
    ipcRenderer.invoke('playerprefs:set', gameId, key, valueType, value),

  // Screen OCR + Transparent Overlay
  getOcrState: () => ipcRenderer.invoke('ocr:get-state'),
  listOcrLanguages: () => ipcRenderer.invoke('ocr:list-langs'),
  saveOcrConfig: (patch: any) => ipcRenderer.invoke('ocr:save-config', patch),
  setOcrActiveGame: (gameId: string) => ipcRenderer.invoke('ocr:set-active-game', gameId),
  selectOcrRegion: () => ipcRenderer.invoke('ocr:select-region'),
  setOcrPresetRegion: (preset: 'bottom_dialogue' | 'center' | 'full_bottom') =>
    ipcRenderer.invoke('ocr:set-preset-region', preset),
  captureOcrNow: () => ipcRenderer.invoke('ocr:capture-now'),
  toggleOcrAuto: (enable?: boolean) => ipcRenderer.invoke('ocr:toggle-auto', enable),
  toggleOcrOverlay: (visible?: boolean) => ipcRenderer.invoke('ocr:toggle-overlay', visible),
  clearOcrHistory: () => ipcRenderer.invoke('ocr:clear-history'),

  // Settings
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (next: any) => ipcRenderer.invoke('settings:save', next),
  testProvider: (provider: string, settings: any) => ipcRenderer.invoke('settings:test-provider', provider, settings),
  listProviderModels: (provider: string, settings: any) => ipcRenderer.invoke('settings:list-models', provider, settings),

  // Events
  onEvent: (channel: string, listener: (payload: any) => void) => {
    const wrapped = (_ev: Electron.IpcRendererEvent, data: any) => listener(data);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  },
};

contextBridge.exposeInMainWorld('unitrans', api);

export type UniTransApi = typeof api;
