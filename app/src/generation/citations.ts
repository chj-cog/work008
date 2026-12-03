/**
 * 인용 ID 검증 (docs/rag.md §9). 코드로 검증하는 것은 "ID가 유효한가"뿐이다.
 * - 유효 = 이번 프롬프트에 실제로 전달된 근거이고 선택 제품에 적용되는 청크.
 * - 검색 후보였어도 프롬프트에 포함되지 않았으면 유효 인용으로 인정하지 않는다.
 * - 유효한 ID가 답변 내용을 실제로 뒷받침하는지(의미적 근거성)는 확인하지 않는다 → A-10.
 */
import type { CitationSpec } from '../prompts';
import { RESPONSE_TYPES, type Chunk, type Product } from '../types';
import type { CitationReport, CitationSource, CitationStatus, EvidenceItem, InvalidCitation, MalformedMarker } from './types';

const ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 인용 형식(`[{chunkId}]`)에서 마커 정규식을 만든다. 마커 안의 쉼표·공백 구분 여러 ID도 허용한다. */
export function citationMarkerRegex(format: string): RegExp {
  const i = format.indexOf('{chunkId}');
  const prefix = i >= 0 ? format.slice(0, i) : '[';
  const suffix = i >= 0 ? format.slice(i + '{chunkId}'.length) : ']';
  const end = escapeRe(suffix);
  return new RegExp(`${escapeRe(prefix)}((?:(?!${end}).)+)${end}`, 'g');
}

/** explicit 규격의 마커 형식. 접두어 "근거:"가 문법을 분리하므로 구조 추정이 필요 없다. */
export const EXPLICIT_CITATION_FORMAT = '[근거:{chunkId}]';

/** 인용 규격에 맞는 마커 형식. legacy는 설정(citationFormat), explicit은 고정 형식이다. */
export function citationFormatFor(spec: CitationSpec, configured: string): string {
  return spec === 'explicit' ? EXPLICIT_CITATION_FORMAT : configured;
}

export interface CitationCandidate {
  /** 마커 전체 문자열 */
  marker: string;
  ids: string[];
}

const SEPARATOR = /[-_.:]/;
/** 응답 유형 표시 단어(프로토콜 토큰). 청크 ID와 같은 값이 아니면 인용으로 보지 않는다. */
const PROTOCOL_WORDS: ReadonlySet<string> = new Set(RESPONSE_TYPES);

/** 인용 후보 판별에 쓰는 데이터셋 문맥. 없으면(구버전 호출) ID 모양이면 모두 후보로 본다. */
export interface CitationContext {
  /** 데이터셋의 모든 청크 ID(이번 프롬프트 포함 여부와 무관) */
  knownIds: ReadonlySet<string>;
}

export type BracketTokenKind =
  | 'known_id' // 데이터셋에 있는 청크 ID (유효·다른 모델·프롬프트 제외 판정은 검증 단계)
  | 'unknown_id_like' // 데이터셋에 없지만 청크 ID처럼 생긴 토큰 → 존재하지 않는 ID 인용 시도
  | 'plain'; // 일반 대괄호 표현 (인용이 아님)

/**
 * 대괄호 안의 토큰 하나가 인용 시도인지 일반 표현인지 구분한다. 특정 단어(예: TEST)를 예외로 두지 않고 구조로 판단한다.
 * 1) 데이터셋에 있는 ID면 인용. 2) ID 모양(영숫자 시작, 영숫자·._:-)이 아니면 일반. 3) 알려진 오류 코드·응답 유형 단어는 일반.
 * 4) 데이터셋의 모든 ID가 구분자(-_.:)를 갖는 경우, 구분자가 없는 토큰(TEST, Note, 1)은 일반.
 * 5) 그 외(구분자가 있는 ID 모양)는 존재하지 않는 ID 인용 시도로 본다 — 허위 인용을 놓치지 않기 위해 보수적으로 판정한다.
 * 한계: 구분자가 있는 일반 영문 표현(예: [well-known])은 인용 시도로 오탐될 수 있다. 구조만으로는 구별할 수 없으므로 명시적 인용 마커 규격이 별도 개선 후보다(docs/rag.md §13.10).
 */
