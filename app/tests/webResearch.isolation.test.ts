/**
 * 웹 자료(개발용·미검증) 격리 테스트 — 가상 입력을 변환한 결과로 검색·근거 선택·답변 흐름·소스 트리 격리를 확인한다.
 * LLM은 mock이며 실제 호출은 없다. 모의 답변은 근거 인용 형식만 흉내 낸다(품질 검증 아님).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { ApiError, type ChatClient, type StreamResult } from '../src/api';
import { createDefaultApiSettings } from '../src/api/settings';
import { createAskFactory } from '../src/chat/ragFactory';
import { loadConfig } from '../src/config';
import { loadAppRuntime } from '../src/config/appRuntime';
import { loadEmbeddingConfig } from '../src/embedding';
import { RetrievalService, isUsableChunk, type Eligibility } from '../src/retrieval';
import type { Chunk, Product, VectorStore } from '../src/types';
import { convertWebResearch } from '../scripts/lib/webResearchConvert';
import { buildFakeStore, fakeEmbedder } from './fixtures/fake-embedder';
import { miniDataset } from './fixtures/web-research-mini';

const swap = (s: string, from: string, to: string) => s.split(from).join(to).split(from.toLowerCase()).join(to.toLowerCase());

function build() {
  const a = convertWebResearch(miniDataset(), []);
  const second = JSON.parse(swap(JSON.stringify(miniDataset()), 'TST100', 'TST200')) as ReturnType<typeof miniDataset>;
  // 두 번째 제품의 본문은 다르게 해서 서로 구분되게 한다.
  second.chunks.forEach((c) => (c.text = c.text.replace('가상 위젯', '다른 위젯')));
  const b = convertWebResearch(second, []);
  expect(a.errors).toEqual([]);
  expect(b.errors).toEqual([]);
  return { products: [...a.products, ...b.products] as Product[], chunks: [...a.chunks, ...b.chunks] as Chunk[], provenance: { ...a.provenance, ...b.provenance } };
}

const { products, chunks, provenance } = build();
let vectors: VectorStore;
beforeAll(async () => {
  vectors = await buildFakeStore(chunks);
});

const service = (eligibility?: Eligibility) =>
  new RetrievalService({ dataset: { products, chunks, vectors }, embedder: fakeEmbedder(), retrieval: { ...loadConfig().retrieval, similarityThreshold: 0 }, embedding: loadEmbeddingConfig(), eligibility });

describe('검색 자격(eligibility) — 기본은 공개 규칙 그대로', () => {
  it('isUsableChunk 기본값(public)은 reuse가 summary_ok가 아니면 모두 사용 불가', () => {
    expect(chunks.every((c) => !isUsableChunk(c))).toBe(true);
    expect(chunks.every((c) => !isUsableChunk(c, 'public'))).toBe(true);
  });

  it('옵션을 주지 않으면 변환된 모든 청크가 검색에서 제외되어 후보가 없다', async () => {
    const r = await service().search('lg-tst100', '가상 위젯 설명');
    expect(r.status).toBe('no_results');
    expect(r.reason).toBe('no_candidates');
    expect(r.diagnostics.excludedNotUsable).toBe(4);
  });

  it('dev_unverified: 모델 근거(model_listed·support_page_linked)만 검색되고 제품군 일반(unconfirmed)은 제외된다', async () => {
    const r = await service('dev_unverified').search('lg-tst100', '가상 위젯 TST100 설명 XE');
    const ids = r.results.map((x) => x.chunkId);
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) {
      const c = chunks.find((x) => x.id === id) as Chunk;
      expect(c.applicability).not.toBe('unconfirmed');
      expect(provenance[id]?.group).toBe('model');
    }
    expect(ids).not.toContain('dev-web-tst100-04');
  });

  it('dev_unverified_with_general: 제품군 일반 청크가 포함되며 적용 미확인으로 남아 있다', async () => {
    const r = await service('dev_unverified_with_general').search('lg-tst100', 'XE 오류');
    expect(r.results.map((x) => x.chunkId)).toContain('dev-web-tst100-04');
    expect(chunks.find((c) => c.id === 'dev-web-tst100-04')?.applicability).toBe('unconfirmed');
  });

  it('어떤 검색 자격에서도 다른 제품의 청크가 섞이지 않는다', async () => {
    for (const e of ['dev_unverified', 'dev_unverified_with_general'] as Eligibility[]) {
      for (const pid of ['lg-tst100', 'lg-tst200']) {
        const r = await service(e).search(pid, '위젯 설명 XE 오류');
        for (const x of r.results) expect(chunks.find((c) => c.id === x.chunkId)?.productIds).toEqual([pid]);
      }
    }
  });
});

// ── RagService 전체 경로(모의 LLM) ──
const metrics = { totalMs: 1, firstTokenMs: 1, status: 200, model: 'mock', finishReason: 'stop', usage: null };
function mockClient(pick: (prompt: string) => string): Pick<ChatClient, 'streamChatResult'> {
  return {
    async streamChatResult(messages, _o, onText): Promise<StreamResult> {
      const text = pick(messages.map((m) => m.content).join('\n'));
      onText?.(text);
      return { text, reasoning: '', completed: true, doneSeen: true, metrics, error: null, cancelledByClient: false } as StreamResult & { error: ApiError | null };
    },
  };
}
const ask = (eligibility: Eligibility | undefined, pick: (p: string) => string, question: string) => {
  const factory = createAskFactory({ dataset: { products, chunks, vectors }, embedder: fakeEmbedder(), config: loadConfig(), runtime: loadAppRuntime(), clientFactory: () => mockClient(pick), eligibility });
  return factory(createDefaultApiSettings({ defaultBaseUrl: 'https://mock.invalid', defaultModel: 'mock-model' }))({ productId: 'lg-tst100', question }, {});
};

describe('답변 흐름 — 개발용 데이터', () => {
  it('옵션 없음(운영과 동일 규칙): 모델 호출 없이 근거 없음으로 끝난다', async () => {
    let called = false;
    const r = await ask(undefined, () => ((called = true), '[응답유형: answered]\nx'), '가상 위젯 설명');
    expect(r.state).toBe('no_results');
    expect(called).toBe(false);
  });

  it('dev_unverified: 모델 근거를 인용한 답변이 만들어지고 출처는 선택 제품의 청크뿐이다', async () => {
    const r = await ask('dev_unverified', () => '[응답유형: answered]\n가상 설명이다. [근거:dev-web-tst100-02]', '가상 위젯 TST100 설명');
    expect(r.state).toBe('completed');
    expect(r.citations.validIds).toEqual(['dev-web-tst100-02']);
    for (const id of r.usedEvidenceIds) expect(chunks.find((c) => c.id === id)?.productIds).toEqual(['lg-tst100']);
  });

  it('제품군 일반(안전 등급, 필수 조건 없음) 근거를 인용하면 생성 답변 대신 제한 답변이 되고 일반 자료 문장은 노출되지 않는다', async () => {
    const r = await ask('dev_unverified_with_general', () => '[응답유형: answered]\n오류 안내를 따라 하세요. [근거:dev-web-tst100-04]', 'XE 오류가 뜨면 어떻게 해?');
    expect(r.finalAnswer?.kind).toBe('restricted');
    expect(r.finalAnswer?.excerpts ?? []).toEqual([]);
    expect(r.finalAnswer?.text ?? '').not.toContain('오류 안내를 따라 하세요');
  });

  it('프롬프트에서 비공식·미검증 자료와 일반 자료의 표기가 유지된다', async () => {
    let prompt = '';
    await ask('dev_unverified_with_general', (p) => ((prompt = p), '[응답유형: no_evidence]\n확인되지 않습니다.'), 'XE 오류 가상 위젯 TST100');
    expect(prompt).toContain('[개발용·미검증]');
    expect(prompt).toContain('비공식');
    expect(prompt).toContain('적용 미확인');
  });
});

describe('소스 트리 격리', () => {
  const root = resolve(__dirname, '..');
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));

  it('src/에는 개발용 웹 자료 경로·변환기를 가리키는 코드가 없다(운영 번들에 들어갈 수 없다)', () => {
    for (const f of walk(join(root, 'src')).filter((p) => /\.(ts|tsx|json)$/.test(p))) {
      const t = readFileSync(f, 'utf-8');
      expect(t, f).not.toMatch(/drafts\/web-research|webResearchConvert|web-chat-dev/);
    }
  });

  it('운영 앱 진입점(App.tsx)은 검색 자격 옵션을 전달하지 않는다', () => {
    expect(readFileSync(join(root, 'src', 'App.tsx'), 'utf-8')).not.toMatch(/eligibility|dev_unverified/);
  });

  it('비공개 초안 폴더는 .gitignore 대상이다(공개 저장소에 올라가지 않는다)', () => {
    expect(readFileSync(join(root, '..', '.gitignore'), 'utf-8')).toMatch(/^app\/drafts\/$/m);
  });

  it('vite 빌드 입력은 운영 앱과 데모뿐이며 개발 하니스를 포함하지 않는다', () => {
    const cfg = readFileSync(join(root, 'vite.config.ts'), 'utf-8');
    expect(cfg).not.toContain('web-chat-dev');
    expect(cfg).not.toContain('drafts');
  });
});

describe('출처 링크 문구', () => {
  it('비공식 표기가 있는 출처는 공식 자료로 안내하지 않고, 공식 출처의 문구는 그대로다', async () => {
    const { sourceLinkLabel } = await import('../src/ui/chat/MessageView');
    expect(sourceLinkLabel('[개발용·미검증] 비공식·개인 사용 후기 X')).toBe('출처 페이지 열기 (비공식·미검증)');
    expect(sourceLinkLabel('[개발용·미검증] 비공식·가격비교 사이트 X', '제조사 ')).not.toContain('공식 자료');
    expect(sourceLinkLabel('LG 사용설명서')).toBe('공식 자료 열기');
    expect(sourceLinkLabel('LG 사용설명서', '제조사 ')).toBe('제조사 공식 자료 열기');
  });
});
