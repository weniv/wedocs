// 옛 HWP 읽기 (desktop/hwp): rhwp로 HWPX를 만들어 HWPX 엔진으로 연다. 읽기만 하고 저장은 HWPX로
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { HwpError, hwpToHwpx, looksLikeHwp } from "../desktop/hwp/node.js";
import { FORMATS, formatOfName, importOfName, isFormatError, stripDocExtension } from "../desktop/formats.js";
import { sampleDocument } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const files = require("../desktop/main/files.cjs");
const FIXTURE = new URL("./fixtures/hwp-form.hwp", import.meta.url);

test("HWP: HWPX로 바꿔 HWPX 엔진으로 연다 (글·표, 한글이 계산한 줄 배치까지)", async () => {
  const bytes = new Uint8Array(fs.readFileSync(FIXTURE));
  assert.ok(looksLikeHwp(bytes));
  const converted = await hwpToHwpx(bytes);
  assert.equal(converted.losses, 0);
  const doc = FORMATS.hwpx.load(converted.bytes);
  const text = doc.text();
  assert.match(text, /해커톤 지원신청서/);
  assert.match(text, /아이디어명/);
  assert.match(doc.files.get("Contents/section0.xml") ? new TextDecoder().decode(doc.files.get("Contents/section0.xml")) : "", /hp:linesegarray/);
  assert.ok(FORMATS.hwpx.runCommand(doc, "read_document", {}).text.includes("표 1"), "표가 표로 읽힌다");
  // 고쳐서 HWPX로 다시 묶을 수 있다
  FORMATS.hwpx.runCommand(doc, "replace_text", { find: "아이디어명", replace: "아이디어 이름" });
  assert.match(FORMATS.hwpx.load(doc.toBytes()).text(), /아이디어 이름/);
});

test("HWP: HWP가 아니거나 망가진 파일은 알아듣게 거절한다", async () => {
  assert.equal(looksLikeHwp(sampleDocument().toBytes()), false);
  await assert.rejects(hwpToHwpx(new Uint8Array(64)), (error) => error instanceof HwpError && error.code === "NOT_HWP" && isFormatError(error));
  const cut = new Uint8Array(fs.readFileSync(FIXTURE)).slice(0, 4096);
  await assert.rejects(hwpToHwpx(cut), (error) => error instanceof HwpError && /HWP 문서를 읽지 못했어요/.test(error.message));
});

test("HWP: 형식 목록은 .hwp를 읽기 전용(HWPX로)으로만 안다", () => {
  assert.equal(formatOfName("a.hwp"), null, "저장 형식은 아니다");
  assert.equal(importOfName("a.HWP").to, "hwpx");
  assert.equal(importOfName("a.hwpx"), null);
  assert.equal(stripDocExtension("신청서.hwp"), "신청서");
  assert.equal(stripDocExtension("신청서.hwpx"), "신청서");
});

test("HWP: 앱 메인은 .hwp를 원본 경로 없이 HWPX로 넘긴다 (저장하면 새 이름을 묻게)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-hwp-"));
  try {
    const source = path.join(dir, "신청서.hwp");
    fs.copyFileSync(FIXTURE, source);
    assert.ok(files.isOpenablePath(source));
    const doc = await files.readOpenableFile(source);
    assert.equal(doc.filePath, undefined);
    assert.equal(doc.sourcePath, source);
    assert.equal(doc.format, "hwpx");
    assert.equal(doc.importedFrom, "hwp");
    assert.match(FORMATS.hwpx.load(doc.bytes).text(), /해커톤 지원신청서/);
    // 이름만 .hwpx이고 속은 HWP여도 바꿔 연다 (그 파일에 다시 쓰지 않는다)
    const disguised = path.join(dir, "이름만.hwpx");
    fs.copyFileSync(FIXTURE, disguised);
    const opened = await files.readOpenableFile(disguised);
    assert.equal(opened.sourcePath, disguised);
    assert.equal(opened.importedFrom, "hwp");
    // HWPX는 전처럼 그 파일로 연다
    const hwpx = path.join(dir, "계획서.hwpx");
    fs.writeFileSync(hwpx, sampleDocument().toBytes());
    assert.equal((await files.readOpenableFile(hwpx)).filePath, hwpx);
    await assert.rejects(files.readOpenableFile(path.join(dir, "옛.doc")), /옛 Word 파일/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("HWP: rhwp WASM에 묶인 Rust crate 고지가 설치된 @rhwp/core 버전과 맞고, GPL 계열만 고를 수 있는 crate가 없다", () => {
  const core = JSON.parse(fs.readFileSync(new URL("../node_modules/@rhwp/core/package.json", import.meta.url), "utf8"));
  const notice = fs.readFileSync(new URL("../desktop/licenses/rhwp-crates.txt", import.meta.url), "utf8");
  assert.ok(notice.startsWith(`rhwp ${core.version} `), "@rhwp/core를 올리면 scripts/rhwp-crate-licenses.mjs를 다시 돌린다");
  const licenses = [...notice.matchAll(/^ {2}License: (.+)$/gm)].map((match) => match[1]);
  assert.ok(licenses.length > 50, "crate 목록이 들어 있다");
  assert.equal(Number(notice.match(/^Crates: (\d+)$/m)?.[1]), licenses.length);
  const copyleft = /\b(A?GPL|LGPL|SSPL|MPL|EUPL)\b/i;
  const onlyCopyleft = licenses.filter((expression) =>
    expression
      .replace(/\//g, " OR ")
      .split(/\s+AND\s+/i)
      .some((group) => group.replace(/[()]/g, "").split(/\s+OR\s+/i).every((item) => copyleft.test(item)))
  );
  assert.deepEqual(onlyCopyleft, []);
  // 참조한 원문 [T#]이 모두 실려 있다
  for (const [, id] of notice.matchAll(/→ \[(T\d+|Apache-2\.0)\]/g)) assert.ok(notice.includes(`\n[${id}]\n`), id);
});
