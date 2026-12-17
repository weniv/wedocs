require("./smoke-errors.cjs");
const { app, dialog, webContents } = require("electron");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const originalFs = require("original-fs");
const net = require("node:net");
const path = require("node:path");
const readline = require("node:readline");
const { spawn } = require("node:child_process");
const { pathToFileURL } = require("node:url");

const temporary = process.env.WENOTE_MCP_HISTORY_ROOT, appDir = process.env.WENOTE_MCP_HISTORY_APP;
const serverEntry = process.env.WENOTE_MCP_HISTORY_SERVER, mcpRuntime = process.env.WENOTE_MCP_HISTORY_RUNTIME, reportPath = process.env.WENOTE_MCP_HISTORY_REPORT;
if (!temporary || !appDir || !serverEntry || !mcpRuntime || !reportPath) throw new Error("Run node scripts/mcp-history-check.mjs.");
const options = JSON.parse(process.env.WENOTE_MCP_HISTORY_OPTIONS), packaged = appDir.endsWith(".asar");
const userData = path.join(temporary, "user"), docs = path.join(temporary, "docs");
fs.mkdirSync(userData, { recursive: true }); fs.mkdirSync(docs, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ aiFolders: [docs] }));
process.env.WEDOCS_USER_DATA = userData; process.env.WEDOCS_SMOKE = "1"; process.env.CODEX_HOME = path.join(temporary, "codex");
app.setPath("userData", userData); app.setAppPath(appDir);
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
const dialogs = [];
dialog.showMessageBox = async (_window, value) => { dialogs.push({ type: (value || _window).type }); return { response: 1 }; };
dialog.showMessageBoxSync = (_window, value) => { dialogs.push({ type: (value || _window).type }); return 2; };
dialog.showSaveDialog = async () => ({ canceled: true });
const sha = (value) => crypto.createHash("sha256").update(value).digest("hex");
const hashPhysical = (file) => {
  const hash = crypto.createHash("sha256"), buffer = Buffer.allocUnsafe(1024 * 1024), fd = originalFs.openSync(file, "r");
  try { let length; while ((length = originalFs.readSync(fd, buffer, 0, buffer.length, null))) hash.update(buffer.subarray(0, length)); return hash.digest("hex"); }
  finally { originalFs.closeSync(fd); }
};
const fingerprint = () => {
  const result = {}, visit = (relative) => {
    for (const entry of fs.readdirSync(path.join(appDir, relative), { withFileTypes: true })) {
      const next = path.join(relative, entry.name);
      if (entry.isDirectory()) visit(next); else result[next.replaceAll("\\", "/")] = sha(fs.readFileSync(path.join(appDir, next)));
    }
  };
  visit("dist-desktop");
  if (packaged) {
    result["app.asar"] = hashPhysical(appDir); result["stdio-executable"] = hashPhysical(mcpRuntime);
    const unpacked = `${appDir}.unpacked`, physical = (directory, relative) => {
      for (const entry of originalFs.readdirSync(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name), next = `${relative}/${entry.name}`;
        if (entry.isDirectory()) physical(file, next); else result[next] = hashPhysical(file);
      }
    };
    physical(unpacked, "app.asar.unpacked");
  } else {
    for (const relative of ["desktop/main", "desktop/mcp", "desktop/common", "desktop/hwpx", "desktop/docx"]) visit(relative);
    for (const relative of ["desktop/formats.js", "desktop/preload.cjs", "desktop/tabsPreload.cjs", "desktop/rhwp-core/rhwp_bg.wasm", "node_modules/@rhwp/core/rhwp_bg.wasm"]) result[relative] = sha(fs.readFileSync(path.join(appDir, relative)));
  }
  return result;
};
const manifest = JSON.parse(fs.readFileSync(path.join(appDir, "dist-desktop/rhwp-studio/build.json"), "utf8"));
const started = Date.now(), harnessFiles = ["mcp-history-check.mjs", "mcp-history-check.cjs", "smoke-errors.cjs"];
const report = { startedAt: new Date().toISOString(), options, target: packaged ? "asar" : "source", protocol: "2026-07-28", core: manifest.core,
  uiHostElectron: process.versions.electron, uiHostUsesPackagedExecutable: false, stdioUsesPackagedExecutable: packaged,
  sourceHashes: fingerprint(), harnessHashes: Object.fromEntries(harnessFiles.map((file) => [file, sha(fs.readFileSync(path.join(__dirname, file)))])),
  trials: [], cancellationChecks: [], counts: { manual: 0, ai: 0, undoRequested: 0, undoSuccessful: 0, redoRequested: 0, redoSuccessful: 0, shortcuts: 0, save: 0, reopen: 0, negative: 0, cancelled: 0, checks: 0 },
  children: { started: 0, exited: 0, exitCodes: [] }, limits: ["Synthetic body paragraphs; images, fields, tables, visual compatibility and operating-system IME composition are covered by other checks.",
    "Manual input uses Electron insertText for complete Unicode strings, separated by 750 ms to avoid typing coalescing.",
    "Each document has at most 16 accepted edits, below the host's 20 retained-session limit; longer randomized sequences require --random-steps.",
    "Package mode loads the selected app.asar in the local Electron test host; its stdio process uses the packaged executable. This does not install or launch the normal packaged UI entry.",
    "DOCX cancellation pauses just before runAi; HWPX cancellation additionally pauses actual validation and reload to check rollback."], passed: false };
