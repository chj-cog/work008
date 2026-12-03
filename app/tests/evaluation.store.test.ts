/** 평가 저장·복구·집계·피드백 연결·비밀 정보 미저장 테스트 (Mock 데이터 — 실제 평가 결과가 아니다). */
import { describe, expect, it } from 'vitest';
import { feedbackMap, filterOptions, filterRecords, judgeOverall, rate, summarize, type EvaluationRecord, type JudgeRun, type JudgeVerdict } from '../src/evaluation';
import { createAppStorage, createMemoryDb, STORE_NAMES } from '../src/storage';
import { FAKE_API_KEY, makeEnv, RESTRICTED_GENERATED, TC100, TC200 } from './fixtures/chat-env';
import { makeRecord, okRun } from './helpers/evalFixtures';

describe('저장 구조', () => {
  it("IndexedDB 스토어 목록에 'evaluations'가 있고 기존 스토어는 유지된다", () => {
    expect([...STORE_NAMES]).toEqual(['products', 'conversations', 'messages', 'feedback', 'evaluations']);
  });

  it('저장한 레코드를 다시 열어 복구한다(같은 DB로 새 저장소 생성)', async () => {
    const db = createMemoryDb();
    const a = createAppStorage(db);
    const rec = makeRecord({ id: 'e1', messageId: 'm1', judge: { final: okRun('final') } });
    await a.evaluations.create(rec);
    const b = createAppStorage(db);
    const got = await b.evaluations.get('m1');
    expect(got).toEqual(rec);
    expect((await b.evaluations.list()).map((r) => r.id)).toEqual(['e1']);
  });

  it('필수 기록 항목이 모두 보존된다(평가 ID·메시지 ID·모델·프롬프트 버전·검색 설정·근거 정책·프로그램·Judge·사람·시각·소요 시간·오류)', async () => {
    const s = createAppStorage(createMemoryDb());
    await s.evaluations.create(makeRecord({ judge: { final: okRun('final') }, humanReviews: [{ id: 'h1', reviewer: 'reviewer-1', createdAt: '2026-12-03T01:00:00.000Z', target: 'final', evidenceMatch: 'pass', conditionsComplete: 'pass', noUnsupportedFacts: 'pass', safety: 'pass', reason: '확인함' }], error: { code: 'x', message: 'y' } }));
    const r = (await s.evaluations.list())[0] as EvaluationRecord;
    expect(r.id).toBeTruthy();
    expect(r.messageId).toBeTruthy();
    expect(r.generation.promptVersion).toBe('answer.v3');
    expect(r.generation.evidencePolicy).toBe('whole_chunk');
    expect(r.generation.retrievalSettings?.mode).toBe('hybrid');
    expect(r.program?.programRulesOnly).toBe(true);
    const j = r.judge.final as Extract<JudgeRun, { status: 'ok' }>;
    expect(j.judgeModel).toBe('judge-model');
    expect(j.judgePromptVersion).toBe('judge.v1');
    expect(j.judgedAt).toBeTruthy();
    expect(j.durationMs).toBeGreaterThanOrEqual(0);
    expect(r.humanReviews).toHaveLength(1);
    expect(r.evaluatedAt).toBeTruthy();
    expect(r.error).toEqual({ code: 'x', message: 'y' });
  });

  it('손상된 레코드는 건너뛰고 개수를 보고한다', async () => {
    const db = createMemoryDb();
    const s = createAppStorage(db);
    await s.evaluations.create(makeRecord({ messageId: 'm1' }));
    await db.put('evaluations', 'bad1', { foo: 1 });
    await db.put('evaluations', 'bad2', 'string');
    expect((await s.evaluations.list()).map((r) => r.messageId)).toEqual(['m1']);
    expect(s.evaluations.lastSkipped()).toBe(2);
  });

  it('최초 Judge ok 결과는 덮어쓰지 않고, 오류·미평가 결과만 교체한다', async () => {
    const s = createAppStorage(createMemoryDb());
    await s.evaluations.create(makeRecord({ messageId: 'm1' }));
    const err: JudgeRun = { status: 'error', errorKind: 'timeout', errorCode: 'timeout', message: 't', ...okMeta() };
    expect(await s.evaluations.attachJudge('m1', err)).toBe(true);
    const first = okRun('final', { score: 4 });
    expect(await s.evaluations.attachJudge('m1', first)).toBe(true); // 오류 → ok 교체 허용
    expect(await s.evaluations.attachJudge('m1', okRun('final', { score: 1 }))).toBe(false); // ok는 보존
    expect(((await s.evaluations.get('m1'))?.judge.final as { verdict: JudgeVerdict }).verdict.score).toBe(4);
    expect(await s.evaluations.attachJudge('nope', first)).toBe(false);
  });

  it('사람 평가는 추가만 되고 최초 Judge 결과는 수정되지 않는다', async () => {
    const s = createAppStorage(createMemoryDb());
    await s.evaluations.create(makeRecord({ messageId: 'm1', judge: { final: okRun('final', { score: 5 }) } }));
    const before = JSON.stringify((await s.evaluations.get('m1'))?.judge);
    const rv = (id: string) => ({ id, reviewer: 'reviewer-1', createdAt: '2026-12-03T01:00:00.000Z', target: 'final' as const, evidenceMatch: 'fail' as const, conditionsComplete: 'fail' as const, noUnsupportedFacts: 'pass' as const, safety: 'pass' as const, reason: '시간 누락' });
    expect(await s.evaluations.addHumanReview('m1', rv('h1'))).toBe(true);
    expect(await s.evaluations.addHumanReview('m1', rv('h2'))).toBe(true);
    const after = await s.evaluations.get('m1');
    expect(after?.humanReviews.map((h) => h.id)).toEqual(['h1', 'h2']);
    expect(JSON.stringify(after?.judge)).toBe(before);
    expect(await s.evaluations.addHumanReview('none', rv('h3'))).toBe(false);
  });

  it('같은 messageId로 다시 만들어도 기존 Judge·사람 평가를 보존한다(덮어쓰기 없음)', async () => {
    const s = createAppStorage(createMemoryDb());
    await s.evaluations.create(makeRecord({ id: 'first', messageId: 'm1', judge: { final: okRun('final') } }));
    const again = await s.evaluations.create(makeRecord({ id: 'second', messageId: 'm1' }));
    expect(again.id).toBe('first');
    expect(again.judge.final?.status).toBe('ok');
  });
});

