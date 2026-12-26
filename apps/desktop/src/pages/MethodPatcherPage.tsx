import React, { useEffect, useState } from 'react';
import {
  Code2,
  Gauge,
  Shield,
  Coins,
  Unlock,
  TrendingUp,
  Terminal,
  Search,
  RefreshCw,
  Zap,
  Trash2,
  RotateCcw,
  AlertTriangle,
  CheckCircle2,
  X,
} from 'lucide-react';
import {
  ConnectedGameStatus,
  HarmonyPatchAction,
  HarmonyPatchRuleRecord,
  MethodCatalogItem,
  MethodSearchResponse,
} from '../../shared/types';
import { useI18n } from '../i18n/translations';

interface Props {
  gameId: string;
  liveStatus?: ConnectedGameStatus;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const SPEED_PRESETS = [0.25, 0.5, 1, 1.5, 2, 3, 5, 10];

const CHEAT_PRESETS = [
  { id: 'god_mode', label: 'God Mode / Damage', icon: Shield, color: 'text-rose-400' },
  { id: 'free_spend', label: 'Free Spend / Cost 0', icon: Coins, color: 'text-amber-400' },
  { id: 'unlock_all', label: 'Unlock CG / Gallery', icon: Unlock, color: 'text-violet-400' },
  { id: 'multiplier', label: 'Multiply Money / EXP', icon: TrendingUp, color: 'text-emerald-400' },
  { id: 'debug_cheat', label: 'Debug / Cheat Menu', icon: Terminal, color: 'text-sky-400' },
];

const ACTION_LABELS: Record<HarmonyPatchAction, string> = {
  skip: 'Skip / NOP (Chặn chạy hàm)',
  return_true: 'Force Return TRUE',
  return_false: 'Force Return FALSE',
  return_const: 'Force Return Number (= N)',
  multiply_arg0: 'Multiply Input Arg0 (×N)',
  multiply_result: 'Multiply Return Value (×N)',
};

function needsNumericInput(action: HarmonyPatchAction): boolean {
  return action === 'return_const' || action === 'multiply_arg0' || action === 'multiply_result';
}

function formatPatchBadge(rule: HarmonyPatchRuleRecord): string {
  switch (rule.action) {
    case 'skip':
      return 'SKIP / NOP';
    case 'return_true':
      return 'RETURN TRUE';
    case 'return_false':
      return 'RETURN FALSE';
    case 'return_const':
      return `RETURN = ${rule.numericValue}`;
    case 'multiply_arg0':
      return `ARG0 ×${rule.numericValue}`;
    case 'multiply_result':
      return `RESULT ×${rule.numericValue}`;
    default:
      return rule.action;
  }
}

export const MethodPatcherPage: React.FC<Props> = ({ gameId, liveStatus, onNotify }) => {
  const { t } = useI18n();
  const isConnected = Boolean(liveStatus?.connected);

  const [timeScale, setTimeScale] = useState(1.0);
  const [query, setQuery] = useState('');
  const [activePreset, setActivePreset] = useState('');
  const [loading, setLoading] = useState(false);
  const [methods, setMethods] = useState<MethodCatalogItem[]>([]);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [activePatches, setActivePatches] = useState<HarmonyPatchRuleRecord[]>([]);
  const [savedPatches, setSavedPatches] = useState<HarmonyPatchRuleRecord[]>([]);

  // Per-method draft action & numeric value
  const [draftAction, setDraftAction] = useState<Record<string, HarmonyPatchAction>>({});
  const [draftValue, setDraftValue] = useState<Record<string, string>>({});

  const refreshActive = async () => {
    if (!gameId || !window.unitrans?.listActiveHarmonyPatches) return;
    try {
      const res = await window.unitrans.listActiveHarmonyPatches(gameId);
      setActivePatches(res?.activePatches || []);
      setSavedPatches(res?.savedPatches || []);
      if (typeof res?.timeScale === 'number') setTimeScale(res.timeScale);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    setMethods([]);
    setElapsedMs(null);
    setActivePreset('');
    setTimeScale(liveStatus?.timeScale ?? 1.0);
    refreshActive();
  }, [gameId, isConnected]);

  const handleSetSpeed = async (nextScale: number) => {
    setTimeScale(nextScale);
    if (!isConnected) return onNotify(t('gameNotConnectedWarn'), 'error');
    try {
      const res = await window.unitrans.setGameTimeScale(gameId, nextScale);
      setTimeScale(res?.timeScale ?? nextScale);
      onNotify(`Game speed set to ${nextScale}x`, 'success');
    } catch (err: any) {
      onNotify(err?.message || 'Failed to update game speed.', 'error');
    }
  };

  const runMethodSearch = async (presetOverride?: string) => {
    if (!isConnected) return onNotify(t('gameNotConnectedWarn'), 'error');
    const chosenPreset = presetOverride !== undefined ? presetOverride : activePreset;
    setActivePreset(chosenPreset);
    setLoading(true);
    try {
      const res: MethodSearchResponse = await window.unitrans.searchHarmonyMethods(gameId, {
        query,
        preset: chosenPreset,
        maxResults: 120,
      });
      const list = res?.methods || [];
      setMethods(list);
      setActivePatches(res?.activePatches || []);
      if (typeof res?.timeScale === 'number') setTimeScale(res.timeScale);
      setElapsedMs(res?.elapsedMs ?? 0);

      const nextAct: Record<string, HarmonyPatchAction> = {};
      const nextVal: Record<string, string> = {};
      for (const m of list) {
        nextAct[m.methodKey] = m.activePatch?.action || m.suggestedAction;
        nextVal[m.methodKey] = String(m.activePatch?.numericValue ?? m.suggestedValue ?? 0);
      }
      setDraftAction((prev) => ({ ...prev, ...nextAct }));
      setDraftValue((prev) => ({ ...prev, ...nextVal }));
      onNotify(`Found ${list.length} patchable C# methods (${res?.elapsedMs ?? 0}ms).`, 'success');
    } catch (err: any) {
      onNotify(err?.message || 'Method scan failed.', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleApplyPatch = async (item: MethodCatalogItem) => {
    if (!isConnected) return onNotify(t('gameNotConnectedWarn'), 'error');
    const action = draftAction[item.methodKey] || item.suggestedAction;
    const numVal = Number(draftValue[item.methodKey] ?? item.suggestedValue ?? 0);
    if (needsNumericInput(action) && Number.isNaN(numVal)) {
      return onNotify('Please enter a valid number.', 'error');
    }
    try {
      const res = await window.unitrans.applyHarmonyPatch(gameId, {
        methodKey: item.methodKey,
        action,
        numericValue: Number.isNaN(numVal) ? 0 : numVal,
        onlyPositive: true,
      });
      setActivePatches(res?.activePatches || []);
      setSavedPatches(res?.savedPatches || []);
      setMethods((prev) =>
        prev.map((m) => (m.methodKey === item.methodKey ? { ...m, activePatch: res?.rule || null } : m))
      );
      onNotify(`Patched ${item.shortTypeName}.${item.methodName} → ${formatPatchBadge(res.rule)}!`, 'success');
    } catch (err: any) {
      onNotify(err?.message || 'Failed to apply Harmony patch.', 'error');
    }
  };

  const handleRemovePatch = async (methodKey: string) => {
    try {
      const res = await window.unitrans.removeHarmonyPatch(gameId, methodKey);
      setActivePatches(res?.activePatches || []);
      setSavedPatches(res?.savedPatches || []);
      setMethods((prev) =>
        prev.map((m) => (m.methodKey === methodKey ? { ...m, activePatch: null } : m))
      );
      onNotify(`Unpatched ${methodKey} cleanly.`, 'info');
    } catch (err: any) {
      onNotify(err?.message || 'Failed to unpatch method.', 'error');
    }
  };

  const handleClearAll = async () => {
    try {
      const res = await window.unitrans.clearAllHarmonyPatches(gameId);
      setActivePatches([]);
      setSavedPatches([]);
      setTimeScale(1.0);
      setMethods((prev) => prev.map((m) => ({ ...m, activePatch: null })));
      onNotify(`Restored all methods & reset speed to 1x (${res?.removedCount ?? 0} unpatched).`, 'success');
    } catch (err: any) {
      onNotify(err?.message || 'Failed to clear patches.', 'error');
    }
  };

  if (!gameId) {
    return (
      <div className="glass-card rounded-xl p-10 text-center text-slate-400">
        {t('selectGameFirst')}
      </div>
    );
  }

  const displayedRules = isConnected ? activePatches : savedPatches;
  const activeMap = new Map(activePatches.map((r) => [r.methodKey, r]));

  return (
    <div className="space-y-4">
      {/* Header Banner */}
      <div className="glass-card rounded-xl p-4 border-l-4 border-l-violet-500">
        <h2 className="text-sm font-bold text-white flex items-center gap-2">
          <Code2 className="h-4 w-4 text-violet-400" />
          {t('patchBannerTitle')}
        </h2>
        <p className="mt-1 text-xs text-slate-400 leading-relaxed">{t('patchBannerDesc')}</p>
      </div>

      {!isConnected && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-200 flex items-center gap-3">
          <AlertTriangle className="h-5 w-5 shrink-0 text-amber-400" />
          <span>{t('gameNotConnectedWarn')}</span>
        </div>
      )}

      {/* Universal Speedhack Control (Time.timeScale) */}
      <div className="glass-card rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-bold text-white">
            <Gauge className="h-4 w-4 text-emerald-400" />
            {t('patchSpeedTitle')}
          </div>
          <span className="rounded-md bg-emerald-500/20 border border-emerald-500/35 px-2.5 py-0.5 font-mono text-xs font-bold text-emerald-300">
            {timeScale}x
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {SPEED_PRESETS.map((spd) => {
            const active = Math.abs(timeScale - spd) < 0.01;
            return (
              <button
                key={spd}
                disabled={!isConnected}
                onClick={() => handleSetSpeed(spd)}
                className={`rounded-lg border px-3 py-1.5 font-mono text-xs font-semibold transition disabled:opacity-45 ${
                  active
                    ? 'border-emerald-400 bg-emerald-500/25 text-emerald-200'
                    : 'border-slate-700 bg-surface-900 text-slate-300 hover:border-slate-500'
                }`}
              >
                {spd}x
              </button>
            );
          })}
          <input
            type="range"
            min={0.2}
            max={10}
            step={0.1}
            disabled={!isConnected}
            value={Math.min(10, Math.max(0.2, timeScale))}
            onChange={(e) => handleSetSpeed(parseFloat(e.target.value))}
            className="ml-2 flex-1 min-w-[140px] accent-emerald-500"
          />
        </div>
      </div>

      {/* Active / Saved Harmony Patches List */}
      <div className="glass-card rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
            <Zap className="h-3.5 w-3.5 text-amber-400" />
            {t('patchActiveTitle')} ({displayedRules.length})
          </h3>
          <div className="flex items-center gap-2">
            <button onClick={refreshActive} className="btn-secondary text-xs py-1">
              <RefreshCw className="h-3.5 w-3.5" />
              {t('refreshValuesBtn')}
            </button>
            {displayedRules.length > 0 && (
              <button onClick={handleClearAll} className="btn-danger text-xs py-1">
                <RotateCcw className="h-3.5 w-3.5" />
                {t('patchClearAllBtn')}
              </button>
            )}
          </div>
        </div>

        {displayedRules.length === 0 ? (
          <p className="text-xs text-slate-500">
            0 active Harmony method patches. Use the scanner below to patch any Assembly-CSharp / IL2CPP method live!
          </p>
        ) : (
          <div className="divide-y divide-slate-800 rounded-lg border border-slate-800 bg-surface-950/60">
            {displayedRules.map((rule) => (
              <div key={rule.methodKey} className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-emerald-500/20 border border-emerald-500/35 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                      {formatPatchBadge(rule)}
                    </span>
                    <span className="font-mono text-xs font-semibold text-white truncate">
                      {rule.typeName}.{rule.methodName}
                      <span className="text-slate-400">{rule.paramSignature}</span>
                    </span>
                    {isConnected && typeof rule.hitCount === 'number' && (
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                        Hits: {rule.hitCount}
                      </span>
                    )}
                  </div>
                </div>
                <button
                  onClick={() => handleRemovePatch(rule.methodKey)}
                  className="btn-secondary text-xs py-1 text-rose-300 hover:border-rose-500/50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {t('patchRemoveBtn')}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Assembly-CSharp / IL2CPP Method Browser */}
      <div className="glass-card rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {CHEAT_PRESETS.map((p) => {
            const Icon = p.icon;
            const active = activePreset === p.id;
            return (
              <button
                key={p.id}
                disabled={!isConnected || loading}
                onClick={() => runMethodSearch(p.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                  active
                    ? 'border-violet-400 bg-violet-500/25 text-white'
                    : 'border-slate-700/80 bg-surface-900 text-slate-300 hover:border-slate-500'
                }`}
              >
                <Icon className={`h-3.5 w-3.5 ${p.color}`} />
                {p.label}
              </button>
            );
          })}
          {activePreset && (
            <button
              disabled={loading}
              onClick={() => setActivePreset('')}
              className="inline-flex items-center rounded-lg border border-slate-700 bg-surface-900/80 px-2 py-1.5 text-xs text-slate-400 hover:text-white transition"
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
              onKeyDown={(e) => e.key === 'Enter' && runMethodSearch()}
              placeholder={t('patchSearchPlaceholder')}
              className="input-dark pl-9"
            />
          </div>
          <button
            disabled={!isConnected || loading}
            onClick={() => runMethodSearch()}
            className="btn-primary px-5"
          >
            {loading ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
            {t('patchScanBtn')}
          </button>
        </div>

        {elapsedMs !== null && (
          <div className="text-xs text-slate-400">
            {t('resultsLabel')}: <b className="text-white">{methods.length}</b> ({elapsedMs}ms)
          </div>
        )}

        {methods.length > 0 && (
          <div className="divide-y divide-slate-800/80 rounded-xl border border-slate-800 bg-surface-950/60 max-h-[460px] overflow-y-auto">
            {methods.map((item) => {
              const liveRule = activeMap.get(item.methodKey) || item.activePatch;
              const selectedAction = draftAction[item.methodKey] || item.suggestedAction;
              const selectedVal = draftValue[item.methodKey] ?? String(item.suggestedValue ?? 0);

              return (
                <div
                  key={item.methodKey}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-surface-900/60"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
                        {item.assemblyName}
                      </span>
                      <span className="rounded bg-slate-800/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                        → {item.returnType}
                      </span>
                      {liveRule && (
                        <span className="inline-flex items-center gap-1 rounded bg-emerald-500/20 border border-emerald-500/35 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                          <CheckCircle2 className="h-3 w-3" />
                          {formatPatchBadge(liveRule)}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 font-mono text-xs text-white break-all">
                      <span className="text-slate-400">{item.typeName}.</span>
                      <b className="text-violet-300">{item.methodName}</b>
                      <span className="text-slate-400">{item.paramSignature}</span>
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={selectedAction}
                      onChange={(e) =>
                        setDraftAction((prev) => ({
                          ...prev,
                          [item.methodKey]: e.target.value as HarmonyPatchAction,
                        }))
                      }
                      className="input-dark py-1 text-xs w-52"
                    >
                      {item.supportedActions.map((act) => (
                        <option key={act} value={act}>
                          {ACTION_LABELS[act] || act}
                        </option>
                      ))}
                    </select>

                    {needsNumericInput(selectedAction) && (
                      <input
                        type="number"
                        value={selectedVal}
                        onChange={(e) =>
                          setDraftValue((prev) => ({ ...prev, [item.methodKey]: e.target.value }))
                        }
                        className="input-dark py-1 font-mono text-xs w-24 text-emerald-300"
                      />
                    )}

                    <button
                      onClick={() => handleApplyPatch(item)}
                      className="btn-primary text-xs py-1.5 px-3"
                    >
                      <Zap className="h-3.5 w-3.5" />
                      {t('patchApplyBtn')}
                    </button>

                    {liveRule && (
                      <button
                        onClick={() => handleRemovePatch(item.methodKey)}
                        className="btn-secondary text-xs py-1.5 px-2.5 text-rose-300"
                        title={t('patchRemoveBtn')}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
