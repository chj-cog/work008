import type {
  ApiMetrics,
  ChatClient,
  CompletionResult,
  ConnectionCheck,
  JsonResult,
  LlmMessage,
  LlmRequestOptions,
  StreamEvent,
  StreamResult,
  TokenUsage,
} from './client';
import { ApiError, errorFromBodyObject, isApiError, redact } from './errors';
import { Call, errorFromResponse, mapFetchError, readJsonBody, unexpectedContentError } from './http';
import { buildChatBody, buildHeaders, type ApiClientConfig, type FetchLike, type RequestKind } from './options';
import { SseParser } from './sse';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function parseUsage(v: unknown): TokenUsage | null {
  if (!isObj(v)) return null;
  const u = { promptTokens: num(v.prompt_tokens), completionTokens: num(v.completion_tokens), totalTokens: num(v.total_tokens) };
  return u.promptTokens === null && u.completionTokens === null && u.totalTokens === null ? null : u;
}

/** reasoning 계열 필드(서버·버전마다 이름이 다르다)를 답변과 분리해 읽는다. */
function reasoningOf(o: Obj): string {
  return str(o.reasoning_content) ?? str(o.reasoning) ?? '';
}

/** OpenAI 호환 Chat Completions 클라이언트 (vLLM 기본). docs/api.md */
export class OpenAiCompatibleClient implements ChatClient {
  private readonly fetchFn: FetchLike;
  private readonly now: () => number;

  constructor(private readonly cfg: ApiClientConfig) {
    this.fetchFn = cfg.fetch ?? ((input, init) => fetch(input, init));
    this.now = cfg.now ?? (() => performance.now());
  }

  private metrics(start: number, p: Partial<ApiMetrics> = {}): ApiMetrics {
    return {
      totalMs: Math.max(0, this.now() - start),
      firstTokenMs: null,
      status: null,
      model: null,
      finishReason: null,
      usage: null,
      ...p,
    };
  }

  private async send(path: string, init: { method: 'GET' | 'POST'; kind: RequestKind; body?: Obj }, call: Call): Promise<Response> {
    const req: RequestInit = { method: init.method, headers: buildHeaders(this.cfg, init.kind), signal: call.signal };
    if (init.body) req.body = JSON.stringify(init.body);
    if (call.signal.aborted) throw mapFetchError(null, call); // 이미 취소됨: 요청을 보내지 않는다
    try {
      return await this.fetchFn(`${this.cfg.baseUrl}${path}`, req);
    } catch (e) {
      throw mapFetchError(e, call);
    }
  }

  // ---------- /models ----------

  private async fetchModels(signal: AbortSignal | undefined): Promise<{ models: string[]; metrics: ApiMetrics }> {
    const start = this.now();
    const call = new Call(signal, this.cfg.timeoutMs.check);
    let status: number | null = null;
    try {
      const res = await this.send('/models', { method: 'GET', kind: 'models' }, call);
      status = res.status;
      if (!res.ok) throw await errorFromResponse(res, this.cfg.apiKey);
      const body = await readJsonBody(res).catch((e: unknown) => {
        throw isApiError(e) ? e : mapFetchError(e, call);
      });
      if (isObj(body) && 'error' in body) throw errorFromBodyObject(body, { apiKey: this.cfg.apiKey, status });
      const data = isObj(body) ? body.data : null;
      if (!Array.isArray(data)) throw new ApiError('unexpected_content', '모델 목록 형식이 올바르지 않습니다.', { status });
      const models = data.flatMap((m) => (isObj(m) && typeof m.id === 'string' ? [m.id] : []));
      return { models, metrics: this.metrics(start, { status }) };
    } catch (e) {
      throw this.withMetrics(e, start, status, call);
    } finally {
      call.finish();
    }
  }

  /** 오류에 메트릭을 붙이기 위한 내부 래퍼 (ApiError 자체에는 요청 정보를 넣지 않는다). */
  private withMetrics(e: unknown, start: number, status: number | null, call: Call): MetricsError {
    const err = isApiError(e) ? e : (call.abortError() ?? mapFetchError(e, call));
    return new MetricsError(err, this.metrics(start, { status: err.status ?? status }));
  }

  async listModels(signal?: AbortSignal): Promise<string[]> {
    try {
      return (await this.fetchModels(signal)).models;
    } catch (e) {
      throw unwrap(e);
    }
  }

