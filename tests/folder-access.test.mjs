// AI가 볼 폴더 밖 (desktop/mcp/docTools.mjs, desktop/main/folderAccess.cjs): 오류 문구에 등록 방법, request_folder_access 허락·거절 흐름
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { sampleDocument } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { createServer, TOOLS } = require("../desktop/mcp/server.cjs");
const { startBridge } = require("../desktop/main/aiBridge.cjs");
const { createFolderAccess } = require("../desktop/main/folderAccess.cjs");

const setup = (t, { live = false } = {}) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-folder-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const userDataDir = path.join(root, "user");
  const docs = path.join(root, "docs");
  const other = path.join(root, "남의 폴더");
  for (const dir of [userDataDir, docs, other]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(userDataDir, "settings.json"), JSON.stringify({ aiFolders: [docs] }));
  fs.writeFileSync(path.join(other, "보고서.hwpx"), sampleDocument().toBytes());
  const messages = [];
  const server = createServer({ userDataDir, live, write: (message) => messages.push(message) });
  const ready = server.handle({ jsonrpc: "2.0", id: "fixture-initialize", method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "folder-access-test", version: "1" } } });
  let id = 0;
  const call = async (name, args = {}) => {
    await ready;
    id += 1;
    await server.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
    const result = messages.find((message) => message.id === id).result;
    return { text: result.content[0].text, error: !!result.isError };
  };
  const readFolders = () => JSON.parse(fs.readFileSync(path.join(userDataDir, "settings.json"), "utf8")).aiFolders;
  return { root, userDataDir, docs, other, call, readFolders };
};

