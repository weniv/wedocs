import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { sampleDocument } from "./helpers.mjs";
const require = createRequire(import.meta.url);
const { readOpenableFile, writeFileSafely } = require("../desktop/main/files.cjs");
const { writeBackup, listBackups } = require("../desktop/main/backups.cjs");

const setup = t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wenote-file-canonical-")));
  const inside = path.join(root, "inside"), outside = path.join(root, "outside"), shortcut = path.join(root, "shortcut");
  for (const dir of [inside, outside]) fs.mkdirSync(dir);
  fs.symlinkSync(inside, shortcut, process.platform === "win32" ? "junction" : "dir");
  const original = Buffer.from(sampleDocument("Identical source bytes").toBytes());
  const file = path.join(shortcut, "source.hwpx"), actual = path.join(inside, "source.hwpx"), other = path.join(outside, "source.hwpx");
  fs.writeFileSync(actual, original); fs.writeFileSync(other, original);
  const switchDirectory = () => {
    assert.ok(fs.lstatSync(shortcut).isSymbolicLink());
    if (process.platform === "win32") fs.rmdirSync(shortcut); else fs.unlinkSync(shortcut);
    fs.symlinkSync(outside, shortcut, process.platform === "win32" ? "junction" : "dir");
  };
  t.after(() => { assert.ok(root.startsWith(fs.realpathSync(os.tmpdir()) + path.sep)); fs.rmSync(root, { recursive: true, force: true }); });
  return { root, inside, outside, file, actual, other, original, switchDirectory };
};
const options = revision => ({ expectedRevision: revision, expectedCanonicalPath: revision.canonicalPath });

test("열린 파일 저장: 바이트가 같은 다른 폴더로 정션이 바뀌어도 처음 읽은 실제 위치와 다르면 거절한다", async t => {
  const env = setup(t), snapshot = await readOpenableFile(env.file);
  env.switchDirectory();
  await assert.rejects(writeFileSafely(env.file, Buffer.from("Edited bytes"), options(snapshot.revision)), { code: "FILE_CHANGED" });
  assert.deepEqual(fs.readFileSync(env.actual), env.original); assert.deepEqual(fs.readFileSync(env.other), env.original);
  assert.deepEqual(fs.readdirSync(env.inside), ["source.hwpx"]); assert.deepEqual(fs.readdirSync(env.outside), ["source.hwpx"]);
});

test("열린 파일 저장: 임시 파일 생성 직전 바뀐 정션을 따라 쓰지 않고 양쪽 원본·임시파일을 보존/정리한다", async t => {
  const env = setup(t), snapshot = await readOpenableFile(env.file), originalWrite = fs.promises.writeFile;
  let switched = false;
  fs.promises.writeFile = async (file, ...args) => {
    if (!switched && String(file).endsWith(".tmp")) { switched = true; env.switchDirectory(); }
    return originalWrite(file, ...args);
  };
  try { await assert.rejects(writeFileSafely(env.file, Buffer.from("Edited bytes"), options(snapshot.revision)), { code: "FILE_CHANGED" }); }
  finally { fs.promises.writeFile = originalWrite; }
  assert.equal(switched, true); assert.deepEqual(fs.readFileSync(env.actual), env.original); assert.deepEqual(fs.readFileSync(env.other), env.original);
  assert.deepEqual(fs.readdirSync(env.inside), ["source.hwpx"]); assert.deepEqual(fs.readdirSync(env.outside), ["source.hwpx"]);
});

test("복구 후 저장: 처음 읽은 실제 경로를 보관 metadata에 유지하고 같은 바이트의 다른 위치도 덮어쓰지 않는다", async t => {
  const env = setup(t), snapshot = await readOpenableFile(env.file), dir = path.join(env.root, "backups");
  await writeBackup(dir, "canonical-1234", { bytes: snapshot.bytes, format: "hwpx", filePath: env.file, revision: snapshot.revision });
  const [backup] = listBackups(dir);
  env.switchDirectory();
  await assert.rejects(writeFileSafely(env.file, Buffer.from("Recovered edits"), options(backup.revision)), { code: "FILE_CHANGED" });
  assert.deepEqual(fs.readFileSync(env.actual), env.original); assert.deepEqual(fs.readFileSync(env.other), env.original);
});

test("열린 파일 저장: 바뀌지 않은 정션 경로의 정상 저장은 계속 허용한다", async t => {
  const env = setup(t), snapshot = await readOpenableFile(env.file), changed = Buffer.from("Intended edits");
  await writeFileSafely(env.file, changed, options(snapshot.revision));
  assert.deepEqual(fs.readFileSync(env.actual), changed); assert.deepEqual(fs.readFileSync(env.other), env.original);
});
