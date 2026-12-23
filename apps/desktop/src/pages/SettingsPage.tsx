import React, { useState } from 'react';
import { Save, Zap, CheckCircle2, XCircle, RefreshCw, Globe, Cpu, Sparkles } from 'lucide-react';
import { AppSettings, TranslationProviderId } from '../../shared/types';

interface Props {
  settings: AppSettings;
  onSaveSettings: (next: AppSettings) => Promise<void>;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const PROVIDER_META: Array<{
  id: TranslationProviderId;
  name: string;
  group: 'Miễn phí' | 'AI Cloud API' | 'API Dịch thuật' | 'AI Offline (Không kiểm duyệt R18)';
  needsKey: boolean;
  needsBaseUrl: boolean;
  needsModel: boolean;
  hint: string;
}> = [
  { id: 'google_free', name: 'Google Translate Free', group: 'Miễn phí', needsKey: false, needsBaseUrl: false, needsModel: false, hint: 'Dùng ngay lập tức, không cần API key.' },
  { id: 'bing_free', name: 'Bing / Edge Translate Free', group: 'Miễn phí', needsKey: false, needsBaseUrl: false, needsModel: false, hint: 'Hỗ trợ dịch hàng loạt nhanh, không cần key.' },
  { id: 'gemini', name: 'Google Gemini API', group: 'AI Cloud API', needsKey: true, needsBaseUrl: true, needsModel: true, hint: 'Nhanh, rẻ, hiểu ngữ cảnh VN cực tốt (gemini-2.0-flash).' },
  { id: 'openai', name: 'OpenAI / OpenRouter / DeepSeek', group: 'AI Cloud API', needsKey: true, needsBaseUrl: true, needsModel: true, hint: 'Đổi Base URL sang OpenRouter hoặc DeepSeek để dùng model không kiểm duyệt.' },
  { id: 'claude', name: 'Anthropic Claude API', group: 'AI Cloud API', needsKey: true, needsBaseUrl: true, needsModel: true, hint: 'Văn phong tiếng Việt tự nhiên, sắc thái nhân vật tốt.' },
  { id: 'deepl', name: 'DeepL API (Free / Pro)', group: 'API Dịch thuật', needsKey: true, needsBaseUrl: false, needsModel: false, hint: 'Tự nhận diện key Free (:fx) và Pro.' },
  { id: 'ollama', name: 'Ollama (Local Offline)', group: 'AI Offline (Không kiểm duyệt R18)', needsKey: false, needsBaseUrl: true, needsModel: true, hint: 'Chạy 100% trên máy (VD: qwen2.5:7b, gemma2, llama3), không kiểm duyệt R18.' },
  { id: 'lmstudio', name: 'LM Studio (Local Offline)', group: 'AI Offline (Không kiểm duyệt R18)', needsKey: false, needsBaseUrl: true, needsModel: true, hint: 'Kết nối local server http://127.0.0.1:1234/v1.' },
  { id: 'sakura', name: 'SakuraLLM (Chuyên VN Nhật)', group: 'AI Offline (Không kiểm duyệt R18)', needsKey: false, needsBaseUrl: true, needsModel: true, hint: 'Model chuyên dịch Light Novel / Galgame / R18 Nhật.' },
];

export const SettingsPage: React.FC<Props> = ({ settings, onSaveSettings, onNotify }) => {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; sample?: string; latencyMs: number; error?: string } | null>(null);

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
    onNotify('Đã lưu cấu hình bộ máy dịch & kết nối!', 'success');
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await window.unitrans.testProvider(draft.activeProvider, draft);
      setTestResult(res);
    } catch (err: any) {
      setTestResult({ ok: false, latencyMs: 0, error: err?.message || 'Test thất bại.' });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-5 max-w-5xl">
      {/* Language & Global IPC */}
      <div className="glass-card rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Globe className="h-4 w-4 text-accent-400" />
            Ngôn ngữ Dịch & Cổng Kết Nối Game (IPC)
          </h2>
          <button onClick={handleSave} className="btn-primary text-xs">
            <Save className="h-4 w-4" />
            Lưu Cài Đặt
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Ngôn ngữ gốc (Game)</label>
            <select
              value={draft.sourceLang}
              onChange={(e) => setDraft({ ...draft, sourceLang: e.target.value })}
              className="input-dark"
            >
              <option value="ja">Tiếng Nhật (Japanese)</option>
              <option value="en">Tiếng Anh (English)</option>
              <option value="zh">Tiếng Trung (Chinese)</option>
              <option value="ko">Tiếng Hàn (Korean)</option>
              <option value="auto">Tự động phát hiện</option>
            </select>
          </div>

          <div>
            <label className="block text-xs text-slate-400 mb-1">Ngôn ngữ đích</label>
            <select
              value={draft.targetLang}
              onChange={(e) => setDraft({ ...draft, targetLang: e.target.value })}
              className="input-dark"
            >
              <option value="vi">Tiếng Việt (Vietnamese)</option>
              <option value="en">Tiếng Anh (English)</option>
              <option value="zh">Tiếng Trung (Chinese)</option>
              <option value="ko">Tiếng Hàn (Korean)</option>
            </select>
          </div>

          <div>
            <label className="block text-xs text-slate-400 mb-1">Số câu mỗi đợt dịch (Batch)</label>
            <input
              type="number"
              min={1}
              max={25}
              value={draft.batchSize}
              onChange={(e) => setDraft({ ...draft, batchSize: Number(e.target.value) || 8 })}
              className="input-dark"
            />
          </div>

          <div>
            <label className="block text-xs text-slate-400 mb-1">Cổng IPC (127.0.0.1)</label>
            <input
              type="number"
              value={draft.ipcPort}
              onChange={(e) => setDraft({ ...draft, ipcPort: Number(e.target.value) || 39555 })}
              className="input-dark font-mono"
            />
          </div>
        </div>
      </div>

      {/* Provider Selector Grid */}
      <div className="glass-card rounded-xl p-5 space-y-4">
        <h2 className="text-sm font-bold text-white flex items-center gap-2">
          <Cpu className="h-4 w-4 text-accent-400" />
          Chọn Bộ Máy Dịch (9 Engine: Miễn phí, Cloud AI, DeepL, AI Offline)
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
                  {p.group}
                </div>
                <div className="mt-0.5 text-sm font-bold text-white">{p.name}</div>
                <div className="mt-1 text-xs text-slate-400 line-clamp-2">{p.hint}</div>
              </button>
            );
          })}
        </div>

        {/* Selected Provider Details */}
        <div className="rounded-xl border border-slate-800 bg-surface-950/70 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-white">Cấu hình: {activeMeta.name}</span>
            <button disabled={testing} onClick={handleTest} className="btn-secondary text-xs py-1.5">
              {testing ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5 text-amber-400" />}
              Kiểm tra dịch thử (Test)
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {activeMeta.needsKey && (
              <div>
                <label className="block text-xs text-slate-400 mb-1">API Key</label>
                <input
                  type="password"
                  value={activeCfg.apiKey}
                  onChange={(e) => updateProviderField('apiKey', e.target.value)}
                  placeholder="Nhập API Key..."
                  className="input-dark font-mono"
                />
              </div>
            )}

            {activeMeta.needsBaseUrl && (
              <div>
                <label className="block text-xs text-slate-400 mb-1">Endpoint Base URL</label>
                <input
                  value={activeCfg.baseUrl}
                  onChange={(e) => updateProviderField('baseUrl', e.target.value)}
                  className="input-dark font-mono"
                />
              </div>
            )}

            {activeMeta.needsModel && (
              <div>
                <label className="block text-xs text-slate-400 mb-1">Tên Model</label>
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
                      <b>Thành công ({testResult.latencyMs}ms)!</b> Câu gốc: <code>おはようございます、先輩！</code>
                    </div>
                    <div className="mt-1 text-white font-medium">Kết quả dịch: {testResult.sample}</div>
                  </>
                ) : (
                  <div>
                    <b>Lỗi kết nối:</b> {testResult.error}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* AI System Prompt Presets (R18 / VN friendly) */}
      <div className="glass-card rounded-xl p-5 space-y-3">
        <h2 className="text-sm font-bold text-white flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-accent-400" />
          Phong cách dịch AI (System Prompt)
        </h2>

        <div className="flex flex-wrap gap-2">
          {(
            [
              { id: 'r18_vn_vi', label: 'VN / R18 Tiếng Việt tự nhiên (Không làm nhạt)' },
              { id: 'natural_vi', label: 'Tiếng Việt chuẩn mượt mà' },
              { id: 'natural_en', label: 'Natural English VN/R18' },
              { id: 'literal', label: 'Dịch sát nghĩa' },
              { id: 'custom', label: 'Tùy chỉnh Prompt riêng' },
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
              {preset.label}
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
