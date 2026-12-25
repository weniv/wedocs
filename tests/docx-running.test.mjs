// Word 문서의 머리글·바닥글·쪽 번호: 구역마다 이어 쓰는 규칙과 필드 바꾸기 (화면은 web:smoke가 본다)
import test from "node:test";
import assert from "node:assert/strict";
import { PAGE_MARKS, markPageFields, runningPages, sectionsOf } from "../desktop/docx/running.js";
import { findAll, parseXml } from "../desktop/common/xml.js";
import { spaceRanges, spacesKey, spacesPlugin } from "../desktop/renderer/editor/docx/spaces.js";
import { schema } from "../desktop/renderer/editor/schema.js";
import fs from "node:fs";
import { strToU8, unzipSync, zipSync } from "fflate";
import { EditorState } from "prosemirror-state";
import { DocxDocument, REL_TYPES } from "../desktop/docx/package.js";
import { docToDocx, docxBlocks, docxToDoc } from "../desktop/renderer/editor/docx/convert.js";
import { createStore } from "../desktop/renderer/editor/store.js";

const xml = (text) => parseXml(text).root;
const doc = (files) => ({ relation: (id) => (files.includes(id) ? { path: id } : null), peek: (path) => (files.includes(path) ? {} : null) });
const sect = (inner) => xml(`<w:sectPr>${inner}</w:sectPr>`);
const ref = (side, type, id) => `<w:${side}Reference w:type="${type}" r:id="${id}"/>`;

test("구역: 적지 않은 머리글은 앞 구역의 것을 잇고, 형식을 적지 않은 구역은 새 쪽에서 시작한다", () => {
  const [cover, body, more] = sectionsOf(doc(["h1", "f1", "h2"]), [
    sect(ref("header", "default", "h1") + ref("footer", "default", "f1")),
    sect(`${ref("header", "default", "h2")}<w:pgMar w:top="-1440" w:header="600"/><w:pgNumType w:start="1" w:fmt="lowerRoman"/>`),
    sect(`${ref("footer", "default", "없는 파일")}<w:type w:val="continuous"/>`)
  ]);
  assert.deepEqual([cover.header.default, body.header.default, body.footer.default, more.header.default, more.footer.default], ["h1", "h2", "f1", "h2", "f1"]);
  assert.deepEqual([cover.newPage, body.newPage, more.newPage], [true, true, false]);
  assert.deepEqual([body.start, body.format, body.headerTop, body.fixedTop, cover.start], [1, "lowerRoman", 3000, true, null]);
});

test("쪽: 첫 쪽·짝수 쪽 머리글과 구역마다 다시 세는 번호", () => {
  const section = (extra = {}) => ({ newPage: true, titlePage: false, start: null, format: "decimal", header: { default: "h", even: "e" }, footer: {}, ...extra });
  const pages = runningPages([section({ titlePage: true, header: { default: "h", even: "e", first: "표지" } }), section({ start: 1 })], [0, 2], 5, true);
  assert.deepEqual(pages.map((page) => page.header), ["표지", "e", "h", "e", "h"]);
  assert.deepEqual(pages.map((page) => page.number), ["1", "2", "1", "2", "3"]);
  assert.deepEqual([pages[0].total, pages[0].sectionTotal, pages[4].sectionTotal], ["5", "2", "3"]);
  // 첫 쪽 머리글을 만들지 않았으면 비운다
  assert.equal(runningPages([section({ titlePage: true })], [0], 1)[0].header, null);
  // 쪽 가운데에서 시작한 구역(이어서)은 다음 쪽부터
  assert.deepEqual(runningPages([section(), section({ newPage: false, header: { default: "둘째" } })], [0, 1], 3).map((page) => page.header), ["h", "h", "둘째"]);
});

test("필드: 저장된 번호를 지우고 쪽 번호 자리로 바꾼다. 다른 필드의 결과는 그대로 둔다", () => {
  const run = (inner) => `<w:r>${inner}</w:r>`, mark = (type) => run(`<w:fldChar w:fldCharType="${type}"/>`), code = (text) => run(`<w:instrText>${text}</w:instrText>`), text = (value) => run(`<w:t>${value}</w:t>`);
  const root = markPageFields(xml(`<w:ftr><w:p>${text("쪽 ")}${mark("begin")}${code(" PA")}${code("GE \\* MERGEFORMAT ")}${mark("separate")}${text("1")}${text("2")}${mark("end")}${text(" / ")}` +
    `<w:fldSimple w:instr=" NUMPAGES ">${text("30")}</w:fldSimple>${mark("begin")}${code("DATE")}${mark("separate")}${text("2026. 1. 1.")}${mark("end")}${mark("begin")}${code("PAGE")}${mark("end")}` +
    `${mark("begin")}${code("PAGEREF _Toc1")}${mark("separate")}${text("7")}${mark("end")}</w:p></w:ftr>`));
  assert.equal(findAll(root, "w:t").map((item) => item.children.join("")).join(""), `쪽 ${PAGE_MARKS.PAGE} / ${PAGE_MARKS.NUMPAGES}2026. 1. 1.${PAGE_MARKS.PAGE}7`);
});

test("빈칸: 영문·숫자·기호 사이의 빈칸 하나만 글꼴 너비로 두고, 자동 간격은 한글과 영문·숫자 사이에만 넣는다", () => {
  const at = (text, rules) => spaceRanges(text, rules).map((item) => `${item.from}${item.name.slice(-2)}`);
  assert.deepEqual(at("한글 낱말 A big 1 (가) A  B", { balance: true }), ["7sp", "11sp", "13sp", "17sp"]);
  assert.deepEqual(at(" A\ufffc B ", { balance: true }), ["3sp"]);
  assert.deepEqual(at("가A나1다(2)라.B", { latin: true, digit: true }), ["0as", "1as", "2as", "3as"]);
  assert.deepEqual(at("가A나1다", { digit: true }), ["2as", "3as"]);
  assert.deepEqual(at("가A 나 1", {}), []);
});

