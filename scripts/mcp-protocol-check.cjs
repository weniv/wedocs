require("./smoke-errors.cjs");
const { app, dialog, ipcMain, webContents } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { spawn } = require("node:child_process");
const readline = require("node:readline");

const root = process.env.WENOTE_MCP_PROTOCOL_ROOT, appDir = process.env.WENOTE_MCP_PROTOCOL_APP;
const fixtureRoot = process.env.WENOTE_MCP_PROTOCOL_FIXTURES || appDir;
const mcpRoot = appDir?.endsWith(".asar") ? `${appDir}.unpacked` : appDir;
const modern = process.env.WENOTE_MCP_PROTOCOL_MODERN === "1";
if (!root || !appDir) throw new Error("Run node scripts/mcp-protocol-check.mjs.");
const userData = path.join(root, "user"), docs = path.join(root, "docs"), clients = [], checks = [];
const passed = (check) => { checks.push(check); console.log(`PASS ${check}`); };
fs.mkdirSync(userData, { recursive: true }); fs.mkdirSync(docs, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ aiFolders: [docs] }));
process.env.WEDOCS_USER_DATA = userData; process.env.WEDOCS_SMOKE = "1"; process.env.CODEX_HOME = path.join(root, "codex");
app.setPath("userData", userData); app.setAppPath(appDir);
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");

const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const waitFor = async (read, label, timeout = 30_000) => {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    let timer;
    const value = await Promise.race([Promise.resolve().then(read).catch(() => null), new Promise((resolve) => { timer = setTimeout(() => resolve(null), 2000); })]).finally(() => clearTimeout(timer));
    if (value) return value; await delay(50);
  }
  throw new Error(`MCP protocol timeout: ${label}`);
};
let saveDialogGate = null, finishedSaveIPC = 0;
dialog.showSaveDialog = async (_window, options) => saveDialogGate ? (saveDialogGate.entered.resolve(), saveDialogGate.promise) : ({ canceled: false, filePath: options.defaultPath });
dialog.showMessageBox = async () => ({ response: 1 });
const originalHandle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, listener) => originalHandle(channel, channel === "doc:save" ? async (...args) => { try { return await listener(...args); } finally { finishedSaveIPC += 1; } } : listener);

const startMcp = () => {
  const child = spawn(process.execPath, [path.join(mcpRoot, "desktop/mcp/server.cjs"), "--user-data", userData], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const received = [], pending = new Map(), lines = readline.createInterface({ input: child.stdout });
  let serial = 0, stderr = "";
  child.stderr.on("data", (value) => { stderr += value.toString("utf8"); });
  lines.on("line", (line) => {
    const message = JSON.parse(line); received.push(message);
    const request = pending.get(message.id);
    if (request) { pending.delete(message.id); clearTimeout(request.timer); request.resolve(message); }
  });
  const fail = (error) => { for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error); } pending.clear(); };
  child.on("error", fail); child.stdin.on("error", fail); child.on("exit", (code) => { fail(new Error(`MCP exited ${code}: ${stderr.slice(-500)}`)); });
  const send = (message) => {
    if (modern && message.id !== undefined) message = { ...message, params: { ...message.params, _meta: {
      ...message.params?._meta, "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "wenote-protocol-electron-check", version: "1" },
    } } };
    return child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };
  const call = (method, params) => {
    const id = ++serial;
    const result = new Promise((resolve, reject) => { const timer = setTimeout(() => { pending.delete(id); reject(new Error(`MCP request timed out: ${method}`)); }, 60_000); pending.set(id, { resolve, reject, timer }); });
    send({ id, method, params }); return { id, result };
  };
  const begin = (name, args) => { const id = ++serial; send({ id, method: "tools/call", params: { name, arguments: args } }); return id; };
  const tool = async (name, args) => { const message = await call("tools/call", { name, arguments: args }).result; assert.equal(message.error, undefined); assert.equal(message.result?.isError, undefined, message.result?.content?.[0]?.text); if (modern) assert.equal(message.result.resultType, "complete"); return message.result.content[0].text; };
  const ready = async () => {
    const message = await call(modern ? "server/discover" : "initialize", modern ? {} : { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "wenote-protocol-electron-check", version: "1" } }).result;
    assert.equal(message.error, undefined);
    if (modern) { assert.equal(message.result.resultType, "complete"); assert.ok(message.result.supportedVersions.includes("2026-07-28")); }
    else assert.equal(message.result.protocolVersion, "2025-06-18");
  };
  const client = { child, received, call, begin, tool, ready, cancel: (id) => send({ method: "notifications/cancelled", params: { requestId: id } }), stop: async () => { if (child.exitCode === null) { const done = new Promise((resolve) => child.once("exit", resolve)); child.kill(); await done; } lines.close(); } };
  clients.push(client); return client;
};

