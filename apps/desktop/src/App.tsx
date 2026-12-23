import React, { useEffect, useMemo, useState } from 'react';
import {
  Gamepad2,
  Languages,
  Sliders,
  HardDrive,
  Settings,
  Terminal,
  ChevronUp,
  ChevronDown,
  Radio,
} from 'lucide-react';
import {
  AppSettings,
  ConnectedGameStatus,
  RuntimeStatusInfo,
  UnityGameProfile,
} from '../shared/types';
import { LibraryPage } from './pages/LibraryPage';
import { TranslatorPage } from './pages/TranslatorPage';
import { StatScannerPage } from './pages/StatScannerPage';
import { SaveEditorPage } from './pages/SaveEditorPage';
import { SettingsPage } from './pages/SettingsPage';

type NavTab = 'library' | 'translator' | 'stats' | 'saves' | 'settings';

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('library');
  const [games, setGames] = useState<UnityGameProfile[]>([]);
  const [selectedGameId, setSelectedGameId] = useState('');
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [runtimeStatus, setRuntimeStatus] = useState<RuntimeStatusInfo | null>(null);
  const [connectedMap, setConnectedMap] = useState<Record<string, ConnectedGameStatus>>({});
  const [liveFeedVersion, setLiveFeedVersion] = useState(0);
  const [logs, setLogs] = useState<Array<{ time: string; message: string }>>([]);
  const [logsOpen, setLogsOpen] = useState(false);
  const [toast, setToast] = useState<{ message: string; tone: 'info' | 'success' | 'error' } | null>(null);

  const notify = (message: string, tone: 'info' | 'success' | 'error' = 'info') => {
    setToast({ message, tone });
    setLogs((prev) => [{ time: new Date().toLocaleTimeString(), message }, ...prev].slice(0, 120));
  };

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    if (!window.unitrans) return;
    Promise.all([
      window.unitrans.listGames(),
      window.unitrans.getSettings(),
      window.unitrans.getRuntimeStatus(),
      window.unitrans.getConnectedGames(),
    ]).then(([loadedGames, loadedSettings, rtStatus, connected]) => {
      setGames(loadedGames || []);
      if (loadedGames?.length > 0) setSelectedGameId(loadedGames[0].id);
      setSettings(loadedSettings);
      setRuntimeStatus(rtStatus);
      const map: Record<string, ConnectedGameStatus> = {};
      (connected || []).forEach((c: ConnectedGameStatus) => (map[c.gameId] = c));
      setConnectedMap(map);
    });

    const unsubs = [
      window.unitrans.onEvent('bridge:game-connected', (status: ConnectedGameStatus) => {
        setConnectedMap((prev) => ({ ...prev, [status.gameId]: status }));
        setSelectedGameId((cur) => cur || status.gameId);
        notify(`Game đã kết nối IPC: ${status.productName || status.gameId} (${status.backend.toUpperCase()})`, 'success');
      }),
      window.unitrans.onEvent('bridge:game-disconnected', ({ gameId }: { gameId: string }) => {
        setConnectedMap((prev) => {
          const next = { ...prev };
          delete next[gameId];
          return next;
        });
        notify(`Game đã ngắt kết nối IPC.`, 'info');
      }),
      window.unitrans.onEvent('bridge:heartbeat', (status: ConnectedGameStatus) => {
        setConnectedMap((prev) => ({ ...prev, [status.gameId]: status }));
      }),
      window.unitrans.onEvent('bridge:text-captured', () => {
        setLiveFeedVersion((v) => v + 1);
      }),
      window.unitrans.onEvent('app:log', (entry: { time: string; message: string }) => {
        setLogs((prev) =>
          [{ time: new Date(entry.time).toLocaleTimeString(), message: entry.message }, ...prev].slice(0, 120)
        );
      }),
    ];

    return () => unsubs.forEach((u) => u());
  }, []);

  const selectedGame = useMemo(
    () => games.find((g) => g.id === selectedGameId) || games[0],
    [games, selectedGameId]
  );
  const liveStatus = selectedGame ? connectedMap[selectedGame.id] : undefined;

  const navItems: Array<{ id: NavTab; label: string; icon: React.ComponentType<any>; badge?: string }> = [
    { id: 'library', label: 'Thư viện Game', icon: Gamepad2, badge: games.length ? String(games.length) : undefined },
    { id: 'translator', label: 'Dịch Game & UI', icon: Languages, badge: liveStatus ? String(liveStatus.cachedCount) : undefined },
    { id: 'stats', label: 'Quét & Sửa Chỉ Số', icon: Sliders, badge: liveStatus?.frozenCount ? `🔒${liveStatus.frozenCount}` : undefined },
    { id: 'saves', label: 'File Save & Prefs', icon: HardDrive },
    { id: 'settings', label: 'Bộ Máy Dịch & AI', icon: Settings },
  ];

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-surface-950 text-slate-100">
      {/* Left Navigation Sidebar */}
      <aside className="flex w-64 shrink-0 flex-col border-r border-slate-800/80 bg-surface-900/95">
        <div className="p-5 border-b border-slate-800/80">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-accent-500 to-rose-500 font-black text-white shadow-lg shadow-accent-500/25">
              UT
            </div>
            <div>
              <h1 className="text-sm font-extrabold tracking-tight text-white">UniTrans Studio</h1>
              <p className="text-[11px] text-slate-400">Unity Mono & IL2CPP Suite</p>
            </div>
          </div>
        </div>

        {/* Active Game Switcher */}
        <div className="p-3 border-b border-slate-800/80">
          <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1.5 px-1">
            Game đang chọn
          </label>
          {games.length > 0 ? (
            <select
              value={selectedGame?.id || ''}
              onChange={(e) => setSelectedGameId(e.target.value)}
              className="input-dark text-xs py-1.5"
            >
              {games.map((g) => (
                <option key={g.id} value={g.id}>
                  {connectedMap[g.id]?.connected ? '🟢 ' : '⚪ '}
                  {g.name} ({g.backend.toUpperCase()})
                </option>
              ))}
            </select>
          ) : (
            <div className="rounded-lg border border-slate-800 bg-surface-950/60 px-2.5 py-2 text-xs text-slate-500">
              Chưa chọn game nào
            </div>
          )}
        </div>

        {/* Nav Links */}
        <nav className="flex-1 p-3 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setActiveTab(item.id)}
                className={`flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                  active
                    ? 'bg-accent-500/20 text-white border border-accent-500/40 shadow-sm'
                    : 'text-slate-400 hover:bg-surface-800/70 hover:text-slate-100 border border-transparent'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className={`h-4 w-4 ${active ? 'text-accent-400' : ''}`} />
                  {item.label}
                </span>
                {item.badge && (
                  <span className="rounded-md bg-surface-800 px-1.5 py-0.5 text-[10px] font-mono text-slate-300">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Live Telemetry Footer */}
        <div className="border-t border-slate-800/80 p-3.5 text-xs">
          {liveStatus?.connected ? (
            <div className="space-y-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3">
              <div className="flex items-center gap-1.5 font-semibold text-emerald-300">
                <Radio className="h-3.5 w-3.5 animate-pulse" />
                IPC ĐÃ KẾT NỐI
              </div>
              <div className="grid grid-cols-2 gap-1 text-[11px] text-slate-300">
                <span>UI Hook: <b>{liveStatus.hookedCount}</b></span>
                <span>Đã dịch: <b>{liveStatus.cachedCount}</b></span>
                <span>Khóa: <b>{liveStatus.frozenCount}</b></span>
                <span>Engine: <b className="uppercase">{liveStatus.backend}</b></span>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-slate-800 bg-surface-950/70 p-3 text-slate-400">
              <div className="font-medium text-slate-300">IPC Port {settings?.ipcPort || 39555}</div>
              <div className="mt-0.5 text-[11px]">Sẵn sàng chờ game Unity kết nối...</div>
            </div>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex flex-1 flex-col min-w-0 overflow-hidden">
        {/* Top Status Bar */}
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-slate-800/80 bg-surface-900/60 px-6">
          <div className="flex items-center gap-3 min-w-0">
            <h2 className="text-base font-bold text-white">
              {navItems.find((n) => n.id === activeTab)?.label}
            </h2>
            {selectedGame && (
              <span className="truncate rounded-full border border-slate-700 bg-surface-800 px-3 py-0.5 text-xs text-slate-300">
                {selectedGame.name}
              </span>
            )}
          </div>

          <div className="flex items-center gap-3 text-xs text-slate-400">
            <span>
              Engine dịch:{' '}
              <b className="text-accent-400 uppercase">{settings?.activeProvider || 'google_free'}</b>
            </span>
            <span>
              {settings?.sourceLang?.toUpperCase()} → {settings?.targetLang?.toUpperCase()}
            </span>
          </div>
        </header>

        {/* Scrollable Workspace */}
        <main className="flex-1 overflow-y-auto p-6">
          {activeTab === 'library' && (
            <LibraryPage
              games={games}
              selectedGameId={selectedGame?.id || ''}
              onSelectGame={setSelectedGameId}
              connectedMap={connectedMap}
              runtimeStatus={runtimeStatus}
              onGamesChanged={setGames}
              onRuntimeChanged={setRuntimeStatus}
              onNotify={notify}
            />
          )}

          {activeTab === 'translator' && (
            <TranslatorPage
              gameId={selectedGame?.id || ''}
              liveStatus={liveStatus}
              liveFeedVersion={liveFeedVersion}
              onNotify={notify}
            />
          )}

          {activeTab === 'stats' && (
            <StatScannerPage
              gameId={selectedGame?.id || ''}
              liveStatus={liveStatus}
              onNotify={notify}
            />
          )}

          {activeTab === 'saves' && (
            <SaveEditorPage
              game={selectedGame}
              liveStatus={liveStatus}
              onNotify={notify}
            />
          )}

          {activeTab === 'settings' && settings && (
            <SettingsPage
              settings={settings}
              onSaveSettings={async (next) => {
                const saved = await window.unitrans.saveSettings(next);
                setSettings(saved);
              }}
              onNotify={notify}
            />
          )}
        </main>

        {/* Bottom Collapsible Log Console */}
        <footer className="shrink-0 border-t border-slate-800 bg-surface-900/95">
          <button
            onClick={() => setLogsOpen(!logsOpen)}
            className="flex w-full items-center justify-between px-4 py-1.5 text-xs text-slate-400 hover:text-slate-200"
          >
            <span className="flex items-center gap-2 font-mono">
              <Terminal className="h-3.5 w-3.5 text-accent-400" />
              Nhật ký hệ thống ({logs.length})
              {logs[0] && <span className="text-slate-500 truncate max-w-xl">— {logs[0].message}</span>}
            </span>
            {logsOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
          </button>
          {logsOpen && (
            <div className="h-36 overflow-y-auto border-t border-slate-800 bg-surface-950 px-4 py-2 font-mono text-[11px] space-y-1">
              {logs.map((l, idx) => (
                <div key={idx} className="text-slate-300">
                  <span className="text-slate-500">[{l.time}]</span> {l.message}
                </div>
              ))}
            </div>
          )}
        </footer>
      </div>

      {/* Floating Toast Notification */}
      {toast && (
        <div
          className={`fixed bottom-12 right-6 z-50 max-w-md rounded-xl border px-4 py-3 text-xs font-medium shadow-2xl backdrop-blur-md ${
            toast.tone === 'success'
              ? 'border-emerald-500/50 bg-emerald-950/90 text-emerald-100'
              : toast.tone === 'error'
              ? 'border-rose-500/50 bg-rose-950/90 text-rose-100'
              : 'border-accent-500/50 bg-surface-900/95 text-slate-100'
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}
