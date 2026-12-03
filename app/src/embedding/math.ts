export type EmbeddingErrorCode =
  | 'EMPTY_INPUT'
  | 'INVALID_OUTPUT'
  | 'RUNTIME_FAILED'
  | 'DOWNLOAD_FAILED'
  | 'INTEGRITY_FAILED'
  | 'LOAD_FAILED'
  | 'WORKER_FAILED';

export class EmbeddingError extends Error {
  readonly code: EmbeddingErrorCode;
  constructor(code: EmbeddingErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'EmbeddingError';
    this.code = code;
  }
}

export function l2Norm(v: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += (v[i] as number) ** 2;
  return Math.sqrt(s);
}

/** L2 정규화. 영벡터나 비유한 값이면 INVALID_OUTPUT. */
export function l2Normalize(v: ArrayLike<number>): number[] {
  const n = l2Norm(v);
  if (!Number.isFinite(n) || n === 0) {
    throw new EmbeddingError('INVALID_OUTPUT', '벡터의 L2 norm이 0이거나 유한하지 않아 정규화할 수 없습니다.');
  }
  return Array.from(v, (x) => x / n);
}

/**
 * attention_mask 기반 평균 풀링. data는 [seqLen, dim] 행 우선 배열이며 mask가 1인 토큰만 평균에 쓴다.
 */
export function meanPool(data: ArrayLike<number>, mask: ArrayLike<number>, seqLen: number, dim: number): number[] {
  if (data.length !== seqLen * dim) {
    throw new EmbeddingError('INVALID_OUTPUT', `last_hidden_state 크기(${data.length})가 seqLen×dim(${seqLen * dim})과 다릅니다.`);
  }
  if (mask.length !== seqLen) {
    throw new EmbeddingError('INVALID_OUTPUT', `attention_mask 길이(${mask.length})가 seqLen(${seqLen})과 다릅니다.`);
  }
  const sum = new Array<number>(dim).fill(0);
  let count = 0;
  for (let t = 0; t < seqLen; t++) {
    if (mask[t] === 0) continue;
    count++;
    const off = t * dim;
    for (let k = 0; k < dim; k++) sum[k] = (sum[k] as number) + (data[off + k] as number);
  }
  if (count === 0) throw new EmbeddingError('INVALID_OUTPUT', 'attention_mask가 모두 0이라 평균 풀링을 할 수 없습니다.');
  return sum.map((x) => x / count);
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) throw new Error(`벡터 길이가 다릅니다: ${a.length} vs ${b.length}`);
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += (a[i] as number) * (b[i] as number);
  const d = l2Norm(a) * l2Norm(b);
  return d === 0 ? 0 : dot / d;
}

export interface EmbeddingCheck {
  ok: boolean;
  dimension: number;
  norm: number;
  finite: boolean;
  problems: string[];
}

/** 차원·유한값·(선택) L2 norm 검사. */
export function checkEmbedding(
  v: ArrayLike<number>,
  opts: { dimension: number; normTolerance: number; expectNormalized: boolean },
): EmbeddingCheck {
  const problems: string[] = [];
  let finite = true;
  for (let i = 0; i < v.length; i++) {
    if (!Number.isFinite(v[i] as number)) {
      finite = false;
      break;
    }
  }
  const norm = finite ? l2Norm(v) : Number.NaN;
  if (v.length !== opts.dimension) problems.push(`차원 ${v.length} ≠ ${opts.dimension}`);
  if (!finite) problems.push('NaN 또는 Infinity가 포함되어 있습니다.');
  if (finite && opts.expectNormalized && Math.abs(norm - 1) > opts.normTolerance) {
    problems.push(`L2 norm ${norm}이(가) 1±${opts.normTolerance} 범위를 벗어났습니다.`);
  }
  return { ok: problems.length === 0, dimension: v.length, norm, finite, problems };
}

export function assertValidEmbedding(
  v: ArrayLike<number>,
  opts: { dimension: number; normTolerance: number; expectNormalized: boolean },
): void {
  const r = checkEmbedding(v, opts);
  if (!r.ok) throw new EmbeddingError('INVALID_OUTPUT', `잘못된 임베딩: ${r.problems.join('; ')}`);
}
