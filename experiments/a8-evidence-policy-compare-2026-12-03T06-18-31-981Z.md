# A-8.1 근거 보존 정책 오프라인 비교 (legacy 기준선 vs whole_chunk)

> LLM 호출 없는 오프라인 비교이며 가상 fixture(TC-700) 기준이다. "필수 문구 보존"은 사례 작성자의 기준이고 안전성이나 답변 품질의 증거가 아니다. 근거를 보존해도 모델이 답변에 쓰는지는 별도(R4 참고).

| 사례 | 정책 | 선택 | 제외 | 보존 문장 | 누락 문장 | 입력 글자 | 추정 토큰 | 필수 문구 | 차단 |
|---|---|---|---|---|---|---|---|---|---|
| E1 정중한 금지형(채우지 마세요) | legacy | s-polite | - | 18 | 1 | 1933 | 1289 | **누락 1** | - |
| E1 정중한 금지형(채우지 마세요) | whole_chunk | s-polite | - | 19 | 0 | 2058 | 1372 | 보존 | - |
| E2 안전 키워드 없는 금지 표현 | legacy | s-nokeyword | - | 18 | 1 | 1935 | 1290 | **누락 1** | - |
| E2 안전 키워드 없는 금지 표현 | whole_chunk | s-nokeyword | - | 19 | 0 | 2076 | 1384 | 보존 | - |
| E3 조건과 수치가 다른 문장 | legacy | s-split | - | 23 | 1 | 1905 | 1270 | **누락 1** | - |
| E3 조건과 수치가 다른 문장 | whole_chunk | s-split | - | 24 | 0 | 2251 | 1501 | 보존 | - |
| E4 여러 단계 안전 절차 | legacy | s-steps | - | 23 | 2 | 1912 | 1275 | **누락 2** | - |
| E4 여러 단계 안전 절차 | whole_chunk | s-steps | - | 25 | 0 | 2217 | 1478 | 보존 | - |
| E5 단위와 수치 | legacy | s-unit | - | 21 | 0 | 1928 | 1286 | 보존 | - |
| E5 단위와 수치 | whole_chunk | s-unit | - | 21 | 0 | 2157 | 1438 | 보존 | - |
| E6 중복(포함) 청크 정리 시 조건 보존 | legacy | s-sub-a, s-sub-b | - | 3 | 0 | 1497 | 998 | 보존 | - |
| E6 중복(포함) 청크 정리 시 조건 보존 | whole_chunk | s-sub-b | s-sub-a(subsumed) | 3 | 0 | 1362 | 908 | 보존 | - |
| E7 예산을 혼자 넘는 안전 근거 | legacy | s-huge, s-plain | - | 132 | 0 | 2054 | 1370 | 보존 | - |
| E7 예산을 혼자 넘는 안전 근거 | whole_chunk | s-plain | s-huge(over_input_budget;safety_keyword+prohibition) | 1 | 1 | 1341 | 894 | **누락 1** | LLM 호출 차단 |
| E8 일반 짧은 청크(회귀) | legacy | s-plain | - | 1 | 0 | 1344 | 896 | 보존 | - |
| E8 일반 짧은 청크(회귀) | whole_chunk | s-plain | - | 1 | 0 | 1344 | 896 | 보존 | - |

## 사례별 누락 문장

### E1 정중한 금지형(채우지 마세요)
- legacy 누락: s-polite: 물통을 가득 채우지 마세요. (생략 발생: s-polite)
- whole_chunk 누락: 없음 (길이 한도 초과지만 전체 전달: s-polite)
- 불완전한 근거로 답변 가능: legacy 예 / whole_chunk 아니오

### E2 안전 키워드 없는 금지 표현
- legacy 누락: s-nokeyword: 전원을 켠 채로 부품을 빼 두는 일은 해서는 안 됩니다. (생략 발생: s-nokeyword)
- whole_chunk 누락: 없음 (길이 한도 초과지만 전체 전달: s-nokeyword)
- 불완전한 근거로 답변 가능: legacy 예 / whole_chunk 아니오

### E3 조건과 수치가 다른 문장
- legacy 누락: s-split: 물의 온도가 높게 느껴지는 경우에만 아래 대기 시간을 따르십시오. (생략 발생: s-split)
- whole_chunk 누락: 없음 (길이 한도 초과지만 전체 전달: s-split)
- 불완전한 근거로 답변 가능: legacy 예 / whole_chunk 아니오

### E4 여러 단계 안전 절차
- legacy 누락: s-steps: 마지막으로 물통을 분리해 비우십시오. / s-steps: 이 순서를 바꾸지 마세요. (생략 발생: s-steps)
- whole_chunk 누락: 없음 (길이 한도 초과지만 전체 전달: s-steps)
- 불완전한 근거로 답변 가능: legacy 예 / whole_chunk 아니오

### E5 단위와 수치
- legacy 누락: 없음 (생략 발생: s-unit)
- whole_chunk 누락: 없음 (길이 한도 초과지만 전체 전달: s-unit)
- 불완전한 근거로 답변 가능: legacy 아니오 / whole_chunk 아니오

### E6 중복(포함) 청크 정리 시 조건 보존
- legacy 누락: 없음
- whole_chunk 누락: 없음
- 불완전한 근거로 답변 가능: legacy 아니오 / whole_chunk 아니오

### E7 예산을 혼자 넘는 안전 근거
- legacy 누락: 없음 (생략 발생: s-huge)
- whole_chunk 누락: s-huge: 화재 위험이 있으므로 절대 분해하지 마세요.
- 불완전한 근거로 답변 가능: legacy 아니오 / whole_chunk 아니오

### E8 일반 짧은 청크(회귀)
- legacy 누락: 없음
- whole_chunk 누락: 없음
- 불완전한 근거로 답변 가능: legacy 아니오 / whole_chunk 아니오