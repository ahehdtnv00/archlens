# ArchLens 배포 가이드 (방문자 API 키 입력 불필요)

1. Google AI Studio에서 무료 `GEMINI_API_KEY`를 발급받습니다.
2. 이 폴더를 GitHub에 올리거나 Vercel CLI로 배포합니다.
3. Vercel 프로젝트 설정 → **Environment Variables**에 `GEMINI_API_KEY`를 추가하고 재배포하면, 사이트에 접속한 모든 방문자가 API 키 입력 없이 즉시 실시간 AI 분석을 사용할 수 있습니다.
