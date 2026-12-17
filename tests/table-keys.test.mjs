// 이전 편집기(DOCX·HWPX 대비책)의 표 단축키: Ctrl+Enter 줄 넣기, F5 칸 고르기, Ctrl+방향키 크기 바꾸기,
// 칸 여러 개에 서식 주기, 형광펜·첨자·목록. 저장한 뒤 다시 열어도 그대로인지 본다.
import test from "node:test";
import assert from "node:assert/strict";
import { EditorState, TextSelection } from "prosemirror-state";
import { chainCommands } from "prosemirror-commands";
import { CellSelection, TableMap } from "prosemirror-tables";
import { child, findAll } from "../desktop/common/xml.js";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { DocxDocument } from "../desktop/docx/package.js";
import { createBlankDocument as blankDocx } from "../desktop/docx/blank.js";
import { fillBlankDocument as fillDocx } from "../desktop/docx/ops.js";
import { hwpxToDoc, docToHwpx } from "../desktop/renderer/editor/hwpx/convert.js";
import { docxToDoc, docToDocx } from "../desktop/renderer/editor/docx/convert.js";
import { createStore } from "../desktop/renderer/editor/store.js";
import * as cmd from "../desktop/renderer/editor/commands.js";
import { cellBlock, cellBlockKey, deleteRowsByKey, insertColumn, insertRow, insertRowBelow, leaveCellBlock, resizeColumns, resizeRows, tableKeysPlugin, RESIZE_STEP } from "../desktop/renderer/editor/tableKeys.js";
import { cpOf } from "../desktop/renderer/editor/schema.js";
import { sampleDocument, SAMPLE_MARKDOWN } from "./helpers.mjs";

const docxSample = () => {
  const doc = blankDocx({ title: "시험" });
  fillDocx(doc, SAMPLE_MARKDOWN);
  return DocxDocument.load(doc.toBytes());
};

const firstTablePos = (pm) => {
  let found = null;
  pm.forEach((node, offset) => {
    if (found === null && node.type.name === "table") found = offset;
  });
  return found;
};

/** 첫 표의 (row, col) 칸 안 글 자리에 커서를 둔 상태 */
const inCell = (pm, row = 0, col = 0, plugins = []) => {
  const tablePos = firstTablePos(pm);
  const table = pm.nodeAt(tablePos);
  const map = TableMap.get(table);
  const cellPos = tablePos + 1 + map.map[row * map.width + col];
  return EditorState.create({ doc: pm, selection: TextSelection.create(pm, cellPos + 2), plugins });
};

const run = (state, command) => {
  let next = state;
  assert.equal(command(state, (tr) => (next = state.apply(tr))), true);
  return next;
};

const tableOf = (state) => state.doc.nodeAt(firstTablePos(state.doc));
const cellsOf = (table) => {
  const cells = [];
  table.descendants((node) => {
    if (node.type.name === "table_cell") cells.push(node);
    return node.type.name !== "table_cell";
  });
  return cells;
};

test("Ctrl+Enter (HWPX): 표 안이면 아래에 줄을 넣고 그 줄로 간다. 새 칸은 위 칸의 테두리·너비·높이를 이어받는다", () => {
  const hdoc = sampleDocument();
  const store = createStore();
  const state = inCell(hwpxToDoc(hdoc, store), 1, 1);
  const before = tableOf(state);
  const next = run(state, chainCommands(insertRowBelow, cmd.pageBreak));
  const table = tableOf(next);
  assert.equal(table.childCount, before.childCount + 1);
  const added = table.child(2);
  added.forEach((cell, _offset, index) => {
    const ref = before.child(1).child(index);
    assert.equal(cell.attrs.borderFill, ref.attrs.borderFill);
    assert.equal(cell.attrs.width, ref.attrs.width);
    assert.equal(cell.attrs.height, ref.attrs.height);
    assert.equal(cell.textContent, "");
  });
  // 커서는 새 줄의 같은 열 칸 안
  const $from = next.selection.$from;
  let rowIndex = -1;
  for (let depth = $from.depth; depth > 0; depth -= 1) if ($from.node(depth).type.name === "table_row") rowIndex = $from.index(depth - 1);
  assert.equal(rowIndex, 2);
  // 쪽 나누기는 하지 않았다
  let breaks = 0;
  next.doc.descendants((node) => { if (node.attrs?.pageBreak) breaks += 1; });
  assert.equal(breaks, 0);
  docToHwpx(next.doc, hdoc, store);
  const again = HwpxDocument.load(hdoc.toBytes());
  const tbl = findAll(again.sections[0].xml.root, "hp:tbl")[0];
  assert.equal(tbl.attrs.rowCnt, "4");
  const rows = findAll(tbl, "hp:tr");
  const border = (tr) => findAll(tr, "hp:tc").map((tc) => tc.attrs.borderFillIDRef);
  assert.deepEqual(border(rows[2]), border(rows[1]));
});

