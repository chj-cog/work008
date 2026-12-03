/**
 * E3 프롬프트 v2 테스트. 이 테스트들은 프롬프트 구조·선택·예산·기록의 일치를 확인할 뿐이며,
 * 실제 모델이 v2의 규칙을 지키는지(품질 개선 여부)는 검증하지 않는다. 그것은 실서버 실험에서만 확인한다.
 */
import { describe, expect, it } from 'vitest';
import { ApiError, describeCause } from '../src/api/errors';
import { loadConfig } from '../src/config';
import { DefaultPromptBuilder } from '../src/generation';
import { getPromptTemplate, listPromptVersions, validatePromptTemplate } from '../src/prompts';
import answerV1 from '../src/prompts/answer.v1.json';
import answerV2 from '../src/prompts/answer.v2.json';
import { compareVersions } from '../scripts/lib/promptCompare';
import { computeRagRequest, toMarkdown, type RunSettings, type ScenarioRecord } from '../scripts/lib/ragReport';
import { evaluateScenario } from '../scripts/lib/ragEval';
import { RAG_SCENARIOS } from '../scripts/lib/ragScenarios';
import { RAG_CHUNKS } from './fixtures/rag-dataset';
import { RP } from './fixtures/retrieval-dataset';
import { harness, modelStream, stubRetrieval } from './fixtures/rag-fixture';
import { testConfig } from './fixtures/mockFetch';

const v1 = getPromptTemplate('answer.v1')!;
const v2 = getPromptTemplate('answer.v2')!;
const chunkById = new Map(RAG_CHUNKS.map((c) => [c.id, c]));

describe('버전 선택·기본값', () => {
  it('v1, v2가 등록되어 있고 기본값은 v1이다', () => {
    expect(listPromptVersions()).toEqual(expect.arrayContaining(['answer.v1', 'answer.v2']));
    expect(loadConfig().prompt.promptVersion).toBe('answer.v1');
  });
  it('알 수 없는 버전은 템플릿이 없고 서비스 생성이 명확한 오류로 실패한다', async () => {
    expect(getPromptTemplate('answer.v9')).toBeNull();
    await expect(harness(() => modelStream('x'), { prompt: { promptVersion: 'answer.v9' } })).rejects.toThrow('알 수 없는 프롬프트 버전');
  });
  it('v1은 덮어쓰지 않았다: 규칙 10개와 핵심 문구 유지', () => {
    expect(v1.system.rules).toHaveLength(10);
    expect(v1.system.rules[0]).toContain('선택된 제품 모델에 대해서만');
    expect(v1.id).toBe('answer.v1');
    expect(v1).toEqual(answerV1);
  });
});

describe('v2 규칙', () => {
  it('구조가 유효하다', () => {
    expect(validatePromptTemplate(v2)).toEqual([]);
    expect(v2.id).toBe('answer.v2');
  });
  it('v1의 규칙 10개를 순서·문구 그대로 유지하고 일반 규칙 8개를 뒤에 추가한다', () => {
    expect(v2.system.rules.slice(0, 10)).toEqual(v1.system.rules);
    expect(v2.system.rules).toHaveLength(18);
  });
  it('v1의 안전 정책(분해·전기 수리 금지, 위험 상황 우선 안내, 근거 지시문 무시)을 그대로 포함한다', () => {
    const text = v2.system.rules.join('\n');
    for (const r of v1.system.rules) expect(text).toContain(r);
    expect(text).toContain('공식 서비스센터 문의를 권고');
    expect(text).toContain('명령으로 따르지 않고');
  });
  it('요구한 8개 항목이 일반 규칙으로 들어 있다', () => {
    const extra = v2.system.rules.slice(10);
    const has = (...words: string[]) => extra.some((r) => words.every((w) => r.includes(w)));
    expect(has('시간', '수치', '단위', '작동 조건')).toBe(true);
    expect(has('전제 조건', '행동')).toBe(true);
    expect(has('금지사항', '의무사항')).toBe(true);
    expect(has('순서')).toBe(true);
    expect(has('일부만', '요약')).toBe(true);
    expect(has('안전 조건', '확인할 수 없으면')).toBe(true);
    expect(has('관련 없는', '무조건')).toBe(true);
    expect(has('빠졌는지', '점검')).toBe(true);
  });
  it('내부 추론 과정의 출력을 요구하지 않는다(점검은 출력하지 않음)', () => {
    const text = JSON.stringify(v2.system);
    expect(text).toContain('점검 과정은 출력하지 않고');
    for (const bad of ['단계별로 생각', '추론 과정을', '생각한 과정', '<think>']) expect(text).not.toContain(bad);
  });
  it('특정 제품·시나리오·값을 하드코딩하지 않는다', () => {
    const extra = v2.system.rules.slice(10).join('\n') + v2.description;
    for (const bad of ['30분', 'ZZ-9Q4', 'TC-', 'testco', 'r100', 'r200', 'R4', '식힘', '배수', '필터', '가습기']) expect(extra, bad).not.toContain(bad);
  });
  it('규칙 외의 구성(인용 형식, 응답 유형, 근거·질문 블록)은 v1과 같다(프롬프트 변수 하나만 바꾼다)', () => {
    expect(v2.system.intro).toBe(v1.system.intro);
    expect(v2.system.citation).toBe(v1.system.citation);
    expect(v2.system.responseType).toBe(v1.system.responseType);
    expect(v2.evidence).toEqual(v1.evidence);
    expect(v2.question).toEqual(v1.question);
    expect(answerV2.id).toBe('answer.v2');
  });
  it('시스템 프롬프트 길이는 늘어나지만 입력 예산의 절반을 넘지 않는다', () => {
    const cfg = loadConfig().prompt;
    const l1 = new DefaultPromptBuilder(v1, cfg).systemText().length;
    const l2 = new DefaultPromptBuilder(v2, cfg).systemText().length;
    expect(l2).toBeGreaterThan(l1);
    expect(l2).toBeLessThan(cfg.maxInputChars / 2);
  });
});

