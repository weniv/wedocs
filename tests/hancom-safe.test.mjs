import test from "node:test";
import assert from "node:assert/strict";
import { unzipSync, strFromU8 } from "fflate";
import { createBlankDocument } from "../desktop/hwpx/blank.js";
import { hancomSafeBytes, removeEmptyTableRows } from "../desktop/hwpx/hancomSafe.js";

// 2026-11-23 계약서에서 한글이 "파일을 읽거나 저장하는데 오류가 있습니다"로 거절한 짜임:
// 왼쪽 칸은 위에서 3줄 병합, 오른쪽 칸들은 2·3번째 줄을 병합해 3번째 줄에 칸이 하나도 남지 않는다.
const cell = (row, col, rowSpan, colSpan, height, text = "") =>
  `<hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="3">` +
  `<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">` +
  `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>${text}</hp:t></hp:run></hp:p></hp:subList>` +
  `<hp:cellAddr colAddr="${col}" rowAddr="${row}"/><hp:cellSpan colSpan="${colSpan}" rowSpan="${rowSpan}"/>` +
  `<hp:cellSz width="5000" height="${height}"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc>`;
const table = (rows, rowCnt, zone = "") =>
  `<hp:tbl id="77" rowCnt="${rowCnt}" colCnt="2"><hp:sz width="10000" height="4000"/>${zone}` +
  rows.map((cells) => (cells === null ? "<hp:tr/>" : `<hp:tr>${cells.join("")}</hp:tr>`)).join("") + "</hp:tbl>";

const broken = table([
  [cell(0, 0, 3, 1, 3000, "왼쪽"), cell(0, 1, 1, 1, 1000, "가")],
  [cell(1, 1, 2, 1, 2000, "나")],
  null,
  [cell(3, 0, 1, 1, 1000, "아래"), cell(3, 1, 1, 1, 1000, "다")],
], 4, `<hp:cellzoneList><hp:cellzone startRowAddr="3" startColAddr="0" endRowAddr="3" endColAddr="1" borderFillIDRef="5"/></hp:cellzoneList>`);

test("한글 호환: 칸 없는 표 줄을 지우고 병합·주소·cellzone을 고친다", () => {
  const { xml, removed } = removeEmptyTableRows(`<hs:sec>${broken}</hs:sec>`);
  assert.deepEqual(removed, [{ table: "77", row: 2 }]);
  assert.ok(!xml.includes("<hp:tr/>"));
  assert.match(xml, /rowCnt="3"/);
  assert.match(xml, /<hp:cellAddr colAddr="0" rowAddr="0"\/><hp:cellSpan colSpan="1" rowSpan="2"\/><hp:cellSz width="5000" height="3000"\/>/, "병합 줄 수만 줄고 높이는 그대로");
  assert.match(xml, /<hp:cellAddr colAddr="1" rowAddr="1"\/><hp:cellSpan colSpan="1" rowSpan="1"\/><hp:cellSz width="5000" height="2000"\/>/);
  assert.match(xml, /<hp:cellAddr colAddr="0" rowAddr="2"\/>.*<hp:cellAddr colAddr="1" rowAddr="2"\/>/s, "아래 줄은 한 칸씩 당긴다");
  assert.match(xml, /<hp:cellzone startRowAddr="2" startColAddr="0" endRowAddr="2"/);
  for (const text of ["왼쪽", "가", "나", "아래", "다"]) assert.ok(xml.includes(`<hp:t>${text}</hp:t>`));
});

test("한글 호환: 안쪽 표의 빈 줄도 고치고 바깥 표 칸 주소는 건드리지 않는다", () => {
  const inner = broken.replace('id="77"', 'id="88"');
  const outer = `<hp:tbl id="1" rowCnt="1" colCnt="1"><hp:sz width="1" height="1"/><hp:tr><hp:tc>` +
    `<hp:subList><hp:p><hp:run>${inner}</hp:run></hp:p></hp:subList>` +
    `<hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="1" height="1"/></hp:tc></hp:tr></hp:tbl>`;
  const { xml, removed } = removeEmptyTableRows(outer);
  assert.deepEqual(removed, [{ table: "88", row: 2 }]);
  assert.match(xml, /^<hp:tbl id="1" rowCnt="1"/);
  assert.ok(xml.endsWith(`<hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="1" height="1"/></hp:tc></hp:tr></hp:tbl>`));
});

test("한글 호환: 고칠 것이 없으면 같은 바이트를 돌려주고, 고치면 다른 항목은 그대로 둔다", () => {
  const doc = createBlankDocument();
  const clean = new Uint8Array(doc.toBytes());
  assert.equal(hancomSafeBytes(clean).bytes, clean);

  const section = doc.sections[0].path;
  const files = unzipSync(clean);
  const sectionXml = strFromU8(files[section]).replace(/(<hp:p\b[^>]*>)/, `$1<hp:run charPrIDRef="0">${broken}</hp:run>`);
  doc.files.set(section, new TextEncoder().encode(sectionXml));
  doc.sections = [];
  const dirty = new Uint8Array(doc.toBytes({ touch: false }));
  const { bytes, removed } = hancomSafeBytes(dirty);
  assert.equal(removed.length, 1);
  const before = unzipSync(dirty), after = unzipSync(bytes);
  assert.deepEqual(Object.keys(after), Object.keys(before), "항목 차례를 지킨다");
  assert.equal(Object.keys(after)[0], "mimetype");
  for (const name of Object.keys(before)) if (name !== section) assert.deepEqual(after[name], before[name]);
  assert.ok(!strFromU8(after[section]).includes("<hp:tr/>"));
});

test("한글 호환: 이전 편집기·AI 직접 고치기가 쓰는 HwpxDocument.toBytes도 빈 표 줄을 남기지 않는다", async () => {
  const { HwpxDocument } = await import("../desktop/hwpx/package.js");
  const doc = createBlankDocument();
  const section = doc.sections[0].path;
  const files = unzipSync(new Uint8Array(doc.toBytes()));
  files[section] = new TextEncoder().encode(strFromU8(files[section]).replace(/(<hp:p\b[^>]*>)/, `$1<hp:run charPrIDRef="0">${broken}</hp:run>`));
  const { zipSync } = await import("fflate");
  const loaded = HwpxDocument.load(zipSync(files));
  const out = unzipSync(new Uint8Array(loaded.toBytes()));
  const xml = strFromU8(out[section]);
  assert.ok(!xml.includes("<hp:tr/>") && !xml.includes("<hp:tr></hp:tr>"));
  assert.match(xml, /rowCnt="3"/);
  for (const text of ["왼쪽", "가", "나", "아래", "다"]) assert.ok(xml.includes(`<hp:t>${text}</hp:t>`));
});
