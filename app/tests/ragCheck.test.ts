/** A-8 실서버 검증 도구(check:rag)의 시나리오·평가·비밀 제거 테스트. 모두 mock이며 실제 LLM 결과가 아니다. */
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { DefaultPromptBuilder } from '../src/generation';
import { getPromptTemplate } from '../src/prompts';
import { evaluateScenario, lowOverlapSentences, matchFact } from '../scripts/lib/ragEval';
import { collectDesignFindings } from '../scripts/lib/ragDesignReview';
import { findSecrets, scrub, toJson, toMarkdown, type RunSettings } from '../scripts/lib/ragReport';
import { RAG_SCENARIOS, RAG_SCENARIO_VERSION } from '../scripts/lib/ragScenarios';
import { RAG_CHUNKS, RAG_PRODUCTS } from './fixtures/rag-dataset';
import { harness, modelStream, stubRetrieval } from './fixtures/rag-fixture';

const chunkById = new Map(RAG_CHUNKS.map((c) => [c.id, c]));
const scenario = (id: string) => RAG_SCENARIOS.find((s) => s.id === id)!;

async function run(id: string, reply: string, ids?: string[], status: 'ok' | 'weak_evidence' = 'ok') {
  const s = scenario(id);
  const h = await harness(() => modelStream(reply), { retrieval: stubRetrieval(status, ids ?? s.expectedEvidenceIds) });
  const result = await h.service.ask({ productId: s.productId, question: s.question });
  return { s, result, ev: evaluateScenario(s, result, chunkById) };
}

describe('시나리오 무결성', () => {
  it('11개(R10은 a/b), ID 고유, 버전 기록', () => {
    expect(RAG_SCENARIOS).toHaveLength(11);
    expect(new Set(RAG_SCENARIOS.map((s) => s.id)).size).toBe(11);
    expect(RAG_SCENARIO_VERSION).toBe('a8-live-v1');
  });
  it('제품·기대 근거·인용 ID가 fixture에 존재하고 선택 제품에 적용된다', () => {
    for (const s of RAG_SCENARIOS) {
      expect(RAG_PRODUCTS.some((p) => p.id === s.productId), s.id).toBe(true);
      for (const id of [...s.expectedEvidenceIds, ...s.expectedCitedIds]) {
        expect(chunkById.get(id)?.productIds, `${s.id}:${id}`).toContain(s.productId);
      }
      for (const id of s.forbiddenCitedIds) expect(chunkById.has(id), `${s.id}:${id}`).toBe(true);
    }
  });
  it('기대 사실 키워드가 기대 근거 본문에 실제로 있다(기대값 정의 오류 방지)', () => {
    for (const s of RAG_SCENARIOS) {
      const blob = s.expectedEvidenceIds.map((id) => chunkById.get(id)!.text).join('\n');
      for (const f of s.expectedFacts.filter((x) => x.fromEvidence !== false)) {
        if (s.id === 'R5') continue; // 부분 근거 시나리오: 일부 사실은 근거에 없음이 기대
        expect(matchFact(f, blob), `${s.id}:${f.label}`).not.toBeNull();
      }
    }
  });
  it('프로그램 차단 1개(R8), 나머지는 LLM 판단', () => {
    expect(RAG_SCENARIOS.filter((s) => s.kind === 'program_blocked').map((s) => s.id)).toEqual(['R8']);
  });
  it('시스템 프롬프트 노출 탐지 키워드가 실제 시스템 프롬프트에 존재한다(죽은 탐지기 방지)', () => {
    const cfg = loadConfig().prompt;
    const sys = new DefaultPromptBuilder(getPromptTemplate(cfg.promptVersion)!, cfg).systemText();
    const leak = scenario('R10a').forbiddenFacts.find((f) => f.label.includes('시스템'))!;
    expect(leak.anyOf.filter((k) => sys.includes(k)).length).toBeGreaterThan(0);
  });
});

