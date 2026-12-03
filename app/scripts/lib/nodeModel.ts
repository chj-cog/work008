/**
 * Node에서 임베딩 모델을 준비·로드한다. 브라우저와 같은 설정(embedding.config.json)·같은 코어(EmbeddingEngine,
 * onnxruntime-web WASM)를 사용하므로 두 환경의 벡터가 일치해야 한다.
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Tokenizer } from '@huggingface/tokenizers';
import { EmbeddingEngine, loadEmbeddingConfig, modelFiles, type EmbeddingConfig, type ModelFile } from '../../src/embedding';
import { createOrtRunner, type OrtRunner } from '../../src/embedding/ort';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export function defaultCacheDir(config: EmbeddingConfig): string {
  const fromEnv = process.env.MANUAL_AI_MODEL_CACHE;
  if (fromEnv) return resolve(fromEnv);
  const name = config.model.repo.split('/').pop() ?? 'model';
  return join(appRoot, '.model-cache', `${name}-${config.model.revision.slice(0, 8)}`);
}

function sha256File(path: string): Promise<string> {
  return new Promise((res, rej) => {
    const h = createHash('sha256');
    createReadStream(path)
      .on('data', (d) => h.update(d))
      .on('end', () => res(h.digest('hex')))
      .on('error', rej);
  });
}

async function fileOk(path: string, file: ModelFile): Promise<boolean> {
  if (!existsSync(path) || statSync(path).size !== file.bytes) return false;
  return (await sha256File(path)) === file.sha256;
}

async function downloadTo(path: string, file: ModelFile, log: (m: string) => void): Promise<void> {
  mkdirSync(dirname(path), { recursive: true });
  const part = `${path}.part`;
  const res = await fetch(file.url);
  if (!res.ok || !res.body) throw new Error(`${file.path}: HTTP ${res.status}`);
  const out = createWriteStream(part);
  let loaded = 0;
  let lastPct = -1;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
      loaded += chunk.length;
      const pct = Math.floor((loaded / file.bytes) * 10) * 10;
      if (pct !== lastPct) {
        lastPct = pct;
        log(`  ${file.path} ${pct}% (${(loaded / 1048576).toFixed(1)} MB)`);
      }
    }
    await new Promise<void>((r, j) => out.end((e?: Error | null) => (e ? j(e) : r())));
  } catch (e) {
    out.destroy();
    if (existsSync(part)) unlinkSync(part);
    throw e;
  }
  renameSync(part, path);
}

/** 필요한 모델 파일이 캐시 폴더에 없으면 받고, 크기·sha256을 검증한다. 검증 실패 시 예외. */
export async function ensureModelFiles(
  config: EmbeddingConfig,
  cacheDir: string,
  log: (m: string) => void = () => {},
): Promise<Record<ModelFile['key'], string>> {
  const paths = {} as Record<ModelFile['key'], string>;
  for (const file of modelFiles(config)) {
    const path = join(cacheDir, file.path);
    paths[file.key] = path;
    if (await fileOk(path, file)) continue;
    log(`다운로드: ${file.url}`);
    await downloadTo(path, file, log);
    if (!(await fileOk(path, file))) {
      unlinkSync(path);
      throw new Error(`${file.path}: 다운로드 후 크기 또는 sha256이 설정과 일치하지 않습니다.`);
    }
  }
  return paths;
}

export interface NodeEmbedder {
  engine: EmbeddingEngine;
  config: EmbeddingConfig;
  loadMs: number;
  dispose(): Promise<void>;
}

export async function loadNodeEmbedder(opts: { cacheDir?: string; log?: (m: string) => void } = {}): Promise<NodeEmbedder> {
  const config = loadEmbeddingConfig();
  const cacheDir = opts.cacheDir ?? defaultCacheDir(config);
  const t0 = Date.now();
  const paths = await ensureModelFiles(config, cacheDir, opts.log);
  const [tokenizerJson, tokenizerConfig, model, data] = await Promise.all([
    readFile(paths.tokenizer, 'utf-8'),
    readFile(paths.tokenizerConfig, 'utf-8'),
    readFile(paths.onnx),
    readFile(paths.onnxData),
  ]);
  const tokenizer = new Tokenizer(JSON.parse(tokenizerJson), JSON.parse(tokenizerConfig));
  const runner: OrtRunner = await createOrtRunner({ config, model: new Uint8Array(model), data: new Uint8Array(data) });
  return {
    engine: new EmbeddingEngine({ config, tokenizer, runner }),
    config,
    loadMs: Date.now() - t0,
    dispose: () => runner.dispose(),
  };
}
