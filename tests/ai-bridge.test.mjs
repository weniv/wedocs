// AI 통로 (main/aiBridge.cjs): 통로 이름은 켤 때마다 바뀌고, 통로를 연 뒤에만 세션 파일(이름·열쇠)을 쓴다
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { createDocTools } from "../desktop/mcp/docTools.mjs";
import { sampleDocument } from "./helpers.mjs";
import { callApp, readSession } from "../desktop/mcp/bridge.mjs";

const require = createRequire(import.meta.url);
const { pipePath, startBridge } = require("../desktop/main/aiBridge.cjs");

test("AI 통로: 잘못된 부탁을 거절하고 삭제된 파일의 열린 내용은 계속 읽는다", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-bridge-input-")), file = path.join(root, "문서.hwpx");
  fs.writeFileSync(file, sampleDocument("파일 원문").toBytes());
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ aiFolders: [root] }));
  const bridge = startBridge({ userDataDir: root, version: "test", handlers: {
    ping: async () => ({}),
    list: async () => [{ tab: 1, path: file, title: "문서.hwpx", format: "hwpx", dirty: true }],
    read: async () => ({ text: "앱에 남은 고친 내용" }),
  } });
  try {
    for (let i = 0; i < 100 && !readSession(root); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    const session = readSession(root);
    assert.ok(session);
    await assert.rejects(callApp(session, { toString: 0 }, {}), { code: "BAD_REQUEST" });
    await assert.rejects(callApp(session, "ping", null), { code: "BAD_REQUEST" });
    assert.deepEqual(await callApp(session, "ping"), {});
    fs.unlinkSync(file);
    const api = createDocTools({ userDataDir: root });
    assert.equal(await api.tools.read_document({ path: file }), "앱에 남은 고친 내용");
  } finally { bridge.stop(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("AI 통로: 편집을 받은 앱이 응답 전에 끊기면 오래된 파일 사본에 재실행하지 않는다", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-uncertain-"));
  const file = path.join(root, "문서.hwpx"), pipe = pipePath(root);
  fs.writeFileSync(file, sampleDocument("원문").toBytes());
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ aiFolders: [root] }));
  let applied = 0;
  const server = net.createServer((socket) => {
    socket.setEncoding("utf8");
    let input = "";
    socket.on("data", (chunk) => {
      input += chunk;
      if (!input.includes("\n")) return;
      const request = JSON.parse(input.slice(0, input.indexOf("\n")));
      if (request.method === "apply") { applied += 1; socket.destroy(); return; }
      const result = request.method === "list" ? [{ tab: 1, path: file, title: "문서.hwpx", active: true }] : {};
      socket.end(JSON.stringify({ id: request.id, result }) + "\n");
    });
  });
  try {
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(pipe, resolve); });
    fs.writeFileSync(path.join(root, "ai-session.json"), JSON.stringify({ pid: process.pid, pipe, token: "test" }));
    const api = createDocTools({ userDataDir: root });
    await assert.rejects(api.tools.replace_text({ path: file, find: "원문", replace: "수정" }), /연결|응답/);
    assert.equal(applied, 1);
    assert.equal(fs.readdirSync(root).some((name) => name.includes("AI 수정")), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("AI 통로: Windows 파이프 이름은 켤 때마다 다르다 (미리 짐작해 먼저 만들 수 없게)", { skip: process.platform !== "win32" }, () => {
  const dir = "C:\\Users\\a\\AppData\\Roaming\\wedocs";
  assert.notEqual(pipePath(dir), pipePath(dir));
  assert.match(pipePath(dir), /^\\\\\.\\pipe\\wedocs-[0-9a-f]{12}-[0-9a-f]{16}$/);
});

test("AI 통로: 같은 이름 통로를 남이 먼저 열어 listen이 실패하면 세션 파일에 열쇠를 쓰지 않는다", { skip: process.platform !== "win32" && "Mac·리눅스 소켓은 사용자 데이터 폴더 안이라 남이 먼저 만들 수 없다" }, async (t) => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-bridge-"));
  t.after(() => fs.rmSync(userDataDir, { recursive: true, force: true }));
  // 남이 먼저 연 통로를 흉내 낸다: 같은 자리를 미리 쥔다 (Windows는 다음 이름을 알 수 없으니 이름을 고정해 시험한다)
  const fixed = process.platform === "win32" ? `\\\\.\\pipe\\kodocs-test-${process.pid}-${Date.now()}` : path.join(userDataDir, "ai.sock");
  const squatter = net.createServer(() => {});
  await new Promise((resolve) => squatter.listen(fixed, resolve));
  t.after(() => squatter.close());
  const errors = console.error;
  console.error = () => {};
  t.after(() => {
    console.error = errors;
  });
  const bridge = startBridge({ userDataDir, version: "test", handlers: {}, pipe: fixed });
  bridge.setDocuments([{ tab: 1, path: "a.hwpx" }]);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(fs.existsSync(path.join(userDataDir, "ai-session.json")), false, "통로를 열지 못했으면 이름·열쇠를 적지 않는다");
  bridge.stop();
});
