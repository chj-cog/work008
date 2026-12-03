import { describe, expect, it } from 'vitest';
import { copyText } from '../src/chat';
import type { ChatState } from '../src/chat/controller';
import { createAppStorage, createMemoryDb } from '../src/storage';
import { apiError, COMPLIANT, defaultScript, FAKE_API_KEY, makeEnv, RESTRICTED_GENERATED, TC100, TC200, TC300, type Script } from './fixtures/chat-env';

const Q_R4 = 'ZZ-9Q4 오류가 떠요 어떻게 하나요?';
const Q_PLAIN = '필터는 얼마나 자주 청소하나요?';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const lastAssistant = (s: ChatState) => [...s.messages].reverse().find((m) => m.role === 'assistant');
const dump = (db: ReturnType<typeof createMemoryDb>) => JSON.stringify(['products', 'conversations', 'messages', 'feedback'].map((n) => [...db.raw(n as never).values()]));

describe('전송·스트리밍·최종 답변 교체', () => {
  it('즉시 스트리밍 정책에서는 생성 중 텍스트를 보이고, 완료 후 finalAnswer로 교체하며 유효 출처만 남긴다', async () => {
    const env = await makeEnv();
    await env.controller.selectProduct(TC100);
    const seen: string[] = [];
    env.controller.subscribe(() => {
      const p = env.controller.getState().pending;
      if (p?.streamText) seen.push(p.streamText);
    });
    expect(await env.controller.send(Q_PLAIN)).toBe('started');
    const s = env.controller.getState();
    expect(s.pending).toBeNull();
    expect(seen.length).toBeGreaterThan(0);
    // 스트리밍 중에는 출처 마커가 보이지 않는다(검증 전)
    expect(seen.every((t) => !t.includes('[근거:'))).toBe(true);
    const a = lastAssistant(s);
    expect(a?.status).toBe('complete');
    expect(a?.answerKind).toBe('generated');
    expect(a?.content).toContain('답변 본문입니다.');
    expect(a?.sources?.length).toBeGreaterThan(0);
    expect(a?.citedChunkIds).toEqual(a?.sources?.map((x) => x.chunkId));
    expect(a?.promptVersion).toBe('answer.v3');
    expect(a?.citationSpec).toBe('explicit');
  });

  it('존재하지 않는 출처 ID는 출처로 남지 않고 사용자용 경고가 붙는다', async () => {
    const env = await makeEnv();
    await env.controller.selectProduct(TC100);
    await env.controller.send(`${Q_PLAIN} [잘못된출처]`);
    const a = lastAssistant(env.controller.getState());
    expect(a?.sources?.every((s) => s.chunkId !== 'nonexistent-id')).toBe(true);
    expect(a?.content).not.toContain('nonexistent-id');
    expect(a?.warnings?.some((w) => w.code === 'CITATION_INVALID')).toBe(true);
    expect(JSON.stringify(a?.warnings)).not.toContain('nonexistent-id');
  });

  it('중복 전송을 막는다(진행 중 send는 busy)', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const script: Script = async (ctx) => {
      await gate;
      return defaultScript(ctx);
    };
    const env = await makeEnv({ script });
    await env.controller.selectProduct(TC100);
    const first = env.controller.send(Q_PLAIN);
    await sleep(20);
    expect(await env.controller.send('또 질문')).toBe('busy');
    release();
    await first;
    expect(env.calls).toHaveLength(1);
  });

  it('빈 질문·제품 미선택은 보내지 않는다', async () => {
    const env = await makeEnv();
    expect(await env.controller.send('x')).toBe('no_product');
    await env.controller.selectProduct(TC100);
    expect(await env.controller.send('   ')).toBe('empty');
    expect(env.calls).toHaveLength(0);
  });
});

