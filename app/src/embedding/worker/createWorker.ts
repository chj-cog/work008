import type { WorkerLike } from './WorkerEmbedder';

/** Vite가 이 리터럴 패턴을 별도 Worker 번들로 처리한다. 테스트(Node)에서는 import하지 않는다. */
export function createEmbeddingWorker(): WorkerLike {
  return new Worker(new URL('./embedding.worker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike;
}
