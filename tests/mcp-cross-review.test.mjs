// MCP 담당별 수정이 만나는 경계의 독립 회귀 검사. 원본은 모두 임시 합성 문서다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { createDocTools } from "../desktop/mcp/docTools.mjs";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { runCommand } from "../desktop/hwpx/commands.js";
import { sampleDocument } from "./helpers.mjs";
import { createRhwpAdapter } from "../desktop/renderer/rhwp/adapter.js";
import { saveCurrentDocument } from "../desktop/renderer/save.js";

const require = createRequire(import.meta.url);
const { startBridge } = require("../desktop/main/aiBridge.cjs");
const { createServer } = require("../desktop/mcp/server.cjs");
const ready = async (root) => {
  const until = Date.now() + 5000;
  while (!fs.existsSync(path.join(root, "ai-session.json"))) {
    if (Date.now() > until) throw new Error("cross review bridge timeout");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};
const app = async (root, tabs) => {
  let serial = Math.max(0, ...tabs.keys());
  const opened = [];
  const bridge = startBridge({ userDataDir: root, version: "cross-review", handlers: {
    ping: async () => ({}),
    list: async () => [...tabs.entries()].map(([tab, value]) => ({ tab, path: value.path, title: path.basename(value.path), format: "hwpx", loadId: value.loadId, active: tab === 1 })),
    open: async ({ path: file }) => {
      opened.push(file);
      let entry = [...tabs.entries()].find(([, value]) => value.path === file);
      if (!entry) { entry = [++serial, { path: file, doc: HwpxDocument.load(fs.readFileSync(file)), loadId: 1 }]; tabs.set(...entry); }
      return { tab: entry[0], title: path.basename(file) };
    },
    apply: async ({ tab, command, args }) => ({ ...runCommand(tabs.get(tab).doc, command, args), title: path.basename(tabs.get(tab).path) }),
  } });
  await ready(root);
  return { bridge, opened };
};
const setup = async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-mcp-cross-review-")));
  const original = path.join(root, "원본.hwpx"), copy = path.join(root, "원본 (AI 수정).hwpx");
  fs.writeFileSync(original, sampleDocument("원래 내용").toBytes());
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ aiFolders: [root] }));
  const originalBytes = fs.readFileSync(original);
  const tools = createDocTools({ userDataDir: root }).tools;
  await tools.replace_text({ path: original, find: "원래 내용", replace: "첫 수정" });
  const tabs = new Map([[1, { path: copy, doc: HwpxDocument.load(fs.readFileSync(copy)), loadId: 1 }]]);
  const simulated = await app(root, tabs);
  t.after(() => { simulated.bridge.stop(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 }); });
  await tools.replace_text({ path: original, find: "첫 수정", replace: "앱에서 이은 수정" });
  return { root, original, originalBytes, copy, tools, tabs, ...simulated };
};

test("MCP 교차 검토: 사용자가 사본을 메뉴에서 다른 이름으로 저장해도 현재 문서의 수동 편집을 이어간다", async (t) => {
  const { root, original, originalBytes, copy, tools, tabs, opened } = await setup(t);
  const current = tabs.get(1), savedAs = path.join(root, "사용자가 고른 이름.hwpx");
  runCommand(current.doc, "replace_text", { find: "앱에서 이은 수정", replace: "사용자가 직접 고친 내용" });
  fs.writeFileSync(savedAs, current.doc.toBytes());
  current.path = savedAs; // 메뉴 Save As는 문서 자체를 교체하지 않으므로 loadId는 유지한다.
  const reading = await tools.read_document({ path: original });
  assert.ok(reading.includes(savedAs), "먼저 읽은 AI에게도 현재 사본의 경로를 안내한다");
  await tools.insert_content({ path: original, after: 1, markdown: "이어서 추가한 AI 문단" });
  assert.deepEqual(opened, [], "현재 문서 대신 디스크의 옛 사본을 새 탭으로 다시 열지 않는다");
  assert.equal(tabs.size, 1);
  assert.match(current.doc.text(), /사용자가 직접 고친 내용/);
  assert.match(current.doc.text(), /이어서 추가한 AI 문단/);
  assert.match(HwpxDocument.load(fs.readFileSync(copy)).text(), /첫 수정/);
  assert.deepEqual(fs.readFileSync(original), originalBytes);
});

