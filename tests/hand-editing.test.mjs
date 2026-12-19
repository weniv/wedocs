// 1.3.0 손 편집: 붙인 HTML의 모양 읽기, 표 마지막 칸 Tab, 셀 테두리/배경·문단 모양을 바꾼 Word 문서의 저장 결과
import test from "node:test";
import assert from "node:assert/strict";
import { EditorState, TextSelection } from "prosemirror-state";
import { CellSelection, TableMap, goToNextCell } from "prosemirror-tables";
import { chainCommands } from "prosemirror-commands";
import { child, elements, findAll, serializeNode } from "../desktop/common/xml.js";
import { DocxDocument } from "../desktop/docx/package.js";
import { createBlankDocument as blankDocx } from "../desktop/docx/blank.js";
import { fillBlankDocument as fillDocx } from "../desktop/docx/ops.js";
import { docxToDoc, docToDocx } from "../desktop/renderer/editor/docx/convert.js";
import { hwpxToDoc, docToHwpx } from "../desktop/renderer/editor/hwpx/convert.js";
import { createStore } from "../desktop/renderer/editor/store.js";
import * as cmd from "../desktop/renderer/editor/commands.js";
import { addRowAtTableEnd } from "../desktop/renderer/editor/tableKeys.js";
import { cellBackground, classRules, hasVisibleBorder, hexColor, inlineLook, parseCopiedLook, parseStyle, wordListMarker } from "../desktop/renderer/editor/paste.js";
import fs from "node:fs";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { sampleDocument, SAMPLE_MARKDOWN } from "./helpers.mjs";

const docxSample = () => {
  const doc = blankDocx({ title: "시험" });
  fillDocx(doc, SAMPLE_MARKDOWN);
  return DocxDocument.load(doc.toBytes());
};
const firstTablePos = (pm) => { let found = null; pm.forEach((node, offset) => { if (found === null && node.type.name === "table") found = offset; }); return found; };
const inCell = (pm, row, col) => {
  const tablePos = firstTablePos(pm), map = TableMap.get(pm.nodeAt(tablePos));
  return EditorState.create({ doc: pm, selection: TextSelection.create(pm, tablePos + 1 + map.map[row * map.width + col] + 2) });
};
const run = (state, command) => { let next = state; assert.equal(command(state, (tr) => (next = state.apply(tr))), true); return next; };
const tcPrs = (doc) => findAll(doc.body, "w:tc").map((tc) => serializeNode(child(tc, "w:tcPr")));

test("붙인 HTML: 태그·style에서 굵게·기울임·밑줄·취소선·색을 읽고 바깥 모양을 물려받는다", () => {
  assert.deepEqual(inlineLook("b", ""), { bold: true, italic: false, underline: false, strike: false, color: null });
  const outer = inlineLook("span", "font-style: italic; color: rgb(255, 0, 0)");
  assert.deepEqual(outer, { bold: false, italic: true, underline: false, strike: false, color: "#FF0000" });
  assert.deepEqual(inlineLook("span", "font-weight:700;text-decoration:underline line-through", outer), { bold: true, italic: true, underline: true, strike: true, color: "#FF0000" });
  assert.equal(inlineLook("strong", "font-weight: normal").bold, false, "style이 태그보다 나중이다 (Google 문서의 b style=normal)");
  assert.equal(hexColor("#abc"), "#AABBCC");
  assert.equal(hexColor("windowtext"), null);
  assert.equal(hexColor("rgba(0, 0, 0, 0)"), null);
});

test("붙인 표: 보이는 테두리와 칸 배경만 옮긴다", () => {
  assert.equal(hasVisibleBorder("1", ""), true);
  assert.equal(hasVisibleBorder(null, "border: solid windowtext 1.0pt"), true, "Word 클립보드");
  assert.equal(hasVisibleBorder(null, "border: none"), false);
  assert.equal(hasVisibleBorder("0", "border-top: 0px solid"), false);
  assert.equal(hasVisibleBorder(null, "padding: 4px"), false);
  assert.equal(cellBackground(null, "background: #FFFF00"), "#FFFF00");
  assert.equal(cellBackground("#ffffff", ""), null, "흰 배경은 칠하지 않는다");
});

