/**
 * 청크 임베딩 → vectors.json + manifest.json 생성.
 *
 *   npm run embed:docs -- --products <products.json> --chunks <chunks.json> --out-dir <dir> [옵션]
 *
 * 옵션
 *   --allow-production        출력이 public/data일 때 필요 (기본 거부)
 *   --overwrite               출력 폴더의 기존 vectors/manifest 덮어쓰기
 *   --copy-sources            products.json/chunks.json도 출력 폴더에 복사
 *   --draft                   비공개 초안 검증(reuse/applicability 공개 규칙 건너뜀). public/data에는 쓸 수 없음
 *   --manufacturers a,b       허용 제조사 (기본: data.config.json)
 *   --categories a,b          허용 제품군 (기본: data.config.json)
 *   --cache-dir <dir>         모델 캐시 폴더 (기본 .model-cache, 환경변수 MANUAL_AI_MODEL_CACHE)
 */
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import dataConfig from '../src/config/data.config.json';
import { embedDocs } from './lib/embedDocs';
import { loadNodeEmbedder } from './lib/nodeModel';

const { values } = parseArgs({
  options: {
    products: { type: 'string' },
    chunks: { type: 'string' },
    'out-dir': { type: 'string' },
    'allow-production': { type: 'boolean', default: false },
    overwrite: { type: 'boolean', default: false },
    'copy-sources': { type: 'boolean', default: false },
    draft: { type: 'boolean', default: false },
    manufacturers: { type: 'string' },
    categories: { type: 'string' },
    'cache-dir': { type: 'string' },
  },
});

async function main(): Promise<number> {
  if (!values.products || !values.chunks || !values['out-dir']) {
    console.error('필수 인자: --products, --chunks, --out-dir');
    return 2;
  }
  const list = (s: string | undefined, fallback: string[]): string[] => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : fallback);

  console.log('모델 준비 중…');
  const model = await loadNodeEmbedder({ cacheDir: values['cache-dir'] ? resolve(values['cache-dir']) : undefined, log: console.log });
  console.log(`모델 로드 ${model.loadMs}ms (${model.config.model.repo}@${model.config.model.revision.slice(0, 8)})`);
  try {
    let lastPct = -1;
    const result = await embedDocs({
      productsPath: resolve(values.products),
      chunksPath: resolve(values.chunks),
      outDir: resolve(values['out-dir']),
      provider: model.engine,
      config: model.config,
      allowedManufacturers: list(values.manufacturers, dataConfig.allowedManufacturers),
      allowedCategories: list(values.categories, dataConfig.allowedCategories),
      allowProduction: values['allow-production'],
      overwrite: values.overwrite,
      copySources: values['copy-sources'],
      draft: values.draft,
      onProgress: ({ done, total, chunkId }) => {
        const pct = total === 0 ? 100 : Math.floor((done / total) * 100);
        if (pct !== lastPct || done === total) {
          lastPct = pct;
          console.log(`  [${done}/${total}] ${chunkId}`);
        }
      },
    });
    for (const i of result.issues) console.log(`${i.severity === 'error' ? 'ERROR' : 'WARN '} ${i.code} ${i.path}: ${i.message}`);
    if (result.truncatedChunkIds.length > 0) console.log(`WARN 최대 토큰 초과로 잘린 청크: ${result.truncatedChunkIds.join(', ')}`);
    if (!result.ok) {
      console.error('실패 — 아무 파일도 쓰지 않았습니다.');
      return 1;
    }
    console.log(`\n완료: 제품 ${result.counts?.products}, 청크 ${result.counts?.chunks}, 벡터 ${result.counts?.vectors} (${result.elapsedMs}ms)`);
    console.log(`chunksHash ${result.chunksHash}`);
    for (const f of result.written) console.log(`  쓴 파일: ${f}`);
    return 0;
  } finally {
    await model.dispose();
  }
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e);
    process.exit(1);
  },
);
