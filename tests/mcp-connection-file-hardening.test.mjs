import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parse } from "smol-toml";

const require = createRequire(import.meta.url);
const { createChatGPTConfig } = require("../desktop/main/aiConfig.cjs");
const { acquireFileWriteLock, acquireFileWriteLockSync } = require("../desktop/common/fileWriteLock.cjs");
const { canonicalPath, isInsideRealFolder } = require("../desktop/common/pathAccess.cjs");
const { readFileWithRevision, writeFileSafely } = require("../desktop/common/fileStorage.cjs");
const { createSettings } = require("../desktop/main/settings.cjs");
const { createFolderAccess } = require("../desktop/main/folderAccess.cjs");
const worker = fileURLToPath(new URL("./helpers/ai-config-worker.cjs", import.meta.url));
const temp = (t, prefix) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return root;
};
const until = async (predicate) => {
  const deadline = Date.now() + 60000; // 전체 시험을 함께 돌리면 worker 프로세스가 늦게 뜬다
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("연결 설정 동시 저장 확인 시간 초과");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

test("MCP 연결: 두 앱이 죽은 설정 잠금을 동시에 복구해도 성공한 연결을 잃지 않는다", { timeout: 90000 }, async (t) => {
  const root = temp(t, "kodocs-connection-race-"), file = path.join(root, "config.toml");
  const children = [];
  t.after(async () => {
    await Promise.all(children.map(async (child) => {
      if (child.exitCode === null && child.signalCode === null) { const stopped = once(child, "exit"); child.kill(); await stopped; }
    }));
  });
  const dead = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8", windowsHide: true });
  assert.equal(dead.status, 0);
  fs.writeFileSync(file, 'model = "keep"\n');
  fs.writeFileSync(`${file}.wenote-ai.lock`, dead.stdout);
  const ready = (name, phase) => fs.existsSync(path.join(root, `${name}.${phase}.ready`));
  const resultExists = (name) => fs.existsSync(path.join(root, `${name}.result.json`));
  const result = (name) => JSON.parse(fs.readFileSync(path.join(root, `${name}.result.json`), "utf8"));
  const go = (name, phase) => fs.writeFileSync(path.join(root, `${name}.${phase}.go`), "");
  const launch = (name) => children.push(spawn(process.execPath, [worker, file, root, name], { windowsHide: true, stdio: "ignore" }));
  launch("first");
  await until(() => ready("first", "stale"));
  launch("second");
  await until(() => ready("second", "stale") || resultExists("second"));
  go("first", "stale");
  await until(() => ready("first", "snapshot"));
  // 수정 전에는 두 번째 앱이 첫 앱의 새 PID 잠금을 지우고 같은 설정을 읽었다.
  const enteredSecond = ready("second", "stale");
  if (enteredSecond) {
    go("second", "stale");
    await until(() => ready("second", "snapshot"));
  }
  go("first", "snapshot");
  await until(() => resultExists("first"));
  if (enteredSecond) go("second", "snapshot");
  await until(() => resultExists("second"));
  assert.equal(result("first").success, true);
  assert.equal(result("second").success, false);
  assert.match(result("second").message, /다른 앱/);
  assert.ok(parse(fs.readFileSync(file, "utf8")).mcp_servers.first, "성공했다고 알린 서버가 보존된다");
  createChatGPTConfig({ serverName: "second" }).connectServer({ command: "second.exe", args: [] }, file);
  const saved = parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.model, "keep");
  assert.deepEqual(Object.keys(saved.mcp_servers).sort(), ["first", "second"]);
  assert.equal(fs.readdirSync(root).some((name) => name.endsWith(".wenote-writes") || name.endsWith(".wenote-ai.lock")), false);
});

test("MCP 설정 잠금: 동기 설정 저장과 비동기 문서 저장이 같은 잠금을 존중한다", async (t) => {
  const file = path.join(temp(t, "kodocs-connection-lock-"), "config.toml");
  let release = await acquireFileWriteLock(file);
  try { assert.throws(() => acquireFileWriteLockSync(file), { code: "FILE_BUSY" }); }
  finally { await release(); }
  release = acquireFileWriteLockSync(file);
  try { await assert.rejects(acquireFileWriteLock(file, { timeoutMs: 80 }), { code: "FILE_BUSY" }); }
  finally { release(); }
  // 해제 후 재획득은 디스크 I/O가 100ms 안에 끝난다고 가정하지 않는다.
  release = await acquireFileWriteLock(file);
  await release();
});

test("MCP 폴더 경계: 외부 정션·존재하지 않는 외부 파일·비슷한 이름의 형제 폴더를 거절한다", (t) => {
  const root = temp(t, "kodocs-connection-path-"), allowed = path.join(root, "허락"), outside = path.join(root, "허락 밖");
  fs.mkdirSync(allowed); fs.mkdirSync(outside);
  const link = path.join(allowed, "밖으로 가는 연결");
  fs.symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
  fs.writeFileSync(path.join(outside, "문서.hwpx"), "outside");
  assert.equal(isInsideRealFolder(allowed, path.join(link, "문서.hwpx")), false);
  assert.equal(isInsideRealFolder(allowed, path.join(link, "아직 없는 문서.hwpx")), false);
  assert.equal(isInsideRealFolder(allowed, path.join(outside, "문서.hwpx")), false);
  assert.equal(isInsideRealFolder(allowed, path.join(allowed, "새 폴더", "안전.hwpx")), true);
});

