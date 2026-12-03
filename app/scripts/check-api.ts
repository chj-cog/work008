/**
 * 실서버 연결 점검 (Node 환경 = curl 계열 검증. 브라우저 CORS는 검증하지 못한다 → dev/api-check.html).
 * 주소·키·모델명은 환경변수로만 받으며 출력·파일에 기록하지 않는다.
 *   MANUAL_AI_API_URL   (필수) 예: <NGROK_URL>
 *   MANUAL_AI_API_KEY   (선택) 인증 서버면 필수
 *   MANUAL_AI_API_MODEL (선택) 없으면 설정 기본 모델
 * 실행: npm run check:api
 *
 * 모드:
 *  - 기본(보안 검증): 키 없는 요청이 거부되지 않으면(인증 없음) 실패로 기록하고 나머지 점검을 중단한다.
 *  - 실습 모드(--practice 또는 MANUAL_AI_PRACTICE_MODE=1): 인증 없는 강의용 서버 전용. 사용자가 명시적으로 선택했을 때만
 *    보안 경고를 표시하고 나머지 기능 점검을 계속한다. API 키는 'local'을 쓴다(키 환경변수가 있으면 그것을 우선).
 *    인증 항목은 성공이 아닌 '미적용'으로 기록한다. 공개 서비스 운영에는 인증이 필요하다(docs/api.md §6, §10).
 */
import { ApiError, createApiClientConfig, createOpenAiClient, type ApiClientConfig, type FetchLike } from '../src/api';
import { loadConfig } from '../src/config';

const url = process.env.MANUAL_AI_API_URL ?? '';
const practice = process.argv.includes('--practice') || process.env.MANUAL_AI_PRACTICE_MODE === '1';
const key = process.env.MANUAL_AI_API_KEY ?? (practice ? 'local' : '');
const cfgAll = loadConfig();
const model = process.env.MANUAL_AI_API_MODEL ?? cfgAll.api.defaultModel;

if (url.trim() === '') {
  console.error('MANUAL_AI_API_URL 환경변수가 필요합니다 (값은 출력되지 않습니다).');
  process.exit(2);
}

type Status = 'PASS' | 'FAIL' | '미적용';
const results: { name: string; status: Status; detail: string }[] = [];
const recStatus = (name: string, status: Status, detail: string) => {
  results.push({ name, status, detail });
  console.log(`${status}  ${name} — ${detail}`);
};
const rec = (name: string, ok: boolean, detail: string) => recStatus(name, ok ? 'PASS' : 'FAIL', detail);
const errText = (e: unknown) => (e instanceof ApiError ? `${e.code}${e.status ? `(${e.status})` : ''}: ${e.message}` : String(e));

function mk(over: { apiKey?: string; fetch?: FetchLike } = {}): ApiClientConfig {
  return createApiClientConfig({ baseUrl: url, model, apiKey: over.apiKey ?? key }, cfgAll.api, cfgAll.apiProfiles, over.fetch ? { fetch: over.fetch } : {});
}

