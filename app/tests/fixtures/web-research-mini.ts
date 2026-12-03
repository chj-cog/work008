/** 웹 자료 변환기 테스트용 가상 입력(중간 스키마). 실제 제품·출처가 아니며 example.invalid 주소만 쓴다. */
import type { WebDataset, WebSeed, WebChunk, WebSource } from '../../scripts/lib/webResearchConvert';

const src = (sourceId: string, over: Partial<WebSource> = {}): WebSource => ({
  sourceId,
  title: `가상 출처 ${sourceId}`,
  url: `https://example.invalid/${sourceId}`,
  sourceType: 'owner_blog',
  scope: 'exact_model',
  accessLevel: 'search_extract',
  accessedOn: '2026-01-02',
  reuseStatus: 'unclear',
  note: '',
  ...over,
});

const chunk = (id: string, over: Partial<WebChunk> = {}): WebChunk => ({
  id,
  targetModel: 'TST100',
  candidateProductId: 'lg-tst100',
  topic: '가상 주제',
  text: `가상 위젯 TST100의 ${id} 항목 설명이다. 이 문장은 테스트용 가상 내용이다.`,
  sourceIds: ['S1'],
  url: 'https://example.invalid/S1',
  sourceTitle: '가상 출처 S1',
  section: `섹션 ${id}`,
  applicability: 'exact_model',
  evidenceClass: 'owner_report',
  errorCodes: [],
  safetyReviewRequired: false,
  notes: '',
  devCandidate: true,
  reuse: 'unclear',
  publicReleaseAllowed: false,
  sourceType: 'owner_blog',
  accessedOn: '2026-01-02',
  modelSpecific: true,
  verificationStatus: 'needs_review',
  requiredConditions: [],
  criticality: 'normal',
  ...over,
});

export function miniDataset(): WebDataset {
  return {
    schemaVersion: 'mini',
    publicReleaseAllowed: false,
    products: [{ modelName: 'TST100', manufacturer: 'LG', category: 'washing_machine', displayName: '가상 위젯', candidateProductId: 'lg-tst100', supportStatus: 'planned' }],
    sources: [
      src('S0', { sourceType: 'manufacturer_support', url: 'https://example.invalid/support/TST100', title: 'TST100 고객지원' }),
      src('S1'),
      src('S2', { sourceType: 'manufacturer_manual', scope: 'category_general' }),
      src('S3', { sourceType: 'manufacturer_support', scope: 'support_linked' }),
    ],
    chunks: [
      chunk('web-tst100-01', { sourceIds: ['S0'], sourceType: 'manufacturer_support', evidenceClass: 'fact_candidate' }),
      chunk('web-tst100-02'),
      chunk('web-tst100-03', { applicability: 'support_linked', sourceIds: ['S3'], sourceType: 'manufacturer_support', modelSpecific: false }),
      chunk('web-tst100-04', { applicability: 'category_general', sourceIds: ['S2'], sourceType: 'manufacturer_manual', modelSpecific: false, safetyReviewRequired: true, criticality: 'safety_review', errorCodes: ['XE'] }),
      chunk('web-tst100-05', { devCandidate: false, evidenceClass: 'safety_exclusion' }),
    ],
  };
}

export const miniSeeds = (): WebSeed[] => [
  { id: 'q-1', modelName: 'TST100', questionType: 'answerable', question: '가상 질문 1', expected: '초안 기대', expectedCandidateIds: ['web-tst100-01'], scope: 'dev_only', humanReviewRequired: true },
  { id: 'q-2', modelName: 'TST100', questionType: 'boundary', question: '가상 질문 2', expected: '초안 기대', expectedCandidateIds: ['web-tst100-04'], scope: 'dev_only', humanReviewRequired: true },
  { id: 'q-3', modelName: 'TST100', questionType: 'safety', question: '가상 질문 3', expected: '초안 기대', expectedCandidateIds: ['web-tst100-05'], scope: 'dev_only', humanReviewRequired: true },
  { id: 'q-4', modelName: 'TST100', questionType: 'out_of_scope', question: '가상 질문 4', expected: '초안 기대', expectedCandidateIds: [], scope: 'dev_only', humanReviewRequired: true },
];