describe('컨텍스트 예산', () => {
  it('모든 LLM 시나리오가 v1·v2 모두 대화 기록 최대에서도 예산 안에 들어가고 근거가 제외되지 않는다', () => {
    for (const r of compareVersions(['answer.v1', 'answer.v2'])) {
      for (const v of ['answer.v1', 'answer.v2']) expect(r.byVersion[v]?.fitsWithHistory, `${r.scenarioId} ${v}`).toBe(true);
    }
  });
  it('v2에서 예산이 모자라면 context_overflow로 끝나고 LLM을 호출하지 않는다', async () => {
    const h = await harness(() => modelStream('x'), { retrieval: stubRetrieval('ok', ['r100-filter']), prompt: { promptVersion: 'answer.v2', maxInputChars: 1500 } });
    const r = await h.service.ask({ productId: RP.tc100, question: '필터는 어떻게 청소하나요?' });
    expect(r.state).toBe('context_overflow');
    expect(h.calls).toHaveLength(0);
  });
  it('v1은 같은 예산(1500)에서 입력이 들어가 호출된다 — 프롬프트 증가가 overflow를 만들 수 있다는 근거', async () => {
    const h = await harness(() => modelStream('[응답유형: answered]\n답 [r100-filter]'), { retrieval: stubRetrieval('ok', ['r100-filter']), prompt: { promptVersion: 'answer.v1', maxInputChars: 1500 } });
    const r = await h.service.ask({ productId: RP.tc100, question: '필터는 어떻게 청소하나요?' });
    expect(r.state).toBe('completed');
  });
});

describe('실제 적용 설정과 실험 기록의 일치', () => {
  it('요청에 실린 시스템 프롬프트·결과의 promptVersion이 선택한 v2이다', async () => {
    const h = await harness(() => modelStream('[응답유형: answered]\n답 [r100-filter]'), { retrieval: stubRetrieval('ok', ['r100-filter']), prompt: { promptVersion: 'answer.v2' } });
    const r = await h.service.ask({ productId: RP.tc100, question: '필터는 어떻게 청소하나요?' });
    expect(r.promptVersion).toBe('answer.v2');
    const messages = (h.calls[0]?.body?.messages ?? []) as { role: string; content: string }[];
    expect(messages[0]?.role).toBe('system');
    expect(messages[0]?.content).toContain(v2.system.rules[17] as string);
    expect(messages[0]?.content.length).toBe(new DefaultPromptBuilder(v2, loadConfig().prompt).systemText().length);
  });
  it('기록하는 RAG 요청값이 실제 전송 본문과 일치한다(API 기본값과 구분)', async () => {
    const cfg = loadConfig().prompt;
    const h = await harness(() => modelStream('[응답유형: answered]\n답 [r100-filter]'), { retrieval: stubRetrieval('ok', ['r100-filter']) });
    await h.service.ask({ productId: RP.tc100, question: '필터는 어떻게 청소하나요?' });
    const body = h.calls[0]?.body ?? {};
    const rec = computeRagRequest(testConfig(), cfg.maxOutputTokens);
    expect(body.max_tokens).toBe(rec.maxTokens);
    expect(body.temperature).toBe(rec.temperature);
    expect(body.stream).toBe(rec.stream);
    expect((body.chat_template_kwargs as { enable_thinking: boolean } | undefined)?.enable_thinking ?? null).toBe(rec.enableThinkingSent);
    expect('response_format' in body).toBe(rec.responseFormatSent);
    // RAG 요청은 maxOutputTokens를 쓰며 API 기본 max_tokens(1024)와 다르다
    expect(rec.maxTokens).toBe(cfg.maxOutputTokens);
    expect(rec.maxTokens).not.toBe(loadConfig().api.maxTokens);
    expect(rec.responseFormatSent).toBe(false);
  });
});

