// MCP 2026 per-request metadata와 기존 initialize의 실제 stdio 호환 검사.
// 문서·설정은 임시 폴더에만 만들며 모델 요청이나 사용자 설정 변경은 하지 않는다.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { FORMATS } from "../desktop/formats.js";
import { control, field, withDocxFields, withHwpxFields } from "../tests/helpers/document-fields.mjs";

const require = createRequire(import.meta.url);
const { startBridge } = require("../desktop/main/aiBridge.cjs");
const { createFolderAccess } = require("../desktop/main/folderAccess.cjs");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arguments_ = process.argv.slice(2);
if (arguments_.length === 1 && arguments_[0] === "--help") {
  console.log("node scripts/mcp-modern-check.mjs [--package=.../win-unpacked] [--report=path]\nDefault: source Node stdio. --package runs the selected packaged executable with isolated temporary settings.");
  process.exit(0);
}
const seenOptions = new Set();
for (const argument of arguments_) {
  const match = argument.match(/^--(package|report)=(.+)$/);
  if (!match || seenOptions.has(match[1])) throw new Error(`Unknown or repeated option: ${argument}. Use --help.`);
  seenOptions.add(match[1]);
}
const option = name => process.argv.slice(2).find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const packageDir = option("package") && path.resolve(option("package"));
const runtime = packageDir ? path.join(packageDir, "wedocs.exe") : process.execPath;
const entry = packageDir ? path.join(packageDir, "resources/app.asar.unpacked/desktop/mcp/server.cjs") : path.join(root, "desktop/mcp/server.cjs");
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const packagedFile = relative => packageDir
  ? require("@electron/asar").extractFile(path.join(packageDir, "resources/app.asar"), path.normalize(relative))
  : fs.readFileSync(path.join(root, relative));
const runtimeIdentity = {
  serverSha256: hash(fs.readFileSync(entry)), protocolSha256: hash(packagedFile("desktop/mcp/protocol.cjs")),
  docToolsSha256: hash(packagedFile("desktop/mcp/docTools.mjs")),
  ...(packageDir ? { asarSha256: hash(fs.readFileSync(path.join(packageDir, "resources/app.asar"))) } : {}),
};
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wenote MCP modern ")));
const userData = path.join(temp, "user-data"), docs = path.join(temp, "documents"), outside = path.join(temp, "outside");
for (const directory of [userData, docs, outside]) fs.mkdirSync(directory);
const settings = path.join(userData, "settings.json");
fs.writeFileSync(settings, JSON.stringify({ aiFolders: [docs] }));
const getFolders = () => JSON.parse(fs.readFileSync(settings, "utf8")).aiFolders;
const asked = [], clients = [], checks = [], pending = new Set();
const until = async predicate => {
  const deadline = Date.now() + 15_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("MCP modern check timeout");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};
