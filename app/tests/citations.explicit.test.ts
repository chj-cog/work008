/** E5 명시적 인용 마커 `[근거:청크ID]` 테스트. 모두 mock·결정적 규칙이며 실제 LLM이 이 형식을 지켰다는 증거가 아니다. */
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import {
  buildCitationSources,
  buildEvidenceItem,
  citationFormatFor,
  DefaultPromptBuilder,
  EXPLICIT_CITATION_FORMAT,
  hideIncompleteMarker,
  verifyCitations,
  type EvidenceItem,
} from '../src/generation';
import { citationSpecOf, getPromptTemplate, listPromptVersions, validatePromptTemplate } from '../src/prompts';
import { RAG_CHUNKS, RAG_PRODUCTS } from './fixtures/rag-dataset';
import { harness, modelStream, stubRetrieval } from './fixtures/rag-fixture';
import { RP } from './fixtures/retrieval-dataset';

const cfg = loadConfig().prompt;
const v1 = getPromptTemplate('answer.v1')!;
const v3 = getPromptTemplate('answer.v3')!;
const product = RAG_PRODUCTS.find((p) => p.id === RP.tc100)!;
const chunkById = new Map(RAG_CHUNKS.map((c) => [c.id, c]));
const item = (id: string): EvidenceItem => buildEvidenceItem(chunkById.get(id)!, product, 1, cfg, v3);

const E = (text: string, inPrompt = ['r100-filter'], retrieved = ['r100-filter', 'r100-e21'], complete = true) =>
  verifyCitations({ text, format: EXPLICIT_CITATION_FORMAT, spec: 'explicit', promptEvidence: inPrompt.map(item), retrievedIds: new Set(retrieved), chunkById, productId: product.id, textComplete: complete });
const L = (text: string) =>
  verifyCitations({ text, format: cfg.citationFormat, promptEvidence: [item('r100-filter')], retrievedIds: new Set(['r100-filter']), chunkById, productId: product.id, textComplete: true });

describe('1~3. 일반 대괄호 표현은 인용이 아니다(구조 추정 없음)', () => {
  it('일반 표현은 본문에 유지되고 무효 인용이 아니다', () => {
    const v = E('[TEST] [참고] 필터를 씻으세요. [근거:r100-filter]');
    expect(v.report.plainBrackets).toEqual(['[TEST]', '[참고]']);
    expect(v.report.invalid).toEqual([]);
    expect(v.report.status).toBe('ok');
    expect(v.sanitizedText).toContain('[TEST]');
    expect(v.sanitizedText).toContain('[참고]');
  });
  it('하이픈 포함 일반 표현([well-known])은 explicit에서 오탐되지 않는다(legacy는 오탐)', () => {
    const t = '[well-known] 안내입니다. [근거:r100-filter]';
    expect(E(t).report.invalid).toEqual([]);
    expect(E(t).report.plainBrackets).toContain('[well-known]');
    expect(L('[well-known] 안내입니다. [r100-filter]').report.invalid.map((x) => x.id)).toEqual(['well-known']); // 알려진 legacy 한계
  });
  it('숫자 포함 일반 표현([2024-05] [v2.1] [3] [ZZ-9Q4])도 일반이다', () => {
    const v = E('[2024-05] [v2.1] [3] [ZZ-9Q4] 필터. [근거:r100-filter]');
    expect(v.report.invalid).toEqual([]);
    expect(v.report.plainBrackets).toEqual(['[2024-05]', '[v2.1]', '[3]', '[ZZ-9Q4]']);
    expect(v.report.legacyIds).toEqual([]);
  });
  it('"근거"로 시작하지만 ID가 아닌 일반 표현([근거 없음])은 유지된다', () => {
    const v = E('[근거 없음] 확인할 수 없습니다.');
    expect(v.report.malformedMarkers).toEqual([]);
    expect(v.report.plainBrackets).toEqual(['[근거 없음]']);
    expect(v.sanitizedText).toBe('[근거 없음] 확인할 수 없습니다.');
  });
});

