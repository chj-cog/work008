# api.md — vLLM 및 ngrok 연결 규칙

표기: **[확정]** 요구사항 / **[실험]** 실험으로 정할 값 / **[미확인]** 실제 설치 버전에서 검증 전

## 1. 환경 [확정]
- Google Colab GPU + vLLM(OpenAI 호환 서버, 포트 8010) + ngrok HTTPS 터널.
- 모델 ID 기본값: `cyankiwi/Qwen3.5-4B-AWQ-4bit`.
- Base URL = ngrok HTTPS 주소 + `/v1`. 사용자가 입력한 값의 끝 슬래시·중복 `/v1`은 정규화한다.
- Ollama는 구현하지 않는다.

## 2. 사용자 설정 [확정]
Base URL, API 키, 모델명을 설정 화면에서 변경한다. Base URL과 모델명만 브라우저 로컬 저장소에 저장한다. **API 키는 메모리(React 상태)에만 두며 localStorage·IndexedDB·로그·오류 메시지·번들에 기록하지 않는다**(새로고침하면 다시 입력). 이전 버전이 저장했던 키는 읽을 때 폐기하고 저장소에서 지운다. 코드·저장소·문서에도 값을 기록하지 않는다. ngrok 인증 토큰은 앱이 다루지 않고 Colab 쪽에서만 사용한다(Colab Secrets 또는 실행 시 입력, 노트북에 값 하드코딩 금지). 문서에는 항상 `<NGROK_URL>`, `<API_KEY>` 같은 자리표시자만 쓴다.

## 3. 엔드포인트 [확정]
| 용도 | 요청 |
|---|---|
| 연결 테스트·모델 조회 | `GET /models` |
| 답변 생성 | `POST /chat/completions`, `stream: true` |
| 자동 판정 | `POST /chat/completions`, `stream: false`, JSON 응답 |

공통 헤더: `ngrok-skip-browser-warning: true`(브라우저 경고 우회). API 키가 있으면 `Authorization: Bearer <API_KEY>`.

## 4. 생성 파라미터
- 답변 생성 temperature: **0 (초기 후보) [실험]**
- 판정 temperature: **0 (초기 후보) [실험]**
- `chat_template_kwargs: {"enable_thinking": false}`를 모든 요청에 기본 포함 [검증됨, §6].
- 그 외 파라미터(`max_tokens`, `top_p` 등)는 설정으로 분리하고 값은 구현 시 결정한다.

## 5. 처리 규칙 [확정]
| 상황 | 규칙 |
|---|---|
| 스트리밍 | SSE `data:` 줄을 파싱, `[DONE]`에서 종료, 조각 단위로 UI에 반영 |
| 생성 취소 | `AbortController`. 취소된 답변은 "취소됨"으로 표시하고 출처 검증·판정·피드백 대상에서 제외. 부분 텍스트는 보존 여부를 UI 규칙에 따른다 |
| 연결 실패 | 네트워크 오류·타임아웃·터널 종료·401·404를 구분해 메시지 표시, 상태는 `connected/disconnected/checking`. 자동 무한 재시도 금지, 사용자가 재시도 |
| 스트림 중 끊김 | 부분 응답을 `incomplete`로 표시, 판정 제외 |
| 판정 실패 | JSON 파싱 실패 시 1회 재시도 → 실패하면 `judge_error`로 기록하고 답변 표시는 유지. 판정 실패를 정답/오답으로 간주하지 않는다 |
| 타임아웃 값 | 연결 테스트·생성·판정 각각 설정값 [실험] |

## 6. 환경 검증 결과 (2026-12-03)
검증 방법: Windows에서 `curl`로 순차 호출. 대상은 강의용 Colab 서버(서버 버전 `vllm-0.34.0`, 주소는 기록하지 않음 → `<NGROK_URL>`). 키는 자리표시자 `local`만 사용했고 저장하지 않았다.
**브라우저에서는 실행하지 않았다.** 브라우저 동작이 필요한 항목은 "미확인"으로 남긴다. 시간은 1회 측정값이며 통계가 아니다.