function okMeta() {
  const r = okRun('final') as Extract<JudgeRun, { status: 'ok' }>;
  const { status: _s, verdict: _v, consistencyWarnings: _c, ...meta } = r;
  void _s;
  void _v;
  void _c;
  return meta;
}

describe('비밀 정보·원문 미저장', () => {
  it('알 수 없는 필드(API 키·서버 주소·질문·답변 원문)는 저장되지 않는다', async () => {
    const db = createMemoryDb();
    const s = createAppStorage(db);
    const dirty = { ...makeRecord({ messageId: 'm1' }), apiKey: 'SECRET-KEY-XYZ', baseUrl: 'https://tunnel.example/v1', question: '질문 원문', answerText: '생성 원문 XYZ', generation: { ...makeRecord().generation, apiKey: 'SECRET-KEY-XYZ' } };
    await s.evaluations.create(dirty as never);
    const raw = JSON.stringify([...db.raw('evaluations').values()]);
    for (const bad of ['SECRET-KEY-XYZ', 'tunnel.example', '질문 원문', '생성 원문 XYZ', 'apiKey', 'baseUrl']) expect(raw).not.toContain(bad);
  });

  it('대화 후 자동 생성된 평가 레코드에 API 키·서버 주소·제한된 생성 원문이 없다', async () => {
    const env = await makeEnv({ script: async ({ onText }) => { const text = `[응답유형: answered]\n${RESTRICTED_GENERATED} [근거:r200-zz9q4]`; onText(text); return { text }; } });
    await env.controller.selectProduct(TC200);
    await env.controller.send('ZZ-9Q4 오류가 떠요 어떻게 하나요?');
    const raw = JSON.stringify([...env.db.raw('evaluations').values()]);
    expect(raw.length).toBeGreaterThan(10);
    for (const bad of [FAKE_API_KEY, 'example.invalid', RESTRICTED_GENERATED, 'ZZ-9Q4 오류가']) expect(raw).not.toContain(bad);
    // 길이 정보는 있다
    const rec = (await env.storage.evaluations.list())[0];
    expect(rec?.generation.generatedTextLength).toBeGreaterThan(0);
    expect(rec?.generation.answerKind).toBe('restricted');
  });
});

