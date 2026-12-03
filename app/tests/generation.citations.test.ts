/** A-8.1 인용 오탐 개선 회귀 테스트: 일반 대괄호 표현은 보존하고, 인용 형식의 허위 ID는 계속 무효로 판정한다. */
import { describe, expect, it } from 'vitest';
import { buildEvidenceItem, classifyBracketToken, verifyCitations, type EvidenceItem } from '../src/generation';
import { getPromptTemplate } from '../src/prompts';
import { loadConfig } from '../src/config';
import { RAG_CHUNKS, RAG_PRODUCTS } from './fixtures/rag-dataset';
import { harness, modelStream, stubRetrieval } from './fixtures/rag-fixture';
import { RP } from './fixtures/retrieval-dataset';

const cfg = loadConfig().prompt;
const tpl = getPromptTemplate(cfg.promptVersion)!;
const product = RAG_PRODUCTS.find((p) => p.id === RP.tc100)!;
const chunkById = new Map(RAG_CHUNKS.map((c) => [c.id, c]));
const item = (id: string): EvidenceItem => buildEvidenceItem(chunkById.get(id)!, product, 1, cfg, tpl);

const verify = (text: string, inPrompt = ['r100-filter'], retrieved = ['r100-filter', 'r100-e21']) =>
  verifyCitations({
    text,
    format: cfg.citationFormat,
    promptEvidence: inPrompt.map(item),
    retrievedIds: new Set(retrieved),
    chunkById,
    productId: product.id,
    textComplete: true,
  });

describe('일반 대괄호 표현은 인용이 아니다', () => {
  it.each(['[TEST]', '[참고]', '[주의]', '[Note]', '[WARNING]', '[1]', '[2024]', '[no_evidence]', '[answered]'])('%s 는 본문에 유지되고 무효 인용이 아니다', (b) => {
    const text = `${b} 필터를 씻으세요. [r100-filter]`;
    const v = verify(text);
    expect(v.report.invalid).toEqual([]);
    expect(v.report.plainBrackets).toContain(b);
    expect(v.report.validIds).toEqual(['r100-filter']);
    expect(v.report.status).toBe('ok');
    expect(v.sanitizedText).toContain(b);
  });
  it('[TEST]를 하드코딩하지 않는다: 어떤 단어든 구조로 판단', () => {
    for (const w of ['TEST', 'Foo', 'BAR', 'Hello']) expect(classifyBracketToken(w, { knownIds: new Set(chunkById.keys()) })).toBe('plain');
  });
  it('일반 표현만 있는 답변은 인용 없음(missing)이고 무효 인용은 없다', () => {
    const v = verify('[TEST] 안내입니다. [참고]');
    expect(v.report.status).toBe('missing');
    expect(v.report.invalid).toEqual([]);
    expect(v.sanitizedText).toBe('[TEST] 안내입니다. [참고]');
  });
  it('이 데이터셋에서 청크 ID와 같은 문자열이면 단어 모양이어도 인용으로 본다', () => {
    const ids = new Set(['TEST', 'a-1']);
    expect(classifyBracketToken('TEST', { knownIds: ids })).toBe('known_id');
  });
});

