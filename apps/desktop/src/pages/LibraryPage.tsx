import React, { useEffect, useState } from 'react';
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
  Search,
  Plus,
  X,
  ExternalLink,
  Eye,
  RotateCcw,
  PackagePlus,
  FolderPlus,
} from 'lucide-react';
import {
  ConnectedGameStatus,
  HookedScanResult,
  RuntimeStatusInfo,
  SteamScanResult,
  SteamUnityGameCandidate,
  UncensorPatchSummary,
  UnityGameProfile,
} from '../../shared/types';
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
  const [steamOpen, setSteamOpen] = useState(false);
  const [steamScanning, setSteamScanning] = useState(false);
  const [hookedScanning, setHookedScanning] = useState(false);
  const [steamScanResult, setSteamScanResult] = useState<SteamScanResult | null>(null);
  const [customSteamDirs, setCustomSteamDirs] = useState<string[]>([]);
  const [patchMap, setPatchMap] = useState<Record<string, UncensorPatchSummary[]>>({});

  useEffect(() => {
    if (!window.unitrans?.listUncensorPatches) return;
    window.unitrans
      .listUncensorPatches()
      .then((res: Record<string, UncensorPatchSummary[]>) => {
        if (res && typeof res === 'object') setPatchMap(res);
      })
      .catch(() => {});
  }, [games.length]);

  const handleAddExe = async (exePath: string, steamMeta?: { appId?: string; name?: string }) => {
    if (!exePath) return;
    try {
      const res = await window.unitrans.addGame(exePath, steamMeta);
      onGamesChanged(res.games);
      onSelectGame(res.profile.id);
      setSteamScanResult((prev) =>
        prev
          ? {
              ...prev,
              games: prev.games.map((g) =>
                g.exePath.toLowerCase() === res.profile.exePath.toLowerCase()
                  ? { ...g, alreadyAdded: true }
                  : g
              ),
            }
          : prev
      );
      onNotify(
        `Added "${res.profile.name}" (${res.profile.backend.toUpperCase()} ${res.profile.arch}, Unity ${res.profile.unityVersion}${res.profile.steamAppId ? `, Steam #${res.profile.steamAppId}` : ''})`,
        'success'
      );
    } catch (err: any) {
      onNotify(err?.message || 'Failed to detect Unity game.', 'error');
    }
  };

  const handleScanSteam = async (extraDirs: string[] = customSteamDirs) => {
    setSteamOpen(true);
    setSteamScanning(true);
    try {
      const res: SteamScanResult = await window.unitrans.scanSteamGames(extraDirs);
      setSteamScanResult(res);
      if (res.games.length > 0) {
        onNotify(`Steam Library: found ${res.games.length} Unity game(s) across ${res.libraries.length} library folder(s).`, 'success');
      } else if (res.steamFound) {
        onNotify(`Scanned ${res.libraries.length} Steam library folder(s): no Unity games installed.`, 'info');
      } else {
        onNotify('Steam installation not auto-detected. Use Browse Steam Folder to select it manually.', 'info');
      }
    } catch (err: any) {
      onNotify(err?.message || 'Steam scan failed.', 'error');
    } finally {
      setSteamScanning(false);
    }
  };

  const handlePickCustomSteamDir = async () => {
    const dir = await window.unitrans.pickSteamDir();
    if (!dir) return;
    const nextDirs = Array.from(new Set([...customSteamDirs, dir]));
    setCustomSteamDirs(nextDirs);
    await handleScanSteam(nextDirs);
  };

  const handleAddSteamCandidate = async (cand: SteamUnityGameCandidate) => {
    await handleAddExe(cand.exePath, { appId: cand.appId, name: cand.name });
  };

  const handleAddAllSteamGames = async () => {
    if (!steamScanResult) return;
    const toAdd = steamScanResult.games.filter((g) => !g.alreadyAdded);
    let added = 0;
    for (const cand of toAdd) {
      try {
        const res = await window.unitrans.addGame(cand.exePath, { appId: cand.appId, name: cand.name });
        onGamesChanged(res.games);
        if (added === 0) onSelectGame(res.profile.id);
        added++;
      } catch {
        // skip invalid
      }
    }
    if (added > 0) {
      setSteamScanResult((prev) =>
        prev ? { ...prev, games: prev.games.map((g) => ({ ...g, alreadyAdded: true })) } : prev
      );
      onNotify(`Added ${added} Steam Unity game(s) to your library!`, 'success');
    }
  };

  const handleBrowse = async () => {
    const picked = await window.unitrans.pickExe();
    if (picked) await handleAddExe(picked);
  };

  const handleScanHooked = async () => {
    setHookedScanning(true);
    try {
      const res: HookedScanResult = await window.unitrans.scanHookedGames();
      if (res.canceled) return;
      onGamesChanged(res.games);
      if (res.addedCount > 0) {
        if (!selectedGameId && res.games.length > 0) {
          onSelectGame(res.games[0].id);
        }
        onNotify(
          `Recovered ${res.addedCount} hooked Unity game(s): ${res.addedNames.join(', ')}${
            res.alreadyCount > 0 ? ` (${res.alreadyCount} already in library)` : ''
          }.`,
          'success'
        );
      } else if (res.alreadyCount > 0) {
        onNotify(`Found ${res.alreadyCount} hooked game(s) — all are already in your library.`, 'info');
      } else {
        onNotify(`No previously hooked UniTrans games found in "${res.rootDir}".`, 'info');
      }
    } catch (err: any) {
      onNotify(err?.message || 'Failed to scan for hooked games.', 'error');
    } finally {
      setHookedScanning(false);
    }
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

  const handleLaunch = async (game: UnityGameProfile, directExe = false) => {
    setBusyGameId(game.id);
    try {
      const res = await window.unitrans.deployAndLaunch(game.id, { directExe });
      onGamesChanged(res.games);
      onSelectGame(game.id);
      if (res.launchMode === 'steam') {
        onNotify(`Launching "${game.name}" via Valve Steam (AppID ${game.steamAppId}). Waiting for IPC connection...`, 'success');
      } else {
        onNotify(`Launched "${game.name}" (PID ${res.pid}). Waiting for IPC connection...`, 'success');
      }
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

  const handleSweepUnmosaic = async (game: UnityGameProfile) => {
    try {
      if (!game.runtimeConfig.unmosaicEnabled) {
        await handleUpdateRuntimeToggle(game, { unmosaicEnabled: true });
      }
      const res = await window.unitrans.sweepUnmosaic(game.id);
      const total = Number(res?.affectedCount || 0);
      const samples = Array.isArray(res?.samples) && res.samples.length > 0 ? ` (${res.samples.slice(0, 4).join(', ')})` : '';
      onNotify(
        total > 0
          ? `Unmosaic active: neutralized ${total} mosaic/censor layer(s)${samples}.`
          : `Unmosaic scan complete: no runtime shader/mesh/script mosaic layers found in current scene (press Alt+M again during H-scenes).`,
        total > 0 ? 'success' : 'info'
      );
    } catch (err: any) {
      onNotify(err?.message || 'Unmosaic sweep failed.', 'error');
    }
  };

  const handleInstallUnmosaic = async (game: UnityGameProfile) => {
    setBusyGameId(game.id);
    try {
      const res = await window.unitrans.installUnmosaic(game.id);
      onGamesChanged(res.games);
      const hits = Number(res?.sweepResult?.affectedCount || 0);
      onNotify(
        hits > 0
          ? `Installed Unmosaic for "${game.name}" & neutralized ${hits} live mosaic layer(s)!`
          : `Installed Unmosaic for "${game.name}"! Runs automatically every time you play (original game files untouched).`,
        'success'
      );
    } catch (err: any) {
      onNotify(err?.message || 'Failed to install Unmosaic.', 'error');
    } finally {
      setBusyGameId(null);
    }
  };

  const handleRestoreUnmosaic = async (game: UnityGameProfile) => {
    setBusyGameId(game.id);
    try {
      const res = await window.unitrans.restoreUnmosaic(game.id);
      onGamesChanged(res.games);
      onNotify(`Restored original mosaic state for "${game.name}".`, 'info');
    } catch (err: any) {
      onNotify(err?.message || 'Failed to restore Unmosaic.', 'error');
    } finally {
      setBusyGameId(null);
    }
  };

  const handleInstallPatch = async (game: UnityGameProfile, mode: 'file' | 'folder') => {
    const picked =
      mode === 'file'
        ? await window.unitrans.pickUncensorPatchFile(game.id)
        : await window.unitrans.pickUncensorPatchFolder(game.id);
    if (!picked) return;

    setBusyGameId(game.id);
    try {
      const res = await window.unitrans.installUncensorPatch(game.id, picked);
      setPatchMap((prev) => ({ ...prev, [game.id]: res.patches || [] }));
      const s: UncensorPatchSummary = res.summary;
      onNotify(
        `Installed patch "${s.patchName}" (${s.totalFiles} files: ${s.overwrittenCount} original files safely backed up, ${s.addedCount} added).`,
        'success'
      );
    } catch (err: any) {
      onNotify(err?.message || 'Failed to install uncensor patch.', 'error');
    } finally {
      setBusyGameId(null);
    }
  };

  const handleRestorePatches = async (game: UnityGameProfile) => {
    setBusyGameId(game.id);
    try {
      const res = await window.unitrans.restoreUncensorPatches(game.id);
      setPatchMap((prev) => {
        const next = { ...prev };
        delete next[game.id];
        return next;
      });
      onNotify(
        `Restored "${game.name}" to 100% original files (${res.restoredFiles} originals restored, ${res.removedFiles} patch files removed).`,
        'success'
      );
    } catch (err: any) {
      onNotify(err?.message || 'Failed to restore original files.', 'error');
    } finally {
      setBusyGameId(null);
    }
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
        <div className="mt-4 flex flex-wrap items-center justify-center gap-3">
          <button onClick={handleBrowse} className="btn-primary">
            <Upload className="h-4 w-4" />
            {t('pickExeBtn')}
          </button>
          <button
            disabled={steamScanning}
            onClick={() => handleScanSteam()}
            className="inline-flex items-center gap-2 rounded-xl border border-sky-500/40 bg-sky-500/15 px-4 py-2 text-sm font-semibold text-sky-200 hover:bg-sky-500/25 hover:border-sky-400 transition disabled:opacity-50"
          >
            {steamScanning ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4 text-sky-300" />}
            {t('scanSteamBtn')}
          </button>
          <button
            disabled={hookedScanning}
            onClick={handleScanHooked}
            className="inline-flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-4 py-2 text-sm font-semibold text-emerald-200 hover:bg-emerald-500/25 hover:border-emerald-400 transition disabled:opacity-50"
          >
            {hookedScanning ? (
              <RefreshCw className="h-4 w-4 animate-spin" />
            ) : (
              <FolderOpen className="h-4 w-4 text-emerald-300" />
            )}
            {t('scanHookedBtn')}
          </button>
        </div>
      </div>

      {/* Steam Library Unity Scanner Results Panel */}
      {steamOpen && (
        <div className="glass-card rounded-2xl border border-sky-500/40 bg-sky-950/15 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <span className="rounded bg-sky-500/25 border border-sky-400/40 px-1.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wider text-sky-300">
                  STEAM
                </span>
                {t('steamPanelTitle')}
              </h3>
              {steamScanResult && !steamScanning && (
                <p className="mt-1 text-xs text-slate-400">
                  {t('steamLibrariesLabel')}: <b className="text-slate-200">{steamScanResult.libraries.length}</b> •{' '}
                  {t('steamUnityFoundLabel')}: <b className="text-sky-300">{steamScanResult.games.length}</b>
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button onClick={handlePickCustomSteamDir} className="btn-secondary text-xs py-1.5">
                <FolderOpen className="h-3.5 w-3.5 text-sky-400" />
                {t('steamBrowseDirBtn')}
              </button>
              <button disabled={steamScanning} onClick={() => handleScanSteam()} className="btn-secondary text-xs py-1.5">
                <RefreshCw className={`h-3.5 w-3.5 ${steamScanning ? 'animate-spin' : ''}`} />
                {t('rescanBtn')}
              </button>
              {steamScanResult && steamScanResult.games.some((g) => !g.alreadyAdded) && (
                <button onClick={handleAddAllSteamGames} className="btn-primary text-xs py-1.5">
                  <Plus className="h-3.5 w-3.5" />
                  {t('steamAddAllBtn')} ({steamScanResult.games.filter((g) => !g.alreadyAdded).length})
                </button>
              )}
              <button
                onClick={() => setSteamOpen(false)}
                className="btn-secondary px-2 py-1.5 text-xs"
                title={t('closeBtn')}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {steamScanning ? (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-sky-200">
              <RefreshCw className="h-4 w-4 animate-spin" />
              {t('steamScanning')}
            </div>
          ) : steamScanResult && !steamScanResult.steamFound ? (
            <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-4 text-xs text-amber-200">
              {t('steamNotFound')}
            </div>
          ) : steamScanResult && steamScanResult.games.length === 0 ? (
            <div className="rounded-xl border border-slate-800 bg-surface-950/60 p-4 text-xs text-slate-400">
              {t('steamNoUnityGames')}
            </div>
          ) : steamScanResult ? (
            <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
              {steamScanResult.games.map((cand) => (
                <div
                  key={`${cand.appId}-${cand.exePath}`}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-surface-950/75 px-4 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-sm text-white truncate">{cand.name}</span>
                      <span className="rounded bg-sky-500/20 border border-sky-500/35 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-sky-300">
                        Steam #{cand.appId}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                          cand.backend === 'il2cpp'
                            ? 'bg-sky-500/20 text-sky-300'
                            : 'bg-emerald-500/20 text-emerald-300'
                        }`}
                      >
                        {cand.backend} {cand.arch}
                      </span>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                        Unity {cand.unityVersion}
                      </span>
                    </div>
                    <p className="mt-1 truncate font-mono text-[11px] text-slate-500" title={cand.exePath}>
                      {cand.exePath}
                    </p>
                  </div>

                  {cand.alreadyAdded ? (
                    <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-300">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {t('steamAddedBadge')}
                    </span>
                  ) : (
                    <button
                      onClick={() => handleAddSteamCandidate(cand)}
                      className="btn-primary text-xs py-1.5"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      {t('steamAddBtn')}
                    </button>
                  )}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      )}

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
              const installedPatches = patchMap[game.id] || [];
              const unmosaicInstalled = Boolean(game.runtimeConfig.unmosaicEnabled && game.hasUniTransPlugin);
              const totalPatchFiles = installedPatches.reduce((sum, p) => sum + p.totalFiles, 0);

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
                        {game.steamAppId && (
                          <span
                            title={t('steamBadgeHint')}
                            className="inline-flex items-center gap-1 rounded-md border border-sky-400/40 bg-sky-500/20 px-2 py-0.5 font-mono text-[11px] font-bold text-sky-200"
                          >
                            STEAM #{game.steamAppId}
                          </span>
                        )}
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

                      {/* Dedicated Install / Restore Unmosaic & External Uncensor Patch Bar */}
                      <div
                        className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-rose-500/25 bg-rose-950/15 px-3 py-2 text-xs"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span className="font-semibold text-rose-200 mr-1">{t('uncensorBarTitle')}</span>

                        {unmosaicInstalled ? (
                          <>
                            <span
                              title={t('unmosaicTooltip')}
                              className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300"
                            >
                              <CheckCircle2 className="h-3 w-3" />
                              {t('unmosaicInstalledBadge')}
                              {live?.connected && (live.unmosaicCount ?? 0) > 0 && (
                                <span className="font-mono text-[10px] text-emerald-200">({live.unmosaicCount})</span>
                              )}
                            </span>
                            {live?.connected && (
                              <button
                                disabled={isBusy}
                                onClick={() => handleSweepUnmosaic(game)}
                                title={t('unmosaicTooltip')}
                                className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-500/15 px-2 py-1 text-[11px] font-medium text-rose-200 hover:bg-rose-500/25 transition"
                              >
                                <Eye className="h-3 w-3" />
                                {t('sweepUnmosaicBtn')}
                              </button>
                            )}
                            <button
                              disabled={isBusy}
                              onClick={() => handleRestoreUnmosaic(game)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-surface-900/90 px-2 py-1 text-[11px] font-medium text-slate-300 hover:border-amber-400/50 hover:text-amber-200 transition"
                            >
                              <RotateCcw className="h-3 w-3" />
                              {t('restoreUnmosaicBtn')}
                            </button>
                          </>
                        ) : (
                          <button
                            disabled={isBusy}
                            onClick={() => handleInstallUnmosaic(game)}
                            title={t('unmosaicTooltip')}
                            className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-500/20 px-2.5 py-1 text-[11px] font-semibold text-rose-100 hover:bg-rose-500/30 transition"
                          >
                            <Eye className="h-3.5 w-3.5 text-rose-300" />
                            {t('installUnmosaicBtn')}
                          </button>
                        )}

                        <span className="h-4 w-px bg-slate-700/80 mx-0.5" />

                        <button
                          disabled={isBusy}
                          onClick={() => handleInstallPatch(game, 'file')}
                          title={t('patchBackupTooltip')}
                          className="inline-flex items-center gap-1 rounded-md border border-violet-500/40 bg-violet-500/15 px-2.5 py-1 text-[11px] font-medium text-violet-200 hover:bg-violet-500/25 transition"
                        >
                          <PackagePlus className="h-3.5 w-3.5 text-violet-300" />
                          {t('installPatchFileBtn')}
                        </button>
                        <button
                          disabled={isBusy}
                          onClick={() => handleInstallPatch(game, 'folder')}
                          title={`${t('installPatchFolderBtn')} — ${t('patchBackupTooltip')}`}
                          className="inline-flex items-center gap-1 rounded-md border border-violet-500/35 bg-violet-500/10 px-2 py-1 text-[11px] font-medium text-violet-200 hover:bg-violet-500/20 transition"
                        >
                          <FolderPlus className="h-3.5 w-3.5 text-violet-300" />
                          {t('installPatchFolderBtn')}
                        </button>

                        {installedPatches.length > 0 && (
                          <>
                            <span
                              title={installedPatches.map((p) => `${p.patchName} (${p.totalFiles} files)`).join('\n')}
                              className="inline-flex items-center gap-1 rounded-md border border-violet-400/40 bg-violet-500/20 px-2 py-0.5 text-[11px] font-semibold text-violet-200"
                            >
                              <CheckCircle2 className="h-3 w-3" />
                              {t('patchInstalledBadge')}: {installedPatches.length} ({totalPatchFiles})
                            </span>
                            <button
                              disabled={isBusy}
                              onClick={() => handleRestorePatches(game)}
                              className="inline-flex items-center gap-1 rounded-md border border-amber-500/45 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25 transition"
                            >
                              <RotateCcw className="h-3.5 w-3.5 text-amber-300" />
                              {t('restorePatchBtn')}
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2" onClick={(e) => e.stopPropagation()}>
                      <button
                        disabled={isBusy}
                        onClick={() => handleLaunch(game, false)}
                        className="btn-primary"
                      >
                        {isBusy ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                        {game.steamAppId
                          ? t('steamLaunchViaSteam')
                          : game.hasUniTransPlugin
                          ? t('launchHooked')
                          : t('installAndLaunch')}
                      </button>

                      {game.steamAppId && (
                        <button
                          disabled={isBusy}
                          onClick={() => handleLaunch(game, true)}
                          className="btn-secondary px-2.5"
                          title={t('steamLaunchDirectTooltip')}
                        >
                          <ExternalLink className="h-4 w-4 text-slate-300" />
                        </button>
                      )}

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
