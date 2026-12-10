# 수면 트래커

노션에 임베드하는 월간 수면 트래커 위젯 (GitHub Pages).

- `index.html` — 위젯 (폰트 포함 단일 파일)
- `worker.js` — 노션 DB 중계 서버 (Cloudflare Worker). 비밀 값 `NOTION_TOKEN`, `TRACKER_KEY` 필요

임베드 주소: `https://pmbrynn.github.io/sleep-tracker/?key=비밀번호`
한 칸만 보기: `&panel=pattern` / `hours` / `cond`
