using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Text;
using UniTrans.Core.Protocol;

namespace UniTrans.Core.Translation
{
    public sealed class PendingTranslationItem
    {
        public string Key { get; set; }
        public string Original { get; set; }
        public MaskedTextResult Mask { get; set; }
        public string ComponentType { get; set; }
        public string SceneName { get; set; }
    }

    /// <summary>
    /// Thread-safe translation cache with local JSON persistence, deduplication, and micro-batching.
    /// </summary>
    public sealed class TranslationCache
    {
        private readonly ConcurrentDictionary<string, string> _cache = new ConcurrentDictionary<string, string>(StringComparer.Ordinal);
        private readonly ConcurrentDictionary<string, MaskedTextResult> _inFlight = new ConcurrentDictionary<string, MaskedTextResult>(StringComparer.Ordinal);
        private readonly List<PendingTranslationItem> _batchQueue = new List<PendingTranslationItem>();
        private readonly object _queueLock = new object();
        private long _lastFlushMs;
        private string _localCachePath;

        public int CachedCount => _cache.Count;
        public int InFlightCount => _inFlight.Count;

        public void SetCacheFile(string path)
        {
            _localCachePath = path;
            LoadFromDisk();
        }

        /// <summary>
        /// Updates the target disk persistence path when switching languages live without loading
        /// stale entries over an incoming reload_translations dictionary.
        /// </summary>
        public void SetCachePathOnly(string path)
        {
            if (!string.IsNullOrEmpty(path))
                _localCachePath = path;
        }

        public bool TryGet(string original, out string translated)
        {
            if (string.IsNullOrEmpty(original))
            {
                translated = null;
                return false;
            }
            return _cache.TryGetValue(original, out translated);
        }

        public void Set(string original, string translated, bool save = false)
        {
            if (string.IsNullOrEmpty(original) || string.IsNullOrEmpty(translated))
                return;
            _cache[original] = translated;
            _inFlight.TryRemove(original, out _);
            if (save)
                SaveToDisk();
        }

        public void BulkLoad(Dictionary<string, object> entries, bool clearExisting = false)
        {
            if (clearExisting)
            {
                _cache.Clear();
                _inFlight.Clear();
                lock (_queueLock)
                {
                    _batchQueue.Clear();
                }
            }
            if (entries == null) return;
            foreach (var kv in entries)
            {
                if (!string.IsNullOrEmpty(kv.Key) && kv.Value is string val && !string.IsNullOrEmpty(val))
                {
                    _cache[kv.Key] = RichTextProcessor.EnsureUnmasked(kv.Key, val);
                    _inFlight.TryRemove(kv.Key, out _);
                }
            }
        }

        public void QueueForTranslation(string original, string componentType, string sceneName)
        {
            if (string.IsNullOrEmpty(original)) return;
            if (_cache.ContainsKey(original)) return;

            var masked = RichTextProcessor.Mask(original);
            if (string.IsNullOrWhiteSpace(masked.MaskedCore)) return;

            if (!_inFlight.TryAdd(original, masked))
                return;

            lock (_queueLock)
            {
                _batchQueue.Add(new PendingTranslationItem
                {
                    Key = original,
                    Original = original,
                    Mask = masked,
                    ComponentType = componentType ?? "Text",
                    SceneName = sceneName ?? string.Empty
                });
            }
        }

        public List<PendingTranslationItem> PopBatchIfReady(long nowMs, int maxBatchSize = 16, long flushIntervalMs = 120)
        {
            lock (_queueLock)
            {
                if (_batchQueue.Count == 0) return null;
                if (_batchQueue.Count < maxBatchSize && (nowMs - _lastFlushMs) < flushIntervalMs)
                    return null;

                _lastFlushMs = nowMs;
                var count = Math.Min(_batchQueue.Count, maxBatchSize);
                var batch = _batchQueue.GetRange(0, count);
                _batchQueue.RemoveRange(0, count);
                return batch;
            }
        }

        public string ApplyMaskedResult(string originalKey, string translatedMaskedCore)
        {
            if (string.IsNullOrEmpty(originalKey) || string.IsNullOrEmpty(translatedMaskedCore))
                return null;

            string finalText;
            if (_inFlight.TryRemove(originalKey, out var mask) && mask != null)
            {
                finalText = RichTextProcessor.Unmask(mask, translatedMaskedCore);
            }
            else
            {
                // Always restore tokens even if this key was already removed from _inFlight
                finalText = RichTextProcessor.EnsureUnmasked(originalKey, translatedMaskedCore);
            }

            _cache[originalKey] = finalText;
            return finalText;
        }

        public void LoadFromDisk()
        {
            if (string.IsNullOrEmpty(_localCachePath) || !File.Exists(_localCachePath))
                return;
            try
            {
                var json = File.ReadAllText(_localCachePath, Encoding.UTF8);
                var dict = MiniJson.DeserializeObject(json);
                if (dict != null)
                    BulkLoad(dict);
            }
            catch
            {
                // Ignore corrupt local cache
            }
        }

        public void SaveToDisk()
        {
            if (string.IsNullOrEmpty(_localCachePath)) return;
            try
            {
                var dir = Path.GetDirectoryName(_localCachePath);
                if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir))
                    Directory.CreateDirectory(dir);

                var snapshot = new Dictionary<string, object>(_cache.Count, StringComparer.Ordinal);
                foreach (var kv in _cache)
                    snapshot[kv.Key] = kv.Value;

                File.WriteAllText(_localCachePath, MiniJson.Serialize(snapshot), new UTF8Encoding(false));
            }
            catch
            {
                // Best-effort save
            }
        }
    }
}
