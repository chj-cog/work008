import { describe, expect, it } from 'vitest';
import { ApiError, buildChatBody, createApiClientConfig, createOpenAiClient, describeOutbound, type ApiErrorCode } from '../src/api';
import { loadConfig } from '../src/config';
import {
  FAKE_KEY,
  FAKE_URL,
  collect,
  deltaEvent,
  hangingFetch,
  htmlResponse,
  jsonResponse,
  mockFetch,
  sseData,
  sseResponse,
  testConfig,
} from './fixtures/mockFetch';

const MSGS = [{ role: 'user' as const, content: '안녕' }];
const chatOk = (content: string | null, extra: Record<string, unknown> = {}, finish = 'stop') =>
  jsonResponse(200, {
    model: 'test-model',
    choices: [{ index: 0, message: { role: 'assistant', content, ...extra }, finish_reason: finish }],
    usage: { prompt_tokens: 11, completion_tokens: 5, total_tokens: 16 },
  });

async function errorOf(p: Promise<unknown>): Promise<ApiError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ApiError);
    return e as ApiError;
  }
  throw new Error('오류가 발생해야 합니다');
}

describe('설정·요청 구성', () => {
  it('잘못된 주소는 invalid_url, 모델명이 비면 invalid_options', () => {
    const c = loadConfig();
    expect(() => createApiClientConfig({ baseUrl: '', model: 'm', apiKey: '' }, c.api, c.apiProfiles)).toThrowError(/주소/);
    try {
      createApiClientConfig({ baseUrl: 'ftp://x', model: 'm', apiKey: '' }, c.api, c.apiProfiles);
    } catch (e) {
      expect((e as ApiError).code).toBe('invalid_url');
    }
    try {
      createApiClientConfig({ baseUrl: FAKE_URL, model: ' ', apiKey: '' }, c.api, c.apiProfiles);
    } catch (e) {
      expect((e as ApiError).code).toBe('invalid_options');
    }
  });

  it('기본 요청 본문: enable_thinking=false, temperature 0, 모델명은 설정에서 온다', () => {
    const body = buildChatBody(testConfig(), MSGS, { stream: false, json: false });
    expect(body).toMatchObject({
      model: 'test-model',
      temperature: 0,
      stream: false,
      chat_template_kwargs: { enable_thinking: false },
    });
    expect(body.response_format).toBeUndefined();
  });

  it('JSON 요청은 response_format과 judge temperature를 쓴다', () => {
    const body = buildChatBody(testConfig({ judgeTemperature: 0.1 }), MSGS, { stream: false, json: true });
    expect(body).toMatchObject({ response_format: { type: 'json_object' }, temperature: 0.1 });
  });

  it('서버 프로필이 지원하지 않는 옵션은 보내지 않는다', () => {
    const body = buildChatBody(testConfig({ serverProfile: 'openai-compatible' }), MSGS, { stream: false, json: false });
    expect(body.chat_template_kwargs).toBeUndefined();
  });

  it('프로필이 json_object를 지원하지 않는데 요구하면 원인을 알리고 거부한다', () => {
    const c = testConfig();
    const cfg = { ...c, profile: { ...c.profile, responseFormatJsonObject: false } };
    expect(() => buildChatBody(cfg, MSGS, { stream: false, json: true })).toThrowError(/response_format/);
    expect(() => buildChatBody({ ...cfg, responseFormat: 'none' }, MSGS, { stream: false, json: true })).not.toThrow();
  });

  it('추가 옵션은 병합되고 model/messages/stream은 덮어쓸 수 없다', () => {
    const body = buildChatBody(testConfig({ extraBody: { top_p: 0.9, chat_template_kwargs: { foo: 1 } } }), MSGS, { stream: true, json: false });
    expect(body).toMatchObject({ top_p: 0.9, chat_template_kwargs: { enable_thinking: false, foo: 1 } });
    expect(() => buildChatBody(testConfig({ extraBody: { model: 'x' } }), MSGS, { stream: true, json: false })).toThrowError(/model/);
  });

  it('ngrok 경고 헤더는 ngrok 주소에만 자동 적용되고, 키는 Authorization으로만 전송된다', async () => {
    const m = mockFetch(() => jsonResponse(200, { data: [{ id: 'test-model' }] }));
    await createOpenAiClient(testConfig({ fetch: m.fetch })).listModels();
    expect(m.calls[0]?.url).toBe(`${FAKE_URL}/v1/models`);
    expect(m.calls[0]?.headers['ngrok-skip-browser-warning']).toBe('true');
    expect(m.calls[0]?.headers.Authorization).toBe(`Bearer ${FAKE_KEY}`);
    expect(m.calls[0]?.headers['Content-Type']).toBeUndefined(); // GET은 preflight 유발 헤더를 줄인다

    const other = mockFetch(() => jsonResponse(200, { data: [] }));
    await createOpenAiClient(testConfig({ fetch: other.fetch }, { baseUrl: 'https://llm.example.org', apiKey: '' })).listModels();
    expect(other.calls[0]?.headers['ngrok-skip-browser-warning']).toBeUndefined();
    expect(other.calls[0]?.headers.Authorization).toBeUndefined();
  });

  it('외부 전송 고지는 키 값을 포함하지 않는다', () => {
    const d = describeOutbound(testConfig());
    expect(JSON.stringify(d)).not.toContain(FAKE_KEY);
    expect(d.headerNames).toContain('Authorization');
    expect(d.bodyFields).toContain('messages');
  });
});

