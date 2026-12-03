/**
 * 검색 방식 비교 실험(가상 fixture 기준). 기대 근거 ID는 질문과 함께 사전에 정의되어 있다(tests/fixtures/retrieval-dataset.ts).
 * 실제 LG·삼성 제품에 대한 검색 품질로 해석하지 않는다.
 */
import type { RetrievalService, SearchMode, SearchOptions } from '../../src/retrieval';
import type { RetrievalCase } from '../../tests/fixtures/retrieval-dataset';

export interface CaseOutcome {
  caseId: string;
  expected: string[];
  returned: string[];
  status: string;
  /** 기대 근거가 하나라도 포함됐는지 (기대 근거가 없는 질문은 null) */
  hit: boolean | null;
  /** 첫 기대 근거의 최종 순위(없으면 null) */
  firstRank: number | null;
  /** 기대 근거 중 반환된 비율 */
  recall: number | null;
  recallAt3: number | null;
  elapsedMs: number;
  /** 기대 근거가 없는 질문에서 정상(ok) 판정을 피했는지 */
  avoidedOk: boolean | null;
}

export interface MethodSummary {
  label: string;
  mode: SearchMode;
  options: SearchOptions;
  outcomes: CaseOutcome[];
  hitRate: number;
  recallAtK: number;
  recallAt3: number;
  mrr: number;
  meanMs: number;
  /** 근거 없는 질문 중 ok 판정을 피한 비율 */
  noEvidenceHandled: number;
}

const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

export async function runMethod(
  service: RetrievalService,
  cases: readonly RetrievalCase[],
  label: string,
  mode: SearchMode,
  options: SearchOptions = {},
): Promise<MethodSummary> {
  const outcomes: CaseOutcome[] = [];
  for (const c of cases) {
    const opts = { ...options, mode };
    await service.search(c.productId, c.query, opts); // 워밍업
    const r = await service.search(c.productId, c.query, opts);
    const returned = r.results.map((x) => x.chunkId);
    const has = c.expected.length > 0;
    const ranks = c.expected.map((id) => returned.indexOf(id)).filter((i) => i >= 0).map((i) => i + 1);
    const firstRank = ranks.length ? Math.min(...ranks) : null;
    outcomes.push({
      caseId: c.id,
      expected: c.expected,
      returned,
      status: r.status,
      hit: has ? ranks.length > 0 : null,
      firstRank: has ? firstRank : null,
      recall: has ? ranks.length / c.expected.length : null,
      recallAt3: has ? c.expected.filter((id) => returned.slice(0, 3).includes(id)).length / c.expected.length : null,
      elapsedMs: r.elapsedMs,
      avoidedOk: has ? null : r.status !== 'ok',
    });
  }
  const withExp = outcomes.filter((o) => o.hit !== null);
  const noExp = outcomes.filter((o) => o.avoidedOk !== null);
  return {
    label,
    mode,
    options,
    outcomes,
    hitRate: mean(withExp.map((o) => (o.hit ? 1 : 0))),
    recallAtK: mean(withExp.map((o) => o.recall as number)),
    recallAt3: mean(withExp.map((o) => o.recallAt3 as number)),
    mrr: mean(withExp.map((o) => (o.firstRank ? 1 / o.firstRank : 0))),
    meanMs: mean(outcomes.map((o) => o.elapsedMs)),
    noEvidenceHandled: noExp.length ? mean(noExp.map((o) => (o.avoidedOk ? 1 : 0))) : 1,
  };
}
