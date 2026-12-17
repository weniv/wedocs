# wedocs 작업 안내

wedocs는 위니브(WENIV)의 "위노트 가족" 앱 가운데 HWPX·Word(DOCX) 문서 편집기다. 무엇이 있고 어떻게 짜였는지는 README.md가 자세하다. 이 문서는 코드만 읽어서는 알기 어렵거나 틀리기 쉬운 것을 적는다.

## 1. 무엇을 위한 앱인가

- 공문·보고서·신청서 같은 한국 사무 문서를 다루는 사람이 쓴다. 비교 대상은 한컴오피스 한글과 MS Word다. 메뉴 이름과 단축키는 그 두 앱 사용자가 찾는 이름을 따른다(글자 모양, 문단 모양, 모양 복사, 누름틀, 문자표…).
- 사용자가 이미 쓰는 AI(Claude Desktop·Claude Code·ChatGPT·Codex)를 MCP로 이으면, AI가 앱에 열린 문서를 그 자리에서 고치고 사람은 그 모습을 지켜본다. 앱 안에는 LLM이 없다. 문서는 사용자 컴퓨터에만 있고(웹판도 서버로 보내지 않는다), 앱은 무료다.
- 편집 기능은 사람이 화면에서(메뉴·주 막대·단축키·오른쪽 클릭) 손으로 할 수 있고, AI도 MCP 도구로 할 수 있어야 끝난 것이다. AI 연결은 그 위에 얹는 장점이지 전제가 아니다. 1.3.0은 "AI 없이 쓰기에는 편집 기능이 모자라다"는 사용자 피드백에 대한 답이었다.
- 엔진에 이미 있는 기능은 메뉴·주 막대·단축키로 닿아야 있는 것이다. rhwp-studio에는 명령이 180개 가까이 있지만, 바깥 틀(`desktop/renderer/rhwp/adapter.js`의 `COMMANDS`)이 잇지 않으면 사용자에게는 없는 기능이다. 새로 만들기 전에 rhwp에 있는지 먼저 본다(`studio.commands.list()`).
- 같은 이름의 메뉴는 HWPX와 DOCX에서 같은 일을 한다. 한쪽에만 있는 기능은 다른 쪽에서 숨기지 않고 흐리게 둔다(`menu.cjs`의 `rhwp()`, 웹판 `rhwpOnly()`).
- 조작 하나는 실행 취소 한 단계다. 사람이 쓰는 창에서 AI 명령을 부를 때도 그렇다(누름틀 채우기 창은 `runAi("fill_fields")` 한 번).

## 2. 지켜야 할 것

- **연 형식 그대로 저장하고, 건드리지 않은 부분은 바이트·XML 그대로 남긴다.** 사용자는 한글·Word에서 다시 연다. 예: DOCX 셀 테두리/배경을 바꾸면 바꾼 칸의 바꾼 속성만 새로 적는다(`editor/docx/convert.js`의 `cellFillPatch`). 사람이 손대지 않은 값(표 스타일의 선 색 등)을 "화면에 보이는 값"으로 다시 적으면 그것도 문서를 바꾸는 것이다. 저장에 닿는 변경에는 저장했다 다시 여는 시험을 붙인다(`tests/hand-editing.test.mjs`, `tests/docx.test.mjs`가 예).
- **옛 HWP 원본은 덮어쓰지 않는다.** HWPX로 바꿔 열고 저장은 HWPX로 한다. 앱을 못 켤 때 AI 편집은 원본 옆 `이름 (AI 수정).hwpx`에 쓴다.
- **자동 보관본**은 갑자기 꺼져도 고친 내용을 되살리는 마지막 안전망이다. 저장 경로를 바꿀 때 `npm run smoke`의 crash recovery 단계가 통과하는지 본다.
- **웹판은 문서를 밖으로 보내지 않는다.** `node scripts/web-privacy.mjs --browser=chromium`이 실제 브라우저로 확인한다.
- 내부 이름의 `kodocs`(`window.kodocs`, `__kodocsEditor`, `wenote-kodocs://` 앱 주소, appId)는 옛 이름이지만 그대로 둔다. 설정 폴더·localStorage·설치 정보가 이어지게 하려는 것이다. 사용자에게 보이는 글만 wedocs로 쓴다.

## 3. 구조에서 헷갈리기 쉬운 것

