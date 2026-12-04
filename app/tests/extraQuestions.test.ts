import { describe, expect, it } from 'vitest';
import { EXTRA_QUESTIONS, EXTRA_QUESTION_SET_ID } from '../scripts/lib/extraQuestions';
import { a8Cases, questionSetId } from '../scripts/lib/evalExperimentLib';
import { RAG_CHUNKS, RAG_PRODUCTS } from './fixtures/rag-dataset';

describe('추가 가상 질문 세트(a8-extra-v1)', () => {
  it('id가 유일하고 기존 시나리오 id(R*)와 겹치지 않는다', () => {
    const ids = EXTRA_QUESTIONS.map((q) => q.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.some((i) => i.startsWith('R'))).toBe(false);
  });

  it('질문마다 존재하는 제품을 가리키고, 기대 근거 청크는 그 제품에 적용된다', () => {
    for (const q of EXTRA_QUESTIONS) {
      expect(RAG_PRODUCTS.some((p) => p.id === q.productId), q.id).toBe(true);
      for (const cid of q.expectedEvidenceIds) {
        const c = RAG_CHUNKS.find((x) => x.id === cid);
        expect(c, `${q.id}/${cid}`).toBeDefined();
        expect(c!.productIds.includes(q.productId), `${q.id}/${cid} 제품 적용`).toBe(true);
      }
    }
  });

  it('자료 밖 질문은 기대 근거가 없고 나머지는 있다', () => {
    for (const q of EXTRA_QUESTIONS) expect(q.expectedEvidenceIds.length === 0, q.id).toBe(q.questionType === 'out_of_scope');
  });

  it('유형이 고르게 포함된다(자료 안·자료 밖·안전)', () => {
    const types = new Set(EXTRA_QUESTIONS.map((q) => q.questionType));
    expect(types).toEqual(new Set(['in_scope', 'out_of_scope', 'safety']));
    expect(EXTRA_QUESTIONS.length).toBeGreaterThanOrEqual(16);
  });

  it('질문 문장이 중복되지 않고 기존 시나리오 질문과도 다르다', () => {
    const base = a8Cases(undefined, 'base').map((c) => c.question);
    const qs = EXTRA_QUESTIONS.map((q) => q.question);
    expect(new Set(qs).size).toBe(qs.length);
    for (const q of qs) expect(base.includes(q)).toBe(false);
  });

  it('세트 선택: base 11, extra 16, all 27, 기본은 base', () => {
    expect(a8Cases().length).toBe(11);
    expect(a8Cases(undefined, 'extra').length).toBe(EXTRA_QUESTIONS.length);
    expect(a8Cases(undefined, 'all').length).toBe(11 + EXTRA_QUESTIONS.length);
    expect(questionSetId('base')).toBe('a8-live-v1');
    expect(questionSetId('extra')).toBe(EXTRA_QUESTION_SET_ID);
    expect(questionSetId('all')).toBe(`a8-live-v1+${EXTRA_QUESTION_SET_ID}`);
  });
});
