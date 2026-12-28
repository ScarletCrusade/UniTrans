import React, { useEffect, useMemo, useState } from 'react';
import {
  Gamepad2,
  Languages,
  ScanText,
  Sliders,
  Code2,
  HardDrive,
  Settings,
  Terminal,
  ChevronUp,
  ChevronDown,
  Radio,
  Globe,
  ShieldAlert,
  ExternalLink,
} from 'lucide-react';
import {
  AppMetaInfo,
  AppSettings,
  ConnectedGameStatus,
  RuntimeStatusInfo,
  UiLanguage,
  UnityGameProfile,
} from '../shared/types';
import { DICTIONARIES, I18nContext, I18nKey, UI_LANGUAGE_OPTIONS } from './i18n/translations';
import { LibraryPage } from './pages/LibraryPage';
import { TranslatorPage } from './pages/TranslatorPage';
import { ScreenOcrPage } from './pages/ScreenOcrPage';
import { StatScannerPage } from './pages/StatScannerPage';
import { MethodPatcherPage } from './pages/MethodPatcherPage';
import { SaveEditorPage } from './pages/SaveEditorPage';
import { SettingsPage } from './pages/SettingsPage';

type NavTab = 'library' | 'translator' | 'ocr' | 'stats' | 'patcher' | 'saves' | 'settings';

