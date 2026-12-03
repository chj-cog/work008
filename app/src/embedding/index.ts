/**
 * 임베딩 모듈. 문서(Node 스크립트)와 질문(브라우저)이 같은 코어를 쓴다 (docs/embedding.md).
 * 이 파일은 환경 독립 부분만 내보낸다. 브라우저 로더는 './browser', ONNX 구현은 './ort'.
 */
import type { VectorStoreMeta } from '../types';

export type EmbeddingSettings = Pick<
  VectorStoreMeta,
  'embeddingModel' | 'dimension' | 'normalize' | 'prefixDoc' | 'prefixQuery'
>;

export interface DocumentInput {
  text: string;
  /** documentTitleMode가 docTitle일 때만 접두어에 쓰인다. */
  title?: string;
}

export interface EmbeddingResult {
  vector: number[];
  tokenCount: number;
  /** 최대 토큰 수를 넘어 잘렸는지 */
  truncated: boolean;
}

export interface EmbeddingProvider {
  readonly settings: EmbeddingSettings;
  embedQuery(text: string): Promise<number[]>;
  embedDocument(doc: DocumentInput): Promise<EmbeddingResult>;
}

export * from './config';
export * from './math';
export * from './tokenize';
export { EmbeddingEngine, type ModelRunner, type RunnerOutput, type EmbeddingEngineDeps } from './engine';
export { buildVectorStore, type BuildVectorStoreResult, type BuildProgress } from './vectorStoreBuilder';
