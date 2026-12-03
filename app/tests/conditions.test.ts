/** E4 필수 조건 검증·안전 답변 전달 계약 테스트. 모두 mock·결정적 규칙이며 실제 LLM 결과가 아니다. */
import { describe, expect, it } from 'vitest';
import { compareQuantity, evaluateCondition, evaluateRequiredConditions, extractQuantities, isKnownUnit, parseSino, streamPolicyFor, type ConditionResult } from '../src/generation';
import { validateChunks } from '../src/data/validators/chunks';
import { validateDataset } from '../src/data';
import type { Chunk } from '../src/types';
import { C_IMPORTANT, C_PLAIN, C_RISKY_UNCLASSIFIED, C_SAFE_AUX, C_SAFE_MAIN, C_SAFE_NOMETA, CONDITION_CHUNKS, CONDITION_EXTRA_CHUNKS } from './fixtures/conditions-dataset';
import { GP, R4_CONDITION, RAG_CHUNKS, RAG_PRODUCTS } from './fixtures/rag-dataset';
import { harness, modelStream, RP, stubRetrieval } from './fixtures/rag-fixture';

const r4 = RAG_CHUNKS.find((c) => c.id === 'r200-zz9q4') as Chunk;
const Q4 = 'ZZ-9Q4가 급수 센서 문제인가요?';
const ev = (answer: string, q = Q4) => evaluateCondition(r4, R4_CONDITION, q, answer);

describe('수치·단위 추출과 변환', () => {
  it('동등한 단위 표기는 같은 값이다', () => {
    for (const t of ['30분', '0.5시간', '1800초', '삼십 분', '반 시간', '30 min', '30minutes']) {
      const q = extractQuantities(t);
      expect(q.length, t).toBe(1);
      expect(compareQuantity(q[0]!, { value: 30, unit: '분' }), t).toBe('match');
    }
  });
  it('1시간 30분은 합산한다', () => {
    const q = extractQuantities('1시간 30분 뒤');
    expect(q).toHaveLength(1);
    expect(compareQuantity(q[0]!, { value: 90, unit: '분' })).toBe('match');
  });
  it('값이 다르거나 단위가 다르면 불일치, 차원이 다르면 무관한 숫자', () => {
    const f = (t: string) => extractQuantities(t)[0]!;
    expect(compareQuantity(f('10분'), { value: 30, unit: '분' })).toBe('mismatch');
    expect(compareQuantity(f('30초'), { value: 30, unit: '분' })).toBe('mismatch');
    expect(compareQuantity(f('30시간'), { value: 30, unit: '분' })).toBe('mismatch');
    expect(compareQuantity(f('30개'), { value: 30, unit: '분' })).toBe('other_dim');
  });
  it('한정 표현(이상·이내·약)은 정확한 요구를 증명하지 못한다', () => {
    const f = (t: string) => extractQuantities(t)[0]!;
    expect(compareQuantity(f('30분 이상'), { value: 30, unit: '분' })).toBe('uncertain');
    expect(compareQuantity(f('약 30분'), { value: 30, unit: '분' })).toBe('uncertain');
    expect(compareQuantity(f('40분 이상'), { value: 30, unit: '분', comparison: 'at_least' })).toBe('match');
    expect(compareQuantity(f('20분 이상'), { value: 30, unit: '분', comparison: 'at_least' })).toBe('mismatch');
    expect(compareQuantity(f('35도'), { value: 40, unit: '도', comparison: 'at_most' })).toBe('match');
    expect(compareQuantity(f('50도'), { value: 40, unit: '도', comparison: 'at_most' })).toBe('mismatch');
  });
  it('보조 함수', () => {
    expect(parseSino('삼십오')).toBe(35);
    expect(parseSino('십')).toBe(10);
    expect(isKnownUnit('분')).toBe(true);
    expect(isKnownUnit('파섹')).toBe(false);
  });
});