test("표 마지막 칸의 Tab: 아래에 줄을 넣고 새 줄 첫 칸으로 간다 (다른 칸에서는 다음 칸)", () => {
  const store = createStore();
  const pm = docxToDoc(docxSample(), store);
  const table = pm.nodeAt(firstTablePos(pm)), map = TableMap.get(table);
  const tab = chainCommands(goToNextCell(1), addRowAtTableEnd);
  assert.equal(addRowAtTableEnd(inCell(pm, 0, 0)), false, "마지막 칸이 아니면 넘긴다");
  const next = run(inCell(pm, map.height - 1, map.width - 1), tab);
  const after = next.doc.nodeAt(firstTablePos(next.doc));
  assert.equal(after.childCount, table.childCount + 1);
  const $from = next.selection.$from;
  let cellDepth = $from.depth; while ($from.node(cellDepth).type.name !== "table_cell") cellDepth -= 1;
  const newMap = TableMap.get(after);
  assert.equal($from.before(cellDepth) - firstTablePos(next.doc) - 1, newMap.map[map.height * newMap.width], "새 줄 첫 칸");
});

test("Word 셀 테두리/배경: 고른 칸만 w:tcBorders·w:shd를 새로 적고 다른 칸의 w:tcPr은 그대로 둔다", () => {
  const original = docxSample();
  const before = tcPrs(original);
  const doc = docxSample();
  const store = createStore();
  let state = inCell(docxToDoc(doc, store), 1, 1);
  assert.deepEqual(cmd.currentCellLook(state, doc.header), { border: true, fill: null });
  state = run(state, cmd.setCellBorderFill(doc.header, { border: { border: "SOLID", width: "0.4 mm" }, fill: "#FFFF00" }));
  assert.deepEqual(cmd.currentCellLook(state, doc.header), { border: true, fill: "#FFFF00" });
  docToDocx(state.doc, doc, store);
  const saved = DocxDocument.load(doc.toBytes());
  const after = tcPrs(saved);
  const map = TableMap.get(state.doc.nodeAt(firstTablePos(state.doc)));
  const changed = 1 * map.width + 1;
  after.forEach((xml, index) => { if (index !== changed) assert.equal(xml, before[index], `칸 ${index}`); });
  assert.match(after[changed], /<w:shd [^>]*w:fill="FFFF00"/);
  assert.match(after[changed], /<w:tcBorders>.*w:val="single"/);
  // 배경을 지우면 w:shd도 없앤다
  const store2 = createStore();
  let state2 = inCell(docxToDoc(saved, store2), 1, 1);
  state2 = run(state2, cmd.setCellBorderFill(saved.header, { fill: null }));
  docToDocx(state2.doc, saved, store2);
  assert.doesNotMatch(tcPrs(DocxDocument.load(saved.toBytes()))[changed], /w:shd/);
});

test("Word 문단 모양: 첫 줄 들여쓰기·문단 아래 간격이 저장되고 다른 문단은 그대로다", () => {
  const doc = docxSample();
  const store = createStore();
  const pm = docxToDoc(doc, store);
  const pPrsBefore = elements(doc.body, "w:p").map((p) => serializeNode(child(p, "w:pPr") || { name: "none", attrs: {}, children: [] }));
  let target = null;
  pm.forEach((node, offset) => { if (target === null && node.type.name === "paragraph" && node.textContent.startsWith("담당")) target = offset; });
  let state = EditorState.create({ doc: pm, selection: TextSelection.create(pm, target + 1) });
  state = run(state, cmd.setParaStyle(doc.header, { indent: 1000, next: 1200 }));
  docToDocx(state.doc, doc, store);
  const saved = DocxDocument.load(doc.toBytes());
  const paragraphs = elements(saved.body, "w:p");
  const index = paragraphs.findIndex((p) => serializeNode(p).includes("담당"));
  const pPr = serializeNode(child(paragraphs[index], "w:pPr"));
  assert.match(pPr, /<w:ind [^>]*w:firstLine="200"/);
  assert.match(pPr, /<w:spacing [^>]*w:after="240"/);
  paragraphs.forEach((p, i) => { if (i !== index) assert.equal(serializeNode(child(p, "w:pPr") || { name: "none", attrs: {}, children: [] }), pPrsBefore[i], `문단 ${i}`); });
});

