# wedocs 웹 버전

## 2026-10-16 웹 개선과 검증

- 파일을 연 뒤 다른 프로그램이 원본을 수정하거나 지웠으면 덮어쓰지 않고 다른 이름으로 저장하도록 알린다.
- 확인창을 순서대로 열고, 초점·Tab 이동·단축키를 창 안에 유지한다. 화면 준비가 늦게 끝나도 확인창 뒤 편집기로 초점을 빼앗지 않는다.
- `npm run web:check`: 세 브라우저에서 확인창 이름·초점·Tab 이동·배경 단축키 차단을 검증한다.
- 빌드 뒤 `WEB_PRIVACY_BASE=https://배포주소 node scripts/web-privacy.mjs`로 실제 웹판의 열기·편집·저장과 문서 유출 방지를 검증한다. 합성 문서만 사용하고 접속 통계는 시험 응답으로 바꾼다.
- `WEB_CHECK_BASE=https://배포주소 npm run web:check`로 운영 웹판의 키보드 동작을 확인한다.
- GitHub Actions의 `web` 작업은 웹 관련 변경마다 같은 검증을 자동 실행한다.

데스크톱 wedocs를 브라우저에서 쓰는 버전입니다. Docker로 띄웁니다. 주소: https://wedocs.weniv.co.kr

화면은 데스크톱과 **같은 코드**(`desktop/renderer`, React)를 쓰고, HWPX는 앱에 포함한 rhwp, DOCX는 ProseMirror에서 편집합니다. 문서 엔진과 저장 검사는 데스크톱과 공유하고, 화면과 앱 사이의 통로(데스크톱의 `desktop/preload.cjs` → `window.kodocs`)를 웹용으로 제공합니다.
그래서 서버는 만든 화면 파일을 내주기만 하고(nginx), **문서는 서버로 가지 않습니다.**

메뉴는 파일·편집·보기·AI·도움말 다섯 개이며, 설치형 다운로드는 도움말에서 찾습니다. 문서 도구 막대 한 줄과 정렬·표·더보기 팝오버를 데스크톱과 함께 씁니다. HWPX 엔진의 메뉴·도구 막대·스타일 막대·눈금자·상태 줄은 숨기고, 현재/전체 쪽과 배율은 공통 상태 줄에 표시합니다.

`npm run rhwp:editing`은 Chromium·Firefox·WebKit에서 직접 입력과 AI 편집의 충돌, 저장 중 입력과 닫기, 수동/AI 실행 취소·다시 실행, 기록 해제와 바이너리 전송을 검증합니다. 웹판은 AI 연결 UI를 제공하지 않으며, 이 검사는 공유 편집기 어댑터를 직접 호출합니다.

## 짜임

```
web/
  client/                 브라우저 화면 (Vite)
    index.html, host/     탭 틀: 메뉴 줄, 탭 줄(desktop/renderer/tabs 그대로), 탭마다 문서 화면 iframe
    doc.html, doc/        문서 화면: bridge.js(window.kodocs 웹판)를 놓고 desktop/renderer/main.jsx를 띄운다
    shared/               파일 고르기·저장(files.js), 최근 문서·설정(store.js), 단축키(keys.js)
  vite.config.js          dist-web/ 로 빌드. 글꼴(desktop/fonts)은 app-fonts/에, 라이선스 글도 함께 복사
  nginx.conf              화면 파일 내주기, CSP
  Dockerfile, docker-compose.yml
```

| 데스크톱이 하던 일 | 웹에서 하는 곳 |
| --- | --- |
| 창·탭·창 제목, 닫을 때 저장할지 묻기 | 탭 틀 (`client/host`) |
| 앱 메뉴·메뉴 단축키 | 메뉴 줄 (`host/menu.js`, wepdf 웹판과 같다), 단축키 (`shared/keys.js`) |
| 파일 열기·저장 창, 파일에 쓰기 | 브라우저 파일 접근 API (Chrome·Edge). 그 밖의 브라우저는 열기 창 + 내려받기 |
| 최근 문서, 배율 | 이 브라우저의 IndexedDB·localStorage |
| 인쇄, PDF로 내보내기 | 브라우저 인쇄 창 (PDF는 인쇄 창에서 "PDF로 저장") |
| 처음 켤 때 사용 안내 문서 | 처음 들어왔을 때 같은 엔진으로 `desktop/guide.md`를 HWPX로 만들어 연다 (단축키·AI 안내만 웹판에 맞게) |
| AI 연결 (Claude·ChatGPT, MCP) | PC 설치형에만 있다. 메뉴 AI·AI 패널은 같게 두고, 누르면 다운로드 페이지(위니버시티)를 알린다 |

