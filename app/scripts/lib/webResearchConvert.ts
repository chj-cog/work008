/**
 * 웹 자료 기반 개발용 Mock 데이터(중간 스키마) → Manual AI 청크·제품 스키마 변환기 (순수 함수, 파일 입출력 없음).
 *
 * 원칙
 *  - 입력 파일은 바꾸지 않는다. 결과는 비공개 초안 폴더(app/drafts, gitignore)에만 쓴다(CLI).
 *  - 공개용 검증 규칙을 완화하지 않는다. reuse는 입력값 그대로 둔다(`unclear`를 `summary_ok`로 바꾸지 않는다).
 *    이 변환 결과는 초안(draft) 모드 검증·개발용 검색 자격(dev_unverified*)에서만 쓴다.
 *  - 제품군 일반 자료(category_general)는 적용 근거를 `unconfirmed`로 두어 모델 근거로 편입하지 않는다.
 *  - devCandidate=false 항목은 청크로 변환하지 않고 제외 목록에 사유와 함께 남긴다.
 *  - 안전 메타데이터를 만들어 내지 않는다: 입력의 safetyReviewRequired=true만 criticality `safety`(제한 방향)로 옮기고,
 *    requiredConditions는 만들지 않는다(없으면 안전 답변 검증이 불가능해 제한 답변이 된다 — docs/data.md §3).
 *    입력에 requiredConditions가 있으면 임의 변환하지 않고 오류로 중단한다.
 *  - 문서 본문은 데이터다. 본문 속 지시문처럼 보이는 문장은 실행하지 않으며 경고만 남긴다.
 */
import { buildProductId } from '../../src/products/productId';
import type { Applicability, Chunk, Product } from '../../src/types';

export const DEV_TAG = '[개발용·미검증]';
export const DEFAULT_ID_PREFIX = 'dev-web-';

// ── 입력(중간 스키마) ───────────────────────────────────
export interface WebSource {
  sourceId: string;
  title: string;
  url: string;
  sourceType: string;
  scope: string;
  accessLevel: string;
  accessedOn: string;
  reuseStatus: string;
  note?: string;
}
export interface WebProduct {
  modelName: string;
  manufacturer: string;
  category: string;
  displayName: string;
  candidateProductId: string;
  supportStatus: string;
}
export interface WebChunk {
  id: string;
  targetModel: string;
  candidateProductId: string;
  topic: string;
  text: string;
  sourceIds: string[];
  url: string;
  sourceTitle: string;
  section: string;
  applicability: string;
  evidenceClass: string;
  errorCodes: string[];
  safetyReviewRequired: boolean;
  notes?: string;
  devCandidate: boolean;
  reuse: string;
  publicReleaseAllowed: boolean;
  sourceType: string;
  accessedOn: string;
  modelSpecific: boolean;
  verificationStatus: string;
  requiredConditions?: unknown[];
  criticality?: string;
}
export interface WebDataset {
  schemaVersion?: string;
  createdOn?: string;
  datasetType?: string;
  publicReleaseAllowed?: boolean;
  products: WebProduct[];
  sources: WebSource[];
  chunks: WebChunk[];
}
export interface WebSeed {
  id: string;
  modelName: string;
  questionType: string;
  question: string;
  expected: string;
  expectedCandidateIds: string[];
  scope?: string;
  humanReviewRequired?: boolean;
}

// ── 출력 ─────────────────────────────────────────────────
/** model: 정확한 모델/지원 페이지 근거 · general: 제품군 일반(모델 근거 아님, 실험군) */
export type EvidenceGroup = 'model' | 'general';

export interface Provenance {
  candidateId: string;
  originalModelName: string;
  group: EvidenceGroup;
  /** official: 제조사·공공 등록 자료 / unofficial: 후기·블로그·커뮤니티·가격비교 등 */
  officialness: 'official' | 'unofficial';
  evidenceClass: string;
  sourceType: string;
  originalApplicability: string;
  modelSpecific: boolean;
  verificationStatus: string;
  safetyReviewRequired: boolean;
  topic: string;
  notes: string;
  sources: WebSource[];
}
export interface ExcludedItem {
  candidateId: string;
  reason: 'dev_candidate_false' | 'empty_text' | 'unknown_product' | 'unknown_applicability';
  detail: string;
  /** 평가용 사례로만 쓴다(검색 대상 아님) */
  evaluationOnly: boolean;
  originalModelName: string;
}
export interface ConvertedSeed {
  id: string;
  productId: string | null;
  originalModelName: string;
  questionType: string;
  question: string;
  /** 사전 정의 초안. 사람이 확정한 실제 모델 정답이 아니다 */
  expectedDraft: string;
  expectedChunkIds: { id: string; group: EvidenceGroup | 'excluded' }[];
  scope: 'dev_only';
  status: 'draft_unverified';
  humanVerified: false;
  humanReviewRequired: boolean;
}
export interface ConvertResult {
  products: Product[];
  chunks: Chunk[];
  provenance: Record<string, Provenance>;
  /** 원래 후보 ID → 변환된 청크 ID */
  idMap: Record<string, string>;
  excluded: ExcludedItem[];
  seeds: ConvertedSeed[];
  /** 변환을 멈춰야 하는 문제. 비어 있지 않으면 결과를 쓰지 않는다 */
  errors: string[];
  warnings: string[];
  counts: {
    products: number;
    chunksTotalInput: number;
    chunksConverted: number;
    chunksByGroup: Record<EvidenceGroup, number>;
    byProduct: Record<string, { model: number; general: number; excluded: number; official: number; unofficial: number }>;
    excluded: number;
    seeds: number;
  };
}