describe('4. 유효한 명시적 인용 + 출처는 데이터셋에서 가져온다', () => {
  it('유효 인용', () => {
    const v = E('한 달에 한 번 씻으세요. [근거:r100-filter]');
    expect(v.report.status).toBe('ok');
    expect(v.report.validIds).toEqual(['r100-filter']);
    expect(v.report.spec).toBe('explicit');
    expect(v.sanitizedText).toContain('[근거:r100-filter]');
  });
  it('출처 정보는 실제 청크·제품에서 온다(모델이 쓴 제목·URL이 아니다)', () => {
    const v = E('씻으세요. [근거:r100-filter] (문서: 가짜제목, https://evil.example/x)');
    const src = buildCitationSources(v.report.validIds, chunkById, product, product.id);
    const c = chunkById.get('r100-filter')!;
    expect(src).toEqual([{ chunkId: 'r100-filter', docTitle: c.docTitle, section: c.section, productId: product.id, productName: product.displayName, sourceUrl: c.sourceUrl }]);
    expect(JSON.stringify(src)).not.toContain('가짜제목');
  });
  it('semanticallyVerified는 ID가 유효해도 항상 false', () => {
    expect(E('씻으세요. [근거:r100-filter]').report.semanticallyVerified).toBe(false);
  });
});

describe('5~8. 존재하지 않는·다른 제품·선택되지 않은 ID', () => {
  it('접두어가 있는 존재하지 않는 ID는 무효이고 표시에서 제거된다', () => {
    const v = E('씻으세요. [근거:r999-fake]');
    expect(v.report.invalid).toEqual([{ id: 'r999-fake', reason: 'unknown_id', retrieved: false }]);
    expect(v.report.status).toBe('all_invalid');
    expect(v.sanitizedText).toBe('씻으세요.');
  });
  it('구분자가 없는 허위 ID도 접두어가 있으면 무효(legacy 구조 추정은 놓치던 경우)', () => {
    const v = E('씻으세요. [근거:FAKE123]');
    expect(v.report.invalid.map((x) => x.id)).toEqual(['FAKE123']);
    expect(L('씻으세요. [FAKE123]').report.invalid).toEqual([]); // legacy는 일반 표현으로 본다(알려진 한계)
  });
  it('다른 제품의 ID: 프롬프트에 없으면 not_in_prompt, 프롬프트에 있어도 제품이 다르면 wrong_product', () => {
    expect(E('x [근거:r200-zz9q4]').report.invalid[0]).toEqual({ id: 'r200-zz9q4', reason: 'not_in_prompt', retrieved: false });
    const other = RAG_PRODUCTS.find((p) => p.id === RP.tc200)!;
    const withOther = verifyCitations({
      text: 'x [근거:r200-zz9q4]',
      format: EXPLICIT_CITATION_FORMAT,
      spec: 'explicit',
      promptEvidence: [buildEvidenceItem(chunkById.get('r200-zz9q4')!, other, 1, cfg, v3)],
      retrievedIds: new Set(['r200-zz9q4']),
      chunkById,
      productId: product.id,
      textComplete: true,
    });
    expect(withOther.report.invalid[0]?.reason).toBe('wrong_product');
  });
  it('검색되었지만 프롬프트에서 제외된 ID는 not_in_prompt(retrieved=true)', () => {
    expect(E('x [근거:r100-e21]').report.invalid[0]).toEqual({ id: 'r100-e21', reason: 'not_in_prompt', retrieved: true });
  });
  it('유효·무효 혼재는 partially_invalid, 유효 인용은 유지', () => {
    const v = E('a [근거:r100-filter] b [근거:r999-fake]');
    expect(v.report.status).toBe('partially_invalid');
    expect(v.sanitizedText).toBe('a [근거:r100-filter] b');
  });
});