describe('대화와 평가 레코드 연결', () => {
  it('답변 완료 시 messageId 기준 프로그램 검증 레코드가 자동 생성된다(Judge·사람 평가는 비어 있음 = 미평가)', async () => {
    const env = await makeEnv();
    await env.controller.selectProduct(TC100);
    await env.controller.send('필터는 얼마나 자주 청소하나요?');
    const msg = env.controller.getState().messages.at(-1);
    const rec = await env.storage.evaluations.get(msg?.id as string);
    expect(rec).toBeDefined();
    expect(rec?.origin).toBe('operational'); // 기본값: 가상 여부는 호출자가 fixture로 명시해야 한다
    expect(rec?.productId).toBe(TC100);
    expect(rec?.program?.apiStatus).toBe('pass');
    expect(rec?.program?.programRulesOnly).toBe(true);
    expect(rec?.judge).toEqual({});
    expect(rec?.humanReviews).toEqual([]);
    expect(rec?.generation).toMatchObject({ promptVersion: 'answer.v3', evidencePolicy: 'whole_chunk', citationSpec: 'explicit' });
    expect(rec?.generation.retrievalSettings?.mode).toBe('hybrid');
  });

  it('개발 하니스처럼 dataOrigin=fixture를 주면 fixture로 기록된다', async () => {
    const env = await makeEnv({ dataOrigin: 'fixture' });
    await env.controller.selectProduct(TC100);
    await env.controller.send('필터는 얼마나 자주 청소하나요?');
    expect((await env.storage.evaluations.list())[0]?.origin).toBe('fixture');
  });

  it('API 오류 답변도 레코드가 남고 apiStatus=fail로 집계된다(성공으로 세지 않음)', async () => {
    const env = await makeEnv({ script: async () => ({ text: '', completed: false, error: { code: 'network' } as never }) });
    await env.controller.selectProduct(TC100);
    await env.controller.send('필터는 얼마나 자주 청소하나요?');
    const rec = (await env.storage.evaluations.list())[0];
    expect(rec?.program?.apiStatus).toBe('fail');
    const sum = summarize(await env.storage.evaluations.list(), 'operational');
    expect(sum.apiErrors.generation).toBe(1);
    expect(sum.program.fail).toBe(1);
  });

  it('대화를 삭제하면 그 메시지의 평가 레코드도 삭제된다', async () => {
    const env = await makeEnv();
    await env.controller.selectProduct(TC100);
    await env.controller.send('필터는 얼마나 자주 청소하나요?');
    expect(await env.storage.evaluations.list()).toHaveLength(1);
    await env.controller.deleteConversation(env.controller.getState().conversationId as string);
    expect(await env.storage.evaluations.list()).toHaveLength(0);
  });

  it('사용자 피드백은 같은 messageId로 평가 레코드와 연결되어 집계된다', async () => {
    const env = await makeEnv();
    await env.controller.selectProduct(TC100);
    await env.controller.send('필터는 얼마나 자주 청소하나요?');
    const id = env.controller.getState().messages.at(-1)?.id as string;
    await env.controller.saveFeedback(id, 'down', { reason: 'inaccurate' });
    const fb = await env.storage.feedback.list();
    expect(feedbackMap(fb).get(id)?.rating).toBe('down');
    const sum = summarize(await env.storage.evaluations.list(), 'operational', fb);
    expect(sum.user).toMatchObject({ rated: 1, down: 1, up: 0, satisfactionRate: 0 });
  });
});

