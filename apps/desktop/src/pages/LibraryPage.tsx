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
        `Đã thêm "${res.profile.name}" (${res.profile.backend.toUpperCase()} ${res.profile.arch}, Unity ${res.profile.unityVersion})`,
        'success'
      );
    } catch (err: any) {
      onNotify(err?.message || 'Không thể nhận diện game Unity.', 'error');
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
      onNotify('Hãy kéo thả đúng file .exe chính của game Unity.', 'error');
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
      onNotify(`Đã triển khai plugin & khởi chạy "${game.name}" (PID ${res.pid}). Chờ game kết nối IPC...`, 'success');
    } catch (err: any) {
      onNotify(err?.message || 'Lỗi khởi chạy game.', 'error');
    } finally {
      setBusyGameId(null);
    }
  };

  const handleCleanUnhook = async (game: UnityGameProfile) => {
    setBusyGameId(game.id);
    try {
      const res = await window.unitrans.cleanUnhook(game.id);
      onGamesChanged(res.games);
      onNotify(`Đã gỡ sạch ${res.removedCount} mục UniTrans khỏi thư mục game (giữ nguyên file dịch & backup).`, 'info');
    } catch (err: any) {
      onNotify(err?.message || 'Lỗi gỡ plugin.', 'error');
    } finally {
      setBusyGameId(null);
    }
  };

  const handleRemove = async (game: UnityGameProfile) => {
    const updated = await window.unitrans.removeGame(game.id);
    onGamesChanged(updated);
    onNotify(`Đã xóa "${game.name}" khỏi danh sách.`, 'info');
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
      onNotify(`Đã tải xong BepInEx ${backend.toUpperCase()} (${arch}).`, 'success');
    } catch (err: any) {
      onNotify(err?.message || 'Tải BepInEx thất bại.', 'error');
    } finally {
      setDownloadingKey(null);
    }
  };

  const handleImportRuntime = async (backend: 'mono' | 'il2cpp', arch: 'x64' | 'x86') => {
    const st = await window.unitrans.importRuntimeZip(backend, arch);
    if (st) {
      onRuntimeChanged(st);
      onNotify(`Đã nhập file ZIP BepInEx ${backend.toUpperCase()} (${arch}).`, 'success');
    }
  };

  return (
    <div className="space-y-6">
      {/* Hero Drag & Drop Zone (MTool style) */}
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
        <h2 className="text-lg font-semibold text-white">Kéo thả file Game.exe (Unity) vào đây</h2>
        <p className="mt-1 text-sm text-slate-400">
          Tự động nhận diện <span className="text-emerald-400 font-medium">Unity Mono</span> hoặc{' '}
          <span className="text-sky-400 font-medium">Unity IL2CPP</span> (x64/x86), phiên bản Unity, thư mục Save và PlayerPrefs.
        </p>
        <div className="mt-4 flex items-center justify-center gap-3">
          <button onClick={handleBrowse} className="btn-primary">
            <Upload className="h-4 w-4" />
            Chọn file Game.exe
          </button>
        </div>
      </div>

      {/* Game Cards List */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold uppercase tracking-wider text-slate-400">
            Danh sách Game Unity ({games.length})
          </h3>
        </div>

        {games.length === 0 ? (
          <div className="glass-card rounded-xl p-10 text-center text-slate-400">
            Chưa có game nào. Hãy kéo thả file <code className="text-slate-200">.exe</code> của game Unity R18/VN/RPG vào khung bên trên để bắt đầu!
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
                            ĐANG CHẠY • Scene: {live.scene || 'Active'}
                          </span>
                        )}
                      </div>

                      <p className="mt-1.5 truncate font-mono text-xs text-slate-400" title={game.exePath}>
                        {game.exePath}
                      </p>

                      {game.hasXUnityConflict && (
                        <div className="mt-2.5 flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-200">
                          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                          <span>
                            Phát hiện game có sẵn <b>XUnity.AutoTranslator</b> — nên tắt 1 bên để tránh hai hook dịch tranh nhau text.
                          </span>
                        </div>
                      )}

                      {/* Quick per-game UI/Font toggles */}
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
                          Bật dịch Realtime (Alt+T)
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
                          Tự co chữ vừa nút/menu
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
                          Ép Font tiếng Việt ({game.runtimeConfig.fontOverrideName})
                        </label>
                        <label className="inline-flex items-center gap-2">
                          <span>Cỡ chữ: {Math.round(game.runtimeConfig.fontScale * 100)}%</span>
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

                    {/* Action Buttons */}
                    <div className="flex flex-wrap items-center gap-2" onClick={(e) => e.stopPropagation()}>
                      <button
                        disabled={isBusy}
                        onClick={() => handleLaunch(game)}
                        className="btn-primary"
                      >
                        {isBusy ? (
                          <RefreshCw className="h-4 w-4 animate-spin" />
                        ) : (
                          <Play className="h-4 w-4" />
                        )}
                        {game.hasUniTransPlugin ? 'Chạy Game (Hook)' : 'Cài Plugin & Chạy'}
                      </button>

                      <button
                        onClick={() => window.unitrans.openFolder(game.gameDir)}
                        className="btn-secondary"
                        title="Mở thư mục game"
                      >
                        <FolderOpen className="h-4 w-4" />
                      </button>

                      {game.hasUniTransPlugin && (
                        <button
                          disabled={isBusy}
                          onClick={() => handleCleanUnhook(game)}
                          className="btn-secondary"
                          title="Gỡ sạch UniTrans/BepInEx khỏi thư mục game"
                        >
                          <Unplug className="h-4 w-4 text-amber-400" />
                          Gỡ Hook
                        </button>
                      )}

                      <button
                        onClick={() => handleRemove(game)}
                        className="btn-danger px-2.5"
                        title="Xóa khỏi danh sách"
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
            <h3 className="text-sm font-semibold text-white">
              Quản lý Runtime Injection (BepInEx 5 Mono & BepInEx 6 IL2CPP)
            </h3>
          </div>
          <div className="flex items-center gap-3 text-xs">
            <span
              className={`inline-flex items-center gap-1 ${
                runtimeStatus?.monoPluginBuilt ? 'text-emerald-400' : 'text-amber-400'
              }`}
            >
              {runtimeStatus?.monoPluginBuilt ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
              UniTrans.Mono.dll
            </span>
            <span
              className={`inline-flex items-center gap-1 ${
                runtimeStatus?.il2cppPluginBuilt ? 'text-emerald-400' : 'text-amber-400'
              }`}
            >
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
                      SẴN SÀNG
                    </span>
                  ) : (
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                      CHƯA TẢI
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
                    {rt.ready ? 'Tải lại' : 'Tải tự động'}
                  </button>
                  <button
                    onClick={() => handleImportRuntime(rt.backend, rt.arch)}
                    className="btn-secondary px-2 py-1.5 text-xs"
                    title="Nhập file ZIP BepInEx tải thủ công"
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
          Phím tắt ngay trong game: <code className="text-slate-200">F8</code> mở Quick HUD nổi •{' '}
          <code className="text-slate-200">Alt+T</code> bật/tắt bản dịch tức thì •{' '}
          <code className="text-slate-200">Alt+R</code> quét lại toàn bộ UI màn hình hiện tại.
        </p>
      </div>
    </div>
  );
};