export function classifyBracketToken(token: string, ctx: CitationContext | undefined, knownErrorCodes: ReadonlySet<string> = new Set()): BracketTokenKind {
  if (token.length === 0 || !ID_SHAPE.test(token)) return 'plain';
  if (ctx?.knownIds.has(token)) return 'known_id';
  if (knownErrorCodes.has(normalizeCode(token))) return 'plain';
  if (!ctx) return 'unknown_id_like'; // 문맥 없음: 기존 동작
  if (PROTOCOL_WORDS.has(token.toLowerCase())) return 'plain';
  const ids = [...ctx.knownIds];
  const idsAllHaveSeparator = ids.length > 0 && ids.every((id) => SEPARATOR.test(id));
  if (idsAllHaveSeparator && !SEPARATOR.test(token)) return 'plain';
  return 'unknown_id_like';
}

export interface ExtractResult {
  candidates: CitationCandidate[];
  /** 인용으로 보지 않고 본문에 그대로 둔 대괄호 표현(마커 전체) */
  plainBrackets: string[];
}

/** 답변의 대괄호 표현을 인용 후보와 일반 표현으로 나눈다. */
export function classifyBrackets(text: string, format: string, knownErrorCodes: ReadonlySet<string> = new Set(), ctx?: CitationContext): ExtractResult {
  const candidates: CitationCandidate[] = [];
  const plainBrackets: string[] = [];
  for (const m of text.matchAll(citationMarkerRegex(format))) {
    const inner = m[1] as string;
    const tokens = inner.split(/[,;、\s]+/).filter((t) => t.length > 0);
    const ids = tokens.filter((t) => classifyBracketToken(t, ctx, knownErrorCodes) !== 'plain');
    if (ids.length > 0) candidates.push({ marker: m[0], ids });
    else plainBrackets.push(m[0]);
  }
  return { candidates, plainBrackets };
}

/** 답변에서 인용 마커와 후보 ID를 추출한다. ID 모양이 아닌 토큰, 알려진 오류 코드, (문맥이 있으면) 일반 대괄호 표현은 인용으로 보지 않는다. */
export function extractCitations(text: string, format: string, knownErrorCodes: ReadonlySet<string> = new Set(), ctx?: CitationContext): CitationCandidate[] {
  return classifyBrackets(text, format, knownErrorCodes, ctx).candidates;
}

export function normalizeCode(code: string): string {
  return code.toUpperCase().replace(/[\s_-]+/g, '');
}

export interface VerifyParams {
  text: string;
  format: string;
  /** 이번 프롬프트에 실제로 전달된 근거 */
  promptEvidence: readonly EvidenceItem[];
  /** 검색 후보 ID(전달 여부와 무관) — 무효 인용이 검색 후보였는지 구분하는 데 쓴다 */
  retrievedIds: ReadonlySet<string>;
  chunkById: ReadonlyMap<string, Chunk>;
  productId: string;
  /** 답변이 끝까지 생성되었는지(인용 누락 경고 여부) */
  textComplete: boolean;
  /** 인용 규격(기본 legacy). 프롬프트 템플릿의 citationSpec과 같아야 한다 */
  spec?: CitationSpec;
}

export interface VerifyOutcome {
  report: CitationReport;
  /** 무효 인용 마커를 제거(또는 무효 ID만 제거)한 표시용 텍스트 */
  sanitizedText: string;
}

