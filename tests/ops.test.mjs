// AI 편집 명령(hwpx/ops.js·commands.js): 읽기, 찾기·바꾸기, 내용 넣기, 표, 누름틀, 모양, 그림
import test from "node:test";
import assert from "node:assert/strict";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { runCommand } from "../desktop/hwpx/commands.js";
import { listBlocks, listFields, listTables, readDocument } from "../desktop/hwpx/ops.js";
import { paragraphItems, paragraphText, tableGrid, cellText } from "../desktop/hwpx/text.js";
import { findAll } from "../desktop/common/xml.js";
import { documentWithField, sampleDocument, TINY_PNG } from "./helpers.mjs";

/** 명령 실행 후 저장했다 다시 읽은 문서 (저장 결과가 다시 읽히는지도 본다) */
const run = (doc, name, args) => {
  const result = runCommand(doc, name, args);
  return { text: result.text, doc: HwpxDocument.load(doc.toBytes()) };
};

test("읽기: 블록 번호, 제목 모양, 표 칸", () => {
  const doc = sampleDocument();
  const text = readDocument(doc);
  assert.match(text, /^\[1\] \(\d+pt 굵게\) 2026년 교육 운영 계획/);
  assert.match(text, /\[3\] • 생성형 AI 활용 역량 강화 필요/);
  assert.match(text, /표 1 \(3행 × 3열\)/);
  assert.match(text, /\(2,1\) 기초 과정 \| \(2,2\) 10월 \| \(2,3\) 온라인/);
  assert.match(runCommand(doc, "document_info", {}).text, /표 1개/);
  assert.match(runCommand(doc, "find_text", { query: "심화" }).text, /칸\(3,1\) …【심화】 과정…/);
});

test("바꾸기: 원래 글자 모양을 지키고, 같은 앞뒤 글자는 그대로 둔다", () => {
  const doc = sampleDocument();
  // "청년·소상공인"은 굵게: 가운데만 바꾸면 굵게가 남는다
  const { doc: after } = run(doc, "replace_text", { find: "청년·소상공인 대상", replace: "청년·학생 대상" });
  const block = listBlocks(after)[3];
  const items = paragraphItems(block.p).filter((item) => item.type === "text");
  const bold = items.filter((item) => after.header.charPr(item.charPr).bold).map((item) => item.text).join("");
  assert.equal(paragraphText(block.p), "• 지역 청년·학생 대상 실습 중심 교육");
  assert.equal(bold, "청년·학생");
  // 바뀐 문단은 한글이 다시 배치하도록 줄 배치 정보를 뺀다
  assert.equal(findAll(block.p, "hp:linesegarray").length, 0);
});

test("바꾸기: 여러 곳이면 all이나 block이 있어야 한다", () => {
  const doc = sampleDocument("가나 가나\n\n가나");
  assert.throws(() => runCommand(doc, "replace_text", { find: "가나", replace: "다" }), /3곳에 있어요/);
  assert.match(runCommand(doc, "replace_text", { find: "가나", replace: "다", all: true }).text, /3곳/);
  assert.equal(doc.text(), "다 다\n다");
  assert.throws(() => runCommand(doc, "replace_text", { find: "없는 글", replace: "x" }), /찾지 못했어요/);
});

test("내용 넣기: 문서의 제목·목록 모양을 따른다", () => {
  const doc = sampleDocument();
  const { doc: after, text } = run(doc, "insert_content", { after: 4, markdown: "## 3. 기대 효과\n\n- 참여자 만족도 향상\n- 지역 교육 거점 마련" });
  assert.match(text, /문단 3개를 넣었어요 \(블록 5, 6, 7\)/);
  const blocks = listBlocks(after);
  const heading = blocks[1].p; // 기존 "1. 추진 배경"
  const inserted = blocks[4].p;
  assert.equal(paragraphText(inserted), "3. 기대 효과");
  assert.equal(inserted.attrs.paraPrIDRef, heading.attrs.paraPrIDRef);
  assert.equal(paragraphItems(inserted)[0].charPr, paragraphItems(heading)[0].charPr);
  const bullet = blocks[5].p;
  assert.equal(paragraphText(bullet), "• 참여자 만족도 향상");
  assert.equal(bullet.attrs.paraPrIDRef, blocks[2].p.attrs.paraPrIDRef);
});

