// 실제 stdio/설치판 런타임을 사용한다. 앱의 폴더 허락 UI만 임시 bridge로 대체한다.
// 실제 사용자 설정·문서·모델 요청은 사용하지 않는다.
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

const require = createRequire(import.meta.url);
const { startBridge } = require("../desktop/main/aiBridge.cjs");
const { createFolderAccess } = require("../desktop/main/folderAccess.cjs");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arguments_ = process.argv.slice(2);
if (arguments_.length === 1 && arguments_[0] === "--help") {
  console.log("node scripts/mcp-connection-hardening-check.mjs [--package=.../win-unpacked] [--report=path]\nDefault: source Node stdio. --package runs the selected packaged executable with isolated temporary settings.");
  process.exit(0);
}
const seenOptions = new Set();
for (const argument of arguments_) {
  const match = argument.match(/^--(package|report)=(.+)$/);
  if (!match || seenOptions.has(match[1])) throw new Error(`Unknown or repeated option: ${argument}. Use --help.`);
  seenOptions.add(match[1]);
}
const option = (name) => process.argv.slice(2).find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const packageDir = option("package") && path.resolve(option("package"));
const runtime = packageDir ? path.join(packageDir, "wedocs.exe") : process.execPath;
const server = packageDir ? path.join(packageDir, "resources/app.asar.unpacked/desktop/mcp/server.cjs") : path.join(root, "desktop/mcp/server.cjs");
assert.ok(fs.existsSync(runtime), "MCP runtime exists");
assert.ok(fs.existsSync(server), "MCP entry exists");
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kodocs MCP "))); // macOS 소켓 경로 104바이트 안에 들게 짧게
const userData = path.join(temp, "사용자 설정"), docs = path.join(temp, "허락한 문서"), other = path.join(temp, "허락 밖");
for (const dir of [userData, docs, other]) fs.mkdirSync(dir);
const settings = path.join(userData, "settings.json");
const saveFolders = (folders) => fs.writeFileSync(settings, JSON.stringify({ aiFolders: folders }));
const getFolders = () => JSON.parse(fs.readFileSync(settings, "utf8")).aiFolders;
saveFolders([docs]);
const children = [], clients = [], pending = new Set(), asked = [];
const checkNames = [];
const digest = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const docToolsDigest = () => createHash("sha256").update(packageDir
  ? require("@electron/asar").extractFile(path.join(packageDir, "resources/app.asar"), path.join("desktop", "mcp", "docTools.mjs"))
  : fs.readFileSync(path.join(root, "desktop/mcp/docTools.mjs"))).digest("hex");
const runtimeIdentity = { serverSha256: digest(server), docToolsSha256: docToolsDigest(), ...(packageDir ? { asarSha256: digest(path.join(packageDir, "resources/app.asar")) } : {}) };
const serverVersions = new Set();
const until = async (predicate) => {
  const deadline = Date.now() + 15000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("MCP connection check timeout");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};