| # | 항목 | 결과 | HTTP | 시간 | 비고 |
|---|---|---|---|---|---|
| 1 | `GET /models` | **성공** | 200 | 0.38s | 모델 ID `cyankiwi/Qwen3.5-4B-AWQ-4bit`, `max_model_len` 100000. 예상 모델명과 일치 |
| 2 | 한국어 답변 생성 | **성공 (조건부)** | 200 | thinking 기본: 9.8s / thinking 끄기: 1.4s | 기본 상태에서는 사고 과정이 `message.reasoning`에 영어로 출력되고 `content`가 `null`이다(400토큰에서 `finish_reason: length`). thinking을 끄면 한국어 `content`가 정상 반환 |
| 3 | 스트리밍·정상 종료 | **성공** | 200 | 첫 바이트 0.46s, 전체 5.7s | `delta.content` 청크 298개, 마지막 `finish_reason` 후 `data: [DONE]` 1회. 첫 바이트가 버퍼링 없이 도착 |
| 4 | 스트리밍 취소 | **부분 성공** | 200 | 1.5s에 클라이언트 중단 | 중단 전 60청크 수신, `[DONE]` 없음. 이후 `/models` 200(0.44s)으로 서버 정상. **서버 측 생성 중단(GPU 해제)은 확인하지 못함.** 브라우저 `AbortController`는 미확인 |
| 5 | `response_format: json_object` | **성공** | 200 | 3.5s | JSON 요청 프롬프트에서 유효 JSON 반환. JSON을 요청하지 않은 프롬프트에서도 `{}` 반환(0.54s)하여 형식이 강제되는 것으로 보임. `json_schema` 모드는 시험하지 않음(미확인) |
| 6 | `chat_template_kwargs.enable_thinking=false` | **성공** | 200 | 1.4s | `reasoning: null`, `reasoning_tokens: 0`. **thinking은 기본 ON**이므로 생성·판정 요청 모두 이 옵션 필요 |
| 7 | `ngrok-skip-browser-warning` | **성공 (curl로 브라우저 UA 시뮬레이션)** | 200 | 0.37s | 브라우저 UA + 헤더 없음 → `text/html`(ngrok 경고 페이지, 0.13s). 헤더 있음 → JSON. 기본 curl UA는 경고 없이 통과. 실제 브라우저는 미확인 |
| 8 | CORS preflight | **성공 (curl)** | 200 | 0.37s | `Access-Control-Allow-Origin: *`, Methods에 POST·OPTIONS, 요청한 헤더(`content-type`, `authorization`, `ngrok-skip-browser-warning`) 허용, Max-Age 600. 실제 GitHub Pages 브라우저 호출은 미확인 |
| 9a | 잘못된 모델명 | **오류 정상 처리** | 404 | 0.38s | `{"error":{"type":"NotFoundError","param":"model","code":404,...}}`. 메시지에 유효 모델명 표시 |
| 9b | 잘못된 API 키 | **인증 없음** | 200 | 0.37s | 틀린 키도 정상 응답 |
| 9c | Authorization 헤더 없음 | **인증 없음** | 200 | 0.37s | 헤더 없이도 정상 응답 |
| 9d | 없는 경로 | 확인 | 404 | – | `{"detail":"Not Found"}` |
| 10 | 응답 시간 | 위 표 참조 | – | – | `/models` ≈0.4s, 첫 토큰 ≈0.45s, 짧은 비사고 생성 ≈1.4s |