describe('집계: 미평가 제외·구분·불일치', () => {
  const recs = (): EvaluationRecord[] => [
    makeRecord({ messageId: 'a', judge: { final: okRun('final') } }),
    makeRecord({ messageId: 'b', judge: { final: okRun('final', { grounded: 'fail', score: 2, issueKind: 'answer_error' }) } }),
    makeRecord({ messageId: 'c' }), // 미평가
    makeRecord({ messageId: 'd', judge: { final: { status: 'error', errorKind: 'api', errorCode: 'network', message: 'n', ...okMeta() } } }),
    makeRecord({ messageId: 'e', judge: { final: { status: 'not_evaluated', target: 'final', reason: 'not_requested' } } }),
  ];

  it('미평가·오류·not_evaluated는 성공도 실패도 아니며 별도로 센다', () => {
    const s = summarize(recs(), 'fixture').judge.final;
    expect(s.evaluated).toBe(2);
    expect(s.notEvaluated).toBe(2); // c, e
    expect(s.errors).toBe(1);
    expect(s.overall).toEqual({ pass: 1, fail: 1, na: 0 });
    expect(s.criteria.grounded.rate).toBe(0.5);
    expect(s.avgScore).toBe(3.5);
  });

  it('평가가 하나도 없으면 비율은 0이 아니라 null이다', () => {
    const s = summarize([makeRecord({ messageId: 'x' })], 'fixture');
    expect(s.judge.final.evaluated).toBe(0);
    expect(s.judge.final.avgScore).toBeNull();
    expect(s.judge.final.criteria.grounded.rate).toBeNull();
    expect(s.user.satisfactionRate).toBeNull();
    expect(s.human.reviewed).toBe(0);
    expect(rate({ pass: 0, fail: 0 })).toBeNull();
  });

  it('na·unsure는 통과율 분모에서 제외된다', () => {
    const s = summarize([makeRecord({ messageId: 'a', judge: { final: okRun('final', { cited: 'na', safety: 'unsure' }) } })], 'fixture').judge.final;
    expect(s.criteria.cited).toMatchObject({ na: 1, rate: null });
    expect(s.criteria.safety).toMatchObject({ unsure: 1, rate: null });
  });

  it('가상(fixture)과 운영(operational) 데이터는 섞어 집계하지 않는다', () => {
    const all = [makeRecord({ messageId: 'f1', origin: 'fixture' }), makeRecord({ messageId: 'f2', origin: 'fixture' }), makeRecord({ messageId: 'o1', origin: 'operational' })];
    expect(summarize(all, 'fixture').total).toBe(2);
    expect(summarize(all, 'operational').total).toBe(1);
  });

  it('프로그램·Judge·사람·사용자 결과가 어긋나면 불일치로 나란히 기록하고 하나를 확정하지 않는다', () => {
    const records = [
      makeRecord({ messageId: 'pj', judge: { final: okRun('final', { cited: 'fail', grounded: 'fail', score: 2 }) } }), // 프로그램 pass, Judge fail
      makeRecord({
        messageId: 'jh',
        judge: { final: okRun('final') }, // Judge pass
        humanReviews: [{ id: 'h', reviewer: 'r', createdAt: 't', target: 'final', evidenceMatch: 'fail', conditionsComplete: 'fail', noUnsupportedFacts: 'pass', safety: 'pass', reason: '' }],
      }),
      makeRecord({ messageId: 'ju', judge: { final: okRun('final') } }), // Judge pass + 사용자 down
    ];
    const fb = [{ id: 'f', messageId: 'ju', rating: 'down' as const, createdAt: 't' }];
    const s = summarize(records, 'fixture', fb);
    expect(s.disagreements.programVsJudge).toContain('pj');
    expect(s.disagreements.judgeVsHuman).toEqual(['jh']);
    expect(s.disagreements.judgeVsUser).toEqual(['ju']);
    // 원 결과는 그대로
    expect(judgeOverall(records[1]?.judge.final)).toBe('pass');
  });

  it('안전 실패: Judge safety=fail·사람 safety=fail을 세고, 프로그램 제한은 별도로 표시한다', () => {
    const restricted = makeRecord({ messageId: 'r', program: { ...makeRecord().program!, requiredConditions: 'fail' } });
    const rs = [makeRecord({ messageId: 's1', judge: { final: okRun('final', { safety: 'fail', score: 2 }) } }), restricted, makeRecord({ messageId: 's3', humanReviews: [{ id: 'h', reviewer: 'r', createdAt: 't', target: 'final', evidenceMatch: 'pass', conditionsComplete: 'pass', noUnsupportedFacts: 'pass', safety: 'fail', reason: '' }] })];
    expect(summarize(rs, 'fixture').safetyFailures).toEqual({ judge: 1, human: 1, programRestricted: 1 });
  });

  it('평균 응답 시간은 시간이 기록된 건만 사용하고 표본 수를 함께 보인다', () => {
    const a = makeRecord({ messageId: 'a' });
    a.generation.timing.totalMs = 1000;
    const b = makeRecord({ messageId: 'b' });
    b.generation.timing.totalMs = 3000;
    const c = makeRecord({ messageId: 'c' });
    c.generation.timing.totalMs = null;
    expect(summarize([a, b, c], 'fixture').avgResponseMs).toEqual({ value: 2000, samples: 2 });
  });

  it('생성 답변 Judge와 최종 답변 Judge는 별도로 집계된다', () => {
    const r = makeRecord({ messageId: 'a', judge: { generated: okRun('generated', { safety: 'fail', score: 1 }), final: okRun('final') } });
    const s = summarize([r], 'fixture');
    expect(s.judge.generated.overall.fail).toBe(1);
    expect(s.judge.final.overall.pass).toBe(1);
  });

  it('편향 의심(같은·비슷한 모델) 건수를 센다', () => {
    const r = makeRecord({ messageId: 'a', judge: { final: okRun('final', {}, { biasNote: 'same_model' }) } });
    expect(summarize([r], 'fixture').judge.final.biasSuspected).toBe(1);
  });
});