- **편집기가 셋이다.** HWPX는 rhwp(iframe 안의 rhwp-studio, 기본), DOCX는 ProseMirror, 그리고 HWPX용 이전 편집기(ProseMirror, 도구 → 한글 문서 편집기 바꾸기)가 있다. DOCX와 이전 편집기는 `desktop/renderer/editor/`를 함께 쓴다.
- **손으로 고치는 길과 AI가 고치는 길이 다르다.** 손: rhwp 명령→WASM, 또는 ProseMirror 명령(`editor/commands.js`). AI: `desktop/hwpx`·`desktop/docx`의 XML 명령. HWPX에서 AI 편집은 문서를 통째로 내보내 고친 뒤 rhwp에 다시 싣는다(`adapter.js` `runAi`). 손 편집 창이 AI 명령을 그대로 부를 수 있다(누름틀 채우기 창).
- **rhwp를 고치는 길은 둘이다.**
  - studio(TypeScript): `patches/rhwp-studio/NNN-이름.patch`를 번호 차례로 쌓는다. `npm run rhwp:build`가 고정 커밋(`scripts/rhwp-version.json`, 로컬 `scratch/rhwp-src`가 있으면 거기서)에 패치를 다시 대고 빌드해, 결과를 커밋되는 `desktop/rhwp-studio`·`desktop/rhwp-sdk`·`desktop/licenses/rhwp-studio.txt`에 넣는다. `build.json`에 패치 지문이 남는다. Rust가 필요 없고 약 1~2분 걸린다(안에서 `npm ci`를 하므로 네트워크가 필요하다).
  - core(Rust·WASM): `patches/rhwp-core`, `npm run rhwp:core:build`. Rust 1.93.1과 wasm-pack이 필요하다(README 참고). 무겁고 위험하니 TS로 될 일은 studio 패치로 한다.
  - 새 studio 패치 만들기: `npm run rhwp:build -- --work-dir=claude/rhwp-work --prepare-only`로 패치를 댄 소스를 받고, 그 폴더에서 기준을 커밋한 뒤 고치고 `git diff > patches/rhwp-studio/다음번호-이름.patch`. 그다음 새 work-dir로 전체 빌드를 한 번 돌린다.
  - `scratch/rhwp-*/` 안의 AGENTS.md·CLAUDE.md는 rhwp 상류의 것이다. 우리 지침이 아니다.
- **메뉴가 두 곳이다.** 데스크톱 `desktop/main/menu.cjs`, 웹판 `web/client/host/main.js`. 둘을 같이 고친다. 메뉴 차례는 한글(rhwp-studio)과 같다(파일·편집·보기·입력·서식·쪽·표·도구, 그 뒤 AI·도움말). 메뉴 이름에는 기능 이름만 쓰고 설명을 괄호로 붙이지 않는다. `tests/shell-menu.test.mjs`는 옛 메뉴 스냅숏(`tests/fixtures/shell-menu-19d7c21.json`)의 항목이 모두 남았는지 보므로, 이름을 바꾸면 그 시험의 `RENAMED`에, 새 명령은 `bothFormats`(두 형식)나 `rhwpItems`(한글 문서 전용)에 더한다. AI 메뉴 항목 이름은 가족 공통 `scripts/ai-smoke.cjs`가 찾으니 바꾸지 않는다. 편집기가 직접 받는 단축키는 `registerAccelerator: false`로 보이기만 한다.
- **데스크톱과 웹판은 화면(`desktop/renderer`)을 같이 쓰고** 통로 `window.kodocs`만 다르다(`desktop/preload.cjs` ↔ `web/client/doc/bridge.js`). 웹판의 메뉴 단축키는 `web/client/shared/keys.js`가 받는다. rhwp iframe 안에서 눌린 글쇠는 거기까지 오지 않고 `rhwp/RhwpTab.jsx`의 keydown이 받는다.
- **가족 공통 파일은 여기서 고치지 않는다.** `desktop/main/claudeCode.cjs`, `aiConfig.cjs`, `codex*.cjs`, `terminal.cjs`, `scripts/claude-code-check.mjs`, `ai-connection-check.mjs`, `ai-smoke.cjs`, `smoke-errors.cjs`와 그 시험은 wenote가 원본이다. 바꿀 일이 있으면 사람에게 알린다.

## 4. 확인하는 법

