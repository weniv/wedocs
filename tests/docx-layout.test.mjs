// Word 문서의 탭·표 자리·구역 용지·쪽 나누기 문단. 기대값은 Word 16.0으로 잰 것이다 (2026-12-25).
import assert from "node:assert/strict";
import test from "node:test";
import { sectionPage, sectionsOf } from "../desktop/docx/running.js";
import { tablePlace } from "../desktop/renderer/editor/docx/places.js";
import { leaderClass, nextStop, tabWidth } from "../desktop/renderer/editor/docx/tabs.js";
import { parseXml } from "../desktop/common/xml.js";

const el = (text) => { const root = parseXml(`<r>${text}</r>`).root ?? parseXml(`<r>${text}</r>`); return root.children[0]; };

test("탭: 정해 둔 자리 → 내어쓰기 자리 → 기본 탭 차례로 간다", () => {
  const left = (pos) => ({ pos, type: "left" });
  const rule = (stops, hang = 0) => ({ stops, hang, step: 40 });
  assert.equal(nextStop(13, rule([])).pos, 40);
  assert.equal(nextStop(13, rule([left(110)])).pos, 110); // 정해 둔 자리보다 앞의 기본 탭은 쓰지 않는다
  assert.equal(nextStop(110, rule([left(100)])).pos, 120);
  assert.equal(nextStop(13, rule([], 60)).pos, 60);
  assert.equal(nextStop(13, rule([left(30)], 60)).pos, 30);
  assert.equal(nextStop(40, rule([left(30)], 60)).pos, 60);
  assert.equal(nextStop(40, rule([])).pos, 80); // 딱 그 자리에 있으면 다음 자리로
});

test("탭: 오른쪽·가운데·소수점 자리는 뒤 글을 당기고, 자리가 모자라면 너비가 0이다", () => {
  const edge = 400;
  assert.equal(tabWidth(10, { pos: 200, type: "center" }, { size: 40, edge }), 170);
  assert.equal(tabWidth(10, { pos: 200, type: "decimal" }, { size: 18, whole: 11, edge }), 179);
  assert.equal(tabWidth(20, { pos: 60, type: "right" }, { size: 60, edge }), 0);
  // 본문 폭을 넘는 오른쪽 탭은 폭의 끝에 맞춘다 (반올림 몫을 조금 남긴다)
  assert.ok(Math.abs(tabWidth(10, { pos: 420, type: "right" }, { size: 11, edge }) - 379) < 0.5);
  assert.equal(leaderClass({ leader: "dot" }), " hwp-tab-leader-dot");
  assert.equal(leaderClass({ leader: "none" }), "");
});

test("표 자리: 호환 모드 14 이하는 첫 칸의 글이, 15는 테두리가 들여쓰기 자리에 온다", () => {
  const header = (oldLayout, place = { align: null, indent: null }) => ({ oldLayout, tableStylePlace: () => place, tableStyleCellMargins: () => ({}) });
  const table = (text) => el(`<w:tblPr>${text}</w:tblPr>`);
  const at = (old, text, place) => { const { align, indent } = tablePlace(header(old, place), table(text)); return [align, indent / 5]; }; // twip
  assert.deepEqual(at(false, `<w:tblInd w:w="500" w:type="dxa"/>`), ["left", 500]);
  assert.deepEqual(at(true, `<w:tblInd w:w="500" w:type="dxa"/>`), ["left", 392]);
  assert.deepEqual(at(true, ""), ["left", 0]); // 아무 데도 적지 않으면 그대로
  assert.deepEqual(at(true, "", { align: null, indent: 0 }), ["left", -108]); // 표 스타일이 0으로 적었다
  assert.deepEqual(at(false, `<w:jc w:val="center"/><w:tblInd w:w="500" w:type="dxa"/>`), ["center", 0]);
  assert.deepEqual(at(true, `<w:jc w:val="right"/>`), ["right", -108]);
  assert.deepEqual(at(false, "", { align: "center", indent: null }), ["center", 0]);
});

test("구역: 용지 크기가 앞 구역과 다르면 '이어서'라고 적혀 있어도 새 쪽에서 시작한다", () => {
  const section = (size, type = "") => el(`<w:sectPr>${type && `<w:type w:val="${type}"/>`}<w:pgSz ${size}/><w:pgMar w:top="1440" w:right="1000" w:bottom="1440" w:left="1000" w:gutter="200"/></w:sectPr>`);
  const tall = `w:w="11906" w:h="16838"`, wide = `w:w="16838" w:h="11906" w:orient="landscape"`;
  const sections = sectionsOf({ relation: () => null, peek: () => null }, [section(tall), section(tall, "continuous"), section(wide, "continuous"), section(tall)]);
  assert.deepEqual(sections.map((item) => item.newPage), [true, false, true, true]);
  assert.deepEqual(sections.map((item) => item.page.width > item.page.height), [false, false, true, false]);
  const page = sectionPage(section(wide));
  assert.equal(page.gutter / page.left, 0.2);
});
