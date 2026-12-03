/**
 * RRF(Reciprocal Rank Fusion): score = Σ 1/(k + rank). 중복 청크는 하나로 합쳐진다.
 * 동점은 (더 좋은 개별 순위 → 청크 ID)로 일관되게 정렬한다. 검색 방식별 원본 점수는 호출자가 보존한다.
 */
export interface RankedSource {
  chunkId: string;
  rank: number;
}

export interface FusedEntry {
  chunkId: string;
  rrfScore: number;
  /** 참여한 목록 중 가장 좋은(작은) 순위 */
  bestRank: number;
}

export function rrfFuse(lists: readonly (readonly RankedSource[])[], k: number, limit: number): FusedEntry[] {
  const acc = new Map<string, FusedEntry>();
  for (const list of lists) {
    for (const hit of list) {
      const add = 1 / (k + hit.rank);
      const cur = acc.get(hit.chunkId);
      if (cur) {
        cur.rrfScore += add;
        cur.bestRank = Math.min(cur.bestRank, hit.rank);
      } else {
        acc.set(hit.chunkId, { chunkId: hit.chunkId, rrfScore: add, bestRank: hit.rank });
      }
    }
  }
  return [...acc.values()]
    .sort((a, b) => b.rrfScore - a.rrfScore || a.bestRank - b.bestRank || a.chunkId.localeCompare(b.chunkId))
    .slice(0, limit);
}
