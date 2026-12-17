require("./smoke-errors.cjs");
const { app, dialog, webContents } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs"), originalFs = require("original-fs");
const path = require("node:path");
const net = require("node:net");
const crypto = require("node:crypto");
const { pathToFileURL } = require("node:url");
const { unzipSync } = require("fflate");

const root = process.env.WENOTE_TABLE_READING_ROOT, appDir = process.env.WENOTE_TABLE_READING_APP;
const server = process.env.WENOTE_TABLE_READING_SERVER, selectedExecutable = process.env.WENOTE_TABLE_READING_RUNTIME;
if (!root || !appDir || !server || !selectedExecutable) throw new Error("Run node scripts/mcp-table-reading-check.mjs --electron.");
const repository = path.resolve(__dirname, ".."), packaged = appDir.endsWith(".asar");
// Source UI checks retain their original Electron-as-Node stdio host. Package
// checks instead use the selected application's actual executable.
const executable = packaged ? selectedExecutable : process.execPath, runtime = { appDir, server, executable, packaged };
const userData = path.join(root, "user"), docs = path.join(root, "docs");
fs.mkdirSync(userData, { recursive: true }); fs.mkdirSync(docs, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ aiFolders: [docs] }));
process.env.WEDOCS_USER_DATA = userData;
process.env.WEDOCS_SMOKE = "1";
process.env.CODEX_HOME = path.join(root, "codex");
app.setPath("userData", userData); app.setAppPath(appDir);
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
const errors = [], crashes = [];
dialog.showMessageBox = async (_window, options) => { const value = options || _window; if (value.type === "error") errors.push(value.message); return { response: 1 }; };
dialog.showMessageBoxSync = (_window, options) => { const value = options || _window; if (value.type === "error") errors.push(value.message); return 1; };
dialog.showSaveDialog = async () => ({ canceled: true });
app.on("web-contents-created", (_event, contents) => contents.on("render-process-gone", (_e, details) => crashes.push(details.reason)));
const sha = value => crypto.createHash("sha256").update(value).digest("hex");
const hashPhysical = file => {
  const digest = crypto.createHash("sha256"), buffer = Buffer.allocUnsafe(1024 * 1024), fd = originalFs.openSync(file, "r");
  try { let length; while ((length = originalFs.readSync(fd, buffer, 0, buffer.length, null))) digest.update(buffer.subarray(0, length)); return digest.digest("hex"); }
  finally { originalFs.closeSync(fd); }
};
const runtimeHashes = () => {
  const found = {};
  const walk = relative => {
    for (const item of fs.readdirSync(path.join(appDir, relative), { withFileTypes: true })) {
      const file = path.join(relative, item.name);
      if (item.isDirectory()) walk(file);
      else found[file.replaceAll("\\", "/")] = sha(fs.readFileSync(path.join(appDir, file)));
    }
  };
  walk("dist-desktop");
  if (packaged) {
    found["app.asar"] = hashPhysical(appDir); found["stdio-executable"] = hashPhysical(executable);
    const physical = (directory, relative) => {
      for (const item of originalFs.readdirSync(directory, { withFileTypes: true })) {
        const file = path.join(directory, item.name), next = `${relative}/${item.name}`;
        if (item.isDirectory()) physical(file, next); else found[next] = hashPhysical(file);
      }
    };
    physical(`${appDir}.unpacked`, "app.asar.unpacked");
  } else {
    for (const relative of ["desktop/main", "desktop/mcp", "desktop/common", "desktop/hwpx", "desktop/docx"]) walk(relative);
    for (const relative of ["desktop/formats.js", "desktop/preload.cjs", "desktop/tabsPreload.cjs", "desktop/rhwp-core/build.json", "desktop/rhwp-core/rhwp_bg.wasm", "node_modules/@rhwp/core/build.json", "node_modules/@rhwp/core/rhwp_bg.wasm"]) found[relative] = sha(fs.readFileSync(path.join(appDir, relative)));
  }
  return found;
};
const harnessFiles = ["scripts/mcp-table-reading-check.mjs", "scripts/mcp-table-reading-check.cjs", "scripts/smoke-errors.cjs", "tests/helpers/table-reading.mjs"];
const harnessHashes = () => Object.fromEntries(harnessFiles.map(file => [file, sha(fs.readFileSync(path.join(repository, file)))]));
const bounded = async (promise, label, milliseconds) => {
  let timer; try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Electron table check timeout: ${label}`)), milliseconds); })]); }
  finally { clearTimeout(timer); }
};
const waitFor = async (read, label) => {
  const until = Date.now() + 45000;
  while (Date.now() < until) {
    const value = await bounded(Promise.resolve().then(read), label, Math.min(2000, Math.max(1, until - Date.now()))).catch(() => null);
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  throw new Error(`Electron table check timeout: ${label}`);
};
const sockets = new Set(), managers = []; let waitingDocuments = 0;
const createServer = net.createServer;
net.createServer = function(...args) { const value = createServer.apply(this, args); value.on("connection", socket => { sockets.add(socket); socket.once("close", () => sockets.delete(socket)); }); return value; };
const requests = require(path.join(appDir, "desktop/main/aiRequests.cjs")), createRequests = requests.createAiRequests, waitReady = requests.waitForAiDocument;
requests.createAiRequests = (...args) => { const value = createRequests(...args); managers.push(value); return value; };
requests.waitForAiDocument = (...args) => { waitingDocuments++; return waitReady(...args).finally(() => { waitingDocuments--; }); };
const pendingState = () => ({ aiRequests: managers.reduce((sum, value) => sum + value.size, 0), waitingDocuments, sockets: sockets.size });
let report = { startedAt: new Date().toISOString(), passed: false }, activeFixture;
const target = process.env.WENOTE_TABLE_READING_REPORT;
const writeReport = () => { if (target) { fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, `${JSON.stringify({ ...report, ...(activeFixture ? { activeFixture } : {}) }, null, 2)}\n`); } };
const watchdog = setTimeout(() => { report.error = "Electron table check watchdog"; writeReport(); app.exit(1); }, 270000);
require(path.join(appDir, "desktop/main/main.cjs"));

(async () => {
  try {
    // The package deliberately excludes scripts/tests. Only application code is
    // read from app.asar; this runner and all fixture helpers stay in the repo.
    const { runTableReadingCheck } = await import(pathToFileURL(path.join(repository, "scripts/mcp-table-reading-check.mjs")));
    const { callApp, readSession } = await import(pathToFileURL(path.join(appDir, "desktop/mcp/bridge.mjs")));
    const beforeAssets = runtimeHashes();
    const beforeHarness = harnessHashes();
    await app.whenReady();
    const start = await waitFor(async () => {
      for (const view of webContents.getAllWebContents()) if (/index\.html/.test(view.getURL()) && await view.executeJavaScript("!!document.querySelector('.start')")) return view;
    }, "start screen");
    // Keep a blank document open so closing each synthetic fixture releases its
    // renderer without closing the one application session.
    await start.executeJavaScript("document.querySelector('.start .button.primary').click()");
    await waitFor(async () => (await callApp(readSession(userData), "list")).some(item => !item.path), "blank keeper tab");
    report = await runTableReadingCheck({
      root,
      runtime,
      modern: process.env.WENOTE_TABLE_READING_MODERN === "1",
      caseFilter: process.env.WENOTE_TABLE_READING_CASE || null,
      rows: Number(process.env.WENOTE_TABLE_READING_ROWS || "500"),
      onFixture: async ({ client, file, format, kind }) => {
        activeFixture = { format, kind, phase: "open" }; writeReport();
        await client.tool("open_document", { path: file });
        const tab = await waitFor(async () => (await callApp(readSession(userData), "list")).find(item => item.path === file), "opened fixture");
        const view = webContents.fromId(tab.tab);
        await waitFor(() => view.executeJavaScript(`window.__kodocsEditor?.format === ${JSON.stringify(format)}`), "fixture editor");
        if (format === "hwpx") assert.equal(await view.executeJavaScript("window.__kodocsEditor.engine"), "rhwp");
        await client.tool("document_info", { path: file });
        activeFixture.phase = "reading"; writeReport();
        const snapshot = async () => {
          const value = await view.executeJavaScript(`(async () => {
            const editor = window.__kodocsEditor;
            const native = editor.engine === 'rhwp' ? await editor.studio.kodocs('state') : null;
            const nativeExport = native ? await editor.studio.kodocs('export') : null;
            const bytes = native ? await editor.toBytes() : editor.hdoc.toBytes({ touch: false });
            const history = !native && editor.view.state.plugins.find(plugin => plugin.key.startsWith('history$'))?.getState(editor.view.state);
            return { dirty: editor.dirty, model: native ? null : JSON.stringify(editor.view.state.doc.toJSON()), bytes: Array.from(bytes),
              nativeBytes: nativeExport ? Array.from(new Uint8Array(nativeExport.bytes)) : null,
              history: history ? { done: history.done.eventCount, undone: history.undone.eventCount, doneItems: history.done.items.length, undoneItems: history.undone.items.length } : null,
              native: native && { documentEpoch: native.documentEpoch, changeSeq: native.changeSeq, dirty: native.dirty, canUndo: native.canUndo, canRedo: native.canRedo } };
          })()`);
          const { bytes, nativeBytes, model, ...state } = value;
          const entriesOf = bytes => Object.entries(unzipSync(new Uint8Array(bytes))).map(([name, data]) => [name, sha(data)]).sort(([a], [b]) => a.localeCompare(b));
          const entries = entriesOf(bytes);
          return { ...state, ...(model ? { editorModelSha256: sha(model) } : {}), zipContentSha256: sha(JSON.stringify(entries)), zipEntries: Object.fromEntries(entries), ...(nativeBytes ? { nativeZipEntries: Object.fromEntries(entriesOf(nativeBytes)) } : {}) };
        };
        return {
          snapshot,
          extraUndo: () => view.executeJavaScript("window.__kodocsEditor.undo()"),
          async close() {
            if (!view.isDestroyed()) await view.executeJavaScript("window.kodocs.answerClose(true)").catch(() => {});
            await waitFor(async () => !(await callApp(readSession(userData), "list")).some(item => item.tab === tab.tab), "fixture tab cleanup");
          },
        };
      },
    });
    activeFixture = null;
    assert.deepEqual(runtimeHashes(), beforeAssets, "actual renderer/engine assets stayed unchanged");
    assert.deepEqual(harnessHashes(), beforeHarness, "checkout-owned checker/fixture sources stayed unchanged");
    report.runtimeHashes = beforeAssets; report.runtimeAssetsUnchanged = true;
    report.uiHostElectron = process.versions.electron; report.uiHostUsesPackagedExecutable = false; report.stdioUsesPackagedExecutable = packaged;
    report.hostHarnessHashes = beforeHarness; report.hostHarnessUnchanged = true;
    report.pendingState = await waitFor(() => { const value = pendingState(); return !value.aiRequests && !value.waitingDocuments && !value.sockets && value; }, "AI requests/readiness/sockets cleaned up");
    assert.deepEqual(errors, []); assert.deepEqual(crashes, []);
    report.coreVersion = JSON.parse(fs.readFileSync(path.join(appDir, "node_modules/@rhwp/core/package.json"), "utf8")).version;
    if (!report.passed) console.error(report.error);
  } catch (error) {
    report = { ...report, passed: false, error: error.stack };
    console.error(error);
  }
  clearTimeout(watchdog); report.appPid = process.pid; report.errors = errors; report.crashes = crashes; report.pendingState = pendingState();
  report.hostEndedAt = new Date().toISOString(); writeReport();
  app.exit(report.passed ? 0 : 1);
})().catch(error => { console.error(error); app.exit(1); });
