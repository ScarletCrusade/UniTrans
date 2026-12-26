import React, { useState } from 'react';
import {
  Search,
  Coins,
  Heart,
  Swords,
  Unlock,
  Package,
  Lock,
  UnlockKeyhole,
  RefreshCw,
  Zap,
  ShieldCheck,
  AlertTriangle,
  Sliders,
  Check,
  RotateCcw,
  Play,
  X,
} from 'lucide-react';
import { ConnectedGameStatus, ManagedStatItem, StatMethodInfo } from '../../shared/types';
import { I18nKey, useI18n } from '../i18n/translations';

interface Props {
  gameId: string;
  liveStatus?: ConnectedGameStatus;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const PRESETS: Array<{ id: string; labelKey: I18nKey; icon: React.ComponentType<any>; color: string }> = [
  { id: 'money', labelKey: 'presetMoney', icon: Coins, color: 'text-amber-400' },
  { id: 'affection_lust', labelKey: 'presetAffection', icon: Heart, color: 'text-rose-400' },
  { id: 'stats', labelKey: 'presetStats', icon: Swords, color: 'text-sky-400' },
  { id: 'flags_unlock', labelKey: 'presetFlags', icon: Unlock, color: 'text-violet-400' },
  { id: 'inventory', labelKey: 'presetInventory', icon: Package, color: 'text-emerald-400' },
];

export const StatScannerPage: React.FC<Props> = ({ gameId, liveStatus, onNotify }) => {
  const { t } = useI18n();
  const [modeTab, setModeTab] = useState<'semantic' | 'diff'>('semantic');
  const [query, setQuery] = useState('');
  const [activePreset, setActivePreset] = useState('');
  const [includeUi, setIncludeUi] = useState(false);
  const [hideConfigs, setHideConfigs] = useState(true);
  const [useSetter, setUseSetter] = useState(true);

  const [scanValue, setScanValue] = useState('');
  const [scanValueMax, setScanValueMax] = useState('');
  const [scanMode, setScanMode] = useState<'exact' | 'unknown' | 'range'>('exact');
  const [scanValueType, setScanValueType] = useState('numeric');
  const [hasFirstScan, setHasFirstScan] = useState(false);

  // Keep Tab 1 & Tab 2 results cleanly separated so switching tabs never confuses old results
  const [semanticResults, setSemanticResults] = useState<ManagedStatItem[]>([]);
  const [semanticTotal, setSemanticTotal] = useState(0);
  const [semanticMeta, setSemanticMeta] = useState<{ elapsedMs?: number; scannedNodes?: number }>({});

  const [diffResults, setDiffResults] = useState<ManagedStatItem[]>([]);
  const [diffTotal, setDiffTotal] = useState(0);
  const [diffMeta, setDiffMeta] = useState<{ elapsedMs?: number; scannedNodes?: number }>({});

  const [loading, setLoading] = useState(false);
  const [editValues, setEditValues] = useState<Record<string, string>>({});

  const results = modeTab === 'semantic' ? semanticResults : diffResults;
  const totalMatches = modeTab === 'semantic' ? semanticTotal : diffTotal;
  const scanMeta = modeTab === 'semantic' ? semanticMeta : diffMeta;
  const setResults = (updater: ManagedStatItem[] | ((prev: ManagedStatItem[]) => ManagedStatItem[])) => {
    if (modeTab === 'semantic') setSemanticResults(updater);
    else setDiffResults(updater);
  };

  const [methodModalItem, setMethodModalItem] = useState<ManagedStatItem | null>(null);
  const [methods, setMethods] = useState<StatMethodInfo[]>([]);
  const [methodArgs, setMethodArgs] = useState<Record<string, string[]>>({});

  const isConnected = !!liveStatus?.connected;

  const runSemanticSearch = async (presetOverride?: string) => {
    if (!isConnected) return onNotify(t('gameNotConnectedWarn'), 'error');
    const chosenPreset = presetOverride !== undefined ? presetOverride : activePreset;
    setActivePreset(chosenPreset);
    setLoading(true);
    try {
      const res = await window.unitrans.searchStats(gameId, {
        query,
        preset: chosenPreset,
        includeUi,
        hideConfigs,
        maxResults: 200,
      });
      const items: ManagedStatItem[] = res?.items || [];
      setSemanticResults(items);
      setSemanticTotal(res?.totalMatches || items.length);
      setSemanticMeta({ elapsedMs: res?.elapsedMs, scannedNodes: res?.scannedNodes });
      const drafts: Record<string, string> = {};
      items.forEach((it) => (drafts[it.id] = it.value));
      setEditValues((prev) => ({ ...prev, ...drafts }));
      onNotify(`Found ${items.length} live C# variables (${res?.elapsedMs ?? 0}ms).`, 'success');
    } catch (err: any) {
      onNotify(err?.message || 'Scan failed.', 'error');
    } finally {
      setLoading(false);
    }
  };

  const runFirstScan = async () => {
    if (!isConnected) return onNotify(t('gameNotConnectedWarn'), 'error');
    setLoading(true);
    try {
      const res = await window.unitrans.firstScanStats(gameId, {
        mode: scanMode,
        value: scanValue,
        valueMax: scanValueMax,
        valueType: scanValueType,
        includeUi,
        hideConfigs,
      });
      const items: ManagedStatItem[] = res?.items || [];
      setDiffResults(items);
      setDiffTotal(res?.totalMatches || items.length);
      setDiffMeta({ elapsedMs: res?.elapsedMs, scannedNodes: res?.scannedNodes });
      setHasFirstScan(true);
      const drafts: Record<string, string> = {};
      items.forEach((it) => (drafts[it.id] = it.value));
      setEditValues((prev) => ({ ...prev, ...drafts }));
      onNotify(`First Scan: ${res?.totalMatches ?? 0} matches (${res?.elapsedMs ?? 0}ms).`, 'info');
    } catch (err: any) {
      onNotify(err?.message || 'First Scan failed.', 'error');
    } finally {
      setLoading(false);
    }
  };

  const runNextScan = async (nextMode: string) => {
    if (!isConnected) return;
    setLoading(true);
    try {
      const res = await window.unitrans.nextScanStats(gameId, {
        mode: nextMode,
        value: scanValue,
        valueMax: scanValueMax,
      });
      const items: ManagedStatItem[] = res?.items || [];
      setDiffResults(items);
      setDiffTotal(res?.totalMatches || items.length);
      const drafts: Record<string, string> = {};
      items.forEach((it) => (drafts[it.id] = it.value));
      setEditValues((prev) => ({ ...prev, ...drafts }));
      onNotify(`Next Scan (${nextMode}): ${res?.totalMatches ?? 0} remaining.`, 'success');
    } catch (err: any) {
      onNotify(err?.message || 'Next Scan failed.', 'error');
    } finally {
      setLoading(false);
    }
  };

  const resetDiffScan = async () => {
    if (isConnected) await window.unitrans.resetScanStats(gameId);
    setHasFirstScan(false);
    setDiffResults([]);
    setDiffTotal(0);
    setDiffMeta({});
  };

  const refreshVisibleValues = async () => {
    if (!isConnected || results.length === 0) return;
    try {
      const res = await window.unitrans.refreshStats(
        gameId,
        results.map((r) => r.id)
      );
      const map = new Map<string, ManagedStatItem>();
      (res?.items || []).forEach((it: ManagedStatItem) => map.set(it.id, it));
      setResults((prev) => prev.map((p) => map.get(p.id) || p));
      setEditValues((prev) => {
        const next = { ...prev };
        map.forEach((v, k) => (next[k] = v.value));
        return next;
      });
    } catch (err: any) {
      onNotify(err?.message || 'Refresh failed.', 'error');
    }
  };

  const handleWrite = async (item: ManagedStatItem) => {
    const targetVal = editValues[item.id] ?? item.value;
    try {
      const updated: ManagedStatItem = await window.unitrans.writeStat(
        gameId,
        item.id,
        targetVal,
        useSetter
      );
      setResults((prev) => prev.map((r) => (r.id === item.id ? { ...r, ...updated } : r)));
      onNotify(`Updated ${item.path} = ${updated?.value ?? targetVal}`, 'success');
    } catch (err: any) {
      onNotify(err?.message || 'Write failed.', 'error');
    }
  };

  const handleToggleFreeze = async (item: ManagedStatItem) => {
    const nextFrozen = !item.isFrozen;
    const targetVal = editValues[item.id] ?? item.value;
    try {
      await window.unitrans.freezeStat(gameId, item.id, targetVal, nextFrozen, useSetter);
      setResults((prev) =>
        prev.map((r) => (r.id === item.id ? { ...r, isFrozen: nextFrozen, value: targetVal } : r))
      );
      onNotify(nextFrozen ? `Frozen ${item.path} = ${targetVal}` : `Unfroze ${item.path}`, 'info');
    } catch (err: any) {
      onNotify(err?.message || 'Freeze failed.', 'error');
    }
  };

  const openMethodModal = async (item: ManagedStatItem) => {
    setMethodModalItem(item);
    setMethods([]);
    try {
      const res = await window.unitrans.listStatMethods(gameId, item.id);
      setMethods(res?.methods || []);
    } catch (err: any) {
      onNotify(err?.message || 'Failed to list methods.', 'error');
    }
  };

  const runInvokeMethod = async (method: StatMethodInfo) => {
    if (!methodModalItem) return;
    const args = methodArgs[method.name] || method.parameters.map(() => '');
    try {
      const res = await window.unitrans.invokeStatMethod(gameId, methodModalItem.id, method.name, args);
      onNotify(`Invoked ${method.name}() -> ${res?.returnValue ?? 'OK'}`, 'success');
      refreshVisibleValues();
    } catch (err: any) {
      onNotify(err?.message || 'Method invocation failed.', 'error');
    }
  };

  return (
    <div className="space-y-4">
      <div className="glass-card rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 border-l-4 border-l-accent-500">
        <div>
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Sliders className="h-4 w-4 text-accent-400" />
            {t('statBannerTitle')}
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">{t('statBannerDesc')}</p>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs">
          <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-200">
            <input
              type="checkbox"
              checked={useSetter}
              onChange={(e) => setUseSetter(e.target.checked)}
              className="accent-accent-500"
            />
            {t('preferSetterLabel')}
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer text-emerald-300">
            <input
              type="checkbox"
              checked={hideConfigs}
              onChange={(e) => setHideConfigs(e.target.checked)}
              className="accent-accent-500"
            />
            {t('hideConfigsLabel')}
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-400">
            <input
              type="checkbox"
              checked={includeUi}
              onChange={(e) => setIncludeUi(e.target.checked)}
              className="accent-accent-500"
            />
            {t('includeUiVarsLabel')}
          </label>
        </div>
      </div>

      {!isConnected && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-200 flex items-center gap-3">
          <AlertTriangle className="h-5 w-5 shrink-0 text-amber-400" />
          <span>{t('gameNotConnectedWarn')}</span>
        </div>
      )}

      <div className="glass-card rounded-xl p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              onClick={() => setModeTab('semantic')}
              className={`rounded-lg px-3.5 py-2 text-sm font-medium transition ${
                modeTab === 'semantic'
                  ? 'bg-accent-500 text-white'
                  : 'bg-surface-800 text-slate-300 hover:bg-surface-700'
              }`}
            >
              {t('modeSemanticTab')}
            </button>
            <button
              onClick={() => setModeTab('diff')}
              className={`rounded-lg px-3.5 py-2 text-sm font-medium transition ${
                modeTab === 'diff'
                  ? 'bg-accent-500 text-white'
                  : 'bg-surface-800 text-slate-300 hover:bg-surface-700'
              }`}
            >
              {t('modeDiffTab')}
            </button>
          </div>

          <button
            disabled={!isConnected || results.length === 0}
            onClick={refreshVisibleValues}
            className="btn-secondary text-xs py-1.5"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {t('refreshValuesBtn')}
          </button>
        </div>

        {modeTab === 'semantic' ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              {PRESETS.map((p) => {
                const Icon = p.icon;
                const active = activePreset === p.id;
                return (
                  <button
                    key={p.id}
                    disabled={!isConnected || loading}
                    onClick={() => runSemanticSearch(p.id)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                      active
                        ? 'border-accent-400 bg-accent-500/25 text-white'
                        : 'border-slate-700/80 bg-surface-900 text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    <Icon className={`h-3.5 w-3.5 ${p.color}`} />
                    {t(p.labelKey)}
                  </button>
                );
              })}
              {activePreset && (
                <button
                  disabled={loading}
                  onClick={() => setActivePreset('')}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-surface-900/80 px-2 py-1.5 text-xs text-slate-400 hover:text-white transition"
                  title={t('cancelBtn')}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && runSemanticSearch()}
                  placeholder={t('statSearchPlaceholder')}
                  className="input-dark pl-9"
                />
              </div>
              <button
                disabled={!isConnected || loading}
                onClick={() => runSemanticSearch()}
                className="btn-primary px-5"
              >
                {loading ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                {t('scanMetadataBtn')}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
              <select
                value={scanValueType}
                onChange={(e) => setScanValueType(e.target.value)}
                disabled={hasFirstScan}
                className="input-dark md:col-span-2"
              >
                <option value="numeric">{t('typeNumeric')}</option>
                <option value="int">{t('typeInt')}</option>
                <option value="float">{t('typeFloat')}</option>
                <option value="bool">{t('typeBool')}</option>
                <option value="all">{t('typeAll')}</option>
              </select>

              <select
                value={scanMode}
                onChange={(e) => setScanMode(e.target.value as any)}
                disabled={hasFirstScan}
                className="input-dark md:col-span-2"
              >
                <option value="exact">{t('scanExact')}</option>
                <option value="unknown">{t('scanUnknown')}</option>
                <option value="range">{t('scanRange')}</option>
              </select>

              <input
                value={scanValue}
                onChange={(e) => setScanValue(e.target.value)}
                placeholder={scanMode === 'unknown' && !hasFirstScan ? t('scanUnknownPlaceholder') : t('scanValPlaceholder')}
                className="input-dark md:col-span-4"
              />

              {scanMode === 'range' && (
                <input
                  value={scanValueMax}
                  onChange={(e) => setScanValueMax(e.target.value)}
                  placeholder={t('scanMaxPlaceholder')}
                  className="input-dark md:col-span-2"
                />
              )}

              <div className="md:col-span-4 flex items-center gap-2">
                {!hasFirstScan ? (
                  <button
                    disabled={!isConnected || loading}
                    onClick={runFirstScan}
                    className="btn-primary flex-1"
                  >
                    {loading ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                    {t('firstScanBtn')}
                  </button>
                ) : (
                  <button onClick={resetDiffScan} className="btn-danger flex-1">
                    <RotateCcw className="h-4 w-4" />
                    {t('resetScanBtn')}
                  </button>
                )}
              </div>
            </div>

            {hasFirstScan && (
              <div className="space-y-2.5 pt-2 border-t border-slate-800">
                {diffTotal > 1 && (
                  <div className="rounded-lg border border-sky-500/35 bg-sky-500/10 px-3 py-2 text-xs text-sky-100">
                    💡 {t('diffGuideBanner')}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-slate-400 mr-1">{t('nextScanLabel')}</span>
                  <button disabled={loading} onClick={() => runNextScan('exact')} className="btn-primary py-1.5 text-xs">
                    {t('nextExact')}
                  </button>
                  <button disabled={loading} onClick={() => runNextScan('changed')} className="btn-secondary py-1.5 text-xs">
                    {t('nextChanged')}
                  </button>
                  <button disabled={loading} onClick={() => runNextScan('increased')} className="btn-secondary py-1.5 text-xs text-emerald-300">
                    {t('nextIncreased')}
                  </button>
                  <button disabled={loading} onClick={() => runNextScan('decreased')} className="btn-secondary py-1.5 text-xs text-rose-300">
                    {t('nextDecreased')}
                  </button>
                  <button disabled={loading} onClick={() => runNextScan('increased_by')} className="btn-secondary py-1.5 text-xs">
                    {t('nextIncBy')}
                  </button>
                  <button disabled={loading} onClick={() => runNextScan('decreased_by')} className="btn-secondary py-1.5 text-xs">
                    {t('nextDecBy')}
                  </button>
                  <button disabled={loading} onClick={() => runNextScan('unchanged')} className="btn-secondary py-1.5 text-xs">
                    {t('nextUnchanged')}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="glass-card rounded-xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5 text-xs text-slate-400">
          <span>
            {t('resultsLabel')}: <b className="text-white">{results.length}</b> / {totalMatches}
            {scanMeta.elapsedMs !== undefined && (
              <span className="ml-2 text-slate-500 font-mono">
                ({scanMeta.elapsedMs}ms • {scanMeta.scannedNodes ?? 0} nodes)
              </span>
            )}
          </span>
          <span>{t('resultsHint')}</span>
        </div>

        <div className="max-h-[calc(100vh-430px)] overflow-y-auto divide-y divide-slate-800/70">
          {results.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-400">{t('statEmptyHint')}</div>
          ) : (
            results.map((item) => (
              <div
                key={item.id}
                className="grid grid-cols-1 lg:grid-cols-12 gap-3 px-4 py-3 hover:bg-surface-800/40 items-center"
              >
                <div className="lg:col-span-7 min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {item.category === 'SAVE_DATA' ? (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/20 border border-emerald-500/40 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                        <ShieldCheck className="h-3 w-3" />
                        SAVEABLE DATA
                      </span>
                    ) : item.category === 'CONFIG_TABLE' ? (
                      <span className="rounded bg-slate-700/60 border border-slate-600/60 px-1.5 py-0.5 text-[10px] font-bold text-slate-300">
                        CONFIG / STATIC
                      </span>
                    ) : item.category === 'UI_DISPLAY' ? (
                      <span className="rounded bg-amber-500/20 border border-amber-500/40 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                        UI ONLY
                      </span>
                    ) : (
                      <span className="rounded bg-sky-500/20 border border-sky-500/30 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                        GAME LOGIC
                      </span>
                    )}

                    {item.specialKind === 'OBSCURED' && (
                      <span className="rounded bg-rose-500/20 border border-rose-500/40 px-1.5 py-0.5 text-[10px] font-bold text-rose-300">
                        {t('obscuredBadge')}
                      </span>
                    )}
                    {item.specialKind === 'REACTIVE' && (
                      <span className="rounded bg-violet-500/20 border border-violet-500/40 px-1.5 py-0.5 text-[10px] font-bold text-violet-300">
                        REACTIVE
                      </span>
                    )}
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-mono text-slate-400">
                      {item.valueType}
                    </span>
                    <span className="text-[10px] text-slate-500">
                      {item.rootKind} • {item.sceneName}
                    </span>
                  </div>

                  <p className="truncate font-mono text-xs text-slate-200" title={item.path}>
                    {item.path}
                  </p>
                </div>

                <div className="lg:col-span-5 flex items-center gap-2">
                  <input
                    value={editValues[item.id] ?? item.value}
                    onChange={(e) =>
                      setEditValues((prev) => ({ ...prev, [item.id]: e.target.value }))
                    }
                    onKeyDown={(e) => e.key === 'Enter' && handleWrite(item)}
                    className="input-dark py-1.5 font-mono text-xs text-emerald-300"
                  />
                  <button onClick={() => handleWrite(item)} className="btn-primary px-2.5 py-1.5 text-xs">
                    <Check className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => handleToggleFreeze(item)}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs transition ${
                      item.isFrozen
                        ? 'border-amber-400 bg-amber-500/25 text-amber-200'
                        : 'border-slate-700 bg-surface-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    {item.isFrozen ? <Lock className="h-3.5 w-3.5" /> : <UnlockKeyhole className="h-3.5 w-3.5" />}
                  </button>
                  <button onClick={() => openMethodModal(item)} className="btn-secondary px-2.5 py-1.5 text-xs">
                    <Zap className="h-3.5 w-3.5 text-violet-400" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {methodModalItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="glass-card w-full max-w-2xl rounded-2xl p-5 shadow-2xl border border-slate-700">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div>
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Zap className="h-4 w-4 text-violet-400" />
                  {t('methodModalTitle')}
                </h3>
                <p className="font-mono text-xs text-slate-400 truncate mt-0.5">{methodModalItem.path}</p>
              </div>
              <button onClick={() => setMethodModalItem(null)} className="btn-secondary p-1.5">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 max-h-[60vh] overflow-y-auto space-y-2.5">
              {methods.length === 0 ? (
                <p className="text-center text-sm text-slate-400 py-6">{t('noMethodsFound')}</p>
              ) : (
                methods.map((m) => {
                  const args = methodArgs[m.name] || m.parameters.map(() => '');
                  return (
                    <div
                      key={`${m.name}_${m.parameters.length}`}
                      className="rounded-lg border border-slate-800 bg-surface-950/70 p-3 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="font-mono text-xs">
                        <span className="text-slate-500">{m.returnType} </span>
                        <span className="font-bold text-violet-300">{m.name}</span>
                        <span className="text-slate-400">
                          ({m.parameters.map((p) => `${p.type} ${p.name}`).join(', ')})
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {m.parameters.map((p, idx) => (
                          <input
                            key={idx}
                            value={args[idx] || ''}
                            onChange={(e) => {
                              const next = [...args];
                              next[idx] = e.target.value;
                              setMethodArgs((prev) => ({ ...prev, [m.name]: next }));
                            }}
                            placeholder={`${p.name} (${p.type})`}
                            className="input-dark w-28 py-1 text-xs font-mono"
                          />
                        ))}
                        <button onClick={() => runInvokeMethod(m)} className="btn-primary py-1 px-3 text-xs">
                          <Play className="h-3 w-3" />
                          {t('runMethodBtn')}
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
