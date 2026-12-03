import type { Chunk, Manifest, Product, ValidationIssue, VectorStore } from '../types';
import { validateDataset, type DatasetOptions } from './validators/dataset';
import { validateManifestShape } from './validators/manifest';

export type FetchJson = (url: string) => Promise<unknown>;

export interface LoadedDataset {
  manifest: Manifest;
  products: Product[];
  chunks: Chunk[];
  vectors: VectorStore;
}

/**
 * ready   : 검증을 통과했고 제품이 있음
 * empty   : 검증을 통과했고 제품·청크가 없음 (정상 상태)
 * invalid : 형태/연결/해시 검증 실패 — dataset은 노출하지 않는다
 * error   : 파일을 읽지 못함(네트워크·JSON 파싱)
 */
export type LoadState = 'ready' | 'empty' | 'invalid' | 'error';

export interface LoadResult {
  state: LoadState;
  dataset: LoadedDataset | null;
  issues: ValidationIssue[];
  error?: string;
}

export const fetchJsonDefault: FetchJson = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return res.json();
};

/** `<baseUrl>manifest.json`을 읽고, manifest가 가리키는 파일을 읽어 검증한 뒤 반환한다. */
export async function loadDataset(opts: {
  /** 끝에 '/'를 포함한 데이터 폴더 URL (예: './data/') */
  baseUrl: string;
  fetchJson?: FetchJson;
  validation?: DatasetOptions;
}): Promise<LoadResult> {
  const fetchJson = opts.fetchJson ?? fetchJsonDefault;
  const base = opts.baseUrl.endsWith('/') ? opts.baseUrl : `${opts.baseUrl}/`;
  try {
    const manifestRaw = await fetchJson(`${base}manifest.json`);
    const shape = validateManifestShape(manifestRaw);
    if (!shape.ok) return { state: 'invalid', dataset: null, issues: shape.issues };
    const manifest = manifestRaw as Manifest;

    const [products, chunks, vectors] = await Promise.all([
      fetchJson(`${base}${manifest.files.products}`),
      fetchJson(`${base}${manifest.files.chunks}`),
      fetchJson(`${base}${manifest.files.vectors}`),
    ]);

    const result = await validateDataset({ products, chunks, vectors, manifest: manifestRaw }, opts.validation);
    if (!result.ok) return { state: 'invalid', dataset: null, issues: result.issues };

    const dataset: LoadedDataset = {
      manifest,
      products: products as Product[],
      chunks: chunks as Chunk[],
      vectors: vectors as VectorStore,
    };
    const empty = dataset.products.length === 0 && dataset.chunks.length === 0;
    return { state: empty ? 'empty' : 'ready', dataset, issues: result.issues };
  } catch (e) {
    return { state: 'error', dataset: null, issues: [], error: e instanceof Error ? e.message : String(e) };
  }
}
