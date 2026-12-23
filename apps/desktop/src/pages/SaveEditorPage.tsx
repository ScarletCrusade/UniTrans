import React, { useEffect, useState } from 'react';
import {
  FileCode2,
  Save,
  RotateCcw,
  RefreshCw,
  Database,
  History,
  FolderOpen,
  Plus,
  Check,
} from 'lucide-react';
import {
  ConnectedGameStatus,
  PlayerPrefEntry,
  SaveBackupInfo,
  SaveFileInfo,
  UnityGameProfile,
} from '../../shared/types';

interface Props {
  game?: UnityGameProfile;
  liveStatus?: ConnectedGameStatus;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

export const SaveEditorPage: React.FC<Props> = ({ game, liveStatus, onNotify }) => {
  const [subTab, setSubTab] = useState<'files' | 'playerprefs' | 'backups'>('files');
  const [saveFiles, setSaveFiles] = useState<SaveFileInfo[]>([]);
  const [selectedFile, setSelectedFile] = useState<SaveFileInfo | null>(null);
  const [fileContent, setFileContent] = useState('');
  const [fileFormat, setFileFormat] = useState<SaveFileInfo['format']>('text');
  const [backups, setBackups] = useState<SaveBackupInfo[]>([]);
  const [prefs, setPrefs] = useState<PlayerPrefEntry[]>([]);
  const [prefDrafts, setPrefDrafts] = useState<Record<string, string>>({});
  const [newPrefKey, setNewPrefKey] = useState('');
  const [newPrefType, setNewPrefType] = useState<'int' | 'float' | 'string'>('int');
  const [newPrefVal, setNewPrefVal] = useState('');

  const loadData = async () => {
    if (!game) return;
    const [files, bks, pps] = await Promise.all([
      window.unitrans.listSaveFiles(game.id),
      window.unitrans.listSaveBackups(game.id),
      window.unitrans.listPlayerPrefs(game.id),
    ]);
    setSaveFiles(files || []);
    setBackups(bks || []);
    setPrefs(pps || []);
    const d: Record<string, string> = {};
    (pps || []).forEach((p: PlayerPrefEntry) => (d[p.rawKey] = p.value));
    setPrefDrafts(d);
  };

  useEffect(() => {
    setSelectedFile(null);
    setFileContent('');
    loadData();
  }, [game?.id]);

  const openSaveFile = async (file: SaveFileInfo) => {
    try {
      const res = await window.unitrans.readSaveFile(file.path);
      setSelectedFile(file);
      setFileFormat(res.format);
      setFileContent(res.content);
    } catch (err: any) {
      onNotify(err?.message || 'Không thể đọc file save.', 'error');
    }
  };

  const handleSaveFile = async () => {
    if (!game || !selectedFile) return;
    try {
      await window.unitrans.writeSaveFile(game.id, selectedFile.path, fileContent, fileFormat);
      onNotify(`Đã sao lưu tự động & lưu file ${selectedFile.relativePath}!`, 'success');
      loadData();
    } catch (err: any) {
      onNotify(err?.message || 'Lỗi lưu file (kiểm tra cú pháp JSON).', 'error');
    }
  };

  const handleRestore = async (backupId: string) => {
    if (!game) return;
    const ok = await window.unitrans.restoreSaveBackup(game.id, backupId);
    if (ok) {
      onNotify('Đã khôi phục file save từ bản sao lưu!', 'success');
      if (selectedFile) openSaveFile(selectedFile);
    } else {
      onNotify('Không tìm thấy bản sao lưu.', 'error');
    }
  };

  const handleSavePref = async (entry: PlayerPrefEntry) => {
    if (!game) return;
    const val = prefDrafts[entry.rawKey] ?? entry.value;
    const vt = entry.valueType === 'binary' ? 'string' : entry.valueType;
    try {
      const res = await window.unitrans.setPlayerPref(game.id, entry.key, vt, val);
      onNotify(
        `Đã lưu PlayerPrefs "${entry.key}" = ${val} (${res.mode === 'live' ? 'trực tiếp trong Unity' : 'Windows Registry'}).`,
        'success'
      );
      loadData();
    } catch (err: any) {
      onNotify(err?.message || 'Lưu PlayerPrefs thất bại.', 'error');
    }
  };

  const handleAddPref = async () => {
    if (!game || !newPrefKey.trim()) return;
    try {
      await window.unitrans.setPlayerPref(game.id, newPrefKey.trim(), newPrefType, newPrefVal);
      setNewPrefKey('');
      setNewPrefVal('');
      onNotify('Đã thêm/cập nhật khóa PlayerPrefs!', 'success');
      loadData();
    } catch (err: any) {
      onNotify(err?.message || 'Không thể ghi PlayerPrefs.', 'error');
    }
  };

  if (!game) {
    return (
      <div className="glass-card rounded-xl p-10 text-center text-slate-400">
        Hãy chọn một game Unity ở tab <b>Thư viện Game</b> trước.
      </div>
    );
  }

  const saveFolder = liveStatus?.persistentDataPath || game.persistentDataPath;

  return (
    <div className="space-y-4">
      <div className="glass-card rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            onClick={() => setSubTab('files')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition ${
              subTab === 'files' ? 'bg-accent-500 text-white' : 'bg-surface-800 text-slate-300 hover:bg-surface-700'
            }`}
          >
            <FileCode2 className="h-4 w-4" />
            File Save ({saveFiles.length})
          </button>
          <button
            onClick={() => setSubTab('playerprefs')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition ${
              subTab === 'playerprefs' ? 'bg-accent-500 text-white' : 'bg-surface-800 text-slate-300 hover:bg-surface-700'
            }`}
          >
            <Database className="h-4 w-4" />
            PlayerPrefs ({prefs.length})
          </button>
          <button
            onClick={() => setSubTab('backups')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition ${
              subTab === 'backups' ? 'bg-accent-500 text-white' : 'bg-surface-800 text-slate-300 hover:bg-surface-700'
            }`}
          >
            <History className="h-4 w-4" />
            Sao lưu tự động ({backups.length})
          </button>
        </div>

        <div className="flex items-center gap-2">
          {saveFolder && (
            <button onClick={() => window.unitrans.openFolder(saveFolder)} className="btn-secondary text-xs">
              <FolderOpen className="h-3.5 w-3.5" />
              Mở thư mục Save
            </button>
          )}
          <button onClick={loadData} className="btn-secondary text-xs">
            <RefreshCw className="h-3.5 w-3.5" />
            Quét lại
          </button>
        </div>
      </div>

      {subTab === 'files' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="glass-card rounded-xl lg:col-span-4 max-h-[calc(100vh-270px)] overflow-y-auto divide-y divide-slate-800">
            {saveFiles.length === 0 ? (
              <div className="p-6 text-xs text-slate-400">
                Chưa tìm thấy file save tại <code className="text-slate-200">{saveFolder || game.gameDir}</code>. Hãy chạy game và lưu thử 1 slot rồi bấm "Quét lại".
              </div>
            ) : (
              saveFiles.map((f) => (
                <div
                  key={f.path}
                  onClick={() => openSaveFile(f)}
                  className={`cursor-pointer p-3 transition ${
                    selectedFile?.path === f.path ? 'bg-accent-500/20 border-l-2 border-l-accent-400' : 'hover:bg-surface-800/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-xs font-semibold text-slate-200">{f.relativePath}</span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-400">
                      {f.format}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">
                    {(f.size / 1024).toFixed(1)} KB • {new Date(f.modifiedAt).toLocaleString()}
                  </p>
                </div>
              ))
            )}
          </div>

          <div className="glass-card rounded-xl lg:col-span-8 p-4 flex flex-col gap-3">
            {selectedFile ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-mono text-xs font-bold text-white">{selectedFile.path}</p>
                    <p className="text-[11px] text-slate-400">
                      Định dạng: <b>{fileFormat}</b> — Hệ thống tự động tạo bản sao lưu trước khi ghi đè.
                    </p>
                  </div>
                  <button
                    disabled={!selectedFile.editable}
                    onClick={handleSaveFile}
                    className="btn-primary text-xs"
                  >
                    <Save className="h-4 w-4" />
                    Sao lưu & Lưu file Save
                  </button>
                </div>

                <textarea
                  value={fileContent}
                  onChange={(e) => setFileContent(e.target.value)}
                  readOnly={!selectedFile.editable}
                  className="input-dark flex-1 min-h-[420px] font-mono text-xs leading-relaxed"
                  spellCheck={false}
                />
              </>
            ) : (
              <div className="flex-1 min-h-[360px] flex items-center justify-center text-sm text-slate-400">
                Chọn 1 file save bên trái (hỗ trợ JSON, Easy Save 3, GZip-JSON, XML, Text) để xem và chỉnh sửa trực tiếp.
              </div>
            )}
          </div>
        </div>
      )}

      {subTab === 'playerprefs' && (
        <div className="space-y-4">
          <div className="glass-card rounded-xl p-4 grid grid-cols-1 md:grid-cols-12 gap-2.5">
            <input
              value={newPrefKey}
              onChange={(e) => setNewPrefKey(e.target.value)}
              placeholder="Tên khóa PlayerPrefs (VD: UnlockAllCG, Money)"
              className="input-dark md:col-span-5 font-mono text-xs"
            />
            <select
              value={newPrefType}
              onChange={(e) => setNewPrefType(e.target.value as any)}
              className="input-dark md:col-span-2 text-xs"
            >
              <option value="int">Int</option>
              <option value="float">Float</option>
              <option value="string">String</option>
            </select>
            <input
              value={newPrefVal}
              onChange={(e) => setNewPrefVal(e.target.value)}
              placeholder="Giá trị"
              className="input-dark md:col-span-3 font-mono text-xs"
            />
            <button onClick={handleAddPref} className="btn-primary md:col-span-2 text-xs">
              <Plus className="h-4 w-4" />
              Ghi PlayerPref
            </button>
          </div>

          <div className="glass-card rounded-xl divide-y divide-slate-800 max-h-[calc(100vh-340px)] overflow-y-auto">
            {prefs.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-400">
                Không tìm thấy khóa PlayerPrefs tại <code className="text-slate-200">HKCU\Software\{game.companyName || '?'}\{game.productName || '?'}</code>.
              </div>
            ) : (
              prefs.map((p) => (
                <div key={p.rawKey} className="grid grid-cols-1 md:grid-cols-12 gap-3 p-3 items-center">
                  <div className="md:col-span-6 min-w-0">
                    <span className="font-mono text-xs font-semibold text-slate-200 break-all">{p.key}</span>
                    <span className="ml-2 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-400">
                      {p.valueType}
                    </span>
                  </div>
                  <div className="md:col-span-6 flex items-center gap-2">
                    <input
                      value={prefDrafts[p.rawKey] ?? p.value}
                      onChange={(e) => setPrefDrafts((prev) => ({ ...prev, [p.rawKey]: e.target.value }))}
                      className="input-dark py-1.5 font-mono text-xs text-emerald-300"
                    />
                    <button onClick={() => handleSavePref(p)} className="btn-primary py-1.5 px-3 text-xs">
                      <Check className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {subTab === 'backups' && (
        <div className="glass-card rounded-xl divide-y divide-slate-800">
          {backups.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-400">
              Chưa có bản sao lưu nào. Mọi lần sửa file save đều tự động lưu backup an toàn tại đây.
            </div>
          ) : (
            backups.map((b) => (
              <div key={b.id} className="flex flex-wrap items-center justify-between gap-3 p-3.5">
                <div className="min-w-0">
                  <p className="font-mono text-xs font-semibold text-slate-200 truncate">{b.originalPath}</p>
                  <p className="text-xs text-slate-400">
                    Sao lưu lúc: {new Date(b.createdAt).toLocaleString()} • {(b.size / 1024).toFixed(1)} KB
                  </p>
                </div>
                <button onClick={() => handleRestore(b.id)} className="btn-secondary text-xs">
                  <RotateCcw className="h-3.5 w-3.5 text-emerald-400" />
                  Khôi phục bản này
                </button>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};