test("MCP 파일 저장: 링크 미지원 경로에서 쓰는 도중 취소하면 새 파일의 부분 내용을 남기지 않는다", async (t) => {
  const root = temp(t, "kodocs-connection-cancel-write-"), file = path.join(root, "새 문서.hwpx");
  const originalOpen = fs.promises.open, originalLink = fs.promises.link;
  const controller = new AbortController();
  fs.promises.link = async () => { throw Object.assign(new Error("링크 미지원"), { code: "ENOTSUP" }); };
  fs.promises.open = async (target, ...args) => {
    const handle = await originalOpen(target, ...args);
    if (target === file && args[0] === "wx") {
      const write = handle.writeFile.bind(handle);
      handle.writeFile = async (bytes) => { await write(bytes); controller.abort(); };
    }
    return handle;
  };
  try {
    await assert.rejects(writeFileSafely(file, Buffer.from("취소한 내용"), { exclusive: true, signal: controller.signal }), { name: "AbortError" });
    assert.deepEqual(fs.readdirSync(root), []);
  } finally { fs.promises.open = originalOpen; fs.promises.link = originalLink; }
});

test("MCP 연결 설정: 목록 형식이 깨진 앱 설정도 권한을 넓히거나 폴더 허락·최근 파일 처리를 막지 않는다", async (t) => {
  const root = temp(t, "kodocs-connection-settings-"), docs = path.join(root, "문서");
  fs.mkdirSync(docs);
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ aiFolders: { malformed: root }, recentFiles: "깨진 목록", openFiles: [null, docs, 42, ""] }));
  const settings = createSettings(root);
  assert.deepEqual(settings.get("aiFolders"), []);
  assert.deepEqual(settings.get("recentFiles"), []);
  assert.deepEqual(settings.get("openFiles"), [docs]);
  let asked = 0;
  const access = createFolderAccess({ getFolders: () => settings.get("aiFolders"), setFolders: (folders) => settings.set("aiFolders", folders), ask: async () => { asked += 1; return true; } });
  assert.equal((await access.request({ folder: docs })).status, "added");
  assert.equal(asked, 1);
  assert.deepEqual(settings.get("aiFolders"), [docs]);
  settings.addRecent(path.join(docs, "새 문서.hwpx"));
  assert.equal(settings.get("recentFiles").length, 1);
  settings.set("aiFolders", [docs, { path: root, readOnly: true }, "..", " ", `${root}\0outside`]);
  assert.deepEqual(settings.get("aiFolders"), [docs]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, "settings.json"), "utf8")).aiFolders, [docs]);
});

test("MCP 연결 설정: 정상 허락 폴더·최근 문서·창 설정과 별도 옵션은 그대로 유지한다", (t) => {
  const root = temp(t, "kodocs-connection-settings-valid-"), file = path.join(root, "settings.json"), document = path.join(root, "문서.hwpx");
  const stored = { aiFolders: [root], recentFiles: [document], openFiles: [document], zoom: 125, guideShown: true, windowBounds: { width: 1040, height: 720 }, custom: { readOnly: true } };
  fs.writeFileSync(file, JSON.stringify(stored));
  const original = fs.readFileSync(file, "utf8"), settings = createSettings(root);
  for (const [key, value] of Object.entries(stored)) assert.deepEqual(settings.get(key), value, key);
  assert.equal(fs.readFileSync(file, "utf8"), original, "설정을 읽는 것만으로 디스크의 파일을 다시 쓰지 않는다");
});

test("MCP 파일 읽기: 권한 검사와 open 사이에 정션이 바뀌면 바깥 바이트를 반환하지 않는다", async (t) => {
  const root = temp(t, "kodocs-connection-open-race-"), allowed = path.join(root, "allowed"), inside = path.join(allowed, "inside"), outside = path.join(root, "outside"), link = path.join(allowed, "shortcut");
  for (const dir of [inside, outside]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(inside, "document.hwpx"), "allowed bytes");
  fs.writeFileSync(path.join(outside, "document.hwpx"), "forbidden bytes");
  fs.symlinkSync(inside, link, process.platform === "win32" ? "junction" : "dir");
  const file = path.join(link, "document.hwpx"), expectedCanonicalPath = canonicalPath(file), originalOpen = fs.promises.open;
  let replaced = false;
  fs.promises.open = async (target, ...args) => {
    if (target === file && args[0] === "r" && !replaced) {
      replaced = true;
      if (process.platform === "win32") fs.rmdirSync(link); else fs.unlinkSync(link);
      fs.symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
    }
    return originalOpen(target, ...args);
  };
  try {
    await assert.rejects(readFileWithRevision(file, { expectedCanonicalPath }), { code: "FILE_CHANGED" });
    assert.equal(replaced, true);
    assert.equal(fs.readFileSync(path.join(inside, "document.hwpx"), "utf8"), "allowed bytes");
    assert.equal(fs.readFileSync(path.join(outside, "document.hwpx"), "utf8"), "forbidden bytes");
  } finally { fs.promises.open = originalOpen; }
});
