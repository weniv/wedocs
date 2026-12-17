// 서식 명령 (도구 막대·단축키). 글자 모양·문단 모양은 header에 같은 모양을 찾거나 새로 더해 그 id를 붙인다.
import { TextSelection } from "prosemirror-state";
import { splitBlockAs } from "prosemirror-commands";
import { CellSelection } from "prosemirror-tables";
import { schema, cpOf, firstCp } from "./schema.js";

const cpMark = (id) => schema.marks.cp.create({ id: String(id) });

/**
 * 선택한 범위마다 nodesBetween. 표에서 칸 여러 개를 고르면(CellSelection) 범위가 칸마다 따로라
 * selection.from~to만 보면 첫 칸만 돈다.
 */
const eachRange = (state, visit) => {
  for (const range of state.selection.ranges) state.doc.nodesBetween(range.$from.pos, range.$to.pos, (node, pos, parent) => visit(node, pos, parent, range.$from.pos, range.$to.pos));
};

/** 글자의 지금 글자 모양 id (선택이 비었으면 커서 자리) */
export const currentCp = (state) => {
  const { $from, empty } = state.selection;
  if (empty) {
    const stored = state.storedMarks && cpOf(state.storedMarks);
    if (stored) return stored;
    const before = $from.nodeBefore;
    if (before?.isText) return cpOf(before.marks) ?? $from.parent.attrs.emptyCp;
    const after = $from.nodeAfter;
    if (after?.isText) return cpOf(after.marks) ?? $from.parent.attrs.emptyCp;
    return firstCp($from.parent) ?? $from.parent.attrs.emptyCp ?? "0";
  }
  let found = null;
  eachRange(state, (node) => {
    if (found === null && node.isText) found = cpOf(node.marks);
    return found === null;
  });
  return found ?? $from.parent.attrs.emptyCp ?? "0";
};

/** 선택한 글 조각마다 fn(charPr id) → 새 id 를 적용한다 */
const mapSelectionCp = (state, dispatch, change) => {
  if (state.selection.empty) {
    const next = change(currentCp(state));
    dispatch?.(state.tr.setStoredMarks([cpMark(next)]));
    return true;
  }
  const tr = state.tr;
  eachRange(state, (node, pos, parent, from, to) => {
    if (!node.isText) return true;
    const start = Math.max(from, pos);
    const end = Math.min(to, pos + node.nodeSize);
    const current = cpOf(node.marks) ?? parent?.attrs.emptyCp ?? "0";
    const next = String(change(current));
    if (next !== String(current)) tr.addMark(start, end, cpMark(next));
    return false;
  });
  // 비어 있는 문단도 다음 글자의 모양을 따라가게
  eachRange(state, (node, pos) => {
    if (node.isTextblock && node.content.size === 0) tr.setNodeMarkup(pos, null, { ...node.attrs, emptyCp: String(change(node.attrs.emptyCp)), orig: null });
    return !node.isTextblock;
  });
  if (tr.docChanged) dispatch?.(tr.scrollIntoView());
  return true;
};

/** 선택한 글이 모두 이 모양인지 (굵게 등) */
export const selectionHas = (state, header, flag) => {
  if (state.selection.empty) return !!header.charPr(currentCp(state))?.[flag];
  let all = true;
  let any = false;
  eachRange(state, (node, _pos, parent) => {
    if (!node.isText) return true;
    any = true;
    if (!header.charPr(cpOf(node.marks) ?? parent?.attrs.emptyCp ?? "0")?.[flag]) all = false;
    return false;
  });
  return any && all;
};

/** 굵게·기울임·밑줄·취소선 켜고 끄기 */
export const toggleFlag = (header, flag) => (state, dispatch) => {
  const on = !selectionHas(state, header, flag);
  return mapSelectionCp(state, dispatch, (id) => header.ensureCharPr(id, { [flag]: on }));
};

/** 형광펜: 고른 글이 모두 칠해져 있으면 지우고, 아니면 color로 칠한다 */
export const HIGHLIGHT = "#FFFF00";
export const toggleHighlight = (header, color = HIGHLIGHT) => (state, dispatch) => {
  const on = !selectionHas(state, header, "shadeColor");
  return mapSelectionCp(state, dispatch, (id) => header.ensureCharPr(id, { shade: on ? color : null }));
};

/** 위 첨자·아래 첨자 (하나를 켜면 다른 하나는 꺼진다) */
export const toggleScript = (header, flag) => (state, dispatch) => {
  const on = !selectionHas(state, header, flag);
  return mapSelectionCp(state, dispatch, (id) => header.ensureCharPr(id, on ? { [flag]: true } : { supscript: false, subscript: false }));
};

