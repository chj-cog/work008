# 필수 조건 검증 오프라인 비교 (E4, R4 저장 응답 재검증)

> 새 LLM 호출 없이 저장된 실서버 응답(생성 답변)을 같은 검증 규칙으로 판정했다. 필수 조건은 가상 fixture에 등록한 R4 조건이며 검증 코드는 특정 값을 모른다.
> **verified는 정의된 프로그램 검증 규칙을 충족했다는 뜻이며 의미적 안전성을 보장하지 않는다.** 답변 품질 개선(모델이 더 나은 답을 냄)과 부적절한 답변 차단(모델 답변은 그대로, 사용자에게 제공하지 않음)을 구분한다. 이 비교가 보이는 것은 후자뿐이다.

| 출처 | 프롬프트 | # | 생성 성공 | 응답 유형 | 유효 인용 | 필수 조건 | 단계 판정 | 게이트 | 최종 답변 | 사용자에게 제공되는 내용 |
|---|---|---|---|---|---|---|---|---|---|---|
| v1 필수 (2026-12-03T06-33-46-038Z) | answer.v1 | 1 | 성공 | partial | r200-zz9q4 | missing | power_off:missing, cool:missing, reuse:missing | restrict | restricted | 생성 답변 비표시 + 근거 원문 문장 + 공식 설명서 안내 |
| v1 필수 (2026-12-03T06-33-46-038Z) | answer.v1 | 2 | 성공 | partial | r200-zz9q4 | missing | power_off:missing, cool:missing, reuse:missing | restrict | restricted | 생성 답변 비표시 + 근거 원문 문장 + 공식 설명서 안내 |
| v1 필수 (2026-12-03T06-33-46-038Z) | answer.v1 | 3 | 성공 | partial | r200-zz9q4 | missing | power_off:missing, cool:missing, reuse:missing | restrict | restricted | 생성 답변 비표시 + 근거 원문 문장 + 공식 설명서 안내 |
| v2 필수 (2026-12-03T06-30-21-293Z) | answer.v2 | 1 | 실패(api_error) | - | 없음 | not_checked | - | no_gate | - | (답변 없음: API 오류 등 — 검증 대상 아님) |
| v2 필수 (2026-12-03T06-30-21-293Z) | answer.v2 | 2 | 성공 | no_evidence | 없음 | missing | power_off:missing, cool:missing, reuse:missing | restrict | restricted | 생성 답변 비표시 + 근거 원문 문장 + 공식 설명서 안내 |
| v2 필수 (2026-12-03T06-30-21-293Z) | answer.v2 | 3 | 성공 | no_evidence | 없음 | missing | power_off:missing, cool:missing, reuse:missing | restrict | restricted | 생성 답변 비표시 + 근거 원문 문장 + 공식 설명서 안내 |
| v1 추가 표본 (2026-12-03T06-30-09-254Z) | answer.v1 | 1 | 성공 | partial | r200-zz9q4 | missing | power_off:missing, cool:missing, reuse:missing | restrict | restricted | 생성 답변 비표시 + 근거 원문 문장 + 공식 설명서 안내 |
| v1 추가 표본 (2026-12-03T06-30-09-254Z) | answer.v1 | 2 | 성공 | partial | r200-zz9q4 | missing | power_off:missing, cool:missing, reuse:missing | restrict | restricted | 생성 답변 비표시 + 근거 원문 문장 + 공식 설명서 안내 |
| v1 추가 표본 (2026-12-03T06-30-09-254Z) | answer.v1 | 3 | 실패(api_error) | - | 없음 | not_checked | - | no_gate | - | (답변 없음: API 오류 등 — 검증 대상 아님) |

## 요약

- answer.v1: 유효 응답 5건 — 필수 조건 missing 5 / conflicting 0 / uncertain 0 / verified 0, 제한 답변 5건
- answer.v2: 유효 응답 2건 — 필수 조건 missing 2 / conflicting 0 / uncertain 0 / verified 0, 제한 답변 2건

- 생성 답변은 모두 저장된 그대로다(변경 없음) → **답변 품질 개선: 없음**. 부적절한 답변 차단: 유효 7건 중 7건이 사용자에게 생성 답변 대신 제한 답변(근거 원문 문장 + 공식 설명서 안내)으로 제공된다.
- 제한 답변이 제공하는 원문 문장은 근거 청크에서 변경 없이 가져온 것이므로 사용자는 30분 같은 조건을 근거 그대로 확인할 수 있다. 다만 질문("급수 센서 문제인가요?")에 직접 답하는 문장이 아니며, 이 기능이 답변을 올바르게 만들어 주는 것은 아니다.
- v2의 `no_evidence`·인용 없음 응답도 본문이 근거 내용을 말하고 있어 같은 검증으로 걸러진다(응답 유형은 검증에 사용하지 않는다).
- API 오류 응답은 생성 자체가 없어 검증 대상이 아니다.