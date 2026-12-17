// zip 묶기 (common/zip.js): 고치지 않은 항목은 압축된 바이트 그대로 옮기고, 고친 항목만 새로 압축한다
import test from "node:test";
import assert from "node:assert/strict";
import { Zip, ZipDeflate, unzipSync, zipSync, strToU8 } from "fflate";
import { crc32, readZipEntries, writeZip, zipDocument } from "../desktop/common/zip.js";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { DocxDocument } from "../desktop/docx/package.js";
import { runCommand as runHwpx } from "../desktop/hwpx/commands.js";
import { runCommand as runDocx } from "../desktop/docx/commands.js";
import { createBlankDocument as blankDocx } from "../desktop/docx/blank.js";
import { fillBlankDocument as fillDocx } from "../desktop/docx/ops.js";
import { sampleDocument, TINY_PNG } from "./helpers.mjs";

const same = (a, b) => Buffer.from(a).equals(Buffer.from(b));
const big = (size) => Uint8Array.from({ length: size }, (_, i) => (i * 7919) % 251);

test("zip: crc32와 직접 묶은 zip을 fflate가 그대로 푼다 (한글 이름, 저장·압축)", () => {
  assert.equal(crc32(strToU8("123456789")), 0xcbf43926);
  const files = { mimetype: strToU8("application/hwp+zip"), "Contents/본문.xml": strToU8("<a>가나다</a>".repeat(50)), "BinData/a.png": TINY_PNG };
  const bytes = writeZip([
    ["mimetype", files.mimetype, { level: 0 }],
    ["Contents/본문.xml", files["Contents/본문.xml"], { level: 6 }],
    ["BinData/a.png", files["BinData/a.png"], { level: 0 }],
  ]);
  const back = unzipSync(bytes);
  assert.deepEqual(Object.keys(back), Object.keys(files));
  for (const [name, data] of Object.entries(files)) assert.ok(same(back[name], data), name);
  const entries = readZipEntries(bytes);
  assert.equal(entries.get("mimetype").method, 0);
  assert.equal(entries.get("Contents/본문.xml").method, 8);
  assert.equal(new TextDecoder().decode(bytes.subarray(30, 38)), "mimetype", "mimetype이 맨 앞 (압축 안 함)");
  assert.equal(readZipEntries(strToU8("zip 아님")), null);
});

test("zip: 읽은 그대로인 항목은 압축된 바이트를 옮긴다 (데이터 서술자를 쓴 zip도)", async () => {
  // 한글·Word처럼 크기를 뒤에 적는(데이터 서술자) zip
  const chunks = [];
  const streamed = new Zip((error, chunk) => {
    if (error) throw error;
    chunks.push(chunk);
  });
  const parts = { "a.xml": strToU8("<x>1</x>".repeat(100)), "b.bin": big(5000) };
  for (const [name, data] of Object.entries(parts)) {
    const file = new ZipDeflate(name, { level: 9 });
    streamed.add(file);
    file.push(data, true);
  }
  streamed.end();
  const original = Uint8Array.from(Buffer.concat(chunks));
  const raw = readZipEntries(original);
  assert.ok(raw.get("a.xml").flags & 0x8, "데이터 서술자 표시");
  const loaded = unzipSync(original);
  const changed = strToU8("<x>2</x>");
  const saved = zipDocument({ "a.xml": [changed, { level: 6 }], "b.bin": [loaded["b.bin"], { level: 6 }] }, { loaded: new Map(Object.entries(loaded)), raw });
  const again = readZipEntries(saved);
  assert.ok(same(again.get("b.bin").data, raw.get("b.bin").data), "고치지 않은 항목은 원래 압축 바이트 그대로");
  assert.equal(again.get("b.bin").flags & 0x8, 0, "크기를 앞에 적는다");
  assert.ok(!same(again.get("a.xml").data, raw.get("a.xml").data));
  const back = unzipSync(saved);
  assert.ok(same(back["a.xml"], changed));
  assert.ok(same(back["b.bin"], parts["b.bin"]));
});

test("zip: HWPX·DOCX 저장은 고친 항목만 다시 압축하고 나머지는 원래 바이트 그대로 둔다", () => {
  const hwpx = sampleDocument("# 제목\n\n본문 글");
  // 큰 그림이 든 문서처럼 (한글은 BMP를 압축해 넣는다)
  const files = Object.fromEntries([...hwpx.files].map(([name, data]) => [name, [data, { level: name === "mimetype" ? 0 : 6 }]]));
  files["BinData/image9.bmp"] = [big(200_000), { level: 6 }];
  const original = zipSync(files);
  const doc = HwpxDocument.load(original);
  runHwpx(doc, "replace_text", { find: "본문 글", replace: "고친 글" });
  const saved = doc.toBytes();
  const before = readZipEntries(original);
  const after = readZipEntries(saved);
  assert.deepEqual([...after.keys()], [...before.keys()], "항목 차례 그대로");
  assert.ok(same(after.get("BinData/image9.bmp").data, before.get("BinData/image9.bmp").data));
  assert.ok(same(after.get("Contents/header.xml").data, before.get("Contents/header.xml").data));
  assert.ok(!same(after.get("Contents/section0.xml").data, before.get("Contents/section0.xml").data));
  assert.equal(after.get("mimetype").method, 0);
  assert.match(HwpxDocument.load(saved).text(), /고친 글/);

  const blank = blankDocx({ title: "시험" });
  fillDocx(blank, "# 제목\n\n본문 글");
  const docxOriginal = blank.toBytes();
  const docx = DocxDocument.load(docxOriginal);
  runDocx(docx, "replace_text", { find: "본문 글", replace: "고친 글" });
  const docxSaved = readZipEntries(docx.toBytes());
  const docxBefore = readZipEntries(docxOriginal);
  assert.equal([...docxSaved.keys()][0], "[Content_Types].xml");
  assert.ok(same(docxSaved.get("word/styles.xml").data, docxBefore.get("word/styles.xml").data));
  assert.ok(!same(docxSaved.get("word/document.xml").data, docxBefore.get("word/document.xml").data));
});

test("zip: mimetype이 압축돼 있던 HWPX는 압축하지 않고 다시 넣는다 (한글이 형식을 알게)", () => {
  const hwpx = sampleDocument("본문");
  const original = zipSync(Object.fromEntries([...hwpx.files].map(([name, data]) => [name, [data, { level: 6 }]])));
  assert.equal(readZipEntries(original).get("mimetype").method, 8);
  const saved = HwpxDocument.load(original).toBytes();
  assert.equal(readZipEntries(saved).get("mimetype").method, 0);
});
