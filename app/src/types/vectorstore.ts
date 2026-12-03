/** 정적 벡터스토어 타입 (docs/data.md §4). 직접 편집하지 않는 파생 데이터. */

export interface VectorStoreMeta {
  embeddingModel: string;
  dimension: number;
  normalize: boolean;
  prefixDoc: string;
  prefixQuery: string;
  /** 벡터 생성 시점의 chunks.json 해시 */
  chunksHash: string;
  createdAt: string;
  /**
   * 벡터 생성에 사용한 모델·처리 설정 기록(리비전, 양자화 파일, 출력 방식, 최대 토큰 등).
   * 질문 임베딩은 이 값과 호환되는 설정으로 수행해야 한다 (embedding/config.ts checkMetaCompatibility).
   */
  processing?: Record<string, string | number | boolean>;
}

export interface VectorStore {
  /** 청크가 없는 빈 상태에서만 null 허용 */
  meta: VectorStoreMeta | null;
  /** chunkId → 임베딩 벡터 */
  vectors: Record<string, number[]>;
}