test("Ctrl+Enter: 표 밖에서는 줄을 넣지 않고 쪽 나누기", () => {
  const pm = hwpxToDoc(sampleDocument(), createStore());
  const state = EditorState.create({ doc: pm, selection: TextSelection.create(pm, 2) });
  assert.equal(insertRowBelow(state, () => {}), false);
  const next = run(state, chainCommands(insertRowBelow, cmd.pageBreak));
  let breaks = 0;
  next.doc.descendants((node) => { if (node.attrs?.pageBreak) breaks += 1; });
  assert.equal(breaks, 1);
});

test("줄·칸 넣기 메뉴도 옆 칸 모양을 이어받고, 칸을 넣으면 표가 그만큼 넓어진다 (HWPX 저장)", () => {
  const hdoc = sampleDocument();
  const store = createStore();
  let state = inCell(hwpxToDoc(hdoc, store), 0, 0);
  const before = tableOf(state);
  state = run(state, insertRow("before"));
  assert.equal(tableOf(state).child(0).child(0).attrs.header, false);
  state = run(state, insertColumn("after"));
  const table = tableOf(state);
  assert.equal(TableMap.get(table).width, 4);
  assert.equal(table.attrs.width, before.attrs.width + before.child(0).child(0).attrs.width);
  for (const cell of cellsOf(table)) assert.ok(cell.attrs.borderFill, "새 칸에도 테두리");
  docToHwpx(state.doc, hdoc, store);
  const tbl = findAll(HwpxDocument.load(hdoc.toBytes()).sections[0].xml.root, "hp:tbl")[0];
  assert.equal(tbl.attrs.colCnt, "4");
  assert.equal(Number(child(tbl, "hp:sz").attrs.width), table.attrs.width);
});

test("F5: 칸 → 넓히기 → 표 전체, Esc로 나온다", () => {
  const pm = hwpxToDoc(sampleDocument(), createStore());
  let state = inCell(pm, 1, 1, [tableKeysPlugin()]);
  state = run(state, cellBlock);
  assert.ok(state.selection instanceof CellSelection);
  assert.equal(state.selection.ranges.length, 1);
  assert.equal(cellBlockKey.getState(state).extend, false);
  state = run(state, cellBlock);
  assert.equal(cellBlockKey.getState(state).extend, true);
  state = run(state, cellBlock);
  assert.ok(state.selection instanceof CellSelection);
  assert.equal(state.selection.ranges.length, 9);
  state = run(state, leaveCellBlock);
  assert.ok(!(state.selection instanceof CellSelection));
  assert.equal(cellBlockKey.getState(state).extend, false);
  // 표 밖에서는 F5를 받지 않는다 (브라우저·앱 기본 동작)
  const outside = EditorState.create({ doc: pm, selection: TextSelection.create(pm, 2), plugins: [tableKeysPlugin()] });
  assert.equal(cellBlock(outside, () => {}), false);
});

