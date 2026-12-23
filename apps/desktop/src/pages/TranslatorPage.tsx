import React, { useEffect, useMemo, useState } from 'react';
import {
  Search,
  Download,
  Upload,
  Sparkles,
  BookOpen,
  Plus,
  Trash2,
  Save,
  RefreshCw,
  Check,
  Wand2,
} from 'lucide-react';
import { ConnectedGameStatus, GlossaryRule, TranslationEntry } from '../../shared/types';

interface Props {
  gameId: string;
  liveStatus?: ConnectedGameStatus;
  liveFeedVersion: number;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

export const TranslatorPage: React.FC<Props> = ({
  gameId,
  liveStatus,
  liveFeedVersion,
  onNotify,
}) => {
  const [subTab, setSubTab] = useState<'translations' | 'glossary'>('translations');
  const [entries, setEntries] = useState<Record<string, TranslationEntry>>({});
  const [glossary, setGlossary] = useState<GlossaryRule[]>([]);
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'manual' | 'auto'>('all');
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [retranslatingKey, setRetranslatingKey] = useState<string | null>(null);

  // New Glossary input
  const [newSrc, setNewSrc] = useState('');
  const [newTgt, setNewTgt] = useState('');
  const [newNote, setNewNote] = useState('');

  const loadAll = async () => {
    if (!gameId) return;
    const [tr, gl] = await Promise.all([
      window.unitrans.listTranslations(gameId),
      window.unitrans.getGlossary(gameId),
    ]);
    setEntries(tr || {});
    setGlossary(gl || []);
  };

  useEffect(() => {
    loadAll();
  }, [gameId, liveFeedVersion]);

  const filteredList = useMemo(() => {
    const q = search.trim().toLowerCase();
    return Object.values(entries)
      .filter((item) => {
        if (filterMode === 'manual' && !item.manual) return false;
        if (filterMode === 'auto' && item.manual) return false;
        if (!q) return true;
        return (
          item.original.toLowerCase().includes(q) ||
          item.translated.toLowerCase().includes(q) ||
          item.sceneName.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  }, [entries, search, filterMode]);

  const handleSaveEdit = async (original: string) => {
    if (!editDraft.trim()) return;
    const updated = await window.unitrans.updateTranslation(gameId, original, editDraft.trim());
    setEntries((prev) => ({ ...prev, [original]: updated }));
    setEditingKey(null);
    onNotify('Đã lưu & cập nhật tức thì vào game đang chạy!', 'success');
  };

  const handleRetranslate = async (original: string) => {
    setRetranslatingKey(original);
    try {
      const db = await window.unitrans.retranslateItems(gameId, [original]);
      setEntries(db);
      onNotify('Đã dịch lại bằng bộ máy dịch hiện tại.', 'success');
    } catch (err: any) {
      onNotify(err?.message || 'Dịch lại thất bại.', 'error');
    } finally {
      setRetranslatingKey(null);
    }
  };

  const handleExportMTool = async () => {
    const res = await window.unitrans.exportMToolJson(gameId);
    if (res) {
      onNotify(`Đã xuất ${res.count} dòng dịch chuẩn MTool ra ${res.path}`, 'success');
    }
  };

  const handleImportFile = async () => {
    try {
      const res = await window.unitrans.importTranslationFile(gameId);
      if (res) {
        setEntries(res.entries);
        onNotify(
          `Đã nhập ${res.importedCount} dòng dịch (tổng ${res.totalCount}) và đẩy vào game!`,
          'success'
        );
      }
    } catch (err: any) {
      onNotify(err?.message || 'Lỗi đọc file dịch.', 'error');
    }
  };

  const handleSweepUi = async () => {
    try {
      const res = await window.unitrans.sweepUi(gameId);
      onNotify(`Đã quét toàn bộ UI trong màn hiện tại (${res?.hookedCount ?? 0} thành phần).`, 'success');
    } catch (err: any) {
      onNotify(err?.message || 'Game chưa kết nối.', 'error');
    }
  };

  const handleAddGlossary = async () => {
    if (!newSrc.trim() || !newTgt.trim()) return;
    const next: GlossaryRule[] = [
      {
        id: crypto.randomUUID(),
        source: newSrc.trim(),
        target: newTgt.trim(),
        note: newNote.trim(),
        enabled: true,
      },
      ...glossary,
    ];
    await window.unitrans.saveGlossary(gameId, next);
    setGlossary(next);
    setNewSrc('');
    setNewTgt('');
    setNewNote('');
    onNotify('Đã thêm thuật ngữ vào Từ điển Glossary.', 'success');
  };

  const handleRemoveGlossary = async (id: string) => {
    const next = glossary.filter((g) => g.id !== id);
    await window.unitrans.saveGlossary(gameId, next);
    setGlossary(next);
  };

  if (!gameId) {
    return (
      <div className="glass-card rounded-xl p-10 text-center text-slate-400">
        Hãy chọn hoặc thêm một game Unity ở tab <b>Thư viện Game</b> trước.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="glass-card rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            onClick={() => setSubTab('translations')}
            className={`rounded-lg px-3.5 py-2 text-sm font-medium transition ${
              subTab === 'translations'
                ? 'bg-accent-500 text-white'
                : 'bg-surface-800 text-slate-300 hover:bg-surface-700'
            }`}
          >
            Văn bản & UI ({Object.keys(entries).length})
          </button>
          <button
            onClick={() => setSubTab('glossary')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition ${
              subTab === 'glossary'
                ? 'bg-accent-500 text-white'
                : 'bg-surface-800 text-slate-300 hover:bg-surface-700'
            }`}
          >
            <BookOpen className="h-4 w-4" />
            Từ điển Glossary ({glossary.length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {liveStatus?.connected && (
            <button onClick={handleSweepUi} className="btn-secondary">
              <RefreshCw className="h-4 w-4 text-emerald-400" />
              Quét lại UI Game
            </button>
          )}
          <button onClick={handleImportFile} className="btn-secondary">
            <Upload className="h-4 w-4" />
            Nhập MTool / XUnity
          </button>
          <button onClick={handleExportMTool} className="btn-secondary">
            <Download className="h-4 w-4" />
            Xuất ManualTransFile.json
          </button>
        </div>
      </div>

      {subTab === 'translations' ? (
        <>
          {/* Filter Bar */}
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[240px]">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Tìm kiếm câu gốc tiếng Nhật, bản dịch tiếng Việt hoặc tên scene..."
                className="input-dark pl-9"
              />
            </div>
            <div className="flex items-center gap-1.5 rounded-lg bg-surface-900 p-1 border border-slate-800">
              {(['all', 'manual', 'auto'] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => setFilterMode(m)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition ${
                    filterMode === m
                      ? 'bg-accent-500 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {m === 'all' ? 'Tất cả' : m === 'manual' ? 'Đã sửa tay' : 'Dịch tự động'}
                </button>
              ))}
            </div>
          </div>

          {/* Translation Table */}
          <div className="glass-card rounded-xl overflow-hidden">
            <div className="max-h-[calc(100vh-310px)] overflow-y-auto divide-y divide-slate-800/80">
              {filteredList.length === 0 ? (
                <div className="p-10 text-center text-sm text-slate-400">
                  Chưa có câu dịch nào khớp bộ lọc. Khởi chạy game từ tab Thư viện để hệ thống tự động bắt & dịch mọi hộp thoại, menu, nút bấm theo thời gian thực!
                </div>
              ) : (
                filteredList.slice(0, 300).map((item) => {
                  const isEditing = editingKey === item.original;
                  return (
                    <div
                      key={item.original}
                      className="grid grid-cols-1 lg:grid-cols-12 gap-3 p-3.5 hover:bg-surface-800/40 transition items-start"
                    >
                      <div className="lg:col-span-5 space-y-1">
                        <div className="flex items-center gap-1.5">
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-mono text-slate-400">
                            {item.componentType || 'Text'}
                          </span>
                          {item.sceneName && (
                            <span className="text-[10px] text-slate-500 truncate">
                              {item.sceneName}
                            </span>
                          )}
                          {item.manual && (
                            <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                              Sửa tay
                            </span>
                          )}
                        </div>
                        <p className="text-sm text-slate-200 whitespace-pre-wrap break-words">
                          {item.original}
                        </p>
                      </div>

                      <div className="lg:col-span-6">
                        {isEditing ? (
                          <div className="space-y-2">
                            <textarea
                              rows={2}
                              value={editDraft}
                              onChange={(e) => setEditDraft(e.target.value)}
                              className="input-dark text-sm"
                              autoFocus
                            />
                            <div className="flex items-center gap-2">
                              <button
                                onClick={() => handleSaveEdit(item.original)}
                                className="btn-primary py-1 text-xs"
                              >
                                <Check className="h-3.5 w-3.5" />
                                Lưu & Đẩy vào Game
                              </button>
                              <button
                                onClick={() => setEditingKey(null)}
                                className="btn-secondary py-1 text-xs"
                              >
                                Hủy
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div
                            onClick={() => {
                              setEditingKey(item.original);
                              setEditDraft(item.translated);
                            }}
                            title="Bấm để sửa bản dịch và áp dụng trực tiếp vào game"
                            className="cursor-text rounded-lg border border-transparent p-1.5 -m-1.5 text-sm text-indigo-100 hover:border-slate-700 hover:bg-surface-950/60 whitespace-pre-wrap break-words"
                          >
                            {item.translated || (
                              <span className="italic text-slate-500">(Chưa có bản dịch — bấm để nhập)</span>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="lg:col-span-1 flex justify-end gap-1">
                        <button
                          disabled={retranslatingKey === item.original}
                          onClick={() => handleRetranslate(item.original)}
                          className="btn-secondary px-2 py-1.5 text-xs"
                          title="Dịch lại bằng AI/Engine hiện tại"
                        >
                          {retranslatingKey === item.original ? (
                            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Wand2 className="h-3.5 w-3.5 text-accent-400" />
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </>
      ) : (
        /* Glossary Sub-Tab */
        <div className="space-y-4">
          <div className="glass-card rounded-xl p-4 space-y-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <Sparkles className="h-4 w-4 text-accent-400" />
              Thêm thuật ngữ / tên nhân vật / cách xưng hô cố định
            </div>
            <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
              <input
                value={newSrc}
                onChange={(e) => setNewSrc(e.target.value)}
                placeholder="Từ gốc tiếng Nhật (VD: 先輩, 結衣, 淫乱度)"
                className="input-dark md:col-span-4"
              />
              <input
                value={newTgt}
                onChange={(e) => setNewTgt(e.target.value)}
                placeholder="Dịch cố định (VD: Tiền bối, Yui, Độ dâm đãng)"
                className="input-dark md:col-span-4"
              />
              <input
                value={newNote}
                onChange={(e) => setNewNote(e.target.value)}
                placeholder="Ghi chú ngữ cảnh (tùy chọn)"
                className="input-dark md:col-span-3"
              />
              <button onClick={handleAddGlossary} className="btn-primary md:col-span-1">
                <Plus className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="glass-card rounded-xl divide-y divide-slate-800">
            {glossary.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-400">
                Chưa có từ điển nào cho game này. Thêm tên nhân vật hoặc thuật ngữ R18 để AI & Google Translate dịch nhất quán 100%.
              </div>
            ) : (
              glossary.map((rule) => (
                <div key={rule.id} className="flex items-center justify-between gap-4 p-3.5">
                  <div className="flex flex-wrap items-center gap-3 text-sm">
                    <span className="font-semibold text-amber-300">{rule.source}</span>
                    <span className="text-slate-500">→</span>
                    <span className="font-semibold text-emerald-300">{rule.target}</span>
                    {rule.note && <span className="text-xs text-slate-400">({rule.note})</span>}
                  </div>
                  <button
                    onClick={() => handleRemoveGlossary(rule.id)}
                    className="btn-danger px-2 py-1 text-xs"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
