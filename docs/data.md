# data.md — 제품 · 청크 · 벡터스토어 데이터 규칙

표기: **[확정]** 요구사항 / **[실험]** 실험으로 정할 값 / **[미확인]** 실제 검증 필요

## 1. 세 파일은 분리한다 [확정]
| 파일 | 내용 | 변경 시점 |
|---|---|---|
| `public/data/products.json` | 제품 카탈로그 | 제품 추가 |
| `public/data/chunks.json` | 근거 청크 원문 | 자료 추가/수정 |
| `public/data/vectors.json` | 청크 임베딩 (파생 데이터) | 청크·임베딩 설정 변경 시 재생성 |
| `public/data/manifest.json` | 위 파일 목록, 스키마 버전, 해시 | 빌드 시 자동 생성 |

- 앱은 `manifest.json`만 알고 나머지를 읽는다. 제품/청크 추가는 JSON과 빌드 스크립트 실행만으로 끝나며 앱 코드를 수정하지 않는다. 제조사·제품군 선택지도 `products.json`에서 도출한다(코드에 하드코딩 금지).
- `vectors.json`은 직접 편집하지 않는다.

## 2. products.json [확정]
| 필드 | 설명 |
|---|---|
| `id` | **productId = `<manufacturer>-<정규화한 modelName>`** (소문자, 영숫자·하이픈만, 예: `samsung-abc123xyz`). 제조사가 다른 동일 모델명 충돌을 방지한다. 한 번 정하면 변경하지 않는다 |
| `manufacturer` | `samsung` \| `lg` |
| `category` | `washer` \| `refrigerator` \| `air_conditioner` |
| `modelName` | **정확한 모델명 원문** (정규화·대소문자 변경 없이 보존, 화면 표시와 검증용) |
| `displayName` | 화면 표시명 |
| `officialUrl` | 공식 제품/지원 페이지 |
| `verifiedAt` | 확인일 (YYYY-MM-DD) |
| `supportStatus` | `supported` \| `planned` \| `on_hold` (아래) |
| `statusNote` | 상태 사유 (예: 보류 사유, 근거 문서 조사 링크) — 선택 |

- MVP는 LG전자 3종(후보 `F9WKBC`, `S836MTE032`, `FQ17V8WWBN`), 확장 목표 총 6종. 실제 모델은 공식 자료 검증 후 확정.

### 지원 상태 [확정, PRD v1.2]
| 값 | 의미 | 앱 동작 |
|---|---|---|
| `supported` | 검증된 청크가 있고 공개 가능 | 선택·검색·답변 가능 |
| `planned` | 지원 예정(후속 확장). 청크 없음 | 카탈로그에 "지원 예정"으로 표시, 선택은 가능해도 **검색·답변 생성 금지**, 안내 문구만 표시 |
| `on_hold` | 자료 검증·이용 조건 문제로 보류 | 앱에 노출하지 않거나 "준비 중"만 표시, 검색·답변 금지 |

- 상태는 데이터(`products.json`)로만 관리하며 코드에 제조사·모델별 분기를 두지 않는다.
- `supported`가 되려면: 공식 자료 열람 확인, 모델 적용 근거 기록, 이용 조건 확인, 청크 검증 스크립트 통과.
- 삼성전자 제품은 검증된 자료가 확보되기 전까지 `planned`(또는 `on_hold`)이며 `supported`로 두지 않는다. 검증되지 않은 자료로 삼성전자 답변을 생성하지 않는다.
- 상태가 `supported`가 아닌 제품의 청크가 `chunks.json`에 있어도 검색 대상에서 제외한다(안전장치).