  async checkConnection(signal?: AbortSignal): Promise<ConnectionCheck> {
    try {
      const { models, metrics } = await this.fetchModels(signal);
      const modelFound = models.includes(this.cfg.model);
      return {
        ok: modelFound,
        models,
        modelFound,
        error: modelFound
          ? null
          : new ApiError('not_found', '서버에 선택한 모델이 없습니다.', {
              status: 200,
              param: 'model',
              hint: `서버 모델 목록: ${models.length > 0 ? models.join(', ') : '(비어 있음)'}. 모델명을 확인하세요.`,
            }),
        metrics,
      };
    } catch (e) {
      const m = e instanceof MetricsError ? e : null;
      return {
        ok: false,
        models: [],
        modelFound: null,
        error: unwrap(e),
        metrics: m?.metrics ?? this.metrics(this.now()),
      };
    }
  }

  // ---------- 비스트리밍 ----------

  private async postJson(
    messages: readonly LlmMessage[],
    options: LlmRequestOptions,
    json: boolean,
  ): Promise<{ text: string; reasoning: string; metrics: ApiMetrics }> {
    const start = this.now();
    const body = buildChatBody(this.cfg, messages, {
      stream: false,
      json,
      ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
      ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
      ...(options.extraBody ? { extraBody: options.extraBody } : {}),
    });
    const call = new Call(options.signal, options.timeoutMs ?? (json ? this.cfg.timeoutMs.json : this.cfg.timeoutMs.generate));
    let status: number | null = null;
    try {
      const res = await this.send('/chat/completions', { method: 'POST', kind: 'json', body }, call);
      status = res.status;
      if (!res.ok) throw await errorFromResponse(res, this.cfg.apiKey);
      const parsed = await readJsonBody(res).catch((e: unknown) => {
        throw isApiError(e) ? e : mapFetchError(e, call);
      });
      if (isObj(parsed) && 'error' in parsed) throw errorFromBodyObject(parsed, { apiKey: this.cfg.apiKey, status });
      const choice = isObj(parsed) && Array.isArray(parsed.choices) ? parsed.choices[0] : undefined;
      if (!isObj(choice) || !isObj(choice.message)) throw new ApiError('unexpected_content', '응답에 choices[0].message가 없습니다.', { status });
      const content = str(choice.message.content);
      const metrics = this.metrics(start, {
        status,
        model: isObj(parsed) ? str(parsed.model) : null,
        finishReason: str(choice.finish_reason),
        usage: isObj(parsed) ? parseUsage(parsed.usage) : null,
      });
      const reasoning = reasoningOf(choice.message);
      if (content === null || content.length === 0) {
        throw new ApiError('empty_response', '답변 본문(content)이 비어 있습니다.', {
          status,
          hint:
            reasoning.length > 0
              ? 'reasoning만 생성되었습니다. enableThinking=false 설정과 maxTokens를 확인하세요.'
              : '서버가 빈 응답을 보냈습니다. 모델·요청 옵션을 확인하세요.',
        });
      }
      return { text: content, reasoning, metrics };
    } catch (e) {
      throw this.withMetrics(e, start, status, call);
    } finally {
      call.finish();
    }
  }

  async complete(messages: LlmMessage[], options: LlmRequestOptions = {}): Promise<CompletionResult> {
    try {
      return await this.postJson(messages, options, false);
    } catch (e) {
      throw unwrap(e);
    }
  }

  async completeJsonResult(messages: LlmMessage[], options: LlmRequestOptions = {}): Promise<JsonResult> {
    let r: { text: string; metrics: ApiMetrics };
    try {
      r = await this.postJson(messages, options, true);
    } catch (e) {
      throw unwrap(e);
    }
    // 종료 사유 확인: length면 JSON이 잘렸을 가능성이 높다 (파싱 실패와 구분)
    if (r.metrics.finishReason === 'length') {
      throw new ApiError('truncated', '응답이 maxTokens 제한으로 잘렸습니다(finish_reason=length).', {
        status: r.metrics.status,
        hint: 'maxTokens를 늘리거나 출력 형식을 줄이세요.',
      });
    }
    let value: unknown;
    try {
      value = JSON.parse(r.text);
    } catch (e) {
      throw new ApiError('parse_error', '답변을 JSON으로 해석하지 못했습니다.', {
        status: r.metrics.status,
        detail: redact(r.text, this.cfg.apiKey),
        hint: '서버가 json_object 형식을 지키지 않았습니다. 스키마 준수 여부는 별도 검증 단계에서 판단합니다.',
        cause: e,
      });
    }
    if (!isObj(value)) {
      throw new ApiError('parse_error', 'JSON 객체가 아닌 값이 반환되었습니다.', {
        status: r.metrics.status,
        detail: redact(r.text, this.cfg.apiKey),
      });
    }
    return { value, rawText: r.text, metrics: r.metrics };
  }

