// HWPX 화면 배치 정보 (renderer/editor/hwpx/layout.js·convert.js·css.js): 저장할 XML은 그대로 두고 화면 정보만 붙인다
import test from "node:test";
import assert from "node:assert/strict";
import { Fragment, Slice } from "prosemirror-model";
import { findAll, parseXml, serializeNode, serializeXml } from "../desktop/common/xml.js";
import { schema } from "../desktop/renderer/editor/schema.js";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { docToHwpx, hwpxToDoc } from "../desktop/renderer/editor/hwpx/convert.js";
import { headerCss } from "../desktop/renderer/editor/hwpx/css.js";
import { nodeHints } from "../desktop/renderer/editor/plugins.js";
import { createStore } from "../desktop/renderer/editor/store.js";
import { sampleDocument } from "./helpers.mjs";

const sectionXml = (doc) => doc.sections.map((section) => serializeXml(section.xml));
const topParagraphs = (doc) => doc.sections[0].xml.root.children.filter((item) => item.name === "hp:p");
const tableParagraph = (doc) => topParagraphs(doc).find((p) => findAll(p, "hp:tbl").length);

test("문단 기준으로 떠 있는 표에 앵커 문단 간격을 중복하지 않고 원래 XML은 유지한다", () => {
  const doc = sampleDocument();
  const p = tableParagraph(doc);
  const table = findAll(p, "hp:tbl")[0];
  Object.assign(findAll(table, "hp:pos")[0].attrs, { treatAsChar: "0", vertRelTo: "PARA", vertOffset: "0" });
  p.attrs.paraPrIDRef = String(doc.header.ensureParaPr(p.attrs.paraPrIDRef, { prev: 3000, next: 2000 }));
  const before = sectionXml(doc), store = createStore();
  const pm = hwpxToDoc(doc, store);
  let hint;
  pm.forEach((node) => { if (node.type.name === "table" && !hint) hint = nodeHints.get(node); });
  assert.equal(hint.spaceBefore, 0);
  assert.match(hint.style, /margin-top:2\.83pt;margin-bottom:2\.83pt/);
  docToHwpx(pm, doc, store);
  assert.deepEqual(sectionXml(doc), before);
});

test("표 문단의 쪽 나눔·한글이 나눈 쪽 자리·표 나눔 방식을 블록 정보로 붙이고, 저장은 그대로", () => {
  const doc = sampleDocument();
  const p = tableParagraph(doc);
  p.attrs.pageBreak = "1";
  const tbl = findAll(p, "hp:tbl")[0];
  // 한글로 확인: CELL은 칸 안에서 줄 단위로 나누고, TABLE은 행 사이에서만 나눈다
  tbl.attrs.pageBreak = "CELL";
  tbl.attrs.repeatHeader = "1";
  // 표 다음 문단은 한글이 새 쪽 첫머리에 놓았다 (줄 배치 세로 자리 0)
  const paragraphs = topParagraphs(doc);
  const next = paragraphs[paragraphs.indexOf(p) + 1];
  next.children.push(parseXml('<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray>').root);
  const reloaded = HwpxDocument.load(doc.toBytes());
  const before = sectionXml(reloaded);
  const store = createStore();
  const pm = hwpxToDoc(reloaded, store);
  let tableIndex = -1;
  pm.forEach((node, _offset, index) => {
    if (node.type.name === "table" && tableIndex < 0) tableIndex = index;
  });
  const table = pm.child(tableIndex);
  const hint = nodeHints.get(table);
  assert.equal(hint.pageBreak, true);
  assert.equal(hint.split, "table");
  assert.equal(hint.repeatHeader, true);
  assert.match(hint.style, /margin-top:[\d.]+pt/);
  assert.equal(nodeHints.get(pm.child(tableIndex + 1))?.pageStart, true);
  docToHwpx(pm, reloaded, store);
  assert.deepEqual(sectionXml(reloaded), before);
  findAll(reloaded.sections[0].xml.root, "hp:tbl")[0].attrs.pageBreak = "TABLE";
  const rows = hwpxToDoc(HwpxDocument.load(reloaded.toBytes()), createStore());
  let rowTable = null;
  rows.forEach((node) => {
    if (!rowTable && node.type.name === "table") rowTable = node;
  });
  assert.equal(nodeHints.get(rowTable).split, "cell");
});

/** 글 문단 안에 문단 기준으로 놓인 표 (한글: "6) 주요 내용" 문단 안에 표가 든 꼴) */
const captionedTable = () => {
  const doc = sampleDocument();
  const p = tableParagraph(doc);
  const tbl = findAll(p, "hp:tbl")[0];
  const pos = findAll(tbl, "hp:pos")[0];
  Object.assign(pos.attrs, { treatAsChar: "0", vertRelTo: "PARA", vertOffset: "1992" });
  p.children.push(parseXml('<hp:run charPrIDRef="0"><hp:t>6) 주요 내용</hp:t></hp:run>').root);
  return HwpxDocument.load(doc.toBytes());
};
const hostOf = (doc) => topParagraphs(doc).find((p) => findAll(p, "hp:t").some((t) => t.children.join("").includes("주요 내용")));

