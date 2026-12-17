import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { unzipSync } from "fflate";
import { FORMATS } from "../desktop/formats.js";
import { READ_LIMIT, shapeReading } from "../desktop/common/commands.js";
import { createRhwpAdapter } from "../desktop/renderer/rhwp/adapter.js";
import { bodyReadingFormats, hasLoneSurrogate, makeBodyReadingFixture, parseBodyReadingPage } from "./helpers/body-reading.mjs";

const sha = value => createHash("sha256").update(value).digest("hex");
const documentHash = doc => sha(JSON.stringify(Object.entries(unzipSync(doc.toBytes({ touch: false }))).map(([name, bytes]) => [name, sha(bytes)]).sort(([a], [b]) => a.localeCompare(b))));
const readAll = (read, expected, { from = 1, to, max_chars = 4095, auto = false } = {}) => {
  const chunks = []; let offset = 0, pages = 0;
  do {
    const args = { from, ...(to === undefined ? {} : { to }), ...(auto && pages === 0 ? {} : { offset, max_chars }) };
    const response = read(args); assert.equal(response.edited, false);
    const page = parseBodyReadingPage(response.text);
    assert.equal(page.from, from); assert.equal(page.to, to ?? null);
    assert.equal(page.offset, offset); assert.equal(page.totalChars, expected.length);
    assert.ok(page.text.length > 0 && page.text.length <= (auto && pages === 0 ? READ_LIMIT : max_chars));
    assert.equal(page.text, expected.slice(offset, offset + page.text.length));
    assert.match(page.meta, /문서나 읽기 조건을 바꿨으면 offset: 0/);
    if (page.nextOffset !== null) assert.equal(page.nextOffset, offset + page.text.length);
    chunks.push(page.text); offset = page.nextOffset;
    assert.ok(++pages < 1000, "cursor가 전진해야 한다");
  } while (offset !== null);
  assert.equal(chunks.join(""), expected);
  return pages;
};

for (const format of ["hwpx", "docx"]) {
  test(`${format}: 66k 단일 본문을 자동 cursor와 작은 예산으로 마지막 emoji·결합문자까지 재조합한다`, () => {
    const { doc, full, tail } = makeBodyReadingFixture(format), before = documentHash(doc);
    const read = args => FORMATS[format].runCommand(doc, "read_document", args);
    const initial = parseBodyReadingPage(read({ from: 1, to: 1 }).text);
    assert.equal(initial.text.length, 17999); assert.equal(initial.nextOffset, 17999);
    assert.match(initial.meta, /"from":1,"to":1,"offset":17999,"max_chars":18000/);
    assert.equal(readAll(read, full, { from: 1, to: 1, auto: true }), 13);
    assert.ok(readAll(read, full, { max_chars: 256 }) > 250);
    assert.ok(full.includes(tail)); assert.equal(documentHash(doc), before);
  });

  test(`${format}: from/to 본문 범위의 cursor는 앞뒤 블록을 섞지 않는다`, () => {
    const doc = FORMATS[format].createBlank(); FORMATS[format].fillBlank(doc, "앞쪽 제외\n\n고를 긴 본문\n\n뒤쪽 제외");
    FORMATS[format].runCommand(doc, "set_paragraph_text", { block: 2, text: `${"선택😀e\u0301 줄\n".repeat(8000)}선택 끝` });
    const api = bodyReadingFormats[format], full = api.readDocument(doc, { from: 2, to: 2, maxChars: Infinity }), before = documentHash(doc);
    readAll(args => FORMATS[format].runCommand(doc, "read_document", args), full, { from: 2, to: 2, max_chars: 4096, auto: true });
    assert.ok(!full.includes("앞쪽 제외") && !full.includes("뒤쪽 제외"));
    const after = FORMATS[format].runCommand(doc, "read_document", { from: 3 }).text;
    assert.equal(after, "[3] 뒤쪽 제외"); assert.equal(documentHash(doc), before);
  });

  test(`${format}: 본문 cursor의 잘못된 범위·예산·surrogate 중간을 무변경 거절한다`, () => {
    const { doc, full } = makeBodyReadingFixture(format), before = documentHash(doc);
    const read = args => FORMATS[format].runCommand(doc, "read_document", args);
    for (const args of [{ offset: null }, { offset: -1 }, { offset: 1.5 }, { offset: Number.MAX_SAFE_INTEGER + 1 }, { offset: full.length + 1 }, { offset: 18000 }, { max_chars: null }, { max_chars: 1 }, { max_chars: 18001 }, { max_chars: 256.5 }, { from: 0, offset: 0 }, { from: 1.5, offset: 0 }, { from: null, offset: 0 }, { to: 0, offset: 0 }, { from: 2, to: 1, offset: 0 }, { to: Infinity, offset: 0 }]) {
      assert.throws(() => read(args), /offset|max_chars|from|to/, JSON.stringify(args));
    }
    for (const args of [{ row_from: 1 }, { row_to: 1 }, { row_from: null }]) assert.throws(() => read(args), /table과 함께/);
    const end = parseBodyReadingPage(read({ offset: full.length, max_chars: 256 }).text);
    assert.equal(end.text, ""); assert.equal(end.nextOffset, null); assert.equal(end.totalChars, full.length);
    assert.equal(documentHash(doc), before);
  });
}

