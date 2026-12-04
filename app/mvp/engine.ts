/**
 * 고장 진단 대화 엔진 (순수 함수, 상태는 호출자가 보관).
 * 흐름: 제품 파악 → 증상 질문 → 해결 단계를 하나씩 안내 → 해결 여부 확인 → (미해결 시) 다음 단계 / 서비스센터 안내.
 * LLM·네트워크를 쓰지 않는다. 규칙 기반 키워드 매칭이라 어떤 문장이든 제품·증상을 못 찾으면 선택지를 다시 보여 준다.
 */
import { BRANDS, DANGER_KEYWORDS, DANGER_MESSAGE, DEVICES, SERVICE_CENTER_MESSAGE, SYNONYMS, type Brand, type Device, type Symptom } from './scenarios';

export type Stage = 'need_device' | 'need_symptom' | 'solving' | 'after';

export interface State {
  stage: Stage;
  deviceId?: string;
  brandId?: string;
  symptomId?: string;
  /** 지금 안내 중인 해결 단계(0부터) */
  step: number;
  /** 증상 질문에서 못 알아들은 횟수 */
  misses: number;
}

export interface Reply {
  text: string;
  /** 눌러서 답할 수 있는 선택지 */
  options?: string[];
}

export interface Turn {
  state: State;
  replies: Reply[];
}

export const OPT_RESOLVED = '해결됐어요';
export const OPT_NOT_RESOLVED = '아직 안 돼요';
export const OPT_RESTART = '다른 제품 문의';
export const OPT_OTHER_SYMPTOM = '다른 증상이에요';
export const OPT_OTHER = '기타 (목록에 없어요)';

/**
 * 비교용 정규화: 소문자, 공백·기호·자음 이모티콘(ㅠㅜㅋㅎ) 제거, 동의어·표기 통일(SYNONYMS).
 * 입력·키워드·별칭 모두 같은 규칙을 거친다.
 */
