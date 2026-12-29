import { BrowserWindow, screen } from 'electron';
import { OcrConfig, OcrHistoryEntry, OcrRegion } from '../../shared/types';

function escapeHtml(input: string): string {
  return String(input || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Manages the native Electron Transparent Subtitle Overlay window (always-on-top, click-through
 * lockable, WDA_EXCLUDEFROMCAPTURE via setContentProtection so OCR sees straight through it!)
 * and the interactive full-screen Region Selector window.
 */
export class OcrOverlayManager {
  private subtitleWin: BrowserWindow | null = null;
  private selectorWin: BrowserWindow | null = null;
  private selectorResolver: ((region: OcrRegion | null) => void) | null = null;
  private latestOriginal = '';
  private latestTranslated = '';
  private latestMeta = '';

  public isOverlayVisible(): boolean {
    return Boolean(this.subtitleWin && !this.subtitleWin.isDestroyed() && this.subtitleWin.isVisible());
  }

  public showSubtitleOverlay(
    cfg: OcrConfig,
    onBoundsChanged?: (bounds: { x: number; y: number; width: number; height: number }) => void
  ): void {
    if (this.subtitleWin && !this.subtitleWin.isDestroyed()) {
      this.applyOverlayStyle(cfg);
      this.subtitleWin.showInactive();
      return;
    }

    const primary = screen.getPrimaryDisplay();
    const wa = primary.workArea;
    const defaultW = Math.min(920, Math.round(wa.width * 0.62));
    const defaultH = 156;
    const saved = cfg.overlayBounds;

    const win = new BrowserWindow({
      x: saved?.x ?? Math.round(wa.x + (wa.width - defaultW) / 2),
      y: saved?.y ?? Math.round(wa.y + wa.height - defaultH - 42),
      width: saved?.width ?? defaultW,
      height: saved?.height ?? defaultH,
      minWidth: 280,
      minHeight: 74,
      transparent: true,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: true,
      hasShadow: false,
      focusable: false,
      backgroundColor: '#00000000',
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
      },
    });

    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setContentProtection(cfg.hideFromCapture !== false);
    if (cfg.clickThrough) {
      win.setIgnoreMouseEvents(true, { forward: true });
    }

    const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; user-select: none; }
  html, body {
    width: 100%; height: 100%; overflow: hidden;
    background: transparent;
    font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
  }
  #box {
    width: 100%; height: 100%;
    border-radius: 14px;
    border: 1px solid rgba(168, 85, 247, 0.45);
    background: rgba(10, 11, 18, 0.78);
    padding: 10px 16px 12px 16px;
    display: flex; flex-direction: column; justify-content: center;
    -webkit-app-region: drag;
    transition: border-color 0.2s ease, background 0.2s ease;
  }
  #box.locked {
    border-color: rgba(148, 163, 184, 0.18);
    -webkit-app-region: no-drag;
  }
  #bar {
    display: flex; justify-content: space-between; align-items: center;
    font-size: 10px; color: rgba(196, 181, 253, 0.75);
    margin-bottom: 4px; letter-spacing: 0.03em;
  }
  #orig {
    font-size: 13px; color: rgba(203, 213, 225, 0.78);
    margin-bottom: 5px; line-height: 1.35;
    white-space: pre-wrap; word-break: break-word;
    text-shadow: 0 1px 3px rgba(0,0,0,0.95);
  }
  #trans {
    font-size: 20px; font-weight: 600; color: #ffffff;
    line-height: 1.38;
    white-space: pre-wrap; word-break: break-word;
    text-shadow: 0 2px 6px rgba(0,0,0,0.98), 0 0 2px rgba(0,0,0,0.95);
  }
</style>
</head>
<body>
  <div id="box">
    <div id="bar">
      <span id="badge">UniTrans OCR • Drag to move • Alt+Shift+L Lock</span>
      <span id="meta"></span>
    </div>
    <div id="orig"></div>
    <div id="trans">Sẵn sàng dịch màn hình — bấm Alt+Shift+S để khoanh vùng chữ hoặc Alt+Shift+O để quét ngay.</div>
  </div>
