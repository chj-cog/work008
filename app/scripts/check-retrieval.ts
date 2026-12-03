/**
 * 검색 점검 도구: npm run check:retrieval -- --product <productId> --query "<질문>" [옵션]
 *
 *   --data-dir <dir>      products/chunks/vectors/manifest가 있는 폴더 (기본 .tmp/retrieval-fixture)
 *   --make-fixture        가상 fixture를 실제 모델로 임베딩해 --data-dir에 만든다(운영 데이터 아님)
 *   --mode vector|bm25|hybrid
 *   --config <file.json>  검색 설정 덮어쓰기(retrieval.config.json 형식의 일부)
 *   --vector-top-k / --bm25-top-k / --final-top-k / --threshold / --rrf-k / --no-model-filter
 *   --manufacturers a,b  --categories x,y   (검증 허용 목록. 기본은 가상 fixture 값)
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig, type RetrievalConfig } from '../src/config';
import { loadEmbeddingConfig } from '../src/embedding';
import { RetrievalService, type SearchMode, type SearchOptions } from '../src/retrieval';
import { FIXTURE_DIR, loadDatasetDir, makeFixtureDataset } from './lib/retrievalData';
import { loadNodeEmbedder } from './lib/nodeModel';

const { values } = parseArgs({
  options: {
    'data-dir': { type: 'string' },
    'make-fixture': { type: 'boolean', default: false },
    product: { type: 'string' },
    query: { type: 'string' },
    mode: { type: 'string' },
    config: { type: 'string' },
    'vector-top-k': { type: 'string' },
    'bm25-top-k': { type: 'string' },
    'final-top-k': { type: 'string' },
    threshold: { type: 'string' },
    'rrf-k': { type: 'string' },
    'no-model-filter': { type: 'boolean', default: false },
    manufacturers: { type: 'string' },
    categories: { type: 'string' },
  },
});

const num = (s: string | undefined): number | undefined => (s === undefined ? undefined : Number(s));
const f = (n: number, d = 4): string => n.toFixed(d);

async function main(): Promise<number> {
  const dir = resolve(values['data-dir'] ?? FIXTURE_DIR);
  const mode = (values.mode ?? undefined) as SearchMode | undefined;
  if (mode && !['vector', 'bm25', 'hybrid'].includes(mode)) {
    console.error('--mode는 vector | bm25 | hybrid 중 하나여야 합니다.');
    return 2;
  }
  const needModel = values['make-fixture'] || (mode ?? loadConfig().retrieval.mode) !== 'bm25';
  const model = needModel ? await loadNodeEmbedder({ log: console.log }) : null;
  try {
    if (values['make-fixture']) {
      console.log(`가상 fixture 생성: ${dir}`);
      await makeFixtureDataset(dir, model as NonNullable<typeof model>, console.log);
    }
    if (!values.product || values.query === undefined) {
      if (values['make-fixture']) return 0;
      console.error('필수 인자: --product, --query (또는 --make-fixture)');
      return 2;
    }

    const list = (s: string | undefined) => (s ? s.split(',').map((x) => x.trim()) : undefined);
    const dataset = await loadDatasetDir(dir, values.manufacturers || values.categories ? { allowedManufacturers: list(values.manufacturers), allowedCategories: list(values.categories) } : undefined);
    const base = loadConfig().retrieval;
    const fromFile = values.config ? (JSON.parse(readFileSync(resolve(values.config), 'utf-8')) as Partial<RetrievalConfig>) : {};
    const retrieval: RetrievalConfig = { ...base, ...fromFile, bm25: { ...base.bm25, ...(fromFile.bm25 ?? {}) }, fusion: { ...base.fusion, ...(fromFile.fusion ?? {}) } };
    const embedding = loadEmbeddingConfig();
    const embedder = model?.engine ?? { embedQuery: async () => { throw new Error('이 실행에서는 임베딩 모델을 로드하지 않았습니다(--mode bm25).'); } };
    const service = new RetrievalService({ dataset, embedder, retrieval, embedding });

    const options: SearchOptions = {
      mode,
      vectorTopK: num(values['vector-top-k']),
      bm25TopK: num(values['bm25-top-k']),
      finalTopK: num(values['final-top-k']),
      similarityThreshold: num(values.threshold),
      rrfK: num(values['rrf-k']),
      modelFilter: values['no-model-filter'] ? false : undefined,
    };
    await service.search(values.product, values.query, options); // 워밍업(모델·인덱스 초기화 제외하고 시간을 보기 위해)
    const r = await service.search(values.product, values.query, options);

    console.log(`\n제품: ${r.productId}   방식: ${r.mode}   질문: ${values.query}`);
    console.log(`상태: ${r.status}${r.reason ? ` (${r.reason})` : ''} — ${r.message}`);
    if (r.diagnostics.queryErrorCodes.length > 0) console.log(`질문의 오류 코드: ${r.diagnostics.queryErrorCodes.join(', ')}  일치 청크: ${r.diagnostics.errorCodeMatchIds.join(', ') || '없음'}`);
    console.log(`후보 청크 ${r.diagnostics.candidateCount}개 (조건 미충족 제외 ${r.diagnostics.excludedNotUsable}개)`);
    console.log('\n순위  청크 ID               RRF       벡터(순위/점수)      BM25(순위/점수)       코드일치');
    for (const x of r.results) {
      const v = x.vector ? `${x.vector.rank}/${f(x.vector.score)}` : '-';
      const b = x.bm25 ? `${x.bm25.rank}/${f(x.bm25.score)}` : '-';
      console.log(`${String(x.rank).padEnd(5)} ${x.chunkId.padEnd(20)} ${f(x.rrfScore, 5)}   ${v.padEnd(19)} ${b.padEnd(20)} ${x.bm25?.errorCodeMatch ? x.bm25.matchedCodes.join(',') : '-'}`);
    }
    if (r.results.length === 0) console.log('(결과 없음)');
    if (r.diagnostics.vectorBelowThreshold.length > 0) {
      console.log(`\n임계값(${options.similarityThreshold ?? retrieval.similarityThreshold}) 미만이라 제외된 벡터 후보: ${r.diagnostics.vectorBelowThreshold.map((h) => `${h.chunkId}(${f(h.score)})`).join(', ')}`);
    }
    for (const w of r.warnings) console.log(`경고 ${w.code}: ${w.message}`);
    for (const p of r.diagnostics.metaProblems) console.log(`메타 불일치: ${p}`);
    const t = r.diagnostics.timingsMs;
    console.log(`\n소요 시간 ${f(r.elapsedMs, 1)}ms  (필터 ${f(t.filter, 2)} · 임베딩 ${f(t.embed, 1)} · 벡터 ${f(t.vector, 2)} · BM25 ${f(t.bm25, 2)} · 융합 ${f(t.fuse, 2)})`);
    return r.status === 'data_error' || r.status === 'embedding_error' ? 1 : 0;
  } finally {
    await model?.dispose();
  }
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
