// Explicit tab identity must override the legacy connection's offline-copy alias.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { FORMATS } from "../desktop/formats.js";
const require = createRequire(import.meta.url), { startBridge } = require("../desktop/main/aiBridge.cjs");
const serverPath = fileURLToPath(new URL("../desktop/mcp/server.cjs", import.meta.url));
const make = (format, text) => { const document = FORMATS[format].createBlank(); FORMATS[format].fillBlank(document, text); return document; };
const until = async (read) => { const deadline = Date.now() + 5000; while (!read()) { if (Date.now() > deadline) throw new Error("Tab fixture bridge timeout"); await new Promise(resolve => setTimeout(resolve, 5)); } };

const setup = async (t, format, modern) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wenote-explicit-tab-")));
  const user = path.join(root, "user"), first = path.join(root, "first"), second = path.join(root, "second");
  for (const directory of [user, first, second]) fs.mkdirSync(directory);
  const original = path.join(first, `same.${format}`), other = path.join(second, `same.${format}`), copy = path.join(first, `same (AI 수정).${format}`);
  fs.writeFileSync(path.join(user, "settings.json"), JSON.stringify({ aiFolders: [first, second] }));
  const source = make(format, "BASE ORIGINAL_DISK").toBytes(); fs.writeFileSync(original, source); fs.writeFileSync(other, make(format, "BASE OTHER_DISK").toBytes());
  const child = spawn(process.execPath, [serverPath, "--user-data", user], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const pending = new Map(), lines = readline.createInterface({ input: child.stdout }); let serial = 0, stderr = "", bridge;
  child.stderr.on("data", chunk => { stderr = `${stderr}${chunk}`.slice(-1000); });
  lines.on("line", line => { const message = JSON.parse(line), request = pending.get(message.id); if (request) { clearTimeout(request.timer); pending.delete(message.id); request.resolve(message); } });
  const exited = new Promise(resolve => child.once("close", code => { for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error(`MCP exited ${code}: ${stderr}`)); } pending.clear(); lines.close(); resolve(code); }));
  t.after(async () => { child.stdin.end(); assert.equal(await exited, 0); bridge?.stop(); assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir())); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  const call = (method, params = {}, useModern = modern) => new Promise((resolve, reject) => {
    const id = ++serial, timer = setTimeout(() => { pending.delete(id); reject(new Error(`MCP timeout ${method}`)); }, 15_000); pending.set(id, { resolve, reject, timer });
    if (useModern) params = { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "explicit-tab-test", version: "1" } } };
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  const tool = async (name, args, { error = false, modern: useModern = modern } = {}) => {
    const response = await call("tools/call", { name, arguments: args }, useModern); assert.equal(response.error, undefined);
    assert.equal(!!response.result?.isError, error, response.result?.content?.[0]?.text); return response.result.content[0].text;
  };
  await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "explicit-tab-test", version: "1" } }, false);
  // The same stdio process has a legacy alias even when subsequent requests use
  // modern metadata. Node cannot launch the UI, so this creates a real copy.
  await tool("replace_text", { path: original, find: "ORIGINAL_DISK", replace: "COPY_DISK" }, { modern: false });
  assert.deepEqual(fs.readFileSync(original), Buffer.from(source)); assert.ok(fs.existsSync(copy));
  const tabs = new Map([
    [1, { path: original, format, doc: make(format, "BASE ORIGINAL_DIRTY"), loadId: 101, undo: [] }],
    [2, { path: copy, format, doc: FORMATS[format].load(fs.readFileSync(copy)), loadId: 102, undo: [] }],
    [3, { path: null, title: "same", format, doc: make(format, "BASE UNSAVED"), loadId: 103, undo: [] }],
    [4, { path: other, format, doc: make(format, "BASE OTHER_DIRTY"), loadId: 104, undo: [] }],
  ]);
  const routes = [], faults = { afterList: null }, connection = { reachable: true };
  // Production permits missing expectedLoadId. Model that for folder searches
  // so a missing guard exposes the replacement body instead of a fixture error.
  const target = (params, optionalLoadId = false) => { const current = tabs.get(params.tab); if (!current || (!(optionalLoadId && params.expectedLoadId === undefined) && params.expectedLoadId !== current.loadId)) throw Object.assign(new Error("The requested tab was replaced."), { code: "STALE_DOCUMENT" }); routes.push({ method: params.method, tab: params.tab }); return current; };
  bridge = startBridge({ userDataDir: user, version: "explicit-tab-fixture", handlers: {
    ping: async () => { if (!connection.reachable) throw Object.assign(new Error("App connection unavailable."), { code: "UNREACHABLE" }); return {}; },
    list: async () => { const values = [...tabs].map(([tab, current]) => ({ tab, path: current.path, title: current.path ? path.basename(current.path) : current.title, format, loadId: current.loadId, active: tab === 4, dirty: true })); if (faults.afterList === "unreachable") connection.reachable = false; if (faults.afterList === "replaced") tabs.get(1).loadId += 1; if (typeof faults.afterList === "function") faults.afterList(); return values; },
    read: async params => { const current = target({ ...params, method: "read" }, params.command === "find_text"); return { text: FORMATS[format].runCommand(current.doc, params.command, params.args).text, loadId: current.loadId }; },
    focus: async params => { target({ ...params, method: "focus" }); return { tab: params.tab }; },
    apply: async params => { const current = target({ ...params, method: "apply" }); current.undo.push(current.doc.toBytes()); return { ...FORMATS[format].runCommand(current.doc, params.command, params.args), title: current.path ? path.basename(current.path) : current.title, loadId: current.loadId }; },
    undo: async params => { const current = target({ ...params, method: "undo" }); let count = 0; for (let i = 0; i < params.steps && current.undo.length; i += 1) { current.doc = FORMATS[format].load(current.undo.pop()); count += 1; } return { count, loadId: current.loadId }; },
    save: async params => { const current = target({ ...params, method: "save" }); current.path = params.path || current.path; fs.writeFileSync(current.path, current.doc.toBytes()); return { path: current.path, loadId: current.loadId }; },
  } });
  await until(() => fs.existsSync(path.join(user, "ai-session.json")));
  return { root, first, second, original, other, copy, tabs, routes, faults, connection, tool };
};

