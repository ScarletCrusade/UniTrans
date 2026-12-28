export type UnityBackend = 'mono' | 'il2cpp' | 'unknown';
export type CpuArch = 'x64' | 'x86' | 'unknown';

export type TranslationProviderId =
  | 'google_free'
  | 'bing_free'
  | 'gemini'
  | 'openai'
  | 'claude'
  | 'deepl'
  | 'ollama'
  | 'lmstudio'
  | 'sakura';

export interface UnityDetectionResult {
  isUnity: boolean;
  exePath: string;
  gameDir: string;
  dataDir: string;
  gameName: string;
  backend: UnityBackend;
  arch: CpuArch;
  unityVersion: string;
  companyName: string;
  productName: string;
  estimatedSaveDir: string;
  hasExistingBepInEx: boolean;
  hasUniTransPlugin: boolean;
  hasXUnityConflict: boolean;
  hasEncryptedMetadata?: boolean;
  notes: string[];
}

export interface GameRuntimeConfig {
  sourceLang: string;
  targetLang: string;
  translateNonJapanese: boolean;
  translationEnabled: boolean;
  autoResizeUi: boolean;
  forceFontOverride: boolean;
  unmosaicEnabled?: boolean;
  fontOverrideName: string;
  fontScale: number;
}

export interface UnityGameProfile {
  id: string;
  name: string;
  exePath: string;
  gameDir: string;
  dataDir: string;
  backend: UnityBackend;
  arch: CpuArch;
  unityVersion: string;
  companyName: string;
  productName: string;
  persistentDataPath: string;
  hasExistingBepInEx: boolean;
  hasUniTransPlugin: boolean;
  hasXUnityConflict: boolean;
  hasEncryptedMetadata?: boolean;
  steamAppId?: string;
  lastPlayed?: string;
  addedAt: string;
  runtimeConfig: GameRuntimeConfig;
}

export interface SteamUnityGameCandidate {
  appId: string;
  name: string;
  installDir: string;
  libraryPath: string;
  exePath: string;
  gameDir: string;
  backend: UnityBackend;
  arch: CpuArch;
  unityVersion: string;
  companyName: string;
  productName: string;
  alreadyAdded: boolean;
}

export interface SteamScanResult {
  steamFound: boolean;
  steamRoots: string[];
  libraries: string[];
  totalSteamApps: number;
  games: SteamUnityGameCandidate[];
}

export interface AppMetaInfo {
  version: string;
  author: string;
  repoUrl: string;
  dataDir?: string;
  storageMode?: 'persistent' | 'portable';
}

export interface HookedScanResult {
  canceled: boolean;
  rootDir: string;
  foundCount: number;
  addedCount: number;
  alreadyCount: number;
  addedNames: string[];
  games: UnityGameProfile[];
}

export interface ProviderConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  temperature: number;
}

export type UiLanguage =
  | 'en'
  | 'vi'
  | 'th'
  | 'id'
  | 'ms'
  | 'tl'
  | 'my'
  | 'km'
  | 'lo'
  | 'ko'
  | 'ru'
  | 'pt'
  | 'zh'
  | 'ja';

export interface OcrRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  scaleFactor?: number;
  physX?: number;
  physY?: number;
  physWidth?: number;
  physHeight?: number;
}

export interface OcrConfig {
  ocrLang: string; // 'auto' or Windows BCP-47 tag like 'ja', 'en-US', 'zh-Hans-CN', 'ko'
  region: OcrRegion | null;
  intervalMs: number;
  fontSize: number;
  bgOpacity: number;
  showOriginal: boolean;
  clickThrough: boolean;
  hideFromCapture: boolean;
  overlayBounds?: { x: number; y: number; width: number; height: number } | null;
}

export interface OcrLanguageInfo {
  tag: string;
  displayName: string;
}

export interface OcrHistoryEntry {
  id: string;
  original: string;
  translated: string;
  ocrLang: string;
  targetLang: string;
  ocrMs: number;
  translateMs: number;
  timestamp: string;
}

export interface OcrStatusInfo {
  autoRunning: boolean;
  overlayVisible: boolean;
  clickThrough: boolean;
  region: OcrRegion | null;
  activeOcrLang: string;
  lastOriginal: string;
  lastTranslated: string;
  lastError: string;
  scanCount: number;
}

