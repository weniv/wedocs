// wedocs MCP 서버: Claude Desktop·Claude Code·ChatGPT Desktop이 HWPX·Word(DOCX) 문서를 읽고 고치는 통로 (Model Context Protocol, 표준 입출력).
//
// AI 앱이 wedocs 실행 파일을 Node 모드(ELECTRON_RUN_AS_NODE=1)로 이 파일과 함께 띄운다. 따로 Node를 설치하지 않아도 된다.
// 설정은 앱 메뉴 AI → Claude Desktop에 연결… / Claude Code에 연결… / ChatGPT Desktop에 연결…이 넣는다 (main/claudeConfig.cjs, claudeCodeConfig.cjs, chatgptConfig.cjs).
//   wedocs.exe <이 파일> --user-data <앱 사용자 데이터 폴더> [--app <개발 실행의 앱 폴더>]
// 표준 출력에는 프로토콜 메시지(한 줄에 JSON 하나)만 쓴다. 기록은 표준 오류로 남긴다.
//
// 고치는 도구는 켜져 있는 앱(꺼져 있으면 켠다)에 부탁해 열린 문서를 그 자리에서 고친다. 사용자는 AI가 고치는 모습을 앱에서 본다.
// 설치판에서는 이 파일만 app.asar 밖(app.asar.unpacked)에 두고, 나머지(문서 엔진)는 app.asar 안에서 읽는다.
const path = require("node:path");
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const readline = require("node:readline");
const { pathToFileURL } = require("node:url");

/** 앱 파일이 있는 곳 (설치판: resources/app.asar, 개발: 저장소 맨 위) */
const APP_FILES = path.resolve(__dirname, "../..");
const ASAR_ROOT = path.join(path.dirname(APP_FILES), "app.asar");
const APP_ROOT = path.basename(APP_FILES) === "app.asar.unpacked" && !fs.existsSync(path.join(APP_FILES, "package.json")) && fs.existsSync(ASAR_ROOT) ? ASAR_ROOT : APP_FILES;
const { MODERN_VERSIONS, LEGACY_VERSIONS, BATCH_VERSIONS, hasModernMetadata, requestProtocol, validSubscription } = require(path.join(APP_ROOT, "desktop/mcp/protocol.cjs"));
const { compileInputSchema } = require(path.join(APP_ROOT, "desktop/mcp/inputSchema.cjs"));
const { SkillError, createSkills } = require(path.join(APP_ROOT, "desktop/common/skills.cjs"));

const appVersion = () => {
  try {
    return require(path.join(APP_ROOT, "package.json")).version;
  } catch {
    return "0.0.0";
  }
};

const SERVER_INFO = { name: "wedocs", title: "wedocs", version: appVersion() };
const PROTOCOL_VERSIONS = LEGACY_VERSIONS;
const CAPABILITIES = { tools: {}, prompts: {} };

const INSTRUCTIONS = `wedocs는 HWPX(한글 문서, OWPML)와 Word(DOCX) 문서 편집기다. 이 연결로 사용자 컴퓨터의 .hwpx·.docx 문서를 읽고 고친다. 두 형식 모두 같은 도구를 쓴다.
- 고치는 도구는 사용자 화면의 wedocs 앱에서 그 문서를 열어 바로 고친다 (앱이 꺼져 있으면 켠다). 사용자는 고치는 모습을 보며 Ctrl+Z로 되돌릴 수 있다. 저장은 하지 않는다 — 사용자가 저장을 부탁했을 때만 save_document를 쓴다.
- 사용자가 "이 문서", "지금 보는 문서"라고 하면 get_open_documents로 [지금 보는 탭]을 찾는다. 저장한 적 없는 새 문서는 path에 "tab:번호"를 준다.
- path의 "tab:번호"는 그 탭을 직접 지정한다. 번호는 탭 차례(1, 2…)가 아니라 get_open_documents가 보여 주는 번호다. 파일 이름이 같은 문서가 여럿이면 열린 탭 번호나 목록의 절대 경로를 쓴다. 상대 경로의 기준은 첫 번째 'AI가 볼 문서 폴더'다.
- AI가 볼 수 있는 폴더 밖이라고 거절되면 request_folder_access로 사용자에게 허락을 묻는다 (앱 창에 대화상자가 뜬다). 설정 파일(settings.json)을 직접 고치지 않는다.
- 고치기 전에 read_document로 읽는다. 결과의 [번호]가 블록(문단 또는 표) 번호이고, 표는 "표 N", 칸은 (행,열)로 1부터 센다. 글을 넣거나 지우면 뒤 번호가 바뀌므로 다시 읽는다.
- 글 바꾸기는 replace_text가 가장 안전하다 (원래 글자 모양을 지킨다). find는 읽은 글 그대로(띄어쓰기 포함) 준다.
- 문단을 넣을 때는 insert_content에 마크다운을 준다 (# 제목, - 목록, **굵게**, | 표 |). 문서의 비슷한 문단 번호를 like로 주면 그 모양(글꼴·크기·들여쓰기)을 따른다. 공문서처럼 □ ○ - 기호로 쓰인 문서는 같은 기호를 글로 쓰고 like로 모양을 맞춘다. 공문처럼 번호와 들여 쓴 칸을 글자 그대로 넣어야 하면 plain: true를 준다.
- 글을 쓰거나 고친 뒤 check_document로 날짜와 요일, 금액, 표의 합계, 번호 순서, 채우지 않은 자리를 점검한다.
- 양식(신청서·보고서)의 빈칸은 대개 표 칸이다: set_table_cells로 채우고, 행이 모자라면 insert_table_rows로 늘린다. 표 칸 안의 표는 read_document의 [안쪽 표 1-1]처럼 '1-1' 번호로 가리킨다. 칸 글이 잘려 보이면 read_document에 table을 주어 그 표만 읽는다. 누름틀(HWPX의 빨간 안내 글자, DOCX의 콘텐츠 컨트롤)은 list_fields로 보고 fill_fields로 채운다.
- 긴 본문은 같은 from·to 범위에서 응답의 next_offset을 다음 offset으로 그대로 주어 끝까지 읽는다. offset은 빈 문단 묶기가 적용된 표시 문자열의 UTF-16 위치이며, max_chars는 본문 길이 예산이다. from·to를 생략했으면 이어 읽을 때도 생략한다. 본문은 표 칸 요약을 포함하므로 긴 칸의 원문은 table로 읽는다. 큰 표는 row_from·row_to로 물리 행을 고르고 같은 table·행 범위·include_format에서 next_offset을 이어 쓴다. next_offset=null이면 끝이다. 문서나 읽기 조건을 바꿨으면 offset: 0부터 다시 읽는다. from·to는 문서 블록, row_from·row_to는 표 행, list_fields의 from·to는 필드 번호다.
- 양식 표를 채우기 전 read_document에 table과 include_format: true를 주면 빈 칸의 크기·정렬도 읽는다. set_table_cells의 format으로 칸별 글자 크기·굵게·정렬·줄 간격·칸 안 여백(padding_mm)·테두리(border: 변마다 선 굵기 width_mm·종류·색)·배경색(background)을 지정할 수 있고, text를 빼면 글은 그대로 서식만 고친다. 표 전체에 같은 서식(예: 굵게 끄기, 여백 넉넉하게, 가운데 정렬, 바깥 선 굵게 border.outer)은 format_table 한 번으로 준다. include_format으로 읽으면 칸마다 테두리·배경도 보인다. 원래 서식은 지정하지 않은 한 유지한다.
- 도장·직인은 insert_image에 near_text("(인)" 등)와 wrap: "front"를 주면 서명란 표 칸 안 그 글 위에 겹쳐 놓는다. 그림 파일도 AI가 볼 문서 폴더 안에 있어야 한다 (파일 없이 image_base64로 바이트를 줄 수도 있다). 그림이 겹쳐 있으면 list_pictures로 번호·겹침 순서를 보고 set_picture의 order(front·back·forward·backward)로 앞뒤를 바꾸고 x_mm·y_mm로 옮긴다.
- 표·통계를 그래프로 보이려면 insert_chart에 항목(labels)과 값(series)을 준다. 값을 고칠 수 있는 차트 개체가 아니라 그림으로 들어간다.
- 긴 답변을 넣거나 블록을 지운 뒤에는 document_info로 화면 쪽 수·빈 쪽·큰 빈 여백·본문 넘침을 확인한다. 화면 배치는 한글·Word의 최종 조판과 다를 수 있다. 큰 빈 여백이 보인다고 원본의 쪽 나누기를 임의로 지우지 말고, 사용자가 요청한 범위에서 정리한다.
- DOCX에서 # 제목·목록은 Word 제목 스타일과 목록 번호로 들어간다.
- 새 문서는 create_document에 마크다운을 주면 만들어 앱에서 연다. format: "docx"면 Word 문서로 만든다 (기본 HWPX).
- 옛 한글 문서(.hwp)는 읽기만 한다: 같은 도구로 읽고 고칠 수 있지만, 앱이 HWPX로 바꿔 열고 저장은 늘 새 .hwpx 파일로 한다 (원본 .hwp는 덮어쓰지 않는다). save_document에 save_as가 없으면 원본 옆 '같은 이름.hwpx'에 저장한다.
- Word 97-2003(.doc)은 다룰 수 없다. Word에서 DOCX로 저장해 달라고 안내한다.`;

