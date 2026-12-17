// 표 칸 안의 안쪽 표: "1-1"처럼 번호로 읽고 채우고 행을 넣는다 (HWPX·DOCX)
import test from "node:test";
import assert from "node:assert/strict";
import { elements, findAll } from "../desktop/common/xml.js";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { runCommand as runHwpx } from "../desktop/hwpx/commands.js";
import { runCommand as runDocx } from "../desktop/docx/commands.js";
import { createBlankDocument as blankDocx } from "../desktop/docx/blank.js";
import { fillBlankDocument as fillDocx } from "../desktop/docx/ops.js";
import { DocxDocument } from "../desktop/docx/package.js";
import { sampleDocument } from "./helpers.mjs";

const MARKDOWN = "# 의견서\n\n| 구분 | 내용 |\n| --- | --- |\n| 의견 | 아래와 같이 제안함 |\n\n| 항목 | 설명 |\n| --- | --- |\n| 지급 방식 |  |\n| 인센티브 |  |";

/** HWPX: 둘째 표를 첫 표 (2,2) 칸 문단 안으로 옮긴다 (한글이 칸 안에 표를 두는 짜임) */
const nestedHwpx = () => {
  const doc = sampleDocument(MARKDOWN);
  const root = doc.sections[0].xml.root;
  const holders = root.children.filter((item) => item.name === "hp:p" && findAll(item, "hp:tbl").length);
  const [outer, inner] = holders;
  const cellP = findAll(findAll(outer, "hp:tc")[3], "hp:p")[0];
  cellP.children.push(...elements(inner, "hp:run").filter((run) => findAll(run, "hp:tbl").length));
  root.children.splice(root.children.indexOf(inner), 1);
  return HwpxDocument.load(doc.toBytes());
};

/** DOCX: 둘째 표를 첫 표 (2,2) 칸 안으로 옮긴다 */
const nestedDocx = () => {
  const blank = blankDocx({ title: "시험" });
  fillDocx(blank, MARKDOWN);
  const doc = DocxDocument.load(blank.toBytes());
  const body = doc.body;
  const tables = body.children.filter((item) => item.name === "w:tbl");
  const tc = findAll(tables[0], "w:tc")[3];
  body.children.splice(body.children.indexOf(tables[1]), 1);
  tc.children.push(tables[1], { name: "w:p", attrs: {}, children: [] });
  return DocxDocument.load(doc.toBytes());
};

for (const [name, make, run] of [
  ["HWPX", nestedHwpx, runHwpx],
  ["DOCX", nestedDocx, runDocx],
]) {
  test(`안쪽 표 (${name}): 번호가 보이고, '1-1'로 읽고 빈 칸을 채우고 행을 넣는다`, () => {
    const doc = make();
    const read = run(doc, "read_document", {}).text;
    assert.match(read, /\[안쪽 표 1-1 3×2\]/, "read_document에 안쪽 표 번호");
    const table = run(doc, "read_document", { table: 1 }).text;
    assert.match(table, /\[안쪽 표 1-1 \(3행 × 2열\)\]/);
    assert.match(run(doc, "read_document", { table: "1-1" }).text, /^표 1-1 \(3행 × 2열/);
    assert.equal(run(doc, "set_table_cells", { table: "1-1", cells: [{ row: 2, col: 2, text: "업종별 기본 세트" }] }).text, "표 1-1의 칸 1개를 고쳤어요.");
    assert.match(run(doc, "read_document", { table: "1-1" }).text, /\(2,2\)\n {2}업종별 기본 세트/);
    assert.match(run(doc, "insert_table_rows", { table: "1-1", rows: [["성과 측정", "사용 데이터"]] }).text, /행 1개를 넣었어요/);
    assert.match(run(doc, "read_document", { table: "1-1" }).text, /^표 1-1 \(4행 × 2열[\s\S]*성과 측정/);
    assert.throws(() => run(doc, "read_document", { table: "1-2" }), /표 1에 안쪽 표 2이\(가\) 없어요 \(안쪽 표는 1-1~1-1\)/);
    assert.throws(() => run(doc, "set_table_cells", { table: "가", cells: [{ row: 1, col: 1, text: "x" }] }), /'1-2'처럼/);
    // 바깥 표 칸 글은 그대로
    assert.match(run(doc, "read_document", { table: 1 }).text, /아래와 같이 제안함/);
  });
}
