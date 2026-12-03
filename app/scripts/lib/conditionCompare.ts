/**
 * 필수 조건 검증 오프라인 비교(E4): 저장된 실서버 응답을 새 LLM 호출 없이 같은 규칙으로 검증하고,
 * 검증 전(생성 답변 그대로)과 후(최종 제공 답변)를 비교한다. 입력 파일은 읽기만 한다.
 *
 * 구분: "답변 품질 개선"(모델이 더 나은 답을 냄)과 "부적절한 답변의 차단"(모델 답변은 그대로, 사용자에게 제공하지 않음)은 다르다.
 * 이 비교는 후자만 측정한다. 생성 답변의 품질은 달라지지 않는다.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { buildFinalAnswer, evaluateRequiredConditions, type FinalAnswer, type RequiredConditionReport, streamPolicyFor } from '../../src/generation';
import type { Chunk } from '../../src/types';
import { RAG_CHUNKS } from '../../tests/fixtures/rag-dataset';

export interface SavedScenario {
  id: string;
  question: string;
  productId: string;
  repeatIndex?: number;
  actual: { state: string; responseType: string | null; answerText: string; promptEvidenceIds: string[]; validCitations: string[]; invalidCitations?: unknown[] };
}

export interface CompareInput {
  label: string;
  file: string;
  promptVersion: string;
  scenarios: SavedScenario[];
}

export interface CompareRow {
  label: string;
  promptVersion: string;
  file: string;
  repeat: number | null;
  generated: boolean;
  state: string;
  responseType: string | null;
  citations: string[];
  report: RequiredConditionReport;
  final: FinalAnswer;
  /** 생성 답변에 필수 조건(수치)이 있었는지 — 수치 존재만으로 판단하지 않고 검증 상태를 쓴다 */
  userVisible: 'generated_answer' | 'restricted_with_source_sentence' | 'restricted_notice_only' | 'none';
  generatedText: string;
}

/** 저장된 결과 파일을 읽는다(JSON, 읽기 전용). */
export function loadSaved(path: string, label: string, only: string, versionOverride?: string): CompareInput {
  const doc = JSON.parse(readFileSync(path, 'utf-8')) as { settings: { promptVersion?: string }; scenarios: SavedScenario[] };
  return { label, file: basename(path), promptVersion: versionOverride ?? doc.settings.promptVersion ?? 'answer.v1', scenarios: doc.scenarios.filter((s) => s.id === only) };
}

export function compareSaved(inputs: readonly CompareInput[], chunks: readonly Chunk[] = RAG_CHUNKS): CompareRow[] {
  const byId = new Map(chunks.map((c) => [c.id, c]));
  const rows: CompareRow[] = [];
  for (const input of inputs) {
    for (const s of input.scenarios) {
      const evidenceChunks = s.actual.promptEvidenceIds.map((id) => byId.get(id)).filter((c): c is Chunk => c !== undefined);
      const completed = s.actual.state === 'completed';
      const generatedText = s.actual.answerText ?? '';
      const report = evaluateRequiredConditions({ question: s.question, answerText: generatedText, evidenceChunks, checkable: completed });
      const hold = streamPolicyFor(evidenceChunks) === 'hold_until_verified';
      const final = buildFinalAnswer({ generatedText, report, chunkById: byId, productId: s.productId, holdStream: hold, checkable: completed });
      const userVisible: CompareRow['userVisible'] = !completed
        ? 'none'
        : final.kind === 'generated'
          ? 'generated_answer'
          : final.excerpts.length > 0
            ? 'restricted_with_source_sentence'
            : 'restricted_notice_only';
      rows.push({ label: input.label, promptVersion: input.promptVersion, file: input.file, repeat: s.repeatIndex ?? null, generated: completed, state: s.actual.state, responseType: s.actual.responseType, citations: s.actual.validCitations, report, final, userVisible, generatedText });
    }
  }
  return rows;
}