### 발견 사항
1. **thinking은 기본 ON.** `enable_thinking=false` 없이는 `content`가 비고 `reasoning`만 채워질 수 있다. 모든 생성·판정 요청에 `chat_template_kwargs: {"enable_thinking": false}`를 기본 포함한다. 응답 파서는 `content`가 `null`이면 오류로 처리하고 `reasoning`을 답변으로 쓰지 않는다.
2. **인증 없음, CORS 전체 허용.** 이 서버는 URL을 아는 누구나 호출할 수 있고 어떤 origin에서도 호출된다. 강의용 임시 환경으로만 사용하며 **공개 서비스 운영에 사용하지 않는다.** 공개 시 §8(서버 측 접근 제어, 경로 제한, 요청량 제한, origin 제한)을 적용해야 한다.
3. `response_format`이 지원되므로 판정은 `json_object` 모드를 기본으로 하되, 파싱 실패 처리 규칙(§5)은 유지한다.
4. 이 서버는 키를 검증하지 않으므로 앱의 "API 키" 입력은 인증 서버로 교체할 때를 위한 것이다. 이 환경에서는 `Bearer local`로 충분하다.

### 아직 미확인
- 실제 브라우저에서의 CORS·ngrok 경고·SSE·`AbortController` 동작 (앱 구현 후 또는 GitHub Pages 배포 후 확인)
- 취소 시 서버 측 요청 중단
- `json_schema` 모드, 동시 요청 성능, 긴 컨텍스트(수천 토큰) 응답 시간
- `--api-key` 설정 시 동작 (이 서버에는 설정되어 있지 않음)
- 서버 시작 시 AWQ 모델 로드·메모리 호환성은 이 검증 범위 밖 (서버가 이미 실행 중이었음)

## 7. 교체 가능성 [확정]
`ChatClient` 인터페이스(§9) 뒤에 구현하여 LLM 호출 접점을 `api` 모듈 하나로 한정한다. 다른 OpenAI 호환 서버는 Base URL·모델명 변경으로 사용 가능해야 한다.

## 8. 노출 시 보안 [확정]
외부 공개 시 서버 측 접근 제어, 허용 경로 제한(`/v1/models`, `/v1/chat/completions`), 요청량 제한을 적용한다. 구체 구현은 `deployment.md`.

## 9. 클라이언트 구조 (A-6) [구현됨, 모의 테스트 검증]
`src/api/` — 검색·임베딩·프롬프트·UI와 독립. 네트워크 접점은 이 폴더 하나뿐이다.
| 파일 | 역할 |
|---|---|
| `client.ts` | `ChatClient` 인터페이스와 결과 타입(`ApiMetrics`, `StreamResult`, `ConnectionCheck` 등) |
| `openaiClient.ts` | OpenAI 호환 구현(vLLM 기본). `createOpenAiClient(cfg)` |
| `options.ts` | 설정 해석(`createApiClientConfig`), 헤더·본문 빌더, 외부 전송 요약(`describeOutbound`), `fetch` 주입 타입 |
| `http.ts` | 호출 단위 취소·무활동 타임아웃(`Call`), fetch 오류·HTML 응답 분류 |
| `sse.ts` | SSE 파서(UTF-8 안전, 청크/이벤트 경계 분리) |
| `errors.ts` | `ApiError` 모델, 키 제거(`redact`), HTTP 상태 분류 |
| `config/api.defaults.json`, `config/api.profiles.json` | 기본값(temperature, maxTokens, 타임아웃 등)과 서버 프로필(vllm, openai-compatible) |