test("Ctrl+Backspace: 표 안이면 지금 줄을, F5로 고른 줄은 모두 지운다. 줄을 모두 고르면 표째 지운다", () => {
  const hdoc = sampleDocument(), store = createStore();
  const pm = hwpxToDoc(hdoc, store);
  const rows = (state) => tableOf(state).childCount;
  let state = inCell(pm, 1, 1);
  const before = rows(state);
  state = run(state, deleteRowsByKey);
  assert.equal(rows(state), before - 1);
  // 저장해도 줄이 줄어 있다
  docToHwpx(state.doc, hdoc, store);
  const saved = findAll(HwpxDocument.load(hdoc.toBytes()).sections[0].xml.root, "hp:tbl")[0];
  assert.equal(findAll(saved, "hp:tr").length, before - 1);
  assert.equal(saved.attrs.rowCnt, String(before - 1));
  // F5 두 줄 → 두 줄 모두
  let block = inCell(pm, 0, 0);
  const $cell = (st, row) => { const t = firstTablePos(st.doc); const map = TableMap.get(tableOf(st)); return st.doc.resolve(t + 1 + map.map[row * map.width]); };
  block = block.apply(block.tr.setSelection(new CellSelection($cell(block, 0), $cell(block, 1))));
  block = run(block, deleteRowsByKey);
  assert.equal(rows(block), before - 2);
  // 모든 줄 → 표째
  let all = inCell(pm, 0, 0);
  all = all.apply(all.tr.setSelection(new CellSelection($cell(all, 0), $cell(all, before - 1))));
  all = run(all, deleteRowsByKey);
  assert.equal(firstTablePos(all.doc), null);
  // 표 밖은 받지 않는다 (단어 지우기 그대로)
  assert.equal(deleteRowsByKey(EditorState.create({ doc: pm, selection: TextSelection.create(pm, 2) }), () => {}), false);
});

test("F5로 고른 칸에서 M은 합치기, S는 나누기 (한글 자판 ㅡ·ㄴ도). 글자로 덮어쓰지 않는다", () => {
  const pm = hwpxToDoc(sampleDocument(), createStore());
  const plugin = tableKeysPlugin();
  let state = inCell(pm, 0, 0, [plugin]);
  const t = firstTablePos(state.doc), map = TableMap.get(tableOf(state));
  state = state.apply(state.tr.setSelection(new CellSelection(state.doc.resolve(t + 1 + map.map[0]), state.doc.resolve(t + 1 + map.map[1]))));
  const press = (st, key, code) => {
    let next = st;
    const view = { state: st, dispatch: (tr) => (next = st.apply(tr)) };
    const handled = plugin.props.handleKeyDown(view, { key, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, preventDefault() {} });
    return { handled, next };
  };
  const before = cellsOf(tableOf(state)).length;
  const merged = press(state, "ㅡ", "KeyM");
  assert.equal(merged.handled, true);
  assert.equal(cellsOf(tableOf(merged.next)).length, before - 1);
  const mergedCell = merged.next.doc.resolve(firstTablePos(merged.next.doc) + 1 + TableMap.get(tableOf(merged.next)).map[0]);
  const split = press(merged.next.apply(merged.next.tr.setSelection(new CellSelection(mergedCell))), "s", "KeyS");
  assert.equal(split.handled, true);
  assert.equal(cellsOf(tableOf(split.next)).length, before);
  assert.equal(press(inCell(pm, 0, 0, [plugin]), "m", "KeyM").handled, false, "칸을 고르지 않았으면 글자 입력");
});

test("Ctrl+→·↓ (HWPX): 지금 열이 넓어지고 줄이 높아져 저장된다. 너무 좁게는 줄지 않는다", () => {
  const hdoc = sampleDocument();
  const store = createStore();
  let state = inCell(hwpxToDoc(hdoc, store), 1, 0);
  const before = tableOf(state);
  state = run(state, resizeColumns(RESIZE_STEP));
  state = run(state, resizeRows(RESIZE_STEP, { mode: "cell" }));
  const table = tableOf(state);
  assert.equal(table.attrs.width, before.attrs.width + RESIZE_STEP);
  for (let row = 0; row < 3; row += 1) assert.equal(table.child(row).child(0).attrs.width, before.child(row).child(0).attrs.width + RESIZE_STEP);
  assert.equal(table.child(1).child(1).attrs.width, before.child(1).child(1).attrs.width);
  table.child(1).forEach((cell, _o, index) => assert.equal(cell.attrs.height, Math.max(...cellsOf(before.child(1)).map((c) => c.attrs.height)) + RESIZE_STEP, `칸 ${index}`));
  assert.equal(table.child(0).child(0).attrs.height, before.child(0).child(0).attrs.height);
  docToHwpx(state.doc, hdoc, store);
  const again = HwpxDocument.load(hdoc.toBytes());
  const tbl = findAll(again.sections[0].xml.root, "hp:tbl")[0];
  assert.equal(Number(child(tbl, "hp:sz").attrs.width), table.attrs.width);
  const tcs = findAll(findAll(tbl, "hp:tr")[1], "hp:tc");
  assert.equal(Number(child(tcs[0], "hp:cellSz").attrs.width), table.child(1).child(0).attrs.width);
  assert.equal(Number(child(tcs[0], "hp:cellSz").attrs.height), table.child(1).child(0).attrs.height);
  // 다시 열어도 같은 너비
  assert.equal(tableOf(EditorState.create({ doc: hwpxToDoc(again, createStore()) })).child(1).child(0).attrs.width, table.child(1).child(0).attrs.width);
  // 아주 많이 줄여도 최소 너비에서 멈춘다
  for (let i = 0; i < 200; i += 1) state = run(state, resizeColumns(-RESIZE_STEP));
  assert.ok(tableOf(state).child(1).child(0).attrs.width >= 500);
});

