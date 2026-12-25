// 여러 쪽에 걸친 칸의 끝에서 자리차지 그림이 쪽에 안 들어가면, 한글은 그림만 다음 쪽 맨 위로 보내고 뒤의 빈 줄은 들어가는
// 만큼 앞쪽에 남긴다(코어 패치 007). 빈 줄을 그림 아래에 또 세면 표 조각이 커져 뒤 내용이 한 쪽 밀린다.
// 줄 자리는 한컴오피스 한글 2022가 같은 문서를 저장한 값이고, 표 뒤 글의 자리도 한글로 뽑은 PDF와 견줬다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { HwpDocument, initSync } from "@rhwp/core";
import { child, elements, findAll, parseXml } from "../desktop/common/xml.js";
import { makePicture } from "../desktop/hwpx/picture.js";
import { makeParagraph, textToItems } from "../desktop/hwpx/text.js";
import { TINY_PNG, sampleDocument } from "./helpers.mjs";

initSync({ module: fs.readFileSync(new URL(import.meta.resolve("@rhwp/core/rhwp_bg.wasm"))) });

const LINE = 1000, SPACING = 600, PICTURE = 14000;
const lineAt = (p, top) => {
  p.children = [...p.children.filter(item => item.name !== "hp:linesegarray"), parseXml(`<hp:linesegarray><hp:lineseg textpos="0" vertpos="${top}" vertsize="${LINE}" textheight="${LINE}" baseline="850" spacing="${SPACING}" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray>`).root];
  return p;
};

/** 칸 글 `lines`줄, 그림을 매단 줄, 빈 줄(자리는 `blanks`)이 든 표와 그 뒤의 글. `before`는 칸 안 문단의 위 간격이다. */
function carriedPicture({ lines, before, blanks }) {
  const doc = sampleDocument("첫 줄\n\n| 칸 |\n| --- |"), root = doc.sections[0].xml.root;
  const [first, ...rest] = elements(root, "hp:p"), host = rest.find(p => findAll(p, "hp:tbl").length);
  const table = findAll(host, "hp:tbl")[0], cell = findAll(table, "hp:tc")[0], list = child(cell, "hp:subList");
  const spaced = String(doc.header.ensureParaPr(0, { prev: before, next: 0 }));
  const text = (value, top, paraPr = "0") => lineAt(makeParagraph({ paraPr, items: textToItems(value, "0") }), top);
  Object.assign(table.attrs, { pageBreak: "CELL", repeatHeader: "0" });
  Object.assign(child(table, "hp:pos").attrs, { treatAsChar: "0", vertRelTo: "PARA", vertOffset: "0", flowWithText: "1" });
  cell.attrs.header = "0"; list.attrs.vertAlign = "TOP";
  const picture = makePicture({ binaryId: doc.addBinary(TINY_PNG, "png"), pixelWidth: 300, pixelHeight: PICTURE / 100, width: 30000 });
  picture.attrs.textWrap = "TOP_AND_BOTTOM";
  Object.assign(child(picture, "hp:pos").attrs, { treatAsChar: "0", flowWithText: "1", vertRelTo: "PARA", horzRelTo: "PARA", vertAlign: "TOP", horzAlign: "LEFT", vertOffset: "0", horzOffset: "0" });
  const at = index => before + index * (LINE + SPACING + before);
  list.children = [
    ...Array.from({ length: lines }, (_, i) => text(`칸 글 ${i + 1}`, at(i), spaced)),
    lineAt(makeParagraph({ paraPr: spaced, items: [{ type: "object", el: picture, charPr: "0" }] }), at(lines)),
    ...blanks.map(top => lineAt(makeParagraph({ paraPr: spaced }), top ?? at(lines + 1)))
  ];
  const height = String(at(lines + 1 + blanks.length));
  child(cell, "hp:cellSz").attrs.height = height; child(table, "hp:sz").attrs.height = height;
  root.children = [lineAt(first, 0), text("표 앞 글", LINE + SPACING), lineAt(host, 2 * (LINE + SPACING)), text("표 뒤 글", 3 * (LINE + SPACING))];
  const page = findAll(root, "hp:margin")[0].attrs, outer = child(table, "hp:outMargin").attrs, inner = child(table, "hp:inMargin").attrs;
  // 표 바깥 여백 + 칸 안 여백 + 그림
  const below = +page.top + +page.header + +outer.top + +inner.top + PICTURE + +inner.bottom + +outer.bottom;
  return { bytes: doc.toBytes(), below };
}

/** 둘째 쪽 '표 뒤 글'이 그림 바로 아래에서 얼마나 내려가 있는지 (HWPUNIT). */
function gapBelowPicture(options) {
  const { bytes, below } = carriedPicture(options), doc = new HwpDocument(bytes);
  try {
    assert.equal(doc.pageCount(), 2);
    const lines = page => JSON.parse(doc.getPageTextLayout(page)).runs;
    // 한 줄도 글자 종류가 바뀌는 자리에서 조각이 나뉜다
    assert.ok(lines(0).map(run => run.text).join("").includes(`칸 글 ${options.lines}`), "칸의 글은 모두 첫 쪽에 있다");
    return Math.round(lines(1).find(run => run.text.startsWith("표 뒤 글")).y * 75 - below);
  } finally { doc.free(); }
}

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 30, `${actual} ≠ ${expected}`);

test("그림만 다음 쪽으로 넘어가고 빈 줄이 앞쪽에 남으면, 표는 그림 바로 아래에서 끝난다", () => {
  near(gapBelowPicture({ lines: 36, before: 0, blanks: [null] }), 0);
});

test("앞쪽에 들어가지 못한 빈 줄은 그림 아래에 한 줄만 차지한다 (문단 위 간격은 두지 않는다)", () => {
  near(gapBelowPicture({ lines: 28, before: 500, blanks: [PICTURE] }), LINE);
  near(gapBelowPicture({ lines: 27, before: 500, blanks: [null, PICTURE] }), LINE);
});