test("줄 바꿈: 낱말 단위 문단은 빈칸과 붙임표 뒤에서만 바꾸고, 줄 끝 문장 부호는 여백으로 내민다", () => {
  const at = (text, rules) => spaceRanges(text, rules).map((item) => `${item.from}${item.name.slice(-2)}`);
  assert.deepEqual(at("했습니다(모두) 가-나 A(B)", { keep: true }), ["3nb", "4nb", "6nb", "9nb"]);
  assert.deepEqual(at("했습니다. 끝, 가.나 .", { hang: true }), ["4hp", "7hp"]);
  // 빈칸 두 개, 영문만 있는 글에는 하지 않는다
  assert.deepEqual(at("A (B). C", { keep: true, hang: true }), []);
});

test("머리글·바닥글·각주·설정은 화면에 그려도 저장할 때 바이트 그대로다. 깨진 설정·각주가 있어도 문서는 열린다", () => {
  const files = unzipSync(fs.readFileSync(new URL("./fixtures/word-sample.docx", import.meta.url)));
  const editAndSave = (doc) => {
    const store = createStore();
    let state = EditorState.create({ doc: docxToDoc(doc, store) });
    for (const kind of ["footnotes", "endnotes"]) {
      const root = doc.peek(doc.relatedPath(REL_TYPES[kind]))?.root;
      for (const note of root ? findAll(root, `w:${kind.slice(0, -1)}`) : []) docxBlocks(doc, note, store);
    }
    let at = null;
    state.doc.descendants((node, pos) => { if (at === null && node.type.name === "paragraph" && node.textContent) at = pos + 1; });
    state = state.apply(state.tr.insertText("고침 ", at));
    docToDocx(state.doc, doc, store);
    return unzipSync(doc.toBytes());
  };
  // XML 선언 뒤 줄바꿈·작은따옴표처럼 다시 쓰면 달라지는 모양으로 바꿔 둔다
  const odd = { ...files };
  for (const name of Object.keys(files).filter((path) => /^word\/(settings|footnotes|endnotes|header\d*|footer\d*)\.xml$/.test(path)))
    odd[name] = strToU8(`${new TextDecoder().decode(files[name])}\n<!-- 그대로 -->\n`);
  const saved = editAndSave(DocxDocument.load(zipSync(odd)));
  for (const name of Object.keys(odd).filter((path) => path !== "word/document.xml" && path !== "docProps/core.xml")) assert.deepEqual(saved[name], odd[name], name);
  assert.match(new TextDecoder().decode(saved["word/document.xml"]), /고침 /);

  const broken = { ...files, "word/settings.xml": strToU8("<w:settings><w:compat"), "word/footnotes.xml": strToU8("<w:footnotes") };
  const kept = editAndSave(DocxDocument.load(zipSync(broken)));
  assert.deepEqual([kept["word/settings.xml"], kept["word/footnotes.xml"]], [broken["word/settings.xml"], broken["word/footnotes.xml"]]);
});

test("표시: 글을 고친 문단만 다시 세고, 글자 모양만 바꿔도 그 문단을 다시 잰다. 한글 조합 중에는 미룬다", () => {
  const look = (id) => ({ size: 10, fonts: { hangul: id === "1" ? "바탕" : "맑은 고딕", latin: "맑은 고딕" } });
  const header = { balanceSpaces: true, paraPr: () => ({ breakWords: true, hangPunct: true, align: "LEFT", autoSpace: {} }), charPr: look };
  const cp = (id) => [schema.marks.cp.create({ id })];
  const paragraph = (text) => schema.nodes.paragraph.create({ paraPr: "0", emptyCp: "0" }, schema.text(text, cp("0")));
  let state = EditorState.create({ doc: schema.nodes.doc.create(null, [paragraph("가A. 나"), paragraph("끝.")]), plugins: [spacesPlugin({ header })] });
  const marks = () => spacesKey.getState(state).set.find().map((item) => `${item.from}-${item.to}`);
  const before = marks();
  assert.ok(before.length >= 4);
  const second = state.doc.child(0).nodeSize;
  // 둘째 문단에만 글을 넣으면 첫 문단의 표시는 그대로다
  const kept = spacesKey.getState(state).set.find(0, second);
  state = state.apply(state.tr.insertText("B", second + 1));
  assert.deepEqual(spacesKey.getState(state).set.find(0, second), kept);
  assert.equal(marks().length, before.length + 1);
  // 글자 모양만 바꾼 단계(자리 지도가 비어 있다)도 다시 잰다
  const old = spacesKey.getState(state).set.find(second);
  state = state.apply(state.tr.addMark(second + 1, state.doc.content.size - 1, cp("1")[0]));
  const again = spacesKey.getState(state).set.find(second);
  assert.equal(again.length, old.length);
  assert.ok(again.every((item) => !old.includes(item)));
  // 조합 중에는 표시를 바꾸지 않고, 끝난 뒤 다음 변화 때 맞춘다
  state = state.apply(state.tr.insertText("C", second + 1).setMeta("composition", 1));
  assert.equal(marks().length, before.length + 1);
  state = state.apply(state.tr);
  assert.equal(spacesKey.getState(state).dirty, null);
});
