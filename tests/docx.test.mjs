// DOCX: 엔진(desktop/docx), 편집기 변환(renderer/editor/docx/convert.js), AI 명령, MCP.
// tests/fixtures/word-sample.docx는 Word로 만든 문서다 (제목·목록·병합한 표·링크·각주·필드·콘텐츠 컨트롤·그림·쪽 나누기·변경 추적·가로 구역).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { unzipSync, zipSync, strFromU8, strToU8 } from "fflate";
import { EditorState, TextSelection } from "prosemirror-state";
import { addRowAfter, mergeCells, CellSelection } from "prosemirror-tables";
import { DocxDocument } from "../desktop/docx/package.js";
import { createBlankDocument } from "../desktop/docx/blank.js";
import { runCommand } from "../desktop/docx/commands.js";
import { fillBlankDocument } from "../desktop/docx/ops.js";
import { formatNumber } from "../desktop/docx/numbering.js";
import { parseXml } from "../desktop/common/xml.js";
import { docxCss } from "../desktop/renderer/editor/docx/css.js";
import { blockList, paragraphText, tableGrid } from "../desktop/docx/text.js";
import { FORMATS, formatOfName } from "../desktop/formats.js";
import { docToDocx, docxToDoc } from "../desktop/renderer/editor/docx/convert.js";
import { createStore } from "../desktop/renderer/editor/store.js";
import { schema } from "../desktop/renderer/editor/schema.js";
import * as cmd from "../desktop/renderer/editor/commands.js";
import { TINY_PNG } from "./helpers.mjs";

const FIXTURE = new URL("./fixtures/word-sample.docx", import.meta.url);
const sample = () => DocxDocument.load(fs.readFileSync(FIXTURE));
const documentXml = (bytes) => strFromU8(unzipSync(bytes)["word/document.xml"]);
const filled = (markdown) => {
  const doc = createBlankDocument({ title: "시험" });
  fillBlankDocument(doc, markdown);
  return DocxDocument.load(doc.toBytes());
};

/** 편집기로 열어 fn(state)으로 고친 뒤 저장한 문서 */
const editWith = (doc, edit) => {
  const store = createStore();
  let state = EditorState.create({ doc: docxToDoc(doc, store) });
  state = edit(state) || state;
  state.doc.check();
  docToDocx(state.doc, doc, store);
  return DocxDocument.load(doc.toBytes());
};
const apply = (state, command) => {
  let next = state;
  command(state, (tr) => {
    next = state.apply(tr);
  });
  return next;
};
/** 글이 든 문단의 끝 자리 */
const endOf = (state, text) => {
  let found = null;
  state.doc.descendants((node, pos) => {
    if (found === null && node.type.name === "paragraph" && node.textContent.includes(text)) found = pos + node.nodeSize - 1;
    return found === null;
  });
  assert.ok(found !== null, text);
  return found;
};

test("DOCX: 열고 그대로 저장하면 zip 안 파일이 모두 같다", () => {
  const bytes = fs.readFileSync(FIXTURE);
  const before = unzipSync(bytes);
  const after = unzipSync(DocxDocument.load(bytes).toBytes({ touch: false }));
  assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort());
  for (const name of Object.keys(before)) assert.ok(Buffer.from(after[name]).equals(Buffer.from(before[name])), name);
});

test("DOCX: 스타일·테마 글꼴·목록 들여쓰기를 Word처럼 겹친다", () => {
  const doc = sample();
  const blocks = blockList(doc.body);
  const heading = blocks[0].el;
  const ctx = { pStyle: heading.children.find((item) => item.name === "w:pPr").children[0].attrs["w:val"] };
  const look = doc.header.charPr(doc.header.charId(ctx, null));
  assert.equal(look.size, 16);
  assert.equal(look.fonts.hangul, "맑은 고딕");
  const bullet = blocks[3].el;
  const para = doc.header.paraPr(doc.header.paraId({ pStyle: "a0" }, bullet.children[0]));
  // 직접 모양 left=880 hanging=440 (twip) → HWPUNIT
  assert.equal(para.left, 4400);
  assert.equal(para.indent, -2200);
  assert.ok(para.numbering);
  const count = doc.numbering.counter();
  assert.equal(count(para.numbering.numId, 0).text, "●");
});

