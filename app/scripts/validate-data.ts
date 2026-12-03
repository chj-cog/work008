/**
 * 공개 데이터(public/data) 검증 CLI: `npm run validate:data`
 * 오류가 있으면 종료 코드 1. 제품·청크가 비어 있는 상태는 정상이다.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dataConfig from '../src/config/data.config.json';
import { validateDataset } from '../src/data/validators/dataset';
import { validateManifestShape } from '../src/data/validators/manifest';

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = resolve(process.argv[2] ?? join(here, '..', 'public', 'data'));
const readJson = (file: string): unknown => JSON.parse(readFileSync(join(dataDir, file), 'utf-8'));

async function main(): Promise<number> {
  const manifest = readJson('manifest.json');
  const shape = validateManifestShape(manifest);
  if (!shape.ok) {
    for (const i of shape.issues) console.error(`ERROR ${i.code} ${i.path}: ${i.message}`);
    return 1;
  }
  const files = (manifest as { files: Record<'products' | 'chunks' | 'vectors', string> }).files;
  const result = await validateDataset(
    {
      products: readJson(files.products),
      chunks: readJson(files.chunks),
      vectors: readJson(files.vectors),
      manifest,
    },
    {
      allowedManufacturers: dataConfig.allowedManufacturers,
      allowedCategories: dataConfig.allowedCategories,
    },
  );
  for (const i of result.issues) {
    console.log(`${i.severity === 'error' ? 'ERROR' : 'WARN '} ${i.code} ${i.path}: ${i.message}`);
  }
  const errors = result.issues.filter((i) => i.severity === 'error').length;
  console.log(`\n${dataDir}\n${result.ok ? 'OK' : 'FAIL'} — errors: ${errors}, warnings: ${result.issues.length - errors}`);
  return result.ok ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e);
    process.exit(1);
  },
);
