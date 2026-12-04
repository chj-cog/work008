/**
 * A-10 비교 실험 실행기: 같은 질문 세트(a8-live-v1 가상 시나리오)·같은 평가 기준으로 **하나의 변수만** 바꿔 비교한다.
 * 결과는 manual-ai/experiments/a8-eval-*.json|.md 에 저장하며 기존 파일을 덮어쓰지 않는다(wx).
 *
 * 변수와 값(첫 값이 기준 조):
 *   --variable prompt_version        --values answer.v1,answer.v3
 *   --variable evidence_policy       --values legacy,whole_chunk
 *   --variable retrieval_mode        --values hybrid,vector,bm25
 *   --variable similarity_threshold  --values 0.55,0.6
 * 옵션:
 *   --dry-run        LLM·모델 없이 설정 검증과 실행 계획만 출력(기본 안전 모드 확인용)
 *   --set base|extra|all  질문 세트(기본 base=a8-live-v1 11개, extra=a8-extra-v1 16개, all=둘 다 27개)
 *   --only R1,R3     일부 시나리오만
 *   --repeat N       반복(1~20, 기본 1)
 *   --no-judge       프로그램 검증만(Judge 호출 없음)
 *   --practice       인증 없는 강의용 서버 전용(check:rag와 동일 의미). 가상 질문만 전송
 *   --out <dir>      결과 폴더(기본 ../experiments)
 * 환경변수(값은 출력·저장하지 않음): MANUAL_AI_API_URL(필수·live), MANUAL_AI_API_KEY, MANUAL_AI_API_MODEL, MANUAL_AI_JUDGE_MODEL(선택: 없으면 생성 모델과 같은 모델 → same_model 편향 기록)
 * 실제 호출은 사용자가 직접 실행할 때만 일어난다. 가상 fixture 기반 기술 점검이며 실제 제품 평가가 아니다.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ApiError, createApiClientConfig, createOpenAiClient } from '../src/api';
import { loadConfig } from '../src/config';
import { loadEmbeddingConfig } from '../src/embedding';
import { buildEvaluationRecord, createEvaluationStore, createJudgeClients, DEFAULT_JUDGE_PROMPT, EvaluationService, EXPERIMENT_VARIABLES, listJudgePromptVersions, LlmJudge, runExperiment, validateExperiment, type ExperimentArm, type ExperimentConfig, type ExperimentVariable, type RunCase } from '../src/evaluation';
import { RagService } from '../src/generation';
import { listPromptVersions } from '../src/prompts';
import { RetrievalService } from '../src/retrieval';
import { createMemoryDb } from '../src/storage';
import { RAG_CHUNKS, RAG_PRODUCTS } from '../tests/fixtures/rag-dataset';
import { a8Cases, experimentConfigRows, experimentToMarkdown, questionSetId, type QuestionSet } from './lib/evalExperimentLib';
import { loadNodeEmbedder } from './lib/nodeModel';
import { loadDatasetDir, makeFixtureDataset } from './lib/retrievalData';
import { findSecrets } from './lib/ragReport';

const { values } = parseArgs({
  options: {
    variable: { type: 'string' },
    values: { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    only: { type: 'string' },
    set: { type: 'string' },
    repeat: { type: 'string' },
    'no-judge': { type: 'boolean', default: false },
    practice: { type: 'boolean', default: false },
    out: { type: 'string' },
  },
});

function fail(m: string): never {
  console.error(m);
  process.exit(2);
}
const variable = values.variable as ExperimentVariable | undefined;
if (!variable || !EXPERIMENT_VARIABLES.includes(variable)) fail(`--variable은 ${EXPERIMENT_VARIABLES.join(' | ')} 중 하나여야 합니다.`);
const vals = (values.values ?? '').split(',').map((v) => v.trim()).filter(Boolean);
if (vals.length < 2) fail('--values에 기준값과 비교값을 쉼표로 2개 이상 지정하세요(첫 값이 기준).');
const repeat = values.repeat === undefined ? 1 : Number(values.repeat);
if (!Number.isInteger(repeat) || repeat < 1 || repeat > 20) fail('--repeat는 1~20의 정수여야 합니다.');

const cfgAll = loadConfig();
const url = process.env.MANUAL_AI_API_URL ?? '';
const practice = values.practice || process.env.MANUAL_AI_PRACTICE_MODE === '1';
const key = process.env.MANUAL_AI_API_KEY ?? (practice ? 'local' : '');
const modelName = process.env.MANUAL_AI_API_MODEL ?? cfgAll.api.defaultModel;
const judgeModel = process.env.MANUAL_AI_JUDGE_MODEL ?? modelName;
// Judge 프롬프트 버전(기본 judge.v1). 비교 실험 중에는 모든 조가 같은 값을 쓴다.
const judgePromptVersion = process.env.MANUAL_AI_JUDGE_PROMPT ?? DEFAULT_JUDGE_PROMPT;
if (!listJudgePromptVersions().includes(judgePromptVersion)) fail(`알 수 없는 Judge 프롬프트: ${judgePromptVersion} (가능: ${listJudgePromptVersions().join(', ')})`);

const baselineConfig: ExperimentConfig = {
  retrievalMode: cfgAll.retrieval.mode,
  similarityThreshold: cfgAll.retrieval.similarityThreshold,
  promptVersion: cfgAll.prompt.promptVersion,
  evidencePolicy: cfgAll.prompt.evidencePolicy,
  generationModel: modelName,
  temperature: cfgAll.api.temperature,
  judgeModel,
  judgePromptVersion,
};

function withValue(v: string): ExperimentConfig {
  switch (variable) {
    case 'retrieval_mode':
      return { ...baselineConfig, retrievalMode: v };
    case 'similarity_threshold':
      return { ...baselineConfig, similarityThreshold: Number(v) };
    case 'prompt_version':
      return { ...baselineConfig, promptVersion: v };
    default:
      return { ...baselineConfig, evidencePolicy: v };
  }
}

// 기준 조의 값이 설정 파일의 현재 기본값과 달라도 되지만, 바꾸는 변수는 --values로만 정해진다(나머지는 모두 기준과 동일).
const arms: ExperimentArm[] = vals.map((v) => ({ label: `${variable}=${v}`, config: withValue(v) }));
const [baseline, ...rest] = arms as [ExperimentArm, ...ExperimentArm[]];
const qset = (values.set ?? 'base') as QuestionSet;
if (!['base', 'extra', 'all'].includes(qset)) fail('--set은 base | extra | all 중 하나여야 합니다.');
const cases = a8Cases(values.only ? values.only.split(',').map((x) => x.trim()) : undefined, qset);
const spec = {
  id: `a8-eval-${variable}`,
  title: `${variable} 비교`,
  variable,
  baseline,
  arms: rest,
  questionSetId: questionSetId(qset),
  origin: 'fixture' as const,
  repeat,
};

const problems = validateExperiment(spec);
if (problems.length > 0) fail(`실험 설정 오류: ${problems.join(' / ')}`);
if (spec.baseline.config.promptVersion && !listPromptVersions().includes(spec.baseline.config.promptVersion)) fail('알 수 없는 기준 프롬프트 버전입니다.');
for (const a of arms) if (!listPromptVersions().includes(a.config.promptVersion)) fail(`알 수 없는 프롬프트 버전: ${a.config.promptVersion}`);
for (const a of arms) if (a.config.evidencePolicy !== 'legacy' && a.config.evidencePolicy !== 'whole_chunk') fail(`근거 정책은 legacy | whole_chunk 여야 합니다: ${a.config.evidencePolicy}`);
for (const a of arms) if (!['vector', 'bm25', 'hybrid'].includes(a.config.retrievalMode)) fail(`검색 모드는 vector | bm25 | hybrid 여야 합니다: ${a.config.retrievalMode}`);
for (const a of arms) if (!Number.isFinite(a.config.similarityThreshold)) fail('임계값은 숫자여야 합니다.');

function plan(): void {
  console.log(`실험 ${spec.id}: 변수 ${variable}(한 번에 하나), 질문 세트 ${spec.questionSetId} ${cases.length}개 × 반복 ${repeat} × 조 ${arms.length} = ${cases.length * repeat * arms.length}회 실행`);
  for (const a of arms) console.log(`- ${a.label}: ${experimentConfigRows(a.config)}`);
  const bias = judgeModel === modelName ? '※ Judge가 생성 모델과 같은 모델입니다(자기 평가 편향 가능성이 결과에 기록됩니다).' : '';
  if (bias) console.log(bias);
}

async function live(): Promise<number> {
  if (url.trim() === '') return fail('MANUAL_AI_API_URL 환경변수가 필요합니다(값은 출력·저장되지 않습니다). 설정 확인만 하려면 --dry-run.');
  const settings = { baseUrl: url, model: modelName, apiKey: key };
  const noKey = await createOpenAiClient(createApiClientConfig({ ...settings, apiKey: '' }, cfgAll.api, cfgAll.apiProfiles)).checkConnection();
  const denied = noKey.error?.code === 'auth';
  if (!denied && !practice) {
    console.error('키 없는 요청이 거부되지 않음(인증 없음). 중단합니다. 강의용 서버이고 가상 질문만 보낼 때만 --practice를 사용하세요.');
    return 1;
  }
  const conn = await createOpenAiClient(createApiClientConfig(settings, cfgAll.api, cfgAll.apiProfiles)).checkConnection();
  if (!conn.ok) {
    console.error(`연결·모델 확인 실패: ${conn.error ? `${conn.error.code}: ${conn.error.message}` : '알 수 없음'}`);
    return 1;
  }

  const FIXTURE = resolve('.tmp', 'rag-fixture');
  const model = await loadNodeEmbedder({ log: console.log });
  try {
    await makeFixtureDataset(FIXTURE, model, console.log, { products: RAG_PRODUCTS, chunks: RAG_CHUNKS });
    const dataset = await loadDatasetDir(FIXTURE);
    const client = createOpenAiClient(createApiClientConfig(settings, cfgAll.api, cfgAll.apiProfiles));
    const judgeClients = createJudgeClients({ ...settings, model: judgeModel }, cfgAll.api, cfgAll.apiProfiles);
    const judge = values['no-judge'] ? null : new LlmJudge({ ...judgeClients, judgeModel, promptVersion: judgePromptVersion });
    const store = createEvaluationStore(createMemoryDb());
    const svc = new EvaluationService(store, judge);
    const productById = new Map(RAG_PRODUCTS.map((p) => [p.id, p]));
    const caseTypeById = new Map(cases.map((c) => [c.id, c.questionType]));
    let n = 0;

    const runCase: RunCase = async (cfg, c, ctx) => {
      const retrievalCfg = { ...cfgAll.retrieval, mode: cfg.retrievalMode as typeof cfgAll.retrieval.mode, similarityThreshold: cfg.similarityThreshold };
      const retrieval = new RetrievalService({ dataset, embedder: model.engine, retrieval: retrievalCfg, embedding: loadEmbeddingConfig() });
      const service = new RagService({ products: RAG_PRODUCTS, chunks: RAG_CHUNKS, retrieval, client, prompt: { ...cfgAll.prompt, promptVersion: cfg.promptVersion, evidencePolicy: cfg.evidencePolicy as 'legacy' | 'whole_chunk' }, retrievalConfig: retrievalCfg, modelName: cfg.generationModel, conditionPolicy: 'enforce', temperature: cfg.temperature });
      n += 1;
      const messageId = `${spec.id}-${ctx.armLabel}-${c.id}-${ctx.repeatIndex}-${n}`;
      process.stdout.write(`${ctx.armLabel} ${c.id}#${ctx.repeatIndex + 1} ... `);
      const result = await service.ask({ productId: c.productId, question: c.question, messageId });
      await store.create(buildEvaluationRecord(result, { id: `eval-${n}`, origin: 'fixture', evaluatedAt: new Date().toISOString(), questionType: caseTypeById.get(c.id) ?? null }));
      const product = productById.get(c.productId);
      if (judge && product && result.state === 'completed') await svc.judgeResult(result, product);
      const rec = await store.get(messageId);
      console.log(`${result.state}${rec?.judge.final ? ` / Judge ${rec.judge.final.status}` : ''}`);
      if (!rec) throw new Error('record');
      return rec;
    };

    const result = await runExperiment(spec, cases, runCase);
    const secrets = [url, key].filter((x) => x.length >= 4);
    try {
      const host = new URL(url).host;
      if (host.length >= 4) secrets.push(host);
    } catch {
      /* 전체 문자열만 검사 */
    }
    // 생성 원문은 결과에 포함하지 않는다(레코드에 원문 필드가 없다).
    const json = JSON.stringify(result, null, 2);
    const md = experimentToMarkdown(result);
    const leaked = findSecrets(json + md, secrets);
    if (leaked.length > 0) {
      console.error(`결과에 비밀 정보로 보이는 값(${leaked.join(', ')})이 있어 저장하지 않습니다.`);
      return 1;
    }
    const outDir = resolve(values.out ?? resolve('..', 'experiments'));
    mkdirSync(outDir, { recursive: true });
    const base = resolve(outDir, `a8-eval-${variable}-${result.startedAt.replace(/[:.]/g, '-')}`);
    writeFileSync(`${base}.json`, json, { flag: 'wx' });
    writeFileSync(`${base}.md`, md, { flag: 'wx' });
    console.log(`\n저장: ${base}.json / .md\n※ 가상 fixture 기반 기술 점검이다. Judge는 LLM 의견이며 사람 평가 전 상태다. 실습 서버는 사용 후 터널을 닫으세요.`);
    return 0;
  } finally {
    await model.dispose();
  }
}

plan();
const run = values['dry-run'] ? Promise.resolve(0) : live();
run.then(
  (code) => {
    if (values['dry-run']) console.log('\n--dry-run: 설정 검증만 수행했습니다. LLM 호출·모델 로드·파일 저장 없음.');
    process.exit(code);
  },
  (e: unknown) => {
    console.error(e instanceof ApiError ? `${e.code}: ${e.message}` : e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
