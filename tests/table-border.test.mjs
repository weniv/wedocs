// AI의 칸 테두리·배경 (set_table_cells·format_table의 format.border, format.background).
// 한글·Word는 맞닿은 두 칸의 선을 칸마다 따로 적으므로 옆 칸의 맞닿은 선도 같이 바꾸고, 저장했다 다시 열어도 남는지 본다.
import test from "node:test";
import assert from "node:assert/strict";
import { child, findAll } from "../desktop/common/xml.js";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { runCommand as runHwpx } from "../desktop/hwpx/commands.js";
import { DocxDocument } from "../desktop/docx/package.js";
import { createBlankDocument as blankDocx } from "../desktop/docx/blank.js";
import { fillBlankDocument as fillDocx } from "../desktop/docx/ops.js";
import { runCommand as runDocx } from "../desktop/docx/commands.js";
import { sampleDocument, SAMPLE_MARKDOWN } from "./helpers.mjs";

const docxSample = () => {
  const doc = blankDocx({ title: "시험" });
  fillDocx(doc, SAMPLE_MARKDOWN);
  return DocxDocument.load(doc.toBytes());
};

/** HWPX 첫 표의 (행,열) 칸 테두리/배경 (1부터) */
const hwpxFill = (doc, row, col) => {
  const tc = findAll(doc.sections[0].xml.root, "hp:tc").find((item) => {
    const addr = child(item, "hp:cellAddr").attrs;
    return Number(addr.rowAddr) === row - 1 && Number(addr.colAddr) === col - 1;
  });
  return doc.header.borderFill(tc.attrs.borderFillIDRef);
};
const docxTc = (doc, row, col) => findAll(findAll(doc.body, "w:tbl")[0], "w:tr")[row - 1].children.filter((item) => item.name === "w:tc")[col - 1];
const docxSide = (tc, name) => child(child(child(tc, "w:tcPr"), "w:tcBorders"), name)?.attrs;

test("set_table_cells (HWPX): 한 칸의 아래 선만 굵게, 아래 칸의 위 선도 같이 바뀌고 다른 변은 그대로", () => {
  const doc = sampleDocument();
  const before = hwpxFill(doc, 1, 1);
  const text = runHwpx(doc, "set_table_cells", { table: 1, cells: [{ row: 1, col: 1, format: { border: { bottom: { width_mm: 0.4 } } } }] }).text;
  assert.match(text, /표 1/);
  const again = HwpxDocument.load(doc.toBytes());
  const cell = hwpxFill(again, 1, 1);
  assert.equal(cell.bottom.width, "0.4 mm");
  assert.equal(cell.bottom.type, before.bottom.type === "NONE" ? "SOLID" : before.bottom.type);
  assert.deepEqual(cell.top, before.top);
  assert.deepEqual(cell.left, before.left);
  assert.equal(hwpxFill(again, 2, 1).top.width, "0.4 mm");
  // 옆 열은 그대로
  assert.deepEqual(hwpxFill(again, 2, 2).top, before.top);
});

test("set_table_cells (HWPX): all·none·색·점선, 가까운 한글 굵기로 맞추고 알린다", () => {
  const doc = sampleDocument();
  const text = runHwpx(doc, "set_table_cells", { table: 1, cells: [
    { row: 2, col: 2, format: { border: { all: { type: "dot", width_mm: 0.33, color: "#c00000" } } } },
    { row: 1, col: 3, format: { border: { all: "none" }, background: "#ffff99" } },
  ] }).text;
  assert.match(text, /0\.33mm → 0\.3mm/);
  const center = hwpxFill(doc, 2, 2);
  for (const side of ["top", "bottom", "left", "right"]) assert.deepEqual(center[side], { type: "DOT", width: "0.3 mm", color: "#C00000" });
  // 맞닿은 칸: (1,2)의 아래, (2,1)의 오른쪽
  assert.equal(hwpxFill(doc, 1, 2).bottom.type, "DOT");
  assert.equal(hwpxFill(doc, 2, 1).right.color, "#C00000");
  const corner = hwpxFill(doc, 1, 3);
  assert.equal(corner.top.type, "NONE");
  assert.equal(corner.fill, "#FFFF99");
  // 배경 지우기
  runHwpx(doc, "set_table_cells", { table: 1, cells: [{ row: 1, col: 3, format: { background: "none" } }] });
  assert.equal(hwpxFill(doc, 1, 3).fill, null);
  assert.equal(hwpxFill(doc, 1, 3).top.type, "NONE");
});

test("set_table_cells (HWPX): 직접 준 칸의 변이 옆 칸에서 번져 온 선보다 앞선다", () => {
  const doc = sampleDocument();
  runHwpx(doc, "set_table_cells", { table: 1, cells: [
    { row: 1, col: 1, format: { border: { bottom: { width_mm: 0.5 } } } },
    { row: 2, col: 1, format: { border: { top: { width_mm: 1 } } } },
  ] });
  // 뒤 칸이 앞 칸의 아래 선으로 번지고, 앞 칸이 뒤 칸의 위 선으로 번진다: 각자 직접 준 값이 남는다
  assert.equal(hwpxFill(doc, 1, 1).bottom.width, "0.5 mm");
  assert.equal(hwpxFill(doc, 2, 1).top.width, "1.0 mm");
});

