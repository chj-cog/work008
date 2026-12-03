/**
 * 컨텍스트 관리: 검색 결과 전체를 넘기지 않고, 순위 순으로 중복을 제거하며 설정한 한도 안에서 근거를 고른다.
 * 모든 선택·제외는 이유와 함께 기록한다. 토큰 수는 글자 수 기반 추정치이며 실제 값이 아니다.
 */
import type { LlmMessage } from '../api/client';
import type { PromptConfig } from '../config';
import type { PromptTemplate } from '../prompts';
import type { RetrievedChunk } from '../retrieval';
import { isUsableChunk, type Eligibility } from '../retrieval';
import type { Chunk, Product } from '../types';
import { buildEvidenceItem, isRiskChunkText, normalizeForCompare, riskSignals } from './evidence';
import type { ContextUsage, EvidenceItem, ExcludedEvidence, HistoryTurn } from './types';

export function estimateTokens(chars: number, charsPerToken: number): number {
  return Math.ceil(chars / charsPerToken);
}

/**
 * 대화 기록 정리: 같은 제품의 정상 완료된 턴만, 최근 maxTurns개(질문+답변 쌍) 범위에서, 메시지당 길이 제한을 적용한다.
 * 부분 답변·오류 답변은 포함하지 않는다. 오래된 것부터 버린다.
 */
export function trimHistory(history: readonly HistoryTurn[], cfg: PromptConfig['history']): LlmMessage[] {
  if (cfg.maxTurns === 0) return [];
  // 완료되지 않은 assistant 메시지와 그에 짝지어진 user 질문은 제외한다.
  const pairs: LlmMessage[][] = [];
  for (let i = 0; i < history.length; i++) {
    const u = history[i];
    const a = history[i + 1];
    if (u?.role === 'user' && a?.role === 'assistant') {
      if (a.complete === true) pairs.push([u, a].map((m) => ({ role: m.role, content: clip(m.content, cfg.maxCharsPerMessage) })));
      i += 1;
    }
  }
  return pairs.slice(-cfg.maxTurns).flat();
}

function clip(text: string, max: number): string {
  const t = text.trim();
  return t.length <= max ? t : `${t.slice(0, max)}…`;
}

export interface SelectParams {
  results: readonly RetrievedChunk[];
  productId: string;
  product: Product;
  chunkById: ReadonlyMap<string, Chunk>;
  cfg: PromptConfig;
  template: PromptTemplate;
  /** 근거를 제외한 고정 부분(시스템+대화 기록+질문 등)의 글자 수 */
  fixedChars: number;
  /** 근거 1개가 프롬프트에서 차지하는 글자 수 */
  itemChars: (item: EvidenceItem) => number;
  /** 개발 하니스 전용 검색 자격(기본 public = 공개 데이터 규칙). 검색 단계와 같은 값을 쓴다. */
  eligibility?: Eligibility;
}

export interface Selection {
  selected: EvidenceItem[];
  excluded: ExcludedEvidence[];
  usedEvidenceChars: number;
  /** 안전 관련 가능성이 있는데 예산·개수 때문에 제외된 근거(위험 신호 포함) */
  omittedRisk: ExcludedEvidence[];
  /** whole_chunk + safetyOmission=block에서 LLM 호출을 막아야 하는 근거(상위 순위가 예산 때문에 제외된 위험 근거) */
  blockedBy: ExcludedEvidence[];
}