test("DOCX: 쪽 나누기 규칙과 한글·영문 사이 간격을 스타일까지 읽는다", () => {
  const doc = sample();
  const read = (inner) => doc.header.paraPr(doc.header.paraId({ pStyle: "a0" }, parseXml(`<w:pPr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${inner}</w:pPr>`).root));
  const on = read('<w:keepNext/><w:keepLines/><w:widowControl/><w:autoSpaceDE/><w:autoSpaceDN/>');
  assert.deepEqual([on.keepWithNext, on.keepLines, on.widowControl, on.autoSpace], [true, true, true, { latin: true, digit: true }]);
  const off = read('<w:keepNext w:val="0"/><w:widowControl w:val="0"/><w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/>');
  assert.deepEqual([off.keepWithNext, off.keepLines, off.widowControl, off.autoSpace], [false, false, false, { latin: false, digit: false }]);
  // 한글 낱말 가운데서도 줄을 바꾸는 문단 (한국어 Word의 기본 스타일)
  assert.deepEqual([read('<w:wordWrap w:val="0"/>').breakWords, read("<w:wordWrap/>").breakWords], [true, false]);
  assert.match(docxCss(doc.header), new RegExp(`\\.pp-${read('<w:wordWrap w:val="0"/>').id}\\{[^}]*word-break:normal`));
  // 문장 부호를 여백으로 내미는 것은 호환 모드 14 이하의 문서만 (견본은 지금 Word가 만든 15)
  assert.equal(read("<w:overflowPunct/>").hangPunct, false);
  const files = unzipSync(fs.readFileSync(FIXTURE));
  const old = DocxDocument.load(zipSync({ ...files, "word/settings.xml": strToU8(strFromU8(files["word/settings.xml"]).replace(/(w:name="compatibilityMode"[^>]*w:val=")15"/, '$114"')) }));
  const oldRead = (inner) => old.header.paraPr(old.header.paraId({}, parseXml(`<w:pPr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${inner}</w:pPr>`).root));
  assert.deepEqual([oldRead("<w:keepNext/>").hangPunct, oldRead('<w:overflowPunct w:val="0"/>').hangPunct], [true, false]);
});

test("DOCX: 번호 모양", () => {
  assert.equal(formatNumber(3, "ganada"), "다");
  assert.equal(formatNumber(4, "upperRoman"), "IV");
  assert.equal(formatNumber(28, "lowerLetter"), "bb");
  assert.equal(formatNumber(2, "decimalEnclosedCircle"), "②");
  assert.equal(formatNumber(12, "koreanDigital"), "십이");
});

test("DOCX: 편집기로 열고 그대로 저장하면 본문 XML이 같다", () => {
  for (const doc of [sample(), filled("# 제목\n\n- 하나\n- 둘\n\n| 가 | 나 |\n| --- | --- |\n| 1 | 2 |")]) {
    const before = documentXml(doc.toBytes({ touch: false }));
    const store = createStore();
    const pm = docxToDoc(doc, store);
    pm.check();
    docToDocx(pm, doc, store);
    assert.equal(documentXml(doc.toBytes({ touch: false })), before);
  }
});

test("DOCX: 문단 하나를 고치면 그 문단만 새로 쓰고 표·그림은 원래 XML 그대로", () => {
  const doc = sample();
  const before = documentXml(doc.toBytes({ touch: false }));
  const saved = editWith(doc, (state) => state.apply(state.tr.insertText(" (고침)", endOf(state, "가운데 정렬 문단"))));
  const after = documentXml(saved.toBytes({ touch: false }));
  assert.match(saved.text(), /가운데 정렬 문단 \(고침\)/);
  const table = before.slice(before.indexOf("<w:tbl>"), before.indexOf("</w:tbl>"));
  assert.ok(after.includes(table));
  const drawing = before.slice(before.indexOf("<w:drawing>"), before.indexOf("</w:drawing>"));
  assert.ok(after.includes(drawing));
});

test("DOCX: 문단을 나누면 Word 문단 번호를 겹쳐 쓰지 않고, 구역 설정은 구역 끝 문단에만 남는다", () => {
  const doc = sample();
  const saved = editWith(doc, (state) => {
    // 구역 끝(빈) 문단에서 Enter
    let pos = null;
    state.doc.forEach((node, offset) => {
      if (node.attrs.extra?.["@sectPr"]) pos = offset + 1;
    });
    let next = state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos)));
    next = apply(next, cmd.splitParagraph);
    // 글이 있는 문단도 나눈다
    const at = endOf(next, "쪽 나누기 앞") - 3;
    next = next.apply(next.tr.setSelection(TextSelection.create(next.doc, at)));
    return apply(next, cmd.splitParagraph);
  });
  const xml = documentXml(saved.toBytes());
  const ids = [...xml.matchAll(/w14:paraId="([0-9A-F]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length, "paraId가 겹치지 않는다");
  // 구역 설정: 문단 안 1개 + 본문 끝 1개
  assert.equal((xml.match(/<w:sectPr/g) || []).length, 2);
  assert.match(saved.text(), /쪽 나누\n기 앞/);
});

