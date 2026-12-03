# experiments/

`npm run check:rag`(app/)가 만든 A-8 실서버 통합 검증 결과(`a8-rag-live-<시각>.json|md`)를 둔다.

- 데이터는 **가상 제조사 testco fixture**뿐이다. 실제 가전제품 답변 품질을 뜻하지 않는다.
- 서버 주소·API 키·터널 정보는 기록하지 않는다(저장 직전 검사). 결과 파일을 공유하기 전에도 한 번 더 확인한다.
- 기대값(`scripts/lib/ragScenarios.ts`, 버전 `a8-live-v1`)은 실행 전에 고정한다. 결과를 보고 바꾸지 않는다(바꾸려면 새 버전).
- 자동 판정은 ID·상태·구조와 키워드 휴리스틱이다. 사람 검증 항목은 결과 md의 체크리스트에서 직접 확인한다.
- `a8-rag-reeval-*.md|json`: `npm run reeval:rag`의 **오프라인 재평가**(저장된 답변을 현재 인용 파서로 다시 검증). 새 LLM 응답이 아니며 `a8-rag-live-*` 원본은 수정하지 않는다. `.baseline-sha256.txt`는 원본 결과 파일의 무결성 기록이다(`sha256sum -c`).
- `a8-evidence-policy-compare-*.md|json`: `npm run compare:evidence`의 오프라인 비교(legacy vs whole_chunk, 가상 fixture TC-700, LLM 호출 없음). 실서버 결과가 아니다. 실서버에서 정책을 바꿔 돌리려면 `npm run check:rag -- --practice --evidence-policy whole_chunk`.
- `a8-prompt-compare-*.md|json`: `npm run compare:prompt`의 프롬프트 버전 길이·예산 비교(오프라인). 실서버 결과가 아니다.
- 결과 보고서에는 적용된 프롬프트 버전·근거 정책, RAG 요청 실제 값(API 기본값과 구분), API 오류 집계(품질 실패와 분리), 반복 실행 요약이 들어간다. 실서버 실험 비교 시 같은 조건에서 `--prompt-version`만 바꾼다.

- `a8-condition-compare-*.md|json`: `npm run compare:conditions`의 필수 조건 검증 오프라인 비교(저장된 R4 응답을 새 LLM 호출 없이 재검증, E4). 실서버 결과가 아니며 생성 답변의 품질 개선이 아니라 부적절한 답변의 차단만 보여 준다.
