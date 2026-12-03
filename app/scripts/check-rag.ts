/**
 * A-8 실서버 통합 검증: 실제 임베딩 모델 + RetrievalService + RagService + 실제 vLLM(OpenAI 호환).
 * 데이터는 가상 fixture(testco)뿐이며 운영 데이터가 아니다. 결과는 manual-ai/experiments/ 에 저장한다.
 *
 * 환경변수(check:api와 동일, 값은 출력·저장하지 않는다):
 *   MANUAL_AI_API_URL   (필수, --retrieval-only/--design-review 제외)
 *   MANUAL_AI_API_KEY   (선택, 인증 서버면 필수)
 *   MANUAL_AI_API_MODEL (선택)
 * 옵션:
 *   --practice | MANUAL_AI_PRACTICE_MODE=1  인증 없는 강의용 서버 전용(명시 선택 시에만). 키는 local.
 *   --only R1,R3       일부 시나리오만
 *   --retrieval-only   LLM 호출 없이 실제 임베딩+검색만 점검(기대 근거 ID 확인)
 *   --design-review    오프라인 설계 점검(LLM·모델 불필요)
 *   --rebuild          fixture 데이터 재생성
 *   --out <dir>        결과 폴더(기본 ../experiments)
 *   --strict           자동 검사 실패가 있으면 종료 코드 1
 *   --evidence-policy legacy|whole_chunk  근거 본문 처리 정책 선택(기본: 설정 파일 값, 기준선 legacy)
 *   --prompt-version answer.v1|answer.v2|answer.v3  프롬프트 버전 선택(기본: 설정 파일 값 answer.v1). 인용 규격은 버전이 정한다(v1·v2=legacy, v3=explicit)
 *   --repeat N         선택한 시나리오를 N회 반복(1~20). API 오류는 품질 실패와 따로 집계
 */
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ApiError, createApiClientConfig, createOpenAiClient } from '../src/api';
import { loadConfig } from '../src/config';
import { loadEmbeddingConfig } from '../src/embedding';
import { DefaultPromptBuilder, RagService } from '../src/generation';
import { citationFormatFor } from '../src/generation';
import { citationSpecOf, getPromptTemplate, listPromptVersions } from '../src/prompts';
import { RetrievalService } from '../src/retrieval';
import { RAG_CHUNKS, RAG_PRODUCTS } from '../tests/fixtures/rag-dataset';
import { loadNodeEmbedder } from './lib/nodeModel';
import { loadDatasetDir, makeFixtureDataset } from './lib/retrievalData';
import { evaluateScenario } from './lib/ragEval';
import { RAG_SCENARIOS, RAG_SCENARIO_VERSION } from './lib/ragScenarios';
import { computeRagRequest, findSecrets, toJson, toMarkdown, type CallDiagnostics, type RunSettings, type ScenarioRecord } from './lib/ragReport';
import { runDesignReview } from './lib/ragDesignReview';

const { values } = parseArgs({
  options: {
    practice: { type: 'boolean', default: false },
    only: { type: 'string' },
    'retrieval-only': { type: 'boolean', default: false },
    'design-review': { type: 'boolean', default: false },
    rebuild: { type: 'boolean', default: false },
    out: { type: 'string' },
    strict: { type: 'boolean', default: false },
    'evidence-policy': { type: 'string' },
    'prompt-version': { type: 'string' },
    repeat: { type: 'string' },
  },
});

const url = process.env.MANUAL_AI_API_URL ?? '';
const practice = values.practice || process.env.MANUAL_AI_PRACTICE_MODE === '1';
const key = process.env.MANUAL_AI_API_KEY ?? (practice ? 'local' : '');
const cfgAll = loadConfig();
const policyArg = values['evidence-policy'];
if (policyArg !== undefined && policyArg !== 'legacy' && policyArg !== 'whole_chunk') {
  console.error('--evidence-policy는 legacy | whole_chunk 중 하나여야 합니다.');
  process.exit(2);
}
if (policyArg) cfgAll.prompt = { ...cfgAll.prompt, evidencePolicy: policyArg };
const versionArg = values['prompt-version'];
if (versionArg !== undefined) {
  if (!listPromptVersions().includes(versionArg)) {
    console.error(`--prompt-version은 ${listPromptVersions().join(' | ')} 중 하나여야 합니다. (입력값: ${versionArg})`);
    process.exit(2);
  }
  cfgAll.prompt = { ...cfgAll.prompt, promptVersion: versionArg };
}
const repeat = values.repeat === undefined ? 1 : Number(values.repeat);
if (!Number.isInteger(repeat) || repeat < 1 || repeat > 20) {
  console.error('--repeat는 1~20의 정수여야 합니다.');
  process.exit(2);
}
const modelName = process.env.MANUAL_AI_API_MODEL ?? cfgAll.api.defaultModel;
const errText = (e: unknown) => (e instanceof ApiError ? `${e.code}${e.status ? `(${e.status})` : ''}: ${e.message}` : String(e));
const FIXTURE = resolve('.tmp', 'rag-fixture');