describe('모델 목록·연결 확인', () => {
  it('모델 목록을 반환한다', async () => {
    const m = mockFetch(() => jsonResponse(200, { object: 'list', data: [{ id: 'a' }, { id: 'b' }, { nope: 1 }] }));
    expect(await createOpenAiClient(testConfig({ fetch: m.fetch })).listModels()).toEqual(['a', 'b']);
  });

  it('선택한 모델이 있으면 ok, 없으면 not_found와 목록 안내', async () => {
    const m = mockFetch(() => jsonResponse(200, { data: [{ id: 'other' }] }));
    const miss = await createOpenAiClient(testConfig({ fetch: m.fetch })).checkConnection();
    expect(miss.ok).toBe(false);
    expect(miss.modelFound).toBe(false);
    expect(miss.error?.code).toBe('not_found');
    expect(miss.error?.hint).toContain('other');
    expect(miss.metrics.status).toBe(200);

    const m2 = mockFetch(() => jsonResponse(200, { data: [{ id: 'test-model' }] }));
    const hit = await createOpenAiClient(testConfig({ fetch: m2.fetch })).checkConnection();
    expect(hit).toMatchObject({ ok: true, modelFound: true, error: null });
    expect(hit.metrics.totalMs).toBeGreaterThanOrEqual(0);
  });

  it('연결 실패는 throw하지 않고 error에 담는다 (modelFound=null)', async () => {
    const m = mockFetch(() => {
      throw new TypeError('Failed to fetch');
    });
    const r = await createOpenAiClient(testConfig({ fetch: m.fetch })).checkConnection();
    expect(r).toMatchObject({ ok: false, modelFound: null });
    expect(r.error?.code).toBe('network');
  });

  it('ngrok 경고 HTML(200)은 unexpected_content로 구분한다', async () => {
    const m = mockFetch(() => htmlResponse(200));
    const e = await errorOf(createOpenAiClient(testConfig({ fetch: m.fetch })).listModels());
    expect(e.code).toBe('unexpected_content');
    expect(e.detail).toBeNull();
    expect(e.hint).toContain('ngrok');
  });
});

describe('비스트리밍 응답', () => {
  it('정상 답변: 텍스트, 종료 사유, 토큰 사용량, 응답 시간', async () => {
    const m = mockFetch(() => chatOk('안녕하세요'));
    const r = await createOpenAiClient(testConfig({ fetch: m.fetch })).complete(MSGS);
    expect(r.text).toBe('안녕하세요');
    expect(r.metrics).toMatchObject({
      status: 200,
      model: 'test-model',
      finishReason: 'stop',
      usage: { promptTokens: 11, completionTokens: 5, totalTokens: 16 },
      firstTokenMs: null,
    });
    expect(m.calls[0]?.body).toMatchObject({ stream: false, chat_template_kwargs: { enable_thinking: false } });
  });

  it('서버가 알려 주지 않은 값은 추정하지 않고 null이다', async () => {
    const m = mockFetch(() => jsonResponse(200, { choices: [{ message: { content: 'x' } }] }));
    const r = await createOpenAiClient(testConfig({ fetch: m.fetch })).complete(MSGS);
    expect(r.metrics).toMatchObject({ model: null, finishReason: null, usage: null });
  });

  it('content가 null이고 reasoning만 있으면 empty_response로 안내한다', async () => {
    const m = mockFetch(() => chatOk(null, { reasoning: '생각 중…' }));
    const e = await errorOf(createOpenAiClient(testConfig({ fetch: m.fetch })).complete(MSGS));
    expect(e.code).toBe('empty_response');
    expect(e.hint).toContain('enableThinking');
  });

  it('reasoning은 답변과 분리된다', async () => {
    const m = mockFetch(() => chatOk('답', { reasoning_content: '추론' }));
    const r = await createOpenAiClient(testConfig({ fetch: m.fetch })).complete(MSGS);
    expect(r).toMatchObject({ text: '답', reasoning: '추론' });
  });
});

