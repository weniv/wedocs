// 앱 메뉴. 단축키는 Windows에서 Ctrl, Mac에서 Cmd다 (CmdOrCtrl).
// 편집기가 직접 받는 단축키(굵게, 실행 취소 등)는 메뉴에 보이기만 하고(registerAccelerator: false) 편집기에 맡긴다.
const { Menu, app } = require("electron");
const path = require("node:path");

const isMac = process.platform === "darwin";
const hint = (accelerator) => ({ accelerator, registerAccelerator: false });

/**
 * @param {{ recentFiles: string[], claudeConnected?: boolean, claudeCodeConnected?: boolean, chatgptConnected?: boolean, actions: object }} options
 */
const buildMenu = ({ recentFiles, claudeConnected = false, claudeCodeConnected = false, chatgptConnected = false, codexConnected = false, openaiConfigured = false, showMarginGuides = true, documentState = {}, actions }) => {
  const send = (command) => () => actions.send(command);
  const rhwp = (command) => ({ enabled: documentState?.rhwp === true, click: send(command) });
  // rhwp가 직접 받는 한글 단축키는 보이기만 한다 (registerAccelerator: false)
  const rhwpKey = (command, accelerator) => ({ ...rhwp(command), ...hint(accelerator) });
  const recentItems = recentFiles.length
    ? [
        ...recentFiles.map((filePath) => ({ label: `${path.basename(filePath)}  —  ${path.dirname(filePath)}`, click: () => actions.openPaths([filePath]) })),
        { type: "separator" },
        { label: "목록 지우기", click: actions.clearRecent },
      ]
    : [{ label: "최근 파일 없음", enabled: false }];

  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { label: "wedocs 정보", click: actions.about },
              { type: "separator" },
              { role: "services", label: "서비스" },
              { type: "separator" },
              { role: "hide", label: "wedocs 가리기" },
              { role: "hideOthers", label: "기타 가리기" },
              { role: "unhide", label: "모두 보기" },
              { type: "separator" },
              { role: "quit", label: "wedocs 종료" },
            ],
          },
        ]
      : []),
    // 한글(rhwp)과 같은 차례: 파일·편집·보기·입력·서식·쪽·표·도구, 그 뒤에 AI·도움말.
    // 이름과 단축키는 한글·Word 사용자가 찾는 그대로 쓰고, 설명은 메뉴 이름에 붙이지 않는다(단축키 도움말·안내 문서에 둔다).
    // AI를 쓰지 않는 사람에게도 편집 메뉴가 먼저 보이게 AI는 맨 끝(도움말 앞)에 둔다.
    {
      label: "파일",
      submenu: [
        { label: "새 문서", accelerator: "CmdOrCtrl+N", click: () => actions.newDocument("hwpx") },
        { label: "새 Word 문서", click: () => actions.newDocument("docx") },
        { label: "새 창", accelerator: "CmdOrCtrl+Shift+N", click: actions.newWindow },
        { label: "열기…", accelerator: "CmdOrCtrl+O", click: actions.openDialog },
        { label: "최근 파일", submenu: recentItems },
        { type: "separator" },
        { label: "저장", accelerator: "CmdOrCtrl+S", click: send("save") },
        { label: "다른 이름으로 저장…", accelerator: "CmdOrCtrl+Shift+S", click: send("saveAs") },
        { label: "PDF로 내보내기…", click: send("exportPdf") },
        { type: "separator" },
        { label: "편집 용지…", ...rhwpKey("page:setup", "F7") },
        { label: "인쇄…", accelerator: "CmdOrCtrl+P", click: send("print") },
        { type: "separator" },
        { label: isMac ? "Finder에서 보기" : "파일 위치 열기", click: actions.showInFolder },
        { type: "separator" },
        { label: "탭 닫기", accelerator: "CmdOrCtrl+W", click: actions.closeTab },
        { label: "창 닫기", accelerator: "CmdOrCtrl+Shift+W", click: actions.closeWindow },
        ...(isMac ? [] : [{ role: "quit", label: "끝내기" }]),
      ],
    },
    {
      label: "편집",
      submenu: [
        { label: "실행 취소", ...hint("CmdOrCtrl+Z"), click: send("edit:undo") },
        { label: "다시 실행", ...hint(isMac ? "Shift+CmdOrCtrl+Z" : "CmdOrCtrl+Y"), click: send("edit:redo") },
        { type: "separator" },
        { role: "cut", label: "잘라내기" },
        { role: "copy", label: "복사" },
        { role: "paste", label: "붙여넣기" },
        { label: "모두 선택", ...hint("CmdOrCtrl+A"), click: send("edit:selectAll") },
        { label: "모양 복사", ...rhwpKey("edit:formatCopy", "Alt+C") },
        { type: "separator" },
        { label: "찾기…", accelerator: "CmdOrCtrl+F", click: send("edit:find") },
        { label: "찾아 바꾸기…", accelerator: "CmdOrCtrl+H", click: send("edit:replace") },
        { label: "찾아가기…", ...rhwpKey("edit:goto", "Alt+G") },
      ],
    },
    {
      label: "보기",
      submenu: [
        { label: "확대", accelerator: "CmdOrCtrl+=", click: send("zoom:in") },
        { label: "축소", accelerator: "CmdOrCtrl+-", click: send("zoom:out") },
        { label: "100%", accelerator: "CmdOrCtrl+0", click: send("zoom:reset") },
        { label: "폭 맞춤", click: send("zoom:width") },
        { label: "쪽 맞춤", click: send("zoom:page") },
        { type: "separator" },
        // 한글의 기본 도구 상자 접기/펴기 (Ctrl+F1). Mac의 Cmd+F1은 화면 미러링이라 단축키를 두지 않는다
        { label: "기본 도구 상자", ...(isMac ? {} : { accelerator: "Ctrl+F1" }), click: send("view:toolbox") },
        { label: "여백 표시", type: "checkbox", checked: showMarginGuides, click: (item) => actions.setMarginGuides(item.checked) },
        { label: "조판 부호", type: "checkbox", checked: !!documentState?.showControlCodes, ...rhwp("view:ctrl-mark") },
        { label: "문단 부호", type: "checkbox", checked: !!documentState?.showParagraphMarks, ...rhwp("view:para-mark") },
        { type: "separator" },
        { label: "다음 탭", accelerator: "Ctrl+Tab", click: () => actions.nextTab(1) },
        { label: "이전 탭", accelerator: "Ctrl+Shift+Tab", click: () => actions.nextTab(-1) },
        { type: "separator" },
        { role: "togglefullscreen", label: "전체 화면" },
        ...(app.isPackaged ? [] : [{ label: "개발자 도구", accelerator: isMac ? "Alt+Cmd+I" : "Ctrl+Shift+I", click: actions.toggleDevTools }]),
        ...(process.env.WEDOCS_DEV_URL ? [{ label: "화면 다시 불러오기", accelerator: "CmdOrCtrl+R", click: actions.reload }] : []),
      ],
    },
    {
      label: "입력",
      submenu: [
        { label: "표…", click: send("insert:table") },
        { label: "그림…", click: send("insert:image") },
        { label: "그래프…", click: send("insert:chart") },
        { label: "디자인 조각…", click: send("insert:design") },
        { label: "글상자", ...rhwp("insert:textbox") },
        { label: "수식…", ...rhwp("insert:equation") },
        { label: "도형…", ...rhwp("insert:shape") },
        { type: "separator" },
        { label: "문자표…", ...rhwpKey("insert:symbols", "Alt+F10") },
        { label: "하이퍼링크…", ...rhwp("insert:hyperlink") },
        { label: "책갈피…", ...rhwp("insert:bookmark") },
        { type: "separator" },
        { label: "각주", ...rhwp("insert:footnote") },
        { label: "미주", ...rhwp("insert:endnote") },
        { type: "separator" },
        { label: "줄 바꿈", ...hint("Shift+Enter"), click: send("insert:lineBreak") },
      ],
    },
    {
      label: "서식",
      submenu: [
        // 두 형식 모두: 한글 문서는 rhwp의 창, Word 문서는 wedocs의 창 (Word의 Ctrl+D도 글자 모양)
        { label: "글자 모양…", ...hint("Alt+L"), click: send("format:charShape") },
        { label: "문단 모양…", ...hint("Alt+T"), click: send("format:paraShape") },
        { label: "스타일…", ...rhwpKey("format:styleDialog", "F6") },
        { type: "separator" },
        { label: "굵게", ...hint("CmdOrCtrl+B"), click: send("format:bold") },
        { label: "기울임", ...hint("CmdOrCtrl+I"), click: send("format:italic") },
        { label: "밑줄", ...hint("CmdOrCtrl+U"), click: send("format:underline") },
        { label: "취소선", click: send("format:strike") },
        { label: "글자 크게", ...hint("CmdOrCtrl+]"), click: send("format:grow") },
        { label: "글자 작게", ...hint("CmdOrCtrl+["), click: send("format:shrink") },
        { type: "separator" },
        { label: "왼쪽 정렬", ...hint("CmdOrCtrl+Shift+L"), click: send("align:left") },
        { label: "가운데 정렬", ...hint("CmdOrCtrl+Shift+C"), click: send("align:center") },
        { label: "오른쪽 정렬", ...hint("CmdOrCtrl+Shift+R"), click: send("align:right") },
        { label: "양쪽 정렬", ...hint("CmdOrCtrl+Shift+M"), click: send("align:justify") },
        { label: "배분 정렬", ...rhwp("align:distribute") },
        { label: "들여쓰기", click: send("format:indent") },
        { label: "내어쓰기", click: send("format:outdent") },
        { type: "separator" },
        { label: "글머리표", click: send("list:bullet") },
        { label: "문단 번호", click: send("list:number") },
        { label: "문단 번호/글머리표 모양…", ...rhwp("format:numberShape") },
        { label: "한 수준 증가", ...rhwp("list:levelIncrease") },
        { label: "한 수준 감소", ...rhwp("list:levelDecrease") },
        { type: "separator" },
        // 고른 그림의 본문과의 배치 (도장·서명). 그림을 두 번 눌러도 개체 속성 창이 열린다
        { label: "개체 속성…", click: send("picture:props") },
        { label: "글자처럼 취급", click: send("picture:inline") },
        { label: "글 앞으로", click: send("picture:front") },
        { label: "글 뒤로", click: send("picture:behind") },
        { type: "separator" },
        { label: "그림 지우기", click: send("picture:delete") },
        { label: "오른쪽으로 돌리기", ...rhwp("picture:rotateRight") },
        { label: "왼쪽으로 돌리기", ...rhwp("picture:rotateLeft") },
        { label: "좌우 뒤집기", ...rhwp("picture:flipH") },
        { label: "상하 뒤집기", ...rhwp("picture:flipV") },
        { label: "개체 묶기", ...rhwp("picture:group") },
        { label: "개체 풀기", ...rhwp("picture:ungroup") },
        { label: "캡션 넣기", ...rhwp("picture:caption") },
        { type: "separator" },
        // 겹친 그림·도형의 차례 (한글의 개체 → 순서). 한글·Word 문서 모두
        { label: "맨 앞으로", click: send("picture:bringFront") },
        { label: "앞으로", click: send("picture:forward") },
        { label: "뒤로", click: send("picture:backward") },
        { label: "맨 뒤로", click: send("picture:sendBack") },
        { type: "separator" },
        { label: "차트 데이터 편집…", ...rhwp("insert:chart-data-edit") },
      ],
    },
    {
      label: "쪽",
      submenu: [
        { label: "편집 용지…", ...rhwpKey("page:setup", "F7") },
        { label: "쪽 테두리/배경…", ...rhwp("page:border") },
        { type: "separator" },
        { label: "머리말", ...rhwp("page:header-create") },
        { label: "꼬리말", ...rhwp("page:footer-create") },
        { label: "쪽 번호 넣기", ...rhwp("page:insert-field-pagenum") },
        { label: "새 번호로 시작…", ...rhwp("page:newNumber") },
        { type: "separator" },
        // 한글(HWPX) 문서의 표 안에서는 Ctrl+Enter가 쪽 나누기 대신 아래에 줄을 넣는다(rhwp 패치 022, 한글과 같다)
        { label: "쪽 나누기", ...hint("CmdOrCtrl+Enter"), click: send("insert:pageBreak") },
        { label: "단 나누기", ...rhwp("page:columnBreak") },
        { label: "다단…", ...rhwpKey("page:columns", "CmdOrCtrl+Alt+Enter") },
      ],
    },
    {
      label: "표",
      submenu: [
        { label: "표 만들기…", click: send("insert:table") },
        // 한글 문서는 F5로 고른 칸 모두에 적용한다
        { label: "표/셀 속성…", click: send("table:props") },
        { label: "셀 테두리/배경…", click: send("table:border-each") },
        { type: "separator" },
        { label: "위에 줄 넣기", click: send("table:rowBefore") },
        { label: "아래에 줄 넣기", click: send("table:rowAfter") },
        { label: "왼쪽에 칸 넣기", click: send("table:colBefore") },
        { label: "오른쪽에 칸 넣기", click: send("table:colAfter") },
        { label: "줄 지우기", click: send("table:deleteRow") },
        { label: "칸 지우기", click: send("table:deleteCol") },
        { type: "separator" },
        { label: "셀 합치기", click: send("table:merge") },
        { label: "셀 나누기", click: send("table:split") },
        { label: "셀 높이를 같게", ...rhwp("table:cell-height-equal") },
        { label: "셀 너비를 같게", ...rhwp("table:cell-width-equal") },
        // 고른 칸(없으면 표 전체)의 안 여백
        {
          label: "칸 안 여백",
          submenu: [
            { label: "기본", click: send("table:padding:normal") },
            { label: "넉넉하게", click: send("table:padding:roomy") },
            { label: "아주 넉넉하게", click: send("table:padding:wide") },
          ],
        },
        { type: "separator" },
        { label: "표 지우기", click: send("table:delete") },
      ],
    },
    {
      label: "도구",
      submenu: [
        { label: "누름틀 채우기…", click: send("edit:fillFields") },
        { label: "문서 점검…", click: send("doc:check") },
        { type: "separator" },
        // 한글 문서를 예전 편집기로 열어 비교한다 (문제가 있을 때만)
        { label: "한글 문서 편집기 바꾸기", click: send("view:legacyHwpx") },
      ],
    },
    // AI 연결은 편집 메뉴들 뒤(도움말 앞)에 따로 둔다. 항목 이름은 위노트 가족 앱과 같다 (scripts/ai-smoke.cjs가 이 이름으로 찾는다)
    {
      label: "AI",
      submenu: [
        { label: claudeConnected ? "Claude Desktop에 연결됨 (다시 연결…)" : "Claude Desktop에 연결…", click: actions.connectClaude },
        { label: claudeCodeConnected ? "Claude Code에 연결됨 (다시 연결…)" : "Claude Code에 연결…", click: actions.connectClaudeCode },
        { label: "Claude Code 열기", click: actions.openClaudeCode },
        { label: chatgptConnected ? "ChatGPT Desktop 연결 설정됨 (다시 연결…)" : openaiConfigured ? "ChatGPT Desktop 연결 꺼짐 (다시 연결…)" : "ChatGPT Desktop에 연결…", click: actions.connectChatGPT },
        { label: codexConnected ? "Codex 연결 설정됨 (다시 연결…)" : openaiConfigured ? "Codex 연결 꺼짐 (다시 연결…)" : "Codex에 연결…", click: actions.connectCodex },
        { label: "Codex 열기", click: actions.openCodex },
        { label: "AI가 볼 문서 폴더…", click: actions.chooseAiFolders },
        { label: "스킬…", click: send("ai:skills") },
        { type: "separator" },
        { label: "AI 활동 기록", click: send("ai:log") },
        { type: "separator" },
        { label: "Claude Desktop 연결 끊기", enabled: claudeConnected, click: actions.disconnectClaude },
        { label: "Claude Code 연결 끊기", enabled: claudeCodeConnected, click: actions.disconnectClaudeCode },
        { label: "ChatGPT Desktop 연결 끊기", enabled: openaiConfigured, click: actions.disconnectChatGPT },
        { label: "Codex 연결 끊기", enabled: openaiConfigured, click: actions.disconnectCodex },
      ],
    },
    ...(isMac
      ? [
          {
            label: "윈도우",
            role: "window",
            submenu: [{ role: "minimize", label: "최소화" }, { role: "zoom", label: "확대/축소" }, { type: "separator" }, { role: "front", label: "모두 앞으로 가져오기" }],
          },
        ]
      : []),
    {
      label: "도움말",
      role: "help",
      submenu: [
        { label: "단축키", accelerator: "CmdOrCtrl+/", click: send("help:shortcuts") },
        { type: "separator" },
        { label: "사용 라이선스", click: actions.showLicense },
        { label: "제3자 라이선스 고지", click: actions.showNotices },
        ...(isMac ? [] : [{ type: "separator" }, { label: "wedocs 정보", click: actions.about }]),
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
};

module.exports = { buildMenu };
