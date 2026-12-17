require("./smoke-errors.cjs");
const { app, dialog, ipcMain, webContents } = require("electron");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const originalFs = require("original-fs");
const net = require("node:net");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { spawn } = require("node:child_process");
const readline = require("node:readline");

const root = process.env.WENOTE_MCP_SOAK_ROOT, appDir = process.env.WENOTE_MCP_SOAK_APP, reportPath = process.env.WENOTE_MCP_SOAK_REPORT;
const mcpRuntime = process.env.WENOTE_MCP_SOAK_MCP_RUNTIME || process.execPath;
if (!root || !appDir || !reportPath) throw new Error("Run node scripts/mcp-soak-check.mjs.");
const options = JSON.parse(process.env.WENOTE_MCP_SOAK_OPTIONS);
const userData = path.join(root, "user"), docs = path.join(root, "docs");
fs.mkdirSync(userData, { recursive: true }); fs.mkdirSync(docs, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ aiFolders: [docs] }));
process.env.WEDOCS_USER_DATA = userData; process.env.WEDOCS_SMOKE = "1"; process.env.CODEX_HOME = path.join(root, "codex");
app.setPath("userData", userData); app.setAppPath(appDir); app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
dialog.showMessageBox = async () => ({ response: 1 });
dialog.showSaveDialog = async (_window, value) => ({ canceled: false, filePath: value.defaultPath });

