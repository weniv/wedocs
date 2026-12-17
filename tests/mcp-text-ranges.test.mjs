import test from "node:test";
import assert from "node:assert/strict";
import { FORMATS } from "../desktop/formats.js";
import { listBlocks as hwpxBlocks } from "../desktop/hwpx/ops.js";
import { listBlocks as docxBlocks } from "../desktop/docx/ops.js";
import { paragraphItems as hwpxItems } from "../desktop/hwpx/text.js";
import { paragraphItems as docxItems } from "../desktop/docx/text.js";

const make = (format, markdown) => {
  const doc = FORMATS[format].createBlank();
  FORMATS[format].fillBlank(doc, markdown);
  return FORMATS[format].load(doc.toBytes());
};
for (const format of ["hwpx", "docx"]) {
  const run = (doc, command, args) => FORMATS[format].runCommand(doc, command, args);
  test(`${format}: 대소문자 검색은 İ·이모지·결합문자 뒤에서도 원문의 일치 범위를 돌려준다`, () => {
    const doc = make(format, "İABC\n\n😀AbC\n\ne\u0301abc");
    const found = run(doc, "find_text", { query: "ABC" }).text;
    assert.match(found, /İ【ABC】/);
    assert.match(found, /😀【AbC】/);
    assert.match(found, /e\u0301【abc】/);
    run(doc, "replace_text", { find: "ABC", replace: "새 값😀", all: true });
    assert.equal(FORMATS[format].load(doc.toBytes()).text(), "İ새 값😀\n😀새 값😀\ne\u0301새 값😀");
  });

  test(`${format}: 여러 문단 서식은 원문 범위만 바꾸고 뒤 문단에서 예외를 내지 않는다`, () => {
    const doc = make(format, "ABC\n\nİABC\n\n😀AbC\n\ne\u0301abc");
    const before = doc.text();
    const result = run(doc, "format_text", { find: "ABC", bold: true, all: true });
    assert.match(result.text, /4곳/);
    assert.equal(doc.text(), before);
    const blocks = (format === "hwpx" ? hwpxBlocks : docxBlocks)(doc).filter((block) => block.kind === "paragraph");
    const flags = blocks.map((block) => (format === "hwpx" ? hwpxItems(block.p) : docxItems(block.p, { header: doc.header })).filter((item) => item.type === "text").map((item) => [item.text, !!doc.header.charPr(item.charPr)?.bold]));
    assert.deepEqual(flags, [[["ABC", true]], [["İ", false], ["ABC", true]], [["😀", false], ["AbC", true]], [["e\u0301", false], ["abc", true]]]);
  });

  test(`${format}: 정규식 문자는 글자 그대로 찾고 반복 대체는 겹치지 않는다`, () => {
    const doc = make(format, "원래\n\naaaaa");
    run(doc, "replace_text", { find: "원래", replace: "İ.+[x](a)?\\ 끝" });
    assert.match(run(doc, "find_text", { query: ".+[x](a)?\\" }).text, /【\.\+\[x\]\(a\)\?\\】/);
    run(doc, "replace_text", { find: ".+[x](a)?\\", replace: "수정", all: true });
    assert.match(run(doc, "replace_text", { find: "aa", replace: "X", all: true }).text, /2곳/);
    assert.equal(doc.text(), "İ수정 끝\nXXa");
  });

  test(`${format}: 그리스 시그마·보충 평면 문자·match_case의 범위를 보존한다`, () => {
    const doc = make(format, "ΟΣ οσ ος\n\n𐐀𐐨\n\nİABC abc");
    assert.match(run(doc, "replace_text", { find: "οσ", replace: "Σ", all: true }).text, /3곳/);
    assert.match(run(doc, "replace_text", { find: "𐐨", replace: "D", all: true }).text, /2곳/);
    assert.match(run(doc, "replace_text", { find: "ABC", replace: "정확", match_case: true, all: true }).text, /1곳/);
    assert.equal(FORMATS[format].load(doc.toBytes()).text(), "Σ Σ Σ\nDD\nİ정확 abc");
  });
}