require(path.join(appDir, "desktop/main/main.cjs"));
(async () => {
  const { sampleDocument } = await import(pathToFileURL(path.join(fixtureRoot, "tests/helpers.mjs")));
  const { FORMATS } = await import(pathToFileURL(path.join(appDir, "desktop/formats.js")));
  const { HwpxDocument } = await import(pathToFileURL(path.join(appDir, "desktop/hwpx/package.js")));
  const { documentWithBinaryChecksumError } = await import(pathToFileURL(path.join(fixtureRoot, "tests/helpers/hwpx-loss.mjs")));
  const { callApp, readSession } = await import(pathToFileURL(path.join(appDir, "desktop/mcp/bridge.mjs")));
  const source = path.join(docs, "취소 검사.hwpx"), original = sampleDocument("원본 문단").toBytes();
  fs.writeFileSync(source, original);
  await app.whenReady();
  const start = await waitFor(async () => { for (const item of webContents.getAllWebContents()) if (/index\.html/.test(item.getURL()) && await item.executeJavaScript("!!document.querySelector('.start')")) return item; }, "start screen");
  let temporaryWriteGate = null, publicationGate = null;
  const originalWrite = fs.promises.writeFile, originalRename = fs.promises.rename, originalLink = fs.promises.link;
  try {
    // 처음 연 파일은 시작 탭을 재사용하므로 title 대신 편집기 상태로도 확인한다.
    await start.executeJavaScript(`window.kodocs.openPaths([${JSON.stringify(source)}])`);
    const view = await waitFor(async () => await start.executeJavaScript("window.__kodocsEditor?.engine === 'rhwp'") ? start : null, "native editor");
    const first = startMcp(), second = startMcp();
    await Promise.all([first.ready(), second.ready()]);
    await first.tool("replace_text", { path: source, find: "원본 문단", replace: "저장 전 편집" });
    const initial = (await callApp(readSession(userData), "list")).find((item) => item.path === source);
    for (const method of ["read", "apply", "save", "undo"]) await assert.rejects(callApp(readSession(userData), method, {
      tab: initial.tab, expectedLoadId: initial.loadId + 1, command: method === "read" ? "read_document" : "replace_text", args: { find: "저장 전 편집", replace: "실행되면 안 됨" }, path: path.join(docs, "epoch가 다르면 쓰면 안 됨.hwpx"),
    }), { code: "STALE_DOCUMENT" });
    assert.equal(fs.existsSync(path.join(docs, "epoch가 다르면 쓰면 안 됨.hwpx")), false);
    assert.match(await second.tool("read_document", { path: source }), /저장 전 편집/);
    passed("stale tab epochs reject read, apply, save and undo before execution");
    await view.executeJavaScript("window.__protocolLastSaveId = null; window.__protocolSaveAbortReceived = false; window.kodocs.on('ai:request', p => { if(p.method === 'save') { window.__protocolLastSaveId = p.id; window.__protocolSaveAbortReceived = false; } }); window.kodocs.on('ai:cancel', p => { if(p.id === window.__protocolLastSaveId) window.__protocolSaveAbortReceived = true; }); void 0");
    const installGate = () => view.executeJavaScript(`(() => {
      const editor = window.__kodocsEditor, original = editor.prepareSave;
      let used = false;
      window.__protocolGate = { entered: false, aborted: false, finished: false };
      editor.prepareSave = async options => {
        if (used) return original(options);
        used = true;
        const gate = window.__protocolGate; gate.entered = true;
        options?.signal?.addEventListener('abort', () => { gate.aborted = true; }, { once: true });
        await new Promise(resolve => { gate.release = resolve; });
        try { return await original(options); } finally { gate.finished = true; }
      };
      window.__protocolRestore = () => { editor.prepareSave = original; };
    })()`);
    const finishGate = async () => { await view.executeJavaScript("window.__protocolGate.release()"); await waitFor(() => view.executeJavaScript("window.__protocolGate.finished"), "prepareSave finished"); await view.executeJavaScript("window.__protocolRestore()"); };
    const canceledTarget = path.join(docs, "취소하면 없어야 함.hwpx");
    await installGate();
    const requestId = first.begin("save_document", { path: source, save_as: canceledTarget });
    await waitFor(() => view.executeJavaScript("window.__protocolGate.entered"), "export gate");
    assert.match(await second.tool("read_document", { path: source }), /저장 전 편집/);
    first.cancel(requestId);
    await waitFor(() => view.executeJavaScript("window.__protocolGate.aborted"), "MCP cancellation signal");
    const oldRequestId = await view.executeJavaScript("window.__protocolLastSaveId");
    await finishGate();
    await first.call("tools/list", {}).result;
    assert.equal(first.received.some((item) => item.id === requestId), false);
    assert.equal(fs.existsSync(canceledTarget), false); assert.deepEqual(new Uint8Array(fs.readFileSync(source)), original);
    assert.equal(await view.executeJavaScript("window.__kodocsEditor.dirty"), true);
    const forged = await view.executeJavaScript(`window.kodocs.save({ bytes: new Uint8Array([1]), format:'hwpx', target:${JSON.stringify(canceledTarget)}, aiRequestId:${oldRequestId} })`);
    assert.equal(forged.code, "CANCELLED"); assert.equal(fs.existsSync(canceledTarget), false);
    passed("stdio cancellation during export leaves source, target and dirty state intact");

    await installGate();
    const eofTarget = path.join(docs, "EOF 후 쓰면 안 됨.hwpx");
    first.begin("save_document", { path: source, save_as: eofTarget });
    await waitFor(() => view.executeJavaScript("window.__protocolGate.entered"), "EOF export gate");
    const exited = new Promise((resolve) => first.child.once("exit", resolve)); first.child.stdin.end();
    await waitFor(() => view.executeJavaScript("window.__protocolGate.aborted"), "EOF cancellation signal"); await finishGate();
    assert.equal(await exited, 0); assert.equal(fs.existsSync(eofTarget), false);
    assert.match(await second.tool("read_document", { path: source }), /저장 전 편집/);
    passed("EOF aborts one client while the second client continues reading");

    fs.promises.writeFile = async (file, ...args) => {
      const result = await originalWrite(file, ...args);
      if (temporaryWriteGate && path.dirname(String(file)) === docs && String(file).endsWith(".tmp")) {
        const gate = temporaryWriteGate; temporaryWriteGate = null; gate.entered.resolve(); await gate.promise;
      }
      return result;
    };
    const writeGate = deferred(); writeGate.entered = deferred(); temporaryWriteGate = writeGate;
    const beforeIPC = finishedSaveIPC, stoppedTarget = path.join(docs, "화면 중지 후 쓰면 안 됨.hwpx");
    const stoppedSave = second.call("tools/call", { name: "save_document", arguments: { path: source, save_as: stoppedTarget } }).result;
    await writeGate.entered.promise;
    const point = await waitFor(() => view.executeJavaScript("(() => { const button=document.querySelector('[aria-label=\"AI 작업 취소\"]'); if(!button)return null; const r=button.getBoundingClientRect(); return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}; })()"), "AI stop button");
    view.sendInputEvent({ type: "mouseDown", ...point, button: "left", clickCount: 1 }); view.sendInputEvent({ type: "mouseUp", ...point, button: "left", clickCount: 1 });
    assert.equal((await stoppedSave).result.isError, true); writeGate.resolve();
    await waitFor(() => finishedSaveIPC > beforeIPC, "canceled main save IPC");
    await waitFor(() => view.executeJavaScript("!document.querySelector('.ai-pill')"), "stopped save cleanup");
    assert.equal(fs.existsSync(stoppedTarget), false); assert.equal(await view.executeJavaScript("window.__kodocsEditor.dirty"), true);
    fs.promises.writeFile = originalWrite;
    passed("physical AI stop cancels a flushed temporary write before publication");

    const third = startMcp(); await third.ready();
    await installGate();
    const tabId = JSON.parse(fs.readFileSync(path.join(userData, "ai-session.json"), "utf8")).documents.find((item) => item.path === source).tab;
    const targetOne = path.join(docs, "첫 저장.hwpx"), targetTwo = path.join(docs, "둘째 저장.hwpx");
    const one = second.tool("save_document", { path: `tab:${tabId}`, save_as: targetOne });
    await waitFor(() => view.executeJavaScript("window.__protocolGate.entered"), "first concurrent save gate");
    const two = third.tool("save_document", { path: `tab:${tabId}`, save_as: targetTwo });
    await delay(250); await finishGate();
    const result = await Promise.all([one, two]);
    assert.match(result[0], /첫 저장/); assert.match(result[1], /둘째 저장/);
    for (const file of [targetOne, targetTwo]) assert.match(HwpxDocument.load(fs.readFileSync(file)).text(), /저장 전 편집/);
    passed("two clients with distinct save_as targets each receive and create their own file");

    for (const mode of ["same-file", "save-as"]) {
      const current = (await callApp(readSession(userData), "list")).find((item) => item.tab === tabId);
      const target = mode === "same-file" ? current.path : path.join(docs, "commit 후 취소한 새 경로.hwpx");
      await second.tool("insert_content", { path: `tab:${tabId}`, markdown: `commit 경계 ${mode}` });
      const gate = deferred(); gate.entered = deferred(); publicationGate = gate;
      const publish = mode === "same-file" ? "rename" : "link", originalPublish = fs.promises[publish];
      fs.promises[publish] = async (from, to, ...options) => {
        const result = await originalPublish(from, to, ...options);
        if (String(to) === target) { gate.entered.resolve(); await gate.promise; }
        return result;
      };
      const before = finishedSaveIPC;
      const lateId = second.begin("save_document", { path: `tab:${tabId}`, ...(mode === "save-as" ? { save_as: target } : {}) });
      await gate.entered.promise;
      assert.match(HwpxDocument.load(fs.readFileSync(target)).text(), new RegExp(`commit 경계 ${mode}`));
      second.cancel(lateId);
      await waitFor(() => view.executeJavaScript("window.__protocolSaveAbortReceived"), "cancel after disk publication");
      gate.resolve(); publicationGate = null; fs.promises[publish] = originalPublish;
      await waitFor(() => finishedSaveIPC > before, "published save IPC result");
      await waitFor(() => view.executeJavaScript("!document.querySelector('.ai-pill')"), "published cancellation cleanup");
      const after = (await callApp(readSession(userData), "list")).find((item) => item.tab === tabId);
      assert.equal(after.path, target); assert.equal(after.dirty, true);
      assert.equal(await view.executeJavaScript("document.querySelector('.status-path').textContent"), target);
      assert.equal(await view.executeJavaScript("window.__kodocsEditor.dirty"), true);
      await second.tool("save_document", { path: `tab:${tabId}` });
      assert.equal(await view.executeJavaScript("window.__kodocsEditor.dirty"), false);
      passed(`late cancellation after ${mode} publication retains the actual path and revision without clearing dirty`);
    }

    await second.tool("insert_content", { path: `tab:${tabId}`, markdown: "native 저장 표시 취소 검사" });
    await view.executeJavaScript(`(() => {
      const studio=window.__kodocsEditor.studio, original=studio.kodocs.bind(studio);
      window.__protocolMarkSaved={entered:false,release:null};
      studio.kodocs=async (operation,args)=>{const result=await original(operation,args);if(operation==='markSaved'){window.__protocolMarkSaved.entered=true;await new Promise(resolve=>{window.__protocolMarkSaved.release=resolve;});}return result;};
      window.__protocolRestoreMarkSaved=()=>{studio.kodocs=original;};
    })()`);
    const markSavedId = second.begin("save_document", { path: `tab:${tabId}` });
    await waitFor(() => view.executeJavaScript("window.__protocolMarkSaved.entered"), "native markSaved completed");
    second.cancel(markSavedId);
    await waitFor(() => view.executeJavaScript("window.__protocolSaveAbortReceived"), "native markSaved cancellation");
    await view.executeJavaScript("window.__protocolMarkSaved.release()");
    await waitFor(() => view.executeJavaScript("window.__kodocsEditor.dirty && !document.querySelector('.ai-pill')"), "native dirty restored after cancellation");
    await view.executeJavaScript("window.__protocolRestoreMarkSaved()");
    await second.tool("save_document", { path: `tab:${tabId}` });
    passed("cancellation after native markSaved restores dirty and allows a subsequent save");

    await second.tool("insert_content", { path: `tab:${tabId}`, markdown: "편집기 전환 전 변경" });
    await installGate();
    const switchTarget = path.join(docs, "편집기 전환으로 취소한 저장.hwpx");
    const switchingSave = second.call("tools/call", { name: "save_document", arguments: { path: `tab:${tabId}`, save_as: switchTarget } }).result;
    await waitFor(() => view.executeJavaScript("window.__protocolGate.entered"), "engine switch save gate");
    view.send("menu:command", "view:legacyHwpx");
    await waitFor(() => view.executeJavaScript("window.__protocolGate.aborted"), "engine switch cancellation");
    assert.equal((await switchingSave).result.isError, true);
    await waitFor(() => view.executeJavaScript("!!window.__kodocsEditor?.view && window.__kodocsEditor.dirty"), "legacy editor keeps dirty");
    await finishGate(); assert.equal(fs.existsSync(switchTarget), false);
    assert.match(await second.tool("read_document", { path: `tab:${tabId}` }), /편집기 전환 전 변경/);
    view.send("menu:command", "view:legacyHwpx");
    await waitFor(() => view.executeJavaScript("window.__kodocsEditor?.engine === 'rhwp' && window.__kodocsEditor.dirty"), "native editor restored");
    passed("engine switching immediately cancels pending save and keeps the MCP queue usable");

    const verifySaveUndo = async (saveView, saveTab, format) => {
      const input = `tab:${saveTab}`, marker = `SAVE_UNDO_${format}`;
      await second.tool("save_document", { path: input });
      await second.tool("insert_content", { path: input, markdown: marker });
      const target = (await callApp(readSession(userData), "list")).find((item) => item.tab === saveTab).path;
      const gate = deferred(); gate.entered = deferred(); temporaryWriteGate = gate;
      fs.promises.writeFile = async (file, ...args) => {
        const result = await originalWrite(file, ...args);
        if (temporaryWriteGate && path.dirname(String(file)) === docs && String(file).endsWith(".tmp")) { const active = temporaryWriteGate; temporaryWriteGate = null; active.entered.resolve(); await active.promise; }
        return result;
      };
      const saving = second.call("tools/call", { name: "save_document", arguments: { path: input } }).result;
      await gate.entered.promise;
      await saveView.executeJavaScript("window.__kodocsEditor.undo()");
      assert.doesNotMatch(await saveView.executeJavaScript("window.__kodocsEditor.text()"), new RegExp(marker));
      if (format === "hwpx") assert.equal(await saveView.executeJavaScript("window.__kodocsEditor.dirty"), false, "Undo가 예전 native clean 상태까지 돌아간 실제 경계");
      gate.resolve();
      const response = await saving; fs.promises.writeFile = originalWrite;
      assert.equal(response.result.isError, true); assert.match(response.result.content[0].text, /저장하는 동안 고친 내용/);
      assert.match(FORMATS[format].load(fs.readFileSync(target)).text(), new RegExp(marker));
      await delay(500); assert.equal(await saveView.executeJavaScript("window.__kodocsEditor.dirty"), true);
      for (const command of ["redo", "undo"]) { await saveView.executeJavaScript(`window.__kodocsEditor.${command}()`); assert.equal(await saveView.executeJavaScript("window.__kodocsEditor.dirty"), true); }
      await second.tool("save_document", { path: input });
      assert.doesNotMatch(FORMATS[format].load(fs.readFileSync(target)).text(), new RegExp(marker));
      await delay(500); assert.equal(await saveView.executeJavaScript("window.__kodocsEditor.dirty"), false);
      await second.tool("insert_content", { path: input, markdown: `${marker}_NEXT` });
      await saveView.executeJavaScript("window.__kodocsEditor.undo()");
      if (format === "hwpx") assert.equal(await saveView.executeJavaScript("window.__kodocsEditor.dirty"), false, "후속 저장의 새 저장점으로 Undo하면 정상 clean");
      await second.tool("save_document", { path: input });
      assert.equal(await saveView.executeJavaScript("window.__kodocsEditor.dirty"), false);
      passed(`${format} save versus Undo keeps a changed disk baseline dirty through refresh, undo and redo until a new save`);
    };
    await verifySaveUndo(view, tabId, "hwpx");
    const wordFile = path.join(docs, "Word 저장 Undo.docx"), word = FORMATS.docx.createBlank();
    FORMATS.docx.fillBlank(word, "Word 저장 기준"); fs.writeFileSync(wordFile, word.toBytes());
    await view.executeJavaScript(`window.kodocs.openPaths([${JSON.stringify(wordFile)}])`);
    const wordTab = await waitFor(async () => (await callApp(readSession(userData), "list")).find((item) => item.path === wordFile), "Word save Undo tab");
    const wordUndoView = await waitFor(async () => { const contents = webContents.fromId(wordTab.tab); return contents && await contents.executeJavaScript("window.__kodocsEditor?.format === 'docx'") ? contents : null; }, "Word save Undo editor");
    await verifySaveUndo(wordUndoView, wordTab.tab, "docx");

    const lossFile = path.join(docs, "손실 경고.hwpx"), lossTarget = path.join(docs, "취소한 손실 저장.hwpx");
    fs.writeFileSync(lossFile, documentWithBinaryChecksumError());
    await view.executeJavaScript(`window.kodocs.openPaths([${JSON.stringify(lossFile)}])`);
    const lossView = await waitFor(async () => { for (const item of webContents.getAllWebContents()) if (item !== view && /index\.html/.test(item.getURL()) && await item.executeJavaScript("window.__kodocsEditor?.engine === 'rhwp'").catch(() => false)) return item; }, "real loss editor");
    await second.tool("replace_text", { path: lossFile, find: "그림 보존 검사", replace: "그림 보존 검사 편집" });
    const lossRequest = second.begin("save_document", { path: lossFile, save_as: lossTarget });
    await waitFor(() => lossView.executeJavaScript("document.querySelector('.rhwp-loss-dialog')?.open"), "loss confirmation");
    second.cancel(lossRequest);
    await waitFor(() => lossView.executeJavaScript("!document.querySelector('.rhwp-loss-dialog') && !document.querySelector('.ai-pill')"), "canceled warning closes");
    assert.equal(fs.existsSync(lossTarget), false); assert.equal(await lossView.executeJavaScript("window.__kodocsEditor.dirty"), true);
    passed("cancellation closes real native content-loss confirmation and prevents saving");

    // 저장 경로를 고르는 native dialog가 뒤늦게 답해도 취소 이후에는 쓰지 않는다.
    await lossView.executeJavaScript("window.kodocs.newDocument('docx')");
    const unsaved = await waitFor(() => { const state = JSON.parse(fs.readFileSync(path.join(userData, "ai-session.json"), "utf8")); return state.documents.find((item) => !item.path && item.format === "docx"); }, "unsaved Word tab");
    const wordView = await waitFor(async () => { const contents = webContents.fromId(unsaved.tab); return contents && await contents.executeJavaScript("window.__kodocsEditor?.format === 'docx'") ? contents : null; }, "Word editor");
    await wordView.executeJavaScript("window.__saveCanceled = false; window.kodocs.on('ai:cancel', () => { window.__saveCanceled = true; }); void 0");
    const dialogGate = deferred(); dialogGate.entered = deferred(); saveDialogGate = dialogGate;
    const nativeTarget = path.join(docs, "취소한 저장 창.docx");
    // MCP 도구는 새 문서의 save_as를 요구한다. 아래는 같은 내부 AI 통로의 저장 대화상자 수명도 직접 검증한다.
    const controller = new AbortController();
    const nativeSave = callApp(readSession(userData), "save", { tab: unsaved.tab }, { signal: controller.signal });
    const nativeCanceled = assert.rejects(nativeSave, { code: "CANCELLED" });
    await dialogGate.entered.promise; controller.abort(); await nativeCanceled;
    await waitFor(() => wordView.executeJavaScript("window.__saveCanceled"), "native dialog cancellation signal");
    const beforeDialogIPC = finishedSaveIPC; dialogGate.resolve({ canceled: false, filePath: nativeTarget }); saveDialogGate = null;
    await waitFor(() => finishedSaveIPC > beforeDialogIPC, "late native dialog result");
    assert.equal(fs.existsSync(nativeTarget), false);
    passed("late native Save dialog approval cannot commit a canceled AI bridge request");

    for (const format of ["hwpx", "docx"]) for (const mode of ["before-save", "after-publication"]) {
      const directory = path.join(docs, `alias-${format}-${mode}`), inside = path.join(directory, "inside"), outside = path.join(directory, "outside"), shortcut = path.join(directory, "shortcut");
      fs.mkdirSync(inside, { recursive: true }); fs.mkdirSync(outside);
      fs.symlinkSync(inside, shortcut, process.platform === "win32" ? "junction" : "dir");
      const marker = `ALIAS_SOURCE_${format}_${mode}`, changed = `ALIAS_EDIT_${format}_${mode}`;
      const document = FORMATS[format].createBlank(); FORMATS[format].fillBlank(document, marker);
      const originalBytes = Buffer.from(document.toBytes()), actualFile = path.join(inside, `source.${format}`), otherFile = path.join(outside, `source.${format}`), aliasFile = path.join(shortcut, `source.${format}`);
      fs.writeFileSync(actualFile, originalBytes); fs.writeFileSync(otherFile, originalBytes);
      const swap = () => {
        assert.ok(fs.lstatSync(shortcut).isSymbolicLink());
        if (process.platform === "win32") fs.rmdirSync(shortcut); else fs.unlinkSync(shortcut);
        fs.symlinkSync(outside, shortcut, process.platform === "win32" ? "junction" : "dir");
      };
      await second.tool("open_document", { path: aliasFile });
      const aliasTab = (await callApp(readSession(userData), "list")).find(item => item.path === aliasFile);
      assert.ok(aliasTab); const aliasView = webContents.fromId(aliasTab.tab);
      await second.tool("replace_text", { path: aliasFile, find: marker, replace: changed });
      if (mode === "before-save") {
        swap();
        const refused = await second.call("tools/call", { name: "save_document", arguments: { path: `tab:${aliasTab.tab}` } }).result;
        assert.equal(refused.result.isError, true); assert.match(refused.result.content[0].text, /다른 프로그램/);
        assert.deepEqual(fs.readFileSync(actualFile), originalBytes); assert.deepEqual(fs.readFileSync(otherFile), originalBytes);
        assert.equal(await aliasView.executeJavaScript("window.__kodocsEditor.dirty"), true);
        const recovered = path.join(inside, `recovered.${format}`);
        await second.tool("save_document", { path: `tab:${aliasTab.tab}`, save_as: recovered });
        assert.ok(FORMATS[format].load(fs.readFileSync(recovered)).text().includes(changed));
        assert.equal(await aliasView.executeJavaScript("window.__kodocsEditor.dirty"), false);
        passed(`${format} same-byte junction replacement rejects the original save and permits an explicit new target`);
      } else {
        let swapped = false;
        fs.promises.rename = async (from, to, ...args) => {
          const result = await originalRename(from, to, ...args);
          if (!swapped && String(to) === actualFile) { swapped = true; swap(); }
          return result;
        };
        let saved;
        try { saved = await second.tool("save_document", { path: `tab:${aliasTab.tab}` }); }
        finally { fs.promises.rename = originalRename; }
        assert.equal(swapped, true); assert.ok(saved.includes(actualFile));
        assert.deepEqual(fs.readFileSync(otherFile), originalBytes);
        assert.ok(FORMATS[format].load(fs.readFileSync(actualFile)).text().includes(changed));
        assert.equal(await aliasView.executeJavaScript("document.querySelector('.status-path').textContent"), actualFile);
        assert.equal(await aliasView.executeJavaScript("window.__kodocsEditor.dirty"), false);
        const committed = (await callApp(readSession(userData), "list")).find(item => item.tab === aliasTab.tab);
        assert.equal(committed.path, actualFile);
        await second.tool("insert_content", { path: `tab:${aliasTab.tab}`, markdown: "FOLLOWUP_ALIAS_EDIT" });
        await second.tool("save_document", { path: `tab:${aliasTab.tab}` });
        assert.ok(FORMATS[format].load(fs.readFileSync(actualFile)).text().includes("FOLLOWUP_ALIAS_EDIT"));
        assert.deepEqual(fs.readFileSync(otherFile), originalBytes);
        passed(`${format} junction replacement after publication retains the actual committed path and supports another save`);
      }
    }

    if (process.env.WENOTE_MCP_PROTOCOL_REPORT) fs.writeFileSync(process.env.WENOTE_MCP_PROTOCOL_REPORT, JSON.stringify({ passed: true, runtime: appDir.endsWith(".asar") ? "package-asar" : "source", protocol: modern ? "2026-07-28" : "2025-06-18", coreVersion: JSON.parse(fs.readFileSync(path.join(appDir, "desktop/rhwp-core/package.json"), "utf8")).version, checks, limits: ["host Electron loads the selected app sources or asar; the installed launcher is checked separately", "native Save dialog used a mocked response; only prevention of a late commit was verified", "published disk commits are not rolled back"] }, null, 2));
    for (const client of clients) await client.stop(); app.exit(0);
  } catch (error) {
    temporaryWriteGate?.resolve(); publicationGate?.resolve(); saveDialogGate?.resolve({ canceled: true }); fs.promises.writeFile = originalWrite; fs.promises.rename = originalRename; fs.promises.link = originalLink;
    console.error(error);
    if (process.env.WENOTE_MCP_PROTOCOL_REPORT) fs.writeFileSync(process.env.WENOTE_MCP_PROTOCOL_REPORT, JSON.stringify({ passed: false, checks, error: error.stack || String(error) }, null, 2));
    for (const client of clients) await client.stop(); app.exit(1);
  }
})().catch((error) => { console.error(error); app.exit(1); });
