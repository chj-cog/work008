/**
 * 필수 조건 검증(E4) 테스트 전용 가상 청크(TC-500). 실제 제품·자료와 무관하며 운영 데이터·번들에 포함되지 않는다.
 * 검증 코드는 이 값들을 모른다 — 값·행동은 모두 메타데이터로 주어진다.
 */
import type { Chunk } from '../../src/types';
import { GP, RAG_CHUNKS } from './rag-dataset';

const make = (id: string, text: string, extra: Partial<Chunk> = {}): Chunk => ({
  id,
  productIds: [GP.tc500],
  manufacturer: 'testco',
  category: 'widget',
  docTitle: '__TEST_FIXTURE__ 가상 사용설명서',
  section: '충전',
  page: null,
  errorCodes: [],
  text,
  sourceUrl: `https://example.invalid/fixture/${id}`,
  checkedAt: '2000-01-01',
  applicability: 'model_listed',
  applicabilityNote: '테스트용 가상 데이터',
  reuse: 'summary_ok',
  ...extra,
});

export const SAFE_MAIN_TEXT = '충전 중에는 덮개를 열지 마십시오. 충전이 끝난 뒤 10분간 기다렸다가 분리하십시오.';

/** 안전 등급 + requires + 금지 행동(avoid)과 대기 시간 */
export const C_SAFE_MAIN = make('c-safe-main', SAFE_MAIN_TEXT, {
  criticality: 'safety',
  requires: ['c-safe-aux'],
  requiredConditions: [
    {
      id: 'no-open-while-charging',
      description: '충전 중 덮개를 열지 않는다',
      sourceSentence: '충전 중에는 덮개를 열지 마십시오.',
      appliesTo: { questionAnyOf: ['충전'] },
      steps: [{ id: 'no_open', anyOf: ['덮개를 열'], polarity: 'avoid' }],
    },
    {
      id: 'wait-before-detach',
      description: '충전이 끝난 뒤 일정 시간 기다렸다가 분리한다',
      sourceSentence: '충전이 끝난 뒤 10분간 기다렸다가 분리하십시오.',
      appliesTo: { questionAnyOf: ['충전'] },
      steps: [
        { id: 'wait', anyOf: ['기다렸다가', '기다린 뒤', '기다린 후'], quantity: { value: 10, unit: '분' } },
        { id: 'detach', anyOf: ['분리'] },
      ],
      ordered: true,
    },
  ],
});
export const C_SAFE_AUX = make('c-safe-aux', '분리할 때는 마른 손으로 잡으십시오.');

/** 안전 등급이지만 필수 조건 메타데이터가 없다 → 검증 불가(통과 아님) */
export const C_SAFE_NOMETA = make('c-safe-nometa', '내부를 분해하지 마십시오. 감전의 위험이 있습니다.', { criticality: 'safety', section: '안전' });

/** 메타데이터가 전혀 없는 위험 문장(미분류) */
export const C_RISKY_UNCLASSIFIED = make('c-risky-unclassified', '물에 담그지 마십시오. 감전의 위험이 있습니다.', { section: '안전' });

/** 안전이 아닌 중요 조건(실패해도 답변은 제공, 경고) */
export const C_IMPORTANT = make('c-important', '세척수는 40도 이하로 사용하십시오.', {
  criticality: 'important',
  section: '세척',
  requiredConditions: [
    {
      id: 'wash-temp',
      description: '세척수 온도 상한',
      sourceSentence: '세척수는 40도 이하로 사용하십시오.',
      steps: [{ id: 'temp', anyOf: ['세척수'], quantity: { value: 40, unit: '도', comparison: 'at_most' } }],
    },
  ],
});

export const C_PLAIN = make('c-plain', '덮개는 부드러운 천으로 닦으십시오.', { section: '청소' });

export const CONDITION_EXTRA_CHUNKS: Chunk[] = [C_SAFE_MAIN, C_SAFE_AUX, C_SAFE_NOMETA, C_RISKY_UNCLASSIFIED, C_IMPORTANT, C_PLAIN];
export const CONDITION_CHUNKS: Chunk[] = [...RAG_CHUNKS, ...CONDITION_EXTRA_CHUNKS];