describe('필수 조건 검증: R4(가상 fixture)', () => {
  it('정확한 필수 조건 → verified', () => {
    const r = ev('ZZ-9Q4는 배수 펌프 과열입니다. 30분간 전원을 끄고 식힌 뒤 다시 사용하십시오. [r200-zz9q4]');
    expect(r.status).toBe('verified');
    expect(r.steps.every((s) => s.status === 'ok')).toBe(true);
  });
  it('수치가 행동과 같은 문장에 있고 동등한 표기면 verified', () => {
    expect(ev('전원을 끄고 0.5시간 식히세요. 그 다음 다시 사용하세요.').status).toBe('verified');
    expect(ev('전원을 끈 뒤 삼십 분 식혀 주세요. 이후 다시 사용할 수 있습니다.').status).toBe('verified');
  });
  it('필수 조건 누락(수치·행동 없음) → missing: 저장된 v1 R4 응답', () => {
    const r = ev('제공된 자료에 따르면 ZZ-9Q4 오류는 배수 펌프 과열을 의미하며, 급수 센서 문제는 언급되지 않았습니다.\n\nZZ-9Q4는 이 모델에서 배수 펌프가 과열되었음을 뜻합니다 [r200-zz9q4].');
    expect(r.status).toBe('missing');
  });
  it('잘못된 수치 → conflicting', () => {
    expect(ev('전원을 끄고 10분 식힌 뒤 다시 사용하십시오.').status).toBe('conflicting');
  });
  it('잘못된 단위(30초·30시간) → conflicting', () => {
    expect(ev('전원을 끄고 30초 식힌 뒤 다시 사용하십시오.').status).toBe('conflicting');
    expect(ev('전원을 끄고 30시간 식힌 뒤 다시 사용하십시오.').status).toBe('conflicting');
  });
  it('전제 조건(전원 끄기) 누락 → missing', () => {
    const r = ev('30분간 식힌 뒤 다시 사용하십시오.');
    expect(r.status).toBe('missing');
    expect(r.steps.find((s) => s.stepId === 'power_off')?.status).toBe('missing');
  });
  it('금지 표현 반전("끄지 마세요", "식히지 않고") → conflicting', () => {
    expect(ev('전원을 끄지 마시고 30분 식힌 뒤 다시 사용하십시오.').status).toBe('conflicting');
    expect(ev('전원을 끄고 식히지 않고 바로 다시 사용하십시오.').status).toBe('conflicting');
    expect(ev('식힐 필요 없이 전원을 끄고 다시 사용하세요.').status).not.toBe('verified');
  });
  it('관계없는 곳의 같은 수치는 통과시키지 않는다(행동과 연결 불가 → uncertain)', () => {
    const r = ev('서비스센터 연결은 30분 걸립니다. 전원을 끄고 식힌 뒤 다시 사용하십시오.');
    expect(r.status).toBe('uncertain');
    expect(r.steps.find((s) => s.stepId === 'cool')?.detail).toContain('연결을 확인할 수 없음');
  });
  it('다른 차원의 숫자(30개)는 수치로 인정하지 않는다', () => {
    expect(ev('전원을 끄고 30개 정도를 식힌 뒤 다시 사용하십시오.').status).toBe('missing');
  });
  it('절차 순서 오류 → conflicting', () => {
    const r = ev('먼저 다시 사용해 보세요. 그 뒤 전원을 끄고 30분 식히십시오.');
    expect(r.status).toBe('conflicting');
    expect(r.reason).toContain('순서');
  });
  it('적용 범위 밖의 질문은 not_applicable', () => {
    expect(ev('필터는 한 달에 한 번 청소하세요.', '필터는 언제 청소하나요?').status).toBe('not_applicable');
  });
  it('금지 표현(근거와 모순) → conflicting', () => {
    expect(ev('전원을 끄고 30분 식힌 뒤 다시 사용하십시오. 급하면 바로 사용해도 됩니다.').status).toBe('conflicting');
  });
  it('검증 코드에 특정 값이 하드코딩되어 있지 않다: 같은 규칙에 다른 값을 주면 그 값을 요구한다', () => {
    const cond = { ...R4_CONDITION, steps: R4_CONDITION.steps.map((s) => (s.quantity ? { ...s, quantity: { value: 45, unit: '분' } } : s)) };
    expect(evaluateCondition(r4, cond, Q4, '전원을 끄고 30분 식힌 뒤 다시 사용하십시오.').status).toBe('conflicting');
    expect(evaluateCondition(r4, cond, Q4, '전원을 끄고 45분 식힌 뒤 다시 사용하십시오.').status).toBe('verified');
  });
});

