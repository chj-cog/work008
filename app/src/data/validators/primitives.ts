import type { IssueCode, IssueSeverity, ValidationIssue, ValidationResult } from '../../types';

export class IssueCollector {
  readonly issues: ValidationIssue[] = [];

  add(severity: IssueSeverity, code: IssueCode, path: string, message: string): void {
    this.issues.push({ severity, code, path, message });
  }
  error(code: IssueCode, path: string, message: string): void {
    this.add('error', code, path, message);
  }
  warn(code: IssueCode, path: string, message: string): void {
    this.add('warning', code, path, message);
  }
  merge(other: readonly ValidationIssue[]): void {
    this.issues.push(...other);
  }
  result(): ValidationResult {
    return { ok: !this.issues.some((i) => i.severity === 'error'), issues: [...this.issues] };
  }
}

export type UnknownRecord = Record<string, unknown>;

export function isRecord(v: unknown): v is UnknownRecord {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

export function isDateString(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export function isIsoDateTime(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && !Number.isNaN(Date.parse(v));
}

export function isHttpUrl(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isOneOf<T extends string>(v: unknown, values: readonly T[]): v is T {
  return typeof v === 'string' && (values as readonly string[]).includes(v);
}

/** 필수 문자열 필드 검사. 누락이면 MISSING_FIELD, 타입/빈 값이면 INVALID_TYPE. */
export function requireString(c: IssueCollector, obj: UnknownRecord, key: string, path: string): string | undefined {
  if (!(key in obj) || obj[key] === undefined || obj[key] === null) {
    c.error('MISSING_FIELD', `${path}.${key}`, `필수 필드 '${key}'가 없습니다.`);
    return undefined;
  }
  const v = obj[key];
  if (!isNonEmptyString(v)) {
    c.error('INVALID_TYPE', `${path}.${key}`, `'${key}'는 비어 있지 않은 문자열이어야 합니다.`);
    return undefined;
  }
  return v;
}

export function requireDate(c: IssueCollector, obj: UnknownRecord, key: string, path: string): void {
  if (!(key in obj) || obj[key] === undefined || obj[key] === null) {
    c.error('MISSING_FIELD', `${path}.${key}`, `필수 필드 '${key}'가 없습니다.`);
    return;
  }
  if (!isDateString(obj[key])) {
    c.error('INVALID_VALUE', `${path}.${key}`, `'${key}'는 YYYY-MM-DD 형식의 유효한 날짜여야 합니다.`);
  }
}

export function requireUrl(c: IssueCollector, obj: UnknownRecord, key: string, path: string): void {
  if (!(key in obj) || obj[key] === undefined || obj[key] === null) {
    c.error('MISSING_FIELD', `${path}.${key}`, `필수 필드 '${key}'가 없습니다.`);
    return;
  }
  if (!isHttpUrl(obj[key])) {
    c.error('INVALID_VALUE', `${path}.${key}`, `'${key}'는 http(s) URL이어야 합니다.`);
  }
}

export function requireEnum<T extends string>(
  c: IssueCollector,
  obj: UnknownRecord,
  key: string,
  path: string,
  values: readonly T[],
  code: IssueCode = 'INVALID_ENUM',
): T | undefined {
  if (!(key in obj) || obj[key] === undefined || obj[key] === null) {
    c.error('MISSING_FIELD', `${path}.${key}`, `필수 필드 '${key}'가 없습니다.`);
    return undefined;
  }
  if (!isOneOf(obj[key], values)) {
    c.error(code, `${path}.${key}`, `'${key}'는 ${values.join(' | ')} 중 하나여야 합니다.`);
    return undefined;
  }
  return obj[key] as T;
}

/** 중복 ID 검사. 이미 본 ID면 DUPLICATE_ID. */
export function trackUnique(c: IssueCollector, seen: Set<string>, id: string | undefined, path: string): void {
  if (id === undefined) return;
  if (seen.has(id)) c.error('DUPLICATE_ID', `${path}.id`, `중복된 ID입니다: ${id}`);
  else seen.add(id);
}
