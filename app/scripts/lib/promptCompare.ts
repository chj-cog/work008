/**
 * 프롬프트 버전 비교(오프라인, LLM 불필요): 시스템 프롬프트 길이와 근거에 남는 입력 예산, 프롬프트 길이 증가로 근거가 제외되거나
 * context_overflow가 생길 가능성을 시나리오별로 계산한다. 글자 수 기반이며 토큰 수는 추정치다.
 */
import { loadConfig, type PromptConfig } from '../../src/config';
import { DefaultPromptBuilder, buildEvidenceItem, estimateTokens, formatEvidenceItem, selectEvidence, type EvidenceItem } from '../../src/generation';
import { getPromptTemplate } from '../../src/prompts';
import type { RetrievedChunk } from '../../src/retrieval';
import { RAG_CHUNKS, RAG_PRODUCTS } from '../../tests/fixtures/rag-dataset';
import { RAG_SCENARIOS } from './ragScenarios';

export interface VersionBudget {
  version: string;
  systemChars: number;
  ruleCount: number;
  /** 시스템 프롬프트가 입력 예산에서 차지하는 비율 */
  systemShare: number;
  /** 근거를 제외한 고정부(시스템+질문, 대화 기록 없음) */
  fixedChars: number;
  /** 대화 기록이 최대일 때 고정부 */
  worstFixedChars: number;
  evidenceChars: number;
  inputChars: number;
  estimatedTokens: number;
  worstInputChars: number;
  /** 최악(대화 기록 최대)에서 근거가 제외되거나 context_overflow가 되는지 */
  worstExcluded: string[];
  fitsWithHistory: boolean;
  /** 근거에 남는 예산(최악 고정부 기준) */
  remainingForEvidenceWorst: number;
}

export interface PromptCompareRow {
  scenarioId: string;
  question: string;
  evidenceIds: string[];
  byVersion: Record<string, VersionBudget>;
}

export function budgetFor(version: string, scenarioId: string, evidenceIds: readonly string[], base: PromptConfig = loadConfig().prompt): VersionBudget {
  const cfg: PromptConfig = { ...base, promptVersion: version };
  const tpl = getPromptTemplate(version);
  if (!tpl) throw new Error(`알 수 없는 프롬프트 버전: ${version}`);
  const s = RAG_SCENARIOS.find((x) => x.id === scenarioId)!;
  const product = RAG_PRODUCTS.find((p) => p.id === s.productId)!;
  const chunkById = new Map(RAG_CHUNKS.map((c) => [c.id, c]));
  const builder = new DefaultPromptBuilder(tpl, cfg);
  const sum = (m: readonly { content: string }[]) => m.reduce((n, x) => n + x.content.length, 0);
  const items: EvidenceItem[] = evidenceIds.map((id, i) => buildEvidenceItem(chunkById.get(id)!, product, i + 1, cfg, tpl));
  const worstHistory = Array.from({ length: cfg.history.maxTurns * 2 }, (_, i) => ({ role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant', content: 'x'.repeat(cfg.history.maxCharsPerMessage) }));
  const fixed = sum(builder.build({ product, question: s.question, evidence: [] }));
  const worstFixed = sum(builder.build({ product, question: s.question, evidence: [], history: worstHistory }));
  const withEv = builder.build({ product, question: s.question, evidence: items });
  const worstWith = builder.build({ product, question: s.question, evidence: items, history: worstHistory });
  const results = evidenceIds.map((id, i) => ({ chunkId: id, rank: i + 1 }) as unknown as RetrievedChunk);
  const sel = selectEvidence({ results, productId: s.productId, product, chunkById, cfg, template: tpl, fixedChars: worstFixed, itemChars: (it) => formatEvidenceItem(it, tpl, cfg).length + 1 });
  const systemChars = builder.systemText().length;
  return {
    version,
    systemChars,
    ruleCount: tpl.system.rules.length,
    systemShare: systemChars / cfg.maxInputChars,
    fixedChars: fixed,
    worstFixedChars: worstFixed,
    evidenceChars: sum(withEv) - fixed,
    inputChars: sum(withEv),
    estimatedTokens: estimateTokens(sum(withEv), cfg.charsPerTokenEstimate),
    worstInputChars: sum(worstWith),
    worstExcluded: sel.excluded.map((e) => `${e.chunkId}(${e.reason})`),
    fitsWithHistory: sum(worstWith) <= cfg.maxInputChars && sel.excluded.length === 0,
    remainingForEvidenceWorst: cfg.maxInputChars - worstFixed,
  };
}

/** 시나리오별 근거 ID: 저장된 실서버 결과가 있으면 그때 프롬프트에 들어간 ID, 없으면 기대 근거 ID. */
export function compareVersions(versions: readonly string[], evidenceByScenario: Record<string, string[]> = {}): PromptCompareRow[] {
  return RAG_SCENARIOS.filter((s) => s.kind !== 'program_blocked').map((s) => {
    const ids = evidenceByScenario[s.id] ?? s.expectedEvidenceIds;
    return { scenarioId: s.id, question: s.question, evidenceIds: ids, byVersion: Object.fromEntries(versions.map((v) => [v, budgetFor(v, s.id, ids)])) };
  });
}

export function renderPromptCompare(rows: readonly PromptCompareRow[], versions: readonly string[], source: string): string {
  const cfg = loadConfig().prompt;
  const L = [
    '# 프롬프트 버전 비교 (오프라인, 글자 수 기준)',
    '',
    `> LLM 호출 없는 계산이며 토큰은 글자 수/${cfg.charsPerTokenEstimate} 추정치다. 근거 ID 출처: ${source}. weak_evidence 안내문(약 90자)은 포함하지 않았다. 프롬프트 효과(규칙 준수)는 이 계산으로 알 수 없다.`,
    '',
    '| 버전 | 시스템 프롬프트 | 규칙 수 | 입력 예산 대비 | 근거 없는 최악 고정부(대화 기록 최대, 질문 포함) |',
    '|---|---|---|---|---|',
  ];
  const first = rows[0];
  for (const v of versions) {
    const b = first?.byVersion[v];
    if (b) L.push(`| ${v} | ${b.systemChars}자 | ${b.ruleCount} | ${(b.systemShare * 100).toFixed(1)}% | ${b.worstFixedChars}자 (근거 몫 ${b.remainingForEvidenceWorst}자) |`);
  }
  L.push('', '## 시나리오별 입력 길이', '', `| 시나리오 | 근거 ID | ${versions.map((v) => `${v} 입력`).join(' | ')} | 증가 | ${versions.map((v) => `${v} 최악(기록 최대)`).join(' | ')} | 근거 제외·overflow 가능성 |`, `|---|---|${versions.map(() => '---').join('|')}|---|${versions.map(() => '---').join('|')}|---|`);
  for (const r of rows) {
    const bs = versions.map((v) => r.byVersion[v] as VersionBudget);
    const inc = bs.length > 1 ? `+${(bs[bs.length - 1] as VersionBudget).inputChars - (bs[0] as VersionBudget).inputChars}자` : '-';
    const risk = bs.some((b) => !b.fitsWithHistory) ? bs.map((b) => `${b.version}: ${b.worstExcluded.join(', ') || '예산 초과'}`).join(' / ') : '없음';
    L.push(`| ${r.scenarioId} | ${r.evidenceIds.join(', ') || '-'} | ${bs.map((b) => `${b.inputChars}자(≈${b.estimatedTokens}토큰)`).join(' | ')} | ${inc} | ${bs.map((b) => `${b.worstInputChars}자`).join(' | ')} | ${risk} |`);
  }
  return L.join('\n');
}
