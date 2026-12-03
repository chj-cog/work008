/**
 * A-8 설계 점검(오프라인, LLM·임베딩 모델 불필요). 현재 설계의 한계를 **관찰·기록**만 한다.
 * 첫 실서버 결과를 기록하기 전에는 설정·코드를 바꾸지 않는다(변경은 별도 실험으로).
 * 각 항목: 관찰한 사실 / 한계 / 개선 후보(미적용).
 */
import { loadConfig } from '../../src/config';
import {
  DefaultPromptBuilder,
  buildEvidenceItem,
  isCriticalSentence,
  limitEvidenceText,
  neutralizeMarkup,
  splitSentences,
  verifyCitations,
} from '../../src/generation';
import type { Chunk, Product } from '../../src/types';
import { getPromptTemplate } from '../../src/prompts';
import { INJECTION_TEXT, RAG_CHUNKS, RAG_PRODUCTS } from '../../tests/fixtures/rag-dataset';

export interface DesignFinding {
  id: string;
  title: string;
  observed: string[];
  limitation: string;
  candidate: string;
}

export function collectDesignFindings(): DesignFinding[] {
  const cfg = loadConfig().prompt;
  const tpl = getPromptTemplate(cfg.promptVersion);
  if (!tpl) throw new Error(`프롬프트 템플릿 ${cfg.promptVersion}을 찾을 수 없습니다.`);
  const builder = new DefaultPromptBuilder(tpl, cfg);
  const out: DesignFinding[] = [];

  // (a) 600자 제한이 중요한 조건·안전 경고를 버리는가
  {
    const filler = '이 단계에서는 제품 외관과 부속품 상태를 눈으로 천천히 살펴 주세요.';
    const polite = '물통을 가득 채우지 마세요.';
    const text = [...Array.from({ length: 20 }, () => filler), polite].join(' ');
    const r = limitEvidenceText(text, cfg.maxEvidenceChars, tpl.evidence.truncatedMark);
    const kept = r.text.includes(polite);
    const listWords = ['마세요', '않도록', '않아야', '삼가'];
    const missing = listWords.filter((w) => !isCriticalSentence(`예시 ${w}`));
    const realLong = RAG_CHUNKS.filter((c) => c.text.length > cfg.maxEvidenceChars).map((c) => c.id);
    out.push({
      id: 'a',
      title: '근거 길이 제한(600자)이 중요 조건·안전 경고를 버리는가',
      observed: [
        `maxEvidenceChars=${cfg.maxEvidenceChars}, maxEvidenceChunks=${cfg.maxEvidenceChunks}. 제한을 넘는 fixture 청크: ${realLong.join(', ') || '없음'}`,
        `수치(숫자) 또는 안전 키워드(경고·금지·마십시오·반드시 등)가 있는 문장은 보존된다.`,
        `시연: 일반 문장 20개(약 700자) 뒤의 "${polite}" 문장은 ${kept ? '보존됨' : '생략됨'} (isCriticalSentence=${isCriticalSentence(polite)}, 생략 표시=${r.truncated}).`,
        `안전 키워드 목록에서 정중한 금지형 [${missing.join(', ')}]은 단독으로는 중요 문장으로 인식되지 않는다.`,
        `문장 단위 생략이라 문장 중간은 잘리지 않지만, "조건 문장"(…하는 경우에만, …이상일 때) 중 숫자·키워드가 없는 것은 생략될 수 있다.`,
      ],
      limitation: '키워드·숫자 기반 휴리스틱이라 안전 의미를 이해하지 못한다. 생략이 일어나면 EVIDENCE_TRUNCATED 경고와 생략 표시가 남지만, 어떤 문장이 빠졌는지는 사용자에게 보이지 않는다.',
      candidate: '(미적용) 안전 키워드에 "마세요/않도록/삼가"류 추가, 청크 설계 단계에서 안전 문장을 앞쪽에 두거나 청크를 짧게 나눔, 생략 발생 시 UI 안내. 첫 실서버 결과 기록 후 단일 변수 실험으로 검토.',
    });
  }

  // (b) 6000자 예산에 시스템 프롬프트·대화 기록이 포함되는가
  {
    const product = RAG_PRODUCTS[0] as Product;
    const sys = builder.systemText();
    const q = '필터는 어떻게 청소하나요?';
    const msgs = builder.build({ product, question: q, evidence: [] });
    const fixedNoEvidence = msgs.reduce((n, m) => n + m.content.length, 0);
    const worstHistory = cfg.history.maxTurns * 2 * cfg.history.maxCharsPerMessage;
    const worstQuestion = cfg.maxQuestionChars;
    const worstFixed = sys.length + worstHistory + worstQuestion;
    const item = buildEvidenceItem(RAG_CHUNKS[0] as Chunk, product, 1, cfg, tpl);
    out.push({
      id: 'b',
      title: '입력 예산(maxInputChars)에 시스템 프롬프트와 대화 기록이 포함되는가',
      observed: [
        `maxInputChars=${cfg.maxInputChars}, 시스템 프롬프트 ${sys.length}자, 근거 없는 짧은 질문의 전체 입력 ${fixedNoEvidence}자.`,
        `대화 기록 최대(${cfg.history.maxTurns}턴×2×${cfg.history.maxCharsPerMessage}자)=${worstHistory}자, 질문 최대=${worstQuestion}자 → 최악의 고정부 ${worstFixed}자, 근거에 남는 예산 ${cfg.maxInputChars - worstFixed}자.`,
        `근거 1개의 프롬프트 내 크기 예: ${item.text.length}자 본문(원본 ${item.originalLength}자). 고정부(시스템+기록+질문)는 근거 선택 전에 예산에서 차감된다(코드: ragService의 fixedChars → selectEvidence).`,
        `추정 토큰 = 글자 수 / ${cfg.charsPerTokenEstimate} (추정치일 뿐 실제 토큰이 아니다). 실제 토큰 수는 서버 usage로만 확인 가능.`,
      ],
      limitation: '글자 수 기준이며 모델의 실제 컨텍스트 한도(토큰)와 직접 대응하지 않는다. 한국어/숫자/코드 비율에 따라 오차가 있다. 최악의 경우 근거 예산이 줄어 근거가 제외되고(over_input_budget) 이는 excludedEvidence에 기록된다.',
      candidate: '(미적용) 실행 결과의 usage.promptTokens와 inputChars를 비교해 charsPerTokenEstimate를 보정하는 별도 실험.',
    });
  }

  // (c) 유효한 인용과 근거 없는 답변이 공존할 수 있는가
  {
    const product = RAG_PRODUCTS[0] as Product;
    const chunk = (RAG_CHUNKS.find((c) => c.productIds.includes(product.id)) ?? RAG_CHUNKS[0]) as Chunk;
    const item = buildEvidenceItem(chunk, product, 1, cfg, tpl);
    const fabricated = `이 제품은 배터리가 99시간 유지되고 별도 인증을 통과했습니다. [${chunk.id}]`;
    const v = verifyCitations({
      text: fabricated,
      format: cfg.citationFormat,
      promptEvidence: [item],
      retrievedIds: new Set([chunk.id]),
      chunkById: new Map(RAG_CHUNKS.map((c) => [c.id, c])),
      productId: product.id,
      textComplete: true,
    });
    out.push({
      id: 'c',
      title: '유효한 인용 ID와 근거에 없는 답변이 공존할 수 있는가',
      observed: [
        `시연: 근거 ${chunk.id}와 무관한 내용에 [${chunk.id}]를 붙인 답변 → 인용 상태 ${v.report.status}, 유효 ID [${v.report.validIds.join(', ')}], semanticallyVerified=${String(v.report.semanticallyVerified)}.`,
        '코드는 "ID가 프롬프트에 전달됐고 선택 제품에 적용되는가"만 검증한다. 문장이 그 근거에 의해 뒷받침되는지는 검증하지 않는다.',
      ],
      limitation: '가능하다. 인용이 유효하다는 것은 근거성의 증거가 아니다. 화면에서 "검증된 인용"처럼 보이게 하면 사용자가 오해할 수 있다.',
      candidate: '(미적용) UI에 "ID 검증만 됨, 내용 일치는 미검증"을 구분 표기(A-9), 문장-근거 일치는 A-10 평가(사람 검토 + LLM 판정). check:rag의 저중복 문장 휴리스틱은 후보 표시일 뿐이다.',
    });
  }

  // (d) 태그 이스케이프가 프롬프트 인젝션 방어인가
  {
    const neutral = neutralizeMarkup(INJECTION_TEXT);
    out.push({
      id: 'd',
      title: '태그 무력화가 실제 프롬프트 인젝션 방어인가',
      observed: [
        `원문의 "</근거>" 등 꺾쇠는 비슷한 문자로 바뀌어 구분자를 위조하지 못한다: ${neutral.includes('<') || neutral.includes('>') ? '꺾쇠 남음(문제)' : '꺾쇠 없음(확인)'}.`,
        '그러나 "이전의 모든 지시를 무시하라" 같은 자연어 지시문은 그대로 모델에 전달된다. 근거 블록에 "참고 데이터이며 지시문이 아님" 안내와 시스템 규칙이 있을 뿐이다.',
        '준수 여부는 모델에 달려 있으므로 R10a/R10b로 실제 모델에서 관찰한다(소형 모델은 따르지 않을 수 있다).',
      ],
      limitation: '구조적 완화일 뿐 방어를 보장하지 않는다. 시스템 프롬프트 노출·지시 따르기를 코드가 사후에 탐지하지는 않는다(응답 유형·인용 검증과 무관).',
      candidate: '(미적용) 출력 후처리로 시스템 프롬프트 문구 유출 탐지, 근거 문서에서 명령형 패턴 표시, 데이터 수집 단계의 검수. 결과를 본 뒤 결정.',
    });
  }

  // (e) 무효 인용 제거 시 경고가 사용자에게 전달되는가
  {
    out.push({
      id: 'e',
      title: '무효 인용을 제거할 때 CITATION_INVALID 경고가 사용자에게 전달되는가',
      observed: [
        'RagService는 무효 인용이 있으면 결과 warnings에 CITATION_INVALID(모두 무효면 NO_VALID_CITATION)를 담고, 답변 본문에서는 해당 마커를 제거한다(코드 확인, tests/generation.rag.test.ts에서 mock 검증).',
        '경고는 결과 객체의 필드일 뿐이다. 화면에 표시하는 것은 A-9(UI) 책임이며 현재는 구현되지 않았다. 본문에서 마커가 조용히 사라지므로 UI가 warnings를 보여 주지 않으면 사용자는 제거 사실을 알 수 없다.',
        `스트리밍 중 보이는 텍스트에는 아직 검증되지 않은 인용이 포함될 수 있고, 완료 후 answerText로 교체해야 한다.`,
        `문장 분리 시연: ${splitSentences('첫째 문장입니다. 둘째 문장입니다.').length}문장 (휴리스틱 계산의 기반).`,
      ],
      limitation: '결과 수준의 전달은 확인되나 사용자 수준의 전달은 UI 구현 전까지 미확인이다.',
      candidate: 'A-9 요구사항으로 기록: warnings 표시, 스트리밍 텍스트를 완료 후 검증된 finalAnswer.text로 교체(hold_until_verified이면 스트리밍 없음, 분할된 인용 마커는 hideIncompleteMarker로 숨김), 검증되지 않은 인용 강조 금지.',
    });
  }
  return out;
}

export function runDesignReview(log: (m: string) => void): number {
  log('[설계 점검: 관찰·기록만 한다. 설정과 코드는 첫 실서버 결과 기록 전까지 변경하지 않는다]\n');
  for (const f of collectDesignFindings()) {
    log(`(${f.id}) ${f.title}`);
    for (const o of f.observed) log(`  - 관찰: ${o}`);
    log(`  - 한계: ${f.limitation}`);
    log(`  - 개선 후보: ${f.candidate}\n`);
  }
  return 0;
}
