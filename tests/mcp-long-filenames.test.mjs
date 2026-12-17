import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createDocTools, workingCopyPath } from "../desktop/mcp/docTools.mjs";
import { sampleDocument } from "./helpers.mjs";

const temporary = () => fs.mkdtempSync(path.join(os.tmpdir(), "wenote-mcp-name-"));
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const assertLegal = (file) => {
  const basename = path.basename(file);
  assert.ok(basename.length <= 255, "작업 사본 이름은 NTFS의 UTF-16 component 한도를 지켜야 한다");
  assert.ok(Buffer.byteLength(basename, "utf8") <= 255, "작업 사본 이름은 UTF-8 파일 시스템의 component 한도를 지켜야 한다");
  assert.ok(basename.isWellFormed(), "축약 중 서로게이트 쌍을 나누지 않는다");
};

test("MCP 작업 사본: 긴 ASCII·한국어·이모지 원본 이름에도 저장 가능한 이름을 만든다", () => {
  const root = temporary();
  try {
    for (const basename of [`${"a".repeat(245)}.hwpx`, `${"문서".repeat(40)}.hwpx`, `${"😀".repeat(60)}.docx`, `${"h".repeat(245)}.hwp`]) {
      const file = path.join(root, basename), output = workingCopyPath(file);
      assert.equal(path.dirname(output), root);
      assertLegal(output);
      assert.match(output, / \(AI 수정\)\.(hwpx|docx)$/);
      assert.equal(workingCopyPath(output), output);
      fs.writeFileSync(output, "occupied");
      const next = workingCopyPath(file);
      assert.notEqual(next, output);
      assert.match(next, / \(AI 수정 2\)\.(hwpx|docx)$/);
      assertLegal(next);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("MCP 작업 사본: 긴 공통 접두사를 가진 서로 다른 원본은 구별한다", () => {
  const root = temporary();
  try {
    const prefix = "가".repeat(80);
    const first = workingCopyPath(path.join(root, `${prefix}A.hwpx`));
    const second = workingCopyPath(path.join(root, `${prefix}B.hwpx`));
    assertLegal(first); assertLegal(second);
    assert.notEqual(first, second);
    assert.notEqual(workingCopyPath(path.join(root, `${prefix}.hwp`)), workingCopyPath(path.join(root, `${prefix}.hwpx`)));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("MCP 오프라인 편집: 긴 원본 이름의 동시 사본 생성과 이어쓰기에서 원본을 보존한다", async () => {
  const root = temporary();
  try {
    const userDataDir = path.join(root, "user"), docs = path.join(root, "docs");
    fs.mkdirSync(userDataDir); fs.mkdirSync(docs);
    fs.writeFileSync(path.join(userDataDir, "settings.json"), JSON.stringify({ aiFolders: [docs] }));
    const file = path.join(docs, `${"a".repeat(245)}.hwpx`), original = sampleDocument("긴 이름 원본").toBytes();
    fs.writeFileSync(file, original);
    const connections = Array.from({ length: 4 }, () => createDocTools({ userDataDir, live: false }));
    const edits = await Promise.allSettled(connections.map((connection, index) => connection.tools.replace_text({ path: file, find: "원본", replace: `수정${index}` })));
    for (const edit of edits) assert.equal(edit.status, "fulfilled", edit.reason?.message);
    const results = edits.map(edit => edit.value);
    const outputs = fs.readdirSync(docs).filter(name => name !== path.basename(file));
    assert.equal(outputs.length, 4);
    outputs.forEach(name => assertLegal(path.join(docs, name)));
    assert.equal(new Set(outputs).size, 4);
    assert.equal(sha(fs.readFileSync(file)), sha(original));
    for (const [index, result] of results.entries()) {
      assert.match(result, /AI 수정/);
      await connections[index].tools.replace_text({ path: file, find: `수정${index}`, replace: `계속${index}` });
    }
    assert.equal(fs.readdirSync(docs).length, 5);
    assert.equal(sha(fs.readFileSync(file)), sha(original));
  } finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
});
