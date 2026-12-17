// 문서 값(색·글꼴 이름)이 화면 CSS를 지어내지 못한다 (바깥 주소 불러오기·규칙 주입 막기)
import test from "node:test";
import assert from "node:assert/strict";
import { findAll } from "../desktop/common/xml.js";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { headerCss } from "../desktop/renderer/editor/hwpx/css.js";
import { cssColor, fontStack } from "../desktop/renderer/editor/styles.js";
import { sampleDocument } from "./helpers.mjs";

test("색 값은 #색·이름 색·rgb()만 받는다", () => {
  assert.equal(cssColor("#1A2b3C"), "#1A2b3C");
  assert.equal(cssColor("red"), "red");
  assert.equal(cssColor("rgb(1, 2, 3)"), "rgb(1, 2, 3)");
  assert.equal(cssColor("#000;background:url(https://x.invalid/a)", "#000"), "#000");
  assert.equal(cssColor("url(x)"), null);
});

test("글꼴 이름의 따옴표·줄 바꿈은 빼서 CSS 글 밖으로 나가지 않는다", () => {
  const stack = fontStack('바탕"\n}*{background:url(https://x.invalid/a)}', null);
  assert.ok(!stack.includes("\n"));
  assert.equal((stack.match(/"/g) || []).length % 2, 0);
  assert.match(stack, /^"바탕\}\*\{background:url\(https:\/\/x\.invalid\/a\)\}"/);
});

test("HWPX 글자 모양·테두리의 색에 숨긴 CSS는 화면 CSS에 들어가지 않는다", () => {
  const doc = sampleDocument("본문");
  const header = doc.header.xml.root;
  for (const charPr of findAll(header, "hh:charPr")) charPr.attrs.textColor = "#000000;background-image:url(https://x.invalid/c.png)";
  for (const brush of findAll(header, "hc:winBrush")) brush.attrs.faceColor = "red;background:url(https://x.invalid/f.png)";
  const css = headerCss(HwpxDocument.load(doc.toBytes()).header);
  assert.ok(!/url\(|x\.invalid/.test(css));
});

test("글꼴 목록: 기호 글꼴 자리 글자(❍ U+F06D 등)는 Wingdings로, 한컴 전용 글꼴은 비슷한 글꼴로 잇는다", () => {
  const serif = fontStack("함초롬바탕", "함초롬바탕");
  assert.ok(serif.indexOf('"Wingdings"') > serif.indexOf('"KodocsSerif"') && serif.endsWith("serif"));
  assert.match(fontStack("HY헤드라인M", "HY헤드라인M"), /^"HY헤드라인M", "HYHeadLine-Medium", "HY견고딕", "HYGothic-Extra"/);
  assert.match(fontStack("한양신명조", null), /"함초롬바탕", "HCR Batang"/);
});