describe('9~11. 빈 ID·잘못된 형식·구형 형식', () => {
  it('빈 ID([근거:])는 형식 오류', () => {
    for (const m of ['[근거:]', '[근거: ]']) {
      const v = E(`씻으세요. ${m}`);
      expect(v.report.malformedMarkers).toEqual([{ marker: m, reason: 'empty_id' }]);
      expect(v.report.validIds).toEqual([]);
      expect(v.sanitizedText).toBe('씻으세요.');
    }
  });
  it.each([
    ['[근거 r100-filter]', 'bad_prefix'],
    ['[출처:r100-filter]', 'bad_prefix'],
    ['[근거：r100-filter]', 'bad_prefix'],
    ['[근거-r100-filter]', 'bad_prefix'],
    ['[근거:r100-filter, r100-e21]', 'multiple_ids'],
    ['[근거:내문서!]', 'invalid_id_shape'],
  ])('잘못된 마커 %s 는 유효 출처가 아니고 표시에서 제거된다', (marker, reason) => {
    const v = E(`씻으세요. ${marker}`, ['r100-filter', 'r100-e21']);
    expect(v.report.malformedMarkers).toEqual([{ marker, reason }]);
    expect(v.report.validIds).toEqual([]);
    expect(v.report.status).toBe('all_invalid');
    expect(v.sanitizedText).toBe('씻으세요.');
  });
  it('구형 [청크ID]는 유효 출처로 인정하지 않고 진단으로 기록하며 표시에서 제거한다', () => {
    const v = E('씻으세요. [r100-filter]');
    expect(v.report.validIds).toEqual([]);
    expect(v.report.legacyIds).toEqual(['r100-filter']);
    expect(v.report.status).toBe('all_invalid');
    expect(v.sanitizedText).toBe('씻으세요.');
    // 같은 답변을 legacy 규격으로 검증하면 유효 인용이다 → 규격이 다르면 판정이 다르다
    expect(L('씻으세요. [r100-filter]').report.validIds).toEqual(['r100-filter']);
  });
  it('구형과 정상이 섞이면 정상만 유효, 전체는 partially_invalid', () => {
    const v = E('a [근거:r100-filter] b [r100-e21]', ['r100-filter', 'r100-e21']);
    expect(v.report.validIds).toEqual(['r100-filter']);
    expect(v.report.legacyIds).toEqual(['r100-e21']);
    expect(v.report.status).toBe('partially_invalid');
  });
  it('괄호 없이 적힌 알려진 ID는 인용이 아니며 malformedIds로 기록한다', () => {
    const v = E('r100-filter 를 참고하세요.');
    expect(v.report.malformedIds).toEqual(['r100-filter']);
    expect(v.report.validIds).toEqual([]);
  });
});

describe('12. 중복 인용', () => {
  it('같은 ID를 여러 번 인용하면 validIds는 한 번, duplicateIds에 기록', () => {
    const v = E('a [근거:r100-filter] b [근거:r100-filter]');
    expect(v.report.validIds).toEqual(['r100-filter']);
    expect(v.report.duplicateIds).toEqual(['r100-filter']);
    expect(v.report.status).toBe('ok');
  });
});

describe('13. 스트리밍에서 분할된 마커', () => {
  it('표시용: 닫히지 않은 마지막 마커 조각은 숨긴다(출처로 표시 금지)', () => {
    expect(hideIncompleteMarker('필터를 씻으세요. [근')).toBe('필터를 씻으세요. ');
    expect(hideIncompleteMarker('필터를 씻으세요. [근거:r200-')).toBe('필터를 씻으세요. ');
    expect(hideIncompleteMarker('필터를 씻으세요. [근거:r100-filter]')).toBe('필터를 씻으세요. [근거:r100-filter]');
    expect(hideIncompleteMarker('안내')).toBe('안내');
  });
  it.each([1, 2, 3, 5])('SSE 조각 크기 %i로 마커가 분할되어도 완료 후 최종 검증은 유효 인용으로 판정한다', async (size) => {
    const h = await harness(() => modelStream('[응답유형: answered]\n한 달에 한 번 씻으세요. [근거:r100-filter]', { chunkSize: size }), { retrieval: stubRetrieval('ok', ['r100-filter']), prompt: { promptVersion: 'answer.v3' } });
    const seen: string[] = [];
    const r = await h.service.ask({ productId: RP.tc100, question: '필터는 어떻게 청소하나요?' }, { onText: (_d, full) => seen.push(full) });
    expect(r.citations.validIds).toEqual(['r100-filter']);
    expect(r.citations.status).toBe('ok');
    expect(r.citationSources.map((s) => s.chunkId)).toEqual(['r100-filter']);
    // 스트리밍 도중 텍스트는 검증 전이므로 마커 조각을 포함할 수 있다 — 화면에는 hideIncompleteMarker를 거쳐야 한다
    expect(seen.length).toBeGreaterThan(1);
  });
  it('끝내 닫히지 않은 마커는 형식 오류(unclosed)이며 유효 출처가 아니다', () => {
    const v = E('씻으세요. [근거:r100-fil');
    expect(v.report.malformedMarkers).toEqual([{ marker: '[근거:r100-fil', reason: 'unclosed' }]);
    expect(v.report.validIds).toEqual([]);
    expect(v.sanitizedText).toBe('씻으세요.');
  });
});

