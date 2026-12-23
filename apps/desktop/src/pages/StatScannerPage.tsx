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

interface Props {
  gameId: string;
  liveStatus?: ConnectedGameStatus;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const PRESETS = [
  { id: 'money', label: 'Tiền / Gold / Yen', icon: Coins, color: 'text-amber-400' },
  { id: 'affection_lust', label: 'Hảo cảm / Lust / R18', icon: Heart, color: 'text-rose-400' },
  { id: 'stats', label: 'HP / MP / Point / EXP', icon: Swords, color: 'text-sky-400' },
  { id: 'flags_unlock', label: 'Flag / Mở khóa CG', icon: Unlock, color: 'text-violet-400' },
  { id: 'inventory', label: 'Vật phẩm / Số lượng', icon: Package, color: 'text-emerald-400' },
];

export const StatScannerPage: React.FC<Props> = ({ gameId, liveStatus, onNotify }) => {
  const [modeTab, setModeTab] = useState<'semantic' | 'diff'>('semantic');
  const [query, setQuery] = useState('');
  const [activePreset, setActivePreset] = useState('');
  const [includeUi, setIncludeUi] = useState(false);
  const [useSetter, setUseSetter] = useState(true);

  // Value-Diff Scanner state (CE-style on Managed C# Heap)
  const [scanValue, setScanValue] = useState('');
  const [scanValueMax, setScanValueMax] = useState('');
  const [scanMode, setScanMode] = useState<'exact' | 'unknown' | 'range'>('exact');
  const [scanValueType, setScanValueType] = useState('numeric');
  const [hasFirstScan, setHasFirstScan] = useState(false);
  const [totalMatches, setTotalMatches] = useState(0);

  const [results, setResults] = useState<ManagedStatItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [editValues, setEditValues] = useState<Record<string, string>>({});

  // Method Invoker modal state
  const [methodModalItem, setMethodModalItem] = useState<ManagedStatItem | null>(null);
  const [methods, setMethods] = useState<StatMethodInfo[]>([]);
  const [methodArgs, setMethodArgs] = useState<Record<string, string[]>>({});

  const isConnected = !!liveStatus?.connected;

  const runSemanticSearch = async (presetOverride?: string) => {
    if (!isConnected) return onNotify('Game chưa kết nối IPC.', 'error');
    const chosenPreset = presetOverride !== undefined ? presetOverride : activePreset;
    setActivePreset(chosenPreset);
    setLoading(true);
    try {
      const res = await window.unitrans.searchStats(gameId, {
        query,
        preset: chosenPreset,
        includeUi,
        maxResults: 200,
      });
      const items: ManagedStatItem[] = res?.items || [];
      setResults(items);
      setTotalMatches(res?.totalMatches || items.length);
      const drafts: Record<string, string> = {};
      items.forEach((it) => (drafts[it.id] = it.value));
      setEditValues(drafts);
      onNotify(`Tìm thấy ${items.length} biến C# sống trong bộ nhớ game.`, 'success');
    } catch (err: any) {
      onNotify(err?.message || 'Quét chỉ số thất bại.', 'error');
    } finally {
      setLoading(false);
    }
  };

  const runFirstScan = async () => {
    if (!isConnected) return onNotify('Game chưa kết nối IPC.', 'error');
    setLoading(true);
    try {
      const res = await window.unitrans.firstScanStats(gameId, {
        mode: scanMode,
        value: scanValue,
        valueMax: scanValueMax,
        valueType: scanValueType,
        includeUi,
      });
      const items: ManagedStatItem[] = res?.items || [];
      setResults(items);
      setTotalMatches(res?.totalMatches || items.length);
      setHasFirstScan(true);
      const drafts: Record<string, string> = {};
      items.forEach((it) => (drafts[it.id] = it.value));
      setEditValues(drafts);
      onNotify(`First Scan: tìm thấy ${res?.totalMatches ?? 0} biến khớp (hiển thị top ${items.length}).`, 'info');
    } catch (err: any) {
      onNotify(err?.message || 'First Scan thất bại.', 'error');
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
      setResults(items);
      setTotalMatches(res?.totalMatches || items.length);
      const drafts: Record<string, string> = {};
      items.forEach((it) => (drafts[it.id] = it.value));
      setEditValues(drafts);
      onNotify(`Next Scan (${nextMode}): còn lại ${res?.totalMatches ?? 0} biến khớp!`, 'success');
    } catch (err: any) {
      onNotify(err?.message || 'Next Scan thất bại.', 'error');
    } finally {
      setLoading(false);
    }
  };

  const resetDiffScan = async () => {
    if (isConnected) await window.unitrans.resetScanStats(gameId);
    setHasFirstScan(false);
    setResults([]);
    setTotalMatches(0);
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
      onNotify(err?.message || 'Không thể làm mới giá trị.', 'error');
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
      onNotify(
        `Đã ghi ${item.path} = ${updated?.value ?? targetVal} (${useSetter ? 'qua Property Setter' : 'trực tiếp Field'}). Hãy lưu game để kiểm chứng!`,
        'success'
      );
    } catch (err: any) {
      onNotify(err?.message || 'Ghi giá trị thất bại.', 'error');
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
      onNotify(
        nextFrozen ? `Đã khóa (Freeze) ${item.path} = ${targetVal}` : `Đã mở khóa ${item.path}`,
        'info'
      );
    } catch (err: any) {
      onNotify(err?.message || 'Lỗi khóa giá trị.', 'error');
    }
  };

