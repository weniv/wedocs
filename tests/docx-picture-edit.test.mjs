// Word 문서 그림의 배치·자리·크기 바꾸기 (desktop/renderer/editor/docx/pictureEdit.js).
// 글자처럼 ↔ 글 앞으로 ↔ 글 뒤로, 끌어 옮기기, 폭 바꾸기가 Word가 읽는 XML이 되고 건드리지 않은 것은 그대로인지 본다.
import test from "node:test";
import assert from "node:assert/strict";
import { parseXml, serializeNode } from "../desktop/common/xml.js";
import { patchDrawing, pictureInfo } from "../desktop/renderer/editor/docx/pictureEdit.js";

const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const inlineXml = `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="720000" cy="360000"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="7" name="도장"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="${A}" noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic xmlns:a="${A}"><a:graphicData uri="pic"><pic:pic><pic:blipFill><a:blip r:embed="rId9"/></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="720000" cy="360000"/></a:xfrm></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`;
const drawing = (xml) => parseXml(xml).root;
const names = (node) => node.children.filter((item) => item.name).map((item) => item.name);

test("글자처럼 놓인 그림을 글 앞으로 띄우면 보이던 자리(문단 기준)에 wrapNone 앵커로 둔다", () => {
  const original = drawing(inlineXml);
  const before = serializeNode(original);
  const front = patchDrawing(original, { layout: "front" }, { x: 30.1, y: 0 });
  assert.equal(serializeNode(original), before, "원본은 고치지 않는다");
  const anchor = front.children[0];
  assert.equal(anchor.name, "wp:anchor");
  // Word 스키마 차례: simplePos, positionH, positionV, extent, effectExtent, wrap*, docPr, cNvGraphicFramePr, graphic
  assert.deepEqual(names(anchor), ["wp:simplePos", "wp:positionH", "wp:positionV", "wp:extent", "wp:effectExtent", "wp:wrapNone", "wp:docPr", "wp:cNvGraphicFramePr", "a:graphic"]);
  assert.equal(anchor.attrs.behindDoc, "0");
  assert.deepEqual(pictureInfo(front), { layout: "front", width: 20, height: 10, x: 30.1, y: 0 });
  assert.match(serializeNode(front), /<wp:positionH relativeFrom="column"><wp:posOffset>1083600<\/wp:posOffset>/);
  assert.match(serializeNode(front), /r:embed="rId9"/, "그림 연결은 그대로");
  assert.match(serializeNode(front), /<wp:docPr id="7" name="도장"\/>/);
});

test("글 뒤로·끌어 옮기기·자리 적기·폭 바꾸기·글자처럼 되돌리기", () => {
  let current = patchDrawing(drawing(inlineXml), { layout: "front" }, { x: 10, y: 5 });
  current = patchDrawing(current, { layout: "behind" });
  assert.equal(pictureInfo(current).layout, "behind");
  assert.equal(current.children[0].attrs.behindDoc, "1");
  current = patchDrawing(current, { dx: 12.5, dy: -3 });
  assert.deepEqual([pictureInfo(current).x, pictureInfo(current).y], [22.5, 2]);
  current = patchDrawing(current, { x: 40, y: -8 });
  assert.deepEqual([pictureInfo(current).x, pictureInfo(current).y], [40, -8]);
  current = patchDrawing(current, { width: 30 });
  assert.deepEqual([pictureInfo(current).width, pictureInfo(current).height], [30, 15], "높이는 비율대로");
  assert.match(serializeNode(current), /<a:ext cx="1080000" cy="540000"\/>/, "그림 틀(a:xfrm)의 크기도 같이");
  current = patchDrawing(current, { layout: "inline" });
  assert.equal(current.children[0].name, "wp:inline");
  assert.deepEqual(names(current.children[0]), ["wp:extent", "wp:effectExtent", "wp:docPr", "wp:cNvGraphicFramePr", "a:graphic"]);
  assert.deepEqual(pictureInfo(current), { layout: "inline", width: 30, height: 15, x: null, y: null });
});

test("맞춤(가운데)·둘러싸기로 놓인 그림: 옮기면 화면에서 잰 자리로, 글 앞으로 하면 wrapNone으로", () => {
  const anchored = drawing(`<w:drawing><wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="5" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="margin"><wp:align>center</wp:align></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>12700</wp:posOffset></wp:positionV><wp:extent cx="360000" cy="360000"/><wp:wrapSquare wrapText="bothSides"/><wp:docPr id="3" name="그림"/><a:graphic xmlns:a="${A}"/></wp:anchor></w:drawing>`);
  assert.deepEqual(pictureInfo(anchored), { layout: "wrap", width: 10, height: 10, x: null, y: 0.4 });
  const moved = patchDrawing(anchored, { dx: 5, dy: 2 }, { x: 70, y: 0.4 });
  const xml = serializeNode(moved);
  assert.match(xml, /<wp:positionH relativeFrom="column"><wp:posOffset>2700000<\/wp:posOffset><\/wp:positionH>/, "가운데 맞춤 → 잰 자리 + 옮긴 만큼");
  assert.match(xml, /<wp:positionV relativeFrom="paragraph"><wp:posOffset>84700<\/wp:posOffset>/, "세로는 원래 기준에 옮긴 만큼 더한다");
  assert.match(xml, /<wp:wrapSquare/, "배치를 안 바꾸면 둘러싸기 그대로");
  const front = patchDrawing(anchored, { layout: "front" });
  assert.doesNotMatch(serializeNode(front), /wrapSquare/);
  assert.deepEqual(names(front.children[0]).slice(4, 6), ["wp:wrapNone", "wp:docPr"], "둘러싸기 자리에 wrapNone");
  assert.equal(front.children[0].attrs.distL, "114300", "건드리지 않은 속성은 그대로");
});
