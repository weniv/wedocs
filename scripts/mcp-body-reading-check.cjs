require("./smoke-errors.cjs");
const { app, dialog, webContents } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs"), originalFs = require("original-fs");
const path = require("node:path"), net = require("node:net"), crypto = require("node:crypto");
const { pathToFileURL } = require("node:url"), { unzipSync } = require("fflate");

const root = process.env.WENOTE_BODY_READING_ROOT, appDir = process.env.WENOTE_BODY_READING_APP;
const server = process.env.WENOTE_BODY_READING_SERVER, executable = process.env.WENOTE_BODY_READING_RUNTIME;
if (!root || !appDir || !server || !executable) throw new Error("Run node scripts/mcp-body-reading-check.mjs --electron.");
const options = JSON.parse(process.env.WENOTE_BODY_READING_OPTIONS), packaged = appDir.endsWith(".asar");
const runtime = { appDir, server, executable, packaged }, userData = path.join(root, "user"), docs = path.join(root, "docs");
for (const directory of [userData, docs]) fs.mkdirSync(directory, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ aiFolders: [docs] }));
process.env.WEDOCS_USER_DATA = userData; process.env.WEDOCS_SMOKE = "1";
process.env.CODEX_HOME = path.join(root, "codex");
app.setPath("userData", userData); app.setAppPath(appDir);
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
const errors = [], crashes = [];
dialog.showMessageBox = async (_window, settings) => { const value = settings || _window; if (value.type === "error") errors.push(value.message); return { response: 1 }; };
// Every dirty tab belongs to this temporary fixture; discard it on cleanup.
dialog.showMessageBoxSync = (_window, settings) => { const value = settings || _window; if (value.type === "error") errors.push(value.message); return 1; };
dialog.showSaveDialog = async () => ({ canceled: true });
app.on("web-contents-created", (_event, contents) => contents.on("render-process-gone", (_e, details) => crashes.push(details.reason)));
const sha = value => crypto.createHash("sha256").update(value).digest("hex");
const hashPhysical = file => {
  const digest = crypto.createHash("sha256"), buffer = Buffer.allocUnsafe(1024 * 1024), fd = originalFs.openSync(file, "r");
  try { let length; while ((length = originalFs.readSync(fd, buffer, 0, buffer.length, null))) digest.update(buffer.subarray(0, length)); return digest.digest("hex"); }
  finally { originalFs.closeSync(fd); }
};
const fingerprint = () => {
  const result = {}, visit = relative => {
    for (const entry of fs.readdirSync(path.join(appDir, relative), { withFileTypes: true })) {
      const next = path.join(relative, entry.name);
      if (entry.isDirectory()) visit(next); else result[next.replaceAll("\\", "/")] = sha(fs.readFileSync(path.join(appDir, next)));
    }
  };
  visit("dist-desktop");
  if (packaged) {
    result["app.asar"] = hashPhysical(appDir); result["stdio-executable"] = hashPhysical(executable);
    const physical = (directory, relative) => {
      for (const entry of originalFs.readdirSync(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name), next = `${relative}/${entry.name}`;
        if (entry.isDirectory()) physical(file, next); else result[next] = hashPhysical(file);
      }
    };
    physical(`${appDir}.unpacked`, "app.asar.unpacked");
  } else {
    for (const relative of ["desktop/main", "desktop/mcp", "desktop/common", "desktop/hwpx", "desktop/docx"]) visit(relative);
    for (const relative of ["desktop/formats.js", "desktop/preload.cjs", "desktop/tabsPreload.cjs", "desktop/rhwp-core/rhwp_bg.wasm", "node_modules/@rhwp/core/rhwp_bg.wasm"]) result[relative] = sha(fs.readFileSync(path.join(appDir, relative)));
  }
  return result;
};
const harness = ["scripts/mcp-body-reading-check.mjs", "scripts/mcp-body-reading-check.cjs", "scripts/smoke-errors.cjs", "tests/helpers/body-reading.mjs"];
const repository = path.resolve(__dirname, "..");
const report = { startedAt: new Date().toISOString(), target: packaged ? "asar" : "source", options, runs: [], passed: false,
  uiHostElectron: process.versions.electron, uiHostUsesPackagedExecutable: false, stdioUsesPackagedExecutable: packaged,
  runtimeHashes: fingerprint(), harnessHashes: Object.fromEntries(harness.map(file => [file, sha(fs.readFileSync(path.join(repository, file)))])),
  core: JSON.parse(fs.readFileSync(path.join(appDir, "dist-desktop/rhwp-studio/build.json"), "utf8")).core,
  limits: ["Package mode uses the local Electron test host with the selected app.asar; stdio uses the actual packaged exe. The normal packaged UI entry is not launched.", "Initial renderer waits use the existing table check's 45-second host budget. The app's 30-second document-readiness budget is unchanged.", "Snapshots hash every uncompressed ZIP entry; native snapshots also export directly so an adapter cache cannot hide a mutation.", "Dirty input uses real Electron insertText. Visual layout, image/table compatibility and OS IME composition are separate checks."] };
