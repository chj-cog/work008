# architecture.md — 시스템 구조

## 구성
```
브라우저 (GitHub Pages, React/TS)
 ├─ retrieval  : 임베딩(EmbeddingGemma 300M, ONNX Runtime) · 필터 · 코사인 · BM25
 ├─ generation : 프롬프트 조립 · 출처 검증
 ├─ api        : OpenAI 호환 클라이언트 (유일한 LLM 접점)
 ├─ evaluation : 프로그램 검증 · LLM Judge · 저장 · 집계 · 비교 실험 (구현됨, A-10)
 ├─ storage    : IndexedDB
 └─ ui         : 페이지/컴포넌트
        │ HTTPS
   ngrok 터널 ──► Colab: vLLM (포트 8010, Qwen3.5-4B-AWQ-4bit)
```
별도 RAG 백엔드 없음. 벡터스토어는 정적 JSON으로 함께 배포.

## 폴더 구조
저장소 루트는 `manual-ai/`이며 문서(`PRD.md`, `CLAUDE.md`, `PLAN.md`, `docs/`)는 루트에, 애플리케이션은 `app/`에 둔다.

### A-2에서 구현된 구조 (`app/`)
```
app/
  public/data/        products.json, chunks.json, vectors.json, manifest.json (운영 데이터, 현재 빈 상태)
  src/
    types/            제품·청크·벡터스토어·manifest·대화·판정·피드백·API 설정·검증 결과 타입
    data/             hash(chunksHash), loader(manifest 기반 로드), validators/(형태·상호 연결·레코드 검증)
    products/         productId 규칙, 카탈로그 조회(지원 상태별 분류)
    config/           retrieval/prompt/api/data 설정 JSON + 검증·로더 (설정과 코드 분리)
    api/              settings(주소 정규화·검증), client(ChatClient 인터페이스·결과 타입), openaiClient(OpenAI 호환 구현), options·http·sse·errors (docs/api.md §9)
    storage/          설정 저장소(localStorage), kv(IndexedDB·메모리 키-값 DB), appStores(등록 제품·대화/메시지·피드백, 화이트리스트 저장·손상 레코드 건너뛰기)
    chat/             controller(RagService.ask 연결·취소·세대 번호로 늦은 콜백 무시·저장), safeDisplay(안전 표시 계약 순수 함수), stateMessages(상태 안내), ragFactory(RagService 조립)
    embedding/        공통 코어·ONNX(WASM) 구현·벡터스토어 빌더·browser/(지연 로딩 BrowserEmbedder) — `embedding.md`
    retrieval/        제품 필터·벡터·BM25·RRF·RetrievalService·상태/결과 타입 (docs/rag.md §4.1, §11)
    generation/       RagService(검색→근거 선택→프롬프트→생성→인용 검증), context(한도·중복 제거), evidence, promptBuilder, citations(legacy·explicit 규격), conditions·quantity(필수 조건 검증), safetyDelivery(최종 답변·스트리밍 정책), responseTag (docs/rag.md §13, §13.13, §13.14)
    prompts/          프롬프트 템플릿 JSON(answer.v1) + 레지스트리·검증 — 문구와 코드 분리, 버전 교체 가능
    evaluation/       types · verdictSchema(Judge 스키마 검증·편향 기록) · judgePrompt + prompts/judge.v1.json · judge(LlmJudge, ChatClient JSON 재사용) · judgeClient · program(프로그램 검증·레코드/Judge 입력 생성) · store(`evaluations` 스토어) · aggregate(집계·필터) · service(사용자/개발 모드 평가·사람 평가) · experiment(단일 변수 비교 실험) — docs/evaluation.md §9
    feedback/         피드백 저장소 인터페이스 (구현은 storage/appStores)
    ui/               HomePage, SettingsPage, 공통 컴포넌트, chat/(ChatApp·ProductPanel·ChatPanel·MessageView·EvidencePanel), eval/(EvalDashboard·EvalDashboardView·ReviewPanel·evalLabels)
    config/           (위 설정 외) app.config.json — 앱 전용 기본 생성 설정(answer.v3·whole_chunk·block·enforce), 실험 기준선 prompt.config.json은 그대로
  scripts/            validate-data.ts · embed-docs.ts · check-embedding.ts · check-retrieval.ts · compare-retrieval.ts · lib/ (npm run validate:data / embed:docs / check:embedding / check:retrieval / compare:retrieval / eval:experiment / test:real)
  dev/                embedding-check.html · api-check.html · chat-dev.html(가상 데이터 챗봇 하니스) — 개발 전용, 빌드 입력 아님
  tests/              *.test.ts(x) + fixtures/ (가상 제조사 테스트 전용 데이터, 번들·public과 분리)
```

### 이후 단계에서 추가
```
app/src/prompts/      프롬프트 템플릿 (코드와 분리, A-8 구현됨)
colab/                vLLM + ngrok 노트북 (A-7)
eval/                 questions.json(운영 데이터 확보 후), rubric.md (A-10 잔여)
app/drafts/           비공개 작업 초안 — 커밋 금지(.gitignore), data.md 이용 규칙 참조
```

## 모듈 규칙
- 모듈 간 의존은 `types`를 통해서만, 순환 의존 금지. (현재 예외: `config`와 `api`가 검증 헬퍼 `data/validators/primitives`를 공유한다.)
- 테스트 fixture는 `app/tests/fixtures/`에만 두며 `src/`·`public/`에서 가져오지 않는다 (`tests/publicData.test.ts`가 검사).
- `ui`는 `api`/`retrieval`/`storage`를 직접 구현하지 않고 호출만 한다.
- 임베딩은 웹 워커에서 실행해 UI를 막지 않는다. **[구현됨, A-5]** `WorkerEmbedder`(`getEmbedder()` 기본값)가 Worker에서 `BrowserEmbedder`를 구동한다. `docs/embedding.md` §5.1.
- 외부 서비스 의존은 `api` 모듈에 한정한다.