const sha = (value) => crypto.createHash("sha256").update(value).digest("hex");
const hashPhysicalFile = (file) => { const hash = crypto.createHash("sha256"), buffer = Buffer.allocUnsafe(1024 * 1024), fd = originalFs.openSync(file, "r"); try { let read; while ((read = originalFs.readSync(fd, buffer, 0, buffer.length, null))) hash.update(buffer.subarray(0, read)); return hash.digest("hex"); } finally { originalFs.closeSync(fd); } };
const fingerprint = () => {
  const hashes = {};
  const visit = (folder) => {
    for (const entry of fs.readdirSync(path.join(appDir, folder), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = path.join(folder, entry.name);
      if (entry.isDirectory()) visit(relative);
      else if (/\.(?:c?js|mjs|jsx|html|css|json|wasm|ttf|otf|woff2?)$/i.test(entry.name)) hashes[relative.replaceAll("\\", "/")] = sha(fs.readFileSync(path.join(appDir, relative)));
    }
  };
  if (appDir.endsWith(".asar")) {
    hashes["app.asar"] = hashPhysicalFile(appDir);
    if (process.env.WENOTE_MCP_SOAK_PACKAGED_RUNTIME === "1") hashes["stdio-runtime.exe"] = hashPhysicalFile(mcpRuntime);
    const unpacked = `${appDir}.unpacked`;
    const visitUnpacked = (directory, prefix) => { for (const entry of originalFs.readdirSync(directory, { withFileTypes: true })) { const file = path.join(directory, entry.name), relative = `${prefix}/${entry.name}`; if (entry.isDirectory()) visitUnpacked(file, relative); else hashes[relative] = hashPhysicalFile(file); } };
    if (originalFs.existsSync(unpacked)) visitUnpacked(unpacked, "app.asar.unpacked");
    for (const file of ["desktop/main/main.cjs", "desktop/main/aiRequests.cjs", "desktop/mcp/docTools.mjs", "desktop/rhwp-core/rhwp_bg.wasm", "node_modules/@rhwp/core/rhwp_bg.wasm"]) if (fs.existsSync(path.join(appDir, file))) hashes[file] = sha(fs.readFileSync(path.join(appDir, file)));
    visit("dist-desktop");
  } else { visit("desktop"); visit("dist-desktop"); for (const file of ["package.json", "package-lock.json"]) hashes[file] = sha(fs.readFileSync(path.join(appDir, file))); }
  return hashes;
};
const startedAt = new Date().toISOString(), sourceHashes = fingerprint(), started = performance.now();
const report = { startedAt, options, appSessions: 1, packagedTarget: appDir.endsWith(".asar"), sourceHashes, platform: process.platform, coreVersion: JSON.parse(fs.readFileSync(path.join(appDir, "node_modules/@rhwp/core/package.json"), "utf8")).version,
  stdioRuntime: path.basename(mcpRuntime), stdioUsesPackagedExecutable: process.env.WENOTE_MCP_SOAK_PACKAGED_RUNTIME === "1", uiHost: "local Electron with the selected application source or asar",
  protocol: options.modern ? "2026-07-28" : "2025-06-18",
  harnessHashes: Object.fromEntries(["mcp-soak-check.cjs", "mcp-soak-check.mjs"].map((file) => [file, sha(fs.readFileSync(path.join(__dirname, file)))])),
  memoryUnits: "kB, as reported by Electron app.getAppMetrics; main host, document renderer and GPU process separated; stdio MCP process memory excluded; GPU process memory is not VRAM", limits: ["Memory observations describe this fixed synthetic document and duration; they do not prove the absence of all leaks.", "Native history is checked by reachable undo/redo and retained WASM session ownership; internal Rust allocation counters are not exposed."], cycles: [], historyChecks: [], counters: { clientsStarted: 0, clientsExited: 0, toolCalls: 0, cancellations: 0, eofDuringEdit: 0, manualInputs: 0 }, samples: [], passed: false };
const writeReport = () => { const temp = `${reportPath}.${process.pid}.tmp`; fs.writeFileSync(temp, JSON.stringify(report, null, 2)); fs.renameSync(temp, reportPath); };
writeReport();
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const waitFor = async (read, label, timeout = 30_000) => {
  const until = Date.now() + timeout;
  while (Date.now() < until) { let timer; const value = await Promise.race([Promise.resolve().then(read).catch(() => null), new Promise((resolve) => { timer = setTimeout(() => resolve(null), 2000); })]).finally(() => clearTimeout(timer)); if (value) return value; await delay(20); }
  throw new Error(`MCP soak timeout: ${label}`);
};
const liveClients = new Set(), liveSockets = new Set(), requestManagers = [];
let waitingDocuments = 0, peakPendingRequests = 0, shuttingDown = false, stage = "startup";
const nativeCreateServer = net.createServer;
net.createServer = function(...args) { const server = nativeCreateServer.apply(this, args); server.on("connection", (socket) => { liveSockets.add(socket); socket.once("close", () => liveSockets.delete(socket)); }); return server; };
const requestsModule = require(path.join(appDir, "desktop/main/aiRequests.cjs"));
const nativeRequests = requestsModule.createAiRequests, nativeReady = requestsModule.waitForAiDocument;
requestsModule.createAiRequests = (...args) => { const manager = nativeRequests(...args), ask = manager.ask; manager.ask = (...request) => { const result = ask(...request); peakPendingRequests = Math.max(peakPendingRequests, manager.size); return result; }; requestManagers.push(manager); return manager; };
requestsModule.waitForAiDocument = (...args) => { waitingDocuments += 1; return nativeReady(...args).finally(() => { waitingDocuments -= 1; }); };
const failures = [];
app.on("web-contents-created", (_event, contents) => { contents.on("render-process-gone", (_e, details) => failures.push(`renderer gone: ${details.reason}`)); contents.on("console-message", (event) => { if (event.level === "error" && !/Autofill/.test(event.message)) failures.push(event.message.slice(0, 300)); }); });

const startMcp = ({ modern = options.modern } = {}) => {
  const entry = path.join(appDir.endsWith(".asar") ? `${appDir}.unpacked` : appDir, "desktop/mcp/server.cjs");
  const child = spawn(mcpRuntime, [entry, "--user-data", userData, "--app", appDir], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const pending = new Map(), received = new Set(), lines = readline.createInterface({ input: child.stdout });
  let serial = 0, stderr = "";
  report.counters.clientsStarted += 1;
  child.stderr.on("data", (chunk) => { stderr = (stderr + chunk.toString("utf8")).slice(-1000); });
  const fail = (error) => { for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error); } pending.clear(); };
  lines.on("line", (line) => { const message = JSON.parse(line); if (message.id !== undefined) received.add(message.id); const request = pending.get(message.id); if (request) { clearTimeout(request.timer); pending.delete(message.id); request.resolve(message); } });
  child.on("error", fail); child.stdin.on("error", fail);
  const client = { child, pending, received };
  liveClients.add(client);
  const exited = new Promise((resolve) => child.once("exit", (code) => { report.counters.clientsExited += 1; liveClients.delete(client); fail(new Error(`MCP process exit ${code}: ${stderr}`)); lines.close(); resolve(code); }));
  const send = (message) => {
    if (modern && message.id !== undefined) message = { ...message, params: { ...message.params, _meta: {
      ...message.params?._meta, "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "wenote-soak-check", version: "1" },
    } } };
    return child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };
  const call = async (method, params) => { const id = ++serial; const result = new Promise((resolve, reject) => { const timer = setTimeout(() => { pending.delete(id); reject(new Error(`MCP request timeout: ${method}`)); }, 45_000); pending.set(id, { resolve, reject, timer }); }); send({ id, method, params }); return result; };
  Object.assign(client, { call, async ready(version = "2025-06-18") {
      const response = await call(modern ? "server/discover" : "initialize", modern ? {} : { protocolVersion: version, capabilities: {}, clientInfo: { name: "wenote-soak-check", version: "1" } });
      assert.equal(response.error, undefined);
      if (modern) { assert.equal(response.result.resultType, "complete"); assert.ok(response.result.supportedVersions.includes("2026-07-28")); }
      else assert.equal(response.result.protocolVersion, version);
    }, async tool(name, args) { report.counters.toolCalls += 1; const result = await call("tools/call", { name, arguments: args }); assert.equal(result.error, undefined); assert.equal(result.result?.isError, undefined, result.result?.content?.[0]?.text); if (modern) assert.equal(result.result.resultType, "complete"); return result.result.content[0].text; },
    begin(name, args) { report.counters.toolCalls += 1; const id = ++serial; send({ id, method: "tools/call", params: { name, arguments: args } }); return id; },
    cancel(id) {
      report.counters.cancellations += 1;
      const variants = [{ "io.modelcontextprotocol/protocolVersion": "2026-07-28" }, { "io.modelcontextprotocol/clientCapabilities": {} }, { "io.modelcontextprotocol/clientInfo": { name: "cancel-check", version: "1" } }, { "io.modelcontextprotocol/logLevel": "info" }];
      send({ method: "notifications/cancelled", params: { requestId: id, ...(modern ? { _meta: variants[report.counters.cancellations % variants.length] } : {}) } });
    },
    async ping() { const response = await call("ping", {}); assert.deepEqual(response.result, modern ? { resultType: "complete" } : {}); },
    async close() { if (child.exitCode === null) child.stdin.end(); assert.equal(await exited, 0); assert.equal(pending.size, 0); },
    async kill() { if (child.exitCode === null) child.kill(); await exited; },
  });
  return client;
};
const summarizeMemory = () => {
  const median = (values) => { const sorted = values.filter(Number.isFinite).sort((a, b) => a - b); return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null; };
  const count = Math.max(1, Math.ceil(report.samples.length / 5));
  return Object.fromEntries(["host", "documentRenderer"].map((role) => { const all = report.samples.map((sample) => sample[role]?.workingSetSize).filter(Number.isFinite); return [role, { firstWindowMedianKB: median(report.samples.slice(0, count).map((sample) => sample[role]?.workingSetSize)), lastWindowMedianKB: median(report.samples.slice(-count).map((sample) => sample[role]?.workingSetSize)), minWorkingSetKB: all.length ? Math.min(...all) : null, maxWorkingSetKB: all.length ? Math.max(...all) : null }]; }));
};
const cleanup = async () => { shuttingDown = true; for (const client of [...liveClients]) await client.kill(); for (const socket of liveSockets) socket.destroy(); };
const watchdog = setTimeout(() => { report.error = "soak duration watchdog"; report.failedStage = stage; writeReport(); cleanup().finally(() => app.exit(1)); }, options.maxMinutes * 60_000);
require(path.join(appDir, "desktop/main/main.cjs"));