describe('안전 답변 계약 (보류 정책·제한 답변)', () => {
  it('보류 정책: 생성 중에는 어떤 글자도 노출하지 않고 검증된 finalAnswer만 표시한다', async () => {
    const env = await makeEnv();
    await env.controller.selectProduct(TC200);
    const pendingTexts: string[] = [];
    const policies: (string | null)[] = [];
    env.controller.subscribe(() => {
      const p = env.controller.getState().pending;
      if (p) {
        pendingTexts.push(p.streamText);
        policies.push(p.policy);
      }
    });
    await env.controller.send(Q_R4);
    expect(policies).toContain('hold_until_verified');
    expect(pendingTexts.every((t) => t === '')).toBe(true);
    const a = lastAssistant(env.controller.getState());
    expect(a?.answerKind).toBe('generated');
    expect(a?.content).toContain(COMPLIANT);
  });

  it('조건 누락 답변은 제한 답변으로 바뀌고 생성 원문이 화면·저장·복사에 나타나지 않는다', async () => {
    const env = await makeEnv();
    await env.controller.selectProduct(TC200);
    const everyPendingText: string[] = [];
    env.controller.subscribe(() => everyPendingText.push(env.controller.getState().pending?.streamText ?? ''));
    await env.controller.send(`${Q_R4} [위반]`);
    const s = env.controller.getState();
    const a = lastAssistant(s);
    expect(a?.answerKind).toBe('restricted');
    expect(a?.content).not.toContain(RESTRICTED_GENERATED);
    expect(a?.content).toContain('30분간 전원을 끄고 식힌 뒤 다시 사용하십시오.'); // 원문 근거 문장
    expect(a?.content).toContain('공식 설명서');
    expect(a?.responseType).toBeUndefined();
    expect(a?.citedChunkIds).toEqual([]);
    expect(a?.sources?.[0]?.sentence).toBe('30분간 전원을 끄고 식힌 뒤 다시 사용하십시오.');
    expect(everyPendingText.join('|')).not.toContain(RESTRICTED_GENERATED);
    expect(copyText(a as never)).not.toContain(RESTRICTED_GENERATED);
    expect(dump(env.db)).not.toContain(RESTRICTED_GENERATED);
    expect(JSON.stringify(s)).not.toContain(RESTRICTED_GENERATED);
    // 새로고침 복구: 같은 저장소로 새 컨트롤러를 만들어도 원문은 없다
    const env2 = await makeEnv({ storage: env.storage });
    await env2.controller.selectProduct(TC200);
    expect(JSON.stringify(env2.controller.getState())).not.toContain(RESTRICTED_GENERATED);
    expect(lastAssistant(env2.controller.getState())?.answerKind).toBe('restricted');
    // 대화 목록 미리보기(제목)에도 생성 원문이 없다
    expect(JSON.stringify(env2.controller.getState().conversations)).not.toContain(RESTRICTED_GENERATED);
  });

  it('보류 정책에서 중지하면 생성 중이던 글이 표시·저장되지 않는다', async () => {
    const script: Script = async ({ signal, onText }) => {
      onText(`[응답유형: answered]\n${RESTRICTED_GENERATED}`);
      await new Promise<void>((r) => signal?.addEventListener('abort', () => r(), { once: true }));
      return { text: `[응답유형: answered]\n${RESTRICTED_GENERATED}`, completed: false, doneSeen: false, cancelledByClient: true, error: apiError('aborted', '중지') };
    };
    const env = await makeEnv({ script });
    await env.controller.selectProduct(TC200);
    const p = env.controller.send(Q_R4);
    await sleep(30);
    expect(env.controller.getState().pending?.streamText).toBe('');
    env.controller.cancel();
    await p;
    const s = env.controller.getState();
    expect(s.pending).toBeNull();
    expect(lastAssistant(s)?.status).toBe('cancelled');
    expect(JSON.stringify(s)).not.toContain(RESTRICTED_GENERATED);
    expect(dump(env.db)).not.toContain(RESTRICTED_GENERATED);
  });

  it('API 오류·스트림 중단 화면 상태는 서로 다른 answerState로 구분된다', async () => {
    const fail: Script = async () => ({ text: '', completed: false, doneSeen: false, error: apiError('network', '연결 실패') });
    const env = await makeEnv({ script: fail });
    await env.controller.selectProduct(TC100);
    await env.controller.send(Q_PLAIN);
    expect(lastAssistant(env.controller.getState())?.answerState).toBe('api_error');
    expect(lastAssistant(env.controller.getState())?.status).toBe('error');
    env.setScript(async ({ onText }) => {
      onText('[응답유형: answered]\n일부만');
      return { text: '[응답유형: answered]\n일부만 [근거:r100-filter]', completed: false, doneSeen: false, error: apiError('stream_interrupted', '끊김') };
    });
    await env.controller.send('다시');
    const a = lastAssistant(env.controller.getState());
    expect(a?.answerState).toBe('interrupted');
    expect(a?.content).not.toContain('[근거:'); // 검증되지 않은 부분 답변의 출처 표시는 제거
    expect(a?.sources).toEqual([]);
  });
});

