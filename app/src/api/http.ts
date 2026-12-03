import { ApiError, errorFromStatus, redact } from './errors';

/**
 * 호출 단위 취소·타임아웃 관리.
 * - 사용자 signal과 타임아웃을 하나의 AbortController로 합치고, 어느 쪽이 원인인지 기록한다.
 * - 타임아웃은 "무활동 시간"이다: touch()가 호출될 때마다 다시 시작한다(스트리밍 청크 수신 시).
 */
export class Call {
  private readonly controller = new AbortController();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private onUserAbort: (() => void) | null = null;
  timedOut = false;
  userAborted = false;
  readonly aborted: Promise<void>;
  readonly signal: AbortSignal;

  constructor(
    private readonly userSignal: AbortSignal | undefined,
    private readonly timeoutMs: number,
  ) {
    this.signal = this.controller.signal;
    this.aborted = new Promise<void>((resolve) => this.signal.addEventListener('abort', () => resolve(), { once: true }));
    if (userSignal) {
      if (userSignal.aborted) {
        this.userAborted = true;
        this.controller.abort();
      } else {
        this.onUserAbort = () => {
          this.userAborted = true;
          this.controller.abort();
        };
        userSignal.addEventListener('abort', this.onUserAbort, { once: true });
      }
    }
    this.touch();
  }

  /** 타임아웃 재시작 */
  touch(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    if (this.signal.aborted) return;
    this.timer = setTimeout(() => {
      this.timedOut = true;
      this.controller.abort();
    }, this.timeoutMs);
  }

  /** 호출 종료 시 타이머·리스너 정리 */
  finish(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (this.userSignal && this.onUserAbort) this.userSignal.removeEventListener('abort', this.onUserAbort);
  }

  /** 취소·타임아웃이 원인이면 해당 ApiError, 아니면 null */
  abortError(): ApiError | null {
    if (this.userAborted) return abortedError();
    if (this.timedOut) return timeoutError(this.timeoutMs);
    return null;
  }
}

export function abortedError(): ApiError {
  return new ApiError('aborted', '사용자가 요청을 취소했습니다.', {
    hint: '클라이언트 요청만 중단되었습니다. 서버 쪽 생성이 즉시 멈췄는지는 확인되지 않습니다.',
  });
}

export function timeoutError(ms: number): ApiError {
  return new ApiError('timeout', `응답 시간(${Math.round(ms / 1000)}초)이 초과되었습니다.`, {
    hint: '서버가 켜져 있는지, 터널이 살아 있는지 확인하세요. 모델이 느리면 timeout 설정을 늘리세요.',
  });
}

/** fetch가 던진 예외를 ApiError로 변환 (원인: 취소 > 타임아웃 > 네트워크) */
export function mapFetchError(e: unknown, call: Call): ApiError {
  const a = call.abortError();
  if (a) return a;
  if (e instanceof ApiError) return e;
  return new ApiError('network', '서버에 연결하지 못했습니다.', {
    hint: '주소, 인터넷 연결, 서버/터널 실행 여부를 확인하세요. 브라우저는 CORS 차단과 연결 실패를 구분해 알려주지 않습니다.',
    cause: e,
  });
}

function looksLikeHtml(contentType: string | null, text: string): boolean {
  if (contentType && /text\/html/i.test(contentType)) return true;
  return /^\s*<(!doctype|html|head|body)/i.test(text);
}

export function unexpectedContentError(status: number | null): ApiError {
  return new ApiError('unexpected_content', 'JSON이 아닌 응답(HTML 등)을 받았습니다.', {
    status,
    hint: 'ngrok 경고 페이지이거나 API 주소가 서버의 API 경로가 아닐 수 있습니다. 주소 끝이 /v1인지, ngrok-skip-browser-warning 헤더가 적용되는지 확인하세요.',
  });
}

/** 비정상 HTTP 응답 → ApiError (본문은 읽되 키·쿼리는 제거, 원문 HTML은 담지 않는다) */
export async function errorFromResponse(res: Response, apiKey: string): Promise<ApiError> {
  let text = '';
  try {
    text = await res.text();
  } catch {
    // 본문을 못 읽어도 상태 코드로 오류를 만든다
  }
  if (looksLikeHtml(res.headers.get('content-type'), text)) {
    const err = errorFromStatus(res.status, null, { apiKey, retryAfter: res.headers.get('retry-after') });
    // HTML이 오면 상태보다 형식 문제를 먼저 알린다 (404 HTML은 경로 오류 안내를 유지)
    return res.status === 404 || res.status >= 500 ? err : unexpectedContentError(res.status);
  }
  let body: unknown;
  try {
    body = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    body = { message: redact(text, apiKey) };
  }
  return errorFromStatus(res.status, body, { apiKey, retryAfter: res.headers.get('retry-after') });
}

/** 성공 응답의 JSON 본문 읽기. HTML이면 unexpected_content, 파싱 실패면 parse_error. */
export async function readJsonBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (looksLikeHtml(res.headers.get('content-type'), text)) throw unexpectedContentError(res.status);
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new ApiError('parse_error', '서버 응답을 JSON으로 해석하지 못했습니다.', { status: res.status, cause: e });
  }
}
