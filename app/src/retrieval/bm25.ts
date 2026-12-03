/**
 * BM25 검색기 (Okapi, idf = ln(1 + (N - n + 0.5)/(n + 0.5)) 로 항상 양수).
 *
 * 검색 대상 필드(청크당 하나의 문서로 이어 붙임): docTitle · section · text · errorCodes.
 * 인덱스는 모델 필터가 적용된 후보 청크로만 만든다(다른 모델 자료가 통계에 섞이지 않는다).
 * 오류 코드: 질문에서 추출한 코드가 청크의 errorCodes 또는 본문의 코드와 **정확히 일치**하면 `errorCodeMatch`로 표시하고
 * 후보 안에서 먼저 정렬한다. 코드 일치는 "해당 코드가 언급된 자료"일 뿐 원인·답변 가능성을 확정하지 않는다.
 */
import type { RetrievalConfig } from '../config';
import type { Chunk } from '../types';
import { codeToken, extractErrorCodes, normalizeErrorCode, tokenize } from './tokenize';

export type Bm25Settings = RetrievalConfig['bm25'];

interface IndexedDoc {
  id: string;
  length: number;
  tf: Map<string, number>;
  codes: Set<string>;
}

export interface Bm25Index {
  meta: { tokenizer: Bm25Settings['tokenizer']; k1: number; b: number; fields: readonly string[]; documents: number; avgLength: number };
  docs: IndexedDoc[];
  df: Map<string, number>;
  stopwords: Set<string>;
}

export interface Bm25Hit {
  chunkId: string;
  score: number;
  rank: number;
  errorCodeMatch: boolean;
  matchedCodes: string[];
}

export const BM25_FIELDS = ['docTitle', 'section', 'text', 'errorCodes'] as const;

export function chunkSearchText(c: Chunk): string {
  return [c.docTitle, c.section, c.text, c.errorCodes.join(' ')].join('\n');
}

export function buildBm25Index(chunks: readonly Chunk[], settings: Bm25Settings): Bm25Index {
  const stopwords = new Set(settings.stopwords.map((s) => s.toLowerCase()));
  const df = new Map<string, number>();
  let total = 0;
  const docs: IndexedDoc[] = chunks.map((c) => {
    const text = chunkSearchText(c);
    const tokens = tokenize(text, stopwords, c.errorCodes);
    const tf = new Map<string, number>();
    for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
    for (const t of tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);
    total += tokens.length;
    const codes = new Set<string>([...c.errorCodes.map(normalizeErrorCode), ...extractErrorCodes(text)]);
    return { id: c.id, length: tokens.length, tf, codes };
  });
  return {
    meta: { tokenizer: settings.tokenizer, k1: settings.k1, b: settings.b, fields: BM25_FIELDS, documents: docs.length, avgLength: docs.length ? total / docs.length : 0 },
    docs,
    df,
    stopwords,
  };
}

/** 점수가 minScore 이하이면 제외. 오류 코드 정확 일치 청크는 먼저, 이후 점수 내림차순, 동점은 청크 ID 순. */
export function searchBm25(index: Bm25Index, query: string, opts: { topK: number; minScore: number }): Bm25Hit[] {
  const qTokens = [...new Set(tokenize(query, index.stopwords))];
  if (qTokens.length === 0 || index.docs.length === 0) return [];
  const queryCodes = extractErrorCodes(query);
  const { k1, b, avgLength, documents: n } = index.meta;
  const hits: Omit<Bm25Hit, 'rank'>[] = [];
  for (const doc of index.docs) {
    let score = 0;
    for (const t of qTokens) {
      const f = doc.tf.get(t);
      if (!f) continue;
      const df = index.df.get(t) ?? 0;
      const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
      const norm = 1 - b + (b * doc.length) / (avgLength || 1);
      score += idf * ((f * (k1 + 1)) / (f + k1 * norm));
    }
    if (!(score > opts.minScore)) continue;
    const matchedCodes = queryCodes.filter((c) => doc.codes.has(c) && doc.tf.has(codeToken(c)));
    hits.push({ chunkId: doc.id, score, errorCodeMatch: matchedCodes.length > 0, matchedCodes });
  }
  hits.sort((x, y) => Number(y.errorCodeMatch) - Number(x.errorCodeMatch) || y.score - x.score || x.chunkId.localeCompare(y.chunkId));
  return hits.slice(0, opts.topK).map((h, i) => ({ ...h, rank: i + 1 }));
}
