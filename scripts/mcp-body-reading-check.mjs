// Actual stdio, synthetic HWPX/DOCX files, no application or model launch.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { FORMATS } from "../desktop/formats.js";
import { makeBodyReadingFixture, parseBodyReadingPage } from "../tests/helpers/body-reading.mjs";

const repository = fileURLToPath(new URL("../", import.meta.url)), require = createRequire(import.meta.url);
const sha = value => createHash("sha256").update(value).digest("hex");
const sourceFiles = ["desktop/common/bodyReading.js", "desktop/common/commands.js", "desktop/common/tableReading.js", "desktop/common/xmlText.js", "desktop/hwpx/ops.js", "desktop/docx/ops.js", "desktop/mcp/server.cjs", "desktop/mcp/protocol.cjs", "desktop/mcp/docTools.mjs"];
const fingerprints = (appDir = repository) => Object.fromEntries(sourceFiles.map(file => [file, sha(fs.readFileSync(path.join(appDir, file)))]));

const startClient = ({ root, modern, runtime, live }) => {
  const env = { ...process.env };
  if (process.versions.electron || runtime.packaged) env.ELECTRON_RUN_AS_NODE = "1";
  else delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(runtime.executable, [runtime.server, "--user-data", path.join(root, "user"), ...(live ? ["--app", runtime.appDir] : ["--no-live"])], { env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const pending = new Map(), lines = readline.createInterface({ input: child.stdout }); let serial = 0, stderr = "", protocolError = null;
  const fail = error => { for (const value of pending.values()) { clearTimeout(value.timer); value.reject(error); } pending.clear(); };
  child.stderr.on("data", chunk => { stderr = `${stderr}${chunk}`.slice(-1200); });
  child.on("error", error => { protocolError = error.message; fail(error); });
  child.stdin.on("error", error => { protocolError = error.message; fail(error); });
  const exited = new Promise(resolve => child.once("close", (code, signal) => { fail(new Error(`MCP body client exited ${code}: ${stderr}`)); lines.close(); resolve({ code, signal }); }));
  lines.on("line", line => {
    let message; try { message = JSON.parse(line); } catch { protocolError = "MCP body client received non-JSON stdout"; fail(new Error(protocolError)); return; }
    const value = pending.get(message.id);
    if (value) { clearTimeout(value.timer); pending.delete(message.id); value.resolve(message); }
  });
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial, timer = setTimeout(() => { pending.delete(id); reject(new Error(`MCP body timeout: ${method}`)); }, live ? 45000 : 15000);
    pending.set(id, { resolve, reject, timer });
    if (modern) params = { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "wenote-body-reading-check", version: "1" } } };
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
  return { child,
    async ready() {
      const response = await request(modern ? "server/discover" : "initialize", modern ? {} : { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "wenote-body-reading-check", version: "1" } });
      assert.equal(response.error, undefined);
      if (modern) assert.equal(response.result.resultType, "complete");
      else child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    },
    async tool(name, args, { error = false } = {}) {
      const response = await request("tools/call", { name, arguments: args }); assert.equal(response.error, undefined);
      if (modern) assert.equal(response.result.resultType, "complete");
      assert.equal(!!response.result.isError, error, String(response.result.content?.[0]?.text).slice(0, 300));
      return response.result.content.filter(item => item.type === "text").map(item => item.text).join("\n");
    },
    async stop() {
      const unresolved = pending.size;
      if (child.exitCode === null && child.signalCode === null) child.stdin.end();
      let timer;
      const first = await Promise.race([exited, new Promise(resolve => { timer = setTimeout(() => resolve(null), 3000); })]).finally(() => clearTimeout(timer));
      if (!first) child.kill();
      return { ...(first ?? await exited), unresolvedRequests: unresolved, protocolError };
    },
  };
};