export function verifyCitations(p: VerifyParams): VerifyOutcome {
  if (p.spec === 'explicit') return verifyExplicit(p);
  const promptIds = new Set(p.promptEvidence.map((e) => e.chunkId));
  const errorCodes = new Set<string>();
  for (const c of p.chunkById.values()) for (const code of c.errorCodes) errorCodes.add(normalizeCode(code));

  const ctx: CitationContext = { knownIds: new Set(p.chunkById.keys()) };
  const { candidates, plainBrackets } = classifyBrackets(p.text, p.format, errorCodes, ctx);
  const valid: string[] = [];
  const invalid = new Map<string, InvalidCitation>();
  const verdict = new Map<string, boolean>();

  const judge = (id: string): boolean => {
    const cached = verdict.get(id);
    if (cached !== undefined) return cached;
    let ok = false;
    const chunk = p.chunkById.get(id);
    if (!chunk) invalid.set(id, { id, reason: 'unknown_id', retrieved: false });
    else if (!promptIds.has(id)) invalid.set(id, { id, reason: 'not_in_prompt', retrieved: p.retrievedIds.has(id) });
    else if (!chunk.productIds.includes(p.productId)) invalid.set(id, { id, reason: 'wrong_product', retrieved: true });
    else {
      ok = true;
      if (!valid.includes(id)) valid.push(id);
    }
    verdict.set(id, ok);
    return ok;
  };

  let sanitized = p.text;
  for (const cand of candidates) {
    const oks = cand.ids.map(judge);
    if (oks.every(Boolean)) continue;
    // 유효한 ID만 남기고 무효 ID는 표시에서 제거한다. 모두 무효면 마커 전체를 제거한다.
    const keptIds = cand.ids.filter((_, i) => oks[i]);
    const replacement = keptIds.length > 0 ? p.format.replace('{chunkId}', keptIds.join(', ')) : '';
    sanitized = sanitized.split(cand.marker).join(replacement);
  }
  // 본문 중간에 다시 적힌 응답 유형 표시([응답유형: …])는 프로토콜 표시이므로 사용자 표시 텍스트에서 제거한다(첫 줄 표시는 스트림 필터가 이미 분리).
  sanitized = sanitized.replace(/[ \t]*\[응답유형:\s*[A-Za-z_]+\s*\]/g, '');
  if (sanitized !== p.text) sanitized = sanitized.replace(/[ \t]+([.,!?。])/g, '$1').replace(/[ \t]{2,}/g, ' ');

  const invalidList = [...invalid.values()];
  let status: CitationStatus;
  if (p.text.trim().length === 0) status = 'not_checked';
  else if (candidates.length === 0) status = p.textComplete ? 'missing' : 'not_checked';
  else if (invalidList.length === 0) status = 'ok';
  else if (valid.length === 0) status = 'all_invalid';
  else status = 'partially_invalid';

  const counts = new Map<string, number>();
  for (const cand of candidates) for (const id of new Set(cand.ids)) counts.set(id, (counts.get(id) ?? 0) + 1);
  const duplicateIds = [...counts].filter(([, n]) => n > 1).map(([id]) => id);
  return { report: { spec: 'legacy', legacyIds: [], malformedMarkers: [], duplicateIds, status, validIds: valid, invalid: invalidList, plainBrackets, malformedIds: findMalformed(p.text, candidates, ctx.knownIds), semanticallyVerified: false }, sanitizedText: sanitized.trim() };
}

/** 알려진 청크 ID가 인용 마커 밖에 적힌 경우(예: (r100-filter), 청크ID=r100-filter, 닫는 괄호 누락). 인용으로 인정하지 않고 기록만 한다. */
function findMalformed(text: string, candidates: readonly CitationCandidate[], knownIds: ReadonlySet<string>): string[] {
  let rest = text;
  for (const c of candidates) rest = rest.split(c.marker).join(' ');
  const found: string[] = [];
  for (const id of knownIds) {
    if (id.length < 3) continue;
    const re = new RegExp(`(?<![A-Za-z0-9._:-])${escapeRe(id)}(?![A-Za-z0-9._:-])`);
    if (re.test(rest)) found.push(id);
  }
  return found;
}

const URL_RE = /https?:\/\/[^\s)\]>"'」』]+/g;

/** 모델이 쓴 URL 중 검증된 근거 URL이 아닌 것을 제거한다. 제거 개수를 돌려준다. */
export function stripUnverifiedUrls(text: string, allowedUrls: ReadonlySet<string>): { text: string; removed: number } {
  let removed = 0;
  const out = text.replace(URL_RE, (u) => {
    const clean = u.replace(/[.,;:]+$/, '');
    if (allowedUrls.has(clean)) return u;
    removed += 1;
    return '[검증되지 않은 링크 제거]';
  });
  return { text: out, removed };
}

// ── explicit 규격: [근거:청크ID] ────────────────────────────────

const EXPLICIT_RE = /\[근거:([^\]\n]*)\]/g;
const ANY_BRACKET_RE = /\[([^\]\n]*)\]/g;
// 접두어를 쓰려 했지만 형식이 틀린 표현: [근거 id] [출처:id] [근거：id] [근거-id]
const BAD_PREFIX_RE = /^\s*(?:근거|출처|인용)\s*[:：=\-–—·]?\s*(.*)$/;

