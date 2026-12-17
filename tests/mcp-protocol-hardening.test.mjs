import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { callApp, readSession } from "../desktop/mcp/bridge.mjs";
import { createRhwpAdapter } from "../desktop/renderer/rhwp/adapter.js";
import { saveCurrentDocument } from "../desktop/renderer/save.js";
import { sampleDocument } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { startBridge, pipePath } = require("../desktop/main/aiBridge.cjs");
const { createAiRequests, waitForAiDocument } = require("../desktop/main/aiRequests.cjs");
const { createServer } = require("../desktop/mcp/server.cjs");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const waitFor = async (read, message) => {
  for (let i = 0; i < 300; i += 1) { const result = read(); if (result) return result; await delay(10); }
  assert.fail(message);
};
const temporary = (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-protocol-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  return root;
};

test("MCP 통로: 잘못된 응답은 프로세스를 죽이지 않고 적용 여부가 불확실함을 알린다", async (t) => {
  const root = temporary(t);
  const cases = [() => "null", () => "[]", () => "{}", () => "\"문자열\"", () => "{broken", (id) => JSON.stringify({ id, error: "오류" }), (id) => JSON.stringify({ id, result: {}, error: {} }), (id) => JSON.stringify({ id })];
  for (const response of cases) {
    const pipe = process.platform === "win32" ? pipePath(root) : path.join(root, "reply.sock");
    const sockets = new Set();
    const server = net.createServer((socket) => {
      sockets.add(socket); socket.once("close", () => sockets.delete(socket));
      socket.on("error", () => {});
      socket.once("data", (data) => { const { id } = JSON.parse(data.toString("utf8")); socket.end(`${response(id)}\n`); });
    });
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(pipe, resolve); });
    try {
      await assert.rejects(callApp({ pipe, token: "synthetic" }, "apply", {}, { timeout: 1000 }), (error) => {
        assert.equal(error.code, "PROTOCOL"); assert.equal(error.requestSent, true); assert.match(error.message, /적용 결과를 확인하지 못/); return true;
      });
    } finally { for (const socket of sockets) socket.destroy(); await new Promise((resolve) => server.close(resolve)); }
  }
});

test("MCP 통로: 나뉜 UTF-8 프레임과 다른 id 응답을 섞어도 자기 결과만 받는다", async (t) => {
  const root = temporary(t), pipe = pipePath(root);
  const server = net.createServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", (data) => {
      const { id } = JSON.parse(data.toString("utf8"));
      const bytes = Buffer.from(`${JSON.stringify({ id: "unrelated", result: "다른 요청" })}\n${JSON.stringify({ id, result: { text: "한글😀결과" } })}\n`);
      const split = bytes.indexOf(Buffer.from("😀")) + 1;
      socket.write(bytes.subarray(0, split)); setTimeout(() => socket.end(bytes.subarray(split)), 10);
    });
  });
  await new Promise((resolve) => server.listen(pipe, resolve));
  try { assert.deepEqual(await callApp({ pipe, token: "synthetic" }, "read", {}, { timeout: 1000 }), { text: "한글😀결과" }); }
  finally { await new Promise((resolve) => server.close(resolve)); }
});

test("MCP 통로: 동시 연결 하나의 취소·시간 초과는 다른 연결의 편집을 취소하지 않는다", { timeout: 10_000 }, async (t) => {
  const root = temporary(t), entered = new Map(), aborted = new Set(), completed = [];
  const bridge = startBridge({ userDataDir: root, version: "test", handlers: {
    apply: async ({ client }, { signal }) => {
      if (client < 2) { entered.get(client).resolve(); await new Promise((resolve) => { if (signal.aborted) resolve(); else signal.addEventListener("abort", resolve, { once: true }); }); aborted.add(client); return {}; }
      await delay(client % 5); completed.push(client); return { client };
    },
  } });
  t.after(() => bridge.stop());
  const session = await waitFor(() => readSession(root), "bridge not ready");
  entered.set(0, deferred()); entered.set(1, deferred());
  const controller = new AbortController();
  const cancelled = assert.rejects(callApp(session, "apply", { client: 0 }, { signal: controller.signal, timeout: 2000 }), { code: "CANCELLED" });
  const timedOut = assert.rejects(callApp(session, "apply", { client: 1 }, { timeout: 100 }), (error) => { assert.equal(error.code, "TIMEOUT"); assert.match(error.message, /적용 결과/); return true; });
  const others = Array.from({ length: 24 }, (_, i) => callApp(session, "apply", { client: i + 2 }, { timeout: 2000 }));
  await Promise.all([entered.get(0).promise, entered.get(1).promise]); controller.abort();
  await Promise.all([cancelled, timedOut]);
  const result = await Promise.all(others);
  await waitFor(() => aborted.size === 2, "closed sockets did not abort their handlers");
  assert.deepEqual(result.map((item) => item.client), Array.from({ length: 24 }, (_, i) => i + 2));
  assert.equal(completed.length, 24); assert.deepEqual([...aborted].sort(), [0, 1]);
});

