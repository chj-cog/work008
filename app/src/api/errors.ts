/**
 * API 오류 모델 (docs/api.md §9). 모든 실패는 ApiError로 구조화된다.
 * 오류 메시지·detail에는 API 키, Authorization 헤더, 요청 본문을 넣지 않는다(redact).
 */
export type ApiErrorCode =
  | 'invalid_url' // 잘못된 API 주소
  | 'invalid_options' // 잘못된 클라이언트 설정
  | 'network' // 네트워크 연결 실패(오프라인, 터널 종료, CORS 차단은 브라우저에서 구분 불가)
  | 'auth' // 401 / 403
  | 'not_found' // 404 (모델 또는 경로)
  | 'bad_request' // 400 (잘못된/미지원 요청 옵션 포함)
  | 'rate_limited' // 429
  | 'server_error' // 5xx
  | 'http_error' // 그 밖의 비정상 HTTP 상태
  | 'timeout' // 요청 시간 초과
  | 'aborted' // 사용자 취소
  | 'unexpected_content' // HTML 등 예상하지 못한 응답 형식
  | 'stream_interrupted' // SSE 응답이 [DONE] 없이 끊김
  | 'parse_error' // JSON 파싱 실패
  | 'empty_response' // content가 null/빈 문자열 (예: reasoning만 존재)
  | 'truncated'; // finish_reason이 length 등으로 잘림

const RETRYABLE: ReadonlySet<ApiErrorCode> = new Set(['network', 'timeout', 'rate_limited', 'server_error', 'stream_interrupted']);

export interface ApiErrorInit {
  status?: number | null;
  detail?: string | null;
  param?: string | null;
  hint?: string | null;
  retryAfterMs?: number | null;
  cause?: unknown;
}

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  /** HTTP 상태 코드 (응답 전 실패면 null) */
  readonly status: number | null;
  /** 서버가 보낸 오류 메시지(민감 정보 제거·길이 제한) */
  readonly detail: string | null;
  /** 서버가 문제로 지목한 요청 파라미터(예: model) */
  readonly param: string | null;
  /** 사용자에게 보여 줄 조치 안내 */
  readonly hint: string | null;
  readonly retryAfterMs: number | null;
  /** 같은 요청을 다시 보내면 성공할 가능성이 있는 종류인지(자동 재시도 허용을 뜻하지 않는다) */
  readonly retryable: boolean;
  /** 하위 원인의 종류(예외 이름·오류 코드만). 메시지는 주소·IP를 담을 수 있어 기록하지 않는다. */
  readonly causeInfo: { name: string | null; code: string | null; nestedCode: string | null } | null;

  constructor(code: ApiErrorCode, message: string, init: ApiErrorInit = {}) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = 'ApiError';
    this.code = code;
    this.status = init.status ?? null;
    this.detail = init.detail ?? null;
    this.param = init.param ?? null;
    this.hint = init.hint ?? null;
    this.retryAfterMs = init.retryAfterMs ?? null;
    this.retryable = RETRYABLE.has(code);
    this.causeInfo = describeCause(init.cause);
  }
}

/** 예외의 이름·code(및 한 단계 아래 cause의 code)만 뽑는다. 메시지·주소·본문은 읽지 않는다. */
export function describeCause(c: unknown): { name: string | null; code: string | null; nestedCode: string | null } | null {
  if (c === undefined || c === null || typeof c !== 'object') return null;
  const pick = (o: unknown, k: string): string | null => {
    const v = o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : null;
    return typeof v === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(v) ? v : null;
  };
  const nested = (c as { cause?: unknown }).cause;
  return { name: pick(c, 'name'), code: pick(c, 'code'), nestedCode: pick(nested, 'code') };
}

export function isApiError(e: unknown): e is ApiError {
  return e instanceof ApiError;
}

const MAX_DETAIL = 300;

