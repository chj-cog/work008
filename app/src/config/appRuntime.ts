/**
 * 사용자용 앱의 기본 생성 설정 (A-9). 실험 기준선(prompt.config.json: answer.v1·legacy)은 바꾸지 않고,
 * 앱에서만 이 파일의 값으로 덮어쓴다. 값 채택 근거와 한계는 docs/rag.md §13.15.
 */
import appJson from './app.config.json';
import { loadConfig, type PromptConfig } from './index';
import { getPromptTemplate } from '../prompts';

export interface AppRuntimeConfig {
  promptVersion: string;
  evidencePolicy: PromptConfig['evidencePolicy'];
  safetyOmission: PromptConfig['safetyOmission'];
  conditionPolicy: 'enforce' | 'off';
}

export function loadAppRuntime(raw: unknown = appJson): AppRuntimeConfig {
  const r = raw as Partial<AppRuntimeConfig>;
  if (!r.promptVersion || !getPromptTemplate(r.promptVersion)) throw new Error(`앱 설정의 프롬프트 버전이 올바르지 않습니다: ${String(r.promptVersion)}`);
  if (r.evidencePolicy !== 'legacy' && r.evidencePolicy !== 'whole_chunk') throw new Error('앱 설정의 evidencePolicy가 올바르지 않습니다.');
  if (r.safetyOmission !== 'block' && r.safetyOmission !== 'warn') throw new Error('앱 설정의 safetyOmission이 올바르지 않습니다.');
  if (r.conditionPolicy !== 'enforce' && r.conditionPolicy !== 'off') throw new Error('앱 설정의 conditionPolicy가 올바르지 않습니다.');
  return { promptVersion: r.promptVersion, evidencePolicy: r.evidencePolicy, safetyOmission: r.safetyOmission, conditionPolicy: r.conditionPolicy };
}

/** 기준선 프롬프트 설정 위에 앱 기본값을 얹는다(원본은 변경하지 않는다). */
export function appPromptConfig(base: PromptConfig = loadConfig().prompt, rt: AppRuntimeConfig = loadAppRuntime()): PromptConfig {
  return { ...base, promptVersion: rt.promptVersion, evidencePolicy: rt.evidencePolicy, safetyOmission: rt.safetyOmission };
}