/** 앱 대신: settings.json을 고치고, 묻는 대화상자는 answers 차례대로 답한다 */
const fakeApp = async (env, answers) => {
  const asked = [];
  const settingsFile = path.join(env.userDataDir, "settings.json");
  const access = createFolderAccess({
    getFolders: () => JSON.parse(fs.readFileSync(settingsFile, "utf8")).aiFolders,
    setFolders: (folders) => fs.writeFileSync(settingsFile, JSON.stringify({ aiFolders: folders })),
    ask: async (request) => {
      asked.push({ folder: request.folder, reason: request.reason });
      return answers.shift();
    },
  });
  const bridge = startBridge({
    userDataDir: env.userDataDir,
    version: "test",
    handlers: { ping: async () => ({}), list: async () => [], requestFolder: (params) => access.request(params) },
  });
  for (let i = 0; i < 50 && !fs.existsSync(path.join(env.userDataDir, "ai-session.json")); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  return { asked, stop: () => bridge.stop() };
};

test("폴더 밖: 오류 문구에 메뉴 자리와 request_folder_access를 함께 알린다", async (t) => {
  const env = setup(t);
  const outside = await env.call("read_document", { path: path.join(env.other, "보고서.hwpx") });
  assert.equal(outside.error, true);
  assert.match(outside.text, /AI가 볼 수 있는 폴더 밖의 파일이에요/);
  assert.match(outside.text, /request_folder_access/);
  assert.match(outside.text, /메뉴 AI → 'AI가 볼 문서 폴더…'/);
  for (const [name, args] of [
    ["create_document", { title: "x", markdown: "y", folder: env.other }],
    ["list_documents", { folder: env.other }],
    ["insert_image", { path: "a.hwpx", image_path: path.join(env.other, "a.png") }],
  ]) {
    const result = await env.call(name, args);
    assert.equal(result.error, true, name);
    assert.match(result.text, /request_folder_access/, name);
  }
  assert.ok(TOOLS.some((tool) => tool.name === "request_folder_access"), "도구 목록에 있다");
});

test("request_folder_access: 앱이 꺼져 있으면 켜 달라고 하고, 이미 보는 폴더는 바로 알린다", async (t) => {
  const env = setup(t, { live: true });
  const off = await env.call("request_folder_access", { path: env.other });
  assert.equal(off.error, true);
  assert.match(off.text, /꺼져 있어 허락을 물을 수 없어요/);
  assert.deepEqual(env.readFolders(), [env.docs], "허락 없이는 더하지 않는다");
  const already = await env.call("request_folder_access", { path: path.join(env.docs, "아무 파일.hwpx") });
  assert.equal(already.error, false);
  assert.match(already.text, /이미 볼 수 있어요/);
  const relative = await env.call("request_folder_access", { path: "남의 폴더" });
  assert.match(relative.text, /절대 경로/);
  const missing = await env.call("request_folder_access", { path: path.join(env.root, "없는 폴더") });
  assert.match(missing.text, /폴더가 없어요/);
});

test("request_folder_access: 거절하면 더하지 않고, 허락하면 그 파일이 든 폴더를 더해 바로 다룰 수 있다", async (t) => {
  const env = setup(t, { live: true });
  const app = await fakeApp(env, [false, true]);
  t.after(() => app.stop());
  const file = path.join(env.other, "보고서.hwpx");
  const denied = await env.call("request_folder_access", { path: file, reason: "보고서 표를 채우려고" });
  assert.equal(denied.error, true);
  assert.match(denied.text, /사용자가 거절했어요/);
  assert.deepEqual(env.readFolders(), [env.docs]);
  assert.deepEqual(app.asked, [{ folder: env.other, reason: "보고서 표를 채우려고" }], "파일을 주면 그 폴더를, 까닭과 함께 묻는다");
  const added = await env.call("request_folder_access", { path: file });
  assert.equal(added.error, false, added.text);
  assert.match(added.text, /허락해서 AI가 볼 문서 폴더에 더했어요/);
  assert.deepEqual(env.readFolders(), [env.docs, env.other]);
  const read = await env.call("read_document", { path: file });
  assert.equal(read.error, false, read.text);
  assert.match(read.text, /2026년 교육 운영 계획/);
  const again = await env.call("request_folder_access", { path: env.other });
  assert.match(again.text, /이미 볼 수 있어요/);
  assert.equal(app.asked.length, 2, "이미 보는 폴더는 다시 묻지 않는다");
});

test("folderAccess: 폴더만 받고, 새 폴더 안에 든 폴더는 합치고, 대화상자는 하나씩 띄운다", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-access-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const parent = path.join(root, "문서");
  const child = path.join(parent, "보고서");
  const sibling = path.join(root, "다른 곳");
  fs.mkdirSync(child, { recursive: true });
  fs.mkdirSync(sibling);
  fs.writeFileSync(path.join(root, "a.txt"), "");
  let folders = [child];
  let open = 0;
  let most = 0;
  const access = createFolderAccess({
    getFolders: () => folders,
    setFolders: (next) => {
      folders = next;
    },
    ask: async () => {
      open += 1;
      most = Math.max(most, open);
      await new Promise((resolve) => setTimeout(resolve, 15));
      open -= 1;
      return true;
    },
  });
  await assert.rejects(access.request({ folder: "상대/경로" }), /절대 경로/);
  await assert.rejects(access.request({ folder: path.join(root, "a.txt") }), /폴더가 아니에요/);
  await assert.rejects(access.request({ folder: path.join(root, "없음") }), /폴더가 없어요/);
  const [first, second] = await Promise.all([access.request({ folder: parent }), access.request({ folder: sibling })]);
  assert.equal(most, 1, "대화상자가 겹쳐 뜨지 않는다");
  assert.equal(first.status, "added");
  assert.equal(second.status, "added");
  assert.deepEqual(folders, [parent, sibling], "새 폴더 안에 든 폴더(보고서)는 뺀다");
  assert.equal((await access.request({ folder: child })).status, "already");
});

test("folderAccess: 같은 폴더의 첫 요청을 취소해도 다른 연결의 두 번째 요청은 유지한다", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-access-concurrent-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let folders = [], started, count = 0;
  const asking = new Promise((resolve) => { started = resolve; });
  const access = createFolderAccess({ getFolders: () => folders, setFolders: (value) => { folders = value; }, ask: ({ signal }) => {
    count += 1;
    if (count === 1) {
      started();
      return new Promise((resolve) => signal.addEventListener("abort", () => resolve(false), { once: true }));
    }
    assert.equal(signal.aborted, false, "다른 연결의 취소를 받지 않는다");
    return Promise.resolve(true);
  } });
  const first = access.request({ folder: root, requestId: "first" });
  await asking;
  const second = access.request({ folder: root, requestId: "second" });
  access.cancel(root, "first");
  assert.equal((await first).status, "cancelled");
  assert.equal((await second).status, "added");
  assert.equal(count, 2);
  assert.deepEqual(folders, [fs.realpathSync(root)]);
});