/** 서버 메시지·URL에서 API 키·Bearer 토큰·쿼리 문자열을 제거하고 길이를 제한한다. */
export function redact(text: string, apiKey = ''): string {
  let out = text;
  if (apiKey.length >= 3) out = out.split(apiKey).join('[redacted]');
  out = out
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[redacted]')
    .replace(/([?&][A-Za-z0-9_.-]+=)[^\s&"']+/g, '$1[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  return out.length > MAX_DETAIL ? `${out.slice(0, MAX_DETAIL)}…` : out;
}

const UNSUPPORTED_OPTION = /chat_template_kwargs|enable_thinking|response_format|stream_options|json_object|max_tokens|temperature/i;

interface ServerErrorBody {
  message: string | null;
  param: string | null;
  code: string | number | null;
  type: string | null;
}

/** vLLM/OpenAI 계열 오류 본문 형태를 모두 허용해 파싱한다. 해석 불가면 null. */
export function parseServerError(body: unknown): ServerErrorBody | null {
  if (typeof body !== 'object' || body === null) return null;
  const o = body as Record<string, unknown>;
  const inner = typeof o.error === 'object' && o.error !== null ? (o.error as Record<string, unknown>) : o;
  const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  const message = str(inner.message) ?? str(o.detail) ?? str(o.message) ?? (typeof o.error === 'string' ? o.error : null);
  if (message === null && !('error' in o)) return null;
  const code = typeof inner.code === 'string' || typeof inner.code === 'number' ? inner.code : null;
  return { message, param: str(inner.param), code, type: str(inner.type) };
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const secs = Number(value);
  return Number.isFinite(secs) && secs >= 0 ? Math.round(secs * 1000) : null;
}

/** HTTP 상태와 (이미 파싱된) 오류 본문으로 ApiError를 만든다. */
export function errorFromStatus(status: number, body: unknown, ctx: { apiKey: string; retryAfter?: string | null }): ApiError {
  const parsed = parseServerError(body);
  const detail = parsed?.message ? redact(parsed.message, ctx.apiKey) : null;
  const param = parsed?.param ?? null;
  const base = { status, detail, param };

  if (status === 401 || status === 403) {
    return new ApiError('auth', status === 401 ? 'API 키가 없거나 올바르지 않습니다(401).' : '접근이 거부되었습니다(403).', {
      ...base,
      hint: 'API 키(설정)와 서버의 접근 제어를 확인하세요.',
    });
  }
  if (status === 404) {
    const isModel = param === 'model' || (parsed?.message ? /model/i.test(parsed.message) : false);
    return new ApiError(
      'not_found',
      isModel ? '모델을 찾을 수 없습니다(404).' : '요청 경로를 찾을 수 없습니다(404).',
      {
        ...base,
        hint: isModel ? '모델명이 서버의 모델 목록과 일치하는지 확인하세요.' : 'API 주소가 올바른지, 주소 끝이 /v1인지 확인하세요.',
      },
    );
  }
  if (status === 400) {
    const unsupported = parsed?.message ? UNSUPPORTED_OPTION.exec(parsed.message)?.[0] ?? (param && UNSUPPORTED_OPTION.exec(param)?.[0]) : null;
    return new ApiError('bad_request', '서버가 요청 옵션을 거부했습니다(400).', {
      ...base,
      hint: unsupported
        ? `서버가 '${unsupported}' 옵션을 지원하지 않을 수 있습니다. 설정에서 서버 종류나 추가 옵션을 조정하세요.`
        : '요청 옵션(모델명, 길이, 형식)을 확인하세요.',
    });
  }
  if (status === 429) {
    return new ApiError('rate_limited', '요청이 너무 많습니다(429).', {
      ...base,
      retryAfterMs: parseRetryAfter(ctx.retryAfter ?? null),
      hint: '잠시 후 다시 시도하세요.',
    });
  }
  if (status >= 500) {
    return new ApiError('server_error', `서버 오류가 발생했습니다(${status}).`, { ...base, hint: '서버(Colab/vLLM)와 터널이 정상인지 확인하세요.' });
  }
  return new ApiError('http_error', `예상하지 못한 HTTP 상태입니다(${status}).`, base);
}

/** 200 응답 본문 또는 SSE 안의 error 객체를 ApiError로 변환한다. */
export function errorFromBodyObject(body: unknown, ctx: { apiKey: string; status: number | null }): ApiError {
  const parsed = parseServerError(body);
  const numeric = typeof parsed?.code === 'number' ? parsed.code : null;
  if (numeric !== null && numeric >= 400) return errorFromStatus(numeric, body, { apiKey: ctx.apiKey });
  return new ApiError('server_error', '서버가 오류를 반환했습니다.', {
    status: ctx.status,
    detail: parsed?.message ? redact(parsed.message, ctx.apiKey) : null,
    param: parsed?.param ?? null,
  });
}
