// Real stdio clients, synthetic documents, and an optional real Electron renderer.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { makeTableReadingFixture } from "../tests/helpers/table-reading.mjs";

const repository = fileURLToPath(new URL("../", import.meta.url)), require = createRequire(import.meta.url);
const sha = value => crypto.createHash("sha256").update(value).digest("hex");
const sources = (appDir = repository) => Object.fromEntries(["desktop/common/tableReading.js", "desktop/common/commands.js", "desktop/hwpx/ops.js", "desktop/docx/ops.js", "desktop/mcp/server.cjs", "desktop/mcp/docTools.mjs"].map(file => [file, sha(fs.readFileSync(path.join(appDir, file)))]));
const harnessFiles = ["scripts/mcp-table-reading-check.mjs", "scripts/mcp-table-reading-check.cjs", "scripts/smoke-errors.cjs", "tests/helpers/table-reading.mjs"];
const harnessHashes = () => Object.fromEntries(harnessFiles.map(file => [file, sha(fs.readFileSync(path.join(repository, file)))]));
const sourceRuntime = () => ({ appDir: repository, server: path.join(repository, "desktop/mcp/server.cjs"), executable: process.execPath, packaged: false });

export const startTableReadingClient = ({ root, live, modern, runtime = sourceRuntime() }) => {
  const env = { ...process.env };
  if (process.versions.electron || runtime.packaged) env.ELECTRON_RUN_AS_NODE = "1";
  else delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(runtime.executable, [runtime.server, "--user-data", path.join(root, "user"), ...(live ? ["--app", runtime.appDir] : ["--no-live"])], { env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const pending = new Map(), lines = readline.createInterface({ input: child.stdout });
  const exited = new Promise(resolve => child.once("close", (code, signal) => resolve({ code, signal })));
  let serial = 0, protocolError = null;
  child.stderr.resume();
  const fail = error => { for (const item of pending.values()) { clearTimeout(item.timer); item.reject(error); } pending.clear(); };
  child.on("error", error => { protocolError = error.message; fail(error); });
  child.stdin.on("error", error => { protocolError = error.message; fail(error); });
  child.on("exit", code => fail(new Error(`MCP table client exited ${code}`)));
  lines.on("line", line => {
    let message; try { message = JSON.parse(line); } catch { protocolError = "MCP table client received non-JSON stdout"; fail(new Error(protocolError)); return; }
    const item = pending.get(message.id);
    if (item) { pending.delete(message.id); clearTimeout(item.timer); item.resolve(message); }
  });
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial, timer = setTimeout(() => { pending.delete(id); reject(new Error(`MCP table timeout: ${method}`)); }, 45000);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params: modern ? { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "wenote-table-reading-check", version: "1" } } } : params }) + "\n");
  });
  return {
    child,
    async ready() {
      const message = await request(modern ? "server/discover" : "initialize", modern ? {} : { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "wenote-table-reading-check", version: "1" } });
      assert.equal(message.error, undefined);
      if (modern) { assert.equal(message.result.resultType, "complete"); assert.ok(message.result.supportedVersions.includes("2026-07-28")); }
      else { assert.equal(message.result.protocolVersion, "2025-06-18"); child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n"); }
    },
    async tool(name, args) {
      const message = await request("tools/call", { name, arguments: args });
      assert.equal(message.error, undefined);
      if (message.result.isError === true) throw new Error(`MCP ${name}: ${String(message.result.content?.find(item => item.type === "text")?.text ?? "rejected the synthetic request").slice(0, 600)}`);
      if (modern) assert.equal(message.result.resultType, "complete");
      return message.result.content.filter(item => item.type === "text").map(item => item.text).join("\n");
    },
    async stop() {
      const unresolvedRequests = pending.size;
      if (child.exitCode === null && child.signalCode === null) child.stdin.end();
      let timer;
      const outcome = await Promise.race([exited, new Promise(resolve => { timer = setTimeout(() => resolve(null), 3000); })]).finally(() => clearTimeout(timer));
      if (!outcome) child.kill();
      const result = outcome ?? await exited;
      lines.close();
      return { ...result, unresolvedRequests, protocolError };
    },
  };
};

