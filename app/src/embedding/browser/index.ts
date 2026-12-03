import { useSyncExternalStore } from 'react';
import { BrowserEmbedder, type EmbedderState } from './BrowserEmbedder';
import { createEmbeddingWorker } from '../worker/createWorker';
import { WorkerEmbedder } from '../worker/WorkerEmbedder';

export * from './BrowserEmbedder';
export { WorkerEmbedder, type WorkerLike } from '../worker/WorkerEmbedder';

/** 질문 임베딩 공급자 공통 형태 (BrowserEmbedder / WorkerEmbedder) */
export interface EmbedderLike {
  init(): Promise<void>;
  retry(): Promise<void>;
  embedQuery(text: string): Promise<number[]>;
  getState(): EmbedderState;
  subscribe(listener: () => void): () => void;
  dispose(): Promise<void>;
}

let sharedMain: BrowserEmbedder | null = null;
let sharedWorker: WorkerEmbedder | null = null;

/** 메인 스레드에서 실행하는 임베더(Worker를 쓸 수 없는 환경의 대체 경로). 호출만으로는 모델을 받지 않는다(지연 로딩). */
export function getBrowserEmbedder(): BrowserEmbedder {
  sharedMain ??= new BrowserEmbedder();
  return sharedMain;
}

/** Worker에서 실행하는 임베더. 모듈 단위 싱글턴이라 StrictMode 이중 마운트에서도 Worker·모델·세션이 하나다. */
export function getWorkerEmbedder(): WorkerEmbedder {
  sharedWorker ??= new WorkerEmbedder(createEmbeddingWorker);
  return sharedWorker;
}

/** 앱이 쓰는 기본 임베더: Worker 지원 시 Worker, 아니면 메인 스레드. */
export function getEmbedder(): EmbedderLike {
  return typeof Worker !== 'undefined' ? getWorkerEmbedder() : getBrowserEmbedder();
}

/** 임베더 상태를 구독하는 훅. 구독만으로는 모델을 받지 않는다. */
export function useEmbedderState(embedder: EmbedderLike = getEmbedder()): EmbedderState {
  return useSyncExternalStore(embedder.subscribe, embedder.getState, embedder.getState);
}
