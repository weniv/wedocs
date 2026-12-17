import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { sampleDocument } from "./helpers.mjs";
import { HwpxDocument } from "../desktop/hwpx/package.js";

const { createServer } = createRequire(import.meta.url)("../desktop/mcp/server.cjs");
const VERSION = "io.modelcontextprotocol/protocolVersion", CAPS = "io.modelcontextprotocol/clientCapabilities", INFO = "io.modelcontextprotocol/clientInfo";
const meta = (extra = {}) => ({ [VERSION]: "2026-07-28", [CAPS]: {}, [INFO]: { name: "modern-test", version: "1" }, ...extra });
const setup = (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wenote-modern-"));
  fs.writeFileSync(path.join(root, "settings.json"), JSON.stringify({ aiFolders: [root] }));
  const file = path.join(root, "source.hwpx"), original = sampleDocument("원문").toBytes();
  fs.writeFileSync(file, original);
  const messages = [], server = createServer({ userDataDir: root, live: false, write: message => messages.push(message) });
  let serial = 0;
  const request = async (method, params = {}, metadata = meta()) => {
    const id = ++serial;
    await server.handle({ jsonrpc: "2.0", id, method, params: { ...params, ...(metadata === null ? {} : { _meta: metadata }) } });
    return messages.find(message => message.id === id);
  };
  t.after(async () => { server.close(); await server.drained(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); });
  return { root, file, original, messages, server, request };
};

test("MCP 2026: initialize 없이 discovery와 tool list를 제공하고 요청별 결과 형식을 쓴다", async (t) => {
  const env = setup(t);
  const discovery = await env.request("server/discover");
  assert.equal(discovery.error, undefined);
  assert.equal(discovery.result.resultType, "complete");
  assert.ok(discovery.result.supportedVersions.includes("2026-07-28"));
  assert.deepEqual(discovery.result.capabilities, { tools: {}, prompts: {} });
  assert.equal(discovery.result.ttlMs, 0);
  // 켜 둔 스킬이 안내와 도구 설명에 들어가 사람마다 다르다
  assert.equal(discovery.result.cacheScope, "private");
  assert.equal(discovery.result._meta["io.modelcontextprotocol/serverInfo"].name, "wedocs");
  const tools = await env.request("tools/list");
  assert.equal(tools.result.resultType, "complete");
  assert.equal(tools.result.ttlMs, 0);
  assert.equal(tools.result.cacheScope, "private");
  assert.ok(tools.result.tools.some(tool => tool.name === "fill_fields"));
  assert.equal((await env.request("ping")).result.resultType, "complete");
});

test("MCP 2026: 잘못된 버전·필수 metadata·clientInfo는 편집 전에 거절하고 다음 요청을 처리한다", async (t) => {
  const env = setup(t), params = { name: "replace_text", arguments: { path: env.file, find: "원문", replace: "실행 금지" } };
  const unsupported = await env.request("tools/call", params, meta({ [VERSION]: "2099-01-01" }));
  assert.equal(unsupported.error?.code, -32022);
  assert.equal(unsupported.error.data.requested, "2099-01-01");
  assert.ok(unsupported.error.data.supported.includes("2026-07-28"));
  for (const invalid of [
    { [VERSION]: "2026-07-28" }, { [CAPS]: {} }, meta({ [CAPS]: null }), meta({ [CAPS]: [] }),
    meta({ [INFO]: { name: "missing-version" } }), meta({ progressToken: {} }),
    meta({ "io.modelcontextprotocol/logLevel": "invalid-level" }),
    { "io.modelcontextprotocol/logLevel": "warning" },
    ...[
      { roots: null }, { sampling: [] }, { sampling: { tools: false } },
      { sampling: { context: [] } }, { elicitation: null }, { elicitation: { form: 1 } },
      { elicitation: { url: [] } }, { experimental: { invalid: false } },
      { extensions: { "org.test/future": 42 } },
    ].map(capabilities => meta({ [CAPS]: capabilities })),
  ]) assert.equal((await env.request("tools/call", params, invalid)).error?.code, -32602);
  assert.deepEqual(fs.readFileSync(env.file), Buffer.from(env.original));
  assert.equal(fs.readdirSync(env.root).filter(name => name.includes("AI 수정")).length, 0);
  assert.equal((await env.request("ping")).result.resultType, "complete");
});

test("MCP 2026: 알 수 없는 tool은 protocol error, 입력 오류는 complete tool error다", async (t) => {
  const env = setup(t);
  assert.equal((await env.request("tools/call", { name: "not_a_tool", arguments: {} })).error?.code, -32602);
  const failure = await env.request("tools/call", { name: "fill_fields", arguments: { path: env.file, values: { missing: "값" } } });
  assert.equal(failure.error, undefined);
  assert.equal(failure.result.resultType, "complete");
  assert.equal(failure.result.isError, true);
});

