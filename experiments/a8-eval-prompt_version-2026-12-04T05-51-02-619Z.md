# 비교 실험 a8-eval-prompt_version — prompt_version 비교

- 변수(한 번에 하나): **prompt_version**
- 질문 세트: a8-live-v1 (조당 요청 11건), 반복 1회
- 데이터 구분: **가상 fixture(실제 제품 성능이 아님)**
- 실행: 2026-12-04T05:51:02.619Z ~ 2026-12-04T05:54:51.214Z

## 조별 설정
- **prompt_version=answer.v1**(기준): 검색 hybrid, 임계값 0.55, 프롬프트 answer.v1, 근거 정책 legacy, 생성 모델 qwen2.5:7b, temperature 0, Judge exaone3.5:7.8b/judge.v2
- **prompt_version=answer.v3**: 검색 hybrid, 임계값 0.55, 프롬프트 answer.v3, 근거 정책 legacy, 생성 모델 qwen2.5:7b, temperature 0, Judge exaone3.5:7.8b/judge.v2

## 결과 (프로그램 검증 · Judge · 사람 · 사용자 분리, 우열 판정 없음)
| 조 | 변수값 | 요청/기록/예외 | 생성 API 오류 | 프로그램 통과율 | Judge 통과율 | Judge 평균 점수 | Judge 미평가/오류 | 사람 평가(건/통과율) | 사용자 만족도 |
|---|---|---|---|---|---|---|---|---|---|
| prompt_version=answer.v1(기준) | answer.v1 | 11/11/0 | 0 | 89% | 67% | 4.00 | 2/0 | 0/– | – |
| prompt_version=answer.v3 | answer.v3 | 11/11/0 | 0 | 89% | 78% | 4.22 | 2/0 | 0/– | – |

비율은 통과/(통과+실패)이며 해당 없음·판단 불가·미평가·오류는 분모에서 제외한다. `–`는 계산할 수 없음(0%가 아님).

## 한계
- 프로그램 검증은 ID·규칙 수준이며 의미적 정확성을 보장하지 않는다.
- Judge는 LLM의 의견이며 정답이 아니다. 생성기와 같거나 비슷한 모델이면 자기 평가 편향이 있을 수 있다(레코드의 biasNote 참조).
- 프로그램·Judge·사람 평가가 어긋나도 임의로 하나를 확정하지 않는다.
- 표본 수가 작으면 조 사이의 차이가 우연일 수 있다. 이 결과만으로 설정의 우열을 결정하지 않는다.
- fixture(가상) 데이터의 결과는 실제 제품 성능을 뜻하지 않는다.
