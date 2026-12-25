import assert from "node:assert/strict";
import test from "node:test";
import { compactText, needsCleaning, scopeIds } from "../desktop/renderer/rhwp/pageSvg.js";
import { localFontCss } from "../desktop/renderer/rhwp/print.js";
import { paperPoints } from "../desktop/renderer/print/pages.js";

const glyph = (x, y, char, attrs = ' font-family="바탕" font-size="13"') => `<text x="${x}" y="${y}"${attrs}>${char}</text>`;

test("같은 줄·같은 모양의 글자는 자리를 그대로 두고 하나로 모은다", () => {
  const svg = `<svg>${glyph(1.5, 20, "가")}${glyph(14, 20, "&lt;")}\n${glyph(20, 20, "A")}${glyph(30, 40, "나")}</svg>`;
  assert.equal(compactText(svg), `<svg><text x="1.5 14 20" y="20" font-family="바탕" font-size="13">가&lt;A</text><text x="30" y="40" font-family="바탕" font-size="13">나</text></svg>`);
});

test("모양·폭 맞춤·사이에 낀 도형이 다르면 모으지 않는다", () => {
  const same = (svg) => assert.equal(compactText(svg), svg);
  same(glyph(1, 2, "가") + glyph(9, 2, "나", ' font-family="돋움" font-size="13"'));
  same(glyph(1, 2, "가") + '<line x1="0"/>' + glyph(9, 2, "나"));
  same(glyph(1, 2, "가", ' textLength="9"') + glyph(9, 2, "나", ' textLength="9"'));
});

test("앞뒤와 이어 그리는 글자·이모지는 하나씩 둔다", () => {
  for (const char of ["ᄒᆞᆫ", "e\u0301", "😀", "ع", "\u200d", " ", "가나"]) {
    const svg = glyph(1, 2, "가") + glyph(9, 2, char) + glyph(20, 2, "나");
    assert.equal(compactText(svg), svg, JSON.stringify(char));
  }
});

test("쪽마다 겹치는 이름을 나눠 뒤쪽이 앞쪽의 자르기 상자를 쓰지 않게 한다", () => {
  const svg = '<svg><clipPath id="cell-clip-9"/><g clip-path="url(#cell-clip-9)"><use xlink:href="#cell-clip-9"/></g><text>id="x" 그대로</text></svg>';
  const scoped = scopeIds(svg, "p2-");
  assert.match(scoped, /<clipPath id="p2-cell-clip-9"\/><g clip-path="url\(#p2-cell-clip-9\)"><use xlink:href="#p2-cell-clip-9"\/>/);
});

test("실행 코드나 바깥 자료가 보이면 모두 훑는 길로 보낸다", () => {
  assert.equal(needsCleaning('<svg><image href="data:image/png;base64,AA=="/><g clip-path="url(#a-1)"/><use href="#b"/></svg>'), false);
  for (const bad of ["<script>", "<svg:script>", '<a href="#x">', '<g onclick="x()">', '<image href="https://x.test/a.png"/>', "<image href='data:image/png;base64,AA'/>",
    '<rect fill="url(https://x.test/a)"/>', '<image href="data:text/html,x"/>', "<!DOCTYPE svg>", '<use href="&#106;avascript:"/>', "<animate attributeName='href'/>", "<style>@import 'x'</style>"]) {
    assert.equal(needsCleaning(`<svg>${bad}</svg>`), true, bad);
  }
});

test("조금 모자란 A4는 표준 크기로 맞춘다", () => {
  assert.equal(paperPoints(793.3333 * .75), 595.276);
  assert.equal(paperPoints(1121.3333 * .75), 841.89);
  assert.equal(paperPoints(500), 500);
  assert.equal(paperPoints(200 * 72 / 25.4), 566.929);
});

test("글꼴은 앱이 만든 blob 주소만 받는다", () => {
  const good = '@font-face { font-family: "함초롬바탕"; src: url("blob:https://docs.test/1") format("woff2"); }';
  assert.equal(localFontCss([good, '@font-face { font-family: "x"; src: url("https://x.test/a.woff2"); }', "@import url(https://x.test/a.css);", '@font-face { font-family: "y"; src: local("y"); }'].join("\n")), good);
  assert.equal(localFontCss(undefined), "");
});
