import test from "node:test";
import assert from "node:assert/strict";
import { parseXml, serializeXml, child } from "../desktop/common/xml.js";
import { sampleDocument } from "./helpers.mjs";
import { createBlankDocument as blankDocx } from "../desktop/docx/blank.js";
import { fillBlankDocument as fillDocx, listTables as docxTables } from "../desktop/docx/ops.js";
import { listTables as hwpxTables } from "../desktop/hwpx/ops.js";
import { tableGrid as hwpxGrid } from "../desktop/hwpx/text.js";
import { tableGrid as docxGrid } from "../desktop/docx/text.js";
import { runCommand as runHwpx } from "../desktop/hwpx/commands.js";
import { runCommand as runDocx } from "../desktop/docx/commands.js";
import { DocxDocument } from "../desktop/docx/package.js";

const make = (format) => {
  const markdown = "| 가 | 나 | 다 |\n| --- | --- | --- |\n| 1 | 2 | 3 |";
  if (format === "hwpx") return sampleDocument(markdown);
  const doc = blankDocx(); fillDocx(doc, markdown); return DocxDocument.load(doc.toBytes());
};
const xml = (doc, format) => format === "hwpx" ? doc.sections.map((section) => serializeXml(section.xml)).join("\n") : serializeXml(doc.document);
const merged = (format) => {
  const doc = make(format), table = (format === "hwpx" ? hwpxTables : docxTables)(doc)[0].tbl;
  const grid = (format === "hwpx" ? hwpxGrid : docxGrid)(table);
  for (const row of grid.rows) {
    const first = row.cells[0].tc, second = row.cells[1].tc;
    row.tr.children.splice(row.tr.children.indexOf(second), 1);
    if (format === "hwpx") {
      child(first, "hp:cellSpan").attrs.colSpan = "2";
      child(first, "hp:cellSz").attrs.width = String(Number(child(first, "hp:cellSz").attrs.width) * 2);
    } else {
      child(first, "w:tcPr").children.push(parseXml('<w:gridSpan w:val="2"/>').root);
    }
  }
  return doc;
};

for (const format of ["hwpx", "docx"]) {
  const run = format === "hwpx" ? runHwpx : runDocx;
  test(`${format}: 병합된 행의 숨은 열이나 표 밖 열에 준 글을 행 삽입에서 버리지 않는다`, () => {
    for (const rows of [[["첫 칸", "버리면 안 되는 둘째 글", "셋째 칸"]], [["가", "", "다", "표 밖 글"]]]) {
      const doc = merged(format), before = xml(doc, format);
      assert.throws(() => run(doc, "insert_table_rows", { table: 1, after_row: 1, rows }), /합친|병합|열/);
      assert.equal(xml(doc, format), before);
    }
    const doc = merged(format);
    run(doc, "insert_table_rows", { table: 1, after_row: 1, rows: [["합친 칸 입력", "", "셋째 열 입력"]] });
    const table = (format === "hwpx" ? hwpxTables : docxTables)(doc)[0].tbl;
    const grid = (format === "hwpx" ? hwpxGrid : docxGrid)(table);
    assert.equal(grid.rows.length, 3);
    assert.deepEqual(grid.rows[1].cells.map((cell) => [cell.col, cell.colSpan]), [[0, 2], [2, 1]]);
    const output = run(doc, "read_document", { table: 1 }).text;
    assert.match(output, /합친 칸 입력[\s\S]*셋째 열 입력/);
  });

  test(`${format}: 잘못된 행 번호·개수·늦은 행의 값은 삽입 전에 거절한다`, () => {
    for (const args of [
      { after_row: 1.5, rows: [["가"]] },
      { count: 1.5 },
      { count: Number.POSITIVE_INFINITY },
      { count: 100000000 },
      { rows: [["첫 행"], [null]] },
      { rows: [["첫 행"], ["1", "2", "3", "넘는 열"]] },
    ]) {
      const doc = make(format), before = xml(doc, format);
      assert.throws(() => run(doc, "insert_table_rows", { table: 1, ...args }), /after_row|count|행|열|글자열/);
      assert.equal(xml(doc, format), before);
    }
  });
}