  const openMethodModal = async (item: ManagedStatItem) => {
    setMethodModalItem(item);
    setMethods([]);
    try {
      const res = await window.unitrans.listStatMethods(gameId, item.id);
      setMethods(res?.methods || []);
    } catch (err: any) {
      onNotify(err?.message || 'Không lấy được danh sách hàm.', 'error');
    }
  };

  const runInvokeMethod = async (method: StatMethodInfo) => {
    if (!methodModalItem) return;
    const args = methodArgs[method.name] || method.parameters.map(() => '');
    try {
      const res = await window.unitrans.invokeStatMethod(gameId, methodModalItem.id, method.name, args);
      onNotify(`Đã gọi ${method.name}() -> Kết quả: ${res?.returnValue ?? 'OK'}`, 'success');
      refreshVisibleValues();
    } catch (err: any) {
      onNotify(err?.message || 'Gọi hàm thất bại.', 'error');
    }
  };

  return (
    <div className="space-y-4">
      {/* Banner explaining why this works where Cheat Engine fails */}
      <div className="glass-card rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 border-l-4 border-l-accent-500">
        <div>
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Sliders className="h-4 w-4 text-accent-400" />
            Unity Managed Stat & Memory Inspector (Vượt giới hạn Cheat Engine)
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Quét trực tiếp đối tượng C# sống (<code className="text-slate-200">SaveData / PlayerData / DontDestroyOnLoad / ScriptableObject / Dictionary</code>), tự giải mã <code className="text-emerald-300">ObscuredInt (ACTk)</code> & <code className="text-sky-300">ReactiveProperty</code>, ghi qua Property Setter để game nhận ngay & <b>lưu thẳng vào file Save</b>.
          </p>
        </div>

        <div className="flex items-center gap-4 text-xs">
          <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-200">
            <input
              type="checkbox"
              checked={useSetter}
              onChange={(e) => setUseSetter(e.target.checked)}
              className="accent-accent-500"
            />
            Ưu tiên Property Setter (Đồng bộ UI & Save)
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-400">
            <input
              type="checkbox"
              checked={includeUi}
              onChange={(e) => setIncludeUi(e.target.checked)}
              className="accent-accent-500"
            />
            Hiện cả biến UI
          </label>
        </div>
      </div>

      {!isConnected && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-200 flex items-center gap-3">
          <AlertTriangle className="h-5 w-5 shrink-0 text-amber-400" />
          <span>
            Game chưa chạy hoặc chưa kết nối IPC. Hãy khởi chạy game từ tab <b>Thư viện Game</b> để quét và chỉnh chỉ số trực tiếp!
          </span>
        </div>
      )}

