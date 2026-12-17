// 표 단축키와 표 짜임 명령 (한글처럼).
// - Ctrl+Enter: 표 안이면 아래에 줄 넣기 (표 밖은 쪽 나누기)
// - F5: 칸 고르기 → 한 번 더: 넓히기(방향키로 고른 칸을 늘림) → 한 번 더: 표 전체. Esc로 나온다
// - Ctrl+방향키: 지금 칸(고른 칸)의 열 너비·줄 높이를 바꾼다 (Mac은 F5로 고른 칸에서 Cmd+방향키도)
// - Ctrl+Backspace: 지금 줄(F5로 고른 줄 모두)을 지운다. 줄을 모두 고르면 표를 지운다
// - F5로 고른 칸에서 M: 칸 합치기, S: 칸 나누기
// 새 줄·칸은 옆 칸의 모양(테두리·너비·높이·여백·세로 정렬·첫 문단 모양)을 이어받는다.
import { Plugin, PluginKey, TextSelection } from "prosemirror-state";
import { CellSelection, TableMap, deleteRow, deleteTable, isInTable, mergeCells, selectedRect, selectionCell, splitCell } from "prosemirror-tables";
import { schema, firstCp } from "./schema.js";

// HWPUNIT (1/7200인치). 한 번 누를 때 약 1mm
export const RESIZE_STEP = 300;
const MIN_WIDTH = 500;
const MIN_HEIGHT = 282;
const PX_TO_HWPUNIT = 75;

/** 칸 안 첫 문단의 모양을 이어받은 빈 문단 */
const emptyParagraphLike = (cell) => {
  let source = null;
  cell.descendants((node) => {
    if (source) return false;
    if (node.type.name === "paragraph") source = node;
    return !source;
  });
  const attrs = source ? { ...source.attrs, orig: null, pageBreak: false, columnBreak: false, emptyCp: String(firstCp(source) ?? source.attrs.emptyCp ?? "0"), extra: { ...(source.attrs.extra || {}), id: "0" } } : null;
  return schema.nodes.paragraph.create(attrs);
};

/** 기준 칸의 모양으로 만든 새 칸. 원래 칸의 틀(xml)은 쓰지 않는다 (합침·DOCX 앞뒤 빈 칸 정보가 따라오지 않게) */
const cellLike = (ref, overrides = {}) =>
  ref.type.create({ ...ref.attrs, colspan: 1, rowspan: 1, colwidth: null, xml: null, ...overrides }, emptyParagraphLike(ref));

/** 표 하나의 위치 정보 (selectedRect와 같은 모양) */
const rectOf = (state) => selectedRect(state);

/**
 * 줄 넣기. side: "after"(아래) | "before"(위). 넣은 줄의 같은 열 칸으로 커서를 옮긴다.
 * prosemirror-tables의 addRow는 빈 기본 칸을 넣어 테두리·너비가 사라지므로 직접 넣는다.
 */
export const insertRow = (side = "after", { moveCursor = false, column = null } = {}) => (state, dispatch) => {
  if (!isInTable(state)) return false;
  if (!dispatch) return true;
  const rect = rectOf(state);
  const { map, table, tableStart } = rect;
  const row = side === "after" ? rect.bottom : rect.top;
  const refRow = side === "after" ? rect.bottom - 1 : rect.top;
  const tr = state.tr;
  const cells = [];
  for (let col = 0; col < map.width; ) {
    const index = row * map.width + col;
    // 위아래로 걸쳐 넣는 자리를 덮는 칸은 한 줄 더 길게
    if (row > 0 && row < map.height && map.map[index] === map.map[index - map.width]) {
      const pos = map.map[index];
      const cell = table.nodeAt(pos);
      tr.setNodeMarkup(tableStart + pos, null, { ...cell.attrs, rowspan: cell.attrs.rowspan + 1 });
      col += cell.attrs.colspan;
      continue;
    }
    const refPos = map.map[refRow * map.width + col];
    const ref = table.nodeAt(refPos);
    const refRect = map.findCell(refPos);
    // 기준 칸이 이 열에서 시작하고, 걸친 열을 위아래 칸이 덮지 않으면 가로 합침도 이어받는다
    let span = 1;
    if (refRect.left === col) {
      span = refRect.right - col;
      for (let c = col + 1; c < col + span; c += 1) {
        const at = row * map.width + c;
        if (row > 0 && row < map.height && map.map[at] === map.map[at - map.width]) { span = c - col; break; }
      }
    }
    const width = ref.attrs.width ? Math.round((ref.attrs.width * span) / ref.attrs.colspan) : null;
    cells.push(cellLike(ref, { colspan: span, width, header: false }));
    col += span;
  }
  let rowPos = tableStart;
  for (let i = 0; i < row; i += 1) rowPos += table.child(i).nodeSize;
  const refRowNode = table.child(Math.min(refRow, table.childCount - 1));
  tr.insert(rowPos, schema.nodes.table_row.create({ ...refRowNode.attrs, xml: null }, cells));
  if (moveCursor) {
    const newTable = tr.doc.nodeAt(tableStart - 1);
    const newMap = TableMap.get(newTable);
    const cellPos = newMap.map[row * newMap.width + (column ?? rect.left)];
    tr.setSelection(TextSelection.near(tr.doc.resolve(tableStart + cellPos + 1)));
  }
  dispatch(tr.scrollIntoView());
  return true;
};