(async () => {
  const { createBlankDocument } = await import(pathToFileURL(path.join(appDir, "desktop/hwpx/blank.js")));
  const { fillBlankDocument } = await import(pathToFileURL(path.join(appDir, "desktop/hwpx/ops.js")));
  const { HwpxDocument } = await import(pathToFileURL(path.join(appDir, "desktop/hwpx/package.js")));
  const { callApp, readSession } = await import(pathToFileURL(path.join(appDir, "desktop/mcp/bridge.mjs")));
  let token = "CYCLE_00000000";
  const table = ["| 항목 | 내용 |", "| --- | --- |", ...Array.from({ length: 12 }, (_, i) => `| 행 ${i + 1} | 표의 내용 ${i + 1} |`)].join("\n");
  const markdown = [`수명 검사 ${token}`, ...Array.from({ length: 70 }, (_, i) => `검사 문단 ${i + 1}: 수동 입력과 AI 편집, 저장 및 복구 경계의 문서 내용을 유지합니다.`), table].join("\n\n");
  const source = path.join(docs, "장시간 MCP 문서.hwpx"), document = createBlankDocument(); fillBlankDocument(document, markdown); const original = document.toBytes();
  fs.writeFileSync(source, original);
  await app.whenReady();
  const start = await waitFor(async () => { for (const item of webContents.getAllWebContents()) if (/index\.html/.test(item.getURL()) && await item.executeJavaScript("!!document.querySelector('.start')")) return item; }, "start screen");
  await start.executeJavaScript(`window.kodocs.openPaths([${JSON.stringify(source)}])`);
  const view = await waitFor(async () => await start.executeJavaScript("window.__kodocsEditor?.engine === 'rhwp'") ? start : null, "native document");
  const mainPid = process.pid, rendererPid = view.getOSProcessId();
  const mainSession = readSession(userData), tab = (await callApp(mainSession, "list")).find((item) => item.path === source);
  let expected = await view.executeJavaScript("window.__kodocsEditor.text()");
  await view.executeJavaScript(`(() => {
    const editor=window.__kodocsEditor, studio=editor.studio, request=studio.kodocs.bind(studio), load=studio.loadFile.bind(studio), run=editor.runAi;
    window.__mcpSoak={sessions:new Set(),captured:0,discarded:0,peakSessions:0,gate:null};
    studio.kodocs=async(operation,args)=>{const result=await request(operation,args);const s=window.__mcpSoak;
      if(operation==='captureSession'){s.sessions.add(result.id);s.captured++;s.peakSessions=Math.max(s.peakSessions,s.sessions.size);}
      if(operation==='discardSession'){s.sessions.delete(args.id);s.discarded++;}
      if(operation==='validate'&&s.gate?.phase==='validate'&&!s.gate.entered){s.gate.entered=true;await new Promise(resolve=>s.gate.release=resolve);}return result;};
    studio.loadFile=async(...args)=>{const result=await load(...args),s=window.__mcpSoak;if(s.gate?.phase==='load'&&!s.gate.entered){s.gate.entered=true;await new Promise(resolve=>s.gate.release=resolve);}return result;};
    editor.runAi=(command,args,options)=>{const gate=window.__mcpSoak.gate;if(gate&&args.replace?.startsWith('CANCEL_')) options.signal.addEventListener('abort',()=>{gate.aborted=true;},{once:true});return run(command,args,options).finally(()=>{if(gate)gate.finished=true;});};
  })()`);
  const stats = () => view.executeJavaScript("(() => {const s=window.__mcpSoak;return{sessions:s.sessions.size,captured:s.captured,discarded:s.discarded,peakSessions:s.peakSessions,dirty:window.__kodocsEditor.dirty,busy:window.__kodocsEditor.busy,aiVisible:!!document.querySelector('.ai-pill')};})()");
  const quiescent = async () => { await waitFor(async () => { const state = await stats(); return !state.busy && !state.aiVisible && !liveSockets.size && !waitingDocuments && requestManagers.every((manager) => !manager.size); }, "request and socket cleanup"); const state = await stats(); assert.ok(state.sessions <= 20); assert.ok(state.peakSessions <= 21); return state; };
  const checkSaved = async () => { const bytes = await view.executeJavaScript("window.__kodocsEditor.toBytes()"); const disk = fs.readFileSync(source); assert.equal(sha(bytes), sha(disk)); assert.equal(sha(HwpxDocument.load(disk).text()), sha(expected)); assert.equal(await view.executeJavaScript("window.__kodocsEditor.dirty"), false); return { bytes: disk.length, sha256: sha(disk), textSha256: sha(expected) }; };
  const memory = (cycle, state) => {
    const metrics = app.getAppMetrics();
    const host = metrics.find((item) => item.pid === mainPid)?.memory, renderer = metrics.find((item) => item.pid === rendererPid)?.memory;
    const gpuProcesses = metrics.filter((item) => item.type === "GPU").map(({ pid, creationTime, memory }) => ({ pid, creationTime, memory }));
    report.samples.push({ cycle, elapsedMs: Math.round(performance.now() - started), host: host || null, documentRenderer: renderer || null, gpuProcesses, retainedSessions: state.sessions, pendingAi: requestManagers.reduce((sum, manager) => sum + manager.size, 0), waitingDocuments, openSockets: liveSockets.size, liveMcpProcesses: liveClients.size });
  };
  report.mainPid = mainPid; report.documentRendererPid = rendererPid; report.documentPages = await view.executeJavaScript("window.__kodocsEditor.studio.pageCount()");
  memory(0, await quiescent());
  try {
    let cycle = 0;
    while (!shuttingDown && (cycle < options.minCycles || performance.now() - started < options.minutes * 60_000)) {
      cycle += 1; const began = performance.now(), client = startMcp(), old = token, middle = `MIDDLE_${String(cycle).padStart(8, "0")}`, next = `CYCLE_${String(cycle).padStart(8, "0")}`, manual = `MANUAL_${String(cycle).padStart(8, "0")} `;
      stage = `cycle-${cycle}:protocol-ready`;
      await client.ready();
      const input = `tab:${tab.tab}`;
      assert.match(await client.tool("read_document", { path: input, from: 1, to: 1 }), new RegExp(old));
      stage = `cycle-${cycle}:manual-ai-history`;
      await view.executeJavaScript("window.__kodocsEditor.focus()");
      const modifiers = [process.platform === "darwin" ? "meta" : "control"], keyCode = process.platform === "darwin" ? "Up" : "Home";
      view.sendInputEvent({ type: "keyDown", keyCode, modifiers }); view.sendInputEvent({ type: "keyUp", keyCode, modifiers });
      await view.insertText(manual); report.counters.manualInputs += 1;
      await waitFor(async () => (await view.executeJavaScript("window.__kodocsEditor.text()")).startsWith(manual), "manual native input");
      await client.tool("replace_text", { path: input, find: old, replace: middle });
      await client.tool("undo_last_edit", { path: input });
      assert.equal(sha(await view.executeJavaScript("window.__kodocsEditor.text()")), sha(manual + expected));
      await client.tool("undo_last_edit", { path: input }); assert.equal(sha(await view.executeJavaScript("window.__kodocsEditor.text()")), sha(expected));
      await view.executeJavaScript("window.__kodocsEditor.redo()"); await view.executeJavaScript("window.__kodocsEditor.redo()");
      assert.equal(sha(await view.executeJavaScript("window.__kodocsEditor.text()")), sha((manual + expected).replace(old, middle)));
      await client.tool("replace_text", { path: input, find: middle, replace: next });
      await client.tool("replace_text", { path: input, find: manual, replace: "" }); expected = expected.replace(old, next); token = next;
      assert.equal(sha(await view.executeJavaScript("window.__kodocsEditor.text()")), sha(expected));
      stage = `cycle-${cycle}:save`;
      await client.tool("save_document", { path: input }); const saved = await checkSaved();
      if (cycle % 10 === 0) { const other = startMcp({ modern: false }); await other.ready("2025-03-26"); assert.match(await other.tool("read_document", { path: input, from: 1, to: 1 }), new RegExp(token)); await other.close(); }
      stage = `cycle-${cycle}:cancel`;
      const beforeCancel = await stats(), phase = cycle % 2 ? "validate" : "load";
      await view.executeJavaScript(`window.__mcpSoak.gate={phase:${JSON.stringify(phase)},entered:false,aborted:false,finished:false};void 0`);
      const cancelId = client.begin("replace_text", { path: input, find: token, replace: `CANCEL_${String(cycle).padStart(8, "0")}` });
      await waitFor(() => view.executeJavaScript("window.__mcpSoak.gate.entered"), "cancel gate");
      const eof = cycle % 3 === 0;
      let closing;
      if (eof) { report.counters.eofDuringEdit += 1; closing = client.close(); }
      else client.cancel(cancelId);
      await waitFor(() => view.executeJavaScript("window.__mcpSoak.gate.aborted"), "cancel propagation");
      await view.executeJavaScript("window.__mcpSoak.gate.release()");
      await waitFor(() => view.executeJavaScript("window.__mcpSoak.gate.finished && !window.__kodocsEditor.busy && !document.querySelector('.ai-pill')"), "canceled engine cleanup");
      await view.executeJavaScript("window.__mcpSoak.gate=null;void 0");
      assert.equal(sha(await view.executeJavaScript("window.__kodocsEditor.text()")), sha(expected)); assert.equal(sha(fs.readFileSync(source)), saved.sha256);
      assert.equal((await stats()).sessions, beforeCancel.sessions); assert.equal(client.received.has(cancelId), false);
      if (closing) await closing;
      else { await client.ping(); assert.match(await client.tool("read_document", { path: input, from: 1, to: 1 }), new RegExp(token)); await client.close(); }
      const state = await quiescent(); assert.equal(state.dirty, false); assert.equal(liveClients.size, 0);
      if (cycle % options.historyEvery === 0) {
        stage = `cycle-${cycle}:history-limit`;
        const undone = await view.executeJavaScript("window.__kodocsEditor.undo(50)"); assert.ok(undone > 0 && undone <= 40);
        assert.equal(await view.executeJavaScript("window.__kodocsEditor.undo()"), 0);
        const redone = await view.executeJavaScript("(async()=>{let total=0;for(let i=0;i<50;i++){const count=await window.__kodocsEditor.redo();if(!count)break;total+=count;}return total;})()");
        assert.equal(redone, undone); assert.equal(sha(await view.executeJavaScript("window.__kodocsEditor.text()")), sha(expected));
        const checker = startMcp(); await checker.ready(); await checker.tool("save_document", { path: input }); await checker.close(); await checkSaved();
        report.historyChecks.push({ cycle, undone, redone, retainedSessions: (await quiescent()).sessions });
      }
      assert.equal(view.getOSProcessId(), rendererPid, "document renderer restarted during soak"); assert.equal(readSession(userData)?.token, mainSession.token, "app session restarted during soak"); assert.equal(failures.length, 0, failures.join("\n"));
      const finalState = await quiescent();
      report.cycles.push({ cycle, elapsedMs: Math.round(performance.now() - began), cancellationPhase: phase, eof, retainedSessions: finalState.sessions, savedBytes: saved.bytes, savedSha256: saved.sha256, textSha256: saved.textSha256 });
      memory(cycle, finalState);
      if (cycle % 5 === 0) { report.elapsedMs = Math.round(performance.now() - started); report.memoryTrend = summarizeMemory(); writeReport(); console.log(`MCP soak ${cycle} cycles, ${(report.elapsedMs / 60_000).toFixed(1)} min, retained=${finalState.sessions}, requests=0, sockets=0, clients=0`); }
    }
    stage = "final-validation";
    const endedHashes = fingerprint(); report.changedPaths = [...new Set([...Object.keys(sourceHashes), ...Object.keys(endedHashes)])].filter((file) => sourceHashes[file] !== endedHashes[file]);
    for (const [file, hash] of Object.entries(report.harnessHashes)) if (sha(fs.readFileSync(path.join(__dirname, file))) !== hash) report.changedPaths.push(`harness/${file}`);
    report.assetsUnchanged = report.changedPaths.length === 0; assert.equal(report.assetsUnchanged, true, "production source or built assets changed during soak");
    assert.ok(report.cycles.length >= options.minCycles); assert.ok(performance.now() - started >= options.minutes * 60_000); assert.equal(liveClients.size, 0); assert.equal(report.counters.clientsStarted, report.counters.clientsExited);
    report.finalState = await quiescent(); report.peakPendingRequests = peakPendingRequests; report.memoryTrend = summarizeMemory(); report.elapsedMs = Math.round(performance.now() - started); report.endedAt = new Date().toISOString(); report.passed = true; writeReport();
    console.log(`MCP soak PASS: ${report.cycles.length} cycles in ${(report.elapsedMs / 60_000).toFixed(1)} min; all clients exited and assets unchanged.`);
    clearTimeout(watchdog); await cleanup(); app.exit(0);
  } catch (error) {
    report.failedStage = stage; report.error = error.stack || String(error); report.elapsedMs = Math.round(performance.now() - started); report.memoryTrend = summarizeMemory(); report.endedAt = new Date().toISOString(); writeReport(); console.error(`MCP soak failed at ${stage}: ${error.message}`);
    await view.executeJavaScript("window.__mcpSoak?.gate?.release?.();void 0").catch(() => {}); clearTimeout(watchdog); await cleanup(); app.exit(1);
  }
})().catch(async (error) => { report.failedStage = stage; report.error = error.stack || String(error); writeReport(); console.error(error); clearTimeout(watchdog); await cleanup(); app.exit(1); });
