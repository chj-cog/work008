import { describe, expect, it } from 'vitest';
import {
  loadConfig,
  validateApiDefaults,
  validateDataConfig,
  validatePromptConfig,
  validateRetrievalConfig,
} from '../src/config';

describe('설정', () => {
  it('번들된 설정은 모두 유효하고 rag.md 초기 실험값과 같다', () => {
    const c = loadConfig();
    expect(c.retrieval).toMatchObject({
      mode: 'hybrid',
      modelFilter: true,
      vectorTopK: 5,
      bm25TopK: 3,
      similarityThreshold: 0.55,
      weakEvidenceThreshold: 0.55,
      fusion: { method: 'rrf' },
    });
    expect(c.api.defaultModel).toBe('cyankiwi/Qwen3.5-4B-AWQ-4bit');
    expect(c.api.temperature).toBe(0);
  });

  it('API 기본값에 키·토큰 필드가 없다', () => {
    const keys = Object.keys(loadConfig().api).join(',').toLowerCase();
    expect(keys).not.toMatch(/apikey|secret|password|authorization|\btoken\b/);
  });

  it('잘못된 검색 설정을 거부한다', () => {
    const base = loadConfig().retrieval;
    expect(validateRetrievalConfig({ ...base, mode: 'x' }).ok).toBe(false);
    expect(validateRetrievalConfig({ ...base, vectorTopK: 0 }).ok).toBe(false);
    expect(validateRetrievalConfig({ ...base, similarityThreshold: 1.5 }).ok).toBe(false);
    expect(validateRetrievalConfig({ ...base, fusion: { method: 'avg', k: 60 } }).ok).toBe(false);
    expect(validateRetrievalConfig(null).ok).toBe(false);
  });

  it('잘못된 프롬프트·API·데이터 설정을 거부한다', () => {
    const c = loadConfig();
    expect(validatePromptConfig({ ...c.prompt, citationFormat: '[id]' }).ok).toBe(false);
    expect(validateApiDefaults({ ...c.api, defaultModel: '' }).ok).toBe(false);
    expect(validateDataConfig({ ...c.data, allowedManufacturers: [] }).ok).toBe(false);
  });
});