const pathProperty = (description) => ({ type: "string", description });
const PATH = pathProperty('문서(.hwpx·.docx, 읽기만 하는 .hwp)의 절대 경로, 또는 첫 번째 AI가 볼 문서 폴더 기준 상대 경로. 파일 이름이 같으면 절대 경로나 "tab:번호"로 구별. "tab:번호"는 앱의 저장 여부와 관계없이 그 열린 탭을 직접 지정');
const BLOCK = (description) => ({ type: "integer", minimum: 1, description });
const PLAIN = { type: "boolean", description: "true면 마크다운으로 읽지 않고 한 줄을 한 문단으로, 번호(1. 가. 1))와 띄어 쓴 칸을 글자 그대로 넣는다 (공문·기안문). 빈 줄은 빈 문단이다. | 표 |와 **굵게**, 쪽 나누기만 알아듣는다. 기본 false" };
const editHint = { destructiveHint: false, idempotentHint: false };
// 칸 서식 (set_table_cells의 format, format_table의 format)
const CELL_FORMAT = {
  size: { type: "number", minimum: 1, maximum: 200, description: "글자 크기 pt" },
  bold: { type: "boolean", description: "굵게 켜기(true)·끄기(false)" },
  font: { type: "string", description: "글꼴 이름 (예: 함초롬돋움)" },
  align: { type: "string", enum: ["left", "center", "right", "justify", "distribute"] },
  vertical_align: { type: "string", enum: ["top", "center", "bottom"] },
  line_spacing: { type: "number", exclusiveMinimum: 0, maximum: 1000, description: "줄 간격 %" },
  padding_mm: {
    type: "object", minProperties: 1, additionalProperties: false,
    properties: Object.fromEntries(["top", "bottom", "left", "right"].map((side) => [side, { type: "number", minimum: 0, maximum: 30 }])),
    description: "칸 안 여백 mm (준 쪽만 바꾼다). 한글 기본은 위아래 0.5, 좌우 1.8. 넉넉하게는 위아래 1.5~2, 좌우 2.5~3",
  },
  background: { type: "string", description: '칸 배경색 "#FFFF99" 꼴, 지우려면 "none"' },
};
// 칸 테두리 선 하나: "none" 또는 { type, width_mm, color } (준 것만 바꾼다)
const LINE = {
  type: ["string", "object"], minProperties: 1, additionalProperties: false,
  description: '"none"(선 없음) 또는 { type, width_mm, color }',
  properties: {
    type: { type: "string", enum: ["solid", "dash", "dot", "dash_dot", "dash_dot_dot", "long_dash", "double", "none"] },
    width_mm: { type: "number", exclusiveMinimum: 0, maximum: 5, description: "선 굵기 mm. 한글 굵기 0.1·0.12·0.15·0.2·0.25·0.3·0.4·0.5·0.6·0.7·1.0·1.5·2.0·3.0·4.0·5.0 중 가까운 것으로 맞춘다 (가는 선 0.12, 굵은 선 0.4~0.5)" },
    color: { type: "string", description: '"#000000" 꼴' },
  },
};
const sideProps = (names) => Object.fromEntries(names.map((name) => [name, LINE]));
const CELL_BORDER = {
  type: "object", minProperties: 1, additionalProperties: false, properties: sideProps(["all", "top", "bottom", "left", "right"]),
  description: "칸 테두리 (준 변만 바꾼다, all은 네 변). 맞닿은 옆 칸의 선도 같게 바꾼다. 예: { bottom: { width_mm: 0.4 } }, { all: \"none\" }",
};
const TABLE_BORDER = {
  type: "object", minProperties: 1, additionalProperties: false, properties: sideProps(["all", "outer", "inner", "top", "bottom", "left", "right"]),
  description: "표 테두리: all 모든 선, outer 표 바깥 네 변, inner 칸 사이 선, top·bottom·left·right 표의 그 바깥 변 (좁은 것이 이긴다). 예: { outer: { width_mm: 0.4 }, inner: { width_mm: 0.12 } }",
};

