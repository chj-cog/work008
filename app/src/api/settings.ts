import { IssueCollector, isNonEmptyString } from '../data/validators/primitives';
import type { ApiSettings, ValidationResult } from '../types';

/**
 * 사용자가 입력한 주소를 Base URL(`.../v1`)로 정규화한다 (docs/api.md §1).
 * - 앞뒤 공백 제거, 프로토콜이 없으면 https:// 를 붙인다.
 * - 끝 슬래시와 중복된 `/v1`을 정리해 정확히 한 번의 `/v1`로 끝나게 한다.
 * - 쿼리·해시는 버린다.
 * 빈 값이거나 http(s) URL이 아니면 null.
 */
export function normalizeBaseUrl(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed.length === 0) return null;
  const withProtocol = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withProtocol);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.hostname.length === 0) return null;
  let path = url.pathname.replace(/\/+$/, '');
  while (path.endsWith('/v1')) path = path.slice(0, -3).replace(/\/+$/, '');
  return `${url.origin}${path}/v1`;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export interface ApiSettingsDefaults {
  defaultBaseUrl: string;
  defaultModel: string;
}

export function createDefaultApiSettings(defaults: ApiSettingsDefaults): ApiSettings {
  return {
    baseUrl: normalizeBaseUrl(defaults.defaultBaseUrl) ?? '',
    model: defaults.defaultModel,
    apiKey: '',
  };
}

/** 설정이 요청을 보낼 수 있는 상태인지(주소와 모델명이 있는지). 연결 여부와는 별개. */
export function isApiConfigured(settings: ApiSettings): boolean {
  return normalizeBaseUrl(settings.baseUrl) !== null && isNonEmptyString(settings.model);
}

/** 사용자 입력 검증. 통과하면 정규화된 설정을 함께 돌려준다. */
export function validateApiSettings(input: ApiSettings): ValidationResult & { normalized: ApiSettings | null } {
  const c = new IssueCollector();
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  if (baseUrl === null) {
    c.error('INVALID_VALUE', 'baseUrl', 'API 주소는 http(s) URL이어야 합니다.');
  } else if (baseUrl.startsWith('http://') && !LOCAL_HOSTS.has(new URL(baseUrl).hostname)) {
    c.warn('INSECURE_URL', 'baseUrl', 'http 주소입니다. 외부 서버는 https(ngrok HTTPS 주소) 사용을 권장합니다.');
  }
  if (!isNonEmptyString(input.model)) {
    c.error('INVALID_VALUE', 'model', '모델명을 입력하세요.');
  }
  if (typeof input.apiKey !== 'string') {
    c.error('INVALID_TYPE', 'apiKey', 'API 키는 문자열이어야 합니다 (없으면 빈 문자열).');
  }
  const result = c.result();
  return {
    ...result,
    normalized: result.ok && baseUrl !== null ? { baseUrl, model: input.model.trim(), apiKey: input.apiKey } : null,
  };
}
