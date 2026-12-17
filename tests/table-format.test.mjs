// 표 서식과 글상자: AI가 표 전체 서식(여백·굵게)을 한 번에 주고, 글상자 안 글도 찾고 읽는다. 편집기의 칸 안 여백이 저장된다
import test from "node:test";
import assert from "node:assert/strict";
import { EditorState, TextSelection } from "prosemirror-state";
import { parseXml, serializeXml, child, findAll } from "../desktop/common/xml.js";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { runCommand as runHwpx } from "../desktop/hwpx/commands.js";
import { DocxDocument } from "../desktop/docx/package.js";
import { createBlankDocument as blankDocx } from "../desktop/docx/blank.js";
import { fillBlankDocument as fillDocx } from "../desktop/docx/ops.js";
import { runCommand as runDocx } from "../desktop/docx/commands.js";
import { hwpxToDoc, docToHwpx } from "../desktop/renderer/editor/hwpx/convert.js";
import { docxToDoc, docToDocx } from "../desktop/renderer/editor/docx/convert.js";
import { createStore } from "../desktop/renderer/editor/store.js";
import * as cmd from "../desktop/renderer/editor/commands.js";
import { sampleDocument, SAMPLE_MARKDOWN } from "./helpers.mjs";

const docxSample = () => {
  const doc = blankDocx({ title: "시험" });
  fillDocx(doc, SAMPLE_MARKDOWN);
  return DocxDocument.load(doc.toBytes());
};

/** 첫 표의 칸 요소들 */
const hwpxCells = (doc) => findAll(doc.sections[0].xml.root, "hp:tc");
const docxCells = (doc) => findAll(doc.body, "w:tc");

test("format_table (HWPX): 모든 칸의 여백을 넉넉하게, 굵게를 끈다", () => {
  const doc = sampleDocument();
  const text = runHwpx(doc, "format_table", { table: 1, format: { bold: false, padding_mm: { top: 1.5, bottom: 1.5, left: 2.5, right: 2.5 } } }).text;
  assert.match(text, /표 1의 칸 9개 서식을 바꿨어요/);
  const again = HwpxDocument.load(doc.toBytes());
  for (const tc of hwpxCells(again)) {
    assert.equal(tc.attrs.hasMargin, "1");
    assert.deepEqual({ ...child(tc, "hp:cellMargin").attrs }, { left: "709", right: "709", top: "425", bottom: "425" });
    for (const run of findAll(tc, "hp:run")) assert.equal(again.header.charPr(run.attrs.charPrIDRef)?.bold, false);
  }
});

test("set_table_cells (HWPX): 준 쪽만 여백을 바꾸고 나머지는 지금 여백을 지킨다", () => {
  const doc = sampleDocument();
  runHwpx(doc, "set_table_cells", { table: 1, cells: [{ row: 2, col: 1, format: { padding_mm: { top: 2 } } }] });
  const tc = hwpxCells(doc)[3];
  assert.deepEqual({ ...child(tc, "hp:cellMargin").attrs }, { left: "510", right: "510", top: "567", bottom: "141" });
  assert.throws(() => runHwpx(doc, "set_table_cells", { table: 1, cells: [{ row: 1, col: 1, format: { padding_mm: { middle: 1 } } }] }), /알 수 없는 쪽: middle/);
  assert.throws(() => runHwpx(doc, "format_table", { table: 1, format: { padding_mm: { top: 99 } } }), /0~30mm/);
});

test("format_table (DOCX): 칸 여백(w:tcMar)과 굵게 끄기", () => {
  const doc = docxSample();
  runDocx(doc, "format_table", { table: 1, format: { bold: false, padding_mm: { top: 1.5, left: 2.5 } } });
  const again = DocxDocument.load(doc.toBytes());
  for (const tc of docxCells(again)) {
    const tcMar = child(child(tc, "w:tcPr"), "w:tcMar");
    assert.equal(child(tcMar, "w:top").attrs["w:w"], "85");
    assert.equal(child(tcMar, "w:left").attrs["w:w"], "142");
    assert.equal(child(tcMar, "w:bottom"), null);
  }
  // 머리 행도 굵게가 꺼졌다 (글자에 w:b가 없거나 꺼짐)
  const tbl = findAll(again.body, "w:tbl")[0];
  for (const b of findAll(tbl, "w:b")) assert.ok(["0", "false"].includes(b.attrs["w:val"]), JSON.stringify(b.attrs));
});