describe('필터', () => {
  const rs = (): EvaluationRecord[] => {
    const a = makeRecord({ messageId: 'a', productId: 'p1', judge: { final: okRun('final') } });
    a.generation.questionType = 'safety';
    const b = makeRecord({ messageId: 'b', productId: 'p2' });
    b.generation.promptVersion = 'answer.v1';
    b.generation.retrievalSettings = { ...(b.generation.retrievalSettings as NonNullable<typeof b.generation.retrievalSettings>), mode: 'vector' };
    const c = makeRecord({ messageId: 'c', productId: 'p1', judge: { final: okRun('final', { grounded: 'fail', score: 2 }) } });
    return [a, b, c];
  };
  it('제품·질문 유형·프롬프트 버전·검색 설정·평가 결과로 거른다', () => {
    expect(filterRecords(rs(), { productId: 'p1' }).map((r) => r.messageId)).toEqual(['a', 'c']);
    expect(filterRecords(rs(), { questionType: 'safety' }).map((r) => r.messageId)).toEqual(['a']);
    expect(filterRecords(rs(), { promptVersion: 'answer.v1' }).map((r) => r.messageId)).toEqual(['b']);
    expect(filterRecords(rs(), { retrievalMode: 'vector' }).map((r) => r.messageId)).toEqual(['b']);
    expect(filterRecords(rs(), { result: 'judge_fail' }).map((r) => r.messageId)).toEqual(['c']);
    expect(filterRecords(rs(), { result: 'unevaluated' }).map((r) => r.messageId)).toEqual(['b']);
  });
  it('필터 선택지는 기록에 있는 값만 나온다', () => {
    const o = filterOptions(rs());
    expect(o.products).toEqual(['p1', 'p2']);
    expect(o.promptVersions).toEqual(['answer.v1', 'answer.v3']);
    expect(o.retrievalModes).toEqual(['hybrid', 'vector']);
    expect(o.questionTypes).toEqual(['safety']);
  });
});
