import { APPLICABILITIES, CRITICALITIES, REUSE_STATUSES, type ValidationResult } from '../../types';
import { isKnownUnit } from '../../generation/quantity';
import type { CatalogOptions } from './products';
import {
  IssueCollector,
  isNonEmptyString,
  isRecord,
  requireDate,
  requireEnum,
  requireString,
  requireUrl,
  trackUnique,
} from './primitives';

export interface ChunkOptions extends CatalogOptions {
  /**
   * public(기본): 공개 데이터 기준. applicability가 unconfirmed이거나 reuse가 summary_ok가 아니면 오류.
   * draft: 비공개 작업 초안 검증용(위 두 규칙을 건너뜀).
   */
  mode?: 'public' | 'draft';
}

/** chunks.json 형태·규칙 검증 (docs/data.md §3). 빈 배열은 정상. */
export function validateChunks(value: unknown, opts: ChunkOptions = {}): ValidationResult {
  const c = new IssueCollector();
  const mode = opts.mode ?? 'public';
  if (!Array.isArray(value)) {
    c.error('INVALID_TYPE', 'chunks', 'chunks는 배열이어야 합니다.');
    return c.result();
  }
  const seenIds = new Set<string>();

  value.forEach((raw, i) => {
    const path = `chunks[${i}]`;
    if (!isRecord(raw)) {
      c.error('INVALID_TYPE', path, '청크 항목은 객체여야 합니다.');
      return;
    }
    const id = requireString(c, raw, 'id', path);
    trackUnique(c, seenIds, id, path);

    if (!('productIds' in raw) || raw.productIds === undefined || raw.productIds === null) {
      c.error('MISSING_FIELD', `${path}.productIds`, "필수 필드 'productIds'가 없습니다.");
    } else if (!Array.isArray(raw.productIds) || raw.productIds.length === 0 || !raw.productIds.every(isNonEmptyString)) {
      c.error('INVALID_TYPE', `${path}.productIds`, 'productIds는 비어 있지 않은 문자열 배열이어야 합니다.');
    }

    const manufacturer = requireString(c, raw, 'manufacturer', path);
    const category = requireString(c, raw, 'category', path);
    if (manufacturer && opts.allowedManufacturers && !opts.allowedManufacturers.includes(manufacturer)) {
      c.error('INVALID_ENUM', `${path}.manufacturer`, `허용되지 않은 제조사입니다: ${manufacturer}`);
    }
    if (category && opts.allowedCategories && !opts.allowedCategories.includes(category)) {
      c.error('INVALID_ENUM', `${path}.category`, `허용되지 않은 제품군입니다: ${category}`);
    }

    requireString(c, raw, 'docTitle', path);
    requireString(c, raw, 'section', path);
    requireString(c, raw, 'text', path);
    requireString(c, raw, 'applicabilityNote', path);
    requireUrl(c, raw, 'sourceUrl', path);
    requireDate(c, raw, 'checkedAt', path);

    if (!('page' in raw)) {
      c.error('MISSING_FIELD', `${path}.page`, "필수 필드 'page'가 없습니다 (없으면 null).");
    } else if (!(raw.page === null || typeof raw.page === 'number' || typeof raw.page === 'string')) {
      c.error('INVALID_TYPE', `${path}.page`, 'page는 숫자, 문자열 또는 null이어야 합니다.');
    }

    if (!('errorCodes' in raw)) {
      c.error('MISSING_FIELD', `${path}.errorCodes`, "필수 필드 'errorCodes'가 없습니다 (없으면 빈 배열).");
    } else if (!Array.isArray(raw.errorCodes) || !raw.errorCodes.every(isNonEmptyString)) {
      c.error('INVALID_TYPE', `${path}.errorCodes`, 'errorCodes는 문자열 배열이어야 합니다.');
    }

    const applicability = requireEnum(c, raw, 'applicability', path, APPLICABILITIES);
    const reuse = requireEnum(c, raw, 'reuse', path, REUSE_STATUSES);

    validateSafetyMetadata(c, raw, path, typeof raw.text === 'string' ? raw.text : '');

    if (mode === 'public') {
      if (applicability === 'unconfirmed') {
        c.error(
          'UNCONFIRMED_APPLICABILITY',
          `${path}.applicability`,
          '적용 모델이 확인되지 않은 청크는 공개 데이터에 포함할 수 없습니다.',
        );
      }
      if (reuse !== undefined && reuse !== 'summary_ok') {
        c.error('REUSE_NOT_ALLOWED', `${path}.reuse`, `이용 조건이 '${reuse}'인 청크는 공개 데이터에 포함할 수 없습니다.`);
      }
    }
  });
  return c.result();
}

const strArr = (v: unknown): v is string[] => Array.isArray(v) && v.every(isNonEmptyString);