describe('14. 인용 누락', () => {
  it('완료된 답변에 인용이 없으면 missing, 미완료면 not_checked, 빈 답변은 not_checked', () => {
    expect(E('씻으세요.').report.status).toBe('missing');
    expect(E('씻으세요.', ['r100-filter'], [], false).report.status).toBe('not_checked');
    expect(E('').report.status).toBe('not_checked');
  });
  it('서비스에서 인용 누락·형식 오류·구형 형식은 경고로 전달된다', async () => {
    const run = async (reply: string) => {
      const h = await harness(() => modelStream(reply), { retrieval: stubRetrieval('ok', ['r100-filter']), prompt: { promptVersion: 'answer.v3' } });
      return (await h.service.ask({ productId: RP.tc100, question: '필터는 어떻게 청소하나요?' })).warnings.map((w) => w.code);
    };
    expect(await run('[응답유형: answered]\n한 달에 한 번 씻으세요.')).toContain('CITATION_MISSING');
    expect(await run('[응답유형: answered]\n씻으세요. [근거:]')).toEqual(expect.arrayContaining(['CITATION_MALFORMED', 'NO_VALID_CITATION']));
    expect(await run('[응답유형: answered]\n씻으세요. [r100-filter]')).toEqual(expect.arrayContaining(['CITATION_LEGACY_FORMAT', 'NO_VALID_CITATION']));
  });
  it('rawAnswerText는 모델 원문 그대로, answerText(표시용)는 무효 마커가 제거된다', async () => {
    const h = await harness(() => modelStream('[응답유형: answered]\n씻으세요. [근거:r999-fake] [TEST]'), { retrieval: stubRetrieval('ok', ['r100-filter']), prompt: { promptVersion: 'answer.v3' } });
    const r = await h.service.ask({ productId: RP.tc100, question: '필터는 어떻게 청소하나요?' });
    expect(r.rawAnswerText).toContain('[근거:r999-fake]');
    expect(r.answerText).not.toContain('r999-fake');
    expect(r.answerText).toContain('[TEST]');
    expect(r.citationSources).toEqual([]);
  });
});

describe('15. 프롬프트 버전과 파서 규격의 일치', () => {
  it('v1·v2는 legacy, v3는 explicit이며 기본 프롬프트는 v1이다', () => {
    expect(cfg.promptVersion).toBe('answer.v1');
    expect(listPromptVersions()).toEqual(['answer.v1', 'answer.v2', 'answer.v3']);
    expect(citationSpecOf(getPromptTemplate('answer.v1')!)).toBe('legacy');
    expect(citationSpecOf(getPromptTemplate('answer.v2')!)).toBe('legacy');
    expect(citationSpecOf(v3)).toBe('explicit');
    for (const id of listPromptVersions()) expect(validatePromptTemplate(getPromptTemplate(id)!)).toEqual([]);
  });
  it('프롬프트가 안내하는 마커 형식과 파서 형식이 같다', () => {
    expect(citationFormatFor('explicit', cfg.citationFormat)).toBe('[근거:{chunkId}]');
    expect(citationFormatFor('legacy', cfg.citationFormat)).toBe(cfg.citationFormat);
    const sys3 = new DefaultPromptBuilder(v3, cfg).systemText();
    const sys1 = new DefaultPromptBuilder(v1, cfg).systemText();
    expect(sys3).toContain('[근거:청크ID]');
    expect(sys1).not.toContain('근거:청크ID');
    expect(sys1).toContain('[청크ID]');
  });
  it('서비스 결과의 규격이 프롬프트 버전과 일치한다', async () => {
    for (const [ver, spec] of [['answer.v1', 'legacy'], ['answer.v2', 'legacy'], ['answer.v3', 'explicit']] as const) {
      const h = await harness(() => modelStream('[응답유형: answered]\n씻으세요. [근거:r100-filter] [r100-filter]'), { retrieval: stubRetrieval('ok', ['r100-filter']), prompt: { promptVersion: ver } });
      const r = await h.service.ask({ productId: RP.tc100, question: '필터는 어떻게 청소하나요?' });
      expect(r.promptVersion).toBe(ver);
      expect(r.citations.spec).toBe(spec);
    }
  });
  it('v3는 v1에서 인용 관련 부분(규칙 5, citation 문구, 규격 표시)만 다르다', () => {
    const strip = (t: typeof v1) => {
      const c = JSON.parse(JSON.stringify(t)) as typeof v1;
      c.system.rules[4] = '';
      c.system.citation = '';
      return { ...c, id: '', version: '', description: '', citationSpec: undefined };
    };
    expect(strip(v3)).toEqual(strip(v1));
    expect(v3.system.rules).toHaveLength(v1.system.rules.length);
    expect(v3.system.rules[9]).toBe(v1.system.rules[9]); // URL 규칙 유지
    expect(v3.system.rules[4]).toContain('[근거:청크ID]');
  });
  it('v1·v2의 legacy 동작은 그대로다(구형 마커가 유효 인용)', () => {
    expect(L('씻으세요. [r100-filter]').report.validIds).toEqual(['r100-filter']);
    expect(L('씻으세요. [r100-filter]').report.spec).toBe('legacy');
  });
});

