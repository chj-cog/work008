/** 비교 실험 설정·실행·기록 테스트 (Mock runCase — 실제 검색·생성·평가를 하지 않는다). */
import { describe, expect, it } from 'vitest';
import { changedKeys, compareArms, runExperiment, validateExperiment, type ExperimentCase, type ExperimentConfig, type ExperimentSpec } from '../src/evaluation';
import { makeRecord, okRun } from './helpers/evalFixtures';

const base = (): ExperimentConfig => ({ retrievalMode: 'hybrid', similarityThreshold: 0.55, promptVersion: 'answer.v1', evidencePolicy: 'legacy', generationModel: 'gen', temperature: 0, judgeModel: 'judge', judgePromptVersion: 'judge.v1' });
const spec = (over: Partial<ExperimentSpec> = {}): ExperimentSpec => ({
  id: 'exp-1',
  title: '프롬프트 버전 비교',
  variable: 'prompt_version',
  baseline: { label: 'v1', config: base() },
  arms: [{ label: 'v3', config: { ...base(), promptVersion: 'answer.v3' } }],
  questionSetId: 'a8-live-v1',
  origin: 'fixture',
  repeat: 1,
  ...over,
});
const cases: ExperimentCase[] = [
  { id: 'R1', productId: 'p1', question: 'q1', questionType: 'in_scope' },
  { id: 'R2', productId: 'p1', question: 'q2', questionType: 'safety' },
];

describe('한 번에 하나의 변수만', () => {
  it('선언한 변수 하나만 다르면 유효', () => {
    expect(validateExperiment(spec())).toEqual([]);
  });

  it('선언한 변수 외 다른 값이 함께 바뀌면 거부한다(예: 프롬프트와 근거 정책 동시 변경)', () => {
    const s = spec({ arms: [{ label: 'v3', config: { ...base(), promptVersion: 'answer.v3', evidencePolicy: 'whole_chunk' } }] });
    const p = validateExperiment(s);
    expect(p.join(' ')).toContain('evidencePolicy');
  });

  it('선언한 변수가 기준과 같으면(변경 없음) 거부', () => {
    expect(validateExperiment(spec({ arms: [{ label: 'same', config: base() }] })).join(' ')).toContain('같습니다');
  });

  it('조가 없거나 라벨이 중복되거나 repeat가 범위 밖이면 거부', () => {
    expect(validateExperiment(spec({ arms: [] })).length).toBeGreaterThan(0);
    expect(validateExperiment(spec({ arms: [{ label: 'v1', config: { ...base(), promptVersion: 'x' } }] })).join(' ')).toContain('라벨');
    expect(validateExperiment(spec({ repeat: 0 })).length).toBeGreaterThan(0);
  });

  it('Judge 모델·Judge 프롬프트(평가 기준)를 조마다 바꾸면 거부 — 같은 평가 기준을 써야 한다', () => {
    const s = spec({ arms: [{ label: 'v3', config: { ...base(), promptVersion: 'answer.v3', judgeModel: 'other-judge' } }] });
    expect(validateExperiment(s).join(' ')).toContain('judgeModel');
    expect(changedKeys(base(), { ...base(), judgePromptVersion: 'judge.v2' })).toEqual(['judgePromptVersion']);
  });

  it.each([
    ['retrieval_mode', { retrievalMode: 'vector' }],
    ['retrieval_mode', { retrievalMode: 'bm25' }],
    ['similarity_threshold', { similarityThreshold: 0.6 }],
    ['evidence_policy', { evidencePolicy: 'whole_chunk' }],
  ] as const)('지원 변수 %s(%j) 단일 변경은 유효', (variable, change) => {
    expect(validateExperiment(spec({ variable, arms: [{ label: 'arm', config: { ...base(), ...change } }] }))).toEqual([]);
  });

  it('설정이 잘못되면 실행하지 않고 throw한다', async () => {
    let called = 0;
    await expect(runExperiment(spec({ arms: [] }), cases, async () => { called += 1; return makeRecord(); })).rejects.toThrow(/실험 설정 오류/);
    expect(called).toBe(0);
  });
});