## 3. chunks.json [확정]
| 필드 | 설명 |
|---|---|
| `id` | 고유 ID (예: `sam-wm-001`), 인용 키. 명시적 인용 마커 `[근거:id]`(E5, docs/rag.md §13.14)에 그대로 쓰이므로 영숫자로 시작하고 영숫자·`.` `_` `:` `-`만 사용한다(공백·쉼표·대괄호·한글 금지) |
| `productIds` | 적용되는 제품의 **productId** 배열 (검색 범위 기준. 모델명은 `products.json`의 `modelName`에서 조회하며 청크에 중복 저장하지 않는다) |
| `manufacturer`, `category` | 보조 메타데이터 (검색 범위 기준은 `productIds`) |
| `docTitle` | 문서 제목 |
| `section` | 섹션명 |
| `page` | 페이지 (없으면 `null`) |
| `errorCodes` | 오류 코드 배열 (예: `["E1","4E"]`, 없으면 `[]`) |
| `text` | 본문 (한국어) |
| `sourceUrl` | 공식 원문 URL |
| `checkedAt` | 자료 확인일 |
| `applicability` | 적용 근거: `model_listed`(문서가 해당 모델을 명시) \| `support_page_linked`(해당 모델 공식 지원 페이지에 게시) \| `unconfirmed`(일반 FAQ 등 적용 미확인) |
| `applicabilityNote` | 적용 근거 설명(문서·지원 페이지 URL, 한계) |
| `reuse` | 이용 조건 판단: `summary_ok`(요약·재서술 공개 가능) \| `unclear`(불명확) \| `no`(불가) |
| `criticality` (선택) | 근거의 중요도·안전 등급: `normal` \| `important` \| `safety`. 없으면 **분류되지 않음**(안전 검증을 통과한 것이 아님) |
| `requiredConditions` (선택) | 답변이 반드시 담아야 하는 조건(프로그램 검증 규칙): `id`, `description`, `sourceSentence`(청크 `text`에 그대로 있는 문장), `appliesTo`(`errorCodes`·`questionAnyOf`·`answerAnyOf`), `criticality`, `steps`[{`id`, `anyOf`(행동 표현), `polarity` do\|avoid, `quantity`{`value`,`unit`,`comparison`}}], `ordered`, `forbiddenPhrases` |
| `requires` (선택) | 이 근거와 함께 프롬프트에 전달해야 하는 청크 ID. 담지 못하면 LLM을 호출하지 않는다 |

- 선택 필드(E4, docs/rag.md §13.13)는 없어도 기존 청크는 그대로 유효하다. `safety` 등급인데 `requiredConditions`가 비어 있으면 답변 검증이 불가능(uncertain)하므로 안전 답변이 제한된다. 값(시간·수치)은 원문에서 확인한 것만 적는다(원문에 없는 사실 추가 금지).
- 검증 스크립트는 `sourceSentence`가 `text`에 그대로 있는지, 단위가 알려진 단위인지, `requires`가 존재하며 같은 제품에 적용되는지 확인한다. 임베딩은 `text`만 사용하며 이 필드가 바뀌면 `chunksHash`가 달라져 벡터를 다시 만들어야 한다.

- 하나의 청크가 여러 모델에 적용되면 `productIds`에 모두 나열한다. 유사 모델이라도 원문에서 적용이 공식적으로 확인되지 않으면 넣지 않는다. 적용 근거(원문의 적용 모델 표기)는 `docs/source-research.md`에 남긴다.
- `errorCodes`는 본문과 별도로 보존해 BM25/정확 일치 검색에 쓴다. 코드는 원문 표기를 그대로 저장한다.
- MVP: 제품당 8~12개, 총 24~36개 [확정, PRD v1.2]. 확장(삼성 포함) 시 총 48~72개. 주제: 사용법, 오류 해결, 유지관리, 안전 주의. **개수를 채우기 위해 불필요하거나 검증되지 않은 청크를 만들지 않는다.**
- 공식 자료만 사용, 원문에 없는 사실 추가 금지.

### 자료 이용 규칙 [확정, PRD v1.2]
- `text`는 **사실 중심의 독립적인 요약·재서술**이다. 원문 문장을 그대로 길게 복사하지 않는다.
- 원문 PDF·설명서 전문·스크린샷은 공개 저장소(`public/`, 커밋 대상)에 포함하지 않는다. 원문은 `sourceUrl` 링크로만 제공한다.
- 공개 데이터에는 `reuse: summary_ok`이고 `applicability`가 `unconfirmed`가 아닌 청크만 포함한다. `unclear`/`no`/`unconfirmed` 청크는 공개 데이터에서 제외한다(작업용 비공개 초안 폴더에서만 보관, 저장소에 커밋하지 않는다).
- 적용 모델이 확인되지 않은 일반 FAQ는 해당 모델의 확정 근거로 쓰지 않는다. 검증 스크립트는 공개 청크의 `applicability`가 `unconfirmed`이면 실패시킨다.
- 이용 조건(사이트 저작권 문구, 라이선스)은 자료별로 `docs/source-research.md`에 기록한다.

