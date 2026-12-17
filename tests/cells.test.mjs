// 표 칸 채우기 (common/cells.js): 합친 칸은 어느 칸에 썼는지 알리고, 같은 칸을 두 번 가리키면 고치기 전에 멈춘다
import test from "node:test";
import assert from "node:assert/strict";
import { resolveCells } from "../desktop/common/cells.js";
import { runCommand as runHwpx } from "../desktop/hwpx/commands.js";
import { runCommand as runDocx } from "../desktop/docx/commands.js";
import { createBlankDocument as blankDocx } from "../desktop/docx/blank.js";
import { fillBlankDocument as fillDocx } from "../desktop/docx/ops.js";
import { DocxDocument } from "../desktop/docx/package.js";
import { sampleDocument } from "./helpers.mjs";

// 2행 × 3열, 첫 행은 1~3열을 합친 칸
const merged = { tc: "제목칸", row: 0, col: 0, rowSpan: 1, colSpan: 3 };
const grid = [[merged, merged, merged], [0, 1, 2].map((col) => ({ tc: `칸${col}`, row: 1, col, rowSpan: 1, colSpan: 1 }))];
const cellAt = (row, col) => grid[row]?.[col] || null;
const table = { number: 1, rowCount: 2, colCount: 3 };

test("칸 풀기: 합친 칸을 가운데 (행,열)로 가리키면 그 칸에 쓰고 알린다", () => {
  const { targets, notes } = resolveCells([{ row: 1, col: 2, text: "제목" }, { row: 2, col: 3, text: "끝" }], cellAt, table);
  assert.deepEqual(targets.map((target) => target.cell.tc), ["제목칸", "칸2"]);
  assert.deepEqual(notes, ["(1,2)은 합친 칸 (1,1)~(1,3)이라 그 칸에 썼어요."]);
});

test("칸 풀기: 같은 합친 칸을 두 번 가리키거나 없는 칸이면 하나도 고치지 않게 멈춘다", () => {
  assert.throws(() => resolveCells([{ row: 1, col: 1, text: "a" }, { row: 1, col: 3, text: "b" }], cellAt, table), /\(1,1\)과 \(1,3\)은 같은 합친 칸 \(1,1\)~\(1,3\)이에요/);
  assert.throws(() => resolveCells([{ row: 3, col: 1, text: "a" }], cellAt, table), /표 1에 \(3,1\) 칸이 없어요\. 이 표는 2행 × 3열/);
  assert.throws(() => resolveCells([], cellAt, table), /고칠 칸\(cells\)을 주세요/);
  assert.throws(() => resolveCells([{ row: 2, col: 1 }], cellAt, table), /\(2,1\) 칸에 넣을 text를 주세요/);
});

test("칸 풀기: 실제 표에서 앞 칸을 쓴 뒤 뒤 칸이 틀려도 앞 칸이 바뀌지 않는다 (HWPX·DOCX)", () => {
  const markdown = "| 구분 | 내용 |\n| --- | --- |\n| 이름 | 홍길동 |";
  const blank = blankDocx({ title: "시험" });
  fillDocx(blank, markdown);
  for (const [name, doc, run] of [
    ["HWPX", sampleDocument(markdown), runHwpx],
    ["DOCX", DocxDocument.load(blank.toBytes()), runDocx],
  ]) {
    assert.throws(() => run(doc, "set_table_cells", { table: 1, cells: [{ row: 2, col: 2, text: "김철수" }, { row: 9, col: 1, text: "x" }] }), /\(9,1\) 칸이 없어요/, name);
    assert.match(run(doc, "read_document", {}).text, /홍길동/, `${name}: 앞 칸이 그대로`);
    assert.throws(() => run(doc, "set_table_cells", { table: 1, cells: [{ row: 2, col: 2, text: "a" }, { row: 2, col: 2, text: "b" }] }), /같은 합친 칸|한 번만/, name);
    assert.equal(run(doc, "set_table_cells", { table: 1, cells: [{ row: 2, col: 2, text: "김철수" }] }).text, "표 1의 칸 1개를 고쳤어요.", name);
  }
});
