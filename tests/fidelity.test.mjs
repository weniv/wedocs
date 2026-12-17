// "고치지 않은 곳은 원래 파일 그대로": 실제 문서에서 찾은 짜임을 합성 문서로 재현한다.
import test from "node:test";
import assert from "node:assert/strict";
import { unzipSync, strFromU8, zipSync } from "fflate";
import { Fragment, Slice } from "prosemirror-model";
import { child, cloneNode, elements, findAll, parseXml, serializeNode, serializeXml } from "../desktop/common/xml.js";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { DocxDocument } from "../desktop/docx/package.js";
import { createBlankDocument as blankDocx } from "../desktop/docx/blank.js";
import { fillBlankDocument as fillDocx } from "../desktop/docx/ops.js";
import { docToHwpx, hwpxToDoc } from "../desktop/renderer/editor/hwpx/convert.js";
import { createStore } from "../desktop/renderer/editor/store.js";
import { schema } from "../desktop/renderer/editor/schema.js";
import { sampleDocument } from "./helpers.mjs";

const sameBytes = (a, b) => Buffer.from(a).equals(Buffer.from(b));

test("XML: 속성 사이 공백·' />'·&#xA;·섞인 '>'·CDATA를 읽은 그대로 다시 쓴다", () => {
  const text =
    '<w:document  xmlns:w="urn:w"><w:p><w:pPr><w:spacing w:before="0" w:after="0" /></w:pPr>' +
    '<w:r><w:t>a > b</w:t><w:t>c &gt; d</w:t><w:t xml:space="preserve">"따옴" &#x41;</w:t></w:r>' +
    '<wp:docPr descr="줄&#xA;바꿈"/><w:instr><![CDATA[x < y]]></w:instr></w:p></w:document>';
  const xml = parseXml(text);
  assert.equal(serializeXml(xml), text);
  // 고친 속성·글은 표준 모양으로 쓴다
  const spacing = findAll(xml.root, "w:spacing")[0];
  spacing.attrs["w:after"] = "120";
  const t = findAll(xml.root, "w:t")[1];
  t.children = ["e > f"];
  const out = serializeXml(xml);
  assert.match(out, /<w:spacing w:before="0" w:after="120"\/>/);
  assert.match(out, /<w:t>e &gt; f<\/w:t>/);
  assert.match(out, /<w:t>a > b<\/w:t>/);
  // 복사한 요소도 읽은 모양을 지닌다 (편집기는 고치지 않은 문단을 복사해 다시 쓴다)
  assert.equal(serializeNode(cloneNode(findAll(xml.root, "wp:docPr")[0])), '<wp:docPr descr="줄&#xA;바꿈"/>');
});

test("XML: 한글처럼 '>'를 그대로 쓴 문서는 새 글의 '>'도 그대로 쓴다", () => {
  const xml = parseXml("<a><t>1 > 0</t></a>");
  findAll(xml.root, "t")[0].children = ["2 > 1 ]]> 끝"];
  assert.equal(serializeXml(xml), "<a><t>2 > 1 ]]&gt; 끝</t></a>");
});

test("HWPX: 고치지 않고 저장하면 미리 보기 글(Preview/PrvText.txt)까지 그대로, 고치면 새로 쓴다", () => {
  const doc = sampleDocument("첫 문단\n\n둘째 문단");
  const files = new Map(doc.files);
  // 한글이 쓴 미리 보기 (엔진이 만드는 모양과 다르다)
  const preview = new TextEncoder().encode("<첫 문단>\r\n<둘째 문단>\r\n");
  files.set("Preview/PrvText.txt", preview);
  doc.files = files;
  const reloaded = HwpxDocument.load(doc.toBytes());
  reloaded.files.set("Preview/PrvText.txt", preview);
  const untouched = unzipSync(reloaded.toBytes({ touch: false }));
  assert.ok(sameBytes(untouched["Preview/PrvText.txt"], preview));
  for (const [name, bytes] of reloaded.files) assert.ok(sameBytes(untouched[name], bytes), name);

  const store = createStore();
  let pm = hwpxToDoc(reloaded, store);
  const end = pm.child(0).nodeSize - 1;
  pm = pm.replace(end, end, new Slice(Fragment.from(schema.text(" 고침", pm.child(0).firstChild.marks)), 0, 0));
  docToHwpx(pm, reloaded, store);
  const edited = unzipSync(reloaded.toBytes({ touch: false }));
  assert.match(strFromU8(edited["Preview/PrvText.txt"]), /첫 문단 고침/);
});