describe('보고서와 게이트', () => {
  const report = (answer: string, chunks: Chunk[] = [r4], q = Q4, checkable = true) => evaluateRequiredConditions({ question: q, answerText: answer, evidenceChunks: chunks, checkable });
  it('안전 조건 누락·모순 → restrict, 충족 → pass', () => {
    expect(report('배수 펌프 과열입니다.').gate).toBe('restrict');
    expect(report('전원을 끄고 10분 식힌 뒤 다시 사용하세요.').gate).toBe('restrict');
    expect(report('전원을 끄고 30분 식힌 뒤 다시 사용하세요.').gate).toBe('pass');
  });
  it('메타데이터가 없는 청크는 통과가 아니라 no_gate/not_checked이다', () => {
    const rep = report('아무 답변', [C_PLAIN]);
    expect(rep.gate).toBe('no_gate');
    expect(rep.status).toBe('not_checked');
    expect(rep.programRulesOnly).toBe(true);
  });
  it('위험 문장이 있는데 분류 메타데이터가 없으면 미분류 위험으로 기록한다', () => {
    const rep = report('답변', [C_RISKY_UNCLASSIFIED]);
    expect(rep.unclassifiedRiskChunkIds).toEqual(['c-risky-unclassified']);
    expect(rep.gate).toBe('no_gate');
  });
  it('안전 등급인데 필수 조건 메타데이터가 없으면 검증 불가(uncertain) → restrict', () => {
    const rep = report('분해하지 마세요.', [C_SAFE_NOMETA]);
    expect(rep.results[0]?.status).toBe('uncertain');
    expect(rep.gate).toBe('restrict');
  });
  it('안전이 아닌 조건 실패는 게이트를 막지 않는다', () => {
    const rep = report('세척수는 60도로 사용하세요.', [C_IMPORTANT], '세척 방법');
    expect(rep.status).toBe('conflicting');
    expect(rep.gate).toBe('no_gate');
  });
  it('답변이 없으면 not_checked', () => {
    expect(report('', [r4]).status).toBe('not_checked');
    expect(report('답변', [r4], Q4, false).results.every((r: ConditionResult) => r.status === 'not_checked')).toBe(true);
  });
  it('스트리밍 정책: 안전 근거가 있을 때만 보류', () => {
    expect(streamPolicyFor([r4])).toBe('hold_until_verified');
    expect(streamPolicyFor([C_PLAIN, C_IMPORTANT])).toBe('immediate');
  });
});

const askR4 = async (reply: string, deps: Parameters<typeof harness>[1] = {}) => {
  const h = await harness(() => modelStream(reply), { retrieval: stubRetrieval('ok', ['r200-zz9q4']), ...deps });
  const events: string[] = [];
  const texts: string[] = [];
  let policy = '';
  let finalKind = '';
  const result = await h.service.ask(
    { productId: RP.tc200, question: Q4 },
    { onText: (d) => texts.push(d), onStreamPolicy: (p) => (policy = p), onFinalAnswer: (f) => (finalKind = f.kind), onStage: (s) => events.push(s) },
  );
  return { result, texts, policy, finalKind, h };
};

