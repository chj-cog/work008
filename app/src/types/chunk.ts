/** 문서 청크 타입 (docs/data.md §3). */

export const APPLICABILITIES = ['model_listed', 'support_page_linked', 'unconfirmed'] as const;
export type Applicability = (typeof APPLICABILITIES)[number];

export const REUSE_STATUSES = ['summary_ok', 'unclear', 'no'] as const;
export type ReuseStatus = (typeof REUSE_STATUSES)[number];

/** 근거의 중요도·안전 등급. 없으면 분류되지 않은 것(검증 통과가 아님). */
export const CRITICALITIES = ['normal', 'important', 'safety'] as const;
export type Criticality = (typeof CRITICALITIES)[number];

/** 수치 요구: 값·단위(단위 변환 가능한 것만 같은 차원으로 비교) */
export interface ConditionQuantity {
  value: number;
  /** 분|시간|초|cm|mm|m|g|kg|ml|L|℃ 등. 같은 차원의 동등한 표기(예: 0.5시간=30분)는 같은 값으로 본다 */
  unit: string;
  /** exact(기본): 같아야 함 / at_least: 이상 / at_most: 이하 */
  comparison?: 'exact' | 'at_least' | 'at_most';
}

/** 필수 조건의 절차 단계. 답변이 이 단계의 행동을 (부정 없이) 말해야 한다. */
export interface ConditionStep {
  id: string;
  /** 행동 표현(어간 포함 부분 문자열). 하나라도 부정 없이 나오면 행동이 있는 것 */
  anyOf: string[];
  /** do(기본): 해야 하는 행동 / avoid: 하지 말아야 하는 행동(부정 표현으로 나와야 함) */
  polarity?: 'do' | 'avoid';
  /** 이 행동과 같은 문장에 있어야 하는 수치 */
  quantity?: ConditionQuantity;
}

/** 답변에 반드시 담겨야 하는 조건(프로그램이 검증 가능한 형태). 값·제품은 데이터가 정하며 검증 코드는 모르는 값이다. */
export interface RequiredCondition {
  id: string;
  /** 사람이 읽는 설명 */
  description: string;
  /** 청크 text에 그대로 있는 원본 근거 문장(검증 스크립트가 부분 문자열인지 확인) */
  sourceSentence: string;
  /** 적용 범위: 하나도 지정하지 않으면 청크가 근거로 쓰일 때 항상 적용. 질문이나 답변이 하나라도 맞으면 적용 */
  appliesTo?: { errorCodes?: string[]; questionAnyOf?: string[]; answerAnyOf?: string[] };
  /** 조건 단위 중요도. 없으면 청크의 criticality를 따른다 */
  criticality?: Criticality;
  /** 검증 규칙: 단계(행동·수치), 순서, 금지 표현 */
  steps: ConditionStep[];
  /** true이면 steps가 나열 순서대로 답변에 나와야 한다 */
  ordered?: boolean;
  /** 답변에 있으면 근거와 모순되는 표현(예: 안전 절차를 생략하라는 표현) */
  forbiddenPhrases?: string[];
}

export interface Chunk {
  id: string;
  /** 적용되는 productId 배열 (검색 범위 기준) */
  productIds: string[];
  manufacturer: string;
  category: string;
  docTitle: string;
  section: string;
  page: number | string | null;
  errorCodes: string[];
  /** 사실 중심의 독립적인 요약·재서술 (원문 복사 금지) */
  text: string;
  sourceUrl: string;
  /** YYYY-MM-DD */
  checkedAt: string;
  applicability: Applicability;
  applicabilityNote: string;
  reuse: ReuseStatus;
  /** (선택) 중요도·안전 등급. 없으면 분류되지 않음 */
  criticality?: Criticality;
  /** (선택) 답변에 필요한 필수 조건. criticality가 safety인데 비어 있으면 검증 불가(uncertain)로 취급한다 */
  requiredConditions?: RequiredCondition[];
  /** (선택) 이 근거와 함께 프롬프트에 전달해야 하는 근거 chunk ID. 담지 못하면 LLM을 호출하지 않는다 */
  requires?: string[];
}