const writeReport = () => {
  const target = process.env.WENOTE_BODY_READING_REPORT;
  if (target) { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, `${JSON.stringify(report, null, 2)}\n`); }
};
const bounded = async (promise, label, milliseconds) => {
  let timer; try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Electron body check timeout: ${label}`)), milliseconds); })]); }
  finally { clearTimeout(timer); }
};
const waitFor = async (read, label) => {
  const end = Date.now() + 45000; let last;
  while (Date.now() < end) {
    try { const value = await bounded(Promise.resolve().then(read), label, Math.min(2000, Math.max(1, end - Date.now()))); if (value) return value; }
    catch (error) { last = error.message; }
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  throw new Error(`Electron body check timeout: ${label}${last ? ` (${last})` : ""}`);
};

const liveSockets = new Set(), requestManagers = []; let waitingDocuments = 0;
const createServer = net.createServer;
net.createServer = function(...args) {
  const value = createServer.apply(this, args); value.on("connection", socket => { liveSockets.add(socket); socket.once("close", () => liveSockets.delete(socket)); }); return value;
};
const requests = require(path.join(appDir, "desktop/main/aiRequests.cjs")), createRequests = requests.createAiRequests, waitReady = requests.waitForAiDocument;
requests.createAiRequests = (...args) => { const value = createRequests(...args); requestManagers.push(value); return value; };
requests.waitForAiDocument = (...args) => { waitingDocuments++; return waitReady(...args).finally(() => { waitingDocuments--; }); };
const pendingState = () => ({ aiRequests: requestManagers.reduce((sum, value) => sum + value.size, 0), waitingDocuments, sockets: liveSockets.size });
const watchdog = setTimeout(() => { report.error = "Electron body check watchdog"; writeReport(); app.exit(1); }, 240000);
writeReport();
require(path.join(appDir, "desktop/main/main.cjs"));

(async () => {
  try {
    const { runBodyReadingCheck } = await import(pathToFileURL(path.join(repository, "scripts/mcp-body-reading-check.mjs")));
    const { callApp, readSession } = await import(pathToFileURL(path.join(appDir, "desktop/mcp/bridge.mjs")));
    await app.whenReady();
    const start = await waitFor(async () => {
      for (const contents of webContents.getAllWebContents()) if (/index\.html/.test(contents.getURL()) && await contents.executeJavaScript("!!document.querySelector('.start')")) return contents;
    }, "start screen");
    await start.executeJavaScript("document.querySelector('.start .button.primary').click()");
    await waitFor(async () => (await callApp(readSession(userData), "list")).some(item => !item.path), "blank keeper tab");
    for (const modern of options.protocols) {
      report.activeProtocol = modern ? "2026-07-28" : "2025-06-18";
      const run = await runBodyReadingCheck({ root, modern, runtime, formats: options.formats, onFixture: async ({ client, file, format, fixture }) => {
        const opened = Date.now(); report.activeFixture = { format, bodyChars: fixture.body.length, lineBreaks: (fixture.body.match(/\n/g) || []).length, phase: "open", startedAt: new Date().toISOString() }; writeReport();
        await client.tool("open_document", { path: file });
        const tab = await waitFor(async () => (await callApp(readSession(userData), "list")).find(item => item.path === file), "fixture tab");
        const view = webContents.fromId(tab.tab);
        await waitFor(() => view.executeJavaScript(`(async()=>{const e=window.__kodocsEditor;return e?.format===${JSON.stringify(format)}&&(await e.text())===${JSON.stringify(fixture.body)};})()`), "single-paragraph fixture ready");
        if (format === "hwpx") assert.equal(await view.executeJavaScript("window.__kodocsEditor.engine"), "rhwp");
        report.activeFixture.phase = "reading"; report.activeFixture.openMilliseconds = Date.now() - opened; writeReport();
        const snapshot = async () => {
          const value = await bounded(view.executeJavaScript(`(async()=>{
            const editor=window.__kodocsEditor, native=editor.engine==='rhwp'?await editor.studio.kodocs('state'):null;
            const raw=native?await editor.studio.kodocs('export'):null;
            const bytes=native?await editor.toBytes():editor.hdoc.toBytes({touch:false});
            const history=!native&&editor.view.state.plugins.find(plugin=>plugin.key.startsWith('history$'))?.getState(editor.view.state);
            return {engine:editor.engine||editor.format,dirty:editor.dirty,text:await editor.text(),bytes:Array.from(bytes),nativeBytes:raw?Array.from(raw.bytes instanceof Uint8Array?raw.bytes:new Uint8Array(raw.bytes)):null,
              model:native?null:JSON.stringify(editor.view.state.doc.toJSON()),
              history:history?{done:history.done.eventCount,undone:history.undone.eventCount,doneItems:history.done.items.length,undoneItems:history.undone.items.length}:null,
              native:native&&{documentEpoch:native.documentEpoch,changeSeq:native.changeSeq,dirty:native.dirty,canUndo:native.canUndo,canRedo:native.canRedo}};
          })()`), "snapshot", 15000);
          const { bytes, nativeBytes, model, text, ...state } = value;
          const entries = data => Object.fromEntries(Object.entries(unzipSync(new Uint8Array(data))).map(([name, data]) => [name, sha(data)]).sort(([a], [b]) => a.localeCompare(b)));
          return { ...state, textSha256: sha(text), textLength: text.length, ...(model ? { editorModelSha256: sha(model) } : {}), zipEntries: entries(bytes), ...(nativeBytes ? { nativeZipEntries: entries(nativeBytes) } : {}) };
        };
        return { snapshot,
          text: () => bounded(view.executeJavaScript("window.__kodocsEditor.text()"), "editor text", 15000),
          undo: () => bounded(view.executeJavaScript("window.__kodocsEditor.undo()"), "editor undo", 15000),
          redo: () => bounded(view.executeJavaScript("window.__kodocsEditor.redo()"), "editor redo", 15000),
          async manualDirty(prefix) {
            report.activeFixture.phase = "manual dirty"; writeReport();
            await view.executeJavaScript("window.__kodocsEditor.focus()"); view.focus();
            const keyCode = process.platform === "darwin" ? "Up" : "Home", modifiers = [process.platform === "darwin" ? "meta" : "control"];
            view.sendInputEvent({ type: "keyDown", keyCode, modifiers }); view.sendInputEvent({ type: "keyUp", keyCode, modifiers });
            await new Promise(resolve => setTimeout(resolve, 80)); await view.insertText(prefix);
            await waitFor(() => view.executeJavaScript(`(async()=>await window.__kodocsEditor.text()===${JSON.stringify(`${prefix}${fixture.body}`)})()`), "manual prefix");
            report.activeFixture.phase = "dirty reading"; writeReport();
          },
          async close() {
            if (view.isDestroyed()) return;
            const tabs = await waitFor(async () => {
              for (const contents of webContents.getAllWebContents()) if (/tabs\.html/.test(contents.getURL()) && await contents.executeJavaScript(`!![...document.querySelectorAll('.tab')].find(item=>item.title===${JSON.stringify(file)})`)) return contents;
            }, "tab close button");
            await tabs.executeJavaScript(`(()=>{const item=[...document.querySelectorAll('.tab')].find(item=>item.title===${JSON.stringify(file)});item.querySelector('.tab-close').click();})()`);
            await waitFor(() => view.isDestroyed(), "fixture tab closed");
          },
        };
      } });
      report.runs.push(run); writeReport();
      if (!run.passed) throw new Error(run.error);
      report.pendingState = await waitFor(async () => { const value = pendingState(); return !value.aiRequests && !value.waitingDocuments && !value.sockets && value; }, "AI requests/ready waiters/sockets closed");
    }
    assert.deepEqual(errors, []); assert.deepEqual(crashes, []);
    assert.deepEqual(fingerprint(), report.runtimeHashes);
    report.runtimeHashesUnchanged = true; report.passed = true; delete report.activeFixture; delete report.activeProtocol;
  } catch (error) { report.error = error.stack || String(error); console.error(error); }
  finally {
    clearTimeout(watchdog); report.errors = errors; report.crashes = crashes; report.pendingState = pendingState();
    report.appPid = process.pid; report.endedAt = new Date().toISOString(); writeReport();
    console.log(`${report.passed ? "PASS" : "FAIL"} actual body reading ${packaged ? "asar" : "source"}: ${report.runs.reduce((sum, run) => sum + run.checks.length, 0)} format/protocol checks`);
    app.exit(report.passed ? 0 : 1);
  }
})().catch(error => { report.error = error.stack; writeReport(); console.error(error); app.exit(1); });
