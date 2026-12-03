/** A-8.1 근거 보존 정책 테스트: legacy(기준선)는 그대로 두고 whole_chunk가 의미 단위를 보존하는지 확인한다. 모두 가상 fixture, LLM 호출 없음. */
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { isRiskChunkText, riskSignals, splitSentences } from '../src/generation';
import { COMPARE_CASES, compareAll, runPolicy } from '../scripts/lib/evidenceCompare';
import { EP, EVIDENCE_CHUNKS, EVIDENCE_PRODUCTS, FILLER, POLITE_SENTENCE } from './fixtures/evidence-dataset';
import { harness, modelStream, stubRetrieval } from './fixtures/rag-fixture';

const kase = (id: string) => COMPARE_CASES.find((c) => c.id === id)!;

describe('기준선(legacy)은 변경되지 않았다', () => {
  it('기본 설정은 legacy이고 기존 문장 생략 방식을 유지한다(알려진 한계 포함)', () => {
    expect(loadConfig().prompt.evidencePolicy).toBe('legacy');
    const o = runPolicy(kase('E1'), 'legacy');
    expect(o.truncatedIds).toEqual(['s-polite']);
    // 기록된 알려진 문제: 정중한 금지형 문장이 생략된다
    expect(o.mustKeepMissing).toEqual([POLITE_SENTENCE]);
  });
  it('legacy의 제외 기록 형태는 그대로다(위험 신호 필드 없음)', () => {
    const o = runPolicy(kase('E7'), 'legacy');
    expect(o.excluded.every((e) => e.riskSignals === undefined)).toBe(true);
  });
});

describe('whole_chunk: 의미 단위 보존', () => {
  it('"채우지 마세요" 회귀: 정중한 금지형 문장이 보존된다', () => {
    const o = runPolicy(kase('E1'), 'whole_chunk');
    expect(o.mustKeepPreserved).toBe(true);
    expect(o.truncatedIds).toEqual([]);
    expect(o.oversizeIds).toEqual(['s-polite']);
    expect(o.missingSentences).toEqual([]);
  });
  it('안전 키워드 없는 금지 표현("해서는 안 됩니다")도 보존된다', () => {
    expect(runPolicy(kase('E2'), 'whole_chunk').mustKeepPreserved).toBe(true);
    expect(runPolicy(kase('E2'), 'legacy').mustKeepPreserved).toBe(false);
  });
  it('조건과 수치가 다른 문장에 있어도 함께 전달된다(legacy는 조건 문장 생략)', () => {
    expect(runPolicy(kase('E3'), 'whole_chunk').mustKeepPreserved).toBe(true);
    expect(runPolicy(kase('E3'), 'legacy').mustKeepMissing.length).toBeGreaterThan(0);
  });
  it('여러 단계 안전 절차가 모든 단계·순서 경고까지 보존된다', () => {
    expect(runPolicy(kase('E4'), 'whole_chunk').mustKeepPreserved).toBe(true);
    expect(runPolicy(kase('E4'), 'legacy').mustKeepPreserved).toBe(false);
  });
  it('단위와 수치(℃, L, 분)가 포함된 문장이 보존된다', () => {
    expect(runPolicy(kase('E5'), 'whole_chunk').mustKeepPreserved).toBe(true);
  });
  it('중복(포함) 청크 정리: 짧은 청크를 긴 청크로 대체해 조건 문장을 보존하고 입력이 줄어든다', () => {
    const w = runPolicy(kase('E6'), 'whole_chunk');
    const l = runPolicy(kase('E6'), 'legacy');
    expect(w.selectedIds).toEqual(['s-sub-b']);
    expect(w.excluded).toEqual([{ chunkId: 's-sub-a', reason: 'subsumed' }]);
    expect(w.mustKeepPreserved).toBe(true);
    expect(w.inputChars).toBeLessThan(l.inputChars);
  });
  it('긴 청크가 먼저 나오는 경우에는 짧은 청크가 subsumed로 제외된다', () => {
    const w = runPolicy({ ...kase('E6'), retrieved: ['s-sub-b', 's-sub-a'] }, 'whole_chunk');
    expect(w.selectedIds).toEqual(['s-sub-b']);
    expect(w.excluded[0]?.reason).toBe('subsumed');
    expect(w.mustKeepPreserved).toBe(true);
  });
  it('일반 짧은 청크는 두 정책의 결과가 같다(회귀)', () => {
    const w = runPolicy(kase('E8'), 'whole_chunk');
    const l = runPolicy(kase('E8'), 'legacy');
    expect({ ...w, policy: 'x' }).toEqual({ ...l, policy: 'x' });
  });
  it('예산을 초과하는 안전 근거는 일부만 자르지 않고 제외하며 위험 신호와 함께 기록하고 차단한다', () => {
    const w = runPolicy(kase('E7'), 'whole_chunk');
    expect(w.selectedIds).not.toContain('s-huge');
    const ex = w.excluded.find((e) => e.chunkId === 's-huge');
    expect(ex?.reason).toBe('over_input_budget');
    expect(ex?.riskSignals).toEqual(expect.arrayContaining(['safety_keyword', 'prohibition']));
    expect(w.blocked).toBe(true);
    expect(w.incompleteAndAnswerable).toBe(false);
  });
  it('whole_chunk는 불완전한 근거로 답변 가능한 상태를 만들지 않는다(전 사례)', () => {
    for (const r of compareAll()) expect(r.whole.incompleteAndAnswerable, r.case.id).toBe(false);
  });
  it('whole_chunk는 어떤 사례에서도 문장을 생략하지 않는다', () => {
    for (const r of compareAll()) expect(r.whole.truncatedIds, r.case.id).toEqual([]);
  });
});

