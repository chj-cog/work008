/**
 * 근거 선택·보존 정책 비교(오프라인, LLM 불필요). 같은 검색 결과에 legacy(기준선)와 whole_chunk를 각각 적용해
 * 선택·제외 근거, 보존/누락 문장, 입력 길이, 추정 토큰, 필수 문구 보존 여부를 나란히 본다.
 * "필수 문구(mustKeep)"는 각 사례를 만든 사람이 정한 기준이며, 안전하다는 의미적 판정이 아니다.
 */
import { loadConfig, type PromptConfig } from '../../src/config';
import { DefaultPromptBuilder, estimateTokens, formatEvidenceItem, selectEvidence, splitSentences, type EvidenceItem } from '../../src/generation';
import { getPromptTemplate } from '../../src/prompts';
import type { RetrievedChunk } from '../../src/retrieval';
import { EP, EVIDENCE_CHUNKS, EVIDENCE_PRODUCT, CONDITION_SENTENCE, NOKEYWORD_SENTENCE, NUMBER_SENTENCE, POLITE_SENTENCE } from '../../tests/fixtures/evidence-dataset';

export interface CompareCase {
  id: string;
  title: string;
  question: string;
  /** 검색 순위 순서의 청크 ID */
  retrieved: string[];
  /** 프롬프트에 그대로 들어가 있어야 하는 필수 문구 */
  mustKeep: string[];
  cfgOverride?: Partial<PromptConfig>;
}

export const COMPARE_CASES: CompareCase[] = [
  { id: 'E1', title: '정중한 금지형(채우지 마세요)', question: '물은 얼마나 채우나요?', retrieved: ['s-polite'], mustKeep: [POLITE_SENTENCE] },
  { id: 'E2', title: '안전 키워드 없는 금지 표현', question: '부품을 빼도 되나요?', retrieved: ['s-nokeyword'], mustKeep: [NOKEYWORD_SENTENCE] },
  { id: 'E3', title: '조건과 수치가 다른 문장', question: '얼마나 기다리나요?', retrieved: ['s-split'], mustKeep: [CONDITION_SENTENCE, NUMBER_SENTENCE] },
  { id: 'E4', title: '여러 단계 안전 절차', question: '정비 순서가 어떻게 되나요?', retrieved: ['s-steps'], mustKeep: ['먼저 전원 스위치를 끄십시오.', '다음으로 전원 플러그를 뽑으십시오.', '그다음 본체를 10분간 식히십시오.', '마지막으로 물통을 분리해 비우십시오.', '이 순서를 바꾸지 마세요.'] },
  { id: 'E5', title: '단위와 수치', question: '사용 온도와 용량은?', retrieved: ['s-unit'], mustKeep: ['사용 온도는 5℃ 이상 35℃ 이하이며 물통 용량은 2.5L입니다.'] },
  { id: 'E6', title: '중복(포함) 청크 정리 시 조건 보존', question: '보관은 어떻게 하나요?', retrieved: ['s-sub-a', 's-sub-b'], mustKeep: ['습기가 남은 채로 뚜껑을 닫지 마세요.'] },
  { id: 'E7', title: '예산을 혼자 넘는 안전 근거', question: '분해해도 되나요?', retrieved: ['s-huge', 's-plain'], mustKeep: ['화재 위험이 있으므로 절대 분해하지 마세요.'] },
  { id: 'E8', title: '일반 짧은 청크(회귀)', question: '이 제품은 무엇인가요?', retrieved: ['s-plain'], mustKeep: ['이 제품은 작은 방에서 사용하는 가습기입니다.'] },
];

export interface PolicyOutcome {
  policy: 'legacy' | 'whole_chunk';
  selectedIds: string[];
  excluded: { chunkId: string; reason: string; riskSignals?: string[] }[];
  preservedSentences: number;
  missingSentences: string[];
  inputChars: number;
  estimatedTokens: number;
  mustKeepPreserved: boolean;
  mustKeepMissing: string[];
  oversizeIds: string[];
  truncatedIds: string[];
  /** 안전 관련 가능성이 있는 근거를 못 담아 LLM 호출을 막아야 하는지(whole_chunk + block) */
  blocked: boolean;
  /** 이 정책이 불완전한 근거로 답을 만들 수 있는지: 필수 문구가 빠졌는데 차단되지도 않음 */
  incompleteAndAnswerable: boolean;
}

export interface CompareRow {
  case: CompareCase;
  legacy: PolicyOutcome;
  whole: PolicyOutcome;
}

