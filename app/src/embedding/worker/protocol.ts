/** 메인 스레드 ↔ 임베딩 Worker 메시지 규약. 요청마다 고유한 id를 붙여 동시 요청의 응답을 구분한다. */
import type { EmbedderState, EmbedderStats } from '../browser/BrowserEmbedder';
import type { DocumentInput, EmbeddingResult } from '../index';

export type WorkerRequest =
  | { id: number; type: 'init' }
  | { id: number; type: 'embedQuery'; text: string }
  | { id: number; type: 'embedDocument'; doc: DocumentInput }
  | { id: number; type: 'stats' }
  | { id: number; type: 'dispose' };

export interface WorkerErrorPayload {
  code: string;
  message: string;
}

export type WorkerResponse =
  /** 다운로드 진행률·상태 스냅샷(상태가 바뀔 때마다) */
  | { kind: 'state'; state: EmbedderState }
  | { kind: 'result'; id: number; ok: true; value: unknown }
  | { kind: 'result'; id: number; ok: false; error: WorkerErrorPayload };

export type WorkerResultValue = number[] | EmbeddingResult | EmbedderStats | null;