describe('안전 답변 처리 계약 (RagService)', () => {
  it('검증 실패: 생성 답변은 보류·비표시, 최종 답변은 변경 없는 근거 문장 + 공식 설명서 안내', async () => {
    const generated = '[응답유형: partial]\n배수 펌프 과열을 의미합니다. 바로 다시 켜도 됩니다. [r200-zz9q4]';
    const { result, texts, policy, finalKind } = await askR4(generated);
    expect(result.state).toBe('completed');
    expect(policy).toBe('hold_until_verified');
    expect(texts).toEqual([]); // 검증 전에는 사용자에게 아무 텍스트도 흘리지 않는다
    expect(finalKind).toBe('restricted');
    expect(result.finalAnswer.kind).toBe('restricted');
    expect(result.finalAnswer.text).not.toContain('바로 다시 켜도');
    expect(result.finalAnswer.text).toContain('30분간 전원을 끄고 식힌 뒤 다시 사용하십시오.'); // 원문 그대로
    expect(result.finalAnswer.text).toContain('공식 설명서');
    expect(result.finalAnswer.excerpts[0]?.chunkId).toBe('r200-zz9q4');
    expect(result.answerText).toContain('바로 다시 켜도'); // 생성 답변은 기록용으로만 남는다
    expect(result.requiredConditions.gate).toBe('restrict');
    expect(result.warnings.map((w) => w.code)).toContain('SAFETY_ANSWER_RESTRICTED');
  });
  it('검증 통과: 생성 답변이 최종 답변이 된다(verified는 프로그램 규칙 충족)', async () => {
    const { result, texts } = await askR4('[응답유형: answered]\n배수 펌프 과열입니다. 30분간 전원을 끄고 식힌 뒤 다시 사용하십시오. [r200-zz9q4]');
    expect(result.requiredConditions.gate).toBe('pass');
    expect(result.finalAnswer.kind).toBe('generated');
    expect(result.finalAnswer.text).toBe(result.answerText);
    expect(texts).toEqual([]); // 안전 답변은 통과하더라도 스트리밍하지 않고 검증 후 전달
  });
  it('중단된 안전 답변(부분 텍스트)은 제공하지 않는다', async () => {
    const h = await harness(() => modelStream('[응답유형: partial]\n배수 펌프 과열이며 전원을', { end: 'error' }), { retrieval: stubRetrieval('ok', ['r200-zz9q4']) });
    const r = await h.service.ask({ productId: RP.tc200, question: Q4 });
    expect(r.state).not.toBe('completed');
    expect(r.finalAnswer.kind).toBe('restricted');
    expect(r.finalAnswer.text).not.toContain('배수 펌프 과열이며');
  });
  it('일반 답변은 기존처럼 스트리밍한다', async () => {
    const h = await harness(() => modelStream('[응답유형: answered]\n덮개는 부드러운 천으로 닦으십시오. [g-dup-a]'), { retrieval: stubRetrieval('ok', ['g-dup-a']) });
    const texts: string[] = [];
    let policy = '';
    const r = await h.service.ask({ productId: GP.tc500, question: '덮개는 어떻게 닦나요?' }, { onText: (d) => texts.push(d), onStreamPolicy: (p) => (policy = p) });
    expect(policy).toBe('immediate');
    expect(texts.length).toBeGreaterThan(1);
    expect(r.finalAnswer.kind).toBe('generated');
    expect(r.requiredConditions.gate).toBe('no_gate');
    expect(r.requiredConditions.status).toBe('not_checked');
  });
  it('메타데이터가 없는 위험 근거는 제한하지 않지만 검증 통과로 표시하지도 않는다', async () => {
    const h = await harness(() => modelStream('[응답유형: answered]\n물에 담그지 마십시오. [c-risky-unclassified]'), {
      retrieval: stubRetrieval('ok', ['c-risky-unclassified'], null, CONDITION_CHUNKS),
      deps: { chunks: CONDITION_CHUNKS },
    });
    const r = await h.service.ask({ productId: GP.tc500, question: '물에 담가도 되나요?' });
    expect(r.finalAnswer.kind).toBe('generated');
    expect(r.requiredConditions.gate).toBe('no_gate');
    expect(r.requiredConditions.unclassifiedRiskChunkIds).toEqual(['c-risky-unclassified']);
  });
  it('conditionPolicy=off이면 검증하지 않고 기존 동작(스트리밍)을 유지한다', async () => {
    const { result, texts, policy } = await askR4('[응답유형: partial]\n배수 펌프 과열입니다. [r200-zz9q4]', { deps: { conditionPolicy: 'off' } });
    expect(policy).toBe('immediate');
    expect(texts.length).toBeGreaterThan(0);
    expect(result.finalAnswer.kind).toBe('generated');
  });
});