test("MCP 2026: metadata를 모두 빠뜨린 편집도 legacy initialize 전에는 실행하지 않는다", async (t) => {
  const env = setup(t);
  await env.request("server/discover");
  const result = await env.request("tools/call", { name: "create_document", arguments: { title: "실행 금지", markdown: "금지" } }, null);
  assert.equal(result.error?.code, -32602);
  assert.equal(fs.readdirSync(env.root).filter(name => name.endsWith(".hwpx")).length, 1);
});

test("MCP 2026: 잘못된 envelope의 읽을 수 있는 id만 오류 응답에 싣는다", async (t) => {
  const env = setup(t);
  for (const [id, expected] of [["known", "known"], [null, undefined], [1.25, undefined]]) {
    await env.server.handle({ jsonrpc: "invalid", id, method: "ping", params: { _meta: meta() } });
    assert.equal(env.messages.at(-1).id, expected);
    assert.equal(env.messages.at(-1).error.code, -32600);
    assert.equal(Object.hasOwn(env.messages.at(-1), "id"), expected !== undefined);
  }
});

test("MCP 2026: implicit 작업 사본을 요청 사이에 공유하지 않고 명시한 사본 경로로 이어 쓴다", async (t) => {
  const env = setup(t);
  const edit = (file, find, replace) => env.request("tools/call", { name: "replace_text", arguments: { path: file, find, replace } });
  for (const replace of ["현대1", "현대2"]) {
    const result = await edit(env.file, "원문", replace);
    assert.equal(result.result?.isError, undefined);
    assert.equal(result.result.resultType, "complete");
  }
  const copies = fs.readdirSync(env.root).filter(name => / \(AI 수정(?: \d+)?\)\.hwpx$/.test(name));
  assert.equal(copies.length, 2);
  const first = copies.map(name => path.join(env.root, name)).find(file => HwpxDocument.load(fs.readFileSync(file)).text().includes("현대1"));
  assert.ok(first);
  assert.equal((await edit(first, "현대1", "명시 경로로 이음")).result?.isError, undefined);
  assert.ok(HwpxDocument.load(fs.readFileSync(first)).text().includes("명시 경로로 이음"));
  assert.equal(fs.readdirSync(env.root).filter(name => name.includes("AI 수정")).length, 2);
  assert.deepEqual(fs.readFileSync(env.file), Buffer.from(env.original));
});

test("MCP 2026: 같은 stdio의 legacy initialize·batch와 요청별 modern 버전은 서로 덮지 않는다", async (t) => {
  const env = setup(t);
  const old = await env.request("initialize", { protocolVersion: "2025-03-26" }, null);
  assert.equal(old.result.protocolVersion, "2025-03-26");
  assert.equal((await env.request("ping")).result.resultType, "complete");
  assert.deepEqual((await env.request("ping", {}, null)).result, {});
  await env.server.handle([{ jsonrpc: "2.0", id: "old-a", method: "ping" }, { jsonrpc: "2.0", id: "old-b", method: "ping" }]);
  assert.ok(env.messages.some(message => Array.isArray(message) && message.length === 2));
  const prior = env.messages.length;
  await env.server.handle([{ jsonrpc: "2.0", id: "modern-batch", method: "ping", params: { _meta: meta() } }]);
  assert.equal(env.messages[prior]?.error?.code, -32600);
  assert.equal((await env.request("initialize", {}, meta())).error?.code, -32601);
  assert.equal((await env.request("ping", {}, null)).result.resultType, undefined);
});

test("MCP 2026: 구독을 먼저 acknowledge하고 취소로 끝내며 문서 요청을 막지 않는다", { timeout: 5000 }, async (t) => {
  const env = setup(t);
  const listening = env.server.handle({ jsonrpc: "2.0", id: "subscription", method: "subscriptions/listen", params: { _meta: meta(), notifications: { toolsListChanged: true, resourceSubscriptions: ["file:///unsupported"] } } });
  for (let count = 0; count < 100 && !env.messages.length; count += 1) await new Promise(resolve => setTimeout(resolve, 5));
  const acknowledged = env.messages.find(message => message.method === "notifications/subscriptions/acknowledged");
  assert.ok(acknowledged);
  assert.equal(acknowledged.params._meta["io.modelcontextprotocol/subscriptionId"], "subscription");
  assert.deepEqual(acknowledged.params.notifications, {});
  assert.equal((await env.request("tools/list")).result.resultType, "complete");
  await env.server.handle({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: "subscription" } });
  await listening;
  assert.ok(!env.messages.some(message => message.id === "subscription"));
  assert.equal((await env.request("ping")).result.resultType, "complete");
});

test("MCP 2026: 알림의 extension metadata는 요청 필수 metadata가 없어도 취소를 막지 않는다", { timeout: 5000 }, async (t) => {
  const env = setup(t);
  for (const [index, notificationMeta] of [
    { [VERSION]: "2026-07-28" }, { [CAPS]: {} },
    { [INFO]: { name: "notification-client", version: "1" } },
    { "io.modelcontextprotocol/logLevel": "warning" }, { "org.test/note": "extension" },
  ].entries()) {
    const id = `metadata-cancel-${index}`;
    let settled = false, timer;
    const listening = env.server.handle({ jsonrpc: "2.0", id, method: "subscriptions/listen", params: { _meta: meta(), notifications: {} } }).then(() => { settled = true; });
    try {
      await env.server.handle({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, _meta: notificationMeta } });
      await Promise.race([listening, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("valid cancellation left the subscription open")), 500); })]);
      assert.ok(!env.messages.some(message => message.id === id));
      assert.equal((await env.request("ping")).result.resultType, "complete");
    } finally {
      clearTimeout(timer);
      if (!settled) {
        await env.server.handle({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id } });
        await listening;
      }
    }
  }
});