describe('JSON 응답', () => {
  it('정상 JSON 객체를 파싱한다 (stream:false, json_object, temperature 0)', async () => {
    const m = mockFetch(() => chatOk('{"verdict":"ok","n":1}'));
    const r = await createOpenAiClient(testConfig({ fetch: m.fetch })).completeJsonResult(MSGS);
    expect(r.value).toEqual({ verdict: 'ok', n: 1 });
    expect(m.calls[0]?.body).toMatchObject({ stream: false, response_format: { type: 'json_object' }, temperature: 0 });
  });

  it('JSON이 아니면 parse_error (finish_reason=stop)', async () => {
    const m = mockFetch(() => chatOk('죄송합니다, JSON이 아닙니다'));
    const e = await errorOf(createOpenAiClient(testConfig({ fetch: m.fetch })).completeJson(MSGS));
    expect(e.code).toBe('parse_error');
  });

  it('finish_reason=length는 파싱 실패와 구분해 truncated로 알린다', async () => {
    const m = mockFetch(() => chatOk('{"verdict":"o', {}, 'length'));
    const e = await errorOf(createOpenAiClient(testConfig({ fetch: m.fetch })).completeJson(MSGS));
    expect(e.code).toBe('truncated');
  });

  it('JSON 객체가 아닌 값(배열 등)은 parse_error', async () => {
    const m = mockFetch(() => chatOk('[1,2]'));
    const e = await errorOf(createOpenAiClient(testConfig({ fetch: m.fetch })).completeJson(MSGS));
    expect(e.code).toBe('parse_error');
  });
});