test("MCP 세션: 오래된 브리지를 중지해도 새 세션·통로를 지우지 않는다", async (t) => {
  const root = temporary(t), first = startBridge({ userDataDir: root, version: "first", handlers: { ping: async () => ({}) } });
  const original = await waitFor(() => readSession(root), "first bridge not ready");
  const pipe = process.platform === "win32" ? pipePath(root) : path.join(root, "new.sock");
  const second = startBridge({ userDataDir: root, version: "second", pipe, handlers: { ping: async () => ({ current: true }) } });
  t.after(() => { first.stop(); second.stop(); });
  const replacement = await waitFor(() => { const value = readSession(root); return value?.token !== original.token ? value : null; }, "replacement session not ready");
  first.stop(); first.stop();
  assert.equal(readSession(root)?.token, replacement.token);
  assert.deepEqual(await callApp(readSession(root), "ping"), { current: true });
});

test("MCP 세션: 손상된 pid·pipe·token을 활성 연결로 믿지 않는다", (t) => {
  const root = temporary(t), file = path.join(root, "ai-session.json");
  for (const change of [{ pid: -1 }, { pid: "1" }, { pid: 1.5 }, { pipe: {} }, { pipe: "" }, { token: [] }, { token: "" }]) {
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, pipe: "synthetic", token: "synthetic", ...change }));
    assert.equal(readSession(root), null);
  }
});

test("MCP 요청: id 없는 편집·null id·잘못된 도구 인자는 파일을 만들지 않는다", async (t) => {
  const root = temporary(t), messages = [];
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ aiFolders: [root] }));
  const server = createServer({ userDataDir: root, live: false, write: (message) => messages.push(message) });
  const params = { name: "create_document", arguments: { title: "실행되면 안 됨", markdown: "synthetic" } };
  await server.handle({ jsonrpc: "2.0", method: "tools/call", params });
  assert.equal(messages.length, 0, "알림에는 답하지 않는다");
  for (const id of [null, 1.25, {}]) await server.handle({ jsonrpc: "2.0", id, method: "tools/call", params });
  for (const args of [null, [], "문자열", 42]) await server.handle({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { ...params, arguments: args } });
  assert.equal(fs.readdirSync(root).some((name) => name.endsWith(".hwpx")), false);
  assert.equal(messages.filter((message) => message.error?.code === -32600).length, 3);
  assert.equal(messages.filter((message) => message.error?.code === -32602).length, 4);
  await server.handle({ jsonrpc: "2.0", id: "ready", method: "ping" });
  assert.deepEqual(messages.at(-1), { jsonrpc: "2.0", id: "ready", result: {} });
});

