import React, { useEffect, useMemo, useState } from 'react';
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
  Search,
  Lock,
  Table2,
  Code2,
  ShieldAlert,
  KeyRound,
  Unlock,
  Sparkles,
  Download,
  FilePlus2,
  Eye,
  EyeOff,
  Copy,
  Sliders,
  Binary,
} from 'lucide-react';
import {
  ConnectedGameStatus,
  Es3KeyRecord,
  PlayerPrefEntry,
  SaveBackupInfo,
  SaveFileInfo,
  SaveReadResult,
  UnityGameProfile,
} from '../../shared/types';
import { useI18n } from '../i18n/translations';

interface Props {
  game?: UnityGameProfile;
  liveStatus?: ConnectedGameStatus;
  onOpenStatScanner?: () => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

interface FlatSaveField {
  pathSegments: Array<string | number>;
  pathLabel: string;
  kind: 'number' | 'boolean' | 'string' | 'encrypted' | 'blob';
  value: any;
  rawPreview?: string;
  xmlValStart?: number;
  xmlValEnd?: number;
}

/**
 * Fast, zero-dependency XML leaf field parser for Unity XmlSerializer saves (e.g. Mad Island SaveData01.xml).
 * Tracks exact character offsets so editing a single field surgically updates the original XML
 * without re-serializing or breaking multi-megabyte save files!
 */
function flattenSaveXml(xml: string, filterQuery: string): FlatSaveField[] {
  const out: FlatSaveField[] = [];
  if (!xml) return out;
  const q = filterQuery.trim().toLowerCase();
  const tagCounts = new Map<string, number>();
  const leafRegex = /<([A-Za-z_][\w.-]*)>([^<]{1,220})<\/\1>/g;
  let m: RegExpExecArray | null;

  while ((m = leafRegex.exec(xml)) !== null) {
    const tag = m[1];
    const rawVal = m[2];
    const trimmed = rawVal.trim();
    if (!trimmed) continue;

    const idx = (tagCounts.get(tag) || 0) + 1;
    tagCounts.set(tag, idx);
    const label = idx === 1 ? tag : `${tag} (#${idx})`;

    if (q && !label.toLowerCase().includes(q) && !trimmed.toLowerCase().includes(q)) {
      continue;
    }

    const valStart = m.index + tag.length + 2;
    const valEnd = valStart + rawVal.length;
    const isBool = trimmed === 'true' || trimmed === 'false';
    const isNum = !isBool && /^-?\d+(?:\.\d+)?$/.test(trimmed);

    out.push({
      pathSegments: [label],
      pathLabel: label,
      kind: isBool ? 'boolean' : isNum ? 'number' : 'string',
      value: isBool ? trimmed === 'true' : isNum ? Number(trimmed) : trimmed,
      xmlValStart: valStart,
      xmlValEnd: valEnd,
    });
    if (out.length >= 400) break;
  }
  return out;
}

function isEncryptedWrapperObject(val: any): boolean {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const keys = Object.keys(val);
  if (keys.length === 2 && keys.includes('v0') && keys.includes('v1') && typeof val.v0 === 'number' && typeof val.v1 === 'number') {
    return true; // TE.TEInt / XOR-pair encrypted struct
  }
  if (keys.includes('hiddenValue') && (keys.includes('currentCryptoKey') || keys.includes('fakeValue'))) {
    return true; // ACTk ObscuredInt / ObscuredFloat / ObscuredString
  }
  return false;
}

function flattenSaveJson(root: any): FlatSaveField[] {
  const out: FlatSaveField[] = [];
  const walk = (node: any, segs: Array<string | number>, label: string, depth: number) => {
    if (out.length >= 600 || depth > 8) return;
    if (node === null || node === undefined) return;

    if (typeof node === 'number' || typeof node === 'boolean') {
      out.push({ pathSegments: segs, pathLabel: label, kind: typeof node as 'number' | 'boolean', value: node });
      return;
    }
    if (typeof node === 'string') {
      if (node.length > 300) {
        out.push({
          pathSegments: segs,
          pathLabel: label,
          kind: 'blob',
          value: node,
          rawPreview: `[String ${node.length} chars — thumbnail/blob]`,
        });
      } else {
        out.push({ pathSegments: segs, pathLabel: label, kind: 'string', value: node });
      }
      return;
    }
    if (isEncryptedWrapperObject(node)) {
      out.push({
        pathSegments: segs,
        pathLabel: label,
        kind: 'encrypted',
        value: node,
        rawPreview: JSON.stringify(node),
      });
      return;
    }
    if (Array.isArray(node)) {
      const limit = Math.min(node.length, 40);
      for (let i = 0; i < limit; i++) {
        const elem = node[i];
        let tag = `[${i}]`;
        if (elem && typeof elem === 'object' && !Array.isArray(elem)) {
          const hint = elem.m_key ?? elem.key ?? elem.m_name ?? elem.name ?? elem.m_id ?? elem.id;
          if (typeof hint === 'string' && hint.trim().length > 0 && hint.length <= 32) {
            tag = `[${i}:${hint.trim()}]`;
          }
        }
        walk(elem, [...segs, i], `${label}${tag}`, depth + 1);
      }
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        const nextLabel = label ? `${label}.${k}` : k;
        walk(v, [...segs, k], nextLabel, depth + 1);
      }
    }
  };
  walk(root, [], '', 0);
  return out;
}