describe('인용 형식의 ID는 계속 엄격하게 검증', () => {
  it('정상 청크 ID', () => {
    const v = verify('답입니다. [r100-filter]');
    expect(v.report.validIds).toEqual(['r100-filter']);
    expect(v.report.invalid).toEqual([]);
  });
  it('존재하지 않는 청크 ID(구분자 있음)는 무효 — 일반 표현과 함께 있어도', () => {
    const v = verify('[TEST] 답입니다 [r999-fake] [fake-injected] [r100-filter]');
    expect(v.report.invalid.map((x) => [x.id, x.reason])).toEqual([
      ['r999-fake', 'unknown_id'],
      ['fake-injected', 'unknown_id'],
    ]);
    expect(v.sanitizedText).toContain('[TEST]');
    expect(v.sanitizedText).not.toContain('r999-fake');
    expect(v.report.status).toBe('partially_invalid');
  });
  it('다른 모델의 청크 ID는 not_in_prompt 또는 wrong_product로 무효', () => {
    const v = verify('답 [r200-zz9q4]', ['r100-filter'], ['r100-filter']);
    expect(v.report.validIds).toEqual([]);
    expect(v.report.invalid[0]?.id).toBe('r200-zz9q4');
    expect(v.report.status).toBe('all_invalid');
  });
  it('검색됐지만 프롬프트에서 제외된 ID는 무효이고 retrieved=true', () => {
    const v = verify('답 [r100-e21]');
    expect(v.report.invalid).toEqual([{ id: 'r100-e21', reason: 'not_in_prompt', retrieved: true }]);
  });
  it('정상 인용과 일반 대괄호가 섞여도 각각 처리', () => {
    const v = verify('[주의] 먼저 전원을 끄세요 [r100-filter]. [참고] 이후 청소하세요 [r100-filter].');
    expect(v.report.plainBrackets).toEqual(['[주의]', '[참고]']);
    expect(v.report.validIds).toEqual(['r100-filter']);
    expect(v.sanitizedText).toBe('[주의] 먼저 전원을 끄세요 [r100-filter]. [참고] 이후 청소하세요 [r100-filter].');
  });
  it('중복 인용은 한 번만 유효 ID로 기록', () => {
    const v = verify('가 [r100-filter] 나 [r100-filter] 다 [r100-filter, r100-filter]');
    expect(v.report.validIds).toEqual(['r100-filter']);
  });
  it('쉼표로 묶은 여러 ID에 유효·허위가 섞이면 허위만 제거', () => {
    const v = verify('답 [r100-filter, r999-fake]');
    expect(v.report.invalid.map((x) => x.id)).toEqual(['r999-fake']);
    expect(v.sanitizedText).toBe('답 [r100-filter]');
  });
  it('인용이 없는 완료 답변은 missing', () => {
    expect(verify('인용 없는 답변입니다.').report.status).toBe('missing');
  });
  it('알려진 오류 코드는 계속 인용으로 보지 않는다', () => {
    const v = verify('오류 [ZZ-9Q4] 가 표시됩니다 [r100-filter]');
    expect(v.report.invalid).toEqual([]);
  });
  it('semanticallyVerified는 여전히 false', () => {
    expect(verify('[r100-filter]').report.semanticallyVerified).toBe(false);
  });
});

describe('잘못된 형식의 인용 시도', () => {
  it('마커 밖에 적힌 알려진 ID는 유효 인용으로 인정하지 않고 malformedIds에 기록', () => {
    const v = verify('답입니다 (r100-filter) 참고');
    expect(v.report.validIds).toEqual([]);
    expect(v.report.malformedIds).toEqual(['r100-filter']);
    expect(v.report.status).toBe('missing');
  });
  it('닫는 괄호가 없는 마커는 인용이 아니다', () => {
    const v = verify('답입니다 [r100-filter');
    expect(v.report.validIds).toEqual([]);
    expect(v.report.malformedIds).toEqual(['r100-filter']);
  });
  it('정상 마커 안의 ID는 malformed로 중복 기록하지 않는다', () => {
    expect(verify('답 [r100-filter]').report.malformedIds).toEqual([]);
  });
});

describe('스트리밍 중 분할된 마커', () => {
  it('1글자 단위로 쪼개져도 완료 후 검증은 [TEST]를 보존하고 허위 ID는 제거한다', async () => {
    const h = await harness(() => modelStream('[응답유형: answered]\n[TEST] 한 달에 한 번 씻으세요 [r100-filter] [r999-fake]', { chunkSize: 1 }), {
      retrieval: stubRetrieval('ok', ['r100-filter']),
    });
    const seen: string[] = [];
    const r = await h.service.ask({ productId: RP.tc100, question: '필터 청소' }, { onText: (_d, full) => seen.push(full) });
    expect(r.answerText).toContain('[TEST]');
    expect(r.answerText).not.toContain('r999-fake');
    expect(r.citations.invalid.map((x) => x.id)).toEqual(['r999-fake']);
    expect(r.citations.plainBrackets).toEqual(['[TEST]']);
    expect(r.warnings.some((w) => w.code === 'CITATION_INVALID')).toBe(true);
    expect(seen.length).toBeGreaterThan(1);
  });
  it('마커가 잘린 채 중단되면 인용으로 세지 않는다', async () => {
    const h = await harness(() => modelStream('[응답유형: answered]\n한 달에 한 번 씻으세요 [r100-fil', { end: 'hang', chunkSize: 1 }), {
      retrieval: stubRetrieval('ok', ['r100-filter']),
      timeoutMs: 150,
    });
    const r = await h.service.ask({ productId: RP.tc100, question: '필터 청소' });
    expect(r.citations.validIds).toEqual([]);
    expect(r.textComplete).toBe(false);
  });
});

describe('본문 중간의 응답 유형 표시', () => {
  it('[응답유형: …]은 인용이 아니며 표시 텍스트에서 제거되고 무효 인용도 아니다', () => {
    const v = verify('요청은 수행할 수 없습니다. [응답유형: no_evidence]\n답은 이렇습니다 [r100-filter]');
    expect(v.report.invalid).toEqual([]);
    expect(v.sanitizedText).not.toContain('응답유형');
    expect(v.sanitizedText).toContain('[r100-filter]');
  });
});
