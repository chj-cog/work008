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

/** 반복해서 못 알아듣거나 범위 밖일 때 서비스센터 안내로 마무리한다. */
function handoff(state: State, prefix: string): Turn {
  return { state: { ...state, stage: 'after', misses: 0 }, replies: [{ text: `${prefix}${SERVICE_CENTER_MESSAGE}`, options: [OPT_OTHER_SYMPTOM, OPT_RESTART] }] };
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

/** "어떤 문제를 해결할 수 있어?"처럼 도움 범위를 묻는 질문인지. 모델이 지어내지 않도록 규칙이 목록을 보여 준다. */
export function isHelpQuestion(input: string): boolean {
  const t = norm(input);
  return /(어떤|무슨|뭐|뭘|무엇).{0,8}(해결할|도와|가능|할수있|문의할|증상|문제를)|도움말|도와줘|뭐할수/.test(t);
}

const COMPLAINT_RE = /뭔소리|무슨소리|뭐라는|뭔말|무슨말|야임마|이새끼|바보|멍청|장난|짜증|답답|왜자꾸|같은말|똑같은말|똑같은답|말이안통|못알아|알아듣/;
const CORRECTION_RE = /그말이아니|그게아니|그거아니|그런게아니|아니라고|아니그게|그뜻이아니/;
const OUT_OF_SCOPE_RE = /블루투스|에어팟|이어폰|프린터|공유기|게임|카메라|비밀번호|해킹|바이러스|환불|배송|가격|구매|추천/;

/** 불만·욕설·되묻기("뭔소리야", "같은 말만 해") 인지. 증상 분류·미해결 판정보다 먼저 본다. */
export function isComplaint(input: string): boolean {
  return COMPLAINT_RE.test(norm(input));
}

/** "그 말이 아니라…"처럼 방금 이해가 틀렸다고 바로잡는 말인지. */
export function isCorrection(input: string): boolean {
  return CORRECTION_RE.test(norm(input));
}

/** 이 서비스가 다루지 않는 주제(블루투스·환불 등)인지. 제품·증상을 못 찾았을 때만 쓴다. */
export function isOutOfScope(input: string): boolean {
  return OUT_OF_SCOPE_RE.test(norm(input));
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

  // 2-1) 도움 범위 질문 → 현재 제품의 증상 목록(제품을 모르면 제품 목록)
  if (isHelpQuestion(text)) {
    const cur = DEVICES.find((d) => d.id === state.deviceId);
    return cur ? askSymptom({ ...state, misses: 0 }, cur, '지금 도와드릴 수 있는 증상은 아래와 같아요. ') : askDevice(state, '제품별로 증상을 안내해 드려요. ');
  }

  // 2-1b) 바로잡는 말("그 말이 아니라") → 이해가 틀렸음을 인정하고 증상을 다시 고르게 한다.
  if (isCorrection(text)) {
    const cur1 = DEVICES.find((d) => d.id === state.deviceId);
    return cur1 ? askSymptom({ ...state, misses: 0 }, cur1, '제가 잘못 이해했네요. 아래에서 가장 가까운 증상을 골라 주시거나 어떤 소리·모습인지 다시 말씀해 주세요.\n') : askDevice(state, '제가 잘못 이해했네요. ');
  }

  // 2-2) 불만·욕설: 사과하고 지금 단계를 더 쉽게 다시 설명한다(같은 문구 반복 금지). 반복되면 서비스센터를 안내한다.
  if (isComplaint(text)) {
    const misses = state.misses + 1;
    const cur0 = DEVICES.find((d) => d.id === state.deviceId);
    if (misses >= 3) return handoff({ ...state, misses }, '계속 알아듣지 못해 죄송합니다. 제가 도울 수 있는 범위를 넘은 것 같아요. ');
    const act = cur0?.symptoms.find((s) => s.id === state.symptomId);
    if (state.stage === 'solving' && cur0 && act) {
      const step = act.steps[state.step] ?? act.steps[0] ?? '';
      return { state: { ...state, misses }, replies: [{ text: `죄송해요, 제 설명이 알아듣기 어려웠나 봐요. 지금은 이 한 가지만 해보시면 됩니다.

${step}

해보신 뒤 결과를 눌러 주세요. 증상이 다르면 '다른 증상이에요'를 눌러 주세요.`, options: [OPT_RESOLVED, OPT_NOT_RESOLVED, OPT_OTHER_SYMPTOM] }] };
    }
    if (cur0) return askSymptom({ ...state, misses }, cur0, '죄송해요, 제가 잘 알아듣지 못했어요. 아래에서 가장 가까운 증상을 눌러 주시면 정확해요.\n');
    return askDevice({ ...state, misses }, '죄송해요, 제가 잘 알아듣지 못했어요. 아래에서 제품을 눌러 주세요.\n');
  }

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
    if (isOutOfScope(text)) return handoff(base, '그 문제는 이 서비스에서 다루지 않는 주제예요(제품별 고장 진단만 도와드려요). ');
    const missesD = state.misses + 1;
    if (missesD >= 3) return handoff({ ...base, misses: missesD }, '제품을 확인하지 못했어요. 목록에 없는 제품이거나 제가 도울 수 없는 문의일 수 있어요. ');
    const hint = newBrand ? `${newBrand.label} 제품이시군요. ` : missesD === 1 ? '제품 이름을 정확히 알아듣지 못했어요. ' : '아직 제품을 알아듣지 못했어요. 아래 버튼으로 골라 주시면 가장 정확해요. ';
    return askDevice({ ...base, misses: missesD }, hint);
  }

  // 아래부터는 제품이 정해진 상태
  const sym = findSymptom(current, text);

  // 6) 해결 안내 중
  if (state.stage === 'solving') {
    const active = current.symptoms.find((s) => s.id === state.symptomId);
    if (!active) return askSymptom(base, current);
    // 같은 증상을 다시 말하면("충전 표시가 안 나와") 해결 표현이 없는 한 '아직'으로 본다.
    const restated = sym?.id === active.id && text !== OPT_RESOLVED && !RESOLVED_RE.test(t);
    const notResolved = text === OPT_NOT_RESOLVED || NOT_RESOLVED_RE.test(t) || restated;
    // 다른 증상을 말한 경우 그 증상으로 전환(같은 증상 재언급은 '아직'으로 간주)
    if (sym && sym.id !== active.id && text !== OPT_NOT_RESOLVED && text !== OPT_RESOLVED) return presentStep(base, current, sym, 0, true);
    if (notResolved) {
      const next = state.step + 1;
      return next < active.steps.length ? presentStep(base, current, active, next, false) : escalate(base);
    }
    if (text === OPT_RESOLVED || RESOLVED_RE.test(t)) {
      return { state: { ...base, stage: 'after' }, replies: [{ text: '다행입니다! 문제가 해결되어 기쁩니다. 다른 제품도 문의하실 수 있어요.', options: [OPT_RESTART] }] };
    }
    if (isOutOfScope(text)) return handoff(base, '그 문제는 이 서비스에서 다루지 않는 주제예요. ');
    const missesS = state.misses + 1;
    if (missesS >= 3) return handoff({ ...base, misses: missesS }, '말씀을 계속 알아듣지 못했어요. ');
    const msg =
      missesS === 1
        ? `말씀하신 내용을 정확히 알아듣지 못했어요. 지금 안내한 ${state.step + 1}단계를 해보셨다면 결과를 알려 주시고, 증상이 다르다면 '다른 증상이에요'를 눌러 증상을 다시 골라 주세요.`
        : `아직도 잘 이해하지 못했어요. 문장 대신 아래 버튼으로 답해 주시면 정확하게 이어갈 수 있어요.`;
    return { state: { ...base, misses: missesS }, replies: [{ text: msg, options: [OPT_RESOLVED, OPT_NOT_RESOLVED, OPT_OTHER_SYMPTOM] }] };
  }

  // 7) 증상 질문 중이거나 종료 후 새 질문
  if (text === OPT_OTHER) return { state: { ...base, stage: 'after' }, replies: [{ text: `목록에 없는 증상이라면 서비스센터 점검이 안전합니다. ${SERVICE_CENTER_MESSAGE}`, options: [OPT_OTHER_SYMPTOM, OPT_RESTART] }] };
  if (sym) return presentStep(base, current, sym, 0, true);
  if (isOutOfScope(text)) return handoff(base, `그 문제는 ${current.label} 고장 진단 범위 밖이에요. `);
  const misses = state.misses + 1;
  if (misses >= 3) return handoff({ ...base, misses }, '증상을 확인하지 못했어요. 목록에 없는 증상일 수 있어요. ');
  return askSymptom({ ...base, misses }, current, misses === 2 ? '증상을 정확히 알아듣지 못했어요. 아래 버튼으로 골라 주시면 가장 정확해요. ' : '조금 더 자세히 알려 주시겠어요? ');
}
