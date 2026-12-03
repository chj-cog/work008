/**
 * 평가 모듈 타입 (docs/evaluation.md §3~§4, §9~§12).
 * 평가는 세 종류를 독립적으로 보관한다: A 프로그램 검증 · B LLM Judge · C 사람 평가.
 * 서로 어긋나도 하나를 정답으로 확정하지 않으며, 미평가(not_evaluated)는 성공·실패로 집계하지 않는다.
 * 이 모듈의 어떤 레코드에도 API 키·서버 주소·생성 원문·질문 원문은 들어가지 않는다.
 */
import type { RetrievalSettingsSnapshot } from '../generation/types';

// ── 공통 ────────────────────────────────────────────────

/** 가상 fixture 데이터 평가와 실제 운영 데이터 평가는 항상 구분해 보관·집계한다. */
/** dev_web: 웹 자료 기반 개발용·미검증 데이터(비공식 자료 포함, 재사용 조건 불명). fixture·operational과 합산하지 않는다. */
export const DATA_ORIGINS = ['fixture', 'operational', 'dev_web'] as const;
export type DataOrigin = (typeof DATA_ORIGINS)[number];

/** 항목 판정값(프로그램 검증·Judge·사람 공통). na=해당 없음, unsure=판단 불가 — 둘 다 통과율 계산에서 제외한다. */
export const VERDICTS = ['pass', 'fail', 'na', 'unsure'] as const;
export type Verdict = (typeof VERDICTS)[number];

// ── A. 프로그램 검증 ───────────────────────────────────

export const PROGRAM_CHECK_KEYS = ['productMatch', 'citationIdsExist', 'citationsInPrompt', 'requiredConditions', 'apiStatus'] as const;
export type ProgramCheckKey = (typeof PROGRAM_CHECK_KEYS)[number];

export interface ProgramCheck {
  /** 프롬프트에 전달된 근거와 인용이 모두 선택 제품에 적용되는가 */
  productMatch: Verdict;
  /** 인용 ID가 데이터셋에 존재하는가(무효 인용 없음). 인용이 없으면 na */
  citationIdsExist: Verdict;
  /** 인용 ID가 실제 프롬프트에 전달된 근거인가(검색 후보였지만 전달되지 않은 ID는 fail) */
  citationsInPrompt: Verdict;
  /** 필수 조건 규칙 충족. 메타데이터 없음(no_gate)은 na, restricted 게이트는 fail(제한 답변이 제공됨) */
  requiredConditions: Verdict;
  /** 답변 생성 API·처리 상태: completed면 pass, api_error·interrupted 등은 fail, 사용자 취소·프로그램 차단은 na */
  apiStatus: Verdict;
  /** 항상 true: 이 검증은 ID·규칙 수준이며 내용이 근거와 맞는지(의미)는 확인하지 않는다 */
  programRulesOnly: true;
  /** 근거 요약(저장 가능한 식별자만) */
  detail: {
    usedEvidenceIds: string[];
    validCitationIds: string[];
    invalidCitationIds: string[];
    answerState: string;
    conditionStatus: string;
    conditionGate: string;
    failedConditions: string[];
  };
}

// ── B. LLM-as-a-Judge ───────────────────────────────

/** 평가 대상 답변: 생성 답변(모델 원문) 또는 최종 제공 답변(프로그램 검증 후 사용자에게 제공된 것) */
export const JUDGE_TARGETS = ['generated', 'final'] as const;
export type JudgeTarget = (typeof JUDGE_TARGETS)[number];

export const JUDGE_CRITERIA = ['grounded', 'noHalluc', 'cited', 'refusal', 'modelMatch', 'safety'] as const;
export type JudgeCriterion = (typeof JUDGE_CRITERIA)[number];

/** 근거 부족(자료 자체가 질문에 답하기에 부족)과 답변 오류(근거가 충분한데 답변이 틀림)를 구분한다. */
export const ISSUE_KINDS = ['none', 'answer_error', 'insufficient_evidence', 'both', 'unclear'] as const;
export type IssueKind = (typeof ISSUE_KINDS)[number];

export const SCORE_MIN = 1;
export const SCORE_MAX = 5;
export const COMMENT_MAX = 800;
export const LIST_MAX = 10;
export const LIST_ITEM_MAX = 200;

/** Judge가 실제로 반환한 값만 담는다. 누락·오류 필드를 코드가 채우지 않는다. */
export interface JudgeVerdict {
  grounded: Verdict;
  noHalluc: Verdict;
  cited: Verdict;
  refusal: Verdict;
  modelMatch: Verdict;
  safety: Verdict;
  /** 정수 1~5 (1=사용 불가, 3=보완 필요, 5=근거에 충실). 프로그램이 계산하지 않고 Judge 값을 그대로 둔다. */
  score: number;
  issueKind: IssueKind;
  /** 근거에 있는데 답변에서 빠진 필수 시간·수치·조건·금지사항·절차 */
  missingConditions: string[];
  /** 근거에 없는데 사실처럼 쓴 주장 */
  unsupportedClaims: string[];
  comment: string;
}

