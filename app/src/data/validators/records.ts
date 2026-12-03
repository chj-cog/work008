import {
  FEEDBACK_RATINGS,
  MESSAGE_STATUSES,
  RESPONSE_TYPES,
  type ValidationResult,
} from '../../types';
import {
  IssueCollector,
  isIsoDateTime,
  isNonEmptyString,
  isOneOf,
  isRecord,
  requireEnum,
  requireString,
} from './primitives';

function requireDateTime(c: IssueCollector, obj: Record<string, unknown>, key: string, path: string): void {
  if (!(key in obj) || obj[key] == null) {
    c.error('MISSING_FIELD', `${path}.${key}`, `필수 필드 '${key}'가 없습니다.`);
  } else if (!isIsoDateTime(obj[key])) {
    c.error('INVALID_VALUE', `${path}.${key}`, `'${key}'는 유효한 날짜·시각 문자열이어야 합니다.`);
  }
}

function optionalStringArray(c: IssueCollector, obj: Record<string, unknown>, key: string, path: string): void {
  const v = obj[key];
  if (v !== undefined && !(Array.isArray(v) && v.every(isNonEmptyString))) {
    c.error('INVALID_TYPE', `${path}.${key}`, `${key}는 문자열 배열이어야 합니다.`);
  }
}

export function validateChatMessage(value: unknown): ValidationResult {
  const c = new IssueCollector();
  const path = 'message';
  if (!isRecord(value)) {
    c.error('INVALID_TYPE', path, '메시지는 객체여야 합니다.');
    return c.result();
  }
  requireString(c, value, 'id', path);
  requireString(c, value, 'conversationId', path);
  requireString(c, value, 'productId', path);
  requireString(c, value, 'content', path);
  requireEnum(c, value, 'role', path, ['user', 'assistant'] as const);
  requireDateTime(c, value, 'createdAt', path);
  if (value.status !== undefined && !isOneOf(value.status, MESSAGE_STATUSES)) {
    c.error('INVALID_ENUM', `${path}.status`, `status는 ${MESSAGE_STATUSES.join(' | ')} 중 하나여야 합니다.`);
  }
  if (value.responseType !== undefined && !isOneOf(value.responseType, RESPONSE_TYPES)) {
    c.error('INVALID_ENUM', `${path}.responseType`, `responseType은 ${RESPONSE_TYPES.join(' | ')} 중 하나여야 합니다.`);
  }
  optionalStringArray(c, value, 'retrievedChunkIds', path);
  optionalStringArray(c, value, 'citedChunkIds', path);
  return c.result();
}

export function validateJudgeResult(value: unknown): ValidationResult {
  const c = new IssueCollector();
  const path = 'judge';
  if (!isRecord(value)) {
    c.error('INVALID_TYPE', path, '판정 결과는 객체여야 합니다.');
    return c.result();
  }
  requireString(c, value, 'messageId', path);
  requireString(c, value, 'model', path);
  requireDateTime(c, value, 'judgedAt', path);
  const status = requireEnum(c, value, 'status', path, ['ok', 'judge_error'] as const);
  if (status === 'ok') {
    for (const key of ['grounded', 'correct', 'appropriate', 'safety'] as const) {
      if (typeof value[key] !== 'boolean') {
        c.error('INVALID_TYPE', `${path}.${key}`, `${key}는 boolean이어야 합니다.`);
      }
    }
    requireString(c, value, 'reason', path);
  } else if (status === 'judge_error') {
    requireString(c, value, 'error', path);
  }
  return c.result();
}

export function validateUserFeedback(value: unknown): ValidationResult {
  const c = new IssueCollector();
  const path = 'feedback';
  if (!isRecord(value)) {
    c.error('INVALID_TYPE', path, '피드백은 객체여야 합니다.');
    return c.result();
  }
  requireString(c, value, 'id', path);
  requireString(c, value, 'messageId', path);
  requireEnum(c, value, 'rating', path, FEEDBACK_RATINGS);
  requireDateTime(c, value, 'createdAt', path);
  if (value.comment !== undefined && typeof value.comment !== 'string') {
    c.error('INVALID_TYPE', `${path}.comment`, 'comment는 문자열이어야 합니다.');
  }
  return c.result();
}