const nextArgs = page => {
  const line = page.meta.split("\n").find(value => value.startsWith("이어서 읽기: 같은 path에 "));
  assert.ok(line); return JSON.parse(line.slice("이어서 읽기: 같은 path에 ".length, -"을 주세요.".length));
};
const readAll = async (client, file, initial, expected) => {
  const chunks = []; let args = initial, offset = 0, pages = 0, maxReply = 0, firstBodyLength = null;
  do {
    const response = await client.tool("read_document", { path: file, ...args }), page = parseBodyReadingPage(response);
    const maxChars = args.max_chars ?? 18000;
    assert.equal(page.offset, offset); assert.equal(page.totalChars, expected.length);
    assert.equal(page.from, initial.from ?? 1); assert.equal(page.to, initial.to ?? null);
    assert.ok(page.text.length <= maxChars);
    assert.equal(page.text, expected.slice(offset, offset + page.text.length));
    if (firstBodyLength === null) firstBodyLength = page.text.length;
    maxReply = Math.max(maxReply, response.length); chunks.push(page.text); pages++;
    if (page.nextOffset === null) { assert.match(page.meta, /본문을 끝까지 읽었어요/); break; }
    assert.ok(page.nextOffset > offset); assert.equal(page.nextOffset, offset + page.text.length);
    args = nextArgs(page);
    assert.equal(args.from, initial.from, "생략한 from도 다음 요청에서 생략한다");
    assert.equal(args.to, initial.to, "생략한 to도 다음 요청에서 생략한다");
    assert.equal(args.max_chars, maxChars);
    offset = page.nextOffset; assert.equal(args.offset, offset);
    assert.ok(pages < 1000, "cursor must advance");
  } while (true);
  const result = chunks.join(""); assert.equal(result, expected);
  return { pages, totalChars: result.length, sha256: sha(result), firstBodyLength, maxReply };
};

