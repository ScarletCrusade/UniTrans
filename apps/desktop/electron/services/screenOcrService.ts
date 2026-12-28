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
 * Persistent PowerShell 5.1 + WinRT Windows.Media.Ocr worker script.
 * Keeps .NET/WinRT warm in memory (~15 MB RAM, 0 extra EXE bloat) so each DPI-aware region
 * capture + pixel change check + OCR takes ~60–140 ms completely offline.
 */
const PS_OCR_WORKER_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -AssemblyName System.Drawing

try {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class UniTransDpiHelper {
  [DllImport("user32.dll")]
  public static extern IntPtr SetProcessDpiAwarenessContext(IntPtr value);
  public static void EnablePerMonitorV2() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch {}
  }
}
"@
  [UniTransDpiHelper]::EnablePerMonitorV2()
} catch {}

$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Foundation, ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.DataWriter, Windows.Foundation, ContentType=WindowsRuntime]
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

function Compute-BitmapHash([System.Drawing.Bitmap]$bmp) {
  $w = $bmp.Width
  $h = $bmp.Height
  $cols = 12
  $rows = 6
  $sb = New-Object System.Text.StringBuilder(160)
  for ($ry = 0; $ry -lt $rows; $ry++) {
    $py = [Math]::Min($h - 1, [int](($ry + 0.5) * $h / $rows))
    for ($cx = 0; $cx -lt $cols; $cx++) {
      $px = [Math]::Min($w - 1, [int](($cx + 0.5) * $w / $cols))
      $c = $bmp.GetPixel($px, $py)
      $lum = ([int]$c.R * 3 + [int]$c.G * 6 + [int]$c.B) -shr 7
      $null = $sb.Append($lum.ToString('X'))
    }
  }
  return $sb.ToString()
}

function Emit-Json($obj) {
  $json = $obj | ConvertTo-Json -Compress -Depth 6
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}