  async completeJson(messages: LlmMessage[], options: LlmRequestOptions = {}): Promise<unknown> {
    return (await this.completeJsonResult(messages, options)).value;
  }

  // ---------- 스트리밍 ----------

  async *streamEvents(messages: LlmMessage[], options: LlmRequestOptions = {}): AsyncGenerator<StreamEvent, void, undefined> {
    const start = this.now();
    let text = '';
    let reasoning = '';
    let firstTokenMs: number | null = null;
    let status: number | null = null;
    let model: string | null = null;
    let finishReason: string | null = null;
    let usage: TokenUsage | null = null;
    let doneSeen = false;

    const end = (error: ApiError | null, call: Call | null): StreamEvent => {
      const completed = error === null && (doneSeen || finishReason !== null);
      return {
        type: 'end',
        result: {
          text,
          reasoning,
          completed,
          doneSeen,
          error,
          cancelledByClient: error?.code === 'aborted' || call?.userAborted === true,
          metrics: this.metrics(start, { firstTokenMs, status, model, finishReason, usage }),
        },
      };
    };

    let body: Obj;
    try {
      body = buildChatBody(this.cfg, messages, {
        stream: true,
        json: false,
        ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
        ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
        ...(options.extraBody ? { extraBody: options.extraBody } : {}),
      });
    } catch (e) {
      yield end(isApiError(e) ? e : new ApiError('invalid_options', '요청 옵션이 올바르지 않습니다.'), null);
      return;
    }

    const call = new Call(options.signal, options.timeoutMs ?? this.cfg.timeoutMs.generate);
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    try {
      let res: Response;
      try {
        res = await this.send('/chat/completions', { method: 'POST', kind: 'stream', body }, call);
      } catch (e) {
        yield end(isApiError(e) ? e : mapFetchError(e, call), call);
        return;
      }
      status = res.status;
      if (!res.ok) {
        yield end(await errorFromResponse(res, this.cfg.apiKey).catch((e: unknown) => mapFetchError(e, call)), call);
        return;
      }
      const ctype = res.headers.get('content-type');
      if (ctype && /text\/html/i.test(ctype)) {
        yield end(unexpectedContentError(status), call);
        return;
      }

      const parser = new SseParser();
      let failure: ApiError | null = null;

      // 이벤트 1개를 처리한다. 오류면 failure에 담는다.
      const handle = (data: string): StreamEvent[] => {
        const out: StreamEvent[] = [];
        if (data === '[DONE]') {
          doneSeen = true;
          return out;
        }
        let obj: unknown;
        try {
          obj = JSON.parse(data);
        } catch (e) {
          failure = new ApiError('parse_error', '스트림 이벤트를 JSON으로 해석하지 못했습니다.', { status, cause: e });
          return out;
        }
        if (!isObj(obj)) {
          failure = new ApiError('parse_error', '스트림 이벤트가 JSON 객체가 아닙니다.', { status });
          return out;
        }
        if ('error' in obj) {
          failure = errorFromBodyObject(obj, { apiKey: this.cfg.apiKey, status });
          return out;
        }
        model = str(obj.model) ?? model;
        usage = parseUsage(obj.usage) ?? usage;
        const choice = Array.isArray(obj.choices) ? obj.choices[0] : undefined;
        if (!isObj(choice)) return out;
        finishReason = str(choice.finish_reason) ?? finishReason;
        const delta = choice.delta;
        if (isObj(delta)) {
          const r = reasoningOf(delta);
          if (r.length > 0) {
            reasoning += r;
            out.push({ type: 'reasoning', text: r });
          }
          const c = str(delta.content);
          if (c !== null && c.length > 0) {
            if (firstTokenMs === null) firstTokenMs = Math.max(0, this.now() - start);
            text += c;
            out.push({ type: 'text', text: c });
          }
        }
        return out;
      };

      if (res.body === null) {
        // 본문 스트림이 없는 환경: 전체 텍스트를 한 번에 파싱
        const all = await res.text().catch((e: unknown) => {
          failure = mapFetchError(e, call);
          return '';
        });
        parser.pushText(all);
        for (const ev of [...parser.flush()]) for (const o of handle(ev.data)) yield o;
        yield end(failure ?? finalizeError(), call);
        return;
      }

      reader = res.body.getReader();
      for (;;) {
        const chunk = await Promise.race([reader.read(), call.aborted.then(() => 'aborted' as const)]).catch((e: unknown) => {
          failure = mapFetchError(e, call);
          return 'failed' as const;
        });
        if (chunk === 'failed') break;
        if (chunk === 'aborted') {
          failure = call.abortError();
          break;
        }
        if (chunk.done) break;
        call.touch();
        for (const ev of parser.push(chunk.value)) {
          for (const o of handle(ev.data)) yield o;
          if (failure) break;
        }
        if (failure) break;
        if (doneSeen) break;
      }
      if (!failure && !doneSeen) {
        for (const ev of parser.flush()) {
          for (const o of handle(ev.data)) yield o;
          if (failure) break;
        }
      }
      yield end(failure ?? finalizeError(), call);
    } catch (e) {
      // 소비자가 break/return하거나 예기치 못한 예외: 받은 텍스트는 보존한다
      yield end(isApiError(e) ? e : mapFetchError(e, call), call);
    } finally {
      if (reader) await reader.cancel().catch(() => undefined);
      call.finish();
    }

    function finalizeError(): ApiError | null {
      if (doneSeen) return null;
      if (finishReason !== null) return null; // finish_reason을 받았으면 완료로 본다(doneSeen=false로 기록)
      return new ApiError('stream_interrupted', '응답 스트림이 [DONE] 없이 끊겼습니다.', {
        status,
        hint: '서버/터널이 중간에 끊겼을 수 있습니다. 받은 텍스트는 보존되었습니다.',
      });
    }
  }

