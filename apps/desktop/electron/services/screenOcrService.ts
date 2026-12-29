import { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import crypto from 'crypto';
import { EventEmitter } from 'events';
import {
  OcrConfig,
  OcrHistoryEntry,
  OcrLanguageInfo,
  OcrRegion,
  OcrStatusInfo,
} from '../../shared/types';
import { createDefaultOcrConfig, ProfileStore } from './profileStore';
import { TranslationHub } from './translationHub';

interface PendingWorkerCmd {
  resolve: (data: any) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

const CJK_CHAR_CLASS = '[\\u3000-\\u303F\\u3040-\\u30FF\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uF900-\\uFAFF\\uFF00-\\uFFEF]';
const INTER_CJK_SPACE_REGEX = new RegExp(`(?<=${CJK_CHAR_CLASS})[ \\t]+(?=${CJK_CHAR_CLASS})`, 'gu');

/**
 * Cleans raw Windows.Media.Ocr output lines:
 * - Removes artificial spaces inserted between CJK/Kana characters by Windows Japanese/Chinese OCR
 * - Preserves natural spacing for Latin/Korean/Cyrillic/Thai text
 * - Normalizes whitespace and trims noisy empty lines
 */
export function cleanOcrText(rawTextOrLines: string | string[], ocrLang = 'auto'): string {
  const lines = Array.isArray(rawTextOrLines)
    ? rawTextOrLines
    : String(rawTextOrLines || '').split(/\r?\n/);

  const normLang = (ocrLang || 'auto').toLowerCase();
  const isCjkHint =
    normLang.startsWith('ja') || normLang.startsWith('zh') || normLang === 'auto';

  const cleanedLines: string[] = [];
  for (const rawLine of lines) {
    let line = String(rawLine || '')
      .replace(/\u3000/g, ' ')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
    if (!line) continue;
    if (isCjkHint) {
      line = line.replace(INTER_CJK_SPACE_REGEX, '');
    }
    cleanedLines.push(line);
  }
  return cleanedLines.join('\n').trim();
}

/**
 * Returns true if two consecutive OCR readings are effectively identical (preventing tiny 1-char
 * OCR jitter on static game frames from triggering redundant API calls or overlay flicker).
 */
export function isSimilarOcrText(prev: string, next: string): boolean {
  const a = prev.replace(/\s+/g, '').trim();
  const b = next.replace(/\s+/g, '').trim();
  if (a === b) return true;
  if (!a || !b) return false;
  if (Math.min(a.length, b.length) < 6) return false;

  const maxLen = Math.max(a.length, b.length);
  if (Math.abs(a.length - b.length) > Math.max(2, Math.floor(maxLen * 0.12))) {
    return false;
  }

  // Fast character-bigram Dice similarity
  const bigrams = (s: string): Map<string, number> => {
    const map = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) {
      const bg = s.slice(i, i + 2);
      map.set(bg, (map.get(bg) || 0) + 1);
    }
    return map;
  };
  const mA = bigrams(a);
  const mB = bigrams(b);
  let overlap = 0;
  for (const [k, cA] of mA.entries()) {
    const cB = mB.get(k);
    if (cB) overlap += Math.min(cA, cB);
  }
  const score = (2 * overlap) / (a.length - 1 + (b.length - 1));
  return score >= 0.92;
}

/**
 * Selects the best installed Windows OCR recognizer tag for the requested OCR/source language.
 */
export function resolveBestOcrLang(
  requestedOcrLang: string,
  sourceLang: string,
  installed: OcrLanguageInfo[]
): string {
  if (!installed.length) return '';

  const findMatch = (hint: string): string | null => {
    const h = (hint || '').trim().toLowerCase();
    if (!h || h === 'auto') return null;
    const exact = installed.find((l) => l.tag.toLowerCase() === h);
    if (exact) return exact.tag;
    const base = h.split('-')[0];
    const prefix = installed.find((l) => l.tag.toLowerCase().split('-')[0] === base);
    return prefix ? prefix.tag : null;
  };

  const direct = findMatch(requestedOcrLang);
  if (direct) return direct;

  const fromSource = findMatch(sourceLang);
  if (fromSource) return fromSource;

  // In 'auto' mode, prefer Japanese -> English -> Chinese -> Korean -> first available
  for (const pref of ['ja', 'en-us', 'en', 'zh-hans', 'zh', 'ko']) {
    const hit = findMatch(pref);
    if (hit) return hit;
  }
  return installed[0].tag;
}

/**
 * High-speed persistent PowerShell 5.1 + Compiled C# LockBits + Zero-PNG WinRT SoftwareBitmap OCR worker.
 * - Eliminates PNG encoding + BitmapDecoder decoding (~90ms saved per frame!)
 * - Reuses Bitmap, Graphics, byte[] buffers, and WinRT SoftwareBitmap across scans (0 heap churn)
 * - Uses compiled C# 128-point LockBits luminance hashing (~1–3 ms unchanged frame skip)
 * - Feeds raw BGRA8 directly via WindowsRuntimeBufferExtensions.AsBuffer -> SoftwareBitmap.CopyFromBuffer (~5–15 ms total OCR!)
 */
const PS_OCR_WORKER_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -AssemblyName System.Drawing

Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public sealed class UniTransFastGrabber : IDisposable {
    [DllImport("user32.dll")]
    private static extern IntPtr SetProcessDpiAwarenessContext(IntPtr value);
    public static void EnablePerMonitorV2() {
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch {}
    }

    private Bitmap _capBmp;
    private Graphics _capGfx;
    private Bitmap _scaleBmp;
    private Graphics _scaleGfx;
    private byte[] _pixelBuf;
    private byte[] _outBuf;

    public int OutWidth;
    public int OutHeight;
    public string LastHash;

    public byte[] CaptureAndHash(int x, int y, int w, int h, string prevHash, out bool unchanged) {
        if (_capBmp == null || _capBmp.Width != w || _capBmp.Height != h) {
            if (_capGfx != null) _capGfx.Dispose();
            if (_capBmp != null) _capBmp.Dispose();
            _capBmp = new Bitmap(w, h, PixelFormat.Format32bppPArgb);
            _capGfx = Graphics.FromImage(_capBmp);
        }
        _capGfx.CopyFromScreen(x, y, 0, 0, new Size(w, h), CopyPixelOperation.SourceCopy);

        var rect = new Rectangle(0, 0, w, h);
        var data = _capBmp.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppPArgb);
        int stride = data.Stride;
        int rawBytes = stride * h;
        if (_pixelBuf == null || _pixelBuf.Length < rawBytes) _pixelBuf = new byte[rawBytes];
        Marshal.Copy(data.Scan0, _pixelBuf, 0, rawBytes);
        _capBmp.UnlockBits(data);

        // 16x8 = 128-point luminance grid hash (~0.08ms in compiled C#, detects subtle text changes reliably)
        char[] hex = new char[128];
        const string HexChars = "0123456789ABCDEF";
        int idx = 0;
        for (int ry = 0; ry < 8; ry++) {
            int py = (ry * h + (h >> 1)) / 8;
            if (py >= h) py = h - 1;
            int rowOff = py * stride;
            for (int cx = 0; cx < 16; cx++) {
                int px = (cx * w + (w >> 1)) / 16;
                if (px >= w) px = w - 1;
                int off = rowOff + (px << 2);
                int lum = (_pixelBuf[off + 2] * 3 + _pixelBuf[off + 1] * 6 + _pixelBuf[off]) >> 7;
                hex[idx++] = HexChars[lum & 0xF];
            }
        }
        LastHash = new string(hex);
        if (!string.IsNullOrEmpty(prevHash) && LastHash == prevHash) {
            unchanged = true;
            return null;
        }
        unchanged = false;

        // Smart upscale: only upscale genuinely tiny regions (< 120px tall or < 420px wide) at 1.5x fast Bilinear
        if (h < 120 || w < 420) {
            int uw = Math.Min(2400, (int)Math.Round(w * 1.5));
            int uh = Math.Min(1200, (int)Math.Round(h * 1.5));
            if (_scaleBmp == null || _scaleBmp.Width != uw || _scaleBmp.Height != uh) {
                if (_scaleGfx != null) _scaleGfx.Dispose();
                if (_scaleBmp != null) _scaleBmp.Dispose();
                _scaleBmp = new Bitmap(uw, uh, PixelFormat.Format32bppPArgb);
                _scaleGfx = Graphics.FromImage(_scaleBmp);
                _scaleGfx.InterpolationMode = InterpolationMode.Bilinear;
                _scaleGfx.CompositingQuality = CompositingQuality.HighSpeed;
                _scaleGfx.PixelOffsetMode = PixelOffsetMode.Half;
            }
            _scaleGfx.DrawImage(_capBmp, 0, 0, uw, uh);
            var sData = _scaleBmp.LockBits(new Rectangle(0, 0, uw, uh), ImageLockMode.ReadOnly, PixelFormat.Format32bppPArgb);
            int sBytes = uw * uh * 4;
            if (_outBuf == null || _outBuf.Length != sBytes) _outBuf = new byte[sBytes];
            Marshal.Copy(sData.Scan0, _outBuf, 0, sBytes);
            _scaleBmp.UnlockBits(sData);
            OutWidth = uw;
            OutHeight = uh;
            return _outBuf;
        }

        OutWidth = w;
        OutHeight = h;
        int tightBytes = w * h * 4;
        if (_outBuf == null || _outBuf.Length != tightBytes) _outBuf = new byte[tightBytes];
        if (stride == w * 4) {
            Buffer.BlockCopy(_pixelBuf, 0, _outBuf, 0, tightBytes);
        } else {
            int rowBytes = w * 4;
            for (int row = 0; row < h; row++)
                Buffer.BlockCopy(_pixelBuf, row * stride, _outBuf, row * rowBytes, rowBytes);
        }
        return _outBuf;
    }

    public void Dispose() {
        if (_capGfx != null) _capGfx.Dispose();
        if (_capBmp != null) _capBmp.Dispose();
        if (_scaleGfx != null) _scaleGfx.Dispose();
        if (_scaleBmp != null) _scaleBmp.Dispose();
    }
}
"@