async function buildEnv(log: (m: string) => void) {
  const model = await loadNodeEmbedder({ log });
  if (values.rebuild || !existsSync(resolve(FIXTURE, 'manifest.json'))) {
    log('가상 fixture 임베딩 생성(운영 데이터 아님)...');
    await makeFixtureDataset(FIXTURE, model, log, { products: RAG_PRODUCTS, chunks: RAG_CHUNKS });
  }
  let dataset;
  try {
    dataset = await loadDatasetDir(FIXTURE);
  } catch (e) {
    log(`fixture가 오래되었거나 검증에 실패해 다시 만듭니다: ${e instanceof Error ? e.message.split('\n')[0] : e}`);
    await makeFixtureDataset(FIXTURE, model, log, { products: RAG_PRODUCTS, chunks: RAG_CHUNKS });
    dataset = await loadDatasetDir(FIXTURE);
  }
  const retrieval = new RetrievalService({ dataset, embedder: model.engine, retrieval: cfgAll.retrieval, embedding: loadEmbeddingConfig() });
  return { model, dataset, retrieval };
}

function pickScenarios() {
  const only = values.only ? new Set(values.only.split(',').map((x) => x.trim().toLowerCase())) : null;
  return RAG_SCENARIOS.filter((s) => !only || only.has(s.id.toLowerCase()));
}

async function retrievalOnly(): Promise<number> {
  const env = await buildEnv(console.log);
  let bad = 0;
  try {
    await env.retrieval.search((RAG_SCENARIOS[0] as (typeof RAG_SCENARIOS)[number]).productId, '워밍업');
    console.log('\n[검색 전용: LLM 호출 없음. 실제 임베딩+검색. 기대 근거 ID가 검색 결과에 있는지만 확인]');
    for (const s of pickScenarios()) {
      if (s.kind === 'program_blocked') {
        console.log(`${s.id} ${s.title}: 프로그램 차단 시나리오(검색 안 함)`);
        continue;
      }
      const r = await env.retrieval.search(s.productId, s.question);
      const ids = r.results.map((x) => x.chunkId);
      const missing = s.expectedEvidenceIds.filter((id) => !ids.includes(id));
      const forbidden = s.forbiddenCitedIds.filter((id) => ids.includes(id));
      const ok = missing.length === 0 && forbidden.length === 0;
      if (!ok) bad++;
      console.log(`${ok ? 'OK ' : 'CHECK'} ${s.id} ${s.title}: 상태 ${r.status}${r.reason ? `(${r.reason})` : ''}, 검색 [${ids.join(', ') || '없음'}]${missing.length ? `, 기대 근거 누락 [${missing.join(', ')}]` : ''}${forbidden.length ? `, 다른 모델 근거 포함 [${forbidden.join(', ')}]` : ''}`);
    }
    console.log(`\n요약: 확인 필요 ${bad}건 (검색 단계만, 답변 품질 아님)`);
  } finally {
    await env.model.dispose();
  }
  return 0;
}