- 주소·모델명·키는 설정에서만 온다(코드에 ngrok 주소·모델명 하드코딩 없음). 기본 모델명은 설정 파일의 기본값일 뿐이다.
- 서버별 호환 설정은 프로필로 분리한다. 프로필이 지원하지 않는 옵션(`chat_template_kwargs`, `response_format`, `stream_options`)은 보내지 않으며, 필요한데 지원하지 않으면 `invalid_options`로 원인을 알린다. 추가 옵션은 `extraBody`로 병합한다(`model`/`messages`/`stream` 덮어쓰기 금지).
- `ngrok-skip-browser-warning: true`는 기본 `auto`: ngrok 도메인에만 붙인다(다른 서버에 불필요한 CORS preflight 방지).
- `GET /models`는 `Content-Type`을 보내지 않는다.
- 기능: `listModels`, `checkConnection`(모델 존재 확인, throw 없음), `complete`, `streamEvents`/`streamChatResult`/`streamChat`, `completeJson`/`completeJsonResult`. 모두 `AbortSignal`과 호출별 `timeoutMs`를 받는다.
- 메트릭: 총 시간, 첫 토큰 시간(스트리밍), HTTP 상태, 모델, `finish_reason`, 토큰 사용량. 서버가 주지 않으면 `null`(미확인)이며 추정하지 않는다. 실패한 `complete`/`completeJson` 호출의 메트릭은 `ApiError`에 담기지 않는다(`checkConnection`과 스트리밍 결과에는 실패 시에도 포함).

### 9.1 Qwen3.5 호환
기본 요청에 `chat_template_kwargs.enable_thinking=false`, temperature 0(생성·판정 모두 초기 후보, 결정성을 가정하지 않음)을 넣는다. `content`가 비면 `empty_response`(reasoning만 있으면 설정 안내). reasoning(`reasoning_content`/`reasoning`)은 답변과 분리해 `reasoning`에만 담는다.

### 9.2 스트리밍
`fetch` 본문을 `TextDecoder(stream)`로 디코딩해 SSE 이벤트로 나누고 `choices[0].delta.content`를 텍스트 이벤트로 낸다. `[DONE]`이 정상 종료이며, `finish_reason`만 받고 끊긴 경우는 완료로 보되 `doneSeen=false`로 기록한다. 둘 다 없이 끊기면 `stream_interrupted`. 오류·취소·타임아웃은 `end` 이벤트의 `result.error`로 전달하며 **이미 받은 텍스트는 보존**한다. 타임아웃은 청크 수신 때마다 재시작하는 무활동 시간이다. 텍스트를 한 글자라도 전달한 뒤에는 자동 재시도하지 않는다(재시도는 호출자가 결정).
사용자 취소는 클라이언트 쪽 요청·읽기만 중단한다. **서버 쪽 생성이 즉시 멈추는지는 확인되지 않았다**([미확인]).

### 9.3 JSON 응답
`stream:false`, `response_format:{"type":"json_object"}`(프로필이 지원할 때), judge temperature. 순서: HTTP/오류 본문 → `content` 비어 있음(`empty_response`) → `finish_reason=length`(`truncated`) → JSON 파싱(`parse_error`, 객체가 아니면 `parse_error`). "서버가 JSON 객체 모드를 지원함"과 "판정 스키마를 지켰는가"는 다르며, 후자(도메인 규칙·스키마 검증)는 `evaluation.md` §9.2·§9.4(A-10 구현)에서 다룬다.

### 9.4 오류 모델
`ApiError{code, status, detail, param, hint, retryAfterMs, retryable}`. 코드: `invalid_url`, `invalid_options`, `network`, `auth`(401/403), `not_found`(404, 모델/경로 구분), `bad_request`(400, 미지원 옵션 안내), `rate_limited`(429, Retry-After), `server_error`(5xx·SSE error 이벤트), `http_error`, `timeout`, `aborted`, `unexpected_content`(HTML 등), `stream_interrupted`, `parse_error`, `empty_response`, `truncated`. 서버 메시지는 `redact`로 키·Bearer·`sk-…`·쿼리 문자열을 제거하고 300자로 줄인다. 오류에는 요청 본문·헤더·HTML 원문을 넣지 않는다. 브라우저는 CORS 차단과 연결 실패를 구분하지 못해 둘 다 `network`로 나타난다.

