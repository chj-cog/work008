import type { ValidationResult } from '../../types';
import {
  IssueCollector,
  isIsoDateTime,
  isNonEmptyString,
  isRecord,
  requireString,
} from './primitives';

/** vectors.json 형태 검증 (docs/data.md §4). 청크 연결·해시 검사는 validateDataset에서 한다. */
export function validateVectorStoreShape(value: unknown): ValidationResult {
  const c = new IssueCollector();
  if (!isRecord(value)) {
    c.error('INVALID_TYPE', 'vectors', 'vectors.json은 객체여야 합니다.');
    return c.result();
  }
  if (!('meta' in value)) c.error('MISSING_FIELD', 'vectors.meta', "필수 필드 'meta'가 없습니다 (빈 상태는 null).");
  if (!('vectors' in value)) c.error('MISSING_FIELD', 'vectors.vectors', "필수 필드 'vectors'가 없습니다.");
  if (!('meta' in value) || !('vectors' in value)) return c.result();

  let dimension: number | undefined;
  const meta = value.meta;
  if (meta !== null) {
    if (!isRecord(meta)) {
      c.error('INVALID_TYPE', 'vectors.meta', 'meta는 객체 또는 null이어야 합니다.');
    } else {
      requireString(c, meta, 'embeddingModel', 'vectors.meta');
      requireString(c, meta, 'chunksHash', 'vectors.meta');
      if (!isIsoDateTime(meta.createdAt)) {
        c.error('INVALID_VALUE', 'vectors.meta.createdAt', 'createdAt은 유효한 날짜·시각 문자열이어야 합니다.');
      }
      if (typeof meta.normalize !== 'boolean') {
        c.error('INVALID_TYPE', 'vectors.meta.normalize', 'normalize는 boolean이어야 합니다.');
      }
      for (const key of ['prefixDoc', 'prefixQuery'] as const) {
        if (typeof meta[key] !== 'string') {
          c.error('INVALID_TYPE', `vectors.meta.${key}`, `${key}는 문자열이어야 합니다 (없으면 빈 문자열).`);
        }
      }
      if (typeof meta.dimension !== 'number' || !Number.isInteger(meta.dimension) || meta.dimension <= 0) {
        c.error('INVALID_VALUE', 'vectors.meta.dimension', 'dimension은 양의 정수여야 합니다.');
      } else {
        dimension = meta.dimension;
      }
    }
  }

  if (!isRecord(value.vectors)) {
    c.error('INVALID_TYPE', 'vectors.vectors', 'vectors는 chunkId → 숫자 배열 객체여야 합니다.');
    return c.result();
  }
  for (const [chunkId, vec] of Object.entries(value.vectors)) {
    const path = `vectors.vectors[${chunkId}]`;
    if (!isNonEmptyString(chunkId)) continue;
    if (!Array.isArray(vec) || !vec.every((n) => typeof n === 'number')) {
      c.error('INVALID_TYPE', path, '벡터는 숫자 배열이어야 합니다.');
      continue;
    }
    if (!vec.every((n) => Number.isFinite(n))) {
      c.error('VECTOR_INVALID_VALUE', path, '벡터에 NaN/Infinity가 포함되어 있습니다.');
    }
    if (dimension !== undefined && vec.length !== dimension) {
      c.error('VECTOR_DIMENSION_MISMATCH', path, `벡터 길이 ${vec.length}가 meta.dimension ${dimension}과 다릅니다.`);
    }
  }
  return c.result();
}
