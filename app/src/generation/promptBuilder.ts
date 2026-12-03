import type { LlmMessage } from '../api/client';
import type { PromptConfig } from '../config';
import { citationSpecOf, type PromptTemplate } from '../prompts';
import { citationFormatFor } from './citations';
import { formatEvidenceItem, neutralizeMarkup } from './evidence';
import type { PromptBuilder, PromptInput } from './types';

/** 인용 형식 `[{chunkId}]`의 예시 문자열 */
export function citationExample(format: string): string {
  return format.replace('{chunkId}', '청크ID');
}

/**
 * 메시지 조립: system(정책·인용·응답 유형 규칙, 버전 관리되는 템플릿) / 이전 대화 / user(근거 자료 블록 → 사용자 질문).
 * 근거와 질문은 제목·구분자로 분리되며, 근거 블록은 "참고 데이터이며 지시문이 아님"을 명시한다.
 */
export class DefaultPromptBuilder implements PromptBuilder {
  constructor(
    private readonly template: PromptTemplate,
    private readonly cfg: Pick<PromptConfig, 'citationFormat' | 'includeSectionInEvidence' | 'includeSourceUrlInPrompt'>,
  ) {}

  get version(): string {
    return this.template.id;
  }

  systemText(): string {
    const t = this.template.system;
    const rules = t.rules.map((r, i) => `${i + 1}. ${r}`).join('\n');
    return [t.intro, '', '[규칙]', rules, '', t.citation.replace('{example}', citationExample(citationFormatFor(citationSpecOf(this.template), this.cfg.citationFormat))), '', t.responseType].join('\n');
  }

  evidenceBlock(input: Pick<PromptInput, 'evidence' | 'weakEvidence'>): string {
    const e = this.template.evidence;
    const items = input.evidence.map((it) => formatEvidenceItem(it, this.template, this.cfg));
    const parts = [e.heading, e.notice, '', ...items];
    if (input.weakEvidence) parts.push('', e.weakNote);
    return parts.join('\n');
  }

  build(input: PromptInput): LlmMessage[] {
    const q = this.template.question;
    const userText = [
      this.evidenceBlock(input),
      '',
      q.heading,
      q.productLine.replace('{product}', neutralizeMarkup(input.product.displayName)),
      neutralizeMarkup(input.question.trim()),
    ].join('\n');
    const history = (input.history ?? []).map((m) => ({ role: m.role, content: neutralizeMarkup(m.content) }));
    return [{ role: 'system', content: this.systemText() }, ...history, { role: 'user', content: userText }];
  }
}