test("MCP 저장 IPC: 같은 탭·저장 요청만 신호를 조회하며 취소·timeout 뒤에는 무효다", async () => {
  const tab = () => ({ contents: { sent: [], isDestroyed: () => false, send(channel, payload) { this.sent.push({ channel, payload }); } } });
  for (const reason of ["abort", "timeout", "close", "user-stop"]) {
    const requests = createAiRequests(), a = tab(), b = tab(), controller = new AbortController();
    const result = requests.ask(a, "save", {}, { signal: controller.signal, timeout: reason === "timeout" ? 10 : 1000 });
    const rejected = assert.rejects(result, { code: ["abort", "user-stop"].includes(reason) ? "CANCELLED" : reason === "timeout" ? "TIMEOUT" : "NO_TAB" });
    const id = a.contents.sent[0].payload.id, signal = requests.signalFor(a.contents, id, "save");
    assert.ok(signal); assert.equal(signal.aborted, false);
    assert.equal(requests.signalFor(b.contents, id, "save"), null); assert.equal(requests.signalFor(a.contents, id, "apply"), null);
    if (reason === "abort") controller.abort(); if (reason === "close") requests.rejectForState(a, "탭 종료");
    if (reason === "user-stop") requests.answer(a.contents, { id, error: { code: "CANCELLED", message: "사용자 중지" } });
    await rejected; assert.equal(signal.aborted, true); assert.equal(requests.signalFor(a.contents, id, "save"), null);
  }
});

test("MCP 저장: export 도중 취소하면 뒤늦게 손실 확인을 띄우지 않는다", async () => {
  const gate = deferred(), exporting = deferred(), controller = new AbortController();
  let confirmations = 0, exports = 0;
  const bytes = sampleDocument().toBytes();
  const studio = { element: {}, async kodocs(op) {
    if (op === "state") return { documentEpoch: 1, changeSeq: 1, dirty: true, canUndo: false, canRedo: false };
    if (op === "export") { exports += 1; exporting.resolve(); await gate.promise; return { bytes, contentLoss: { schemaVersion: 1, outputFormat: "hwpx", count: 1, losses: [{}] } }; }
    if (op === "validate") return {};
  }, onStateChanged: () => () => {}, destroy() {} };
  const editor = await createRhwpAdapter(studio, { confirmLoss: async () => { confirmations += 1; return true; } });
  try {
    const saving = editor.prepareSave({ signal: controller.signal });
    const rejected = assert.rejects(saving, { name: "AbortError" });
    await exporting.promise; controller.abort(); gate.resolve(); await rejected;
    assert.equal(exports, 1); assert.equal(confirmations, 0); assert.equal(editor.dirty, true);
  } finally { gate.resolve(); editor.destroy(); }
});

test("MCP 문서 준비: 취소·timeout·문서 교체는 대기 콜백을 남기지 않는다", async () => {
  for (const reason of ["abort", "timeout", "replace", "close"]) {
    const state = { ready: false, loadId: 1, waiters: [], contents: { isDestroyed: () => false } }, controller = new AbortController();
    const ready = waitForAiDocument(state, { signal: controller.signal, timeout: reason === "timeout" ? 10 : 1000 });
    const rejected = assert.rejects(ready, { code: { abort: "CANCELLED", timeout: "TIMEOUT", replace: "STALE_DOCUMENT", close: "NO_TAB" }[reason] });
    assert.equal(state.waiters.length, 1);
    if (reason === "abort") controller.abort();
    if (reason === "replace") { state.loadId += 1; for (const done of state.waiters.splice(0)) done(); }
    if (reason === "close") { state.closed = true; for (const done of state.waiters.splice(0)) done(); }
    await rejected; assert.equal(state.waiters.length, 0);
  }
  const state = { ready: false, loadId: 1, waiters: [], contents: { isDestroyed: () => false } };
  const result = waitForAiDocument(state); state.ready = true; for (const done of state.waiters.splice(0)) done();
  assert.equal(await result, state); assert.equal(state.waiters.length, 0);
});

test("MCP 응답: 같은 renderer도 문서 epoch가 바뀌면 예전 요청에 답하거나 저장할 수 없다", async () => {
  const requests = createAiRequests(), state = { loadId: 1, contents: { sent: [], isDestroyed: () => false, send(channel, payload) { this.sent.push({ channel, payload }); } } };
  const result = requests.ask(state, "save", {}), rejected = assert.rejects(result, { code: "STALE_DOCUMENT" });
  const id = state.contents.sent[0].payload.id; state.loadId += 1;
  assert.equal(requests.signalFor(state.contents, id, "save"), null);
  assert.equal(requests.answer(state.contents, { id, result: { path: "다른 문서.hwpx" } }), false);
  await rejected; assert.equal(requests.size, 0);
});