test("내용 넣기: 맨 앞에 넣어도 용지 설정(secPr)은 첫 문단에 남는다", () => {
  const doc = sampleDocument();
  const { doc: after } = run(doc, "insert_content", { after: 0, markdown: "문서 번호: 2026-01" });
  const first = listBlocks(after)[0].p;
  assert.equal(paragraphText(first), "문서 번호: 2026-01");
  assert.equal(findAll(first, "hp:secPr").length, 1);
  assert.equal(after.sections[0].xml.root.children.filter((item) => item.name === "hp:p").reduce((sum, p) => sum + findAll(p, "hp:secPr").length, 0), 1);
});

test("표: 칸 채우기, 행 넣기(모양 본뜨기), 행 지우기", () => {
  const doc = sampleDocument();
  run(doc, "set_table_cells", { table: 1, cells: [{ row: 3, col: 3, text: "대면·온라인" }] });
  run(doc, "insert_table_rows", { table: 1, after_row: 3, rows: [["실습 과정", "12월", "대면"]] });
  let grid = tableGrid(listTables(doc)[0].tbl);
  assert.equal(grid.rows.length, 4);
  assert.equal(listTables(doc)[0].tbl.attrs.rowCnt, "4");
  assert.equal(cellText(grid.rows[2].cells[2].tc), "대면·온라인");
  assert.deepEqual(grid.rows[3].cells.map((cell) => cellText(cell.tc)), ["실습 과정", "12월", "대면"]);
  assert.deepEqual(grid.rows[3].cells.map((cell) => cell.row), [3, 3, 3], "칸 주소(rowAddr)를 다시 매긴다");
  run(doc, "delete_table_rows", { table: 1, from: 2 });
  grid = tableGrid(listTables(doc)[0].tbl);
  assert.equal(grid.rows.length, 3);
  assert.throws(() => runCommand(doc, "set_table_cells", { table: 1, cells: [{ row: 9, col: 1, text: "x" }] }), /칸이 없어요/);
});

test("새 표 넣기와 문서 끝 빈 문단", () => {
  const doc = sampleDocument("본문");
  const { doc: after } = run(doc, "insert_table", { rows: [["구분", "내용"], ["가", "**나**"]] });
  const blocks = listBlocks(after);
  assert.equal(blocks[1].kind, "table");
  assert.equal(blocks[2]?.kind, "paragraph", "표 뒤에 이어 쓸 빈 문단");
  const grid = tableGrid(blocks[1].tbl);
  assert.equal(after.header.charPr(paragraphItems(grid.rows[1].cells[1].paragraphs[0])[0].charPr).bold, true);
});

