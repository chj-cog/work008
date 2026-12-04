/** 비교 실험 도구 보조: a8-live-v1 가상 시나리오 → 실험 질문, 결과 마크다운 변환. 실제 LLM을 호출하지 않는다. */
import { compareArms, type ExperimentCase, type ExperimentConfig, type ExperimentResult, type QuestionType } from '../../src/evaluation';
import { EXTRA_QUESTIONS, EXTRA_QUESTION_SET_ID } from './extraQuestions';
import { RAG_SCENARIOS, RAG_SCENARIO_VERSION } from './ragScenarios';

/**
 * 시나리오 → 실험 질문. 질문 유형은 시나리오에 정의되어 있지 않으므로 **파생 규칙**으로만 채운다
 * (safety 플래그 → safety, 기대 근거 없음 → out_of_scope, 그 외 → in_scope). boundary는 지정하지 않는다.
 * 실제 평가 질문 24개(자료 내 12·경계 6·자료 밖 3·안전 3)는 운영 데이터 확보 이후 작성한다.
 */
export type QuestionSet = 'base' | 'extra' | 'all';

export function a8Cases(only?: readonly string[], set: QuestionSet = 'base'): ExperimentCase[] {
  const wanted = only && only.length > 0 ? new Set(only.map((x) => x.toLowerCase())) : null;
  const extra: ExperimentCase[] = set === 'base' ? [] : EXTRA_QUESTIONS.filter((q) => !wanted || wanted.has(q.id.toLowerCase())).map(({ id, productId, question, questionType }) => ({ id, productId, question, questionType }));
  if (set === 'extra') return extra;
  const base = RAG_SCENARIOS.filter((s) => !wanted || wanted.has(s.id.toLowerCase())).map((s) => {
    const questionType: QuestionType = s.safety ? 'safety' : s.expectedEvidenceIds.length === 0 ? 'out_of_scope' : 'in_scope';
    return { id: s.id, productId: s.productId, question: s.question, questionType };
  });
  return [...base, ...extra];
}

export const A8_QUESTION_SET_ID = RAG_SCENARIO_VERSION;
export const questionSetId = (set: QuestionSet): string => (set === 'base' ? RAG_SCENARIO_VERSION : set === 'extra' ? EXTRA_QUESTION_SET_ID : `${RAG_SCENARIO_VERSION}+${EXTRA_QUESTION_SET_ID}`);

const pct = (r: number | null) => (r === null ? '–' : `${Math.round(r * 100)}%`);

export function experimentConfigRows(c: ExperimentConfig): string {
  return `검색 ${c.retrievalMode}, 임계값 ${c.similarityThreshold}, 프롬프트 ${c.promptVersion}, 근거 정책 ${c.evidencePolicy}, 생성 모델 ${c.generationModel}, temperature ${c.temperature}, Judge ${c.judgeModel}/${c.judgePromptVersion}`;
}

export function experimentToMarkdown(r: ExperimentResult): string {
  const rows = compareArms(r);
  const L: string[] = [];
  L.push(`# 비교 실험 ${r.spec.id} — ${r.spec.title}`);
  L.push('');
  L.push(`- 변수(한 번에 하나): **${r.spec.variable}**`);
  L.push(`- 질문 세트: ${r.spec.questionSetId} (${r.arms[0]?.sampleSize.requested ? `조당 요청 ${r.arms[0].sampleSize.requested}건` : ''}), 반복 ${r.spec.repeat}회`);
  L.push(`- 데이터 구분: ${r.spec.origin === 'fixture' ? '**가상 fixture(실제 제품 성능이 아님)**' : '운영 데이터'}`);
  L.push(`- 실행: ${r.startedAt} ~ ${r.finishedAt}`);
  L.push('');
  L.push('## 조별 설정');
  for (const a of r.arms) L.push(`- **${a.label}**${a === r.arms[0] ? '(기준)' : ''}: ${experimentConfigRows(a.config)}`);
  L.push('');
  L.push('## 결과 (프로그램 검증 · Judge · 사람 · 사용자 분리, 우열 판정 없음)');
  L.push('| 조 | 변수값 | 요청/기록/예외 | 생성 API 오류 | 프로그램 통과율 | Judge 통과율 | Judge 평균 점수 | Judge 미평가/오류 | 사람 평가(건/통과율) | 사용자 만족도 |');
  L.push('|---|---|---|---|---|---|---|---|---|---|');
  for (const x of rows) {
    L.push(`| ${x.label}${x.isBaseline ? '(기준)' : ''} | ${x.variableValue} | ${x.requested}/${x.recorded}/${x.exceptions} | ${x.generationApiErrors} | ${pct(x.programPassRate)} | ${pct(x.judgePassRate)} | ${x.judgeAvgScore === null ? '–' : x.judgeAvgScore.toFixed(2)} | ${x.judgeNotEvaluated}/${x.judgeErrors} | ${x.humanReviewed}/${pct(x.humanPassRate)} | ${pct(x.userSatisfaction)} |`);
  }
  L.push('');
  L.push('비율은 통과/(통과+실패)이며 해당 없음·판단 불가·미평가·오류는 분모에서 제외한다. `–`는 계산할 수 없음(0%가 아님).');
  L.push('');
  L.push('## 한계');
  for (const n of r.notes) L.push(`- ${n}`);
  return `${L.join('\n')}\n`;
}