test("MCP 2026: capabilities의 알려진 object shape를 지키면서 새 확장 데이터는 수용한다", async (t) => {
  const env = setup(t);
  for (const capabilities of [
    { roots: {} }, { sampling: { context: {}, tools: {}, future: [1, null] } },
    { elicitation: { form: {}, url: {}, future: { nested: [true, null] } } },
    { experimental: { future: { values: [1, null, { any: true }] } } },
    { extensions: { "org.test/future": { values: [1, null, { any: true }] } } },
    { futureCapability: [1, null, { any: true }] },
  ]) {
    const response = await env.request("server/discover", {}, meta({ [CAPS]: capabilities }));
    assert.equal(response.error, undefined);
    assert.equal(response.result.resultType, "complete");
  }
});

test("MCP 2026: 서버가 닫는 구독의 취소 알림은 subscriptionId를 싣는다", async (t) => {
  const env = setup(t), id = "server-close-stream";
  const listening = env.server.handle({ jsonrpc: "2.0", id, method: "subscriptions/listen", params: { _meta: meta(), notifications: {} } });
  env.server.close();
  await listening;
  const cancelled = env.messages.find(message => message.method === "notifications/cancelled");
  assert.equal(cancelled.params.requestId, id);
  assert.equal(cancelled.params._meta?.["io.modelcontextprotocol/subscriptionId"], id);
  assert.ok(!env.messages.some(message => message.id === id));
});

test("MCP 설치: 상위 app.asar.unpacked 폴더와 한글 공백 경로가 모듈 위치를 바꾸지 않는다", (t) => {
  const env = setup(t);
  for (const parent of [path.join(env.root, "일반 한글 공백"), path.join(env.root, "app.asar.unpacked", "한글 공백 설치")]) {
    const files = path.join(parent, "resources", "app.asar"), unpacked = path.join(parent, "resources", "app.asar.unpacked", "desktop", "mcp");
    // Node용 directory fixture로 경로 계산을 검증한다. 실제 asar 로딩은 Electron stdio 검사에서 확인한다.
    fs.mkdirSync(path.join(files, "desktop", "mcp"), { recursive: true });
    fs.mkdirSync(unpacked, { recursive: true });
    for (const name of ["protocol.cjs", "inputSchema.cjs"]) fs.copyFileSync(new URL(`../desktop/mcp/${name}`, import.meta.url), path.join(files, "desktop/mcp", name));
    fs.mkdirSync(path.join(files, "desktop/common"), { recursive: true });
    fs.copyFileSync(new URL("../desktop/common/skills.cjs", import.meta.url), path.join(files, "desktop/common/skills.cjs"));
    const entry = path.join(unpacked, "server.cjs");
    fs.copyFileSync(new URL("../desktop/mcp/server.cjs", import.meta.url), entry);
    const result = spawnSync(process.execPath, ["-e", "const value=require(process.argv[1]);process.stdout.write(typeof value.createServer)", entry], { encoding: "utf8", windowsHide: true, timeout: 10000 });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "function");
  }
});

test("MCP 개발: 프로젝트 이름이 app.asar.unpacked여도 자체 package와 protocol을 읽는다", t => {
  const env = setup(t), checkout = path.join(env.root, "app.asar.unpacked"), mcp = path.join(checkout, "desktop/mcp");
  fs.mkdirSync(mcp, { recursive: true });
  fs.mkdirSync(path.join(env.root, "app.asar"));
  fs.writeFileSync(path.join(checkout, "package.json"), JSON.stringify({ name: "synthetic-checkout", version: "1" }));
  for (const name of ["protocol.cjs", "inputSchema.cjs"]) fs.copyFileSync(new URL(`../desktop/mcp/${name}`, import.meta.url), path.join(mcp, name));
  fs.mkdirSync(path.join(checkout, "desktop/common"), { recursive: true });
  fs.copyFileSync(new URL("../desktop/common/skills.cjs", import.meta.url), path.join(checkout, "desktop/common/skills.cjs"));
  fs.copyFileSync(new URL("../desktop/mcp/server.cjs", import.meta.url), path.join(mcp, "server.cjs"));
  const result = spawnSync(process.execPath, ["-e", "const value=require(process.argv[1]);process.stdout.write(typeof value.createServer)", path.join(mcp, "server.cjs")], { encoding: "utf8", windowsHide: true, timeout: 10000 });
  assert.equal(result.status, 0, result.stderr); assert.equal(result.stdout, "function");
});