test("request_folder_access: AI 앱이 부탁을 거두면(MCP 취소) 앱의 묻는 창을 닫고 더하지 않으며, 그 부탁에는 답하지 않는다", async (t) => {
  const env = setup(t, { live: true });
  const settingsFile = path.join(env.userDataDir, "settings.json");
  let closed = null;
  const access = createFolderAccess({
    getFolders: () => JSON.parse(fs.readFileSync(settingsFile, "utf8")).aiFolders,
    setFolders: (folders) => fs.writeFileSync(settingsFile, JSON.stringify({ aiFolders: folders })),
    // 사용자가 답하지 않는 창: 끊기면 닫힌다 (Electron dialog의 signal처럼)
    ask: ({ signal }) =>
      new Promise((resolve) => {
        signal.addEventListener("abort", () => {
          closed = true;
          resolve(false);
        });
      }),
  });
  const bridge = startBridge({
    userDataDir: env.userDataDir,
    version: "test",
    handlers: { ping: async () => ({}), list: async () => [], requestFolder: (params) => access.request(params), cancelFolderRequest: async ({ folder }) => (access.cancel(folder), {}) },
  });
  t.after(() => bridge.stop());
  for (let i = 0; i < 50 && !fs.existsSync(path.join(env.userDataDir, "ai-session.json")); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  const messages = [];
  const server = createServer({ userDataDir: env.userDataDir, live: true, write: (message) => messages.push(message) });
  await server.handle({ jsonrpc: "2.0", id: "fixture-initialize", method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "folder-access-cancel-test", version: "1" } } });
  const asking = server.handle({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "request_folder_access", arguments: { path: env.other } } });
  await new Promise((resolve) => setTimeout(resolve, 300));
  // 기다리는 동안에도 다른 부탁(ping)은 바로 답한다 — main()은 이런 메시지를 차례 밖에서 돌린다
  await server.handle({ jsonrpc: "2.0", id: 8, method: "ping" });
  assert.ok(messages.some((message) => message.id === 8));
  await server.handle({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 7, reason: "시간 초과" } });
  await asking;
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(closed, true, "앱의 창을 닫는다");
  assert.equal(messages.some((message) => message.id === 7), false, "거둔 부탁에는 답하지 않는다");
  assert.deepEqual(env.readFolders(), [env.docs], "더하지 않는다");
});

test("차례 밖 처리: 허락 묻기·ping·취소만 같은 문서 고치기 차례를 기다리지 않는다", async () => {
  const { outsideQueue } = require("../desktop/mcp/server.cjs");
  assert.equal(outsideQueue({ method: "tools/call", params: { name: "request_folder_access" } }), true);
  assert.equal(outsideQueue({ method: "notifications/cancelled", params: {} }), true);
  assert.equal(outsideQueue({ method: "ping" }), true);
  assert.equal(outsideQueue({ method: "tools/call", params: { name: "replace_text" } }), false);
});

test("넓은 폴더: 드라이브·사용자 폴더·사용자 폴더를 품은 위 폴더는 대소문자 없이 알아본다", async () => {
  const { isWideFolder } = require("../desktop/main/folderAccess.cjs");
  const home = "C:\\Users\\홍길동";
  for (const folder of ["C:\\", "c:\\", "C:\\Users", "c:\\users\\", "C:\\Users\\홍길동", "c:\\USERS\\홍길동\\"]) assert.equal(isWideFolder(folder, home, "win32"), true, folder);
  for (const folder of ["C:\\Users\\홍길동\\문서", "D:\\자료", "C:\\Users\\다른사람"]) assert.equal(isWideFolder(folder, home, "win32"), false, folder);
  assert.equal(isWideFolder("/Users", "/Users/a", "darwin"), true);
  assert.equal(isWideFolder("/", "/Users/a", "darwin"), true);
  assert.equal(isWideFolder("/Users/a/Documents", "/Users/a", "darwin"), false);
});

test("request_folder_access: 점이 든 없는 폴더(2026.10)는 파일로 보지 않고 '폴더가 없어요'라고 한다", async (t) => {
  const env = setup(t, { live: true });
  const missing = await env.call("request_folder_access", { path: path.join(env.root, "자료", "2026.10") });
  assert.equal(missing.error, true);
  assert.match(missing.text, /폴더가 없어요: .*2026\.10$/);
  const missingDoc = await env.call("request_folder_access", { path: path.join(env.root, "없는 폴더", "새 보고서.hwpx") });
  assert.match(missingDoc.text, /폴더가 없어요: .*없는 폴더$/, "아직 없는 문서 파일 경로면 그 폴더를 본다");
});
