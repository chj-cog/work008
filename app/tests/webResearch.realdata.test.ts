/**
 * 변환·임베딩을 마친 실제 개발용 데이터(app/drafts/web-research, gitignore)의 일관성 검증.
 * 파일이 없으면(예: CI, 다른 PC) 건너뛴다. 평가 결과가 아니라 데이터 구조·격리·메타 검증이다.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { computeChunksHash } from '../src/data/hash';
import { validateDataset } from '../src/data/validators/dataset';
import { loadEmbeddingConfig } from '../src/embedding';
import type { Chunk, Product, VectorStore } from '../src/types';
import type { ConvertedSeed, ExcludedItem, Provenance } from '../scripts/lib/webResearchConvert';

const dir = resolve(__dirname, '..', 'drafts', 'web-research');
const out = join(dir, 'out');
const present = existsSync(join(out, 'manifest.json')) && existsSync(join(dir, 'eval-seeds.json'));
const read = <T>(p: string): T => JSON.parse(readFileSync(p, 'utf-8')) as T;

describe.skipIf(!present)('웹 자료 개발용 데이터(실제 변환 결과)', () => {
  const products = present ? read<Product[]>(join(out, 'products.json')) : [];
  const chunks = present ? read<Chunk[]>(join(out, 'chunks.json')) : [];
  const vectors = present ? read<VectorStore>(join(out, 'vectors.json')) : ({ meta: null, vectors: {} } as VectorStore);
  const manifest = present ? read<unknown>(join(out, 'manifest.json')) : null;
  const prov = present ? read<Record<string, Provenance>>(join(dir, 'provenance.json')) : {};
  const excluded = present ? read<ExcludedItem[]>(join(dir, 'excluded.json')) : [];
  const seeds = present ? read<ConvertedSeed[]>(join(dir, 'eval-seeds.json')) : [];
  const catalog = { allowedManufacturers: ['lg'], allowedCategories: ['washer', 'refrigerator', 'air_conditioner'] };

  it('초안 검증을 통과하고 공개 검증은 거부한다(규칙 완화 없음)', async () => {
    const raw = { products, chunks, vectors, manifest };
    const draft = await validateDataset(raw, { ...catalog, mode: 'draft' });
    expect(draft.issues.filter((i) => i.severity === 'error')).toEqual([]);
    expect((await validateDataset(raw, catalog)).ok).toBe(false);
  });

  it('수량: 제품 3, 청크 41(모델 근거 28 + 제품군 일반 13), 벡터 41, 제외 2, 평가 질문 24', () => {
    expect([products.length, chunks.length, Object.keys(vectors.vectors).length]).toEqual([3, 41, 41]);
    const groups = Object.values(prov).map((p) => p.group);
    expect(groups.filter((g) => g === 'model')).toHaveLength(28);
    expect(groups.filter((g) => g === 'general')).toHaveLength(13);
    expect(excluded.map((e) => e.candidateId).sort()).toEqual(['web-fq17v8wwbn-14', 'web-s836mte032-11']);
    expect(seeds).toHaveLength(24);
  });

  it('벡터 메타: 모델 revision·768차원·정규화·처리 정보·chunksHash가 실제 청크와 일치한다', async () => {
    const cfg = loadEmbeddingConfig();
    expect(vectors.meta).toMatchObject({ embeddingModel: cfg.model.repo, dimension: 768, normalize: true });
    expect(vectors.meta?.processing).toMatchObject({ revision: cfg.model.revision, output: 'sentence_embedding' });
    expect(vectors.meta?.chunksHash).toBe(await computeChunksHash(chunks));
    for (const v of Object.values(vectors.vectors)) {
      expect(v).toHaveLength(768);
      expect(Math.abs(Math.hypot(...v) - 1)).toBeLessThan(1e-3);
    }
  });

  it('reuse는 모두 unclear이고 summary_ok가 없으며 안전 조건 메타는 임의 생성되지 않았다', () => {
    expect(chunks.every((c) => c.reuse === 'unclear')).toBe(true);
    expect(chunks.some((c) => c.requiredConditions !== undefined || c.requires !== undefined)).toBe(false);
    for (const c of chunks) expect(c.criticality === undefined || c.criticality === 'safety').toBe(true);
    const flagged = Object.entries(prov).filter(([, p]) => p.safetyReviewRequired).map(([id]) => id);
    expect(chunks.filter((c) => c.criticality === 'safety').map((c) => c.id).sort()).toEqual(flagged.sort());
  });

  it('제품군 일반 자료는 모두 적용 미확인(unconfirmed), 모델 근거는 그렇지 않다', () => {
    for (const c of chunks) expect(c.applicability === 'unconfirmed').toBe(prov[c.id]?.group === 'general');
  });

  it('모든 청크는 선택 제품에만 연결되고 표기(개발용·미검증)와 출처 메타를 가진다', () => {
    for (const c of chunks) {
      expect(c.productIds).toHaveLength(1);
      expect(c.docTitle).toContain('[개발용·미검증]');
      expect(prov[c.id]?.sources.length).toBeGreaterThan(0);
      expect(c.sourceUrl).toMatch(/^https?:\/\//);
    }
    for (const p of products) expect(p.displayName).toContain('[개발용·미검증]');
  });

  it('평가 질문의 기대 근거는 모두 변환 ID 또는 제외 항목이며 사람 확정 정답이 아니다', () => {
    const ids = new Set(chunks.map((c) => c.id));
    const ex = new Set(excluded.map((e) => e.candidateId));
    for (const s of seeds) {
      expect(s).toMatchObject({ humanVerified: false, status: 'draft_unverified', scope: 'dev_only' });
      for (const e of s.expectedChunkIds) expect(e.group === 'excluded' ? ex.has(e.id) : ids.has(e.id)).toBe(true);
    }
  });

  it('비밀정보(API 키·ngrok 주소·토큰)가 산출물에 없다', () => {
    const files = [join(out, 'products.json'), join(out, 'chunks.json'), join(dir, 'provenance.json'), join(dir, 'eval-seeds.json'), join(dir, 'excluded.json')];
    for (const f of files) expect(readFileSync(f, 'utf-8'), f).not.toMatch(/ngrok|sk-[A-Za-z0-9]{10,}|api[_-]?key|Bearer /i);
  });

  it('운영 데이터(public/data)는 빈 상태 그대로다', () => {
    const pub = resolve(__dirname, '..', 'public', 'data');
    expect(read<unknown[]>(join(pub, 'chunks.json'))).toEqual([]);
    expect(read<unknown[]>(join(pub, 'products.json'))).toEqual([]);
    expect(read<{ meta: unknown; vectors: object }>(join(pub, 'vectors.json'))).toEqual({ meta: null, vectors: {} });
    expect(readdirSync(pub).sort()).toEqual(['chunks.json', 'manifest.json', 'products.json', 'vectors.json']);
  });
});
