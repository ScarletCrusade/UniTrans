import net from 'net';
import crypto from 'crypto';
import { EventEmitter } from 'events';
import { ConnectedGameStatus, TranslationEntry } from '../../shared/types';
import { ProfileStore } from './profileStore';
import { TranslationHub } from './translationHub';

interface PendingRpc {
  resolve: (value: any) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface ActiveSession {
  gameId: string;
  socket: net.Socket;
  status: ConnectedGameStatus;
  buffer: string;
}

/**
 * Localhost TCP NDJSON Bridge Server (127.0.0.1) linking running Unity Mono / IL2CPP games
 * to UniTrans Desktop Studio with sub-millisecond bidirectional RPC and real-time translation dispatch.
 */
export class BridgeServer extends EventEmitter {
  private server: net.Server | null = null;
  private sessions = new Map<string, ActiveSession>();
  private pendingRpcs = new Map<string, PendingRpc>();
  private memoryCache = new Map<string, Record<string, TranslationEntry>>();
  private flushTimers = new Map<string, NodeJS.Timeout>();
  private inFlightKeys = new Map<string, Set<string>>();
  private port = 39555;

  constructor(
    private readonly store: ProfileStore,
    private readonly translationHub: TranslationHub
  ) {
    super();
  }

  public start(port: number): Promise<number> {
    this.port = port || 39555;
    return new Promise((resolve, reject) => {
      if (this.server) {
        resolve(this.port);
        return;
      }

      const srv = net.createServer((socket) => this.handleConnection(socket));
      srv.on('error', (err) => {
        this.emit('log', `[Bridge] Server error: ${err.message}`);
        reject(err);
      });

      srv.listen(this.port, '127.0.0.1', () => {
        this.server = srv;
        this.emit('log', `[Bridge] Listening on 127.0.0.1:${this.port}`);
        resolve(this.port);
      });
    });
  }

  public stop(): void {
    this.flushAllPendingWrites();
    for (const s of this.sessions.values()) {
      try {
        s.socket.destroy();
      } catch {
        // ignore
      }
    }
    this.sessions.clear();
    if (this.server) {
      this.server.close();
      this.server = null;
    }
  }

  public invalidateTranslationCache(gameId: string): void {
    this.memoryCache.delete(gameId);
  }

  public syncManualTranslationEntry(gameId: string, entry: TranslationEntry): void {
    const db = this.getCachedDb(gameId);
    db[entry.original] = entry;
  }

  private getCachedDb(gameId: string): Record<string, TranslationEntry> {
    let db = this.memoryCache.get(gameId);
    if (!db) {
      db = this.store.getTranslations(gameId);
      this.memoryCache.set(gameId, db);
    }
    return db;
  }

  private scheduleDiskFlush(gameId: string): void {
    if (this.flushTimers.has(gameId)) return;
    const timer = setTimeout(() => {
      this.flushTimers.delete(gameId);
      const db = this.memoryCache.get(gameId);
      if (db) {
        try {
          this.store.saveTranslations(gameId, db);
        } catch {
          // ignore best-effort background write error
        }
      }
    }, 1000);
    this.flushTimers.set(gameId, timer);
  }

  private flushAllPendingWrites(): void {
    for (const [gameId, timer] of this.flushTimers.entries()) {
      clearTimeout(timer);
      const db = this.memoryCache.get(gameId);
      if (db) {
        try {
          this.store.saveTranslations(gameId, db);
        } catch {
          // ignore
        }
      }
    }
    this.flushTimers.clear();
  }

  public getConnectedGames(): ConnectedGameStatus[] {
    return Array.from(this.sessions.values()).map((s) => ({ ...s.status }));
  }

  public getSession(gameId: string): ConnectedGameStatus | null {
    const s = this.sessions.get(gameId);
    return s ? { ...s.status } : null;
  }

  public sendOneWay(gameId: string, payload: Record<string, any>): boolean {
    const session = this.sessions.get(gameId);
    if (!session || session.socket.destroyed) return false;
    try {
      session.socket.write(JSON.stringify(payload) + '\n', 'utf-8');
      return true;
    } catch {
      return false;
    }
  }