const access = createFolderAccess({
  getFolders, setFolders: saveFolders,
  ask: (request) => new Promise((resolve) => {
    const entry = { ...request, resolve };
    asked.push(entry);
    if (request.signal.aborted) resolve(false);
    else request.signal.addEventListener("abort", () => resolve(false), { once: true });
  }),
});
const bridge = startBridge({ userDataDir: userData, version: "connection-hardening-check", handlers: {
  ping: async () => ({}), list: async () => [],
  open: async ({ path: file }) => ({ tab: 1, title: path.basename(file) }),
  requestFolder: (params, { signal }) => access.request(params, { signal }),
  cancelFolderRequest: ({ folder, requestId }) => access.cancel(folder, requestId),
} });
const client = async ({ live = true } = {}) => {
  const child = spawn(runtime, [server, "--user-data", userData, ...(live ? [] : ["--no-live"])], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  children.push(child);
  const lines = readline.createInterface({ input: child.stdout }), requests = new Map(), messages = [];
  let id = 0, stderr = "";
  const fail = (error) => {
    for (const value of requests.values()) { clearTimeout(value.timer); pending.delete(value); value.reject(error); }
    requests.clear();
  };
  child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-4096); });
  child.on("error", fail);
  child.on("exit", (code) => fail(new Error(`MCP exit ${code}: ${stderr}`)));
  child.stdin.on("error", fail);
  lines.on("line", (line) => {
    let message;
    try { message = JSON.parse(line); }
    catch { fail(new Error("MCP stdout contains a non-protocol line")); return; }
    messages.push(message);
    const request = requests.get(message.id);
    if (!request) return;
    requests.delete(message.id); pending.delete(request); clearTimeout(request.timer);
    message.error ? request.reject(new Error(JSON.stringify(message.error))) : request.resolve(message.result);
  });
  const send = (message) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  const callWithId = (method, params = {}) => {
    const requestId = ++id;
    const promise = new Promise((resolve, reject) => {
      const request = { resolve, reject, timer: setTimeout(() => { requests.delete(requestId); pending.delete(request); reject(new Error(`MCP timeout: ${method} ${stderr}`)); }, 15000) };
      pending.add(request); requests.set(requestId, request);
      send({ id: requestId, method, params });
    });
    return { id: requestId, promise, cancel() { send({ method: "notifications/cancelled", params: { requestId } }); const request = requests.get(requestId); if (request) { clearTimeout(request.timer); pending.delete(request); requests.delete(requestId); request.resolve(null); } } };
  };
  const value = { child, lines, messages, call: (method, params) => callWithId(method, params).promise, callWithId, tool: (name, args = {}) => callWithId("tools/call", { name, arguments: args }).promise };
  clients.push(value);
  const result = await value.call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "wenote-connection-hardening", version: "1.0" } });
  assert.equal(result.serverInfo.name, "wedocs");
  serverVersions.add(result.serverInfo.version);
  send({ method: "notifications/initialized" });
  return value;
};
const check = async (name, run) => { await run(); checkNames.push(name); console.log(`PASS ${packageDir ? "package" : "source"}: ${name}`); };
try {
  await until(() => fs.existsSync(path.join(userData, "ai-session.json")));
  const fixtures = ["hwpx", "docx"].map((format) => {
    const file = path.join(docs, `원본 문서.${format}`), forbidden = path.join(other, `허락 밖 문서.${format}`);
    const document = FORMATS[format].createBlank({ title: "연결 검사" });
    FORMATS[format].fillBlank(document, "연결 원본 내용");
    fs.writeFileSync(file, document.toBytes()); fs.copyFileSync(file, forbidden);
    return { file, forbidden, digest: digest(file) };
  });
  const link = path.join(docs, "외부 정션");
  fs.symlinkSync(other, link, process.platform === "win32" ? "junction" : "dir");
  const all = await Promise.all(Array.from({ length: 6 }, () => client()));
  await check("six independent stdio connections and HWPX/DOCX reads", async () => {
    await Promise.all(all.map(async (connection, index) => {
      const tools = await connection.call("tools/list");
      assert.ok(tools.tools.some((tool) => tool.name === "read_document"));
      const read = await connection.tool("read_document", { path: fixtures[index % 2].file });
      assert.ok(!read.isError, JSON.stringify(read));
      assert.match(read.content[0].text, /연결 원본 내용/);
    }));
  });
  await check("outside paths and junctions denied without leaking document content", async () => {
    for (const fixture of fixtures) for (const file of [fixture.forbidden, path.join(link, path.basename(fixture.forbidden))]) {
      const result = await all[0].tool("read_document", { path: file });
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /request_folder_access/);
      assert.doesNotMatch(result.content[0].text, /연결 원본 내용/);
    }
    const output = path.join(other, "허락 없이 생성.hwpx");
    const denied = await all[0].tool("create_document", { path: output, markdown: "금지" });
    assert.equal(denied.isError, true);
    assert.equal(fs.existsSync(output), false);
  });
  await check("simultaneous new documents keep six distinct files", async () => {
    const results = await Promise.all(all.map((connection, index) => connection.tool("create_document", { title: "동시 문서", markdown: `연결 번호 ${index}` })));
    results.forEach((result) => assert.ok(!result.isError, JSON.stringify(result)));
    const files = fs.readdirSync(docs).filter((file) => /^동시 문서(?: \(\d+\))?\.hwpx$/.test(file));
    assert.equal(files.length, all.length);
    const contents = files.map((file) => FORMATS.hwpx.runCommand(FORMATS.hwpx.load(fs.readFileSync(path.join(docs, file))), "read_document", {}).text);
    for (let index = 0; index < all.length; index += 1) assert.equal(contents.filter((text) => text.includes(`연결 번호 ${index}`)).length, 1);
  });
  await check("cancel one folder request without canceling another connection", async () => {
    const first = all[0].callWithId("tools/call", { name: "request_folder_access", arguments: { path: other, reason: "첫 요청" } });
    await until(() => asked.length === 1);
    const second = all[1].callWithId("tools/call", { name: "request_folder_access", arguments: { path: other, reason: "두 번째 요청" } });
    await all[1].call("ping");
    first.cancel();
    await first.promise;
    await until(() => asked.length === 2);
    assert.equal(asked[0].signal.aborted, true);
    assert.equal(asked[1].signal.aborted, false);
    assert.deepEqual(getFolders(), [docs]);
    asked[1].resolve(true);
    const granted = await second.promise;
    assert.ok(!granted.isError, JSON.stringify(granted));
    assert.ok(getFolders().includes(other));
    assert.equal(all[0].messages.some((message) => message.id === first.id), false);
    const read = await all[1].tool("read_document", { path: fixtures[0].forbidden });
    assert.ok(!read.isError, JSON.stringify(read));
  });
  await check("four offline stdio clients edit long ASCII and Korean filenames, keep distinct copies and continue the same copies", async () => {
    const longFiles = [`${"a".repeat(245)}.hwpx`, `${"문서".repeat(40)}.hwpx`].map((name) => {
      const file = path.join(docs, name), document = FORMATS.hwpx.createBlank({ title: "긴 이름 검사" });
      FORMATS.hwpx.fillBlank(document, "긴 이름 원본");
      fs.writeFileSync(file, document.toBytes());
      const fixture = { file, digest: digest(file) }; fixtures.push(fixture); return fixture;
    });
    const offline = await Promise.all(Array.from({ length: 4 }, () => client({ live: false })));
    all.push(...offline);
    const edit = (continuing) => Promise.allSettled(offline.map((connection, index) => connection.tool("replace_text", {
      path: longFiles[index % 2].file, find: continuing ? `수정${index}` : "원본", replace: continuing ? `계속${index}` : `수정${index}`,
    })));
    for (const continuing of [false, true]) {
      for (const result of await edit(continuing)) {
        assert.equal(result.status, "fulfilled", result.reason?.message);
        assert.ok(!result.value.isError, result.value.content?.[0]?.text);
      }
      const outputs = fs.readdirSync(docs).filter((name) => / \(AI 수정(?: \d+)?\)\.hwpx$/.test(name));
      assert.equal(outputs.length, 4);
      const texts = outputs.map((name) => {
        assert.ok(name.length <= 255 && Buffer.byteLength(name, "utf8") <= 255 && name.isWellFormed());
        return FORMATS.hwpx.load(fs.readFileSync(path.join(docs, name))).text();
      });
      for (let index = 0; index < offline.length; index += 1) assert.equal(texts.filter(text => text.includes(`${continuing ? "계속" : "수정"}${index}`)).length, 1);
      for (const fixture of longFiles) assert.equal(digest(fixture.file), fixture.digest);
    }
  });
  await check("source bytes unchanged and stdin EOF exits normally", async () => {
    for (const fixture of fixtures) assert.equal(digest(fixture.file), fixture.digest);
    await Promise.all(all.map(async ({ child }) => {
      const stopped = once(child, "exit");
      child.stdin.end();
      const timer = setTimeout(() => child.kill(), 10000);
      try { const [code, signal] = await stopped; assert.equal(signal, null); assert.equal(code, 0); }
      finally { clearTimeout(timer); }
    }));
  });
  assert.equal(digest(server), runtimeIdentity.serverSha256, "MCP server remains unchanged during the checks");
  assert.equal(docToolsDigest(), runtimeIdentity.docToolsSha256, "MCP document tools remain unchanged during the checks");
  if (packageDir) assert.equal(digest(path.join(packageDir, "resources/app.asar")), runtimeIdentity.asarSha256, "packaged code remains unchanged during the checks");
  const report = { runtime: packageDir ? "package" : "source", runtimeIdentity, serverVersions: [...serverVersions], checks: checkNames, pass: true, checkedAt: new Date().toISOString() };
  if (option("report")) fs.writeFileSync(path.resolve(option("report")), JSON.stringify(report, null, 2));
} finally {
  for (const request of pending) clearTimeout(request.timer);
  asked.forEach((request) => request.resolve(false));
  clients.forEach(({ lines }) => lines.close());
  await Promise.all(children.map(async (child) => { if (child.exitCode === null && child.signalCode === null) { const stopped = once(child, "exit"); child.kill(); await stopped; } }));
  bridge.stop();
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
