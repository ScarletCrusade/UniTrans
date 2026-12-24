import React, { useEffect, useState } from 'react';
import { Save, Zap, CheckCircle2, XCircle, RefreshCw, Globe, Cpu, Sparkles } from 'lucide-react';
import { AppSettings, TranslationProviderId, UiLanguage } from '../../shared/types';
import { I18nKey, UI_LANGUAGE_OPTIONS, useI18n } from '../i18n/translations';

interface Props {
  settings: AppSettings;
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

export const SettingsPage: React.FC<Props> = ({ settings, onSaveSettings, onNotify }) => {
  const { t, lang, setLang } = useI18n();
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; sample?: string; latencyMs: number; error?: string } | null>(null);

  useEffect(() => {
    setDraft((prev) => ({ ...prev, uiLanguage: lang }));
  }, [lang]);

  const activeMeta = PROVIDER_META.find((p) => p.id === draft.activeProvider) || PROVIDER_META[0];
  const activeCfg = draft.providers[draft.activeProvider];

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

        <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
          <div>
            <label className="block text-xs text-slate-400 mb-1">{t('uiLanguageLabel')}</label>
            <select
              value={draft.uiLanguage || lang}
              onChange={(e) => {
                const nextLang = e.target.value as UiLanguage;
                setDraft({ ...draft, uiLanguage: nextLang });
                setLang(nextLang);
              }}
              className="input-dark"
            >
              {UI_LANGUAGE_OPTIONS.map((opt) => (
                <option key={opt.code} value={opt.code}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs text-slate-400 mb-1">{t('sourceLangLabel')}</label>
            <select
              value={draft.sourceLang}
              onChange={(e) => setDraft({ ...draft, sourceLang: e.target.value })}
              className="input-dark"
            >
              <option value="ja">{t('langJa')}</option>
              <option value="en">{t('langEn')}</option>
              <option value="zh">{t('langZh')}</option>
              <option value="ko">{t('langKo')}</option>
              <option value="auto">{t('langAuto')}</option>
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
              <option value="zh">{t('langZh')}</option>
              <option value="ko">{t('langKo')}</option>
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
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-white">
              {t('configForLabel')}: {activeMeta.name}
            </span>
            <button disabled={testing} onClick={handleTest} className="btn-secondary text-xs py-1.5">
              {testing ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5 text-amber-400" />}
              {t('testTranslationBtn')}
            </button>
          </div>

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
                <input
                  value={activeCfg.model}
                  onChange={(e) => updateProviderField('model', e.target.value)}
                  className="input-dark font-mono"
                />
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
    </div>
  );
};