test("저장 중 native Undo로 예전 clean에 돌아가도 실제 commit 뒤에는 다음 저장까지 dirty를 유지한다", async () => {
  const changed = sampleDocument("디스크에 쓴 변경").toBytes(), original = sampleDocument("화면이 돌아간 예전 내용").toBytes();
  let bytes = changed, nativeDirty = true, sequence = 1;
  const studio = { element: {}, destroy() {}, async kodocs(operation) {
    if (operation === "state") return { documentEpoch: 1, changeSeq: sequence, dirty: nativeDirty, canUndo: true, canRedo: true, pageCount: 1 };
    if (operation === "export") return { bytes, contentLoss: { schemaVersion: 1, outputFormat: "hwpx", count: 0, losses: [] } };
    if (operation === "validate") return { pageCount: 1 };
    if (operation === "markChanged") { nativeDirty = true; sequence += 1; }
  }, commands: { async execute(command) { bytes = command === "edit:undo" ? original : changed; nativeDirty = false; sequence += 1; return { ok: true }; } }, async notifySaved() { nativeDirty = false; } };
  const editor = await createRhwpAdapter(studio);
  try {
    let written;
    const result = await saveCurrentDocument({ getEditor: () => editor, write: async (snapshot) => { written = snapshot.bytes; bytes = original; nativeDirty = false; sequence += 1; return { filePath: "synthetic.hwpx", name: "synthetic.hwpx" }; } });
    assert.deepEqual(written, changed); assert.equal(result.pendingChanges, true); assert.equal(editor.dirty, true);
    assert.match(await editor.text(), /화면이 돌아간 예전 내용/);
    await editor.redo(); assert.equal(editor.dirty, true, "native가 이전 저장점의 clean을 보고해도 새 디스크 기준을 지킨다");
    await editor.undo(); assert.equal(editor.dirty, true);
    const saved = await saveCurrentDocument({ getEditor: () => editor, write: async ({ bytes: snapshot }) => { written = snapshot; return { filePath: "synthetic.hwpx", name: "synthetic.hwpx" }; } });
    assert.equal(saved.pendingChanges, false); assert.equal(editor.dirty, false); assert.deepEqual(written, original);
    assert.match(await editor.text(), /화면이 돌아간 예전 내용/); assert.equal(editor.dirty, false);
  } finally { editor.destroy(); }
});

test("MCP stdio: 잘못된 배열·JSON 뒤에도 정상 메시지를 처리하며 batch 편집은 실행하지 않는다", { timeout: 10_000 }, async (t) => {
  const root = temporary(t), received = [], waiting = new Map();
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ aiFolders: [root] }));
  const child = spawn(process.execPath, [fileURLToPath(new URL("../desktop/mcp/server.cjs", import.meta.url)), "--user-data", root, "--no-live"], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  child.stderr.resume();
  const lines = readline.createInterface({ input: child.stdout });
  lines.on("line", (line) => { const message = JSON.parse(line); received.push(message); waiting.get(message.id)?.resolve(message); });
  t.after(async () => { lines.close(); if (child.exitCode === null) { const exited = new Promise((resolve) => child.once("exit", resolve)); child.kill(); await exited; } });
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const request = (id, method, params) => { const value = deferred(); waiting.set(id, value); send({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) }); return value.promise; };
  child.stdin.write("{broken\n"); send([]);
  send([{ jsonrpc: "2.0", id: "bad-batch", method: "tools/call", params: { name: "create_document", arguments: { title: "batch 실행 금지", markdown: "synthetic" } } }]);
  await request("initialize-after-invalid", "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "invalid-frame-check", version: "1" } });
  const result = await request("after-invalid", "tools/list");
  assert.ok(result.result.tools.length > 0); assert.equal(received.some((message) => message.id === "bad-batch"), false);
  assert.equal(received.filter((message) => message.error?.code === -32700).length, 1);
  assert.equal(received.filter((message) => message.error?.code === -32600).length, 2);
  assert.equal(fs.readdirSync(root).some((name) => name.endsWith(".hwpx")), false);
  const exited = new Promise((resolve) => child.once("exit", resolve)); child.stdin.end(); assert.equal(await exited, 0);
});