test("글상자 안 글을 찾고 읽고 바꾼다 (HWPX)", () => {
  const doc = sampleDocument();
  const root = doc.sections[0].xml.root;
  const p = parseXml(
    '<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:rect id="1" zOrder="1"><hp:drawText lastWidth="1000" name="" editable="0"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER"><hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>제출 기한: 10월 31일</hp:t></hp:run></hp:p></hp:subList></hp:drawText></hp:rect><hp:t>안내</hp:t></hp:run></hp:p>'
  ).root;
  root.children.splice(root.children.length - 1, 0, p);
  assert.match(runHwpx(doc, "find_text", { query: "제출 기한" }).text, /글상자1 …【제출 기한】: 10월 31일/);
  assert.match(runHwpx(doc, "read_document", {}).text, /\] 안내\n {4}글상자1: 제출 기한: 10월 31일/);
  runHwpx(doc, "replace_text", { find: "10월 31일", replace: "11월 7일" });
  assert.match(HwpxDocument.load(doc.toBytes()).text(), /11월 7일/);
});

test("글상자 안 글을 찾고 읽는다 (DOCX, 옛 VML 사본은 한 번만)", () => {
  const doc = docxSample();
  const box = (text) => `<w:txbxContent><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:txbxContent>`;
  const p = parseXml(
    `<w:p><w:r><w:t>안내</w:t></w:r><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor><a:graphic><a:graphicData><wps:wsp><wps:txbx>${box("제출 기한: 10월 31일")}</wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape><v:textbox>${box("제출 기한: 10월 31일")}</v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>`
  ).root;
  const body = doc.body;
  body.children.splice(body.children.length - 1, 0, p);
  const found = runDocx(doc, "find_text", { query: "제출 기한" }).text;
  assert.equal(found.split("\n").length, 1);
  assert.match(found, /글상자1 …【제출 기한】/);
  assert.match(runDocx(doc, "read_document", {}).text, /\] 안내\n {4}글상자1: 제출 기한: 10월 31일/);
});

/** 편집기에서 커서를 첫 표 칸에 두고 command를 실행한 상태 */
const inFirstTable = (pm, command) => {
  let tablePos = null;
  pm.forEach((node, offset) => {
    if (tablePos === null && node.type.name === "table") tablePos = offset;
  });
  let state = EditorState.create({ doc: pm, selection: TextSelection.create(pm, tablePos + 4) });
  assert.equal(command(state, (tr) => (state = state.apply(tr))), true);
  return state;
};

test("편집기 칸 안 여백 (HWPX): 커서가 든 표 전체에 넉넉한 여백을 주면 칸 여백으로 저장하고 다시 열어도 그대로", () => {
  const doc = sampleDocument();
  const store = createStore();
  const state = inFirstTable(hwpxToDoc(doc, store), cmd.setCellPadding(cmd.CELL_PADDINGS.roomy));
  state.doc.check();
  docToHwpx(state.doc, doc, store);
  const again = HwpxDocument.load(doc.toBytes());
  for (const tc of hwpxCells(again)) {
    assert.equal(tc.attrs.hasMargin, "1");
    assert.deepEqual({ ...child(tc, "hp:cellMargin").attrs }, { left: "709", right: "709", top: "425", bottom: "425" });
  }
  let padded = 0;
  hwpxToDoc(again, createStore()).descendants((node) => {
    if (node.type.name === "table_cell" && node.attrs.padding?.top === 425) padded += 1;
  });
  assert.equal(padded, 9);
});

test("편집기 칸 안 여백: 고치지 않은 표는 원래 XML 그대로 (HWPX)", () => {
  const doc = sampleDocument();
  const before = serializeXml(doc.sections[0].xml);
  const store = createStore();
  docToHwpx(hwpxToDoc(doc, store), doc, store);
  assert.equal(serializeXml(doc.sections[0].xml), before);
});

test("편집기 칸 안 여백 (DOCX): w:tcMar로 저장한다", () => {
  const doc = docxSample();
  const store = createStore();
  const state = inFirstTable(docxToDoc(doc, store), cmd.setCellPadding(cmd.CELL_PADDINGS.wide));
  docToDocx(state.doc, doc, store);
  const again = DocxDocument.load(doc.toBytes());
  for (const tc of docxCells(again)) {
    const tcMar = child(child(tc, "w:tcPr"), "w:tcMar");
    assert.equal(child(tcMar, "w:top").attrs["w:w"], "170");
    assert.equal(child(tcMar, "w:left").attrs["w:w"], "198");
  }
});

test("표 밖에 커서가 있으면 칸 안 여백 명령은 하지 않는다", () => {
  const pm = hwpxToDoc(sampleDocument(), createStore());
  const state = EditorState.create({ doc: pm, selection: TextSelection.create(pm, 1) });
  assert.equal(cmd.setCellPadding(cmd.CELL_PADDINGS.roomy)(state), false);
});