test("DOCX: 링크 가운데 친 글은 링크에 남고, 콘텐츠 컨트롤에 글을 넣으면 안내 글 표시를 끈다", () => {
  const doc = sample();
  const saved = editWith(doc, (state) => {
    let next = state;
    // 링크 글 "위니브 누리집" 가운데에 글자를 넣는다
    let at = null;
    next.doc.descendants((node, pos) => {
      if (node.isText && node.text.includes("누리집") && node.marks.some((mark) => mark.type.name === "wrap")) at = pos + node.text.indexOf("누리집");
    });
    next = next.apply(next.tr.insertText("공식 ", at));
    // 콘텐츠 컨트롤 안내 글을 사용자 글로 바꾼다
    let range = null;
    next.doc.descendants((node, pos) => {
      if (node.isText && node.marks.some((mark) => mark.type.name === "wrap" && mark.attrs.kinds.includes("sdt"))) range = { from: pos, to: pos + node.nodeSize, marks: node.marks };
    });
    return next.apply(next.tr.replaceWith(range.from, range.to, schema.text("홍길동", range.marks)));
  });
  const xml = documentXml(saved.toBytes());
  const link = xml.slice(xml.indexOf("<w:hyperlink"), xml.indexOf("</w:hyperlink>"));
  assert.match(link, /공식 /);
  const sdt = xml.slice(xml.indexOf("<w:sdt>"), xml.indexOf("</w:sdt>"));
  assert.match(sdt, /홍길동/);
  assert.doesNotMatch(sdt, /showingPlcHdr/);
});

test("DOCX: 표에 행을 넣고 칸을 합쳐 저장해도 격자·세로 합침이 맞다", () => {
  const doc = sample();
  const saved = editWith(doc, (state) => {
    let first = null;
    state.doc.descendants((node, pos) => {
      if (first === null && node.type.name === "table_cell") first = pos;
      return first === null;
    });
    let next = state.apply(state.tr.setSelection(TextSelection.create(state.doc, first + 2)));
    next = apply(next, addRowAfter);
    // 새 둘째 행의 첫 두 칸을 합친다
    const cells = [];
    next.doc.descendants((node, pos) => {
      if (node.type.name === "table_cell") cells.push(pos);
    });
    next = next.apply(next.tr.setSelection(CellSelection.create(next.doc, cells[3], cells[4])));
    return apply(next, mergeCells);
  });
  const table = blockList(saved.body).find((block) => block.kind === "table").el;
  const grid = tableGrid(table);
  assert.equal(grid.rowCount, 5);
  assert.equal(grid.colCount, 3);
  // 모든 행이 격자 세 칸을 덮는다 (세로로 이어지는 칸 포함)
  for (const row of grid.rows) {
    const covered = row.cells.reduce((sum, cell) => sum + cell.colSpan, 0) + row.continued.reduce((sum, cell) => sum + cell.colSpan, 0);
    assert.equal(covered, 3);
  }
  assert.equal(grid.rows[1].cells[0].colSpan, 2);
  // 원래 세로 합친 칸(비고)은 그대로 2행
  assert.ok(grid.rows.some((row) => row.cells.some((cell) => cell.rowSpan === 2)));
});

test("DOCX AI: 제목은 Word 제목 스타일, 목록은 번호 정의, 표는 표 구분선으로 넣는다", () => {
  const doc = filled("본문");
  runCommand(doc, "insert_content", { markdown: "# 큰 제목\n\n- 가\n- 나\n\n1. 하나\n\n| a | b |\n| --- | --- |\n| 1 | 2 |" });
  const xml = documentXml(doc.toBytes());
  assert.match(xml, /<w:pStyle w:val="Heading1"\/>/);
  assert.match(xml, /<w:numPr><w:ilvl w:val="0"\/><w:numId w:val="\d+"\/><\/w:numPr>/);
  assert.match(xml, /<w:tblStyle w:val="TableGrid"\/>/);
  const read = runCommand(doc, "read_document", {}).text;
  assert.match(read, /\(제목 1.*\) 큰 제목/);
  assert.match(read, /목록 ●\) 가/);
  assert.match(read, /목록 1\.\) 하나/);
  const numbering = strFromU8(unzipSync(doc.toBytes())["word/numbering.xml"]);
  assert.equal((numbering.match(/<w:abstractNum /g) || []).length, 2);
});