const readAll = async (client, file, args, expected) => {
  let offset = 0, pages = 0, maxReply = 0;
  const chunks = [];
  do {
    const reply = await client.tool("read_document", { path: file, ...args, offset });
    assert.ok(reply.length < 24000, "body and metadata fit below the MCP output cap");
    maxReply = Math.max(maxReply, reply.length);
    const at = reply.lastIndexOf("\n※ 표 읽기: table=");
    assert.ok(at >= 0, "table cursor metadata is present");
    const body = reply.slice(0, at), meta = reply.slice(at);
    const cursor = meta.match(/, offset=(\d+), next_offset=(null|\d+), 전체 길이=(\d+)\./);
    assert.ok(cursor);
    assert.equal(Number(cursor[1]), offset); assert.equal(Number(cursor[3]), expected.length);
    assert.ok(body.length <= (args.max_chars ?? 18000));
    assert.equal(/[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/u.test(body), false);
    chunks.push(body); pages += 1;
    const next = cursor[2] === "null" ? null : Number(cursor[2]);
    if (next !== null) { assert.equal(next, offset + body.length); assert.ok(next > offset); }
    offset = next;
  } while (offset !== null);
  const joined = chunks.join("");
  assert.equal(joined, expected, "real stdio pages reconstruct the whole selected table");
  return { pages, textChars: joined.length, textSha256: sha(joined), maxReplyChars: maxReply };
};

export const runTableReadingCheck = async ({ root, modern = false, onFixture = null, caseFilter = null, rows = 500, runtime = sourceRuntime() }) => {
  assert.ok(Number.isSafeInteger(rows) && rows >= 1 && rows <= 1000, "fixture rows must be 1..1000");
  const user = path.join(root, "user"), docs = path.join(root, "docs");
  fs.mkdirSync(user, { recursive: true }); fs.mkdirSync(docs, { recursive: true });
  fs.writeFileSync(path.join(user, "settings.json"), JSON.stringify({ aiFolders: [docs] }));
  const report = { startedAt: new Date().toISOString(), protocol: modern ? "2026-07-28" : "2025-06-18", live: !!onFixture, target: runtime.packaged ? "asar" : "source", rows,
    runtime: { node: process.versions.node, electron: process.versions.electron ?? null, platform: process.platform, arch: process.arch, stdioExecutable: runtime.executable, stdioEntry: runtime.server, application: runtime.appDir },
    sourceHashes: sources(runtime.appDir), fixtureSourceHashes: sources(), harnessHashes: harnessHashes(), checks: [], passed: false, limits: ["Exact total length requires traversing the selected table iterator for every page; CPU work is not bounded by max_chars.", "bufferedChars counts collector text fragments only. Parsed document models, paragraph text, and the joined output/metadata have separate allocations.", "max_chars is the body budget; metadata is separate. Observed total replies must remain below 24000 UTF-16 code units.", "Offsets apply to the same document and table/range/include_format conditions; after editing, restart with offset 0.", "Fixtures, expected table text and this checker are checkout-owned. Package mode runs stdio with the packaged exe while its asar UI uses the local Electron test host, not the normal packaged UI entry.", "Text/model/history and ZIP entry preservation do not establish visual layout equivalence or real OS IME coverage."] };
  const client = startTableReadingClient({ root, live: !!onFixture, modern, runtime });
  report.mcpPid = client.child.pid;
  try {
    await client.ready();
    for (const format of ["hwpx", "docx"]) for (const kind of ["tall", "long-cell", "nested", "nested-tall", "merged"]) {
      if (caseFilter && caseFilter !== `${format}:${kind}`) continue;
      report.activeFixture = { format, kind };
      const fixture = makeTableReadingFixture(format, kind, { rows }), { api, table, bytes } = fixture;
      const file = path.join(docs, `${format}-${kind}.${format}`), before = sha(bytes);
      fs.writeFileSync(file, bytes);
      const handle = await onFixture?.({ client, file, format, kind, fixture });
      try {
        const cleanBefore = await handle?.snapshot();
        const readonlyState = handle ? { cleanBefore } : null;
        if (handle) assert.equal(cleanBefore.dirty, false);
        const args = { table, max_chars: kind === "long-cell" ? 4095 : 18000 };
        const expected = api.ops.readTable(fixture.doc, args);
        const complete = await readAll(client, file, args, expected);
        const page = api.ops.readTablePage(fixture.doc, args);
        assert.ok(page.bufferedChars <= args.max_chars + 2);
        if (kind === "long-cell") assert.ok(expected.includes(fixture.longText));
        const targetedArgs = kind === "tall" || kind === "nested" || kind === "nested-tall" ? { table, row_from: Math.max(1, page.rowCount - 11), row_to: page.rowCount, include_format: true, max_chars: 4096 } : kind === "merged" ? { table, row_from: 3, row_to: 3, include_format: true, max_chars: 4096 } : { table, max_chars: 511 };
        const targeted = await readAll(client, file, targetedArgs, api.ops.readTable(fixture.doc, targetedArgs));
        if (handle) { readonlyState.cleanAfter = await handle.snapshot(); assert.deepEqual(readonlyState.cleanAfter, cleanBefore, "clean dirty/version/bytes/history preserved by reads"); }
        let dirty = null;
        if (handle) {
          const marker = kind === "long-cell" ? "LONG_CELL_START" : kind === "nested-tall" ? "INNER_0001" : kind === "nested" ? "OUTER_0001" : kind === "merged" ? "MERGED_ANCHOR" : "ROW_0001";
          const replacement = `DIRTY_${marker}`;
          await client.tool("replace_text", { path: file, find: marker, replace: replacement });
          const dirtyBefore = await handle.snapshot(); assert.equal(dirtyBefore.dirty, true); readonlyState.dirtyBefore = dirtyBefore;
          const changedDoc = api.load(bytes); api.run(changedDoc, "replace_text", { find: marker, replace: replacement });
          dirty = await readAll(client, file, args, api.ops.readTable(changedDoc, args));
          readonlyState.dirtyAfter = await handle.snapshot(); assert.deepEqual(readonlyState.dirtyAfter, dirtyBefore, "dirty/version/bytes/history preserved by reads");
          await client.tool("undo_last_edit", { path: file });
          await readAll(client, file, args, expected);
          readonlyState.extraUndo = await handle.extraUndo(); assert.equal(readonlyState.extraUndo, 0, "read calls add no undo step");
        }
        assert.equal(sha(fs.readFileSync(file)), before, "source file remains byte-identical");
        report.checks.push({ format, kind, tableRows: page.rowCount, complete, targeted, dirty, sourceFileSha256: before, sourceFileUnchanged: true, bufferedChars: page.bufferedChars, scannedLines: page.scannedLines, wholeLengthChars: page.totalChars, readonlyStatePreserved: !!handle, readonlyState });
        console.log(`PASS ${format} ${kind}: complete ${complete.pages} pages; original unchanged${handle ? "; clean/dirty/history preserved" : ""}`);
      } finally { await handle?.close(); }
    }
    assert.ok(report.checks.length > 0, "case filter must match a real fixture");
    assert.deepEqual(sources(runtime.appDir), report.sourceHashes);
    assert.deepEqual(sources(), report.fixtureSourceHashes);
    assert.deepEqual(harnessHashes(), report.harnessHashes);
    delete report.activeFixture;
    report.sourcesUnchanged = true;
    report.fixtureSourcesUnchanged = true; report.harnessUnchanged = true;
    report.passed = true;
  } catch (error) { report.error = error.stack; }
  finally { report.childExit = await client.stop(); report.endedAt = new Date().toISOString(); }
  if (report.childExit.code !== 0 || report.childExit.signal !== null || report.childExit.unresolvedRequests !== 0 || report.childExit.protocolError !== null) {
    report.passed = false; report.error ??= "The owned MCP child did not exit normally after EOF with no pending requests or protocol errors.";
  }
  return report;
};

/** Reads package entries with Windows-normalized paths; no UI or WASM starts. */
export const checkTableReadingStructure = packageDir => {
  const appDir = packageDir ? path.resolve(packageDir, "resources/app.asar") : repository;
  const runtime = packageDir ? { appDir, executable: path.resolve(packageDir, "wedocs.exe"), server: path.join(`${appDir}.unpacked`, "desktop/mcp/server.cjs"), packaged: true } : sourceRuntime();
  const structure = { mode: runtime.packaged ? "asar" : "source", uiHost: "local Electron with the selected application path", uiHostUsesPackagedExecutable: false,
    stdioUsesPackagedExecutable: runtime.packaged, harnessDirectory: repository, passed: false };
  const read = runtime.packaged ? relative => require("@electron/asar").extractFile(appDir, path.normalize(relative)) : relative => fs.readFileSync(path.join(appDir, relative));
  try {
    for (const file of [runtime.appDir, runtime.executable, runtime.server]) assert.ok(fs.existsSync(file), file);
    for (const relative of ["desktop/main/main.cjs", "desktop/main/aiRequests.cjs", "desktop/mcp/protocol.cjs", "desktop/mcp/docTools.mjs", "desktop/mcp/bridge.mjs", "desktop/formats.js", "desktop/common/tableReading.js", "dist-desktop/tabs.html"]) assert.ok(read(relative).length > 0, relative);
    assert.equal(sha(fs.readFileSync(runtime.server)), sha(read("desktop/mcp/server.cjs")), "selected stdio entry agrees with the application");
    const manifest = JSON.parse(read("dist-desktop/rhwp-studio/build.json")), vendor = JSON.parse(read("desktop/rhwp-core/build.json")), node = JSON.parse(read("node_modules/@rhwp/core/build.json"));
    assert.deepEqual(vendor, manifest.core, "vendor and Studio core manifests agree");
    assert.deepEqual(node, manifest.core, "Node and Studio core manifests agree");
    const coreVersion = manifest.core.coreVersion, wasmSha256 = manifest.core.hashes["rhwp_bg.wasm"];
    for (const prefix of ["desktop/rhwp-core", "node_modules/@rhwp/core"]) {
      assert.equal(JSON.parse(read(`${prefix}/package.json`)).version, coreVersion, `${prefix} version`);
      for (const file of ["rhwp.js", "rhwp_bg.wasm"]) assert.equal(sha(read(`${prefix}/${file}`)), manifest.core.hashes[file], `${prefix}/${file}`);
    }
    const studioWasm = Object.entries(manifest.hashes).filter(([file]) => /(?:^|\/)rhwp_bg(?:-[^/]+)?\.wasm$/.test(file));
    assert.ok(studioWasm.length > 0, "Studio has its selected core WASM");
    for (const [file, digest] of studioWasm) assert.equal(digest, wasmSha256, `Studio ${file} uses the same core`);
    for (const [file, digest] of Object.entries(manifest.hashes)) assert.equal(sha(read(`dist-desktop/rhwp-studio/${file}`)), digest, `Studio ${file}`);
    const html = read("dist-desktop/index.html"), entry = /<script[^>]+src="\.\/([^" ]+\.js)"/.exec(String(html));
    assert.ok(entry, "built renderer script"); const desktopScript = `dist-desktop/${entry[1]}`, bundle = read(desktopScript);
    assert.ok(String(bundle).includes("※ 표 읽기: table="), "renderer contains table cursor support");
    Object.assign(structure, { coreVersion, wasmSha256, verifiedStudioFiles: Object.keys(manifest.hashes).length, desktopScript,
      desktopIndexSha256: sha(html), desktopScriptSha256: sha(bundle), studioManifestSha256: sha(read("dist-desktop/rhwp-studio/build.json")),
      nodeManifestSha256: sha(read("node_modules/@rhwp/core/build.json")), vendorManifestSha256: sha(read("desktop/rhwp-core/build.json")), stdioEntrySha256: sha(fs.readFileSync(runtime.server)), passed: true });
  } catch (error) { structure.error = error.message; }
  return { runtime, structure };
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arguments_ = process.argv.slice(2), flags = new Set(["--help", "--modern", "--electron", "--check-structure"]);
  for (const arg of arguments_) if (!flags.has(arg) && !/^--(?:report|case|rows|package-dir)=.+$/.test(arg)) throw new Error(`Unknown option: ${arg}. Use --help.`);
  const option = name => arguments_.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  if (arguments_.includes("--help")) {
    console.log("node scripts/mcp-table-reading-check.mjs [--modern] [--rows=500] [--case=hwpx:tall] [--report=path] [--electron] [--package-dir=.../win-unpacked] [--check-structure]\nDefault: legacy offline stdio, 500 rows, all 10 HWPX/DOCX fixtures. --modern selects 2026-07-28. --electron tests actual clean/dirty editors. Package mode requires --electron and runs the packaged exe for stdio while a local Electron host loads the selected app.asar. Checker and fixture helpers stay in the checkout. --check-structure never launches a window.");
    process.exit(0);
  }
  const packageDir = option("package-dir");
  if (packageDir && !arguments_.includes("--electron") && !arguments_.includes("--check-structure")) throw new Error("--package-dir requires --electron or --check-structure.");
  const selected = arguments_.includes("--electron") || arguments_.includes("--check-structure") ? checkTableReadingStructure(packageDir) : null;
  if (arguments_.includes("--check-structure")) { console.log(JSON.stringify(selected.structure, null, 2)); process.exit(selected.structure.passed ? 0 : 1); }
  if (selected) assert.equal(selected.structure.passed, true, selected.structure.error);
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wenote-table-reading-")));
  const reportPath = option("report"), modern = arguments_.includes("--modern");
  const caseFilter = option("case") ?? null, rows = Number(option("rows") ?? "500");
  try {
    if (arguments_.includes("--electron")) {
      const env = { ...process.env, WENOTE_TABLE_READING_ROOT: root, WENOTE_TABLE_READING_APP: selected.runtime.appDir, WENOTE_TABLE_READING_SERVER: selected.runtime.server,
        WENOTE_TABLE_READING_RUNTIME: selected.runtime.executable, WENOTE_TABLE_READING_MODERN: modern ? "1" : "0", WENOTE_TABLE_READING_ROWS: String(rows), ...(caseFilter ? { WENOTE_TABLE_READING_CASE: caseFilter } : {}), ...(reportPath ? { WENOTE_TABLE_READING_REPORT: path.resolve(reportPath) } : {}) };
      delete env.ELECTRON_RUN_AS_NODE; delete env.WEDOCS_DEV_URL;
      const child = spawn(require("electron"), [path.join(repository, "scripts/mcp-table-reading-check.cjs")], { env, windowsHide: true, stdio: "inherit" });
      const watchdog = setTimeout(() => { console.error("Electron table check exceeded 5 minutes"); child.kill(); }, 300000);
      try { process.exitCode = await new Promise(resolve => { child.once("error", () => resolve(1)); child.once("exit", code => resolve(code ?? 1)); }); }
      finally { clearTimeout(watchdog); }
    } else {
      const report = await runTableReadingCheck({ root, modern, caseFilter, rows });
      if (reportPath) { fs.mkdirSync(path.dirname(path.resolve(reportPath)), { recursive: true }); fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n"); }
      if (!report.passed) { console.error(report.error); process.exitCode = 1; }
    }
  } finally {
    assert.ok(root.startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