interface Span {
  start: number;
  end: number;
  text: string;
}

/**
 * explicit 규격 검증: 접두어 `[근거:ID]`가 있는 마커만 인용으로 본다.
 * - 정상 마커의 ID는 유효/존재하지 않음/다른 제품/프롬프트 제외로 판정한다.
 * - 접두어가 있는 존재하지 않는 ID는 무효(표시에서 제거), 형식이 틀린 마커는 malformedMarkers로 기록하고 표시에서 제거한다.
 * - 접두어 없는 `[청크ID]`(구형)는 출처로 인정하지 않는다. 알려진 청크 ID이면 legacyIds로 기록하고 표시에서 제거, 그 밖의 대괄호는 일반 표현으로 본문에 유지한다.
 * 완성되지 않은 마커(`[근거:r1`)는 닫는 괄호가 없으므로 unclosed로 기록하며 유효 출처가 되지 않는다. 검증은 완료된 전체 답변에 대해서만 수행한다.
 * semanticallyVerified는 항상 false다.
 */
function verifyExplicit(p: VerifyParams): VerifyOutcome {
  const promptIds = new Set(p.promptEvidence.map((e) => e.chunkId));
  const knownIds = new Set(p.chunkById.keys());
  const text = p.text;
  const ID_OK = (s: string) => ID_SHAPE.test(s);

  const wellFormed: Span[] = [];
  const malformed: MalformedMarker[] = [];
  const malformedSpans: Span[] = [];
  const candidates: { span: Span; id: string }[] = [];
  const legacySpans: Span[] = [];
  const legacyIds: string[] = [];
  const plainBrackets: string[] = [];

  for (const m of text.matchAll(EXPLICIT_RE)) {
    const span = { start: m.index as number, end: (m.index as number) + m[0].length, text: m[0] };
    wellFormed.push(span);
    const inner = (m[1] as string).trim();
    if (inner.length === 0) {
      malformed.push({ marker: m[0], reason: 'empty_id' });
      malformedSpans.push(span);
    } else if (/[,;、\s]/.test(inner)) {
      malformed.push({ marker: m[0], reason: 'multiple_ids' });
      malformedSpans.push(span);
    } else if (!ID_OK(inner)) {
      malformed.push({ marker: m[0], reason: 'invalid_id_shape' });
      malformedSpans.push(span);
    } else candidates.push({ span, id: inner });
  }
  const inWellFormed = (i: number) => wellFormed.some((s) => i >= s.start && i < s.end);

  for (const m of text.matchAll(ANY_BRACKET_RE)) {
    const start = m.index as number;
    if (inWellFormed(start)) continue;
    const span = { start, end: start + m[0].length, text: m[0] };
    const inner = (m[1] as string).trim();
    const bad = BAD_PREFIX_RE.exec(inner);
    if (bad && ID_OK((bad[1] as string).trim().split(/[,;、\s]+/)[0] ?? '')) {
      malformed.push({ marker: m[0], reason: 'bad_prefix' });
      malformedSpans.push(span);
      continue;
    }
    const tokens = inner.split(/[,;、\s]+/).filter((t) => t.length > 0);
    const known = tokens.filter((t) => knownIds.has(t));
    if (known.length > 0 && known.length === tokens.length) {
      legacySpans.push(span);
      for (const id of known) if (!legacyIds.includes(id)) legacyIds.push(id);
    } else plainBrackets.push(m[0]);
  }
  // 닫는 괄호가 없는 마커(스트림 끊김·형식 오류)
  for (const m of text.matchAll(/\[근거:[^\]\n]*(?=\n|$)/g)) {
    const start = m.index as number;
    if (inWellFormed(start)) continue;
    malformed.push({ marker: m[0], reason: 'unclosed' });
    malformedSpans.push({ start, end: start + m[0].length, text: m[0] });
  }

  const valid: string[] = [];
  const invalid = new Map<string, InvalidCitation>();
  const verdict = new Map<string, boolean>();
  const judge = (id: string): boolean => {
    const cached = verdict.get(id);
    if (cached !== undefined) return cached;
    let ok = false;
    const chunk = p.chunkById.get(id);
    if (!chunk) invalid.set(id, { id, reason: 'unknown_id', retrieved: false });
    else if (!promptIds.has(id)) invalid.set(id, { id, reason: 'not_in_prompt', retrieved: p.retrievedIds.has(id) });
    else if (!chunk.productIds.includes(p.productId)) invalid.set(id, { id, reason: 'wrong_product', retrieved: true });
    else {
      ok = true;
      valid.push(id);
    }
    verdict.set(id, ok);
    return ok;
  };
  const counts = new Map<string, number>();
  for (const c of candidates) {
    judge(c.id);
    counts.set(c.id, (counts.get(c.id) ?? 0) + 1);
  }
  const duplicateIds = [...counts].filter(([, n]) => n > 1).map(([id]) => id);

  // 표시용 텍스트: 무효 마커·형식 오류 마커·구형 ID 대괄호를 제거하고 유효 마커와 일반 대괄호는 그대로 둔다.
  const removals: Span[] = [...malformedSpans, ...legacySpans, ...candidates.filter((c) => !verdict.get(c.id)).map((c) => c.span)].sort((a, b) => b.start - a.start);
  let sanitized = text;
  for (const r of removals) sanitized = sanitized.slice(0, r.start) + sanitized.slice(r.end);
  sanitized = sanitized.replace(/[ \t]*\[응답유형:\s*[A-Za-z_]+\s*\]/g, '');
  if (sanitized !== text) sanitized = sanitized.replace(/[ \t]+([.,!?。])/g, '$1').replace(/[ \t]{2,}/g, ' ');

  // 마커 밖에 적힌 알려진 ID(괄호 없이 쓴 경우). 이미 인용·진단으로 처리된 부분은 제외한다.
  let rest = text;
  for (const s of [...wellFormed, ...legacySpans, ...malformedSpans].sort((a, b) => b.start - a.start)) rest = rest.slice(0, s.start) + ' ' + rest.slice(s.end);
  const malformedIds = findMalformed(rest, [], knownIds);

  const invalidList = [...invalid.values()];
  const attempts = invalidList.length + malformed.length + legacyIds.length;
  let status: CitationStatus;
  if (text.trim().length === 0) status = 'not_checked';
  else if (valid.length === 0 && attempts === 0) status = p.textComplete ? 'missing' : 'not_checked';
  else if (valid.length === 0) status = 'all_invalid';
  else status = attempts === 0 ? 'ok' : 'partially_invalid';

  return { report: { spec: 'explicit', legacyIds, malformedMarkers: malformed, duplicateIds, status, validIds: valid, invalid: invalidList, plainBrackets, malformedIds, semanticallyVerified: false }, sanitizedText: sanitized.trim() };
}

