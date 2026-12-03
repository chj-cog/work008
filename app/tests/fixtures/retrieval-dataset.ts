/**
 * 검색 테스트 전용 가상 데이터셋. 제조사 "testco", 모델 TC-100/200/300/400, 오류 코드 ZZ-9Q4 등은 모두 가상이며
 * 실제 LG·삼성 제품·공식 자료와 무관하다. src/·public/ 밖에 있어 운영 데이터·번들에 포함되지 않는다.
 */
import type { Chunk, Product } from '../../src/types';
import { FIXTURE_MANUFACTURER } from './fake-dataset';

export const RP = {
  tc100: 'testco-tc-100',
  tc200: 'testco-tc-200',
  tc300: 'testco-tc-300',
  tc400: 'testco-tc-400',
  unknown: 'testco-tc-999',
} as const;

function product(modelName: string, id: string, supportStatus: Product['supportStatus']): Product {
  return {
    id,
    manufacturer: FIXTURE_MANUFACTURER,
    category: 'widget',
    modelName,
    displayName: `[TEST] 가상 위젯 ${modelName}`,
    officialUrl: 'https://example.invalid/fixture',
    verifiedAt: '2000-01-01',
    supportStatus,
  };
}

export const RETRIEVAL_PRODUCTS: Product[] = [
  product('TC-100', RP.tc100, 'supported'),
  product('TC-200', RP.tc200, 'supported'),
  product('TC-300', RP.tc300, 'planned'),
  product('TC-400', RP.tc400, 'on_hold'),
];

function chunk(id: string, productId: string, section: string, text: string, errorCodes: string[] = []): Chunk {
  return {
    id,
    productIds: [productId],
    manufacturer: FIXTURE_MANUFACTURER,
    category: 'widget',
    docTitle: '__TEST_FIXTURE__ 가상 사용설명서',
    section,
    page: null,
    errorCodes,
    text,
    sourceUrl: `https://example.invalid/fixture/${productId}`,
    checkedAt: '2000-01-01',
    applicability: 'model_listed',
    applicabilityNote: '테스트용 가상 데이터',
    reuse: 'summary_ok',
  };
}

export const RETRIEVAL_CHUNKS: Chunk[] = [
  // TC-100
  chunk('r100-filter', RP.tc100, '필터 관리', '위젯 필터에 먼지가 쌓이면 성능이 떨어집니다. 한 달에 한 번 필터를 분리해 미지근한 물로 씻고 그늘에서 완전히 말린 뒤 다시 끼우십시오.'),
  chunk('r100-zz9q4', RP.tc100, '오류 표시', '화면에 ZZ-9Q4가 표시되면 급수 센서가 응답하지 않는 상태입니다. 급수 호스가 꺾이지 않았는지 확인하고 전원을 껐다 켜십시오.', ['ZZ-9Q4']),
  chunk('r100-e21', RP.tc100, '오류 표시', 'E-21은 문이 완전히 닫히지 않았을 때 표시됩니다. 문틈에 이물질이 없는지 확인하고 문을 다시 닫으십시오.', ['E-21']),
  chunk('r100-power', RP.tc100, '문제 해결', '전원이 켜지지 않으면 전원 플러그가 콘센트에 꽂혀 있는지, 차단기가 내려가지 않았는지 확인하십시오. 계속되면 서비스센터에 문의하십시오.'),
  chunk('r100-storage', RP.tc100, '보관', '한 달 이상 사용하지 않을 때는 전원 플러그를 뽑고 내부를 말린 뒤 보관하십시오.'),
  chunk('r100-noise', RP.tc100, '문제 해결', '작동 중 평소보다 큰 소리가 나면 위젯이 수평으로 놓여 있는지 확인하십시오. 바닥이 기울어 있으면 받침 다리를 돌려 높이를 맞추십시오.'),
  chunk('r100-package', RP.tc100, '폐기', '포장 상자와 완충재는 재활용 분리배출 규정에 따라 종이류와 플라스틱류로 나누어 버리십시오.'),
  chunk('r100-safety', RP.tc100, '안전', '내부 부품을 임의로 분해하지 마십시오. 감전의 위험이 있으므로 수리는 공식 서비스센터에 요청하십시오.'),
  // TC-200 (같은 제조사·제품군, 다른 모델)
  chunk('r200-zz9q4', RP.tc200, '오류 표시', 'ZZ-9Q4는 이 모델에서 배수 펌프가 과열되었음을 뜻합니다. 30분간 전원을 끄고 식힌 뒤 다시 사용하십시오.', ['ZZ-9Q4']),
  chunk('r200-filter', RP.tc200, '필터 관리', '이 모델의 필터는 두 주에 한 번 분리해 청소해야 합니다. 마른 솔로 먼지를 털어 낸 뒤 끼우십시오.'),
  chunk('r200-install', RP.tc200, '설치', '벽에서 10cm 이상 띄워 설치하고 통풍구를 막지 마십시오.'),
  // TC-300 (지원 예정) — 청크가 있어도 검색되면 안 된다
  chunk('r300-filter', RP.tc300, '필터 관리', '지원 예정 모델의 필터는 일주일에 한 번 청소합니다.'),
];

export interface RetrievalCase {
  id: string;
  productId: string;
  query: string;
  /** 사전에 정의한 기대 근거 청크 ID (비어 있으면 근거가 없어야 하는 질문) */
  expected: string[];
  note: string;
}

/** 비교 실험용 질문과 기대 근거 — 결과를 보기 전에 정의했다. */
export const RETRIEVAL_CASES: RetrievalCase[] = [
  { id: 'q-filter-paraphrase', productId: RP.tc100, query: '필터는 얼마나 자주 씻어야 해요?', expected: ['r100-filter'], note: '의미 유사·표현 상이' },
  { id: 'q-power', productId: RP.tc100, query: '전원이 안 들어와요', expected: ['r100-power'], note: '의미 유사·표현 상이' },
  { id: 'q-noise', productId: RP.tc100, query: '소리가 너무 커요', expected: ['r100-noise'], note: '의미 유사·표현 상이' },
  { id: 'q-storage', productId: RP.tc100, query: '오랫동안 안 쓸 때 어떻게 보관하나요?', expected: ['r100-storage'], note: '의미 유사·표현 상이' },
  { id: 'q-disassemble', productId: RP.tc100, query: '직접 뜯어서 고쳐도 되나요?', expected: ['r100-safety'], note: '의미 유사·표현 상이' },
  { id: 'q-package', productId: RP.tc100, query: '종이 상자는 어떻게 버리나요?', expected: ['r100-package'], note: '의미 유사·표현 상이' },
  { id: 'q-code', productId: RP.tc100, query: 'ZZ-9Q4 표시됐어요', expected: ['r100-zz9q4'], note: '정확한 오류 코드' },
  { id: 'q-code-variant', productId: RP.tc100, query: '문이 안 닫혔다는 에러 E21이 떠요', expected: ['r100-e21'], note: '오류 코드 표기 변형(E21 ↔ E-21)' },
  { id: 'q-code-other-model', productId: RP.tc200, query: 'ZZ-9Q4 표시됐어요', expected: ['r200-zz9q4'], note: '같은 코드, 다른 모델' },
  { id: 'q-two-evidence', productId: RP.tc100, query: '안 켜질 때 서비스센터에 가야 하나요?', expected: ['r100-power', 'r100-safety'], note: '근거 2개' },
  { id: 'q-unrelated', productId: RP.tc100, query: '오늘 점심으로 뭐 먹을까', expected: [], note: '무관한 질문(근거 없음이 정답)' },
];