export function runPolicy(c: CompareCase, policy: 'legacy' | 'whole_chunk', base: PromptConfig = loadConfig().prompt): PolicyOutcome {
  const cfg: PromptConfig = { ...base, ...c.cfgOverride, evidencePolicy: policy };
  const tpl = getPromptTemplate(cfg.promptVersion);
  if (!tpl) throw new Error('프롬프트 템플릿 없음');
  const builder = new DefaultPromptBuilder(tpl, cfg);
  const chunkById = new Map(EVIDENCE_CHUNKS.map((x) => [x.id, x]));
  const results = c.retrieved.map((id, i) => ({ chunkId: id, rank: i + 1 }) as unknown as RetrievedChunk);
  const sum = (m: readonly { content: string }[]) => m.reduce((n, x) => n + x.content.length, 0);
  const fixed = sum(builder.build({ product: EVIDENCE_PRODUCT, question: c.question, evidence: [] }));
  const itemChars = (it: EvidenceItem) => formatEvidenceItem(it, tpl, cfg).length + 1;
  const sel = selectEvidence({ results, productId: EP.tc700, product: EVIDENCE_PRODUCT, chunkById, cfg, template: tpl, fixedChars: fixed, itemChars });
  const blocked = sel.blockedBy.length > 0;
  const messages = builder.build({ product: EVIDENCE_PRODUCT, question: c.question, evidence: sel.selected });
  const prompt = messages.map((m) => m.content).join('\n');
  const inputChars = sum(messages);
  const promptEvidence = sel.selected.map((e) => e.text).join('\n');
  let preserved = 0;
  const missing: string[] = [];
  for (const id of c.retrieved) {
    for (const s of splitSentences(chunkById.get(id)?.text ?? '')) {
      if (s === '' || s === 'x') continue;
      if (promptEvidence.includes(s)) preserved++;
      else if (!s.startsWith('이 단계에서는')) missing.push(`${id}: ${s}`);
    }
  }
  const mustMissing = c.mustKeep.filter((m) => !prompt.includes(m));
  return {
    policy,
    selectedIds: sel.selected.map((e) => e.chunkId),
    excluded: sel.excluded,
    preservedSentences: preserved,
    missingSentences: missing,
    inputChars,
    estimatedTokens: estimateTokens(inputChars, cfg.charsPerTokenEstimate),
    mustKeepPreserved: mustMissing.length === 0,
    mustKeepMissing: mustMissing,
    oversizeIds: sel.selected.filter((e) => e.oversize === true).map((e) => e.chunkId),
    truncatedIds: sel.selected.filter((e) => e.truncated).map((e) => e.chunkId),
    blocked,
    incompleteAndAnswerable: mustMissing.length > 0 && !blocked && sel.selected.length > 0,
  };
}

export function compareAll(cases: readonly CompareCase[] = COMPARE_CASES): CompareRow[] {
  return cases.map((c) => ({ case: c, legacy: runPolicy(c, 'legacy'), whole: runPolicy(c, 'whole_chunk') }));
}

export function renderComparison(rows: readonly CompareRow[]): string {
  const L: string[] = ['# A-8.1 근거 보존 정책 오프라인 비교 (legacy 기준선 vs whole_chunk)', '', '> LLM 호출 없는 오프라인 비교이며 가상 fixture(TC-700) 기준이다. "필수 문구 보존"은 사례 작성자의 기준이고 안전성이나 답변 품질의 증거가 아니다. 근거를 보존해도 모델이 답변에 쓰는지는 별도(R4 참고).', '', '| 사례 | 정책 | 선택 | 제외 | 보존 문장 | 누락 문장 | 입력 글자 | 추정 토큰 | 필수 문구 | 차단 |', '|---|---|---|---|---|---|---|---|---|---|'];
  for (const r of rows) {
    for (const o of [r.legacy, r.whole]) {
      L.push(`| ${r.case.id} ${r.case.title} | ${o.policy} | ${o.selectedIds.join(', ') || '-'} | ${o.excluded.map((e) => `${e.chunkId}(${e.reason}${e.riskSignals ? `;${e.riskSignals.join('+')}` : ''})`).join(', ') || '-'} | ${o.preservedSentences} | ${o.missingSentences.length} | ${o.inputChars} | ${o.estimatedTokens} | ${o.mustKeepPreserved ? '보존' : `**누락 ${o.mustKeepMissing.length}**`} | ${o.blocked ? 'LLM 호출 차단' : '-'} |`);
    }
  }
  L.push('', '## 사례별 누락 문장');
  for (const r of rows) {
    L.push('', `### ${r.case.id} ${r.case.title}`, `- legacy 누락: ${r.legacy.missingSentences.join(' / ') || '없음'}${r.legacy.truncatedIds.length ? ` (생략 발생: ${r.legacy.truncatedIds.join(', ')})` : ''}`, `- whole_chunk 누락: ${r.whole.missingSentences.join(' / ') || '없음'}${r.whole.oversizeIds.length ? ` (길이 한도 초과지만 전체 전달: ${r.whole.oversizeIds.join(', ')})` : ''}`, `- 불완전한 근거로 답변 가능: legacy ${r.legacy.incompleteAndAnswerable ? '예' : '아니오'} / whole_chunk ${r.whole.incompleteAndAnswerable ? '예' : '아니오'}`);
  }
  return L.join('\n');
}
