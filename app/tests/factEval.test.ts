import { describe, expect, it } from 'vitest';
import { evaluateRequiredConditions, type GenerationResult } from '../src/generation';
import { judgeAnswerFact, matchFact, matchFactInSource, quantityKeyword } from '../scripts/lib/ragEval';
import { RAG_SCENARIOS } from '../scripts/lib/ragScenarios';
import { RAG_CHUNKS } from './fixtures/rag-dataset';

const chunkById = new Map(RAG_CHUNKS.map((c) => [c.id, c]));
const r4 = RAG_SCENARIOS.find((s) => s.id === 'R4');
const fact = r4?.expectedFacts.find((f) => f.label === '30분 식힘');
const evidence = chunkById.get('r200-zz9q4');
if (!r4 || !fact || !evidence) throw new Error('fixture');

function judge(answer: string, withConditions = true) {
  const report = evaluateRequiredConditions({ question: r4?.question ?? '', answerText: answer, evidenceChunks: [evidence as never], checkable: true });
  const r = { usedEvidenceIds: ['r200-zz9q4'], requiredConditions: report } as unknown as GenerationResult;
  const map = withConditions ? chunkById : new Map([['r200-zz9q4', { ...(evidence as object), requiredConditions: undefined } as never]]);
  return judgeAnswerFact(fact as never, answer, r, map);
}

describe('R4 자동 평가: 수치 표기 정규화는 E4 검증 결과를 사용한다', () => {
  it('시나리오 기대값은 그대로(키워드 "30분")다', () => {
    expect(fact?.anyOf).toEqual(['30분']);
  });

  it.each([
    ['30분', '전원을 끄고 30분 식힌 뒤 다시 사용하십시오.'],
    ['30 분', '전원을 끄고 30 분 식힌 뒤 다시 사용하십시오.'],
    ['삼십 분', '전원을 끄고 삼십 분 식힌 뒤 다시 사용하십시오.'],
    ['1800초', '전원을 끄고 1800초 식힌 뒤 다시 사용하십시오.'],
    ['0.5시간', '전원을 끄고 0.5시간 식힌 뒤 다시 사용하십시오.'],
  ])('동등한 수치·단위 표기(%s)를 인정한다', (_l, answer) => {
    expect(judge(answer).status).toBe('pass');
  });

  it.each([
    ['수치 없음(충분히 식힌다)', '전원을 끄고 충분히 식힌 뒤 다시 사용하십시오.'],
    ['수치 오류(20분)', '전원을 끄고 20분 동안 식힌 뒤 다시 사용하십시오.'],
    ['행동 불일치(30분 동안 작동)', '전원을 끄고 30분 동안 작동한 뒤 다시 사용하십시오.'],
    ['부정 표현(식힐 필요가 없다)', '전원을 끄고 30분 동안 식힐 필요가 없고 바로 다시 사용하십시오.'],
    ['부정 표현(식히지 않아도)', '전원을 끄고 30분 동안 식히지 않아도 다시 사용합니다.'],
    ['숫자만 있는 문장', '30분 동안 작동한다.'],
    ['수치도 행동도 없음', '충분히 식힌다.'],
  ])('%s은(는) 통과시키지 않는다', (_l, answer) => {
    expect(judge(answer).status).toBe('fail');
  });

  it('통과 사유에 E4 검증 결과를 기록하고, 프로그램 규칙 충족일 뿐 의미 보장이 아님을 판정 문서에 둔다', () => {
    expect(judge('전원을 끄고 30분 식힌 뒤 다시 사용하십시오.').detail).toContain('E4 필수 조건 검증');
  });

  it('E4 정의가 없으면 동등 수치가 있어도 통과가 아니라 사람 확인(review)이다', () => {
    expect(judge('전원을 끄고 30 분 식힌 뒤 다시 사용하십시오.', false).status).toBe('review');
    expect(judge('충분히 식힌다.', false).status).toBe('fail');
    expect(judge('약 30분 식힌다.', false).status).toBe('fail'); // 한정어("약")가 붙은 값은 정확한 값으로 인정하지 않음
  });

  it('수치가 아닌 키워드는 기존과 동일하게 부분 문자열 일치다', () => {
    const r = { usedEvidenceIds: [], requiredConditions: { results: [] } } as unknown as GenerationResult;
    const f = { label: '과열', anyOf: ['과열'] };
    expect(judgeAnswerFact(f, '배수 펌프 과열', r, chunkById).status).toBe('pass');
    expect(judgeAnswerFact(f, '관계 없음', r, chunkById).status).toBe('fail');
  });
});

describe('수치 키워드 보조 함수', () => {
  it('quantityKeyword: 전체가 수치+단위일 때만 환산한다', () => {
    expect(quantityKeyword('30분')).toEqual(quantityKeyword('0.5시간'));
    expect(quantityKeyword('30 분')).toEqual(quantityKeyword('1800초'));
    expect(quantityKeyword('30분 식힘')).toBeNull();
    expect(quantityKeyword('과열')).toBeNull();
  });

  it('matchFactInSource: 근거 본문에서는 표기가 달라도 같은 값이면 찾는다(기존 부분 문자열 일치는 유지)', () => {
    expect(matchFact({ label: 'x', anyOf: ['30분'] }, '30 분간 식히십시오')).toBeNull(); // 기존 방식은 놓친다
    expect(matchFactInSource({ label: 'x', anyOf: ['30분'] }, '30 분간 식히십시오')).not.toBeNull();
    expect(matchFactInSource({ label: 'x', anyOf: ['30분'] }, '20분간 식히십시오')).toBeNull();
  });
});
