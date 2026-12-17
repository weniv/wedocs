// 실제 Electron + MCP stdio로 합성 HWPX/DOCX 양식의 입력·거절·실행 취소·저장을 확인한다.
// 먼저 npm run build. 사용자 설정과 원본 문서는 별도 임시 폴더 안에서만 만든다.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const require = createRequire(import.meta.url);
const electron = require("electron");
const { unzipSync } = require("fflate");
const repo = fileURLToPath(new URL("../", import.meta.url));
if (typeof electron === "string") {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-mcpdoc-"))); // macOS 소켓 경로 104바이트 안에 들게 짧게
  const env = { ...process.env, WEDOCS_DOCUMENT_CHECK_ROOT: temp, WEDOCS_DOCUMENT_CHECK_NODE: process.execPath };
  if (process.argv.includes("--editor-atomicity")) env.WEDOCS_EDITOR_ATOMICITY_CHECK = "1";
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.WEDOCS_DEV_URL;
  const child = spawn(electron, [fileURLToPath(import.meta.url)], { env, stdio: "inherit", windowsHide: true });
  const timer = setTimeout(() => { console.error("MCP document Electron check exceeded 3 minutes."); child.kill(); }, 180000);
  const code = await new Promise((resolve) => { child.once("error", () => resolve(1)); child.once("exit", (value) => resolve(value ?? 1)); });
  clearTimeout(timer);
  const report = process.argv.find((arg) => arg.startsWith("--report="))?.slice(9);
  if (report && fs.existsSync(path.join(temp, "report.json"))) {
    fs.mkdirSync(path.dirname(path.resolve(repo, report)), { recursive: true });
    fs.copyFileSync(path.join(temp, "report.json"), path.resolve(repo, report));
  }
  assert.equal(path.dirname(path.resolve(temp)), fs.realpathSync(os.tmpdir()));
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  process.exitCode = code;
} else {
  const { app, dialog, webContents, BrowserWindow } = electron;
  const temp = process.env.WEDOCS_DOCUMENT_CHECK_ROOT;
  if (!temp) throw new Error("Run node scripts/mcp-document-check.mjs.");
  const userData = path.join(temp, "user-data"), docs = path.join(temp, "docs");
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(docs, { recursive: true });
  fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ aiFolders: [docs] }));
  process.env.WEDOCS_USER_DATA = userData;
  process.env.WEDOCS_SMOKE = "1";
  app.setPath("userData", userData);
  app.setAppPath(repo);
  app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
  const errors = [];
  dialog.showMessageBox = async (_window, options) => {
    const value = options || _window;
    if (value.type === "error") errors.push(value.message);
    return { response: 1 };
  };
  let manualSavePath = null;
  dialog.showSaveDialog = async () => manualSavePath ? ({ canceled: false, filePath: manualSavePath }) : ({ canceled: true });
  // Electron의 ready는 ESM 진입점 평가 뒤 발생한다. ready를 최상위 await로 기다리지 않는다.
  require(path.join(repo, "desktop/main/main.cjs"));
  void (async () => {
    const fixture = await import(pathToFileURL(path.join(repo, "tests/helpers/document-fields.mjs")));
    const { TINY_PNG, sampleDocument } = await import(pathToFileURL(path.join(repo, "tests/helpers.mjs")));
    const { FORMATS } = await import(pathToFileURL(path.join(repo, "desktop/formats.js")));
    const { listFields: hwpxFields } = await import(pathToFileURL(path.join(repo, "desktop/hwpx/ops.js")));
    const { listFields: docxFields } = await import(pathToFileURL(path.join(repo, "desktop/docx/ops.js")));
    const sources = {
      hwpx: fixture.withHwpxFields(fixture.field(1), fixture.field(2, { type: "MEMO" }), fixture.field(3)).toBytes(),
      docx: fixture.withDocxFields(`${fixture.control(1)}${fixture.control(2, { lock: "contentLocked" })}${fixture.control(3)}`).toBytes(),
    };
    for (const [format, bytes] of Object.entries(sources)) fs.writeFileSync(path.join(docs, `양식.${format}`), bytes);
    const imageFile = path.join(docs, "합성 도장.png");
    fs.writeFileSync(imageFile, TINY_PNG);
    const clientUserData = path.join(temp, "mcp-client");
    fs.mkdirSync(clientUserData);
    fs.writeFileSync(path.join(clientUserData, "settings.json"), JSON.stringify({ aiFolders: [docs] }));
    let mcp, lines;
    const waiting = new Map();
    const checks = [];
    const digest = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    const desktopIndex = path.join(repo, "dist-desktop/index.html");
    const studioManifest = path.join(repo, "desktop/rhwp-studio/build.json");
    const mcpServer = path.join(repo, "desktop/mcp/server.cjs"), docTools = path.join(repo, "desktop/mcp/docTools.mjs");
    const provenance = { desktopIndexSha256: digest(desktopIndex), studioManifestSha256: digest(studioManifest),
      mcpServerSha256: digest(mcpServer), docToolsSha256: digest(docTools),
      commonFiles: Object.fromEntries(["commands.js", "bodyReading.js", "xmlText.js"].map(name => [name, digest(path.join(repo, "desktop/common", name))])) };
    const started = Date.now();
    const waitFor = async (fn, label, timeout = 60000) => {
      const until = Date.now() + timeout;
      while (Date.now() < until) {
        const result = await fn().catch(() => null);
        if (result) return result;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`MCP document check timed out: ${label}`);
    };
    try {
      await app.whenReady();
      await waitFor(async () => fs.existsSync(path.join(userData, "ai-session.json")), "app bridge");
      const nodeExecutable = process.env.WEDOCS_DOCUMENT_CHECK_NODE;
      if (!nodeExecutable) throw new Error("Run this check with Node.js.");
      mcp = spawn(nodeExecutable, [path.join(repo, "desktop/mcp/server.cjs"), "--user-data", clientUserData], {
        env: { ...process.env }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
      });
      mcp.stderr.resume();
      lines = readline.createInterface({ input: mcp.stdout });
      lines.on("line", (line) => {
        const message = JSON.parse(line), pending = waiting.get(message.id);
        if (pending) { waiting.delete(message.id); clearTimeout(pending.timer); pending.resolve(message); }
      });
      mcp.once("exit", (code) => {
        for (const pending of waiting.values()) { clearTimeout(pending.timer); pending.reject(new Error(`MCP exited (${code})`)); }
        waiting.clear();
      });
      let id = 0;
      const call = (method, params) => new Promise((resolve, reject) => {
        const requestId = ++id;
        const timer = setTimeout(() => { waiting.delete(requestId); reject(new Error(`MCP timeout: ${method}`)); }, 60000);
        waiting.set(requestId, { resolve, reject, timer });
        mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params }) + "\n");
      });
      const tool = async (name, args, error = false) => {
        const response = await call("tools/call", { name, arguments: args });
        const text = response.result?.content?.[0]?.text || JSON.stringify(response);
        assert.equal(!!response.result?.isError, error, `${name}: ${text}`);
        return text;
      };
      await call("initialize", { protocolVersion: "2025-06-18" });
      mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
      const transitionFile = path.join(docs, "전환 확인.hwpx"), transitionCopy = path.join(docs, "전환 확인 (AI 수정).hwpx");
      const transitionSource = sampleDocument("전환 원래 내용").toBytes();
      fs.writeFileSync(transitionFile, transitionSource);
      // 아직 이 MCP 클라이언트에 앱 세션을 연결하지 않아 실제 offline 사본을 만든다.
      assert.match(await tool("replace_text", { path: transitionFile, find: "전환 원래 내용", replace: "첫 사본 수정" }), /새 파일에/);
      assert.match(FORMATS.hwpx.load(fs.readFileSync(transitionCopy)).text(), /첫 사본 수정/);
      const explicitTabs = [];
      for (const format of ["hwpx", "docx"]) {
        const file = path.join(docs, `명시 탭 원본.${format}`), copy = path.join(docs, `명시 탭 원본 (AI 수정).${format}`);
        const doc = FORMATS[format].createBlank();
        FORMATS[format].fillBlank(doc, `명시 원본 ${format} 공통문장`);
        const source = doc.toBytes(); fs.writeFileSync(file, source);
        // 같은 legacy stdio에 원본->사본 이력을 먼저 남긴다. 뒤의 tab:ID는
        // 그 이력과 관계없이 사용자가 명시한 원본 탭을 계속 가리켜야 한다.
        await tool("replace_text", { path: file, find: "명시 원본", replace: "오프라인 사본" });
        explicitTabs.push({ format, file, copy, source, initialText: doc.text(), copySha256: digest(copy) });
      }
      fs.copyFileSync(path.join(userData, "ai-session.json"), path.join(clientUserData, "ai-session.json"));
      await tool("replace_text", { path: transitionFile, find: "첫 사본 수정", replace: "실제 앱에서 이은 수정" });
      const transitionView = await waitFor(async () => {
        for (const contents of webContents.getAllWebContents()) {
          if (!/\/index\.html/.test(contents.getURL())) continue;
          if (await contents.executeJavaScript("(async () => { const e = window.__kodocsEditor; return e?.engine === 'rhwp' && (await e.text()).includes('실제 앱에서 이은 수정'); })()").catch(() => false)) return contents;
        }
        return null;
      }, "offline copy continued in actual app");
      await transitionView.executeJavaScript("window.__kodocsEditor.runAi('insert_content', { after: 1, markdown: '앱에서 따로 넣은 내용' })");
      const renamed = path.join(docs, "사용자가 메뉴로 고른 이름.hwpx");
      manualSavePath = renamed;
      transitionView.send("menu:command", "saveAs");
      await waitFor(async () => fs.existsSync(renamed) && (await tool("get_open_documents", {})).includes(renamed), "actual menu Save As");
      manualSavePath = null;
      assert.ok((await tool("read_document", { path: transitionFile })).includes(renamed));
      await tool("insert_content", { path: transitionFile, after: 1, markdown: "메뉴 저장 뒤 AI가 이은 내용" });
      await tool("save_document", { path: transitionFile });
      assert.match(FORMATS.hwpx.load(fs.readFileSync(renamed)).text(), /앱에서 따로 넣은 내용/);
      assert.match(FORMATS.hwpx.load(fs.readFileSync(renamed)).text(), /메뉴 저장 뒤 AI가 이은 내용/);
      assert.match(FORMATS.hwpx.load(fs.readFileSync(transitionCopy)).text(), /첫 사본 수정/);
      assert.deepEqual(fs.readFileSync(transitionFile), Buffer.from(transitionSource));
      assert.ok(!(await tool("get_open_documents", {})).includes(transitionCopy));
      checks.push({ format: "hwpx", name: "same stdio client follows offline copy through live editing, actual menu Save As, read notice, and subsequent edits", ok: true });
      console.log("PASS Electron MCP offline copy: app transition / actual menu Save As / continued edits / source preservation");
      for (const { format, file, copy, source, initialText, copySha256 } of explicitTabs) {
        const opened = await tool("open_document", { path: file }), originalTab = Number(/\(tab:(\d+)\)/.exec(opened)?.[1]);
        assert.ok(Number.isSafeInteger(originalTab), "A fresh original document has an explicit tab ID.");
        const originalView = await waitFor(async () => {
          for (const contents of webContents.getAllWebContents()) {
            if (!/\/index\.html/.test(contents.getURL())) continue;
            if (await contents.executeJavaScript(`(async()=>{const e=window.__kodocsEditor;return e?.format===${JSON.stringify(format)}&&(await e.text())===${JSON.stringify(initialText)};})()`).catch(() => false)) return contents;
          }
          return null;
        }, `${format} explicit original tab`);
        if (format === "hwpx") assert.equal(await originalView.executeJavaScript("window.__kodocsEditor.engine"), "rhwp");
        const manual = `직접 원본 ${format} 😀 `, withManual = manual + initialText;
        await originalView.executeJavaScript("window.__kodocsEditor.focus()"); originalView.focus();
        const modifiers = [process.platform === "darwin" ? "meta" : "control"], keyCode = process.platform === "darwin" ? "Up" : "Home";
        originalView.sendInputEvent({ type: "keyDown", keyCode, modifiers }); originalView.sendInputEvent({ type: "keyUp", keyCode, modifiers });
        await originalView.insertText(manual);
        await waitFor(async () => (await originalView.executeJavaScript("window.__kodocsEditor.text()")) === withManual, `${format} manual original edit`);
        const openedCopy = await tool("open_document", { path: copy }), copyTab = Number(/\(tab:(\d+)\)/.exec(openedCopy)?.[1]);
        assert.ok(Number.isSafeInteger(copyTab)); assert.notEqual(copyTab, originalTab);
        const copyText = FORMATS[format].load(fs.readFileSync(copy)).text();
        const copyView = await waitFor(async () => {
          for (const contents of webContents.getAllWebContents()) {
            if (!/\/index\.html/.test(contents.getURL())) continue;
            if (await contents.executeJavaScript(`(async()=>{const e=window.__kodocsEditor;return e?.format===${JSON.stringify(format)}&&(await e.text())===${JSON.stringify(copyText)};})()`).catch(() => false)) return contents;
          }
          return null;
        }, `${format} simultaneous offline-copy tab`);
        const input = `tab:${originalTab}`, output = path.join(docs, `명시 탭에서 저장한 결과.${format}`);
        const unchangedCopy = async () => {
          assert.equal(await copyView.executeJavaScript("window.__kodocsEditor.text()"), copyText);
          assert.equal(await copyView.executeJavaScript("window.__kodocsEditor.dirty"), false);
          assert.equal(digest(copy), copySha256);
          assert.deepEqual(fs.readFileSync(file), Buffer.from(source));
        };
        const reading = await tool("read_document", { path: input }); assert.ok(reading.includes(withManual));
        await tool("open_document", { path: input });
        assert.ok((await tool("get_open_documents", {})).includes(`[지금 보는 탭] ${file}`));
        // The old bug read/focused the original but applied this first edit to
        // the offline-copy tab, because its legacy path alias overrode tab:ID.
        await tool("replace_text", { path: input, find: "공통문장", replace: "원본 탭에서만 바꿈😀" });
        assert.equal(await originalView.executeJavaScript("window.__kodocsEditor.text()"), withManual.replace("공통문장", "원본 탭에서만 바꿈😀"));
        await unchangedCopy(); assert.ok(!reading.includes("위 내용은 원본이에요"));
        assert.match(await tool("undo_last_edit", { path: input }), /1번/);
        assert.equal(await originalView.executeJavaScript("window.__kodocsEditor.text()"), withManual); await unchangedCopy();
        await tool("replace_text", { path: input, find: "공통문장", replace: "명시 탭 저장 결과👩‍💻" });
        await tool("save_document", { path: input, save_as: output });
        const expected = withManual.replace("공통문장", "명시 탭 저장 결과👩‍💻");
        assert.equal(FORMATS[format].load(fs.readFileSync(output)).text(), expected);
        assert.equal(await originalView.executeJavaScript("window.__kodocsEditor.text()"), expected);
        assert.equal(await originalView.executeJavaScript("window.__kodocsEditor.dirty"), false);
        assert.ok((await tool("read_document", { path: input })).includes(expected)); await unchangedCopy();
        checks.push({ format, name: "explicit original tab preserves manual input through read/open/edit/Undo/SaveAs while the offline-copy tab and both source files stay unchanged", ok: true,
          originalTab, copyTab, originalSourceSha256: digest(file), offlineCopySha256: digest(copy) });
        console.log(`PASS Electron MCP ${format}: explicit original tab / simultaneous offline copy / manual input / edit / Undo / Save As / source preservation`);
        // Release these extra renderers before the larger field/atomicity checks.
        for (const [contents, currentPath] of [[originalView, output], [copyView, copy]]) {
          const tabsView = await waitFor(async () => {
            for (const item of webContents.getAllWebContents()) if (/\/tabs\.html/.test(item.getURL()) && await item.executeJavaScript(`!![...document.querySelectorAll('.tab')].find(tab=>tab.title===${JSON.stringify(currentPath)})`).catch(() => false)) return item;
          }, "explicit-tab close button");
          await tabsView.executeJavaScript(`[...document.querySelectorAll('.tab')].find(tab=>tab.title===${JSON.stringify(currentPath)}).querySelector('.tab-close').click()`);
          await waitFor(async () => contents.isDestroyed(), "saved explicit-tab renderer closed");
        }
      }
      for (const format of ["hwpx", "docx"]) {
        const file = path.join(docs, `양식.${format}`), output = path.join(docs, `저장한 양식.${format}`);
        await tool("open_document", { path: file });
        const view = await waitFor(async () => {
          for (const contents of webContents.getAllWebContents()) {
            if (!/\/index\.html/.test(contents.getURL())) continue;
            if (await contents.executeJavaScript(`(async () => { const e = window.__kodocsEditor; return e?.format === ${JSON.stringify(format)} && (await e.text()).includes('원래1'); })()`).catch(() => false)) return contents;
          }
          return null;
        }, `${format} editor`);
        if (format === "hwpx") assert.equal(await view.executeJavaScript("window.__kodocsEditor.engine"), "rhwp");
        const before = await tool("read_document", { path: file });
        const fields = await tool("list_fields", { path: file });
        assert.match(fields, /#1[\s\S]*#2[\s\S]*읽기 전용[\s\S]*#3/);
        assert.equal(await view.executeJavaScript("window.__kodocsEditor.dirty"), false);
        const rejected = await tool("fill_fields", { path: file, values: { "#1": "부분 수정 금지", "#2": "읽기 전용 손상 금지" } }, true);
        assert.match(rejected, /읽기 전용/);
        assert.equal(await tool("read_document", { path: file }), before);
        assert.equal(await view.executeJavaScript("window.__kodocsEditor.dirty"), false);
        assert.deepEqual(fs.readFileSync(file), Buffer.from(sources[format]));
        checks.push({ format, name: "readonly bulk request leaves document and dirty state unchanged", ok: true });
        const immutableSnapshot = async () => {
          const value = await view.executeJavaScript(`(async () => {
            const e = window.__kodocsEditor, native = e.engine === 'rhwp' ? await e.studio.kodocs('state') : null;
            const history = !native && e.view.state.plugins.find(plugin => plugin.key.startsWith('history$'))?.getState(e.view.state);
            return { dirty: e.dirty, bytes: Array.from(native ? await e.toBytes() : e.hdoc.toBytes({ touch: false })),
              model: native ? null : JSON.stringify(e.view.state.doc.toJSON()),
              history: history ? { done: history.done.eventCount, undone: history.undone.eventCount } : null,
              native: native && { documentEpoch: native.documentEpoch, changeSeq: native.changeSeq, dirty: native.dirty, canUndo: native.canUndo, canRedo: native.canRedo } };
          })()`);
          const { bytes, ...state } = value;
          const entries = Object.entries(unzipSync(new Uint8Array(bytes))).map(([name, data]) => [name, createHash("sha256").update(data).digest("hex")]).sort(([a], [b]) => a.localeCompare(b));
          return { ...state, entries };
        };
        const beforeXmlRejection = await immutableSnapshot();
        for (const code of [0, 11, 31, 0xfffe, 0xffff, 0xd800, 0xdc00]) {
          const invalid = `Synthetic${String.fromCharCode(code)}value`;
          assert.match(await tool("fill_fields", { path: file, values: { "#1": "VALID FIRST", "#3": invalid } }, true), /XML/);
          // Direct in-app AI commands also use the shared input check. This
          // reaches the bundled renderer instead of stopping at MCP's guard.
          const direct = await view.executeJavaScript(`(async () => {
            try { await window.__kodocsEditor.runAi('fill_fields', ${JSON.stringify({ values: { "#1": "VALID FIRST", "#3": invalid } })}); return { rejected: false }; }
            catch (error) { return { rejected: true, message: error.message }; }
          })()`);
          assert.equal(direct.rejected, true); assert.match(direct.message, /XML/);
          assert.deepEqual(await immutableSnapshot(), beforeXmlRejection);
        }
        for (const entity of ["&#11;", "&#xB;", "&#xFFFE;"]) {
          const args = { after: 1, markdown: `**VALID FIRST**\n\n${entity}` };
          assert.match(await tool("insert_content", { path: file, ...args }, true), /XML/);
          const direct = await view.executeJavaScript(`(async () => {
            try { await window.__kodocsEditor.runAi('insert_content', ${JSON.stringify(args)}); return { rejected: false }; }
            catch (error) { return { rejected: true, message: error.message }; }
          })()`);
          assert.equal(direct.rejected, true); assert.match(direct.message, /XML/);
          assert.deepEqual(await immutableSnapshot(), beforeXmlRejection);
        }
        assert.equal(await tool("read_document", { path: file }), before);
        assert.match(await tool("undo_last_edit", { path: file }), /0번/);
        assert.deepEqual(await immutableSnapshot(), beforeXmlRejection);
        assert.deepEqual(fs.readFileSync(file), Buffer.from(sources[format]));
        checks.push({ format, name: "MCP and direct renderer AI reject seven raw XML character classes and three decoded Markdown entity inputs before changing fields, ZIP entries, dirty state or Undo history", ok: true });
        const filled = await tool("fill_fields", { path: file, values: { "#1": "첫 칸😀", "#3": "셋째 칸" } });
        assert.match(filled, /누름틀 2개/);
        assert.match(await tool("read_document", { path: file }), /첫 칸😀[\s\S]*원래2[\s\S]*셋째 칸/);
        assert.match(await tool("undo_last_edit", { path: file }), /1번/);
        assert.equal(await tool("read_document", { path: file }), before);
        await view.executeJavaScript("window.__kodocsEditor.redo()");
        assert.match(await tool("read_document", { path: file }), /첫 칸😀[\s\S]*원래2[\s\S]*셋째 칸/);
        checks.push({ format, name: "valid bulk fill is one undo step and can be redone", ok: true });
        const badUndoSteps = [null, 0, -1, 1.5, 50.5, 51, Number.MAX_SAFE_INTEGER, "2", "", "wrong", true, false, {}, []];
        for (const historyState of ["applied", "redo pending"]) {
          if (historyState === "redo pending") assert.match(await tool("undo_last_edit", { path: file }), /1번/);
          const historyBeforeRejection = await immutableSnapshot();
          for (const steps of badUndoSteps) {
            assert.match(await tool("undo_last_edit", { path: file, steps }, true), /steps/);
            assert.deepEqual(await immutableSnapshot(), historyBeforeRejection, `Invalid Undo count preserves ${format} ${historyState} model, native/PM history, ZIP and dirty state.`);
          }
        }
        await view.executeJavaScript("window.__kodocsEditor.redo()");
        assert.match(await tool("read_document", { path: file }), /첫 칸😀[\s\S]*원래2[\s\S]*셋째 칸/);
        assert.deepEqual(fs.readFileSync(file), Buffer.from(sources[format]));
        checks.push({ format, name: "fourteen invalid Undo count classes reject in applied and redo-pending states without changing native/PM history, ZIP, dirty state or source; valid Undo/Redo still works", ok: true });
        await tool("save_document", { path: file, save_as: output });
        const saved = FORMATS[format].load(fs.readFileSync(output));
        assert.deepEqual((format === "hwpx" ? hwpxFields : docxFields)(saved).map((field) => field.text), ["첫 칸😀", "원래2", "셋째 칸"]);
        assert.deepEqual(fs.readFileSync(file), Buffer.from(sources[format]));
        checks.push({ format, name: "saved output reopens with all fields and preserves source bytes", ok: true });
        await tool("insert_table", { path: output, after: 1, rows: [["항목", "값", "비고"], ["첫째", "미정", "그대로"], ["둘째", "유지", "끝"]] });
        await tool("insert_image", { path: output, after: 1, image_path: imageFile });
        const beforeCells = await tool("read_document", { path: output, table: 1 });
        await tool("set_table_cells", { path: output, table: 1, cells: [{ row: 2, col: 2, text: "실패 요청의 부분 수정" }, { row: 99, col: 1, text: "없는 칸" }] }, true);
        assert.equal(await tool("read_document", { path: output, table: 1 }), beforeCells);
        await tool("set_table_cells", { path: output, table: 1, cells: [{ row: 2, col: 2, text: "확정값😀" }, { row: 3, col: 3, text: "추가 비고" }] });
        assert.match(await tool("read_document", { path: output, table: 1 }), /확정값😀[\s\S]*추가 비고/);
        await tool("undo_last_edit", { path: output });
        assert.equal(await tool("read_document", { path: output, table: 1 }), beforeCells);
        await view.executeJavaScript("window.__kodocsEditor.redo()");
        checks.push({ format, name: "mixed picture/table document rejects partial bulk changes and keeps cell edits in one undo step", ok: true });
        await tool("insert_table_rows", { path: output, table: 1, after_row: 1, rows: [["추가한 행", "둘째 칸", "셋째 칸"]] });
        assert.match(await tool("read_document", { path: output, table: 1 }), /추가한 행[\s\S]*둘째 칸[\s\S]*셋째 칸/);
        await tool("delete_table_rows", { path: output, table: 1, from: 2, to: 2 });
        assert.doesNotMatch(await tool("read_document", { path: output, table: 1 }), /추가한 행/);
        await tool("format_table", { path: output, table: 1, format: { align: "center", padding_mm: { left: 1, right: 1 } } });
        await tool("save_document", { path: output });
        const mixed = FORMATS[format].load(fs.readFileSync(output));
        assert.deepEqual((format === "hwpx" ? hwpxFields : docxFields)(mixed).map((field) => field.text), ["첫 칸😀", "원래2", "셋째 칸"]);
        assert.match(mixed.text(), /확정값😀[\s\S]*추가 비고/);
        assert.equal(mixed.binData.size, 1);
        assert.deepEqual(fs.readFileSync(file), Buffer.from(sources[format]));
        checks.push({ format, name: "row insertion/deletion and formatting preserve picture assets, fields, values, and source", ok: true });
        console.log(`PASS Electron MCP ${format}: fields / table / picture / atomic bulk / rows / undo / redo / save / source preservation`);
      }
      for (const format of ["hwpx", "docx"]) {
        const entries = Array.from({ length: 500 }, (_, index) => {
          const id = index + 1, name = `PAGE_${format}_${id}`, content = `PAGE_VALUE_${format}_${id} ${"synthetic ".repeat(12)}`;
          return format === "hwpx" ? fixture.field(id, { name }, content) : fixture.control(id, { name, content });
        });
        const document = format === "hwpx" ? fixture.withHwpxFields(...entries) : fixture.withDocxFields(entries.join(""));
        const file = path.join(docs, `필드 500개.${format}`), output = path.join(docs, `필드 마지막 칸 저장.${format}`), original = document.toBytes();
        fs.writeFileSync(file, original);
        await tool("open_document", { path: file });
        const view = await waitFor(async () => {
          for (const contents of webContents.getAllWebContents()) {
            if (!/\/index\.html/.test(contents.getURL())) continue;
            if (await contents.executeJavaScript(`(async () => { const e=window.__kodocsEditor; return e?.format===${JSON.stringify(format)} && (await e.text()).includes(${JSON.stringify(`PAGE_VALUE_${format}_500`)}); })()`).catch(() => false)) return contents;
          }
          return null;
        }, `${format} 500-field editor`);
        if (format === "hwpx") assert.equal(await view.executeJavaScript("window.__kodocsEditor.engine"), "rhwp");
        const seen = [];
        let from = 1;
        for (let page = 0; page < 20; page += 1) {
          const text = await tool("list_fields", { path: file, from });
          assert.ok(text.length < 24000);
          const selected = [...text.matchAll(/^#(\d+) /gm)].map(match => Number(match[1]));
          assert.equal(selected[0], from); seen.push(...selected);
          const next = text.match(/from: (\d+)/);
          if (!next) break;
          assert.equal(Number(next[1]), selected.at(-1) + 1); from = Number(next[1]);
        }
        assert.deepEqual(seen, Array.from({ length: 500 }, (_, index) => index + 1));
        assert.equal(await view.executeJavaScript("window.__kodocsEditor.dirty"), false);
        await tool("fill_fields", { path: file, values: { "#500": "Final input filled 😀" } });
        assert.match(await tool("list_fields", { path: file, from: 500, to: 500 }), /#500 .*Final input filled 😀/);
        await tool("undo_last_edit", { path: file });
        assert.match(await tool("list_fields", { path: file, from: 500, to: 500 }), new RegExp(`PAGE_VALUE_${format}_500`));
        await view.executeJavaScript("window.__kodocsEditor.redo()");
        await tool("save_document", { path: file, save_as: output });
        const saved = FORMATS[format].load(fs.readFileSync(output)), savedFields = (format === "hwpx" ? hwpxFields : docxFields)(saved);
        assert.equal(savedFields.length, 500); assert.equal(savedFields[499].text, "Final input filled 😀");
        assert.deepEqual(fs.readFileSync(file), Buffer.from(original));
        checks.push({ format, name: "500 fields page without gaps, keep stable numbers, fill last field, Undo/Redo and save without changing source", ok: true });
        console.log(`PASS Electron MCP ${format}: 500-field pagination / stable indices / final fill / Undo / Redo / save / source preservation`);
      }
      if (process.env.WEDOCS_EDITOR_ATOMICITY_CHECK) {
        for (const format of ["docx", "hwpx"]) {
        const source = FORMATS[format].createBlank({ title: "실패 원자성 확인" });
        FORMATS[format].fillBlank(source, "ABC\n\nİABC\n\n| 항목 | 값 |\n| --- | --- |\n| 유지 | 그대로 |");
        FORMATS[format].runCommand(source, "insert_image", { after: 1, data: TINY_PNG });
        if (format === "hwpx") source.sections[0].xml.root.children.push(fixture.withHwpxFields(fixture.field(5)).sections[0].xml.root.children.at(-1));
        else source.body.children.unshift(fixture.withDocxFields(fixture.control(5)).body.children.find((node) => node.name === "w:p"));
        const file = path.join(docs, `실패 원자성.${format}`), saved = path.join(docs, `실패 뒤 저장.${format}`);
        const original = source.toBytes();
        fs.writeFileSync(file, original);
        await tool("open_document", { path: file });
        const view = await waitFor(async () => {
          for (const contents of webContents.getAllWebContents()) {
            if (!/\/index\.html/.test(contents.getURL())) continue;
            if (await contents.executeJavaScript(`(async () => { const e = window.__kodocsEditor; return e?.format === ${JSON.stringify(format)} && (await e.text()).includes('İABC'); })()`).catch(() => false)) return contents;
          }
          return null;
        }, `${format} atomicity source`);
        if (format === "hwpx") {
          if (await view.executeJavaScript("window.__kodocsEditor.engine === 'rhwp'")) view.send("menu:command", "view:legacyHwpx");
          await waitFor(() => view.executeJavaScript("!!window.__kodocsEditor?.view"), "HWPX previous editor");
        }
        await tool("read_document", { path: file });
        const snapshot = () => view.executeJavaScript(`(() => {
          const e = window.__kodocsEditor, d = e.hdoc;
          const history = e.view.state.plugins.find((plugin) => plugin.key.startsWith('history$'))?.getState(e.view.state);
          return { model: JSON.stringify(d.sections || d.document), header: JSON.stringify(d.header.xml || null), headerVersion: d.header.version, chars: d.header.charPrIds().length,
            styles: JSON.stringify(d.header.charPrIds().map((id) => d.header.charPr(id))),
            parts: JSON.stringify([...(d.parts || [])]), files: [...d.files.keys()], binaryNames: [...d.binData.keys()],
            dirty: e.dirty, pm: JSON.stringify(e.view.state.doc.toJSON()), text: d.text(), assets: d.binData.size,
            history: history ? { done: history.done.eventCount, undone: history.undone.eventCount } : null };
        })()`);
        const stylesOf = (needle) => view.executeJavaScript(`(() => {
          const walker = document.createTreeWalker(window.__kodocsEditor.view.dom, NodeFilter.SHOW_TEXT), result = [];
          while (walker.nextNode()) if (walker.currentNode.nodeValue === ${JSON.stringify(needle)}) {
            const style = getComputedStyle(walker.currentNode.parentElement);
            result.push({ weight: Number(style.fontWeight), fontStyle: style.fontStyle, decoration: style.textDecorationLine });
          }
          return result;
        })()`);
        await tool("format_text", { path: file, find: "ABC", bold: true, all: true });
        let styles = await stylesOf("ABC");
        assert.equal(styles.length, 2);
        assert.ok(styles.every((style) => style.weight >= 600));
        assert.ok((await stylesOf("İ")).every((style) => style.weight < 600));
        await tool("undo_last_edit", { path: file });
        assert.ok((await stylesOf("ABC")).every((style) => style.weight < 600));
        await view.executeJavaScript("window.__kodocsEditor.redo()");
        assert.ok((await stylesOf("ABC")).every((style) => style.weight >= 600));
        checks.push({ format, name: "Unicode format uses original offsets and actual DOM bold styling survives Undo/Redo", ok: true });
        await tool("save_document", { path: file, save_as: saved });

        // 실제 MCP 명령이 그림 자산을 등록한 바로 다음 실패하게 한다. clone도 같은 prototype을 쓴다.
        const beforeAssetFailure = await snapshot();
        await view.executeJavaScript(`(() => {
          const prototype = Object.getPrototypeOf(window.__kodocsEditor.hdoc), original = prototype.addBinary;
          window.__kodocsInjected = { restore: () => { prototype.addBinary = original; }, calls: 0 };
          prototype.addBinary = function(...args) { const value = original.apply(this, args); window.__kodocsInjected.calls++; throw new Error('Injected failure after asset registration'); };
        })()`);
        let assetFailure, assetFailureCalls;
        try {
          assetFailure = await call("tools/call", { name: "insert_image", arguments: { path: saved, after: 1, image_path: imageFile } });
          assetFailureCalls = await view.executeJavaScript("window.__kodocsInjected.calls");
        } finally { await view.executeJavaScript("window.__kodocsInjected.restore(); delete window.__kodocsInjected"); }
        const afterAssetFailure = await snapshot();
        assert.equal(!!assetFailure.result?.isError, true);
        assert.equal(assetFailureCalls, 1);
        assert.deepEqual(afterAssetFailure, beforeAssetFailure);
        checks.push({ format, name: "MCP failure after asset registration preserves model/header/cache/dirty/view/assets and Undo history", ok: true, injectionCalls: assetFailureCalls });

        // toEditor가 원본 XML을 store에 넣은 뒤 실패하는 경로도 같은 MCP 요청으로 확인한다.
        const beforeConversionFailure = await snapshot();
        await view.executeJavaScript(`(() => {
          const type = window.__kodocsEditor.view.state.schema.nodes.paragraph, original = type.create;
          window.__kodocsInjected = { restore: () => { type.create = original; }, calls: 0 };
          type.create = function(...args) {
            const value = original.apply(this, args);
            if (++window.__kodocsInjected.calls === 2) throw new Error('Injected conversion failure after store registration');
            return value;
          };
        })()`);
        let conversionFailure, conversionFailureCalls;
        try {
          conversionFailure = await call("tools/call", { name: "format_text", arguments: { path: saved, find: "유지", italic: true } });
          conversionFailureCalls = await view.executeJavaScript("window.__kodocsInjected.calls");
        } finally { await view.executeJavaScript("window.__kodocsInjected.restore(); delete window.__kodocsInjected"); }
        const afterConversionFailure = await snapshot();
        assert.equal(!!conversionFailure.result?.isError, true);
        assert.equal(conversionFailureCalls, 2);
        assert.deepEqual(afterConversionFailure, beforeConversionFailure);
        checks.push({ format, name: "MCP toEditor failure after store registration preserves model/style cache/dirty/view/Undo history", ok: true, injectionCalls: conversionFailureCalls });

        await tool("format_text", { path: saved, find: "유지", italic: true });
        assert.deepEqual((await stylesOf("유지")).map((style) => style.fontStyle), ["italic"]);
        await tool("undo_last_edit", { path: saved });
        assert.deepEqual((await stylesOf("유지")).map((style) => style.fontStyle), ["normal"]);
        await view.executeJavaScript("window.__kodocsEditor.redo()");
        assert.deepEqual((await stylesOf("유지")).map((style) => style.fontStyle), ["italic"]);
        checks.push({ format, name: "successful format after failures updates computed CSS and preserves earlier opaque refs through Undo/Redo", ok: true });

        await view.executeJavaScript(`(() => {
          const e = window.__kodocsEditor;
          let from = null;
          e.view.state.doc.descendants((node, pos) => { if (node.isText && node.text.includes('그대로') && from === null) from = pos + node.text.indexOf('그대로'); });
          if (from === null) throw new Error('Missing selection text');
          e.view.dispatch(e.view.state.tr.setSelection(e.view.state.selection.constructor.create(e.view.state.doc, from, from + 3)).setMeta('addToHistory', false));
        })()`);
        const flagEnabled = {
          bold: (style) => style.weight >= 600,
          italic: (style) => style.fontStyle === "italic",
          underline: (style) => style.decoration.includes("underline"),
          strike: (style) => style.decoration.includes("line-through"),
        };
        for (const [flag, enabled] of Object.entries(flagEnabled)) {
          // 서로 다른 사용자 서식 요청이 ProseMirror의 같은 500ms Undo 묶음에 합쳐지지 않게 한다.
          await new Promise((resolve) => setTimeout(resolve, 550));
          await view.executeJavaScript(`window.__kodocsEditor.commands[${JSON.stringify(flag)}]()`);
          assert.ok((await stylesOf("그대로")).every(enabled), `${format} api.commands.${flag}`);
          await tool("undo_last_edit", { path: saved });
          assert.ok((await stylesOf("그대로")).every((style) => !enabled(style)), `${format} api.commands.${flag} undo`);
          await view.executeJavaScript("window.__kodocsEditor.redo()");
          assert.ok((await stylesOf("그대로")).every(enabled), `${format} api.commands.${flag} redo`);
        }
        await new Promise((resolve) => setTimeout(resolve, 550));
        await view.executeJavaScript("document.querySelector('button[aria-label=\"굵게 (Ctrl+B)\"]').click()");
        await waitFor(async () => (await stylesOf("그대로")).every((style) => style.weight < 600), "actual toolbar uses current header");
        await tool("undo_last_edit", { path: saved });
        assert.ok((await stylesOf("그대로")).every(flagEnabled.bold));
        await view.executeJavaScript("window.__kodocsEditor.redo()");
        assert.ok((await stylesOf("그대로")).every((style) => !flagEnabled.bold(style)));
        await view.executeJavaScript("document.querySelector('button[aria-label=\"굵게 (Ctrl+B)\"]').click()");
        await waitFor(async () => (await stylesOf("그대로")).every(flagEnabled.bold), "actual toolbar restores bold");
        checks.push({ format, name: "four api.commands and actual toolbar use committed header with computed CSS and Undo/Redo", ok: true });

        const replaced = await call("tools/call", { name: "replace_text", arguments: { path: saved, find: "ABC", replace: "바꾼값", all: true } });
        const actual = await view.executeJavaScript("window.__kodocsEditor.text()");
        assert.equal(!!replaced.result?.isError, false);
        assert.ok(actual.includes("İ바꾼값") && !actual.includes("ABC"));
        await tool("save_document", { path: saved });
        const reopened = FORMATS[format].load(fs.readFileSync(saved));
        assert.equal(reopened.binData.size, 1);
        assert.equal((format === "hwpx" ? hwpxFields : docxFields)(reopened).length, 1);
        assert.match(reopened.text(), /İ바꾼값[\s\S]*유지[\s\S]*그대로/);
        checks.push({ format, name: "case-insensitive replacement and post-failure save reopen preserve field/table/picture and source bytes", ok: true });
        assert.deepEqual(fs.readFileSync(file), Buffer.from(original));
        const reopenFile = path.join(docs, `새 탭에서 다시 연 결과.${format}`);
        fs.copyFileSync(saved, reopenFile);
        const previousIds = new Set(webContents.getAllWebContents().map((contents) => contents.id));
        await tool("open_document", { path: reopenFile });
        const reopenedView = await waitFor(async () => {
          for (const contents of webContents.getAllWebContents()) {
            if (previousIds.has(contents.id) || !/\/index\.html/.test(contents.getURL())) continue;
            if (await contents.executeJavaScript(`(async () => { const e = window.__kodocsEditor; return e?.format === ${JSON.stringify(format)} && (await e.text()).includes('İ바꾼값'); })()`).catch(() => false)) return contents;
          }
          return null;
        }, `${format} saved output reopened in new renderer`);
        if (format === "hwpx") {
          if (await reopenedView.executeJavaScript("window.__kodocsEditor.engine === 'rhwp'")) reopenedView.send("menu:command", "view:legacyHwpx");
          await waitFor(() => reopenedView.executeJavaScript("!!window.__kodocsEditor?.view"), "saved HWPX previous editor");
        }
        const reopenedStyles = await reopenedView.executeJavaScript(`(() => {
          const walker = document.createTreeWalker(window.__kodocsEditor.view.dom, NodeFilter.SHOW_TEXT), result = [];
          while (walker.nextNode()) if (walker.currentNode.nodeValue === '그대로') {
            const style = getComputedStyle(walker.currentNode.parentElement);
            result.push({ weight: Number(style.fontWeight), fontStyle: style.fontStyle, decoration: style.textDecorationLine });
          }
          return result;
        })()`);
        assert.equal(reopenedStyles.length, 1);
        for (const enabled of Object.values(flagEnabled)) assert.ok(reopenedStyles.every(enabled));
        assert.equal(await reopenedView.executeJavaScript("window.__kodocsEditor.dirty"), false);
        checks.push({ format, name: "saved output reopens in a fresh renderer with actual bold/italic/underline/strike DOM styles and clean state", ok: true });
        console.log(`PASS Electron MCP ${format} generic: Unicode offsets / failure after asset registration / failure during conversion / DOM CSS / undo / redo / save`);
        }
        assert.equal(checks.every((check) => check.ok), true, "Generic editor atomicity / Unicode range regression");
      }
      assert.deepEqual(errors, []);
      const exited = new Promise((resolve) => mcp.once("exit", resolve));
      mcp.stdin.end();
      assert.equal(await exited, 0);
      assert.equal(digest(desktopIndex), provenance.desktopIndexSha256);
      assert.equal(digest(studioManifest), provenance.studioManifestSha256);
      assert.equal(digest(mcpServer), provenance.mcpServerSha256);
      assert.equal(digest(docTools), provenance.docToolsSha256);
      for (const [name, sha256] of Object.entries(provenance.commonFiles)) assert.equal(digest(path.join(repo, "desktop/common", name)), sha256);
      fs.writeFileSync(path.join(temp, "report.json"), JSON.stringify({ ok: true, checks, provenance, durationMs: Date.now() - started }, null, 2));
      app.exit(0);
    } catch (error) {
      console.error(error);
      fs.writeFileSync(path.join(temp, "report.json"), JSON.stringify({ ok: false, checks, provenance, error: error.message, durationMs: Date.now() - started }, null, 2));
      mcp?.kill();
      for (const window of BrowserWindow.getAllWindows()) window.destroy();
      app.exit(1);
    } finally {
      lines?.close();
      for (const pending of waiting.values()) clearTimeout(pending.timer);
    }
  })().catch((error) => { console.error(error); app.exit(1); });
}
