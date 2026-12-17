// 편집기 문서 ↔ HWPX (renderer/editor/convert.js): 고치지 않은 곳은 원래 XML 그대로, 고친 문단만 새로
import test from "node:test";
import assert from "node:assert/strict";
import { Fragment, Slice } from "prosemirror-model";
import { serializeXml, findAll } from "../desktop/common/xml.js";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { runCommand } from "../desktop/hwpx/commands.js";
import { docToHwpx, hwpxToDoc } from "../desktop/renderer/editor/hwpx/convert.js";
import { createStore } from "../desktop/renderer/editor/store.js";
import { schema } from "../desktop/renderer/editor/schema.js";
import { documentWithField, sampleDocument } from "./helpers.mjs";

const sectionXml = (doc) => doc.sections.map((section) => serializeXml(section.xml));

test("열고 그대로 저장하면 본문 XML이 같다 (표·누름틀 포함)", () => {
  for (const doc of [sampleDocument(), documentWithField()]) {
    const before = sectionXml(doc);
    const store = createStore();
    const pm = hwpxToDoc(doc, store);
    pm.check();
    docToHwpx(pm, doc, store);
    assert.deepEqual(sectionXml(doc), before);
  }
});

test("문단 하나를 고치면 그 문단만 새로 쓰고 다른 문단은 원래 XML 그대로", () => {
  const doc = sampleDocument();
  const before = serializeXml(doc.sections[0].xml);
  const store = createStore();
  let pm = hwpxToDoc(doc, store);
  // 둘째 블록(1. 추진 배경) 끝에 글자를 더한다
  let pos = 0;
  pm.forEach((node, offset, index) => {
    if (index === 1) pos = offset + node.nodeSize - 1;
  });
  const cp = pm.child(1).firstChild.marks[0];
  pm = pm.replace(pos, pos, new Slice(Fragment.from(schema.text(" (고침)", [cp])), 0, 0));
  docToHwpx(pm, doc, store);
  const after = serializeXml(doc.sections[0].xml);
  assert.notEqual(after, before);
  assert.match(doc.text(), /1\. 추진 배경 \(고침\)/);
  // 표 문단은 그대로 (줄 배치 정보까지)
  const tableBefore = before.slice(before.indexOf("<hp:tbl"), before.indexOf("</hp:tbl>"));
  assert.ok(after.includes(tableBefore));
  assert.ok(HwpxDocument.load(doc.toBytes()));
});

test("첫 문단을 통째로 지워도 용지 설정은 되살린다", () => {
  const doc = sampleDocument();
  const store = createStore();
  let pm = hwpxToDoc(doc, store);
  const first = pm.child(0);
  pm = pm.replace(0, first.nodeSize, Slice.empty);
  docToHwpx(pm, doc, store);
  const paragraphs = doc.sections[0].xml.root.children.filter((item) => item.name === "hp:p");
  assert.equal(findAll(paragraphs[0], "hp:secPr").length, 1);
});

test("AI 명령 뒤 다시 읽어도 바뀐 블록만 다르다 (화면이 고친 곳만 갈아 끼울 수 있다)", () => {
  const doc = sampleDocument();
  const store = createStore();
  const pm = hwpxToDoc(doc, store);
  docToHwpx(pm, doc, store);
  runCommand(doc, "set_table_cells", { table: 1, cells: [{ row: 2, col: 3, text: "현장" }] });
  const next = hwpxToDoc(doc, store);
  const strip = (node) => JSON.stringify(node.toJSON(), (key, value) => (["orig", "xml", "wrap"].includes(key) ? undefined : value));
  const changed = [];
  for (let i = 0; i < pm.childCount; i += 1) if (strip(pm.child(i)) !== strip(next.child(i))) changed.push(i);
  assert.equal(changed.length, 1);
  assert.equal(next.child(changed[0]).type.name, "table");
});

test("맨 앞에서 Enter로 용지 설정이 둘째 문단에 가도 첫 문단 하나에만 남는다", () => {
  const doc = sampleDocument();
  const store = createStore();
  let pm = hwpxToDoc(doc, store);
  // 첫 문단 맨 앞(보이지 않는 secPr 앞)에서 문단을 나눈 것과 같다
  pm = pm.replace(1, 1, new Slice(Fragment.from([schema.nodes.paragraph.create(), schema.nodes.paragraph.create()]), 1, 1));
  docToHwpx(pm, doc, store);
  const counts = doc.sections[0].xml.root.children.filter((item) => item.name === "hp:p").map((p) => findAll(p, "hp:secPr").length);
  assert.equal(counts.reduce((sum, value) => sum + value, 0), 1);
  assert.equal(counts[0], 1);
});

test("표를 복사해 붙여도 원래 문단(용지 설정 포함)을 두 번 쓰지 않는다", () => {
  const doc = sampleDocument("본문");
  runCommand(doc, "insert_table", { after: 0, rows: [["a", "b"]] });
  runCommand(doc, "insert_content", { after: 0, markdown: "맨 앞" });
  const reloaded = HwpxDocument.load(doc.toBytes());
  const store = createStore();
  let pm = hwpxToDoc(reloaded, store);
  let tablePos = null;
  pm.forEach((node, offset) => {
    if (tablePos === null && node.type.name === "table") tablePos = offset;
  });
  const table = pm.nodeAt(tablePos);
  pm = pm.replace(pm.content.size, pm.content.size, new Slice(Fragment.from(table), 0, 0));
  docToHwpx(pm, reloaded, store);
  assert.equal(findAll(reloaded.sections[0].xml.root, "hp:secPr").length, 1);
  assert.equal(findAll(reloaded.sections[0].xml.root, "hp:tbl").length, 2);
});

test("AI 비교: 글 문단 속 개체(표)가 바뀌면 다른 모양으로 본다", async () => {
  const { createShapeOf } = await import("../desktop/renderer/editor/editor.js");
  const doc = sampleDocument();
  // 표를 글이 있는 문단 안으로 (캡션과 같은 줄)
  const root = doc.sections[0].xml.root;
  const p = root.children.find((item) => item.name === "hp:p" && findAll(item, "hp:tbl").length);
  p.children.find((item) => item.name === "hp:run").children.unshift({ name: "hp:t", attrs: {}, children: ["<표 1> "] });
  const loaded = HwpxDocument.load(doc.toBytes());
  const store = createStore();
  const shapeOf = createShapeOf(store);
  const before = hwpxToDoc(loaded, store);
  docToHwpx(before, loaded, store);
  runCommand(loaded, "set_table_cells", { table: 1, cells: [{ row: 2, col: 2, text: "바뀜" }] });
  const after = hwpxToDoc(loaded, store);
  let differ = 0;
  for (let i = 0; i < before.childCount; i += 1) if (shapeOf(before.child(i)) !== shapeOf(after.child(i))) differ += 1;
  assert.equal(differ, 1);
});