describe('스트리밍', () => {
  const okStream = (...events: string[]) => sseResponse([...events, 'data: [DONE]\n\n']);

  it('텍스트 조각, 첫 토큰 시간, [DONE] 정상 종료', async () => {
    let t = 0;
    const m = mockFetch(() => okStream(deltaEvent('안'), deltaEvent('녕', {}, 'stop')));
    const client = createOpenAiClient(testConfig({ fetch: m.fetch, now: () => (t += 10) }));
    const chunks: string[] = [];
    const r = await client.streamChatResult(MSGS, {}, (c) => chunks.push(c));
    expect(chunks).toEqual(['안', '녕']);
    expect(r).toMatchObject({ text: '안녕', completed: true, doneSeen: true, error: null, cancelledByClient: false });
    expect(r.metrics.firstTokenMs).not.toBeNull();
    expect(r.metrics.finishReason).toBe('stop');
    expect(r.metrics.status).toBe(200);
    expect(m.calls[0]?.body).toMatchObject({ stream: true });
    expect(m.calls[0]?.headers.Accept).toBe('text/event-stream');
  });

  it('streamChat은 텍스트 조각만 순서대로 낸다', async () => {
    const m = mockFetch(() => okStream(deltaEvent('a'), deltaEvent('b')));
    expect(await collect(createOpenAiClient(testConfig({ fetch: m.fetch })).streamChat(MSGS))).toEqual(['a', 'b']);
  });

  it('한글 UTF-8 바이트가 청크 사이에서 잘려도 답변이 깨지지 않는다', async () => {
    const bytes = new TextEncoder().encode(deltaEvent('안녕하세요') + 'data: [DONE]\n\n');
    // 모든 위치에서 한 번씩 쪼개 본다
    for (let cut = 1; cut < bytes.length; cut += 2) {
      const m = mockFetch(() => sseResponse([bytes.slice(0, cut), bytes.slice(cut)]));
      const r = await createOpenAiClient(testConfig({ fetch: m.fetch })).streamChatResult(MSGS);
      expect(r.text).toBe('안녕하세요');
      expect(r.error).toBeNull();
    }
  });

  it('한 네트워크 청크에 여러 SSE 이벤트가 들어 있어도 모두 처리한다', async () => {
    const m = mockFetch(() => sseResponse([deltaEvent('A') + deltaEvent('B') + deltaEvent('C') + 'data: [DONE]\n\n']));
    const r = await createOpenAiClient(testConfig({ fetch: m.fetch })).streamChatResult(MSGS);
    expect(r.text).toBe('ABC');
  });

  it('reasoning 조각은 답변에 섞이지 않는다', async () => {
    const m = mockFetch(() => okStream(deltaEvent(null, { reasoning: '추론1' }), deltaEvent(null, { reasoning_content: '추론2' }), deltaEvent('답')));
    const r = await createOpenAiClient(testConfig({ fetch: m.fetch })).streamChatResult(MSGS);
    expect(r.text).toBe('답');
    expect(r.reasoning).toBe('추론1추론2');
  });

  it('reasoning만 오고 content가 없으면 streamChat은 empty_response', async () => {
    const m = mockFetch(() => okStream(deltaEvent(null, { reasoning: '생각' }, 'stop')));
    const client = createOpenAiClient(testConfig({ fetch: m.fetch }));
    const e = await errorOf(collect(client.streamChat(MSGS)));
    expect(e.code).toBe('empty_response');
  });

  it('usage 이벤트(choices 없음)가 와도 오류 없이 토큰 사용량을 기록한다', async () => {
    const m = mockFetch(() => okStream(deltaEvent('x', {}, 'stop'), sseData({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } })));
    const r = await createOpenAiClient(testConfig({ fetch: m.fetch })).streamChatResult(MSGS);
    expect(r.metrics.usage).toEqual({ promptTokens: 3, completionTokens: 1, totalTokens: 4 });
  });

  it('[DONE] 없이 끊기면 stream_interrupted이고 받은 텍스트는 보존된다', async () => {
    const m = mockFetch(() => sseResponse([deltaEvent('부분 ')]));
    const r = await createOpenAiClient(testConfig({ fetch: m.fetch })).streamChatResult(MSGS);
    expect(r.error?.code).toBe('stream_interrupted');
    expect(r.completed).toBe(false);
    expect(r.text).toBe('부분 ');
  });

  it('스트림 중 네트워크 오류가 나도 받은 텍스트는 보존된다', async () => {
    const m = mockFetch(() => sseResponse([deltaEvent('앞부분')], { end: 'error' }));
    const r = await createOpenAiClient(testConfig({ fetch: m.fetch })).streamChatResult(MSGS);
    expect(r.error?.code).toBe('network');
    expect(r.text).toBe('앞부분');
  });

  it('SSE 안의 error 이벤트를 오류로 전달하고 이후 텍스트는 보존한다', async () => {
    const m = mockFetch(() => sseResponse([deltaEvent('ok '), sseData({ error: { message: 'boom', code: 500 } })]));
    const r = await createOpenAiClient(testConfig({ fetch: m.fetch })).streamChatResult(MSGS);
    expect(r.error?.code).toBe('server_error');
    expect(r.text).toBe('ok ');
  });

  it('잘못된 JSON 이벤트는 parse_error', async () => {
    const m = mockFetch(() => sseResponse([deltaEvent('a'), 'data: {broken\n\n']));
    const r = await createOpenAiClient(testConfig({ fetch: m.fetch })).streamChatResult(MSGS);
    expect(r.error?.code).toBe('parse_error');
    expect(r.text).toBe('a');
  });

  it('사용자 취소: aborted, 받은 텍스트 보존, 서버 중단은 확인되지 않음을 안내한다', async () => {
    let cancelled = false;
    const ac = new AbortController();
    const m = mockFetch(() => sseResponse([deltaEvent('일부')], { end: 'hang', onCancel: () => (cancelled = true) }));
    const client = createOpenAiClient(testConfig({ fetch: m.fetch }));
    const r = await client.streamChatResult(MSGS, { signal: ac.signal }, () => ac.abort());
    expect(r.error?.code).toBe('aborted');
    expect(r.cancelledByClient).toBe(true);
    expect(r.text).toBe('일부');
    expect(r.error?.hint).toContain('서버');
    expect(cancelled).toBe(true); // 클라이언트 쪽 읽기는 닫는다
  });

  it('요청 전 이미 취소된 signal은 요청을 보내지 않고 aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    const m = mockFetch((_c, init) => hangingFetch(init));
    const r = await createOpenAiClient(testConfig({ fetch: m.fetch })).streamChatResult(MSGS, { signal: ac.signal });
    expect(r.error?.code).toBe('aborted');
    expect(m.calls).toHaveLength(0);
  });

  it('스트림 무응답은 timeout (받은 텍스트 보존)', async () => {
    const m = mockFetch(() => sseResponse([deltaEvent('조금')], { end: 'hang' }));
    const r = await createOpenAiClient(testConfig({ fetch: m.fetch, timeoutMs: { generate: 40 } })).streamChatResult(MSGS);
    expect(r.error?.code).toBe('timeout');
    expect(r.cancelledByClient).toBe(false);
    expect(r.text).toBe('조금');
  });

  it('응답 시작 전 무응답도 timeout', async () => {
    const m = mockFetch((_c, init) => hangingFetch(init));
    const r = await createOpenAiClient(testConfig({ fetch: m.fetch, timeoutMs: { generate: 30 } })).streamChatResult(MSGS);
    expect(r.error?.code).toBe('timeout');
  });

  it('텍스트가 도착했다면 자동 재시도하지 않는다 (요청 1회)', async () => {
    const m = mockFetch(() => sseResponse([deltaEvent('받음')]));
    await createOpenAiClient(testConfig({ fetch: m.fetch })).streamChatResult(MSGS);
    expect(m.calls).toHaveLength(1);
  });

  it('스트림 응답이 HTML이면 unexpected_content', async () => {
    const m = mockFetch(() => htmlResponse(200));
    const r = await createOpenAiClient(testConfig({ fetch: m.fetch })).streamChatResult(MSGS);
    expect(r.error?.code).toBe('unexpected_content');
  });
});