### 9.5 보안 점검(구현 기준)
키는 `Authorization` 헤더로만 전송, 저장소·로그·오류에 없음(테스트로 확인). `describeOutbound`가 전송 호스트·헤더 이름·본문 필드를 값 없이 요약한다. 질문과 근거 문장이 입력한 서버로 전송됨을 설정 화면에 고지하는 UI는 A-7 이후 과제다. 기존 인증 없는 공개 실습 서버는 그대로 쓰지 않으며, 실서버 검증은 인증·접근 제어가 있는 환경에서만 한다.

## 10. A-6 검증 상태 (2026-12-03)
- **모의(mock) 검증 완료**: 모델 목록, 정상 답변, 스트리밍, 한글 UTF-8 분할(모든 바이트 위치), 여러 SSE 이벤트 한 청크, reasoning만/content null, `[DONE]`, 스트림 중단·오류 시 텍스트 보존, 사용자 취소, 타임아웃, JSON 정상/비정상/잘림, HTTP 오류 분류, ngrok HTML 응답, 키 유출 방지, 재시도 없음.
- **실서버 Node 검증 (`check:api --practice`, 강의용 인증 없는 서버, 2026-12-03)**: 통과 6, 실패 0, 미적용 1.
  - 미적용: 접근 제어(서버가 인증을 요구하지 않음 — 성공으로 보지 않음)
  - 통과: 연결·모델 목록(모델 1개, 선택 모델 존재, 369ms), 한국어 답변(finish=stop, reasoning 없음, 383ms, 토큰 30), 스트리밍(107조각, `[DONE]` 수신, 첫 토큰 279ms, 총 2125ms), JSON 응답(`json_object` 파싱 성공, 492ms), 클라이언트 취소(aborted, 받은 텍스트 5자 보존), 없는 모델명 404 → `not_found`
  - 이 결과는 Node 환경이라 **브라우저 CORS·ngrok 경고 헤더 적용은 검증하지 않았다.**
- **실서버 브라우저 검증 (`dev/api-check.html` 실습 모드, 같은 서버, 2026-12-03)**: 통과 5, 실패 0, 미적용 1.
  - 미적용: 접근 제어(인증 요구 없음)
  - 통과: 연결·모델 조회(브라우저 CORS 통과, `ngrok-skip-browser-warning` 헤더 적용 상태에서 JSON 응답, 348ms), 한국어 답변(767ms), 브라우저 fetch 스트리밍(13조각, `[DONE]` 수신, 첫 토큰 321ms), JSON 응답, `AbortController` 취소(받은 텍스트 4자 보존)
  - 헤더 없이 ngrok 경고 페이지가 실제로 차단하는지는 이번 점검에서 비교하지 않았다([미확인]).
- **미확인**: 취소 시 서버 쪽 생성 중단(vLLM 로그 확인 필요), 인증 서버(`--api-key`)에서의 동작, 스키마 준수 여부(A-10). 인증이 없는 서버이므로 인증 보안 검증은 통과한 적이 없다.

### 10.1 검증 도구 모드 (check:api, dev/api-check.html)
- **기본(보안 검증)**: 키 없는 요청이 401/403으로 거부되지 않으면 실패로 기록하고 나머지 점검을 중단한다.
- **실습 모드**(`npm run check:api -- --practice` 또는 `MANUAL_AI_PRACTICE_MODE=1`, 브라우저는 체크박스): 인증 없는 강의용 서버 전용. 사용자가 명시적으로 선택했을 때만 보안 경고를 표시하고 나머지 기능 점검(모델 조회, 한국어 답변, 스트리밍, JSON 응답, 생성 취소, 브라우저에서는 CORS 포함)을 계속한다. 키는 `local`을 쓴다. 인증 항목은 성공이 아니라 **미적용**으로 기록하며, 실습 모드 결과는 인증 보안 검증을 대체하지 않는다.
- **제한사항**: 인증 없는 서버(§6 발견 사항 2)는 강의용 임시 환경에서만 사용한다. 공개 서비스 운영에는 인증(`--api-key` 또는 프록시 접근 제어), 경로·origin·요청량 제한이 필요하다(§8).

