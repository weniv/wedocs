// 기본 도구 상자: 한글의 큰 아이콘 줄처럼 자주 여는 창·넣기를 이름과 함께 보인다. 그 아래 도구 막대(Toolbar)가 한글의 서식 도구 상자다.
// 보기 → 기본 도구 상자(Ctrl+F1)나 막대 오른쪽 ⌃ 단추로 접고 편다 (App이 localStorage에 기억한다).
// 한글 문서(rhwp)에만 있는 기능은 Word 문서에서 숨기지 않고 흐리게 둔다 (메뉴와 같은 약속).
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Icon from "./Icon.jsx";
import { TablePicker, ToolPopover } from "./Toolbar.jsx";

// [아이콘, 이름, 명령, 단축키, 한글 문서 전용]
// 아래 도구 막대에도 같은 이름의 단추(표▾·그림)가 있어 화면 읽기 이름이 겹치지 않게 따로 준다 (보이는 이름을 품는다)
const SPOKEN = { "insert:table": "표 만들기", "insert:image": "그림 넣기", "insert:chart": "그래프 넣기" };
const GROUPS = [
  { id: "edit", label: "편집", items: [
    ["scissors", "잘라내기", "edit:cut", "Ctrl+X"],
    ["document-duplicate", "복사", "edit:copy", "Ctrl+C"],
    ["clipboard", "붙여넣기", "edit:paste", "Ctrl+V"],
    ["paint-brush", "모양 복사", "edit:formatCopy", "Alt+C", true],
  ] },
  { id: "format", label: "서식", items: [
    ["text-size", "글자 모양", "format:charShape", "Alt+L"],
    ["bars-3-bottom-left", "문단 모양", "format:paraShape", "Alt+T"],
    ["swatch", "스타일", "format:styleDialog", "F6", true],
    ["numbered-list", "문단 번호", "format:numberShape", "", true],
  ] },
  { id: "insert", label: "입력", items: [
    ["table-cells", "표", "insert:table", ""],
    ["photo", "그림", "insert:image", ""],
    ["chart-bar", "그래프", "insert:chart", ""],
    ["rectangle-group", "글상자", "insert:textbox", "", true],
    ["variable", "수식", "insert:equation", "", true],
    ["language", "문자표", "insert:symbols", "Alt+F10", true],
    ["link", "하이퍼링크", "insert:hyperlink", "", true],
    ["chat-bubble-bottom-center-text", "각주", "insert:footnote", "", true],
  ] },
  { id: "page", label: "쪽", items: [
    ["document", "편집 용지", "page:setup", "", true],
    ["page-break", "쪽 나누기", "insert:pageBreak", "Ctrl+Enter"],
    ["bars-arrow-up", "머리말", "page:header-create", "", true],
    ["bars-arrow-down", "꼬리말", "page:footer-create", "", true],
    ["hashtag", "쪽 번호", "page:insert-field-pagenum", "", true],
    ["view-columns", "다단", "page:columns", "Ctrl+Alt+Enter", true],
  ] },
  { id: "tools", label: "도구", items: [
    ["magnifying-glass", "찾아 바꾸기", "edit:replace", "Ctrl+H"],
    ["pencil-square", "누름틀 채우기", "edit:fillFields", ""],
    ["printer", "인쇄", "print", "Ctrl+P"],
    ["document-arrow-down", "PDF", "exportPdf", ""],
  ] },
];
// 커서가 표 안에 있을 때만 보이는 표 도구 (한글의 표 탭처럼)
const TABLE_GROUP = { id: "table", label: "표", items: [
  ["table-cells", "셀 테두리/배경", "table:border-each", "L"],
  ["cog-6-tooth", "표/셀 속성", "table:props", "P"],
  ["cells-merge", "셀 합치기", "table:merge", "M"],
  ["cells-split", "셀 나누기", "table:split", "S"],
  ["row-below", "줄 넣기", "table:rowAfter", "Ctrl+Enter"],
  ["row-delete", "줄 지우기", "table:deleteRow", "Ctrl+Backspace"],
] };

// 도구 상자가 글 영역을 밀지 않게 폭만 잰다. 막대 자신을 늘렸다 줄이며 재면 그 사이 문서가 위아래로 흔들려,
// 표 칸을 누르고 떼는 동안 커서가 다른 줄로 갔다. 그래서 자리를 차지하지 않는 사본으로 잰다.
const measure = (element) => {
  const probe = element.cloneNode(true);
  probe.classList.add("is-measuring");
  probe.inert = true;
  probe.setAttribute("aria-hidden", "true");
  const groups = [...probe.children].filter((child) => child.classList.contains("toolbox-group"));
  for (const group of groups) group.hidden = false;
  element.parentElement.append(probe);
  const widths = () => {
    const style = getComputedStyle(probe), padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    const sum = (list) => list.reduce((total, group) => total + group.getBoundingClientRect().width, padding);
    return { text: sum(groups.filter((group) => !group.classList.contains("is-context"))), table: sum(groups) };
  };
  probe.dataset.compact = "false";
  const named = widths();
  probe.dataset.compact = "true";
  const icons = widths();
  probe.remove();
  return { named, icons };
};