      {/* Mode Switcher + Search Controls */}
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
              1. Tìm nhanh theo Tên & Preset (Không cần mò số)
            </button>
            <button
              onClick={() => setModeTab('diff')}
              className={`rounded-lg px-3.5 py-2 text-sm font-medium transition ${
                modeTab === 'diff'
                  ? 'bg-accent-500 text-white'
                  : 'bg-surface-800 text-slate-300 hover:bg-surface-700'
              }`}
            >
              2. Quét biến động (First / Next Scan chuẩn C#)
            </button>
          </div>

          <button
            disabled={!isConnected || results.length === 0}
            onClick={refreshVisibleValues}
            className="btn-secondary text-xs py-1.5"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Làm mới giá trị đang hiện
          </button>
        </div>

        {modeTab === 'semantic' ? (
          <div className="space-y-3">
            {/* Quick R18/RPG Preset Pills */}
            <div className="flex flex-wrap gap-2">
              {PRESETS.map((p) => {
                const Icon = p.icon;
                const active = activePreset === p.id;
                return (
                  <button
                    key={p.id}
                    disabled={!isConnected || loading}
                    onClick={() => runSemanticSearch(active ? '' : p.id)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                      active
                        ? 'border-accent-400 bg-accent-500/25 text-white'
                        : 'border-slate-700/80 bg-surface-900 text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    <Icon className={`h-3.5 w-3.5 ${p.color}`} />
                    {p.label}
                  </button>
                );
              })}
            </div>

            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && runSemanticSearch()}
                  placeholder="Nhập từ khóa tên biến / class (VD: money, gold, lust, affection, koukando, 好感度, flag, cg...)"
                  className="input-dark pl-9"
                />
              </div>
              <button
                disabled={!isConnected || loading}
                onClick={() => runSemanticSearch()}
                className="btn-primary px-5"
              >
                {loading ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                Quét Metadata C#
              </button>
            </div>
          </div>
        ) : (
          /* Value-Diff Scanner (CE done right on C# managed objects!) */
          <div className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
              <select
                value={scanValueType}
                onChange={(e) => setScanValueType(e.target.value)}
                disabled={hasFirstScan}
                className="input-dark md:col-span-2"
              >
                <option value="numeric">Mọi kiểu số (Int/Float)</option>
                <option value="int">Số nguyên (Int/Long)</option>
                <option value="float">Số thực (Float/Double)</option>
                <option value="bool">Boolean (True/False)</option>
                <option value="all">Tất cả (+ String)</option>
              </select>

              <select
                value={scanMode}
                onChange={(e) => setScanMode(e.target.value as any)}
                disabled={hasFirstScan}
                className="input-dark md:col-span-2"
              >
                <option value="exact">Giá trị chính xác</option>
                <option value="unknown">Chưa biết giá trị (Unknown)</option>
                <option value="range">Trong khoảng Min..Max</option>
              </select>

              <input
                value={scanValue}
                onChange={(e) => setScanValue(e.target.value)}
                placeholder={scanMode === 'unknown' && !hasFirstScan ? 'Bỏ trống (quét mọi số)' : 'Giá trị hiện tại / độ lệch...'}
                className="input-dark md:col-span-4"
              />

              {scanMode === 'range' && (
                <input
                  value={scanValueMax}
                  onChange={(e) => setScanValueMax(e.target.value)}
                  placeholder="Giá trị Max"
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
                    First Scan
                  </button>
                ) : (
                  <button onClick={resetDiffScan} className="btn-danger flex-1">
                    <RotateCcw className="h-4 w-4" />
                    Reset Scan
                  </button>
                )}
              </div>
            </div>

            {hasFirstScan && (
              <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-800">
                <span className="text-xs text-slate-400 mr-1">Lọc lần tiếp (Next Scan):</span>
                <button disabled={loading} onClick={() => runNextScan('exact')} className="btn-primary py-1.5 text-xs">
                  Đúng bằng giá trị nhập
                </button>
                <button disabled={loading} onClick={() => runNextScan('changed')} className="btn-secondary py-1.5 text-xs">
                  Đã thay đổi
                </button>
                <button disabled={loading} onClick={() => runNextScan('increased')} className="btn-secondary py-1.5 text-xs text-emerald-300">
                  Tăng lên (+)
                </button>
                <button disabled={loading} onClick={() => runNextScan('decreased')} className="btn-secondary py-1.5 text-xs text-rose-300">
                  Giảm xuống (-)
                </button>
                <button disabled={loading} onClick={() => runNextScan('increased_by')} className="btn-secondary py-1.5 text-xs">
                  Tăng thêm đúng N
                </button>
                <button disabled={loading} onClick={() => runNextScan('decreased_by')} className="btn-secondary py-1.5 text-xs">
                  Giảm đi đúng N
                </button>
                <button disabled={loading} onClick={() => runNextScan('unchanged')} className="btn-secondary py-1.5 text-xs">
                  Không đổi
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Results Table */}
      <div className="glass-card rounded-xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5 text-xs text-slate-400">
          <span>
            Kết quả: <b className="text-white">{results.length}</b> / {totalMatches} biến tìm thấy (ưu tiên hiển thị <b className="text-emerald-400">SAVE DATA</b> lên đầu)
          </span>
          <span>Mẹo: Chỉnh giá trị rồi bấm dấu ✓ (hoặc Enter), sau đó thử Save trong game!</span>
        </div>

        <div className="max-h-[calc(100vh-430px)] overflow-y-auto divide-y divide-slate-800/70">
          {results.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-400">
              Chọn 1 Preset nhanh (như <b>Tiền / Gold</b> hoặc <b>Hảo cảm / Lust</b>) hoặc nhập từ khóa để quét toàn bộ biến thực trong game Unity!
            </div>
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
                        OBSCURED / ACTk ĐÃ GIẢI MÃ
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

                {/* Live Value Editor + Freeze + Methods */}
                <div className="lg:col-span-5 flex items-center gap-2">
                  <input
                    value={editValues[item.id] ?? item.value}
                    onChange={(e) =>
                      setEditValues((prev) => ({ ...prev, [item.id]: e.target.value }))
                    }
                    onKeyDown={(e) => e.key === 'Enter' && handleWrite(item)}
                    className="input-dark py-1.5 font-mono text-xs text-emerald-300"
                  />
                  <button
                    onClick={() => handleWrite(item)}
                    className="btn-primary px-2.5 py-1.5 text-xs"
                    title="Ghi giá trị mới vào bộ nhớ game"
                  >
                    <Check className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => handleToggleFreeze(item)}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs transition ${
                      item.isFrozen
                        ? 'border-amber-400 bg-amber-500/25 text-amber-200'
                        : 'border-slate-700 bg-surface-800 text-slate-400 hover:text-white'
                    }`}
                    title={item.isFrozen ? 'Đang khóa giá trị (Bấm để mở)' : 'Khóa giá trị (Freeze)'}
                  >
                    {item.isFrozen ? <Lock className="h-3.5 w-3.5" /> : <UnlockKeyhole className="h-3.5 w-3.5" />}
                  </button>
                  <button
                    onClick={() => openMethodModal(item)}
                    className="btn-secondary px-2.5 py-1.5 text-xs"
                    title="Xem & gọi hàm trên object này (VD: AddMoney, UnlockAllCG, SaveGame)"
                  >
                    <Zap className="h-3.5 w-3.5 text-violet-400" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Method Invoker Modal */}
      {methodModalItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="glass-card w-full max-w-2xl rounded-2xl p-5 shadow-2xl border border-slate-700">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div>
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Zap className="h-4 w-4 text-violet-400" />
                  Gọi Hàm Trực Tiếp (Method Invoker)
                </h3>
                <p className="font-mono text-xs text-slate-400 truncate mt-0.5">{methodModalItem.path}</p>
              </div>
              <button onClick={() => setMethodModalItem(null)} className="btn-secondary p-1.5">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 max-h-[60vh] overflow-y-auto space-y-2.5">
              {methods.length === 0 ? (
                <p className="text-center text-sm text-slate-400 py-6">
                  Không tìm thấy hàm public/private có tham số cơ bản trên đối tượng này.
                </p>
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
                          Chạy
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