describe('HTTP 오류 분류', () => {
  const cases: [number, unknown, ApiErrorCode][] = [
    [401, { error: { message: 'bad key' } }, 'auth'],
    [403, { detail: 'forbidden' }, 'auth'],
    [404, { error: { message: 'The model `x` does not exist.', param: 'model', code: 404 } }, 'not_found'],
    [404, { detail: 'Not Found' }, 'not_found'],
    [400, { error: { message: "Unknown field: chat_template_kwargs" } }, 'bad_request'],
    [429, { error: { message: 'slow down' } }, 'rate_limited'],
    [500, { error: { message: 'oops' } }, 'server_error'],
    [503, null, 'server_error'],
    [418, { message: 'teapot' }, 'http_error'],
  ];
  for (const [status, body, code] of cases) {
    it(`${status} → ${code}`, async () => {
      const m = mockFetch(() => jsonResponse(status, body, status === 429 ? { 'retry-after': '3' } : {}));
      const e = await errorOf(createOpenAiClient(testConfig({ fetch: m.fetch })).complete(MSGS));
      expect(e.code).toBe(code);
      expect(e.status).toBe(status);
      if (status === 429) expect(e.retryAfterMs).toBe(3000);
    });
  }

  it('404의 모델/경로를 구분한다', async () => {
    const model = mockFetch(() => jsonResponse(404, { error: { message: 'model not found', param: 'model' } }));
    expect((await errorOf(createOpenAiClient(testConfig({ fetch: model.fetch })).complete(MSGS))).param).toBe('model');
    const path = mockFetch(() => jsonResponse(404, { detail: 'Not Found' }));
    expect((await errorOf(createOpenAiClient(testConfig({ fetch: path.fetch })).complete(MSGS))).hint).toContain('/v1');
  });

  it('400 미지원 옵션은 원인 옵션 이름을 안내한다', async () => {
    const m = mockFetch(() => jsonResponse(400, { error: { message: "extra field 'chat_template_kwargs' not permitted" } }));
    const e = await errorOf(createOpenAiClient(testConfig({ fetch: m.fetch })).complete(MSGS));
    expect(e.hint).toContain('chat_template_kwargs');
  });

  it('네트워크 실패는 network, 사용자 취소는 aborted, 시간 초과는 timeout', async () => {
    const down = mockFetch(() => {
      throw new TypeError('Failed to fetch');
    });
    expect((await errorOf(createOpenAiClient(testConfig({ fetch: down.fetch })).complete(MSGS))).code).toBe('network');

    const ac = new AbortController();
    const hang = mockFetch((_c, init) => hangingFetch(init));
    const p = createOpenAiClient(testConfig({ fetch: hang.fetch })).complete(MSGS, { signal: ac.signal });
    ac.abort();
    expect((await errorOf(p)).code).toBe('aborted');

    const slow = mockFetch((_c, init) => hangingFetch(init));
    expect((await errorOf(createOpenAiClient(testConfig({ fetch: slow.fetch, timeoutMs: { generate: 30 } })).complete(MSGS))).code).toBe('timeout');
  });

  it('HTML 오류 페이지(403 등)는 원문 HTML을 오류에 담지 않는다', async () => {
    const m = mockFetch(() => htmlResponse(403));
    const e = await errorOf(createOpenAiClient(testConfig({ fetch: m.fetch })).complete(MSGS));
    expect(e.code).toBe('unexpected_content');
    expect(JSON.stringify([e.message, e.detail, e.hint])).not.toContain('<html');
  });

  it('retryable 표시는 일시적 오류에만 붙는다', async () => {
    const m = mockFetch(() => jsonResponse(503, null));
    expect((await errorOf(createOpenAiClient(testConfig({ fetch: m.fetch })).complete(MSGS))).retryable).toBe(true);
    const a = mockFetch(() => jsonResponse(401, null));
    expect((await errorOf(createOpenAiClient(testConfig({ fetch: a.fetch })).complete(MSGS))).retryable).toBe(false);
  });
});

