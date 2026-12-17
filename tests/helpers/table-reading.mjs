import { createBlankDocument as blankHwpx } from "../../desktop/hwpx/blank.js";
import { createBlankDocument as blankDocx } from "../../desktop/docx/blank.js";
import * as hwpx from "../../desktop/hwpx/ops.js";
import * as docx from "../../desktop/docx/ops.js";
import { runCommand as runHwpx } from "../../desktop/hwpx/commands.js";
import { runCommand as runDocx } from "../../desktop/docx/commands.js";
import { tableGrid as gridHwpx } from "../../desktop/hwpx/text.js";
import { tableGrid as gridDocx } from "../../desktop/docx/text.js";
import { HwpxDocument } from "../../desktop/hwpx/package.js";
import { DocxDocument } from "../../desktop/docx/package.js";
import { child, elements, findAll, parseXml } from "../../desktop/common/xml.js";

export const tableReadingFormats = {
  hwpx: { blank: blankHwpx, ops: hwpx, run: runHwpx, grid: gridHwpx, load: bytes => HwpxDocument.load(bytes) },
  docx: { blank: blankDocx, ops: docx, run: runDocx, grid: gridDocx, load: bytes => DocxDocument.load(bytes) },
};

const markdownTable = (prefix, rows) => `| key | payload |\n| --- | --- |\n${Array.from({ length: rows }, (_, i) => `| ${prefix}_${String(i + 1).padStart(4, "0")} | ${"synthetic-payload-".repeat(6)} |`).join("\n")}`;

/** Real format documents; no user document or application settings are read. */
export const makeTableReadingFixture = (format, kind, { rows = 500 } = {}) => {
  const api = tableReadingFormats[format];
  let doc = api.blank();
  const longText = `LONG_CELL_START_${"한글😀".repeat(12500)}_LONG_CELL_END`;
  const markdown = kind === "long-cell" ? `| value |\n| --- |\n| ${longText} |` : kind === "nested" ? `${markdownTable("OUTER", rows)}\n\n| early |\n| --- |\n| FIRST_NESTED |\n\n| late |\n| --- |\n| SECOND_NESTED |` : kind === "nested-tall" ? `| outer |\n| --- |\n| wrapper |\n\n${markdownTable("INNER", rows)}` : kind === "merged" ? "| A | B | C |\n| --- | --- | --- |\n| MERGED_ANCHOR |  | SIDE_TWO |\n|  |  | SIDE_THREE |\n| AFTER | B4 | C4 |" : markdownTable("ROW", rows);
  api.ops.fillBlankDocument(doc, markdown);
  const tables = api.ops.listTables(doc), outer = tables[0].tbl, grid = api.grid(outer);
  if (kind === "nested" || kind === "nested-tall") {
    const cells = kind === "nested" ? [grid.rows[1].cells[1].tc, grid.rows.at(-1).cells[1].tc] : [grid.rows[1].cells[0].tc];
    for (let index = 0; index < cells.length; index++) {
      const inner = tables[index + 1].tbl, cell = cells[index];
      if (format === "hwpx") {
        const section = doc.sections[0].xml.root;
        const holder = section.children.find(item => item.name === "hp:p" && findAll(item, "hp:tbl").includes(inner));
        const paragraph = findAll(cell, "hp:p")[0];
        paragraph.children.push(...elements(holder, "hp:run").filter(run => findAll(run, "hp:tbl").includes(inner)));
        section.children.splice(section.children.indexOf(holder), 1);
      } else {
        doc.body.children.splice(doc.body.children.indexOf(inner), 1);
        cell.children.push(inner, { name: "w:p", attrs: {}, children: [] });
      }
    }
  } else if (kind === "merged") {
    const owner = grid.rows[1].cells[0].tc, continuation = grid.rows[2].cells[0].tc;
    const remove = (row, cell) => row.tr.children.splice(row.tr.children.indexOf(cell), 1);
    remove(grid.rows[1], grid.rows[1].cells[1].tc);
    remove(grid.rows[2], grid.rows[2].cells[1].tc);
    if (format === "hwpx") {
      child(owner, "hp:cellSpan").attrs.rowSpan = "2";
      child(owner, "hp:cellSpan").attrs.colSpan = "2";
      child(owner, "hp:cellSz").attrs.width = String(Number(child(owner, "hp:cellSz").attrs.width) * 2);
      remove(grid.rows[2], continuation);
    } else {
      child(owner, "w:tcPr").children.push(parseXml('<w:gridSpan w:val="2"/>').root, parseXml('<w:vMerge w:val="restart"/>').root);
      child(continuation, "w:tcPr").children.push(parseXml('<w:gridSpan w:val="2"/>').root, parseXml('<w:vMerge/>').root);
    }
  }
  const bytes = doc.toBytes(); doc = api.load(bytes);
  return { doc, bytes, api, longText, table: kind === "nested-tall" ? "1-1" : 1 };
};