const writeReport = () => { fs.mkdirSync(path.dirname(reportPath), { recursive: true }); const next = `${reportPath}.${process.pid}.tmp`; fs.writeFileSync(next, `${JSON.stringify(report, null, 2)}\n`); fs.renameSync(next, reportPath); };
const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const waitFor = async (read, label, timeout = 45_000) => {
  const deadline = Date.now() + timeout; let last;
  while (Date.now() < deadline) { try { const value = await bounded(Promise.resolve().then(read), `${label}: renderer read`, Math.min(2000, Math.max(1, deadline - Date.now()))); if (value) return value; } catch (error) { last = error; } await delay(25); }
  throw new Error(`MCP history timeout: ${label}${last ? ` (${last.message})` : ""}`);
};
const bounded = async (promise, label, milliseconds = 10_000) => { let timer; try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label)), milliseconds); })]); } finally { clearTimeout(timer); } };
const crashes = [], liveClients = new Set(), liveSockets = new Set(), requestManagers = [];
let waitingDocuments = 0, stage = "startup", currentTrial;
app.on("web-contents-created", (_event, contents) => contents.on("render-process-gone", (_e, details) => crashes.push(details.reason)));
const createServer = net.createServer;
net.createServer = function(...args) { const server = createServer.apply(this, args); server.on("connection", (socket) => { liveSockets.add(socket); socket.once("close", () => liveSockets.delete(socket)); }); return server; };
const requests = require(path.join(appDir, "desktop/main/aiRequests.cjs")), createRequests = requests.createAiRequests, waitReady = requests.waitForAiDocument;
requests.createAiRequests = (...args) => { const manager = createRequests(...args); requestManagers.push(manager); return manager; };
requests.waitForAiDocument = (...args) => { waitingDocuments += 1; return waitReady(...args).finally(() => { waitingDocuments -= 1; }); };
const pendingState = () => ({ aiRequests: requestManagers.reduce((sum, manager) => sum + manager.size, 0), waitingDocuments, sockets: liveSockets.size });
const quiet = async () => waitFor(async () => { const state = pendingState(); return !state.aiRequests && !state.waitingDocuments && !state.sockets && state; }, "AI requests and sockets cleaned up");
const meta = () => ({ "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "wenote-history-check", version: "1" } });
const startClient = async () => {
  const child = spawn(mcpRuntime, [serverEntry, "--user-data", userData, "--app", appDir], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  report.children.started += 1;
  const pending = new Map(), received = new Set(), cancelled = new Set(), lines = readline.createInterface({ input: child.stdout });
  let serial = 0, stderr = "", protocolError;
  const fail = (error) => { for (const item of pending.values()) { clearTimeout(item.timer); item.reject(error); } pending.clear(); };
  child.stderr.on("data", (chunk) => { stderr = `${stderr}${chunk}`.slice(-2000); });
  child.on("error", (error) => { protocolError = error; fail(error); }); child.stdin.on("error", fail);
  lines.on("line", (line) => {
    let message;
    try { message = JSON.parse(line); } catch { protocolError = new Error("MCP stdout contained non-JSON output."); fail(protocolError); return; }
    received.add(message.id); const item = pending.get(message.id);
    if (item) { clearTimeout(item.timer); pending.delete(message.id); item.resolve(message); }
  });
  const exited = new Promise((resolve) => child.once("close", (code) => {
    report.children.exited += 1; report.children.exitCodes.push(code); liveClients.delete(client);
    fail(new Error(`MCP process exited ${code}: ${stderr}`)); lines.close(); resolve(code);
  }));
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const begin = (method, params = {}) => {
    const id = ++serial;
    const promise = new Promise((resolve, reject) => {
      if (protocolError) { reject(protocolError); return; }
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`MCP timeout: ${method}`)); }, 60_000);
      pending.set(id, { resolve, reject, timer }); send({ id, method, params: { ...params, _meta: meta() } });
    });
    // A cancellation gate may be awaited before the caller awaits this promise.
    // Keep process-exit errors observable without an unhandled-rejection race.
    void promise.catch(() => {});
    return { id, promise, cancel() { cancelled.add(id); send({ method: "notifications/cancelled", params: { requestId: id } }); const item = pending.get(id); if (item) { clearTimeout(item.timer); pending.delete(id); item.resolve(null); } } };
  };
  const call = (method, params) => begin(method, params).promise;
  const client = { child, pending, received, begin, call,
    async tool(name, args, failure = false) { const response = await call("tools/call", { name, arguments: args }); assert.equal(response.error, undefined, JSON.stringify(response.error)); assert.equal(response.result?.resultType, "complete"); assert.equal(!!response.result?.isError, failure, JSON.stringify(response.result)); return response.result.content?.[0]?.text || ""; },
    async close() { child.stdin.end(); assert.equal(await bounded(exited, "MCP EOF exit timeout"), 0); assert.equal(pending.size, 0); assert.equal(protocolError, undefined); for (const id of cancelled) assert.equal(received.has(id), false, "Cancelled request remained suppressed through EOF."); },
    async kill() { if (child.exitCode === null) child.kill(); await bounded(exited, "MCP cleanup exit timeout"); },
  };
  liveClients.add(client);
  const discovery = await call("server/discover"); assert.equal(discovery.result?.resultType, "complete"); assert.ok(discovery.result.supportedVersions.includes("2026-07-28"));
  return client;
};
const cleanup = async () => {
  for (const contents of webContents.getAllWebContents()) if (/index\.html/.test(contents.getURL())) await bounded(contents.executeJavaScript("window.__mcpHistory?.gate?.release?.();void 0"), "Release cancellation gate", 1000).catch(() => {});
  for (const client of [...liveClients]) await client.kill().catch(() => {});
  for (const socket of liveSockets) socket.destroy();
};
const watchdog = setTimeout(() => { report.failedStage = stage; report.error = "MCP history watchdog"; writeReport(); cleanup().finally(() => app.exit(1)); }, 30 * 60_000);
writeReport();
require(path.join(appDir, "desktop/main/main.cjs"));
const randomSource = (seed) => { let value = seed >>> 0; return () => { value ^= value << 13; value ^= value >>> 17; value ^= value << 5; return (value >>> 0) / 0x100000000; }; };
const atoms = ["한글", "😀", "e\u0301", "가\u11a8", "👩‍💻", "🇰🇷", "ＡＢ", "İı", "ẞß", "ΩЖ", "a\u2060b", "Z\u200dQ"];
const closeTab = async (view, file) => {
  const tabs = await waitFor(async () => {
    for (const contents of webContents.getAllWebContents()) if (/tabs\.html/.test(contents.getURL()) && await contents.executeJavaScript(`!![...document.querySelectorAll('.tab')].find(item=>item.title===${JSON.stringify(file)})`).catch(() => false)) return contents;
  }, "actual tab close button");
  const point = await tabs.executeJavaScript(`(()=>{const item=[...document.querySelectorAll('.tab')].find(item=>item.title===${JSON.stringify(file)}),button=item.querySelector('.tab-close');button.scrollIntoView({block:'nearest',inline:'nearest'});const r=button.getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};})()`);
  tabs.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...point }); tabs.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...point });
  await waitFor(async () => view.isDestroyed(), "saved document tab closed");
};