describe('API 키 유출 방지', () => {
  it('서버가 키를 에코한 오류 본문도 오류 객체에서 제거된다', async () => {
    const m = mockFetch(() =>
      jsonResponse(400, { error: { message: `bad request for Bearer ${FAKE_KEY} key=${FAKE_KEY} https://x/y?api_key=${FAKE_KEY}` } }),
    );
    const e = await errorOf(createOpenAiClient(testConfig({ fetch: m.fetch })).complete(MSGS));
    const dump = JSON.stringify({ ...e, message: e.message, stack: undefined });
    expect(dump).not.toContain(FAKE_KEY);
    expect(e.detail).toContain('[redacted]');
  });

  it('스트림 오류·파싱 실패 결과에도 키가 없다', async () => {
    const m = mockFetch(() => sseResponse([sseData({ error: { message: `leak ${FAKE_KEY}`, code: 401 } })]));
    const r = await createOpenAiClient(testConfig({ fetch: m.fetch })).streamChatResult(MSGS);
    expect(JSON.stringify(r)).not.toContain(FAKE_KEY);

    const j = mockFetch(() => chatOk(`not json ${FAKE_KEY}`));
    const e = await errorOf(createOpenAiClient(testConfig({ fetch: j.fetch })).completeJson(MSGS));
    expect(JSON.stringify({ ...e, m: e.message })).not.toContain(FAKE_KEY);
  });

  it('네트워크 오류(cause에 원본 예외)와 요청 본문·헤더는 오류 메시지에 들어가지 않는다', async () => {
    const m = mockFetch(() => {
      throw new TypeError(`connect failed Authorization: Bearer ${FAKE_KEY}`);
    });
    const e = await errorOf(createOpenAiClient(testConfig({ fetch: m.fetch })).complete([{ role: 'user', content: '민감한 질문 내용' }]));
    expect(e.message).not.toContain(FAKE_KEY);
    expect(e.message + (e.detail ?? '') + (e.hint ?? '')).not.toContain('민감한 질문 내용');
  });

  it('연결 확인(checkConnection) 결과에도 키가 없다', async () => {
    const m = mockFetch(() => jsonResponse(401, { error: { message: `invalid ${FAKE_KEY}` } }));
    const r = await createOpenAiClient(testConfig({ fetch: m.fetch })).checkConnection();
    expect(JSON.stringify(r)).not.toContain(FAKE_KEY);
  });
});