test("MCP 교차 검토: 같은 탭에서 다른 문서를 열었으면 그 문서를 옛 사본으로 오인하지 않는다", async (t) => {
  const { root, original, originalBytes, copy, tools, tabs } = await setup(t);
  const unrelated = path.join(root, "별개의 문서.hwpx"), document = sampleDocument("건드리면 안 되는 별개 문서");
  fs.writeFileSync(unrelated, document.toBytes());
  tabs.set(1, { path: unrelated, doc: document, loadId: 2 });
  await assert.rejects(tools.insert_content({ path: original, after: 1, markdown: "사본에만 넣을 문단" }), /get_open_documents/);
  assert.doesNotMatch(tabs.get(1).doc.text(), /사본에만 넣을 문단/);
  assert.match(tabs.get(1).doc.text(), /건드리면 안 되는 별개 문서/);
  assert.doesNotMatch(HwpxDocument.load(fs.readFileSync(copy)).text(), /사본에만 넣을 문단/);
  // AI가 다시 목록을 확인한 뒤 실제 사본 경로를 명시하면 그 문서에서 진행할 수 있다.
  await tools.insert_content({ path: copy, after: 1, markdown: "사본에만 넣을 문단" });
  const working = [...tabs.values()].find((value) => value.path === copy);
  assert.ok(working);
  assert.match(working.doc.text(), /사본에만 넣을 문단/);
  assert.deepEqual(fs.readFileSync(original), originalBytes);
});

test("MCP 교차 검토: 앱을 다시 켜 같은 tab·loadId를 써도 다른 세션의 문서를 사본으로 오인하지 않는다", async (t) => {
  const { root, original, originalBytes, copy, tools, bridge } = await setup(t);
  bridge.stop();
  const unrelated = path.join(root, "재시작 후 별개의 문서.hwpx"), document = sampleDocument("새 세션에서 연 별개 문서");
  fs.writeFileSync(unrelated, document.toBytes());
  const tabs = new Map([[1, { path: unrelated, doc: document, loadId: 1 }]]), replacement = await app(root, tabs);
  try {
    await assert.rejects(tools.insert_content({ path: original, after: 1, markdown: "세션이 바뀐 뒤 사본에만 추가" }), /get_open_documents/);
    assert.doesNotMatch(tabs.get(1).doc.text(), /세션이 바뀐 뒤 사본에만 추가/);
    assert.match(tabs.get(1).doc.text(), /새 세션에서 연 별개 문서/);
    assert.doesNotMatch(HwpxDocument.load(fs.readFileSync(copy)).text(), /세션이 바뀐 뒤 사본에만 추가/);
    await tools.insert_content({ path: copy, after: 1, markdown: "세션이 바뀐 뒤 사본에만 추가" });
    const working = [...tabs.values()].find((value) => value.path === copy);
    assert.ok(working);
    assert.match(working.doc.text(), /세션이 바뀐 뒤 사본에만 추가/);
    assert.deepEqual(fs.readFileSync(original), originalBytes);
  } finally { replacement.bridge.stop(); }
});

for (const phase of ["native RPC", "이후 refresh"]) test(`MCP 교차 검토: native markSaved ${phase} 중 취소해도 현재 문서의 dirty를 지우지 않는다`, async () => {
  const controller = new AbortController(), bytes = sampleDocument("저장 취소 경계").toBytes();
  let nativeDirty = true, notified = false;
  const studio = {
    element: {}, destroy() {},
    async kodocs(operation) {
      if (operation === "state") {
        if (notified && phase === "이후 refresh") controller.abort();
        return { documentEpoch: 1, changeSeq: 1, historySessions: true, dirty: nativeDirty, composing: false, pageCount: 1 };
      }
      if (operation === "export") return { bytes, contentLoss: { schemaVersion: 1, outputFormat: "hwpx", count: 0, losses: [] } };
      if (operation === "validate") return { pageCount: 1 };
      if (operation === "markSaved") { notified = true; if (phase === "native RPC") controller.abort(); nativeDirty = false; return { saved: true }; }
      if (operation === "markChanged") nativeDirty = true;
    },
  };
  const editor = await createRhwpAdapter(studio);
  try {
    await assert.rejects(saveCurrentDocument({ getEditor: () => editor, signal: controller.signal, write: async () => ({ filePath: "문서.hwpx", name: "문서.hwpx" }) }), { name: "AbortError" });
    assert.equal(editor.dirty, true);
    assert.equal(nativeDirty, true);
  } finally { editor.destroy(); }
});