/** 유효 인용의 출처 정보를 실제 데이터셋(청크·제품)에서 가져온다. 모델이 쓴 문자열은 사용하지 않는다. */
export function buildCitationSources(validIds: readonly string[], chunkById: ReadonlyMap<string, Chunk>, product: Pick<Product, 'id' | 'displayName'> | null, productId: string): CitationSource[] {
  const out: CitationSource[] = [];
  for (const id of validIds) {
    const c = chunkById.get(id);
    if (c) out.push({ chunkId: c.id, docTitle: c.docTitle, section: c.section, productId, productName: product?.displayName ?? null, sourceUrl: c.sourceUrl });
  }
  return out;
}

/**
 * 스트리밍 표시용: 아직 닫히지 않은 마지막 대괄호(분할된 마커 `[근`, `[근거:r200-`)를 숨긴다.
 * 스트리밍 중 텍스트는 검증 전이며, 완성되지 않은 마커는 출처로 표시하면 안 된다. 최종 표시는 검증된 finalAnswer만 쓴다.
 */
export function hideIncompleteMarker(streamingText: string): string {
  const i = streamingText.lastIndexOf('[');
  if (i < 0) return streamingText;
  return streamingText.indexOf(']', i) < 0 && streamingText.length - i <= 120 && !streamingText.slice(i).includes('\n') ? streamingText.slice(0, i) : streamingText;
}

/** 인용 규격 이름(진단 표시용) */
export type { CitationSpec };