## 4. vectors.json [확정]
- 구조: `{ meta, vectors: { <chunkId>: number[] } }`. 청크가 없는 빈 상태에서만 `meta: null`을 허용한다(`{"meta": null, "vectors": {}}`). 빈 상태의 `chunksHash`는 `sha256("[]")`.
- `meta`: `embeddingModel`, `dimension`, `normalize`, `prefixDoc`, `prefixQuery`, `chunksHash`, `createdAt`, `processing`(선택·A-4 이후 생성분은 항상 기록: revision, 양자화, 모델 파일, 출력 종류, 최대 토큰, 제목 모드 등 — `embedding.md`)
- 질문 임베딩은 `meta`와 **동일 모델·설정**으로 수행한다. 불일치 시 앱은 벡터 검색을 비활성화하고 오류를 표시한다(비교 함수 `checkMetaCompatibility`, 앱 연결은 A-5).
- 생성은 `npm run embed:docs`만 사용한다(사전 검증 → 전체 성공 시에만 쓰기, `public/data`는 `--allow-production` 필요).
- `chunksHash`가 현재 `chunks.json`과 다르면 오래된 벡터로 간주한다(검증 스크립트가 실패 처리).
- 임베딩 입력 텍스트 구성(제목+섹션+본문 등)은 **[실험]**.

## 5. 검증 스크립트 규칙 (구현 시)
- 중복 ID, 필수 필드 누락, `productIds`가 `products.json`에 없는 값, productId가 `<manufacturer>-<정규화 modelName>` 규칙과 불일치, `modelName` 중복, `sourceUrl`/`checkedAt` 누락, 벡터 누락/해시 불일치를 검사하여 실패시킨다.

## 6. 브라우저 저장소 (사용자 데이터, A-9) [구현됨]
IndexedDB `manual-ai`(버전 2, 키-값 스토어 5개; v2에서 `evaluations` 추가, 기존 스토어·데이터는 유지). 저장 불가 환경은 메모리로 대체하고 이유를 화면에 알린다. 제품·청크 데이터(위 1~4)와 별개이며 운영 데이터 파일을 바꾸지 않는다.
| 스토어 | 키 | 내용 |
|---|---|---|
| `products` | productId | `{productId, registeredAt}` 등록 제품 |
| `conversations` | conversationId | `{id, productId, createdAt, updatedAt, title}` — title은 첫 **사용자 질문** 앞 40자(생성 답변 아님) |
| `messages` | messageId | user/assistant. assistant: **사용자에게 제공된 최종 답변 본문**, `status`, `answerKind`(generated/restricted), `answerState`, `responseType`(restricted는 없음), `sources`(코드 검증을 통과한 출처 또는 제한 답변의 안전 근거 문장), `warnings`(사용자용 문장), `retrievedChunkIds`, `citedChunkIds`, `promptVersion`, `evidencePolicy`, `citationSpec`, `createdAt` |
| `feedback` | messageId | `{id, messageId, rating, reason?, comment?, createdAt}` 메시지당 1건 |
| `evaluations` | messageId | A-10 평가 레코드(프로그램 검증·Judge·사람 평가·생성/검색 설정 스냅샷·`origin` fixture/operational). 생성 원문·질문 원문은 길이/식별자만 두고, API 키·서버 주소는 없음. 상세 `evaluation.md` §9.5 |
- **저장 금지**: 제한 답변의 생성 원문(`answerText`·`rawAnswerText`), API 키, 터널 주소(설정의 주소·모델명은 별도 localStorage 키 `manual-ai.apiSettings`에 있으며 키는 제외). 레코드는 화이트리스트로 만들어 알 수 없는 필드는 버린다. 진단용 원문 저장이 필요하면 사용자 저장소와 분리된 개발 전용 경로로만 한다(현재 없음).
- 읽기: 형식이 맞지 않는 레코드는 건너뛰고 건수를 알린다. 쓰기 실패(저장 공간 부족 등)는 안내만 하고 대화는 계속한다. 스키마 변경은 `DB_VERSION`을 올리고 `onupgradeneeded`에서 이전한다.
