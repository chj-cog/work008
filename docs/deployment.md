# deployment.md — 배포 및 검증 방법

## 웹앱 (GitHub Pages)
- Vite `base`를 저장소 이름으로 설정. 라우팅은 HashRouter 사용(Pages 새로고침 404 방지).
- GitHub Actions: install → lint/typecheck → Vitest → build → Pages 배포.
- 정적 데이터(`public/data`)와 임베딩 모델 파일 경로는 `base` 기준 상대 경로.
- 임베딩 모델(ONNX) 용량·캐시 전략을 확인하고 필요 시 외부 호스팅/lazy load.

## Colab 실행 절차 (`colab/`)
1. GPU 런타임 선택 → 2. vLLM 설치 및 모델 로드(포트 8010) → 3. ngrok 토큰 입력(Secrets) 후 터널 생성 → 4. HTTPS 주소 + `/v1`을 앱 설정에 입력 → 5. 연결 테스트.
- 런타임/터널 종료 시 주소가 바뀌므로 앱 설정에서 재입력.

## 보안 체크
- 저장소/번들에 API 키·ngrok 토큰 없음 (`git grep`, 번들 검색으로 확인).
- 공개 노출 시: 서버 측 API 키, 허용 경로만 허용, 요청량 제한, CORS origin 제한 (경로·정책 정의는 `api.md` §8). CORS·키 동작은 `api.md` §6 검증 전까지 [미확인].
- 문서·노트북에 실제 키/토큰/터널 주소를 남기지 않는다.
- Colab·ngrok 이용 정책 범위 내 사용.

## 검증
- 로컬: 단위 테스트, Playwright e2e(모의 API 서버 사용).
- 배포 후: 실제 Pages URL에서 수용 기준(PRD 12) 재검증, 평가 24문항 재실행.
- 결과를 `eval/results/`와 README에 기록.
