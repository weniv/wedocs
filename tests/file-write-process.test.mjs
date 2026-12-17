import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fork } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { revisionOf, writeFileSafely } = require("../desktop/common/fileStorage.cjs");
const { acquireFileWriteLock } = require("../desktop/common/fileWriteLock.cjs");
const worker = fileURLToPath(new URL("./helpers/file-write-worker.cjs", import.meta.url));
const messageFrom = (child, accepts) => new Promise((resolve, reject) => {
  const finish = (error, value) => {
    clearTimeout(timer); child.off("message", message); child.off("error", failed); child.off("exit", exited);
    error ? reject(error) : resolve(value);
  };
  const message = (value) => { if (accepts(value)) finish(null, value); };
  const failed = (error) => finish(error);
  const exited = (code) => finish(new Error(`파일 저장 worker 종료: ${code}`));
  const timer = setTimeout(() => finish(new Error("파일 저장 worker 시간 초과")), 30000);
  child.on("message", message); child.on("error", failed); child.on("exit", exited);
});

test("파일 저장: 서로 다른 프로세스가 같은 revision을 저장하면 하나만 성공한다", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-file-process-")), file = path.join(root, "AI 수정.hwpx");
  const original = Buffer.from("함께 읽은 원본");
  fs.writeFileSync(file, original);
  const children = Array.from({ length: 2 }, () => fork(worker, [], { stdio: ["ignore", "ignore", "inherit", "ipc"], windowsHide: true }));
  t.after(async () => {
    await Promise.allSettled(children.map(async (child) => { if (child.exitCode === null && child.signalCode === null) { child.kill(); await once(child, "exit"); } }));
    fs.rmSync(root, { recursive: true, force: true });
  });
  await Promise.all(children.map((child) => messageFrom(child, (value) => value.ready)));
  const pending = children.map((child) => messageFrom(child, (value) => value.done));
  children.forEach((child, index) => child.send({ file, text: `연결 ${index}의 수정`, revision: revisionOf(original), delayRename: 200 }));
  const results = await Promise.all(pending);
  assert.equal(results.filter((value) => value.success).length, 1, "서로의 최신 변경을 덮어쓰지 않는다");
  assert.equal(results.filter((value) => value.code === "FILE_CHANGED").length, 1);
  assert.match(fs.readFileSync(file, "utf8"), /^연결 [01]의 수정$/);
  assert.deepEqual(fs.readdirSync(root), ["AI 수정.hwpx"], "잠금·임시 파일도 정리한다");
});

const setup = async (t, count = 1) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-lock-process-")), file = path.join(root, "문서.hwpx");
  fs.writeFileSync(file, "0");
  const children = Array.from({ length: count }, () => fork(worker, [], { stdio: ["ignore", "ignore", "inherit", "ipc"], windowsHide: true }));
  t.after(async () => {
    await Promise.allSettled(children.map(async (child) => { if (child.exitCode === null && child.signalCode === null) { child.kill(); await once(child, "exit"); } }));
    fs.rmSync(root, { recursive: true, force: true });
  });
  await Promise.all(children.map((child) => messageFrom(child, (value) => value.ready)));
  return { root, file, children };
};

test("파일 저장 잠금: 주인 프로세스가 강제 종료되면 다음 저장이 정리하고 진행한다", async (t) => {
  const { root, file, children: [child] } = await setup(t);
  const acquired = messageFrom(child, (value) => value.acquired);
  child.send({ file, mode: "hold" });
  await acquired;
  assert.ok(fs.readdirSync(root).some((name) => name.endsWith(".wenote-writes")));
  const exited = once(child, "exit"); child.kill(); await exited;
  await writeFileSafely(file, Buffer.from("다음 저장"), { expectedRevision: revisionOf(Buffer.from("0")) });
  assert.equal(fs.readFileSync(file, "utf8"), "다음 저장");
  assert.deepEqual(fs.readdirSync(root), ["문서.hwpx"]);
});

test("파일 저장 잠금: 기다리는 요청을 취소해도 생존 중인 주인의 기록을 지우지 않는다", async (t) => {
  const { root, file, children: [child] } = await setup(t);
  const acquired = messageFrom(child, (value) => value.acquired);
  child.send({ file, mode: "hold" });
  await acquired;
  const controller = new AbortController();
  const pending = acquireFileWriteLock(file, { signal: controller.signal });
  const timer = setTimeout(() => controller.abort(), 60);
  try { await assert.rejects(pending, { name: "AbortError" }); }
  finally { clearTimeout(timer); }
  const dir = path.join(root, fs.readdirSync(root).find((name) => name.endsWith(".wenote-writes")));
  assert.equal(fs.readdirSync(dir).filter((name) => name.endsWith(".json")).length, 1);
  assert.equal(fs.readFileSync(file, "utf8"), "0");
});

test("파일 저장 잠금: 여섯 프로세스의 연속 수정 120회를 잃지 않는다", async (t) => {
  const { root, file, children } = await setup(t, 6);
  const pending = children.map((child) => messageFrom(child, (value) => value.done));
  children.forEach((child) => child.send({ file, mode: "increment", count: 20 }));
  const results = await Promise.all(pending);
  for (const result of results) assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(fs.readFileSync(file, "utf8"), "120");
  assert.deepEqual(fs.readdirSync(root), ["문서.hwpx"]);
});

test("파일 저장 잠금: 기록 삭제가 한 번 막혀도 끝난 주인의 잠금으로 다음 요청을 막지 않는다", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-lock-release-")), file = path.join(root, "문서.hwpx");
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const release = await acquireFileWriteLock(file), remove = fs.promises.rm;
  let blocked = false;
  fs.promises.rm = async (target, ...args) => {
    if (!blocked && String(target).endsWith(".json")) { blocked = true; throw Object.assign(new Error("열린 기록"), { code: "EPERM" }); }
    return remove(target, ...args);
  };
  try {
    await release();
    const next = await acquireFileWriteLock(file, { timeoutMs: 200 });
    await next();
    assert.deepEqual(fs.readdirSync(root), []);
  } finally { fs.promises.rm = remove; }
});