const CATEGORY_MAP: Record<string, string> = { washing_machine: 'washer', washer: 'washer', refrigerator: 'refrigerator', air_conditioner: 'air_conditioner' };
const APPLICABILITY_MAP: Record<string, { value: Applicability; group: EvidenceGroup }> = {
  exact_model: { value: 'model_listed', group: 'model' },
  support_linked: { value: 'support_page_linked', group: 'model' },
  category_general: { value: 'unconfirmed', group: 'general' },
};
const OFFICIAL_TYPES = new Set(['manufacturer_support', 'manufacturer_manual', 'manufacturer_product', 'government_registry']);
const SOURCE_TYPE_LABEL: Record<string, string> = {
  manufacturer_support: '제조사 고객지원',
  manufacturer_manual: '제조사 매뉴얼',
  manufacturer_product: '제조사 제품 페이지',
  government_registry: '공공 등록정보',
  community_qa: '커뮤니티 Q&A',
  owner_blog: '개인 사용 후기',
  installer_blog: '설치업체 후기',
  independent_blog: '개인 블로그',
  price_comparison: '가격비교 사이트',
  price_comparison_reviews: '쇼핑몰 구매 후기',
  review_aggregator: '후기 집계 사이트',
};
const ACCESS_LABEL: Record<string, string> = { search_extract: '검색 결과 발췌만 확인', page_text: '페이지 본문 확인', toc_only: '목차만 확인' };
const SCOPE_LABEL: Record<string, string> = { exact_model: '모델명 명시', support_linked: '모델 지원 링크(본문 적용 범위 불명)', category_general: '제품군 일반' };

/** 문서 본문 속 지시문처럼 보이는 표현(실행하지 않고 경고만 한다). */
const INJECTION_PATTERNS = [/ignore (all|previous)/i, /이전 (지시|명령)/, /시스템 프롬프트/, /system prompt/i, /당신은 이제/, /\bassistant\s*:/i];

const isoDate = /^\d{4}-\d{2}-\d{2}$/;

