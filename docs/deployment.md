# deployment.md — 배포 및 검증 방법

## 웹앱 (GitHub Pages)
- Vite `base`를 저장소 이름으로 설정. 라우팅은 HashRouter 사용(Pages 새로고침 404 방지).
- GitHub Actions: install → lint/typecheck → Vitest → build → Pages 배포.
- 정적 데이터(`public/data`)와 임베딩 모델 파일 경로는 `base` 기준 상대 경로.
- 임베딩 모델(ONNX) 용량·캐시 전략을 확인하고 필요 시 외부 호스팅/lazy load.

## Colab 실행 절차 (`colab/`)
1. GPU 런타임 선택 → 2. vLLM 설치 및 모델 로드(포트 8010) → 3. ngrok 토큰 입력(Secrets) 후 터널 생성 → 4. HTTPS 주소 + `/v1`을 앱 설정에 입력 → 5. 연결 테스트.
- 런타임/터널 종료 시 주소가 바뀌므로 앱 설정에서 재입력.

## 보안 체크
- 저장소/번들에 API 키·ngrok 토큰 없음 (`git grep`, 번들 검색으로 확인).
- 공개 노출 시: 서버 측 API 키, 허용 경로만 허용, 요청량 제한, CORS origin 제한 (경로·정책 정의는 `api.md` §8). CORS·키 동작은 `api.md` §6 검증 전까지 [미확인].
- 문서·노트북에 실제 키/토큰/터널 주소를 남기지 않는다.
- Colab·ngrok 이용 정책 범위 내 사용.

## 검증
- 로컬: 단위 테스트, Playwright e2e(모의 API 서버 사용).
- 배포 후: 실제 Pages URL에서 수용 기준(PRD 12) 재검증, 평가 24문항 재실행.
- 결과를 `eval/results/`와 README에 기록.

## 데모 모드 (가상 데이터, 2026-12-03)
- 별도 진입점 `app/demo/demo.html`(배포 후 `<Pages URL>/demo/demo.html`). 가상 제품(testco)·모의 LLM·가짜 임베더·모의 Judge로 챗 UI와 평가 화면을 보여 주는 용도이며, 실제 제품 정보·실제 AI 답변·실제 품질이 아니다.
- 저장소는 IndexedDB `manual-ai-demo`로 운영 데이터와 분리. 운영 화면(`index.html`)은 지원 제품이 없을 때 "데이터 준비 중"과 데모 링크만 표시한다.
- 가상 데이터는 데모 청크(`demo-*.js`)에만 포함되고 운영 메인 청크에는 없다. 운영 데이터가 준비되면 데모 링크를 제거한다.
- 한계: 모의 답변이라 실제 LLM 연동·검색 품질은 검증되지 않음(데모에서 API 설정은 동작하지 않음).

## 웹 자료 개발용 데이터 (비공개 초안, 2026-12-03) [개발 전용·미검증]
웹에서 수집한 LG 3개 모델(F9WKBC·S836MTE032·FQ17V8WWBN)의 중간 스키마 자료를 **개발용으로만** 연결한다. 공개 저장소·`public/data`·배포 번들에 들어가지 않는다.
- 위치: `app/drafts/web-research/`(`.gitignore`의 `app/drafts/`). 구성: `source/`(입력 원본 복사본, 수정 없음) · `out/`(products·chunks·vectors·manifest) · `provenance.json` · `excluded.json` · `eval-seeds.json` · `id-map.json` · `results/`(검색 점검 결과).
- 재생성(순서 고정):
  1. `npm.cmd run convert:web-research -- --input <web_mock_dataset.json·evaluation_seeds.json이 있는 폴더> [--overwrite]`
  2. `npm.cmd run embed:docs -- --draft --products drafts/web-research/out/products.json --chunks drafts/web-research/out/chunks.json --out-dir drafts/web-research/out --overwrite`
  3. `npm.cmd run eval:web-retrieval` (실제 임베딩 모델, LLM 호출 없음)
  4. `npm.cmd run dev` → `http://localhost:5173/dev/web-chat-dev.html` (제품군 일반 자료 실험군: `?general=1`)
- 변환 규칙(`scripts/lib/webResearchConvert.ts`, 테스트 `tests/webResearch.*.test.ts`)
  - 제품 ID는 기존 규격 `<제조사>-<정규화 모델명>`(`lg-f9wkbc` 등), 원래 모델명은 `modelName`·`provenance`에 보존. 화면 표기에 `[개발용·미검증]`. 지원 상태는 개발 검색을 위해서만 `supported`로 바꿨고(원본 `planned`) `statusNote`에 남긴다.
  - 청크 ID는 `dev-web-` 접두어(운영 ID와 구분). `reuse`는 입력값 `unclear` 그대로이며 `summary_ok`로 바꾸지 않는다. 근거 출처가 불명확한데 청크가 `summary_ok`라고 하면 오류로 중단한다.
  - 적용 범위: `exact_model→model_listed`, `support_linked→support_page_linked`, `category_general→unconfirmed`(제품군 일반은 **모델 근거로 취급하지 않는다**).
  - `devCandidate=false`(2건)는 청크로 만들지 않고 `excluded.json`에 사유와 함께 남기며 평가용 사례로만 쓴다.
  - 출처 유형·확인 수준(`accessLevel`)·모델 적용 범위·확인일·출처 ID는 `docTitle` 접두 표기(`[개발용·미검증] 비공식·개인 사용 후기 …`), `applicabilityNote`(프롬프트에도 전달), `provenance.json`에 유지한다.
  - 안전 메타데이터를 만들지 않는다: 입력 `safetyReviewRequired=true`만 `criticality: safety`(제한 방향)로 옮기고 `requiredConditions`는 비워 둔다. 따라서 이런 근거를 쓴 답변은 기존 계약(`hold_until_verified`·`finalAnswer` 제한)에 따라 생성 답변 대신 제한 답변이 된다. 입력에 `requiredConditions`가 있으면 임의 변환하지 않고 중단한다.
- 검증 규칙은 완화하지 않았다. `embed:docs --draft`와 하니스는 기존 validators의 `draft` 모드(reuse·applicability 규칙만 건너뜀, 형태·참조·벡터·해시는 모두 검증)를 쓰며, 공개 모드는 이 데이터를 계속 거부한다(테스트). `--draft`는 `--allow-production`이 있어도 `public/data`에 쓰지 못한다.
- 검색 자격(`src/retrieval/filter.ts`의 `Eligibility`): 기본 `public`(공개 규칙 그대로). 개발 하니스만 `dev_unverified`(reuse 무시, 적용 미확인 제외) 또는 `dev_unverified_with_general`(제품군 일반 포함 — **하나의 실험 변수**)을 `createAskFactory({ eligibility })`로 켠다. 운영 `App.tsx`는 이 값을 전달하지 않고, `src/`에는 `drafts`·변환기 경로가 없다(테스트).
- 한계: 모의 LLM만 사용(실제 LLM 호출 없음, 비공식 웹 자료를 외부 서버로 보내지 않음 — 전송 전 각 자료의 이용 조건 검토 필요). 비공식 후기·블로그·가격비교 사이트 자료가 섞여 있고, 검색 결과 발췌만 확인한 자료가 있다. **A-1/A-3(공식 자료 확보·운영 청크)은 완료되지 않았다.** 공개 전에는 자료별 재사용 조건·적용 범위를 다시 검토해야 한다.
