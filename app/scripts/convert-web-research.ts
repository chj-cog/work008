/**
 * 웹 자료 기반 개발용 Mock 데이터 변환 (개발 전용, 비공개 초안 폴더에만 쓴다).
 *
 *   npm run convert:web-research -- --input <web_mock_dataset.json과 evaluation_seeds.json이 있는 폴더> [--out-dir app/drafts/web-research] [--overwrite]
 *
 * 출력(기본 drafts/web-research, .gitignore 대상 — 공개 저장소·public/data로 복사하지 않는다)
 *   source/            입력 원본 복사본(수정 없음)
 *   out/products.json, out/chunks.json     embed:docs --draft 입력
 *   provenance.json    청크별 출처·유형·확인 수준·모델 적용 범위
 *   excluded.json      제외 항목과 사유
 *   eval-seeds.json    평가 질문 초안(변환 ID 매핑, 사람 확정 정답 아님)
 *   conversion-report.json
 * 운영 데이터 폴더(public/data)에는 절대 쓰지 않는다.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { convertWebResearch, type WebDataset, type WebSeed } from './lib/webResearchConvert';
import { PRODUCTION_DATA_DIR } from './lib/embedDocs';

const DEFAULT_OUT_DIR = resolve('drafts', 'web-research');

const { values } = parseArgs({
  options: { input: { type: 'string' }, 'out-dir': { type: 'string' }, overwrite: { type: 'boolean', default: false } },
});

function main(): number {
  if (!values.input) {
    console.error('필수 인자: --input <폴더>');
    return 2;
  }
  const inDir = resolve(values.input);
  const outDir = resolve(values['out-dir'] ?? DEFAULT_OUT_DIR);
  if (outDir === PRODUCTION_DATA_DIR || outDir.startsWith(`${PRODUCTION_DATA_DIR}\\`) || outDir.startsWith(`${PRODUCTION_DATA_DIR}/`)) {
    console.error('운영 데이터 폴더에는 쓸 수 없습니다.');
    return 2;
  }
  const dsPath = join(inDir, 'web_mock_dataset.json');
  const seedPath = join(inDir, 'evaluation_seeds.json');
  for (const f of [dsPath, seedPath]) {
    if (!existsSync(f)) {
      console.error(`입력 파일이 없습니다: ${f}`);
      return 2;
    }
  }
  if (!values.overwrite && existsSync(join(outDir, 'out', 'chunks.json'))) {
    console.error(`출력 폴더에 이미 변환 결과가 있습니다. --overwrite로만 덮어씁니다: ${outDir}`);
    return 2;
  }
  const dataset = JSON.parse(readFileSync(dsPath, 'utf-8')) as WebDataset;
  const seeds = JSON.parse(readFileSync(seedPath, 'utf-8')) as WebSeed[];
  const r = convertWebResearch(dataset, seeds);
  for (const w of r.warnings) console.log(`WARN  ${w}`);
  if (r.errors.length > 0) {
    for (const e of r.errors) console.error(`ERROR ${e}`);
    console.error('변환 실패 — 아무 파일도 쓰지 않았습니다.');
    return 1;
  }

  mkdirSync(join(outDir, 'source'), { recursive: true });
  mkdirSync(join(outDir, 'out'), { recursive: true });
  copyFileSync(dsPath, join(outDir, 'source', 'web_mock_dataset.json'));
  copyFileSync(seedPath, join(outDir, 'source', 'evaluation_seeds.json'));
  const w = (name: string, data: unknown) => writeFileSync(join(outDir, name), `${JSON.stringify(data, null, 2)}\n`, 'utf-8');
  w('out/products.json', r.products);
  w('out/chunks.json', r.chunks);
  w('provenance.json', r.provenance);
  w('excluded.json', r.excluded);
  w('eval-seeds.json', r.seeds);
  w('id-map.json', r.idMap);
  w('conversion-report.json', { createdAt: new Date().toISOString(), counts: r.counts, warnings: r.warnings, publicReleaseAllowed: false, note: '개발용·미검증. 공개 저장소·public/data에 복사하지 않는다.' });

  console.log(`변환 완료: 제품 ${r.counts.products}, 청크 ${r.counts.chunksConverted}/${r.counts.chunksTotalInput} (모델 근거 ${r.counts.chunksByGroup.model}, 제품군 일반 ${r.counts.chunksByGroup.general}), 제외 ${r.counts.excluded}, 평가 질문 ${r.counts.seeds}`);
  console.log(`출력: ${outDir}`);
  return 0;
}

process.exit(main());
