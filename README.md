# wedocs

**AI 연결:** Claude Desktop·Claude Code 터미널·ChatGPT Desktop·Codex 터미널을 지원합니다. 메뉴 **AI → Codex에 연결…**로 연결하고 **Codex 열기**로 지금 문서의 폴더에서 시작합니다. ChatGPT Desktop과 Codex는 같은 MCP 설정을 쓰므로 연결·해제가 함께 적용됩니다.

HWPX·Word(DOCX) 문서 편집기입니다. [wenote](https://github.com/weniv/wenote)(마크다운), [wepdf](https://github.com/weniv/wepdf)와 같은 짜임(Electron, 탭, Pretendard, Heroicons)으로 만들었고, HWPX 문서와 Word 문서를 고치는 일을 합니다.
HWPX·DOCX·이전 HWPX 편집기가 탭·기본 도구 상자·도구 막대·AI 패널·상태 줄을 함께 씁니다. HWPX는 앱에 포함한 rhwp의 문서 캔버스만 보여 주고, DOCX는 ProseMirror로 그립니다. HWPX의 AI 명령은 `desktop/hwpx`, DOCX의 AI 명령은 `desktop/docx`가 맡습니다.

맨 위 **기본 도구 상자**(`components/ToolBox.jsx`)는 한글의 큰 아이콘 줄처럼 편집·서식·입력·쪽·도구 묶음을 이름과 함께 보이고, 커서가 표 안이면 표 도구 묶음을 더합니다. 이름까지 들어가지 않으면 폭을 재 아이콘만 보입니다(`data-compact`). 보기 → 기본 도구 상자, Ctrl+F1, 도구 막대 오른쪽 끝 단추로 접고 펴며 상태는 localStorage `kodocs.toolbox`에 둡니다. 한글 문서 전용 명령은 Word 문서에서 흐리게 둡니다. 그 아래 도구 막대(한글의 서식 도구 상자)에는 저장·실행 취소·다시 실행, 스타일·글꼴·크기, 굵게·기울임·밑줄·취소선·색·형광펜, 정렬 넷·줄 간격·글머리표·번호 목록, 표·그림, 찾기·AI 연결 상태(다른 단추와 같은 모양, 일하는 중에만 파랗게)를 둡니다. 창이 좁으면 줄 간격→정렬(정렬▾ 하나로)→취소선→목록→스타일→글꼴→크기 순서로 접혀 **더보기**에만 남습니다(`app.css`의 container query). 줄 간격·첨자·들여쓰기·글자/문단 모양·쪽 나누기·인쇄·PDF·누름틀 채우기·편집기 바꾸기는 **더보기**에서 찾습니다. 표 안에서는 **표** 팝오버에 줄·칸 편집과 표/셀 속성이 함께 나타납니다. HWPX 상태 줄은 현재/전체 쪽을 보여 줍니다. 상태 줄 오른쪽의 폭 맞춤·쪽 맞춤·축소·확대 단추와 비율(누르면 100%)로 배율을 바꿉니다.

앱 메뉴는 한글(rhwp-studio)과 같은 차례로 **파일·편집·보기·입력·서식·쪽·표·도구**, 그 뒤에 **AI·도움말**이며 Windows에서도 항상 보입니다. 메뉴 이름에는 한글·Word의 기능 이름만 쓰고 설명을 붙이지 않습니다(도움말 → 단축키, 사용 안내). 편집기 단축키는 그대로 사용할 수 있습니다. **보기 → 여백 표시**로 쪽 여백 안내선을 켜고 끌 수 있고 설정을 기억합니다. 웹판도 같은 메뉴를 쓰며 설치형 다운로드는 도움말에 있습니다.

가장 큰 특징은 **AI 연결**입니다. Claude Desktop·Claude Code·ChatGPT Desktop·Codex에 연결해 채팅으로 부탁하면, AI가 이 앱에 열린 문서를 **그 자리에서** 고치고 사용자는 고치는 모습을 화면으로 봅니다. 마음에 들지 않으면 Ctrl+Z로 되돌립니다. 오래 걸리는 작업은 진행 표시의 **취소**로 멈출 수 있습니다.

HWPX를 이전 편집기로 확인하려면 **도구 → 한글 문서 편집기 바꾸기**를 사용합니다. 고친 내용과 자동 보관본은 유지하지만, 서로 다른 편집기 사이로 실행 취소 기록을 옮기지는 않습니다.

## 할 수 있는 일

**인쇄·PDF**: 파일 → 인쇄(Ctrl+P) 또는 PDF로 내보내기를 누르면 쪽별 미리보기가 열립니다. 쪽 이동·확대로 확인하고, 출력할 쪽을 `1-3, 5`처럼 입력하거나 비워 전체를 출력합니다. 편집 화면의 쪽 나눔·용지 크기·여백을 그대로 쓰며, 웹판은 브라우저 인쇄 창에서 **PDF로 저장**을 고릅니다. 한글 문서는 쪽 크기만 먼저 받고 보거나 출력할 쪽만 그리므로 100쪽이 넘어도 바로 뜹니다. 출력 준비는 진행 쪽수를 보이며 취소할 수 있고, 그사이 AI가 문서를 고치면 새 내용으로 다시 만듭니다.

| 구분 | 기능 |
| --- | --- |
| 문서 | HWPX·DOCX 열기·저장·다른 이름으로 저장(연 형식 그대로), 옛 HWP 열기(HWPX로 바꿔 열고 HWPX로 저장), 새 문서(HWPX·Word), 탭 여러 개, 최근 문서, 끌어다 놓기, PDF로 내보내기, 인쇄, 자동 보관본(갑자기 꺼져도 되살리기) |
| 화면 | 쪽으로 나누어 보기(용지·여백 그대로, 표는 행 사이에서 다음 쪽으로), 글꼴·글자 크기·색·굵게·기울임·밑줄·취소선, 문단 정렬·들여쓰기·줄 간격, 표 테두리·배경, 그림, 누름틀 안내 글, 배율 |
| 편집 | 글 쓰기·지우기, 서식, 스타일 적용, 글자 모양·문단 모양 창, 표 넣기·줄·칸 넣고 지우기·합치기·나누기·셀 테두리/배경, 그림·그래프 넣기(그래프는 입력 → 그래프…, 항목·값을 적으면 PNG 그림으로), 그림 붙여넣기·끌어다 놓기, 디자인 조각(입력 → 디자인 조각…: 표지·제목·요약 상자·핵심 숫자·단계·일정표를 고칠 수 있는 표로), 쪽 나누기, 찾아 바꾸기, 누름틀 채우기 창, 오른쪽 클릭 메뉴, 다른 프로그램에서 붙인 글의 서식·목록·표 테두리, 실행 취소. 한글 문서는 rhwp의 스타일·문단 번호 모양·모양 복사·하이퍼링크·책갈피·문자표·쪽 테두리·다단·새 쪽 번호·찾아가기도 메뉴에서 씁니다 |
| AI 연결 | Claude Desktop·Claude Code·ChatGPT Desktop(MCP): 문서 읽기·찾기, 글 바꾸기, 내용 넣기(문서의 제목·목록 모양을 따름), 표 칸 채우기·행 넣기, 누름틀 채우기, 글자·문단 모양, 그림 넣기, 새 문서 만들기, 저장, 되돌리기 |
| 스킬 | 공문·기안문, 공문 표기 점검, 행정 보고서, 사업·행사 계획서, 결과 보고서, 보도자료, 회의록, 안내문·공고문, 꾸민 보고서, 양식 채우기. AI → 스킬…에서 스스로·부를 때만·끔을 고르고, 우리 기관에 맞게 고치거나 가져옵니다(설치형). 도구 → 문서 점검…은 AI 없이도 날짜·요일·금액·표의 셈·번호를 봅니다 |

옛 HWP(`.hwp`, HWP 5.0·3.0)는 **읽기만** 합니다: 열면 HWPX로 바꿔 보여 주고, 고쳐서 저장하면 원본 옆 `같은 이름.hwpx`(다른 이름 가능)로 저장합니다. 원본 `.hwp`는 덮어쓰지 않습니다. 암호·배포용 HWP는 열 수 없습니다.
Word 97-2003(옛 `.doc`)은 다루지 않습니다. Word에서 "Word 문서(*.docx)"로 바꾼 뒤 엽니다.

**자동 보관본**: 입력이 약 5초 동안 잠잠하면 사용자 데이터 폴더 `backups/`에 문서와 원래 자리(`<탭 id>.json`)를 남깁니다(`desktop/main/backups.cjs`). 입력·AI 작업이 계속되어도 1분 뒤 현재 엔진 작업 다음에 보관을 요청합니다. 이후 간격은 최소 30초이며, 큰 문서는 걸린 시간에 따라 최대 5분까지 늘립니다. 저장하거나 '저장 안 함'으로 닫으면 지웁니다. 앱이 갑자기 꺼지면 다음에 켤 때 되살릴지 묻고, 탭이 멈추면 마지막 보관본으로 다시 엽니다. 복구 후에도 원본 변경 검사와 변환 손실 안내를 유지합니다. 보관 이후에 고친 내용과 실행 취소 기록은 복구하지 못합니다. 웹판은 브라우저의 IndexedDB를 사용합니다(서버로 보내지 않음, 다른 창이 사용 중인 보관본은 묻지 않음).

처음 켤 때 사용 안내 문서(`desktop/guide.md`를 앱 엔진으로 만든 HWPX)를 사용자 데이터 폴더에 만들어 엽니다.

## 스킬과 문서 점검

스킬은 `SKILL.md`(이름·설명 머리말 + 쓰는 법) 하나입니다. 기본 스킬은 `desktop/skills/<id>/`, 사용자의 스킬은 사용자 데이터 폴더 `skills/<id>/`에 있고 이름이 같으면 사용자의 것을 씁니다. 켜고 끈 것은 `settings.json`의 `skills`(`auto`·`manual`·`off`)에 남습니다.

- **AI가 읽는 길**: MCP 서버가 켜진 스킬의 이름과 쓸 때를 서버 안내와 `use_skill` 도구 설명에 싣고, 본문은 부를 때만 줍니다. 부를 때마다 설정을 다시 읽으므로 끈 스킬은 바로 거절합니다. MCP 프롬프트로도 내놓아, 프롬프트를 지원하는 AI 앱의 `/` 메뉴에 나옵니다.
- **문서 점검**(`desktop/common/docRules.js`): 날짜·요일·기간·금액·표의 셈·번호처럼 규칙으로 셀 수 있는 것만 봅니다. 사람은 도구 → 문서 점검…, AI는 `check_document`로 같은 규칙을 씁니다.
- **디자인 조각**(`desktop/common/design.js`): 사람은 입력 → 디자인 조각…, AI는 `insert_design`으로 같은 명령을 씁니다. 표 하나와 칸 서식으로 넣어 두 형식이 같고, 흑백 인쇄에 맞게 무채색만 씁니다.
- 공문 표기는 「행정업무의 운영 및 혁신에 관한 규정」과 그 시행규칙을 기준으로 적었습니다. 기관 내부 규정이 다르면 스킬을 고쳐 씁니다.

## AI 연결 (Claude Desktop · Claude Code · ChatGPT Desktop, MCP)

메뉴 **AI → Claude Desktop에 연결… / Claude Code에 연결… / ChatGPT Desktop에 연결…**을 누르고 AI가 볼 문서 폴더를 고르면, 그 앱의 설정에 wedocs MCP 서버를 더합니다
(wenote·wepdf와 같은 방식). AI 앱이 wedocs 실행 파일을 Node 모드(`ELECTRON_RUN_AS_NODE=1`)로 `desktop/mcp/server.cjs`와 함께 띄우므로 Node를 따로 설치하지 않아도 됩니다.

```
Claude Desktop ──(MCP, 표준 입출력)──▶ MCP 서버 (desktop/mcp)
                                        │  AI 통로: 이름 있는 파이프 + 열쇠 (ai-session.json)
                                        ▼
                               wedocs 앱 (desktop/main/aiBridge.cjs)
                                        │  ai:request
                                        ▼
                     문서 화면 (HWPX: renderer/rhwp/adapter.js, DOCX: renderer/editor/editor.js)
```

- **고치는 모습이 보인다**: 고치는 도구는 앱에 그 문서를 탭으로 열고(앱이 꺼져 있으면 켠다), 문서 화면이 같은 명령(`desktop/hwpx/commands.js`)을 실행합니다.
  HWPX는 rhwp에서 내보낸 문서에 명령을 실행하고 두 엔진으로 검사한 뒤 화면에 반영합니다. 수동 편집과 AI 편집을 순서대로 실행 취소·다시 실행할 수 있게 이전 코어 문서와 편집 기록을 함께 보관합니다. DOCX와 이전 HWPX 편집기는 달라진 블록만 바꾸고 고친 칸을 잠시 칠합니다.
  화면 위에는 "AI가 표 칸 채우기 중" 알림이, 탭에는 파란 점이, AI 패널에는 AI가 한 일이 차례로 남습니다.
- **진행·취소·저장 상태**: 진행 표시는 실제 요청이 끝날 때까지 유지합니다. AI 앱 또는 화면에서 취소하면 대기 중 요청을 실행하지 않고, 검증/교체 중인 HWPX 편집은 가능한 시점에 멈춰 원문을 복원합니다. 이미 완료한 편집이나 디스크 저장은 취소로 되돌리지 않습니다. 저장 중 새로 입력한 내용은 저장하지 않은 상태로 남으며, 그 상태로 탭을 자동으로 닫지 않습니다.
- **저장은 사용자가**: AI는 저장하지 않습니다. 사용자가 부탁할 때만 `save_document`를 씁니다. 다른 이름으로 저장할 때 이미 있는 파일에는 쓰지 않습니다.
- **외부 수정 보호**: 데스크톱은 처음 읽은 원본의 내용 해시를 저장 직전에 비교합니다. 외부 수정·삭제가 있거나 보관본의 원본 기준을 확인할 수 없으면 다른 이름으로 저장하도록 알립니다. 여러 MCP 연결의 새 문서·사본 생성도 기존 파일을 덮어쓰지 않습니다.
- **연결 드라이브 저장**: NTFS·ReFS 로컬 디스크는 임시 파일을 원본 위로 바로 바꿔 넣습니다. rclone·네트워크 드라이브·UNC 경로는 원본 위로의 바꿔 넣기가 몇 초 뒤 되돌아갈 수 있어(위니브 드라이브 W:에서 겪음), 원본을 옆 이름으로 비킨 뒤 빈 자리에 놓습니다(`common/fileStorage.cjs`).
- **한글 호환**: 칸을 세로로 합쳐 한 줄이 통째로 덮이면 엔진이 칸 없는 표 줄을 내보내는데, 한글은 그런 파일을 열지 않습니다. 저장·자동 보관·AI가 받는 HWPX에서 그 줄을 지우고 병합·주소를 맞춥니다(`hwpx/hancomSafe.js`).
- **앱을 켤 수 없으면** 파일에 바로 고치고 원본 옆 `이름 (AI 수정).hwpx`에 저장합니다(원본은 그대로). 이어서 고치면 그 사본에 씁니다. 사본을 만든 뒤 원본이 바뀌면(크기·수정 시각) 옛 사본에 잇지 않고 새 사본(`이름 (AI 수정 2).hwpx` …)을 만들고 응답에 알립니다.
  이미 앱에 보낸 편집의 응답이 유실되면, 열린 문서의 결과를 확인하도록 알리고 오래된 디스크 사본에 재실행하지 않습니다.
- **닿을 수 있는 곳**: 고른 문서 폴더(`settings.json`의 `aiFolders`) 안의 `.hwpx`·`.docx`·`.hwp`와 지금 앱에 열린 문서. `.hwp`도 같은 도구로 읽고 고치지만 저장은 HWPX로 합니다(앱이 꺼져 있으면 `이름 (AI 수정).hwpx`). AI 통로는 켤 때마다 새로 만든 열쇠(token)가 맞아야 받습니다.
- **폴더 밖 문서**: 폴더 밖이라 거절할 때는 등록 방법(메뉴 AI → 'AI가 볼 문서 폴더…')과 `request_folder_access` 도구를 함께 알립니다. AI가 `request_folder_access`를 부르면 앱 창에 "AI가 이 폴더를 보려고 해요 [허락] [거절]"이 뜨고, 사용자가 허락해야만 `aiFolders`에 더합니다(파일 경로면 그 폴더, `main/folderAccess.cjs`). 앱이 꺼져 있으면 켜 달라고 알립니다.
- **진행·결과**: 앱 켜기·옛 HWP 바꾸기·폴더 전체 찾기처럼 오래 걸리는 일은 AI 앱이 부탁하면(`_meta.progressToken`) 진행을 알립니다(`notifications/progress`). `read_document`는 18,000자 안에서 블록 경계로 끊고 다음 `from`을 알려 주며, `table: N`으로 표 하나를 칸 글 전체로 읽습니다. 모든 결과는 24,000자 안으로 줄입니다(Claude Code 도구 결과 한도). 글을 못 찾으면 띄어쓰기만 다른 실제 글을, 여러 곳이면 자리마다 앞뒤 글을 알려 줍니다.
- **형식**: 도구 이름·인자·결과 글은 두 형식이 같습니다(`desktop/common/commands.js`). DOCX의 누름틀은 콘텐츠 컨트롤이고, `create_document`에 `format: "docx"`를 주면 Word 문서를 만듭니다.
- **양식 표 서식**: `read_document`에 `table: 4, include_format: true`를 주면 빈 셀도 크기·정렬을 읽습니다. `set_table_cells`의 각 셀에 `format: { size: 11, align: "left", vertical_align: "top", line_spacing: 160 }`을 줄 수 있습니다. `bold: false`로 굵게를 끄고, `padding_mm: { top: 1.5, bottom: 1.5, left: 2.5, right: 2.5 }`로 칸 안 여백을 넉넉하게 줄 수 있습니다. `text`를 생략하면 글을 유지하고 서식만 바꿉니다. 지정하지 않은 서식은 원래 값을 유지합니다. 표 전체에 같은 서식을 주려면 `format_table`에 `table`과 `format`을 줍니다.
- **칸 테두리·배경**: `format.border`에 변마다(`all`·`top`·`bottom`·`left`·`right`) `{ type: "solid"|"dash"|"dot"|"double"…, width_mm, color }` 또는 `"none"`, `format.background`에 `"#RRGGBB"`·`"none"`을 줍니다. 맞닿은 옆 칸의 선도 같게 바꿉니다(`common/cells.js`의 `planCellBorders`). `format_table`의 `border`는 `outer`(표 바깥)·`inner`(칸 사이)도 받습니다. 굵기는 한글 굵기(0.1~5.0 mm) 중 가까운 것으로 맞춥니다. `include_format` 읽기는 표의 흔한 테두리를 한 번 알리고 다른 칸에만 적습니다.
- **그림 자리**: `insert_image`에 `table`·`row`·`col`이면 그 칸 안, `near_text`면 그 글이 든 문단(표 칸 안도)에 넣습니다. `wrap: "front"|"behind"`는 새 문단 없이 띄워 놓고, `near_text`와 함께면 그 글 가운데에 맞춥니다(도장). `x_mm`·`y_mm`은 문단 왼쪽 위 기준 자리입니다. HWPX의 음수 자리는 부호 없는 32비트로 적습니다(한글·rhwp와 같음).
- **그림 파일 없이 넣기·차트 (다음 판)**: `insert_image`에 `image_base64`(PNG·JPEG·GIF·BMP, 디코드 10MB까지)를 주면 파일·폴더 허락 없이 넣습니다. `insert_chart`는 `type`(bar·barh·line·pie)·`title`·`labels`·`series`로 차트를 그려 **그림으로** 넣습니다. Node에는 캔버스가 없어 앱 화면이 SVG(`common/chart.js`)를 캔버스에서 PNG로 바꿔(`renderer/lib/chartPng.js`) `insert_image`와 같은 길로 넣으므로 **앱이 켜져 있어야** 하고(꺼져 있으면 켭니다) 앱을 못 켜면 까닭을 알립니다. 한글·Word에서 값을 고치는 차트 개체(OLE·`word/charts`)가 아니라 그림이라, 값을 바꾸려면 다시 넣고 옛 그림을 지웁니다. `list_pictures`는 그림에 문서 차례의 번호를 붙여 보이고(블록·배치·크기·자리·겹침 순서 "위에서 몇 번째"), `set_picture`(`width_mm`·`height_mm`·`wrap`·`x_mm`·`y_mm`·`order`(front·back·forward·backward, 띄운 그림의 겹침 순서), 바꾸라고 한 것만)와 `delete_picture`(그림만 있던 문단도 함께)가 그 번호로 고치고 지웁니다. 두 형식 모두 `common/pictures.js` 인자 검사를 씁니다.
- **탭 번호**: `get_open_documents`는 모든 문서에 `tab:번호`를 보입니다. 번호는 탭 차례가 아니라 앱이 붙인 번호입니다.
- **편집 후 배치 확인**: 앱에 열린 문서의 `document_info`는 화면 쪽 수·빈 쪽·본문이 적은 쪽·여백을 넘는 글과 개체를 알려 줍니다(한글·Word의 최종 조판과는 다를 수 있음). `format_paragraphs`에 `page_break: false` 또는 `true`를 주면 제목을 다시 만들지 않고 그 문단 앞의 쪽 나누기만 조정합니다. 의도된 쪽 나눔·빈 답변란은 사용자가 정리를 요청했을 때 조정합니다.
- **도구**: `list_documents`, `request_folder_access`, `get_open_documents`, `open_document`, `read_document`, `document_info`, `find_text`, `list_fields`,
  `replace_text`, `set_paragraph_text`, `insert_content`, `delete_blocks`, `set_table_cells`, `format_table`, `insert_table_rows`, `delete_table_rows`, `insert_table`, `insert_image`, `insert_chart`, `list_pictures`, `set_picture`, `delete_picture`,
  `fill_fields`, `format_text`, `format_paragraphs`, `create_document`, `save_document`, `undo_last_edit`
- **Claude Code**(터미널): 설정 파일을 직접 고치지 않고 `claude mcp add-json --scope user wedocs '<JSON>'`을 실행합니다(`desktop/main/claudeCode.cjs`, 이미 있으면 빼고 다시 넣어 바뀐 설치 경로를 반영). `claude`는 PATH와 `~/.local/bin`에서 찾고, Windows에서 npm으로 설치한 `claude.cmd`만 있으면 부르지 않습니다(따옴표 문제).
  찾지 못하거나 실패하면 **등록 요청 복사**로 Claude Code 대화창에 붙여 넣을 요청(명령과 JSON)을 복사하고, 설치하지 않았다면 **설치 안내 열기**로 설치 안내를 엽니다. Claude Code를 새로 열면(또는 `/mcp`) 도구가 보입니다. 끊기는 **AI → Claude Code 연결 끊기**.
- **AI → Claude Code 열기**(AI 패널 단추도): 새 터미널 창(Windows 새 콘솔·Windows Terminal, Mac 터미널 앱)에 Claude Code를 지금 보는 문서의 폴더에서 엽니다.
  연결하지 않았으면 먼저 연결하고, 첫 부탁으로 `get_open_documents`를 불러 열린 문서를 확인합니다. 그 창에서는 읽기 도구를 묻지 않습니다(`--allowedTools`, 고치는 도구는 Claude Code가 묻습니다).
  연결 코드는 wenote 가족 다섯 앱이 같은 파일(`desktop/main/claudeCode.cjs`, 원본은 wenote)을 씁니다. 고치는 절차와 출시 전 점검은 wenote 저장소의 `docs/claude-code-연결.md`.
- 설정 파일: Claude는 `claude_desktop_config.json`의 `mcpServers["wedocs"]`, ChatGPT는 `~/.codex/config.toml`(`CODEX_HOME`)의 `[mcp_servers.wedocs]`.
  다른 설정과 wenote·wepdf 항목은 그대로 두고, 고치기 전에 `.wedocs-backup`을 남깁니다.
- 포터블판은 실행 파일 자리가 켤 때마다 바뀌어 연결할 수 없습니다.

## HWPX를 다루는 방법

HWPX는 국가표준 KS X 6101(OWPML)을 따르는 zip 묶음입니다(`mimetype`, `Contents/header.xml`, `Contents/section0.xml`, `BinData/` …). 엔진은 `desktop/hwpx`에 있고 화면(브라우저)과 MCP 서버(Node)가 같은 코드를 씁니다.

- **고치지 않은 곳은 그대로**: XML을 읽은 그대로 다시 쓰는 파서를 직접 두었습니다(`xml.js`). 편집기도 처음 읽은 모양과 같은 문단·표는 원래 XML을(한글이 계산해 둔 줄 배치까지) 그대로 다시 씁니다(`renderer/editor/convert.js`).
  바뀐 문단만 새로 만들고, 그 문단의 줄 배치(`hp:linesegarray`)는 빼서 한글이 열 때 다시 계산하게 둡니다. 다만 글자 수·글자 모양이 그대로이고 같은 너비 글자(숫자↔숫자, 한글↔한글, 한자↔한자)로만 바뀐 문단은 줄 배치를 지킵니다(`hwpx/text.js` `keepsLayout`). 날짜·이름만 고쳤는데 한글이 다시 계산하며 쪽이 늘어나는 일을 막습니다.
- **모양은 header에 더한다**: 굵게·크기 등을 바꾸면 바탕 글자 모양을 복사해 고친 모양을 찾거나 새로 더합니다(`header.js` `ensureCharPr`·`ensureParaPr`). 문단 여백은 HwpUnitChar 값과 옛 단위(두 배)를 함께 고칩니다.
- **새 문서**: 한글이 만든 파일을 복사하지 않고 형식에 맞춰 직접 만듭니다(`blank.js`). 기본 글꼴은 함초롬바탕·함초롬돋움(이름만 가리키고 글꼴 파일은 넣지 않습니다).
- **화면**: header를 CSS로 바꿔(`renderer/editor/styles.js`) 그리고, 한컴 글꼴이 없는 컴퓨터에서는 마루 부리(명조)·본고딕으로 비슷하게 보입니다. 글자 너비가 한글과 조금 달라 쪽이 똑같이 나뉘지는 않습니다(저장한 파일은 한글이 다시 나눕니다).

## 옛 HWP를 여는 방법

HWP 5.0은 복합 문서(CFB) 안에 압축한 이진 레코드를 담은 형식입니다. 직접 풀지 않고 오픈소스 [rhwp](https://github.com/edwardkim/rhwp)(`@rhwp/core`, MIT, Rust+WebAssembly)로 HWPX를 만든 뒤 HWPX 엔진으로 엽니다(`desktop/hwp`). 그래서 화면·편집기·AI 도구는 HWPX와 똑같습니다.

- **읽기만**: `formats.js`의 `IMPORTS`가 `.hwp`를 "HWPX로 바꿔 여는 형식"으로 둡니다. 바꾼 탭은 파일 경로 없이(원본 자리는 `sourcePath`) 열려서, 저장하면 새 HWPX 이름을 묻고 원본 옆 `같은 이름.hwpx`를 권합니다. 저장한 뒤로는 평범한 HWPX 탭입니다.
- **곳마다 엔진을 따로 띄운다**: 데스크톱은 메인 프로세스가 `hwp/node.js`로 바꿔 화면에 HWPX 바이트를 넘기고, MCP 서버도 같은 파일을 씁니다. 웹판은 `web/client/shared/hwp.js`가 처음 HWP를 열 때만 WASM(약 24MB, 압축해 받으면 약 9MB, 같은 출처)을 받아 브라우저 안에서 바꿉니다(문서는 서버로 가지 않음, CSP에 `'wasm-unsafe-eval'`).
- **한글이 계산한 줄 배치도 옮긴다**: rhwp가 문단의 줄 배치를 `hp:linesegarray`로 옮겨, 쪽 나눔이 원본에 가깝습니다. 점검한 문서는 한글 2022에서 원본 HWP와 쪽수가 같았습니다.
- **라이선스 고지**: rhwp WASM에는 Rust crate 120여 개가 함께 묶여 있습니다. `scripts/rhwp-crate-licenses.mjs`가 rhwp 저장소(`@rhwp/core`와 같은 버전 태그)의 `Cargo.lock`으로 WASM에 들어가는 crate만 골라 라이선스 원문을 `desktop/licenses/rhwp-crates.txt`에 모으고, 빌드할 때 `THIRD-PARTY-NOTICES.txt`에 붙입니다. `@rhwp/core`를 올리면 이 스크립트를 다시 돌려야 빌드가 됩니다(GPL 계열만 고를 수 있는 crate가 있으면 멈춤).
- **이름만 .hwpx인 HWP**도 같은 방법으로 바꿔 엽니다(그 파일에 다시 쓰지 않음). rhwp가 옮기지 못했다고 알린 것이 있으면 열 때 몇 군데인지 알려 줍니다.

## DOCX를 다루는 방법

DOCX는 OOXML(ECMA-376, ISO/IEC 29500) WordprocessingML zip 묶음입니다(`[Content_Types].xml`, `word/document.xml`, `word/styles.xml`, `word/numbering.xml`, `word/media/` …). 엔진은 `desktop/docx`에 있고 HWPX 엔진과 같은 모양(`load`·`header`·`toBytes`·명령)을 갖춰 화면·MCP가 형식을 가리지 않습니다(`desktop/formats.js`).

- **고치지 않은 곳은 그대로**: 읽은 XML을 그대로 다시 씁니다. 편집기도 처음 읽은 모양과 같은 문단·표는 원래 XML을 그대로 쓰고, 바뀐 것만 새로 만듭니다. 머리글·바닥글·메모·각주 파일은 건드리지 않습니다.
- **모양은 번호로**: Word는 글자 모양을 토막마다 직접 적고 스타일을 이름으로 가리킵니다. `styles.js`가 (문단 스타일·표 스타일, 직접 모양) 짝마다 번호를 매겨 HWPX header와 같은 모양(`charPr`·`paraPr`·`ensureCharPr`…)으로 내주므로 편집기·도구 막대·서식 명령을 함께 씁니다. 실제 모양은 문서 기본값 → 표 스타일 → 문단 스타일 → 글자 스타일 → 직접 모양 차례로 겹쳐 정하고, 테마 글꼴(`theme1.xml`)도 풉니다.
- **감싸는 것**: 링크·콘텐츠 컨트롤·추적한 삽입(`w:hyperlink`·`w:sdt`·`w:ins` …)은 편집기의 `wrap` 표시로, 블록을 감싼 콘텐츠 컨트롤은 블록의 무리 열쇠로 들고 저장할 때 다시 감쌉니다. 안내 글을 보이던 콘텐츠 컨트롤에 글을 쓰면 안내 표시를 끕니다.
- **목록 번호·표**: 번호 글(1. 가. •)은 `numbering.xml`대로 세어 화면에만 그립니다. 세로 합침(`w:vMerge`)은 rowspan으로, 행 앞뒤 빈 격자(`w:gridBefore`·`w:gridAfter`)는 보이지 않는 칸으로 다룹니다.
- **새로 넣는 것**: AI가 넣는 제목·목록·표는 Word 제목 스타일, 목록 번호 정의, "표 구분선" 스타일을 씁니다. 요소 순서는 스키마 차례(`RPR_ORDER`·`PPR_ORDER`·`TCPR_ORDER`)를 지킵니다.
- **새 문서**: Word 파일을 복사하지 않고 직접 만듭니다(`blank.js`, A4·맑은 고딕 10pt·줄 간격 1.08).
- **화면**: 줄 높이는 Word처럼 글꼴마다 다른 "한 줄"을 어림합니다(맑은 고딕 11pt 한 줄 ≈ 19pt, Word가 찍은 PDF에서 잼).
- **문단 간격**: Word는 맞닿은 두 문단 사이에 앞 문단 아래 간격과 뒷 문단 위 간격 가운데 큰 쪽 하나만 둡니다. 화면은 겹치는 몫을 뒷 문단 위 간격에서 빼는 장식으로 맞춥니다(`editor/docx/plugins.js`). 테두리가 있는 변은 글과 선 사이에 `w:space`만 두고 간격은 선 바깥에 둡니다.
- **줄바꿈**(`editor/docx/spaces.js`): Word에서 잰 규칙을 표시(장식)로 넣습니다. 한글과 영문·숫자 사이 1/4em(문단 설정에 따라), 한국어 Word 문서(`w:balanceSingleByteDoubleByteWidth`)의 빈칸은 한글 글자의 절반 너비(영문·숫자·기호 사이의 빈칸 하나만 글꼴 너비), 낱말 단위 문단은 빈칸과 붙임표 뒤에서만 줄바꿈, 호환 모드 14 이하는 줄 끝 문장 부호를 여백으로 내밈.
- **머리글·바닥글·각주**(`docx/running.js`, `editor/docx/running.js`): 구역(`w:sectPr`)마다 첫 쪽·짝수 쪽·나머지 머리글을 정하고, 한 번 그려 높이를 잰 것을 쪽마다 복사합니다. 쪽 번호 필드는 저장된 결과 대신 실제 번호로 바꿉니다. 각주는 번호가 놓인 줄과 같은 쪽 아래에 두고 그만큼 본문 자리를 줄입니다. 보이기만 하며 파일은 고치지 않습니다: 이런 파일은 `peek()`로 읽습니다(`part()`로 읽으면 저장할 때 다시 쓰여 바이트가 달라지고, 깨진 파일이면 문서가 열리지 않습니다).
- **표가 쪽을 넘을 때**: 모든 칸이 첫 줄(외톨이 줄 보호면 두 줄)을 놓을 수 있으면 행 가운데서 나눕니다. `w:cantSplit`·머리글 행·정한 높이(`w:trHeight`)가 글보다 큰 행은 통째로 넘기고, `w:tblHeader` 행은 쪽마다 되풀이합니다.
- **구역의 용지와 가로 자리**(`editor/docx/places.js`): 편집기는 첫 구역의 용지 너비로 그립니다. 용지·여백이 다른 구역(가로 쪽 등)의 문단·표에는 좌우 여백을 달아 그 구역의 글 폭을 만들고, 쪽은 가장 긴 용지의 높이로 벌려 놓은 자리에 구역마다의 종이(`running.papers()`)를 그립니다. 표의 맞춤과 들여쓰기도 여기서 정합니다(호환 모드 14 이하는 첫 칸의 글이, 15는 테두리가 들여쓰기 자리에 옵니다). 다단은 한 단으로 그립니다.
- **탭**(`editor/docx/tabs.js`): 탭의 너비는 앞뒤 글의 너비에 달려 있어, 쪽을 나누기 바로 앞에 화면을 재어 장식으로 답니다. 고친 문단만 다시 잽니다.
- **글이 감싸는 그림**(`editor/docx/objects.js`의 `placeWrapped`): 가까운 가장자리에 붙인 float로 그립니다. 가운데 놓인 그림은 Word와 달리 넓은 한쪽에만 글을 둡니다. 인쇄는 문단을 하나씩 떼어 놓으므로 아래 문단에 같은 크기의 빈 float를 넣습니다(`print/document.js`).
- **그림 배치**: 그림을 누르면 그림 메뉴(`components/PictureBar.jsx`), 두 번 누르면 그림 속성 창이 열립니다. 글자처럼(`wp:inline`)·글 앞으로·글 뒤로(`wp:anchor` + `wrapNone`, `behindDoc`)를 바꾸고 띄운 그림을 끌어 옮깁니다(`editor/docx/pictureEdit.js`, 조작 하나가 실행 취소 한 단계). 가로·세로는 단·문단 기준 자리(`posOffset`)입니다.
- **겹침 순서 (다음 판)**: 맨 앞으로·앞으로·뒤로·맨 뒤로를 그림 메뉴·오른쪽 클릭·서식 메뉴에서 바꿉니다(두 형식 같은 이름). 값은 한글 `hp:pic zOrder`, Word `wp:anchor relativeHeight`(큰 쪽이 위, 글 앞과 글 뒤 `behindDoc`는 층이 달라 같은 층끼리만 겨룸)입니다. 규칙은 `common/pictures.js` `planZOrder` 하나를 AI(`set_picture`의 `order`)·Word 화면이 함께 씁니다: 값이 모두 같은 그림(넣은 그림은 다 같음)은 줄 선 차례대로 다른 값으로 다시 매긴 뒤 한 칸씩 옮기고, 맨 뒤로가 0 밑으로 내려가면 모두 올립니다. 한글 문서 화면은 rhwp `changeShapeZOrder`를 쓰는데, 그 코어는 그림(`Control::Picture`)을 세지 않아 그림에는 아무 일도 하지 않았다 — **코어 패치 010**이 그림을 도형과 한 줄로 세우고 같은 값을 정리합니다(코어 0.8.7-wenote.8). studio 패치 042는 그림에도 명령을 열고(`canChangeZOrder`), 오른쪽 클릭 메뉴(셸 허용 목록)·그림 막대에 차례 단추를 둡니다. Word 화면은 `editor.arrangePicture`가 같은 층 그림들의 `relativeHeight`를 한 번에(실행 취소 한 단계) 다시 적고, `z-index`로 보입니다(쪽 사이 가림막은 더 높게).

## 실행

```bash
npm install
npm run dev        # 화면 개발 서버 + Electron
npm start          # 빌드한 화면으로 실행
```

## 점검

```bash
npm test           # 엔진·편집기 변환·AI 명령·MCP·AI 통로·설정 파일 (node:test)
npm run smoke      # 실제 Electron: 열기 → 타자 → MCP로 고치기 → 저장 → 다시 읽기
npm run smoke -- --packaged   # 설치판(release/win-unpacked)으로 같은 점검
npm run check:claude-code -- --call   # 실제 Claude Code에 등록됐는지와 도구 호출까지 (출시 전)
node scripts/hancom-check.mjs a.hwpx --pdf    # (개발용, 한컴오피스가 있는 Windows) 한글로 열어 보고 PDF로 찍기
node scripts/word-check.mjs a.docx --pdf      # (개발용, Word가 있는 Windows) Word로 열어 보고(망가졌으면 실패) PDF로 찍기
```

## 설치 파일

```bash
npm run dist:win   # release/ 에 설치판(nsis)과 실행 파일 하나짜리(portable)
npm run dist:mac   # Mac에서 dmg
```

`v*` 태그를 올리거나 Actions 탭에서 `desktop`을 직접 실행하면 GitHub Actions가 Windows 설치 파일과 Mac dmg를 함께 만들어 실행 결과의 Artifacts에 올립니다.

### 서명

- **Windows**: CI가 Azure Artifact Signing으로 설치판·포터블·앱 실행 파일에 WENIV Corp. 코드 서명(타임스탬프 포함)을 하고,
  모두 서명됐는지 확인한 뒤에만 올립니다. Secrets `AZURE_TENANT_ID`·`AZURE_CLIENT_ID`·`AZURE_CLIENT_SECRET`이 필요합니다. 로컬 빌드(`npm run dist:win`)는 서명하지 않습니다.
- **Mac**: Secrets에 Apple 개발자 인증서(`MAC_CERTIFICATE_P12_BASE64`·`MAC_CERTIFICATE_PASSWORD`, 공증까지 하려면 `APPLE_ID`·`APPLE_APP_SPECIFIC_PASSWORD`·`APPLE_TEAM_ID`)가 있으면
  그것으로 서명·공증합니다(2026-10-17부터 Secrets가 들어 있어 배포판은 Developer ID 서명·Apple 공증판). 없으면(로컬 등) **ad-hoc 서명**을 합니다. CI는 dmg를 열어 `codesign --verify --deep --strict`로 앱 서명이 온전한지 확인합니다.
  서명이 아예 없으면 Mac이 "손상되었기 때문에 열 수 없습니다"라고만 하지만, ad-hoc 서명이면 확인되지 않은 개발자 경고가 나오고 이렇게 엽니다.
  1. dmg를 열어 wedocs를 응용 프로그램 폴더로 끌어 놓고 한 번 엽니다 (경고 창이 뜨면 닫습니다).
  2. **시스템 설정 → 개인정보 보호 및 보안**에서 아래쪽 "wedocs이(가) 차단되었습니다" 옆 **그래도 열기**를 누릅니다.
  3. 다시 열어 **열기**를 누릅니다. 다음부터는 묻지 않습니다.

### 설치 파일 공개 배포 (위니버시티 스토어)

`v*` 태그를 올리면 빌드가 끝난 뒤 공개 저장소 [weniv/wenote-releases](https://github.com/weniv/wenote-releases)에
릴리스 `wedocs-v<버전>`을 만들고 설치 파일(Windows 설치판·포터블, Mac dmg)을 올립니다(wenote·wepdf와 같은 저장소, 태그로 나눔).
위니버시티 스토어 wedocs 상품 화면은 이 릴리스를 그대로 보여 주고, 사용자는 로그인 없이 GitHub에서 받습니다
(상품 편집의 'GitHub 릴리스 저장소' `weniv/wenote-releases`, 태그 앞부분 `wedocs-v`).

1. `package.json` 버전을 올리고, 스토어에 보일 짧은 노트를 `release-notes/<버전>.md`에 씁니다 (없으면 `CHANGELOG.md`의 그 판).
2. `git tag v<버전>` → `git push origin v<버전>`

처음 한 번, 이 저장소 Secrets에 `WENOTE_RELEASES_TOKEN`을 넣어야 합니다(wenote·wepdf 저장소와 같은 토큰을 써도 됩니다):
GitHub → Settings → Developer settings → Fine-grained tokens에서 Resource owner `weniv`, 저장소 `weniv/wenote-releases`만,
Permissions → Contents **Read and write**. 이미 올린 태그를 다시 올리려면 Actions → desktop → Run workflow에
태그(예: `v0.1.0`)를 넣어 실행합니다. 같은 버전 릴리스가 있으면 파일과 노트를 바꿔 올립니다.

## 웹판

브라우저에서 쓰는 wedocs: https://wedocs.weniv.co.kr.
화면과 문서 엔진(HWPX·DOCX)은 데스크톱과 같은 코드이고 통로(`window.kodocs`)만 웹용(`web/client/doc/bridge.js`)이라, 문서는 서버로 가지 않습니다.
AI 연결은 PC 설치형에만 있습니다. 개발·배포는 [web/README.md](web/README.md).

```bash
npm run web:dev     # 개발 서버
npm run web:build   # dist-web/
```

## 짜임

rhwp의 판은 `scripts/rhwp-version.json`, 앱용 수정은 `patches/rhwp-studio/`에 고정합니다. 0.9.3으로 올리며 그동안 쌓은 43개를 `001-wedocs.patch` 하나로 합쳤고(하나하나의 까닭은 git 기록에 있습니다), 상류의 AI 도우미는 빌드할 때 `RHWP_WITHOUT_AI=1`로 뺍니다. `npm run rhwp:build`로 새 작업 폴더에서 다시 만들 수 있고, 결과와 SDK 지문은 `desktop/rhwp-studio/build.json`에서 검사합니다. 문서·글꼴·WASM은 앱에 포함하며 편집을 위해 외부 rhwp 사이트에 접속하지 않습니다.

코어 수정은 `patches/rhwp-core/`에, 빌드 도구의 판은 `scripts/rhwp-core-version.json`에 고정합니다. 001은 누름틀·형광펜의 저장 범위, 002는 새 줄·칸이 지금 칸의 모양을 따르는 것, 003은 그림의 겹침 순서, 004는 그 시험, 005는 쪽 나누기(다음 쪽으로 넘길 표, 나눌 수 없는 첫 행, 쪽 크기 그림), 006은 앞을 고친 뒤 낡은 저장 쪽 경계를 이어 흘리고 저장 사본에 새 경계를 적는 것, 007은 칸 안 그림이 다음 쪽으로 넘어갈 때의 표 높이입니다. Node의 옛 HWP 변환과 Studio는 로컬 패키지 `desktop/rhwp-core`의 **같은 WASM**을 사용합니다. 일반 `npm ci`·앱 빌드에는 Rust가 필요하지 않습니다. 코어를 다시 만들 때는 Rust **1.93.1**(`wasm32-unknown-unknown`), wasm-pack **0.15.0**, wasm-bindgen-cli **0.2.127**, Windows에서는 Visual Studio C++ Build Tools가 필요합니다.

```powershell
npm run rhwp:core:build  # 고정 source + 코어 패치 → desktop/rhwp-core
npm run rhwp:build       # 위 코어 + Studio 패치 → 앱의 Studio/SDK
```

고정 도구를 별도 폴더에 설치했다면 `node scripts/build-rhwp-core.mjs --wasm-pack=<실행파일> --wasm-bindgen=<실행파일>`로 위치를 줍니다. `--source=<로컬 rhwp clone>`을 주면 고정 commit을 재사용하고, `--work-dir=<새 작업 폴더>`로 빌드 cache를 보관할 수 있습니다. 코어의 source·Cargo.lock·패치·도구·산출물 지문은 `desktop/rhwp-core/build.json`에 남고 Studio manifest에도 포함됩니다. 코어를 바꾸면 같은 source로 `node scripts/rhwp-crate-licenses.mjs <rhwp source 폴더>`를 실행해 Rust 라이선스 고지도 갱신합니다.

Windows PowerShell에서 옵션을 넘길 때는 `node scripts/build-rhwp-studio.mjs --work-dir=<새 작업 폴더>`처럼 직접 실행하거나 `npm.cmd run rhwp:build -- --work-dir=<새 작업 폴더>`를 사용합니다. 일부 `npm.ps1` 환경은 `--` 뒤의 옵션을 전달하지 않습니다.

`npm test`, `npm run rhwp:editing`, `npm run rhwp:table`, `npm run smoke`로 단위·실제 브라우저·실제 Electron/MCP 검증을 수행합니다. 브라우저 검증 전에는 `npm run web:build`, Electron 검증 전에는 `npm run build`가 필요합니다.

`npm run shell:check`는 세 브라우저에서 엔진 막대 숨김, 공통 도구의 실제 서식·표 삽입, 커서에 따른 눌림 상태, 배율과 AI 상태, 팝오버 키보드 동작을 검사합니다. 합성 HWPX·DOCX 화면 사진은 `scratch/shell-shots/`, 검사 결과는 `scratch/shell-check.json`에 남깁니다.

`npm run shell:followup`은 복원한 메뉴, 글자 크기·줄 바꿈·칸 안 여백, 여백 표시 저장과 출력 제외, 공통 대화상자 테마를 세 브라우저에서 검사합니다. `npm run shell:electron`은 임시 설정으로 Windows 메뉴 줄과 새 탭의 설정 복원을 확인하고 앱 창 사진을 남깁니다. 추가 사진은 `scratch/shell-shots/followup-*.png`, 결과는 `scratch/shell-followup-check.json`과 `scratch/shell-followup-electron.json`에 있습니다.

`npm run word:pages`는 Word로 만든 견본(`tests/fixtures/word-pages`: 구역, 첫 쪽·짝수 쪽 머리글, 큰 머리글, 각주, 표, 차례 탭·가로 쪽·감싸는 그림)을 크로미움·파이어폭스·웹킷으로 열어 Word가 뽑은 PDF와 쪽마다 같은 글이 놓이는지, 종이 크기가 같은지 봅니다. 글자 폭이 글꼴에 달려 있어 맑은 고딕이 있는 Windows에서만 돌고, 없으면 건너뜁니다.

`npm test`에는 번들 WASM을 직접 쓰는 저장 회귀도 포함합니다. 생성형 누름틀 앞에 한글·이모지·결합 문자를 입력한 뒤 HWP/HWPX로 저장해 새 코어에서 재열고, 본문 전체와 필드 값이 정확한지 검사합니다. 북마크가 함께 있는 문서의 한 글자씩 입력, 후속 편집, 필드 값을 짧게·길게·빈값으로 바꾸는 경우도 저장·재열기로 확인합니다. 누름틀 옆에 수식이 두 개 있는 경우에는 입력 API별 글자 좌표를 구분해 각 수식의 위치·순서와 필드 값 변경 후 저장 결과를 독립 XML 해석과 함께 검사합니다. 이 검사는 Rust 빌드나 사용자 문서를 요구하지 않습니다.

`npm run rhwp:clipboard`는 Chromium·Firefox·WebKit에서 선택 영역 교체, 표를 포함한 선택, 여러 줄 붙여넣기와 AI 편집을 섞은 Undo/Redo를 검사합니다. 합성 `ClipboardEvent`의 내용이 실제 붙여넣기 핸들러에 도달했는지 먼저 확인하며 OS 클립보드는 사용하지 않습니다. `npm run rhwp:paste-context`는 같은 세 브라우저에서 붙여넣기 뒤 일반 입력의 굵기와 누름틀 경계를 저장·재열기로 확인합니다. 두 개의 작은 HWPX 입력은 이 회귀 검사용으로 생성했으며 사용자 문서를 포함하지 않습니다. `npm run web:composition`은 Chromium CDP로 HWPX·DOCX의 조합 입력을 재현해 AI 편집·Undo/Redo 거절, 후속 입력, 저장·재열기를 검사합니다. 각 검사는 선택한 빌드의 실행 전후 지문과 정리 결과를 기록합니다. CDP 재현은 Windows·macOS의 실제 OS IME 검증을 대신하지 않습니다. `--help`에서 다른 빌드와 결과 파일을 지정하는 방법을 확인할 수 있습니다.

MCP 전용 검사는 `node scripts/mcp-protocol-check.mjs`, `node scripts/mcp-document-check.mjs --editor-atomicity`, `node scripts/mcp-connection-hardening-check.mjs`, `node scripts/mcp-modern-check.mjs`입니다. 임시 사용자 데이터·문서·연결을 사용하며 실제 사용자 AI 설정은 바꾸지 않습니다. 문서 검사는 중간 실패 뒤 모델·서식·그림·실행 취소가 보존되는지와 실제 도구 막대·저장 재열기를 포함합니다. modern 검사는 MCP 2026-07-28 요청별 metadata·discovery·구독·취소와 기존 initialize 방식을 실제 stdio로 함께 확인합니다. modern·connection 검사의 `--package=<win-unpacked 폴더>`는 패키지 실행 파일을 사용하며 잘못된 옵션은 거절합니다(`--help` 참조). protocol 검사는 `--modern`으로 최신 요청 방식을, `--package-dir=<win-unpacked 폴더>`로 별도 Electron 호스트에서 패키지 asar의 실제 저장·취소를 검사합니다.

도구 인자는 `tools/list`에 공개한 스키마로 문서 엔진을 읽거나 앱·파일을 건드리기 전에 검사합니다. 문자열 `"false"`를 bool로 바꾸는 등의 암묵적 변환을 하지 않으며 `undo_last_edit.steps`는 1~50 정수만 받습니다. 스키마에 새 keyword를 추가하면 `desktop/mcp/inputSchema.cjs`의 지원 범위와 회귀 검사도 함께 갱신해야 합니다. 지원하지 않는 keyword는 서버 시작 때 오류로 드러납니다.

큰 표 조회는 `node scripts/mcp-table-reading-check.mjs`와 `--modern`으로 두 stdio 방식을 검사합니다. `--electron --modern --rows=500`은 header를 포함한 501행·긴 한 칸·안쪽 표를 실제로 열고 clean/dirty·Undo·모델·파일 보존까지 검사합니다. `--package-dir=<win-unpacked 폴더>`를 더하면 실제 패키지 exe의 stdio와 별도 Electron 호스트의 asar UI를 사용합니다. `--check-structure`는 창 없이 코어·Studio·WASM·서버 지문 일치를 확인합니다. `read_document`의 table에 `row_from`·`row_to`로 행을 고르거나 `next_offset`을 다음 `offset`으로 주면 긴 단일 칸도 이어 읽을 수 있습니다. 문서나 조회 조건을 바꿨으면 offset 0부터 다시 읽습니다.

긴 본문은 `node scripts/mcp-body-reading-check.mjs`가 두 형식·두 stdio 방식에서 끝까지 재조합하고 emoji 경계·잘못된 cursor·원본 보존을 검사합니다. `--electron --modern`은 실제 열린 문서의 clean/수동 dirty/Undo/Redo 상태도 확인하며, `--package-dir=<win-unpacked 폴더>`를 더하면 패키지 exe와 asar를 사용합니다. `--check-structure`는 창을 띄우지 않고 코어·Studio·새 renderer 포함 여부를 확인합니다. 본문 `read_document`도 `offset/max_chars`를 지원하며 같은 `from/to`를 유지하고 응답의 다음 요청 JSON을 그대로 따릅니다. `next_offset: null`이면 끝입니다. XML로 저장할 수 없는 새 입력은 파일이나 편집 기록을 바꾸기 전에 거절하며 정상 한글·emoji·줄바꿈은 보존합니다.

`node scripts/mcp-history-check.mjs`는 두 seed와 두 문서 형식에서 수동 입력→MCP 수정→Undo/Redo→저장·재열기와 취소 rollback을 실제 앱으로 검사합니다. `--seeds=8 --random-steps=48`로 무작위 동작열을 늘리고 `--report=<JSON>`으로 증거를 남깁니다. `--package-dir=<win-unpacked 폴더>`는 패키지 exe의 stdio와 별도 Electron 호스트에 로드한 asar UI를 사용합니다. 이 검사는 OS IME의 실제 조합 입력을 대신하지 않습니다.

Windows에서는 `node scripts/mcp-packaged-live-check.mjs --package-dir=<win-unpacked 폴더> --report=scratch/mcp-packaged-live.json`으로 정상 패키지 exe 자체를 열어 수동 입력·MCP 편집·Undo/Redo·잘못된 인자 거절·저장·재열기를 검사합니다. `--user-data-dir`로 별도 프로필을 쓰고 임시 문서만 편집하며, host/stdio 정상 종료와 실행 전후 패키지 지문을 보고합니다. `--prepare-only`는 창 없이 패키지 구성만 확인합니다. 설치 프로그램이나 OS IME 조합 검사는 별도입니다.

`node scripts/rhwp-roundtrip-audit.mjs`는 합성 문서의 본문·그림·필드 metadata를 실제 코어로 저장·재열기하며 검사하고, `--local=<폴더>`를 주면 원본을 읽기만 하는 로컬 HWPX·DOCX 검사도 추가합니다. 감사 결과에는 본문·원래 파일 이름을 남기지 않습니다.

대용량 로컬 HWPX는 `node scripts/mcp-large-document-check.mjs --file=<문서.hwpx>`로 검사할 수 있습니다. 원본의 임시 사본에 입력 필드 83개를 추가하고 실제 MCP 일괄 편집·거절·실행 취소·저장 후 원래 필드와 그림 digest를 비교합니다. 원본은 읽기만 하며 보고서에는 본문이나 필드 값을 기록하지 않습니다. `node scripts/mcp-soak-check.mjs`는 반복 연결·편집·취소·저장을 같은 앱 세션에서 검사합니다. 예를 들어 `--modern --package-dir=<win-unpacked 폴더> --cycles=750 --minutes=60 --max-minutes=80`은 고정 패키지의 최신 MCP를 최소 750회·60분 검사합니다. 검사 중에는 대상 패키지와 해당 검사 스크립트를 유지해야 합니다.

```
desktop/
  formats.js   형식 목록: 확장자 → 엔진 (load, createBlank, fillBlank, runCommand)
  common/      형식 공용: xml(읽은 그대로 다시 쓰는 파서), markdown, image(그림 크기), commands(AI 명령 이름·결과 글)
  hwpx/        HWPX 엔진 (화면·MCP 공용): package(zip), header(모양), text(문단), ops(AI 편집 명령), commands, blank(새 문서), picture
  docx/        DOCX 엔진 (화면·MCP 공용): package(zip·관계), styles(스타일 → 모양 번호), numbering(목록 번호), text(문단·표), ops, commands, blank, picture
  main/        Electron 메인: 창·탭·파일(main.cjs), 메뉴, 설정, AI 통로(aiBridge.cjs), AI 앱 설정 고치기(claudeConfig·chatgptConfig)
  mcp/         AI 연결 MCP 서버(server.cjs), 도구(docTools.mjs), 앱 통로 손님(bridge.mjs)
  skills/      기본 스킬 (폴더마다 SKILL.md). 읽고 켜고 끄는 일은 common/skills.cjs, 화면 통로는 main/skillsMain.cjs
  rhwp-studio/ 앱에 포함한 rhwp 화면·WASM·글꼴과 빌드 지문
  rhwp-core/   Node·Studio가 함께 쓰는 패치한 코어 패키지와 재현 지문
  rhwp-sdk/    같은 출처의 MessageChannel로 rhwp를 제어하는 SDK
  renderer/    화면 (React, HWPX rhwp + DOCX ProseMirror)
    App.jsx              탭 하나: 도구 막대·문서·AI 패널·상태 줄, AI 부탁 처리
    rhwp/adapter.js      HWPX AI 왕복, 저장 검사, 수동/AI 편집 기록과 취소·복구
    save.js              저장한 snapshot과 현재 편집 중인 문서의 변경 번호 확인
    editor/schema.js     편집기 문서 모양 (문단·표·글자 모양·개체, DOCX 감싸개)
    editor/formats.js    형식별 짝: 변환·CSS·용지·그림·개체 화면·덧붙이기
    editor/editor.js     편집기, 저장 바이트, AI 명령 실행(runAi)
    editor/plugins.js    쪽 나누어 보기, AI가 고친 곳 표시, 누름틀 안내, 찾기
    editor/hwpx/         HWPX ↔ 편집기(convert), header → CSS, 개체 화면
    editor/docx/         DOCX ↔ 편집기(convert), 모양 → CSS, 개체 화면, 목록 번호 덧붙이기
```

## 표기

- HWPX는 국가표준 KS X 6101(OWPML) 개방형 문서 형식입니다.
- 본 제품은 한글과컴퓨터의 한글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
- '한글', '한컴', 'HWP', 'HWPX'는 주식회사 한글과컴퓨터의 등록 상표입니다. wedocs는 한글과컴퓨터와 제휴·후원·승인 관계가 없는 독립 제품입니다.
- 옛 HWP 변환과 기본 HWPX 편집 화면은 오픈소스 [rhwp](https://github.com/edwardkim/rhwp)(`@rhwp/core`·rhwp-studio·SDK, MIT)를 사용합니다. HWPX AI 명령과 DOCX 엔진은 이 저장소에서 관리합니다.
- DOCX는 ECMA-376(Office Open XML) 형식입니다. Microsoft Word는 Microsoft Corporation의 상표이며, wedocs는 Microsoft와 제휴·후원·승인 관계가 없습니다.

## 데이터는 어디로 가나

설치판은 문서를 위니브 서버로 보내지 않고, 사용 통계나 오류 보고도 보내지 않습니다. 인터넷을 쓰는 때는 다음뿐입니다.

- 링크를 눌러 브라우저로 열 때

Claude나 ChatGPT 같은 AI를 연결하면, AI가 읽은 내용은 그 AI 회사로 전달됩니다. 연결하지 않으면 가지 않습니다.

웹판은 방문 수를 세려고 페이지 주소만 위니브로 보냅니다. 문서 내용과 파일 이름은 보내지 않습니다.

## 라이선스

[MIT](LICENSE)입니다. 개인과 회사 모두 무료로 쓰고, 고치고, 나눠 줄 수 있습니다.

함께 들어간 라이브러리·글꼴·프로그램에는 각자의 라이선스가 적용됩니다: [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).
`wedocs`·`WENIV` 이름과 로고는 MIT에 포함되지 않습니다. 고친 판을 나눠 줄 때는 다른 이름을 써 주세요.
