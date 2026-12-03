import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { copyText, friendlyWarnings, splitCitations, streamingDisplay, visibleAnswer } from '../src/chat';
import { answerBanner, progressLabel, SCREEN_BANNERS } from '../src/chat/stateMessages';
import { loadAppRuntime } from '../src/config/appRuntime';
import type { EmbedderLike } from '../src/embedding/browser';
import { candidateModels, resolveRegistered } from '../src/products/registry';
import { createAppStorage, createMemoryDb, toStoredMessage } from '../src/storage';
import type { ChatMessage } from '../src/types';
import { ChatApp } from '../src/ui/chat/ChatApp';
import { MessageView } from '../src/ui/chat/MessageView';
import { SettingsPage } from '../src/ui/SettingsPage';
import { RAG_PRODUCTS } from './fixtures/chat-env';
import { buildFixture } from './fixtures/fake-dataset';

const noop = () => undefined;
const embedder: EmbedderLike = {
  init: async () => undefined,
  retry: async () => undefined,
  embedQuery: async () => [],
  getState: () => ({ status: 'idle', progress: { loadedBytes: 0, totalBytes: 0, currentFile: null, usedCache: false }, error: null, errorCode: null, cacheAvailable: null, embedding: 0, lastEmbedError: null }) as never,
  subscribe: () => noop,
  dispose: async () => undefined,
};
const baseProps = () => ({
  loadState: 'empty' as const,
  products: [],
  errorCount: 0,
  chunkTextOf: () => null,
  storage: createAppStorage(createMemoryDb()),
  createAsk: () => () => Promise.reject(new Error('x')),
  runtime: { promptVersion: 'answer.v3', evidencePolicy: 'whole_chunk', citationSpec: 'explicit' },
  initialSettings: { baseUrl: '', model: '', apiKey: '' },
  saveSettings: () => true,
  embedder,
  maxQuestionChars: 500,
});