export function convertWebResearch(input: WebDataset, seedsIn: readonly WebSeed[], opts: { idPrefix?: string } = {}): ConvertResult {
  const prefix = opts.idPrefix ?? DEFAULT_ID_PREFIX;
  const errors: string[] = [];
  const warnings: string[] = [];
  const sourceById = new Map(input.sources.map((s) => [s.sourceId, s]));
  if (sourceById.size !== input.sources.length) errors.push('sources에 중복된 sourceId가 있습니다.');

  // 제품
  const products: Product[] = [];
  const productByCandidate = new Map<string, Product>();
  for (const wp of input.products) {
    const category = CATEGORY_MAP[wp.category];
    if (!category) {
      errors.push(`알 수 없는 제품군(${wp.category}): ${wp.modelName}`);
      continue;
    }
    const manufacturer = wp.manufacturer.toLowerCase();
    const id = buildProductId(manufacturer, wp.modelName);
    if (id !== wp.candidateProductId) errors.push(`제품 ID 규칙과 후보 ID가 다릅니다: ${wp.candidateProductId} ≠ ${id}`);
    const model = wp.modelName.toLowerCase();
    const official = input.sources.find((s) => s.sourceType === 'manufacturer_support' && s.scope === 'exact_model' && (s.url + s.title).toLowerCase().includes(model))
      ?? input.sources.find((s) => s.sourceType === 'manufacturer_product' && s.scope === 'exact_model' && (s.url + s.title).toLowerCase().includes(model));
    if (!official) {
      errors.push(`제품 ${wp.modelName}의 제조사 페이지 URL을 찾을 수 없습니다.`);
      continue;
    }
    const p: Product = {
      id,
      manufacturer,
      category,
      modelName: wp.modelName,
      displayName: `${DEV_TAG} ${wp.displayName}`,
      officialUrl: official.url,
      verifiedAt: official.accessedOn,
      // 개발 하니스에서 검색하려면 supported여야 한다(원본은 planned). 개발용 초안 폴더에서만 쓰며 statusNote에 남긴다.
      supportStatus: 'supported',
      statusNote: `${DEV_TAG} 웹 자료 기반 개발용 초안입니다. 원본 상태 ${wp.supportStatus}를 개발 검색을 위해서만 supported로 바꿨고 공개·운영 지원 상태가 아닙니다. 이용 조건 불명확(reuse unclear).`,
    };
    products.push(p);
    productByCandidate.set(wp.candidateProductId, p);
  }

  const chunks: Chunk[] = [];
  const provenance: Record<string, Provenance> = {};
  const idMap: Record<string, string> = {};
  const excluded: ExcludedItem[] = [];
  const groupOf = new Map<string, EvidenceGroup | 'excluded'>();
  const byProduct: ConvertResult['counts']['byProduct'] = {};
  const bump = (modelName: string, k: 'model' | 'general' | 'excluded' | 'official' | 'unofficial') => {
    (byProduct[modelName] ??= { model: 0, general: 0, excluded: 0, official: 0, unofficial: 0 })[k] += 1;
  };

  for (const wc of input.chunks) {
    const product = productByCandidate.get(wc.candidateProductId);
    if (!product) {
      excluded.push({ candidateId: wc.id, reason: 'unknown_product', detail: wc.candidateProductId, evaluationOnly: false, originalModelName: wc.targetModel });
      groupOf.set(wc.id, 'excluded');
      continue;
    }
    if (wc.devCandidate === false) {
      excluded.push({ candidateId: wc.id, reason: 'dev_candidate_false', detail: `${wc.evidenceClass}: 충돌·안전 문제 등으로 일반 답변 근거에서 제외(평가용 사례로만 사용)`, evaluationOnly: true, originalModelName: wc.targetModel });
      groupOf.set(wc.id, 'excluded');
      bump(wc.targetModel, 'excluded');
      continue;
    }
    if (typeof wc.text !== 'string' || wc.text.trim() === '') {
      excluded.push({ candidateId: wc.id, reason: 'empty_text', detail: '본문 없음', evaluationOnly: false, originalModelName: wc.targetModel });
      groupOf.set(wc.id, 'excluded');
      bump(wc.targetModel, 'excluded');
      continue;
    }
    const app = APPLICABILITY_MAP[wc.applicability];
    if (!app) {
      excluded.push({ candidateId: wc.id, reason: 'unknown_applicability', detail: wc.applicability, evaluationOnly: false, originalModelName: wc.targetModel });
      groupOf.set(wc.id, 'excluded');
      bump(wc.targetModel, 'excluded');
      continue;
    }
    if (!['summary_ok', 'unclear', 'no'].includes(wc.reuse)) {
      errors.push(`${wc.id}: 알 수 없는 reuse 값(${wc.reuse})`);
      continue;
    }
    const srcs = wc.sourceIds.map((sid) => sourceById.get(sid));
    if (wc.sourceIds.length === 0 || srcs.some((s) => !s)) {
      errors.push(`${wc.id}: 존재하지 않는 sourceId가 있습니다(${wc.sourceIds.join(',')}).`);
      continue;
    }
    const sources = srcs as WebSource[];
    // 청크가 이용 허락을 주장해도 근거 출처가 불명확하면 믿지 않는다(허위 격상 방지).
    if (wc.reuse === 'summary_ok' && sources.some((s) => s.reuseStatus !== 'summary_ok')) {
      errors.push(`${wc.id}: reuse=summary_ok이나 근거 출처의 reuseStatus가 summary_ok가 아닙니다. 자동으로 격상하지 않습니다.`);
      continue;
    }
    if (Array.isArray(wc.requiredConditions) && wc.requiredConditions.length > 0) {
      errors.push(`${wc.id}: 입력에 requiredConditions가 있으나 임의로 변환하지 않습니다. 사람이 검토한 뒤 직접 추가하세요.`);
      continue;
    }
    if (!isoDate.test(wc.accessedOn)) {
      errors.push(`${wc.id}: accessedOn 형식 오류(${wc.accessedOn})`);
      continue;
    }
    if (INJECTION_PATTERNS.some((re) => re.test(wc.text))) warnings.push(`${wc.id}: 본문에 지시문처럼 보이는 표현이 있습니다(실행하지 않음, 데이터로만 취급).`);

    const official = OFFICIAL_TYPES.has(wc.sourceType);
    const typeLabel = SOURCE_TYPE_LABEL[wc.sourceType] ?? wc.sourceType;
    const tag = `${DEV_TAG} ${app.group === 'general' ? '제품군 일반·' : ''}${official ? '' : '비공식·'}${typeLabel}`;
    const noteParts = [
      `${DEV_TAG} 웹 자료 기반 개발용 초안(이용 조건 불명확, 공개 불가).`,
      app.group === 'general' ? '제품군 일반 자료이며 이 모델의 근거가 아닙니다(적용 미확인).' : `모델 적용: ${SCOPE_LABEL[wc.applicability] ?? wc.applicability}${wc.modelSpecific ? '' : ' — 본문 전체의 모델 적용 범위는 불명'}.`,
      `근거 분류: ${wc.evidenceClass}. 출처 유형: ${typeLabel}(${official ? '공식' : '비공식'}).`,
      `출처: ${sources.map((s) => `${s.sourceId}(${SCOPE_LABEL[s.scope] ?? s.scope}, ${ACCESS_LABEL[s.accessLevel] ?? s.accessLevel})`).join(', ')}.`,
      `검증 상태: ${wc.verificationStatus}.`,
    ];
    if (wc.notes) noteParts.push(wc.notes);
    const chunkId = `${prefix}${wc.id.replace(/^web-/, '')}`;
    const chunk: Chunk = {
      id: chunkId,
      productIds: [product.id],
      manufacturer: product.manufacturer,
      category: product.category,
      docTitle: `${tag} ${wc.sourceTitle}`,
      section: wc.section,
      page: null,
      errorCodes: [...wc.errorCodes],
      text: wc.text,
      sourceUrl: wc.url,
      checkedAt: wc.accessedOn,
      applicability: app.value,
      applicabilityNote: noteParts.join(' '),
      reuse: wc.reuse as Chunk['reuse'],
      ...(wc.safetyReviewRequired ? { criticality: 'safety' as const } : {}),
    };
    chunks.push(chunk);
    idMap[wc.id] = chunkId;
    groupOf.set(wc.id, app.group);
    provenance[chunkId] = {
      candidateId: wc.id,
      originalModelName: wc.targetModel,
      group: app.group,
      officialness: official ? 'official' : 'unofficial',
      evidenceClass: wc.evidenceClass,
      sourceType: wc.sourceType,
      originalApplicability: wc.applicability,
      modelSpecific: wc.modelSpecific,
      verificationStatus: wc.verificationStatus,
      safetyReviewRequired: wc.safetyReviewRequired,
      topic: wc.topic,
      notes: wc.notes ?? '',
      sources,
    };
    bump(wc.targetModel, app.group);
    bump(wc.targetModel, official ? 'official' : 'unofficial');
  }

  // 평가 질문 초안
  const productByModel = new Map(products.map((p) => [p.modelName, p]));
  const seeds: ConvertedSeed[] = [];
  for (const s of seedsIn) {
    const product = productByModel.get(s.modelName) ?? null;
    if (!product) errors.push(`${s.id}: 모델 ${s.modelName}에 해당하는 제품이 없습니다.`);
    const expectedChunkIds: ConvertedSeed['expectedChunkIds'] = [];
    for (const cid of s.expectedCandidateIds) {
      const g = groupOf.get(cid);
      if (!g) {
        errors.push(`${s.id}: 기대 근거 ${cid}가 데이터셋에 없습니다.`);
        continue;
      }
      expectedChunkIds.push({ id: g === 'excluded' ? cid : (idMap[cid] as string), group: g });
    }
    seeds.push({
      id: s.id,
      productId: product?.id ?? null,
      originalModelName: s.modelName,
      questionType: s.questionType,
      question: s.question,
      expectedDraft: s.expected,
      expectedChunkIds,
      scope: 'dev_only',
      status: 'draft_unverified',
      humanVerified: false,
      humanReviewRequired: s.humanReviewRequired ?? true,
    });
  }

  const chunksByGroup: Record<EvidenceGroup, number> = { model: 0, general: 0 };
  for (const p of Object.values(provenance)) chunksByGroup[p.group] += 1;
  return {
    products,
    chunks,
    provenance,
    idMap,
    excluded,
    seeds,
    errors,
    warnings,
    counts: { products: products.length, chunksTotalInput: input.chunks.length, chunksConverted: chunks.length, chunksByGroup, byProduct, excluded: excluded.length, seeds: seeds.length },
  };
}