test("Ctrl+→·↓ (DOCX): 열 너비는 w:gridCol·w:tcW·w:tblW, 줄 높이는 w:trHeight로 저장한다", () => {
  const doc = docxSample();
  const store = createStore();
  let state = inCell(docxToDoc(doc, store), 1, 1);
  const before = tableOf(state);
  state = run(state, resizeColumns(RESIZE_STEP * 2));
  state = run(state, resizeRows(RESIZE_STEP, { mode: "row" }));
  const table = tableOf(state);
  assert.equal(table.child(1).attrs.height, 282 + RESIZE_STEP);
  docToDocx(state.doc, doc, store);
  const again = DocxDocument.load(doc.toBytes());
  const tbl = findAll(again.body, "w:tbl")[0];
  const grid = findAll(child(tbl, "w:tblGrid"), "w:gridCol").map((col) => Number(col.attrs["w:w"]));
  const beforeCol = before.child(1).child(1).attrs.width / 5;
  assert.equal(grid[1], Math.round(beforeCol + (RESIZE_STEP * 2) / 5));
  const tblW = child(child(tbl, "w:tblPr"), "w:tblW");
  if (tblW?.attrs["w:type"] === "dxa") assert.equal(Number(tblW.attrs["w:w"]), Math.round(table.attrs.width / 5));
  const trs = findAll(tbl, "w:tr");
  assert.equal(child(child(trs[1], "w:trPr"), "w:trHeight").attrs["w:val"], String(Math.round((282 + RESIZE_STEP) / 5)));
  assert.equal(child(child(trs[0], "w:trPr"), "w:trHeight"), null);
  // 다시 열면 줄 높이를 읽는다 (twip 단위로 반올림)
  assert.equal(tableOf(EditorState.create({ doc: docxToDoc(again, createStore()) })).child(1).attrs.height, Math.round((282 + RESIZE_STEP) / 5) * 5);
});

test("고치지 않은 DOCX 표는 줄 높이·표 너비를 다시 적지 않는다", () => {
  const doc = docxSample();
  const store = createStore();
  const before = findAll(doc.body, "w:tbl").map((tbl) => JSON.stringify(tbl));
  docToDocx(docxToDoc(doc, store), doc, store);
  assert.deepEqual(findAll(doc.body, "w:tbl").map((tbl) => JSON.stringify(tbl)), before);
});

test("F5로 칸 여러 개를 고르면 여백·정렬·형광펜이 고른 칸 모두에 먹는다", () => {
  const hdoc = sampleDocument();
  const store = createStore();
  const pm = hwpxToDoc(hdoc, store);
  const tablePos = firstTablePos(pm);
  const map = TableMap.get(pm.nodeAt(tablePos));
  const at = (row, col) => pm.resolve(tablePos + 1 + map.map[row * map.width + col]);
  let state = EditorState.create({ doc: pm, selection: new CellSelection(at(1, 0), at(2, 1)) });
  state = run(state, cmd.setCellPadding(cmd.CELL_PADDINGS.wide));
  state = run(state, cmd.setAlign(hdoc.header, "center"));
  state = run(state, cmd.toggleHighlight(hdoc.header));
  const table = tableOf(state);
  for (const [row, col] of [[1, 0], [1, 1], [2, 0], [2, 1]]) {
    const cell = table.child(row).child(col);
    assert.deepEqual(cell.attrs.padding, cmd.CELL_PADDINGS.wide);
    cell.descendants((node) => {
      if (node.type.name === "paragraph") assert.equal(hdoc.header.paraPr(node.attrs.paraPr).align, "CENTER");
      if (node.isText) assert.ok(hdoc.header.charPr(cpOf(node.marks)).shadeColor, "형광펜");
    });
  }
  // 고르지 않은 칸은 그대로
  assert.equal(table.child(1).child(2).attrs.padding?.top === cmd.CELL_PADDINGS.wide.top, false);
  assert.ok(cmd.selectionHas(state, hdoc.header, "shadeColor"));
  state = run(state, cmd.toggleHighlight(hdoc.header));
  assert.equal(cmd.selectionHas(state, hdoc.header, "shadeColor"), false);
});