export interface AppSettings {
  uiLanguage: UiLanguage;
  ipcPort: number;
  activeProvider: TranslationProviderId;
  sourceLang: string;
  targetLang: string;
  batchSize: number;
  promptPreset: 'r18_vn_vi' | 'natural_vi' | 'natural_en' | 'literal' | 'custom';
  customPrompt: string;
  providers: Record<TranslationProviderId, ProviderConfig>;
  ocr?: OcrConfig;
}

export interface TranslationEntry {
  original: string;
  translated: string;
  componentType: string;
  sceneName: string;
  manual: boolean;
  updatedAt: string;
}

export interface GlossaryRule {
  id: string;
  source: string;
  target: string;
  note: string;
  enabled: boolean;
}

export interface ManagedStatItem {
  id: string;
  path: string;
  rootName: string;
  rootKind: string;
  sceneName: string;
  category: 'SAVE_DATA' | 'GAME_LOGIC' | 'UI_DISPLAY' | string;
  priorityScore: number;
  specialKind: '' | 'OBSCURED' | 'REACTIVE' | string;
  valueType: string;
  hasSetter: boolean;
  isFrozen: boolean;
  value: string;
  previousValue: string;
}

export interface StatMethodInfo {
  name: string;
  returnType: string;
  parameters: Array<{ name: string; type: string }>;
}

export interface ConnectedGameStatus {
  gameId: string;
  connected: boolean;
  productName: string;
  companyName: string;
  unityVersion: string;
  backend: string;
  arch: string;
  persistentDataPath: string;
  scene: string;
  cachedCount: number;
  hookedCount: number;
  translatedCount: number;
  frozenCount: number;
  translationEnabled: boolean;
  unmosaicEnabled?: boolean;
  unmosaicCount?: number;
  activePatchCount?: number;
  timeScale?: number;
}

export type HarmonyPatchAction =
  | 'skip'
  | 'return_true'
  | 'return_false'
  | 'return_const'
  | 'multiply_arg0'
  | 'multiply_result';

export interface HarmonyPatchRuleRecord {
  methodKey: string;
  assemblyName: string;
  typeName: string;
  methodName: string;
  returnType: string;
  paramSignature: string;
  action: HarmonyPatchAction;
  numericValue: number;
  onlyPositive: boolean;
  hitCount?: number;
}

export interface MethodCatalogItem {
  methodKey: string;
  assemblyName: string;
  typeName: string;
  shortTypeName: string;
  methodName: string;
  returnType: string;
  paramSignature: string;
  isStatic: boolean;
  suggestedAction: HarmonyPatchAction;
  suggestedValue: number;
  supportedActions: HarmonyPatchAction[];
  activePatch?: HarmonyPatchRuleRecord | null;
}

export interface MethodSearchResponse {
  methods: MethodCatalogItem[];
  activePatches: HarmonyPatchRuleRecord[];
  timeScale: number;
  elapsedMs: number;
}

export interface SaveFileInfo {
  path: string;
  relativePath: string;
  size: number;
  modifiedAt: string;
  format:
    | 'json'
    | 'gzip-json'
    | 'header-gzip-json'
    | 'base64-json'
    | 'zlib-json'
    | 'xor-json'
    | 'es3-encrypted'
    | 'xml'
    | 'text'
    | 'binary';
  editable: boolean;
}

export interface Es3KeyRecord {
  password: string;
  source: string;
  updatedAt: string;
}

export interface SaveReadResult {
  format: SaveFileInfo['format'];
  content: string;
  es3Decrypted?: boolean;
  es3Password?: string;
  es3Compressed?: boolean;
  es3KeySource?: string;
  es3CandidatePossible?: boolean;
  xorKey?: number;
  zlibKind?: 'zlib' | 'deflate' | 'brotli';
  base64Gzip?: boolean;
  binarySerializer?: string;
}

export interface SaveBackupInfo {
  id: string;
  originalPath: string;
  backupPath: string;
  createdAt: string;
  size: number;
}

export interface PlayerPrefEntry {
  rawKey: string;
  key: string;
  regType: string;
  valueType: 'int' | 'float' | 'string' | 'binary';
  value: string;
}

export interface UncensorPatchSummary {
  id: string;
  patchName: string;
  installedAt: string;
  totalFiles: number;
  overwrittenCount: number;
  addedCount: number;
}

export interface RuntimeStatusInfo {
  monoX64Ready: boolean;
  monoX86Ready: boolean;
  il2cppX64Ready: boolean;
  il2cppX86Ready: boolean;
  monoPluginBuilt: boolean;
  il2cppPluginBuilt: boolean;
}
