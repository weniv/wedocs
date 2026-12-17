// 글을 찾지 못했거나 여러 곳일 때 AI에게 주는 도움말 (common/findHints.js, replace_text·format_text, HWPX·DOCX)
import test from "node:test";
import assert from "node:assert/strict";
import { manyMessage, notFoundMessage } from "../desktop/common/findHints.js";
import { runCommand as runHwpx } from "../desktop/hwpx/commands.js";
import { runCommand as runDocx } from "../desktop/docx/commands.js";
import { createBlankDocument as blankDocx } from "../desktop/docx/blank.js";
import { fillBlankDocument as fillDocx } from "../desktop/docx/ops.js";
import { DocxDocument } from "../desktop/docx/package.js";
import { sampleDocument } from "./helpers.mjs";

const FORM = "# 신청서\n\n| 구 분 | 내 용 |\n| --- | --- |\n| 회차 | ■ 1차  □ 3차  □ 4차 |\n| 분야 | □ 교육  ■ 산업 |\n\n끝";

test("도움말: 띄어쓰기만 다르면 실제 글과 자리를 알려 준다", () => {
  const paragraphs = [{ block: 4, where: "칸(1,1)", text: "구 분" }, { block: 6, where: "", text: "사업 기간: 10월" }];
  assert.match(notFoundMessage("구분", paragraphs), /띄어쓰기만 다른 글이 있어요: '구 분' \(블록 4 칸\(1,1\)\)\. find에 이 글을 그대로/);
  assert.match(notFoundMessage("사업기간 :10월", paragraphs), /'사업 기간: 10월' \(블록 6\)/);
  assert.match(notFoundMessage("없는 글", paragraphs), /read_document로 글을 확인해/);
  const joined = notFoundMessage("구 분 / 내 용", paragraphs);
  assert.match(joined, /' \/ '는 칸 안 문단 사이/);
  assert.match(joined, /앞 문단은 있어요: '구 분'/);
  assert.match(notFoundMessage("x", [], { block: 3 }), /블록 3에서 찾지 못했어요/);
});

test("도움말: 여러 곳이면 자리마다 앞뒤 글을 보여 주고 좁히는 법을 알린다", () => {
  const text = "■ 1차  □ 3차  □ 4차";
  const targets = [text.indexOf("□"), text.lastIndexOf("□")].map((at) => ({ block: 4, where: "칸(2,2)", text, at }));
  const message = manyMessage("□", targets);
  assert.match(message, /^'□'이\(가\) 2곳에 있어요:\n1\) 블록 4 칸\(2,2\): …■ 1차  【□】 3차/);
  assert.match(message, /앞뒤 글을 더 붙여 그곳에만 맞게 find를 주세요\. 모두 바꾸려면 all: true\.$/);
  assert.ok(!message.includes("block으로 좁히기"), "한 블록 안이면 block으로 좁히라고 하지 않는다");
});

test("도움말: replace_text·format_text가 실제 문서에서 쓴다 (HWPX·DOCX), 여러 곳이면 고치기 전에 멈춘다", () => {
  const blank = blankDocx({ title: "시험" });
  fillDocx(blank, FORM);
  for (const [name, doc, run] of [
    ["HWPX", sampleDocument(FORM), runHwpx],
    ["DOCX", DocxDocument.load(blank.toBytes()), runDocx],
  ]) {
    assert.throws(() => run(doc, "replace_text", { find: "구분", replace: "항목" }), /띄어쓰기만 다른 글이 있어요: '구 분'/, name);
    assert.throws(() => run(doc, "replace_text", { find: "□", replace: "■" }), /'□'이\(가\) 3곳에 있어요:\n1\) 블록 \d+ 칸\(2,2\)/, name);
    assert.throws(() => run(doc, "replace_text", { find: "□", replace: "■", block: 99 }), /블록 99이\(가\) 없어요/, name);
    const before = run(doc, "read_document", {}).text;
    assert.throws(() => run(doc, "format_text", { find: "□", bold: true }), /3곳에 있어요/, name);
    assert.equal(run(doc, "read_document", {}).text, before, `${name}: 여러 곳이면 하나도 고치지 않는다`);
    assert.throws(() => run(doc, "format_text", { find: "구분", bold: true }), /'구 분'/, name);
    assert.match(run(doc, "replace_text", { find: "□ 3차", replace: "■ 3차" }).text, /1곳을 바꿨어요 \(블록 \d+\)\.\n바뀐 글:\n- 블록 \d+ 칸\(2,2\): ■ 1차  ■ 3차  □ 4차$/, `${name}: 바뀐 글을 보여 준다`);
  }
});

test("문서 정보: HWPX는 본문에 쓰인 문단 스타일만 많은 차례로, 나머지는 수만", () => {
  const info = runHwpx(sampleDocument(FORM), "document_info", {}).text;
  assert.match(info, /쓰인 문단 스타일 \(문단 수\): 바탕글 \d+/);
  assert.match(info, /쓰이지 않은 스타일 \d+개/);
});