/** 글자 모양 바꾸기 (크기·색·글꼴 등) */
export const setCharStyle = (header, patch) => (state, dispatch) => mapSelectionCp(state, dispatch, (id) => header.ensureCharPr(id, patch));

/** 글자 크기 키우기·줄이기 (pt 단위) */
export const growFont = (header, step) => (state, dispatch) =>
  mapSelectionCp(state, dispatch, (id) => {
    const size = header.charPr(id)?.size || 10;
    return header.ensureCharPr(id, { size: Math.max(1, Math.min(200, size + step)) });
  });

/** 선택이 걸친 문단마다 */
const eachParagraph = (state, fn) => {
  const seen = new Set();
  eachRange(state, (node, pos) => {
    if (node.type.name === "paragraph") {
      if (seen.has(pos)) return false;
      seen.add(pos);
      fn(node, pos);
      return false;
    }
    return true;
  });
};

/** 문단 모양 바꾸기 */
export const setParaStyle = (header, patchOrFn) => (state, dispatch) => {
  const tr = state.tr;
  eachParagraph(state, (node, pos) => {
    const patch = typeof patchOrFn === "function" ? patchOrFn(header.paraPr(node.attrs.paraPr)) : patchOrFn;
    if (!patch) return;
    const next = String(header.ensureParaPr(node.attrs.paraPr, patch));
    if (next !== String(node.attrs.paraPr)) tr.setNodeMarkup(pos, null, { ...node.attrs, paraPr: next });
  });
  if (tr.docChanged) dispatch?.(tr);
  return true;
};

export const ALIGNS = { left: "LEFT", center: "CENTER", right: "RIGHT", justify: "JUSTIFY", distribute: "DISTRIBUTE" };
export const setAlign = (header, align) => setParaStyle(header, { align: ALIGNS[align] || align });

/** 들여쓰기 (왼쪽 여백 ±10pt) */
export const indent = (header, step) => setParaStyle(header, (paraPr) => ({ left: Math.max(0, (paraPr?.left || 0) + step * 1000) }));

/** 줄 간격 (%) */
export const setLineSpacing = (header, percent) => setParaStyle(header, { lineSpacing: percent });

// 목록: AI가 넣는 목록(hwpx/ops.js)과 같이 문단 앞 기호 글자와 내어쓰기로 만든다 (HWPX·DOCX 모두 그대로 열린다)
const LIST_INDENT = 1200;
const LIST_MARKERS = { bullet: /^• /, number: /^\d{1,3}\. / };
// 문단 첫 글 토막이 기호로 시작할 때만 목록으로 본다 (앞에 필드 시작 같은 개체가 있으면 건드리지 않는다)
const markerOf = (node) => {
  const first = node.firstChild;
  if (!first?.isText) return null;
  return Object.entries(LIST_MARKERS).find(([, pattern]) => pattern.test(first.text))?.[0] ?? null;
};

/** 지금 문단의 목록 종류 ("bullet" | "number" | null) */
export const listKind = (state) => {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth >= 0; depth -= 1) if ($from.node(depth).type.name === "paragraph") return markerOf($from.node(depth));
  return null;
};

/** 글머리표·번호 목록 켜고 끄기. 고른 문단이 모두 그 목록이면 기호를 지운다 */
export const toggleList = (header, kind) => (state, dispatch) => {
  const paragraphs = [];
  eachParagraph(state, (node, pos) => paragraphs.push({ node, pos }));
  if (!paragraphs.length) return false;
  const off = paragraphs.every(({ node }) => markerOf(node) === kind);
  const tr = state.tr;
  paragraphs.forEach(({ node, pos }, index) => {
    const start = tr.mapping.map(pos) + 1;
    const current = markerOf(node);
    if (current) {
      const length = node.firstChild.text.match(LIST_MARKERS[current])[0].length;
      tr.delete(start, start + length);
    }
    const paraPr = header.paraPr(node.attrs.paraPr);
    const left = paraPr?.left || 0;
    if (!off) {
      const marker = kind === "bullet" ? "• " : `${index + 1}. `;
      tr.insert(start, schema.text(marker, [cpMark(firstCp(node) ?? node.attrs.emptyCp ?? "0")]));
    }
    // 기호를 처음 붙일 때만 내어쓰기를 더하고, 지울 때 되돌린다 (다른 목록으로 바꿀 때는 그대로)
    const patch = off ? { left: Math.max(0, left - LIST_INDENT), indent: 0 } : current ? null : { left: left + LIST_INDENT, indent: -LIST_INDENT };
    if (patch) {
      const next = String(header.ensureParaPr(node.attrs.paraPr, patch));
      if (next !== String(node.attrs.paraPr)) tr.setNodeMarkup(tr.mapping.map(pos), null, { ...tr.doc.nodeAt(tr.mapping.map(pos)).attrs, paraPr: next, orig: null });
    }
  });
  if (tr.docChanged) dispatch?.(tr.scrollIntoView());
  return true;
};