test("이전 HWPX 편집기의 셀 테두리/배경도 고른 칸의 borderFillIDRef만 바꾼다", () => {
  const hdoc = sampleDocument();
  const store = createStore();
  let state = inCell(hwpxToDoc(hdoc, store), 1, 0);
  const before = findAll(hdoc.sections[0].xml.root, "hp:tc").map((tc) => tc.attrs.borderFillIDRef);
  state = run(state, cmd.setCellBorderFill(hdoc.header, { fill: "#FFFF00" }));
  docToHwpx(state.doc, hdoc, store);
  const saved = HwpxDocument.load(hdoc.toBytes());
  const after = findAll(saved.sections[0].xml.root, "hp:tc").map((tc) => tc.attrs.borderFillIDRef);
  const map = TableMap.get(state.doc.nodeAt(firstTablePos(state.doc)));
  after.forEach((id, index) => { if (index !== map.width) assert.equal(id, before[index]); });
  assert.notEqual(after[map.width], before[map.width]);
  assert.equal(saved.header.borderFill(after[map.width]).fill, "#FFFF00");
});

test("고른 칸 여러 개에 한 번에 (실행 취소 한 단계)", () => {
  const doc = docxSample();
  const store = createStore();
  const pm = docxToDoc(doc, store);
  const tablePos = firstTablePos(pm), map = TableMap.get(pm.nodeAt(tablePos));
  const state = EditorState.create({ doc: pm, selection: CellSelection.create(pm, tablePos + 1 + map.map[map.width], tablePos + 1 + map.map[map.width + 1]) });
  let count = 0;
  cmd.setCellBorderFill(doc.header, { border: { border: "NONE" }, fill: null })(state, () => { count += 1; });
  assert.equal(count, 1);
});

// ── 독립 검토(2026-11-10)에서 찾은 것 ──

/** Word로 만든 문서(표 스타일 "눈금 표 4 - 강조색 1", 세로 병합 R2C1+R3C1, 가로 병합 R1C2+R1C3). 지은이 정보는 지웠다 */
const styledTable = () => DocxDocument.load(fs.readFileSync(new URL("./fixtures/word-styled-table.docx", import.meta.url)));
const cellAt = (pm, row, col) => { const tablePos = firstTablePos(pm), map = TableMap.get(pm.nodeAt(tablePos)); return tablePos + 1 + map.map[row * map.width + col]; };
const editStyled = (row, col, change) => {
  const doc = styledTable(), store = createStore(), pm = docxToDoc(doc, store);
  let state = EditorState.create({ doc: pm, selection: TextSelection.create(pm, cellAt(pm, row, col) + 2) });
  const ok = cmd.setCellBorderFill(doc.header, change)(state, (tr) => { state = state.apply(tr); });
  docToDocx(state.doc, doc, store);
  return { ok, saved: DocxDocument.load(doc.toBytes()) };
};

test("셀 테두리/배경: 아무것도 안 바꾸면 명령이 일하지 않고 문서도 그대로다", () => {
  const before = tcPrs(styledTable());
  const { ok, saved } = editStyled(1, 1, {});
  assert.equal(ok, false);
  assert.deepEqual(tcPrs(saved), before);
});

test("셀 테두리/배경: 배경만 바꾸면 w:shd만 적고 표 스타일의 테두리(w:tcBorders 없음)는 그대로 둔다", () => {
  const before = tcPrs(styledTable());
  const { saved } = editStyled(1, 1, { fill: "#FFFF00" });
  const after = tcPrs(saved);
  const changed = after.findIndex((xml, index) => xml !== before[index]);
  assert.ok(changed >= 0);
  assert.match(after[changed], /<w:shd [^>]*w:fill="FFFF00"/);
  assert.doesNotMatch(after[changed], /<w:tcBorders>/, "표 스타일 테두리를 덮어쓰지 않는다");
  assert.equal(after.filter((xml, index) => xml !== before[index]).length, 1, "그 칸 하나만");
});

test("셀 테두리/배경: 세로로 합친 칸은 아래 조각(w:vMerge)에도 같은 배경·테두리를 적는다", () => {
  const { saved } = editStyled(1, 0, { border: { border: "SOLID", width: "0.4 mm" }, fill: "#FFA500" });
  const tcs = findAll(saved.body, "w:tc").map((tc) => serializeNode(child(tc, "w:tcPr")));
  const pieces = tcs.filter((xml) => /<w:vMerge/.test(xml));
  assert.equal(pieces.length, 2, "시작 칸과 이어지는 칸");
  for (const xml of pieces) {
    assert.match(xml, /w:fill="FFA500"/);
    assert.match(xml, /<w:tcBorders>.*w:sz="9"/);
  }
});