for (const version of ["2024-11-05", "2025-03-26"]) test(`MCP 교차 검토: 협상한 ${version}의 batch 요청은 응답 배열로 처리한다`, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-mcp-cross-batch-")), messages = [];
  const server = createServer({ userDataDir: root, live: false, write: (message) => messages.push(message) });
  try {
    await server.handle({ jsonrpc: "2.0", id: "initialize", method: "initialize", params: { protocolVersion: version, capabilities: {}, clientInfo: { name: "compatibility-check", version: "1" } } });
    assert.equal(messages[0].result.protocolVersion, version);
    messages.length = 0;
    await server.handle([
      { jsonrpc: "2.0", id: "batch-ping", method: "ping" },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: "batch-list", method: "tools/list" },
    ]);
    assert.equal(messages.length, 1);
    assert.equal(Array.isArray(messages[0]), true);
    const responses = new Map(messages[0].map((message) => [message.id, message]));
    assert.deepEqual(responses.get("batch-ping")?.result, {});
    assert.ok(responses.get("batch-list")?.result.tools.some((tool) => tool.name === "read_document"));
    assert.equal(responses.size, 2);
  } finally { server.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("MCP 교차 검토: 최신 버전의 batch 거절은 문서를 생성하지 않는다", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-mcp-cross-batch-deny-")), messages = [];
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ aiFolders: [root] }));
  const server = createServer({ userDataDir: root, live: false, write: (message) => messages.push(message) });
  try {
    await server.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "compatibility-check", version: "1" } } });
    messages.length = 0;
    await server.handle([{ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "create_document", arguments: { title: "생성 금지", markdown: "생성 금지" } } }]);
    assert.deepEqual(messages, [{ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } }]);
    assert.equal(fs.readdirSync(root).some((file) => file.endsWith(".hwpx")), false);
  } finally { server.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test("MCP 교차 검토: 실제 stdio도 협상 버전에 맞는 batch 경계와 후속 ping을 유지한다", { timeout: 15000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-mcp-cross-stdio-"));
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ aiFolders: [root] }));
  try {
    for (const version of ["2024-11-05", "2025-03-26", "2025-06-18"]) {
      const child = spawn(process.execPath, [fileURLToPath(new URL("../desktop/mcp/server.cjs", import.meta.url)), "--user-data", root, "--no-live"], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      const lines = readline.createInterface({ input: child.stdout });
      let waiting = null, stderr = "";
      child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-2048); });
      lines.on("line", (line) => {
        if (!waiting) return;
        const { resolve, reject, timer } = waiting; waiting = null; clearTimeout(timer);
        try { resolve(JSON.parse(line)); } catch (error) { reject(error); }
      });
      const exchange = (message) => new Promise((resolve, reject) => {
        waiting = { resolve, reject, timer: setTimeout(() => { waiting = null; reject(new Error(`stdio batch timeout: ${stderr}`)); }, 3000) };
        child.stdin.write(JSON.stringify(message) + "\n");
      });
      try {
        const initialized = await exchange({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: version, capabilities: {}, clientInfo: { name: "independent-cross-review", version: "1" } } });
        assert.equal(initialized.result.protocolVersion, version);
        if (version === "2025-06-18") {
          const response = await exchange([{ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "create_document", arguments: { title: "생성 금지", markdown: "생성 금지" } } }]);
          assert.equal(response.error?.code, -32600);
          assert.equal(fs.readdirSync(root).some((file) => file.endsWith(".hwpx")), false);
        } else {
          const responses = await exchange([{ jsonrpc: "2.0", id: 2, method: "ping" }, { jsonrpc: "2.0", id: 3, method: "tools/list" }]);
          assert.equal(Array.isArray(responses), true, version);
          assert.deepEqual(responses.map((response) => response.id).sort(), [2, 3]);
          assert.deepEqual(responses.find((response) => response.id === 2).result, {});
        }
        assert.deepEqual(await exchange({ jsonrpc: "2.0", id: 4, method: "ping" }), { jsonrpc: "2.0", id: 4, result: {} });
        const stopped = once(child, "exit"); child.stdin.end();
        const [code, signal] = await stopped;
        assert.equal(code, 0); assert.equal(signal, null);
      } finally {
        if (waiting) { clearTimeout(waiting.timer); waiting = null; }
        lines.close();
        if (child.exitCode === null && child.signalCode === null) { const stopped = once(child, "exit"); child.kill(); await stopped; }
      }
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
