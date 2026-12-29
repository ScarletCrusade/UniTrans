import React, { useEffect, useState } from 'react';
import {
  ScanText,
  Crop,
  Play,
  Square,
  Eye,
  EyeOff,
  Lock,
  Unlock,
  Camera,
  RefreshCw,
  Trash2,
  Copy,
  ExternalLink,
  ShieldCheck,
  Sparkles,
  Keyboard,
} from 'lucide-react';
import {
  AppSettings,
  OcrConfig,
  OcrHistoryEntry,
  OcrLanguageInfo,
  OcrStatusInfo,
} from '../../shared/types';
import { useI18n } from '../i18n/translations';

interface Props {
  selectedGameId: string;
  settings: AppSettings | null;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

export const ScreenOcrPage: React.FC<Props> = ({ selectedGameId, settings, onNotify }) => {
  const { t } = useI18n();
  const [config, setConfig] = useState<OcrConfig | null>(null);
  const [status, setStatus] = useState<OcrStatusInfo | null>(null);
  const [history, setHistory] = useState<OcrHistoryEntry[]>([]);
  const [languages, setLanguages] = useState<OcrLanguageInfo[]>([]);
  const [loadingLangs, setLoadingLangs] = useState(false);
  const [capturing, setCapturing] = useState(false);

  const loadLangs = async () => {
    if (!window.unitrans?.listOcrLanguages) return;
    setLoadingLangs(true);
    try {
      const list = await window.unitrans.listOcrLanguages();
      setLanguages(list || []);
    } catch (err: any) {
      onNotify(err?.message || 'Failed to query Windows OCR languages.', 'error');
    } finally {
      setLoadingLangs(false);
    }
  };

  useEffect(() => {
    if (!window.unitrans?.getOcrState) return;
    window.unitrans.getOcrState().then((res: any) => {
      if (res?.config) setConfig(res.config);
      if (res?.status) setStatus(res.status);
      if (res?.history) setHistory(res.history);
    });
    loadLangs();

    const unsubs = [
      window.unitrans.onEvent('ocr:status', (st: OcrStatusInfo) => {
        setStatus(st);
      }),
      window.unitrans.onEvent('ocr:result', (entry: OcrHistoryEntry) => {
        setHistory((prev) => [entry, ...prev.filter((h) => h.original !== entry.original)].slice(0, 60));
      }),
    ];
    return () => unsubs.forEach((u) => u());
  }, []);

  useEffect(() => {
    if (window.unitrans?.setOcrActiveGame) {
      window.unitrans.setOcrActiveGame(selectedGameId || '').catch(() => {});
    }
  }, [selectedGameId]);

  const updateConfig = async (patch: Partial<OcrConfig>) => {
    if (!window.unitrans?.saveOcrConfig) return;
    const res = await window.unitrans.saveOcrConfig(patch);
    if (res?.config) setConfig(res.config);
    if (res?.status) setStatus(res.status);
  };

  const handleSelectRegion = async () => {
    try {
      const res = await window.unitrans.selectOcrRegion();
      if (res?.config) setConfig(res.config);
      if (res?.status) setStatus(res.status);
      if (!res?.canceled && res?.region) {
        onNotify(
          `OCR region set: ${res.region.width} × ${res.region.height} at (${res.region.x}, ${res.region.y})`,
          'success'
        );
      }
    } catch (err: any) {
      onNotify(err?.message || 'Failed to select OCR region.', 'error');
    }
  };

  const handlePresetRegion = async (preset: 'bottom_dialogue' | 'center' | 'full_bottom') => {
    try {
      const res = await window.unitrans.setOcrPresetRegion(preset);
      if (res?.config) setConfig(res.config);
      if (res?.status) setStatus(res.status);
      onNotify('Applied quick OCR region preset & opened subtitle overlay.', 'success');
    } catch (err: any) {
      onNotify(err?.message || 'Failed to set preset region.', 'error');
    }
  };

  const handleCaptureNow = async () => {
    setCapturing(true);
    try {
      const res = await window.unitrans.captureOcrNow();
      if (res?.status) setStatus(res.status);
      if (res?.history) setHistory(res.history);
      if (!res?.entry) {
        onNotify('No readable text detected inside the selected region.', 'info');
      }
    } catch (err: any) {
      onNotify(err?.message || 'Screen OCR capture failed.', 'error');
    } finally {
      setCapturing(false);
    }
  };

  const handleToggleAuto = async () => {
    try {
      const st = await window.unitrans.toggleOcrAuto();
      setStatus(st);
      onNotify(st.autoRunning ? 'Screen OCR Auto-Translate started!' : 'Screen OCR Auto-Translate stopped.', 'info');
    } catch (err: any) {
      onNotify(err?.message || 'Select an OCR region first.', 'error');
    }
  };

  const handleToggleOverlay = async () => {
    const st = await window.unitrans.toggleOcrOverlay();
    setStatus(st);
  };

  const handleClearHistory = async () => {
    const res = await window.unitrans.clearOcrHistory();
    setHistory(res?.history || []);
    if (res?.status) setStatus(res.status);
  };

  const copyText = (text: string) => {
    navigator.clipboard?.writeText(text).then(() => onNotify('Copied to clipboard.', 'success')).catch(() => {});
  };

  const region = config?.region || status?.region;
  const autoRunning = Boolean(status?.autoRunning);
  const overlayVisible = Boolean(status?.overlayVisible);
  const clickThrough = Boolean(config?.clickThrough ?? status?.clickThrough);

  return (
    <div className="space-y-5">
      {/* Hero Banner */}
      <div className="glass-card rounded-2xl border border-accent-500/35 bg-gradient-to-br from-accent-950/35 via-surface-900/90 to-sky-950/25 p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-accent-500/20 border border-accent-500/40 px-2 py-0.5 text-xs font-bold text-accent-300">
                <ScanText className="h-3.5 w-3.5" />
                ZERO-PNG WINRT OCR (~10ms)
              </span>
              <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 border border-emerald-500/35 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                <ShieldCheck className="h-3 w-3" />
                Zero Injection • Safe for Protected / Non-Unity Games
              </span>
            </div>
            <h2 className="text-lg font-bold text-white">{t('ocrBannerTitle')}</h2>
            <p className="text-xs leading-relaxed text-slate-300">{t('ocrBannerDesc')}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button onClick={handleSelectRegion} className="btn-primary">
              <Crop className="h-4 w-4" />
              {t('ocrSelectRegionBtn')}
            </button>
            <button
              disabled={capturing || !region}
              onClick={handleCaptureNow}
              className="btn-secondary disabled:opacity-50"
            >
              {capturing ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Camera className="h-4 w-4 text-sky-400" />}
              {t('ocrCaptureNowBtn')}
            </button>
            <button
              disabled={!region}
              onClick={handleToggleAuto}
              className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition disabled:opacity-50 ${
                autoRunning
                  ? 'bg-rose-500/25 border border-rose-400/50 text-rose-200 hover:bg-rose-500/35'
                  : 'bg-emerald-500/20 border border-emerald-400/45 text-emerald-200 hover:bg-emerald-500/30'
              }`}
            >
              {autoRunning ? <Square className="h-4 w-4" /> : <Play className="h-4 w-4" />}
              {autoRunning ? t('ocrStopAutoBtn') : t('ocrStartAutoBtn')}
            </button>
          </div>
        </div>

        {/* Overlay Controls & Region Status Bar */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 pt-3.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <button onClick={handleToggleOverlay} className="btn-secondary py-1.5 text-xs">
              {overlayVisible ? <EyeOff className="h-3.5 w-3.5 text-amber-400" /> : <Eye className="h-3.5 w-3.5 text-emerald-400" />}
              {overlayVisible ? t('ocrHideOverlayBtn') : t('ocrShowOverlayBtn')}
            </button>
            <button
              onClick={() => updateConfig({ clickThrough: !clickThrough })}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                clickThrough
                  ? 'border-amber-500/45 bg-amber-500/15 text-amber-200'
                  : 'border-slate-700 bg-surface-900 text-slate-300 hover:border-slate-500'
              }`}
            >
              {clickThrough ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
              {clickThrough ? t('ocrUnlockOverlayBtn') : t('ocrLockOverlayBtn')}
            </button>

            <span className="h-4 w-px bg-slate-800 mx-1" />
            <span className="text-slate-400">{t('ocrQuickPresetLabel')}:</span>
            <button
              onClick={() => handlePresetRegion('bottom_dialogue')}
              className="rounded-lg border border-slate-700/80 bg-surface-950/70 px-2.5 py-1 text-[11px] text-slate-300 hover:border-accent-400 hover:text-white transition"
            >
              {t('ocrPresetDialogue')}
            </button>
            <button
              onClick={() => handlePresetRegion('full_bottom')}
              className="rounded-lg border border-slate-700/80 bg-surface-950/70 px-2.5 py-1 text-[11px] text-slate-300 hover:border-accent-400 hover:text-white transition"
            >
              {t('ocrPresetWide')}
            </button>
            <button
              onClick={() => handlePresetRegion('center')}
              className="rounded-lg border border-slate-700/80 bg-surface-950/70 px-2.5 py-1 text-[11px] text-slate-300 hover:border-accent-400 hover:text-white transition"
            >
              {t('ocrPresetCenter')}
            </button>
          </div>

          <div className="font-mono text-[11px] text-slate-400">
            {region ? (
              <span>
                Region: <b className="text-slate-200">{region.width}×{region.height}</b> @ ({region.x}, {region.y})
              </span>
            ) : (
              <span className="text-amber-300">{t('ocrNoRegionHint')}</span>
            )}
          </div>
        </div>
      </div>

      {/* Settings & Hotkeys Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* OCR Language & Style Controls */}
        <div className="lg:col-span-2 glass-card rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-accent-400" />
              {t('ocrSettingsTitle')}
            </h3>
            <div className="flex items-center gap-2">
              <button onClick={loadLangs} disabled={loadingLangs} className="btn-secondary py-1 px-2.5 text-xs">
                <RefreshCw className={`h-3.5 w-3.5 ${loadingLangs ? 'animate-spin' : ''}`} />
                {t('rescanBtn')}
              </button>
              <button
                onClick={() => window.unitrans.openExternal('ms-settings:regionlanguage')}
                className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-xs font-medium text-sky-200 hover:bg-sky-500/25 transition"
              >
                <ExternalLink className="h-3 w-3" />
                {t('ocrInstallLangPackBtn')}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div>
              <label className="block text-slate-400 mb-1.5">{t('ocrSourceLangLabel')}</label>
              <select
                value={config?.ocrLang || 'auto'}
                onChange={(e) => updateConfig({ ocrLang: e.target.value })}
                className="input-dark text-xs py-2"
              >
                <option value="auto">
                  Auto ({settings?.sourceLang?.toUpperCase() || 'AUTO'} → {status?.activeOcrLang || 'WinOCR'})
                </option>
                {languages.map((l) => (
                  <option key={l.tag} value={l.tag}>
                    {l.tag} — {l.displayName}
                  </option>
                ))}
              </select>
              <p className="mt-1.5 text-[11px] text-slate-500">
                {t('ocrInstalledPacksLabel')}:{' '}
                {languages.length > 0 ? languages.map((l) => l.tag).join(', ') : '...'}
              </p>
            </div>

            <div className="space-y-3">
              <div className="space-y-1.5">
                <div className="flex justify-between text-slate-300">
                  <span>{t('ocrIntervalLabel')}</span>
                  <span className="font-mono text-accent-300">{config?.intervalMs ?? 250} ms</span>
                </div>
                <input
                  type="range"
                  min={120}
                  max={2500}
                  step={10}
                  value={config?.intervalMs ?? 250}
                  onChange={(e) => updateConfig({ intervalMs: parseInt(e.target.value, 10) })}
                  className="w-full accent-accent-500"
                />
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {[
                    { label: '⚡ Turbo (150ms)', ms: 150 },
                    { label: '🚀 Fast (250ms)', ms: 250 },
                    { label: '🔋 Eco (800ms)', ms: 800 },
                  ].map((p) => {
                    const active = (config?.intervalMs ?? 250) === p.ms;
                    return (
                      <button
                        key={p.ms}
                        type="button"
                        onClick={() => updateConfig({ intervalMs: p.ms })}
                        className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition ${
                          active
                            ? 'border-accent-400 bg-accent-500/25 text-accent-200'
                            : 'border-slate-700/80 bg-surface-950/70 text-slate-400 hover:text-slate-200 hover:border-slate-500'
                        }`}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <div className="flex justify-between text-slate-300 mb-1">
                    <span>{t('ocrFontSizeLabel')}</span>
                    <span className="font-mono text-accent-300">{config?.fontSize ?? 20}px</span>
                  </div>
                  <input
                    type="range"
                    min={14}
                    max={36}
                    step={1}
                    value={config?.fontSize ?? 20}
                    onChange={(e) => updateConfig({ fontSize: parseInt(e.target.value, 10) })}
                    className="w-full accent-accent-500"
                  />
                </label>

                <label className="block">
                  <div className="flex justify-between text-slate-300 mb-1">
                    <span>{t('ocrOpacityLabel')}</span>
                    <span className="font-mono text-accent-300">{Math.round((config?.bgOpacity ?? 0.78) * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.1}
                    max={0.95}
                    step={0.05}
                    value={config?.bgOpacity ?? 0.78}
                    onChange={(e) => updateConfig({ bgOpacity: parseFloat(e.target.value) })}
                    className="w-full accent-accent-500"
                  />
                </label>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-5 pt-1 text-xs text-slate-300">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={config?.showOriginal ?? true}
                onChange={(e) => updateConfig({ showOriginal: e.target.checked })}
                className="accent-accent-500"
              />
              {t('ocrShowOriginalLabel')}
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={config?.hideFromCapture ?? true}
                onChange={(e) => updateConfig({ hideFromCapture: e.target.checked })}
                className="accent-accent-500"
              />
              {t('ocrHideFromCaptureLabel')}
            </label>
          </div>
        </div>

        {/* Global Hotkeys Cheat-Sheet */}
        <div className="glass-card rounded-xl p-5 space-y-3">
          <h3 className="text-sm font-semibold text-white flex items-center gap-2">
            <Keyboard className="h-4 w-4 text-sky-400" />
            {t('ocrHotkeysTitle')}
          </h3>
          <div className="space-y-2 text-xs">
            {[
              { key: 'Alt + Shift + S', desc: t('ocrSelectRegionBtn') },
              { key: 'Alt + Shift + O', desc: t('ocrCaptureNowBtn') },
              { key: 'Alt + Shift + A', desc: t('ocrStartAutoBtn') },
              { key: 'Alt + Shift + H', desc: t('ocrShowOverlayBtn') },
              { key: 'Alt + Shift + L', desc: t('ocrLockOverlayBtn') },
            ].map((hk) => (
              <div
                key={hk.key}
                className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-surface-950/70 px-3 py-1.5"
              >
                <span className="text-slate-300 truncate">{hk.desc}</span>
                <kbd className="shrink-0 rounded bg-slate-800 border border-slate-700 px-1.5 py-0.5 font-mono text-[10px] font-bold text-accent-300">
                  {hk.key}
                </kbd>
              </div>
            ))}
          </div>
          <p className="text-[11px] text-slate-400 leading-relaxed">{t('ocrBorderlessTip')}</p>
        </div>
      </div>

      {/* Live Preview & OCR History */}
      <div className="glass-card rounded-xl p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-white">
            {t('ocrHistoryTitle')} ({history.length})
          </h3>
          {history.length > 0 && (
            <button onClick={handleClearHistory} className="btn-secondary py-1 px-2.5 text-xs">
              <Trash2 className="h-3.5 w-3.5 text-rose-400" />
              {t('ocrClearHistoryBtn')}
            </button>
          )}
        </div>

        {status?.lastError && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {status.lastError}
          </div>
        )}

        {history.length === 0 ? (
          <div className="rounded-xl border border-slate-800 bg-surface-950/60 p-8 text-center text-xs text-slate-400">
            {t('ocrEmptyHistory')}
          </div>
        ) : (
          <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
            {history.map((item) => (
              <div
                key={item.id}
                className="rounded-xl border border-slate-800/90 bg-surface-950/75 p-3.5 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 font-mono">
                  <span>
                    {item.ocrLang} → {item.targetLang.toUpperCase()} • OCR {item.ocrMs}ms + Trans {item.translateMs}ms
                  </span>
                  <div className="flex items-center gap-2">
                    <span>{new Date(item.timestamp).toLocaleTimeString()}</span>
                    <button
                      onClick={() => copyText(item.translated)}
                      className="text-slate-400 hover:text-white transition"
                      title="Copy"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <p className="text-xs text-slate-400 whitespace-pre-wrap">{item.original}</p>
                <p className="text-sm font-semibold text-white whitespace-pre-wrap">{item.translated}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