- Node: CI는 22다. 시스템 Node 20.14로는 Electron 44(Node ≥22.12 요구)가 받아지지 않고 `npm test`의 글롭이 Windows에서 풀리지 않는다. 이 컴퓨터에서는 `fnm exec --using=26 npm.cmd <명령>`을 썼다(`npm`이 아니라 `npm.cmd`).
- 변경마다 돌릴 것과 걸린 시간(이 컴퓨터, Node 26):
  - 모든 변경: `npm test` 약 50초, `npm run build` 약 16초, `npm run web:build` 약 15초.
  - 화면·메뉴·주 막대: `shell:check`·`shell:followup`·`shell:followup2`(각 20~80초).
  - rhwp 편집·패치: `rhwp:editing`·`rhwp:table`·`rhwp:clipboard`·`rhwp:paste-context`·`rhwp:picture`(각 10~60초), `web:composition` 약 80초.
  - 저장·AI 연결·복구: `npm run smoke` 약 70초(Electron 창이 포커스 없이 잠깐 뜬다). 웹판 전체: `node scripts/web-smoke.mjs --browser=chromium` 약 140초. `print:smoke`·`web:privacy` 각 20초 안팎.
  - 버전: `node scripts/verify-version.mjs`. 의존성: `npm audit --omit=dev`.
- 브라우저 검사 스크립트는 기본이 chromium·firefox·webkit 셋이다. 하나만 받았으면 `--browser=chromium`을 준다. Playwright 브라우저는 `PLAYWRIGHT_BROWSERS_PATH=claude/pw-browsers`로 저장소 안(무시되는 폴더)에 받았다.
- 직접 눌러 보기: `web:build` 뒤 `vite preview --config web/vite.config.js --port <포트>`로 웹판을 띄우고 headless Playwright로 연다. 처음엔 안내 문서 탭이 열린다. 파일 열기는 `showOpenFilePicker`를 undefined로 막아야 filechooser로 잡힌다(`scripts/web-smoke.mjs` 참고). `window.__kodocsEditor`가 편집기이고, `runAi("read_document"|"list_fields")`로 결과를 글로 읽을 수 있다.
- "됐다"의 기준: 손으로 눌러 본 결과가 저장했다 다시 연 파일에도 남고, 위 검사가 통과하고, 실행 취소 한 번에 그 조작 하나가 되돌아간다.

## 5. 일하는 관례

- 브랜치는 `종류/내용-YYMMDD`(예: `feat/hand-editing-261110`). commit·push·PR은 사람이 정한다.
- 커밋 메시지는 한국어로 무엇이 어떻게 되게 했는지 쓴다. 출시 커밋은 `1.2.1: …`처럼 판 번호를 앞에 둔다.
- 사용자에게 보이는 기능을 바꾸면 `package.json`·`package-lock.json`의 판, `CHANGELOG.md`, `release-notes/<판>.md`, README, 앱 안내 `desktop/guide.md`를 함께 고친다. 판은 `verify-version`이 맞춰 본다.
- 화면 글은 쉬운 우리말 해요체("…해요", "…예요")로, 한글·Word 사용자가 찾는 기능 이름은 그대로 쓴다. 코드 주석도 한국어로 이유를 적는다.
- 임시 작업물은 `claude/`(나의 작업물)와 `scratch/`(검사 보고서·빌드 작업 폴더)에 둔다. 둘 다 git이 무시한다.

## 6. 사람에게 먼저 물을 일

- push·태그·릴리스·배포·코드 서명. 비밀 파일(상위 폴더의 `*인증*.txt` 등, `token.md`)은 열지 않는다.
- 사용자의 실제 AI 앱 설정을 바꾸는 실행: 앱의 AI → 연결, `check:claude-code -- --call`(Claude 사용량이 든다). `check:ai`와 smoke는 임시 설정 폴더를 써서 괜찮았지만, 스크립트를 바꿨다면 다시 읽고 확인한다.
- rhwp 상류에 PR 내기, Electron 메이저 올리기, 가족 공통 파일 고치기.

## 7. 알려진 함정 (직접 겪은 것)