function detectDefaultUiLang(): UiLanguage {
  const nav = (navigator.language || 'en').toLowerCase();
  if (nav.startsWith('vi')) return 'vi';
  if (nav.startsWith('th')) return 'th';
  if (nav.startsWith('id')) return 'id';
  if (nav.startsWith('ms')) return 'ms';
  if (nav.startsWith('tl') || nav.startsWith('fil')) return 'tl';
  if (nav.startsWith('my')) return 'my';
  if (nav.startsWith('km')) return 'km';
  if (nav.startsWith('lo')) return 'lo';
  if (nav.startsWith('ko')) return 'ko';
  if (nav.startsWith('ru')) return 'ru';
  if (nav.startsWith('pt')) return 'pt';
  if (nav.startsWith('zh')) return 'zh';
  if (nav.startsWith('ja')) return 'ja';
  return 'en';
}

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('library');
  const [games, setGames] = useState<UnityGameProfile[]>([]);
  const [selectedGameId, setSelectedGameId] = useState('');
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [uiLang, setUiLang] = useState<UiLanguage>(detectDefaultUiLang);
  const [appInfo, setAppInfo] = useState<AppMetaInfo>({
    version: '2.2.0',
    author: 'ScarletCrusade',
    repoUrl: 'https://github.com/ScarletCrusade/UniTrans',
  });
  const [ocrAutoActive, setOcrAutoActive] = useState(false);
  const [runtimeStatus, setRuntimeStatus] = useState<RuntimeStatusInfo | null>(null);
  const [connectedMap, setConnectedMap] = useState<Record<string, ConnectedGameStatus>>({});
  const [liveFeedVersion, setLiveFeedVersion] = useState(0);
  const [logs, setLogs] = useState<Array<{ time: string; message: string }>>([]);
  const [logsOpen, setLogsOpen] = useState(false);
  const [toast, setToast] = useState<{ message: string; tone: 'info' | 'success' | 'error' } | null>(null);

  const t = (key: I18nKey) => DICTIONARIES[uiLang]?.[key] ?? DICTIONARIES.en[key] ?? key;

  const notify = (message: string, tone: 'info' | 'success' | 'error' = 'info') => {
    setToast({ message, tone });
    setLogs((prev) => [{ time: new Date().toLocaleTimeString(), message }, ...prev].slice(0, 120));
  };

  const handleChangeUiLanguage = async (nextLang: UiLanguage) => {
    setUiLang(nextLang);
    if (settings && window.unitrans) {
      const updated: AppSettings = { ...settings, uiLanguage: nextLang };
      const saved = await window.unitrans.saveSettings(updated);
      setSettings(saved);
    }
  };

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!window.unitrans) return;
    Promise.all([
      window.unitrans.listGames(),
      window.unitrans.getSettings(),
      window.unitrans.getRuntimeStatus(),
      window.unitrans.getConnectedGames(),
      window.unitrans.getAppInfo?.().catch(() => null),
    ]).then(([loadedGames, loadedSettings, rtStatus, connected, meta]) => {
      setGames(loadedGames || []);
      if (loadedGames?.length > 0) setSelectedGameId(loadedGames[0].id);
      setSettings(loadedSettings);
      if (loadedSettings?.uiLanguage && DICTIONARIES[loadedSettings.uiLanguage as UiLanguage]) {
        setUiLang(loadedSettings.uiLanguage as UiLanguage);
      }
      setRuntimeStatus(rtStatus);
      const map: Record<string, ConnectedGameStatus> = {};
      (connected || []).forEach((c: ConnectedGameStatus) => (map[c.gameId] = c));
      setConnectedMap(map);
      if (meta?.version) {
        setAppInfo(meta);
      }
    });

    const unsubs = [
      window.unitrans.onEvent('bridge:game-connected', (status: ConnectedGameStatus) => {
        setConnectedMap((prev) => ({ ...prev, [status.gameId]: status }));
        setSelectedGameId((cur) => cur || status.gameId);
        notify(`IPC Connected: ${status.productName || status.gameId} (${status.backend.toUpperCase()})`, 'success');
      }),
      window.unitrans.onEvent('bridge:game-disconnected', ({ gameId }: { gameId: string }) => {
        setConnectedMap((prev) => {
          const next = { ...prev };
          delete next[gameId];
          return next;
        });
        notify(`Game disconnected from IPC.`, 'info');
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
      window.unitrans.onEvent('ocr:status', (st: any) => {
        setOcrAutoActive(Boolean(st?.autoRunning));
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
    { id: 'library', label: t('navLibrary'), icon: Gamepad2, badge: games.length ? String(games.length) : undefined },
    { id: 'translator', label: t('navTranslator'), icon: Languages, badge: liveStatus ? String(liveStatus.cachedCount) : undefined },
    { id: 'ocr', label: t('navOcr'), icon: ScanText, badge: ocrAutoActive ? 'LIVE' : undefined },
    { id: 'stats', label: t('navStats'), icon: Sliders, badge: liveStatus?.frozenCount ? `🔒${liveStatus.frozenCount}` : undefined },
    { id: 'patcher', label: t('navPatcher'), icon: Code2, badge: liveStatus?.activePatchCount ? `⚡${liveStatus.activePatchCount}` : undefined },
    { id: 'saves', label: t('navSaves'), icon: HardDrive },
    { id: 'settings', label: t('navSettings'), icon: Settings },
  ];

  return (
    <I18nContext.Provider value={{ lang: uiLang, setLang: handleChangeUiLanguage, t }}>
      <div className="flex h-screen w-screen overflow-hidden bg-surface-950 text-slate-100">
        {/* Left Navigation Sidebar */}
        <aside className="flex w-64 shrink-0 flex-col border-r border-slate-800/80 bg-surface-900/95">
          <div className="p-5 border-b border-slate-800/80">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-accent-500 to-rose-500 font-black text-white shadow-lg shadow-accent-500/25">
                UT
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <h1 className="text-sm font-extrabold tracking-tight text-white">UniTrans Studio</h1>
                  <span className="rounded bg-accent-500/20 border border-accent-500/35 px-1.5 py-0.5 font-mono text-[10px] font-bold text-accent-300">
                    v{appInfo.version}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400">{t('appSubtitle')}</p>
              </div>
            </div>
          </div>

          {/* Active Game Switcher */}
          <div className="p-3 border-b border-slate-800/80">
            <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-1.5 px-1">
              {t('selectedGame')}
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
                {t('noGameSelected')}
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

          {/* Live Telemetry & Author / Anti-Scam Notice Footer */}
          <div className="border-t border-slate-800/80 p-3.5 text-xs space-y-2.5">
            {liveStatus?.connected ? (
              <div className="space-y-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3">
                <div className="flex items-center gap-1.5 font-semibold text-emerald-300">
                  <Radio className="h-3.5 w-3.5 animate-pulse" />
                  {t('ipcConnected')}
                </div>
                <div className="grid grid-cols-2 gap-1 text-[11px] text-slate-300">
                  <span>{t('uiHookLabel')}: <b>{liveStatus.hookedCount}</b></span>
                  <span>{t('translatedLabel')}: <b>{liveStatus.cachedCount}</b></span>
                  <span>{t('frozenLabel')}: <b>{liveStatus.frozenCount}</b></span>
                  <span>{t('engineLabel')}: <b className="uppercase">{liveStatus.backend}</b></span>
                  {liveStatus.unmosaicEnabled && (
                    <span className="col-span-2 text-rose-300">
                      Unmosaic: <b>ON ({liveStatus.unmosaicCount ?? 0})</b>
                    </span>
                  )}
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-slate-800 bg-surface-950/70 p-3 text-slate-400">
                <div className="font-medium text-slate-300">{t('ipcPortLabel')} {settings?.ipcPort || 39555}</div>
                <div className="mt-0.5 text-[11px]">{t('ipcWaiting')}</div>
              </div>
            )}

            {/* Version, Author & Anti-Scam Free Notice (Synced with UI Language) */}
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-1 text-[11px]">
                <span className="text-slate-300 truncate">
                  {t('aboutAuthorLabel')}: <b className="text-white">{appInfo.author}</b>
                </span>
                <button
                  onClick={() => window.unitrans?.openExternal?.(appInfo.repoUrl)}
                  title={t('aboutOfficialGithub')}
                  className="inline-flex shrink-0 items-center gap-0.5 rounded bg-surface-900/90 px-1.5 py-0.5 font-mono text-[10px] text-accent-300 hover:text-white border border-slate-700/80 transition"
                >
                  v{appInfo.version}
                  <ExternalLink className="h-2.5 w-2.5" />
                </button>
              </div>
              <div className="flex items-start gap-1.5 text-[10.5px] leading-snug text-amber-200">
                <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400 mt-0.5" />
                <span>{t('aboutScamWarning')}</span>
              </div>
            </div>
          </div>
        </aside>

        {/* Main Content Area */}
        <div className="flex flex-1 flex-col min-w-0 overflow-hidden">
          {/* Top Status Bar with Quick UI Language Switcher */}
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

            <div className="flex items-center gap-4 text-xs text-slate-400">
              <span>
                {t('translatorEngineLabel')}:{' '}
                <b className="text-accent-400 uppercase">{settings?.activeProvider || 'google_free'}</b>
              </span>
              <span className="font-mono">
                {settings?.sourceLang?.toUpperCase()} → {settings?.targetLang?.toUpperCase()}
              </span>

              {/* Instant UI Language Switcher */}
              <div className="flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-surface-950/80 px-2 py-1">
                <Globe className="h-3.5 w-3.5 text-accent-400" />
                <select
                  value={uiLang}
                  onChange={(e) => handleChangeUiLanguage(e.target.value as UiLanguage)}
                  aria-label="Interface language"
                  className="bg-transparent text-xs font-medium text-slate-200 outline-none cursor-pointer"
                >
                  {UI_LANGUAGE_OPTIONS.map((opt) => (
                    <option key={opt.code} value={opt.code} className="bg-surface-900 text-slate-100">
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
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
                onOpenOcrTab={() => setActiveTab('ocr')}
                onNotify={notify}
              />
            )}

            {activeTab === 'translator' && (
              <TranslatorPage
                gameId={selectedGame?.id || ''}
                targetLang={settings?.targetLang || 'vi'}
                liveStatus={liveStatus}
                liveFeedVersion={liveFeedVersion}
                onNotify={notify}
              />
            )}

            {activeTab === 'ocr' && (
              <ScreenOcrPage
                selectedGameId={selectedGame?.id || ''}
                settings={settings}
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

            {activeTab === 'patcher' && (
              <MethodPatcherPage
                gameId={selectedGame?.id || ''}
                liveStatus={liveStatus}
                onNotify={notify}
              />
            )}

            {activeTab === 'saves' && (
              <SaveEditorPage
                game={selectedGame}
                liveStatus={liveStatus}
                onOpenStatScanner={() => setActiveTab('stats')}
                onNotify={notify}
              />
            )}

            {activeTab === 'settings' && settings && (
              <SettingsPage
                settings={settings}
                appInfo={appInfo}
                onSaveSettings={async (next) => {
                  const saved = await window.unitrans.saveSettings(next);
                  setSettings(saved);
                  if (saved.uiLanguage && saved.uiLanguage !== uiLang) {
                    setUiLang(saved.uiLanguage);
                  }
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
                {t('systemLogs')} ({logs.length})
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
    </I18nContext.Provider>
  );
}
