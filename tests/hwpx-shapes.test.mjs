// HWPX 그리기 개체 자리 (renderer/editor/hwpx/objects.js shapeGeometry): renderingInfo 행렬을 차례로 곱한다
import test from "node:test";
import assert from "node:assert/strict";
import { parseXml } from "../desktop/common/xml.js";
import { shapeGeometry } from "../desktop/renderer/editor/hwpx/objects.js";

const PX = 96 / 7200;
const near = (a, b, tolerance = 0.6) => assert.ok(Math.abs(a - b) <= tolerance, `${a} ≈ ${b}`);

test("맨 위 사각형: 크기 행렬의 이동 몫을 빼고 hp:sz 상자에 꼭 맞게 놓는다", () => {
  const rect = parseXml(
    '<hp:rect><hp:orgSz width="47520" height="3120"/><hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="1994" e4="0" e5="1" e6="7722"/><hc:scaMatrix e1="1.020896" e2="0" e3="-1994" e4="0" e5="6.065384" e6="-7722"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo><hp:sz width="48513" height="18924"/></hp:rect>'
  ).root;
  const { box } = shapeGeometry(rect, true);
  near(box.left, 0);
  near(box.top, 0);
  near(box.width, 48513 * PX);
  near(box.height, 18924 * PX);
});

test("묶음 안 개체: 자기 이동 → 묶음 크기 → 자기 크기 행렬을 곱해 묶음 상자 안 자리를 구한다", () => {
  const inner = parseXml(
    '<hp:rect><hp:orgSz width="42363" height="3768"/><hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="3279" e4="0" e5="1" e6="875"/><hc:scaMatrix e1="0.942032" e2="0" e3="-190.075745" e4="0" e5="1" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:scaMatrix e1="1.098339" e2="0" e3="-33.400162" e4="0" e5="0.687378" e6="-426.525299"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo></hp:rect>'
  ).root;
  const { box } = shapeGeometry(inner, false);
  near(box.left, 3057.5 * PX, 1);
  near(box.top, 448.5 * PX, 1);
  near(box.width, 43816 * PX, 2);
  near(box.height, 2590 * PX, 1);
});

test("돌린 개체는 네 모서리를 돌려 상자를 잡는다", () => {
  const turned = parseXml(
    '<hp:rect><hp:orgSz width="1000" height="500"/><hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:rotMatrix e1="0" e2="-1" e3="0" e4="1" e5="0" e6="0"/></hp:renderingInfo></hp:rect>'
  ).root;
  const { box, matrix } = shapeGeometry(turned, false);
  near(box.width, 500 * PX);
  near(box.height, 1000 * PX);
  assert.ok(Math.abs(matrix[1]) > 0.9);
});
