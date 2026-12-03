/** 답변 생성 모듈 타입 (docs/rag.md §8~§10, §13). 기존 ResponseType·MessageStatus·Product·Chunk 타입을 재사용한다. */
import type { LlmMessage } from '../api/client';
import type { CitationSpec } from '../prompts';
import type { RetrievalResult, RetrievalWarning } from '../retrieval';
import type { MessageStatus, Product, ResponseType } from '../types';
import type { RequiredConditionReport } from './conditions';
import type { FinalAnswer, StreamPolicy } from './safetyDelivery';

/** 프롬프트에 넣는 근거 1개. 모든 값은 검증된 청크 데이터에서 온다(모델이 만든 값 없음). */
export interface EvidenceItem {
  chunkId: string;
  productId: string;
  /** 사용자에게 보이는 제품 표시명 */
  productName: string;
  manufacturer: string;
  modelName: string;
  docTitle: string;
  section: string;
  /** 프롬프트에 들어가는 본문(길이 제한으로 문장이 생략되었을 수 있음) */
  text: string;
  originalLength: number;
  truncated: boolean;
  /** 사용자에게 표시하는 원문 URL (청크 데이터 값) */
  sourceUrl: string;
  applicability: string;
  applicabilityNote: string;
  /** 검색 최종 순위 */
  rank: number;
  /** 원본이 maxEvidenceChars보다 긴지(whole_chunk에서는 생략 없이 전달) */
  oversize?: boolean;
}

export type ExclusionReason =
  | 'duplicate' // 같은 청크 ID 또는 같은 본문
  | 'subsumed' // 더 높은 순위로 선택된 근거에 본문이 포함됨
  | 'over_max_chunks' // 최대 근거 수 초과
  | 'over_input_budget' // 입력 길이 예산 초과
  | 'product_mismatch' // 선택 제품에 적용되지 않는 청크
  | 'not_in_dataset' // 데이터셋에 없는 청크 ID
  | 'unusable'; // 사용 불가(적용 미확인·이용 조건 미충족)

export interface ExcludedEvidence {
  chunkId: string;
  reason: ExclusionReason;
  /** 제외된 근거에서 감지된 위험 신호(안전 키워드·금지 표현). 메타데이터가 아닌 휴리스틱이며 누락 위험을 알리는 용도다. */
  riskSignals?: string[];
}

export interface ContextUsage {
  /** 시스템+대화 기록+근거+질문 전체 글자 수 */
  inputChars: number;
  budgetChars: number;
  /** 글자 수 기반 추정치. 실제 토큰 수가 아니다(항상 추정). */
  estimatedInputTokens: number;
  tokensEstimated: true;
  historyMessagesKept: number;
  historyMessagesDropped: number;
  /** 문장 생략이 일어난 근거 ID (legacy 정책) */
  truncatedEvidenceIds: string[];
  evidencePolicy: 'legacy' | 'whole_chunk';
  /** maxEvidenceChars를 넘지만 전체로 전달한 근거 ID (whole_chunk) */
  oversizeEvidenceIds: string[];
}

export interface PromptInput {
  product: Product;
  question: string;
  evidence: readonly EvidenceItem[];
  /** 이미 정리된(길이 제한된) 이전 대화 */
  history?: readonly LlmMessage[];
  /** 검색이 '근거 부족 가능성'을 경고한 경우 */
  weakEvidence?: boolean;
}

export interface PromptBuilder {
  build(input: PromptInput): LlmMessage[];
}

export interface HistoryTurn {
  role: 'user' | 'assistant';
  content: string;
  /** assistant 메시지가 정상 완료된 답변인지. 부분 답변·오류 답변은 대화 기록에 넣지 않는다. */
  complete?: boolean;
}

// ---------- 결과 ----------

/** 답변 처리 상태 (docs/rag.md §13). LLM을 호출하지 않는 상태와 호출 후 상태를 모두 포함한다. */
export type AnswerState =
  | 'no_product' // 제품 미선택 (LLM 호출 안 함)
  | 'unsupported_product' // 지원 예정·준비 중·미등록 제품 (LLM 호출 안 함)
  | 'empty_question' // 빈 질문 (LLM 호출 안 함)
  | 'question_too_long' // 질문 길이 초과 (LLM 호출 안 함)
  | 'retrieval_error' // 검색 오류: 데이터·임베딩 문제 (근거 부족과 구분, LLM 호출 안 함)
  | 'no_results' // 검색 결과 없음 또는 사용할 근거 없음 (LLM 호출 안 함)
  | 'context_overflow' // 고정 프롬프트만으로 입력 예산 초과 (LLM 호출 안 함)
  | 'api_error' // API 연결·응답 오류 (받은 텍스트 없음)
  | 'cancelled' // 사용자 취소 (받은 텍스트는 부분 답변으로 보존)
  | 'interrupted' // 스트리밍 중단·타임아웃 (받은 텍스트는 부분 답변으로 보존)
  | 'completed'; // 정상 완료

