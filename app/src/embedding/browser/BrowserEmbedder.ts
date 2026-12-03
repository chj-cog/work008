import { sha256HexBytes } from '../../data/hash';
import { loadEmbeddingConfig, modelFiles, totalModelBytes, type EmbeddingConfig, type ModelFile } from '../config';
import { EmbeddingEngine, type ModelRunner } from '../engine';
import { EmbeddingError } from '../math';
import type { TokenizerLike } from '../tokenize';
import type { DocumentInput, EmbeddingResult } from '../index';

export interface BrowserRuntime {
  createTokenizer(tokenizerJson: unknown, tokenizerConfig: unknown): TokenizerLike;
  createRunner(args: { config: EmbeddingConfig; model: Uint8Array; data: Uint8Array }): Promise<ModelRunner & { dispose(): Promise<void> }>;
}

export type EmbedderStatus = 'idle' | 'downloading' | 'loading' | 'ready' | 'error';

export interface EmbedderProgress {
  loadedBytes: number;
  totalBytes: number;
  currentFile: string | null;
  /** 지금까지 받은 파일 중 브라우저 캐시에서 읽은 것이 있는지 */
  usedCache: boolean;
}

/** useSyncExternalStore용 불변 스냅샷. 변경될 때마다 새 객체로 교체된다. */
export interface EmbedderState {
  status: EmbedderStatus;
  progress: EmbedderProgress;
  error: string | null;
  errorCode: string | null;
  /** Cache API 사용 가능 여부(아직 시도 전이면 null). false여도 임베딩은 정상 동작한다. */
  cacheAvailable: boolean | null;
  /** 진행 중인 임베딩 요청 수 */
  embedding: number;
  lastEmbedError: string | null;
}

export interface EmbedderStats {
  initAttempts: number;
  sessionCreations: number;
  cacheHits: number;
  /** 파일별 네트워크 요청 횟수 */
  fetches: Record<string, number>;
  integrityChecked: boolean;
}

export interface BrowserEmbedderDeps {
  config?: EmbeddingConfig;
  fetchFn?: typeof fetch;
  /** null이면 캐시를 쓰지 않는다. 미지정이면 globalThis.caches. */
  cacheStorage?: CacheStorage | null;
  loadRuntime?: () => Promise<BrowserRuntime>;
  /** 기본 true. sha256 검증(secure context에서만 가능). */
  verifyHash?: boolean;
}

const initialState = (total: number): EmbedderState => ({
  status: 'idle',
  progress: { loadedBytes: 0, totalBytes: total, currentFile: null, usedCache: false },
  error: null,
  errorCode: null,
  cacheAvailable: null,
  embedding: 0,
  lastEmbedError: null,
});

/**
 * 브라우저 질문 임베딩. 모델은 init()/embed 호출 시점에 지연 로딩하며 앱 시작만으로는 받지 않는다.
 * - init()은 멱등이다: 진행 중이면 같은 Promise를, 완료되면 즉시 반환한다 (React StrictMode의 이중 effect에도 안전).
 * - 실패하면 상태가 error가 되고 init()/retry()로 다시 시도할 수 있다.
 * - 다운로드 파일은 Cache API에 보관하고, 캐시를 쓸 수 없어도 정상 동작한다.
 */
export class BrowserEmbedder {
  readonly stats: EmbedderStats = { initAttempts: 0, sessionCreations: 0, cacheHits: 0, fetches: {}, integrityChecked: false };

  private readonly config: EmbeddingConfig;
  private readonly fetchFn: typeof fetch;
  private readonly cacheStorage: CacheStorage | null;
  private readonly loadRuntime: () => Promise<BrowserRuntime>;
  private readonly verifyHash: boolean;