for (const format of ["hwpx", "docx"]) for (const modern of [false, true]) test(`${format} ${modern ? "modern" : "legacy"}: 명시 tab의 읽기·열기·편집·Undo·저장은 원본/사본/새 문서를 구분한다`, async t => {
  const env = await setup(t, format, modern), { tool, tabs, routes } = env;
  for (const [tab, label] of [[1, "ORIGINAL_DIRTY"], [2, "COPY_DISK"], [3, "UNSAVED"]]) {
    const input = `tab:${tab}`, before = new Map([...tabs].map(([id, current]) => [id, current.doc.text()]));
    const reading = await tool("read_document", { path: input }); assert.ok(reading.includes(label)); assert.ok(!reading.includes("위 내용은 원본이에요"), "Explicit tabs have no implicit-copy redirection notice.");
    await tool("open_document", { path: input }); assert.deepEqual(routes.at(-1), { method: "focus", tab });
    await tool("replace_text", { path: input, find: "BASE", replace: "EXPLICIT_EDIT" }); assert.deepEqual(routes.at(-1), { method: "apply", tab });
    assert.ok(tabs.get(tab).doc.text().includes("EXPLICIT_EDIT")); for (const [id, text] of before) if (id !== tab) assert.equal(tabs.get(id).doc.text(), text);
    await tool("undo_last_edit", { path: input }); assert.deepEqual(routes.at(-1), { method: "undo", tab }); assert.equal(tabs.get(tab).doc.text(), before.get(tab));
    const saveAs = tab === 3 ? path.join(env.second, `new-unsaved.${format}`) : undefined;
    await tool("save_document", { path: input, ...(saveAs ? { save_as: saveAs } : {}) }); assert.deepEqual(routes.at(-1), { method: "save", tab });
    assert.equal(FORMATS[format].load(fs.readFileSync(tabs.get(tab).path)).text(), before.get(tab));
  }
  // Explicitly editing the original does not replace the legacy source->copy
  // continuation binding. Save As must continue following that same copy tab.
  const originalSaved = fs.readFileSync(env.original), oldCopy = fs.readFileSync(env.copy);
  await tool("replace_text", { path: env.original, find: "BASE", replace: "LEGACY_CONTINUED" }, { modern: false }); assert.deepEqual(routes.at(-1), { method: "apply", tab: 2 });
  const renamed = path.join(env.second, `renamed-copy.${format}`);
  await tool("save_document", { path: env.original, save_as: renamed }, { modern: false }); assert.deepEqual(routes.at(-1), { method: "save", tab: 2 });
  await tool("replace_text", { path: env.original, find: "LEGACY_CONTINUED", replace: "AFTER_SAVE_AS" }, { modern: false }); assert.deepEqual(routes.at(-1), { method: "apply", tab: 2 });
  await tool("save_document", { path: env.original }, { modern: false }); assert.ok(FORMATS[format].load(fs.readFileSync(renamed)).text().includes("AFTER_SAVE_AS"));
  assert.deepEqual(fs.readFileSync(env.original), originalSaved); assert.deepEqual(fs.readFileSync(env.copy), oldCopy);
  // Reopening the historical copy file is another explicit tab, rather than an
  // alias for the Save As destination.
  tabs.set(5, { path: env.copy, format, doc: FORMATS[format].load(oldCopy), loadId: 105, undo: [] });
  await tool("replace_text", { path: "TaB:0005", find: "BASE", replace: "OLD_COPY_TAB" }, { modern: false }); assert.deepEqual(routes.at(-1), { method: "apply", tab: 5 });
  assert.ok(tabs.get(2).doc.text().includes("AFTER_SAVE_AS")); assert.ok(tabs.get(5).doc.text().includes("OLD_COPY_TAB"));
  assert.equal(tabs.get(4).doc.text(), "BASE OTHER_DIRTY");
});