test("DOCX AI: 읽기·바꾸기·표 칸·행·콘텐츠 컨트롤", () => {
  const doc = sample();
  const read = runCommand(doc, "read_document", {}).text;
  assert.match(read, /\[9\] 표 1 \(4행 × 3열\)/);
  assert.match(read, /\(2,3\) \(합침 2×1\)/);
  assert.match(runCommand(doc, "replace_text", { find: "누리집", replace: "홈페이지" }).text, /1곳/);
  runCommand(doc, "set_table_cells", { table: 1, cells: [{ row: 2, col: 3, text: "합친 칸" }] });
  assert.throws(() => runCommand(doc, "insert_table_rows", { table: 1, after_row: 2 }), /세로로 합친 칸/);
  runCommand(doc, "insert_table_rows", { table: 1, after_row: 3, rows: [["가", "나", "다"]] });
  assert.match(runCommand(doc, "list_fields", {}).text, /이름 '신청인' 안내 '.+' = \(비었음\)/);
  runCommand(doc, "fill_fields", { values: { 신청인: "홍길동" } });
  assert.match(runCommand(doc, "list_fields", {}).text, /= '홍길동'/);
  const reloaded = DocxDocument.load(doc.toBytes());
  const text = reloaded.text();
  for (const expected of ["위니브 홈페이지", "합친 칸", "가", "홍길동"]) assert.match(text, new RegExp(expected));
  const xml = documentXml(doc.toBytes());
  assert.match(xml.slice(xml.indexOf("<w:hyperlink"), xml.indexOf("</w:hyperlink>")), /홈페이지/);
});

test("DOCX AI: 그림 넣기·문단 모양·지우기", () => {
  const doc = filled("# 제목\n\n첫 문단\n\n둘째 문단");
  runCommand(doc, "insert_image", { after: 2, data: TINY_PNG });
  runCommand(doc, "format_paragraphs", { from: 2, align: "center", space_after: 0 });
  runCommand(doc, "delete_blocks", { from: 4 });
  const reloaded = DocxDocument.load(doc.toBytes());
  assert.equal(reloaded.binData.size, 1);
  const xml = documentXml(doc.toBytes());
  assert.match(xml, /<wp:inline/);
  assert.match(xml, /<w:jc w:val="center"\/>/);
  assert.doesNotMatch(reloaded.text(), /둘째 문단/);
});

test("DOCX AI: 가운데 정렬 문단 뒤에 넣은 본문은 가운데 정렬을 물려받지 않는다", () => {
  const doc = filled("# 제목\n\n첫 문단");
  runCommand(doc, "format_paragraphs", { from: 2, align: "center" });
  runCommand(doc, "insert_content", { after: 2, markdown: "새 본문" });
  const xml = documentXml(doc.toBytes());
  const at = xml.indexOf("새 본문");
  const para = xml.slice(xml.lastIndexOf("<w:p>", at) === -1 ? xml.lastIndexOf("<w:p ", at) : xml.lastIndexOf("<w:p>", at), at);
  assert.doesNotMatch(para, /w:jc w:val="center"/);
});

test("형식 목록: 확장자로 형식을 고르고, 새 DOCX 문서를 만든다", () => {
  assert.equal(formatOfName("a.DOCX").id, "docx");
  assert.equal(formatOfName("a.hwpx").id, "hwpx");
  assert.equal(formatOfName("a.doc"), null);
  const doc = FORMATS.docx.createBlank({ title: "새 문서" });
  FORMATS.docx.fillBlank(doc, "# 안녕\n\n본문");
  const reloaded = FORMATS.docx.load(doc.toBytes());
  assert.equal(reloaded.title, "새 문서");
  assert.deepEqual(blockList(reloaded.body).map((block) => paragraphText(block.el)), ["안녕", "본문"]);
});