export const runBodyReadingCheck = async ({ root, modern = false, onFixture = null, formats = ["hwpx", "docx"], runtime = { appDir: repository, executable: process.execPath, server: path.join(repository, "desktop/mcp/server.cjs"), packaged: false } }) => {
  fs.mkdirSync(path.join(root, "user"), { recursive: true }); fs.mkdirSync(path.join(root, "docs"), { recursive: true });
  fs.writeFileSync(path.join(root, "user/settings.json"), JSON.stringify({ aiFolders: [path.join(root, "docs")] }));
  const report = { startedAt: new Date().toISOString(), protocol: modern ? "2026-07-28" : "2025-06-18", mode: onFixture ? "actual Electron + stdio" : "Node stdio --no-live", target: runtime.packaged ? "asar" : "source", node: process.version, sourceHashes: fingerprints(runtime.appDir), checks: [], passed: false,
    limits: [onFixture ? "Single-paragraph fixtures use actual clean/dirty Electron editors. Additional block-range/empty-group fixtures remain offline; image/table rendering is covered separately." : "Synthetic fixtures and actual stdio only; Electron/native UI layout is not exercised.", "The engine builds the complete selected body display string on each request; max_chars bounds returned body text, not parsing time or model memory.", "Body offsets refer to the same from/to display range after empty-paragraph grouping; table cell summaries still require table reading for full cell content.", "Fixtures and expected text are generated independently by the checkout's Node format engines, including when the UI and stdio use a selected app.asar."] };
  const client = startClient({ root, modern, runtime, live: !!onFixture });
  try {
    await client.ready();
    for (const format of formats) {
      report.activeFormat = format;
      const fixture = makeBodyReadingFixture(format), file = path.join(root, "docs", `single.${format}`), sourceHash = sha(fixture.bytes);
      fs.writeFileSync(file, fixture.bytes);
      let handle, auto, explicit, budgetOnly, readonly = null;
      const invalid = [{ offset: -1 }, { offset: null }, { offset: fixture.full.length + 1 }, { max_chars: 255 }, { max_chars: 18001 }, { row_from: 1 }, { row_to: 1 }, { from: 2, to: 1, offset: 0 }];
      try {
      handle = await onFixture?.({ client, file, format, fixture });
      const cleanBefore = await handle?.snapshot();
      if (handle) { assert.equal(cleanBefore.dirty, false); readonly = { cleanBefore }; }
      auto = await readAll(client, file, {}, fixture.full);
      assert.equal(auto.firstBodyLength, 17999);
      explicit = await readAll(client, file, { from: 1, to: 1, offset: 0, max_chars: 511 }, fixture.full);
      budgetOnly = await readAll(client, file, { from: 1, to: 1, max_chars: 4095 }, fixture.full);
      const middle = await client.tool("read_document", { path: file, offset: 18000 }, { error: true }); assert.match(middle, /글자 중간/);
      for (const args of invalid) await client.tool("read_document", { path: file, ...args }, { error: true });
      const end = parseBodyReadingPage(await client.tool("read_document", { path: file, offset: fixture.full.length, max_chars: 256 }));
      assert.equal(end.text, ""); assert.equal(end.nextOffset, null);
      const found = await client.tool("find_text", { path: file, query: fixture.tail }); assert.ok(found.includes(fixture.tail));
      if (handle) {
        readonly.cleanAfter = await handle.snapshot(); assert.deepEqual(readonly.cleanAfter, cleanBefore, "clean model/native/history/all ZIP entries stay unchanged");
        assert.equal(await handle.undo(), 0, "clean read calls add no Undo step");
        const prefix = "직접입력😀e\u0301 "; await handle.manualDirty(prefix);
        const expectedDoc = FORMATS[format].load(fixture.bytes);
        FORMATS[format].runCommand(expectedDoc, "replace_text", { find: "단일 본문 머리", replace: `${prefix}단일 본문 머리` });
        const expectedDirty = fixture.api.readDocument(expectedDoc, { maxChars: Infinity });
        readonly.dirtyBefore = await handle.snapshot(); assert.equal(readonly.dirtyBefore.dirty, true);
        readonly.dirtyReading = await readAll(client, file, { offset: 0, max_chars: 4096 }, expectedDirty);
        readonly.dirtyAfter = await handle.snapshot(); assert.deepEqual(readonly.dirtyAfter, readonly.dirtyBefore, "dirty model/native/history/all ZIP entries stay unchanged");
        assert.match(await client.tool("undo_last_edit", { path: file }), /^1번/); assert.equal(await handle.text(), fixture.body);
        readonly.redoAvailableBefore = await handle.snapshot();
        readonly.undoReading = await readAll(client, file, { offset: 0, max_chars: 4096 }, fixture.full);
        readonly.redoAvailableAfter = await handle.snapshot(); assert.deepEqual(readonly.redoAvailableAfter, readonly.redoAvailableBefore, "reading preserves native/PM redo and every ZIP entry");
        assert.equal(await handle.undo(), 0, "reads add no extra history step");
        assert.equal(!!(await handle.redo()), true); assert.equal(await handle.text(), `${prefix}${fixture.body}`);
        readonly.redoneBefore = await handle.snapshot();
        readonly.redoReading = await readAll(client, file, { offset: 0, max_chars: 4096 }, expectedDirty);
        readonly.redoneAfter = await handle.snapshot(); assert.deepEqual(readonly.redoneAfter, readonly.redoneBefore);
        assert.match(await client.tool("undo_last_edit", { path: file }), /^1번/); assert.equal(await handle.text(), fixture.body);
      }
      } finally { await handle?.close(); }

      // Empty paragraph grouping precedes cursor addressing. A separate range
      // proves cursor continuation never imports the following outside block.
      const rangeDoc = FORMATS[format].createBlank();
      FORMATS[format].fillBlank(rangeDoc, "EMPTY1\n\nEMPTY2\n\nEMPTY3\n\nSELECTED\n\nOUTSIDE_RANGE");
      for (let block = 1; block <= 3; block++) FORMATS[format].runCommand(rangeDoc, "set_paragraph_text", { block, text: "" });
      FORMATS[format].runCommand(rangeDoc, "set_paragraph_text", { block: 4, text: fixture.body });
      const rangeFile = path.join(root, "docs", `range.${format}`), rangeBytes = rangeDoc.toBytes(), rangeHash = sha(rangeBytes);
      fs.writeFileSync(rangeFile, rangeBytes);
      const fullRange = fixture.api.readDocument(rangeDoc, { from: 4, to: 4, maxChars: Infinity });
      const range = await readAll(client, rangeFile, { from: 4, to: 4, max_chars: 4096 }, fullRange);
      assert.ok(!fullRange.includes("OUTSIDE_RANGE"));
      const allRangeRaw = fixture.api.readDocument(rangeDoc, { maxChars: Infinity });
      const groupedExpected = allRangeRaw.replace("[1] (빈 문단)\n[2] (빈 문단)\n[3] (빈 문단)", "[1~3] (빈 문단 3개)");
      assert.notEqual(groupedExpected, allRangeRaw);
      const grouped = await readAll(client, rangeFile, { offset: 0, max_chars: 4096 }, groupedExpected);
      const short = await client.tool("read_document", { path: rangeFile, from: 5 }); assert.equal(short, "[5] OUTSIDE_RANGE");
      const defaults = await client.tool("read_document", { path: rangeFile });
      assert.equal(defaults, "[1~3] (빈 문단 3개)\n… 길어서 블록 1~3까지만 보여요 (전체 5블록). 이어서 읽으려면 from: 4을 주세요.");
      assert.equal(sha(fs.readFileSync(file)), sourceHash); assert.equal(sha(fs.readFileSync(rangeFile)), rangeHash);
      report.checks.push({ format, bodyChars: fixture.body.length, formattedChars: fixture.full.length, runs: fixture.runs, paragraphBreaks: (fixture.body.match(/\n/g) || []).length, auto, explicit, budgetOnly, range, grouped,
        rejectedRequests: invalid.length + 1, endCursorNull: true, defaultShortAndBlockBoundaryPreserved: true, sourceSha256: sourceHash, rangeSourceSha256: rangeHash, sourceFilesUnchanged: true, readonlyState: readonly });
    }
    assert.deepEqual(fingerprints(runtime.appDir), report.sourceHashes); report.sourceHashesUnchanged = true; delete report.activeFormat; report.passed = true;
  } catch (error) { report.error = error.stack || String(error); }
  finally { report.childExit = await client.stop(); report.endedAt = new Date().toISOString(); }
  if (report.childExit.code !== 0 || report.childExit.signal !== null || report.childExit.unresolvedRequests !== 0 || report.childExit.protocolError !== null) { report.passed = false; report.error ??= "MCP child did not exit normally with no pending requests or protocol errors."; }
  return report;
};

