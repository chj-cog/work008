/**
 * 근거 데이터 조립·프롬프트 입력 정리.
 * - 모든 값은 검증된 청크 데이터에서 가져온다(모델이 만든 URL·ID를 쓰지 않는다).
 * - 근거·질문·대화 기록의 꺾쇠(<, >)는 무력화해 근거 블록 태그를 위조하거나 닫을 수 없게 한다.
 */
import type { PromptConfig } from '../config';
import type { PromptTemplate } from '../prompts';
import type { Chunk, Product } from '../types';
import type { EvidenceItem } from './types';

/** 프롬프트 구분자(<근거>)를 위조하지 못하도록 꺾쇠를 비슷한 문자로 바꾼다. */
export function neutralizeMarkup(text: string): string {
  return text.replace(/</g, '‹').replace(/>/g, '›');
}

export function normalizeForCompare(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

const SAFETY_WORDS = [
  '경고', '주의', '위험', '감전', '화재', '폭발', '화상', '부상', '질식', '가스', '냉매', '누출', '연기', '타는',
  '금지', '하지 마', '마십시오', '말고', '반드시', '절대', '서비스센터', '안전', '차단', '플러그', '분해',
];

/** 정중한·간접 금지·의무 표현(안전 키워드 없이도 금지를 뜻하는 어미). 문장 선택이 아니라 누락 위험 표시에만 쓴다. */
const PROHIBITION_PATTERNS = [/마세요/, /마십시오/, /마시오/, /말 것/, /말고/, /않도록/, /않아야/, /않으면 안/, /하면 안/, /삼가/, /금지/, /해서는 안/, /하지 않/, /해야 합니다/, /해야 한다/, /하십시오/];
const UNIT_NUMBER = /\d+\s*(?:분|초|시간|일|개월|주|회|도|℃|°C|cm|mm|m|kg|g|ml|mL|L|W|kW|V|A|%|bar|kPa|MPa)/;

export type RiskSignal = 'safety_keyword' | 'prohibition' | 'numeric';

/** 청크 본문의 위험·중요 신호. 안전 메타데이터가 없는 현재 스키마에서 "누락되면 위험할 수 있음"을 표시하는 휴리스틱이다. */
export function riskSignals(text: string): RiskSignal[] {
  const out: RiskSignal[] = [];
  if (SAFETY_WORDS.some((w) => text.includes(w))) out.push('safety_keyword');
  if (PROHIBITION_PATTERNS.some((re) => re.test(text))) out.push('prohibition');
  if (UNIT_NUMBER.test(text) || /\d/.test(text)) out.push('numeric');
  return out;
}

/** 누락 시 위험할 수 있는 근거인지(안전 키워드 또는 금지·의무 표현). 수치만 있는 경우는 포함하지 않는다. */
export function isRiskChunkText(text: string): boolean {
  const s = riskSignals(text);
  return s.includes('safety_keyword') || s.includes('prohibition');
}

/** 안전 조건이나 수치가 담긴 문장인지 (길이 제한으로 생략하면 안 된다). */
export function isCriticalSentence(sentence: string): boolean {
  return /\d/.test(sentence) || SAFETY_WORDS.some((w) => sentence.includes(w));
}

export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?。])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * 근거 본문 길이 제한. 문장 중간은 자르지 않는다.
 * 안전·수치 문장은 항상 보존하고, 나머지 문장은 앞에서부터 한도까지만 채운다(원래 순서 유지).
 * 안전·수치 문장만으로 한도를 넘으면 그대로 두고(생략 없음), 전체 입력 예산에서 처리한다.
 */
export function limitEvidenceText(text: string, maxChars: number, truncatedMark: string): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  const sentences = splitSentences(text);
  const keep = sentences.map((s) => isCriticalSentence(s));
  let used = sentences.reduce((n, s, i) => (keep[i] ? n + s.length + 1 : n), 0);
  for (let i = 0; i < sentences.length; i++) {
    if (keep[i]) continue;
    const len = (sentences[i] as string).length + 1;
    if (used + len > maxChars && used > 0) break;
    keep[i] = true;
    used += len;
  }
  if (keep.every(Boolean)) return { text, truncated: false };
  const kept = sentences.filter((_, i) => keep[i]);
  return { text: `${kept.join(' ')} ${truncatedMark}`, truncated: true };
}

const APPLICABILITY_LABEL: Record<string, string> = {
  model_listed: '자료가 해당 모델을 명시함',
  support_page_linked: '해당 모델의 공식 지원 페이지에 게시된 자료',
};

export function buildEvidenceItem(chunk: Chunk, product: Product, rank: number, cfg: Pick<PromptConfig, 'maxEvidenceChars'> & Partial<Pick<PromptConfig, 'evidencePolicy'>>, tpl: PromptTemplate): EvidenceItem {
  // whole_chunk: 청크는 의미 단위이므로 문장을 생략하지 않는다. legacy(기본·기준선): 길이 제한 적용.
  const limited = cfg.evidencePolicy === 'whole_chunk' ? { text: chunk.text, truncated: false } : limitEvidenceText(chunk.text, cfg.maxEvidenceChars, tpl.evidence.truncatedMark);
  return {
    chunkId: chunk.id,
    productId: product.id,
    productName: product.displayName,
    manufacturer: product.manufacturer,
    modelName: product.modelName,
    docTitle: chunk.docTitle,
    section: chunk.section,
    text: limited.text,
    originalLength: chunk.text.length,
    truncated: limited.truncated,
    sourceUrl: chunk.sourceUrl,
    applicability: chunk.applicability,
    applicabilityNote: chunk.applicabilityNote,
    rank,
    oversize: chunk.text.length > cfg.maxEvidenceChars,
  };
}

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? (values[k] as string) : m));
}

/** 근거 1개를 프롬프트 블록 문자열로 만든다. */
export function formatEvidenceItem(item: EvidenceItem, tpl: PromptTemplate, cfg: Pick<PromptConfig, 'includeSectionInEvidence' | 'includeSourceUrlInPrompt'>): string {
  const n = neutralizeMarkup;
  // 적용 근거 설명에 URL이 들어 있을 수 있다. URL을 프롬프트에 넣지 않는 설정이면 함께 제거한다(출처 링크는 청크 데이터에서만 표시).
  const note = cfg.includeSourceUrlInPrompt ? item.applicabilityNote : item.applicabilityNote.replace(/https?:\/\/\S+/g, '[URL 생략]');
  const basis = [APPLICABILITY_LABEL[item.applicability] ?? item.applicability, note].filter((s) => s.length > 0).join(' / ');
  return fill(tpl.evidence.itemTemplate, {
    chunkId: n(item.chunkId),
    product: n(item.productName),
    docTitle: n(item.docTitle),
    sectionLine: cfg.includeSectionInEvidence && item.section.length > 0 ? fill(tpl.evidence.sectionLine, { section: n(item.section) }) : '',
    basis: n(basis),
    urlLine: cfg.includeSourceUrlInPrompt ? fill(tpl.evidence.urlLine, { sourceUrl: n(item.sourceUrl) }) : '',
    text: n(item.text),
  });
}
