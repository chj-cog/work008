/**
 * 검색 도구용 데이터 로더/생성기. 가상 fixture(tests/fixtures)를 실제 모델로 임베딩해 임시 폴더에 만든다.
 * 운영 데이터(public/data)는 건드리지 않는다.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { validateDataset } from '../../src/data/validators/dataset';
import type { Chunk, Product, VectorStore } from '../../src/types';
import { RETRIEVAL_CHUNKS, RETRIEVAL_PRODUCTS } from '../../tests/fixtures/retrieval-dataset';
import { FIXTURE_OPTIONS } from '../../tests/fixtures/fake-dataset';
import { embedDocs } from './embedDocs';
import type { NodeEmbedder } from './nodeModel';

export interface DatasetOnDisk {
  products: Product[];
  chunks: Chunk[];
  vectors: VectorStore;
}

export const FIXTURE_DIR = resolve('.tmp', 'retrieval-fixture');

export async function makeFixtureDataset(
  dir: string,
  model: NodeEmbedder,
  log: (m: string) => void = () => {},
  data: { products: readonly Product[]; chunks: readonly Chunk[] } = { products: RETRIEVAL_PRODUCTS, chunks: RETRIEVAL_CHUNKS },
): Promise<void> {
  mkdirSync(dir, { recursive: true });
  const productsPath = join(dir, 'products.json');
  const chunksPath = join(dir, 'chunks.json');
  writeFileSync(productsPath, JSON.stringify(data.products, null, 2));
  writeFileSync(chunksPath, JSON.stringify(data.chunks, null, 2));
  const r = await embedDocs({
    productsPath,
    chunksPath,
    outDir: dir,
    provider: model.engine,
    config: model.config,
    overwrite: true,
    ...FIXTURE_OPTIONS,
    onProgress: (p) => log(`  임베딩 [${p.done}/${p.total}] ${p.chunkId}`),
  });
  if (!r.ok) throw new Error(`fixture 생성 실패: ${r.issues.map((i) => `${i.code} ${i.message}`).join('; ')}`);
}

/** 폴더의 products/chunks/vectors/manifest를 읽고 전체 검증한다. 검증 실패 시 예외. */
export async function loadDatasetDir(dir: string, validation: { allowedManufacturers?: string[]; allowedCategories?: string[]; mode?: 'public' | 'draft' } = FIXTURE_OPTIONS): Promise<DatasetOnDisk> {
  const read = (f: string): unknown => JSON.parse(readFileSync(join(dir, f), 'utf-8'));
  if (!existsSync(join(dir, 'manifest.json'))) throw new Error(`manifest.json이 없습니다: ${dir}`);
  const manifest = read('manifest.json') as { files: Record<'products' | 'chunks' | 'vectors', string> };
  const raw = { products: read(manifest.files.products), chunks: read(manifest.files.chunks), vectors: read(manifest.files.vectors), manifest };
  const res = await validateDataset(raw, validation);
  if (!res.ok) throw new Error(`데이터 검증 실패:\n${res.issues.filter((i) => i.severity === 'error').map((i) => `  ${i.code} ${i.path}: ${i.message}`).join('\n')}`);
  return { products: raw.products as Product[], chunks: raw.chunks as Chunk[], vectors: raw.vectors as VectorStore };
}
