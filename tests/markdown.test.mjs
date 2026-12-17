import test from "node:test";
import assert from "node:assert/strict";
import { markdownToBlocks } from "../desktop/common/markdown.js";
import { FORMATS } from "../desktop/formats.js";

test("문서 머리 정보는 제목으로 바뀌지 않고 HWPX·DOCX에 보존된다", () => {
  const source = '\uFEFF---\r\nname: local-example\r\ndescription: |\r\n  first line\r\n  second line\r\n---\r\n# Heading\r\n\r\nfirst\r\nsecond';
  const blocks = markdownToBlocks(source);
  assert.equal(blocks[0].kind, "code");
  assert.match(blocks[0].text, /description: \|\n  first line\n  second line/);
  assert.equal(blocks[1].kind, "heading");
  assert.equal(blocks[2].runs.map(r => r.text).join(""), "first\nsecond");
  for (const format of Object.values(FORMATS)) {
    const doc = format.createBlank();
    format.fillBlank(doc, source);
    const reopened = format.load(doc.toBytes());
    for (const value of ["name: local-example", "description: |", "first line", "second line", "Heading"]) assert.ok(reopened.text().includes(value));
  }
});

test("닫히지 않은 머리 정보와 본문 구분선은 일반 마크다운으로 둔다", () => {
  assert.equal(markdownToBlocks("---\nname: unfinished")[0].kind, "rule");
  const body = markdownToBlocks("Body\n\n---\n\nMore");
  assert.deepEqual(body.map(b => b.kind), ["paragraph", "rule", "paragraph"]);
  assert.equal(markdownToBlocks("---\nname: example\n...\nBody")[0].kind, "code");
});

test("마크다운: 물결표 하나는 글자 그대로 두고 ~~두 개~~만 취소선이다 (기간·시각을 두 번 쓴 공문)", () => {
  const text = (source) => markdownToBlocks(source).flatMap((block) => block.runs);
  const period = "2026. 3. 2.(월)~3. 6.(금), 매일 14:00~16:00";
  assert.deepEqual(text(period), [{ text: period }]);
  assert.deepEqual(text("가~**나**~다").map((run) => [run.text, !!run.bold, !!run.strike]), [["가~", false, false], ["나", true, false], ["~다", false, false]]);
  assert.ok(text("~~지움~~").every((run) => run.strike));
});

test("글자 그대로(plain): 번호와 들여 쓴 칸을 지키고 표·굵게·쪽 나누기만 알아듣는다", () => {
  const blocks = markdownToBlocks("제목  계획\n\n1. 관련\n  가. 일시\n    1) 준비물\n# 그대로\n**굵게** *별*\n| 가 | 나 |\n| --- | --- |\n| 1 | 2 |\n<!-- pagebreak -->\n붙임  1. 계획서 1부.  끝.\n", { plain: true });
  assert.deepEqual(blocks.map((block) => block.kind), ["paragraph", "paragraph", "paragraph", "paragraph", "paragraph", "paragraph", "paragraph", "table", "pageBreak", "paragraph"]);
  assert.deepEqual(blocks.slice(0, 6).map((block) => block.runs.map((run) => run.text).join("")), ["제목  계획", "", "1. 관련", "  가. 일시", "    1) 준비물", "# 그대로"]);
  assert.deepEqual(blocks[6].runs, [{ text: "굵게", bold: true }, { text: " *별*" }]);
  assert.deepEqual(markdownToBlocks("", { plain: true }), []);
});

test("마크다운: 줄 첫머리의 날짜는 번호 목록이 아니라 글이다", () => {
  const read = (source) => markdownToBlocks(source).map((block) => [block.kind, block.ordered ? block.marker : "", (block.runs || []).map((run) => run.text).join("")]);
  assert.deepEqual(read("2026. 12. 17."), [["paragraph", "", "2026. 12. 17."]]);
  assert.deepEqual(read("3. 2.(월)까지 낸다"), [["paragraph", "", "3. 2.(월)까지 낸다"]]);
  assert.deepEqual(read("1. 2026. 3. 2. 계획\n2. 다음"), [["list", "1.", "2026. 3. 2. 계획"], ["list", "2.", "다음"]]);
  for (const text of ["3. 2. 회의", "3. 2. 14:00 회의", "26. 3. 5. 일정"]) assert.deepEqual(read(text), [["paragraph", "", text]]);
  assert.deepEqual(read("1. 가\n2. 3. 2.(월) 회의"), [["list", "1.", "가"], ["list", "2.", "3. 2.(월) 회의"]]);
  assert.deepEqual(read("- 2026. 3. 2. 계획").map((item) => item[2]), ["2026. 3. 2. 계획"]);
  assert.equal(markdownToBlocks("```\n2026. 3. 2.\n```")[0].text, "2026. 3. 2.");
});