describe('safeDisplay', () => {
  it('splitCitations: 유효 출처만 칩이 되고 나머지 대괄호는 일반 글자다', () => {
    const segs = splitCitations('가 [근거:a] 나 [근거:zzz] 다 [x] [b]', ['a', 'b']);
    expect(segs.filter((s) => s.type === 'cite')).toEqual([
      { type: 'cite', chunkId: 'a', index: 1 },
      { type: 'cite', chunkId: 'b', index: 2 },
    ]);
    expect(segs.filter((s) => s.type === 'text').map((s) => (s as { text: string }).text).join('')).toContain('[근거:zzz]');
  });

  it('streamingDisplay: 보류·미정 정책은 빈 문자열, 즉시 정책은 마커를 지우고 미완성 마커 조각을 숨긴다', () => {
    expect(streamingDisplay('hold_until_verified', '위험한 글')).toBe('');
    expect(streamingDisplay(null, '위험한 글')).toBe('');
    expect(streamingDisplay('immediate', '본문 [근거:abc] 이어서')).toBe('본문  이어서');
    expect(streamingDisplay('immediate', '본문 [근')).toBe('본문 ');
    expect(streamingDisplay('immediate', '본문 [근거:r200-')).toBe('본문 ');
  });

  it('friendlyWarnings: 코드를 사용자 문장으로 바꾸고 중복·알 수 없는 코드는 제외한다', () => {
    const w = friendlyWarnings([{ code: 'CITATION_INVALID' }, { code: 'CITATION_INVALID' }, { code: 'CITATION_LEGACY_FORMAT' }, { code: 'CITATION_MISSING' }, { code: 'WEAK_EVIDENCE' }, { code: 'NOPE' }] as never);
    expect(w.map((x) => x.code)).toEqual(['CITATION_INVALID', 'CITATION_LEGACY_FORMAT', 'CITATION_MISSING', 'WEAK_EVIDENCE']);
    expect(w.every((x) => !/CITATION|\[/.test(x.message))).toBe(true);
  });

  it('visibleAnswer는 answerText·rawAnswerText를 읽지 않는다', () => {
    const r = {
      state: 'completed', userMessage: null, warnings: [], citationSources: [],
      answerText: 'LEAK-ANSWER', rawAnswerText: 'LEAK-RAW',
      finalAnswer: { kind: 'restricted', text: '제한 안내', reason: 'required_condition_failed', excerpts: [{ chunkId: 'c', conditionId: 'x', sentence: '원문 문장', docTitle: 't', section: 's', sourceUrl: 'https://e.invalid' }], failedConditions: [] },
    };
    const v = visibleAnswer(r as never);
    expect(JSON.stringify(v)).not.toContain('LEAK');
    expect(v.kind).toBe('restricted');
    expect(v.sources[0]).toMatchObject({ chunkId: 'c', sentence: '원문 문장' });
  });

  it('copyText는 출처 마커를 번호로 바꾼 최종 본문만 복사한다', () => {
    expect(copyText({ content: '답 [근거:a] 끝', sources: [{ chunkId: 'a', docTitle: 't', section: 's', productName: null, sourceUrl: '' }] })).toBe('답 [1] 끝');
  });
});

describe('상태 안내 문구', () => {
  it('상황별로 서로 다른 안내를 제공한다', () => {
    const ids = new Set(['api_error', 'retrieval_error', 'no_results', 'context_overflow', 'cancelled', 'interrupted', 'unsupported_product', 'question_too_long'].map((s) => answerBanner({ answerState: s } as never)?.id));
    expect(ids.size).toBe(8);
    expect(answerBanner({ answerState: 'completed', answerKind: 'restricted' })?.id).toBe('condition_failed');
    expect(answerBanner({ answerState: 'completed', answerKind: 'generated', warnings: [{ code: 'WEAK_EVIDENCE', message: '' }] })?.id).toBe('weak_evidence');
    expect(answerBanner({ answerState: 'completed', answerKind: 'generated', warnings: [] })).toBeNull();
    const screen = Object.values(SCREEN_BANNERS).map((b) => b.id);
    expect(new Set(screen).size).toBe(screen.length);
  });

  it('진행 단계 문구: 모델 내려받기·보류 안내를 구분한다', () => {
    expect(progressLabel('retrieving', { status: 'downloading', loadedBytes: 50, totalBytes: 100 }, null)).toContain('내려받는 중');
    expect(progressLabel('retrieving', { status: 'ready' }, null)).toContain('찾는 중');
    expect(progressLabel('generating', null, 'hold_until_verified')).toContain('검증 후');
    expect(progressLabel('verifying', null, null)).toContain('검증');
  });
});

describe('제품 등록 규칙', () => {
  it('후보: on_hold는 나오지 않고 등록한 제품은 제외되며, 모델은 자동 선택되지 않는다', async () => {
    const { products } = await buildFixture();
    const all = candidateModels(products, { manufacturer: '', category: '', text: '' }, []);
    expect(all.some((p) => p.supportStatus === 'on_hold')).toBe(false);
    expect(all.map((p) => p.modelName)).toEqual(expect.arrayContaining(['TC-100', 'TC-200']));
    const afterReg = candidateModels(products, { manufacturer: '', category: '', text: '' }, [{ productId: all[0]?.id as string, registeredAt: 'x' }]);
    expect(afterReg).toHaveLength(all.length - 1);
    expect(candidateModels(products, { manufacturer: 'testco', category: 'widget', text: 'tc 200' }, []).map((p) => p.modelName)).toEqual(['TC-200']);
    expect(candidateModels(products, { manufacturer: 'other', category: '', text: '' }, [])).toEqual([]);
  });

  it('등록 항목의 질문 가능 여부: supported만 true, 데이터에 없으면 false', () => {
    const e = resolveRegistered([{ productId: 'testco-tc-100', registeredAt: '' }, { productId: 'testco-tc-300', registeredAt: '' }, { productId: 'gone', registeredAt: '' }], RAG_PRODUCTS);
    expect(e.map((x) => x.askable)).toEqual([true, false, false]);
    expect(e[2]?.product).toBeNull();
  });
});

describe('저장소', () => {
  it('메시지 저장 형식은 화이트리스트: 생성 원문·알 수 없는 필드는 저장되지 않는다', async () => {
    const db = createMemoryDb();
    const s = createAppStorage(db);
    const m = { id: 'm1', conversationId: 'c', productId: 'p', role: 'assistant', content: '최종', createdAt: 't', status: 'complete', rawAnswerText: 'LEAK-RAW', answerText: 'LEAK-ANS', apiKey: 'LEAK-KEY', sources: [{ chunkId: 'a', docTitle: 'd', section: 's', sourceUrl: 'u', productName: null, extra: 'LEAK-X' }] };
    await s.conversations.saveMessage(m as never);
    expect(JSON.stringify([...db.raw('messages').values()])).not.toContain('LEAK');
    expect(toStoredMessage({ ...m, content: 3 })).toBeNull();
  });

  it('손상된 레코드는 건너뛰고 개수를 알린다', async () => {
    const db = createMemoryDb();
    const s = createAppStorage(db);
    await s.conversations.saveConversation({ id: 'c', productId: 'p', createdAt: 'a', updatedAt: 'a' });
    await s.conversations.saveMessage({ id: 'm', conversationId: 'c', productId: 'p', role: 'user', content: 'q', createdAt: 'a' });
    await db.put('messages', 'bad', { id: 1 });
    await db.put('messages', 'bad2', 'zzz');
    expect((await s.conversations.listMessages('c')).map((m) => m.id)).toEqual(['m']);
    expect(s.conversations.lastReport().skipped).toBe(2);
  });

  it('전체 삭제는 등록 제품·대화·피드백을 모두 지운다', async () => {
    const s = createAppStorage(createMemoryDb());
    await s.products.add('p');
    await s.conversations.saveConversation({ id: 'c', productId: 'p', createdAt: 'a', updatedAt: 'a' });
    await s.feedback.save({ id: 'f', messageId: 'm', rating: 'up', createdAt: 'a' });
    await s.resetAll();
    expect(await s.products.list()).toEqual([]);
    expect(await s.conversations.listAllConversations()).toEqual([]);
    expect(await s.feedback.list()).toEqual([]);
  });
});

describe('앱 기본 설정(A-9)', () => {
  it('앱 기본값은 answer.v3·whole_chunk·block·enforce이고 실험 기준선 prompt.config.json은 바뀌지 않았다', () => {
    expect(loadAppRuntime()).toEqual({ promptVersion: 'answer.v3', evidencePolicy: 'whole_chunk', safetyOmission: 'block', conditionPolicy: 'enforce' });
    const baseline = JSON.parse(readFileSync('src/config/prompt.config.json', 'utf-8')) as { promptVersion: string; evidencePolicy: string };
    expect(baseline.promptVersion).toBe('answer.v1');
    expect(baseline.evidencePolicy).toBe('legacy');
    expect(() => loadAppRuntime({ promptVersion: 'nope', evidencePolicy: 'whole_chunk', safetyOmission: 'block', conditionPolicy: 'enforce' })).toThrow();
  });
});

describe('화면 렌더링', () => {
  it('운영 기본(제품 데이터 없음): "데이터 준비 중" 화면, 질문 입력은 없다', () => {
    const html = renderToStaticMarkup(<ChatApp {...baseProps()} />);
    expect(html).toContain('데이터 준비 중');
    expect(html).not.toContain('id="question"');
    expect(html).not.toContain('[TEST]');
  });

  it('제품이 있으면 사이드바·채팅·메뉴 버튼(모바일 접기)이 있고 제품 미선택 안내가 나온다', () => {
    const html = renderToStaticMarkup(<ChatApp {...baseProps()} loadState="ready" products={RAG_PRODUCTS} />);
    expect(html).toContain('aria-controls="sidebar"');
    expect(html).toContain('제품을 선택해 주세요');
    expect(html).toContain('제품 등록');
    expect(html).toContain('disabled=""'); // 보내기 비활성
    expect(html).not.toContain('TC-400'); // 데이터에 없음
  });

  it('모바일 레이아웃 규칙: 좁은 화면에서 사이드바 접기·근거 전체 화면 모달', () => {
    const css = readFileSync('src/styles.css', 'utf-8');
    expect(css).toMatch(/@media \(max-width: 860px\)/);
    expect(css).toMatch(/\.sidebar \{ display: none/);
    expect(css).toMatch(/\.evidence \{ position: fixed; inset: 0/);
    expect(css).toMatch(/--accent:/);
    expect(css).not.toMatch(/@keyframes/); // 불필요한 애니메이션 없음
  });

  it('답변 렌더링: 유효 출처는 버튼, 그 밖은 글자이며 API 오류 배너가 나온다', () => {
    const msg: ChatMessage = { id: 'a', conversationId: 'c', productId: 'p', role: 'assistant', content: '본문 [근거:ok] 와 [근거:bad]', createdAt: 't', status: 'complete', answerKind: 'generated', sources: [{ chunkId: 'ok', docTitle: '문서', section: '섹션', productName: '제품', sourceUrl: 'https://example.invalid/x' }], warnings: [{ code: 'CITATION_INVALID', message: '확인되지 않는 출처 표시를 제거했습니다.' }] };
    const html = renderToStaticMarkup(<MessageView message={msg} feedback={undefined} onOpenSource={noop} onFeedback={noop} onBannerAction={noop} />);
    expect(html).toContain('aria-label="출처 1 보기"');
    expect(html).toContain('[근거:bad]');
    expect(html).toContain('공식 자료 열기');
    expect(html).toContain('확인되지 않는 출처 표시를 제거');
    expect(html).toContain('실제로 있음을 뜻하며'); // 의미 검증이 아님을 안내
    const err = renderToStaticMarkup(<MessageView message={{ ...msg, status: 'error', answerState: 'api_error', content: '실패', sources: [], warnings: [] }} feedback={undefined} onOpenSource={noop} onFeedback={noop} onBannerAction={noop} />);
    expect(err).toContain('data-banner="server_error"');
    expect(err).not.toContain('답변 평가'); // 오류 답변은 평가 대상 아님
  });

  it('위험한 링크(javascript:)는 열기 링크로 렌더링하지 않는다', () => {
    const msg: ChatMessage = { id: 'a', conversationId: 'c', productId: 'p', role: 'assistant', content: '[근거:ok]', createdAt: 't', status: 'complete', answerKind: 'generated', sources: [{ chunkId: 'ok', docTitle: '문서', section: '섹션', productName: null, sourceUrl: 'javascript:alert(1)' }] };
    expect(renderToStaticMarkup(<MessageView message={msg} feedback={undefined} onOpenSource={noop} onFeedback={noop} onBannerAction={noop} />)).not.toContain('javascript:');
  });

  it('설정 화면: 외부 전송 고지·키 메모리 보관·연습용 서버 안내·연결 확인·데이터 삭제를 표시한다', () => {
    const html = renderToStaticMarkup(<SettingsPage initial={{ baseUrl: '', model: 'm', apiKey: '' }} onSave={() => true} onBack={noop} onCheckConnection={async () => ({}) as never} onResetData={async () => undefined} embedder={{ status: 'idle', cacheAvailable: null }} />);
    expect(html).toContain('외부 서버로 전송되는 정보');
    expect(html).toContain('질문 내용, 답변에 필요한 매뉴얼 근거 발췌, 이전 대화 내용');
    expect(html).toContain('메모리에만 보관');
    expect(html).toContain('공개 서비스용이 아닙니다');
    expect(html).toContain('연결 확인');
    expect(html).toContain('내 데이터 모두 삭제');
    expect(html).toContain('type="password"');
  });
});
