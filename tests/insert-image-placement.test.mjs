// AI 그림 넣기 자리 (insert_image의 table·row·col, near_text, wrap, x_mm·y_mm).
// 2026-11-16 작업 정리: 직인을 서명란 표 칸의 '(직인)' 위에 넣으려 했는데 표 뒤 새 문단으로만 들어가 쪽이 하나 늘었다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { HwpDocument, initSync } from "@rhwp/core";
import { child, findAll } from "../desktop/common/xml.js";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { runCommand as runHwpx } from "../desktop/hwpx/commands.js";
import { DocxDocument } from "../desktop/docx/package.js";
import { createBlankDocument as blankDocx } from "../desktop/docx/blank.js";
import { fillBlankDocument as fillDocx } from "../desktop/docx/ops.js";
import { runCommand as runDocx } from "../desktop/docx/commands.js";
import { sampleDocument, SAMPLE_MARKDOWN } from "./helpers.mjs";

initSync({ module: fs.readFileSync(new URL(import.meta.resolve("@rhwp/core/rhwp_bg.wasm"))) });

// 40×40 PNG (도장 크기 시험용, 픽셀은 비어 있어도 된다)
const png = "iVBORw0KGgoAAAANSUhEUgAAACgAAAAoCAYAAACM/rhtAAAAKElEQVR42u3BAQ0AAADCoPdPbQ8HFAAAAAAAAAAAAAAAAAAAAAAA8GxAAAEnN0zEAAAAAElFTkSuQmCC";

const docxSample = () => {
  const doc = blankDocx({ title: "시험" });
  fillDocx(doc, SAMPLE_MARKDOWN);
  return DocxDocument.load(doc.toBytes());
};
const signatureHwpx = () => {
  const doc = sampleDocument();
  runHwpx(doc, "set_table_cells", { table: 1, cells: [{ row: 3, col: 3, text: "대표 홍길동 (직인)" }] });
  return HwpxDocument.load(doc.toBytes());
};
const hwpxCell = (doc, row, col) => findAll(doc.sections[0].xml.root, "hp:tc").find((tc) => {
  const addr = child(tc, "hp:cellAddr").attrs;
  return Number(addr.rowAddr) === row - 1 && Number(addr.colAddr) === col - 1;
});
const blockCount = (doc) => runHwpx(doc, "document_info", {}).text.match(/블록 (\d+)개/)?.[1];
/** rhwp가 문서를 열고 쪽 수를 센다 */
const rhwpPages = (bytes) => { const d = new HwpDocument(bytes); try { return d.pageCount(); } finally { d.free(); } };

test("insert_image (HWPX): near_text + 글 앞으로는 서명란 칸의 '(직인)' 문단에 띄워 넣고 새 문단·쪽을 만들지 않는다", () => {
  const doc = signatureHwpx();
  const blocks = blockCount(doc), pages = rhwpPages(doc.toBytes());
  const text = runHwpx(doc, "insert_image", { data: png, near_text: "(직인)", wrap: "front", width_mm: 15 }).text;
  assert.match(text, /'\(직인\)' 자리, 블록 \d+, 글 앞으로/);
  assert.match(text, /가운데에 그림 가운데를 맞췄어요/);
  const again = HwpxDocument.load(doc.toBytes());
  const cell = hwpxCell(again, 3, 3);
  const pic = findAll(cell, "hp:pic")[0];
  assert.ok(pic, "그림이 그 칸 안에 들어간다");
  assert.equal(pic.attrs.textWrap, "IN_FRONT_OF_TEXT");
  const pos = child(pic, "hp:pos").attrs;
  assert.equal(pos.treatAsChar, "0");
  assert.equal(pos.horzRelTo, "PARA");
  // 도장(15mm)이 한 줄보다 높으니 세로 자리는 위로 올라가 음수 → 부호 없는 32비트로 적힌다
  assert.ok(Number(pos.vertOffset) > 2 ** 31, pos.vertOffset);
  assert.ok(Number(pos.horzOffset) > 0 && Number(pos.horzOffset) < 2 ** 31, pos.horzOffset);
  // 그림은 '(직인)' 바로 앞, 글은 그대로
  assert.equal(findAll(cell, "hp:t").map((t) => t.children.filter((c) => typeof c === "string").join("")).join(""), "대표 홍길동 (직인)");
  assert.equal(blockCount(again), blocks);
  assert.equal(rhwpPages(doc.toBytes()), pages);
});