async function main(): Promise<void> {
  const client = createOpenAiClient(mk());

  // 0. 접근 제어: 키 없이 호출하면 거부되어야 한다
  const noKey = await createOpenAiClient(mk({ apiKey: '' })).checkConnection();
  const denied = noKey.error?.code === 'auth';
  // 서버가 응답했는데 거부하지 않은 경우만 '인증 없음'. 연결 실패 등은 인증 판단 불가이므로 중단한다.
  const reachable = noKey.error === null || noKey.error.code === 'not_found';
  if (!denied && !reachable) {
    rec('접근 제어 판단', false, `서버에 도달하지 못해 인증 여부를 판단할 수 없음: ${noKey.error ? errText(noKey.error) : '알 수 없음'}`);
    return;
  }
  if (!denied) {
    if (!practice) {
      rec('접근 제어(키 없이 401/403)', false, `키 없는 요청이 거부되지 않음: ${noKey.error ? errText(noKey.error) : '성공(인증 없음)'}`);
      console.log('경고: 이 서버는 인증이 없거나 키 없이 접근 가능합니다. 이후 점검을 중단합니다. (강의용 서버면 --practice)');
      return;
    }
    console.log('⚠ 보안 경고: 이 서버는 인증 없이 호출됩니다. URL을 아는 누구나 사용할 수 있으므로 강의용 임시 환경으로만 쓰고 공개 서비스에는 쓰지 마세요.');
    console.log('  실습 모드(명시 선택)이므로 나머지 기능 점검을 계속합니다. API 키는 local을 사용합니다.');
    recStatus('접근 제어', '미적용', '서버가 인증을 요구하지 않음 (성공 아님)');
  } else {
    rec('접근 제어(키 없이 401/403)', true, '키 없는 요청이 거부됨');
  }

  // 1. 연결·모델
  const conn = await client.checkConnection();
  rec('연결·모델 목록', conn.ok, conn.ok ? `모델 ${conn.models.length}개, 선택 모델 존재, ${Math.round(conn.metrics.totalMs)}ms` : conn.error ? errText(conn.error) : '실패');
  if (!conn.ok) return;

  // 2. 한국어 일반 답변
  try {
    const r = await client.complete([{ role: 'user', content: '한 문장으로 "안녕하세요"라고 인사해 주세요.' }], { maxTokens: 64 });
    const hasKo = /[가-힣]/.test(r.text);
    rec('한국어 답변', hasKo && r.reasoning.length === 0, `finish=${r.metrics.finishReason ?? '미확인'}, ${Math.round(r.metrics.totalMs)}ms, reasoning ${r.reasoning.length > 0 ? '있음(enable_thinking 미적용?)' : '없음'}, 토큰=${r.metrics.usage?.totalTokens ?? '미확인'}`);
  } catch (e) {
    rec('한국어 답변', false, errText(e));
  }

  // 3. 스트리밍
  try {
    let n = 0;
    const r = await client.streamChatResult([{ role: 'user', content: '1부터 5까지 한국어로 세어 주세요.' }], { maxTokens: 128 }, () => n++);
    rec('스트리밍', r.error === null && r.doneSeen && n > 1, `조각 ${n}개, [DONE]=${r.doneSeen}, 첫 토큰 ${r.metrics.firstTokenMs === null ? '미확인' : `${Math.round(r.metrics.firstTokenMs)}ms`}, 총 ${Math.round(r.metrics.totalMs)}ms${r.error ? `, 오류 ${errText(r.error)}` : ''}`);
  } catch (e) {
    rec('스트리밍', false, errText(e));
  }

  // 4. JSON 응답
  try {
    const r = await client.completeJsonResult([{ role: 'user', content: '다음 형식의 JSON 객체만 출력하세요: {"ok": true, "word": "안녕"}' }], { maxTokens: 64 });
    rec('JSON 응답(json_object)', typeof r.value === 'object', `파싱 성공, finish=${r.metrics.finishReason ?? '미확인'}, ${Math.round(r.metrics.totalMs)}ms (스키마 준수는 A-10에서 검증)`);
  } catch (e) {
    rec('JSON 응답(json_object)', false, errText(e));
  }

  // 5. 스트리밍 취소 (클라이언트 쪽). 서버 쪽 중단은 서버 로그/지표로만 확인 가능.
  try {
    const ac = new AbortController();
    let n = 0;
    const r = await client.streamChatResult([{ role: 'user', content: '한국어로 긴 이야기를 길게 써 주세요.' }], { maxTokens: 512, signal: ac.signal }, () => {
      if (++n === 3) ac.abort();
    });
    rec('스트리밍 취소(클라이언트)', r.error?.code === 'aborted' && r.text.length > 0, `aborted=${r.error?.code === 'aborted'}, 보존된 텍스트 ${r.text.length}자 (서버 쪽 생성 중단은 미확인)`);
  } catch (e) {
    rec('스트리밍 취소(클라이언트)', false, errText(e));
  }

  // 6. 잘못된 모델명 → 404
  try {
    const bad = createOpenAiClient(createApiClientConfig({ baseUrl: url, model: 'no-such-model-zzz', apiKey: key }, cfgAll.api, cfgAll.apiProfiles));
    await bad.complete([{ role: 'user', content: 'hi' }], { maxTokens: 8 });
    rec('없는 모델 → not_found', false, '오류가 발생하지 않음');
  } catch (e) {
    rec('없는 모델 → not_found', e instanceof ApiError && e.code === 'not_found', errText(e));
  }
}

await main();
const failed = results.filter((r) => r.status === 'FAIL').length;
const na = results.filter((r) => r.status === '미적용').length;
console.log(`\n요약: 통과 ${results.filter((r) => r.status === 'PASS').length}, 실패 ${failed}, 미적용 ${na} (모드: ${practice ? '실습' : '보안 검증'}, 환경: Node, 브라우저 CORS 미포함)`);
if (practice) console.log('※ 실습 모드 결과는 인증 보안 검증을 대체하지 않는다.');
process.exit(failed === 0 ? 0 : 1);
