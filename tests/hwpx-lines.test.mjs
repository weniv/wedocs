// 한글이 저장한 줄 나눔·표 자리를 화면 정보로 옮기는 부분 (renderer/editor/hwpx/lines.js, convert.js)
import test from "node:test";
import assert from "node:assert/strict";
import { child, elements, findAll, parseXml } from "../desktop/common/xml.js";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { paragraphItems } from "../desktop/hwpx/text.js";
import { lineBreaks } from "../desktop/renderer/editor/hwpx/lines.js";
import { hwpxToDoc } from "../desktop/renderer/editor/hwpx/convert.js";
import { createStore } from "../desktop/renderer/editor/store.js";
import { nodeHints } from "../desktop/renderer/editor/plugins.js";
import { sampleDocument } from "./helpers.mjs";

const seg = (textpos, vertpos = 0) => `<hp:lineseg textpos="${textpos}" vertpos="${vertpos}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/>`;
const para = (body, starts) =>
  parseXml(`<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${body}<hp:linesegarray>${starts.map((s, i) => seg(s, i * 1600)).join("")}</hp:linesegarray></hp:p>`).root;

test("줄 나눔: 글자 1, 조판 부호·탭 8, 줄 바꿈 1, 형광펜 0으로 세어 편집기 자리로 옮긴다", () => {
  // [구역 설정(8)] 가나다 [탭(8)] 라마 [형광펜 시작(0)] 바사 [줄 바꿈(1)] 아자
  const p = para(
    '<hp:run charPrIDRef="0"><hp:secPr/><hp:t>가나다<hp:tab width="4000" leader="0" type="1"/>라마<hp:markpenBegin color="#FFFF00"/>바사<hp:lineBreak/>아자</hp:t></hp:run>',
    // 줄: 처음 / "라" 앞(8+3+8=19) / "사" 앞(19+2+0+1=22) / 줄 바꿈 뒤 "아" 앞(22+1+1=24)
    [0, 19, 22, 24]
  );
  const lines = lineBreaks(p, paragraphItems(p));
  // 편집기 자리: 구역 설정 1 + "가나다" 3 + 탭 1 = 5 ("라" 앞), +2 + 형광펜 1 + 1 = 9 ("사" 앞). 줄 바꿈 뒤는 이미 바뀌므로 넣지 않는다
  assert.deepEqual(lines.breaks, [5, 9]);
  assert.equal(lines.count, 4);
  assert.deepEqual(lines.lengths, [5, 4, 4]);
});

test("줄 나눔: 줄이 개체 가운데서 시작하면(어긋난 줄 배치) 쓰지 않는다", () => {
  const p = para('<hp:run charPrIDRef="0"><hp:t>가나</hp:t><hp:ctrl><hp:colPr/></hp:ctrl><hp:t>다라</hp:t></hp:run>', [0, 4]);
  assert.equal(lineBreaks(p, paragraphItems(p)), null);
  const unsorted = para('<hp:run charPrIDRef="0"><hp:t>가나다라</hp:t></hp:run>', [0, 3, 2]);
  assert.equal(lineBreaks(unsorted, paragraphItems(unsorted)), null);
});

test("편집기 문단은 한글 줄 나눔을 화면 정보로 지닌다 (글 뒤로 옮긴 개체가 있으면 빼고)", () => {
  const doc = sampleDocument("첫 문단\n\n둘째 문단");
  const root = doc.sections[0].xml.root;
  const second = elements(root, "hp:p").at(-1);
  second.children = second.children.filter((item) => item.name !== "hp:linesegarray");
  second.children.push(parseXml(`<hp:linesegarray>${seg(0)}${seg(3, 1600)}</hp:linesegarray>`).root);
  const pm = hwpxToDoc(HwpxDocument.load(doc.toBytes()), createStore());
  const last = pm.lastChild;
  assert.deepEqual(nodeHints.get(last).lines.breaks, [3]);
});

/** 칸 하나에 글 문단과 글자처럼 놓인 표 문단이 든 표 */
const cellWithInlineTable = (tables = 1, width = 10000) => {
  const doc = sampleDocument("| 칸 |\n| --- |\n| 값 |");
  const root = doc.sections[0].xml.root;
  const outer = findAll(root, "hp:tbl")[0];
  const inner = parseXml(
    `<hp:tbl id="9" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="1" colCnt="1" cellSpacing="0" borderFillIDRef="1" noAdjust="0"><hp:sz width="${width}" widthRelTo="ABSOLUTE" height="2000" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="141" right="141" top="141" bottom="141"/><hp:inMargin left="510" right="510" top="141" bottom="141"/><hp:tr><hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0"><hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>안</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${width}" height="2000"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`
  ).root;
  const tc = findAll(outer, "hp:tc").at(-1);
  child(tc, "hp:cellSz").attrs.width = "30000";
  const sub = child(tc, "hp:subList");
  const holder = parseXml(`<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"/><hp:linesegarray><hp:lineseg textpos="0" vertpos="1600" vertsize="2282" textheight="2282" baseline="1940" spacing="600" horzpos="0" horzsize="29000" flags="393216"/></hp:linesegarray></hp:p>`).root;
  for (let i = 0; i < tables; i += 1) child(holder, "hp:run").children.push({ ...inner, attrs: { ...inner.attrs, id: String(9 + i) } });
  sub.children.push(holder);
  return HwpxDocument.load(doc.toBytes());
};

const cellTables = (pm) => {
  const found = [];
  pm.descendants((node, pos, parent) => {
    if (node.type.name === "table" && parent.type.name === "table_cell") found.push(node);
    return true;
  });
  return found;
};

test("칸 끝에 글자처럼 놓인 표는 줄 간격을 아래 여백에 두지 않는다 (한글: 칸 마지막 줄 뒤 줄 간격 없음)", () => {
  const pm = hwpxToDoc(cellWithInlineTable(1), createStore());
  const [table] = cellTables(pm);
  // 바깥 여백 141만 (줄 간격 600은 빼고)
  assert.match(nodeHints.get(table).style, /margin-bottom:1\.41pt/);
});

test("한 줄에 들어가는 글자처럼 놓인 표들은 나란히 놓고, 넘치면 위아래로 쌓는다", () => {
  const side = cellTables(hwpxToDoc(cellWithInlineTable(2, 10000), createStore()));
  assert.equal(side.length, 2);
  assert.ok(side.every((table) => nodeHints.get(table).class === "hwp-side"));
  assert.deepEqual(side.map((table) => nodeHints.get(table).side.first), [true, false]);
  // 둘째 표는 앞 표의 아래 여백을 더하지 않는다 (줄 안이라 여백이 겹치지 않는다)
  assert.match(nodeHints.get(side[1]).style, /margin-top:1\.41pt/);
  const stacked = cellTables(hwpxToDoc(cellWithInlineTable(2, 20000), createStore()));
  assert.ok(stacked.every((table) => !nodeHints.get(table).side));
});
