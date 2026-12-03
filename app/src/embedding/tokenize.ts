/** 토크나이저 추상화. 실제 구현은 @huggingface/tokenizers의 Tokenizer(Node·브라우저 공용). */
export interface TokenizerLike {
  encode(text: string): { ids: number[]; attention_mask: number[] };
}

export interface TokenizedInput {
  ids: number[];
  attentionMask: number[];
  /** maxTokens를 넘어 잘렸는지 */
  truncated: boolean;
  /** 자르기 전 토큰 수 */
  originalLength: number;
}

/**
 * 토큰화 후 길이를 제한한다. 토크나이저가 붙인 BOS/EOS는 유지하며,
 * 잘릴 때는 앞부분을 남기고 마지막 토큰(EOS)을 그대로 붙여 입력 형식을 보존한다.
 */
export function tokenizeForEmbedding(tokenizer: TokenizerLike, text: string, maxTokens: number): TokenizedInput {
  const enc = tokenizer.encode(text);
  const originalLength = enc.ids.length;
  if (originalLength === 0) throw new Error('토큰화 결과가 비어 있습니다.');
  if (originalLength <= maxTokens) {
    return { ids: enc.ids, attentionMask: enc.attention_mask, truncated: false, originalLength };
  }
  if (maxTokens < 2) throw new Error('maxTokens는 2 이상이어야 합니다.');
  const ids = [...enc.ids.slice(0, maxTokens - 1), enc.ids[originalLength - 1] as number];
  const attentionMask = new Array<number>(ids.length).fill(1);
  return { ids, attentionMask, truncated: true, originalLength };
}