for (const format of ["hwpx", "docx"]) for (const fault of ["unreachable", "replaced"]) test(`${format} 명시 tab: ${fault} 뒤에는 옛 사본·디스크로 대신 실행하지 않는다`, async t => {
  const env = await setup(t, format, false), originalBytes = fs.readFileSync(env.original), copyBytes = fs.readFileSync(env.copy);
  const before = new Map([...env.tabs].map(([id, current]) => [id, current.doc.text()])); env.faults.afterList = fault;
  for (const [name, args] of [
    ["read_document", {}], ["open_document", {}], ["replace_text", { find: "BASE", replace: "MUST_NOT_APPEAR" }], ["save_document", {}], ["undo_last_edit", {}],
  ]) {
    env.connection.reachable = true;
    await env.tool(name, { path: "tab:1", ...args }, { error: true });
    for (const [id, text] of before) assert.equal(env.tabs.get(id).doc.text(), text);
    assert.deepEqual(fs.readFileSync(env.original), originalBytes); assert.deepEqual(fs.readFileSync(env.copy), copyBytes);
  }
  assert.deepEqual(env.routes, [], "No replaced or unavailable tab command reaches a mutation handler.");
});

for (const format of ["hwpx", "docx"]) for (const modern of [false, true]) test(`${format} ${modern ? "modern" : "legacy"} 전체 검색: 목록 이후 교체된 탭 내용을 옛 경로 아래 반환하지 않는다`, async t => {
  const env = await setup(t, format, modern);
  const initial = await env.tool("find_text", { query: "ORIGINAL_DIRTY" });
  assert.ok(initial.includes(env.original)); assert.match(initial, /ORIGINAL_DIRTY/);
  env.routes.length = 0;
  env.faults.afterList = () => {
    env.faults.afterList = null;
    const current = env.tabs.get(1);
    current.path = env.other;
    current.loadId += 1;
    current.doc = make(format, "BASE REPLACED_SEARCH_BODY");
  };
  const text = await env.tool("find_text", { query: "BASE" });
  assert.doesNotMatch(text, /REPLACED_SEARCH_BODY/, "A replaced tab's body must not be attributed to the file from the earlier list.");
  assert.match(text, /COPY_DISK/); assert.match(text, /OTHER_DIRTY/);
  assert.equal(env.routes.some(route => route.tab === 1), false, "The old loadId is rejected before reading the replacement document.");
});

// 2026-11-16: 열린 탭이 하나인데도 "tab:1"이 먹지 않았다. 번호는 탭 차례가 아니라 앱이 붙인 번호이고,
// get_open_documents가 저장된 문서에는 번호를 보이지 않아 AI가 짐작할 수밖에 없었다.
test("get_open_documents는 저장된 문서에도 tab:번호를 보이고, 없는 번호는 열린 탭 번호를 알려 준다", async t => {
  const env = await setup(t, "hwpx", false);
  const listing = await env.tool("get_open_documents", {});
  assert.ok(listing.includes(`${env.original} (tab:1)`), listing);
  assert.ok(listing.includes(`[지금 보는 탭] ${env.other} (tab:4)`), listing);
  assert.match(listing, /tab:3 \(저장 안 한 새 문서 'same'\)/);
  assert.doesNotMatch(listing, /tab:3 \(저장 안 한 새 문서 'same'\) \(tab:3\)/);
  const missing = await env.tool("read_document", { path: "tab:9" }, { error: true });
  assert.match(missing, /tab:9 탭이 없어요/);
  assert.match(missing, /열린 탭: tab:1 same\.hwpx, tab:2 .*tab:4 same\.hwpx \(지금 보는 탭\)/);
});
