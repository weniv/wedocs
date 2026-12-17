import assert from "node:assert/strict";
import { FORMATS } from "../../desktop/formats.js";
import * as hwpx from "../../desktop/hwpx/ops.js";
import * as docx from "../../desktop/docx/ops.js";
import { findAll } from "../../desktop/common/xml.js";

export const bodyReadingFormats = { hwpx, docx };
export const hasLoneSurrogate = text => {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index), next = text.charCodeAt(index + 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index++;
    } else if (code >= 0xdc00 && code <= 0xdfff) return true;
  }
  return false;
};

/** A single real paragraph, in-paragraph line breaks, several formatting runs,
 * and a valid emoji deliberately straddling the original 18k truncation point. */
export const makeBodyReadingFixture = format => {
  const api = bodyReadingFormats[format], factory = FORMATS[format], doc = factory.createBlank();
  factory.fillBlank(doc, "PREFIX_PROBE");
  const lead = "단일 본문 머리 한글 e\u0301 굵은Run\n기울임Run 이후 ";
  const tail = `LAST_TAIL_${format.toUpperCase()}_끝까지읽기_😀_e\u0301`;
  const repeated = Array.from({ length: 1600 }, (_, index) => `RUN_${String(index).padStart(4, "0")} 뒤쪽 본문 한글😀👩‍💻 결합e\u0301\n`).join("");
  let prefixLength = api.readDocument(doc, { maxChars: Infinity }).indexOf("PREFIX_PROBE"), body, full;
  assert.ok(prefixLength >= 4);
  for (let attempt = 0; attempt < 3; attempt++) {
    body = `${lead}${"가".repeat(17999 - prefixLength - lead.length)}😀경계 이후\n${repeated}${tail}`;
    factory.runCommand(doc, "set_paragraph_text", { block: 1, text: body });
    factory.runCommand(doc, "format_text", { block: 1, find: "굵은Run", bold: true });
    factory.runCommand(doc, "format_text", { block: 1, find: "기울임Run", italic: true, color: "#1256A0" });
    full = api.readDocument(doc, { from: 1, to: 1, maxChars: Infinity });
    const actual = full.indexOf("단일 본문 머리");
    if (actual === prefixLength) break;
    prefixLength = actual;
  }
  const bytes = doc.toBytes(), loaded = factory.load(bytes), blocks = api.listBlocks(loaded);
  assert.equal(blocks.length, 1); assert.equal(blocks[0].kind, "paragraph");
  assert.equal(api.listTables(loaded).length, 0); assert.equal(api.listFields(loaded).length, 0);
  assert.equal(loaded.text(), body); assert.equal(api.readDocument(loaded, { maxChars: Infinity }), full);
  assert.ok(body.length > 50000); assert.ok(full.indexOf(tail) > 50000);
  assert.equal(full.charCodeAt(17999), 0xd83d); assert.equal(full.charCodeAt(18000), 0xde00);
  assert.equal(hasLoneSurrogate(full), false);
  const runs = findAll(blocks[0].p, format === "hwpx" ? "hp:run" : "w:r").length;
  assert.ok(runs >= 5);
  return { doc: loaded, api, bytes, body, full, tail, runs };
};

/** Metadata is outside the body budget, as with table reading. */
export const parseBodyReadingPage = response => {
  const index = response.lastIndexOf("\n※ 본문 읽기: from=");
  assert.ok(index >= 0, "본문 cursor metadata가 있어야 한다");
  const text = response.slice(0, index), meta = response.slice(index);
  const cursor = meta.match(/^\n※ 본문 읽기: from=(\d+), to=(null|\d+), offset=(\d+), next_offset=(null|\d+), 전체 길이=(\d+)\./);
  assert.ok(cursor, "표와 같은 offset/next_offset/전체 길이 계약");
  assert.equal(hasLoneSurrogate(text), false);
  assert.ok(response.length < 24000);
  return { text, from: Number(cursor[1]), to: cursor[2] === "null" ? null : Number(cursor[2]), offset: Number(cursor[3]), nextOffset: cursor[4] === "null" ? null : Number(cursor[4]), totalChars: Number(cursor[5]), meta };
};
