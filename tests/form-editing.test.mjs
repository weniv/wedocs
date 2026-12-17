import test from "node:test";
import assert from "node:assert/strict";
import { FORMATS } from "../desktop/formats.js";
import { findAll } from "../desktop/common/xml.js";
import { editorFormat } from "../desktop/renderer/editor/formats.js";
import { createStore } from "../desktop/renderer/editor/store.js";

const form = (format) => {
  const doc = format.createBlank({ title: "양식" });
  format.fillBlank(doc, "# 검토의견\n\n| 항목 | 답변 |\n| --- | --- |\n| 성명 | 홍길동 |\n| 의견 |  |");
  return format.load(doc.toBytes());
};

for (const id of ["hwpx", "docx"]) {
  const format = FORMATS[id];
  test(`${id}: MCP로 표 값을 채우면서 칸별 크기·정렬을 지정하고 저장·재열기 후에도 유지한다`, () => {
    let doc = form(format);
    format.runCommand(doc, "set_table_cells", { table: 1, cells: [{ row: 3, col: 2, text: "첫째 의견\n둘째 의견", format: { size: 9, align: "left", vertical_align: "top", line_spacing: 140 } }] });
    doc = format.load(doc.toBytes());
    const read = format.runCommand(doc, "read_document", { table: 1, include_format: true }).text;
    assert.match(read, /\(3,2\) \[9pt, 정렬 left, 세로 top\]/);
    assert.match(read, /첫째 의견\n  둘째 의견/);
    assert.match(read, /홍길동/);
    const pm = editorFormat(id).toEditor(doc, createStore());
    // 독립적인 편집기 변환에서도 칸 안 모든 문단이 지정한 모양을 쓴다.
    const looks = [];
    pm.descendants((node) => {
      if (node.isText && /첫째|둘째/.test(node.text)) looks.push(doc.header.charPr(node.marks.find((mark) => mark.type.name === "cp").attrs.id).size);
    });
    assert.deepEqual(looks, [9, 9]);
  });

  test(`${id}: 글을 다시 쓰지 않고 서식만 바꾸며 빈 칸의 다음 입력도 그 서식을 따른다`, () => {
    let doc = form(format);
    const before = doc.text();
    format.runCommand(doc, "set_table_cells", { table: 1, cells: [{ row: 2, col: 2, format: { size: 10.5, align: "right" } }, { row: 3, col: 2, format: { size: 9, align: "left" } }] });
    assert.equal(doc.text(), before);
    doc = format.load(doc.toBytes());
    format.runCommand(doc, "set_table_cells", { table: 1, cells: [{ row: 3, col: 2, text: "나중에 채운 답변" }] });
    const read = format.runCommand(format.load(doc.toBytes()), "read_document", { table: 1, include_format: true }).text;
    assert.match(read, /\(2,2\) \[10.5pt, 정렬 right/);
    assert.match(read, /\(3,2\) \[9pt, 정렬 left/);
  });

  test(`${id}: 뒤 칸 서식이 잘못됐으면 앞 칸의 글과 서식도 바꾸지 않는다`, () => {
    const doc = form(format);
    const before = doc.text();
    assert.throws(() => format.runCommand(doc, "set_table_cells", { table: 1, cells: [{ row: 2, col: 2, text: "바꾸지 말 것", format: { size: 8 } }, { row: 3, col: 2, format: { size: -1 } }] }), /format.size/);
    assert.equal(doc.text(), before);
    assert.throws(() => format.runCommand(doc, "set_table_cells", { table: 1, cells: [{ row: 2, col: 2, format: { align: "wrong" } }] }), /format.align/);
  });

  test(`${id}: 제목을 다시 만들지 않고 쪽 나누기만 켜고 끈다`, () => {
    let doc = form(format);
    const before = doc.text();
    format.runCommand(doc, "format_paragraphs", { from: 1, page_break: true });
    doc = format.load(doc.toBytes());
    assert.equal(doc.text(), before);
    if (id === "hwpx") {
      const p = findAll(doc.sections[0].xml.root, "hp:p")[0];
      assert.equal(p.attrs.pageBreak, "1");
      // 문단 모양에는 적지 않는다: 여기서 Enter로 나눈 문단까지 새 쪽이 되지 않게
      assert.equal(doc.header.paraPr(p.attrs.paraPrIDRef).pageBreakBefore, false);
    }
    assert.equal(editorFormat(id).toEditor(doc, createStore()).child(0).attrs.pageBreak, true);
    format.runCommand(doc, "format_paragraphs", { from: 1, page_break: false });
    doc = format.load(doc.toBytes());
    assert.equal(doc.text(), before);
    const pm = editorFormat(id).toEditor(doc, createStore());
    assert.equal(pm.child(0).attrs.pageBreak, false);
  });

  test(`${id}: 쪽을 나눈 문단 옆에 넣은 글은 쪽 나눔을 물려받지 않는다`, () => {
    let doc = format.createBlank();
    format.runCommand(doc, "insert_content", { after: 0, markdown: "새 쪽 문단", plain: true });
    format.runCommand(doc, "format_paragraphs", { from: 1, page_break: true });
    if (id === "hwpx") { // 다른 프로그램이 문단 모양에 적은 '문단 앞에서 항상 쪽 나눔'
      const p = findAll(doc.sections[0].xml.root, "hp:p")[0];
      p.attrs.paraPrIDRef = String(doc.header.ensureParaPr(p.attrs.paraPrIDRef, { pageBreakBefore: true }));
    }
    format.runCommand(doc, "insert_content", { after: 1, markdown: "# 제목\n\n본문\n\n| 가 | 나 |\n| --- | --- |\n| 1 | 2 |" });
    doc = format.load(doc.toBytes());
    const pm = editorFormat(id).toEditor(doc, createStore()), breaks = [];
    pm.descendants((node) => { if (node.type.name === "paragraph") breaks.push(!!node.attrs.pageBreak); });
    assert.equal(breaks[0], true);
    assert.ok(breaks.length > 5 && breaks.slice(1).every((value) => !value), JSON.stringify(breaks));
  });
}