Emit-Json @{ type = 'ready' }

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

    if ($action -eq 'ocr_region') {
      $sw = [System.Diagnostics.Stopwatch]::StartNew()
      $rx = [int]$cmd.x
      $ry = [int]$cmd.y
      $rw = [Math]::Max(8, [int]$cmd.width)
      $rh = [Math]::Max(8, [int]$cmd.height)
      $langTag = [string]$cmd.lang
      $prevHash = [string]$cmd.prevHash

      $bmp = New-Object System.Drawing.Bitmap($rw, $rh, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      try {
        $g.CopyFromScreen($rx, $ry, 0, 0, (New-Object System.Drawing.Size($rw, $rh)), [System.Drawing.CopyPixelOperation]::SourceCopy)
      } finally {
        $g.Dispose()
      }

      $hash = Compute-BitmapHash $bmp
      if (-not [string]::IsNullOrEmpty($prevHash) -and $hash -eq $prevHash) {
        $bmp.Dispose()
        $sw.Stop()
        Emit-Json @{ id = $reqId; ok = $true; unchanged = $true; hash = $hash; elapsedMs = [int]$sw.ElapsedMilliseconds }
        continue
      }

      # Upscale small regions 2x with HighQualityBicubic to dramatically improve Windows OCR accuracy on small game UI fonts
      $targetBmp = $bmp
      if ($rh -lt 240 -or $rw -lt 700) {
        $scale = 2
        $upW = [Math]::Min(3600, $rw * $scale)
        $upH = [Math]::Min(2000, $rh * $scale)
        $upBmp = New-Object System.Drawing.Bitmap($upW, $upH, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
        $ug = [System.Drawing.Graphics]::FromImage($upBmp)
        try {
          $ug.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
          $ug.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
          $ug.DrawImage($bmp, 0, 0, $upW, $upH)
        } finally {
          $ug.Dispose()
        }
        $bmp.Dispose()
        $targetBmp = $upBmp
      }

      $ms = New-Object System.IO.MemoryStream
      try {
        $targetBmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
      } finally {
        $targetBmp.Dispose()
      }
      $bytes = $ms.ToArray()
      $ms.Dispose()

      $ras = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
      try {
        $writer = New-Object Windows.Storage.Streams.DataWriter($ras)
        $writer.WriteBytes($bytes)
        $storeOp = $writer.StoreAsync()
        $null = Await-WinRT $storeOp ([uint32])
        $null = $writer.DetachStream()
        $writer.Dispose()
        $ras.Seek(0)

        $decoder = Await-WinRT ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $sbmp = Await-WinRT ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        try {
          $engine = Get-OcrEngine $langTag
          if ($null -eq $engine) {
            throw "No Windows OCR engine available for '$langTag'. Install a Windows language pack."
          }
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
            hash = $hash
            text = [string]$res.Text
            lines = $linesOut
            elapsedMs = [int]$sw.ElapsedMilliseconds
          }
        } finally {
          $sbmp.Dispose()
        }
      } finally {
        $ras.Dispose()
      }
      continue
    }

    if ($action -eq 'quit') { break }
    Emit-Json @{ id = $reqId; ok = $false; error = "Unknown action: $action" }
  } catch {
    Emit-Json @{ id = $reqId; ok = $false; error = $_.Exception.Message }
  }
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
  private scanInProgress = false;
  private lastPixelHash = '';
  private lastCleanedText = '';
  private lastTranslated = '';
  private lastError = '';
  private scanCount = 0;
  private activeGameId = '';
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

  public async captureAndTranslateOnce(force = true): Promise<OcrHistoryEntry | null> {
    if (this.scanInProgress) return null;
    const cfg = this.getConfig();
    if (!cfg.region || cfg.region.width < 12 || cfg.region.height < 12) {
      throw new Error('Chưa chọn vùng dịch OCR trên màn hình.');
    }

    this.scanInProgress = true;
    try {
      if (this.installedLangs.length === 0) {
        await this.listLanguages();
      }
      const settings = this.store.getSettings();
      const chosenLang = resolveBestOcrLang(cfg.ocrLang, settings.sourceLang, this.installedLangs);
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
      const cleaned = cleanOcrText(rawLines, chosenLang);
      const ocrMs = Number(ocrRes.elapsedMs || 0);

      if (!cleaned || !/[\p{L}\p{N}]/u.test(cleaned)) {
        return null;
      }

      if (!force && this.lastCleanedText && isSimilarOcrText(this.lastCleanedText, cleaned)) {
        return null;
      }

      const targetLang = settings.targetLang || 'vi';
      const cacheKey = `${targetLang}::${cleaned}`;
      let translated = this.translationCache.get(cacheKey) || '';
      let translateMs = 0;

      if (!translated) {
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

        if (this.translationCache.size >= 500) {
          const oldest = this.translationCache.keys().next().value;
          if (oldest) this.translationCache.delete(oldest);
        }
        this.translationCache.set(cacheKey, translated);
      }

      this.lastCleanedText = cleaned;
      this.lastTranslated = translated;
      this.lastError = '';
      this.scanCount++;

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

      this.history = [entry, ...this.history.filter((h) => h.original !== cleaned)].slice(0, 60);
      this.emit('result', entry);
      this.emitStatus();
      return entry;
    } catch (err: any) {
      this.lastError = err?.message || 'Screen OCR error';
      this.emit('error', this.lastError);
      this.emitStatus();
      if (force) throw err;
      return null;
    } finally {
      this.scanInProgress = false;
    }
  }

  public dispose(): void {
    this.stopAutoScan();
    if (this.worker && !this.worker.killed) {
      try {
        this.worker.stdin.write(JSON.stringify({ id: 'quit', action: 'quit' }) + '\n');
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
    const interval = Math.max(450, Math.min(5000, this.getConfig().intervalMs || 850));
    this.autoTimer = setInterval(() => {
      if (!this.autoRunning || this.scanInProgress) return;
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
    await this.ensureWorker();
    if (!this.worker || this.worker.killed) {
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