const TOOLS = [
  {
    name: "use_skill",
    title: "스킬 쓰기",
    description: "문서 종류마다 쓰는 법(차례, 표기, 말투, 점검)을 적은 스킬을 읽는다. 공문·기안문, 보고서, 보도자료, 계획서, 회의록, 안내문을 쓰거나 양식을 채우기 전에 먼저 부른다. 사용자가 스킬 이름을 부르면 반드시 그 스킬을 읽는다. name이 없으면 쓸 수 있는 스킬 목록을 보여 준다.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "스킬 이름 (예: gongmun-draft) 또는 제목 (예: 공문·기안문). 없으면 목록" },
        file: { type: "string", description: "스킬에 함께 든 글 파일을 읽을 때 그 상대 경로 (선택, 스킬 글이 알려 준 것만)" },
        page: { type: "integer", minimum: 1, description: "긴 글을 이어 읽을 쪽 (선택, 기본 1)" },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_documents",
    title: "문서 목록",
    description: "AI가 볼 수 있는 문서 폴더의 HWPX·DOCX·HWP 파일 목록과 지금 wedocs에 열린 문서.",
    inputSchema: { type: "object", properties: { folder: pathProperty("이 폴더만 본다 (선택). 문서 폴더 안이어야 한다.") } },
    annotations: { readOnlyHint: true },
  },
  {
    name: "request_folder_access",
    title: "폴더 보기 허락 받기",
    description:
      "AI가 볼 수 있는 폴더 밖의 문서를 다뤄야 할 때, 그 폴더를 'AI가 볼 문서 폴더'에 더해 달라고 사용자에게 묻는다. wedocs 창에 [허락]·[거절] 대화상자가 뜨고, 사용자가 허락해야만 더한다 (파일 경로를 주면 그 파일이 든 폴더). 앱이 켜져 있어야 한다.",
    inputSchema: {
      type: "object",
      properties: {
        path: pathProperty("볼 폴더 또는 그 안의 파일 절대 경로"),
        reason: { type: "string", description: "사용자에게 보일 까닭 (선택, 예: '보고서.hwpx 표를 채우려고')" },
      },
      required: ["path"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  {
    name: "get_open_documents",
    title: "열린 문서",
    description: "지금 wedocs 탭에 열린 문서들: 경로와 tab:번호, 지금 보는 탭, 저장하지 않은 고친 내용이 있는지. tab:번호는 탭 차례가 아니라 앱이 붙인 번호이니 보이는 그대로 path에 쓴다.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "open_document",
    title: "문서 열기",
    description: "HWPX·DOCX 문서를 wedocs 탭으로 연다 (앱이 꺼져 있으면 켠다). 옛 HWP는 HWPX로 바꿔 연다. 사용자에게 문서를 보여 줄 때 쓴다.",
    inputSchema: { type: "object", properties: { path: PATH }, required: ["path"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "read_document",
    title: "문서 읽기",
    description:
      "문서를 블록 번호와 함께 읽는다: [번호] (스타일, 글자 모양, 정렬) 글. 표는 '표 N (행×열)' 아래에 (행,열) 칸 글이 나온다 (요약의 긴 칸 글은 잘림). 모양이 같은 빈 문단이 이어지면 [5~9]처럼 묶는다. 앱에 열린 문서는 저장하지 않은 내용까지 읽는다. 기본 읽기는 블록 경계에서 잘라 이어 읽을 from을 알려 준다. 긴 본문 한 블록도 next_offset을 offset으로 이어 끝까지 읽는다. offset 또는 max_chars를 주면 같은 from·to 범위의 전체 표시 문자열을 UTF-16 위치로 읽는다. from·to를 생략했으면 이어 읽을 때도 생략한다. table을 주면 칸 안 문단·안쪽 표까지 읽고, 긴 표·단일 칸도 next_offset을 offset으로 이어 끝까지 읽는다. next_offset=null이면 끝이다. 문서나 읽기 조건을 바꿨으면 offset: 0부터 다시 읽는다. row_from·row_to는 table에서만 쓰는 물리 행이며 블록 from·to와 다르다. 합친 칸은 선택 행과 겹치면 시작 좌표로 한 번 표시하고, 안쪽 표 번호는 전체 표 기준으로 유지한다. max_chars는 본문 예산이고 재요청 안내는 별도다.",
    inputSchema: {
      type: "object",
      properties: {
        path: PATH,
        from: BLOCK("이 블록부터 (선택)"),
        to: BLOCK("이 블록까지 (선택)"),
        table: { type: ["integer", "string"], description: "이 표만 칸 글 전체로 읽는다 (선택, read_document의 '표 N', 안쪽 표는 '1-1')" },
        include_format: { type: "boolean", description: "table을 읽을 때 칸마다 글자 크기·문단 정렬·세로 정렬·테두리·배경도 읽는다 (기본 false)" },
        row_from: { type: "integer", minimum: 1, description: "table에서 이 물리 행부터 (1부터, 블록·필드 번호와 다름). 선택 행과 겹치는 합친 칸도 시작 좌표로 읽는다" },
        row_to: { type: "integer", minimum: 1, description: "table에서 이 물리 행까지 (포함). 안쪽 표를 직접 지정하면 그 안쪽 표의 행 번호" },
        offset: { type: "integer", minimum: 0, description: "본문 또는 table 표시 문자열의 UTF-16 이어 읽기 위치 (기본 0). 같은 from·to 범위(생략도 유지), 또는 같은 table·row_from·row_to·include_format에서 이전 응답 next_offset을 그대로 사용. 글자 중간은 거절하며 next_offset=null이면 끝. 문서나 읽기 조건을 바꿨으면 0부터 다시 읽기" },
        max_chars: { type: "integer", minimum: 256, maximum: 18000, description: "본문 또는 표 응답의 본문 길이 예산 (기본 18000, UTF-16 기준). 본문은 같은 from·to 범위를 이어 읽고 빈 문단 묶기를 유지. 다음 위치·전체 길이 안내는 별도이며 전체 응답은 24000자 미만" },
      },
      required: ["path"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "document_info",
    title: "문서 정보",
    description: "블록·표·그림·누름틀 수, 용지와 여백, 문단 스타일. 앱에 열린 문서는 화면 쪽 수·빈 쪽·큰 빈 여백·본문 넘침도 확인한다. 긴 답변 입력·블록 삭제 후 결과 점검에 쓴다.",
    inputSchema: { type: "object", properties: { path: PATH }, required: ["path"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "check_document",
    title: "문서 점검",
    description: "규칙으로 셀 수 있는 실수를 찾는다: 날짜와 요일이 맞는지, 금액의 숫자와 한글, 표의 곱셈과 합계, 번호 순서, 채우지 않은 자리. official은 공문의 날짜·시각 표기, 붙임, 끝 표시도, report는 날짜 표기와 표 제목, 표 안의 표도 본다. 고치지는 않는다. [틀림]은 어느 쪽이 맞는지 앞뒤를 보고 고치고, [확인]은 문맥에 맞을 때만 고친다. 맞춤법과 사실은 보지 않는다.",
    inputSchema: {
      type: "object",
      properties: { path: PATH, style: { type: "string", enum: ["general", "official", "report"], description: "general 어느 문서나 (기본), official 공문·기안문, report 행정 보고서" } },
      required: ["path"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "find_text",
    title: "글 찾기",
    description: "문서 하나(path) 또는 문서 폴더 전체에서 글을 찾는다 (대소문자 구분 없음, 표 칸 안도). 블록 번호와 앞뒤 글을 돌려준다.",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "찾을 글" }, path: PATH }, required: ["query"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "list_fields",
    title: "누름틀 목록",
    description: "문서의 필드(HWPX 누름틀·메모·자동 필드, DOCX 콘텐츠 컨트롤) 목록: 번호, 블록, 이름, 안내문, 지금 글. 읽기 전용·잠긴 필드도 번호와 유형을 표시하지만 fill_fields로 입력할 수 없다. 이름이 겹치면 #번호를 쓴다. 길면 항목 경계에서 자르고 이어 읽을 from을 알려 준다. from·to는 필드 번호이며 일부를 읽어도 #번호는 그대로다.",
    inputSchema: { type: "object", properties: { path: PATH, from: BLOCK("이 필드 번호부터 (선택, 블록 번호 아님)"), to: BLOCK("이 필드 번호까지 (선택)") }, required: ["path"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "replace_text",
    title: "글 바꾸기",
    description: "find를 replace로 바꾼다. 바꾼 글은 원래 글의 글자 모양을 따른다. 여러 곳에 있으면 all: true 또는 block으로 좁힌다. 표 칸 안도 바꾼다.",
    inputSchema: {
      type: "object",
      properties: {
        path: PATH,
        find: { type: "string", description: "바꿀 글 (read_document로 읽은 그대로, 띄어쓰기 포함)" },
        replace: { type: "string", description: "새 글 (지우려면 빈 글). \\n은 줄 바꿈" },
        all: { type: "boolean", description: "찾은 곳을 모두 바꾼다 (기본 false: 한 곳만 있어야 한다)" },
        block: BLOCK("이 블록에서만 (선택)"),
        match_case: { type: "boolean", description: "영문 대소문자를 구분한다" },
      },
      required: ["path", "find", "replace"],
    },
    annotations: editHint,
  },
  {
    name: "set_paragraph_text",
    title: "문단 글 바꾸기",
    description: "문단 하나의 글을 통째로 바꾼다. 문단의 첫 글자 모양을 쓰고, **굵게** *기울임*을 쓸 수 있다.",
    inputSchema: { type: "object", properties: { path: PATH, block: BLOCK("문단 블록 번호"), text: { type: "string", description: "새 글" } }, required: ["path", "block", "text"] },
    annotations: editHint,
  },
  {
    name: "insert_content",
    title: "내용 넣기",
    description:
      "마크다운 내용을 블록 뒤(after)나 앞(before)에 문단으로 넣는다. after: 0이면 맨 앞, 둘 다 없으면 맨 끝. 제목(#), 목록(-, 1.), 인용(>), 표(| |), 쪽 나누기(<!-- pagebreak -->)를 쓸 수 있다. like에 블록 번호를 주면 그 문단 모양을 본문 모양으로 쓴다.",
    inputSchema: {
      type: "object",
      properties: {
        path: PATH,
        markdown: { type: "string", description: "넣을 내용 (마크다운)" },
        after: { type: "integer", minimum: 0, description: "이 블록 뒤에 (0이면 맨 앞)" },
        before: BLOCK("이 블록 앞에"),
        like: BLOCK("본뜰 문단 블록 (선택)"),
        plain: PLAIN,
      },
      required: ["path", "markdown"],
    },
    annotations: editHint,
  },
  {
    name: "delete_blocks",
    title: "블록 지우기",
    description: "블록(문단·표) from~to를 지운다.",
    inputSchema: { type: "object", properties: { path: PATH, from: BLOCK("처음 블록"), to: BLOCK("마지막 블록 (선택, 기본 from)") }, required: ["path", "from"] },
    annotations: { destructiveHint: true },
  },
  {
    name: "set_table_cells",
    title: "표 칸 채우기",
    description: "표 칸 여러 개의 글과 서식(글자 크기·굵게·정렬·줄 간격·칸 안 여백·테두리 선 굵기/종류/색·배경색)을 바꾼다. 기본은 원래 글자·문단 모양 유지. 줄(\\n)마다 칸 안 문단 하나. format으로 칸별 서식을 지정하고 text를 빼면 글은 유지한다. 합친 칸은 그 칸이 덮는 아무 (행,열)로 가리킨다.",
    inputSchema: {
      type: "object",
      properties: {
        path: PATH,
        table: { type: ["integer", "string"], description: "표 번호 (read_document의 '표 N'). 표 칸 안의 안쪽 표는 '1-1'처럼 (read_document의 [안쪽 표 1-1])" },
        cells: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              row: { type: "integer", minimum: 1 }, col: { type: "integer", minimum: 1 },
              text: { type: "string", description: "바꿀 글 (format만 바꿀 때는 생략)" },
              format: {
                type: "object", minProperties: 1, additionalProperties: false,
                properties: { ...CELL_FORMAT, border: CELL_BORDER },
              },
            },
            required: ["row", "col"],
          },
          description: "[{ row, col, text?, format? }] (1부터, text 또는 format 필요)",
        },
      },
      required: ["path", "table", "cells"],
    },
    annotations: editHint,
  },
  {
    name: "format_table",
    title: "표 서식 바꾸기",
    description: "표의 모든 칸에 같은 서식을 준다 (글은 그대로): 칸 안 여백, 굵게 켜기·끄기, 글자 크기, 가로·세로 정렬, 줄 간격, 배경색, 테두리(바깥 선·안쪽 선을 따로). 칸마다 다르게 주려면 set_table_cells의 format을 쓴다.",
    inputSchema: {
      type: "object",
      properties: {
        path: PATH,
        table: { type: ["integer", "string"], description: "표 번호 (read_document의 '표 N', 안쪽 표는 '1-1')" },
        format: { type: "object", minProperties: 1, additionalProperties: false, properties: { ...CELL_FORMAT, border: TABLE_BORDER } },
      },
      required: ["path", "table", "format"],
    },
    annotations: editHint,
  },
  {
    name: "insert_table_rows",
    title: "표 행 넣기",
    description: "표에 행을 넣는다. after_row 행(0이면 맨 위, 없으면 맨 아래) 뒤에, 그 행의 모양을 본떠 만든다. rows로 새 행의 칸 글을 함께 줄 수 있다. 합친 칸에는 첫 열에 글을 주고 나머지는 빈 글로 준다. 한 번에 최대 1,000행·10,000칸이며 모든 글을 담을 수 없으면 바꾸지 않고 거절한다.",
    inputSchema: {
      type: "object",
      properties: {
        path: PATH,
        table: { type: ["integer", "string"], description: "표 번호 (read_document의 '표 N'). 표 칸 안의 안쪽 표는 '1-1'처럼 (read_document의 [안쪽 표 1-1])" },
        after_row: { type: "integer", minimum: 0, description: "이 행 뒤에 (1부터, 0이면 맨 위)" },
        rows: { type: "array", maxItems: 1000, items: { type: "array", items: { type: "string" } }, description: '새 행들의 칸 글 [["a","b"], …] (선택)' },
        count: { type: "integer", minimum: 1, maximum: 1000, description: "rows 없이 빈 행을 넣을 때 행 수" },
      },
      required: ["path", "table"],
    },
    annotations: editHint,
  },
  {
    name: "delete_table_rows",
    title: "표 행 지우기",
    description: "표의 행 from~to를 지운다 (1부터).",
    inputSchema: {
      type: "object",
      properties: { path: PATH, table: { type: ["integer", "string"], description: "표 번호 (read_document의 '표 N'). 표 칸 안의 안쪽 표는 '1-1'처럼 (read_document의 [안쪽 표 1-1])" }, from: { type: "integer", minimum: 1 }, to: { type: "integer", minimum: 1 } },
      required: ["path", "table", "from"],
    },
    annotations: { destructiveHint: true },
  },
  {
    name: "insert_table",
    title: "새 표 넣기",
    description: "블록 뒤에 새 표를 넣는다 (가는 실선, 첫 행은 옅은 회색 머리 행). 칸 글에 **굵게**를 쓸 수 있다.",
    inputSchema: {
      type: "object",
      properties: {
        path: PATH,
        after: BLOCK("이 블록 뒤에 (없으면 맨 끝)"),
        rows: { type: "array", minItems: 1, items: { type: "array", items: { type: "string" } }, description: '[["구분","내용"], ["…","…"]]' },
        header: { type: "boolean", description: "첫 행을 머리 행으로 (기본 true)" },
        widths: { type: "array", minItems: 1, items: { type: "number", exclusiveMinimum: 0 }, description: "열 너비 비율 (선택, 열마다 하나. 예: [1, 4]). 없으면 글 길이에 맞춘다" },
      },
      required: ["path", "rows"],
    },
    annotations: editHint,
  },
  {
    name: "insert_design",
    title: "디자인 조각 넣기",
    description:
      "보고서·계획서에 꾸민 조각 하나를 넣는다: cover 표지(title, subtitle 위 작은 글, note 날짜·기관. 뒤에서 쪽을 나눈다), title 문서 제목(title, subtitle, note), heading 띠 제목(number, title), summary 요약 상자(title, lines), numbers 핵심 숫자(items 2~4개: title 숫자, text 이름), steps 단계(items 2~5개: title 이름, text 할 일), schedule 일정표(columns 기간, rows 할 일과 from·to 칸 번호). 흑백 인쇄에 맞는 회색과 선만 쓴다. 글은 보통 표라서 set_table_cells로 고친다. 쓰는 법은 design-report 스킬에 있다. 공문에는 쓰지 않는다.",
    inputSchema: {
      type: "object",
      properties: {
        path: PATH,
        kind: { type: "string", enum: ["cover", "title", "heading", "summary", "numbers", "steps", "schedule"] },
        after: { type: "integer", minimum: 0, description: "이 블록 뒤에 (0이면 맨 앞, 없으면 맨 끝)" },
        title: { type: "string", description: "제목 (schedule에서는 왼쪽 위 칸 글)" },
        subtitle: { type: "string", description: "cover·title의 작은 제목" },
        note: { type: "string", description: "cover·title의 날짜·기관 (줄바꿈 가능)" },
        number: { type: "string", description: "heading의 번호 (예: Ⅰ, 1)" },
        lines: { type: "array", minItems: 1, maxItems: 6, items: { type: "string" }, description: "summary의 글 (한 줄에 한 문장)" },
        items: { type: "array", minItems: 2, maxItems: 5, description: "numbers·steps의 칸", items: { type: "object", properties: { title: { type: "string" }, text: { type: "string" } }, required: ["title"] } },
        columns: { type: "array", minItems: 2, maxItems: 12, items: { type: "string" }, description: "schedule의 기간 이름" },
        rows: { type: "array", minItems: 1, maxItems: 20, description: "schedule의 할 일. from·to는 columns 번호 (1부터, to 생략 가능)", items: { type: "object", properties: { title: { type: "string" }, from: { type: "integer", minimum: 1 }, to: { type: "integer", minimum: 1 } }, required: ["title", "from"] } },
      },
      required: ["path", "kind"],
    },
    annotations: editHint,
  },
  {
    name: "insert_image",
    title: "그림 넣기",
    description:
      "그림 파일(PNG·JPEG·GIF·BMP, 문서 폴더 안)을 넣는다. 기본은 블록(after) 뒤 새 문단에 글자처럼. table·row·col을 주면 그 표 칸 안에, near_text를 주면 그 글이 든 문단(표 칸 안도 찾는다)에 넣는다. wrap: front(글 앞으로)·behind(글 뒤로)는 새 문단을 만들지 않고 띄워 놓아 쪽이 늘지 않는다. 도장·직인은 near_text: \"(인)\"·\"(직인)\", wrap: \"front\", width_mm: 15~20으로 주면 그 글 가운데에 겹쳐 놓는다 (자리는 글자 폭으로 어림하니 결과의 자리 안내를 사용자에게 전한다).",
    inputSchema: {
      type: "object",
      properties: {
        path: PATH,
        image_path: pathProperty("그림 파일 경로 (AI가 볼 문서 폴더 안. 문서가 앱에 열려 있어도 그림 폴더는 따로 허락이 필요하다). image_base64와 둘 중 하나"),
        image_base64: { type: "string", description: "그림 파일 대신 그림 바이트를 base64 글로 (PNG·JPEG·GIF·BMP, 10MB까지. 'data:image/png;base64,' 머리는 있어도 된다). 폴더 허락이 필요 없다. image_path와 둘 중 하나" },
        after: BLOCK("이 블록 뒤에 (없으면 맨 끝). near_text와 함께 주면 이 블록 안에서만 찾는다"),
        table: { type: ["integer", "string"], description: "이 표 칸 안에 (read_document의 '표 N', 안쪽 표는 '1-1'). row·col과 함께" },
        row: { type: "integer", minimum: 1, description: "table의 행 (1부터)" },
        col: { type: "integer", minimum: 1, description: "table의 열 (1부터)" },
        near_text: { type: "string", description: "이 글이 든 문단에 넣는다 (문서에 한 곳만 있어야 한다). 글자처럼이면 그 글 바로 뒤, 띄우면 그 글 가운데에 맞춘다" },
        wrap: { type: "string", enum: ["inline", "front", "behind"], description: "inline 글자처럼(기본), front 글 앞으로, behind 글 뒤로" },
        width_mm: { type: "number", description: "그림 너비 mm (선택, 높이는 비율대로. 없거나 0이면 원래 크기)" },
        x_mm: { type: "number", description: "띄운 그림의 가로 자리 mm (그림을 단 문단 왼쪽 끝에서, 음수 가능)" },
        y_mm: { type: "number", description: "띄운 그림의 세로 자리 mm (그림을 단 문단 위 끝에서, 음수 가능)" },
        align: { type: "string", enum: ["left", "center", "right"], description: "글자처럼 넣은 그림 문단의 정렬 (기본 가운데)" },
      },
      required: ["path"],
    },
    annotations: editHint,
  },
  {
    name: "list_pictures",
    title: "그림 목록 보기",
    description: "문서에 들어 있는 그림(사진·차트 그림 포함)을 문서 차례대로 번호와 함께 보여 준다: 어느 블록·표 칸에 있는지, 배치(글자처럼·글 앞으로·글 뒤로), 폭·높이, 띄운 그림의 자리와 겹침 순서(위에서 몇 번째). set_picture·delete_picture의 picture 번호가 이 번호다. 그림을 넣거나 지우면 번호가 바뀐다.",
    inputSchema: { type: "object", properties: { path: PATH }, required: ["path"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "set_picture",
    title: "그림 고치기",
    description: "이미 넣은 그림의 크기·배치·자리를 고친다 (사용자가 화면에서 그림을 눌러 고치는 것과 같다). 바꾸라고 한 것만 바꾼다. width_mm·height_mm: 크기(하나만 주면 비율대로). wrap: inline 글자처럼·front 글 앞으로·behind 글 뒤로. x_mm·y_mm: 띄운 그림의 자리(문단 왼쪽 위 기준 mm). order: 겹친 그림·도형의 차례(front 맨 앞으로·back 맨 뒤로·forward 앞으로 한 칸·backward 뒤로 한 칸. 띄운 그림에만 — 글자처럼 놓인 그림은 wrap을 함께 front·behind로 준다). 그림 번호는 list_pictures에서 본다.",
    inputSchema: {
      type: "object",
      properties: {
        path: PATH,
        picture: { type: "integer", minimum: 1, description: "list_pictures의 그림 번호" },
        width_mm: { type: "number", description: "그림 폭 mm" },
        height_mm: { type: "number", description: "그림 높이 mm" },
        wrap: { type: "string", enum: ["inline", "front", "behind"], description: "배치" },
        x_mm: { type: "number", description: "띄운 그림의 가로 자리 mm" },
        y_mm: { type: "number", description: "띄운 그림의 세로 자리 mm" },
        order: { type: "string", enum: ["front", "back", "forward", "backward"], description: "겹침 차례: front 맨 앞으로, back 맨 뒤로, forward 앞으로 한 칸, backward 뒤로 한 칸 (띄운 그림에만)" },
      },
      required: ["path", "picture"],
    },
    annotations: editHint,
  },
  {
    name: "delete_picture",
    title: "그림 지우기",
    description: "그림 하나를 지운다 (그림만 있던 본문 문단은 함께 지운다). 그림 번호는 list_pictures에서 본다. 지우면 뒤 그림 번호가 앞당겨지니 다시 확인한다. 차트를 다시 그릴 때는 새 차트를 넣고 옛 그림을 지운다.",
    inputSchema: { type: "object", properties: { path: PATH, picture: { type: "integer", minimum: 1, description: "list_pictures의 그림 번호" } }, required: ["path", "picture"] },
    annotations: { destructiveHint: true, idempotentHint: false },
  },
  {
    name: "insert_chart",
    title: "차트 넣기",
    description:
      "항목·값으로 차트(그래프)를 그려 그림으로 넣는다: 세로 막대(bar)·가로 막대(barh)·꺾은선(line)·원형(pie). wedocs 앱 화면이 PNG 그림으로 그려 넣으니 앱이 켜져 있어야 한다 (꺼져 있으면 켠다). 한글·Word에서 값을 고칠 수 있는 차트 개체가 아니라 그림이다 — 값을 바꾸려면 다시 넣고 옛 그림은 지운다. 자리를 주는 인자(after·table·row·col·near_text·wrap·width_mm·x_mm·y_mm·align)는 insert_image와 같다. width_mm 기본은 150.",
    inputSchema: {
      type: "object",
      properties: {
        path: PATH,
        type: { type: "string", enum: ["bar", "barh", "line", "pie"], description: "차트 종류 (기본 bar). pie는 첫 series만 쓰고 값은 0 이상" },
        title: { type: "string", description: "차트 제목 (선택)" },
        labels: { type: "array", minItems: 1, items: { type: "string" }, description: "항목 이름 (가로축·조각 이름)" },
        series: {
          type: "array", minItems: 1,
          description: "값 묶음. 값의 수는 labels와 같아야 한다. 묶음이 둘 이상이면 범례가 붙는다",
          items: { type: "object", properties: { name: { type: "string", description: "묶음 이름 (범례)" }, values: { type: "array", items: { type: "number" } } }, required: ["values"] },
        },
        after: BLOCK("이 블록 뒤에 (없으면 맨 끝). near_text와 함께 주면 이 블록 안에서만 찾는다"),
        table: { type: ["integer", "string"], description: "이 표 칸 안에 (read_document의 '표 N'). row·col과 함께" },
        row: { type: "integer", minimum: 1, description: "table의 행 (1부터)" },
        col: { type: "integer", minimum: 1, description: "table의 열 (1부터)" },
        near_text: { type: "string", description: "이 글이 든 문단에 넣는다 (문서에 한 곳만 있어야 한다)" },
        wrap: { type: "string", enum: ["inline", "front", "behind"], description: "inline 글자처럼(기본), front 글 앞으로, behind 글 뒤로" },
        width_mm: { type: "number", description: "그림 너비 mm (기본 150, 높이는 비율대로)" },
        x_mm: { type: "number", description: "띄운 그림의 가로 자리 mm" },
        y_mm: { type: "number", description: "띄운 그림의 세로 자리 mm" },
        align: { type: "string", enum: ["left", "center", "right"], description: "글자처럼 넣은 그림 문단의 정렬 (기본 가운데)" },
      },
      required: ["path", "labels", "series"],
    },
    annotations: editHint,
  },
  {
    name: "fill_fields",
    title: "누름틀 채우기",
    description: '입력 가능한 누름틀에 글을 넣는다. values의 열쇠는 이름, 안내문(또는 그 일부), 또는 list_fields의 "#번호". 이름이 겹치면 #번호로 가리킨다. 읽기 전용·잠긴 필드는 입력할 수 없고, 모든 대상을 검증한 뒤 한 번에 적용한다.',
    inputSchema: {
      type: "object",
      properties: { path: PATH, values: { type: "object", additionalProperties: { type: "string" }, description: '{ "안내문 또는 #번호": "넣을 글" }' } },
      required: ["path", "values"],
    },
    annotations: editHint,
  },
  {
    name: "format_text",
    title: "글자 모양",
    description: "찾은 글의 글자 모양을 바꾼다: 굵게, 기울임, 밑줄, 취소선, 색, 크기(pt), 글꼴.",
    inputSchema: {
      type: "object",
      properties: {
        path: PATH,
        find: { type: "string", description: "모양을 바꿀 글" },
        all: { type: "boolean", description: "찾은 곳 모두" },
        block: BLOCK("이 블록에서만"),
        bold: { type: "boolean" },
        italic: { type: "boolean" },
        underline: { type: "boolean" },
        strike: { type: "boolean" },
        color: { type: "string", pattern: "^#[0-9A-Fa-f]{6}$", description: '"#C00000" 같은 색' },
        size: { type: "number", minimum: 1, maximum: 200, description: "글자 크기 pt" },
        font: { type: "string", description: '글꼴 이름 (예: "함초롬돋움", "맑은 고딕". wedocs에 든 무료 글꼴: "나눔명조", "리디바탕", "나눔스퀘어 네오", "페이퍼로지", "나눔손글씨 펜", "D2Coding" — Word 화면·인쇄에서는 PC에 없어도 그려지고, 한글(HWPX) 화면은 나눔명조·D2Coding만 그린다)' },
      },
      required: ["path", "find"],
    },
    annotations: editHint,
  },
  {
    name: "format_paragraphs",
    title: "문단 모양",
    description: "블록 from~to 문단의 모양을 바꾼다: 정렬, 줄 간격(%), 왼쪽 여백·첫 줄 들여쓰기(pt, 음수는 내어쓰기), 문단 위·아래 간격(pt).",
    inputSchema: {
      type: "object",
      properties: {
        path: PATH,
        from: BLOCK("처음 블록"),
        to: BLOCK("마지막 블록 (선택)"),
        align: { type: "string", enum: ["left", "center", "right", "justify", "distribute"] },
        line_spacing: { type: "number", minimum: 1, maximum: 1000, description: "줄 간격 % (예: 160)" },
        left: { type: "number", minimum: -1000, maximum: 1000, description: "왼쪽 여백 pt" },
        indent: { type: "number", minimum: -1000, maximum: 1000, description: "첫 줄 들여쓰기 pt (음수: 내어쓰기)" },
        space_before: { type: "number", minimum: 0, maximum: 1000, description: "문단 위 간격 pt" },
        space_after: { type: "number", minimum: 0, maximum: 1000, description: "문단 아래 간격 pt" },
        page_break: { type: "boolean", description: "이 문단 앞 쪽 나누기 켜기·끄기. 제목을 지웠다 다시 만들지 않고 기존 글·서식을 유지한다." },
      },
      required: ["path", "from"],
    },
    annotations: editHint,
  },
  {
    name: "create_document",
    title: "새 문서 만들기",
    description: "마크다운 내용으로 새 문서(HWPX 또는 Word DOCX)를 만들어 저장하고 wedocs에서 연다. path가 없으면 문서 폴더에 '제목.hwpx'(format이 docx면 '제목.docx')로. 이미 있는 파일은 덮어쓰지 않는다.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "문서 제목 (파일 이름에도 쓴다)" },
        markdown: { type: "string", description: "내용 (마크다운)" },
        format: { type: "string", enum: ["hwpx", "docx"], description: "문서 형식 (선택, 기본 hwpx. path의 확장자가 있으면 그것을 따른다)" },
        path: pathProperty("저장할 경로 (선택, .hwpx 또는 .docx)"),
        folder: pathProperty("저장할 폴더 (선택, 문서 폴더 안)"),
        plain: PLAIN,
      },
      required: ["title", "markdown"],
    },
    annotations: { destructiveHint: false },
  },
  {
    name: "save_document",
    title: "저장",
    description: "앱에 열린 문서를 저장한다 (사용자가 저장을 부탁했을 때만). save_as를 주면 그 경로에 새 파일로 저장한다 (이미 있는 파일에는 쓰지 않는다).",
    inputSchema: { type: "object", properties: { path: PATH, save_as: pathProperty("다른 이름으로 저장할 경로 (선택)") }, required: ["path"] },
    annotations: { destructiveHint: true },
  },
  {
    name: "undo_last_edit",
    title: "되돌리기",
    description: "앱에 열린 문서에서 마지막 편집을 되돌린다 (Ctrl+Z와 같다).",
    inputSchema: { type: "object", properties: { path: PATH, steps: { type: "integer", minimum: 1, maximum: 50, description: "되돌릴 횟수 (기본 1)" } }, required: ["path"] },
    annotations: editHint,
  },
];

// Validate against the same schemas advertised by tools/list before importing
// document engines, resolving files, requesting access or launching the app.
// 스키마에 없는 인자는 오타일 가능성이 크다. 조용히 무시하지 않고 가능한 이름을 알려 거절한다.
for (const tool of TOOLS) tool.inputSchema.additionalProperties = false;
const unknownArguments = (tool, args) => {
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  const known = Object.keys(tool.inputSchema.properties || {});
  const extra = Object.keys(args).filter((key) => !known.includes(key));
  return extra.length ? `알 수 없는 인자: ${extra.join(", ")} (가능한 이름: ${known.join(", ") || "없음"})` : null;
};
const INPUT_VALIDATORS = new Map(TOOLS.map(tool => [tool.name, compileInputSchema(tool.inputSchema)]));

/** 도구 결과 글의 상한. AI 앱이 받는 한도(Claude Code 기본 25,000토큰)를 넘으면 결과를 통째로 버리므로 줄 경계에서 자른다 */
const OUTPUT_LIMIT = 24000;
/** 잘렸을 때 도구마다 좁혀 부르는 법 (모든 도구 결과가 capOutput을 거친다: callTool) */
const NARROW_HINTS = {
  read_document: "본문은 같은 from·to 범위의 next_offset을 offset으로 이어 읽어 주세요. 표는 table의 row_from·row_to로 행을 고르고 같은 조건의 next_offset을 이어 읽어 주세요",
  list_fields: "list_fields의 from·to로 필드 번호 범위를 좁혀 주세요",
  list_documents: "folder에 하위 폴더를 주어 좁혀 주세요",
  find_text: "path로 문서 하나만 찾거나, query를 더 길게 주어 좁혀 주세요",
};
const capOutput = (text, tool = "") => {
  const value = String(text ?? "");
  if (value.length <= OUTPUT_LIMIT) return value;
  const cut = value.lastIndexOf("\n", OUTPUT_LIMIT);
  const hint = NARROW_HINTS[tool] || "범위(path·from·to·table)를 좁혀 다시 불러 주세요";
  let end = cut > OUTPUT_LIMIT / 2 ? cut : OUTPUT_LIMIT;
  const last = value.charCodeAt(end - 1), next = value.charCodeAt(end);
  if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--;
  return `${value.slice(0, end)}\n… 결과가 길어 앞부분만 보여요 (전체 ${value.length.toLocaleString("en-US")}자). ${hint}.`;
};

const parseArgs = (argv) => {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--user-data") options.userDataDir = argv[(index += 1)];
    else if (argv[index] === "--app") options.appDir = argv[(index += 1)];
    else if (argv[index] === "--no-live") options.live = false;
  }
  return options;
};

/** 앱을 켠다 (Node 모드 없이 같은 실행 파일로). 이미 켜져 있으면 켜진 앱이 받는다 (second-instance) */
const launchApp = ({ appDir }) => {
  if (!process.versions.electron) throw new Error("wedocs 실행 파일로 띄운 연결에서만 앱을 켤 수 있어요.");
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(process.execPath, appDir ? [appDir, "--from-ai"] : ["--from-ai"], { detached: true, stdio: "ignore", env });
  child.on("error", () => {});
  child.unref();
};

const createServer = ({ userDataDir, appDir, live = true, write }) => {
  const skills = createSkills({ userDataDir });
  // 스킬은 사용자가 앱에서 켜고 끈다. 안내와 목록은 물을 때마다 지금 상태로 만든다.
  // 스킬 안내를 맨 앞에 둔다: Claude Code는 긴 서버 안내의 앞부분만 본다.
  const skillSummary = () => { try { return skills.summary(); } catch { return ""; } };
  const instructions = () => {
    const names = skillSummary(), [first, ...rest] = INSTRUCTIONS.split("\n");
    return [first, ...(names ? [`- 문서를 새로 쓰거나 크게 고치거나 양식을 채우기 전에, 알맞은 스킬이 있으면 use_skill로 쓰는 법을 읽고 그대로 따른다. 지금 쓸 수 있는 스킬: ${names}. 글자 하나를 바꾸는 것처럼 작은 일에는 쓰지 않는다.`] : []), ...rest].join("\n");
  };
  const listTools = () => {
    const names = skillSummary();
    return names ? TOOLS.map((tool) => (tool.name === "use_skill" ? { ...tool, description: `${tool.description} 지금 켜진 스킬: ${names}.` } : tool)) : TOOLS;
  };
  let negotiatedVersion = PROTOCOL_VERSIONS[0];
  let legacyInitialized = false;
  // 엔진은 처음 쓸 때 읽는다 (initialize·tools/list는 바로 답한다)
  let loading = null;
  const load = () => {
    if (!loading) {
      loading = import(pathToFileURL(path.join(APP_ROOT, "desktop/mcp/docTools.mjs")).href).then((module) => ({
        module,
        api: module.createDocTools({ userDataDir, live, launch: () => launchApp({ appDir }) }),
      }));
      loading.catch(() => {
        loading = null;
      });
    }
    return loading;
  };

  /** AI 앱이 진행 표시를 부탁했으면(_meta.progressToken) 오래 걸리는 일의 진행을 알린다 (notifications/progress) */
  const progressFor = (token, signal) => {
    if (token === undefined || token === null) return () => {};
    let step = 0;
    return (message, current, total) => {
      if (signal?.aborted) return;
      step = Math.max(step + 1, Number(current) || 0);
      write({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: step, ...(total ? { total } : {}), message: String(message) } });
    };
  };

  const callTool = async ({ name, arguments: args = {}, _meta: meta } = {}, signal = null, { modern = false } = {}) => {
    const validate = INPUT_VALIDATORS.get(name);
    if (!validate) return { content: [{ type: "text", text: `알 수 없는 도구: ${name}` }], isError: true };
    const unknown = unknownArguments(TOOLS.find((tool) => tool.name === name), args);
    if (unknown !== null) return { content: [{ type: "text", text: `도구 인자를 확인해 주세요. ${unknown}` }], isError: true };
    const argumentError = validate(args);
    if (argumentError !== null) return { content: [{ type: "text", text: `도구 인자를 확인해 주세요. ${argumentError}` }], isError: true };
    if (name === "use_skill") {
      try {
        const { text, skill } = skills.use(args || {});
        // 어떤 스킬을 읽었는지 켜져 있는 앱의 AI 패널에 남긴다. 앱이 꺼져 있거나 옛 앱이면 넘어간다
        if (skill && live) load().then(({ api }) => api.noteSkill({ id: skill.id, title: skill.title })).catch(() => {});
        return { content: [{ type: "text", text: capOutput(text, name) }] };
      } catch (error) {
        if (!(error instanceof SkillError)) process.stderr.write(`[wedocs-mcp] ${name}: ${error.stack || error}\n`);
        return { content: [{ type: "text", text: error instanceof SkillError ? error.message : `스킬을 읽지 못했어요. ${error.message}` }], isError: true };
      }
    }
    let module;
    try {
      const loaded = await load();
      module = loaded.module;
      // Modern stdio는 여러 대화가 같은 프로세스를 쓴다. 사본 이어쓰기는 명시한 path로만 한다.
      const api = modern ? module.createDocTools({ userDataDir, live, launch: () => launchApp({ appDir }) }) : loaded.api;
      return { content: [{ type: "text", text: capOutput(await api.tools[name](args || {}, { progress: progressFor(meta?.progressToken, signal), signal }), name) }] };
    } catch (error) {
      // 사용자가 고칠 수 있는 문제(경로·블록 번호·이미 있는 파일)는 AI에게 그대로 알린다
      const known = module && ([module.ToolError, module.OpError, module.BridgeError].some((type) => error instanceof type) || module.isFormatError(error) || module.isFileStorageError(error));
      if (!known) process.stderr.write(`[wedocs-mcp] ${name}: ${error.stack || error}\n`);
      return { content: [{ type: "text", text: known ? error.message : `처리하지 못했어요. ${error.message}` }], isError: true };
    }
  };

  const methods = {
    initialize: ({ protocolVersion } = {}) => {
      negotiatedVersion = PROTOCOL_VERSIONS.includes(protocolVersion) ? protocolVersion : PROTOCOL_VERSIONS[0];
      legacyInitialized = true;
      return { protocolVersion: negotiatedVersion, capabilities: CAPABILITIES, serverInfo: SERVER_INFO, instructions: instructions() };
    },
    ping: () => ({}),
    "server/discover": () => ({
      supportedVersions: [...MODERN_VERSIONS], capabilities: CAPABILITIES,
      // 켜 둔 스킬은 사람마다 다르다
      _meta: { "io.modelcontextprotocol/serverInfo": SERVER_INFO }, ttlMs: 0, cacheScope: "private",
      instructions: `${instructions()}\n- 이 프로토콜은 요청 사이에 대화 상태를 보관하지 않는다. 도구가 작업 사본 경로를 돌려주면 이어지는 요청의 path에 그 경로를 명시한다. 원본 경로로 다시 고치면 별도 사본을 만든다.`,
    }),
    "subscriptions/listen": async (_params, signal, { id }) => {
      subscriptions.add(id);
      try {
        // 목록이 바뀌었다는 알림(listChanged)과 resources는 제공하지 않는다. 스킬을 켜고 끈 것은 다음에 물을 때 반영된다.
        write({ jsonrpc: "2.0", method: "notifications/subscriptions/acknowledged", params: {
          _meta: { "io.modelcontextprotocol/subscriptionId": id }, notifications: {},
        } });
        await new Promise(resolve => {
          if (signal.aborted) resolve();
          else signal.addEventListener("abort", resolve, { once: true });
        });
        return {};
      } finally { subscriptions.delete(id); }
    },
    "tools/list": (_params, _signal, { modern }) => ({ tools: listTools(), ...(modern ? { ttlMs: 0, cacheScope: "private" } : {}) }),
    // 스킬을 프롬프트로도 준다: Claude Desktop의 + 메뉴, Claude Code의 /mcp__wedocs__이름
    "prompts/list": (_params, _signal, { modern }) => ({ prompts: skills.prompts(), ...(modern ? { ttlMs: 0, cacheScope: "private" } : {}) }),
    "prompts/get": ({ name, arguments: args } = {}) => skills.prompt(name, args?.request),
    "tools/call": callTool,
    // AI 앱이 부탁을 거둔다 (MCP 취소): 기다리는 도구(허락 묻기)를 멈추고 그 부탁에는 답하지 않는다
    "notifications/cancelled": ({ requestId } = {}) => {
      inFlight.get(requestId)?.abort();
    },
  };
  /** 처리 중인 요청: id → 끊기 */
  const inFlight = new Map();
  const subscriptions = new Set();
  let pending = Promise.resolve();

  /** 메시지 하나를 처리한다. 요청이면 답을 쓰고, 알림(id 없음)은 답하지 않는다. */
  const handle = async (message, { respond = write, batchMember = false } = {}) => {
    // batch는 2025-06-18에서 제거됐다. 앞선 두 버전을 협상한 연결에서는 JSON-RPC 응답 배열을 유지한다.
    if (Array.isArray(message) && !batchMember && message.length && BATCH_VERSIONS.has(negotiatedVersion) && !message.some(hasModernMetadata)) {
      const responses = [];
      await Promise.all(message.map((item) => handle(item, { respond: (response) => responses.push(response), batchMember: true })));
      if (responses.length) respond(responses);
      return;
    }
    if (!message || typeof message !== "object" || Array.isArray(message) || message.jsonrpc !== "2.0"
      || typeof message.method !== "string" || !message.method
      || (Object.hasOwn(message, "id") && typeof message.id !== "string" && !Number.isSafeInteger(message.id))) {
      const modern = Array.isArray(message) ? message.some(hasModernMetadata) : hasModernMetadata(message);
      const knownId = message && !Array.isArray(message) && (typeof message.id === "string" || Number.isSafeInteger(message.id));
      respond({ jsonrpc: "2.0", ...(modern ? (knownId ? { id: message.id } : {}) : { id: null }), error: { code: -32600, message: "Invalid Request" } });
      return;
    }
    const { id, method, params } = message;
    const isRequest = id !== undefined;
    // MCP의 알림과 요청은 별도 메서드다. id 없는 tools/call을 조용히 실행하면 취소·결과 확인이 불가능해진다.
    if (!isRequest && !method.startsWith("notifications/")) return;
    if (isRequest && method.startsWith("notifications/")) {
      respond({ jsonrpc: "2.0", id, error: { code: -32600, message: "Notifications must not include an id" } });
      return;
    }
    if (params !== undefined && (params === null || typeof params !== "object" || Array.isArray(params))) {
      if (isRequest) respond({ jsonrpc: "2.0", id, error: { code: -32602, message: "Invalid params" } });
      return;
    }
    // NotificationMetaObject에는 RequestMetaObject의 필수 version/capabilities가 없다.
    const protocol = isRequest ? requestProtocol(message) : { modern: false };
    if (protocol.error) {
      if (isRequest) respond({ jsonrpc: "2.0", id, error: protocol.error });
      return;
    }
    if (!protocol.modern && !legacyInitialized && isRequest && !["initialize", "ping"].includes(method)) {
      respond({ jsonrpc: "2.0", id, error: { code: -32602, message: "Initialize a legacy protocol or include required per-request MCP metadata" } });
      return;
    }
    if (protocol.modern && method === "initialize") {
      if (isRequest) respond({ jsonrpc: "2.0", id, error: { code: -32601, message: "initialize is not part of this protocol version" } });
      return;
    }
    if (method === "subscriptions/listen" && !validSubscription(params)) {
      if (isRequest) respond({ jsonrpc: "2.0", id, error: { code: -32602, message: "Invalid subscription filter" } });
      return;
    }
    if (method === "tools/call" && (!params || typeof params.name !== "string" || !params.name
      || (params.arguments !== undefined && (!params.arguments || typeof params.arguments !== "object" || Array.isArray(params.arguments)))
      || (params._meta !== undefined && (!params._meta || typeof params._meta !== "object" || Array.isArray(params._meta))))) {
      if (isRequest) respond({ jsonrpc: "2.0", id, error: { code: -32602, message: "Invalid tools/call params" } });
      return;
    }
    if (method === "prompts/get" && (typeof params?.name !== "string" || !params.name
      || (params.arguments !== undefined && (!params.arguments || typeof params.arguments !== "object" || Array.isArray(params.arguments))))) {
      if (isRequest) respond({ jsonrpc: "2.0", id, error: { code: -32602, message: "Invalid prompts/get params" } });
      return;
    }
    if (protocol.modern && method === "tools/call" && (!TOOLS.some(tool => tool.name === params.name)
      || params.inputResponses !== undefined || params.requestState !== undefined)) {
      if (isRequest) respond({ jsonrpc: "2.0", id, error: { code: -32602, message: "Unknown tool or unsupported request continuation" } });
      return;
    }
    const run = Object.hasOwn(methods, method) ? methods[method] : null;
    if (!run) {
      if (isRequest) respond({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
      return;
    }
    if (isRequest && inFlight.has(id)) {
      respond({ jsonrpc: "2.0", id, error: { code: -32600, message: "Request id is already in use" } });
      return;
    }
    // 차례를 기다리기 전에 등록한다. 대기 중 도착한 취소도 편집 실행을 막아야 한다.
    const controller = isRequest ? new AbortController() : null;
    if (controller) inFlight.set(id, controller);
    const execute = async () => {
      try {
        if (controller?.signal.aborted) return;
        const result = await run(params, controller?.signal, { modern: protocol.modern, id });
        // 거둔 부탁에는 답하지 않는다 (MCP 취소)
        if (isRequest && !controller.signal.aborted) respond({ jsonrpc: "2.0", id, result: protocol.modern ? { ...result, resultType: "complete" } : result });
      } catch (error) {
        if (isRequest && !controller.signal.aborted) respond({ jsonrpc: "2.0", id, error: { code: error instanceof SkillError ? -32602 : -32603, message: error.message } });
      } finally {
        if (controller && inFlight.get(id) === controller) inFlight.delete(id);
      }
    };
    if (outsideQueue(message)) return execute();
    const result = pending.then(execute);
    pending = result.catch(() => {});
    return result;
  };

  return { handle, drained: () => pending, close: () => {
    for (const id of subscriptions) write({ jsonrpc: "2.0", method: "notifications/cancelled", params: {
      requestId: id, reason: "Server shutdown", _meta: { "io.modelcontextprotocol/subscriptionId": id },
    } });
    for (const controller of inFlight.values()) controller.abort();
  } };
};

/** 차례(같은 문서 고치기 순서)를 기다리지 않고 바로 처리할 메시지 */
const outsideQueue = (message) =>
  !!message && (["ping", "notifications/cancelled", "server/discover", "subscriptions/listen"].includes(message.method) || (message.method === "tools/call" && message.params?.name === "request_folder_access"));

const main = () => {
  const options = parseArgs(process.argv.slice(2));
  if (!options.userDataDir) {
    process.stderr.write("[wedocs-mcp] --user-data <폴더>가 필요해요.\n");
    process.exit(2);
  }
  console.log = (...items) => process.stderr.write(`${items.join(" ")}\n`);
  console.warn = console.log;
  console.info = console.log;
  // AI 앱이 연결을 끊으면(표준 출력이 닫히면) 조용히 끝낸다
  process.stdout.on("error", (error) => {
    if (error.code === "EPIPE") process.exit(0);
  });
  const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const server = createServer({ ...options, userDataDir: path.resolve(options.userDataDir), write });
  const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on("line", (line) => {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    // 협상 버전에 맞는 batch 검사는 handle에서 한다. 여기서 배열을 무조건 펼치지 않는다.
    server.handle(message);
  });
  lines.on("close", () => {
    server.close();
    server.drained().then(() => {
      process.exitCode = 0;
    });
  });
};

if (require.main === module) main();

module.exports = { TOOLS, capOutput, createServer, outsideQueue };