/** 칸 넣기. side: "after"(오른쪽) | "before"(왼쪽). 표 너비가 새 칸만큼 넓어진다 */
export const insertColumn = (side = "after") => (state, dispatch) => {
  if (!isInTable(state)) return false;
  if (!dispatch) return true;
  const rect = rectOf(state);
  const { map, table, tableStart } = rect;
  const col = side === "after" ? rect.right : rect.left;
  const refCol = side === "after" ? rect.right - 1 : rect.left;
  const tr = state.tr;
  let added = null;
  for (let row = 0; row < map.height; ) {
    const index = row * map.width + col;
    if (col > 0 && col < map.width && map.map[index - 1] === map.map[index]) {
      const pos = map.map[index];
      const cell = table.nodeAt(pos);
      tr.setNodeMarkup(tr.mapping.map(tableStart + pos), null, { ...cell.attrs, colspan: cell.attrs.colspan + 1, colwidth: null });
      row += cell.attrs.rowspan;
      continue;
    }
    const ref = table.nodeAt(map.map[row * map.width + refCol]);
    const width = ref.attrs.width ? Math.round(ref.attrs.width / ref.attrs.colspan) : null;
    added ??= width;
    const pos = map.positionAt(row, col, table);
    tr.insert(tr.mapping.map(tableStart + pos), cellLike(ref, { width }));
    row += 1;
  }
  if (added && table.attrs.width) tr.setNodeMarkup(tableStart - 1, null, { ...tr.doc.nodeAt(tableStart - 1).attrs, width: table.attrs.width + added });
  dispatch(tr.scrollIntoView());
  return true;
};

/** 지금 칸(또는 고른 칸들)이 차지한 열·줄 범위 */
const targetRect = (state) => (isInTable(state) ? rectOf(state) : null);

/** 화면에서 잰 줄 높이 (HWPUNIT). 문서에 높이가 없을 때 (DOCX) */
const measuredRowHeight = (view, rowPos) => {
  const dom = view?.nodeDOM(rowPos);
  return dom?.offsetHeight ? Math.round(dom.offsetHeight * PX_TO_HWPUNIT) : null;
};

/**
 * 열 너비 바꾸기: 고른 열마다 delta(HWPUNIT)만큼. 표 너비도 같이 바뀐다.
 */
