/**
 * 운영 데이터(public/data)와 테스트 fixture의 물리적 분리, 그리고 운영 데이터가
 * 검증되지 않은 실제 제품을 supported로 등록하지 않았는지 확인한다.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import dataConfig from '../src/config/data.config.json';
import { validateDataset } from '../src/data/validators/dataset';
import { FIXTURE_MANUFACTURER, FIXTURE_MARKER } from './fixtures/fake-dataset';

const root = resolve(__dirname, '..');
const dataDir = join(root, 'public', 'data');
const readJson = (f: string): unknown => JSON.parse(readFileSync(join(dataDir, f), 'utf-8'));

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

describe('운영 데이터 public/data', () => {
  const manifest = readJson('manifest.json') as { files: Record<'products' | 'chunks' | 'vectors', string> };

  it('현재 운영 데이터는 검증을 통과한다 (빈 상태 포함)', async () => {
    const r = await validateDataset(
      {
        products: readJson(manifest.files.products),
        chunks: readJson(manifest.files.chunks),
        vectors: readJson(manifest.files.vectors),
        manifest,
      },
      { allowedManufacturers: dataConfig.allowedManufacturers, allowedCategories: dataConfig.allowedCategories },
    );
    expect(r.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it('검증되지 않은 실제 제품이 supported로 등록되어 있지 않다 (A-1 확정 전)', () => {
    const products = readJson(manifest.files.products) as { supportStatus: string }[];
    expect(products.filter((p) => p.supportStatus === 'supported')).toEqual([]);
  });

  it('테스트 fixture 표식이 운영 데이터에 없다', () => {
    for (const file of walk(dataDir)) {
      const text = readFileSync(file, 'utf-8');
      expect(text, file).not.toContain(FIXTURE_MARKER);
      expect(text, file).not.toContain(FIXTURE_MANUFACTURER);
    }
  });
});

describe('테스트 fixture 분리', () => {
  it('src/ 코드는 tests/ 또는 fixture를 가져오지 않는다', () => {
    for (const file of walk(join(root, 'src')).filter((f) => /\.(ts|tsx)$/.test(f))) {
      const text = readFileSync(file, 'utf-8');
      expect(text, file).not.toMatch(/from\s+['"][^'"]*(tests|fixtures)\//);
    }
  });

  it('fixture는 public/ 아래에 있지 않다', () => {
    const publicFiles = walk(join(root, 'public'));
    expect(publicFiles.filter((f) => /fixture/i.test(f))).toEqual([]);
  });
});
