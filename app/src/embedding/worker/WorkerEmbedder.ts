import { loadEmbeddingConfig, totalModelBytes } from '../config';
import { EmbeddingError, type EmbeddingErrorCode } from '../math';
import type { EmbedderProgress, EmbedderState, EmbedderStats } from '../browser/BrowserEmbedder';
import type { DocumentInput, EmbeddingResult } from '../index';
import type { WorkerRequest, WorkerResponse } from './protocol';

/** 브라우저 Worker와 테스트용 가짜가 모두 만족하는 최소 형태 */
export interface WorkerLike {
  postMessage(message: WorkerRequest): void;
  terminate(): void;
  onmessage: ((e: { data: WorkerResponse }) => void) | null;
  onerror: ((e: unknown) => void) | null;
  onmessageerror?: ((e: unknown) => void) | null;
}

type RequestWithoutId = { [K in WorkerRequest['type']]: Omit<Extract<WorkerRequest, { type: K }>, 'id'> }[WorkerRequest['type']];

const idleState = (total: number): EmbedderState => ({
  status: 'idle',
  progress: { loadedBytes: 0, totalBytes: total, currentFile: null, usedCache: false } satisfies EmbedderProgress,
  error: null,
  errorCode: null,
  cacheAvailable: null,
  embedding: 0,
  lastEmbedError: null,
});

/**
 * 메인 스레드 쪽 클라이언트. BrowserEmbedder와 같은 공개 인터페이스를 제공하지만 모델 다운로드·ONNX 추론은 Worker에서 실행한다.
 * - Worker는 처음 필요할 때 만든다(지연 로딩). 생성만으로는 아무것도 받지 않는다.
 * - init()은 멱등이다. 진행 중이면 같은 Promise를 돌려주므로 동시 호출·StrictMode에서도 초기화는 1번이다.
 * - 요청마다 id를 부여해 동시 요청의 응답을 구분한다.
 * - Worker가 죽거나 오류를 내면 대기 중인 요청을 WORKER_FAILED로 실패시키고 Worker를 폐기한다. 다음 init()/retry()가 새 Worker를 만든다.
 */
export class WorkerEmbedder {
  private worker: WorkerLike | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private initPromise: Promise<void> | null = null;
  private state: EmbedderState;
  private readonly listeners = new Set<() => void>();
  /** 생성한 Worker 수 (검증용) */
  workersCreated = 0;

  constructor(private readonly createWorker: () => WorkerLike, totalBytes: number = totalModelBytes(loadEmbeddingConfig())) {
    this.state = idleState(totalBytes);
  }

  getState = (): EmbedderState => this.state;
  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  private setState(next: EmbedderState): void {
    this.state = next;
    this.listeners.forEach((l) => l());
  }

  private ensureWorker(): WorkerLike {
    if (this.worker) return this.worker;
    const w = this.createWorker();
    this.workersCreated += 1;
    w.onmessage = (e) => this.onMessage(w, e.data);
    w.onerror = (e) => this.fail(w, e instanceof Error ? e.message : 'Worker 실행 중 오류가 발생했습니다.');
    w.onmessageerror = () => this.fail(w, 'Worker 메시지를 해석하지 못했습니다.');
    this.worker = w;
    return w;
  }

  private onMessage(from: WorkerLike, msg: WorkerResponse): void {
    if (from !== this.worker) return; // 폐기된 Worker의 늦은 응답은 무시
    if (msg.kind === 'state') {
      this.setState(msg.state);
      return;
    }
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.value);
    else p.reject(new EmbeddingError(msg.error.code as EmbeddingErrorCode, msg.error.message));
  }

  private fail(w: WorkerLike, message: string): void {
    if (w !== this.worker) return;
    const err = new EmbeddingError('WORKER_FAILED', message);
    this.worker = null;
    this.initPromise = null;
    w.terminate();
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    this.setState({ ...this.state, status: 'error', error: err.message, errorCode: err.code, embedding: 0 });
  }

  private request<T>(req: RequestWithoutId): Promise<T> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      worker.postMessage({ ...req, id } as WorkerRequest);
    });
  }

  init(): Promise<void> {
    if (this.state.status === 'ready' && this.worker) return Promise.resolve();
    if (this.initPromise) return this.initPromise;
    const p = this.request<null>({ type: 'init' }).then(
      () => undefined,
      (e: unknown) => {
        this.initPromise = null;
        throw e;
      },
    );
    this.initPromise = p;
    return p;
  }

  retry(): Promise<void> {
    return this.init();
  }

  async embedQuery(text: string): Promise<number[]> {
    this.assertNotEmpty(text);
    await this.init();
    return this.request<number[]>({ type: 'embedQuery', text });
  }

  async embedDocument(doc: DocumentInput): Promise<EmbeddingResult> {
    this.assertNotEmpty(doc.text);
    await this.init();
    return this.request<EmbeddingResult>({ type: 'embedDocument', doc });
  }

  /** Worker 안 BrowserEmbedder의 통계(initAttempts, sessionCreations, cacheHits, fetches). Worker가 없으면 null. */
  async stats(): Promise<EmbedderStats | null> {
    if (!this.worker) return null;
    return this.request<EmbedderStats>({ type: 'stats' });
  }

  private assertNotEmpty(text: string): void {
    if (typeof text !== 'string' || text.trim().length === 0) throw new EmbeddingError('EMPTY_INPUT', '질문을 입력하세요.');
  }

  /** ONNX 세션을 해제하고 Worker를 종료한다(캐시는 유지). */
  async dispose(): Promise<void> {
    const w = this.worker;
    if (w) {
      try {
        await this.request<null>({ type: 'dispose' });
      } catch {
        /* 이미 실패한 Worker는 그대로 종료 */
      }
      w.terminate();
    }
    this.worker = null;
    this.initPromise = null;
    this.pending.clear();
    this.setState(idleState(this.state.progress.totalBytes));
  }
}
