/**
 * 프롬프트 템플릿 레지스트리. 문구는 JSON 파일로 분리해 코드 수정 없이 교체·실험할 수 있다(docs/rag.md §8).
 * 새 버전을 추가하려면 JSON 파일을 만들고 아래 TEMPLATES에 등록한 뒤 prompt.config.json의 promptVersion을 바꾼다.
 * 결과(GenerationResult)에는 사용한 템플릿 id가 promptVersion으로 기록된다.
 */
import answerV1 from './answer.v1.json';
import answerV2 from './answer.v2.json';
import answerV3 from './answer.v3.json';

/** 인용 규격: legacy=`[청크ID]`(구조로 인용 후보 추정), explicit=`[근거:청크ID]`(접두어로 문법 분리). 프롬프트 템플릿이 정한다. */
export type CitationSpec = 'legacy' | 'explicit';

export interface PromptTemplate {
  id: string;
  /** 이 템플릿이 모델에게 요구하는 인용 규격(없으면 legacy). 파서는 반드시 같은 규격으로 검증한다. */
  citationSpec?: CitationSpec;
  version: string;
  description: string;
  system: {
    intro: string;
    rules: string[];
    /** `{example}` 자리표시자를 포함해야 한다 */
    citation: string;
    /** 응답 유형 4종 이름을 모두 포함해야 한다 */
    responseType: string;
  };
  evidence: {
    heading: string;
    notice: string;
    /** `{chunkId}`, `{text}` 필수. 그 외 {product} {docTitle} {sectionLine} {basis} {urlLine} */
    itemTemplate: string;
    sectionLine: string;
    urlLine: string;
    truncatedMark: string;
    weakNote: string;
  };
  question: { heading: string; productLine: string };
}

const TEMPLATES: Record<string, PromptTemplate> = {
  [answerV1.id]: answerV1 as PromptTemplate,
  [answerV2.id]: answerV2 as PromptTemplate,
  [answerV3.id]: answerV3 as PromptTemplate,
};

export function citationSpecOf(t: Pick<PromptTemplate, 'citationSpec'>): CitationSpec {
  return t.citationSpec ?? 'legacy';
}

/** 템플릿 구조 검증. 문제 목록을 돌려준다(비어 있으면 유효). */
export function validatePromptTemplate(t: PromptTemplate): string[] {
  const problems: string[] = [];
  const nonEmpty = (v: unknown, name: string) => {
    if (typeof v !== 'string' || v.trim().length === 0) problems.push(`${name}가 비어 있습니다.`);
  };
  nonEmpty(t.id, 'id');
  nonEmpty(t.system?.intro, 'system.intro');
  nonEmpty(t.system?.citation, 'system.citation');
  nonEmpty(t.system?.responseType, 'system.responseType');
  nonEmpty(t.evidence?.heading, 'evidence.heading');
  nonEmpty(t.evidence?.itemTemplate, 'evidence.itemTemplate');
  nonEmpty(t.question?.heading, 'question.heading');
  if (!Array.isArray(t.system?.rules) || t.system.rules.length === 0) problems.push('system.rules가 비어 있습니다.');
  if (t.system?.citation && !t.system.citation.includes('{example}')) problems.push("system.citation에 '{example}'이 없습니다.");
  if (t.citationSpec !== undefined && t.citationSpec !== 'legacy' && t.citationSpec !== 'explicit') problems.push('citationSpec은 legacy 또는 explicit이어야 합니다.');
  if (t.citationSpec === 'explicit' && t.system?.citation && !t.system.citation.includes('근거:')) problems.push("explicit 규격 템플릿의 system.citation에 '근거:' 접두어 설명이 없습니다.");
  for (const k of ['{chunkId}', '{text}']) {
    if (t.evidence?.itemTemplate && !t.evidence.itemTemplate.includes(k)) problems.push(`evidence.itemTemplate에 '${k}'가 없습니다.`);
  }
  for (const type of ['answered', 'partial', 'no_evidence', 'safety_refusal']) {
    if (t.system?.responseType && !t.system.responseType.includes(type)) problems.push(`system.responseType에 '${type}'가 없습니다.`);
  }
  return problems;
}

export function listPromptVersions(): string[] {
  return Object.keys(TEMPLATES);
}

export function getPromptTemplate(version: string): PromptTemplate | null {
  return TEMPLATES[version] ?? null;
}
