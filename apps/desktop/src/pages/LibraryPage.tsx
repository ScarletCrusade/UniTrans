import React, { useState } from 'react';
import {
  Upload,
  Play,
  Trash2,
  FolderOpen,
  AlertTriangle,
  CheckCircle2,
  Download,
  Unplug,
  Cpu,
  Sparkles,
  FileArchive,
  RefreshCw,
} from 'lucide-react';
import { ConnectedGameStatus, RuntimeStatusInfo, UnityGameProfile } from '../../shared/types';
import { useI18n } from '../i18n/translations';

interface Props {
  games: UnityGameProfile[];
  selectedGameId: string;
  onSelectGame: (id: string) => void;
  connectedMap: Record<string, ConnectedGameStatus>;
  runtimeStatus: RuntimeStatusInfo | null;
  onGamesChanged: (games: UnityGameProfile[]) => void;
  onRuntimeChanged: (status: RuntimeStatusInfo) => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

export const LibraryPage: React.FC<Props> = ({
  games,
  selectedGameId,
  onSelectGame,
  connectedMap,
  runtimeStatus,
  onGamesChanged,
  onRuntimeChanged,
  onNotify,
}) => {
  const { t } = useI18n();
  const [isDragging, setIsDragging] = useState(false);
  const [busyGameId, setBusyGameId] = useState<string | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);

  const handleAddExe = async (exePath: string) => {
    if (!exePath) return;
    try {
      const res = await window.unitrans.addGame(exePath);
      onGamesChanged(res.games);
      onSelectGame(res.profile.id);
      onNotify(
        `Added "${res.profile.name}" (${res.profile.backend.toUpperCase()} ${res.profile.arch}, Unity ${res.profile.unityVersion})`,
        'success'
      );
    } catch (err: any) {
      onNotify(err?.message || 'Failed to detect Unity game.', 'error');
    }
  };

  const handleBrowse = async () => {
    const picked = await window.unitrans.pickExe();
    if (picked) await handleAddExe(picked);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    const filePath = window.unitrans.getPathForFile(file);
    if (!filePath || !filePath.toLowerCase().endsWith('.exe')) {
      onNotify('Please drop a valid Unity Game.exe file.', 'error');
      return;
    }
    await handleAddExe(filePath);
  };

  const handleLaunch = async (game: UnityGameProfile) => {
    setBusyGameId(game.id);
    try {
      const res = await window.unitrans.deployAndLaunch(game.id);
      onGamesChanged(res.games);
      onSelectGame(game.id);
      onNotify(`Launched "${game.name}" (PID ${res.pid}). Waiting for IPC connection...`, 'success');
    } catch (err: any) {
      onNotify(err?.message || 'Launch failed.', 'error');
    } finally {
      setBusyGameId(null);
    }
  };

  const handleCleanUnhook = async (game: UnityGameProfile) => {
    setBusyGameId(game.id);
    try {
      const res = await window.unitrans.cleanUnhook(game.id);
      onGamesChanged(res.games);
      onNotify(`Removed ${res.removedCount} UniTrans items cleanly (translations & backups preserved).`, 'info');
    } catch (err: any) {
      onNotify(err?.message || 'Unhook failed.', 'error');
    } finally {
      setBusyGameId(null);
    }
  };

  const handleRemove = async (game: UnityGameProfile) => {
    const updated = await window.unitrans.removeGame(game.id);
    onGamesChanged(updated);
    onNotify(`Removed "${game.name}" from library.`, 'info');
  };

  const handleUpdateRuntimeToggle = async (
    game: UnityGameProfile,
    patch: Partial<UnityGameProfile['runtimeConfig']>
  ) => {
    const next: UnityGameProfile = {
      ...game,
      runtimeConfig: { ...game.runtimeConfig, ...patch },
    };
    const updated = await window.unitrans.updateGame(next);
    onGamesChanged(updated);
  };

  const handleDownloadRuntime = async (backend: 'mono' | 'il2cpp', arch: 'x64' | 'x86') => {
    const key = `${backend}-${arch}`;
    setDownloadingKey(key);
    try {
      const st = await window.unitrans.downloadRuntime(backend, arch);
      onRuntimeChanged(st);
      onNotify(`Downloaded BepInEx ${backend.toUpperCase()} (${arch}).`, 'success');
    } catch (err: any) {
      onNotify(err?.message || 'Download failed.', 'error');
    } finally {
      setDownloadingKey(null);
    }
  };