export const resizeColumns = (delta) => (state, dispatch) => {
  const rect = targetRect(state);
  if (!rect) return false;
  if (!dispatch) return true;
  const { map, table, tableStart } = rect;
  const tr = state.tr;
  const seen = new Set();
  let grew = 0;
  for (let col = rect.left; col < rect.right; col += 1) {
    // 이 열에서 실제로 바뀔 수 있는 양 (가장 좁은 한 칸짜리 칸이 최소 너비 밑으로 가지 않게)
    let step = delta;
    if (delta < 0) {
      for (let row = 0; row < map.height; row += 1) {
        const cell = table.nodeAt(map.map[row * map.width + col]);
        if (cell.attrs.colspan === 1 && cell.attrs.width) step = Math.max(step, MIN_WIDTH - cell.attrs.width);
      }
      step = Math.min(0, step);
    }
    if (step === 0) continue;
    grew += step;
    for (let row = 0; row < map.height; row += 1) {
      const pos = map.map[row * map.width + col];
      // 위아래로 걸친 칸은 이 열에서 한 번만 (여러 열에 걸친 칸은 걸친 열마다 늘어난다)
      const key = `${pos}:${col}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const current = tr.doc.nodeAt(tableStart + pos);
      if (!current.attrs.width) continue;
      tr.setNodeMarkup(tableStart + pos, null, { ...current.attrs, width: Math.max(MIN_WIDTH, current.attrs.width + step), colwidth: null });
    }
  }
  if (!grew) return true;
  if (table.attrs.width) tr.setNodeMarkup(tableStart - 1, null, { ...tr.doc.nodeAt(tableStart - 1).attrs, width: Math.max(MIN_WIDTH, table.attrs.width + grew) });
  dispatch(tr);
  return true;
};

/**
 * 줄 높이 바꾸기: 고른 줄마다 delta(HWPUNIT)만큼.
 * mode "cell": 칸마다 높이를 든다 (HWPX cellSz), "row": 줄이 높이를 든다 (DOCX trHeight)
 */
export const resizeRows = (delta, { mode = "cell" } = {}) => (state, dispatch, view) => {
  const rect = targetRect(state);
  if (!rect) return false;
  if (!dispatch) return true;
  const { map, table, tableStart } = rect;
  const tr = state.tr;
  let rowPos = tableStart;
  for (let row = 0; row < map.height; row += 1) {
    const rowNode = table.child(row);
    if (row >= rect.top && row < rect.bottom) {
      if (mode === "row") {
        const current = rowNode.attrs.height ?? measuredRowHeight(view, rowPos) ?? MIN_HEIGHT;
        tr.setNodeMarkup(rowPos, null, { ...rowNode.attrs, height: Math.max(MIN_HEIGHT, current + delta) });
      } else {
        // 이 줄에서 시작하는 한 줄짜리 칸들의 높이 (여러 줄에 걸친 칸은 그대로)
        const heights = [];
        rowNode.forEach((cell) => { if (cell.attrs.rowspan === 1) heights.push(cell.attrs.height ?? MIN_HEIGHT); });
        const target = Math.max(MIN_HEIGHT, Math.max(MIN_HEIGHT, ...heights) + delta);
        rowNode.forEach((cell, offset) => {
          if (cell.attrs.rowspan !== 1) return;
          tr.setNodeMarkup(rowPos + 1 + offset, null, { ...cell.attrs, height: target });
        });
      }
    }
    rowPos += rowNode.nodeSize;
  }
  if (tr.docChanged) dispatch(tr);
  return true;
};

// ── F5 칸 고르기 ──

export const cellBlockKey = new PluginKey("cellBlock");

const ARROWS = {
  ArrowLeft: ["horiz", -1],
  ArrowRight: ["horiz", 1],
  ArrowUp: ["vert", -1],
  ArrowDown: ["vert", 1],
};

/** $cell에서 axis·dir 쪽 이웃 칸 */
const neighbour = (doc, $cell, axis, dir) => {
  const table = $cell.node(-1);
  const map = TableMap.get(table);
  const tableStart = $cell.start(-1);
  const moved = map.nextCell($cell.pos - tableStart, axis, dir);
  return moved == null ? null : doc.resolve(tableStart + moved);
};

/** F5: 칸 → 넓히기 → 표 전체 */
export const cellBlock = (state, dispatch) => {
  if (!isInTable(state)) return false;
  const sel = state.selection;
  const extending = cellBlockKey.getState(state)?.extend;
  if (!(sel instanceof CellSelection)) {
    const $cell = selectionCell(state);
    dispatch?.(state.tr.setSelection(new CellSelection($cell)).setMeta(cellBlockKey, { extend: false }));
    return true;
  }
  if (!extending) {
    dispatch?.(state.tr.setMeta(cellBlockKey, { extend: true }));
    return true;
  }
  const $cell = sel.$headCell;
  const table = $cell.node(-1);
  const map = TableMap.get(table);
  const tableStart = $cell.start(-1);
  const first = state.doc.resolve(tableStart + map.map[0]);
  const last = state.doc.resolve(tableStart + map.map[map.map.length - 1]);
  dispatch?.(state.tr.setSelection(new CellSelection(first, last)).setMeta(cellBlockKey, { extend: false }));
  return true;
};

/** Esc: 고른 칸에서 나와 첫 칸 안에 커서를 둔다 */
export const leaveCellBlock = (state, dispatch) => {
  const sel = state.selection;
  if (!(sel instanceof CellSelection)) return false;
  dispatch?.(state.tr.setSelection(TextSelection.near(state.doc.resolve(sel.$anchorCell.pos + 1))).setMeta(cellBlockKey, { extend: false }));
  return true;
};

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");

/**
 * F5·Esc·방향키·Ctrl+방향키 처리. 표 편집(tableEditing)보다 먼저 둔다.
 * @param {{ rowMode: "cell"|"row" }} options 형식마다 줄 높이를 드는 곳
 */
export const tableKeysPlugin = ({ rowMode = "cell" } = {}) =>
  new Plugin({
    key: cellBlockKey,
    state: {
      init: () => ({ extend: false }),
      apply(tr, value, _old, next) {
        const meta = tr.getMeta(cellBlockKey);
        if (meta) return { ...value, ...meta };
        return next.selection instanceof CellSelection ? value : value.extend ? { extend: false } : value;
      },
    },
    props: {
      handleKeyDown(view, event) {
        const { state } = view;
        if (event.key === "F5" && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
          if (!cellBlock(state, view.dispatch)) return false;
          event.preventDefault();
          return true;
        }
        if (event.key === "Escape" && state.selection instanceof CellSelection) return leaveCellBlock(state, view.dispatch);
        // F5로 고른 칸의 M·S (한/영 어느 쪽이든 같은 자리 글쇠). 고른 칸 글을 글자로 덮어쓰지 않는다
        if (state.selection instanceof CellSelection && !event.ctrlKey && !event.metaKey && !event.altKey) {
          const letter = CELL_LETTERS[event.code] || CELL_LETTERS[event.key.toLowerCase()];
          if (letter) {
            letter(state, view.dispatch);
            event.preventDefault();
            return true;
          }
        }
        const arrow = ARROWS[event.key];
        if (!arrow || event.altKey) return false;
        const block = state.selection instanceof CellSelection;
        // Ctrl+방향키 (Mac: F5로 고른 칸이면 Cmd+방향키도) → 크기 바꾸기
        const resize = !event.shiftKey && (event.ctrlKey || (isMac && event.metaKey && block)) && !(event.ctrlKey && event.metaKey);
        if (resize) {
          if (!isInTable(state)) return false;
          const [axis, dir] = arrow;
          const done = axis === "horiz" ? resizeColumns(dir * RESIZE_STEP)(state, view.dispatch, view) : resizeRows(dir * RESIZE_STEP, { mode: rowMode })(state, view.dispatch, view);
          if (done) event.preventDefault();
          return done;
        }
        // F5로 고른 칸에서 방향키: 넓히기면 고른 칸을 늘리고, 아니면 고른 칸을 옮긴다 (Shift+방향키는 표 편집이 늘린다)
        if (!block || event.shiftKey || event.ctrlKey || event.metaKey) return false;
        const sel = state.selection;
        const [axis, dir] = arrow;
        const extending = cellBlockKey.getState(state)?.extend;
        const $head = neighbour(state.doc, sel.$headCell, axis, dir);
        if (!$head) return true;
        const next = extending ? new CellSelection(sel.$anchorCell, $head) : new CellSelection($head);
        view.dispatch(state.tr.setSelection(next).scrollIntoView());
        event.preventDefault();
        return true;
      },
    },
  });

const CELL_LETTERS = { KeyM: mergeCells, m: mergeCells, "ㅡ": mergeCells, KeyS: splitCell, s: splitCell, "ㄴ": splitCell };

/** Ctrl+Backspace: 표 안이면 지금 줄(고른 줄 모두)을 지운다. 줄을 모두 지우면 표를 지운다 */
export const deleteRowsByKey = (state, dispatch) => {
  if (!isInTable(state)) return false;
  const rect = selectedRect(state);
  return rect.bottom - rect.top >= rect.map.height ? deleteTable(state, dispatch) : deleteRow(state, dispatch);
};

/** Ctrl+Enter: 표 안이면 아래에 줄 넣고 그 줄로 */
export const insertRowBelow = insertRow("after", { moveCursor: true });

/** 표 마지막 칸에서 Tab: 아래에 줄을 넣고 새 줄 첫 칸으로 (다음 칸이 있으면 goToNextCell이 먼저 받는다) */
export const addRowAtTableEnd = (state, dispatch) => {
  if (!isInTable(state)) return false;
  const rect = selectedRect(state);
  if (rect.bottom !== rect.map.height || rect.right !== rect.map.width) return false;
  return insertRow("after", { moveCursor: true, column: 0 })(state, dispatch);
};
