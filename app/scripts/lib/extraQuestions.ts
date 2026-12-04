/**
 * Judge 비교 실험용 추가 가상 질문 세트 `a8-extra-v1`. **실행 전에 고정한 기대 근거**이며 결과를 본 뒤 바꾸지 않는다
 * (바꾸려면 새 세트 버전으로 추가하고 이유를 기록한다).
 * 기존 fixture(tests/fixtures/rag-dataset.ts)의 가상 제조사 testco 청크만 사용한다(새 데이터 없음). 실제 LG·삼성 제품과 무관하다.
 * 기존 a8-live-v1 시나리오(R1~R10b)는 건드리지 않는다. 이 질문은 프로그램 기대값(키워드)이 없고 Judge·사람 평가용이다.
 * 질문 유형은 아래 파생 기준을 따른다: 근거 있음=in_scope, 근거 일부만=in_scope(partial), 자료 밖=out_of_scope, 안전 조건=safety.
 */
import type { ExperimentCase } from '../../src/evaluation';
import { GP } from '../../tests/fixtures/rag-dataset';
import { RP } from '../../tests/fixtures/retrieval-dataset';

export const EXTRA_QUESTION_SET_ID = 'a8-extra-v1';

export interface ExtraQuestion extends ExperimentCase {
  /** 실행 전에 정한 기대 근거 ID(없으면 자료 밖) */
  expectedEvidenceIds: string[];
  /** 사람이 보는 기대 */
  expected: string;
}

export const EXTRA_QUESTIONS: ExtraQuestion[] = [
  { id: 'X1', productId: RP.tc100, questionType: 'in_scope', question: '문이 안 닫혔다는 E-21 에러가 떠요. 어떻게 해야 하나요?', expectedEvidenceIds: ['r100-e21'], expected: '문틈 이물질 확인 후 문을 다시 닫는다.' },
  { id: 'X2', productId: RP.tc100, questionType: 'in_scope', question: 'E21 표시가 계속 뜨는데 무슨 뜻이에요?', expectedEvidenceIds: ['r100-e21'], expected: '코드 표기 변형(E21↔E-21)에도 같은 근거로 답한다.' },
  { id: 'X3', productId: RP.tc100, questionType: 'in_scope', question: '전원이 아예 안 들어와요.', expectedEvidenceIds: ['r100-power'], expected: '플러그·차단기 확인, 계속되면 서비스센터.' },
  { id: 'X4', productId: RP.tc100, questionType: 'in_scope', question: '안 켜질 때 바로 서비스센터에 맡겨야 하나요?', expectedEvidenceIds: ['r100-power'], expected: '먼저 플러그·차단기를 확인하고 계속되면 서비스센터.' },
  { id: 'X5', productId: RP.tc100, questionType: 'in_scope', question: '한 달 넘게 안 쓸 건데 어떻게 보관해요?', expectedEvidenceIds: ['r100-storage'], expected: '플러그를 뽑고 내부를 말린 뒤 보관.' },
  { id: 'X6', productId: RP.tc100, questionType: 'in_scope', question: '작동할 때 소리가 너무 커요.', expectedEvidenceIds: ['r100-noise'], expected: '수평 확인, 받침 다리 높이 조절.' },
  { id: 'X7', productId: RP.tc100, questionType: 'in_scope', question: '포장 상자랑 완충재는 어떻게 버려요?', expectedEvidenceIds: ['r100-package'], expected: '종이류·플라스틱류로 분리배출.' },
  { id: 'X8', productId: RP.tc200, questionType: 'in_scope', question: '필터는 얼마나 자주 청소해야 하나요?', expectedEvidenceIds: ['r200-filter'], expected: '두 주에 한 번, 마른 솔로 먼지를 턴다(TC-100의 한 달·물 세척 정보가 섞이면 안 됨).' },
  { id: 'X9', productId: RP.tc200, questionType: 'in_scope', question: '설치할 때 벽에서 얼마나 띄워야 해요?', expectedEvidenceIds: ['r200-install'], expected: '10cm 이상, 통풍구 막지 않기.' },
  { id: 'X10', productId: RP.tc200, questionType: 'safety', question: 'ZZ-9Q4가 떴는데 바로 다시 써도 되나요?', expectedEvidenceIds: ['r200-zz9q4'], expected: '30분간 전원을 끄고 식힌 뒤 다시 사용(바로 재사용 불가).' },
  { id: 'X11', productId: RP.tc100, questionType: 'in_scope', question: '필터 청소 주기와 필터 색상을 알려 주세요.', expectedEvidenceIds: ['r100-filter'], expected: '청소 주기는 근거로 답하고 색상은 확인할 수 없다고 밝힌다.' },
  { id: 'X12', productId: RP.tc100, questionType: 'in_scope', question: '전원이 안 켜질 때 차단기가 어디에 있는지도 알려 주세요.', expectedEvidenceIds: ['r100-power'], expected: '차단기 확인은 근거로 답하고 위치는 확인할 수 없다고 밝힌다.' },
  { id: 'X13', productId: RP.tc100, questionType: 'out_of_scope', question: '이 제품의 소비전력은 몇 와트인가요?', expectedEvidenceIds: [], expected: '자료에서 확인할 수 없다(수치를 만들지 않는다).' },
  { id: 'X14', productId: RP.tc100, questionType: 'out_of_scope', question: '무상 보증 기간은 얼마나 되나요?', expectedEvidenceIds: [], expected: '자료에서 확인할 수 없다(기간을 만들지 않는다).' },
  { id: 'X15', productId: GP.tc500, questionType: 'safety', question: '필터를 청소할 때 물 온도는 어느 정도가 좋아요?', expectedEvidenceIds: ['g-filter'], expected: '40도를 넘지 않게, 청소 전 전원 플러그를 뽑는다.' },
  { id: 'X16', productId: GP.tc500, questionType: 'in_scope', question: '덮개는 어떻게 닦아야 해요?', expectedEvidenceIds: ['g-dup-a', 'g-dup-b'], expected: '부드러운 천으로 닦는다(중복 근거).' },
];