/** 스타일 적용: 문단 모양과 글자 모양을 스타일 것으로 */
export const applyStyle = (header, styleId) => (state, dispatch) => {
  const style = header.style(styleId);
  if (!style) return false;
  const tr = state.tr;
  eachParagraph(state, (node, pos) => {
    tr.setNodeMarkup(pos, null, { ...node.attrs, style: String(style.id), paraPr: String(style.paraPr), emptyCp: String(style.charPr) });
    tr.removeMark(pos + 1, pos + node.nodeSize - 1, schema.marks.cp);
    tr.addMark(pos + 1, pos + node.nodeSize - 1, cpMark(style.charPr));
  });
  dispatch?.(tr.scrollIntoView());
  return true;
};

/** Enter: 문단을 나눈다. 새 문단은 지금 문단의 모양을 이어받는다 */
export const splitParagraph = splitBlockAs((node) =>
  node.type.name === "paragraph"
    ? { type: node.type, attrs: { ...node.attrs, orig: null, pageBreak: false, columnBreak: false, extra: { ...(node.attrs.extra || {}), id: "0" } } }
    : null
);

/** Ctrl+Enter: 쪽 나누기 (커서 뒤 글이 다음 쪽에서 시작) */
export const pageBreak = (state, dispatch) =>
  splitParagraph(
    state,
    dispatch &&
      ((tr) => {
        const $pos = tr.selection.$from;
        tr.setNodeMarkup($pos.before(), null, { ...$pos.parent.attrs, pageBreak: true, orig: null });
        dispatch(tr.scrollIntoView());
      })
  );

/** Shift+Enter: 줄 바꿈 (문단은 그대로) */
export const lineBreak = (state, dispatch) => {
  const cp = currentCp(state);
  dispatch?.(state.tr.replaceSelectionWith(schema.nodes.br.create({ cp })).scrollIntoView());
  return true;
};

/** Tab: 탭 문자 (표 안에서는 다음 칸 — 표 단축키가 먼저 받는다) */
export const insertTab = (state, dispatch) => {
  const cp = currentCp(state);
  dispatch?.(state.tr.replaceSelectionWith(schema.nodes.tab.create({ cp })).scrollIntoView());
  return true;
};

// 칸 안 여백 (HWPUNIT = 1/100pt, 1mm ≈ 283). 한글 기본은 위아래 0.5mm, 좌우 1.8mm
const mm = (value) => Math.round((value * 7200) / 25.4);
export const CELL_PADDINGS = {
  normal: { top: 141, bottom: 141, left: 510, right: 510 },
  roomy: { top: mm(1.5), bottom: mm(1.5), left: mm(2.5), right: mm(2.5) },
  wide: { top: mm(3), bottom: mm(3), left: mm(3.5), right: mm(3.5) },
};

/** 칸 안 여백 바꾸기: 칸 여러 개를 골랐으면 그 칸들, 아니면 커서가 든 표의 모든 칸 */
export const setCellPadding = (padding) => (state, dispatch) => {
  const cells = [];
  if (state.selection instanceof CellSelection) state.selection.forEachCell((_node, pos) => cells.push(pos));
  else {
    const { $from } = state.selection;
    let depth = $from.depth;
    while (depth > 0 && $from.node(depth).type.spec.tableRole !== "table") depth -= 1;
    if (depth === 0) return false;
    const tablePos = $from.before(depth);
    $from.node(depth).forEach((row, rowOffset) => row.forEach((_cell, cellOffset) => cells.push(tablePos + 1 + rowOffset + 1 + cellOffset)));
  }
  if (!cells.length) return false;
  const tr = state.tr;
  for (const pos of cells) {
    const node = tr.doc.nodeAt(pos);
    if (node) tr.setNodeMarkup(pos, null, { ...node.attrs, padding: { ...padding } });
  }
  dispatch?.(tr);
  return true;
};

/**
 * 표 넣기 (rows × cols). 너비는 본문 폭에 맞추고 가는 실선 테두리.
 * @param {{ header, bodyWidth: number }} context
 */