test("누름틀 채우기", () => {
  const doc = documentWithField();
  assert.deepEqual(
    listFields(doc).map((field) => [field.direction, field.text]),
    [["이름을 쓰세요", ""]]
  );
  assert.match(runCommand(doc, "list_fields", {}).text, /#1 \[\d+\] 안내 '이름을 쓰세요' = \(비었음\)/);
  const { doc: after } = run(doc, "fill_fields", { values: { "이름을 쓰세요": "홍길동" } });
  assert.equal(listFields(after)[0].text, "홍길동");
  // 필드 시작·끝은 그대로 남는다 (한글에서 다시 누름틀로 고칠 수 있게)
  assert.equal(findAll(after.sections[0].xml.root, "hp:fieldBegin").length, 1);
  assert.equal(findAll(after.sections[0].xml.root, "hp:fieldEnd").length, 1);
  assert.throws(() => runCommand(after, "fill_fields", { values: { 없는칸: "x" } }), /찾지 못했어요/);
});

test("글자 모양·문단 모양 바꾸기", () => {
  const doc = sampleDocument();
  run(doc, "format_text", { find: "홍길동", bold: true, color: "#C00000" });
  const block = listBlocks(doc).find((item) => paragraphText(item.p).includes("홍길동"));
  const item = paragraphItems(block.p).find((piece) => piece.type === "text" && piece.text === "홍길동");
  assert.ok(item, "찾은 글만 따로 토막이 된다");
  assert.equal(doc.header.charPr(item.charPr).bold, true);
  assert.equal(doc.header.charPr(item.charPr).textColor, "#C00000");
  run(doc, "format_paragraphs", { from: block.index, align: "right" });
  assert.equal(doc.header.paraPr(block.p.attrs.paraPrIDRef).align, "RIGHT");
});

test("그림 넣기", () => {
  const doc = sampleDocument("본문");
  const { doc: after } = run(doc, "insert_image", { after: 1, data: TINY_PNG, width_mm: 20 });
  const pics = findAll(after.sections[0].xml.root, "hp:pic");
  assert.equal(pics.length, 1);
  const id = findAll(pics[0], "hc:img")[0].attrs.binaryItemIDRef;
  assert.deepEqual([...after.binary(id)], [...TINY_PNG]);
  assert.match(new TextDecoder().decode(after.files.get("Contents/content.hpf")), new RegExp(`id="${id}" href="BinData/${id}.png"`));
});

test("블록 지우기: 용지 설정이 든 첫 문단은 글만 지운다", () => {
  const doc = sampleDocument();
  const count = listBlocks(doc).length;
  run(doc, "delete_blocks", { from: 1, to: 2 });
  const blocks = listBlocks(doc);
  assert.equal(blocks.length, count - 1);
  assert.equal(findAll(blocks[0].p, "hp:secPr").length, 1);
  assert.equal(paragraphText(blocks[0].p), "");
});

test("표 행 넣기: 세로로 합친 칸이 있어도 모든 열을 덮는 행을 본뜨고, 칸 글은 열 차례대로", () => {
  const doc = sampleDocument();
  const tbl = listTables(doc)[0].tbl;
  // (2,1)을 아래로 두 칸 합친다: 3행의 첫 칸을 빼고 2행 첫 칸의 rowSpan을 2로
  const grid = tableGrid(tbl);
  grid.rows[1].cells[0].tc.children.find((item) => item.name === "hp:cellSpan").attrs.rowSpan = "2";
  const tr3 = grid.rows[2].tr;
  tr3.children = tr3.children.filter((item) => item !== grid.rows[2].cells[0].tc);
  run(doc, "insert_table_rows", { table: 1, after_row: 3, rows: [["가", "나", "다"]] });
  const after = tableGrid(listTables(doc)[0].tbl);
  const last = after.rows[3];
  assert.deepEqual(last.cells.map((cell) => cell.col), [0, 1, 2]);
  assert.deepEqual(last.cells.map((cell) => cellText(cell.tc)), ["가", "나", "다"]);
  assert.throws(() => runCommand(doc, "insert_table_rows", { table: 1, after_row: 2, rows: [["x"]] }), /합친 칸 속/);
});

test("표 칸 글은 마크다운으로 바꾸지 않는다", () => {
  const doc = sampleDocument();
  run(doc, "set_table_cells", { table: 1, cells: [{ row: 2, col: 3, text: "규격 10*20*30 ~~할인~~" }] });
  assert.equal(cellText(tableGrid(listTables(doc)[0].tbl).rows[1].cells[2].tc), "규격 10*20*30 ~~할인~~");
});

test("글자·문단 모양: 범위를 벗어난 크기·색·간격은 고치기 전에 거절하고 문서를 바꾸지 않는다", async (t) => {
  // 저장 파일에 적히는 수정 시각(초)이 두 저장 사이에 바뀌지 않게 한다
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { sampleDocument: sample } = await import("./helpers.mjs");
  const { FORMATS } = await import("../desktop/formats.js");
  const docx = FORMATS.docx.createBlank();
  FORMATS.docx.fillBlank(docx, "홍길동 님");
  for (const [format, doc] of [["hwpx", sample()], ["docx", docx]]) {
    const runCommand = (target, name, args) => FORMATS[format].runCommand(target, name, args);
    const before = Buffer.from(doc.toBytes());
    for (const bad of [{ size: -5 }, { size: 1e9 }, { size: 0 }, { color: "red" }, { color: "#12" }]) {
      assert.throws(() => runCommand(doc, "format_text", { find: "홍길동", bold: true, ...bad }), /size|color/, JSON.stringify(bad));
    }
    for (const bad of [{ line_spacing: -1 }, { line_spacing: 1e9 }, { space_after: -3 }, { indent: 1e9 }, { left: 1e9 }]) {
      assert.throws(() => runCommand(doc, "format_paragraphs", { from: 1, ...bad }), /line_spacing|space_after|indent|left/, JSON.stringify(bad));
    }
    assert.deepEqual(Buffer.from(doc.toBytes()), before, "거절한 뒤 문서가 그대로다");
    runCommand(doc, "format_text", { find: "홍길동", color: "#C00000", size: 12 });
  }
});