  async streamChatResult(messages: LlmMessage[], options: LlmRequestOptions = {}, onText?: (chunk: string) => void): Promise<StreamResult> {
    let result: StreamResult | null = null;
    for await (const ev of this.streamEvents(messages, options)) {
      if (ev.type === 'text') onText?.(ev.text);
      else if (ev.type === 'end') result = ev.result;
    }
    if (result) return result;
    return {
      text: '',
      reasoning: '',
      completed: false,
      doneSeen: false,
      error: new ApiError('stream_interrupted', '스트림 결과를 받지 못했습니다.'),
      cancelledByClient: false,
      metrics: this.metrics(this.now()),
    };
  }

  async *streamChat(messages: LlmMessage[], options: LlmRequestOptions = {}): AsyncIterable<string> {
    for await (const ev of this.streamEvents(messages, options)) {
      if (ev.type === 'text') yield ev.text;
      else if (ev.type === 'end') {
        if (ev.result.error) throw ev.result.error;
        if (ev.result.text.length === 0) {
          throw new ApiError('empty_response', '답변 본문(content)이 비어 있습니다.', {
            status: ev.result.metrics.status,
            hint:
              ev.result.reasoning.length > 0
                ? 'reasoning만 생성되었습니다. enableThinking=false 설정과 maxTokens를 확인하세요.'
                : '서버가 빈 응답을 보냈습니다.',
          });
        }
      }
    }
  }
}

/** 내부용: 메트릭을 함께 나르는 오류 래퍼 (외부로는 unwrap된 ApiError만 나간다) */
class MetricsError extends Error {
  constructor(
    readonly inner: ApiError,
    readonly metrics: ApiMetrics,
  ) {
    super(inner.message);
  }
}

function unwrap(e: unknown): ApiError {
  if (e instanceof MetricsError) return e.inner;
  if (isApiError(e)) return e;
  return new ApiError('network', '알 수 없는 오류가 발생했습니다.', { cause: e });
}

export function createOpenAiClient(cfg: ApiClientConfig): ChatClient {
  return new OpenAiCompatibleClient(cfg);
}