</body>
</html>`;

    win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    win.webContents.once('did-finish-load', () => {
      this.applyOverlayStyle(cfg);
      if (this.latestTranslated || this.latestOriginal) {
        this.pushContentToWindow();
      }
    });

    const emitBounds = () => {
      if (!win.isDestroyed() && onBoundsChanged) {
        const b = win.getBounds();
        onBoundsChanged({ x: b.x, y: b.y, width: b.width, height: b.height });
      }
    };
    win.on('moved', emitBounds);
    win.on('resized', emitBounds);
    win.on('closed', () => {
      this.subtitleWin = null;
    });

    this.subtitleWin = win;
    win.showInactive();
  }

  public hideSubtitleOverlay(): void {
    if (this.subtitleWin && !this.subtitleWin.isDestroyed()) {
      this.subtitleWin.hide();
    }
  }

  public applyOverlayStyle(cfg: OcrConfig): void {
    if (!this.subtitleWin || this.subtitleWin.isDestroyed()) return;
    this.subtitleWin.setContentProtection(cfg.hideFromCapture !== false);
    this.subtitleWin.setIgnoreMouseEvents(Boolean(cfg.clickThrough), { forward: true });

    const opacity = Math.max(0.05, Math.min(0.96, cfg.bgOpacity ?? 0.78));
    const fontSize = Math.max(12, Math.min(40, cfg.fontSize || 20));
    const origSize = Math.max(11, Math.round(fontSize * 0.65));
    const showOrig = Boolean(cfg.showOriginal);
    const locked = Boolean(cfg.clickThrough);

    const js = `(() => {
      const box = document.getElementById('box');
      const orig = document.getElementById('orig');
      const trans = document.getElementById('trans');
      const badge = document.getElementById('badge');
      if (!box) return;
      box.style.background = 'rgba(10, 11, 18, ${opacity.toFixed(2)})';
      box.className = ${locked ? "'locked'" : "''"};
      if (trans) trans.style.fontSize = '${fontSize}px';
      if (orig) {
        orig.style.fontSize = '${origSize}px';
        orig.style.display = ${showOrig ? "'block'" : "'none'"};
      }
      if (badge) {
        badge.textContent = ${
          locked
            ? "'UniTrans OCR • LOCKED (Click-Through) • Alt+Shift+L'"
            : "'UniTrans OCR • DRAG TO MOVE • Alt+Shift+L Lock'"
        };
      }
    })();`;
    this.subtitleWin.webContents.executeJavaScript(js).catch(() => {});
  }

  public updateSubtitleContent(entry: OcrHistoryEntry): void {
    this.latestOriginal = entry.original;
    this.latestTranslated = entry.translated;
    this.latestMeta = `${entry.ocrLang} → ${entry.targetLang.toUpperCase()} (OCR ${entry.ocrMs}ms + ${entry.translateMs}ms)`;
    this.pushContentToWindow();
  }

  public setTranslatingPreview(original: string, ocrLang: string, ocrMs: number): void {
    this.latestOriginal = original;
    this.latestMeta = `${ocrLang} • OCR ${ocrMs}ms • ...`;
    if (!this.subtitleWin || this.subtitleWin.isDestroyed()) return;
    const origJson = JSON.stringify(this.latestOriginal);
    const metaJson = JSON.stringify(this.latestMeta);
    const js = `(() => {
      const o = document.getElementById('orig');
      const m = document.getElementById('meta');
      if (o) o.textContent = ${origJson};
      if (m) m.textContent = ${metaJson};
    })();`;
    this.subtitleWin.webContents.executeJavaScript(js).catch(() => {});
  }

  public setSubtitleMessage(message: string): void {
    this.latestOriginal = '';
    this.latestTranslated = message;
    this.latestMeta = '';
    this.pushContentToWindow();
  }

  private pushContentToWindow(): void {
    if (!this.subtitleWin || this.subtitleWin.isDestroyed()) return;
    const origJson = JSON.stringify(this.latestOriginal);
    const transJson = JSON.stringify(this.latestTranslated);
    const metaJson = JSON.stringify(this.latestMeta);
    const js = `(() => {
      const o = document.getElementById('orig');
      const t = document.getElementById('trans');
      const m = document.getElementById('meta');
      if (o) o.textContent = ${origJson};
      if (t) t.textContent = ${transJson};
      if (m) m.textContent = ${metaJson};
    })();`;
    this.subtitleWin.webContents.executeJavaScript(js).catch(() => {});
  }

  /**
   * Opens a full-screen translucent snipping selector on the display currently under the cursor.
   * Returns the selected DIP region + display scaleFactor (or null if user presses ESC).
   */
  public selectScreenRegion(): Promise<OcrRegion | null> {
    if (this.selectorWin && !this.selectorWin.isDestroyed()) {
      this.selectorWin.close();
      this.selectorWin = null;
    }

    const cursorPt = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursorPt);
    const bounds = display.bounds;
    const scaleFactor = display.scaleFactor || 1;

    return new Promise<OcrRegion | null>((resolve) => {
      this.selectorResolver = resolve;

      const win = new BrowserWindow({
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        transparent: true,
        frame: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        movable: false,
        resizable: false,
        fullscreenable: false,
        hasShadow: false,
        backgroundColor: '#00000000',
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
        },
      });

      win.setAlwaysOnTop(true, 'screen-saver');
      win.setContentProtection(true);

      const hint = escapeHtml(
        'Kéo thả chuột để khoanh vùng chữ cần dịch (hộp thoại / menu game) • Bấm ESC hoặc chuột phải để hủy'
      );

      const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; user-select: none; }
  html, body {
    width: 100vw; height: 100vh; overflow: hidden;
    background: rgba(8, 10, 18, 0.34);
    cursor: crosshair;
    font-family: "Segoe UI", system-ui, sans-serif;
  }
  #banner {
    position: fixed; top: 22px; left: 50%; transform: translateX(-50%);
    background: rgba(15, 23, 42, 0.92); color: #f8fafc;
    border: 1px solid rgba(168, 85, 247, 0.65);
    border-radius: 12px; padding: 10px 18px;
    font-size: 13px; font-weight: 600;
    box-shadow: 0 10px 30px rgba(0,0,0,0.45);
    pointer-events: none;
  }
  #rect {
    position: fixed; display: none;
    border: 2px solid #a855f7;
    background: rgba(168, 85, 247, 0.14);
    box-shadow: 0 0 0 1px rgba(56, 189, 248, 0.6), 0 0 18px rgba(168, 85, 247, 0.35);
    pointer-events: none;
  }
  #dim {
    position: fixed; display: none;
    background: rgba(15, 23, 42, 0.9); color: #e2e8f0;
    border: 1px solid rgba(168, 85, 247, 0.5);
    border-radius: 6px; padding: 3px 8px;
    font-size: 11px; font-family: Consolas, monospace;
    pointer-events: none;
  }
</style>
</head>
<body>
  <div id="banner">${hint}</div>
  <div id="rect"></div>
  <div id="dim"></div>
  <script>
    const rectEl = document.getElementById('rect');
    const dimEl = document.getElementById('dim');
    let sx = 0, sy = 0, dragging = false;

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.title = 'UNITRANS_OCR_CANCEL';
      }
    });
    window.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      document.title = 'UNITRANS_OCR_CANCEL';
    });
    window.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      sx = e.clientX; sy = e.clientY;
      rectEl.style.display = 'block';
      dimEl.style.display = 'block';
      rectEl.style.left = sx + 'px'; rectEl.style.top = sy + 'px';
      rectEl.style.width = '0px'; rectEl.style.height = '0px';
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const x = Math.min(sx, e.clientX);
      const y = Math.min(sy, e.clientY);
      const w = Math.abs(e.clientX - sx);
      const h = Math.abs(e.clientY - sy);
      rectEl.style.left = x + 'px'; rectEl.style.top = y + 'px';
      rectEl.style.width = w + 'px'; rectEl.style.height = h + 'px';
      dimEl.style.left = x + 'px'; dimEl.style.top = Math.max(8, y - 26) + 'px';
      dimEl.textContent = Math.round(w) + ' x ' + Math.round(h);
    });
    window.addEventListener('mouseup', (e) => {
      if (!dragging) return;
      dragging = false;
      const x = Math.min(sx, e.clientX);
      const y = Math.min(sy, e.clientY);
      const w = Math.abs(e.clientX - sx);
      const h = Math.abs(e.clientY - sy);
      if (w < 16 || h < 16) {
        document.title = 'UNITRANS_OCR_CANCEL';
      } else {
        document.title = 'UNITRANS_OCR_RECT:' + JSON.stringify({ x, y, width: w, height: h });
      }
    });
  </script>
</body>
</html>`;

      const finish = (region: OcrRegion | null) => {
        const resFn = this.selectorResolver;
        this.selectorResolver = null;
        if (!win.isDestroyed()) win.close();
        this.selectorWin = null;
        if (resFn) resFn(region);
      };

      win.on('page-title-updated', (_ev, title) => {
        if (title === 'UNITRANS_OCR_CANCEL') {
          finish(null);
        } else if (title.startsWith('UNITRANS_OCR_RECT:')) {
          try {
            const rel = JSON.parse(title.slice('UNITRANS_OCR_RECT:'.length));
            const dipRect = {
              x: Math.round(bounds.x + rel.x),
              y: Math.round(bounds.y + rel.y),
              width: Math.round(rel.width),
              height: Math.round(rel.height),
            };
            let physRect = {
              x: Math.round(dipRect.x * scaleFactor),
              y: Math.round(dipRect.y * scaleFactor),
              width: Math.round(dipRect.width * scaleFactor),
              height: Math.round(dipRect.height * scaleFactor),
            };
            try {
              physRect = screen.dipToScreenRect(win, dipRect);
            } catch {
              // fallback to scaleFactor multiplication
            }
            finish({
              ...dipRect,
              scaleFactor,
              physX: physRect.x,
              physY: physRect.y,
              physWidth: physRect.width,
              physHeight: physRect.height,
            });
          } catch {
            finish(null);
          }
        }
      });

      win.on('closed', () => {
        if (this.selectorResolver) {
          const resFn = this.selectorResolver;
          this.selectorResolver = null;
          resFn(null);
        }
        this.selectorWin = null;
      });

      this.selectorWin = win;
      win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      win.show();
      win.focus();
    });
  }

  public dispose(): void {
    if (this.selectorWin && !this.selectorWin.isDestroyed()) {
      this.selectorWin.close();
    }
    this.selectorWin = null;
    if (this.subtitleWin && !this.subtitleWin.isDestroyed()) {
      this.subtitleWin.close();
    }
    this.subtitleWin = null;
  }
}