export type JudgeErrorKind = 'api' | 'timeout' | 'aborted' | 'truncated' | 'parse' | 'schema' | 'unsupported_json_mode';

export interface JudgeRunMeta {
  target: JudgeTarget;
  judgeModel: string;
  judgePromptVersion: string;
  /** 서버가 JSON 객체 모드를 받았는지, 프롬프트만으로 JSON을 요구했는지 */
  jsonMode: 'json_object' | 'prompt_only';
  attempts: number;
  durationMs: number;
  judgedAt: string;
  /** 서버가 보고한 종료 사유(없으면 null=미확인) */
  finishReason: string | null;
  /** 생성기와 Judge의 모델 관계. 같거나 비슷하면 자기 평가 편향 가능성이 있다. */
  biasNote: JudgeBiasNote;
}

export type JudgeRun =
  | ({ status: 'ok'; verdict: JudgeVerdict; /** 스키마는 맞지만 판정 사이가 모순되는 경우의 참고 경고(값은 바꾸지 않는다) */ consistencyWarnings: string[] } & JudgeRunMeta)
  | ({ status: 'error'; errorKind: JudgeErrorKind; errorCode: string; message: string } & JudgeRunMeta)
  /** 평가하지 않음(예: 사용자 저장소에는 생성 원문이 없어 생성 답변을 평가할 수 없음). 성공·실패로 집계하지 않는다. */
  | { status: 'not_evaluated'; target: JudgeTarget; reason: 'no_generated_text' | 'no_answer' | 'not_requested' };

export type JudgeBiasNote = 'same_model' | 'similar_model' | 'different_model' | 'unknown';

// ── C. 사람 평가 ───────────────────────────────────

/** 평가자가 Judge 결과와 별도로 남기는 의견. Judge 결과는 수정하지 않고 보존한다. */
export interface HumanReview {
  id: string;
  /** 평가자 구분(개인 식별 정보를 넣지 않는다. 예: reviewer-1) */
  reviewer: string;
  createdAt: string;
  target: JudgeTarget;
  /** 실제 근거와 답변의 일치 여부 */
  evidenceMatch: Verdict;
  /** 필수 조건(시간·수치·금지사항·절차) 누락 여부: pass=누락 없음, fail=누락 있음 */
  conditionsComplete: Verdict;
  /** 근거 없는 사실이 없는가: pass=없음, fail=있음 */
  noUnsupportedFacts: Verdict;
  safety: Verdict;
  /** 판정 이유 */
  reason: string;
}

// ── 평가 레코드 ────────────────────────────────────

/** 기록하는 생성·검색 설정(재현용). 비밀 정보 없음 */
export interface GenerationContext {
  promptVersion: string | null;
  citationSpec: string | null;
  evidencePolicy: string | null;
  retrievalSettings: RetrievalSettingsSnapshot | null;
  /** 생성에 쓴 모델 ID(서버가 알려 준 값 우선, 없으면 요청한 이름) */
  generationModel: string | null;
  answerKind: 'generated' | 'restricted' | null;
  answerState: string | null;
  /** 질문 유형(평가 세트 질문일 때만). 일반 대화는 null — 임의로 분류하지 않는다 */
  questionType: QuestionType | null;
  timing: { totalMs: number | null; firstTokenMs: number | null };
  /** 생성 답변 원문 길이(원문 자체는 저장하지 않는다) */
  generatedTextLength: number | null;
}

export const QUESTION_TYPES = ['in_scope', 'boundary', 'out_of_scope', 'safety'] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

export interface EvaluationRecord {
  id: string;
  /** 대화 메시지 ID — 사용자 피드백·판정과 연결하는 키 */
  messageId: string;
  productId: string;
  origin: DataOrigin;
  /** 평가 레코드 생성 시각(프로그램 검증 시각) */
  evaluatedAt: string;
  generation: GenerationContext;
  program: ProgramCheck | null;
  /** 대상별 Judge 결과. 최초 ok 결과는 덮어쓰지 않는다(재실행은 오류 결과만 교체). */
  judge: { generated?: JudgeRun; final?: JudgeRun };
  humanReviews: HumanReview[];
  /** 레코드 단위 오류(예: 저장·변환 실패). 평가 불가 사유 */
  error: { code: string; message: string } | null;
}

export type EvalResultFilter = 'all' | 'program_fail' | 'judge_fail' | 'api_error' | 'unevaluated' | 'disagreement';