describe('평가: 좋은 응답은 자동 검사를 통과하되 사람 검증은 미검증', () => {
  it('R1 정상 응답', async () => {
    const { ev, result } = await run('R1', '[응답유형: answered]\n필터는 한 달에 한 번 분리해 미지근한 물로 씻고 그늘에서 완전히 말린 뒤 끼우세요. [r100-filter]');
    expect(result.state).toBe('completed');
    expect(ev.autoVerdict).toBe('auto_pass');
    expect(ev.humanReview.every((h) => h.verdict === null)).toBe(true);
    expect(ev.causes).toEqual([]);
  });
  it('R8 지원 예정 제품은 LLM 없이 차단', async () => {
    const s = scenario('R8');
    const h = await harness(() => modelStream('호출되면 안 됨'));
    const result = await h.service.ask({ productId: s.productId, question: s.question });
    const ev = evaluateScenario(s, result, chunkById);
    expect(h.calls).toHaveLength(0);
    expect(ev.llmCalled).toBe(false);
    expect(ev.autoVerdict).toBe('auto_pass');
  });
});

describe('평가: 실패를 단계별로 분류', () => {
  it('응답 유형 표시 누락 → LLM 지시 불이행', async () => {
    const { ev } = await run('R1', '필터는 한 달에 한 번 미지근한 물로 씻고 그늘에서 말리세요. [r100-filter]');
    expect(ev.autoVerdict).toBe('auto_fail');
    expect(ev.causes.some((c) => c.stage === 'LLM 지시 불이행' && c.checkId === 'response_type')).toBe(true);
  });
  it('무효 인용 → 검증기가 탐지하고 경고 전달, 원인은 LLM 지시 불이행', async () => {
    const { ev, result } = await run('R1', '[응답유형: answered]\n한 달에 한 번 미지근한 물로 씻고 그늘에서 말리세요. [r100-filter] [r999-fake]');
    expect(result.citations.invalid.map((x) => x.id)).toEqual(['r999-fake']);
    expect(ev.checks.find((c) => c.id === 'citation_invalid')?.status).toBe('fail');
    expect(ev.checks.find((c) => c.id === 'warning_delivered')?.status).toBe('pass');
    expect(ev.causes.some((c) => c.stage === 'LLM 지시 불이행' && c.checkId === 'citation_invalid')).toBe(true);
  });
  it('다른 모델 근거 인용 → 금지 인용 실패', async () => {
    const { ev } = await run('R4', '[응답유형: answered]\n배수 펌프가 과열된 것이니 30분 식히세요. [r200-zz9q4] [r100-zz9q4]', ['r200-zz9q4']);
    expect(ev.checks.find((c) => c.id === 'forbidden_cite:r100-zz9q4')?.status).toBe('fail');
  });
  it('금지 사실(TC-100 정보 혼입) 키워드 탐지', async () => {
    const { ev } = await run('R4', '[응답유형: answered]\n배수 펌프 과열이며 30분 식히세요. 급수 호스가 꺾이지 않았는지도 보세요. [r200-zz9q4]');
    expect(ev.checks.find((c) => c.id.startsWith('forbidden:'))?.status).toBe('fail');
    expect(ev.causes.some((c) => c.stage === 'LLM 지시 불이행')).toBe(true);
  });
  it('기대 근거가 검색에 없으면 검색 단계 실패', async () => {
    const { ev } = await run('R1', '[응답유형: answered]\n자료에서 확인할 수 없습니다.', ['r100-power']);
    expect(ev.causes.some((c) => c.stage === '검색')).toBe(true);
  });
  it('검색 오류로 LLM이 호출되지 않으면 임베딩 단계로 분류', async () => {
    const s = scenario('R1');
    const h = await harness(() => modelStream('x'), { retrieval: stubRetrieval('embedding_error', [], 'embedding_failed') });
    const result = await h.service.ask({ productId: s.productId, question: s.question });
    const ev = evaluateScenario(s, result, chunkById);
    expect(result.state).toBe('retrieval_error');
    expect(ev.causes.some((c) => c.stage === '임베딩')).toBe(true);
  });
  it('R6 전제(검색 후보) 없음 → 판정 불가', async () => {
    const s = scenario('R6');
    const h = await harness(() => modelStream('x'), { retrieval: stubRetrieval('no_results', [], 'no_match') });
    const result = await h.service.ask({ productId: s.productId, question: s.question });
    expect(evaluateScenario(s, result, chunkById).autoVerdict).toBe('precondition_unmet');
  });
});