### 브라우저별

- **Chrome·Edge (https)**: 연 파일에 그대로 저장(Ctrl+S), 다른 이름으로 저장, 최근 문서. 데스크톱과 거의 같습니다.
- **그 밖의 브라우저, 또는 http로 연 경우**: 저장하면 내려받기 폴더에 내려받습니다. 최근 문서는 없습니다.
- 브라우저가 내주지 않는 단축키는 바꿨습니다: 새 문서 `Alt+N`, 탭 닫기 `Alt+W`. 잘라내기·복사·붙여넣기는 메뉴 대신 단축키로 합니다.

## 개발

```bash
npm install
npm run web:dev       # Vite 개발 서버 (5187). 화면 코드는 고치면 바로 반영
npm run web:build     # dist-web/ 에 화면 빌드
npm run web:preview   # 빌드한 화면 보기 (5188)
```

## 브라우저 회귀 검사

```bash
npx playwright install chromium firefox webkit
npm run web:build
npm run web:smoke
# 로컬 업무 문서 폴더를 반복 검사하고 본문 없는 JSON 결과만 남기기
node scripts/web-smoke.mjs --samples="/path/to/documents" --repeat=2 --report="/path/to/result.json"
```

Chrome 계열·Firefox·WebKit에서 파일 선택, 쪽 여백 침범, 번들 글꼴,
85%·125% 배율, 한국어 입력, 실행 취소/다시 실행, 다운로드 후 재열기를 검사합니다.
저장본은 독립 Node 엔진으로도 읽어 전체 본문과 그림 바이트를 대조합니다.
기본 검사는 합성 문서(211쪽 표, 여러 쪽짜리 의견, 좁은 줄 간격)와 테스트 DOCX를 사용하며
Windows·Mac 릴리스 빌드에서도 실행합니다. `--samples`는 HWPX·DOCX만 검사합니다.
옛 HWP는 따로 검사합니다: 테스트 HWP(`tests/fixtures/hwp-form.hwp`)를 브라우저 안에서 HWPX로 바꿔 열고, 고쳐 저장하면 `이름.hwpx`로 내려받는지 봅니다. 실제 문서 사본은 임시 폴더에서만 다룹니다.

## 문서가 바깥으로 나가지 않는지 (개인정보)

```bash
npm run web:build
npm run web:privacy
```

빌드를 가짜 출처로 내주고 `nginx.conf`의 CSP를 그대로 붙인 채, 세 브라우저에서 HWPX·DOCX(그리고 브라우저 안에서 HWPX로 바꾸는 옛 HWP)를 열어 글 쓰기 → 표·그림 넣기 →
찾아 바꾸기 → 저장(내려받기) → PDF 내보내기 → 인쇄까지 합니다. 모든 요청을 가로채 기록하고(바깥으로는 보내지 않음) 다음을 확인합니다.

- 요청은 같은 출처의 정적 GET(화면·글꼴)과 애널리틱스 POST 한 번(본문 `{ "url": 출처 + 경로 }`뿐)만 있다
- 어떤 요청의 주소·쿼리·머리·본문에도 문서 글·입력한 글·파일 이름·그림 바이트·문서 바이트가 없다
- 바깥 그림 링크, 색·글꼴 이름에 숨긴 CSS 주소가 든 문서를 열어도 불러오기 시도(CSP 위반)가 없고 화면 CSS에 바깥 주소가 들어가지 않는다
- CSP `connect-src`는 `'self'`와 애널리틱스 수집 주소 하나뿐이다

`KODOCS_PRIVACY_SELFTEST=1`을 주면 일부러 문서 글을 보내 보고, 이 시험이 실패하는지(탐지하는지) 확인할 수 있습니다.

## 웹판 올리기

`web/docker-compose.yml`로 띄웁니다. 앞단의 리버스 프록시(Traefik)가 https를 붙이는 것을 전제로 합니다. 주소와 네트워크 이름은 쓰는 환경에 맞게 바꿔 주세요.

```bash
cd web
docker compose up -d --build
```

컨테이너에는 사용자 파일이 남지 않습니다.

## 아직 하지 않는 것

- 로그인·접근 제한 (주소를 아는 사람은 누구나 쓸 수 있습니다. 문서는 각자 브라우저 안에서만 다룹니다)
- 브라우저를 닫았다 열 때 열려 있던 탭 다시 열기
- 메뉴에서 잘라내기·복사·붙여넣기 (단축키는 됩니다)