test("이전 HWPX 편집기: 배경만 바꾸면 네 변은 원래 테두리·배경 번호의 것 그대로다", () => {
  const hdoc = sampleDocument();
  const store = createStore();
  let state = inCell(hwpxToDoc(hdoc, store), 1, 0);
  const before = hdoc.header.borderFill(state.selection.$from.node(state.selection.$from.depth - 1).attrs.borderFill);
  state = run(state, cmd.setCellBorderFill(hdoc.header, { fill: "#00FF00" }));
  const after = hdoc.header.borderFill(state.selection.$from.node(state.selection.$from.depth - 1).attrs.borderFill);
  for (const side of ["left", "right", "top", "bottom"]) assert.deepEqual(after[side], before[side], side);
  assert.equal(after.fill, "#00FF00");
});

test("붙인 HTML: <style>의 class 규칙, 이름 있는 색, 따옴표 든 값, Word 목록 기호, 복사한 wedocs 모양", () => {
  const rules = classRules(".xl65{border:.5pt solid windowtext;background:#FFC000;color:red;font-weight:700} p.MsoNormal, .a{margin:0} @page{size:A4}");
  assert.match(rules[".xl65"], /font-weight:700/);
  assert.equal(rules["p.msonormal"], "margin:0");
  assert.equal(rules["@page"], undefined);
  assert.equal(hexColor("yellow"), "#FFFF00");
  assert.equal(hexColor("Orange"), "#FFA500");
  assert.equal(parseStyle('font-weight:"bold"')["font-weight"], "bold");
  assert.equal(inlineLook("span", 'font-weight:"bold";color:#ff0000').bold, true, "한글 HTML 모양");
  assert.equal(wordListMarker("1.   "), "1. ");
  assert.equal(wordListMarker("·"), "• ");
  assert.equal(wordListMarker("가)"), "가) ");
  assert.deepEqual(parseCopiedLook('{"bold":true,"color":"#c00000","size":16,"font":"맑은 고딕","x":1}'), { bold: true, color: "#C00000", size: 16, font: "맑은 고딕" });
  assert.equal(parseCopiedLook("{bad"), null);
  assert.deepEqual(parseCopiedLook('{"size":9999,"color":"red"}'), {}, "범위 밖·형식이 다른 값은 버린다");
});

test("붙인 <style> 읽기는 중괄호 없는 긴 글·긴 선택자에서도 멈추지 않는다 (재검토 4)", () => {
  for (const css of ["a".repeat(200 * 1024), ".x ".repeat(100 * 1024), `${"p{a:b}".repeat(20000)}.xl65{color:red}`, "x".repeat(2 * 1024 * 1024)]) {
    const started = performance.now();
    classRules(css);
    assert.ok(performance.now() - started < 500, `${css.length}자: ${Math.round(performance.now() - started)}ms`);
  }
  assert.equal(classRules(`${"p{a:b}".repeat(100)}.xl65{color:red}`)[".xl65"], "color:red");
});

test("손으로 넣은 XML 금지 제어 문자(\\f·\\u0001·짝 없는 서로게이트)는 저장 때 정리돼 다시 열린다 (DOCX·HWPX)", () => {
  const dirty = "가\f나\u0001다\r라\uD800마";
  const clean = "가 나다라마";
  for (const kind of ["docx", "hwpx"]) {
    const doc = kind === "docx" ? docxSample() : sampleDocument();
    const store = createStore();
    const pm = kind === "docx" ? docxToDoc(doc, store) : hwpxToDoc(doc, store);
    let start = null;
    pm.forEach((node, offset) => { if (start === null && node.type.name === "paragraph" && node.content.size) start = offset + 1; });
    const state = EditorState.create({ doc: pm, selection: TextSelection.create(pm, start) });
    const edited = state.apply(state.tr.insertText(dirty, start));
    if (kind === "docx") docToDocx(edited.doc, doc, store); else docToHwpx(edited.doc, doc, store);
    const bytes = doc.toBytes();
    const saved = kind === "docx" ? DocxDocument.load(bytes) : HwpxDocument.load(bytes);
    const xml = serializeNode(kind === "docx" ? saved.body : saved.sections[0].xml.root);
    assert.doesNotMatch(xml, /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF]/, kind);
    assert.ok(xml.includes(clean), `${kind}: 정리된 글이 남는다`);
  }
});