/** 검색 순위를 우선하되 중복·다른 제품·사용 불가 근거를 걸러 내고 개수·글자 수 한도 안에서 선택한다. */
export function selectEvidence(p: SelectParams): Selection {
  const selected: EvidenceItem[] = [];
  const excluded: ExcludedEvidence[] = [];
  const seenIds = new Set<string>();
  const selectedNorm: string[] = [];
  let used = 0;
  const whole = p.cfg.evidencePolicy === 'whole_chunk';

  const omittedRisk: ExcludedEvidence[] = [];
  const blockedBy: ExcludedEvidence[] = [];
  /** 개수·예산 때문에 못 담은 근거 기록. 위험 신호가 있으면 따로 모은다(두 정책 모두 기록, 차단은 whole_chunk+block만). */
  const omit = (reason: 'over_max_chunks' | 'over_input_budget', chunk: Chunk, rank: number) => {
    const risky = isRiskChunkText(chunk.text);
    const entry: ExcludedEvidence = { chunkId: chunk.id, reason, ...(risky ? { riskSignals: riskSignals(chunk.text) } : {}) };
    // legacy(기준선)의 exclude 기록 형태는 바꾸지 않는다: 위험 신호는 whole_chunk에서만 excludedEvidence에 싣는다.
    excluded.push(whole ? entry : { chunkId: chunk.id, reason });
    if (risky) {
      omittedRisk.push(entry);
      if (whole && p.cfg.safetyOmission === 'block' && reason === 'over_input_budget' && rank <= p.cfg.maxEvidenceChunks) blockedBy.push(entry);
    }
  };

  for (const r of [...p.results].sort((a, b) => a.rank - b.rank)) {
    const exclude = (reason: ExcludedEvidence['reason']) => excluded.push({ chunkId: r.chunkId, reason });
    if (seenIds.has(r.chunkId)) {
      exclude('duplicate');
      continue;
    }
    seenIds.add(r.chunkId);

    // 검색 결과가 아니라 데이터셋의 청크로 다시 확인한다(방어적 검증).
    const chunk = p.chunkById.get(r.chunkId);
    if (!chunk) {
      exclude('not_in_dataset');
      continue;
    }
    if (!chunk.productIds.includes(p.productId)) {
      exclude('product_mismatch');
      continue;
    }
    if (!isUsableChunk(chunk, p.eligibility)) {
      exclude('unusable');
      continue;
    }
    const norm = normalizeForCompare(chunk.text);
    if (selectedNorm.some((s) => s === norm)) {
      exclude('duplicate');
      continue;
    }
    if (selectedNorm.some((s) => s.includes(norm))) {
      exclude('subsumed');
      continue;
    }
    // whole_chunk: 이미 고른 근거 전체를 포함하는 더 긴 청크가 나오면 짧은 것을 대체한다(조건 문장이 더 있는 쪽을 보존, 중복 제거).
    if (whole) {
      const idx = selectedNorm.findIndex((s) => norm.includes(s));
      if (idx >= 0) {
        const old = selected[idx] as EvidenceItem;
        const item = buildEvidenceItem(chunk, p.product, r.rank, p.cfg, p.template);
        const delta = p.itemChars(item) - p.itemChars(old);
        if (p.fixedChars + used + delta <= p.cfg.maxInputChars) {
          selected.splice(idx, 1);
          selectedNorm.splice(idx, 1);
          excluded.push({ chunkId: old.chunkId, reason: 'subsumed' });
          used += delta;
          selected.push(item);
          selectedNorm.push(norm);
          continue;
        }
      }
    }
    if (selected.length >= p.cfg.maxEvidenceChunks) {
      omit('over_max_chunks', chunk, r.rank);
      continue;
    }
    const item = buildEvidenceItem(chunk, p.product, r.rank, p.cfg, p.template);
    const cost = p.itemChars(item);
    if (p.fixedChars + used + cost > p.cfg.maxInputChars) {
      omit('over_input_budget', chunk, r.rank);
      continue;
    }
    selected.push(item);
    selectedNorm.push(norm);
    used += cost;
  }
  return { selected, excluded, usedEvidenceChars: used, omittedRisk, blockedBy };
}

export function makeUsage(args: {
  inputChars: number;
  cfg: PromptConfig;
  historyKept: number;
  historyDropped: number;
  selected: readonly EvidenceItem[];
}): ContextUsage {
  return {
    inputChars: args.inputChars,
    budgetChars: args.cfg.maxInputChars,
    estimatedInputTokens: estimateTokens(args.inputChars, args.cfg.charsPerTokenEstimate),
    tokensEstimated: true,
    historyMessagesKept: args.historyKept,
    historyMessagesDropped: args.historyDropped,
    truncatedEvidenceIds: args.selected.filter((e) => e.truncated).map((e) => e.chunkId),
    evidencePolicy: args.cfg.evidencePolicy,
    oversizeEvidenceIds: args.cfg.evidencePolicy === 'whole_chunk' ? args.selected.filter((e) => e.oversize === true).map((e) => e.chunkId) : [],
  };
}

/**
 * requires 확장: 검색 결과에 있는 청크가 requires로 지정한 청크가 결과에 없으면 부모 바로 뒤 순위로 덧붙인다.
 * 데이터셋에 없거나 선택 제품에 적용되지 않는 ID는 추가하지 않으며, 이후 findMissingRequired가 누락으로 잡는다.
 */
export function expandRequired(results: readonly RetrievedChunk[], chunkById: ReadonlyMap<string, Chunk>, productId: string): RetrievedChunk[] {
  const out = [...results];
  const present = new Set(results.map((r) => r.chunkId));
  for (const r of [...results].sort((a, b) => a.rank - b.rank)) {
    const parent = chunkById.get(r.chunkId);
    (parent?.requires ?? []).forEach((rid, k) => {
      const req = chunkById.get(rid);
      if (present.has(rid) || !req || !req.productIds.includes(productId)) return;
      present.add(rid);
      out.push({ productId, chunkId: rid, text: req.text, sourceUrl: req.sourceUrl, docTitle: req.docTitle, section: req.section, page: null, errorCodes: req.errorCodes, rank: r.rank + 0.001 * (k + 1), rrfScore: 0, vector: null, bm25: null });
    });
  }
  return out;
}

/** 선택된 근거가 requires로 지정한 청크 중 선택되지 않은 것(예산·개수·적용 제품·데이터 문제). 비어 있어야 LLM을 호출할 수 있다. */
export function findMissingRequired(selected: readonly EvidenceItem[], chunkById: ReadonlyMap<string, Chunk>): { chunkId: string; requiredId: string }[] {
  const ids = new Set(selected.map((e) => e.chunkId));
  const out: { chunkId: string; requiredId: string }[] = [];
  for (const e of selected) for (const rid of chunkById.get(e.chunkId)?.requires ?? []) if (!ids.has(rid)) out.push({ chunkId: e.chunkId, requiredId: rid });
  return out;
}
