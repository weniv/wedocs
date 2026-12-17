// 실제 로컬 HWPX의 임시 사본만 사용한다. 원본 이름·본문·필드 값은 보고하지 않는다.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url), electron = require("electron");
const repo = fileURLToPath(new URL("../", import.meta.url));
const option = (key) => process.argv.find(arg => arg.startsWith(`--${key}=`))?.slice(key.length + 3);
const hash = value => createHash("sha256").update(value).digest("hex");
const fileHash = async file => { const digest = createHash("sha256"); for await (const chunk of fs.createReadStream(file)) digest.update(chunk); return digest.digest("hex"); };

if (typeof electron === "string") {
  if (!option("file")) throw new Error("--file=<로컬 HWPX>가 필요해요. 원본은 읽기만 합니다.");
  const source = path.resolve(option("file"));
  assert.equal(path.extname(source).toLowerCase(), ".hwpx");
  const before = await fileHash(source), temp = fs.mkdtempSync(path.join(os.tmpdir(), "wenote-mcp-large-"));
  const reportFile = path.resolve(option("report") || "scratch/mcp-large-document-check.json");
  let code = 1;
  try {
    fs.copyFileSync(source, path.join(temp, "source.hwpx"));
    const env = { ...process.env, WENOTE_MCP_LARGE_ROOT: temp, WENOTE_MCP_LARGE_NODE: process.execPath };
    delete env.ELECTRON_RUN_AS_NODE; delete env.WEDOCS_DEV_URL;
    const child = spawn(electron, [fileURLToPath(import.meta.url)], { env, windowsHide: true, stdio: "inherit" });
    const watchdog = setTimeout(() => child.kill(), 600000);
    try { code = await new Promise(resolve => { child.once("error", () => resolve(1)); child.once("exit", value => resolve(value ?? 1)); }); }
    finally { clearTimeout(watchdog); }
    const originalUnchanged = before === await fileHash(source);
    const childReport = path.join(temp, "report.json");
    const report = fs.existsSync(childReport) ? JSON.parse(fs.readFileSync(childReport, "utf8")) : { ok: false, stage: "process", errorType: "IncompleteReport" };
    report.originalUnchanged = originalUnchanged;
    fs.mkdirSync(path.dirname(reportFile), { recursive: true });
    fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + "\n");
    if (!originalUnchanged) code = 1;
    console.log(JSON.stringify({ ok: report.ok, originalUnchanged, stage: report.stage, durationMs: report.durationMs }));
  } finally {
    assert.equal(path.dirname(path.resolve(temp)), path.resolve(os.tmpdir()));
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  process.exitCode = code;
} else {
  const { app, dialog, webContents, BrowserWindow } = electron;
  const temp = process.env.WENOTE_MCP_LARGE_ROOT;
  if (!temp) throw new Error("Run node scripts/mcp-large-document-check.mjs --file=...");
  const userData = path.join(temp, "user"), docs = path.join(temp, "docs");
  fs.mkdirSync(userData); fs.mkdirSync(docs);
  fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ aiFolders: [docs] }));
  process.env.WEDOCS_USER_DATA = userData; process.env.WEDOCS_SMOKE = "1";
  app.setPath("userData", userData); app.setAppPath(repo);
  app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
  dialog.showMessageBox = async () => ({ response: 1 });
  dialog.showSaveDialog = async () => ({ canceled: true });
  require(path.join(repo, "desktop/main/main.cjs"));
  void (async () => {
    const report = { ok: false, startedAt: new Date().toISOString(), checks: [], memoryUnits: "kB as reported by Electron app.getAppMetrics" };
    const started = Date.now(), pending = new Map();
    let stage = "prepare", mcp, lines;
    const mark = (name, detail = {}) => { report.checks.push({ name, ...detail }); console.log(`PASS large MCP: ${name}`); };
    const waitFor = async (read, timeout = 120000) => {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) { const value = await read().catch(() => null); if (value) return value; await new Promise(resolve => setTimeout(resolve, 50)); }
      throw new Error("DocumentWaitTimeout");
    };
    try {
      const { HwpxDocument } = await import(pathToFileURL(path.join(repo, "desktop/hwpx/package.js")));
      const { listFields } = await import(pathToFileURL(path.join(repo, "desktop/hwpx/ops.js")));
      const { parseXml } = await import(pathToFileURL(path.join(repo, "desktop/common/xml.js")));
      const { field } = await import(pathToFileURL(path.join(repo, "tests/helpers/document-fields.mjs")));
      const source = path.join(temp, "source.hwpx"), file = path.join(docs, "large-form.hwpx"), saved = path.join(docs, "saved-form.hwpx");
      const doc = HwpxDocument.load(fs.readFileSync(source)), originalFields = listFields(doc);
      const originalFieldInfo = hash(JSON.stringify(originalFields.map(({ type, name, direction, text }) => ({ type, name, direction, text }))));
      const rawFields = document => {
        const records = [];
        const visit = node => {
          if (!node || typeof node !== "object") return;
          if (node.name?.split(":").at(-1) === "fieldBegin") records.push({ id: node.attrs.id, attrs: Object.fromEntries(Object.entries(node.attrs).filter(([key]) => !["id", "fieldid"].includes(key)).sort(([a], [b]) => a.localeCompare(b))) });
          for (const child of node.children || []) visit(child);
        };
        for (const section of document.sections) visit(section.xml.root);
        return records;
      };
      const originalRaw = rawFields(doc), originalRawHash = hash(JSON.stringify(originalRaw));
      const binary = document => [...document.binData.values()].map(entry => hash(document.files.get(entry.path))).sort();
      const originalBinary = hash(JSON.stringify(binary(doc)));
      const ids = new Set(originalFields.map(item => String(item.id))), synthetic = [];
      let id = 900000000;
      for (let index = 1; index <= 83; index += 1) {
        while (ids.has(String(id))) id += 1;
        ids.add(String(id)); const name = `MCP-LARGE-${String(index).padStart(3, "0")}`;
        synthetic.push({ id: String(id), name, value: `VALUE-${index}-😀` });
        doc.sections.at(-1).xml.root.children.push(parseXml(`<hp:p id="${id + 1000}" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">${field(id, { name }, "PENDING")}</hp:run></hp:p>`).root);
        id += 1;
      }
      const inputFields = listFields(doc), inputHash = hash(JSON.stringify(inputFields.map(({ type, name, direction, text }) => ({ type, name, direction, text }))));
      fs.writeFileSync(file, doc.toBytes());
      const inputFileHash = await fileHash(file);
      report.sourceBytes = fs.statSync(source).size; report.sourceFields = originalFields.length; report.totalFields = inputFields.length; report.syntheticFields = synthetic.length; report.binaryAssets = doc.binData.size;
      report.provenance = { harnessSha256: hash(fs.readFileSync(fileURLToPath(import.meta.url))), docToolsSha256: hash(fs.readFileSync(path.join(repo, "desktop/mcp/docTools.mjs"))), coreManifestSha256: hash(fs.readFileSync(path.join(repo, "desktop/rhwp-core/build.json"))), studioManifestSha256: hash(fs.readFileSync(path.join(repo, "desktop/rhwp-studio/build.json"))), desktopIndexSha256: hash(fs.readFileSync(path.join(repo, "dist-desktop/index.html"))) };
      stage = "startup"; await app.whenReady();
      await waitFor(async () => fs.existsSync(path.join(userData, "ai-session.json")));
      mcp = spawn(process.env.WENOTE_MCP_LARGE_NODE, [path.join(repo, "desktop/mcp/server.cjs"), "--user-data", userData], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      mcp.stderr.resume(); lines = readline.createInterface({ input: mcp.stdout });
      lines.on("line", line => { const message = JSON.parse(line), request = pending.get(message.id); if (request) { pending.delete(message.id); clearTimeout(request.timer); request.resolve(message); } });
      mcp.once("exit", () => { for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error("McpExited")); } pending.clear(); });
      let serial = 0;
      const call = (method, params) => new Promise((resolve, reject) => { const id = ++serial, timer = setTimeout(() => { pending.delete(id); reject(new Error("McpTimeout")); }, 180000); pending.set(id, { timer, resolve, reject }); mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
      const tool = async (name, args, expectError = false) => { const response = await call("tools/call", { name, arguments: args }); assert.equal(response.error, undefined, "MCP protocol error (contents withheld)"); assert.equal(!!response.result?.isError, expectError, `${name} result (contents withheld)`); return response.result.content[0].text; };
      await call("initialize", { protocolVersion: "2025-06-18" });
      mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
      stage = "open"; await tool("open_document", { path: file });
      const view = await waitFor(async () => { for (const contents of webContents.getAllWebContents()) if (/\/index\.html/.test(contents.getURL()) && await contents.executeJavaScript("window.__kodocsEditor?.engine === 'rhwp'").catch(() => false)) return contents; return null; });
      const memory = () => app.getAppMetrics().find(metric => metric.pid === view.getOSProcessId())?.memory;
      mark("open actual native document", { pages: await view.executeJavaScript("window.__kodocsEditor.studio.pageCount()"), memory: memory() });
      const snapshot = async () => {
        const bytes = await view.executeJavaScript("window.__kodocsEditor.toBytes()");
        assert.ok(bytes instanceof Uint8Array, "Document snapshot keeps its typed buffer across Electron IPC");
        return HwpxDocument.load(bytes);
      };
      stage = "read-fields";
      const seenFields = [];
      let fieldReadPages = 0, lastFieldVisible = false;
      for (let from = 1; from <= inputFields.length;) {
        const listed = await tool("list_fields", { path: file, from });
        assert.ok(listed.length < 24000, "Field page fits the MCP response limit");
        const selected = [...listed.matchAll(/^#(\d+) /gm)].map(match => Number(match[1]));
        assert.equal(selected[0], from, "Field page starts at the requested global number");
        seenFields.push(...selected); fieldReadPages += 1;
        lastFieldVisible ||= listed.includes(synthetic.at(-1).name);
        const next = listed.match(/from: (\d+)/);
        if (!next) break;
        assert.equal(Number(next[1]), selected.at(-1) + 1, "Field pagination always advances without omissions");
        from = Number(next[1]);
      }
      assert.deepEqual(seenFields, Array.from({ length: inputFields.length }, (_, index) => index + 1));
      assert.ok(lastFieldVisible, "Last field is reachable through MCP pagination");
      mark("read every field with stable global numbers", { fields: seenFields.length, pages: fieldReadPages });
      const beforeRead = hash(await tool("read_document", { path: file, from: 1, to: 1 }));
      const readonly = inputFields.findIndex(item => item.readOnly);
      if (readonly >= 0) {
        stage = "readonly-rejection";
        await tool("fill_fields", { path: file, values: { [synthetic[0].name]: "REJECT-PARTIAL", [`#${readonly + 1}`]: "REJECT-READONLY" } }, true);
        assert.equal(hash(await tool("read_document", { path: file, from: 1, to: 1 })), beforeRead);
        assert.equal(await view.executeJavaScript("window.__kodocsEditor.dirty"), false);
        const rejected = listFields(await snapshot());
        assert.equal(hash(JSON.stringify(rejected.map(({ type, name, direction, text }) => ({ type, name, direction, text })))), inputHash, "Rejected request leaves all field values unchanged");
        mark("mixed readonly bulk request leaves all fields and dirty unchanged");
      }
      stage = "fill-83";
      await tool("fill_fields", { path: file, values: Object.fromEntries(synthetic.map(item => [item.name, item.value])) });
      assert.equal(await view.executeJavaScript("window.__kodocsEditor.dirty"), true);
      mark("fill 83 synthetic inputs in one native edit", { memory: memory() });
      stage = "undo-redo";
      await tool("undo_last_edit", { path: file });
      const undone = listFields(await snapshot());
      assert.equal(hash(JSON.stringify(undone.map(({ type, name, direction, text }) => ({ type, name, direction, text })))), inputHash, "One MCP undo restores all input fields");
      await view.executeJavaScript("window.__kodocsEditor.redo()");
      mark("one undo and redo restore the entire bulk edit", { memory: memory() });
      stage = "save"; await tool("save_document", { path: file, save_as: saved });
      const reopened = HwpxDocument.load(fs.readFileSync(saved)), fields = listFields(reopened);
      assert.equal(fields.length, inputFields.length);
      const syntheticIds = new Set(synthetic.map(item => item.id));
      for (const expected of synthetic) assert.ok(fields.some(item => item.name === expected.name && item.text === expected.value), "Saved synthetic value is missing");
      const preserved = fields.filter(item => !syntheticIds.has(String(item.id)));
      report.originalFieldsPreserved = hash(JSON.stringify(preserved.map(({ type, name, direction, text }) => ({ type, name, direction, text })))) === originalFieldInfo;
      report.originalAttributesPreserved = hash(JSON.stringify(rawFields(reopened).filter(item => !syntheticIds.has(String(item.id))))) === originalRawHash;
      report.binaryDigestsPreserved = hash(JSON.stringify(binary(reopened))) === originalBinary;
      report.inputCopyUnchanged = await fileHash(file) === inputFileHash;
      assert.ok(report.originalFieldsPreserved, "Original field metadata/values changed (contents withheld)");
      assert.ok(report.binaryDigestsPreserved, "Original binary assets changed");
      assert.ok(report.inputCopyUnchanged, "Save As changed the input copy");
      mark("saved file preserves original fields and binary assets", { memory: memory() });
      stage = "strict-attributes";
      assert.ok(report.originalAttributesPreserved, "Original raw field attributes changed (contents withheld)");
      mark("saved file preserves original raw field attributes");
      const exited = new Promise(resolve => mcp.once("exit", resolve)); mcp.stdin.end(); assert.equal(await exited, 0);
      assert.equal(pending.size, 0);
      report.ok = true; stage = "complete";
    } catch (error) { report.errorType = error.name; }
    finally {
      report.stage = stage; report.durationMs = Date.now() - started;
      fs.writeFileSync(path.join(temp, "report.json"), JSON.stringify(report, null, 2));
      mcp?.kill(); lines?.close(); for (const request of pending.values()) clearTimeout(request.timer);
      for (const window of BrowserWindow.getAllWindows()) window.destroy();
      app.exit(report.ok ? 0 : 1);
    }
  })().catch(() => app.exit(1));
}