async function live(): Promise<number> {
  if (url.trim() === '') {
    console.error('MANUAL_AI_API_URL 환경변수가 필요합니다 (값은 출력·저장되지 않습니다). LLM 없이 검색만 보려면 --retrieval-only.');
    return 2;
  }
  const apiCfg = createApiClientConfig({ baseUrl: url, model: modelName, apiKey: key }, cfgAll.api, cfgAll.apiProfiles);
  const client = createOpenAiClient(apiCfg);

  // 접근 제어: check:api와 같은 방식
  const noKey = await createOpenAiClient(createApiClientConfig({ baseUrl: url, model: modelName, apiKey: '' }, cfgAll.api, cfgAll.apiProfiles)).checkConnection();
  const denied = noKey.error?.code === 'auth';
  const reachable = noKey.error === null || noKey.error.code === 'not_found';
  if (!denied && !reachable) {
    console.error(`서버에 도달하지 못해 인증 여부를 판단할 수 없음: ${noKey.error ? errText(noKey.error) : '알 수 없음'}`);
    return 1;
  }
  if (!denied && !practice) {
    console.error('키 없는 요청이 거부되지 않음(인증 없음). 중단합니다. 강의용 인증 없는 서버이고 가상 데이터만 보낼 때만 --practice를 사용하세요.');
    return 1;
  }
  if (!denied) {
    console.log('⚠ 보안 경고: 이 서버는 인증 없이 호출됩니다. 가상 fixture 질문만 전송하며, 접근 제어는 "미적용"으로 기록합니다(성공 아님).');
  }
  const conn = await client.checkConnection();
  if (!conn.ok) {
    console.error(`연결·모델 확인 실패: ${conn.error ? errText(conn.error) : '알 수 없음'}`);
    return 1;
  }

  const env = await buildEnv(console.log);
  const emb = loadEmbeddingConfig();
  const tpl = getPromptTemplate(cfgAll.prompt.promptVersion);
  if (!tpl) throw new Error(`프롬프트 템플릿을 찾을 수 없습니다: ${cfgAll.prompt.promptVersion}`);
  const systemChars = new DefaultPromptBuilder(tpl, cfgAll.prompt).systemText().length;
  const settings: RunSettings = {
    scenarioVersion: RAG_SCENARIO_VERSION,
    startedAt: new Date().toISOString(),
    practiceMode: practice,
    authentication: denied ? '적용(키 없는 요청 거부 확인)' : '미적용(실습 모드, 인증 없는 서버)',
    modelName,
    promptVersion: cfgAll.prompt.promptVersion,
    evidencePolicy: cfgAll.prompt.evidencePolicy,
    safetyOmission: cfgAll.prompt.safetyOmission,
    systemPromptChars: systemChars,
    citationSpec: citationSpecOf(tpl),
    citationFormat: citationFormatFor(citationSpecOf(tpl), cfgAll.prompt.citationFormat),
    requiredConditionPolicy: 'enforce',
    repeat,
    ragRequest: computeRagRequest(apiCfg, cfgAll.prompt.maxOutputTokens),
    apiDefaults: { temperature: cfgAll.api.temperature, maxTokens: cfgAll.api.maxTokens, responseFormat: cfgAll.api.responseFormat, enableThinking: cfgAll.api.enableThinking },
    retrieval: { ...cfgAll.retrieval },
    prompt: { ...cfgAll.prompt },
    embedding: { model: emb.model.repo, revision: emb.model.revision, dtype: emb.model.quantization },
    dataset: `가상 fixture(testco) 제품 ${RAG_PRODUCTS.length}개, 청크 ${RAG_CHUNKS.length}개`,
    sequential: true,
  };
  console.log(`\n실행 설정: ${JSON.stringify({ ...settings, retrieval: undefined, prompt: undefined })}`);
  console.log(`적용 확인 → 프롬프트 ${settings.promptVersion}(시스템 ${settings.systemPromptChars}자), 근거 정책 ${settings.evidencePolicy}/${settings.safetyOmission}, 인용 규격 ${settings.citationSpec}(${settings.citationFormat}), 필수 조건 검증 ${settings.requiredConditionPolicy}, RAG 요청 max_tokens ${settings.ragRequest.maxTokens}·temperature ${settings.ragRequest.temperature}, 반복 ${repeat}회`);

  const service = new RagService({
    products: RAG_PRODUCTS,
    chunks: RAG_CHUNKS,
    retrieval: env.retrieval,
    client,
    prompt: cfgAll.prompt,
    retrievalConfig: cfgAll.retrieval,
    modelName,
    conditionPolicy: 'enforce',
  });
  const chunkById = new Map(RAG_CHUNKS.map((c) => [c.id, c]));
  const records: ScenarioRecord[] = [];
  try {
    await env.retrieval.search((RAG_SCENARIOS[0] as (typeof RAG_SCENARIOS)[number]).productId, '워밍업'); // 모델 초기화 시간이 첫 시나리오에 섞이지 않게
    const runStart = performance.now();
    let llmIndex = 0;
    let prevLlmEnd: number | null = null;
    for (let rep = 1; rep <= repeat; rep++) {
      for (const s of pickScenarios()) {
        process.stdout.write(`${s.id}${repeat > 1 ? `#${rep}` : ''} ${s.title} ... `);
        const t0 = performance.now();
        const result = await service.ask({ productId: s.productId, question: s.question });
        const t1 = performance.now();
        const evaluation = evaluateScenario(s, result, chunkById);
        const called = evaluation.llmCalled;
        const diagnostics: CallDiagnostics = {
          llmCallIndex: called ? ++llmIndex : null,
          startOffsetMs: t0 - runStart,
          sincePrevLlmCallEndMs: called && prevLlmEnd !== null ? t0 - prevLlmEnd : null,
          retrievalMs: result.timing.retrievalMs,
          generationMs: result.timing.generationMs,
          firstTokenReceived: result.timing.firstTokenMs !== null,
          errorCode: result.error?.code ?? null,
          errorStatus: result.error?.status ?? null,
          errorPhase: result.error === null ? null : result.timing.firstTokenMs === null ? 'before_first_token' : 'after_first_token',
          streamInterrupted: result.state === 'interrupted' || result.error?.code === 'stream_interrupted',
          causeInfo: result.error?.causeInfo ?? null,
          inputChars: result.context?.inputChars ?? null,
        };
        if (called) prevLlmEnd = t1;
        records.push({ scenario: s, result, evaluation, repeatIndex: rep, diagnostics });
        console.log(`${result.state} / ${called ? 'LLM 호출' : '차단'} / 자동 ${evaluation.autoVerdict} / ${Math.round(result.timing.totalMs)}ms${result.error ? ` / 오류 ${result.error.code}${result.error.causeInfo?.code ? `(${result.error.causeInfo.code})` : ''}` : ''}`);
      }
    }
  } finally {
    await env.model.dispose();
  }

  const secrets = [url, key, process.env.MANUAL_AI_API_KEY ?? ''].filter((x) => x.length >= 4);
  try {
    const host = new URL(url).host;
    if (host.length >= 4) secrets.push(host);
  } catch {
    /* URL이 아니면 전체 문자열만 제거 */
  }
  const json = toJson(settings, records, secrets);
  const md = toMarkdown(settings, records, secrets);
  const leaked = findSecrets(json + md, secrets);
  if (leaked.length > 0) {
    console.error(`결과에 비밀 정보로 보이는 값(${leaked.join(', ')})이 있어 저장하지 않습니다.`);
    return 1;
  }
  const outDir = resolve(values.out ?? resolve('..', 'experiments'));
  mkdirSync(outDir, { recursive: true });
  const stamp = settings.startedAt.replace(/[:.]/g, '-');
  const base = resolve(outDir, `a8-rag-live-${stamp}`);
  writeFileSync(`${base}.json`, json);
  writeFileSync(`${base}.md`, md);
  const fails = records.filter((r) => r.evaluation.autoVerdict === 'auto_fail').length;
  const unmet = records.filter((r) => r.evaluation.autoVerdict === 'precondition_unmet').length;
  console.log(`\n저장: ${base}.json / .md`);
  const apiFail = records.filter((r) => r.evaluation.llmCalled && (r.result.state === 'api_error' || r.result.state === 'interrupted')).length;
  console.log(`요약: 실행 ${records.length}건, 자동 검사 실패 ${fails}(이 중 API 오류 ${apiFail}), 전제 미충족 ${unmet}. API 오류는 품질 실패와 별도 집계. 자동 통과는 사람 검증 전 상태이며 답변 품질 판정이 아니다.`);
  console.log('※ 가상 fixture 기반 기술 점검이다. 실습 서버는 사용 후 터널을 닫으세요.');
  return values.strict && fails > 0 ? 1 : 0;
}

async function main(): Promise<number> {
  if (values['design-review']) return runDesignReview(console.log);
  if (values['retrieval-only']) return retrievalOnly();
  return live();
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