  const handleImportRuntime = async (backend: 'mono' | 'il2cpp', arch: 'x64' | 'x86') => {
    const st = await window.unitrans.importRuntimeZip(backend, arch);
    if (st) {
      onRuntimeChanged(st);
      onNotify(`Imported BepInEx ${backend.toUpperCase()} (${arch}) ZIP.`, 'success');
    }
  };

  return (
    <div className="space-y-6">
      {/* Hero Drag & Drop Zone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        className={`relative rounded-2xl border-2 border-dashed p-7 text-center transition-all ${
          isDragging
            ? 'border-accent-400 bg-accent-500/15 scale-[1.005]'
            : 'border-slate-700/80 bg-surface-900/70 hover:border-slate-500'
        }`}
      >
        <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-500/20 text-accent-400">
          <Upload className="h-6 w-6" />
        </div>
        <h2 className="text-lg font-semibold text-white">{t('dropTitle')}</h2>
        <p className="mt-1 text-sm text-slate-400">{t('dropSubtitle')}</p>
        <div className="mt-4 flex items-center justify-center gap-3">
          <button onClick={handleBrowse} className="btn-primary">
            <Upload className="h-4 w-4" />
            {t('pickExeBtn')}
          </button>
        </div>
      </div>

      {/* Game Cards List */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold uppercase tracking-wider text-slate-400">
            {t('gameListTitle')} ({games.length})
          </h3>
        </div>

        {games.length === 0 ? (
          <div className="glass-card rounded-xl p-10 text-center text-slate-400">
            {t('noGamesYet')}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4">
            {games.map((game) => {
              const live = connectedMap[game.id];
              const isSelected = selectedGameId === game.id;
              const isBusy = busyGameId === game.id;

              return (
                <div
                  key={game.id}
                  onClick={() => onSelectGame(game.id)}
                  className={`glass-card cursor-pointer rounded-xl p-5 transition ${
                    isSelected
                      ? 'ring-2 ring-accent-500/70 border-accent-500/50'
                      : 'hover:border-slate-600/80'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="truncate text-base font-bold text-white">{game.name}</h4>
                        <span
                          className={`rounded-md px-2 py-0.5 text-xs font-semibold uppercase ${
                            game.backend === 'il2cpp'
                              ? 'bg-sky-500/20 text-sky-300 border border-sky-500/30'
                              : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                          }`}
                        >
                          {game.backend}
                        </span>
                        <span className="rounded-md bg-slate-800 px-2 py-0.5 text-xs font-mono text-slate-300">
                          {game.arch}
                        </span>
                        <span className="rounded-md bg-slate-800/80 px-2 py-0.5 text-xs font-mono text-slate-400">
                          Unity {game.unityVersion}
                        </span>
                        {live?.connected && (
                          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-xs font-semibold text-emerald-300 border border-emerald-500/40">
                            <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                            {t('runningScene')}: {live.scene || 'Active'}
                          </span>
                        )}
                      </div>

                      <p className="mt-1.5 truncate font-mono text-xs text-slate-400" title={game.exePath}>
                        {game.exePath}
                      </p>

                      {game.hasXUnityConflict && (
                        <div className="mt-2.5 flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200">
                          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                          <span>{t('xunityWarning')}</span>
                        </div>
                      )}

                      <div
                        className="mt-3 flex flex-wrap items-center gap-4 text-xs text-slate-300"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={game.runtimeConfig.translationEnabled}
                            onChange={(e) =>
                              handleUpdateRuntimeToggle(game, { translationEnabled: e.target.checked })
                            }
                            className="accent-accent-500"
                          />
                          {t('toggleRealtimeTrans')}
                        </label>
                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={game.runtimeConfig.autoResizeUi}
                            onChange={(e) =>
                              handleUpdateRuntimeToggle(game, { autoResizeUi: e.target.checked })
                            }
                            className="accent-accent-500"
                          />
                          {t('toggleAutoResize')}
                        </label>
                        <label className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={game.runtimeConfig.forceFontOverride}
                            onChange={(e) =>
                              handleUpdateRuntimeToggle(game, { forceFontOverride: e.target.checked })
                            }
                            className="accent-accent-500"
                          />
                          {t('toggleForceFont')} ({game.runtimeConfig.fontOverrideName})
                        </label>
                        <label className="inline-flex items-center gap-2">
                          <span>{t('fontScaleLabel')}: {Math.round(game.runtimeConfig.fontScale * 100)}%</span>
                          <input
                            type="range"
                            min={0.65}
                            max={1.3}
                            step={0.05}
                            value={game.runtimeConfig.fontScale}
                            onChange={(e) =>
                              handleUpdateRuntimeToggle(game, { fontScale: parseFloat(e.target.value) })
                            }
                            className="w-20 accent-accent-500"
                          />
                        </label>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2" onClick={(e) => e.stopPropagation()}>
                      <button
                        disabled={isBusy}
                        onClick={() => handleLaunch(game)}
                        className="btn-primary"
                      >
                        {isBusy ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                        {game.hasUniTransPlugin ? t('launchHooked') : t('installAndLaunch')}
                      </button>

                      <button
                        onClick={() => window.unitrans.openFolder(game.gameDir)}
                        className="btn-secondary"
                        title={t('openGameFolder')}
                      >
                        <FolderOpen className="h-4 w-4" />
                      </button>

                      {game.hasUniTransPlugin && (
                        <button
                          disabled={isBusy}
                          onClick={() => handleCleanUnhook(game)}
                          className="btn-secondary"
                          title={t('cleanUnhook')}
                        >
                          <Unplug className="h-4 w-4 text-amber-400" />
                          {t('cleanUnhook')}
                        </button>
                      )}

                      <button
                        onClick={() => handleRemove(game)}
                        className="btn-danger px-2.5"
                        title={t('removeFromList')}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* BepInEx Runtime & Plugin Status Panel */}
      <div className="glass-card rounded-xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div className="flex items-center gap-2">
            <Cpu className="h-5 w-5 text-accent-400" />
            <h3 className="text-sm font-semibold text-white">{t('runtimeManagerTitle')}</h3>
          </div>
          <div className="flex items-center gap-3 text-xs">
            <span className={`inline-flex items-center gap-1 ${runtimeStatus?.monoPluginBuilt ? 'text-emerald-400' : 'text-amber-400'}`}>
              {runtimeStatus?.monoPluginBuilt ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
              UniTrans.Mono.dll
            </span>
            <span className={`inline-flex items-center gap-1 ${runtimeStatus?.il2cppPluginBuilt ? 'text-emerald-400' : 'text-amber-400'}`}>
              {runtimeStatus?.il2cppPluginBuilt ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
              UniTrans.IL2CPP.dll
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
          {(
            [
              { backend: 'mono', arch: 'x64', label: 'BepInEx 5 Mono (x64)', ready: runtimeStatus?.monoX64Ready },
              { backend: 'mono', arch: 'x86', label: 'BepInEx 5 Mono (x86)', ready: runtimeStatus?.monoX86Ready },
              { backend: 'il2cpp', arch: 'x64', label: 'BepInEx 6 IL2CPP (x64)', ready: runtimeStatus?.il2cppX64Ready },
              { backend: 'il2cpp', arch: 'x86', label: 'BepInEx 6 IL2CPP (x86)', ready: runtimeStatus?.il2cppX86Ready },
            ] as const
          ).map((rt) => {
            const key = `${rt.backend}-${rt.arch}`;
            return (
              <div key={key} className="rounded-lg border border-slate-800 bg-surface-950/70 p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-200">{rt.label}</span>
                  {rt.ready ? (
                    <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
                      {t('readyBadge')}
                    </span>
                  ) : (
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                      {t('notDownloadedBadge')}
                    </span>
                  )}
                </div>
                <div className="mt-3 flex items-center gap-2">
                  <button
                    disabled={downloadingKey === key}
                    onClick={() => handleDownloadRuntime(rt.backend, rt.arch)}
                    className="btn-secondary flex-1 py-1.5 text-xs"
                  >
                    {downloadingKey === key ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    {rt.ready ? t('redownloadBtn') : t('autoDownloadBtn')}
                  </button>
                  <button
                    onClick={() => handleImportRuntime(rt.backend, rt.arch)}
                    className="btn-secondary px-2 py-1.5 text-xs"
                    title={t('importZipTooltip')}
                  >
                    <FileArchive className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <p className="mt-3 flex items-center gap-1.5 text-xs text-slate-400">
          <Sparkles className="h-3.5 w-3.5 text-accent-400" />
          {t('shortcutsHint')}
        </p>
      </div>
    </div>
  );
};