  private state: EmbedderState;
  private readonly listeners = new Set<() => void>();
  private initPromise: Promise<void> | null = null;
  private engine: EmbeddingEngine | null = null;
  private runner: (ModelRunner & { dispose(): Promise<void> }) | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: BrowserEmbedderDeps = {}) {
    this.config = deps.config ?? loadEmbeddingConfig();
    this.fetchFn = deps.fetchFn ?? ((...args) => fetch(...args));
    this.cacheStorage = deps.cacheStorage === undefined ? (globalThis.caches ?? null) : deps.cacheStorage;
    this.loadRuntime = deps.loadRuntime ?? (async () => (await import('./runtime')).browserRuntime);
    this.verifyHash = deps.verifyHash ?? true;
    this.state = initialState(totalModelBytes(this.config));
  }

  // --- 상태 구독 (useSyncExternalStore) ---
  getState = (): EmbedderState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private setState(patch: Partial<EmbedderState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }
  private setProgress(patch: Partial<EmbedderProgress>): void {
    this.setState({ progress: { ...this.state.progress, ...patch } });
  }

  // --- 초기화 ---
  init(): Promise<void> {
    if (this.state.status === 'ready') return Promise.resolve();
    if (this.initPromise) return this.initPromise;
    const p = this.doInit().catch((e: unknown) => {
      this.initPromise = null;
      const err = e instanceof EmbeddingError ? e : new EmbeddingError('LOAD_FAILED', e instanceof Error ? e.message : String(e), { cause: e });
      this.setState({ status: 'error', error: err.message, errorCode: err.code });
      throw err;
    });
    this.initPromise = p;
    return p;
  }

  /** 실패 후 다시 시도한다. 이미 준비되었거나 진행 중이면 현재 Promise를 그대로 반환한다. */
  retry(): Promise<void> {
    return this.init();
  }

  private async doInit(): Promise<void> {
    this.stats.initAttempts += 1;
    this.setState({
      status: 'downloading',
      error: null,
      errorCode: null,
      progress: { loadedBytes: 0, totalBytes: totalModelBytes(this.config), currentFile: null, usedCache: false },
    });

    const cache = await this.openCache();
    const bytes: Partial<Record<ModelFile['key'], Uint8Array>> = {};
    let base = 0;
    for (const file of modelFiles(this.config)) {
      bytes[file.key] = await this.getFile(file, cache, base);
      base += file.bytes;
      this.setProgress({ loadedBytes: base, currentFile: null });
    }

    this.setState({ status: 'loading' });
    try {
      const runtime = await this.loadRuntime();
      const dec = new TextDecoder();
      const tokenizer = runtime.createTokenizer(
        JSON.parse(dec.decode(bytes.tokenizer)),
        JSON.parse(dec.decode(bytes.tokenizerConfig)),
      );
      const runner = await runtime.createRunner({ config: this.config, model: bytes.onnx as Uint8Array, data: bytes.onnxData as Uint8Array });
      this.stats.sessionCreations += 1;
      this.runner = runner;
      this.engine = new EmbeddingEngine({ config: this.config, tokenizer, runner });
    } catch (e) {
      throw new EmbeddingError('LOAD_FAILED', `모델을 불러오지 못했습니다: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    }
    // 바이트 참조를 놓아 메모리를 회수할 수 있게 한다(ORT가 내부 복사본을 가짐).
    for (const k of Object.keys(bytes) as ModelFile['key'][]) delete bytes[k];
    this.setState({ status: 'ready' });
  }

  private async openCache(): Promise<Cache | null> {
    if (!this.cacheStorage) {
      this.setState({ cacheAvailable: false });
      return null;
    }
    try {
      const cache = await this.cacheStorage.open(`manual-ai-embedding-${this.config.model.revision.slice(0, 12)}`);
      this.setState({ cacheAvailable: true });
      return cache;
    } catch {
      this.setState({ cacheAvailable: false });
      return null;
    }
  }

  private async verify(buf: Uint8Array, file: ModelFile): Promise<boolean> {
    if (buf.length !== file.bytes) return false;
    if (!this.verifyHash || !globalThis.crypto?.subtle) return true;
    this.stats.integrityChecked = true;
    return (await sha256HexBytes(buf)) === file.sha256;
  }

  private async getFile(file: ModelFile, cache: Cache | null, base: number): Promise<Uint8Array> {
    this.setProgress({ currentFile: file.path });

    if (cache) {
      try {
        const hit = await cache.match(file.url);
        if (hit) {
          const buf = new Uint8Array(await hit.arrayBuffer());
          if (await this.verify(buf, file)) {
            this.stats.cacheHits += 1;
            this.setProgress({ loadedBytes: base + file.bytes, usedCache: true });
            return buf;
          }
          await cache.delete(file.url); // 손상된 캐시는 버리고 다시 받는다.
        }
      } catch {
        /* 캐시 읽기 실패 → 네트워크로 진행 */
      }
    }

    this.stats.fetches[file.key] = (this.stats.fetches[file.key] ?? 0) + 1;
    let buf: Uint8Array;
    try {
      buf = await this.download(file, base);
    } catch (e) {
      if (e instanceof EmbeddingError) throw e;
      throw new EmbeddingError('DOWNLOAD_FAILED', `${file.path} 다운로드에 실패했습니다: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    }
    if (!(await this.verify(buf, file))) {
      throw new EmbeddingError('INTEGRITY_FAILED', `${file.path}의 크기 또는 sha256이 설정과 일치하지 않습니다.`);
    }
    if (cache) {
      try {
        await cache.put(file.url, new Response(buf as BufferSource, { headers: { 'Content-Type': 'application/octet-stream' } }));
      } catch {
        this.setState({ cacheAvailable: false }); // 용량 부족 등. 임베딩은 계속 가능.
      }
    }
    return buf;
  }

  private async download(file: ModelFile, base: number): Promise<Uint8Array> {
    const res = await this.fetchFn(file.url);
    if (!res.ok) throw new EmbeddingError('DOWNLOAD_FAILED', `${file.path}: HTTP ${res.status}`);
    const out = new Uint8Array(file.bytes);
    let offset = 0;
    let lastReport = 0;
    if (!res.body) {
      const all = new Uint8Array(await res.arrayBuffer());
      if (all.length !== file.bytes) throw new EmbeddingError('INTEGRITY_FAILED', `${file.path}: 크기 ${all.length} ≠ ${file.bytes}`);
      this.setProgress({ loadedBytes: base + all.length });
      return all;
    }
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > file.bytes) throw new EmbeddingError('INTEGRITY_FAILED', `${file.path}: 설정보다 큰 응답`);
      out.set(value, offset);
      offset += value.length;
      const now = Date.now();
      if (now - lastReport > 200) {
        lastReport = now;
        this.setProgress({ loadedBytes: base + offset });
      }
    }
    if (offset !== file.bytes) throw new EmbeddingError('INTEGRITY_FAILED', `${file.path}: 크기 ${offset} ≠ ${file.bytes}`);
    this.setProgress({ loadedBytes: base + offset });
    return out;
  }

  // --- 임베딩 ---
  /** 질문 임베딩. 빈 질문은 모델을 로드하지 않고 EMPTY_INPUT 오류를 던진다. */
  async embedQuery(text: string): Promise<number[]> {
    this.assertNotEmpty(text);
    return this.withEngine((e) => e.embedQuery(text));
  }

  /** 문서 임베딩(검증 도구용). */
  async embedDocument(doc: DocumentInput): Promise<EmbeddingResult> {
    this.assertNotEmpty(doc.text);
    return this.withEngine((e) => e.embedDocument(doc));
  }

  private assertNotEmpty(text: string): void {
    if (typeof text !== 'string' || text.trim().length === 0) {
      throw new EmbeddingError('EMPTY_INPUT', '질문을 입력하세요.');
    }
  }

  private async withEngine<T>(fn: (e: EmbeddingEngine) => Promise<T>): Promise<T> {
    await this.init();
    const engine = this.engine;
    if (!engine) throw new EmbeddingError('LOAD_FAILED', '임베딩 엔진이 초기화되지 않았습니다.');
    this.setState({ embedding: this.state.embedding + 1, lastEmbedError: null });
    // ONNX 세션 하나를 쓰므로 요청을 직렬화한다.
    const run = this.queue.then(() => fn(engine));
    this.queue = run.catch(() => undefined);
    try {
      return await run;
    } catch (e) {
      this.setState({ lastEmbedError: e instanceof Error ? e.message : String(e) });
      throw e;
    } finally {
      this.setState({ embedding: this.state.embedding - 1 });
    }
  }

  /** ONNX 세션을 해제하고 idle로 되돌린다(캐시는 유지). */
  async dispose(): Promise<void> {
    const runner = this.runner;
    this.runner = null;
    this.engine = null;
    this.initPromise = null;
    this.setState({ status: 'idle' });
    await runner?.dispose();
  }
}
