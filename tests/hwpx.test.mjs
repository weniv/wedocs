// HWPX 엔진: XML 읽고 쓰기, zip 묶기, 빈 문서, 글자·문단 모양 더하기
import test from "node:test";
import assert from "node:assert/strict";
import { unzipSync } from "fflate";
import { parseXml, serializeXml } from "../desktop/common/xml.js";
import { HwpxDocument, MIMETYPE } from "../desktop/hwpx/package.js";
import { createBlankDocument } from "../desktop/hwpx/blank.js";
import { imageInfo } from "../desktop/common/image.js";
import { sampleDocument, TINY_PNG } from "./helpers.mjs";

test("XML: 읽은 그대로 다시 쓴다 (선언·속성 순서·공백·글자 참조)", () => {
  const text = '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?><a:root x="1" b="&quot;2&quot;"><a:t>가 &amp; 나 &lt;b&gt;</a:t>  <!-- 주석 --><a:e/></a:root>';
  const xml = parseXml(text);
  assert.equal(serializeXml(xml), text);
  assert.equal(xml.root.children[0].children[0], "가 & 나 <b>");
  assert.equal(xml.root.attrs.b, '"2"');
  assert.throws(() => parseXml("<a><b></a>"), /짝이 맞지 않아요/);
});

test("빈 문서: mimetype이 zip 맨 앞에 압축 없이 있고, 다시 읽힌다", () => {
  const bytes = createBlankDocument({ title: "제목" }).toBytes();
  // zip 첫 항목 이름이 mimetype이고 압축 방식이 0(STORED)
  assert.equal(new TextDecoder().decode(bytes.slice(30, 38)), "mimetype");
  assert.equal(bytes[8] | (bytes[9] << 8), 0);
  const files = unzipSync(bytes);
  assert.equal(new TextDecoder().decode(files.mimetype), MIMETYPE);
  for (const name of ["version.xml", "Contents/header.xml", "Contents/section0.xml", "Contents/content.hpf", "META-INF/container.xml", "settings.xml"]) assert.ok(files[name], name);
  const doc = HwpxDocument.load(bytes);
  assert.equal(doc.title, "제목");
  assert.equal(doc.sections.length, 1);
  assert.deepEqual(
    doc.header.styles().slice(0, 3).map((style) => style.name),
    ["바탕글", "본문", "개요 1"]
  );
});

test("읽고 다시 쓰면 header·본문 XML이 글자 하나까지 같다", () => {
  const doc = sampleDocument();
  const before = doc.sections.map((section) => serializeXml(section.xml));
  const again = HwpxDocument.load(doc.toBytes());
  assert.deepEqual(
    again.sections.map((section) => serializeXml(section.xml)),
    before
  );
});

test("HWPX가 아닌 것은 거절한다", () => {
  assert.throws(() => HwpxDocument.load(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])), (error) => error.code === "NOT_HWPX");
});

test("글자 모양: 같은 모양은 다시 만들지 않고, 굵게·크기를 바꾼 모양을 더한다", () => {
  const doc = createBlankDocument();
  const header = doc.header;
  const before = header.charPrIds().length;
  const bold = header.ensureCharPr(0, { bold: true });
  assert.equal(header.ensureCharPr(0, { bold: true }), bold, "같은 모양은 같은 id");
  assert.equal(header.charPr(bold).bold, true);
  assert.equal(header.ensureCharPr(bold, { bold: false }), 0, "되돌리면 원래 모양");
  const big = header.ensureCharPr(0, { size: 15.5, color: "#C00000", font: "맑은 고딕" });
  assert.equal(header.charPr(big).size, 15.5);
  assert.equal(header.charPr(big).textColor, "#C00000");
  assert.equal(header.fontsOf(header.charPr(big)).hangul, "맑은 고딕");
  assert.equal(header.charPrIds().length, before + 2);
  // itemCnt가 맞아야 한글이 연다
  const list = header.xml.root.children.find((item) => item.name === "hh:refList").children.find((item) => item.name === "hh:charProperties");
  assert.equal(Number(list.attrs.itemCnt), header.charPrIds().length);
});

test("문단 모양: 여백은 HwpUnitChar(case)와 옛 단위(default, 두 배)를 함께 고친다", () => {
  const doc = createBlankDocument();
  const id = doc.header.ensureParaPr(0, { align: "CENTER", left: 1500, indent: -500 });
  const paraPr = doc.header.paraPr(id);
  assert.equal(paraPr.align, "CENTER");
  assert.equal(paraPr.left, 1500);
  assert.equal(paraPr.indent, -500);
  const list = doc.header.xml.root.children.find((item) => item.name === "hh:refList").children.find((item) => item.name === "hh:paraProperties");
  const node = list.children.find((item) => item.attrs?.id === String(id));
  const branch = (name) => node.children.find((item) => item.name === "hp:switch").children.find((item) => item.name === name);
  const intent = (name) => branch(name).children.find((item) => item.name === "hh:margin").children.find((item) => item.name === "hc:intent").attrs.value;
  assert.equal(intent("hp:case"), "-500");
  assert.equal(intent("hp:default"), "-1000");
});

test("그림 크기 읽기", () => {
  assert.deepEqual(imageInfo(TINY_PNG), { width: 2, height: 3, ext: "png" });
  assert.equal(imageInfo(new Uint8Array([1, 2, 3])), null);
});

test("HWPX AI: 가운데 정렬 문단 뒤에 넣은 본문은 가운데 정렬을 물려받지 않는다", async () => {
  const { FORMATS } = await import("../desktop/formats.js");
  const { findAll } = await import("../desktop/common/xml.js");
  const format = FORMATS.hwpx;
  const doc = sampleDocument("# 제목\n\n첫 문단");
  format.runCommand(doc, "format_paragraphs", { from: 2, align: "center" });
  format.runCommand(doc, "insert_content", { after: 2, markdown: "새 본문" });
  const paragraphs = findAll(doc.sections[0].xml.root, "hp:p");
  const inserted = paragraphs.find((p) => JSON.stringify(p).includes("새 본문"));
  assert.ok(inserted);
  assert.notEqual(doc.header.paraPr(inserted.attrs.paraPrIDRef)?.align, "CENTER");
});