test("MCP(앱 없이): DOCX를 읽고 고치면 원본 옆 'AI 수정' DOCX 사본에 쓴다, format: docx로 새 문서", async () => {
  const require = createRequire(import.meta.url);
  const { createServer } = require("../desktop/mcp/server.cjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-docx-mcp-"));
  try {
    const userDataDir = path.join(root, "user");
    const docs = path.join(root, "docs");
    fs.mkdirSync(userDataDir);
    fs.mkdirSync(docs);
    fs.writeFileSync(path.join(userDataDir, "settings.json"), JSON.stringify({ aiFolders: [docs] }));
    fs.copyFileSync(FIXTURE, path.join(docs, "보고.docx"));
    fs.writeFileSync(path.join(docs, "옛.doc"), "x");
    const messages = [];
    const server = createServer({ userDataDir, live: false, write: (message) => messages.push(message) });
    await server.handle({ jsonrpc: "2.0", id: "fixture-initialize", method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "docx-mcp-test", version: "1" } } });
    let id = 0;
    const call = async (name, args = {}) => {
      id += 1;
      await server.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
      const result = messages.find((message) => message.id === id).result;
      return { text: result.content[0].text, error: !!result.isError };
    };
    assert.match((await call("list_documents")).text, /보고\.docx/);
    assert.match((await call("read_document", { path: "보고.docx" })).text, /사업 계획서/);
    const edited = await call("replace_text", { path: "보고.docx", find: "끝.", replace: "끝!" });
    assert.equal(edited.error, false, edited.text);
    assert.match(edited.text, /보고 \(AI 수정\)\.docx/);
    assert.match(DocxDocument.load(fs.readFileSync(path.join(docs, "보고 (AI 수정).docx"))).text(), /끝!/);
    assert.match((await call("read_document", { path: "옛.doc" })).text, /옛 Word 파일/);
    const created = await call("create_document", { title: "회의록", format: "docx", markdown: "# 회의록\n\n- 안건" });
    assert.equal(created.error, false, created.text);
    assert.match(DocxDocument.load(fs.readFileSync(path.join(docs, "회의록.docx"))).text(), /안건/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("DOCX 편집기: 각주 번호는 w:id가 아니라 나온 차례, 사용자 표시 각주는 번호를 그리지 않는다", () => {
  const doc = sample();
  const refs = [];
  const visit = (el) => { if (el.name === "w:footnoteReference") refs.push(el); (el.children || []).forEach((item) => typeof item !== "string" && visit(item)); };
  visit(doc.body);
  assert.ok(refs.length >= 1);
  // 다른 프로그램이 쓴 것처럼 id를 띄엄띄엄, 사용자 표시 각주 하나 더하기
  refs.forEach((el, i) => { el.attrs["w:id"] = String(40 + i * 3); });
  const p = { name: "w:p", attrs: {}, children: [
    { name: "w:r", attrs: {}, children: [{ name: "w:footnoteReference", attrs: { "w:customMarkFollows": "1", "w:id": "90" }, children: [] }, { name: "w:t", attrs: {}, children: ["†"] }] },
    { name: "w:r", attrs: {}, children: [{ name: "w:footnoteReference", attrs: { "w:id": "91" }, children: [] }] },
  ] };
  const body = doc.body.children;
  body.splice(body.findIndex((item) => item.name === "w:sectPr"), 0, p);
  const labels = [];
  docxToDoc(doc, createStore()).descendants((node) => { if (node.type.name === "object" && node.attrs.kind === "note") labels.push(node.attrs.label); });
  assert.deepEqual(labels, [...refs.map((_, i) => String(i + 1)), "", String(refs.length + 1)]);
});

test("DOCX 화면: 한 줄보다 좁은 배수 줄 간격은 글자 글꼴마다의 한 줄 높이로 (줄이 겹치지 않게)", async () => {
  const { docxCss } = await import("../desktop/renderer/editor/docx/css.js");
  const doc = sample();
  const p = doc.body.children.find((item) => item.name === "w:p" && JSON.stringify(item).includes("w:t"));
  let pPr = p.children.find((item) => item.name === "w:pPr");
  if (!pPr) p.children.unshift((pPr = { name: "w:pPr", attrs: {}, children: [] }));
  pPr.children = pPr.children.filter((item) => item.name !== "w:spacing");
  pPr.children.push({ name: "w:spacing", attrs: { "w:line": "180", "w:lineRule": "auto" }, children: [] });
  docxToDoc(doc, createStore());
  const css = docxCss(doc.header);
  assert.match(css, /\.cp-\d+\{[^}]*--lf:[\d.]+/);
  assert.match(css, /p\.pp-\d+ > \[class\*="cp-"\][^{]*\{line-height:max\(0\.5em, calc\(0\.75 \* var\(--lf, 1\.2\) \* 1em\)\)\}/);
  assert.doesNotMatch(css, /calc\(1 \* var\(--lf/);
});