const access = createFolderAccess({
  getFolders, setFolders: folders => fs.writeFileSync(settings, JSON.stringify({ aiFolders: folders })),
  ask: request => new Promise(resolve => {
    asked.push({ ...request, resolve });
    if (request.signal.aborted) resolve(false);
    else request.signal.addEventListener("abort", () => resolve(false), { once: true });
  }),
});
const bridge = startBridge({ userDataDir: userData, version: "modern-protocol-check", handlers: {
  ping: async () => ({}), list: async () => [],
  requestFolder: (params, { signal }) => access.request(params, { signal }),
  cancelFolderRequest: ({ folder, requestId }) => access.cancel(folder, requestId),
} });
const metadata = extra => ({
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "wenote-modern-check", version: "1" }, ...extra,
});
const client = ({ live = false } = {}) => {
  const child = spawn(runtime, [entry, "--user-data", userData, ...(live ? [] : ["--no-live"])], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
  });
  const lines = readline.createInterface({ input: child.stdout }), requests = new Map(), messages = [];
  let serial = 0, stderr = "";
  const fail = error => {
    for (const request of requests.values()) { clearTimeout(request.timer); pending.delete(request); request.reject(error); }
    requests.clear();
  };
  child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-4096); });
  child.on("error", fail);
  child.on("exit", code => fail(new Error(`MCP exit ${code}: ${stderr}`)));
  child.stdin.on("error", fail);
  lines.on("line", line => {
    let message;
    try { message = JSON.parse(line); } catch { fail(new Error("MCP stdout contains a non-protocol line")); return; }
    messages.push(message);
    const request = requests.get(message.id);
    if (!request) return;
    clearTimeout(request.timer); pending.delete(request); requests.delete(message.id); request.resolve(message);
  });
  const send = message => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const begin = (method, params = {}, meta = metadata()) => {
    const id = ++serial;
    const promise = new Promise((resolve, reject) => {
      const request = { resolve, reject, timer: setTimeout(() => { requests.delete(id); pending.delete(request); reject(new Error(`MCP timeout: ${method} ${stderr}`)); }, 15_000) };
      requests.set(id, request); pending.add(request);
      send({ id, method, params: { ...params, ...(meta === null ? {} : { _meta: meta }) } });
    });
    return { id, promise, cancel(cancelMetadata) {
      send({ method: "notifications/cancelled", params: { requestId: id, ...(cancelMetadata ? { _meta: cancelMetadata } : {}) } });
      const request = requests.get(id);
      if (request) { clearTimeout(request.timer); requests.delete(id); pending.delete(request); request.resolve(null); }
    } };
  };
  const value = { child, lines, messages, send, begin,
    call: (method, params, meta) => begin(method, params, meta).promise,
    tool: (name, args, meta) => begin("tools/call", { name, arguments: args }, meta).promise,
  };
  clients.push(value); return value;
};
const check = async (name, run) => { await run(); checks.push(name); console.log(`PASS ${packageDir ? "package" : "source"}: ${name}`); };
const complete = message => { assert.equal(message.error, undefined, JSON.stringify(message.error)); assert.equal(message.result.resultType, "complete"); return message.result; };
const stop = async connection => {
  if (connection.child.exitCode !== null) { assert.equal(connection.child.exitCode, 0); return; }
  const exited = once(connection.child, "exit"), timer = setTimeout(() => connection.child.kill(), 10_000);
  connection.child.stdin.end();
  try { const [code, signal] = await exited; assert.equal(code, 0); assert.equal(signal, null); }
  finally { clearTimeout(timer); }
};
try {
  await until(() => fs.existsSync(path.join(userData, "ai-session.json")));
  const offline = client();
  await check("handshake-free discovery and tools advertise complete results and cache fields", async () => {
    const discovery = complete(await offline.call("server/discover"));
    assert.ok(discovery.supportedVersions.includes("2026-07-28"));
    assert.deepEqual(discovery.capabilities, { tools: {}, prompts: {} });
    assert.equal(discovery._meta["io.modelcontextprotocol/serverInfo"].name, "wedocs");
    for (const result of [discovery, complete(await offline.call("tools/list"))]) {
      assert.equal(result.ttlMs, 0); assert.equal(result.cacheScope, "private");
    }
    complete(await offline.call("ping"));
  });
  await check("bad metadata and unsupported versions reject before document creation", async () => {
    const params = { name: "create_document", arguments: { title: "must-not-create", markdown: "Synthetic" } };
    for (const meta of [null, { "io.modelcontextprotocol/protocolVersion": "2026-07-28" }, metadata({ "io.modelcontextprotocol/clientCapabilities": null }), metadata({ progressToken: {} })]) {
      assert.equal((await offline.call("tools/call", params, meta)).error?.code, -32602);
    }
    const failure = await offline.call("tools/call", params, metadata({ "io.modelcontextprotocol/protocolVersion": "2099-01-01" }));
    assert.equal(failure.error?.code, -32022); assert.equal(failure.error.data.requested, "2099-01-01");
    assert.ok(failure.error.data.supported.includes("2026-07-28"));
    assert.deepEqual(fs.readdirSync(docs), []);
    assert.equal((await offline.tool("not-a-tool", {})).error?.code, -32602);
    assert.equal(complete(await offline.tool("replace_text", {})).isError, true);
  });
  const fixtures = ["hwpx", "docx"].map(format => {
    const file = path.join(docs, `synthetic.${format}`), document = FORMATS[format].createBlank({ title: "Synthetic" });
    FORMATS[format].fillBlank(document, "Synthetic original"); fs.writeFileSync(file, document.toBytes());
    return { file, format, sha256: hash(fs.readFileSync(file)) };
  });
  await check("HWPX and DOCX requests isolate implicit copies and continue explicit copy paths", async () => {
    for (const { file, format } of fixtures) {
      for (const replace of ["Modern A", "Modern B"]) {
        assert.ok(!complete(await offline.tool("replace_text", { path: file, find: "Synthetic original", replace })).isError);
      }
      const copies = fs.readdirSync(docs).filter(name => name.startsWith("synthetic (AI 수정") && name.endsWith(`.${format}`));
      assert.equal(copies.length, 2);
      const first = copies.map(name => path.join(docs, name)).find(copy => FORMATS[format].load(fs.readFileSync(copy)).text().includes("Modern A"));
      assert.ok(first);
      assert.ok(!complete(await offline.tool("replace_text", { path: first, find: "Modern A", replace: "Explicit continuation" })).isError);
      assert.ok(FORMATS[format].load(fs.readFileSync(first)).text().includes("Explicit continuation"));
      assert.equal(fs.readdirSync(docs).filter(name => name.startsWith("synthetic (AI 수정") && name.endsWith(`.${format}`)).length, 2);
    }
  });
  await check("500-field HWPX and DOCX lists page to the last stable field number", async () => {
    for (const format of ["hwpx", "docx"]) {
      const items = Array.from({ length: 500 }, (_, index) => {
        const id = index + 1, name = `field-${id}`, content = `value-${id} ${"synthetic ".repeat(12)}`;
        return format === "hwpx" ? field(id, { name }, content) : control(id, { name, content });
      });
      const document = format === "hwpx" ? withHwpxFields(...items) : withDocxFields(items.join(""));
      const file = path.join(docs, `many-fields.${format}`);
      fs.writeFileSync(file, document.toBytes());
      fixtures.push({ file, format, sha256: hash(fs.readFileSync(file)) });
      const seen = [];
      let from = 1;
      for (let page = 0; page < 20; page += 1) {
        const text = complete(await offline.tool("list_fields", { path: file, from })).content[0].text;
        assert.ok(text.length < 24000);
        const selected = [...text.matchAll(/^#(\d+) /gm)].map(match => Number(match[1]));
        assert.equal(selected[0], from); seen.push(...selected);
        const next = text.match(/from: (\d+)/);
        if (!next) break;
        assert.equal(Number(next[1]), selected.at(-1) + 1); from = Number(next[1]);
      }
      assert.deepEqual(seen, Array.from({ length: 500 }, (_, index) => index + 1));
      const last = complete(await offline.tool("list_fields", { path: file, from: 498, to: 500 })).content[0].text;
      assert.deepEqual([...last.matchAll(/^#(\d+) /gm)].map(match => Number(match[1])), [498, 499, 500]);
      assert.ok(!complete(await offline.tool("fill_fields", { path: file, values: { "#500": "Final field populated" } })).isError);
      const copies = fs.readdirSync(docs).filter(name => name.startsWith("many-fields (AI 수정") && name.endsWith(`.${format}`));
      assert.equal(copies.length, 1);
      const copy = path.join(docs, copies[0]);
      const edited = complete(await offline.tool("list_fields", { path: copy, from: 500, to: 500 })).content[0].text;
      assert.match(edited, /#500 .*Final field populated/);
    }
  });
  await check("legacy negotiation and modern per-request results coexist on one process", async () => {
    const initialized = await offline.call("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "legacy-check", version: "1" } }, null);
    assert.equal(initialized.result.protocolVersion, "2025-11-25");
    assert.equal(initialized.result.resultType, undefined);
    assert.equal((await offline.call("tools/list", {}, null)).result.resultType, undefined);
    complete(await offline.call("tools/list"));
    assert.equal((await offline.call("initialize")).error?.code, -32601);
    await offline.call("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "batch-check", version: "1" } }, null);
    offline.child.stdin.write(`${JSON.stringify([{ jsonrpc: "2.0", id: "batch-a", method: "ping" }, { jsonrpc: "2.0", id: "batch-b", method: "ping" }])}\n`);
    await until(() => offline.messages.some(message => Array.isArray(message) && message.some(item => item.id === "batch-a")));
    offline.child.stdin.write(`${JSON.stringify([{ jsonrpc: "2.0", id: "modern-batch", method: "tools/call", params: { _meta: metadata(), name: "create_document", arguments: { title: "must-not-create", markdown: "Synthetic" } } }])}\n`);
    await offline.call("tools/list");
    assert.ok(offline.messages.some(message => message.error?.code === -32600 && !Object.hasOwn(message, "id")));
    assert.ok(!fs.readdirSync(docs).some(name => name.startsWith("must-not-create")));
  });
  await check("tool schemas reject coerced flags, invalid counts and nested values before changing existing copies", async () => {
    const beforeNames = fs.readdirSync(docs).sort();
    for (const { file, format } of fixtures.slice(0, 2)) {
      const copy = fs.readdirSync(docs).filter(name => name.startsWith("synthetic (AI 수정") && name.endsWith(`.${format}`))
        .map(name => path.join(docs, name)).find(candidate => FORMATS[format].load(fs.readFileSync(candidate)).text().includes("Explicit continuation"));
      assert.ok(copy);
      const beforeCopy = hash(fs.readFileSync(copy)), beforeOriginal = hash(fs.readFileSync(file));
      for (const meta of [metadata(), null]) for (const [name, args] of [
        ["format_text", { find: "Explicit", bold: "false" }],
        ["replace_text", { find: "Explicit", replace: "must-not-apply", all: "false" }],
        ["format_table", { table: 1.5, format: { bold: false } }],
        ["fill_fields", { values: { PRIVATE_SCHEMA_FIELD_NAME: false } }],
        ["create_document", { title: 17, markdown: "must-not-create" }],
        ["read_document", { max_chars: 255 }],
        ["undo_last_edit", { steps: 0 }],
      ]) {
        const response = await offline.tool(name, { path: copy, ...args }, meta);
        const result = meta ? complete(response) : response.result;
        assert.equal(response.error, undefined); assert.equal(result.isError, true);
        const text = result.content[0].text; assert.match(text, /도구 인자/); assert.ok(!text.includes("PRIVATE_SCHEMA_FIELD_NAME"));
        assert.equal(hash(fs.readFileSync(copy)), beforeCopy); assert.equal(hash(fs.readFileSync(file)), beforeOriginal);
        assert.deepEqual(fs.readdirSync(docs).sort(), beforeNames);
      }
    }
  });
  await check("subscriptions acknowledge independently, cancel silently and end on stdin EOF", async () => {
    for (const id of ["subscription-A", "subscription-B"]) offline.send({ id, method: "subscriptions/listen", params: { _meta: metadata(), notifications: { toolsListChanged: true, promptsListChanged: true } } });
    await until(() => offline.messages.filter(message => message.method === "notifications/subscriptions/acknowledged").length === 2);
    for (const id of ["subscription-A", "subscription-B"]) {
      const first = offline.messages.find(message => message.params?._meta?.["io.modelcontextprotocol/subscriptionId"] === id);
      assert.equal(first.method, "notifications/subscriptions/acknowledged"); assert.deepEqual(first.params.notifications, {});
    }
    offline.send({ method: "notifications/cancelled", params: { requestId: "subscription-A", _meta: { "io.modelcontextprotocol/clientCapabilities": {} } } });
    complete(await offline.call("tools/list"));
    assert.equal(offline.messages.some(message => message.id === "subscription-A"), false);
    await stop(offline);
    const ended = offline.messages.filter(message => message.method === "notifications/cancelled");
    assert.deepEqual(ended.map(message => message.params.requestId), ["subscription-B"]);
    assert.deepEqual(ended.map(message => message.params._meta?.["io.modelcontextprotocol/subscriptionId"]), ["subscription-B"]);
    assert.equal(offline.messages.some(message => message.id === "subscription-B"), false);
  });
  await check("modern cancellation stops permission progress and keeps other requests usable", async () => {
    const live = client({ live: true }), token = "modern-permission-progress";
    const request = live.begin("tools/call", { name: "request_folder_access", arguments: { path: outside } }, metadata({ progressToken: token }));
    await until(() => asked.length === 1);
    assert.ok(live.messages.some(message => message.method === "notifications/progress" && message.params.progressToken === token));
    complete(await live.call("tools/list"));
    request.cancel({ "io.modelcontextprotocol/protocolVersion": "2026-07-28" }); await request.promise;
    await until(() => asked[0].signal.aborted);
    const progressCount = live.messages.filter(message => message.method === "notifications/progress" && message.params.progressToken === token).length;
    complete(await live.call("tools/list"));
    assert.equal(live.messages.filter(message => message.method === "notifications/progress" && message.params.progressToken === token).length, progressCount);
    assert.equal(live.messages.some(message => message.id === request.id), false);
    assert.deepEqual(getFolders(), [docs]);
    await stop(live);
  });
  for (const fixture of fixtures) assert.equal(hash(fs.readFileSync(fixture.file)), fixture.sha256);
  assert.equal(hash(fs.readFileSync(entry)), runtimeIdentity.serverSha256);
  assert.equal(hash(packagedFile("desktop/mcp/protocol.cjs")), runtimeIdentity.protocolSha256);
  assert.equal(hash(packagedFile("desktop/mcp/docTools.mjs")), runtimeIdentity.docToolsSha256);
  if (packageDir) assert.equal(hash(fs.readFileSync(path.join(packageDir, "resources/app.asar"))), runtimeIdentity.asarSha256);
  const report = { runtime: packageDir ? "package" : "source", runtimeIdentity, checks, connections: clients.length, pass: true, checkedAt: new Date().toISOString() };
  if (option("report")) fs.writeFileSync(path.resolve(option("report")), JSON.stringify(report, null, 2));
} finally {
  for (const request of pending) clearTimeout(request.timer);
  for (const request of asked) request.resolve(false);
  for (const connection of clients) connection.lines.close();
  await Promise.all(clients.map(async ({ child }) => {
    if (child.exitCode === null && child.signalCode === null) { const exited = once(child, "exit"); child.kill(); await exited; }
  }));
  bridge.stop();
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
