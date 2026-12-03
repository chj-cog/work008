/**
 * 청크 → 벡터스토어 생성 파이프라인(테스트 가능한 코어). CLI는 scripts/embed-docs.ts.
 * 규칙: 사전 검증 통과 → 전체 임베딩 성공 → 최종 데이터셋 검증 통과 후에만 파일을 쓴다.
 * 운영 데이터 폴더(public/data)는 명시 플래그 없이는 쓰지 않는다.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildManifest } from '../../src/data/manifestBuilder';
import { validateDataset } from '../../src/data/validators/dataset';
import { validateChunks } from '../../src/data/validators/chunks';
import { validateProducts } from '../../src/data/validators/products';
import { validateReferences } from '../../src/data/validators/dataset';
import { IssueCollector } from '../../src/data/validators/primitives';
import { buildVectorStore, type BuildProgress, type EmbeddingConfig, type EmbeddingProvider } from '../../src/embedding';
import type { Chunk, Product, ValidationIssue } from '../../src/types';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const PRODUCTION_DATA_DIR = join(appRoot, 'public', 'data');

export interface EmbedDocsOptions {
  chunksPath: string;
  productsPath: string;
  outDir: string;
  provider: EmbeddingProvider;
  config: EmbeddingConfig;
  allowedManufacturers?: string[];
  allowedCategories?: string[];
  /** 운영 데이터 폴더에 쓰기를 허용한다. */
  allowProduction?: boolean;
  /** 출력 폴더에 이미 vectors.json/manifest.json이 있어도 덮어쓴다. */
  overwrite?: boolean;
  /** products.json·chunks.json을 출력 폴더에 복사해 폴더 단독으로 검증 가능하게 한다. */
  copySources?: boolean;
  /**
   * 비공개 초안(개발용) 검증 모드: reuse가 summary_ok가 아니거나 applicability가 unconfirmed인 청크를 허용한다(기존 validators의 draft 모드).
   * 공개 규칙을 바꾸지 않으며, 운영 데이터 폴더(public/data)에는 `allowProduction`이 있어도 쓸 수 없다.
   */
  draft?: boolean;
  onProgress?: (p: BuildProgress) => void;
}

export interface EmbedDocsResult {
  ok: boolean;
  issues: ValidationIssue[];
  written: string[];
  counts?: { products: number; chunks: number; vectors: number };
  chunksHash?: string;
  truncatedChunkIds: string[];
  elapsedMs: number;
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf-8'));
}

function fail(issues: ValidationIssue[], t0: number, truncated: string[] = []): EmbedDocsResult {
  return { ok: false, issues, written: [], truncatedChunkIds: truncated, elapsedMs: Date.now() - t0 };
}

function atomicWrite(path: string, content: string): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, content, 'utf-8');
  renameSync(tmp, path);
}

export async function embedDocs(opts: EmbedDocsOptions): Promise<EmbedDocsResult> {
  const t0 = Date.now();
  const outDir = resolve(opts.outDir);
  const preIssues = new IssueCollector();

  if (opts.draft && outDir === PRODUCTION_DATA_DIR) {
    preIssues.error('OUTPUT_FORBIDDEN', 'outDir', '초안(draft) 모드는 운영 데이터 폴더에 쓸 수 없습니다.');
    return fail(preIssues.issues, t0);
  }
  if (outDir === PRODUCTION_DATA_DIR && !opts.allowProduction) {
    preIssues.error('OUTPUT_FORBIDDEN', 'outDir', `운영 데이터 폴더(${outDir})에는 --allow-production 없이 쓸 수 없습니다.`);
    return fail(preIssues.issues, t0);
  }
  const vectorsOut = join(outDir, 'vectors.json');
  const manifestOut = join(outDir, 'manifest.json');
  if (!opts.overwrite && (existsSync(vectorsOut) || existsSync(manifestOut))) {
    preIssues.error('OUTPUT_FORBIDDEN', 'outDir', `출력 폴더에 이미 vectors.json 또는 manifest.json이 있습니다. --overwrite로만 덮어씁니다: ${outDir}`);
    return fail(preIssues.issues, t0);
  }

  let rawProducts: unknown;
  let rawChunks: unknown;
  try {
    rawProducts = readJson(opts.productsPath);
    rawChunks = readJson(opts.chunksPath);
  } catch (e) {
    preIssues.error('READ_FAILED', 'input', `입력 파일을 읽을 수 없습니다: ${e instanceof Error ? e.message : String(e)}`);
    return fail(preIssues.issues, t0);
  }

  // 1) 사전 검증 (중복 ID·빈 본문·필수 필드·참조·제조사/제품군은 validators가 검사한다)
  const catalogOpts = { allowedManufacturers: opts.allowedManufacturers, allowedCategories: opts.allowedCategories, ...(opts.draft ? { mode: 'draft' as const } : {}) };
  const p = validateProducts(rawProducts, catalogOpts);
  const c = validateChunks(rawChunks, catalogOpts);
  preIssues.merge(p.issues);
  preIssues.merge(c.issues);
  if (p.ok && c.ok) validateReferences(rawProducts as Product[], rawChunks as Chunk[], preIssues);
  if (!preIssues.result().ok) return fail(preIssues.issues, t0);

  const products = rawProducts as Product[];
  const chunks = rawChunks as Chunk[];

  // 2) 임베딩 (하나라도 실패하면 예외 → 아무것도 쓰지 않는다)
  let built;
  try {
    built = await buildVectorStore(chunks, opts.provider, opts.config, { onProgress: opts.onProgress });
  } catch (e) {
    preIssues.error('EMBEDDING_FAILED', 'embedding', e instanceof Error ? e.message : String(e));
    return fail(preIssues.issues, t0);
  }

  // 3) 최종 검증 (벡터 개수·chunksHash·manifest 일치)
  const manifest = await buildManifest({ products, chunks, vectors: built.store });
  const final = await validateDataset({ products, chunks, vectors: built.store, manifest }, catalogOpts);
  if (!final.ok) return fail([...preIssues.issues, ...final.issues], t0, built.truncatedChunkIds);

  // 4) 쓰기: 임시 파일 → rename. vectors 다음 manifest 순서(manifest가 마지막에 "완료"를 표시).
  mkdirSync(outDir, { recursive: true });
  const written: string[] = [];
  try {
    if (opts.copySources) {
      for (const [src, name] of [
        [opts.productsPath, 'products.json'],
        [opts.chunksPath, 'chunks.json'],
      ] as const) {
        const dest = join(outDir, name);
        if (resolve(src) !== dest) copyFileSync(src, dest);
        written.push(dest);
      }
    }
    atomicWrite(vectorsOut, `${JSON.stringify(built.store)}\n`);
    written.push(vectorsOut);
    atomicWrite(manifestOut, `${JSON.stringify(manifest, null, 2)}\n`);
    written.push(manifestOut);
  } catch (e) {
    for (const f of [`${vectorsOut}.tmp`, `${manifestOut}.tmp`]) if (existsSync(f)) unlinkSync(f);
    preIssues.error('WRITE_FAILED', 'outDir', e instanceof Error ? e.message : String(e));
    return fail(preIssues.issues, t0, built.truncatedChunkIds);
  }

  return {
    ok: true,
    issues: [...preIssues.issues, ...final.issues],
    written,
    counts: manifest.counts,
    chunksHash: built.chunksHash,
    truncatedChunkIds: built.truncatedChunkIds,
    elapsedMs: Date.now() - t0,
  };
}
