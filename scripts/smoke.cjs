require("./smoke-errors.cjs");
// Electron 안에서 도는 점검 (scripts/smoke.mjs가 띄운다).
// 임시 사용자 폴더에서 문서(HWPX, DOCX)를 만들어 열고, 사람처럼 타자를 치고, MCP 서버(AI 연결)로 고친 뒤 저장해 다시 읽어 본다.
// 옛 HWP는 HWPX로 바꿔 열고, 저장하면 원본 옆 같은 이름의 .hwpx가 되는지 본다 (원본 .hwp는 그대로).
const { app, BrowserWindow, Menu, dialog, ipcMain, webContents } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");

const root = process.env.WEDOCS_SMOKE_ROOT;
const appDir = process.env.WEDOCS_SMOKE_APP;
if (!root || !appDir) throw new Error("Run npm run smoke.");
const userData = path.join(root, "user-data");
const docs = path.join(root, "docs");
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(docs, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ aiFolders: [docs] }));
process.env.WEDOCS_USER_DATA = userData;
process.env.WEDOCS_SMOKE = "1";
process.env.CODEX_HOME = path.join(root, "codex");
app.setPath("userData", userData);
app.setAppPath(appDir);
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");

const failures = [];
// 일부러 멈추게 한 탭 (그 탭의 멈춤과 '다시 열었어요' 알림은 실패로 세지 않는다)
let expectCrash = false;
const crashNotes = [];
app.on("web-contents-created", (_event, contents) => {
  contents.on("console-message", (event) => {
    if (event.level === "error" && !/Autofill/.test(event.message)) failures.push(event.message);
  });
  contents.on("render-process-gone", (_event, details) => (expectCrash ? null : failures.push(JSON.stringify(details))));
});
// 묻는 창(question)에 고를 답 (기본은 두 번째 단추)
let questionAnswer = 1;
const questions = [];
dialog.showMessageBox = async (_win, options) => {
  const value = options || _win;
  if (value.type === "error") (expectCrash ? crashNotes : failures).push(`${value.message} ${value.detail || ""}`);
  if (value.type === "question") {
    questions.push(value);
    return { response: questionAnswer };
  }
  return { response: 1 };
};
// 저장 창: 권한 자리(defaultPath)를 그대로 고른 것으로 한다
const saveDialogs = [];
dialog.showSaveDialog = async (_win, options) => {
  const value = options || _win;
  saveDialogs.push(value);
  return { canceled: false, filePath: value.defaultPath };
};

const waitFor = async (fn, label, ms = 30000) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    let timer;
    const value = await Promise.race([
      Promise.resolve().then(fn).catch(() => null),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), Math.min(3000, deadline - Date.now())); }),
    ]).finally(() => clearTimeout(timer));
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Smoke test timed out: ${label}`);
};

/** MCP 서버를 AI 앱처럼 띄운다 (실행 파일을 Node 모드로) */
const startMcp = () => {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
  const child = spawn(process.execPath, [path.join(appDir, "desktop/mcp/server.cjs").replace(/app\.asar(?=[\\/])/, "app.asar.unpacked"), "--user-data", userData], {
    env,
    stdio: ["pipe", "pipe", "inherit"],
  });
  let buffer = "";
  const waiting = new Map();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const message = JSON.parse(buffer.slice(0, index));
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
      const request = waiting.get(message.id);
      if (request) { clearTimeout(request.timer); waiting.delete(message.id); request.resolve(message); }
    }
  });
  let id = 0;
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const requestId = ++id;
      const timer = setTimeout(() => { waiting.delete(requestId); reject(new Error(`MCP smoke timeout: ${method}`)); }, 60000);
      waiting.set(requestId, { resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params })}\n`);
    });
  const failPending = (error) => { for (const request of waiting.values()) { clearTimeout(request.timer); request.reject(error); } waiting.clear(); };
  child.on("error", failPending);
  child.stdin.on("error", failPending);
  child.on("exit", (code) => failPending(new Error(`MCP smoke exit: ${code}`)));
  const tool = async (name, args) => {
    const response = await call("tools/call", { name, arguments: args });
    const text = response.result?.content?.[0]?.text || JSON.stringify(response.error);
    if (response.result?.isError) throw new Error(`${name}: ${text}`);
    return text;
  };
  return {
    call, tool,
    beginTool(name, args) {
      const requestId = ++id;
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: requestId, method: "tools/call", params: { name, arguments: args } })}\n`);
      return requestId;
    },
    cancel(requestId) { child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId } })}\n`); },
    stop: () => child.kill(),
  };
};

require(path.join(appDir, "desktop/main/main.cjs"));

