# CLAUDE.md — Manual AI 개발 규칙

작업 시작 시 `PLAN.md`의 현재 단계만 확인한다. 아래 표의 작업과 관련된 문서만 읽는다. 전체 문서를 한꺼번에 읽지 않는다. 표에 없거나 한 문서로 충분하면 그 문서만 읽는다.

## 충돌 시 우선순위
1. `PRD.md` (제품 요구사항, 임의 변경 금지)
2. 해당 영역의 상세 문서 (`docs/*.md`) — 영역별 단일 출처: 데이터 필드=`data.md`, 검색 설정=`rag.md`, API 처리=`api.md`, 평가=`evaluation.md`
3. `PLAN.md` (일정·진행 상황만 다룸)

충돌을 발견하면 임의로 고르지 말고 사용자에게 알리고, 해결 후 낮은 순위 문서를 고친다. 같은 내용을 여러 문서에 복사하지 말고 단일 출처를 참조한다.

## 상태 표기
상세 문서의 값은 **[확정]**(요구사항) / **[실험]**(실험으로 결정) / **[미확인]**(실제 환경 검증 전)으로 구분한다. [미확인] 항목에 의존해 코드를 작성하지 않는다. 검증 후 해당 표기를 갱신한다.

## 문서 참조 조건
| 작업 | 먼저 읽을 문서 |
|---|---|
| 제품 범위·수용 기준 확인 | `PRD.md` |
| 폴더/모듈 구조 변경 | `docs/architecture.md` |
| 제품·청크 데이터, 벡터스토어 | `docs/data.md` |
| 임베딩·벡터스토어 생성·질문 임베딩 | `docs/embedding.md`, `docs/data.md` |
| 검색(필터·벡터·BM25·RRF)·프롬프트·답변 규칙 | `docs/rag.md`, `docs/data.md` |
| vLLM/ngrok 연결, API 모듈 | `docs/api.md` |
| 자동 판정·실험·루브릭 | `docs/evaluation.md`, `docs/rag.md` |
| 화면·컴포넌트 | `docs/ui.md` |
| 배포·CI·검증 | `docs/deployment.md` |
| 자료 조사·제품 확정·이용 조건 | `docs/source-research.md`, `docs/data.md` |

## 명령 (`app/`에서 실행, Windows PowerShell은 `npm.cmd` 사용)
`npm run dev` · `typecheck` · `lint` · `test` · `build` · `validate:data` · `embed:docs` · `check:embedding` · `check:retrieval` · `check:rag`(실서버 RAG 검증, 결과는 experiments/) · `reeval:rag`(저장 결과 오프라인 재평가) · `compare:evidence`(근거 보존 정책 오프라인 비교) · `compare:prompt`(프롬프트 버전 길이·예산 비교) · `compare:conditions`(필수 조건 검증 오프라인 비교) · `compare:retrieval` · `eval:experiment`(단일 변수 비교 실험, `--dry-run`으로 설정 확인) · `convert:web-research`(웹 자료 개발용 변환, 비공개 초안 폴더) · `eval:web-retrieval`(개발용 데이터 오프라인 검색 점검) · `test:real`(실제 모델 통합 테스트, ~200MB 필요) · `check`(typecheck+lint+test+build)

## 개발 규칙
- 스택: React + TypeScript + Vite. 검색·임베딩·생성·평가·저장은 독립 모듈.
- 원문에 없는 사실을 데이터에 추가하지 않는다.
- 선택 모델에 적용되지 않는 청크는 검색에서 제외한다 (정확한 모델명 기준).
- 제품·청크 추가에 앱 코드 수정이 필요하면 설계 오류로 본다 (데이터 주도). 검색 설정값은 설정 파일로 분리한다.
- 문서·코드·로그·커밋에 API 키, ngrok 토큰, 실제 터널 주소를 기록하지 않는다 (`<NGROK_URL>` 자리표시자 사용).
- API 키, ngrok 토큰은 코드·저장소·번들에 넣지 않는다 (사용자가 설정 화면에서 입력, 로컬 저장).
- LLM 호출은 `api` 모듈 한 곳으로만 한다. Ollama는 구현하지 않는다.
- 실험은 한 번에 하나의 변수만 변경한다.
- 기능 변경 시 Vitest 단위 테스트를 추가하고, 주요 흐름은 Playwright로 검증한다.
- 작업이 끝나면 `PLAN.md`의 진행 상황을 갱신한다.
- 문서 간 내용이 충돌하면 `PRD.md`가 우선한다.