export type GenerationStage = 'validating' | 'retrieving' | 'building_prompt' | 'generating' | 'verifying' | 'done';

export type GenerationWarningCode =
  | 'WEAK_EVIDENCE' // 검색이 근거 부족 가능성을 경고
  | 'CITATION_MISSING' // 완료된 답변에 인용 없음
  | 'CITATION_INVALID' // 잘못된 인용 ID 제거됨
  | 'NO_VALID_CITATION' // 인용은 있었으나 유효한 것이 없음
  | 'UNVERIFIED_URL' // 모델이 쓴 URL 제거됨
  | 'RESPONSE_TYPE_MISSING' // 응답 유형 표시 없음/알 수 없음
  | 'OUTPUT_TRUNCATED' // finish_reason=length
  | 'EVIDENCE_TRUNCATED' // 일부 근거 문장 생략
  | 'SAFETY_EVIDENCE_OMITTED' // 안전 관련 가능성이 있는 근거를 예산·개수 때문에 담지 못함
  | 'REQUIRED_CONDITION_UNMET' // 안전이 아닌 필수 조건을 답변이 충족하지 못함(답변은 제공, 경고만)
  | 'CITATION_MALFORMED' // (explicit) 잘못된 형식의 인용 마커 — 출처로 인정하지 않고 표시에서 제거
  | 'CITATION_LEGACY_FORMAT' // (explicit) 구형 [청크ID] 형식 인용 — 출처로 인정하지 않음
  | 'SAFETY_ANSWER_RESTRICTED' // 안전 필수 조건을 확인하지 못해 생성 답변을 제공하지 않음
  | 'PARTIAL_TEXT'; // 완료되지 않은 부분 답변

export interface GenerationWarning {
  code: GenerationWarningCode;
  message: string;
}

export type CitationProblem =
  | 'unknown_id' // 데이터셋에 없는 ID
  | 'not_in_prompt' // 데이터셋에는 있으나 프롬프트에 전달되지 않음(검색 후보였더라도 인정하지 않음)
  | 'wrong_product'; // 프롬프트에 있었으나 선택 제품에 적용되지 않음(방어용)

export interface InvalidCitation {
  id: string;
  reason: CitationProblem;
  /** 검색 후보에는 있었으나 프롬프트에 포함되지 않은 경우 true */
  retrieved: boolean;
}

export type CitationStatus =
  | 'not_checked' // 검증할 답변 없음
  | 'ok' // 유효 인용만 있음
  | 'missing' // 완료된 답변인데 인용 없음
  | 'partially_invalid' // 유효·무효 혼재
  | 'all_invalid'; // 인용이 전부 무효

export type MalformedReason =
  | 'empty_id' // [근거:]
  | 'invalid_id_shape' // [근거:내 문서]
  | 'multiple_ids' // [근거:a, b] — 마커 하나에 ID 하나
  | 'bad_prefix' // [근거 id], [출처:id], [근거：id] 등 접두어 형식 오류
  | 'unclosed'; // [근거:id (닫는 괄호 없음, 스트림이 끊겼거나 형식 오류)

export interface MalformedMarker {
  marker: string;
  reason: MalformedReason;
}

/** 사용자에게 보여 줄 출처 정보. 모델 출력이 아니라 실제 데이터셋에서 가져온다. */
export interface CitationSource {
  chunkId: string;
  docTitle: string;
  section: string;
  productId: string;
  /** 선택 제품 표시명(제품 데이터에서) */
  productName: string | null;
  sourceUrl: string;
}

