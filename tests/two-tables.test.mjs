// 표 둘이 든 한 문단: 표마다 블록이 따로지만 같은 문단을 나눠 쓴다. 찾기·바꾸기가 같은 자리를 두 번 잡지 않는다
import test from "node:test";
import assert from "node:assert/strict";
import { elements, findAll } from "../desktop/common/xml.js";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { runCommand } from "../desktop/hwpx/commands.js";
import { sampleDocument } from "./helpers.mjs";

/** 둘째 표를 첫 표와 같은 문단에 넣는다 (한글의 나란히 놓인 표) */
const twoTablesInOneParagraph = () => {
  const doc = sampleDocument("머리\n\n| 가 | 나 |\n| --- | --- |\n| 유일글 끝맺음 | 다 |\n\n| 라 | 마 |\n| --- | --- |\n| 바 | 사 |\n\n꼬리");
  const root = doc.sections[0].xml.root;
  const [first, second] = root.children.filter((item) => item.name === "hp:p" && findAll(item, "hp:tbl").length);
  first.children.splice(elements(first, "hp:run").length, 0, ...elements(second, "hp:run").filter((run) => findAll(run, "hp:tbl").length));
  root.children.splice(root.children.indexOf(second), 1);
  return HwpxDocument.load(doc.toBytes());
};

test("표 둘이 든 문단: 블록 둘로 읽히고, 찾기·바꾸기는 한 번만 잡는다", () => {
  const doc = twoTablesInOneParagraph();
  const read = runCommand(doc, "read_document", {}).text;
  assert.match(read, /\[2\] 표 1[\s\S]*\[3\] 표 2/);
  assert.equal(runCommand(doc, "find_text", { query: "유일글" }).text.split("\n").length, 1, "한 곳");
  assert.match(runCommand(doc, "replace_text", { find: "유일글 끝맺음", replace: "X" }).text, /^1곳을 바꿨어요/, "all 없이도 한 곳");
  assert.match(runCommand(doc, "read_document", { table: 1 }).text, /\(2,1\)\n {2}X\n/);
  const again = twoTablesInOneParagraph();
  runCommand(again, "replace_text", { find: "유일글 끝맺음", replace: "X", all: true });
  assert.match(runCommand(again, "read_document", { table: 1 }).text, /\(2,1\)\n {2}X\n/, "같은 자리를 두 번 바꿔 글이 망가지지 않는다");
  assert.equal(runCommand(again, "find_text", { query: "맺음" }).text, "'맺음'을(를) 찾지 못했어요.");
});