test("본문 cursor: 빈 문단 묶기·표 안쪽 줄을 포함해 선택 범위 전체를 정확히 재조합한다", () => {
  const raw = ["[5] (10pt) (빈 문단)", "[6] (10pt) (빈 문단)", "[7] (10pt) (빈 문단)", "[8] (12pt) (빈 문단)", `[9] ${"본문😀e\u0301".repeat(10000)}`, "[10] 표 1 (1행 × 1열)", "    (1,1) 요약", "[11] 마지막"].join("\n");
  const expected = raw.replace("[5] (10pt) (빈 문단)\n[6] (10pt) (빈 문단)\n[7] (10pt) (빈 문단)", "[5~7] (10pt) (빈 문단 3개)");
  let offset = 0, chunks = [];
  do {
    const page = parseBodyReadingPage(shapeReading(raw, { from: 5, to: 11, total: 11, offset, maxChars: 511 }));
    assert.equal(page.offset, offset); assert.equal(page.totalChars, expected.length);
    chunks.push(page.text); offset = page.nextOffset;
  } while (offset !== null);
  assert.equal(chunks.join(""), expected);
});

test("본문 읽기: cursor 없는 짧은 응답·빈 문단·블록 경계 안내를 유지한다", () => {
  assert.equal(shapeReading("[1] 짧은 한글😀e\u0301"), "[1] 짧은 한글😀e\u0301");
  const grouped = "[1] (빈 문단)\n[2] (빈 문단)\n[3] (빈 문단)\n[4] 끝";
  assert.equal(shapeReading(grouped), "[1~3] (빈 문단 3개)\n[4] 끝");
  const first = `[1] ${"가".repeat(9000)}`, second = `[2] ${"나".repeat(9000)}`, third = "[3] 끝";
  assert.equal(shapeReading(`${first}\n${second}\n${third}`, { total: 3 }), `${first}\n… 길어서 블록 1~1까지만 보여요 (전체 3블록). 이어서 읽으려면 from: 2을 주세요.`);
  assert.equal(shapeReading("", { from: 9, total: 4 }), "블록 9이(가) 없어요 (전체 4블록).");
});

for (const dirty of [false, true]) test(`RHWP 본문 cursor 읽기: native dirty=${dirty}와 snapshot·history를 보존한다`, async () => {
  const { bytes, full } = makeBodyReadingFixture("hwpx"), calls = [];
  const studio = { element: {}, onStateChanged: () => () => {}, destroy() {}, async kodocs(operation) {
    calls.push(operation);
    if (operation === "state") return { documentEpoch: 7, changeSeq: 19, dirty, composing: false, canUndo: false, canRedo: false };
    if (operation === "export") return { bytes };
    throw new Error(`읽기 중 변경 호출: ${operation}`);
  } };
  const editor = await createRhwpAdapter(studio);
  try {
    let offset = 0, chunks = [];
    do {
      const result = await editor.runAi("read_document", { offset, max_chars: 4096 });
      assert.equal(result.edited, false); assert.equal(editor.dirty, dirty);
      const page = parseBodyReadingPage(result.text); chunks.push(page.text); offset = page.nextOffset;
    } while (offset !== null);
    assert.equal(chunks.join(""), full);
    assert.ok(calls.every(operation => ["state", "export"].includes(operation)));
    assert.equal(calls.filter(operation => operation === "export").length, 1);
    assert.equal(sha(await editor.toBytes()), sha(bytes)); assert.equal(hasLoneSurrogate(chunks.join("")), false);
  } finally { editor.destroy(); }
});

test("MCP 본문 cursor schema는 UTF-16·본문 범위와 표 행을 구별하고 경로 안내를 보존한다", () => {
  const { TOOLS, capOutput } = createRequire(import.meta.url)("../desktop/mcp/server.cjs");
  const tool = TOOLS.find(item => item.name === "read_document"), properties = tool.inputSchema.properties;
  assert.equal(tool.annotations.readOnlyHint, true); assert.equal(properties.offset.minimum, 0);
  assert.deepEqual([properties.max_chars.minimum, properties.max_chars.maximum], [256, 18000]);
  assert.match(properties.offset.description, /UTF-16/); assert.match(properties.offset.description, /from.*to/);
  assert.match(properties.max_chars.description, /본문.*표/); assert.match(tool.description, /긴 본문.*next_offset/);
  assert.match(properties.path.description, /첫 번째.*상대 경로/); assert.match(properties.path.description, /그 열린 탭을 직접 지정/);
  assert.match(capOutput("x".repeat(25000), "read_document"), /본문.*next_offset/);
});
