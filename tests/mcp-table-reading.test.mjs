import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { unzipSync } from "fflate";
import { collectTableReading, prepareTableReading } from "../desktop/common/tableReading.js";
import { createRhwpAdapter } from "../desktop/renderer/rhwp/adapter.js";
import { makeTableReadingFixture } from "./helpers/table-reading.mjs";

const sha = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
// Saving with touch=true intentionally updates metadata; ZIP headers also have
// timestamps. Observe each untouched entry instead of making the assertion save.
const documentHash = doc => sha(JSON.stringify(Object.entries(unzipSync(doc.toBytes({ touch: false }))).map(([name, bytes]) => [name, sha(bytes)]).sort(([a], [b]) => a.localeCompare(b))));
const hasBrokenPair = text => /[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/u.test(text);

for (const format of ["hwpx", "docx"]) {
  for (const kind of ["tall", "long-cell", "nested-tall"]) test(`${format}: ${kind} 표를 마지막 칸까지 손실 없이 이어 읽는다`, () => {
    const { doc, api, table, longText } = makeTableReadingFixture(format, kind);
    const before = documentHash(doc), full = api.ops.readTable(doc, { table });
    assert.ok(full.length > 18000);
    const pieces = []; let offset = 0, pages = 0;
    do {
      const args = { table, offset, max_chars: kind === "long-cell" ? 511 : 4096 };
      const page = api.ops.readTablePage(doc, args), response = api.run(doc, "read_document", args);
      assert.equal(response.edited, false);
      assert.ok(response.text.startsWith(page.text));
      assert.ok(response.text.length < 24000);
      assert.ok(page.text.length > 0 && page.text.length <= args.max_chars);
      assert.equal(hasBrokenPair(page.text), false);
      assert.ok(page.bufferedChars <= args.max_chars + 2);
      assert.equal(page.totalChars, full.length);
      assert.match(response.text, new RegExp(`next_offset=${page.nextOffset ?? "null"}`));
      assert.match(response.text, /문서를 고쳤으면 offset: 0/);
      pieces.push(page.text); pages += 1;
      if (page.nextOffset !== null) assert.ok(page.nextOffset > offset);
      offset = page.nextOffset;
    } while (offset !== null);
    assert.ok(pages > 1);
    assert.equal(pieces.join(""), full);
    if (kind === "long-cell") assert.ok(pieces.join("").includes(longText));
    else for (let row = 1; row <= 500; row++) assert.ok(pieces.join("").includes(`${kind === "tall" ? "ROW" : "INNER"}_${String(row).padStart(4, "0")}`));
    assert.equal(documentHash(doc), before, "읽기는 모든 ZIP entry 내용을 바꾸지 않는다");
  });

  test(`${format}: 뒤 행을 읽어도 안쪽 표 번호와 직접 조회 대상을 유지한다`, () => {
    const { doc, api } = makeTableReadingFixture(format, "nested");
    const before = documentHash(doc);
    const result = api.run(doc, "read_document", { table: 1, row_from: 490, row_to: 501, include_format: true });
    assert.equal(result.edited, false);
    assert.match(result.text, /OUTER_0500/);
    assert.match(result.text, /\[안쪽 표 1-2 /);
    assert.match(result.text, /SECOND_NESTED/);
    assert.doesNotMatch(result.text, /FIRST_NESTED|\[안쪽 표 1-1 /);
    assert.match(api.run(doc, "read_document", { table: "1-1" }).text, /FIRST_NESTED/);
    assert.match(api.run(doc, "read_document", { table: "1-2" }).text, /SECOND_NESTED/);
    assert.match(api.run(doc, "read_document", { table: 1, row_from: 501, row_to: 9999 }).text, /OUTER_0500/);
    assert.equal(documentHash(doc), before);
  });

  test(`${format}: 선택 행과 겹친 세로·가로 합친 칸은 원래 시작 좌표로 한 번 읽는다`, () => {
    const { doc, api } = makeTableReadingFixture(format, "merged");
    const before = documentHash(doc);
    const result = api.run(doc, "read_document", { table: 1, row_from: 3, row_to: 3, include_format: true });
    assert.match(result.text, /\(2,1\) \(합침 2×2\)/);
    assert.equal(result.text.match(/MERGED_ANCHOR/g)?.length, 1);
    assert.match(result.text, /SIDE_THREE/);
    assert.doesNotMatch(result.text, /SIDE_TWO|AFTER|\(3,1\)/);
    assert.equal(documentHash(doc), before);
  });

  test(`${format}: 잘못된 표 읽기 cursor·길이·행 범위를 무변경 거절한다`, () => {
    const { doc, api } = makeTableReadingFixture(format, "tall", { rows: 3 });
    const before = documentHash(doc);
    for (const args of [{ offset: null }, { offset: -1 }, { offset: 1.5 }, { offset: Number.MAX_SAFE_INTEGER + 1 }, { offset: 100000 }, { max_chars: null }, { max_chars: 1 }, { max_chars: 18001 }, { row_from: null }, { row_from: 0 }, { row_from: 5 }, { row_to: 0 }, { row_from: 3, row_to: 2 }, { row_to: Infinity }]) {
      assert.throws(() => api.run(doc, "read_document", { table: 1, ...args }), /offset|max_chars|row_from|row_to/);
    }
    assert.throws(() => api.run(doc, "read_document", { row_from: 1 }), /table과 함께/);
    assert.match(api.run(doc, "read_document", { offset: 0 }).text, /※ 본문 읽기:/);
    assert.equal(documentHash(doc), before);
  });
}

test("표 페이지: 전체 iterator를 순회해 길이를 세지만 보관하는 글은 예산+경계 두 글자 이하다", () => {
  let visited = 0;
  function* lines() { for (let i = 0; i < 100000; i++) { visited += 1; yield "x".repeat(96); } }
  const page = collectTableReading(lines(), prepareTableReading({ offset: 500001, max_chars: 256 }, 100000));
  assert.equal(visited, 100000, "전체 길이 계산 비용은 별도로 존재한다");
  assert.equal(page.totalChars, 100000 * 97 - 1);
  assert.equal(page.scannedLines, 100000);
  assert.equal(page.text.length, 256);
  assert.ok(page.bufferedChars <= 258, "전체 9.7M자를 모아 두지 않는다");
});

test("표 페이지: emoji pair 경계에서 cursor가 진행하며 중간 offset은 거절한다", () => {
  const lines = ["x".repeat(255) + "😀tail"];
  const first = collectTableReading(lines, { offset: 0, maxChars: 256 });
  assert.equal(first.text, "x".repeat(255)); assert.equal(first.nextOffset, 255);
  const last = collectTableReading(lines, { offset: first.nextOffset, maxChars: 256 });
  assert.equal(last.text, "😀tail"); assert.equal(last.nextOffset, null);
  assert.throws(() => collectTableReading(lines, { offset: 256, maxChars: 256 }), /글자 중간/);
});

for (const dirty of [false, true]) test(`RHWP 표 읽기: native dirty=${dirty}와 변경 번호·history를 보존한다`, async () => {
  const { bytes } = makeTableReadingFixture("hwpx", "long-cell"), calls = [];
  const studio = { element: {}, onStateChanged: () => () => {}, destroy() {}, async kodocs(operation) {
    calls.push(operation);
    if (operation === "state") return { documentEpoch: 7, changeSeq: 19, dirty, composing: false, canUndo: false, canRedo: false };
    if (operation === "export") return { bytes };
    throw new Error(`읽기 중 변경 호출: ${operation}`);
  } };
  const editor = await createRhwpAdapter(studio);
  try {
    const first = await editor.runAi("read_document", { table: 1, max_chars: 256 });
    assert.equal(first.edited, false); assert.match(first.text, /next_offset=\d+/);
    assert.equal(editor.dirty, dirty);
    await editor.runAi("read_document", { table: 1, offset: Number(first.text.match(/next_offset=(\d+)/)[1]), max_chars: 256 });
    assert.equal(editor.dirty, dirty);
    assert.ok(calls.every(operation => ["state", "export"].includes(operation)));
    assert.equal(calls.filter(operation => operation === "export").length, 1, "같은 native version의 snapshot을 재사용한다");
    assert.equal(sha(await editor.toBytes()), sha(bytes));
  } finally { editor.destroy(); }
});

test("MCP 표 읽기 schema는 블록·행·cursor를 구별하고 기존 필드 페이지 계약을 유지한다", () => {
  const { TOOLS } = createRequire(import.meta.url)("../desktop/mcp/server.cjs");
  const tool = TOOLS.find(item => item.name === "read_document"), fields = TOOLS.find(item => item.name === "list_fields");
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.equal(tool.inputSchema.properties.from.minimum, 1);
  assert.equal(tool.inputSchema.properties.row_from.minimum, 1);
  assert.equal(tool.inputSchema.properties.row_to.minimum, 1);
  assert.equal(tool.inputSchema.properties.offset.minimum, 0);
  assert.deepEqual([tool.inputSchema.properties.max_chars.minimum, tool.inputSchema.properties.max_chars.maximum], [256, 18000]);
  assert.equal(fields.inputSchema.properties.from.minimum, 1);
  assert.match(tool.description, /next_offset/);
});