// 창을 띄우지 않고 바로 끝나는 명령: 누른 뒤 문서로 초점을 돌려 이어 쓴다 (창을 여는 명령은 그 창이 초점을 갖는다)
const BACK_TO_DOCUMENT = new Set(["edit:cut", "edit:copy", "edit:paste", "edit:formatCopy", "insert:pageBreak", "table:merge", "table:rowAfter", "table:deleteRow",
  "page:header-create", "page:footer-create", "page:insert-field-pagenum"]);

const ToolBox = ({ editor, look, onCommand }) => {
  // '표'는 한글의 표 단추처럼 바로 아래에 크기 고르기 칸을 띄운다 (명령만 보내면 rhwp가 단추 자리를 몰라 문서 한가운데에 띄웠다)
  const [tableAnchor, setTableAnchor] = useState(null);
  useEffect(() => setTableAnchor(null), [editor]);
  const run = (command, value) => Promise.resolve(onCommand(command, value)).then(() => { if (BACK_TO_DOCUMENT.has(command)) editor?.focus(); }).catch(() => {});
  const ready = !!editor && !!look;
  const rhwp = editor?.engine === "rhwp";
  const state = look || {};
  const inTable = !!state.inTable;
  // 이름까지 다 들어가지 않으면(좁은 창, 표 도구가 더해질 때) 아이콘만 보인다. 잘려 숨은 단추가 생기지 않게 실제 폭을 잰다.
  // 높이는 창 폭으로만 정한다: 커서가 표를 드나들 때 높이가 바뀌면 문서가 밀려, 누른 칸이 아니라 위아래 칸에 커서가 간다.
  //   data-compact 이름을 숨긴다 / data-tall 이름을 숨겨도 높이는 그대로 둔다 / data-scroll 표 도구가 넘칠 폭이라 막대 자리를 늘 비워 둔다
  // data-*는 React가 다루지 않는 속성이라 다시 그려도 지워지지 않는다
  const ref = useRef(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const fit = () => {
      const { named, icons } = measure(element), room = element.clientWidth + 1;
      element.dataset.compact = String((inTable ? named.table : named.text) > room);
      element.dataset.tall = String(named.text <= room);
      element.dataset.scroll = icons.table <= room ? "none" : (inTable ? icons.table : icons.text) > room ? "on" : "reserved";
    };
    fit();
    // 글꼴이 늦게 오면 이름 폭이 달라진다
    let live = true;
    document.fonts?.ready.then(() => { if (live) fit(); });
    // 막대 자신이 아니라 앱 틀의 폭을 지켜본다 (막대 높이는 fit이 바꾸므로 스스로를 다시 부른다)
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(fit) : null;
    observer?.observe(element.parentElement);
    return () => { live = false; observer?.disconnect(); };
  }, [inTable, rhwp]);
  const disabled = (command, only) => {
    if (!ready) return true;
    if (only && !rhwp) return true;
    if (command === "table:merge") return !state.cellBlock;
    if (command === "table:split") return !state.merged && !rhwp;
    return false;
  };
  return <div ref={ref} className="toolbox" role="toolbar" aria-label="기본 도구 상자">
    {[...GROUPS, TABLE_GROUP].map((group, index) => <div key={group.id} className={`toolbox-group${group === TABLE_GROUP ? " is-context" : ""}`} role="group" aria-label={group.label}
      hidden={group === TABLE_GROUP && !inTable}>
      {index > 0 && <span className="toolbox-divider" aria-hidden="true" />}
      {group.items.map(([icon, label, command, keys, only]) => {
        const off = disabled(command, only);
        const title = `${label}${keys ? ` (${keys})` : ""}${only && !rhwp ? " · 한글 문서에서 쓸 수 있어요" : ""}`;
        return <button key={command} type="button" className="toolbox-button" disabled={off} title={title} aria-label={SPOKEN[command] || label} data-command={command}
          aria-haspopup={command === "insert:table" ? "dialog" : undefined} aria-expanded={command === "insert:table" ? !!tableAnchor : undefined}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            if (command !== "insert:table") return run(command);
            const button = event.currentTarget;
            setTableAnchor((current) => current === button ? null : button);
          }}>
          <Icon name={icon} size="22px" /><span>{label}</span>
        </button>;
      })}
    </div>)}
    {tableAnchor && <ToolPopover anchor={tableAnchor} label="표 만들기" onClose={() => setTableAnchor(null)} className="tb-table-menu">
      <TablePicker disabled={state.inTable && rhwp} onPick={(rows, cols) => { setTableAnchor(null); run("insert:table", { rows, cols }); }}
        onDetail={rhwp ? () => { setTableAnchor(null); run("insert:table"); } : undefined} />
    </ToolPopover>}
  </div>;
};

export default ToolBox;