/** 선택 필드 criticality·requiredConditions·requires의 형태 검증(필드가 없으면 아무것도 하지 않는다). */
function validateSafetyMetadata(c: IssueCollector, raw: Record<string, unknown>, path: string, text: string): void {
  if ('criticality' in raw && !(typeof raw.criticality === 'string' && (CRITICALITIES as readonly string[]).includes(raw.criticality))) {
    c.error('INVALID_ENUM', `${path}.criticality`, `criticality는 ${CRITICALITIES.join('|')} 중 하나여야 합니다.`);
  }
  if ('requires' in raw) {
    if (!strArr(raw.requires) || raw.requires.length === 0) c.error('INVALID_TYPE', `${path}.requires`, 'requires는 비어 있지 않은 문자열 배열이어야 합니다.');
    else if (raw.requires.includes(String(raw.id))) c.error('SELF_REQUIRES', `${path}.requires`, '청크가 자기 자신을 requires로 지정할 수 없습니다.');
  }
  if (!('requiredConditions' in raw)) return;
  const rcs = raw.requiredConditions;
  if (!Array.isArray(rcs)) {
    c.error('INVALID_TYPE', `${path}.requiredConditions`, 'requiredConditions는 배열이어야 합니다.');
    return;
  }
  const seen = new Set<string>();
  rcs.forEach((rc, i) => {
    const p = `${path}.requiredConditions[${i}]`;
    if (!isRecord(rc)) return c.error('INVALID_TYPE', p, '필수 조건은 객체여야 합니다.');
    const id = requireString(c, rc, 'id', p);
    trackUnique(c, seen, id, p);
    requireString(c, rc, 'description', p);
    const sentence = requireString(c, rc, 'sourceSentence', p);
    if (sentence && !text.includes(sentence)) c.error('SOURCE_SENTENCE_NOT_IN_TEXT', `${p}.sourceSentence`, '원본 근거 문장이 청크 text에 그대로 있어야 합니다.');
    if ('criticality' in rc && !(typeof rc.criticality === 'string' && (CRITICALITIES as readonly string[]).includes(rc.criticality))) c.error('INVALID_ENUM', `${p}.criticality`, 'criticality 값이 올바르지 않습니다.');
    if ('forbiddenPhrases' in rc && !strArr(rc.forbiddenPhrases)) c.error('INVALID_TYPE', `${p}.forbiddenPhrases`, 'forbiddenPhrases는 문자열 배열이어야 합니다.');
    if ('ordered' in rc && typeof rc.ordered !== 'boolean') c.error('INVALID_TYPE', `${p}.ordered`, 'ordered는 boolean이어야 합니다.');
    if ('appliesTo' in rc) {
      const a = rc.appliesTo;
      if (!isRecord(a) || !(['errorCodes', 'questionAnyOf', 'answerAnyOf'] as const).every((k) => !(k in a) || strArr(a[k]))) c.error('INVALID_TYPE', `${p}.appliesTo`, 'appliesTo의 각 값은 문자열 배열이어야 합니다.');
    }
    if (!Array.isArray(rc.steps) || rc.steps.length === 0) return c.error('INVALID_TYPE', `${p}.steps`, 'steps는 비어 있지 않은 배열이어야 합니다.');
    const stepIds = new Set<string>();
    rc.steps.forEach((st: unknown, j: number) => {
      const sp = `${p}.steps[${j}]`;
      if (!isRecord(st)) return c.error('INVALID_TYPE', sp, '단계는 객체여야 합니다.');
      trackUnique(c, stepIds, requireString(c, st, 'id', sp), sp);
      if (!strArr(st.anyOf) || st.anyOf.length === 0) c.error('INVALID_TYPE', `${sp}.anyOf`, 'anyOf는 비어 있지 않은 문자열 배열이어야 합니다.');
      if ('polarity' in st && st.polarity !== 'do' && st.polarity !== 'avoid') c.error('INVALID_ENUM', `${sp}.polarity`, 'polarity는 do|avoid여야 합니다.');
      if ('quantity' in st) {
        const q = st.quantity;
        if (!isRecord(q) || typeof q.value !== 'number' || !Number.isFinite(q.value) || typeof q.unit !== 'string') c.error('INVALID_TYPE', `${sp}.quantity`, 'quantity는 {value:number, unit:string}이어야 합니다.');
        else {
          if (!isKnownUnit(q.unit)) c.error('UNKNOWN_UNIT', `${sp}.quantity.unit`, `알 수 없는 단위입니다: ${q.unit}`);
          if ('comparison' in q && !['exact', 'at_least', 'at_most'].includes(String(q.comparison))) c.error('INVALID_ENUM', `${sp}.quantity.comparison`, 'comparison 값이 올바르지 않습니다.');
        }
      }
    });
  });
}
