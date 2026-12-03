import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

// 개발 서버 전용: 브라우저 임베딩 점검 하니스(dev/embedding-check.html)가 결과 벡터를 .tmp/에 저장한다.
// apply: 'serve'이므로 빌드·배포 결과에는 영향이 없다.
const saveEmbeddingForDev = {
  name: 'dev-save-embedding',
  apply: 'serve' as const,
  configureServer(server: { middlewares: { use: (path: string, fn: (req: NodeJS.ReadableStream & { method?: string }, res: { statusCode: number; end: (b?: string) => void }) => void) => void } }) {
    server.middlewares.use('/__dev/save-embedding', (req, res) => {
      if (req.method !== 'POST') {
        res.statusCode = 405;
        res.end();
        return;
      }
      const parts: Buffer[] = [];
      req.on('data', (d: Buffer) => parts.push(d));
      req.on('end', () => {
        mkdirSync(resolve('.tmp'), { recursive: true });
        writeFileSync(resolve('.tmp', 'browser-vectors.json'), Buffer.concat(parts));
        res.statusCode = 204;
        res.end();
      });
    });
  },
};

// base './' keeps asset/data URLs relative so the build works under any
// GitHub Pages sub-path (deployment details: docs/deployment.md).
export default defineConfig({
  base: './',
  plugins: [react(), saveEmbeddingForDev],
  // 운영 앱(index.html) + 가상 데이터 데모(demo/demo.html) + 고장 진단 MVP(mvp/mvp.html). 데모는 별도 입구라 운영 번들 청크와 분리된다.
  build: { rollupOptions: { input: { main: resolve('index.html'), demo: resolve('demo/demo.html'), mvp: resolve('mvp/mvp.html') } } },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.{ts,tsx}'],
  },
});