export const checkBodyReadingStructure = packageDir => {
  const appDir = packageDir ? path.resolve(packageDir, "resources/app.asar") : repository;
  const runtime = { appDir, packaged: !!packageDir, executable: packageDir ? path.resolve(packageDir, "wedocs.exe") : process.execPath,
    server: path.join(packageDir ? `${appDir}.unpacked` : appDir, "desktop/mcp/server.cjs") };
  const read = packageDir ? relative => require("@electron/asar").extractFile(appDir, path.normalize(relative)) : relative => fs.readFileSync(path.join(appDir, relative));
  const structure = { mode: packageDir ? "asar" : "source", uiHost: "local Electron with the selected app path; not the normal packaged UI entry", stdioUsesPackagedExecutable: !!packageDir, passed: false };
  try {
    assert.ok(fs.existsSync(runtime.appDir)); assert.ok(fs.existsSync(runtime.executable)); assert.ok(fs.existsSync(runtime.server));
    for (const relative of ["desktop/main/main.cjs", "desktop/main/aiRequests.cjs", "desktop/formats.js", "desktop/common/bodyReading.js", "desktop/common/xmlText.js", "desktop/mcp/docTools.mjs", "desktop/mcp/protocol.cjs", "dist-desktop/tabs.html"]) assert.ok(read(relative).length > 0, relative);
    const manifest = JSON.parse(read("dist-desktop/rhwp-studio/build.json"));
    structure.coreVersion = manifest.core.coreVersion; structure.wasmSha256 = manifest.core.hashes["rhwp_bg.wasm"];
    for (const relative of ["desktop/rhwp-core/rhwp_bg.wasm", "node_modules/@rhwp/core/rhwp_bg.wasm"]) assert.equal(sha(read(relative)), structure.wasmSha256, relative);
    for (const [relative, digest] of Object.entries(manifest.hashes)) assert.equal(sha(read(`dist-desktop/rhwp-studio/${relative}`)), digest, relative);
    structure.verifiedStudioFiles = Object.keys(manifest.hashes).length;
    structure.studioManifestSha256 = sha(read("dist-desktop/rhwp-studio/build.json"));
    const html = read("dist-desktop/index.html"), script = /<script[^>]+src="\.\/([^" ]+\.js)"/.exec(String(html));
    assert.ok(script, "built renderer script"); structure.desktopScript = `dist-desktop/${script[1]}`;
    const bundle = read(structure.desktopScript); structure.desktopIndexSha256 = sha(html); structure.desktopScriptSha256 = sha(bundle);
    structure.rendererContainsBodyCursor = String(bundle).includes("※ 본문 읽기: from=");
    assert.ok(structure.rendererContainsBodyCursor, "Renderer lacks body cursor. Rebuild desktop before actual UI checks.");
    structure.passed = true;
  } catch (error) { structure.error = error.message; }
  return { runtime, structure };
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), allowed = new Set(["--help", "--modern", "--legacy", "--electron", "--check-structure"]);
  for (const arg of args) if (!allowed.has(arg) && !/^--(?:report|package-dir|format)=.+$/.test(arg)) throw new Error(`Unknown option: ${arg}. Use --help.`);
  if (args.includes("--modern") && args.includes("--legacy")) throw new Error("Choose --modern or --legacy, or omit both for both protocols.");
  const option = name => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const formats = option("format") ? [option("format")] : ["hwpx", "docx"];
  assert.ok(formats.every(format => ["hwpx", "docx"].includes(format)), "--format must be hwpx or docx.");
  if (args.includes("--help")) {
    console.log("node scripts/mcp-body-reading-check.mjs [--modern|--legacy] [--report=path] [--format=hwpx|docx] [--electron] [--package-dir=.../win-unpacked] [--check-structure]\nDefault: both protocols and both formats; isolated settings/files; no application launch. --electron uses actual clean/dirty editors after npm run build. Package mode requires --electron and uses the packaged exe for stdio with the selected app.asar UI in a local Electron host. --check-structure never launches a window.");
  } else {
    const packageDir = option("package-dir");
    if (packageDir && !args.includes("--electron") && !args.includes("--check-structure")) throw new Error("--package-dir requires --electron (or --check-structure).");
    const selected = args.includes("--electron") || args.includes("--check-structure") ? checkBodyReadingStructure(packageDir) : null;
    if (args.includes("--check-structure")) { console.log(JSON.stringify(selected.structure, null, 2)); if (!selected.structure.passed) process.exitCode = 1; }
    else {
      if (selected) assert.equal(selected.structure.passed, true, selected.structure.error);
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wenote-body-reading-")));
      const reportPath = option("report"), runs = [];
      try {
        const protocols = args.includes("--modern") ? [true] : args.includes("--legacy") ? [false] : [false, true];
        if (args.includes("--electron")) {
          const env = { ...process.env, WENOTE_BODY_READING_ROOT: root, WENOTE_BODY_READING_APP: selected.runtime.appDir, WENOTE_BODY_READING_SERVER: selected.runtime.server,
            WENOTE_BODY_READING_RUNTIME: selected.runtime.executable, WENOTE_BODY_READING_OPTIONS: JSON.stringify({ protocols, formats }),
            ...(reportPath ? { WENOTE_BODY_READING_REPORT: path.resolve(reportPath) } : {}) };
          delete env.ELECTRON_RUN_AS_NODE; delete env.WEDOCS_DEV_URL;
          const child = spawn(require("electron"), [path.join(repository, "scripts/mcp-body-reading-check.cjs")], { env, windowsHide: true, stdio: "inherit" });
          const watchdog = setTimeout(() => { console.error("MCP body Electron host exceeded 5 minutes."); child.kill(); }, 300000);
          try { process.exitCode = await new Promise(resolve => { child.once("error", error => { console.error(error); resolve(1); }); child.once("exit", code => resolve(code ?? 1)); }); }
          finally { clearTimeout(watchdog); }
        } else {
          for (const modern of protocols) runs.push(await runBodyReadingCheck({ root: path.join(root, modern ? "modern" : "legacy"), modern, formats }));
          const report = { passed: runs.every(run => run.passed), runs };
          if (reportPath) { fs.mkdirSync(path.dirname(path.resolve(reportPath)), { recursive: true }); fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`); }
          for (const run of runs) console.log(`${run.passed ? "PASS" : "FAIL"} ${run.protocol}: ${run.checks.length}/${formats.length} formats; stdio child ${run.childExit.code}${run.error ? `; ${run.error}` : ""}`);
          if (!report.passed) process.exitCode = 1;
        }
      } finally {
        assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir())); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    }
  }
}