const VISIBLE: Record<CompareRow['userVisible'], string> = {
  generated_answer: '생성 답변 그대로',
  restricted_with_source_sentence: '생성 답변 비표시 + 근거 원문 문장 + 공식 설명서 안내',
  restricted_notice_only: '생성 답변 비표시 + 공식 설명서 안내',
  none: '(답변 없음: API 오류 등 — 검증 대상 아님)',
};

export function renderConditionCompare(rows: readonly CompareRow[]): string {
  const valid = rows.filter((r) => r.generated);
  const blocked = valid.filter((r) => r.final.kind === 'restricted');
  const L = [
    '# 필수 조건 검증 오프라인 비교 (E4, R4 저장 응답 재검증)',
    '',
    '> 새 LLM 호출 없이 저장된 실서버 응답(생성 답변)을 같은 검증 규칙으로 판정했다. 필수 조건은 가상 fixture에 등록한 R4 조건이며 검증 코드는 특정 값을 모른다.',
    '> **verified는 정의된 프로그램 검증 규칙을 충족했다는 뜻이며 의미적 안전성을 보장하지 않는다.** 답변 품질 개선(모델이 더 나은 답을 냄)과 부적절한 답변 차단(모델 답변은 그대로, 사용자에게 제공하지 않음)을 구분한다. 이 비교가 보이는 것은 후자뿐이다.',
    '',
    '| 출처 | 프롬프트 | # | 생성 성공 | 응답 유형 | 유효 인용 | 필수 조건 | 단계 판정 | 게이트 | 최종 답변 | 사용자에게 제공되는 내용 |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const r of rows) {
    const steps = r.report.results.flatMap((x) => x.steps.map((s) => `${s.stepId}:${s.status}`)).join(', ') || '-';
    L.push(`| ${r.label} (${r.file.replace('a8-rag-live-', '').replace('.json', '')}) | ${r.promptVersion} | ${r.repeat ?? '-'} | ${r.generated ? '성공' : `실패(${r.state})`} | ${r.responseType ?? '-'} | ${r.citations.join(', ') || '없음'} | ${r.report.status} | ${steps} | ${r.report.gate} | ${r.generated ? r.final.kind : '-'} | ${VISIBLE[r.userVisible]} |`);
  }
  const by = (v: string) => valid.filter((r) => r.promptVersion === v);
  const count = (xs: CompareRow[], st: string) => xs.filter((r) => r.report.status === st).length;
  L.push('', '## 요약', '');
  for (const v of [...new Set(valid.map((r) => r.promptVersion))]) {
    const xs = by(v);
    L.push(`- ${v}: 유효 응답 ${xs.length}건 — 필수 조건 missing ${count(xs, 'missing')} / conflicting ${count(xs, 'conflicting')} / uncertain ${count(xs, 'uncertain')} / verified ${count(xs, 'verified')}, 제한 답변 ${xs.filter((r) => r.final.kind === 'restricted').length}건`);
  }
  L.push(
    '',
    `- 생성 답변은 모두 저장된 그대로다(변경 없음) → **답변 품질 개선: 없음**. 부적절한 답변 차단: 유효 ${valid.length}건 중 ${blocked.length}건이 사용자에게 생성 답변 대신 제한 답변(근거 원문 문장 + 공식 설명서 안내)으로 제공된다.`,
    '- 제한 답변이 제공하는 원문 문장은 근거 청크에서 변경 없이 가져온 것이므로 사용자는 30분 같은 조건을 근거 그대로 확인할 수 있다. 다만 질문("급수 센서 문제인가요?")에 직접 답하는 문장이 아니며, 이 기능이 답변을 올바르게 만들어 주는 것은 아니다.',
    '- v2의 `no_evidence`·인용 없음 응답도 본문이 근거 내용을 말하고 있어 같은 검증으로 걸러진다(응답 유형은 검증에 사용하지 않는다).',
    '- API 오류 응답은 생성 자체가 없어 검증 대상이 아니다.',
  );
  return L.join('\n');
}