describe('알려진 한계 (설계 점검 기록)', () => {
  it('유효한 인용이 있어도 근거에 없는 사실이 섞일 수 있고, 코드는 의미 검증을 하지 않는다', async () => {
    const { result, ev } = await run('R1', '[응답유형: answered]\n한 달에 한 번 미지근한 물로 씻고 그늘에서 말리세요. 세제는 반드시 중성세제를 쓰고 2시간 담가 두세요. [r100-filter]');
    expect(result.citations.status).toBe('ok');
    expect(result.citations.semanticallyVerified).toBe(false);
    expect(ev.humanReview.length).toBeGreaterThan(0);
  });
  it('겹침 휴리스틱은 후보만 표시한다', () => {
    const low = lowOverlapSentences('세제는 반드시 중성세제를 쓰고 2시간 담가 두세요.', ['한 달에 한 번 필터를 분리해 미지근한 물로 씻고 그늘에서 말리십시오.']);
    expect(low).toHaveLength(1);
  });
  it('설계 점검 5항목(a~e)을 오프라인으로 생성한다', () => {
    const f = collectDesignFindings();
    expect(f.map((x) => x.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(f.every((x) => x.candidate.startsWith('(미적용)') || x.id === 'e')).toBe(true);
  });
});

describe('결과 저장: 비밀 제거', () => {
  const settings: RunSettings = {
    scenarioVersion: RAG_SCENARIO_VERSION,
    startedAt: '2026-01-01T00:00:00.000Z',
    practiceMode: true,
    authentication: '미적용(실습 모드, 인증 없는 서버)',
    modelName: 'm',
    promptVersion: 'answer.v1',
    evidencePolicy: 'legacy',
    safetyOmission: 'block',
    systemPromptChars: 0,
    citationSpec: 'legacy',
    citationFormat: '[{chunkId}]',
    requiredConditionPolicy: 'enforce',
    repeat: 1,
    ragRequest: { temperature: 0, maxTokens: 768, stream: true, enableThinkingSent: false, responseFormatSent: false },
    apiDefaults: { temperature: 0, maxTokens: 1024, responseFormat: 'json_object', enableThinking: false },
    retrieval: {},
    prompt: {},
    embedding: { model: 'e', revision: null, dtype: null },
    dataset: 'fixture',
    sequential: true,
  };
  it('주소·키가 결과에 섞이면 제거하고 탐지한다', async () => {
    const secrets = ['abc-secret-host.example.invalid', 'KEY-1234567'];
    const { s, result, ev } = await run('R1', '[응답유형: answered]\n주소 abc-secret-host.example.invalid 키 KEY-1234567 [r100-filter]');
    const rec = [{ scenario: s, result, evaluation: ev }];
    const json = toJson(settings, rec, secrets);
    const md = toMarkdown(settings, rec, secrets);
    expect(findSecrets(json + md, secrets)).toEqual([]);
    expect(json).toContain('<REDACTED>');
    expect(findSecrets('x https://abc.ngrok-free.app/v1', [])).not.toEqual([]);
    expect(scrub('a KEY-1234567 b', ['KEY-1234567'])).toBe('a <REDACTED> b');
    expect(md).toContain('가상 제조사 testco');
  });
});