test("insert_image (HWPX): table·row·col 글자처럼은 칸 끝에, 글이 있는 칸이면 새 칸 문단", () => {
  const doc = sampleDocument();
  runHwpx(doc, "set_table_cells", { table: 1, cells: [{ row: 2, col: 3, text: "" }] });
  runHwpx(doc, "insert_image", { data: png, table: 1, row: 2, col: 3, width_mm: 10 });
  let cell = hwpxCell(doc, 2, 3);
  assert.equal(findAll(cell, "hp:p").length, 1, "빈 칸이면 그 문단에 넣는다");
  assert.equal(child(findAll(cell, "hp:pic")[0], "hp:pos").attrs.treatAsChar, "1");
  runHwpx(doc, "insert_image", { data: png, table: 1, row: 3, col: 3, width_mm: 10 });
  cell = hwpxCell(doc, 3, 3);
  assert.equal(findAll(cell, "hp:p").length, 2, "글이 있는 칸은 끝에 새 문단");
  assert.equal(findAll(cell, "hp:t")[0].children.join(""), "대면");
  // 칸 폭보다 큰 글자처럼 그림은 칸 폭으로 줄인다
  runHwpx(doc, "insert_image", { data: png, table: 1, row: 1, col: 1, width_mm: 400 });
  const width = Number(child(findAll(hwpxCell(doc, 1, 1), "hp:pic")[0], "hp:sz").attrs.width);
  assert.ok(width <= Number(child(hwpxCell(doc, 1, 1), "hp:cellSz").attrs.width), width);
});

test("insert_image (HWPX): 블록 뒤 글 뒤로는 그 문단에 붙이고, x_mm·y_mm를 그대로 쓴다", () => {
  const doc = sampleDocument();
  const blocks = blockCount(doc);
  runHwpx(doc, "insert_image", { data: png, after: 1, wrap: "behind", x_mm: 10, y_mm: -5 });
  assert.equal(blockCount(doc), blocks);
  const pic = findAll(doc.sections[0].xml.root, "hp:pic")[0];
  assert.equal(pic.attrs.textWrap, "BEHIND_TEXT");
  assert.equal(child(pic, "hp:pos").attrs.horzOffset, String(Math.round((10 * 7200) / 25.4)));
  assert.equal(child(pic, "hp:pos").attrs.vertOffset, String(2 ** 32 - Math.round((5 * 7200) / 25.4)));
});

test("insert_image 자리 검사: 없는 글·여러 곳·짝 없는 row·글자처럼의 x_mm는 거절하고 문서를 바꾸지 않는다", (t) => {
  // 저장 시각이 파일에 적히므로, 두 번 저장하는 사이 초가 넘어가면 바이트가 달라진다. 시각을 멈춘다.
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 2, 3, 4, 6) });
  const doc = signatureHwpx();
  const before = doc.toBytes();
  assert.throws(() => runHwpx(doc, "insert_image", { data: png, near_text: "(인감)" }), /찾지 못했|없어요/);
  assert.throws(() => runHwpx(doc, "insert_image", { data: png, near_text: "과정" }), /2곳에 있어요[\s\S]*좁혀 주세요/);
  assert.throws(() => runHwpx(doc, "insert_image", { data: png, row: 1, col: 1 }), /table과 함께/);
  assert.throws(() => runHwpx(doc, "insert_image", { data: png, table: 1, row: 9, col: 1 }), /칸이 없어요/);
  assert.throws(() => runHwpx(doc, "insert_image", { data: png, near_text: "(직인)", x_mm: 3 }), /띄운 그림/);
  assert.throws(() => runHwpx(doc, "insert_image", { data: png, near_text: "(직인)", wrap: "over" }), /wrap은/);
  assert.deepEqual(Buffer.from(doc.toBytes()), Buffer.from(before));
  // after로 좁히면 여러 곳 중 그 블록 것만
  assert.match(runHwpx(doc, "insert_image", { data: png, near_text: "홍길동", after: 6 }).text, /'홍길동' 자리/);
});

test("insert_image (DOCX): near_text + 글 앞으로는 글자·줄 기준 wp:anchor로 그 글 앞에, 표 칸 글자처럼도", () => {
  const doc = docxSample();
  runDocx(doc, "set_table_cells", { table: 1, cells: [{ row: 3, col: 3, text: "대표 홍길동 (직인)" }] });
  const text = runDocx(doc, "insert_image", { data: png, near_text: "(직인)", wrap: "front", width_mm: 15 }).text;
  assert.match(text, /글 앞으로/);
  runDocx(doc, "insert_image", { data: png, table: 1, row: 2, col: 2, width_mm: 10 });
  const again = DocxDocument.load(doc.toBytes());
  const rows = findAll(findAll(again.body, "w:tbl")[0], "w:tr");
  const seal = rows[2].children.filter((item) => item.name === "w:tc")[2];
  const anchor = findAll(seal, "wp:anchor")[0];
  assert.ok(anchor);
  assert.equal(anchor.attrs.behindDoc, "0");
  assert.equal(child(anchor, "wp:positionH").attrs.relativeFrom, "character");
  assert.equal(child(anchor, "wp:positionV").attrs.relativeFrom, "line");
  assert.ok(Number(child(child(anchor, "wp:positionV"), "wp:posOffset").children[0]) < 0);
  assert.ok(child(anchor, "wp:wrapNone"));
  assert.equal(runDocx(again, "read_document", { table: 1 }).text.includes("대표 홍길동 (직인)"), true);
  const middle = rows[1].children.filter((item) => item.name === "w:tc")[1];
  assert.equal(findAll(middle, "wp:inline").length, 1);
  assert.equal(findAll(middle, "w:p").length, 2, "글이 있는 칸은 끝에 새 문단");
});