export function norm(s: string): string {
  let t = s.toLowerCase().replace(/[\sㅋㅎㅠㅜㅡ~!?.,…·"'`()[\]{}]+/g, '');
  for (const [re, to] of SYNONYMS) t = t.replace(re, to);
  return t;
}

const NOT_RESOLVED_RE = /아직|안돼|안되|안됐|안됨|여전|그대로(?:예요|에요|네|입니다|인데|야|라서)|똑같|마찬가지|못고|실패|소용없|효과없|안나아/;
const RESOLVED_RE = /해결|고쳐|고마워|감사|잘돼|잘되|잘나와|정상|됐어요|되었어|나았/;
const RESTART_RE = /처음부터|다시시작|새로|다른제품/;

export function findDevice(text: string): Device | undefined {
  const t = norm(text);
  let best: { d: Device; len: number } | undefined;
  for (const d of DEVICES) {
    for (const a of d.aliases) {
      const alias = norm(a);
      if (t.includes(alias) && (!best || alias.length > best.len)) best = { d, len: alias.length };
    }
  }
  return best?.d;
}

export function findBrand(text: string): Brand | undefined {
  const t = norm(text);
  return BRANDS.find((b) => b.aliases.some((a) => t.includes(norm(a))));
}

function findSymptom(device: Device, text: string): Symptom | undefined {
  const t = norm(text);
  // 증상 선택지 문구 그대로 들어온 경우를 우선한다.
  const exact = device.symptoms.find((s) => norm(s.label) === t);
  if (exact) return exact;
  let best: { s: Symptom; score: number } | undefined;
  for (const s of device.symptoms) {
    // 일치한 키워드 길이의 합 — 길고 구체적인 표현('소리가안')이 짧은 표현('안나와')보다 우선한다.
    const score = s.keywords.reduce((n, k) => (t.includes(norm(k)) ? n + norm(k).length : n), 0);
    if (score > 0 && (!best || score > best.score)) best = { s, score };
  }
  return best?.s;
}

const deviceName = (state: State): string => {
  const d = DEVICES.find((x) => x.id === state.deviceId);
  const b = BRANDS.find((x) => x.id === state.brandId);
  return `${b ? `${b.label} ` : ''}${d?.label ?? '제품'}`;
};

export function start(): Turn {
  return {
    state: { stage: 'need_device', step: 0, misses: 0 },
    replies: [{ text: '안녕하세요! 어떤 제품이 고장 났나요? 제품 이름과 증상을 편하게 말씀해 주세요.\n(예: "삼성 모니터 화면이 안 나와요", "세탁기 물이 안 빠져요")', options: DEVICES.map((d) => d.label) }],
  };
}

function askDevice(state: State, prefix = ''): Turn {
  return {
    state: { ...state, stage: 'need_device', deviceId: undefined, symptomId: undefined, step: 0 },
    replies: [{ text: `${prefix}어떤 제품이 고장 났나요? 아래에서 골라 주시거나 제품 이름을 말씀해 주세요.`, options: DEVICES.map((d) => d.label) }],
  };
}

function askSymptom(state: State, device: Device, prefix = ''): Turn {
  const name = deviceName({ ...state, deviceId: device.id });
  return {
    state: { ...state, stage: 'need_symptom', deviceId: device.id, symptomId: undefined, step: 0 },
    replies: [{ text: `${prefix}${name} 고장이시군요. 어떤 증상이 있나요? 가장 가까운 것을 골라 주시거나 직접 설명해 주세요.`, options: [...device.symptoms.map((s) => s.label), OPT_OTHER] }],
  };
}

function presentStep(state: State, device: Device, symptom: Symptom, step: number, intro: boolean): Turn {
  const total = symptom.steps.length;
  const body = `${step + 1}/${total}단계: ${symptom.steps[step]}`;
  const head = intro ? `'${symptom.label}' 증상이시군요. 아래 순서대로 하나씩 시도해 보세요.\n\n` : '';
  return {
    state: { ...state, stage: 'solving', deviceId: device.id, symptomId: symptom.id, step, misses: 0 },
    replies: [{ text: `${head}${body}\n\n해보신 뒤 증상이 어떠세요?`, options: [OPT_RESOLVED, OPT_NOT_RESOLVED] }],
  };
}

function escalate(state: State): Turn {
  return {
    state: { ...state, stage: 'after' },
    replies: [{ text: `준비한 방법을 모두 시도하셨네요. ${SERVICE_CENTER_MESSAGE}`, options: [OPT_OTHER_SYMPTOM, OPT_RESTART] }],
  };
}

/** '처음부터'·'다른 제품 문의' 같은 새로 시작 요청인지. */
export function isRestart(input: string): boolean {
  return input.trim() === OPT_RESTART || RESTART_RE.test(norm(input));
}

/** 사용자가 해결되지 않았다고 말하는 입력인지(버튼 또는 자유 문장). */
export function isNotResolved(input: string): boolean {
  return input.trim() === OPT_NOT_RESOLVED || NOT_RESOLVED_RE.test(norm(input));
}

/** 위험 표현(연기·감전 등) 포함 여부. LLM 호출 전에 먼저 검사한다. */
export function isDanger(input: string): boolean {
  const t = norm(input);
  return DANGER_KEYWORDS.some((k) => t.includes(norm(k)));
}

/** 사용자 입력 한 건을 처리한다. */
export function respond(state: State, input: string): Turn {
  const text = input.trim();
  if (!text) return { state, replies: [] };
  const t = norm(text);

  // 1) 안전 최우선: 연기·감전 등
  if (isDanger(text)) {
    return { state: { ...state, stage: 'after' }, replies: [{ text: DANGER_MESSAGE, options: [OPT_RESTART] }] };
  }

  // 2) 처음부터
  if (text === OPT_RESTART || RESTART_RE.test(t)) return start();

  const newBrand = findBrand(text);
  const base: State = { ...state, brandId: newBrand?.id ?? state.brandId };
  const mentionedDevice = findDevice(text);
  const current = DEVICES.find((d) => d.id === state.deviceId);

  // 3) 다른 증상이에요 → 같은 제품의 증상 목록
  if (text === OPT_OTHER_SYMPTOM && current) return askSymptom(base, current);

  // 4) 제품이 바뀐 경우(대화 중 다른 제품 언급)는 새로 시작한다.
  if (mentionedDevice && mentionedDevice.id !== state.deviceId) {
    // 이미 다른 제품을 다루던 중이면 이전 브랜드는 버린다(제품이 달라지면 브랜드 정보도 달라질 수 있다).
    const fresh: State = { stage: 'need_symptom', brandId: newBrand?.id ?? (state.deviceId ? undefined : state.brandId), deviceId: mentionedDevice.id, step: 0, misses: 0 };
    const sym = findSymptom(mentionedDevice, text);
    return sym ? presentStep(fresh, mentionedDevice, sym, 0, true) : askSymptom(fresh, mentionedDevice);
  }

  // 5) 제품을 아직 모르는 경우
  if (!current) {
    if (mentionedDevice) {
      const sym = findSymptom(mentionedDevice, text);
      return sym ? presentStep(base, mentionedDevice, sym, 0, true) : askSymptom(base, mentionedDevice);
    }
    const hint = newBrand ? `${newBrand.label} 제품이시군요. ` : '제품 이름을 정확히 알아듣지 못했어요. ';
    return askDevice(base, hint);
  }

  // 아래부터는 제품이 정해진 상태
  const sym = findSymptom(current, text);

  // 6) 해결 안내 중
  if (state.stage === 'solving') {
    const active = current.symptoms.find((s) => s.id === state.symptomId);
    if (!active) return askSymptom(base, current);
    const notResolved = text === OPT_NOT_RESOLVED || NOT_RESOLVED_RE.test(t);
    // 다른 증상을 말한 경우 그 증상으로 전환(같은 증상 재언급은 '아직'으로 간주)
    if (sym && sym.id !== active.id && text !== OPT_NOT_RESOLVED && text !== OPT_RESOLVED) return presentStep(base, current, sym, 0, true);
    if (notResolved) {
      const next = state.step + 1;
      return next < active.steps.length ? presentStep(base, current, active, next, false) : escalate(base);
    }
    if (text === OPT_RESOLVED || RESOLVED_RE.test(t)) {
      return { state: { ...base, stage: 'after' }, replies: [{ text: '다행입니다! 문제가 해결되어 기쁩니다. 다른 제품도 문의하실 수 있어요.', options: [OPT_RESTART] }] };
    }
    return { state: base, replies: [{ text: `말씀하신 내용을 정확히 알아듣지 못했어요. 지금 안내한 ${state.step + 1}단계를 해보셨다면 결과를 알려 주시고, 증상이 다르다면 '다른 증상이에요'를 눌러 증상을 다시 골라 주세요.`, options: [OPT_RESOLVED, OPT_NOT_RESOLVED, OPT_OTHER_SYMPTOM] }] };
  }

  // 7) 증상 질문 중이거나 종료 후 새 질문
  if (text === OPT_OTHER) return { state: { ...base, stage: 'after' }, replies: [{ text: `목록에 없는 증상이라면 서비스센터 점검이 안전합니다. ${SERVICE_CENTER_MESSAGE}`, options: [OPT_OTHER_SYMPTOM, OPT_RESTART] }] };
  if (sym) return presentStep(base, current, sym, 0, true);
  const misses = state.misses + 1;
  const retry = askSymptom({ ...base, misses }, current, misses >= 2 ? '증상을 정확히 알아듣지 못했어요. ' : '조금 더 자세히 알려 주시겠어요? ');
  return retry;
}
