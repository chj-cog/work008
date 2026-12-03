# embedding.md — 임베딩 모듈·벡터스토어 생성

상태 표기: **[확정]** 요구사항 / **[실험]** 실험으로 결정 / **[미확인]** 실제 환경 검증 전. 데이터 필드는 `data.md`, 검색 설정은 `rag.md`가 단일 출처다.

## 1. 구현 상태 (A-4)
| 구분 | 상태 |
|---|---|
| 임베딩 모듈(Node·브라우저 공용 코어), 벡터스토어 생성 스크립트, 점검 스크립트, 브라우저 질문 임베딩 | **구현·검증 완료 (가상 fixture 기준)** |
| **운영 벡터스토어 생성** (`public/data/vectors.json`) | **미실시** — 운영 청크(A-3)가 없다. 운영 데이터는 여전히 비어 있다(`meta: null`). A-1 → A-3 완료 후 `embed:docs`로 생성한다 |

## 2. 모델·설정 [확정: 모델 / 실험: 접두어·토큰 한도·제목 사용]
- 모델: `onnx-community/embeddinggemma-300m-ONNX`, **revision `5090578d9565bb06545b4552f76e6bc2c93e4a66`** (설정 파일이 URL을 revision에 고정). 라이선스 `gemma`(<https://ai.google.dev/gemma/terms>), gated 아님. **재배포 조건은 배포 단계(A-11)에서 재확인한다 [미확인].**
- 양자화: `model_no_gather_q4.onnx` + `model_no_gather_q4.onnx_data` (q4, 외부 데이터 방식). fp16은 모델 활성값 문제로 쓰지 않는다.
- 차원 768. L2 정규화 true. 최대 토큰 512(초과 시 앞부분 + 마지막 EOS 유지, 잘린 청크는 보고).
- 접두어(공식 권장): 질문 `task: search result | query: `, 문서 `title: none | text: `. 문서 제목을 쓰는 모드(`documentTitleMode: docTitle`)는 설정으로 켤 수 있으며 효과는 **[실험]**.
- 토크나이저: `@huggingface/tokenizers` 0.2.0 (BOS=2, EOS=1 자동 추가). 런타임: `onnxruntime-web` 1.31.1 **WASM**, `numThreads 1` (GitHub Pages는 COOP/COEP 헤더를 줄 수 없어 멀티스레드 불가).
- 모든 값은 `app/src/config/embedding.config.json` 한 곳에 있고, 파일별 크기·sha256도 여기에 있다. Node와 브라우저가 같은 설정·같은 코어(`EmbeddingEngine`)·같은 ORT 엔진을 쓴다.

### 풀링·출력 선택 (강의의 mean pooling과 다른 점)
- ONNX 그래프 출력은 `last_hidden_state`와 `sentence_embedding`. **`sentence_embedding`이 공식 권장 출력**이다(내부에서 mean pooling + Dense 2층 + 정규화가 이미 적용됨).
- `last_hidden_state`를 수동으로 attention_mask 평균 풀링하면 **다른 벡터 공간**이 된다(두 출력 간 cosine ≈ 0). 그래서 기본은 `sentence_embedding`, 수동 평균 풀링(`output: mean_pooling`)은 선택 모드로만 남겼다. 모드는 `vectors.json`의 `meta.processing.output`에 기록되어 문서·질문 불일치를 막는다.
- 확인 근거: 모델 README 예시 유사도 `[0.3011, 0.6359, 0.4930, 0.4889]` vs 본 구성(q4) `[0.3326, 0.6370, 0.5132, 0.5080]` — 순위 동일, 값은 양자화 차이.
- `rag.md`의 `similarityThreshold 0.55`는 모델 의존 값이다. 이 모델에서 유사 문장 쌍이 0.59~0.64, 무관 쌍이 0.15 수준이었으므로 **임계값은 청크가 생긴 뒤 평가 질문으로 실험해 정한다 [실험]**.

## 3. 구성 요소
```
src/embedding/
  config.ts          설정 검증·로드, 파일 URL, 접두어, meta 생성, checkMetaCompatibility
  tokenize.ts        토큰화 + 길이 제한      math.ts  L2·평균 풀링·코사인·차원/NaN/Inf/norm 검사, EmbeddingError
  engine.ts          공통 코어(EmbeddingEngine)  — tokenizer·runner 주입, 환경 독립
  ort.ts             onnxruntime-web 구현(Node·브라우저 공용)
  vectorStoreBuilder.ts  청크 → VectorStore (하나라도 실패하면 예외)
  browser/           BrowserEmbedder(지연 로딩·캐시·진행률·재시도), runtime(wasm URL), useEmbedderState 훅
src/data/manifestBuilder.ts   실제 데이터로 manifest 계산
scripts/lib/nodeModel.ts      모델 다운로드(.model-cache, 크기·sha256 검증)·Node 로더
scripts/lib/embedDocs.ts      생성 파이프라인(테스트 가능한 코어)
scripts/embed-docs.ts · check-embedding.ts · run-real-tests.ts
dev/embedding-check.html      브라우저 점검 하니스(개발 전용, 빌드 입력 아님)
tests/fixtures/embedding-sentences.ts   가상 점검 문장(운영 데이터·번들과 분리)
```

## 4. 벡터스토어 생성 `npm run embed:docs`
```powershell
npm.cmd run embed:docs -- --products <products.json> --chunks <chunks.json> --out-dir <폴더> [--copy-sources] [--overwrite] [--manufacturers a,b] [--categories x,y] [--allow-production]
```
- 순서: ① 입력 읽기 ② **사전 검증**(형태·중복 ID·빈 본문·제품 참조·제조사/제품군) ③ 청크별 임베딩(진행률 출력, 768차원·L2·NaN/Inf 검사) ④ 최종 데이터셋 검증(벡터 누락/초과·`chunksHash`·manifest 개수) ⑤ **전부 성공했을 때만** `vectors.json` → `manifest.json` 순으로 임시 파일 → rename.
- 실패하면 아무 파일도 쓰지 않는다. 출력 폴더에 기존 `vectors.json`/`manifest.json`이 있으면 `--overwrite` 없이는 거부한다. **`public/data`는 `--allow-production` 없이 쓰지 않는다.**
- `vectors.json`의 `meta.processing`에 revision·양자화·파일명·출력 종류·최대 토큰·제목 모드 등이 기록된다. 질문 임베딩 설정과 다르면 `checkMetaCompatibility`가 사유를 돌려준다(앱은 벡터 검색을 끈다 — A-5에서 연결).
- 운영 데이터 생성 시: A-3 청크를 `app/public/data`에 두고 `--out-dir public/data --allow-production --overwrite`, 이어서 `npm run validate:data`.

## 5. 브라우저 질문 임베딩 (`BrowserEmbedder`)
- **지연 로딩**: 앱 시작·첫 화면에서는 모델·ORT를 받지 않는다(확인: 홈 화면 네트워크에 Hugging Face 요청 없음, 번들에 임베딩 코드 없음). 첫 `init()`/`embedQuery()` 때 받는다. ORT·토크나이저 코드는 동적 import 청크.
- **중복 방지**: `init()`은 멱등이며 모듈 싱글턴이라 React StrictMode의 이중 effect에도 다운로드·세션 생성이 1번이다.
- 다운로드 진행률(파일·바이트), 크기+sha256 검증(secure context), Cache API 저장(`manual-ai-embedding-<revision12>`), 손상된 캐시는 폐기 후 재다운로드, **Cache API를 못 써도 동작**(`cacheAvailable: false`).
- 실패 처리: `DOWNLOAD_FAILED` / `INTEGRITY_FAILED` / `LOAD_FAILED` → 상태 `error` + `retry()`. 빈 질문은 모델을 로드하지 않고 `EMPTY_INPUT`. 동시 요청은 직렬화.
- 상태 노출: `useEmbedderState()` (`status`·`progress`·`error`·`cacheAvailable`·`embedding`). **현재 UI에는 연결하지 않았다**(기존 화면 변경 없음) — A-9에서 연결.
- **Web Worker (A-5)**: 아래 §5.1. 앱 기본 공급자는 `getEmbedder()`(Worker 지원 시 Worker, 아니면 메인 스레드 `BrowserEmbedder`).

### 5.1 Web Worker 임베딩 (A-5)
- 구조: `worker/WorkerEmbedder.ts`(메인 스레드 클라이언트) ↔ `worker/embedding.worker.ts` → `worker/host.ts` → **기존 `BrowserEmbedder`**(다운로드·캐시·검증·엔진 코어 재사용, 재작성 없음). 규약은 `worker/protocol.ts`.
- 진행률·상태는 Worker가 `state` 메시지로 보내 메인 스레드가 `getState()/subscribe`로 노출한다(`BrowserEmbedder`와 같은 인터페이스).
- 요청마다 `id`를 부여해 동시 요청의 응답을 구분한다. `init()`은 멱등(진행 중 Promise 공유)이라 Worker·모델·ONNX 세션은 한 번만 만들어진다. Worker는 처음 필요할 때 만든다(지연 생성).
- 오류: Worker 안의 `EmbeddingError`는 코드와 함께 전달된다. Worker가 죽거나 `onerror`가 오면 대기 요청을 `WORKER_FAILED`로 실패시키고 Worker를 폐기하며, `retry()`/다음 `init()`이 새 Worker를 만든다. 폐기된 Worker의 늦은 메시지는 무시한다. `dispose()`는 세션 해제 + Worker 종료.
- 빌드: Vite 기본 설정으로 Worker 번들(127 KB)이 생성된다(`worker.format` 변경 불필요).
- **검증 결과 (2026-12-03, 인앱 브라우저)** — 메인 스레드 정지 시간(타이머 최대 지연), 8문장 순차 임베딩:

| 모드 | 모델 로드(init) 중 | 문장 임베딩 중 | 긴 문장(약 360자) 1건 |
|---|---|---|---|
| 메인 스레드 | **≈ 500 ms 정지** | **≈ 7.4 s 정지**(UI 완전 멈춤) | 3.3 s 동안 타이머 0회 실행 |
| **Worker** | ≈ 1~2 ms | ≈ 1~2 ms | 3.1 s 동안 최대 7 ms 지연 |

  Worker 벡터를 Node 벡터와 비교: 8문장 **cosine 1.000000**(기준 ≥ 0.99), 유사도 값은 메인 스레드·Node와 동일. 개발 서버와 **프로덕션 번들** 모두 동작(프로덕션 첫 로드: 다운로드 8.6 s, `initAttempts 1`·`sessionCreations 1`·파일별 fetch 1회·Worker 1개; 개발 서버 StrictMode 마운트 2회에서도 Worker 1개). 임베딩 자체 시간은 변하지 않는다(문장당 0.8~1.1 s) — Worker는 UI 정지를 없앨 뿐 속도를 높이지 않는다.
- 단위 테스트(`tests/embedding.worker.test.ts`, 가짜 Worker + 실제 `BrowserEmbedder` 로직): 12개 — 지연 생성, 동일 입력 결과 일치, 동시 요청·id, 진행률 전달, 오류 코드 전달·재시도, Worker 충돌 복구, 늦은 메시지 무시, 빈 질문, dispose, 직렬화 가능성.
- 미확인: Firefox/Safari의 module Worker·Cache API(Worker 안), 모바일 메모리·시간, 비보안 컨텍스트(http, localhost 제외)에서 Worker 안 `crypto.subtle` 동작. Worker 생성 자체가 실패하는 환경(예: 정책 차단)은 `getEmbedder()`가 `Worker` 존재 여부만 보므로 `WORKER_FAILED`로 표면화되며 메인 스레드 자동 대체는 구현하지 않았다.

## 6. 검증 결과 (2026-12-03, Windows 11)

### 6.1 실제 모델 — 통합 검증
| 항목 | 결과 |
|---|---|
| 모델 파일 | 4개 파일 합계 **216,638,226 B (≈206.6 MiB)** — onnx_data 194,628,608 B, tokenizer.json 20,323,312 B, tokenizer_config 1,156,830 B, onnx 529,476 B. 크기·sha256 일치 확인 |
| ORT WASM 자산 | 14.8 MB(gzip 3.9 MB), 지연 청크 110 KB — 번들 포함 확인 (배포 크기 영향은 A-11에서 재확인) |
| Node 로드 시간 | 캐시된 파일 기준 약 1.4 s |
| 브라우저 로드 시간 | 첫 로드(다운로드 포함) **7.1~8.8 s**, 캐시 적중 후 **1.1 s** (사용 저장소 ≈ 207 MB) |
| 임베딩 시간(문장당) | Node 평균 **1.1 s**(최대 1.25 s), 브라우저 0.8~1.1 s (단일 스레드 WASM, 짧은 문장) |
| 출력 검사 | 8개 문장 모두 768차원, L2 norm 1.000000, NaN/Inf 없음 |
| 의미 검사 | 유사 0.640 > 무관 0.150, 영어+가상 오류코드 0.594, 동일 문장 1.000000 |
| **Node ↔ 브라우저** | 8개 문장 **cosine 1.000000** (기준 ≥ 0.99). 개발 서버·프로덕션 번들 두 경우 모두 유사도 값 동일 |
| 캐시 | 2회차 로드 `cacheHits 4`, 네트워크 요청 0, 무캐시 모드(`nocache=1`)도 정상 |
| 중복 초기화 | StrictMode 마운트 2회에도 `initAttempts 1`, `sessionCreations 1`, 파일별 fetch 1회 |
| 브라우저에서 HF 다운로드 | Hugging Face `resolve` → CDN 리다이렉트가 **CORS 문제 없이 동작** (이전 [미확인] 해소) |
| 실제 문서 임베딩 | 가상 fixture 청크 2개를 `embedDocs`로 임시 폴더에 생성 → `validateDataset` 통과. 빈 운영 데이터(0개)도 Node CLI로 임시 폴더에 생성·manifest 일치 확인 |

### 6.2 단위 테스트 (mock — 실제 모델 아님)
- 기존 86개 유지 + 신규 50개 = **136개 통과** (`npm test`). 실제 모델 통합 테스트 3개는 `npm run test:real`(`MANUAL_AI_REAL_MODEL=1`)에서만 실행되며 **통과**했다.
- 신규: `embedding.core.test.ts`(풀링·정규화·토큰 제한·엔진·meta 호환·빌더), `embedding.browser.test.ts`(가짜 fetch/Cache/런타임: 지연 로딩, 중복 방지, 캐시 적중·손상·불가·용량 부족, 다운로드/무결성/런타임 실패와 재시도, 빈 질문, 직렬화, dispose), `embedDocs.test.ts`(임시 폴더: 성공·운영 폴더 거부·덮어쓰기 거부·중복/빈 본문/미지 제품 참조·허용 목록·중간 실패 시 미작성·깨진 JSON·빈 청크).
- `typecheck`, `lint`, `build`(홈 번들 242 KB, 임베딩 코드 미포함), `validate:data`(운영 데이터 0/0/0) 모두 통과.

### 6.3 검증하지 못한 것 / 한계
- **운영 벡터스토어는 만들지 않았다**(청크 없음). 실제 매뉴얼 청크로 한 임베딩 품질·임계값은 미검증 [실험].
- ~~임베딩이 메인 스레드에서 실행된다~~ → **A-5에서 Web Worker로 해결**(§5.1). 단, 문장당 0.8~1.1 s의 임베딩 시간 자체는 그대로다.
- 모바일 브라우저·저사양 기기의 메모리·시간, 다른 브라우저(Firefox/Safari)의 Cache API·WASM 동작은 확인하지 않았다 (인앱 브라우저 한 종류만).
- 실제 오류 코드·긴 청크(512 토큰 근처)의 시간은 측정하지 않았다(가상 문장 8개).
- 모델 다운로드는 Hugging Face에 의존한다. 장애·차단 시 앱은 `DOWNLOAD_FAILED`로 알리지만 대체 미러는 없다.
- Gemma 라이선스의 재배포·표기 의무는 A-11에서 재확인.

## 7. 다음 단계 준비도
- **A-5(검색)**: `EmbeddingProvider.embedQuery`, `checkMetaCompatibility`, `useEmbedderState`가 준비되어 있다. 벡터는 L2 정규화되어 있으므로 코사인 = 내적.
- **A-3 → 운영 임베딩**: 청크 확정 후 §4 명령 한 줄로 생성 가능. 청크 텍스트에 제목을 쓸지(`docTitle` 모드)는 평가 후 결정.

## 7. 초안(draft) 모드 `--draft` (개발 전용)
`npm run embed:docs -- --draft …`는 기존 validators의 draft 모드로 사전·최종 검증을 한다(reuse가 `summary_ok`가 아니거나 적용 미확인인 청크 허용, 그 외 형태·참조·벡터·해시 검증은 동일). 공개 모드 기본값은 바뀌지 않았고, 초안 모드는 `--allow-production`이 있어도 `public/data`에 쓰지 않는다. 용도: 비공개 개발 데이터(`app/drafts/web-research`, `docs/deployment.md`). 2026-12-03 실제 생성: 청크 41개 → 벡터 41개(768차원, revision `5090578d`, q4, `sentence_embedding`, 잘린 청크 없음).