test("format_table (HWPX): 바깥 선 굵게, 안쪽 선 가늘게", () => {
  const doc = sampleDocument();
  runHwpx(doc, "format_table", { table: 1, format: { border: { outer: { width_mm: 0.5 }, inner: { width_mm: 0.12 } } } });
  const again = HwpxDocument.load(doc.toBytes());
  assert.equal(hwpxFill(again, 1, 1).top.width, "0.5 mm");
  assert.equal(hwpxFill(again, 1, 1).left.width, "0.5 mm");
  assert.equal(hwpxFill(again, 1, 1).bottom.width, "0.12 mm");
  assert.equal(hwpxFill(again, 2, 2).top.width, "0.12 mm");
  assert.equal(hwpxFill(again, 3, 3).bottom.width, "0.5 mm");
  assert.equal(hwpxFill(again, 3, 3).right.width, "0.5 mm");
  // 표의 한 변(top)이 outer보다 앞선다
  runHwpx(doc, "format_table", { table: 1, format: { border: { outer: { width_mm: 0.5 }, top: { type: "double" } } } });
  assert.equal(hwpxFill(doc, 1, 2).top.type, "DOUBLE_SLIM");
  assert.equal(hwpxFill(doc, 1, 2).top.width, "0.5 mm");
});

test("칸 테두리 서식 검사: 잘못 주면 아무것도 바꾸지 않는다", () => {
  const doc = sampleDocument();
  const bytes = doc.toBytes();
  assert.throws(() => runHwpx(doc, "set_table_cells", { table: 1, cells: [{ row: 1, col: 1, format: { border: { outer: "none" } } }] }), /알 수 없는 변: outer/);
  assert.throws(() => runHwpx(doc, "set_table_cells", { table: 1, cells: [{ row: 1, col: 1, format: { border: { top: { width_mm: 9 } } } }] }), /width_mm/);
  assert.throws(() => runHwpx(doc, "set_table_cells", { table: 1, cells: [{ row: 1, col: 1, format: { border: { top: { type: "wavy" } } } }] }), /type은/);
  assert.throws(() => runHwpx(doc, "set_table_cells", { table: 1, cells: [{ row: 1, col: 1, format: { border: { top: "thick" } } }] }), /"none" 또는/);
  assert.throws(() => runHwpx(doc, "set_table_cells", { table: 1, cells: [{ row: 1, col: 1, format: { background: "yellow" } }] }), /background/);
  assert.throws(() => runHwpx(doc, "set_table_cells", { table: 1, cells: [{ row: 1, col: 1, format: { border: { top: { width_mm: 0.4 } } } }, { row: 9, col: 9, text: "x" }] }), /칸이 없어요/);
  assert.deepEqual(HwpxDocument.load(doc.toBytes()).header.borderFillIds(), HwpxDocument.load(bytes).header.borderFillIds());
});

test("read_document include_format (HWPX): 칸마다 테두리·배경을 읽는다", () => {
  const doc = sampleDocument();
  runHwpx(doc, "set_table_cells", { table: 1, cells: [{ row: 1, col: 1, format: { border: { bottom: { width_mm: 0.4 } }, background: "#EDEDED" } }] });
  const text = runHwpx(doc, "read_document", { table: 1, include_format: true }).text;
  assert.match(text, /\(1,1\) \[[^\]]*테두리 아래 실선 0\.4mm, 나머지 [^\]]*배경 #EDEDED\]/);
});

test("set_table_cells (DOCX): 바꾼 변만 w:tcBorders에 적고 아래 칸의 위 선도 같게, 다시 열어도 남는다", () => {
  const doc = docxSample();
  runDocx(doc, "set_table_cells", { table: 1, cells: [{ row: 1, col: 1, format: { border: { bottom: { width_mm: 0.5, color: "#1F4E79" } }, background: "#FFFF99" } }] });
  const again = DocxDocument.load(doc.toBytes());
  const first = docxTc(again, 1, 1);
  assert.deepEqual({ ...docxSide(first, "w:bottom") }, { "w:val": "single", "w:sz": "11", "w:space": "0", "w:color": "1F4E79" });
  assert.equal(docxSide(first, "w:top"), undefined);
  assert.equal(child(child(first, "w:tcPr"), "w:shd").attrs["w:fill"], "FFFF99");
  assert.equal(docxSide(docxTc(again, 2, 1), "w:top")["w:sz"], "11");
  assert.equal(child(child(docxTc(again, 2, 2), "w:tcPr"), "w:tcBorders"), null);
  const text = runDocx(again, "read_document", { table: 1, include_format: true }).text;
  assert.match(text, /\(1,1\) \[[^\]]*아래 실선 0\.49mm #1F4E79[^\]]*배경 #FFFF99\]/);
});

test("format_table (DOCX): 바깥·안쪽 선, 선 없음은 nil", () => {
  const doc = docxSample();
  runDocx(doc, "format_table", { table: 1, format: { border: { outer: { width_mm: 0.5 }, inner: "none" } } });
  const again = DocxDocument.load(doc.toBytes());
  assert.equal(docxSide(docxTc(again, 1, 1), "w:top")["w:sz"], "11");
  assert.equal(docxSide(docxTc(again, 1, 1), "w:bottom")["w:val"], "nil");
  assert.equal(docxSide(docxTc(again, 2, 2), "w:left")["w:val"], "nil");
  const rows = findAll(findAll(again.body, "w:tbl")[0], "w:tr").length;
  assert.equal(docxSide(docxTc(again, rows, 1), "w:bottom")["w:sz"], "11");
});
