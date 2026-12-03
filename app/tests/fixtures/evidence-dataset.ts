/**
 * 근거 보존 정책(A-8.1) 검증용 가상 데이터. 제조사 testco의 가상 제품 TC-700이며 실제 제품·자료와 무관하다.
 * 운영 데이터·번들에 포함되지 않는다. 각 청크는 legacy 절삭이 놓치기 쉬운 형태(정중한 금지, 키워드 없는 금지,
 * 조건과 수치 분리, 여러 단계 절차, 단위·수치, 포함 관계, 예산 초과)를 하나씩 담는다.
 */
import type { Chunk, Product } from '../../src/types';
import { RAG_CHUNKS, RAG_PRODUCTS } from './rag-dataset';

export const EP = { tc700: 'testco-tc-700' };

const base = RAG_CHUNKS[0] as Chunk;
const baseProduct = RAG_PRODUCTS[0] as Product;

export const EVIDENCE_PRODUCT: Product = { ...baseProduct, id: EP.tc700, modelName: 'TC-700', displayName: '[TEST] 가상 가습기 TC-700' };

/** 판단에 영향이 없는 일반 설명 문장(숫자·안전 키워드·금지 표현 없음) */
export const FILLER = '이 단계에서는 제품 외관과 부속품의 상태를 눈으로 천천히 살펴 주세요.';
const fillers = (n: number): string => Array.from({ length: n }, () => FILLER).join(' ');

function chunk(id: string, section: string, text: string): Chunk {
  return { ...base, id, productIds: [EP.tc700], section, docTitle: '가상 가습기 안전 안내', errorCodes: [], text };
}

export const POLITE_SENTENCE = '물통을 가득 채우지 마세요.';
export const NOKEYWORD_SENTENCE = '전원을 켠 채로 부품을 빼 두는 일은 해서는 안 됩니다.';
export const CONDITION_SENTENCE = '물의 온도가 높게 느껴지는 경우에만 아래 대기 시간을 따르십시오.';
export const NUMBER_SENTENCE = '대기 시간은 30분입니다.';

export const EVIDENCE_CHUNKS: Chunk[] = [
  // 정중한 금지형(안전 키워드 없음) — 앞쪽 일반 문장이 한도를 채우면 legacy는 생략한다
  chunk('s-polite', '물 채우기', `${fillers(18)} ${POLITE_SENTENCE}`),
  // 안전 키워드 없는 금지 표현
  chunk('s-nokeyword', '부품 관리', `${fillers(18)} ${NOKEYWORD_SENTENCE}`),
  // 조건(키워드·숫자 없음)과 수치가 서로 다른 문장에 있음 — legacy는 수치 문장만 남기고 조건 문장을 생략한다
  chunk('s-split', '대기 시간', `${fillers(20)} ${CONDITION_SENTENCE} ${fillers(2)} ${NUMBER_SENTENCE}`),
  // 여러 단계의 안전 절차(키워드·숫자가 섞여 있음)
  chunk(
    's-steps',
    '정비 절차',
    `${fillers(8)} 먼저 전원 스위치를 끄십시오. 다음으로 전원 플러그를 뽑으십시오. ${fillers(8)} 그다음 본체를 10분간 식히십시오. 마지막으로 물통을 분리해 비우십시오. ${fillers(4)} 이 순서를 바꾸지 마세요.`,
  ),
  // 단위와 수치
  chunk('s-unit', '사용 환경', `${fillers(20)} 사용 온도는 5℃ 이상 35℃ 이하이며 물통 용량은 2.5L입니다.`),
  // 포함 관계: B는 A 전체에 안전 조건 문장을 더한 더 긴 청크
  chunk('s-sub-a', '보관', '보관할 때는 물통을 비우고 말리십시오.'),
  chunk('s-sub-b', '보관', '보관할 때는 물통을 비우고 말리십시오. 습기가 남은 채로 뚜껑을 닫지 마세요.'),
  // 일반 짧은 청크(회귀 확인용)
  chunk('s-plain', '소개', '이 제품은 작은 방에서 사용하는 가습기입니다.'),
  // 예산을 혼자서도 넘는 안전 근거
  chunk('s-huge', '긴 안전 안내', `${fillers(130)} 화재 위험이 있으므로 절대 분해하지 마세요.`),
];

export const EVIDENCE_PRODUCTS: Product[] = [EVIDENCE_PRODUCT];