/** 합친 칸이 많은 서식 표: 한 칸짜리 칸만으로는 둘째 열 너비를 알 수 없고, 표 너비(hp:sz)도 칸 합과 조금 다르다 */
const mergedForm = () => {
  const doc = sampleDocument("| a | b |\n| --- | --- |\n| c | d |");
  const root = doc.sections[0].xml.root;
  const tbl = findAll(root, "hp:tbl")[0];
  const template = elements(elements(tbl, "hp:tr")[0], "hp:tc")[0];
  const cell = (text, col, row, colSpan, width) => {
    const tc = cloneNode(template);
    tc.attrs.header = "0";
    const p = findAll(tc, "hp:p")[0];
    findAll(p, "hp:t")[0].children = [text];
    child(tc, "hp:cellAddr").attrs = { colAddr: String(col), rowAddr: String(row) };
    child(tc, "hp:cellSpan").attrs = { colSpan: String(colSpan), rowSpan: "1" };
    child(tc, "hp:cellSz").attrs = { width: String(width), height: "1000" };
    return tc;
  };
  const rows = [
    [cell("이름", 0, 0, 2, 8000), cell("값", 2, 0, 1, 2000)],
    [cell("구분", 0, 1, 1, 3000), cell("내용", 1, 1, 2, 7000)],
  ];
  tbl.children = [...tbl.children.filter((item) => item.name !== "hp:tr"), ...rows.map((cells) => ({ name: "hp:tr", attrs: {}, children: cells }))];
  tbl.attrs.colCnt = "3";
  child(tbl, "hp:sz").attrs.width = "10500";
  // 한글은 용지 설정과 표를 같은 글자 모양의 다른 토막에 둔다
  const outer = root.children.find((item) => item.name === "hp:p" && findAll(item, "hp:tbl").length);
  const run = elements(outer, "hp:run")[0];
  const at = run.children.indexOf(tbl);
  outer.children.splice(outer.children.indexOf(run) + 1, 0, { name: "hp:run", attrs: { ...run.attrs }, children: run.children.splice(at) });
  return HwpxDocument.load(doc.toBytes());
};

const editCell = (doc, text, suffix) => {
  const store = createStore();
  let pm = hwpxToDoc(doc, store);
  let at = null;
  pm.descendants((node, pos) => {
    if (at === null && node.isTextblock && node.textContent === text) at = { pos: pos + node.nodeSize - 1, marks: node.firstChild.marks };
    return at === null;
  });
  pm = pm.replace(at.pos, at.pos, new Slice(Fragment.from(schema.text(suffix, at.marks)), 0, 0));
  docToHwpx(pm, doc, store);
  return HwpxDocument.load(doc.toBytes());
};

test("HWPX: 합친 칸이 많은 표에서 칸 하나를 고쳐도 다른 칸의 너비·자리는 그대로다", () => {
  const doc = mergedForm();
  const before = findAll(doc.sections[0].xml.root, "hp:tc").map((tc) => serializeNode(tc));
  const after = findAll(editCell(doc, "구분", "!").sections[0].xml.root, "hp:tc").map((tc) => serializeNode(tc));
  const changed = before.filter((xml, i) => xml !== after[i]);
  assert.equal(changed.length, 1);
  assert.match(changed[0], /구분/);
  const widths = after.map((xml) => xml.match(/<hp:cellSz width="(\d+)"/)[1]);
  assert.deepEqual(widths, ["8000", "2000", "3000", "7000"]);
});

test("HWPX: 표 칸을 고치면 표를 품은 문단은 토막·용지 설정을 그대로 두고 표만 갈아 끼운다", () => {
  const doc = mergedForm();
  const outer = (d) => d.sections[0].xml.root.children.find((item) => item.name === "hp:p" && findAll(item, "hp:tbl").length);
  const before = outer(doc);
  const runsBefore = elements(before, "hp:run").map((run) => run.children.map((item) => item.name).join(","));
  const edited = outer(editCell(doc, "값", "?"));
  const runsAfter = elements(edited, "hp:run").map((run) => run.children.map((item) => item.name).join(","));
  assert.deepEqual(runsAfter, runsBefore);
  assert.equal(serializeNode(findAll(edited, "hp:secPr")[0]), serializeNode(findAll(before, "hp:secPr")[0]));
  // 표 높이가 바뀌었을 수 있으니 표 문단의 줄 배치만 뺀다
  assert.equal(child(edited, "hp:linesegarray"), null);
  assert.match(serializeNode(findAll(edited, "hp:tbl")[0]), /값\?/);
});

test("DOCX: Word가 아닌 프로그램이 쓴 XML(' />', 속성 사이 공백)도 고치지 않으면 그대로", () => {
  const blank = blankDocx({ title: "시험" });
  fillDocx(blank, "첫 문단\n\n둘째 문단");
  const files = unzipSync(blank.toBytes());
  const xml = strFromU8(files["word/document.xml"]).replace("<w:document ", "<w:document  ").replace(/\/>/g, " />");
  files["word/document.xml"] = new TextEncoder().encode(xml);
  const doc = DocxDocument.load(zipSync(files));
  const out = unzipSync(doc.toBytes({ touch: false }));
  assert.equal(strFromU8(out["word/document.xml"]), xml);
});