- Node 26의 npm은 설치 스크립트를 막는다. `npm install`·`npm ci` 뒤 `node_modules/electron/dist/electron.exe`가 없으면 `node node_modules/electron/install.js`를 직접 돌린다.
- Windows에서 방금 만든 폴더·파일의 rename이 잠깐 EPERM으로 막힌다(백신·색인). `scripts/rhwp-build-publish.mjs`의 `renameWithRetry`를 쓴다.
- `tests/file-write-process.test.mjs`의 "여섯 프로세스 연속 수정 120회"는 혼자 돌리면 13초 안팎이지만, 다른 일이 많은 컴퓨터에서 전체 시험과 함께 돌면 30초 제한을 넘는다. 떨어지면 그 파일만 다시 돌려 판단한다.
- 검사 스크립트들은 vite preview를 port 0(임의 포트)으로 연다. 같은 컴퓨터에서 쓸 포트를 정해야 하면 `net.Server.prototype.listen`을 바꾸는 작은 `--import` 파일로 옮겨 돌렸다.
- 안내 탭이 열려 있으면 rhwp iframe이 둘이다. Playwright로 다룰 때는 활성 탭(`iframe.is-active`) 안의 것을 고른다.
- Playwright `keyboard.type`으로 rhwp에 한글을 치면 조합 없이 들어가 누름틀에 첫 글자만 들어간다. 한글 입력은 CDP `Input.imeSetComposition`·`Input.insertText`로 흉내 낸다(`scripts/ime-composition-check.mjs`). 실제 OS 입력기는 사람이 확인한다.
- DOCX 화면은 붙여넣기·줄 추가 뒤 쪽 나누기를 다시 재며 자리가 움직인다. 시험에서 바로 누르면 엉뚱한 곳을 누른다. `.kodocs-editor`의 `data-pagination-pending`이 `false`가 될 때까지 기다린다.
- 창의 숫자 칸에 `step`을 주면 브라우저 검사가 값(예: 줄 간격 108%)을 거절해 제출이 조용히 막힌다. 앱의 창 form은 `noValidate`다.
- rhwp의 글자 위치(`charOffset`·문단 길이)는 유니코드 글자 단위다. `getTextRange`가 돌려준 JS 문자열은 UTF-16이라 이모지·확장 한자에서 어긋난다. 위치를 셀 때는 `Array.from(text)`로 센다(패치 031).
- 문서를 `inert`로 막아도 rhwp는 다시 실을 때 iframe 안에서 초점을 가져간다. 앱의 창이 떠 있으면 `adapter.js`의 `withInputPaused`가 초점을 돌려주고 `RhwpTab`이 inert인 동안 글쇠를 버린다. 창을 더할 때 이 길을 지나는지 본다(`shell-check` 누름틀 단계처럼 AI 편집을 사이에 두고 이어 쳐 본다).
- Word 문서 간격을 고칠 때는 Word로 찍은 PDF와 줄 자리를 견준다(Word가 깔린 PC에서 COM `ExportAsFixedFormat`). Word는 맞닿은 문단의 위·아래 간격을 더하지 않고 큰 쪽만 둔다(1.5.0에서 잼). 문단 간격은 padding으로 그리고 겹치는 몫은 `docx/plugins.js`의 장식이 뺀다(쪽 나누기 계산이 padding-top을 읽는다).
- Python으로 파일을 고칠 때 Windows에서는 `open(..., newline="")`으로 읽고 써야 줄바꿈(LF)이 CRLF로 바뀌지 않는다. rhwp 작업 폴더에서 CRLF로 바뀌면 패치가 파일 전체 변경이 된다.
- rhwp의 문단 모양 창은 열린 직후 50ms 뒤에 초점을 넣는다. 시험에서 Esc를 바로 누르면 닫히지 않으니 초점이 창 안에 들어간 것을 기다린다.
- 화면의 `editor.runAi(...)`는 빌드된 번들(`dist`·`dist-web`) 안의 `desktop/common`·`hwpx`·`docx` 코드로 돈다. 명령을 고친 뒤 `npm run build`·`npm run web:build`를 하지 않고 화면 검사를 돌리면 옛 코드를 시험한다(Node 시험은 소스를 바로 읽는다).
- 한컴오피스 한글은 표 바로 다음 문단의 '문단 위 간격'을 그리지 않는다. 표 아래를 띄우려면 표의 바깥 여백(`hp:outMargin` bottom)을 준다. rhwp 화면만 보고는 알 수 없으니 한글로 찍은 PDF로 확인한다.
- 이미 있는 문단 옆에 새 문단을 넣을 때 모양을 물려주되 '문단 앞에서 쪽 나눔'은 빼야 한다(`formatOfParagraph`). 물려주면 넣은 문단마다 새 쪽이 된다.
- 새 창(dialog)에는 `lib/dialogFocus.js`의 `useDialogFocus`를 쓴다. Firefox는 iframe이 `inert`가 되면 알림 없이 초점을 body로 떨어뜨려 Esc와 글쇠가 창에 닿지 않는다.
- 문서 위에 있는 막대(도구 상자·도구 막대)의 높이를 커서 자리나 선택에 따라 바꾸지 않는다. 마우스를 누르고 떼는 사이 문서가 밀려 커서가 다른 줄로 간다. 폭을 잴 때도 막대 자신을 늘렸다 줄이지 않고 사본으로 잰다(`ToolBox.jsx`의 `measure`). Firefox는 마우스 좌표를 다시 계산하기 전 자리로 셈해 더 잘 드러난다(1.7.1). 화면 검사는 폭 1280 하나로 끝내지 말고 1536·1600도 본다.
- `rhwp:clipboard`는 Firefox에서 `cell-multiline`이 15/16으로 떨어질 때가 있다. Chromium·WebKit이 통과하는지로 가른다.