test("글 문단에 든 표는 글 뒤에 딸린 표 블록으로 보이고(나뉘고 고칠 수 있게), 고치지 않으면 원래 XML 그대로 저장한다", () => {
  const reloaded = captionedTable();
  const before = sectionXml(reloaded);
  const store = createStore();
  const pm = hwpxToDoc(reloaded, store);
  let index = -1;
  pm.forEach((node, _offset, i) => {
    if (index < 0 && node.type.name === "paragraph" && node.textContent.includes("주요 내용")) index = i;
  });
  assert.ok(index >= 0);
  const host = pm.child(index);
  assert.ok(host.textContent.startsWith("6) 주요 내용") || host.textContent.includes("주요 내용"));
  assert.ok(!host.content.content.some((item) => item.attrs?.kind === "tbl"));
  assert.equal(pm.child(index + 1).type.name, "table");
  // 문단 기준 세로 자리(1992)에서 글 한 줄 높이를 빼고 내린다
  assert.match(nodeHints.get(pm.child(index + 1)).style, /margin-top:/);
  docToHwpx(pm, reloaded, store);
  assert.deepEqual(sectionXml(reloaded), before);
});

test("표를 품은 글 문단: 글을 고치면 글 뒤에 표를 두고, 표 칸만 고치면 문단 토막은 그대로 표만 바꾼다", () => {
  for (const target of ["text", "cell"]) {
    const doc = captionedTable();
    const original = hostOf(doc);
    const store = createStore();
    let pm = hwpxToDoc(doc, store);
    let at = null;
    pm.descendants((node, pos, parent) => {
      if (at !== null) return false;
      const inCell = parent.type.name === "table_cell";
      if (node.isTextblock && node.textContent.trim() && (target === "cell" ? inCell : node.textContent.includes("주요 내용"))) at = { pos: pos + node.nodeSize - 1, marks: node.lastChild.marks };
      return true;
    });
    pm = pm.replace(at.pos, at.pos, new Slice(Fragment.from(schema.text("!", at.marks)), 0, 0));
    docToHwpx(pm, doc, store);
    const saved = HwpxDocument.load(doc.toBytes());
    const host = hostOf(saved);
    assert.equal(findAll(host, "hp:tbl").length, 1, target);
    assert.equal(topParagraphs(saved).length, topParagraphs(doc).length, target);
    if (target === "cell") {
      assert.deepEqual(host.children.filter((item) => item.name === "hp:run").map((run) => run.children.map((item) => item.name).join(",")), original.children.filter((item) => item.name === "hp:run").map((run) => run.children.map((item) => item.name).join(",")));
      assert.match(serializeNode(findAll(host, "hp:tbl")[0]), /!/);
    } else assert.match(findAll(host, "hp:t").map((t) => t.children.join("")).join(""), /주요 내용!/);
  }
});

test("문단 머리(글머리표·번호)와 그러데이션 배경을 CSS로 그린다", () => {
  const doc = sampleDocument();
  // 한글 그러데이션: 각도 90 = 왼쪽(진한 파랑)에서 오른쪽(흰색)
  const fill = findAll(doc.header.xml.root, "hh:borderFill")[0];
  fill.children.push(parseXml('<hc:fillBrush><hc:gradation type="LINEAR" angle="90" centerX="0" centerY="0" step="50" colorNum="2" stepCenter="50" alpha="0"><hc:color value="#00468C"/><hc:color value="#FFFFFF"/></hc:gradation></hc:fillBrush>').root);
  const css = headerCss(doc.header);
  assert.match(css, new RegExp(`td\\.bf-${fill.attrs.id}\\{[^}]*background-image:linear-gradient\\(90deg, #00468C, #FFFFFF\\)`));
  assert.match(css, /@counter-style hwp-circled-decimal/);
  // 글머리표가 있는 문단 모양이 있으면 ::before가 생긴다
  const bulletIds = doc.header.paraPrIds().filter((id) => doc.header.paraPr(id).heading.type === "BULLET");
  for (const id of bulletIds) assert.match(css, new RegExp(`\\.pp-${id}::before\\{content:`));
});

test("음수 자간은 빈칸에 두지 않는다 (word-spacing으로 되돌려 빈칸이 음수 너비가 되지 않게)", () => {
  const doc = sampleDocument();
  const charPr = findAll(doc.header.xml.root, "hh:charPr")[0];
  findAll(charPr, "hh:spacing")[0].attrs.hangul = "-38";
  const css = headerCss(HwpxDocument.load(doc.toBytes()).header);
  const rule = new RegExp(`\.cp-${charPr.attrs.id}\{[^}]*`).exec(css)[0];
  assert.match(rule, /letter-spacing:calc\(-0\.38em/);
  assert.match(rule, /word-spacing:0\.38em/);
});