test("위·아래 첨자는 하나만 켜지고, 다시 누르면 꺼진다 (HWPX·DOCX 저장)", () => {
  for (const [load, header] of [[() => sampleDocument(), "hwpx"], [docxSample, "docx"]]) {
    const hdoc = load();
    const pm = header === "hwpx" ? hwpxToDoc(hdoc, createStore()) : docxToDoc(hdoc, createStore());
    let state = EditorState.create({ doc: pm, selection: TextSelection.create(pm, 2, 5) });
    state = run(state, cmd.toggleScript(hdoc.header, "supscript"));
    assert.ok(cmd.selectionHas(state, hdoc.header, "supscript"), header);
    state = run(state, cmd.toggleScript(hdoc.header, "subscript"));
    assert.ok(cmd.selectionHas(state, hdoc.header, "subscript"), header);
    assert.equal(cmd.selectionHas(state, hdoc.header, "supscript"), false, header);
    state = run(state, cmd.toggleScript(hdoc.header, "subscript"));
    assert.equal(cmd.selectionHas(state, hdoc.header, "subscript"), false, header);
  }
});

test("글머리표·번호 목록: 고른 문단마다 기호와 내어쓰기를 붙이고, 다시 누르면 지운다", () => {
  const hdoc = sampleDocument("첫째 줄\n\n둘째 줄\n\n셋째 줄");
  const pm = hwpxToDoc(hdoc, createStore());
  const texts = (state) => {
    const out = [];
    state.doc.forEach((node) => out.push(node.textContent));
    return out;
  };
  const end = pm.content.size - 1;
  let state = EditorState.create({ doc: pm, selection: TextSelection.create(pm, 2, end) });
  const leftBefore = hdoc.header.paraPr(pm.child(0).attrs.paraPr).left || 0;
  state = run(state, cmd.toggleList(hdoc.header, "number"));
  assert.deepEqual(texts(state).filter(Boolean), ["1. 첫째 줄", "2. 둘째 줄", "3. 셋째 줄"]);
  assert.equal(cmd.listKind(state), "number");
  const paraPr = hdoc.header.paraPr(state.doc.child(0).attrs.paraPr);
  assert.equal(paraPr.left, leftBefore + 1200);
  assert.equal(paraPr.indent, -1200);
  // 번호 → 글머리표로 바꾸면 기호만 바뀌고 내어쓰기는 그대로
  state = EditorState.create({ doc: state.doc, selection: TextSelection.create(state.doc, 2, state.doc.content.size - 1) });
  state = run(state, cmd.toggleList(hdoc.header, "bullet"));
  assert.deepEqual(texts(state).filter(Boolean), ["• 첫째 줄", "• 둘째 줄", "• 셋째 줄"]);
  assert.equal(hdoc.header.paraPr(state.doc.child(0).attrs.paraPr).left, leftBefore + 1200);
  state = EditorState.create({ doc: state.doc, selection: TextSelection.create(state.doc, 2, state.doc.content.size - 1) });
  state = run(state, cmd.toggleList(hdoc.header, "bullet"));
  assert.deepEqual(texts(state).filter(Boolean), ["첫째 줄", "둘째 줄", "셋째 줄"]);
  assert.equal(hdoc.header.paraPr(state.doc.child(0).attrs.paraPr).left || 0, leftBefore);
  assert.equal(cmd.listKind(state), null);
});