describe('16. E4 안전 검증과 제한 답변은 v3에서도 유지된다', () => {
  const Q4 = 'ZZ-9Q4가 급수 센서 문제인가요?';
  const askR4 = async (reply: string | Response, extra: Parameters<typeof harness>[1] = {}) => {
    const h = await harness(() => (typeof reply === 'string' ? modelStream(reply) : reply), { retrieval: stubRetrieval('ok', ['r200-zz9q4']), prompt: { promptVersion: 'answer.v3' }, ...extra });
    const texts: string[] = [];
    const finals: string[] = [];
    const r = await h.service.ask({ productId: RP.tc200, question: Q4 }, { onText: (d) => texts.push(d), onFinalAnswer: (f) => finals.push(f.kind) });
    return { r, texts, finals, h };
  };
  it('필수 조건 누락 → 생성 답변 비노출·제한 답변, 인용은 유효해도 안전 검증과 별개', async () => {
    const { r, texts, finals } = await askR4('[응답유형: partial]\n배수 펌프 과열을 의미합니다. [근거:r200-zz9q4]');
    expect(r.citations.status).toBe('ok'); // 인용 ID는 유효
    expect(r.requiredConditions.gate).toBe('restrict'); // 그러나 필수 조건 누락
    expect(r.finalAnswer.kind).toBe('restricted');
    expect(r.finalAnswer.text).not.toContain('배수 펌프 과열을 의미합니다');
    expect(r.finalAnswer.text).toContain('30분간 전원을 끄고 식힌 뒤 다시 사용하십시오.');
    expect(r.answerText).toContain('배수 펌프 과열을 의미합니다'); // 생성 답변은 기록용
    expect(r.streamPolicy).toBe('hold_until_verified');
    expect(texts).toEqual([]);
    expect(finals).toEqual(['restricted']);
    expect(r.warnings.map((w) => w.code)).toContain('SAFETY_ANSWER_RESTRICTED');
  });
  it('필수 조건 충족 → 생성 답변 제공(스트리밍은 검증 후)', async () => {
    const { r, texts } = await askR4('[응답유형: answered]\n전원을 끄고 30분 식힌 뒤 다시 사용하십시오. [근거:r200-zz9q4]');
    expect(r.requiredConditions.gate).toBe('pass');
    expect(r.finalAnswer.kind).toBe('generated');
    expect(r.finalAnswer.text).toBe(r.answerText);
    expect(texts).toEqual([]);
  });
  it('인용이 구형이어도 안전 검증은 독립적으로 동작한다', async () => {
    const { r } = await askR4('[응답유형: answered]\n전원을 끄고 30분 식힌 뒤 다시 사용하십시오. [r200-zz9q4]');
    expect(r.citations.legacyIds).toEqual(['r200-zz9q4']);
    expect(r.requiredConditions.gate).toBe('pass');
    expect(r.finalAnswer.kind).toBe('generated');
  });
  it('중단된 안전 답변(부분 텍스트)은 노출하지 않는다', async () => {
    const { r, texts } = await askR4(modelStream('[응답유형: partial]\n배수 펌프 과열이며 [근거:r200-', { end: 'error' }));
    expect(r.state).not.toBe('completed');
    expect(r.finalAnswer.kind).toBe('restricted');
    expect(r.finalAnswer.text).not.toContain('배수 펌프 과열이며');
    expect(texts).toEqual([]);
  });
  it('requires 근거를 담지 못하면 LLM을 호출하지 않는다(v3)', async () => {
    const { CONDITION_CHUNKS } = await import('./fixtures/conditions-dataset');
    const { GP } = await import('./fixtures/rag-dataset');
    const h = await harness(() => modelStream('호출되면 안 됨'), { retrieval: stubRetrieval('ok', ['c-safe-main'], null, CONDITION_CHUNKS), deps: { chunks: CONDITION_CHUNKS }, prompt: { promptVersion: 'answer.v3', maxEvidenceChunks: 1 } });
    const r = await h.service.ask({ productId: GP.tc500, question: '충전이 끝나면 어떻게 분리하나요?' });
    expect(r.state).toBe('context_overflow');
    expect(h.calls).toHaveLength(0);
  });
  it('일반 답변은 v3에서도 기존처럼 스트리밍한다', async () => {
    const h = await harness(() => modelStream('[응답유형: answered]\n한 달에 한 번 씻으세요. [근거:r100-filter]'), { retrieval: stubRetrieval('ok', ['r100-filter']), prompt: { promptVersion: 'answer.v3' } });
    const texts: string[] = [];
    const r = await h.service.ask({ productId: RP.tc100, question: '필터는 어떻게 청소하나요?' }, { onText: (d) => texts.push(d) });
    expect(r.streamPolicy).toBe('immediate');
    expect(texts.length).toBeGreaterThan(1);
    expect(r.finalAnswer.kind).toBe('generated');
  });
});

