// HWPX 화면 배치 정보: 스키마 속성에 없는 것(표 바깥 여백·자리, 칸 안 여백, 탭 너비, 쪽 나눔 자리)을 XML에서 읽어
// 편집기 노드 정보(nodeHints, plugins.js)로 붙인다. 저장할 XML은 건드리지 않는다.
// 길이는 HWPUNIT(1/100 pt).
import { child, elements } from "../../../common/xml.js";
import { tableGrid } from "../../../hwpx/text.js";
import { pt } from "../styles.js";

const num = (value, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

/** 한글은 음수를 부호 없는 32비트로 쓸 때가 있다 (4294967295 = -1: 정하지 않음, 4294966433 = -863) */
export const signed = (value, fallback = 0) => {
  const parsed = num(value, fallback);
  return parsed > 2147483647 ? parsed - 4294967296 : parsed;
};

const box = (el) => ({ left: signed(el?.attrs.left), right: signed(el?.attrs.right), top: signed(el?.attrs.top), bottom: signed(el?.attrs.bottom) });

/** 문단의 줄 배치 (한글이 계산해 둔 hp:lineseg) */
export const linesegs = (p) => elements(child(p, "hp:linesegarray"), "hp:lineseg");

/** 한글이 이 문단에서 새 쪽(또는 새 단)을 시작했는지: 첫 줄의 세로 자리가 0 */
export const startsPage = (p) => {
  const first = linesegs(p)[0];
  return !!first && first.attrs.vertpos === "0";
};

// 한글 기본 칸 안 여백 (app.css의 td 기본 padding과 같다)
const DEFAULT_CELL_MARGIN = { left: 510, right: 510, top: 141, bottom: 141 };

/** 칸 안 여백 { top, right, bottom, left }: 칸이 따로 정했으면(hasMargin) 칸 것, 아니면 표 것. 한글 기본이면 null */
export const cellPadding = (tbl, tc) => {
  const table = child(tbl, "hp:inMargin") ? box(child(tbl, "hp:inMargin")) : DEFAULT_CELL_MARGIN;
  const own = tc.attrs.hasMargin === "1" ? box(child(tc, "hp:cellMargin")) : table;
  // 칸 여백이 음수(정하지 않음)인 쪽은 표 여백을 쓴다
  const side = (key) => (own[key] >= 0 ? own[key] : Math.max(0, table[key]));
  const margin = { top: side("top"), right: side("right"), bottom: side("bottom"), left: side("left") };
  return samePadding(margin, DEFAULT_CELL_MARGIN) ? null : margin;
};

/** 두 칸 안 여백이 같은지 (null은 한글 기본) */
export const samePadding = (a, b) => {
  const x = a || DEFAULT_CELL_MARGIN;
  const y = b || DEFAULT_CELL_MARGIN;
  return x.top === y.top && x.right === y.right && x.bottom === y.bottom && x.left === y.left;
};

/** 칸 안 여백 CSS (글상자 속 표처럼 편집기 노드가 아닌 곳). 한글 기본이면 null */
export const cellPaddingStyle = (tbl, tc) => {
  const margin = cellPadding(tbl, tc);
  return margin ? `padding:${pt(margin.top)} ${pt(margin.right)} ${pt(margin.bottom)} ${pt(margin.left)}` : null;
};

/** 칸 안 글 너비 (HWPUNIT): 칸 너비에서 칸 안 여백을 뺀다 */
export const cellInnerWidth = (tbl, tc) => {
  const width = num(child(tc, "hp:cellSz")?.attrs.width);
  const table = child(tbl, "hp:inMargin") ? box(child(tbl, "hp:inMargin")) : DEFAULT_CELL_MARGIN;
  const own = tc.attrs.hasMargin === "1" ? box(child(tc, "hp:cellMargin")) : table;
  const side = (key) => (own[key] >= 0 ? own[key] : Math.max(0, table[key]));
  return Math.max(0, width - side("left") - side("right"));
};

/** 글자처럼 놓인 표인지 */
export const inlineTable = (tbl) => child(tbl, "hp:pos")?.attrs.treatAsChar === "1";

/** 표가 차지하는 너비 (바깥 여백 포함, HWPUNIT) */
export const tableOuterWidth = (tbl) => {
  const outer = box(child(tbl, "hp:outMargin"));
  return num(child(tbl, "hp:sz")?.attrs.width) + Math.max(0, outer.left) + Math.max(0, outer.right);
};

/**
 * 표 문단에 든 표의 바깥 여백과 가로 자리.
 * 글자처럼 놓인 표(treatAsChar)는 문단 줄 하나를 차지한다: 위에 문단 위 간격 + 바깥 여백, 아래에 바깥 여백 + 줄 간격 + 문단 아래 간격.
 * 문단 기준으로 놓인 표는 세로 자리(vertOffset)만큼 내리고 가로 자리(horzAlign·horzOffset)를 따른다.
 * 이 표는 문단 줄과 별도로 떠 있으므로 앵커 문단의 위·아래 간격을 표 바깥에 다시 더하지 않는다.
 * @returns {{ top, bottom, before, spacing, horizontal: string[] }} top·bottom·before(문단 위 간격)·spacing(bottom에 든 줄 간격)은 HWPUNIT
 */
export const tablePlacement = (tbl, { paraPr, lineseg, first, last }) => {
  const pos = child(tbl, "hp:pos");
  const outer = Object.fromEntries(Object.entries(box(child(tbl, "hp:outMargin"))).map(([side, value]) => [side, Math.max(0, value)]));
  const inline = pos?.attrs.treatAsChar === "1";
  const prev = first ? num(paraPr?.prev) : 0;
  const next = last ? num(paraPr?.next) : 0;
  const horizontal = [];
  if (inline) {
    const align = paraPr?.align || "JUSTIFY";
    if (align === "CENTER") horizontal.push("margin-left:auto", "margin-right:auto");
    else if (align === "RIGHT") horizontal.push("margin-left:auto", `margin-right:${pt(num(paraPr?.right) + outer.right)}`);
    else horizontal.push(`margin-left:${pt(num(paraPr?.left) + Math.max(0, num(paraPr?.indent)) + outer.left)}`);
    return { top: prev + outer.top, bottom: outer.bottom + num(lineseg?.attrs.spacing) + next, before: prev, spacing: num(lineseg?.attrs.spacing), horizontal };
  }
  const align = (pos?.attrs.horzAlign || "LEFT").toUpperCase();
  const offset = signed(pos?.attrs.horzOffset);
  const base = (pos?.attrs.horzRelTo || "COLUMN").toUpperCase() === "PARA" ? num(paraPr?.left) : 0;
  if (align === "CENTER") horizontal.push("margin-left:auto", "margin-right:auto");
  else if (align === "RIGHT" || align === "OUTSIDE") horizontal.push("margin-left:auto", `margin-right:${pt(offset)}`);
  else if (base + offset) horizontal.push(`margin-left:${pt(base + offset)}`);
  const down = (pos?.attrs.vertRelTo || "PARA").toUpperCase() === "PARA" ? Math.max(0, signed(pos?.attrs.vertOffset)) : 0;
  return { top: down + outer.top, bottom: outer.bottom, before: 0, spacing: 0, horizontal };
};

/**
 * 쪽 번호 설정 (hp:ctrl 안): 쪽 번호 자리(pageNum), 새 번호(newNum), 이 쪽 감추기(pageHiding)
 * @returns {{ pageNumber?, pageNumberStart?, hidePageNumber? }}
 */
export const pageNumbering = (ctrl) => {
  const hint = {};
  const pageNum = child(ctrl, "hp:pageNum");
  if (pageNum && pageNum.attrs.pos && pageNum.attrs.pos !== "NONE") hint.pageNumber = { pos: pageNum.attrs.pos, format: pageNum.attrs.formatType || "DIGIT", side: pageNum.attrs.sideChar || "" };
  const newNum = child(ctrl, "hp:newNum");
  if (newNum && (newNum.attrs.numType || "PAGE") === "PAGE") hint.pageNumberStart = num(newNum.attrs.num, 1);
  const hiding = child(ctrl, "hp:pageHiding");
  if (hiding?.attrs.hidePageNum === "1") hint.hidePageNumber = true;
  return hint;
};

// 쪽 경계에서 표 나누기 (hp:tbl pageBreak). 한글로 확인한 뜻: CELL은 칸 안에서 줄 단위로 나누고(편집기 "table"),
// TABLE은 행 사이에서만 나누며(행을 통째로 넘김, 편집기 "cell"), NONE은 나누지 않는다
const SPLIT = { CELL: "table", TABLE: "cell", NONE: "none" };

/**
 * 표의 열 너비 (HWPUNIT). 한 칸짜리 칸의 너비(cellSz)로 정하고, 합친 칸에서 하나만 모르는 열은 나머지로 채운다.
 * 고정 표 배치(table-layout: fixed)는 첫 행 칸 너비로 열을 나누므로 첫 행에 합친 칸이 있으면(제목 행 등) 열이 고르게
 * 나뉘어 버린다. 그래서 화면에서는 이 너비로 보이지 않는 첫 행을 따로 그린다 (plugins.js columns 정보).
 */
export const tableColumns = (tbl) => {
  const grid = tableGrid(tbl);
  const count = grid.colCount;
  if (count < 2) return null;
  const widths = new Array(count).fill(null);
  const cells = grid.rows.flatMap((row) => row.cells).map((cell) => ({ col: cell.col, span: cell.colSpan, width: num(child(cell.tc, "hp:cellSz")?.attrs.width) }));
  for (const cell of cells) if (cell.span === 1 && cell.width && widths[cell.col] === null) widths[cell.col] = cell.width;
  for (let round = 0; round < count; round += 1) {
    let progress = false;
    for (const cell of cells) {
      if (cell.span < 2 || !cell.width) continue;
      const span = widths.slice(cell.col, cell.col + cell.span);
      const unknown = span.map((width, i) => (width === null ? cell.col + i : -1)).filter((i) => i >= 0);
      if (unknown.length !== 1) continue;
      widths[unknown[0]] = Math.max(0, cell.width - span.reduce((sum, width) => sum + (width || 0), 0));
      progress = true;
    }
    if (!progress) break;
  }
  const known = widths.reduce((sum, width) => sum + (width || 0), 0);
  const missing = widths.filter((width) => width === null).length;
  if (missing) {
    const rest = Math.max(0, num(child(tbl, "hp:sz")?.attrs.width) - known) / missing;
    for (let i = 0; i < count; i += 1) if (widths[i] === null) widths[i] = rest;
  }
  return widths;
};

/** 표 정보: 쪽 나눔 방식, 제목 행 되풀이, 열 너비(pt) */
export const tableHint = (tbl) => {
  const hint = { split: SPLIT[tbl.attrs.pageBreak] || "table", repeatHeader: tbl.attrs.repeatHeader === "1" };
  const columns = tableColumns(tbl);
  if (columns) hint.columns = columns.map((width) => Math.round(width) / 100);
  return hint;
};

// 탭 채움 선 (hp:tab leader): 1 실선, 2 파선, 3 점선, 4 일점쇄선 …
const LEADERS = { 1: "solid", 2: "dash", 3: "dot", 4: "dash", 5: "dash", 6: "dot" };

/** 탭: 한글이 계산해 둔 너비와 채움 선. type 2는 오른쪽 탭 */
export const tabHint = (el) => {
  const width = num(el?.attrs.width);
  if (!width) return null;
  const leader = LEADERS[el.attrs.leader];
  return { style: `width:${pt(width)}`, class: `hwp-tab-fixed${leader ? ` hwp-tab-leader-${leader}` : ""}${el.attrs.type === "2" ? " hwp-tab-right" : ""}` };
};

/** 한 줄짜리 문단에 채움 선 있는 오른쪽 탭이 있으면 (차례 등) 탭이 남은 너비를 채우게 한다 */
export const rightTabLine = (p, items) => linesegs(p).length === 1 && items.some((item) => item.type === "inline" && item.el.name === "hp:tab" && item.el.attrs.type === "2");

/**
 * 문단 기준으로 놓이고 글 위아래로 자리를 차지하는 개체(표·그림)가 첫 줄 아래에 놓였으면(vertOffset > 0) 글 뒤로 옮겨
 * 한글처럼 글 다음에 보이게 한다. 저장할 때는 고친 문단만 이 차례로 다시 쓴다 (기준 문단은 그대로라 한글 화면은 같다).
 */
export const floatingBelow = (el) => {
  if (el.name !== "hp:tbl" && el.name !== "hp:pic") return false;
  const pos = child(el, "hp:pos");
  if (!pos || pos.attrs.treatAsChar === "1") return false;
  const wrap = el.attrs.textWrap || "TOP_AND_BOTTOM";
  return wrap === "TOP_AND_BOTTOM" && (pos.attrs.vertRelTo || "PARA") === "PARA" && signed(pos.attrs.vertOffset) > 0;
};
