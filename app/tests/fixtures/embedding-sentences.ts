/**
 * 임베딩 검증용 가상 문장. 실제 제조사·제품·오류 코드와 무관하며 운영 데이터·번들에 포함되지 않는다.
 * 제조사 "테스트코", 오류 코드 "ZZ-9Q4"는 존재하지 않는 값이다.
 */
export interface SentenceCase {
  id: string;
  kind: 'query' | 'document';
  text: string;
}

export const EMBEDDING_SENTENCES: SentenceCase[] = [
  // 같은 의미, 다른 표현
  { id: 'sim-q', kind: 'query', text: '테스트코 위젯의 필터는 얼마나 자주 청소해야 하나요?' },
  { id: 'sim-d', kind: 'document', text: '위젯 필터에 먼지가 쌓이면 성능이 떨어지므로 한 달에 한 번 물로 씻어 말리십시오.' },
  // 무관한 문장
  { id: 'unrel-d', kind: 'document', text: '가상의 가젯 포장 상자는 재활용 분리배출 규정에 따라 종이류로 버립니다.' },
  // 영어 + 숫자 오류 코드
  { id: 'code-q', kind: 'query', text: 'ZZ-9Q4 error on my TestCo widget display' },
  { id: 'code-d', kind: 'document', text: 'Error code ZZ-9Q4 means the water inlet sensor is not responding. Check the hose and restart the unit.' },
  // 한국어 질문
  { id: 'ko-q', kind: 'query', text: '전원이 안 켜지면 어떻게 하나요?' },
  // 동일 문장 (벡터가 같아야 한다)
  { id: 'same-a', kind: 'document', text: '같은 문장은 항상 같은 벡터를 만들어야 합니다.' },
  { id: 'same-b', kind: 'document', text: '같은 문장은 항상 같은 벡터를 만들어야 합니다.' },
];