  public sendRpc<T = any>(
    gameId: string,
    payload: Record<string, any>,
    timeoutMs = 15000
  ): Promise<T> {
    const session = this.sessions.get(gameId);
    if (!session || session.socket.destroyed) {
      return Promise.reject(new Error('Game chưa kết nối. Hãy khởi chạy game từ UniTrans Studio trước.'));
    }

    const requestId = crypto.randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(requestId);
        reject(new Error(`Timeout waiting for game response (${payload.type})`));
      }, timeoutMs);

      this.pendingRpcs.set(requestId, { resolve, reject, timer });
      try {
        session.socket.write(JSON.stringify({ ...payload, requestId }) + '\n', 'utf-8');
      } catch (err: any) {
        clearTimeout(timer);
        this.pendingRpcs.delete(requestId);
        reject(err);
      }
    });
  }

  private handleConnection(socket: net.Socket): void {
    socket.setNoDelay(true);
    let boundGameId = '';
    let buffer = '';

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf-8');
      let nlIdx: number;
      while ((nlIdx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nlIdx).trim();
        buffer = buffer.slice(nlIdx + 1);
        if (!line) continue;

        try {
          const msg = JSON.parse(line);
          if (msg.type === 'hello') {
            boundGameId = msg.gameId || 'default';
            const status: ConnectedGameStatus = {
              gameId: boundGameId,
              connected: true,
              productName: msg.productName || '',
              companyName: msg.companyName || '',
              unityVersion: msg.unityVersion || '',
              backend: msg.backend || 'mono',
              arch: msg.arch || 'x64',
              persistentDataPath: msg.persistentDataPath || '',
              scene: msg.scene || '',
              cachedCount: 0,
              hookedCount: 0,
              translatedCount: 0,
              frozenCount: 0,
              translationEnabled: true,
            };
            this.sessions.set(boundGameId, { gameId: boundGameId, socket, status, buffer: '' });
            this.emit('game-connected', status);

            // Sync saved translations & persistentDataPath to game profile automatically
            this.syncGameOnConnect(boundGameId, status);
          } else {
            this.handleMessage(boundGameId || msg.gameId || 'default', msg);
          }
        } catch (err: any) {
          this.emit('log', `[Bridge] Bad JSON packet: ${err.message}`);
        }
      }
    });

    socket.on('close', () => {
      if (boundGameId && this.sessions.get(boundGameId)?.socket === socket) {
        this.sessions.delete(boundGameId);
        this.emit('game-disconnected', boundGameId);
      }
    });

    socket.on('error', () => {
      // handled in close
    });
  }

  private syncGameOnConnect(gameId: string, status: ConnectedGameStatus): void {
    // Update stored profile metadata if known
    const games = this.store.getGames();
    const match = games.find((g) => g.id === gameId);
    if (match) {
      if (status.persistentDataPath && match.persistentDataPath !== status.persistentDataPath) {
        match.persistentDataPath = status.persistentDataPath;
      }
      if (status.companyName) match.companyName = status.companyName;
      if (status.productName) match.productName = status.productName;
      this.store.saveGames(games);
    }

    // Push saved translation dictionary to the live game immediately
    const savedMap = this.store.getTranslations(gameId);
    const flat: Record<string, string> = {};
    for (const [orig, entry] of Object.entries(savedMap)) {
      if (entry.translated) flat[orig] = entry.translated;
    }
    if (Object.keys(flat).length > 0) {
      this.sendOneWay(gameId, { type: 'reload_translations', entries: flat });
    }
  }

  private handleMessage(gameId: string, msg: Record<string, any>): void {
    switch (msg.type) {
      case 'response': {
        const reqId = msg.requestId;
        const pending = this.pendingRpcs.get(reqId);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingRpcs.delete(reqId);
          if (msg.ok) pending.resolve(msg.data);
          else pending.reject(new Error(msg.error || 'Game command failed.'));
        }
        break;
      }

      case 'stats_heartbeat': {
        const session = this.sessions.get(gameId);
        if (session) {
          session.status = {
            ...session.status,
            scene: msg.scene ?? session.status.scene,
            cachedCount: msg.cachedCount ?? session.status.cachedCount,
            hookedCount: msg.hookedCount ?? session.status.hookedCount,
            translatedCount: msg.translatedCount ?? session.status.translatedCount,
            frozenCount: msg.frozenCount ?? session.status.frozenCount,
            translationEnabled: msg.translationEnabled ?? session.status.translationEnabled,
          };
          this.emit('heartbeat', { ...session.status });
        }
        break;
      }

      case 'text_captured': {
        this.emit('text-captured', {
          gameId,
          original: msg.original || '',
          translated: msg.translated || '',
          componentType: msg.componentType || 'Text',
          sceneName: msg.sceneName || '',
        });
        break;
      }

      case 'translate_batch': {
        this.processTranslateBatch(gameId, msg.items || []).catch((err) => {
          this.emit('log', `[Translate] Batch error: ${err.message}`);
        });
        break;
      }
    }
  }

  private async processTranslateBatch(gameId: string, rawItems: any[]): Promise<void> {
    if (!Array.isArray(rawItems) || rawItems.length === 0) return;

    const settings = this.store.getSettings();
    const glossary = this.store.getGlossary(gameId);
    const saved = this.getCachedDb(gameId);

    let activeSet = this.inFlightKeys.get(gameId);
    if (!activeSet) {
      activeSet = new Set<string>();
      this.inFlightKeys.set(gameId, activeSet);
    }

    const immediateResults: Array<{ key: string; translated: string; isFullText: boolean }> = [];
    const toTranslate: Array<{ key: string; original: string; masked: string; componentType: string; sceneName: string }> = [];

    for (const item of rawItems) {
      const key = String(item.key || item.original || '');
      if (!key) continue;
      if (saved[key]?.translated) {
        immediateResults.push({ key, translated: saved[key].translated, isFullText: true });
      } else if (!activeSet.has(key)) {
        activeSet.add(key);
        toTranslate.push({
          key,
          original: String(item.original || key),
          masked: String(item.masked || key),
          componentType: String(item.componentType || 'Text'),
          sceneName: String(item.sceneName || ''),
        });
      }
    }

    if (immediateResults.length > 0) {
      this.sendOneWay(gameId, { type: 'translation_result', items: immediateResults });
    }

    if (toTranslate.length === 0) return;

    // Split by user-configured batch size (up to 50) and run up to 3 chunks concurrently,
    // streaming every completed chunk immediately back to the Unity game!
    const chunkSize = Math.max(1, Math.min(50, settings.batchSize || 20));
    const chunks: Array<typeof toTranslate> = [];
    for (let i = 0; i < toTranslate.length; i += chunkSize) {
      chunks.push(toTranslate.slice(i, i + chunkSize));
    }

    const processChunk = async (chunk: typeof toTranslate) => {
      try {
        const outputs = await this.translationHub.translateBatch(chunk, settings, glossary);
        const now = new Date().toISOString();
        const outbound: Array<{ key: string; translated: string; isFullText: boolean }> = [];
        const currentDb = this.getCachedDb(gameId);

        for (let j = 0; j < outputs.length; j++) {
          const out = outputs[j];
          const src = chunk[j];
          if (!out.translated) continue;

          outbound.push({ key: out.key, translated: out.translated, isFullText: false });
          currentDb[src.original] = {
            original: src.original,
            translated: out.translated,
            componentType: src.componentType,
            sceneName: src.sceneName,
            manual: false,
            updatedAt: now,
          };

          this.emit('text-captured', {
            gameId,
            original: src.original,
            translated: out.translated,
            componentType: src.componentType,
            sceneName: src.sceneName,
          });
        }

        if (outbound.length > 0) {
          this.sendOneWay(gameId, { type: 'translation_result', items: outbound });
          this.scheduleDiskFlush(gameId);
        }
      } finally {
        for (const item of chunk) activeSet!.delete(item.key);
      }
    };

    const chunkConcurrency = 3;
    for (let i = 0; i < chunks.length; i += chunkConcurrency) {
      await Promise.all(chunks.slice(i, i + chunkConcurrency).map(processChunk));
    }
  }
}