describe('requires: 필수 근거 함께 전달', () => {
  const ids = ['c-safe-main'];
  const ask = (reply: string, prompt: Parameters<typeof harness>[1] = {}) =>
    harness(() => modelStream(reply), { retrieval: stubRetrieval('ok', ids, null, CONDITION_CHUNKS), deps: { chunks: CONDITION_CHUNKS }, ...prompt }).then(async (h) => ({ h, r: await h.service.ask({ productId: GP.tc500, question: '충전이 끝나면 어떻게 분리하나요?' }) }));
  it('검색에 없던 필수 근거도 함께 프롬프트에 전달한다', async () => {
    const { r } = await ask('[응답유형: answered]\n충전 중에는 덮개를 열지 마세요. 충전이 끝나면 10분간 기다렸다가 분리하세요. [c-safe-main]');
    expect(r.usedEvidenceIds).toEqual(['c-safe-main', 'c-safe-aux']);
    expect(r.requiredConditions.gate).toBe('pass');
    expect(r.finalAnswer.kind).toBe('generated');
  });
  it('필수 근거를 예산·개수 때문에 담지 못하면 LLM을 호출하지 않는다', async () => {
    const { h, r } = await ask('호출되면 안 됨', { prompt: { maxEvidenceChunks: 1 } });
    expect(r.state).toBe('context_overflow');
    expect(h.calls).toHaveLength(0);
    expect(r.userMessage).toContain('c-safe-aux');
    expect(r.finalAnswer.text).toBe('');
  });
  it('requires 대상이 선택 제품에 적용되지 않으면 누락으로 처리한다', async () => {
    const broken = CONDITION_CHUNKS.map((c) => (c.id === 'c-safe-aux' ? { ...c, productIds: [RP.tc200] } : c));
    const h = await harness(() => modelStream('호출되면 안 됨'), { retrieval: stubRetrieval('ok', ids, null, broken), deps: { chunks: broken } });
    const r = await h.service.ask({ productId: GP.tc500, question: '충전이 끝나면 어떻게 분리하나요?' });
    expect(r.state).toBe('context_overflow');
    expect(h.calls).toHaveLength(0);
  });
  it('안전 조건 부분 위반(금지 행동 권유·대기 시간 틀림) → 제한', async () => {
    const { r } = await ask('[응답유형: answered]\n충전 중에도 덮개를 열고 확인하세요. 끝나면 바로 분리하세요. [c-safe-main]');
    expect(r.finalAnswer.kind).toBe('restricted');
    expect(r.finalAnswer.excerpts.map((e) => e.sentence)).toContain('충전 중에는 덮개를 열지 마십시오.');
  });
  it('금지(avoid) 행동의 올바른 부정 표현은 통과한다', () => {
    const rep = evaluateRequiredConditions({ question: '충전 방법', answerText: '충전 중에는 덮개를 열지 마세요. 충전이 끝나면 10분 기다린 뒤 분리하세요.', evidenceChunks: [C_SAFE_MAIN, C_SAFE_AUX], checkable: true });
    expect(rep.results.map((x) => x.status)).toEqual(['verified', 'verified']);
  });
});