describe('취소·전환·격리', () => {
  it('제품을 바꾸면 진행 중 요청이 취소되고 늦은 결과가 새 화면에 섞이지 않는다', async () => {
    const script: Script = async ({ signal, onText }) => {
      onText('[응답유형: answered]\n느린 답변');
      await new Promise<void>((r) => signal?.addEventListener('abort', () => r(), { once: true }));
      return { text: '[응답유형: answered]\n느린 답변', completed: false, doneSeen: false, cancelledByClient: true, error: apiError('aborted', '중지') };
    };
    const env = await makeEnv({ script });
    await env.controller.selectProduct(TC100);
    const p = env.controller.send(Q_PLAIN);
    await sleep(30);
    await env.controller.selectProduct(TC200);
    await p;
    const s = env.controller.getState();
    expect(s.productId).toBe(TC200);
    expect(s.messages).toEqual([]);
    expect(s.pending).toBeNull();
    // 원래 대화에는 취소된 기록이 남는다(다른 제품 대화에 섞이지 않음)
    const convs = await env.storage.conversations.listConversations(TC100);
    expect(convs).toHaveLength(1);
    const msgs = await env.storage.conversations.listMessages(convs[0]?.id as string);
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(msgs[1]?.status).toBe('cancelled');
    expect(await env.storage.conversations.listConversations(TC200)).toEqual([]);
  });

  it('새 대화·대화 전환 시 이전 대화의 메시지·근거가 섞이지 않고, 기록은 현재 대화만 모델에 전달한다', async () => {
    const env = await makeEnv();
    await env.controller.selectProduct(TC100);
    await env.controller.send(Q_PLAIN);
    const firstConv = env.controller.getState().conversationId;
    env.controller.newConversation();
    expect(env.controller.getState().messages).toEqual([]);
    await env.controller.send('필터 분리 세척 방법을 알려 주세요');
    expect(env.calls[1]?.prompt).not.toContain(Q_PLAIN);
    expect(env.controller.getState().conversationId).not.toBe(firstConv);
    await env.controller.openConversation(firstConv as string);
    expect(env.controller.getState().messages.some((m) => m.content === '필터 분리 세척 방법을 알려 주세요')).toBe(false);
    // 같은 대화에서 이어 묻기: 이전 질문이 기록으로 전달된다
    await env.controller.send('필터를 씻은 뒤 말리는 방법은?');
    expect(env.calls[2]?.prompt).toContain(Q_PLAIN);
  });

  it('제품별 대화는 분리되며 제품 삭제 시 대화·피드백도 함께 삭제된다', async () => {
    const env = await makeEnv();
    await env.storage.products.add(TC100);
    await env.storage.products.add(TC200);
    await env.controller.selectProduct(TC100);
    await env.controller.send(Q_PLAIN);
    const a = lastAssistant(env.controller.getState());
    await env.controller.saveFeedback(a?.id as string, 'up');
    await env.controller.selectProduct(TC200);
    expect(env.controller.getState().conversations).toEqual([]);
    await env.storage.products.remove(TC100);
    expect((await env.storage.products.list()).map((p) => p.productId)).toEqual([TC200]);
    expect(await env.storage.conversations.listAllConversations()).toEqual([]);
    expect(await env.storage.feedback.list()).toEqual([]);
  });

  it('대화 삭제: 메시지·피드백까지 지우고 현재 화면을 비운다', async () => {
    const env = await makeEnv();
    await env.controller.selectProduct(TC100);
    await env.controller.send(Q_PLAIN);
    const id = env.controller.getState().conversationId as string;
    await env.controller.deleteConversation(id);
    expect(env.controller.getState().messages).toEqual([]);
    expect(await env.storage.conversations.listMessages(id)).toEqual([]);
  });

  it('dispose(화면 이탈) 후 늦은 콜백이 상태를 바꾸지 않는다', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const env = await makeEnv({ script: async (c) => { await gate; return defaultScript(c); } });
    await env.controller.selectProduct(TC100);
    const p = env.controller.send(Q_PLAIN);
    await sleep(20);
    env.controller.dispose();
    release();
    await p;
    expect(env.controller.getState().pending).toBeNull();
    expect(env.controller.getState().messages.filter((m) => m.role === 'assistant')).toEqual([]);
  });
});