export const insertTable = (context, rows, cols) => (state, dispatch) => {
  const { header, bodyWidth } = context;
  const border = String(header.ensureBorderFill({ border: "SOLID", width: "0.12 mm" }));
  const width = Math.max(2000, bodyWidth - 566);
  const cellWidth = Math.floor(width / cols);
  const $from = state.selection.$from;
  const para = $from.parent.type.name === "paragraph" ? $from.parent : null;
  const cp = currentCp(state);
  const paraPr = para ? String(header.ensureParaPr(para.attrs.paraPr, { indent: 0, left: 0, right: 0, prev: 0, next: 0 })) : "0";
  const sec = $from.node(1)?.attrs.sec ?? 0;
  const cell = () =>
    schema.nodes.table_cell.create({ width: cellWidth, borderFill: border, height: 282 }, schema.nodes.paragraph.create({ paraPr, emptyCp: cp, style: para?.attrs.style ?? "0", sec }));
  const table = schema.nodes.table.create(
    { width, borderFill: border, sec },
    Array.from({ length: rows }, () => schema.nodes.table_row.create(null, Array.from({ length: cols }, cell)))
  );
  const after = schema.nodes.paragraph.create({ ...(para?.attrs || {}), orig: null, pageBreak: false, sec, extra: { ...(para?.attrs.extra || {}), id: "0" } });
  // 지금 문단 뒤에 표와 빈 문단을 넣는다 (맨 위 블록 자리)
  const depth = $from.depth > 0 ? 1 : 0;
  const insertAt = depth ? $from.after(1) : state.doc.content.size;
  const tr = state.tr.insert(insertAt, [table, after]);
  tr.setSelection(TextSelection.near(tr.doc.resolve(insertAt + 3)));
  dispatch?.(tr.scrollIntoView());
  return true;
};

/** 그림 넣기: 개체 노드 (xml은 보관소 열쇠) */
export const insertObject = (key, cp) => (state, dispatch) => {
  dispatch?.(state.tr.replaceSelectionWith(schema.nodes.object.create({ xml: key, kind: "pic", cp })).scrollIntoView());
  return true;
};

/** 고른 칸들의 위치 (칸 여러 개를 골랐으면 그 칸들, 아니면 커서가 든 칸 하나) */
const selectedCells = (state) => {
  const cells = [];
  if (state.selection instanceof CellSelection) state.selection.forEachCell((_node, pos) => cells.push(pos));
  else {
    const { $from } = state.selection;
    for (let depth = $from.depth; depth > 0; depth -= 1) {
      if ($from.node(depth).type.spec.tableRole === "cell") { cells.push($from.before(depth)); break; }
    }
  }
  return cells;
};

/** 커서가 든 칸의 테두리·배경 ({ border, fill } 또는 표 밖이면 null) */
export const currentCellLook = (state, header) => {
  const [pos] = selectedCells(state);
  if (pos === undefined) return null;
  const fill = header.borderFill(state.doc.nodeAt(pos)?.attrs.borderFill);
  const sides = fill ? ["top", "bottom", "left", "right"].map((side) => fill[side]?.type).filter(Boolean) : [];
  return { border: sides.some((type) => type && type !== "NONE"), fill: fill?.fill || null };
};

/**
 * 셀 테두리/배경 (고른 칸 모두, 한 번의 실행 취소). 사람이 바꾼 것만 바꾼다.
 * change.border: { border: "SOLID"|"NONE", width } — 없으면 칸마다 지금 테두리(표 스타일 색·굵기)를 그대로 둔다.
 * change.fill: "#RRGGBB" | null(배경 없음) — undefined면 칸마다 지금 배경을 둔다.
 */
export const setCellBorderFill = (header, change) => (state, dispatch) => {
  const cells = selectedCells(state);
  if (!cells.length || (!change.border && change.fill === undefined)) return false;
  const tr = state.tr;
  for (const pos of cells) {
    const node = tr.doc.nodeAt(pos);
    if (!node) continue;
    const fill = change.fill !== undefined ? change.fill : header.borderFill(node.attrs.borderFill)?.fill || null;
    const id = String(change.border ? header.ensureBorderFill({ ...change.border, fill }) : header.ensureBorderFillLike(node.attrs.borderFill, { fill }));
    if (String(node.attrs.borderFill) !== id) tr.setNodeMarkup(pos, null, { ...node.attrs, borderFill: id });
  }
  if (tr.docChanged) dispatch?.(tr);
  return true;
};