[UniTransFastGrabber]::EnablePerMonitorV2()

$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapPixelFormat, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapAlphaMode, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.IBuffer, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Foundation, ContentType=WindowsRuntime]

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
})[0]

function Await-WinRT($op, $resultType) {
  $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))
  $task.Wait() | Out-Null
  return $task.Result
}

$engineCache = @{}
function Get-OcrEngine([string]$langTag) {
  if ([string]::IsNullOrWhiteSpace($langTag)) {
    if (-not $engineCache.ContainsKey('__user__')) {
      $engineCache['__user__'] = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    }
    return $engineCache['__user__']
  }
  if (-not $engineCache.ContainsKey($langTag)) {
    $langObj = New-Object Windows.Globalization.Language($langTag)
    $eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($langObj)
    if ($null -eq $eng) {
      $eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    }
    $engineCache[$langTag] = $eng
  }
  return $engineCache[$langTag]
}

$grabber = New-Object UniTransFastGrabber
$script:softBmp = $null
$script:softW = 0
$script:softH = 0

function Get-ReusableSoftwareBitmap([int]$w, [int]$h) {
  if ($null -eq $script:softBmp -or $script:softW -ne $w -or $script:softH -ne $h) {
    if ($null -ne $script:softBmp) { try { $script:softBmp.Dispose() } catch {} }
    $script:softBmp = New-Object Windows.Graphics.Imaging.SoftwareBitmap(
      [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,
      $w,
      $h,
      [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied
    )
    $script:softW = $w
    $script:softH = $h
  }
  return $script:softBmp
}

function Emit-Json($obj) {
  $json = $obj | ConvertTo-Json -Compress -Depth 6
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}

Emit-Json @{ type = 'ready' }

try {
  while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ([string]::IsNullOrWhiteSpace($line)) { continue }

    $reqId = ''
    try {
      $cmd = $line | ConvertFrom-Json
      $reqId = [string]$cmd.id
      $action = [string]$cmd.action

      if ($action -eq 'list_langs') {
        $langs = @()
        foreach ($l in [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages) {
          $langs += @{ tag = [string]$l.LanguageTag; displayName = [string]$l.DisplayName }
        }
        Emit-Json @{ id = $reqId; ok = $true; languages = $langs }
        continue
      }

      if ($action -eq 'warmup') {
        $langTag = [string]$cmd.lang
        $null = Get-OcrEngine $langTag
        Emit-Json @{ id = $reqId; ok = $true }
        continue
      }

      if ($action -eq 'ocr_region') {
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        $rx = [int]$cmd.x
        $ry = [int]$cmd.y
        $rw = [Math]::Max(8, [int]$cmd.width)
        $rh = [Math]::Max(8, [int]$cmd.height)
        $langTag = [string]$cmd.lang
        $prevHash = [string]$cmd.prevHash

        $unchanged = $false
        $rawBytes = $grabber.CaptureAndHash($rx, $ry, $rw, $rh, $prevHash, [ref]$unchanged)
        if ($unchanged) {
          $sw.Stop()
          Emit-Json @{ id = $reqId; ok = $true; unchanged = $true; hash = $grabber.LastHash; elapsedMs = [int]$sw.ElapsedMilliseconds }
          continue
        }

        $engine = Get-OcrEngine $langTag
        if ($null -eq $engine) {
          throw "No Windows OCR engine available for '$langTag'. Install a Windows language pack."
        }

        $ibuf = [System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions]::AsBuffer($rawBytes)
        $sbmp = Get-ReusableSoftwareBitmap $grabber.OutWidth $grabber.OutHeight
        $sbmp.CopyFromBuffer($ibuf)

        $res = Await-WinRT ($engine.RecognizeAsync($sbmp)) ([Windows.Media.Ocr.OcrResult])
        $linesOut = @()
        foreach ($ol in $res.Lines) {
          $linesOut += [string]$ol.Text
        }
        $sw.Stop()
        Emit-Json @{
          id = $reqId
          ok = $true
          unchanged = $false
          hash = $grabber.LastHash
          text = [string]$res.Text
          lines = $linesOut
          elapsedMs = [int]$sw.ElapsedMilliseconds
        }
        continue
      }

      if ($action -eq 'quit') { break }
      Emit-Json @{ id = $reqId; ok = $false; error = "Unknown action: $action" }
    } catch {
      Emit-Json @{ id = $reqId; ok = $false; error = $_.Exception.Message }
    }
  }
} finally {
  if ($null -ne $script:softBmp) { try { $script:softBmp.Dispose() } catch {} }
  try { $grabber.Dispose() } catch {}
}
`;

export class ScreenOcrService extends EventEmitter {
  private worker: ChildProcessWithoutNullStreams | null = null;
  private workerReadyPromise: Promise<void> | null = null;
  private stdoutBuf = '';
  private pending = new Map<string, PendingWorkerCmd>();

  private installedLangs: OcrLanguageInfo[] = [];
  private autoTimer: NodeJS.Timeout | null = null;
  private autoRunning = false;
  private captureBusy = false;
  private translateSeq = 0;
  private lastPixelHash = '';
  private lastCleanedText = '';
  private lastTranslated = '';
  private lastError = '';
  private scanCount = 0;
  private activeGameId = '';
  private disposed = false;
  private translationCache = new Map<string, string>();
  private history: OcrHistoryEntry[] = [];

  constructor(
    private readonly store: ProfileStore,
    private readonly translationHub: TranslationHub
  ) {
    super();
  }

  public getConfig(): OcrConfig {
    const settings = this.store.getSettings();
    return {
      ...createDefaultOcrConfig(),
      ...(settings.ocr || {}),
    };
  }

  public saveConfig(patch: Partial<OcrConfig>): OcrConfig {
    const settings = this.store.getSettings();
    const next: OcrConfig = {
      ...createDefaultOcrConfig(),
      ...(settings.ocr || {}),
      ...patch,
    };
    this.store.saveSettings({ ...settings, ocr: next });

    // Reset diff hash if region or OCR language changed so the very next scan translates immediately
    if (patch.region !== undefined || patch.ocrLang !== undefined) {
      this.lastPixelHash = '';
      this.lastCleanedText = '';
    }

    if (patch.ocrLang !== undefined && this.installedLangs.length > 0) {
      const targetTag = resolveBestOcrLang(next.ocrLang, settings.sourceLang, this.installedLangs);
      if (targetTag) {
        this.sendWorkerCmd({ action: 'warmup', lang: targetTag }, 8000).catch(() => {});
      }
    }

    if (this.autoRunning && patch.intervalMs !== undefined) {
      this.restartAutoTimer();
    }
    this.emitStatus();
    return next;
  }

  public setActiveGameId(gameId: string): void {
    this.activeGameId = gameId || '';
  }

  public getHistory(): OcrHistoryEntry[] {
    return this.history.slice(0, 60);
  }

  public clearHistory(): void {
    this.history = [];
    this.translationCache.clear();
    this.lastPixelHash = '';
    this.lastCleanedText = '';
  }

  public getStatus(overlayVisible = false): OcrStatusInfo {
    const cfg = this.getConfig();
    const settings = this.store.getSettings();
    const activeOcrLang = resolveBestOcrLang(cfg.ocrLang, settings.sourceLang, this.installedLangs) || cfg.ocrLang;
    return {
      autoRunning: this.autoRunning,
      overlayVisible,
      clickThrough: cfg.clickThrough,
      region: cfg.region,
      activeOcrLang,
      lastOriginal: this.lastCleanedText,
      lastTranslated: this.lastTranslated,
      lastError: this.lastError,
      scanCount: this.scanCount,
    };
  }

  public async listLanguages(): Promise<OcrLanguageInfo[]> {
    const res = await this.sendWorkerCmd({ action: 'list_langs' }, 15000);
    const list: OcrLanguageInfo[] = Array.isArray(res?.languages)
      ? res.languages.map((l: any) => ({
          tag: String(l.tag || ''),
          displayName: String(l.displayName || l.tag || ''),
        }))
      : [];
    this.installedLangs = list;

    // Pre-warm the active OcrEngine in the background so the very first scan runs at ~10ms!
    const cfg = this.getConfig();
    const settings = this.store.getSettings();
    const best = resolveBestOcrLang(cfg.ocrLang, settings.sourceLang, list);
    if (best && !this.disposed) {
      this.sendWorkerCmd({ action: 'warmup', lang: best }, 8000).catch(() => {});
    }
    return list;
  }

  public startAutoScan(): boolean {
    const cfg = this.getConfig();
    if (!cfg.region || cfg.region.width < 12 || cfg.region.height < 12) {
      throw new Error('Vui lòng khoanh vùng dịch trên màn hình trước khi bật tự động quét.');
    }
    this.autoRunning = true;
    this.lastPixelHash = '';
    this.restartAutoTimer();
    this.emitStatus();
    // Kick off first scan immediately
    this.captureAndTranslateOnce(true).catch(() => {});
    return true;
  }

  public stopAutoScan(): boolean {
    this.autoRunning = false;
    if (this.autoTimer) {
      clearInterval(this.autoTimer);
      this.autoTimer = null;
    }
    this.emitStatus();
    return true;
  }

  /**
   * Decoupled ultra-low-latency capture & translate:
   * - `captureBusy` ONLY wraps the ~10ms WinRT OCR step so subsequent auto-scans are NEVER blocked
   *   by network translation latency during rapid dialogue clicking!
   * - `translateSeq` guarantees only the latest detected line renders on the subtitle overlay.
   */
  public async captureAndTranslateOnce(force = true): Promise<OcrHistoryEntry | null> {
    if (this.captureBusy) return null;
    const cfg = this.getConfig();
    if (!cfg.region || cfg.region.width < 12 || cfg.region.height < 12) {
      throw new Error('Chưa chọn vùng dịch OCR trên màn hình.');
    }

    this.captureBusy = true;
    let cleaned = '';
    let chosenLang = '';
    let ocrMs = 0;

    try {
      if (this.installedLangs.length === 0) {
        await this.listLanguages();
      }
      const settings = this.store.getSettings();
      chosenLang = resolveBestOcrLang(cfg.ocrLang, settings.sourceLang, this.installedLangs);
      if (!chosenLang) {
        throw new Error('Không tìm thấy gói Windows OCR nào trên máy. Hãy cài thêm ngôn ngữ trong Windows Settings.');
      }

      const scale = cfg.region.scaleFactor && cfg.region.scaleFactor > 0 ? cfg.region.scaleFactor : 1;
      const physX = cfg.region.physX ?? Math.round(cfg.region.x * scale);
      const physY = cfg.region.physY ?? Math.round(cfg.region.y * scale);
      const physW = Math.max(16, cfg.region.physWidth ?? Math.round(cfg.region.width * scale));
      const physH = Math.max(16, cfg.region.physHeight ?? Math.round(cfg.region.height * scale));

      const ocrRes = await this.sendWorkerCmd(
        {
          action: 'ocr_region',
          x: physX,
          y: physY,
          width: physW,
          height: physH,
          lang: chosenLang,
          prevHash: force ? '' : this.lastPixelHash,
        },
        12000
      );

      if (!ocrRes?.ok) {
        throw new Error(ocrRes?.error || 'Windows OCR failed.');
      }
      if (ocrRes.hash) {
        this.lastPixelHash = String(ocrRes.hash);
      }
      if (ocrRes.unchanged) {
        return null;
      }

      const rawLines: string[] = Array.isArray(ocrRes.lines)
        ? ocrRes.lines.map(String)
        : String(ocrRes.text || '').split(/\r?\n/);
      cleaned = cleanOcrText(rawLines, chosenLang);
      ocrMs = Number(ocrRes.elapsedMs || 0);

      if (!cleaned || !/[\p{L}\p{N}]/u.test(cleaned)) {
        return null;
      }

      if (!force && this.lastCleanedText && isSimilarOcrText(this.lastCleanedText, cleaned)) {
        return null;
      }

      // Immediately advance lastCleanedText BEFORE network translation so the next rapid timer tick
      // won't duplicate-translate this same text while HTTP is in flight!
      this.lastCleanedText = cleaned;
    } catch (err: any) {
      this.lastError = err?.message || 'Screen OCR error';
      this.emit('error', this.lastError);
      this.emitStatus();
      if (force) throw err;
      return null;
    } finally {
      // Release capture lock immediately (~10ms!) so rapid dialogue clicks are detected without waiting on network
      this.captureBusy = false;
    }

    const mySeq = ++this.translateSeq;
    try {
      const settings = this.store.getSettings();
      const targetLang = settings.targetLang || 'vi';
      const cacheKey = `${targetLang}::${cleaned}`;
      let translated = this.translationCache.get(cacheKey) || '';
      let translateMs = 0;

      if (!translated) {
        // Show instant raw-OCR badge feedback (~10ms!) while network translates
        this.emit('ocr-detected', { original: cleaned, ocrLang: chosenLang, ocrMs });

        const t0 = Date.now();
        const glossary = this.activeGameId ? this.store.getGlossary(this.activeGameId) : [];
        const ocrSettings = {
          ...settings,
          sourceLang: chosenLang.split('-')[0] || settings.sourceLang || 'auto',
        };
        const outputs = await this.translationHub.translateBatch(
          [{ key: cleaned, original: cleaned, masked: cleaned, componentType: 'ScreenOCR' }],
          ocrSettings,
          glossary
        );
        translateMs = Date.now() - t0;
        translated = outputs[0]?.translated?.trim() || cleaned;

        if (this.translationCache.size >= 1000) {
          const oldest = this.translationCache.keys().next().value;
          if (oldest) this.translationCache.delete(oldest);
        }
        this.translationCache.set(cacheKey, translated);
      }

      const entry: OcrHistoryEntry = {
        id: crypto.randomUUID(),
        original: cleaned,
        translated,
        ocrLang: chosenLang,
        targetLang,
        ocrMs,
        translateMs,
        timestamp: new Date().toISOString(),
      };

      // Always record in history/cache, but only update live overlay if this is still the latest request!
      this.history = [entry, ...this.history.filter((h) => h.original !== cleaned)].slice(0, 60);
      if (mySeq === this.translateSeq) {
        this.lastTranslated = translated;
        this.lastError = '';
        this.scanCount++;
        this.emit('result', entry);
        this.emitStatus();
      }
      return entry;
    } catch (err: any) {
      if (mySeq === this.translateSeq) {
        this.lastError = err?.message || 'Screen OCR translation error';
        this.emit('error', this.lastError);
        this.emitStatus();
      }
      if (force) throw err;
      return null;
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.stopAutoScan();
    if (this.worker && !this.worker.killed) {
      try {
        if (!this.worker.stdin.destroyed && this.worker.stdin.writable) {
          this.worker.stdin.end(JSON.stringify({ id: 'quit', action: 'quit' }) + '\n');
        }
      } catch {
        // ignore
      }
      try {
        this.worker.kill();
      } catch {
        // ignore
      }
    }
    this.worker = null;
    this.workerReadyPromise = null;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('OCR worker stopped.'));
    }
    this.pending.clear();
  }

  private restartAutoTimer(): void {
    if (this.autoTimer) clearInterval(this.autoTimer);
    const interval = Math.max(120, Math.min(5000, this.getConfig().intervalMs || 250));
    this.autoTimer = setInterval(() => {
      if (!this.autoRunning || this.captureBusy) return;
      this.captureAndTranslateOnce(false).catch(() => {});
    }, interval);
  }

  private emitStatus(): void {
    this.emit('status-changed');
  }

  private ensureWorker(): Promise<void> {
    if (this.worker && !this.worker.killed && this.workerReadyPromise) {
      return this.workerReadyPromise;
    }

    const encodedScript = Buffer.from(PS_OCR_WORKER_SCRIPT, 'utf16le').toString('base64');
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodedScript],
      {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      }
    );

    this.worker = child;
    this.stdoutBuf = '';
    child.stdin.on('error', () => {
      // ignore EPIPE if worker exits mid-write during shutdown
    });

    this.workerReadyPromise = new Promise<void>((resolve, reject) => {
      let resolved = false;
      const readyTimer = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          reject(new Error('Timeout starting Windows OCR worker.'));
        }
      }, 15000);

      child.stdout.on('data', (chunk) => {
        this.stdoutBuf += chunk.toString('utf-8');
        let nlIdx: number;
        while ((nlIdx = this.stdoutBuf.indexOf('\n')) >= 0) {
          const line = this.stdoutBuf.slice(0, nlIdx).trim();
          this.stdoutBuf = this.stdoutBuf.slice(nlIdx + 1);
          if (!line) continue;
          try {
            const msg = JSON.parse(line);
            if (msg.type === 'ready' && !resolved) {
              resolved = true;
              clearTimeout(readyTimer);
              resolve();
              continue;
            }
            const id = String(msg.id || '');
            const pending = this.pending.get(id);
            if (pending) {
              clearTimeout(pending.timer);
              this.pending.delete(id);
              pending.resolve(msg);
            }
          } catch {
            // ignore stray non-JSON output
          }
        }
      });

      child.once('exit', () => {
        if (!resolved) {
          resolved = true;
          clearTimeout(readyTimer);
          reject(new Error('Windows OCR worker exited unexpectedly.'));
        }
        if (this.worker === child) {
          this.worker = null;
          this.workerReadyPromise = null;
        }
        for (const p of this.pending.values()) {
          clearTimeout(p.timer);
          p.reject(new Error('Windows OCR worker terminated.'));
        }
        this.pending.clear();
      });

      child.once('error', (err) => {
        if (!resolved) {
          resolved = true;
          clearTimeout(readyTimer);
          reject(err);
        }
      });
    });

    return this.workerReadyPromise;
  }

  private async sendWorkerCmd(payload: Record<string, any>, timeoutMs = 12000): Promise<any> {
    if (this.disposed) {
      throw new Error('Windows OCR service disposed.');
    }
    await this.ensureWorker();
    if (this.disposed || !this.worker || this.worker.killed || this.worker.stdin.destroyed) {
      throw new Error('Windows OCR worker is not running.');
    }
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Windows OCR timeout (${payload.action})`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.worker!.stdin.write(JSON.stringify({ ...payload, id }) + '\n', 'utf-8');
      } catch (err: any) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }
}