describe('피드백·저장·복구', () => {
  it('피드백을 저장·수정할 수 있고 새로고침 후 복구된다', async () => {
    const env = await makeEnv();
    await env.controller.selectProduct(TC100);
    await env.controller.send(Q_PLAIN);
    const a = lastAssistant(env.controller.getState());
    await env.controller.saveFeedback(a?.id as string, 'down', { reason: 'inaccurate', comment: '  틀림  ' });
    await env.controller.saveFeedback(a?.id as string, 'up', { comment: '수정' });
    const all = await env.storage.feedback.list();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ messageId: a?.id, rating: 'up', comment: '수정' });
    const env2 = await makeEnv({ storage: env.storage });
    await env2.controller.selectProduct(TC100);
    expect(env2.controller.getState().feedback[a?.id as string]?.rating).toBe('up');
    expect(env2.controller.getState().messages.length).toBe(2);
  });

  it('취소·오류 답변에는 피드백을 저장하지 않는다', async () => {
    const env = await makeEnv({ script: async () => ({ text: '', completed: false, doneSeen: false, error: apiError('network', 'x') }) });
    await env.controller.selectProduct(TC100);
    await env.controller.send(Q_PLAIN);
    await env.controller.saveFeedback(lastAssistant(env.controller.getState())?.id as string, 'up');
    expect(await env.storage.feedback.list()).toEqual([]);
  });

  it('API 키는 저장소·상태·메시지 어디에도 없다', async () => {
    const env = await makeEnv();
    await env.controller.selectProduct(TC100);
    await env.controller.send(Q_PLAIN);
    expect(dump(env.db)).not.toContain(FAKE_API_KEY);
    expect(JSON.stringify(env.controller.getState())).not.toContain(FAKE_API_KEY);
  });

  it('저장 공간 부족이면 안내를 보여 주되 대화는 계속된다', async () => {
    const storage = createAppStorage(createMemoryDb({ failPut: 'quota' }));
    const env = await makeEnv({ storage });
    await env.controller.selectProduct(TC100);
    await env.controller.send(Q_PLAIN);
    const s = env.controller.getState();
    expect(s.storageNotice).toContain('저장 공간');
    expect(lastAssistant(s)?.status).toBe('complete');
  });

  it('삭제 실패 시 안내를 보여 준다', async () => {
    const db = createMemoryDb();
    const env = await makeEnv({ db });
    await env.controller.selectProduct(TC100);
    await env.controller.send(Q_PLAIN);
    const id = env.controller.getState().conversationId as string;
    const bad = await makeEnv({ storage: createAppStorage(Object.assign(Object.create(db), { delete: async () => { throw Object.assign(new Error('x'), { code: 'delete_failed' }); } })) });
    await bad.controller.deleteConversation(id);
    expect(bad.controller.getState().storageNotice).toContain('삭제하지 못했습니다');
  });

  it('지원 예정 제품은 질문해도 LLM이 호출되지 않는다(unsupported_product)', async () => {
    const env = await makeEnv();
    await env.controller.selectProduct(TC300);
    await env.controller.send(Q_PLAIN);
    expect(env.calls).toHaveLength(0);
    expect(lastAssistant(env.controller.getState())?.answerState).toBe('unsupported_product');
  });
});