export interface CitationReport {
  /** 이 검증에 적용된 인용 규격(프롬프트 템플릿이 정함) */
  spec: CitationSpec;
  /** explicit: 구형 `[청크ID]` 형식으로 적힌 알려진 청크 ID. 출처로 인정하지 않고 진단으로만 기록 */
  legacyIds: string[];
  /** explicit: 정상 마커가 아닌 인용 시도(유효 출처로 인정하지 않음) */
  malformedMarkers: MalformedMarker[];
  /** 같은 ID가 여러 번 인용된 경우(유효 ID는 중복 제거되어 validIds에 한 번만) */
  duplicateIds: string[];
  status: CitationStatus;
  /** 프롬프트에 실제로 전달됐고 선택 제품에 적용되는 청크의 ID(중복 제거) */
  validIds: string[];
  invalid: InvalidCitation[];
  /** 인용으로 보지 않고 본문에 유지한 일반 대괄호 표현(예: [참고], [TEST]) */
  plainBrackets: string[];
  /** 알려진 청크 ID가 인용 마커 밖에 적힌 경우(잘못된 형식의 인용 시도). 유효 인용으로 인정하지 않는다. */
  malformedIds: string[];
  /** 항상 false: ID가 유효하다는 것과 근거가 내용을 뒷받침한다는 것은 다르며, 의미적 근거성 평가는 A-10에서 한다. */
  semanticallyVerified: false;
}

export interface SerializedError {
  code: string;
  message: string;
  status: number | null;
  hint: string | null;
  retryable: boolean;
  /** 하위 원인의 이름·코드(있을 때만, 메시지 제외) */
  causeInfo?: { name: string | null; code: string | null; nestedCode: string | null } | null;
}

export interface RetrievalSettingsSnapshot {
  mode: string;
  vectorTopK: number;
  bm25TopK: number;
  finalTopK: number;
  /** 후보 제외 기준 */
  similarityThreshold: number;
  /** 근거 부족 경고 기준 */
  weakEvidenceThreshold: number;
  rrfK: number;
  modelFilter: boolean;
}

export interface GenerationResult {
  messageId: string;
  productId: string | null;
  question: string;
  /**
   * 생성 답변: 인용·URL 검증을 거쳐 정리한 모델의 답변(응답 유형 표시 제거). 필수 조건 검증 전 상태다.
   * 사용자에게 보일 것은 `finalAnswer.text`이며, finalAnswer.kind가 restricted이면 이 값을 표시하면 안 된다.
   */
  answerText: string;
  /** 최종 제공 답변(E4): 안전 필수 조건 검증을 반영한다. LLM 답변이 없는 상태에서는 text가 비어 있고 userMessage를 쓴다. */
  finalAnswer: FinalAnswer;
  /** 필수 조건 검증 결과(생성 후 독립 검증). 메타데이터가 없으면 no_gate/not_checked이며 통과가 아니다. */
  requiredConditions: RequiredConditionReport;
  /** 스트리밍 정책: hold_until_verified이면 생성 중 onText가 호출되지 않는다 */
  streamPolicy: StreamPolicy;
  /** 모델이 낸 원문(응답 유형 표시 제외). 디버깅·평가용 */
  rawAnswerText: string;
  state: AnswerState;
  /** 저장용 메시지 상태 (complete / cancelled / incomplete / error) */
  messageStatus: MessageStatus;
  /** 모델이 표시한 응답 유형. 표시가 없거나 LLM을 호출하지 않았으면 null(미확인) — 코드가 추정하지 않는다. */
  responseType: ResponseType | null;
  /** 답변 본문이 끝까지 생성되었는지. false이면 부분 답변이다. */
  textComplete: boolean;
  /** LLM을 호출하지 않았거나 호출 실패 시 사용자에게 보여 줄 안내 */
  userMessage: string | null;
  retrieval: RetrievalResult | null;
  /** 검색 후보 중 프롬프트에 실제로 전달된 근거 (사용자에게 표시할 URL 포함) */
  evidence: EvidenceItem[];
  usedEvidenceIds: string[];
  excludedEvidence: ExcludedEvidence[];
  citations: CitationReport;
  /** 유효 인용의 출처 정보(데이터셋에서 조회: 청크 ID·문서 제목·섹션·제품·원본 URL). 잘못된 인용은 포함되지 않는다. */
  citationSources: CitationSource[];
  /** 근거 부족 가능성 경고(검색 단계의 weak_evidence 등) */
  weakEvidenceWarning: { active: boolean; codes: string[] };
  warnings: GenerationWarning[];
  retrievalWarnings: RetrievalWarning[];
  promptVersion: string;
  retrievalSettings: RetrievalSettingsSnapshot | null;
  model: { requested: string | null; reported: string | null };
  context: ContextUsage | null;
  timing: { totalMs: number; retrievalMs: number | null; generationMs: number | null; firstTokenMs: number | null };
  finishReason: string | null;
  usage: { promptTokens: number | null; completionTokens: number | null; totalTokens: number | null } | null;
  error: SerializedError | null;
  /** 사용자가 취소했는지(서버 쪽 생성 중단은 확인되지 않는다) */
  cancelledByClient: boolean;
  createdAt: string;
}
