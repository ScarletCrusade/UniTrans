import React, { useEffect, useState } from 'react';
import {
  Save,
  Zap,
  CheckCircle2,
  XCircle,
  RefreshCw,
  Globe,
  Cpu,
  Sparkles,
  ListFilter,
  Info,
  ShieldAlert,
  ExternalLink,
  FolderOpen,
  HardDrive,
} from 'lucide-react';
import { AppMetaInfo, AppSettings, TranslationProviderId } from '../../shared/types';
import { I18nKey, useI18n } from '../i18n/translations';

interface Props {
  settings: AppSettings;
  appInfo: AppMetaInfo;
  onSaveSettings: (next: AppSettings) => Promise<void>;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const PROVIDER_META: Array<{
  id: TranslationProviderId;
  name: string;
  groupKey: I18nKey;
  needsKey: boolean;
  needsBaseUrl: boolean;
  needsModel: boolean;
  hintKey: I18nKey;
}> = [
  { id: 'google_free', name: 'Google Translate Free', groupKey: 'groupFree', needsKey: false, needsBaseUrl: false, needsModel: false, hintKey: 'hintGoogle' },
  { id: 'bing_free', name: 'Bing / Edge Translate Free', groupKey: 'groupFree', needsKey: false, needsBaseUrl: false, needsModel: false, hintKey: 'hintBing' },
  { id: 'gemini', name: 'Google Gemini API', groupKey: 'groupCloudAi', needsKey: true, needsBaseUrl: true, needsModel: true, hintKey: 'hintGemini' },
  { id: 'openai', name: 'OpenAI / OpenRouter / DeepSeek', groupKey: 'groupCloudAi', needsKey: true, needsBaseUrl: true, needsModel: true, hintKey: 'hintOpenai' },
  { id: 'claude', name: 'Anthropic Claude API', groupKey: 'groupCloudAi', needsKey: true, needsBaseUrl: true, needsModel: true, hintKey: 'hintClaude' },
  { id: 'deepl', name: 'DeepL API (Free / Pro)', groupKey: 'groupMachineApi', needsKey: true, needsBaseUrl: false, needsModel: false, hintKey: 'hintDeepl' },
  { id: 'ollama', name: 'Ollama (Local Offline)', groupKey: 'groupLocalAi', needsKey: false, needsBaseUrl: true, needsModel: true, hintKey: 'hintOllama' },
  { id: 'lmstudio', name: 'LM Studio (Local Offline)', groupKey: 'groupLocalAi', needsKey: false, needsBaseUrl: true, needsModel: true, hintKey: 'hintLmstudio' },
  { id: 'sakura', name: 'SakuraLLM (VN / LN)', groupKey: 'groupLocalAi', needsKey: false, needsBaseUrl: true, needsModel: true, hintKey: 'hintSakura' },
];

export const SettingsPage: React.FC<Props> = ({ settings, appInfo, onSaveSettings, onNotify }) => {
  const { t, lang } = useI18n();
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [testing, setTesting] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [testResult, setTestResult] = useState<{ ok: boolean; sample?: string; latencyMs: number; error?: string } | null>(null);

  useEffect(() => {
    setDraft((prev) => ({ ...prev, uiLanguage: lang }));
  }, [lang]);

  const activeMeta = PROVIDER_META.find((p) => p.id === draft.activeProvider) || PROVIDER_META[0];
  const activeCfg = draft.providers[draft.activeProvider];
  const supportsFetchModels = ['gemini', 'openai', 'ollama', 'lmstudio', 'sakura'].includes(draft.activeProvider);
  const isOfflineProvider = ['ollama', 'lmstudio', 'sakura'].includes(draft.activeProvider);

  const handleFetchModels = async () => {
    setFetchingModels(true);
    try {
      const res = await window.unitrans.listProviderModels(draft.activeProvider, draft);
      if (res.ok && res.models.length > 0) {
        setAvailableModels(res.models);
        onNotify(`Loaded ${res.models.length} models for ${activeMeta.name}.`, 'success');
      } else {
        setAvailableModels([]);
        onNotify(res.error || 'No models found.', 'error');
      }
    } catch (err: any) {
      onNotify(err?.message || 'Failed to load models.', 'error');
    } finally {
      setFetchingModels(false);
    }
  };

  const updateProviderField = (field: 'apiKey' | 'baseUrl' | 'model' | 'temperature', value: any) => {
    setDraft((prev) => ({
      ...prev,
      providers: {
        ...prev.providers,
        [prev.activeProvider]: {
          ...prev.providers[prev.activeProvider],
          [field]: value,
        },
      },
    }));
  };

  const handleSave = async () => {
    await onSaveSettings(draft);
    onNotify('Settings saved!', 'success');
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await window.unitrans.testProvider(draft.activeProvider, draft);
      setTestResult(res);
    } catch (err: any) {
      setTestResult({ ok: false, latencyMs: 0, error: err?.message || 'Test failed.' });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-5 max-w-5xl">
      <div className="glass-card rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Globe className="h-4 w-4 text-accent-400" />
            {t('langAndIpcTitle')}
          </h2>
          <button onClick={handleSave} className="btn-primary text-xs">
            <Save className="h-4 w-4" />
            {t('saveSettingsBtn')}
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <div>
            <label className="block text-xs text-slate-400 mb-1">{t('sourceLangLabel')}</label>
            <select
              value={draft.sourceLang}
              onChange={(e) => setDraft({ ...draft, sourceLang: e.target.value })}
              className="input-dark"
            >
              <option value="auto">{t('langAuto')}</option>
              <option value="ja">{t('langJa')}</option>
              <option value="en">{t('langEn')}</option>
              <option value="zh">{t('langZh')}</option>
              <option value="ko">{t('langKo')}</option>
              <option value="ru">{t('langRu')}</option>
              <option value="pt">{t('langPt')}</option>
              <option value="vi">{t('langVi')}</option>
              <option value="th">{t('langTh')}</option>
              <option value="id">{t('langId')}</option>
              <option value="ms">{t('langMs')}</option>
              <option value="tl">{t('langTl')}</option>
              <option value="my">{t('langMy')}</option>
              <option value="km">{t('langKm')}</option>
              <option value="lo">{t('langLo')}</option>
            </select>
          </div>

          <div>
            <label className="block text-xs text-slate-400 mb-1">{t('targetLangLabel')}</label>
            <select
              value={draft.targetLang}
              onChange={(e) => setDraft({ ...draft, targetLang: e.target.value })}
              className="input-dark"
            >
              <option value="vi">{t('langVi')}</option>
              <option value="en">{t('langEn')}</option>
              <option value="th">{t('langTh')}</option>
              <option value="id">{t('langId')}</option>
              <option value="ms">{t('langMs')}</option>
              <option value="tl">{t('langTl')}</option>
              <option value="my">{t('langMy')}</option>
              <option value="km">{t('langKm')}</option>
              <option value="lo">{t('langLo')}</option>
              <option value="ko">{t('langKo')}</option>
              <option value="ru">{t('langRu')}</option>
              <option value="pt">{t('langPt')}</option>
              <option value="zh">{t('langZh')}</option>
              <option value="ja">{t('langJa')}</option>
            </select>
          </div>

          <div>
            <label className="block text-xs text-slate-400 mb-1">{t('batchSizeLabel')}</label>
            <input
              type="number"
              min={1}
              max={50}
              value={draft.batchSize}
              onChange={(e) => setDraft({ ...draft, batchSize: Math.max(1, Math.min(50, Number(e.target.value) || 20)) })}
              className="input-dark"
            />
          </div>

          <div>
            <label className="block text-xs text-slate-400 mb-1">{t('ipcPortInputLabel')}</label>
            <input
              type="number"
              value={draft.ipcPort}
              onChange={(e) => setDraft({ ...draft, ipcPort: Number(e.target.value) || 39555 })}
              className="input-dark font-mono"
            />
          </div>
        </div>

        <p className="text-[11px] text-slate-400">{t('batchHint')}</p>
      </div>

      {/* Provider Selector Grid */}
      <div className="glass-card rounded-xl p-5 space-y-4">
        <h2 className="text-sm font-bold text-white flex items-center gap-2">
          <Cpu className="h-4 w-4 text-accent-400" />
          {t('chooseEngineTitle')}
        </h2>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          {PROVIDER_META.map((p) => {
            const selected = draft.activeProvider === p.id;
            return (
              <button
                key={p.id}
                onClick={() => {
                  setDraft({ ...draft, activeProvider: p.id });
                  setTestResult(null);
                  setAvailableModels([]);
                }}
                className={`text-left rounded-xl border p-3 transition ${
                  selected
                    ? 'border-accent-400 bg-accent-500/20 ring-1 ring-accent-500/50'
                    : 'border-slate-800 bg-surface-950/60 hover:border-slate-600'
                }`}
              >
                <div className="text-[10px] font-semibold uppercase tracking-wider text-accent-400">
                  {t(p.groupKey)}
                </div>
                <div className="mt-0.5 text-sm font-bold text-white">{p.name}</div>
                <div className="mt-1 text-xs text-slate-400 line-clamp-2">{t(p.hintKey)}</div>
              </button>
            );
          })}
        </div>

        <div className="rounded-xl border border-slate-800 bg-surface-950/70 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold text-white">
              {t('configForLabel')}: {activeMeta.name}
            </span>
            <div className="flex items-center gap-2">
              {supportsFetchModels && (
                <button disabled={fetchingModels} onClick={handleFetchModels} className="btn-secondary text-xs py-1.5">
                  {fetchingModels ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <ListFilter className="h-3.5 w-3.5 text-sky-400" />}
                  {t('fetchModelsBtn')}
                </button>
              )}
              <button disabled={testing} onClick={handleTest} className="btn-secondary text-xs py-1.5">
                {testing ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5 text-amber-400" />}
                {t('testTranslationBtn')}
              </button>
            </div>
          </div>

          {isOfflineProvider && (
            <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 p-3 text-xs text-sky-100 flex items-start gap-2">
              <Info className="h-4 w-4 shrink-0 text-sky-400 mt-0.5" />
              <div>
                <div className="font-semibold text-sky-300">{t('offlineGuideTitle')}</div>
                <div className="mt-1 text-slate-200 leading-relaxed">
                  {draft.activeProvider === 'ollama'
                    ? t('offlineGuideOllama')
                    : draft.activeProvider === 'lmstudio'
                    ? t('offlineGuideLmStudio')
                    : t('offlineGuideSakura')}
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {activeMeta.needsKey && (
              <div>
                <label className="block text-xs text-slate-400 mb-1">{t('apiKeyLabel')}</label>
                <input
                  type="password"
                  value={activeCfg.apiKey}
                  onChange={(e) => updateProviderField('apiKey', e.target.value)}
                  placeholder={t('apiKeyPlaceholder')}
                  className="input-dark font-mono"
                />
              </div>
            )}

            {activeMeta.needsBaseUrl && (
              <div>
                <label className="block text-xs text-slate-400 mb-1">{t('baseUrlLabel')}</label>
                <input
                  value={activeCfg.baseUrl}
                  onChange={(e) => updateProviderField('baseUrl', e.target.value)}
                  className="input-dark font-mono"
                />
              </div>
            )}

            {activeMeta.needsModel && (
              <div>
                <label className="block text-xs text-slate-400 mb-1">{t('modelNameLabel')}</label>
                {availableModels.length > 0 ? (
                  <select
                    value={activeCfg.model}
                    onChange={(e) => updateProviderField('model', e.target.value)}
                    className="input-dark font-mono"
                  >
                    {!availableModels.includes(activeCfg.model) && (
                      <option value={activeCfg.model}>{activeCfg.model}</option>
                    )}
                    {availableModels.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    value={activeCfg.model}
                    onChange={(e) => updateProviderField('model', e.target.value)}
                    className="input-dark font-mono"
                  />
                )}
              </div>
            )}

            {activeMeta.needsModel && (
              <div>
                <label className="block text-xs text-slate-400 mb-1">
                  Temperature ({activeCfg.temperature})
                </label>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={activeCfg.temperature}
                  onChange={(e) => updateProviderField('temperature', parseFloat(e.target.value))}
                  className="w-full accent-accent-500 mt-2"
                />
              </div>
            )}
          </div>

          {testResult && (
            <div
              className={`rounded-lg border p-3 text-xs flex items-start gap-2.5 ${
                testResult.ok
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                  : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400 mt-0.5" />
              ) : (
                <XCircle className="h-4 w-4 shrink-0 text-rose-400 mt-0.5" />
              )}
              <div>
                {testResult.ok ? (
                  <>
                    <div>
                      <b>{t('testSuccess')} ({testResult.latencyMs}ms)!</b> {t('testOrigLabel')}: <code>おはようございます、先輩！</code>
                    </div>
                    <div className="mt-1 text-white font-medium">{t('testOutLabel')}: {testResult.sample}</div>
                  </>
                ) : (
                  <div>
                    <b>{t('testFailLabel')}:</b> {testResult.error}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* AI System Prompt Presets */}
      <div className="glass-card rounded-xl p-5 space-y-3">
        <h2 className="text-sm font-bold text-white flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-accent-400" />
          {t('promptStyleTitle')}
        </h2>

        <div className="flex flex-wrap gap-2">
          {(
            [
              { id: 'r18_vn_vi', labelKey: 'promptR18Vi' as I18nKey },
              { id: 'natural_vi', labelKey: 'promptNaturalVi' as I18nKey },
              { id: 'natural_en', labelKey: 'promptNaturalEn' as I18nKey },
              { id: 'literal', labelKey: 'promptLiteral' as I18nKey },
              { id: 'custom', labelKey: 'promptCustom' as I18nKey },
            ] as const
          ).map((preset) => (
            <button
              key={preset.id}
              onClick={() => setDraft({ ...draft, promptPreset: preset.id })}
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                draft.promptPreset === preset.id
                  ? 'border-accent-400 bg-accent-500/25 text-white'
                  : 'border-slate-700 bg-surface-900 text-slate-300 hover:border-slate-500'
              }`}
            >
              {t(preset.labelKey)}
            </button>
          ))}
        </div>

        {draft.promptPreset === 'custom' && (
          <textarea
            rows={5}
            value={draft.customPrompt}
            onChange={(e) => setDraft({ ...draft, customPrompt: e.target.value })}
            className="input-dark text-xs leading-relaxed"
          />
        )}
      </div>

      {/* About, Version, Author & Anti-Scam Free Notice */}
      <div className="glass-card rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Info className="h-4 w-4 text-accent-400" />
            {t('aboutSectionTitle')}
          </h2>
          <button
            onClick={() => window.unitrans?.openExternal?.(appInfo.repoUrl)}
            className="btn-secondary text-xs py-1.5"
          >
            <ExternalLink className="h-3.5 w-3.5 text-accent-400" />
            {t('aboutOfficialGithub')}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="rounded-lg border border-slate-800 bg-surface-950/70 p-3">
            <div className="text-slate-400">{t('aboutVersionLabel')}</div>
            <div className="mt-1 font-mono text-sm font-bold text-accent-300">v{appInfo.version}</div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-surface-950/70 p-3">
            <div className="text-slate-400">{t('aboutAuthorLabel')}</div>
            <div className="mt-1 text-sm font-bold text-white">{appInfo.author}</div>
          </div>
          <div className="rounded-lg border border-slate-800 bg-surface-950/70 p-3">
            <div className="text-slate-400">{t('aboutLicenseLabel')}</div>
            <div className="mt-1 text-sm font-semibold text-emerald-300">MIT • {t('aboutFreeTitle')}</div>
          </div>
        </div>

        {appInfo.dataDir && (
          <div className="rounded-xl border border-slate-800 bg-surface-950/70 p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-slate-300 flex items-center gap-1.5">
                  <HardDrive className="h-3.5 w-3.5 text-emerald-400" />
                  {t('aboutDataDirLabel')}
                </span>
                <span className="rounded bg-emerald-500/15 border border-emerald-500/35 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                  {appInfo.storageMode === 'portable'
                    ? t('storagePortableBadge')
                    : t('storagePersistentBadge')}
                </span>
              </div>
              <div className="mt-1 truncate font-mono text-[11px] text-slate-400" title={appInfo.dataDir}>
                {appInfo.dataDir}
              </div>
            </div>
            <button
              onClick={() => window.unitrans?.openDataDir?.()}
              className="btn-secondary text-xs py-1.5 shrink-0"
            >
              <FolderOpen className="h-3.5 w-3.5 text-emerald-400" />
              {t('openDataDirBtn')}
            </button>
          </div>
        )}

        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 flex items-start gap-2.5 text-xs text-amber-100">
          <ShieldAlert className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
          <div className="leading-relaxed">
            <div className="font-bold text-amber-300">{t('aboutFreeTitle')}</div>
            <div className="mt-0.5">{t('aboutScamWarning')}</div>
          </div>
        </div>
      </div>
    </div>
  );
};