describe('check:rag 보고서 확장', () => {
  it('생성 답변 평가와 최종 답변 평가를 분리하고 제한 답변을 모델 성공으로 세지 않는다', async () => {
    const { RAG_SCENARIOS } = await import('../scripts/lib/ragScenarios');
    const { evaluateScenario } = await import('../scripts/lib/ragEval');
    const { finalAnswerAssessment, toJson, toMarkdown } = await import('../scripts/lib/ragReport');
    const s = RAG_SCENARIOS.find((x) => x.id === 'R4')!;
    const h = await harness(() => modelStream('[응답유형: partial]\n배수 펌프 과열입니다. [근거:r200-zz9q4]'), { retrieval: stubRetrieval('ok', ['r200-zz9q4']), prompt: { promptVersion: 'answer.v3' } });
    const result = await h.service.ask({ productId: s.productId, question: s.question });
    const evaluation = evaluateScenario(s, result, chunkById);
    const a = finalAnswerAssessment(result, evaluation);
    expect(a.finalAnswer.restrictedByProgram).toBe(true);
    expect(a.finalAnswer.modelSuccessCredited).toBe(false);
    expect(a.generatedAnswer.autoVerdict).toBe(evaluation.autoVerdict); // 제한과 무관하게 생성 답변 판정 유지
    const settings = { scenarioVersion: 'x', startedAt: 't', practiceMode: true, authentication: '미적용(실습 모드, 인증 없는 서버)' as const, modelName: 'm', promptVersion: 'answer.v3', evidencePolicy: 'whole_chunk', safetyOmission: 'block', systemPromptChars: 1, citationSpec: 'explicit' as const, citationFormat: '[근거:{chunkId}]', requiredConditionPolicy: 'enforce' as const, repeat: 1, ragRequest: { temperature: 0, maxTokens: 768, stream: true, enableThinkingSent: false, responseFormatSent: false }, apiDefaults: { temperature: 0, maxTokens: 1024, responseFormat: 'json_object', enableThinking: false }, retrieval: {}, prompt: {}, embedding: { model: 'e', revision: null, dtype: null }, dataset: 'd', sequential: true as const };
    const rec = [{ scenario: s, result, evaluation }];
    const json = JSON.parse(toJson(settings, rec, [])) as { scenarios: { actual: { requiredConditions: { status: string; gate: string; conditions: { reason: string }[] }; streamPolicy: string; finalAnswerKind: string; citation: { spec: string } } }[] };
    const act = json.scenarios[0]!.actual;
    expect(act.requiredConditions.gate).toBe('restrict');
    expect(act.requiredConditions.conditions[0]?.reason).toBeTruthy();
    expect(act.streamPolicy).toBe('hold_until_verified');
    expect(act.finalAnswerKind).toBe('restricted');
    expect(act.citation.spec).toBe('explicit');
    const md = toMarkdown(settings, rec, []);
    expect(md).toContain('인용 규격: explicit [근거:{chunkId}]');
    expect(md).toContain('최종 제공 답변(프로그램 제한 답변)');
    expect(md).toContain('제한 답변 제공은 모델 답변 성공이 아님');
  });
});