function setByPathSegments(root: any, segs: Array<string | number>, newValue: any): any {
  if (segs.length === 0) return newValue;
  const clone = Array.isArray(root) ? [...root] : { ...root };
  let cur: any = clone;
  for (let i = 0; i < segs.length - 1; i++) {
    const key = segs[i];
    const next = cur[key];
    cur[key] = Array.isArray(next) ? [...next] : { ...next };
    cur = cur[key];
  }
  cur[segs[segs.length - 1]] = newValue;
  return clone;
}

export const SaveEditorPage: React.FC<Props> = ({ game, liveStatus, onOpenStatScanner, onNotify }) => {
  const { t } = useI18n();
  const [subTab, setSubTab] = useState<'files' | 'playerprefs' | 'backups'>('files');
  const [saveFiles, setSaveFiles] = useState<SaveFileInfo[]>([]);
  const [selectedFile, setSelectedFile] = useState<SaveFileInfo | null>(null);
  const [fileContent, setFileContent] = useState('');
  const [fileFormat, setFileFormat] = useState<SaveFileInfo['format']>('text');
  const [editorMode, setEditorMode] = useState<'visual' | 'raw'>('visual');
  const [fieldSearch, setFieldSearch] = useState('');
  const [es3Decrypted, setEs3Decrypted] = useState(false);
  const [es3CandidatePossible, setEs3CandidatePossible] = useState(false);
  const [es3Password, setEs3Password] = useState('');
  const [es3Compressed, setEs3Compressed] = useState(false);
  const [es3KeySource, setEs3KeySource] = useState('');
  const [es3ShowPassword, setEs3ShowPassword] = useState(false);
  const [es3Busy, setEs3Busy] = useState(false);
  const [es3SavedKeys, setEs3SavedKeys] = useState<Es3KeyRecord[]>([]);
  const [saveXorKey, setSaveXorKey] = useState<number | undefined>(undefined);
  const [saveZlibKind, setSaveZlibKind] = useState<'zlib' | 'deflate' | 'brotli' | undefined>(undefined);
  const [saveBase64Gzip, setSaveBase64Gzip] = useState(false);
  const [binarySerializer, setBinarySerializer] = useState('');
  const [backups, setBackups] = useState<SaveBackupInfo[]>([]);
  const [prefs, setPrefs] = useState<PlayerPrefEntry[]>([]);
  const [prefDrafts, setPrefDrafts] = useState<Record<string, string>>({});
  const [newPrefKey, setNewPrefKey] = useState('');
  const [newPrefType, setNewPrefType] = useState<'int' | 'float' | 'string'>('int');
  const [newPrefVal, setNewPrefVal] = useState('');

  const loadData = async () => {
    if (!game) return;
    const [files, bks, pps, keys] = await Promise.all([
      window.unitrans.listSaveFiles(game.id),
      window.unitrans.listSaveBackups(game.id),
      window.unitrans.listPlayerPrefs(game.id),
      window.unitrans.getEs3Keys(game.id),
    ]);
    setSaveFiles(files || []);
    setBackups(bks || []);
    setPrefs(pps || []);
    setEs3SavedKeys(keys || []);
    const d: Record<string, string> = {};
    (pps || []).forEach((p: PlayerPrefEntry) => (d[p.rawKey] = p.value));
    setPrefDrafts(d);
  };

  useEffect(() => {
    setSelectedFile(null);
    setFileContent('');
    setFieldSearch('');
    setEs3Decrypted(false);
    setEs3CandidatePossible(false);
    setEs3Password('');
    setEs3Compressed(false);
    setEs3KeySource('');
    setSaveXorKey(undefined);
    setSaveZlibKind(undefined);
    setSaveBase64Gzip(false);
    setBinarySerializer('');
    loadData();
  }, [game?.id]);

  // Listen for live ES3 passwords auto-captured from the running Unity game!
  useEffect(() => {
    if (!game) return;
    return window.unitrans.onEvent('bridge:es3-key-discovered', async (ev: any) => {
      if (ev?.gameId !== game.id || !ev?.password) return;
      const keys = await window.unitrans.getEs3Keys(game.id);
      setEs3SavedKeys(keys || []);
      setEs3Password(ev.password);
      onNotify(`🔑 Auto-captured Easy Save 3 key from running game (${ev.source || 'Live Hook'})!`, 'success');
      if (selectedFile && es3CandidatePossible && !es3Decrypted) {
        try {
          const dec: SaveReadResult = await window.unitrans.decryptEs3File(game.id, selectedFile.path, ev.password);
          applyReadResult(selectedFile, dec);
        } catch {
          // ignore if key belongs to a different ES3 file
        }
      }
    });
  }, [game?.id, selectedFile?.path, es3CandidatePossible, es3Decrypted]);

  const isJsonLikeFormat = (fmt: SaveFileInfo['format'], decryptedEs3 = es3Decrypted) =>
    fmt === 'json' ||
    fmt === 'gzip-json' ||
    fmt === 'header-gzip-json' ||
    fmt === 'base64-json' ||
    fmt === 'zlib-json' ||
    fmt === 'xor-json' ||
    (fmt === 'es3-encrypted' && decryptedEs3);

  const parsedJson = useMemo(() => {
    if (!isJsonLikeFormat(fileFormat, es3Decrypted)) return null;
    try {
      return JSON.parse(fileContent);
    } catch {
      return null;
    }
  }, [fileContent, fileFormat, es3Decrypted]);

  const flatFields = useMemo(() => {
    if (fileFormat === 'xml') return flattenSaveXml(fileContent, fieldSearch);
    if (!parsedJson) return [];
    return flattenSaveJson(parsedJson);
  }, [parsedJson, fileFormat, fileContent, fieldSearch]);

  const filteredFields = useMemo(() => {
    if (fileFormat === 'xml') return flatFields;
    const q = fieldSearch.trim().toLowerCase();
    if (!q) return flatFields;
    return flatFields.filter(
      (f) =>
        f.pathLabel.toLowerCase().includes(q) ||
        String(f.value ?? '').toLowerCase().includes(q)
    );
  }, [flatFields, fieldSearch, fileFormat]);

  const hasEncryptedFields = useMemo(
    () => flatFields.some((f) => f.kind === 'encrypted'),
    [flatFields]
  );

  const applyReadResult = (file: SaveFileInfo, res: SaveReadResult) => {
    setSelectedFile(file);
    setFileFormat(res.format);
    setFileContent(res.content);
    setFieldSearch('');
    const unlocked = Boolean(res.es3Decrypted);
    setEs3Decrypted(unlocked);
    setEs3CandidatePossible(Boolean(res.es3CandidatePossible || res.format === 'es3-encrypted'));
    setEs3Password(res.es3Password || '');
    setEs3Compressed(Boolean(res.es3Compressed));
    setEs3KeySource(res.es3KeySource || '');
    setSaveXorKey(res.xorKey);
    setSaveZlibKind(res.zlibKind);
    setSaveBase64Gzip(Boolean(res.base64Gzip));
    setBinarySerializer(res.binarySerializer || '');
    setEditorMode(isJsonLikeFormat(res.format, unlocked) || res.format === 'xml' ? 'visual' : 'raw');
  };

  const openSaveFile = async (file: SaveFileInfo) => {
    try {
      setEs3Busy(true);
      const res: SaveReadResult = await window.unitrans.readSaveFile(file.path, game?.id);
      applyReadResult(file, res);
      if (res.es3Decrypted && game) {
        const keys = await window.unitrans.getEs3Keys(game.id);
        setEs3SavedKeys(keys || []);
        onNotify(`🔓 Auto-decrypted ${file.relativePath} (${res.es3KeySource || 'ES3'})!`, 'success');
      }
    } catch (err: any) {
      onNotify(err?.message || 'Could not read save file.', 'error');
    } finally {
      setEs3Busy(false);
    }
  };

  const handlePickAnySaveFile = async () => {
    try {
      const picked: SaveFileInfo | null = await window.unitrans.pickSaveFile();
      if (!picked) return;
      setSaveFiles((prev) => (prev.some((f) => f.path === picked.path) ? prev : [picked, ...prev]));
      await openSaveFile(picked);
    } catch (err: any) {
      onNotify(err?.message || 'Could not open file.', 'error');
    }
  };

  const handleManualEs3Decrypt = async (overridePassword?: string) => {
    if (!game || !selectedFile) return;
    const pw = overridePassword !== undefined ? overridePassword : es3Password;
    try {
      setEs3Busy(true);
      const res: SaveReadResult = await window.unitrans.decryptEs3File(game.id, selectedFile.path, pw);
      applyReadResult(selectedFile, res);
      const keys = await window.unitrans.getEs3Keys(game.id);
      setEs3SavedKeys(keys || []);
      onNotify(`🔓 Decrypted ${selectedFile.relativePath}!`, 'success');
    } catch (err: any) {
      onNotify(err?.message || 'Wrong Easy Save 3 password.', 'error');
    } finally {
      setEs3Busy(false);
    }
  };

  const handleAutoFindEs3Keys = async () => {
    if (!game) return;
    try {
      setEs3Busy(true);
      const res = await window.unitrans.findEs3Keys(game.id, selectedFile?.path);
      setEs3SavedKeys(res.savedKeys || []);
      if (res.matched && selectedFile) {
        applyReadResult(selectedFile, res.matched);
        onNotify(`🔓 Found ES3 key & decrypted (${res.matched.es3KeySource || 'Auto'})!`, 'success');
      } else if (res.candidates?.length > 0) {
        setEs3Password(res.candidates[0].password);
        onNotify(
          `Scanned ${res.candidates.length} candidate key(s), none decrypted this file. ${res.gameConnected ? 'Try Loading/Saving once in-game so live hook captures the exact key!' : 'Launch the game (Hook) & Load/Save once for auto-capture!'}`,
          'info'
        );
      } else {
        onNotify(
          res.gameConnected
            ? 'No key in ES3Defaults yet — Load or Save once inside the running game to auto-capture!'
            : 'No ES3Defaults key found offline. Launch the game (Hook) & Load/Save once to capture automatically!',
          'info'
        );
      }
    } catch (err: any) {
      onNotify(err?.message || 'Key scan failed.', 'error');
    } finally {
      setEs3Busy(false);
    }
  };

  const handleExportDecrypted = async () => {
    if (!selectedFile || !fileContent) return;
    try {
      const base = selectedFile.relativePath.split('/').pop() || 'SaveFile';
      const out = await window.unitrans.exportDecryptedSave(`${base}.decrypted.json`, fileContent);
      if (out?.path) onNotify(`Exported decrypted JSON to ${out.path}`, 'success');
    } catch (err: any) {
      onNotify(err?.message || 'Export failed.', 'error');
    }
  };

  const handleVisualFieldChange = (field: FlatSaveField, rawInput: string) => {
    if (fileFormat === 'xml' && field.xmlValStart !== undefined && field.xmlValEnd !== undefined) {
      const safeXmlVal = rawInput.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const next = fileContent.slice(0, field.xmlValStart) + safeXmlVal + fileContent.slice(field.xmlValEnd);
      setFileContent(next);
      return;
    }
    if (!parsedJson) return;
    let typedVal: any = rawInput;
    if (field.kind === 'number') {
      const n = Number(rawInput);
      if (Number.isNaN(n)) return;
      typedVal = n;
    } else if (field.kind === 'boolean') {
      typedVal = rawInput === 'true';
    }
    const updated = setByPathSegments(parsedJson, field.pathSegments, typedVal);
    setFileContent(JSON.stringify(updated, null, 2));
  };

  const handleSaveFile = async () => {
    if (!game || !selectedFile) return;
    try {
      const opts =
        fileFormat === 'es3-encrypted'
          ? { es3Password, es3Compressed }
          : fileFormat === 'xor-json'
          ? { xorKey: saveXorKey }
          : fileFormat === 'zlib-json'
          ? { zlibKind: saveZlibKind }
          : fileFormat === 'base64-json'
          ? { base64Gzip: saveBase64Gzip }
          : undefined;
      await window.unitrans.writeSaveFile(game.id, selectedFile.path, fileContent, fileFormat, opts);
      onNotify(
        fileFormat === 'es3-encrypted'
          ? `🔒 Auto-backed up, re-encrypted & saved ${selectedFile.relativePath}!`
          : `Auto-backed up & saved ${selectedFile.relativePath}!`,
        'success'
      );
      loadData();
    } catch (err: any) {
      onNotify(err?.message || 'Save failed (verify JSON syntax).', 'error');
    }
  };

  const handleRestore = async (backupId: string) => {
    if (!game) return;
    const ok = await window.unitrans.restoreSaveBackup(game.id, backupId);
    if (ok) {
      onNotify('Restored save file from backup!', 'success');
      if (selectedFile) openSaveFile(selectedFile);
    } else {
      onNotify('Backup not found.', 'error');
    }
  };

  const handleSavePref = async (entry: PlayerPrefEntry) => {
    if (!game) return;
    const val = prefDrafts[entry.rawKey] ?? entry.value;
    const vt = entry.valueType === 'binary' ? 'string' : entry.valueType;
    try {
      const res = await window.unitrans.setPlayerPref(game.id, entry.key, vt, val);
      onNotify(`Saved PlayerPrefs "${entry.key}" = ${val} (${res.mode}).`, 'success');
      loadData();
    } catch (err: any) {
      onNotify(err?.message || 'Failed to save PlayerPrefs.', 'error');
    }
  };

  const handleAddPref = async () => {
    if (!game || !newPrefKey.trim()) return;
    try {
      await window.unitrans.setPlayerPref(game.id, newPrefKey.trim(), newPrefType, newPrefVal);
      setNewPrefKey('');
      setNewPrefVal('');
      onNotify('Updated PlayerPrefs entry!', 'success');
      loadData();
    } catch (err: any) {
      onNotify(err?.message || 'Failed to write PlayerPrefs.', 'error');
    }
  };

  if (!game) {
    return (
      <div className="glass-card rounded-xl p-10 text-center text-slate-400">
        {t('selectGameFirst')}
      </div>
    );
  }

  const saveFolder = liveStatus?.persistentDataPath || game.persistentDataPath;
  const canUseVisual = (isJsonLikeFormat(fileFormat, es3Decrypted) && parsedJson !== null) || fileFormat === 'xml';
  const canSaveCurrentFile =
    selectedFile !== null &&
    (fileFormat === 'es3-encrypted' ? es3Decrypted && es3Password.length > 0 : selectedFile.editable);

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
            {t('saveFilesTab')} ({saveFiles.length})
          </button>
          <button
            onClick={() => setSubTab('playerprefs')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition ${
              subTab === 'playerprefs' ? 'bg-accent-500 text-white' : 'bg-surface-800 text-slate-300 hover:bg-surface-700'
            }`}
          >
            <Database className="h-4 w-4" />
            {t('playerPrefsTab')} ({prefs.length})
          </button>
          <button
            onClick={() => setSubTab('backups')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition ${
              subTab === 'backups' ? 'bg-accent-500 text-white' : 'bg-surface-800 text-slate-300 hover:bg-surface-700'
            }`}
          >
            <History className="h-4 w-4" />
            {t('backupsTab')} ({backups.length})
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button onClick={handlePickAnySaveFile} className="btn-secondary text-xs">
            <FilePlus2 className="h-3.5 w-3.5 text-accent-400" />
            {t('openAnySaveBtn')}
          </button>
          {saveFolder && (
            <button onClick={() => window.unitrans.openFolder(saveFolder)} className="btn-secondary text-xs">
              <FolderOpen className="h-3.5 w-3.5" />
              {t('openSaveDirBtn')}
            </button>
          )}
          <button onClick={loadData} className="btn-secondary text-xs">
            <RefreshCw className="h-3.5 w-3.5" />
            {t('rescanBtn')}
          </button>
        </div>
      </div>

      {subTab === 'files' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="glass-card rounded-xl lg:col-span-4 max-h-[calc(100vh-270px)] overflow-y-auto divide-y divide-slate-800">
            {saveFiles.length === 0 ? (
              <div className="p-6 text-xs text-slate-400">{t('noSaveFilesFound')}</div>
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
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] uppercase ${
                        f.format === 'es3-encrypted'
                          ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                          : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {f.format === 'es3-encrypted' ? 'ES3 🔒' : f.format}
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
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-mono text-xs font-bold text-white">{selectedFile.path}</p>
                    <p className="text-[11px] text-slate-400">
                      {t('formatLabel')}: <b>{fileFormat}</b> — {t('autoBackupHint')}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {canUseVisual && (
                      <div className="flex rounded-lg bg-surface-900 p-0.5 border border-slate-800 text-xs">
                        <button
                          onClick={() => setEditorMode('visual')}
                          className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition ${
                            editorMode === 'visual' ? 'bg-accent-500 text-white' : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          <Table2 className="h-3.5 w-3.5" />
                          {t('saveViewVisual')}
                        </button>
                        <button
                          onClick={() => setEditorMode('raw')}
                          className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition ${
                            editorMode === 'raw' ? 'bg-accent-500 text-white' : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          <Code2 className="h-3.5 w-3.5" />
                          {t('saveViewRaw')}
                        </button>
                      </div>
                    )}
                    {es3Decrypted && (
                      <button onClick={handleExportDecrypted} className="btn-secondary text-xs">
                        <Download className="h-3.5 w-3.5" />
                        {t('exportDecryptedBtn')}
                      </button>
                    )}
                    <button
                      disabled={!canSaveCurrentFile}
                      onClick={handleSaveFile}
                      className="btn-primary text-xs"
                    >
                      <Save className="h-4 w-4" />
                      {t('saveWithBackupBtn')}
                    </button>
                  </div>
                </div>

                {/* Easy Save 3 (.es3) Unlocked Banner */}
                {es3Decrypted && (
                  <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-100 space-y-2">
                    <div className="flex items-start gap-2">
                      <Unlock className="h-4 w-4 shrink-0 text-emerald-400 mt-0.5" />
                      <span>{t('es3UnlockedBanner')}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 pt-1 border-t border-emerald-500/20 text-[11px]">
                      <div className="flex items-center gap-1.5">
                        <KeyRound className="h-3.5 w-3.5 text-emerald-300" />
                        <code className="rounded bg-surface-950/70 px-2 py-0.5 text-emerald-300">
                          {es3ShowPassword ? es3Password : '••••••••'}
                        </code>
                        <button
                          onClick={() => setEs3ShowPassword((v) => !v)}
                          className="text-slate-300 hover:text-white underline"
                        >
                          {es3ShowPassword ? (
                            <span className="inline-flex items-center gap-0.5"><EyeOff className="h-3 w-3" /> {t('es3HideKeyBtn')}</span>
                          ) : (
                            <span className="inline-flex items-center gap-0.5"><Eye className="h-3 w-3" /> {t('es3ShowKeyBtn')}</span>
                          )}
                        </button>
                        <button
                          onClick={() => {
                            navigator.clipboard?.writeText(es3Password);
                            onNotify('Copied ES3 password to clipboard!', 'info');
                          }}
                          className="text-slate-300 hover:text-white underline inline-flex items-center gap-0.5"
                        >
                          <Copy className="h-3 w-3" /> {t('es3CopyKeyBtn')}
                        </button>
                      </div>
                      {es3KeySource && (
                        <span className="text-slate-300">
                          {t('es3KeySourceLabel')}: <b>{es3KeySource}</b>
                        </span>
                      )}
                      <label className="inline-flex items-center gap-1.5 cursor-pointer ml-auto text-emerald-200">
                        <input
                          type="checkbox"
                          checked={es3Compressed}
                          onChange={(e) => setEs3Compressed(e.target.checked)}
                          className="accent-emerald-500"
                        />
                        {t('es3GzipLabel')}
                      </label>
                    </div>
                  </div>
                )}

                {/* Schemaless C# Binary / Custom Encrypted Save Diagnostic Banner */}
                {fileFormat === 'binary' && !es3Decrypted && (
                  <div className="rounded-xl border border-violet-500/40 bg-violet-500/10 p-4 space-y-2.5 text-xs">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex items-start gap-2.5 min-w-0 flex-1">
                        <Binary className="h-5 w-5 shrink-0 text-violet-300 mt-0.5" />
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-violet-200">{t('saveBinaryTitle')}</span>
                            {binarySerializer && (
                              <span className="rounded bg-violet-500/25 border border-violet-400/40 px-2 py-0.5 font-mono text-[10px] font-semibold text-violet-200">
                                {binarySerializer}
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] leading-relaxed text-slate-200/90">{t('saveBinaryDesc')}</p>
                        </div>
                      </div>
                      {onOpenStatScanner && (
                        <button
                          onClick={onOpenStatScanner}
                          className="btn-primary text-xs shrink-0"
                        >
                          <Sliders className="h-3.5 w-3.5" />
                          {t('saveBinaryOpenStatsBtn')}
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Easy Save 3 (.es3) Locked / Unlock Panel */}
                {!es3Decrypted && es3CandidatePossible && (
                  <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 space-y-3">
                    <div className="flex items-start gap-2.5">
                      <KeyRound className="h-5 w-5 shrink-0 text-amber-400 mt-0.5" />
                      <div>
                        <p className="text-xs font-bold text-amber-200">{t('es3LockedTitle')}</p>
                        <p className="mt-0.5 text-[11px] text-amber-100/80">{t('es3LockedDesc')}</p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        value={es3Password}
                        onChange={(e) => setEs3Password(e.target.value)}
                        onKeyDown={(e) => e.key === 'Enter' && handleManualEs3Decrypt()}
                        placeholder={t('es3PasswordPlaceholder')}
                        className="input-dark flex-1 min-w-[220px] font-mono text-xs"
                      />
                      <button
                        disabled={es3Busy || !es3Password}
                        onClick={() => handleManualEs3Decrypt()}
                        className="btn-primary text-xs"
                      >
                        <Unlock className="h-3.5 w-3.5" />
                        {t('es3DecryptBtn')}
                      </button>
                      <button
                        disabled={es3Busy}
                        onClick={handleAutoFindEs3Keys}
                        className="btn-secondary text-xs border-amber-500/40 text-amber-200 hover:bg-amber-500/20"
                      >
                        <Sparkles className="h-3.5 w-3.5 text-amber-300" />
                        {t('es3AutoFindBtn')}
                      </button>
                    </div>

                    {es3SavedKeys.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="text-slate-400">{t('es3FoundKeysLabel')}:</span>
                        {es3SavedKeys.map((k) => (
                          <button
                            key={k.password}
                            onClick={() => handleManualEs3Decrypt(k.password)}
                            className="rounded-md bg-surface-900 border border-slate-700 hover:border-amber-400 px-2 py-0.5 font-mono text-amber-200 transition"
                            title={k.source}
                          >
                            {k.password}
                          </button>
                        ))}
                      </div>
                    )}

                    <p className="text-[11px] text-slate-300/90">{t('es3LiveTip')}</p>
                  </div>
                )}

                {hasEncryptedFields && (
                  <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-100 flex items-start gap-2.5">
                    <ShieldAlert className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" />
                    <span>{t('saveEncryptedBanner')}</span>
                  </div>
                )}

                {canUseVisual && editorMode === 'visual' ? (
                  <div className="flex flex-col gap-2.5 flex-1">
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
                      <input
                        value={fieldSearch}
                        onChange={(e) => setFieldSearch(e.target.value)}
                        placeholder={t('saveSearchPlaceholder')}
                        className="input-dark pl-9 text-xs"
                      />
                    </div>

                    <div className="max-h-[420px] overflow-y-auto rounded-lg border border-slate-800 divide-y divide-slate-800/70 bg-surface-950/60">
                      {filteredFields.map((field) => (
                        <div
                          key={field.pathLabel}
                          className="grid grid-cols-1 md:grid-cols-12 gap-2 px-3 py-2 items-center hover:bg-surface-800/30"
                        >
                          <div className="md:col-span-7 min-w-0">
                            <p className="truncate font-mono text-xs text-slate-200" title={field.pathLabel}>
                              {field.pathLabel}
                            </p>
                            {field.kind === 'encrypted' && (
                              <span className="inline-flex items-center gap-1 mt-0.5 rounded bg-rose-500/20 border border-rose-500/35 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300">
                                <Lock className="h-2.5 w-2.5" />
                                {t('saveEncryptedBadge')}
                              </span>
                            )}
                          </div>

                          <div className="md:col-span-5">
                            {field.kind === 'encrypted' ? (
                              <div className="text-[11px] text-amber-200/90 font-mono truncate" title={field.rawPreview}>
                                {field.rawPreview}
                                <p className="font-sans text-[10px] text-slate-400 truncate">
                                  {t('saveEncryptedFieldHint')}
                                </p>
                              </div>
                            ) : field.kind === 'blob' ? (
                              <span className="font-mono text-[11px] text-slate-500">{field.rawPreview}</span>
                            ) : field.kind === 'boolean' ? (
                              <select
                                value={String(field.value)}
                                onChange={(e) => handleVisualFieldChange(field, e.target.value)}
                                className="input-dark py-1 text-xs font-mono text-emerald-300"
                              >
                                <option value="true">true</option>
                                <option value="false">false</option>
                              </select>
                            ) : (
                              <input
                                type={field.kind === 'number' ? 'number' : 'text'}
                                value={String(field.value)}
                                onChange={(e) => handleVisualFieldChange(field, e.target.value)}
                                className="input-dark py-1 font-mono text-xs text-emerald-300"
                              />
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <textarea
                    value={fileContent}
                    onChange={(e) => setFileContent(e.target.value)}
                    readOnly={!canSaveCurrentFile}
                    className="input-dark flex-1 min-h-[420px] font-mono text-xs leading-relaxed"
                    spellCheck={false}
                  />
                )}
              </>
            ) : (
              <div className="flex-1 min-h-[360px] flex items-center justify-center text-sm text-slate-400">
                {t('selectSaveFileHint')}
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
              placeholder={t('prefKeyPlaceholder')}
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
              placeholder={t('prefValPlaceholder')}
              className="input-dark md:col-span-3 font-mono text-xs"
            />
            <button onClick={handleAddPref} className="btn-primary md:col-span-2 text-xs">
              <Plus className="h-4 w-4" />
              {t('writePrefBtn')}
            </button>
          </div>

          <div className="glass-card rounded-xl divide-y divide-slate-800 max-h-[calc(100vh-340px)] overflow-y-auto">
            {prefs.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-400">
                {t('noPrefsFound')} <code className="text-slate-200">HKCU\Software\{game.companyName || '?'}\{game.productName || '?'}</code>.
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
            <div className="p-8 text-center text-sm text-slate-400">{t('noBackupsYet')}</div>
          ) : (
            backups.map((b) => (
              <div key={b.id} className="flex flex-wrap items-center justify-between gap-3 p-3.5">
                <div className="min-w-0">
                  <p className="font-mono text-xs font-semibold text-slate-200 truncate">{b.originalPath}</p>
                  <p className="text-xs text-slate-400">
                    {t('backupAtLabel')}: {new Date(b.createdAt).toLocaleString()} • {(b.size / 1024).toFixed(1)} KB
                  </p>
                </div>
                <button onClick={() => handleRestore(b.id)} className="btn-secondary text-xs">
                  <RotateCcw className="h-3.5 w-3.5 text-emerald-400" />
                  {t('restoreBackupBtn')}
                </button>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};
