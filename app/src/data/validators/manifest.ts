import { SUPPORTED_SCHEMA_VERSION, type ValidationResult } from '../../types';
import { IssueCollector, isIsoDateTime, isRecord, requireString } from './primitives';

/** manifest 경로는 같은 데이터 폴더 안의 상대 경로만 허용한다 (외부 URL·상위 경로 차단). */
export function isSafeRelativePath(p: string): boolean {
  if (p.length === 0 || p.startsWith('/') || p.startsWith('\\')) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(p)) return false;
  return !p.split(/[\\/]/).includes('..');
}

/** manifest.json 형태 검증. 파일 내용과의 대조(개수·해시)는 validateDataset에서 한다. */
export function validateManifestShape(value: unknown): ValidationResult {
  const c = new IssueCollector();
  if (!isRecord(value)) {
    c.error('INVALID_TYPE', 'manifest', 'manifest는 객체여야 합니다.');
    return c.result();
  }
  if (value.schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
    c.error(
      'UNSUPPORTED_SCHEMA_VERSION',
      'manifest.schemaVersion',
      `지원하는 schemaVersion은 ${SUPPORTED_SCHEMA_VERSION}입니다: ${String(value.schemaVersion)}`,
    );
  }
  if (!isIsoDateTime(value.generatedAt)) {
    c.error('INVALID_VALUE', 'manifest.generatedAt', 'generatedAt은 유효한 날짜·시각 문자열이어야 합니다.');
  }
  requireString(c, value, 'chunksHash', 'manifest');

  if (!isRecord(value.files)) {
    c.error('MISSING_FIELD', 'manifest.files', "필수 필드 'files'가 없습니다.");
  } else {
    for (const key of ['products', 'chunks', 'vectors'] as const) {
      const p = requireString(c, value.files, key, 'manifest.files');
      if (p !== undefined && !isSafeRelativePath(p)) {
        c.error('INVALID_VALUE', `manifest.files.${key}`, `데이터 폴더 안의 상대 경로여야 합니다: ${p}`);
      }
    }
  }

  if (!isRecord(value.counts)) {
    c.error('MISSING_FIELD', 'manifest.counts', "필수 필드 'counts'가 없습니다.");
  } else {
    for (const key of ['products', 'chunks', 'vectors'] as const) {
      const n = value.counts[key];
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) {
        c.error('INVALID_VALUE', `manifest.counts.${key}`, `counts.${key}는 0 이상의 정수여야 합니다.`);
      }
    }
  }
  return c.result();
}
