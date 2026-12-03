/**
 * 검색 결과 인터페이스. A-8 프롬프트 조립 모듈이 그대로 사용한다 (docs/rag.md §3·§7, 설계는 docs/rag.md §11).
 * 검색은 "근거 후보"를 돌려줄 뿐, 근거가 충분한지의 최종 의미 판단은 답변 생성 단계에서 한다.
 */

export type SearchMode = 'vector' | 'bm25' | 'hybrid';

export type RetrievalStatus =
  /** 정상 검색 */
  | 'ok'
  /** 근거 부족 가능성: 결과는 있으나 벡터 유사도로 뒷받침되지 않음 등 (최종 판단 아님) */
  | 'weak_evidence'
  /** 검색 결과 없음 (후보가 없거나 기준을 넘는 결과가 없음) */
  | 'no_results'
  /** 지원하지 않는 제품(planned / on_hold / 미등록). LLM·검색을 하지 않는다 */
  | 'unsupported_product'
  /** 데이터 오류: 벡터 메타 불일치, 벡터 누락·손상 등 */
  | 'data_error'
  /** 임베딩 오류: 질문 임베딩 실패(모델 로드·추론·잘못된 출력) */
  | 'embedding_error';

export type RetrievalReason =
  | 'planned'
  | 'on_hold'
  | 'unknown_product'
  | 'no_candidates'
  | 'empty_query'
  | 'no_match'
  | 'vector_meta_mismatch'
  | 'invalid_vectors'
  | 'embedding_failed'
  | 'query_vector_invalid';

export type RetrievalWarningCode =
  | 'LOW_VECTOR_SIMILARITY'
  | 'NO_VECTOR_SUPPORT'
  | 'ERROR_CODE_MATCH_ONLY'
  | 'VECTOR_SEARCH_UNAVAILABLE'
  | 'INVALID_VECTORS_SKIPPED'
  | 'FILTER_DISABLED';

export interface RetrievalWarning {
  code: RetrievalWarningCode;
  message: string;
}

export interface VectorEvidence {
  /** 내적(= 코사인) 점수 */
  score: number;
  /** 필터된 후보 전체에서의 순위(1부터) */
  rank: number;
}

export interface Bm25Evidence {
  score: number;
  rank: number;
  /** 질문의 오류 코드가 청크의 코드와 정확히 일치. 일치는 원인·답변 가능성을 확정하지 않는다. */
  errorCodeMatch: boolean;
  matchedCodes: string[];
}

export interface RetrievedChunk {
  /** 질문 대상으로 선택된 제품 */
  productId: string;
  chunkId: string;
  text: string;
  sourceUrl: string;
  docTitle: string;
  section: string;
  page: number | string | null;
  errorCodes: string[];
  /** 최종 순위(1부터) */
  rank: number;
  rrfScore: number;
  /** 해당 방식에서 선택되지 않았으면 null */
  vector: VectorEvidence | null;
  bm25: Bm25Evidence | null;
}

export interface RetrievalTimings {
  total: number;
  filter: number;
  embed: number;
  vector: number;
  bm25: number;
  fuse: number;
}

export interface RetrievalDiagnostics {
  candidateCount: number;
  /** 선택 제품에 연결되었지만 applicability/reuse 조건 때문에 제외된 청크 수 */
  excludedNotUsable: number;
  /** 질문에서 추출한 정규화 오류 코드 */
  queryErrorCodes: string[];
  /** 오류 코드가 정확히 일치한 청크 ID */
  errorCodeMatchIds: string[];
  /** 상위 K에 들었지만 similarityThreshold 미만이라 제외된 벡터 후보 */
  vectorBelowThreshold: { chunkId: string; score: number; rank: number }[];
  invalidVectors: { chunkId: string; reason: string; detail: string }[];
  metaProblems: string[];
  /** 임베딩 실패 시 오류 코드 */
  embeddingErrorCode: string | null;
  timingsMs: RetrievalTimings;
}

export interface RetrievalResult {
  status: RetrievalStatus;
  reason: RetrievalReason | null;
  /** 사용자·프롬프트 모듈이 그대로 쓸 수 있는 중립적 안내 문구 */
  message: string;
  mode: SearchMode;
  productId: string;
  results: RetrievedChunk[];
  warnings: RetrievalWarning[];
  diagnostics: RetrievalDiagnostics;
  /** 검색 전체 소요 시간(ms) */
  elapsedMs: number;
}

export interface SearchOptions {
  mode?: SearchMode;
  vectorTopK?: number;
  bm25TopK?: number;
  finalTopK?: number;
  /** 검색 후보 제외 기준(벡터 후보만) */
  similarityThreshold?: number;
  /** 근거 부족 경고 기준(결과 중 이 값 이상의 벡터 점수가 없으면 weak_evidence) */
  weakEvidenceThreshold?: number;
  rrfK?: number;
  /** false이면 제품 연결 필터를 끈다(비교 실험 전용, 결과에 FILTER_DISABLED 경고) */
  modelFilter?: boolean;
}

/** 질문 임베딩 공급자. BrowserEmbedder / WorkerEmbedder / EmbeddingEngine이 이 형태를 만족한다. */
export interface QueryEmbedder {
  embedQuery(text: string): Promise<number[]>;
}
