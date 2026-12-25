// 한글이 저장한 쪽 경계는 앞을 고치면 낡는다. 그대로 믿으면 몇 줄만 있는 쪽이 생기고, 저장했다 다시 열 때 되살아난다
// (코어 패치 006). 여러 쪽 문서의 앞을 고친 뒤 화면과 다시 연 파일의 쪽이 같고, 빈 쪽이 없는지 본다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { HwpDocument, initSync } from "@rhwp/core";
import { elements, findAll, parseXml } from "../desktop/common/xml.js";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { makeParagraph, textToItems } from "../desktop/hwpx/text.js";
import { sampleDocument } from "./helpers.mjs";

initSync({ module: fs.readFileSync(new URL(import.meta.resolve("@rhwp/core/rhwp_bg.wasm"))) });

const LINE = 1000, SPACING = 600, BEFORE = 700;
const LONG = "여러 줄에 걸치는 문단은 한글이 쪽 끝에서 줄을 나누어 다음 쪽에 이어 적는다. ".repeat(3).trim();
const seg = (textpos, vertpos) => `<hp:lineseg textpos="${textpos}" vertpos="${vertpos}" vertsize="${LINE}" textheight="${LINE}" baseline="850" spacing="${SPACING}" horzpos="0" horzsize="42520" flags="393216"/>`;

/** 문단 위 간격이 있는 한 줄 문단과 여러 줄 문단이 섞인 문서. 줄 자리는 한글처럼 쪽마다 처음부터 다시 센다.
 *  `through`번째 문단부터는 쪽이 바뀌어도 이어 센다(한글이 저장한 문서에도 이런 곳이 있다). */
function pagedDocument(count, through = Infinity) {
  const doc = sampleDocument("첫 줄"), root = doc.sections[0].xml.root;
  const page = findAll(root, "hp:pagePr")[0].attrs, margin = findAll(root, "hp:margin")[0].attrs;
  const height = +page.height - +margin.top - +margin.header - +margin.bottom - +margin.footer;
  const spaced = String(doc.header.ensureParaPr(0, { prev: BEFORE, next: 0 }));
  let top = 0, index = 0;
  const place = (p, starts, before) => {
    top += before;
    const lines = starts.map((start, i) => {
      if (top + LINE > height && index < through) top = i ? 0 : before;
      const text = seg(start, top);
      top += LINE + SPACING;
      return text;
    });
    p.children = [...p.children.filter(item => item.name !== "hp:linesegarray"), parseXml(`<hp:linesegarray>${lines.join("")}</hp:linesegarray>`).root];
    return p;
  };
  const text = (value, starts) => place(makeParagraph({ paraPr: spaced, items: textToItems(value, "0") }), starts, BEFORE);
  root.children = [place(elements(root, "hp:p")[0], [0], 0)];
  for (let i = index = 1; i < count; i++, index++) root.children.push(i % 3 ? text(`본문 ${i + 1}번째 문단`, [0]) : text(LONG, [0, 44, 88]));
  return { bytes: doc.toBytes(), top: +margin.top + +margin.header, height };
}

/** 쪽마다 줄의 [글, 위 끝(px), 아래 끝(px)]. */
function pagesOf(doc) {
  return Array.from({ length: doc.pageCount() }, (_, page) =>
    JSON.parse(doc.getPageTextLayout(page)).runs.map(run => [run.text, Math.round(run.y * 10) / 10, run.y + run.h]));
}

const edits = {
  "Enter 세 번": doc => { for (let i = 0; i < 3; i++) doc.splitParagraph(0, 5, 0); },
  "문단 세 개 지우기": doc => { for (let i = 0; i < 3; i++) doc.deleteParagraph(0, 5); },
  "긴 글 넣기": doc => doc.insertText(0, 5, 0, "앞쪽에 길게 넣은 글이라 뒤가 여러 줄 밀립니다. ".repeat(8))
};

for (const [name, edit] of Object.entries(edits)) {
  test(`앞쪽을 고친 뒤(${name}) 거의 빈 쪽도 넘친 쪽도 없고, 저장했다 다시 열어도 줄 자리가 같다`, () => {
    const { bytes, top, height } = pagedDocument(230);
    const doc = new HwpDocument(bytes);
    try {
      const before = pagesOf(doc);
      edit(doc);
      const edited = pagesOf(doc);
      const ends = edited.map(lines => Math.round((Math.max(...lines.map(([, , end]) => end)) * 75 - top) / height * 1000) / 1000);
      assert.ok(Math.abs(edited.length - before.length) <= 1, `${before.length}쪽 → ${edited.length}쪽`);
      for (const end of ends.slice(0, -1)) assert.ok(end > 0.9 && end < 1.002, `쪽마다 찬 정도: ${ends}`);
      const reopened = new HwpDocument(doc.exportHwpx());
      const places = pages => pages.map(lines => lines.map(([text, y]) => [text, y]));
      try { assert.deepEqual(places(pagesOf(reopened)), places(edited)); } finally { reopened.free(); }
    } finally { doc.free(); }
  });
}

const positions = data => findAll(HwpxDocument.load(data).sections[0].xml.root, "hp:lineseg").map(seg => seg.attrs.vertpos);

// 편집이 남긴 쪽 경계 표시까지 되돌리지 않으면, 화면은 원래대로인데 저장 파일의 줄 자리만 달라진다.
const undone = {
  "Enter": doc => { doc.splitParagraph(0, 5, 0); doc.mergeParagraph(0, 6); },
  "글 넣기": doc => { doc.insertText(0, 5, 0, LONG); doc.deleteText(0, 5, 0, Array.from(LONG).length); },
  "여러 문단 지우기": doc => { const id = doc.captureDeleteRange(0, 5, 9); doc.deleteRange(0, 5, 0, 9, 2); doc.restoreDeleteFragment(id); }
};
for (const [name, edit] of Object.entries(undone)) {
  test(`앞쪽 편집을 되돌린 뒤(${name}) 저장하면 줄 자리가 원본과 같다`, () => {
    const { bytes } = pagedDocument(230, 25);
    const doc = new HwpDocument(bytes);
    try { edit(doc); assert.deepEqual(positions(doc.exportHwpx()), positions(bytes)); } finally { doc.free(); }
  });
}

test("고치지 않고 저장하면 한글이 적은 줄 자리를 그대로 남긴다", () => {
  const { bytes } = pagedDocument(120);
  const doc = new HwpDocument(bytes);
  try { assert.deepEqual(positions(doc.exportHwpx()), positions(bytes)); } finally { doc.free(); }
});