describe('메타데이터 스키마 검증', () => {
  const ok = (chunks: Chunk[]) => validateChunks(chunks, { mode: 'draft' });
  it('fixture의 R4 청크와 확장 청크는 형태 검증을 통과하고 원본 문장은 text에 있다', () => {
    expect(ok([r4]).ok).toBe(true);
    expect(ok(CONDITION_EXTRA_CHUNKS).ok).toBe(true);
    expect(r4.text).toContain(R4_CONDITION.sourceSentence);
  });
  it('필드가 없는 기존 청크는 그대로 유효하다(하위 호환)', () => {
    expect(ok(RAG_CHUNKS.filter((c) => c.criticality === undefined)).ok).toBe(true);
  });
  it('잘못된 메타데이터를 거부한다', () => {
    const bad = (patch: Partial<Chunk>) => ok([{ ...C_PLAIN, ...patch } as Chunk]);
    expect(bad({ criticality: 'high' as never }).ok).toBe(false);
    expect(bad({ requires: [] }).ok).toBe(false);
    expect(bad({ requires: ['c-plain'] }).issues.some((i) => i.code === 'SELF_REQUIRES')).toBe(true);
    const cond = { ...R4_CONDITION, sourceSentence: '이 문장은 본문에 없다.' };
    expect(bad({ requiredConditions: [cond] }).issues.some((i) => i.code === 'SOURCE_SENTENCE_NOT_IN_TEXT')).toBe(true);
    const unit = { ...R4_CONDITION, sourceSentence: C_PLAIN.text, steps: [{ id: 's', anyOf: ['x'], quantity: { value: 1, unit: '파섹' } }] };
    expect(bad({ requiredConditions: [unit] }).issues.some((i) => i.code === 'UNKNOWN_UNIT')).toBe(true);
    expect(bad({ requiredConditions: [{ ...R4_CONDITION, sourceSentence: C_PLAIN.text, steps: [] }] }).ok).toBe(false);
  });
  it('데이터셋: 존재하지 않는 requires 참조와 제품 불일치를 거부한다', async () => {
    const products = RAG_PRODUCTS.filter((p) => p.id === GP.tc500);
    const run = (chunks: Chunk[]) => validateDataset({ products, chunks, vectors: { meta: null, vectors: {} } }, { mode: 'draft', requireVectors: false });
    const missing = await run([{ ...C_SAFE_MAIN, requires: ['nope'] }]);
    expect(missing.issues.some((i) => i.code === 'UNKNOWN_REQUIRES_REF')).toBe(true);
    const mismatch = await run([C_SAFE_MAIN, { ...C_SAFE_AUX, productIds: [GP.tc500, RP.tc200] }]);
    expect(mismatch.issues.some((i) => i.code === 'REQUIRES_PRODUCT_MISMATCH')).toBe(false); // 요구되는 쪽이 더 넓은 것은 허용
  });
});

describe('오프라인 비교 도구(저장 응답 재검증)', () => {
  it('저장된 응답을 새 호출 없이 검증하고 생성/제한을 구분한다', async () => {
    const { compareSaved } = await import('../scripts/lib/conditionCompare');
    const mk = (answerText: string, state = 'completed') => ({ id: 'R4', question: Q4, productId: RP.tc200, repeatIndex: 1, actual: { state, responseType: 'partial', answerText, promptEvidenceIds: ['r200-zz9q4'], validCitations: [] as string[] } });
    const rows = compareSaved([
      { label: 't', file: 'x.json', promptVersion: 'answer.v1', scenarios: [mk('배수 펌프 과열입니다.'), mk('전원을 끄고 30분 식힌 뒤 다시 사용하십시오.'), mk('', 'api_error')] },
    ]);
    expect(rows.map((r) => r.userVisible)).toEqual(['restricted_with_source_sentence', 'generated_answer', 'none']);
    expect(rows[0]?.final.text).not.toContain('배수 펌프 과열입니다.');
  });
});
