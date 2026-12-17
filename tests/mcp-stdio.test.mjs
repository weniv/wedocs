import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { sampleDocument } from "./helpers.mjs";
const { startBridge } = createRequire(import.meta.url)("../desktop/main/aiBridge.cjs");

test("MCP stdio: 대기 중 취소한 편집은 실행하지 않고 다음 요청을 계속 처리한다", { timeout: 15000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-stdio-"));
  const file = path.join(root, "문서.hwpx");
  fs.writeFileSync(file, sampleDocument("원문").toBytes());
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ aiFolders: [root] }));
  let beginRead, finishRead, beginApply, cancelApply, applied = 0;
  const reading = new Promise((resolve) => { beginRead = resolve; });
  const gate = new Promise((resolve) => { finishRead = resolve; });
  const applying = new Promise((resolve) => { beginApply = resolve; });
  const cancelled = new Promise((resolve) => { cancelApply = resolve; });
  const bridge = startBridge({ userDataDir: root, version: "test", handlers: {
    ping: async () => ({}),
    list: async () => [{ tab: 1, path: file, title: "문서.hwpx", format: "hwpx", active: true }],
    read: async () => { beginRead(); await gate; return { text: "원문" }; },
    apply: async ({ args }, { signal }) => {
      if (args.replace.startsWith("실행 중 취소")) {
        beginApply();
        await new Promise((resolve) => signal.addEventListener("abort", () => { cancelApply(); resolve(); }, { once: true }));
        if (signal.aborted) return { text: "취소했어요." };
      }
      applied += 1;
      return { text: "1곳을 바꿨어요.", title: "문서.hwpx" };
    },
  } });
  let child, lines;
  const requests = new Map(), received = [];
  try {
    for (let i = 0; i < 100 && !fs.existsSync(path.join(root, "ai-session.json")); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(fs.existsSync(path.join(root, "ai-session.json")));
    child = spawn(process.execPath, [fileURLToPath(new URL("../desktop/mcp/server.cjs", import.meta.url)), "--user-data", root], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    child.stderr.resume();
    lines = readline.createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      const message = JSON.parse(line);
      received.push(message);
      const pending = requests.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      requests.delete(message.id);
      pending.resolve(message);
    });
    const send = (message) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
    const call = (id, method, params) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => { requests.delete(id); reject(new Error(`MCP request ${id} timed out`)); }, 5000);
      requests.set(id, { resolve, reject, timer });
      send({ id, method, params });
    });
    await call(1, "initialize", { protocolVersion: "2025-06-18" });
    const first = call(2, "tools/call", { name: "read_document", arguments: { path: file } });
    await reading;
    send({ id: 3, method: "tools/call", params: { name: "replace_text", arguments: { path: file, find: "원문", replace: "취소한 편집" } } });
    send({ method: "notifications/cancelled", params: { requestId: 3, reason: "사용자 취소" } });
    await call(4, "ping", {});
    finishRead();
    await first;
    await call(5, "tools/list", {}); // 앞 편집의 차례가 끝났음을 확인한다.
    assert.equal(applied, 0, "취소가 도착한 뒤에 대기 중 편집을 실행하면 안 된다");
    assert.equal(received.some((message) => message.id === 3), false, "취소한 요청에는 응답하지 않는다");
    const next = await call(6, "tools/call", { name: "replace_text", arguments: { path: file, find: "원문", replace: "새 요청" } });
    assert.equal(next.result.isError, undefined);
    assert.equal(applied, 1);
    send({ id: 7, method: "tools/call", params: { name: "replace_text", arguments: { path: file, find: "원문", replace: "실행 중 취소" } } });
    await applying;
    send({ method: "notifications/cancelled", params: { requestId: 7 } });
    await call(8, "ping", {});
    await cancelled;
    await call(9, "tools/list", {});
    assert.equal(applied, 1, "실행 중 취소도 앱에 전달하여 commit 전에 멈춘다");
    assert.equal(received.some((message) => message.id === 7), false);
    const applyingAgain = new Promise((resolve) => { beginApply = resolve; });
    const cancelledOnClose = new Promise((resolve) => { cancelApply = resolve; });
    send({ id: 10, method: "tools/call", params: { name: "replace_text", arguments: { path: file, find: "원문", replace: "실행 중 취소 (연결 종료)" } } });
    await applyingAgain;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.stdin.end();
    await cancelledOnClose;
    assert.equal(await exited, 0);
    assert.equal(applied, 1, "클라이언트가 연결을 닫으면 기다리던 편집도 중지한다");
  } finally {
    finishRead();
    for (const pending of requests.values()) { clearTimeout(pending.timer); pending.reject(new Error("MCP test stopped")); }
    lines?.close();
    if (child && child.exitCode === null) {
      const stopped = new Promise((resolve) => child.once("exit", resolve));
      child.kill();
      await stopped;
    }
    bridge.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
