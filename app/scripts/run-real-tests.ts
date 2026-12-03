/** 실제 모델 통합 테스트(tests/*.real.test.ts) 실행기 (환경변수 설정이 셸마다 달라 Node로 감싼다): npm run test:real */
import { spawnSync } from 'node:child_process';

const r = spawnSync('npx', ['vitest', 'run', '.real.test.ts'], {
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, MANUAL_AI_REAL_MODEL: '1' },
});
process.exit(r.status ?? 1);