(async () => {
  const { FORMATS } = await import(pathToFileURL(path.join(appDir, "desktop/formats.js")));
  await app.whenReady(); await waitFor(async () => fs.existsSync(path.join(userData, "ai-session.json")), "app bridge");
  const client = await startClient();
  const anchorFile = path.join(docs, "keep-alive.docx"), anchor = FORMATS.docx.createBlank(); FORMATS.docx.fillBlank(anchor, "ORACLE_KEEP_ALIVE");
  const anchorBytes = anchor.toBytes(); fs.writeFileSync(anchorFile, anchorBytes); await client.tool("open_document", { path: anchorFile });
  for (let seedIndex = 0; seedIndex < options.seeds; seedIndex += 1) for (const format of ["hwpx", "docx"]) {
    const seed = (0x6d2b79f5 + seedIndex * 0x9e3779b9) >>> 0, random = randomSource(seed), atom = () => atoms[Math.floor(random() * atoms.length)];
    const trialId = `${format}-${seed.toString(16).padStart(8, "0")}`, marker = `ANCHOR_${trialId}_000`, file = path.join(docs, `${trialId}.${format}`), original = FORMATS[format].createBlank();
    const initialText = `${marker}\n둘째 문단 END_${trialId}`;
    FORMATS[format].fillBlank(original, `${marker}\n\n둘째 문단 END_${trialId}`); assert.equal(original.text(), initialText);
    const sourceBytes = original.toBytes(); fs.writeFileSync(file, sourceBytes);
    currentTrial = { format, seed, trialId, sourceSha256: sha(sourceBytes), trace: [], startedAt: new Date().toISOString(), passed: false }; report.trials.push(currentTrial);
    stage = `${trialId}:open`; await client.tool("open_document", { path: file });
    const view = await waitFor(async () => {
      for (const contents of webContents.getAllWebContents()) if (/index\.html/.test(contents.getURL()) && await contents.executeJavaScript(`(async()=>{const e=window.__kodocsEditor;return e?.format===${JSON.stringify(format)}&&(await e.text()).includes(${JSON.stringify(marker)});})()`).catch(() => false)) return contents;
    }, "trial document renderer");
    await view.executeJavaScript(`(()=>{
      const editor=window.__kodocsEditor,studio=editor.studio,run=editor.runAi;
      window.__mcpHistory={gate:null,sessions:new Set(),peakSessions:0};
      if(studio){const request=studio.kodocs.bind(studio),load=studio.loadFile.bind(studio);
        studio.kodocs=async(operation,args)=>{const result=await request(operation,args),s=window.__mcpHistory;
          if(operation==='captureSession'){s.sessions.add(result.id);s.peakSessions=Math.max(s.peakSessions,s.sessions.size);}
          if(operation==='discardSession')s.sessions.delete(args.id);
          if(operation==='validate'&&s.gate?.phase==='validate'&&!s.gate.entered){s.gate.entered=true;await new Promise(resolve=>s.gate.release=resolve);}return result;};
        studio.loadFile=async(...args)=>{const result=await load(...args),g=window.__mcpHistory.gate;if(g?.phase==='load'&&!g.entered){g.entered=true;await new Promise(resolve=>g.release=resolve);}return result;};}
      editor.runAi=async(command,args,options={})=>{const g=args?.replace?.startsWith('CANCEL_')?window.__mcpHistory.gate:null;
        if(g)options.signal.addEventListener('abort',()=>{g.aborted=true;},{once:true});
        try{if(g?.phase==='before-run'){g.entered=true;await new Promise(resolve=>g.release=resolve);if(options.signal.aborted)throw new DOMException('Cancelled before mutation','AbortError');}return await run(command,args,options);}
        finally{if(g)g.finished=true;}};
    })()`);
    const history = [initialText]; let position = 0, edits = 0, sequence = 0;
    const expected = () => history[position], text = () => view.executeJavaScript("window.__kodocsEditor.text()");
    const check = async (label) => {
      const actual = await text(), want = expected(); report.counts.checks += 1;
      if (actual !== want) { currentTrial.mismatch = { label, position, expectedSha256: sha(want), actualSha256: sha(actual), expectedUtf16Length: want.length, actualUtf16Length: actual.length, expectedSynthetic: want, actualSynthetic: actual }; throw new Error(`History oracle mismatch: ${label}`); }
      assert.deepEqual(crashes, []); assert.deepEqual(dialogs, []);
    };
    const record = (next) => { history.splice(position + 1); history.push(next); position += 1; edits += 1; };
    const keyboard = async (keyCode, modifiers = []) => { await view.executeJavaScript("window.__kodocsEditor.focus()"); view.focus(); view.sendInputEvent({ type: "keyDown", keyCode, modifiers }); view.sendInputEvent({ type: "keyUp", keyCode, modifiers }); await delay(80); };
    const operation = async (kind, details = {}) => {
      sequence += 1; stage = `${trialId}:${sequence}:${kind}`;
      const action = { step: sequence, kind, ...details, beforePosition: position, depth: history.length - 1 }; currentTrial.trace.push(action);
      if (kind === "manual") {
        const token = `M${String(sequence).padStart(3, "0")}${details.atom || atom()} `, at = details.at || (random() < 0.5 ? "start" : "end"); action.token = token; action.at = at;
        await delay(750);
        // 가짜 Cmd+↑·↓는 macOS가 문서 처음·끝 이동으로 바꿔 주지 않는다. Mac의 DOCX(ProseMirror)는 화면 선택을 직접 옮긴다.
        if (process.platform === "darwin" && await view.executeJavaScript("!!document.querySelector('.ProseMirror')")) {
          await view.executeJavaScript(`(() => { const el = document.querySelector(".ProseMirror"); el.focus(); const range = document.createRange(); range.selectNodeContents(el); range.collapse(${at === "start"}); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); })()`);
          await delay(80);
        } else await keyboard(at === "start" ? (process.platform === "darwin" ? "Up" : "Home") : (process.platform === "darwin" ? "Down" : "End"), [process.platform === "darwin" ? "meta" : "control"]);
        await view.insertText(token); record(at === "start" ? token + expected() : expected() + token); report.counts.manual += 1;
      } else if (kind === "ai") {
        const before = expected(), find = /ANCHOR_[^\s]+/.exec(before)?.[0], replace = `ANCHOR_${trialId}_${String(sequence).padStart(3, "0")}${details.atom || atom()}`; assert.ok(find); Object.assign(action, { find, replace });
        await client.tool("replace_text", { path: file, find, replace }); record(before.replace(find, replace)); report.counts.ai += 1;
      } else if (kind === "undo") {
        const count = details.steps || 1, reachable = Math.min(count, position), transport = details.transport || ["mcp", "api", "keyboard"][Math.floor(random() * 3)]; Object.assign(action, { transport, steps: count, expectedCount: reachable });
        if (transport === "keyboard") { for (let i = 0; i < count; i += 1) await keyboard("Z", [process.platform === "darwin" ? "meta" : "control"]); report.counts.shortcuts += count; }
        else if (transport === "api") assert.equal(await view.executeJavaScript(`window.__kodocsEditor.undo(${count})`), reachable);
        else { const response = await client.tool("undo_last_edit", { path: file, steps: count }); assert.equal(Number(/^(\d+)번/.exec(response)?.[1]), reachable); }
        position -= reachable; report.counts.undoRequested += count; report.counts.undoSuccessful += reachable;
      } else if (kind === "redo") {
        const reachable = position < history.length - 1, transport = details.transport || (random() < 0.5 ? "api" : "keyboard"); Object.assign(action, { transport, expectedCount: Number(reachable) });
        if (transport === "keyboard") { await keyboard(process.platform === "darwin" ? "Z" : "Y", process.platform === "darwin" ? ["meta", "shift"] : ["control"]); report.counts.shortcuts += 1; }
        else assert.equal(!!(await view.executeJavaScript("window.__kodocsEditor.redo()")), reachable);
        if (reachable) position += 1; report.counts.redoRequested += 1; report.counts.redoSuccessful += Number(reachable);
      } else if (kind === "save") {
        await client.tool("save_document", { path: file }); const disk = fs.readFileSync(file);
        assert.equal(sha(FORMATS[format].load(disk).text()), sha(expected()), "Fresh load of the actual saved file matches the model.");
        assert.equal(await view.executeJavaScript("window.__kodocsEditor.dirty"), false); action.savedSha256 = sha(disk); report.counts.save += 1;
      } else if (kind === "negative") {
        await client.tool("replace_text", { path: file, find: `NEVER_PRESENT_${trialId}_${sequence}`, replace: "SHOULD_NOT_APPEAR" }, true); report.counts.negative += 1;
      }
      await check(stage); Object.assign(action, { afterPosition: position, afterTextSha256: sha(expected()), edits });
    };
    const cancel = async (phase, context) => {
      stage = `${trialId}:cancel:${context}:${phase}`;
      const diskBefore = sha(fs.readFileSync(file)), dirtyBefore = await view.executeJavaScript("window.__kodocsEditor.dirty");
      const find = /ANCHOR_[^\s]+/.exec(expected())[0];
      await view.executeJavaScript(`window.__mcpHistory.gate={phase:${JSON.stringify(phase)},entered:false,aborted:false,finished:false};void 0`);
      const request = client.begin("tools/call", { name: "replace_text", arguments: { path: file, find, replace: `CANCEL_${trialId}_${context}_${phase}` } });
      await waitFor(() => view.executeJavaScript("window.__mcpHistory.gate.entered"), "cancellation gate");
      request.cancel(); await request.promise;
      await waitFor(() => view.executeJavaScript("window.__mcpHistory.gate.aborted"), "MCP cancellation reaches the editor signal");
      await view.executeJavaScript("window.__mcpHistory.gate.release()");
      await waitFor(() => view.executeJavaScript("window.__mcpHistory.gate.finished && !window.__kodocsEditor.busy && !document.querySelector('.ai-pill')"), "cancellation rollback completes");
      await quiet(); await check(stage);
      assert.equal(sha(fs.readFileSync(file)), diskBefore); assert.equal(await view.executeJavaScript("window.__kodocsEditor.dirty"), dirtyBefore);
      await client.call("ping", {}); assert.equal(client.received.has(request.id), false, "A cancelled request produces no result.");
      report.counts.cancelled += 1; report.cancellationChecks.push({ trialId, context, phase, textSha256: sha(expected()), diskSha256: diskBefore, dirtyPreserved: true, suppressedResponse: true });
      await view.executeJavaScript("window.__mcpHistory.gate=null;void 0");
    };
    await check("initial");
    // Minimal regression: manual -> Undo -> new AI branch -> Undo -> Redo.
    await operation("manual", { at: "end", atom: "X" }); await operation("undo", { transport: "api" });
    await operation("ai", { atom: "Y" }); await operation("undo", { transport: "mcp" }); await operation("redo", { transport: "api" });
    currentTrial.minimalBranchRegressionPassed = true;
    await operation("manual", { at: "start", atom: atom() }); await operation("manual", { at: "end", atom: atom() });
    await operation("undo", { transport: "keyboard" });
    for (const phase of format === "hwpx" ? ["validate", "load"] : ["before-run"]) await cancel(phase, "native-redo");
    await operation("redo", { transport: "keyboard" }); await operation("undo", { transport: "mcp" });
    await operation("ai", { atom: atom() }); await operation("undo", { transport: "api" }); await operation("undo", { transport: "mcp" });
    for (const phase of format === "hwpx" ? ["validate", "load"] : ["before-run"]) await cancel(phase, "after-ai-boundary");
    await operation("redo", { transport: "api" }); await operation("redo", { transport: "keyboard" }); await operation("redo", { transport: "api" }); await operation("negative");
    for (let i = 0; i < options.randomSteps; i += 1) {
      const choice = edits < 16 ? random() : 0.44 + random() * 0.56;
      if (choice < 0.22 && edits < 16) await operation("manual");
      else if (choice < 0.44 && edits < 16) await operation("ai");
      else if (choice < 0.66) await operation("undo", { steps: random() < 0.2 ? 2 : 1 });
      else if (choice < 0.83) await operation("redo");
      else if (choice < 0.94) await operation("save"); else await operation("negative");
    }
    await operation("save"); await operation("undo", { transport: "mcp", steps: 50 });
    for (let i = 0, count = history.length + 1; i < count; i += 1) await operation("redo", { transport: i % 2 ? "keyboard" : "api" });
    await operation("save"); const finalText = expected();
    const read = await client.tool("read_document", { path: file }); assert.ok(read.includes(/ANCHOR_[^\s]+/.exec(finalText)[0]));
    const retained = await view.executeJavaScript("({sessions:window.__mcpHistory.sessions.size,peak:window.__mcpHistory.peakSessions})"); assert.ok(retained.sessions <= 20); assert.ok(retained.peak <= 21);
    stage = `${trialId}:close-original`; await closeTab(view, file); await client.tool("open_document", { path: file });
    const reopened = await waitFor(async () => {
      for (const contents of webContents.getAllWebContents()) if (/index\.html/.test(contents.getURL()) && await contents.executeJavaScript(`(async()=>{const e=window.__kodocsEditor;return e?.format===${JSON.stringify(format)}&&(await e.text())===${JSON.stringify(finalText)};})()`).catch(() => false)) return contents;
    }, "actual saved document reopened");
    assert.equal(await reopened.executeJavaScript("window.__kodocsEditor.dirty"), false); assert.equal(await reopened.executeJavaScript("window.__kodocsEditor.undo()"), 0);
    stage = `${trialId}:close-reopened`; await closeTab(reopened, file); await quiet();
    assert.equal(sha(fs.readFileSync(anchorFile)), sha(anchorBytes)); report.counts.reopen += 1;
    Object.assign(currentTrial, { passed: true, acceptedEdits: edits, finalPosition: position, reachableDepth: history.length - 1, finalTextSha256: sha(finalText), retained, elapsedMs: Date.now() - Date.parse(currentTrial.startedAt) });
    writeReport(); console.log(`PASS MCP history ${packaged ? "asar" : "source"} ${trialId}: ${sequence} operations, ${edits} edits, saved and reopened.`);
  }
  stage = "final-validation"; await client.close(); const state = await quiet();
  assert.equal(liveClients.size, 0); assert.equal(report.children.started, report.children.exited); assert.ok(report.children.exitCodes.every((code) => code === 0));
  const after = fingerprint(); report.changedPaths = [...new Set([...Object.keys(report.sourceHashes), ...Object.keys(after)])].filter((file) => report.sourceHashes[file] !== after[file]); assert.deepEqual(report.changedPaths, []);
  for (const [file, digest] of Object.entries(report.harnessHashes)) assert.equal(sha(fs.readFileSync(path.join(__dirname, file))), digest, file);
  Object.assign(report, { finalState: state, harnessUnchanged: true, assetsUnchanged: true, elapsedMs: Date.now() - started, endedAt: new Date().toISOString(), passed: true });
  writeReport(); clearTimeout(watchdog); console.log(`PASS MCP history: ${report.trials.length} trials, ${report.counts.checks} oracle checks, all stdio processes exited.`); app.exit(0);
})().catch(async (error) => {
  report.failedStage = stage; report.error = error.stack || String(error); if (currentTrial) currentTrial.failed = true;
  await cleanup(); report.finalState = pendingState(); report.elapsedMs = Date.now() - started; report.endedAt = new Date().toISOString(); writeReport();
  clearTimeout(watchdog); console.error(`MCP history failed at ${stage}: ${error.stack || error}`); app.exit(1);
});
