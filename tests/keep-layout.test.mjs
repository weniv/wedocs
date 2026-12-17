// 같은 너비 글자로만 바꾼 문단은 한글이 계산한 줄 배치(hp:linesegarray)를 지킨다 (hwpx/text.js keepsLayout)
// 실제 문서(공문 1쪽)에서 2026 → 2027만 바꿨는데 줄 배치를 빼서 한글이 다시 계산하자 2쪽이 된 일이 있었다.
import test from "node:test";
import assert from "node:assert/strict";
import { Fragment, Slice } from "prosemirror-model";
import { child, findAll, parseXml } from "../desktop/common/xml.js";
import { keepsLayout, paragraphItems } from "../desktop/hwpx/text.js";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { runCommand } from "../desktop/hwpx/commands.js";
import { docToHwpx, hwpxToDoc } from "../desktop/renderer/editor/hwpx/convert.js";
import { createStore } from "../desktop/renderer/editor/store.js";
import { schema } from "../desktop/renderer/editor/schema.js";
import { sampleDocument } from "./helpers.mjs";

const SEG = '<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray>';

/** 한글이 줄 배치를 적어 둔 문단들이 든 문서 */
const withLayout = () => {
  const doc = sampleDocument("공고 2026년도 사업\n\n담당 홍길동 과장\n\n끝");
  for (const p of findAll(doc.sections[0].xml.root, "hp:p")) if (!child(p, "hp:linesegarray")) p.children.push(parseXml(SEG).root);
  return HwpxDocument.load(doc.toBytes());
};
const paragraphOf = (doc, text) => findAll(doc.sections[0].xml.root, "hp:p").find((p) => paragraphItems(p).some((item) => item.type === "text" && item.text.includes(text)));

test("줄 배치: 같은 너비 무리 글자로만 바뀌면 지킨다", () => {
  const t = (text, charPr = "1") => ({ type: "text", text, charPr });
  assert.equal(keepsLayout([t("2026년도")], [t("2027년도")]), true, "숫자 ↔ 숫자");
  assert.equal(keepsLayout([t("홍길동 과장")], [t("김철수 과장")]), true, "한글 ↔ 한글");
  assert.equal(keepsLayout([t("2026년도")], [t("2026년 ")]), false, "한글 → 빈칸");
  assert.equal(keepsLayout([t("10월")], [t("9월")]), false, "글자 수가 다르다");
  assert.equal(keepsLayout([t("abc")], [t("abd")]), false, "영문은 글자마다 너비가 달라 지키지 않는다");
  assert.equal(keepsLayout([t("2026")], [t("2027", "2")]), false, "글자 모양이 바뀌었다");
  assert.equal(keepsLayout([t("표"), { type: "object", el: { name: "hp:tbl" }, charPr: "1" }], [t("포"), { type: "object", el: { name: "hp:tbl" }, charPr: "1" }]), false, "표가 든 문단");
  assert.equal(keepsLayout([], []), false);
});

test("줄 배치: AI가 같은 너비로 바꾸면 지키고, 길이가 바뀌면 빼서 한글이 다시 계산하게 둔다", () => {
  const doc = withLayout();
  runCommand(doc, "replace_text", { find: "2026", replace: "2027" });
  assert.ok(child(paragraphOf(doc, "2027년도"), "hp:linesegarray"), "2026 → 2027은 줄 배치를 지킨다");
  runCommand(doc, "replace_text", { find: "홍길동", replace: "김철수" });
  assert.ok(child(paragraphOf(doc, "김철수"), "hp:linesegarray"), "이름 → 같은 글자 수 이름");
  runCommand(doc, "replace_text", { find: "과장", replace: "부장님" });
  assert.equal(child(paragraphOf(doc, "부장님"), "hp:linesegarray"), null, "글자 수가 바뀌면 뺀다");
  runCommand(doc, "format_text", { find: "2027", bold: true });
  assert.equal(child(paragraphOf(doc, "2027년도"), "hp:linesegarray"), null, "굵게 하면 뺀다");
  // 줄 배치를 지킨 문단은 저장해 다시 읽어도 그대로
  const kept = withLayout();
  runCommand(kept, "replace_text", { find: "2026", replace: "2027" });
  assert.ok(child(paragraphOf(HwpxDocument.load(kept.toBytes()), "2027년도"), "hp:linesegarray"));
});

test("줄 배치: 칸에 여러 줄을 넣으면 둘째 줄부터는 줄 배치를 물려받지 않고, 본뜬 새 행도 그렇다", () => {
  const doc = sampleDocument("| 연도 | 비고 |\n| --- | --- |\n| 2026 | 없음 |");
  for (const p of findAll(doc.sections[0].xml.root, "hp:p")) if (!child(p, "hp:linesegarray")) p.children.push(parseXml(SEG).root);
  const loaded = HwpxDocument.load(doc.toBytes());
  runCommand(loaded, "set_table_cells", { table: 1, cells: [{ row: 2, col: 1, text: "2027\n2028\n2029" }] });
  const cellPs = (text) => findAll(loaded.sections[0].xml.root, "hp:p").filter((p) => paragraphItems(p).some((item) => item.type === "text" && item.text === text));
  assert.ok(child(cellPs("2027")[0], "hp:linesegarray"), "첫 줄은 원래 칸 글(2026)과 같은 너비라 지킨다");
  for (const text of ["2028", "2029"]) assert.equal(child(cellPs(text)[0], "hp:linesegarray"), null, `${text}: 복사한 문단의 줄 배치는 뺀다`);
  runCommand(loaded, "insert_table_rows", { table: 1, rows: [["2030", "있음"]] });
  for (const text of ["2030", "있음"]) assert.equal(child(cellPs(text)[0], "hp:linesegarray"), null, `${text}: 본뜬 행의 줄 배치는 뺀다`);
});

test("줄 배치: 편집기에서 같은 너비로 고친 문단도 지킨다", () => {
  const edit = (from, to) => {
    const doc = withLayout();
    const store = createStore();
    let pm = hwpxToDoc(doc, store);
    let at = null;
    pm.descendants((node, pos) => {
      if (at === null && node.isText && node.text.includes(from)) at = pos + node.text.indexOf(from);
      return at === null;
    });
    const marks = pm.resolve(at + 1).marks();
    pm = pm.replace(at, at + from.length, new Slice(Fragment.from(schema.text(to, marks)), 0, 0));
    docToHwpx(pm, doc, store);
    return HwpxDocument.load(doc.toBytes());
  };
  assert.ok(child(paragraphOf(edit("2026", "2027"), "2027년도"), "hp:linesegarray"), "같은 너비면 지킨다");
  assert.equal(child(paragraphOf(edit("2026", "2026~2027"), "2026~2027"), "hp:linesegarray"), null, "길어지면 뺀다");
});
