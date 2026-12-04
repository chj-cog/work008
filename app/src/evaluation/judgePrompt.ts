/** Judge 프롬프트 조립. 문구는 prompts/judge.*.json(버전 파일)에서만 바꾼다. 평가 대상 텍스트는 구분선 안에 넣고 구분선 위조를 막는다. */
import type { LlmMessage } from '../api/client';
import judgeV1 from './prompts/judge.v1.json';
import judgeV2 from './prompts/judge.v2.json';
import type { JudgeTarget } from './types';

export interface JudgePromptTemplate {
  id: string;
  version: number;
  description: string;
  system: { role: string; rules: string[]; criteria: string[]; scoreGuide: string; schema: string; schemaNote: string };
  targets: Record<JudgeTarget, string>;
  labels: { product: string; question: string; evidence: string; evidenceNone: string; answer: string; program: string };
}

const TEMPLATES: Record<string, JudgePromptTemplate> = { [judgeV1.id]: judgeV1 as JudgePromptTemplate, [judgeV2.id]: judgeV2 as JudgePromptTemplate };
export const DEFAULT_JUDGE_PROMPT = judgeV1.id;

export function listJudgePromptVersions(): string[] {
  return Object.keys(TEMPLATES);
}

export function getJudgePrompt(id: string): JudgePromptTemplate {
  const t = TEMPLATES[id];
  if (!t) throw new Error(`알 수 없는 Judge 프롬프트 버전: ${id} (가능: ${listJudgePromptVersions().join(', ')})`);
  return t;
}

export interface JudgeEvidence {
  chunkId: string;
  docTitle: string;
  section: string;
  modelName: string;
  text: string;
}

/** Judge에 전달하는 입력(메모리에서만 사용하며 저장하지 않는다). */
export interface JudgeSubject {
  messageId: string;
  target: JudgeTarget;
  question: string;
  product: { id: string; displayName: string; manufacturer: string; modelName: string };
  /** 실제 프롬프트에 전달된 근거만(검색 후보 전체가 아니다) */
  evidence: readonly JudgeEvidence[];
  /** 모델이 만든 답변 원문(없을 수 있음: 사용자 저장소에는 보관하지 않는다) */
  generatedAnswer: string | null;
  /** 사용자에게 제공된 최종 답변과 종류 */
  finalAnswer: { kind: 'generated' | 'restricted'; text: string };
  /** 프로그램 검증 요약(참고용) */
  programSummary: { citationStatus: string; validCitationIds: string[]; invalidCitationIds: string[]; conditionStatus: string; conditionGate: string; failedConditions: string[] } | null;
  /** 생성기 모델(편향 기록용). 프롬프트에는 넣지 않는다 */
  generationModel?: string | null;
}

const FENCE = '<<<';
const FENCE_END = '>>>';

/** 평가 대상 글 안의 구분선·역할 표식을 무력화한다(구분선을 위조해 지시문을 밖으로 빼내는 시도 방지). */
export function neutralizeFences(text: string): string {
  return text.replaceAll(FENCE, '‹‹‹').replaceAll(FENCE_END, '›››');
}

function fenced(label: string, body: string): string {
  return `${FENCE}${label}\n${neutralizeFences(body)}\n${FENCE_END}`;
}

export function answerUnderReview(subject: JudgeSubject): string {
  return subject.target === 'generated' ? (subject.generatedAnswer ?? '') : subject.finalAnswer.text;
}

export function buildJudgeMessages(subject: JudgeSubject, templateId: string = DEFAULT_JUDGE_PROMPT): LlmMessage[] {
  const t = getJudgePrompt(templateId);
  const s = t.system;
  const system = [
    s.role,
    '',
    '[규칙]',
    ...s.rules.map((r, i) => `${i + 1}. ${r}`),
    '',
    '[평가 항목]',
    ...s.criteria.map((c) => `- ${c}`),
    '',
    s.scoreGuide,
    '',
    '[출력 JSON 형식]',
    s.schema,
    s.schemaNote,
  ].join('\n');

  const p = subject.programSummary;
  const programLine = p
    ? `인용 검증=${p.citationStatus}, 유효 인용=[${p.validCitationIds.join(', ')}], 무효 인용=[${p.invalidCitationIds.join(', ')}], 필수 조건=${p.conditionStatus}/${p.conditionGate}${p.failedConditions.length ? `, 미충족=[${p.failedConditions.join(', ')}]` : ''}`
    : '(없음)';
  const evidence =
    subject.evidence.length === 0
      ? t.labels.evidenceNone
      : subject.evidence.map((e) => `[${e.chunkId}] ${e.docTitle} / ${e.section} / 적용 모델: ${e.modelName}\n${e.text}`).join('\n\n');
  const user = [
    t.targets[subject.target],
    '',
    `${t.labels.product}: ${subject.product.manufacturer} ${subject.product.displayName} (${subject.product.modelName})`,
    '',
    fenced(t.labels.question, subject.question),
    '',
    fenced(t.labels.evidence, evidence),
    '',
    fenced(t.labels.answer, answerUnderReview(subject)),
    '',
    `${t.labels.program}: ${programLine}`,
    '',
    '위 [출력 JSON 형식]의 JSON 객체 하나만 출력하세요.',
  ].join('\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}