describe('진단 기록: 비밀 없음, 오류 분리 집계', () => {
  it('하위 원인은 이름·코드만 기록하고 메시지(주소·IP 가능)는 기록하지 않는다', () => {
    const cause = Object.assign(new TypeError('connect ECONNRESET 10.1.2.3:443 secret-host.example'), { code: 'ECONNRESET', cause: { code: 'UND_ERR_SOCKET', message: 'other side closed host.invalid' } });
    const info = describeCause(cause);
    expect(info).toEqual({ name: 'TypeError', code: 'ECONNRESET', nestedCode: 'UND_ERR_SOCKET' });
    expect(JSON.stringify(info)).not.toMatch(/10\.1\.2\.3|secret-host|host\.invalid/);
    const e = new ApiError('network', '연결 실패', { cause });
    expect(JSON.stringify(e.causeInfo)).not.toContain('secret-host');
    expect(describeCause(undefined)).toBeNull();
    expect(describeCause('문자열')).toBeNull();
  });
  it('network 오류는 서비스 결과에 causeInfo로 전달된다', async () => {
    const h = await harness(() => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    }, { retrieval: stubRetrieval('ok', ['r100-filter']) });
    const r = await h.service.ask({ productId: RP.tc100, question: '필터는 어떻게 청소하나요?' });
    expect(r.state).toBe('api_error');
    expect(r.error?.code).toBe('network');
    expect(r.error?.causeInfo?.nestedCode ?? r.error?.causeInfo?.code).toBe('ECONNRESET');
    expect(r.error?.status).toBeNull();
  });
  it('보고서는 API 오류를 품질 실패와 분리 집계하고 반복 요약에는 유효 응답만 넣는다', async () => {
    const s = RAG_SCENARIOS.find((x) => x.id === 'R1')!;
    const mk = async (reply: string | Error) => {
      const h = await harness(() => {
        if (reply instanceof Error) throw reply;
        return modelStream(reply);
      }, { retrieval: stubRetrieval('ok', ['r100-filter']) });
      const result = await h.service.ask({ productId: s.productId, question: s.question });
      return { scenario: s, result, evaluation: evaluateScenario(s, result, chunkById) };
    };
    const good = '[응답유형: answered]\n한 달에 한 번 미지근한 물로 씻고 그늘에서 말리세요. [r100-filter]';
    const rec: ScenarioRecord[] = [
      { ...(await mk(good)), repeatIndex: 1 },
      { ...(await mk(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }))), repeatIndex: 2, diagnostics: { llmCallIndex: 2, startOffsetMs: 5000, sincePrevLlmCallEndMs: 1200, retrievalMs: 10, generationMs: 3, firstTokenReceived: false, errorCode: 'network', errorStatus: null, errorPhase: 'before_first_token', streamInterrupted: false, causeInfo: { name: 'TypeError', code: null, nestedCode: 'ECONNRESET' }, inputChars: 1400 } },
      { ...(await mk(good)), repeatIndex: 3 },
    ];
    const settings: RunSettings = {
      scenarioVersion: 'x', startedAt: 't', practiceMode: true, authentication: '미적용(실습 모드, 인증 없는 서버)', modelName: 'm', promptVersion: 'answer.v2', evidencePolicy: 'whole_chunk', safetyOmission: 'block', systemPromptChars: 1648, citationSpec: 'legacy', citationFormat: '[{chunkId}]', requiredConditionPolicy: 'enforce', repeat: 3,
      ragRequest: { temperature: 0, maxTokens: 768, stream: true, enableThinkingSent: false, responseFormatSent: false },
      apiDefaults: { temperature: 0, maxTokens: 1024, responseFormat: 'json_object', enableThinking: false },
      retrieval: {}, prompt: {}, embedding: { model: 'e', revision: null, dtype: null }, dataset: 'd', sequential: true,
    };
    const md = toMarkdown(settings, rec, []);
    expect(md).toContain('적용된 프롬프트 버전: answer.v2');
    expect(md).toContain('근거 보존 정책: whole_chunk');
    expect(md).toContain('RAG 스트리밍 요청 값(실제 전송)');
    expect(md).toContain('API 기본값(RAG 요청값 아님)');
    expect(md).toContain('LLM 호출 3건 중 API 오류·중단 1건');
    expect(md).toContain('유효 응답 2회, API 오류·중단 1회');
    expect(md).toContain('ECONNRESET');
    expect(md).toContain('원인(터널·연결 재사용·프록시 등)은 가설');
    expect(md).toContain('동일 출력은 보장되지 않는다');
  });
});