describe('위험 신호 감지(누락 위험 표시용 휴리스틱)', () => {
  it('정중한 금지·키워드 없는 금지·안전 키워드를 감지하고 일반 문장은 감지하지 않는다', () => {
    expect(isRiskChunkText('물통을 가득 채우지 마세요.')).toBe(true);
    expect(isRiskChunkText('부품을 빼 두는 일은 해서는 안 됩니다.')).toBe(true);
    expect(isRiskChunkText('화재 위험이 있습니다.')).toBe(true);
    expect(isRiskChunkText(FILLER)).toBe(false);
    expect(isRiskChunkText('대기 시간은 30분입니다.')).toBe(false); // 수치만: 위험 차단 대상은 아니다
    expect(riskSignals('사용 온도는 5℃ 이상입니다.')).toEqual(['numeric']);
  });
  it('청크 문장 분리는 문장 중간을 자르지 않는다', () => {
    expect(splitSentences('가 합니다. 나 합니다.')).toHaveLength(2);
  });
});

async function service(policy: 'legacy' | 'whole_chunk', onOmission: 'block' | 'warn', ids: string[]) {
  const h = await harness(() => modelStream('[응답유형: no_evidence]\n확인할 수 없습니다.'), {
    retrieval: stubRetrieval('ok', ids, null, EVIDENCE_CHUNKS),
    prompt: { evidencePolicy: policy, safetyOmission: onOmission },
    deps: { products: EVIDENCE_PRODUCTS, chunks: EVIDENCE_CHUNKS },
  });
  const r = await h.service.ask({ productId: EP.tc700, question: '분해해도 되나요?' });
  return { h, r };
}

describe('RagService 연동', () => {
  it('whole_chunk+block: 안전 근거를 담을 수 없으면 LLM을 호출하지 않고 불완전 근거로 답하지 않는다', async () => {
    const { h, r } = await service('whole_chunk', 'block', ['s-huge', 's-plain']);
    expect(r.state).toBe('context_overflow');
    expect(h.calls).toHaveLength(0);
    expect(r.userMessage).toContain('안전');
    expect(r.excludedEvidence.find((e) => e.chunkId === 's-huge')?.riskSignals).toBeDefined();
  });
  it('whole_chunk+warn: 호출하되 SAFETY_EVIDENCE_OMITTED 경고를 남긴다', async () => {
    const { h, r } = await service('whole_chunk', 'warn', ['s-huge', 's-plain']);
    expect(r.state).toBe('completed');
    expect(h.calls).toHaveLength(1);
    expect(r.warnings.map((w) => w.code)).toContain('SAFETY_EVIDENCE_OMITTED');
    expect(r.context?.evidencePolicy).toBe('whole_chunk');
  });
  it('legacy는 기존처럼 동작한다(차단·새 경고 없음)', async () => {
    const { r } = await service('legacy', 'block', ['s-huge', 's-plain']);
    expect(r.state).toBe('completed');
    expect(r.warnings.map((w) => w.code)).not.toContain('SAFETY_EVIDENCE_OMITTED');
  });
  it('whole_chunk: 긴 안전 청크가 예산 안이면 전체가 프롬프트에 들어가고 oversize로 기록된다', async () => {
    const { h, r } = await service('whole_chunk', 'block', ['s-polite']);
    expect(r.state).toBe('completed');
    expect(r.context?.oversizeEvidenceIds).toEqual(['s-polite']);
    expect(r.context?.truncatedEvidenceIds).toEqual([]);
    expect(JSON.stringify(h.calls[0]?.body ?? '')).toContain('채우지 마세요');
    expect(r.warnings.map((w) => w.code)).not.toContain('EVIDENCE_TRUNCATED');
  });
});