(async () => {
  const { createBlankDocument } = await import(path.join(appDir, "desktop/hwpx/blank.js").replace(/\\/g, "/").replace(/^([A-Za-z]):/, "file:///$1:"));
  const { fillBlankDocument } = await import(path.join(appDir, "desktop/hwpx/ops.js").replace(/\\/g, "/").replace(/^([A-Za-z]):/, "file:///$1:"));
  const { HwpxDocument } = await import(path.join(appDir, "desktop/hwpx/package.js").replace(/\\/g, "/").replace(/^([A-Za-z]):/, "file:///$1:"));
  const { FORMATS } = await import(path.join(appDir, "desktop/formats.js").replace(/\\/g, "/").replace(/^([A-Za-z]):/, "file:///$1:"));
  const docxFile = path.join(docs, "점검.docx");
  const docx = FORMATS.docx.createBlank({ title: "점검" });
  FORMATS.docx.fillBlank(docx, "# Word 점검\n\n본문 첫 줄\n\n- 목록 하나\n\n| 항목 | 내용 |\n| --- | --- |\n| 장소 | 미정 |");
  fs.writeFileSync(docxFile, docx.toBytes());
  const file = path.join(docs, "점검.hwpx");
  const doc = createBlankDocument({ title: "점검" });
  fillBlankDocument(doc, "# 점검 문서\n\n본문 첫 줄\n\n| 항목 | 내용 |\n| --- | --- |\n| 장소 | 미정 |");
  fs.writeFileSync(file, doc.toBytes());
  await app.whenReady();

  let mcp = null;
  try {
    // 시작 화면에서 연다
    const start = await waitFor(async () => {
      const contents = webContents.getAllWebContents().find((item) => /index\.html/.test(item.getURL()));
      return contents && (await contents.executeJavaScript("!!document.querySelector('.start')")) ? contents : null;
    }, "시작 화면");
    await start.executeJavaScript(`window.kodocs.openPaths([${JSON.stringify(file)}])`);
    const view = await waitFor(async () => ((await start.executeJavaScript("!!window.__kodocsEditor")) ? start : null), "편집기");
    assert.match(await view.executeJavaScript("window.__kodocsEditor.text()"), /점검 문서/);
    const labels = Menu.getApplicationMenu().items.map((item) => item.label);
    assert.deepEqual(labels.filter((label) => ![app.name, "윈도우"].includes(label)), ["파일", "편집", "보기", "입력", "서식", "쪽", "표", "도구", "AI", "도움말"]);
    if (process.platform === "win32") assert.ok(BrowserWindow.getAllWindows().every((win) => !win.isMenuBarAutoHide() && win.isMenuBarVisible()), "Windows 메뉴 줄 항상 보임");

    // 새 엔진: 앱 스킴에서 studio → MCP → 저장 → 다시 열기 → 실행 취소.
    assert.equal(await view.executeJavaScript("window.__kodocsEditor.engine"), "rhwp");
    assert.match(await view.executeJavaScript("window.__kodocsEditor.studio.element.src"), /^wenote-kodocs:\/\/app\/rhwp-studio\//);
    view.focus();
    const wasBold = await view.executeJavaScript("(async () => { const e = window.__kodocsEditor; await e.command('edit:selectAll'); await e.focus(); return e.look.bold; })()");
    const modifier = process.platform === "darwin" ? "meta" : "control";
    view.sendInputEvent({ type: "keyDown", keyCode: "B", modifiers: [modifier] });
    view.sendInputEvent({ type: "keyUp", keyCode: "B", modifiers: [modifier] });
    await waitFor(() => view.executeJavaScript(`window.__kodocsEditor.look.bold === ${!wasBold}`), "메뉴 단축키를 편집기가 직접 받음");
    assert.equal(await view.executeJavaScript("window.__kodocsEditor.undo()"), 1);
    console.log("native menus (한글 차례 + AI), visible menu bar and editor Ctrl+B ok");
    mcp = startMcp();
    await mcp.call("initialize", { protocolVersion: "2025-06-18" });
    assert.match(await mcp.tool("replace_text", { path: "점검.hwpx", find: "미정", replace: "rhwp 장소" }), /1곳을 바꿨어요[\s\S]*탭에서 바로 고쳤어요/);
    assert.match(await mcp.tool("read_document", { path: "점검.hwpx" }), /rhwp 장소/);
    assert.match(await mcp.tool("document_info", { path: "점검.hwpx" }), /화면 배치: \d+쪽 \(rhwp 미리보기 기준\)/);
    // 그래프·그림 도구: 앱 화면이 차트를 PNG로 그려 넣고, 번호로 고치고 지운다. 세 번의 편집을 실행 취소 세 번으로 되돌린다
    assert.match(await mcp.tool("insert_chart", { path: "점검.hwpx", type: "bar", title: "점검", labels: ["가", "나"], series: [{ name: "값", values: [3, 5] }] }), /그림을 넣었어요[\s\S]*그림 1번[\s\S]*탭에서 바로 고쳤어요/);
    assert.match(await mcp.tool("list_pictures", { path: "점검.hwpx" }), /그림 1개[\s\S]*그림 1: .*글자처럼/);
    assert.match(await mcp.tool("set_picture", { path: "점검.hwpx", picture: 1, width_mm: 60 }), /그림 1을\(를\) 고쳤어요[\s\S]*폭 60mm/);
    assert.match(await mcp.tool("delete_picture", { path: "점검.hwpx", picture: 1 }), /그림 1을\(를\) 지웠어요/);
    assert.match(await mcp.tool("list_pictures", { path: "점검.hwpx" }), /그림이 없어요/);
    assert.match(await mcp.tool("undo_last_edit", { path: "점검.hwpx", steps: 3 }), /3번 되돌렸어요/);
    assert.match(await mcp.tool("read_document", { path: "점검.hwpx" }), /rhwp 장소/);
    console.log("MCP insert_chart·list_pictures·set_picture·delete_picture on rhwp tab ok");
    // stdio 취소 → 앱 소켓 종료 → renderer AbortSignal → 엔진 교체 전 정지.
    await view.executeJavaScript(`(() => {
      const editor = window.__kodocsEditor, studio = editor.studio;
      const request = editor.runAi, kodocs = studio.kodocs.bind(studio);
      window.__cancelWaiting = false; window.__cancelReceived = false; window.__cancelFinished = false;
      editor.runAi = (command, args, options) => {
        if (args.replace === '취소한 AI 내용') options.signal.addEventListener('abort', () => { window.__cancelReceived = true; }, { once: true });
        return request(command, args, options).finally(() => { window.__cancelFinished = true; });
      };
      studio.kodocs = async (operation, args) => {
        if (operation === 'validate') {
          window.__cancelWaiting = true;
          await new Promise(resolve => { window.__continueCancel = resolve; });
        }
        return kodocs(operation, args);
      };
      window.__restoreCancelProbe = () => { editor.runAi = request; studio.kodocs = kodocs; };
    })()`);
    try {
      const requestId = mcp.beginTool("replace_text", { path: "점검.hwpx", find: "rhwp 장소", replace: "취소한 AI 내용" });
      await waitFor(() => view.executeJavaScript("window.__cancelWaiting"), "AI 검사 대기");
      await new Promise((resolve) => setTimeout(resolve, 3000));
      assert.equal(await view.executeJavaScript("!!document.querySelector('.ai-pill button')"), true, "오래 걸리는 AI 작업은 2.5초 뒤에도 진행 표시와 취소 버튼을 유지한다");
      mcp.cancel(requestId);
      await waitFor(() => view.executeJavaScript("window.__cancelReceived"), "MCP 취소가 renderer까지 전달됨");
      await view.executeJavaScript("window.__continueCancel()");
      await waitFor(() => view.executeJavaScript("window.__cancelFinished"), "취소한 AI 편집 정리");
      assert.match(await mcp.tool("read_document", { path: "점검.hwpx" }), /rhwp 장소/);
      assert.doesNotMatch(await view.executeJavaScript("window.__kodocsEditor.text()"), /취소한 AI 내용/);
      await view.executeJavaScript("window.__cancelWaiting = false; window.__cancelReceived = false; window.__cancelFinished = false");
      mcp.beginTool("replace_text", { path: "점검.hwpx", find: "rhwp 장소", replace: "취소한 AI 내용" });
      await waitFor(() => view.executeJavaScript("window.__cancelWaiting"), "화면 취소 점검 대기");
      const cancelPoint = await view.executeJavaScript("(() => { const b = document.querySelector('[aria-label=\"AI 작업 취소\"]'); if (!b || getComputedStyle(b).pointerEvents === 'none') return null; const r = b.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()");
      assert.ok(cancelPoint, "취소 버튼을 누를 수 있다");
      view.sendInputEvent({ type: "mouseDown", ...cancelPoint, button: "left", clickCount: 1 });
      view.sendInputEvent({ type: "mouseUp", ...cancelPoint, button: "left", clickCount: 1 });
      await waitFor(() => view.executeJavaScript("window.__cancelReceived"), "사용자가 화면에서 AI 작업 취소");
      await view.executeJavaScript("window.__continueCancel()");
      await waitFor(() => view.executeJavaScript("window.__cancelFinished && !document.querySelector('.ai-pill')"), "취소 후 진행 표시 정리");
      assert.match(await mcp.tool("read_document", { path: "점검.hwpx" }), /rhwp 장소/);
    } finally { await view.executeJavaScript("window.__continueCancel?.(); window.__restoreCancelProbe()"); }
    console.log("MCP cancellation reaches renderer and prevents AI commit ok");
    const rhwpBackupDir = path.join(userData, "backups");
    await waitFor(async () => fs.existsSync(rhwpBackupDir) && fs.readdirSync(rhwpBackupDir).some((name) => name.endsWith(".json")
      && JSON.parse(fs.readFileSync(path.join(rhwpBackupDir, name), "utf8")).filePath === file), "새 엔진의 자동 보관본", 15000);
    const clearedDuringSwitch = [];
    const observeBackup = (event, payload) => { if (event.sender === view && (!payload || payload.clear || !payload.bytes)) clearedDuringSwitch.push(true); };
    ipcMain.on("doc:backup", observeBackup);
    try {
      view.send("menu:command", "view:legacyHwpx");
      await waitFor(() => view.executeJavaScript("!!window.__kodocsEditor?.view && window.__kodocsEditor.dirty"), "고친 내용을 이전 편집기로 옮김");
      view.send("menu:command", "view:legacyHwpx");
      await waitFor(() => view.executeJavaScript("window.__kodocsEditor?.engine === 'rhwp' && window.__kodocsEditor.dirty"), "고친 내용을 새 엔진으로 옮김");
      assert.equal(clearedDuringSwitch.length, 0, "엔진을 바꾸는 동안 dirty·보관본을 잠깐이라도 지우지 않는다");
      assert.match(await view.executeJavaScript("window.__kodocsEditor.text()"), /rhwp 장소/);
      assert.doesNotMatch(await view.executeJavaScript("document.querySelector('.notice')?.textContent || ''"), /자동 보관본.*되살렸어요/, "엔진 전환을 보관본 복구라고 잘못 알리지 않는다");
    } finally { ipcMain.removeListener("doc:backup", observeBackup); }
    // 엔진을 바꾸면 앞 엔진의 실행 취소 기록을 넘기지 않으므로 이 탭에서 새 AI 단계를 만든다.
    await mcp.tool("replace_text", { path: "점검.hwpx", find: "rhwp 장소", replace: "새 엔진 장소" });
    await mcp.tool("replace_text", { path: "점검.hwpx", find: "새 엔진 장소", replace: "rhwp 장소" });
    console.log("dirty engine switching preserves recovery backup ok");
    assert.match(await mcp.tool("save_document", { path: "점검.hwpx" }), /저장했어요/);
    assert.match(HwpxDocument.load(fs.readFileSync(file)).text(), /rhwp 장소/);
    const rhwpSaved = fs.readFileSync(file);
    const reopenFile = path.join(docs, "rhwp 재열기.hwpx");
    fs.writeFileSync(reopenFile, rhwpSaved);
    await view.executeJavaScript(`window.kodocs.openPaths([${JSON.stringify(reopenFile)}])`);
    const rhwpReopenedView = await waitFor(async () => {
      for (const contents of webContents.getAllWebContents()) if (contents !== view && /index\.html/.test(contents.getURL())
        && await contents.executeJavaScript("(async () => window.__kodocsEditor?.engine === 'rhwp' && (await window.__kodocsEditor.text()).includes('rhwp 장소'))()")) return contents;
      return false;
    }, "rhwp 저장본 재열기");
    // 새 엔진의 실제 renderer 강제 종료: 보관본으로 복구한 뒤에도 원본의 revision을 지킨다.
    await mcp.tool("replace_text", { path: reopenFile, find: "rhwp 장소", replace: "보호할 편집" });
    const recoveryMeta = await waitFor(async () => {
      for (const name of fs.readdirSync(rhwpBackupDir).filter((value) => value.endsWith(".json"))) {
        const meta = JSON.parse(fs.readFileSync(path.join(rhwpBackupDir, name), "utf8"));
        if (meta.filePath !== reopenFile) continue;
        const bytes = fs.readFileSync(path.join(rhwpBackupDir, `${name.slice(0, -5)}.hwpx`));
        if (HwpxDocument.load(bytes).text().includes("보호할 편집")) return meta;
      }
      return false;
    }, "새 엔진의 복구할 보관본", 15000);
    assert.match(recoveryMeta.revision?.sha256 || "", /^[a-f0-9]{64}$/);
    console.log("native renderer recovery backup ready");
    expectCrash = true;
    rhwpReopenedView.forcefullyCrashRenderer();
    await waitFor(async () => !rhwpReopenedView.isCrashed() && rhwpReopenedView.executeJavaScript("(async () => window.__kodocsEditor?.engine === 'rhwp' && window.__kodocsEditor.dirty && (await window.__kodocsEditor.text()).includes('보호할 편집'))()"), "새 엔진 강제 종료 뒤 보관본 복구");
    await waitFor(async () => crashNotes.some((note) => note.includes("마지막 자동 보관본")), "새 엔진 복구 알림");
    console.log("native renderer restarted from backup");
    expectCrash = false;
    crashNotes.length = 0;
    const external = FORMATS.hwpx.createBlank({ title: "외부 수정" });
    FORMATS.hwpx.fillBlank(external, "다른 프로그램에서 저장한 내용");
    const externalBytes = external.toBytes();
    fs.writeFileSync(reopenFile, externalBytes);
    await assert.rejects(mcp.tool("save_document", { path: reopenFile }), /다른 프로그램.*다른 이름으로 저장/);
    assert.deepEqual(new Uint8Array(fs.readFileSync(reopenFile)), externalBytes);
    assert.equal(await rhwpReopenedView.executeJavaScript("window.__kodocsEditor.dirty"), true);
    fs.rmSync(reopenFile);
    assert.match(await mcp.tool("read_document", { path: reopenFile }), /보호할 편집/, "원본이 없어져도 열린 문서를 읽을 수 있다");
    await assert.rejects(mcp.tool("save_document", { path: reopenFile }), /파일이 없어졌어요/);
    assert.equal(fs.existsSync(reopenFile), false);
    const protectedCopy = path.join(docs, "보호한 새 파일.hwpx");
    assert.match(await mcp.tool("save_document", { path: reopenFile, save_as: protectedCopy }), /저장했어요/);
    assert.match(HwpxDocument.load(fs.readFileSync(protectedCopy)).text(), /보호할 편집/);
    assert.equal(await rhwpReopenedView.executeJavaScript("window.__kodocsEditor.dirty"), false);
    console.log("native renderer crash recovery, external edit/deletion protection, save_as recovery ok");
    rhwpReopenedView.send("menu:command", "view:legacyHwpx");
    await waitFor(async () => rhwpReopenedView.executeJavaScript("!!window.__kodocsEditor?.view"), "재열기 탭 이전 편집기");
    assert.equal(await mcp.tool("undo_last_edit", { path: "점검.hwpx" }), "1번 되돌렸어요.");
    assert.match(await view.executeJavaScript("window.__kodocsEditor.text()"), /새 엔진 장소/);
    assert.match(await mcp.tool("save_document", { path: "점검.hwpx" }), /저장했어요/);
    mcp.stop();
    mcp = null;
    // 이전 편집기도 같은 백업·복구·DOCX 시험을 계속 지킨다.
    view.send("menu:command", "view:legacyHwpx");
    await waitFor(async () => view.executeJavaScript("!!window.__kodocsEditor?.view"), "이전 편집기 대비책");
    await view.executeJavaScript("localStorage.setItem('kodocs.legacyHwpx', 'true')");
    console.log("rhwp app scheme, MCP round trip, save/reopen/undo, legacy fallback ok");

    // 사람처럼 친다: 첫 문단 끝에서 Enter, 글자, 굵게
    await view.executeJavaScript(`(() => {
      const ed = window.__kodocsEditor; const v = ed.view; const Sel = v.state.selection.constructor;
      v.dispatch(v.state.tr.setSelection(Sel.near(v.state.doc.resolve(v.state.doc.child(0).nodeSize - 1))));
      v.someProp("handleKeyDown", (f) => f(v, new KeyboardEvent("keydown", { key: "Enter" })));
      for (const ch of "사람이 친 글 ") v.dispatch(v.state.tr.insertText(ch));
      ed.commands.bold();
      for (const ch of "굵게") v.dispatch(v.state.tr.insertText(ch));
    })()`);

    // 고친 뒤 조금 있으면 자동 보관본이 생긴다 (앱이 갑자기 꺼져도 되살리게)
    const backups = path.join(userData, "backups");
    const backupMeta = await waitFor(async () => {
      const name = fs.existsSync(backups) && fs.readdirSync(backups).find((item) => item.endsWith(".json"));
      return name ? JSON.parse(fs.readFileSync(path.join(backups, name), "utf8")) : null;
    }, "자동 보관본", 15000);
    assert.equal(backupMeta.filePath, file);
    assert.equal(backupMeta.format, "hwpx");
    assert.match(HwpxDocument.load(fs.readFileSync(path.join(backups, fs.readdirSync(backups).find((item) => item.endsWith(".hwpx"))))).text(), /사람이 친 글 굵게/);

    // AI 연결: MCP 서버 → 앱 통로 → 열린 문서를 그 자리에서 고친다
    mcp = startMcp();
    const init = await mcp.call("initialize", { protocolVersion: "2025-06-18" });
    assert.equal(init.result.serverInfo.name, "wedocs");
    assert.match(await mcp.tool("get_open_documents", {}), /점검\.hwpx.*저장하지 않은/);
    assert.match(await mcp.tool("read_document", { path: "점검.hwpx" }), /사람이 친 글 굵게/, "저장 안 한 내용까지 읽는다");
    assert.match(await mcp.tool("set_table_cells", { path: "점검.hwpx", table: 1, cells: [{ row: 2, col: 2, text: "본관 3층" }] }), /탭에서 바로 고쳤어요/);
    assert.match(await mcp.tool("set_table_cells", { path: "점검.hwpx", table: 1, cells: [{ row: 2, col: 2, format: { size: 9, align: "left", vertical_align: "top" } }] }), /탭에서 바로 고쳤어요/);
    assert.match(await mcp.tool("format_table", { path: "점검.hwpx", table: 1, format: { bold: false, padding_mm: { top: 1.5, bottom: 1.5, left: 2.5, right: 2.5 } } }), /표 1의 칸 \d+개 서식을 바꿨어요[\s\S]*탭에서 바로 고쳤어요/);
    assert.match(await mcp.tool("read_document", { path: "점검.hwpx", table: 1, include_format: true }), /\(2,2\) \[9pt, 정렬 left, 세로 top[\],]/);
    assert.match(await mcp.tool("document_info", { path: "점검.hwpx" }), /화면 배치: \d+쪽[\s\S]*빈 쪽:/);
    assert.match(await view.executeJavaScript("window.__kodocsEditor.text()"), /본관 3층/);
    await waitFor(async () => (await view.executeJavaScript("document.querySelectorAll('.ai-flash').length")) > 0 || null, "AI가 고친 곳 표시", 3000);
    assert.match(await mcp.tool("insert_content", { path: "점검.hwpx", markdown: "## 덧붙임\n\n- AI가 넣은 목록" }), /넣었어요/);

    // 저장(사람이 Ctrl+S) → 파일을 다시 읽어 본다
    await view.executeJavaScript("window.__kodocsEditor && true");
    const saved = await view.executeJavaScript(`(async () => {
      const bytes = window.__kodocsEditor.toBytes();
      return window.kodocs.save({ bytes });
    })()`);
    assert.equal(saved.filePath, file);
    const reopened = HwpxDocument.load(fs.readFileSync(file));
    const text = reopened.text();
    for (const expected of ["사람이 친 글 굵게", "본관 3층", "덧붙임", "AI가 넣은 목록"]) assert.match(text, new RegExp(expected));
    // window.kodocs.save는 저장만 한다. 화면이 저장한 것으로 알면 자동 보관본을 지운다
    await view.executeJavaScript("window.__kodocsEditor.markSaved()");
    await waitFor(async () => fs.readdirSync(backups).length === 0 || null, "저장하면 자동 보관본을 지운다", 5000);

    // 지난번에 저장하지 않고 꺼져 남은 보관본: 켤 때 묻고, 되살리면 고친 내용이 있는 탭으로 열린다 (원래 파일은 그대로)
    const lost = createBlankDocument({ title: "되살림" });
    fillBlankDocument(lost, "# 되살릴 문서\n\n꺼지기 전에 고친 글");
    const lostFile = path.join(docs, "되살림.hwpx");
    fs.writeFileSync(lostFile, doc.toBytes());
    const lostOriginal = fs.readFileSync(lostFile);
    fs.mkdirSync(backups, { recursive: true });
    fs.writeFileSync(path.join(backups, "smoke-restore-0001.hwpx"), lost.toBytes());
    fs.writeFileSync(path.join(backups, "smoke-restore-0001.json"), JSON.stringify({ filePath: lostFile, sourcePath: null, name: "되살림.hwpx", format: "hwpx", savedAt: new Date().toISOString() }));
    questionAnswer = 0;
    await globalThis.__kodocsOfferBackups();
    questionAnswer = 1;
    assert.match(questions.at(-1).message, /저장하지 않은 문서 1개를 되살릴까요/);
    assert.match(questions.at(-1).detail, /되살림\.hwpx/);
    const restored = await waitFor(async () => {
      for (const contents of webContents.getAllWebContents()) {
        if (/index\.html/.test(contents.getURL()) && (await contents.executeJavaScript("!!window.__kodocsEditor && window.__kodocsEditor.text().includes('꺼지기 전에 고친 글')"))) return contents;
      }
      return null;
    }, "되살린 탭");
    assert.equal(await restored.executeJavaScript("window.__kodocsEditor.dirty"), true, "되살린 탭은 저장하지 않은 내용이 있는 탭");
    assert.deepEqual(fs.readFileSync(lostFile), lostOriginal, "되살려도 원래 파일은 그대로");
    assert.ok(fs.existsSync(path.join(backups, "smoke-restore-0001.json")), "저장하기 전까지 보관본을 지우지 않는다");
    const unknownOrigin = await restored.executeJavaScript("(async () => window.kodocs.save({bytes: window.__kodocsEditor.toBytes()}))()");
    assert.match(unknownOrigin.error, /이전 상태.*다른 이름으로 저장/);
    assert.deepEqual(fs.readFileSync(lostFile), lostOriginal, "이전 버전의 보관본은 원본의 기준 없이 덮어쓰지 않는다");
    await waitFor(async () => /되살림\.hwpx.*저장하지 않은/.test(await mcp.tool("get_open_documents", {})) || null, "되살린 탭은 AI에게도 저장 안 한 탭", 5000);

    // 탭이 멈추면 마지막 자동 보관본으로 다시 연다 (고친 내용이 남는다)
    await restored.executeJavaScript(`(() => { const v = window.__kodocsEditor.view; v.dispatch(v.state.tr.insertText("멈추기 전 글 ", 1)); })()`);
    await waitFor(async () => {
      const file = path.join(backups, "smoke-restore-0001.hwpx");
      return fs.existsSync(file) && HwpxDocument.load(fs.readFileSync(file)).text().includes("멈추기 전 글") ? true : null;
    }, "멈추기 전 자동 보관", 40000);
    expectCrash = true;
    restored.forcefullyCrashRenderer();
    await waitFor(async () => {
      for (const contents of webContents.getAllWebContents()) {
        if (!/index\.html/.test(contents.getURL()) || contents.isCrashed()) continue;
        // 다시 읽는 중인 화면은 답하지 않을 수 있어 오래 기다리지 않는다
        const ok = await Promise.race([
          contents.executeJavaScript("!!window.__kodocsEditor && window.__kodocsEditor.text().includes('멈추기 전 글') && window.__kodocsEditor.dirty").catch(() => false),
          new Promise((resolve) => setTimeout(() => resolve(false), 2000)),
        ]);
        if (ok) return contents;
      }
      return null;
    }, "멈춘 탭을 보관본으로 다시 열기", 30000);
    await waitFor(async () => crashNotes.length || null, "다시 열었다는 알림", 5000);
    assert.match(crashNotes.join(" "), /마지막 자동 보관본으로 되살렸어요/);
    // 보관본이 깨졌으면 시작 화면이 아니라 파일에서 다시 연다
    const revivedView = await waitFor(async () => {
      for (const contents of webContents.getAllWebContents()) {
        if (!/index\.html/.test(contents.getURL()) || contents.isCrashed()) continue;
        const ok = await Promise.race([contents.executeJavaScript("!!window.__kodocsEditor && window.__kodocsEditor.text().includes('멈추기 전 글')").catch(() => false), new Promise((resolve) => setTimeout(() => resolve(false), 2000))]);
        if (ok) return contents;
      }
      return null;
    }, "되살린 탭", 10000);
    crashNotes.length = 0;
    fs.writeFileSync(path.join(backups, "smoke-restore-0001.json"), "{ 깨진");
    revivedView.forcefullyCrashRenderer();
    // 같은 탭(같은 webContents)이 다시 읽힌다
    await waitFor(async () => {
      if (revivedView.isDestroyed() || revivedView.isCrashed()) return null;
      return Promise.race([revivedView.executeJavaScript("!!window.__kodocsEditor && window.__kodocsEditor.text().includes('점검 문서') && !window.__kodocsEditor.text().includes('멈추기 전 글')").catch(() => null), new Promise((resolve) => setTimeout(() => resolve(null), 2000))]);
    }, "깨진 보관본이면 파일에서 다시 열기", 30000);
    await waitFor(async () => crashNotes.length || null, "다시 열었다는 알림(파일)", 5000);
    assert.match(crashNotes.join(" "), /저장하지 않은 고친 내용은 사라졌어요/);
    expectCrash = false;

    // DOCX: 같은 화면·같은 도구로 열고 고치고 저장한다
    await view.executeJavaScript(`window.kodocs.openPaths([${JSON.stringify(docxFile)}])`);
    const wordView = await waitFor(async () => {
      for (const contents of webContents.getAllWebContents()) {
        if (/index\.html/.test(contents.getURL()) && (await contents.executeJavaScript("window.__kodocsEditor?.format === 'docx'"))) return contents;
      }
      return null;
    }, "DOCX 편집기");
    assert.match(await wordView.executeJavaScript("window.__kodocsEditor.text()"), /Word 점검/);
    assert.ok(await wordView.executeJavaScript("document.querySelectorAll('.docx-num').length === 1"), "목록 번호를 그린다");
    await wordView.executeJavaScript(`(() => {
      const ed = window.__kodocsEditor; const v = ed.view; const Sel = v.state.selection.constructor;
      v.dispatch(v.state.tr.setSelection(Sel.near(v.state.doc.resolve(v.state.doc.child(0).nodeSize + v.state.doc.child(1).nodeSize - 1))));
      v.someProp("handleKeyDown", (f) => f(v, new KeyboardEvent("keydown", { key: "Enter" })));
      for (const ch of "Word에 친 글 ") v.dispatch(v.state.tr.insertText(ch));
      ed.commands.bold();
      for (const ch of "굵게") v.dispatch(v.state.tr.insertText(ch));
    })()`);
    assert.match(await mcp.tool("read_document", { path: "점검.docx" }), /Word에 친 글 굵게/, "저장 안 한 내용까지 읽는다");
    assert.match(await mcp.tool("set_table_cells", { path: "점검.docx", table: 1, cells: [{ row: 2, col: 2, text: "본관 3층" }] }), /탭에서 바로 고쳤어요/);
    assert.match(await mcp.tool("set_table_cells", { path: "점검.docx", table: 1, cells: [{ row: 2, col: 2, format: { size: 9, align: "left", vertical_align: "top" } }] }), /탭에서 바로 고쳤어요/);
    assert.match(await mcp.tool("format_table", { path: "점검.docx", table: 1, format: { bold: false, padding_mm: { top: 1.5, bottom: 1.5, left: 2.5, right: 2.5 } } }), /표 1의 칸 \d+개 서식을 바꿨어요[\s\S]*탭에서 바로 고쳤어요/);
    assert.match(await mcp.tool("read_document", { path: "점검.docx", table: 1, include_format: true }), /\(2,2\) \[9pt, 정렬 left, 세로 top[\],]/);
    assert.match(await mcp.tool("document_info", { path: "점검.docx" }), /화면 배치: \d+쪽/);
    assert.match(await mcp.tool("insert_content", { path: "점검.docx", markdown: "## 덧붙임\n\n- AI가 넣은 목록" }), /넣었어요/);
    // Word 문서에도 같은 길로 차트 그림을 넣고 지운다
    assert.match(await mcp.tool("insert_chart", { path: "점검.docx", type: "pie", labels: ["가", "나"], series: [{ values: [1, 2] }], width_mm: 100 }), /그림을 넣었어요[\s\S]*그림 1번[\s\S]*탭에서 바로 고쳤어요/);
    assert.match(await mcp.tool("list_pictures", { path: "점검.docx" }), /그림 1개[\s\S]*폭 100mm/);
    assert.match(await mcp.tool("delete_picture", { path: "점검.docx", picture: 1 }), /지웠어요/);
    const wordSaved = await wordView.executeJavaScript(`window.kodocs.save({ bytes: window.__kodocsEditor.toBytes(), format: "docx" })`);
    assert.equal(wordSaved.filePath, docxFile);
    const wordText = FORMATS.docx.load(fs.readFileSync(docxFile)).text();
    for (const expected of ["Word에 친 글 굵게", "본관 3층", "덧붙임", "AI가 넣은 목록", "목록 하나"]) assert.match(wordText, new RegExp(expected));

    // 옛 HWP: HWPX로 바꿔 열고(원본 경로 없이), AI가 고치고, 사람이 저장하면 원본 옆 '신청서.hwpx'를 권한다
    const hwpFile = path.join(docs, "신청서.hwp");
    fs.copyFileSync(path.join(__dirname, "../tests/fixtures/hwp-form.hwp"), hwpFile);
    const hwpOriginal = fs.readFileSync(hwpFile);
    await view.executeJavaScript("localStorage.setItem('kodocs.legacyHwpx', 'false')");
    await view.executeJavaScript(`window.kodocs.openPaths([${JSON.stringify(hwpFile)}])`);
    const hwpView = await waitFor(async () => {
      for (const contents of webContents.getAllWebContents()) {
        if (/index\.html/.test(contents.getURL()) && (await contents.executeJavaScript("(async () => !!window.__kodocsEditor && (await window.__kodocsEditor.text()).includes('해커톤 지원신청서'))()"))) return contents;
      }
      return null;
    }, "HWP 편집기");
    assert.equal(await hwpView.executeJavaScript("window.__kodocsEditor.engine"), "rhwp");
    assert.ok(await hwpView.executeJavaScript("!!document.querySelector('.status-import')"), "HWP에서 바꿔 열었다고 알린다");
    assert.match(await mcp.tool("get_open_documents", {}), /신청서\.hwp \(옛 HWP를 HWPX로 바꿔 연 탭/);
    assert.match(await mcp.tool("replace_text", { path: "신청서.hwp", find: "아이디어명", replace: "아이디어 이름" }), /새 HWPX 파일로 저장돼요/);
    assert.match(await hwpView.executeJavaScript("window.__kodocsEditor.text()"), /아이디어 이름/);
    hwpView.send("menu:command", "save");
    const hwpxFile = path.join(docs, "신청서.hwpx");
    await waitFor(async () => {
      // 저장소의 시험 문서만 손실 확인 창에서 승인한다.
      await hwpView.executeJavaScript("document.querySelector('.rhwp-loss-dialog button:last-child')?.click()");
      return fs.existsSync(hwpxFile) && !(await hwpView.executeJavaScript("!!document.querySelector('.status-import')"));
    }, "HWP를 HWPX로 저장");
    const hwpDialog = saveDialogs.at(-1);
    assert.equal(hwpDialog.defaultPath, hwpxFile, "원본 옆 같은 이름 .hwpx를 권한다");
    assert.match(hwpDialog.title, /원본 HWP는 그대로/);
    assert.match(HwpxDocument.load(fs.readFileSync(hwpxFile)).text(), /아이디어 이름/);
    assert.deepEqual(fs.readFileSync(hwpFile), hwpOriginal, "원본 .hwp는 그대로");
    assert.match(await mcp.tool("get_open_documents", {}), /신청서\.hwpx/);
    await view.executeJavaScript("localStorage.setItem('kodocs.legacyHwpx', 'true')");
    console.log("rhwp HWP conversion, safe save, original preserved ok");

    // 표 칸 안의 안쪽 표: 앱에 열린 문서에서도 "1-1"로 채운다
    const { elements, findAll } = await import(path.join(appDir, "desktop/common/xml.js").replace(/\\/g, "/").replace(/^([A-Za-z]):/, "file:///$1:"));
    const nested = createBlankDocument({ title: "안쪽 표" });
    fillBlankDocument(nested, "# 의견서\n\n| 구분 | 내용 |\n| --- | --- |\n| 의견 | 제안함 |\n\n| 항목 | 설명 |\n| --- | --- |\n| 지급 방식 |  |");
    const nestedRoot = nested.sections[0].xml.root;
    const [outerP, innerP] = nestedRoot.children.filter((item) => item.name === "hp:p" && findAll(item, "hp:tbl").length);
    findAll(findAll(outerP, "hp:tc")[3], "hp:p")[0].children.push(...elements(innerP, "hp:run").filter((run) => findAll(run, "hp:tbl").length));
    nestedRoot.children.splice(nestedRoot.children.indexOf(innerP), 1);
    const nestedFile = path.join(docs, "안쪽 표.hwpx");
    fs.writeFileSync(nestedFile, nested.toBytes());
    assert.match(await mcp.tool("set_table_cells", { path: "안쪽 표.hwpx", table: "1-1", cells: [{ row: 2, col: 2, text: "업종별 기본 세트" }] }), /표 1-1의 칸 1개를 고쳤어요[\s\S]*탭에서 바로 고쳤어요/);
    assert.match(await mcp.tool("read_document", { path: "안쪽 표.hwpx", table: "1-1" }), /업종별 기본 세트/);
    assert.match(await mcp.tool("save_document", { path: "안쪽 표.hwpx" }), /저장했어요/);
    assert.match(HwpxDocument.load(fs.readFileSync(nestedFile)).text(), /업종별 기본 세트/);

    // 실제 코어의 손실 보고는 AI 왕복·저장 취소·보관본 복구를 지나도 사라지지 않는다.
    const { documentWithBinaryChecksumError } = await import(pathToFileURL(path.join(__dirname, "../tests/helpers/hwpx-loss.mjs")).href);
    const lossFile = path.join(docs, "손실 보고.hwpx"), lossOriginal = documentWithBinaryChecksumError(), confirmedLossFile = path.join(docs, "확인한 손실 사본.hwpx");
    fs.writeFileSync(lossFile, lossOriginal);
    await view.executeJavaScript("localStorage.setItem('kodocs.legacyHwpx','false')");
    await view.executeJavaScript(`window.kodocs.openPaths([${JSON.stringify(lossFile)}])`);
    const lossView = await waitFor(async () => {
      for (const contents of webContents.getAllWebContents()) if (/index\.html/.test(contents.getURL())
        && await contents.executeJavaScript("(async () => window.__kodocsEditor?.engine === 'rhwp' && (await window.__kodocsEditor.text()).includes('그림 보존 검사'))()")) return contents;
      return null;
    }, "실제 손실 보고 문서 열기");
    await mcp.tool("replace_text", { path: lossFile, find: "그림 보존 검사", replace: "손실 확인 문서 수정" });
    assert.equal(await lossView.executeJavaScript("window.__kodocsEditor.backupLosses"), 1);
    const cancelledLossSave = assert.rejects(mcp.tool("save_document", { path: lossFile, save_as: confirmedLossFile }), /취소/);
    await waitFor(() => lossView.executeJavaScript("document.querySelector('.rhwp-loss-dialog')?.open"), "AI 저장의 손실 확인");
    await lossView.executeJavaScript("document.querySelector('.rhwp-loss-dialog button').click()");
    await cancelledLossSave;
    assert.equal(fs.existsSync(confirmedLossFile), false);
    assert.deepEqual(fs.readFileSync(lossFile), lossOriginal);
    const lossBackups = path.join(userData, "backups");
    await waitFor(async () => {
      for (const name of fs.readdirSync(lossBackups).filter((value) => value.endsWith(".json"))) {
        let meta; try { meta = JSON.parse(fs.readFileSync(path.join(lossBackups, name), "utf8")); } catch { continue; }
        if (meta.filePath === lossFile && meta.losses === 1) return true;
      }
      return false;
    }, "보관본에 손실 보고 보존", 15000);
    expectCrash = true;
    lossView.forcefullyCrashRenderer();
    await waitFor(async () => !lossView.isCrashed() && lossView.executeJavaScript("window.__kodocsEditor?.engine === 'rhwp' && window.__kodocsEditor.dirty && window.__kodocsEditor.backupLosses === 1"), "복구 후에도 손실 확인 유지");
    await waitFor(async () => crashNotes.some((note) => note.includes("마지막 자동 보관본")), "손실 보관본 복구 알림");
    expectCrash = false; crashNotes.length = 0;
    const confirmedLossSave = mcp.tool("save_document", { path: lossFile, save_as: confirmedLossFile });
    await waitFor(() => lossView.executeJavaScript("document.querySelector('.rhwp-loss-dialog')?.open"), "복구 후 저장 손실 확인");
    assert.match(await lossView.executeJavaScript("document.querySelector('.rhwp-loss-dialog').textContent"), /1군데/);
    await lossView.executeJavaScript("document.querySelector('.rhwp-loss-dialog button:last-child').click()");
    assert.match(await confirmedLossSave, /저장했어요/);
    assert.deepEqual(fs.readFileSync(lossFile), lossOriginal);
    assert.match(HwpxDocument.load(fs.readFileSync(confirmedLossFile)).text(), /손실 확인 문서 수정/);
    assert.equal(await lossView.executeJavaScript("window.__kodocsEditor.backupLosses"), 0);
    console.log("real content loss confirmation survives AI, cancellation and crash recovery ok");

    // AI가 새 문서를 만들면 앱에서 열린다
    assert.match(await mcp.tool("create_document", { title: "새 보고", markdown: "# 새 보고\n\n내용" }), /wedocs에서 열었어요/);
    assert.ok(fs.existsSync(path.join(docs, "새 보고.hwpx")));
    assert.match(await mcp.tool("create_document", { title: "새 보고", format: "docx", markdown: "# 새 보고\n\n내용" }), /wedocs에서 열었어요/);
    assert.ok(fs.existsSync(path.join(docs, "새 보고.docx")));
    assert.equal(BrowserWindow.getAllWindows().length, 1);
    // 마지막 탭의 X는 같은 창에 시작 화면을 하나 남기고, 창 닫기는 창을 닫는다.
    const originalWindow = BrowserWindow.getAllWindows()[0];
    Menu.getApplicationMenu().items.find((item) => item.label === "파일").submenu.items.find((item) => item.label === "새 창").click();
    const extraWindow = await waitFor(() => BrowserWindow.getAllWindows().find((win) => win !== originalWindow), "추가 창");
    const oldTab = await waitFor(async () => {
      const views = extraWindow.contentView.children.filter((child) => child.webContents && /index\.html/.test(child.webContents.getURL()));
      return views[0] && await views[0].webContents.executeJavaScript("!!window.__kodocsEditor") ? views[0].webContents : null;
    }, "추가 창의 새 문서");
    await waitFor(() => extraWindow.webContents.executeJavaScript("document.querySelectorAll('.tab-close').length === 1"), "마지막 탭 X");
    await extraWindow.webContents.executeJavaScript("document.querySelector('.tab-close').click()");
    await waitFor(async () => {
      if (extraWindow.isDestroyed() || !oldTab.isDestroyed()) return false;
      const views = extraWindow.contentView.children.filter((child) => child.webContents && /index\.html/.test(child.webContents.getURL()));
      return views.length === 1 && await views[0].webContents.executeJavaScript("!!document.querySelector('.start')") && await extraWindow.webContents.executeJavaScript("document.querySelectorAll('.tab-close').length === 1");
    }, "같은 창에 시작 화면 탭 하나");
    extraWindow.close();
    await waitFor(() => extraWindow.isDestroyed() && BrowserWindow.getAllWindows().length === 1, "창 닫기는 창 닫기");
    originalWindow.focus();
    console.log("last tab X leaves one start tab in the same window; window close still closes window ok");
    if (failures.length) throw new Error(failures.join("\n"));
    await require("./ai-smoke.cjs")({ appDir, root });
    console.log("smoke ok");
    mcp.stop();
    app.exit(0);
  } catch (error) {
    console.error(error);
    if (failures.length) console.error(failures.join("\n"));
    mcp?.stop();
    app.exit(1);
  }
})();