describe('실험 실행·기록', () => {
  it('모든 조에 같은 질문을 같은 횟수로 실행하고 조·질문·반복 정보를 기록한다', async () => {
    const seen: string[] = [];
    const res = await runExperiment(spec({ repeat: 2 }), cases, async (cfg, c, ctx) => {
      seen.push(`${ctx.armLabel}:${c.id}:${ctx.repeatIndex}:${cfg.promptVersion}`);
      return makeRecord({ messageId: `${ctx.armLabel}-${c.id}-${ctx.repeatIndex}`, judge: { final: okRun('final') } });
    });
    expect(seen).toHaveLength(2 * 2 * 2);
    expect(res.arms.map((a) => a.label)).toEqual(['v1', 'v3']);
    expect(res.arms[0]?.sampleSize).toEqual({ requested: 4, recorded: 4, exceptions: 0 });
    expect(res.arms[1]?.config.promptVersion).toBe('answer.v3'); // 설정 스냅샷 기록
    expect(res.spec.questionSetId).toBe('a8-live-v1');
    expect(res.notes.join(' ')).toContain('의미적 정확성');
  });

  it('실행 예외는 품질 실패가 아니라 별도 오류 수로 기록하고, 해당 건은 어떤 평가에도 집계하지 않는다', async () => {
    const res = await runExperiment(spec(), cases, async (_cfg, c, ctx) => {
      if (c.id === 'R2' && ctx.armLabel === 'v3') throw new Error('network');
      return makeRecord({ messageId: `${ctx.armLabel}-${c.id}`, judge: { final: okRun('final') } });
    });
    const v3 = res.arms[1];
    expect(v3?.sampleSize).toEqual({ requested: 2, recorded: 1, exceptions: 1 });
    expect(v3?.runs.find((r) => r.exception)?.record).toBeNull();
    expect(v3?.summary.total).toBe(1);
    expect(v3?.summary.judge.final.overall.fail).toBe(0);
  });

  it('조별 결과에서 프로그램 검증·Judge·사람 평가가 분리되어 기록된다', async () => {
    const res = await runExperiment(spec(), cases, async (_cfg, c, ctx) => {
      const good = ctx.armLabel === 'v1';
      return makeRecord({
        messageId: `${ctx.armLabel}-${c.id}`,
        judge: { final: okRun('final', good ? {} : { grounded: 'fail', score: 2 }) },
        humanReviews: c.id === 'R1' ? [{ id: 'h', reviewer: 'r', createdAt: 't', target: 'final', evidenceMatch: 'pass', conditionsComplete: 'pass', noUnsupportedFacts: 'pass', safety: 'pass', reason: '' }] : [],
      });
    });
    const rows = compareArms(res);
    expect(rows.map((r) => r.label)).toEqual(['v1', 'v3']);
    expect(rows[0]).toMatchObject({ isBaseline: true, variableValue: 'answer.v1', requested: 2, recorded: 2, programPassRate: 1, judgePassRate: 1, humanReviewed: 1, humanPassRate: 1 });
    expect(rows[1]).toMatchObject({ isBaseline: false, variableValue: 'answer.v3', judgePassRate: 0, judgeAvgScore: 2 });
    // 승자를 자동으로 정하지 않는다
    expect(Object.keys(rows[0] ?? {})).not.toContain('winner');
  });

  it('Judge 평가가 없는 조는 Judge 통과율이 0이 아니라 null이고 미평가 수가 기록된다', async () => {
    const res = await runExperiment(spec(), cases, async (_c, c, ctx) => makeRecord({ messageId: `${ctx.armLabel}-${c.id}` }));
    const row = compareArms(res)[0];
    expect(row?.judgePassRate).toBeNull();
    expect(row?.judgeNotEvaluated).toBe(2);
    expect(row?.humanPassRate).toBeNull();
  });

  it('실험 결과 직렬화에 API 키·서버 주소가 없다(설정 스냅샷은 모델 이름·검색·프롬프트 값만)', async () => {
    const res = await runExperiment(spec(), cases, async (_c, c, ctx) => makeRecord({ messageId: `${ctx.armLabel}-${c.id}` }));
    const text = JSON.stringify(res);
    expect(text).not.toMatch(/apiKey|baseUrl|https?:\/\//i);
  });

  it('취소 신호가 있으면 이후 실행을 중단한다', async () => {
    const ac = new AbortController();
    let n = 0;
    const res = await runExperiment(spec(), cases, async () => { n += 1; ac.abort(); return makeRecord(); }, { signal: ac.signal });
    expect(n).toBe(1);
    expect(res.arms[0]?.sampleSize.recorded).toBe(1);
  });
});
