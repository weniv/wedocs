// Headless app clipboard/history regression. No OS clipboard or physical input.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit } from "playwright";
import { unzipSync } from "fflate";
import { sampleDocument } from "../tests/helpers.mjs";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { elements, findAll } from "../desktop/common/xml.js";
import { paragraphText } from "../desktop/hwpx/text.js";
// 보고서를 자주 바꿔 쓰면 Windows에서 rename이 잠깐 EPERM으로 막힌다
import { renameWithRetry } from "./rhwp-build-publish.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const arguments_ = process.argv.slice(2), options = new Map();
for (const argument of arguments_) {
  if (argument === "--help") continue;
  const match = /^--(dist-dir|report|browser)=(.+)$/.exec(argument);
  if (!match || options.has(match[1])) throw new Error(`Invalid or duplicate option: ${argument}. Use --help.`);
  options.set(match[1], match[2]);
}
if (arguments_.includes("--help")) {
  console.log("node scripts/rhwp-clipboard-check.mjs [--dist-dir=dist-web] [--report=scratch/rhwp-clipboard-check.json] [--browser=chromium,firefox,webkit]\nDefault: 10 cases in each of three headless browsers. Uses synthetic ClipboardEvent/DataTransfer delivered to the actual app input, with a payload positive control. Does not use the OS clipboard or physical input. Build the selected web runtime first. Default paths use the repository containing this script; explicit relative paths use the caller's directory.");
  process.exit(0);
}
const browserTypes = { chromium, firefox, webkit };
const selected = (options.get("browser") || "chromium,firefox,webkit").split(",");
if (new Set(selected).size !== selected.length || selected.some(name => !Object.hasOwn(browserTypes, name))) {
  throw new Error("--browser must contain unique names from chromium,firefox,webkit.");
}
const dist = fs.realpathSync(path.resolve(options.get("dist-dir") || path.join(root, "dist-web")));
const reportKind = "rhwp-clipboard-check";
function reportTarget(file) {
  assert.equal(path.extname(file).toLowerCase(), ".json", "The report path must end with .json.");
  const insideRuntime = target => {
    const relative = path.relative(dist, target);
    return !relative || relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  };
  assert.ok(!insideRuntime(file), "The report cannot overwrite the selected web runtime.");
  let ancestor = path.dirname(file);
  const missing = [];
  while (!fs.lstatSync(ancestor, { throwIfNoEntry: false })) {
    missing.unshift(path.basename(ancestor));
    const parent = path.dirname(ancestor);
    assert.notEqual(parent, ancestor, "The report directory has no existing ancestor.");
    ancestor = parent;
  }
  assert.ok(fs.existsSync(ancestor) && fs.statSync(ancestor).isDirectory(), "The report directory must not be a dangling link or a file.");
  const resolved = path.join(fs.realpathSync(ancestor), ...missing, path.basename(file));
  assert.ok(!insideRuntime(resolved), "The report cannot overwrite the selected web runtime through a link.");
  const stat = fs.lstatSync(resolved, { throwIfNoEntry: false });
  if (stat) {
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), "The report must be a regular file.");
    let previous;
    try { previous = JSON.parse(fs.readFileSync(resolved, "utf8")); } catch { throw new Error("An existing target must be a previous clipboard checker report."); }
    assert.ok(previous?.checker === reportKind && previous?.reportVersion === 1 && Array.isArray(previous.cases) && previous.runtimeHashes && previous.harnessHashes?.["scripts/rhwp-clipboard-check.mjs"], "An existing target must be a previous clipboard checker report.");
  }
  return resolved;
}
const reportPath = reportTarget(path.resolve(options.get("report") || path.join(root, "scratch/rhwp-clipboard-check.json")));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const hashes = directory => {
  const result = {};
  const walk = relative => {
    for (const entry of fs.readdirSync(path.join(directory, relative), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, "en"))) {
      const name = path.join(relative, entry.name), file = path.join(directory, name);
      if (entry.isDirectory()) walk(name);
      else if (entry.isFile()) result[name.replaceAll("\\", "/")] = sha(fs.readFileSync(file));
    }
  };
  walk("");
  return result;
};
const harnessFiles = ["scripts/rhwp-clipboard-check.mjs", "tests/helpers.mjs", "desktop/hwpx/package.js", "desktop/hwpx/blank.js", "desktop/hwpx/ops.js", "desktop/hwpx/text.js", "desktop/common/xml.js"];
const harnessHashes = () => Object.fromEntries(harnessFiles.map(name => [name, sha(fs.readFileSync(path.join(root, name)))]));
const runtimeHashes = hashes(dist), initialHarnessHashes = harnessHashes();
const manifest = JSON.parse(fs.readFileSync(path.join(dist, "rhwp-studio/build.json"), "utf8"));
const temporaryParent = fs.realpathSync(os.tmpdir());
const temporary = fs.mkdtempSync(path.join(temporaryParent, "kodocs-rhwp-clipboard-"));
const report = {
  checker: reportKind, reportVersion: 1, startedAt: new Date().toISOString(), dist, runtimeHashes, harnessHashes: initialHarnessHashes,
  engineCommit: manifest.commit, engineCore: manifest.core, enginePatches: manifest.patches,
  transport: "Synthetic ClipboardEvent with its own clipboardData property set to DataTransfer; payload observed at the actual textarea capture listener before onPaste.",
  osClipboardUsed: false, osPhysicalInputUsed: false, privateProductionHooksAdded: false,
  cases: [], errors: [], cleanupErrors: [], browsers: { launched: 0, closed: 0 }, browserProcesses: [], passed: false,
  limits: ["This checks app-level synthetic paste, not trusted OS clipboard integration or real OS IME composition."],
};
const writeReport = () => {
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  const pending = `${reportPath}.${process.pid}.tmp`;
  fs.writeFileSync(pending, JSON.stringify(report, null, 2) + "\n");
  renameWithRetry(pending, reportPath);
};
const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const sameDocument = (before, after) => before.text === after.text && before.tables === after.tables && equal(before.zipEntries, after.zipEntries);
const closeTimeoutMs = 10000;
async function withinCloseLimit(operation, label) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} exceeded ${closeTimeoutMs}ms`)), closeTimeoutMs); }),
    ]);
  } finally { clearTimeout(timer); }
}
const owners = [];
async function closeBrowser(owner) {
  if (owner.browser && !owner.browserClosed) {
    try { await withinCloseLimit(() => owner.browser.close(), `${owner.name} browser.close`); owner.browserClosed = true; report.browsers.closed += 1; }
    catch (error) { report.cleanupErrors.push(error.message); }
  }
  const child = owner.server.process();
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  if (!exited()) {
    try { await withinCloseLimit(() => owner.server.close(), `${owner.name} browser process close`); }
    catch (error) {
      report.cleanupErrors.push(error.message);
      try { await withinCloseLimit(() => owner.server.kill(), `${owner.name} browser process kill`); }
      catch (killError) { report.cleanupErrors.push(killError.message); }
    }
  }
  owner.processReport.exited = exited();
  if (!owner.processReport.exited) report.cleanupErrors.push(`${owner.name} browser process still running`);
  owner.cleaned = true;
}
const mime = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".ttf": "font/ttf", ".txt": "text/plain; charset=utf-8" };
const sockets = new Set();
const server = http.createServer((request, response) => {
  let name;
  try { name = decodeURIComponent(new URL(request.url, "http://localhost").pathname); }
  catch { response.writeHead(400).end(); return; }
  const file = path.resolve(dist, "." + (name.endsWith("/") ? name + "index.html" : name));
  if (!file.startsWith(dist + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    response.writeHead(404).end(); return;
  }
  response.setHeader("Content-Type", mime[path.extname(file)] || "application/octet-stream");
  fs.createReadStream(file).pipe(response);
});
server.on("connection", socket => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
const table = "KEEP_START AAAA\n\n| CELL_TARGET | SAFE_B |\n| --- | --- |\n| SAFE_C | SAFE_D |\n\nZZZZ KEEP_END";
// The collapsed insertion runs first in every browser as an independent positive
// control: its text must arrive in the document before any undo assertion.
const cases = [
  { id: "collapsed", markdown: "기존 원문", selection: "collapsed", text: "추가😀", ai: true },
  { id: "collapsed-multiline", markdown: "기존 원문", selection: "collapsed", text: "추가첫😀\n\n추가끝 é", expectedParagraphs: ["추가첫😀", "", "추가끝 é기존 원문"], ai: true },
  { id: "body-all", markdown: "처음 AAAA\n\n가운데 BBBB\n\n마지막 CCCC", selection: "all", text: "붙여넣기😀", ai: true },
  { id: "table-all", markdown: table, selection: "all", text: "붙여넣기😀", ai: true },
  { id: "body-partial", markdown: "KEEP LEFTtargetRIGHT TAIL", selection: "partial", text: "교체😀", expected: "KEEP LEFT교체😀RIGHT TAIL", ai: true },
  { id: "table-partial", markdown: table, selection: "cross-partial", text: "교체😀", expected: "KEEP_START 교체😀 KEEP_END", ai: true },
  { id: "table-multiline", markdown: table, selection: "all", text: "첫줄😀\n\n셋째 é", ai: true },
  { id: "cell-multiline", markdown: table, selection: "cell", text: "CELL_NEW😀\n두번째 é", ai: true },
  { id: "selected-empty", markdown: table, selection: "all", text: "", ai: false },
  { id: "collapsed-empty-redo", markdown: "기존 원문", selection: "collapsed", text: "", noop: true, ai: false },
];
const mod = process.platform === "darwin" ? "Meta" : "Control";
const documentStart = mod === "Meta" ? "Meta+ArrowUp" : "Control+Home";
const documentEndSelection = mod === "Meta" ? "Meta+Shift+ArrowDown" : "Control+Shift+End";

async function runCase(browser, browserName, fixture, origin) {
  const bytes = sampleDocument(fixture.markdown).toBytes(), file = path.join(temporary, `${browserName}-${fixture.id}.hwpx`);
  fs.writeFileSync(file, bytes);
  const item = { browser: browserName, id: fixture.id, sourceSha256: sha(bytes), observations: [], checks: [] };
  report.cases.push(item);
  writeReport();
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  page.on("pageerror", error => report.errors.push({ browser: browserName, case: fixture.id, message: error.message }));
  await page.addInitScript(() => { window.showOpenFilePicker = undefined; window.showSaveFilePicker = undefined; });
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  try {
    await page.goto(origin);
    await page.waitForFunction(() => !!document.querySelector("iframe.is-active")?.contentWindow?.kodocs);
    let frame = await (await page.locator("iframe.is-active").elementHandle()).contentFrame();
    const chooser = page.waitForEvent("filechooser");
    await frame.evaluate(() => void window.kodocs.openDialog());
    await (await chooser).setFiles(file);
    await page.waitForFunction(id => document.title.includes(id) && !!document.querySelector("iframe.is-active")?.contentWindow?.__kodocsEditor, fixture.id, { timeout: 30000 });
    frame = await (await page.locator("iframe.is-active").elementHandle()).contentFrame();
    await frame.waitForFunction(() => window.__kodocsEditor?.engine === "rhwp");
    const inner = await (await frame.locator(".rhwp-mount iframe").elementHandle()).contentFrame();
    await inner.locator(".document-page-canvas").first().waitFor();
    const snapshot = async label => {
      const data = await frame.evaluate(async () => ({ bytes: Array.from(await window.__kodocsEditor.toBytes()), native: await window.__kodocsEditor.studio.kodocs("state"), selection: await window.__kodocsEditor.studio.getSelectionContext() }));
      const value = new Uint8Array(data.bytes), doc = HwpxDocument.load(value);
      const state = {
        label, text: doc.text(), bodyParagraphs: doc.sections.flatMap(section => elements(section.xml.root, "hp:p").map(paragraphText)),
        tables: findAll(doc.sections[0].xml.root, "hp:tbl").length, native: data.native, selection: data.selection,
        zipEntries: Object.fromEntries(Object.entries(unzipSync(value)).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, sha(entry)])), exportSha256: sha(value),
      };
      item.observations.push(state); writeReport(); return state;
    };
    const check = (label, condition) => { item.checks.push({ label, passed: !!condition }); writeReport(); };
    const step = async (method, label) => {
      const count = await frame.evaluate(method => window.__kodocsEditor[method](), method);
      check(`${label} count=1`, count === 1); return snapshot(label);
    };
    const before = await snapshot("before");
    assert.equal(before.native.canUndo, false);
    await frame.evaluate(() => window.__kodocsEditor.focus());
    await page.keyboard.press(documentStart);
    if (fixture.noop) {
      await page.keyboard.insertText("X"); item.noopRedoTarget = await snapshot("noop-redo-target");
      await frame.evaluate(() => window.__kodocsEditor.undo());
    }
    if (fixture.selection === "all") await page.keyboard.press(`${mod}+a`);
    else if (fixture.selection === "partial") {
      for (let i = 0; i < 9; i++) await page.keyboard.press("ArrowRight");
      for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowRight");
    } else if (fixture.selection === "cross-partial") {
      for (let i = 0; i < 11; i++) await page.keyboard.press("ArrowRight");
      await page.keyboard.press(documentEndSelection);
      for (let i = 0; i < 9; i++) await page.keyboard.press("Shift+ArrowLeft");
    } else if (fixture.selection === "cell") {
      const position = await frame.evaluate(async () => {
        const xml = new DOMParser().parseFromString(await window.__kodocsEditor.studio.getPageSvg(0), "image/svg+xml");
        const nodes = [...xml.querySelectorAll("text")], at = nodes.map(n => n.textContent).join("").indexOf("CELL_TARGET");
        if (at < 0) throw new Error("Cell SVG label missing.");
        let consumed = 0, node;
        for (const entry of nodes) { if (consumed + entry.textContent.length > at) { node = entry; break; } consumed += entry.textContent.length; }
        return { x: Number(node.getAttribute("x")) + 2, y: Number(node.getAttribute("y")) - Number(node.getAttribute("font-size")) / 2, width: Number(xml.documentElement.getAttribute("width")) };
      });
      const canvas = await inner.locator(".document-page-canvas").first().boundingBox(), scale = canvas.width / position.width;
      await page.mouse.click(canvas.x + position.x * scale, canvas.y + position.y * scale);
      await page.keyboard.press("Home"); await page.keyboard.press("Shift+End");
    }
    item.selection = await frame.evaluate(() => window.__kodocsEditor.studio.getSelectionContext());
    assert.equal(item.selection.collapsed, fixture.selection === "collapsed", "Selection targeting must match the requested case.");
    const preEvent = await snapshot("pre-event");
    item.event = await inner.evaluate(text => {
      const textarea = document.querySelector('textarea[aria-label="문서 편집 입력"]');
      if (!textarea) throw new Error("Input missing.");
      const data = new DataTransfer(); data.setData("text/plain", text);
      const event = new ClipboardEvent("paste", { bubbles: true, cancelable: true });
      // Firefox discards ClipboardEventInit.clipboardData. Set event data only;
      // do not replace the app's handler or touch the browser/OS clipboard.
      Object.defineProperty(event, "clipboardData", { value: data });
      let observed;
      textarea.addEventListener("paste", e => { observed = { text: e.clipboardData.getData("text/plain"), types: [...e.clipboardData.types] }; }, { once: true, capture: true });
      textarea.dispatchEvent(event);
      return { defaultPrevented: event.defaultPrevented, isTrusted: event.isTrusted, observed, activeInput: document.activeElement === textarea };
    }, fixture.text);
    assert.equal(item.event.observed?.text, fixture.text, "The app input listener must see the exact supplied plaintext.");
    assert.deepEqual(item.event.observed.types, ["text/plain"]);
    assert.equal(item.event.defaultPrevented, true); assert.equal(item.event.isTrusted, false);
    const pasted = await snapshot("pasted");
    if (fixture.noop) {
      check("empty/collapsed preserves document and redo", sameDocument(preEvent, pasted) && pasted.native.canRedo && pasted.native.canUndo === preEvent.native.canUndo);
      const redone = await step("redo", "redo-after-empty");
      check("empty paste does not consume pending redo", sameDocument(item.noopRedoTarget, redone));
    } else {
      if (fixture.expected) check("partial replacement preserves outside text", pasted.text === fixture.expected);
      if (fixture.selection === "all") check("whole replacement preserves every paragraph including empty lines", equal(pasted.bodyParagraphs, fixture.text.split(/\r?\n/)));
      if (fixture.selection === "collapsed") check("collapsed insertion preserves original", fixture.expectedParagraphs ? equal(pasted.bodyParagraphs, fixture.expectedParagraphs) : pasted.text === fixture.text + before.text);
      if (fixture.selection === "cell") check("cell paste preserves table and other cells", pasted.tables === 1 && ["SAFE_B", "SAFE_C", "SAFE_D", "KEEP_START", "KEEP_END"].every(token => pasted.text.includes(token)) && !pasted.text.includes("CELL_TARGET") && fixture.text.split("\n").every(token => pasted.text.includes(token)));
      const undone = await step("undo", "undo-paste");
      check("single Undo restores text/table/every ZIP entry", sameDocument(before, undone));
      check("paste uses one native history entry", undone.native.canUndo === false);
      const redone = await step("redo", "redo-paste");
      check("Redo restores pasted text/table/every ZIP entry", sameDocument(pasted, redone));
      if (fixture.ai) {
        const find = fixture.text.split("\n").find(Boolean), replace = `AI_LAYER_${fixture.id}`;
        await frame.evaluate(({ find, replace }) => window.__kodocsEditor.runAi("replace_text", { find, replace }), { find, replace });
        const ai = await snapshot("ai"); check("AI edit applies after paste", ai.text.includes(replace));
        const undoAi = await step("undo", "undo-ai"); check("Undo AI restores pasted ZIP", sameDocument(pasted, undoAi));
        const undoPaste = await step("undo", "undo-paste-after-ai"); check("Undo paste across AI boundary restores original ZIP", sameDocument(before, undoPaste));
        const redoPaste = await step("redo", "redo-paste-after-ai"); check("Redo paste across AI boundary restores pasted ZIP", sameDocument(pasted, redoPaste));
        const redoAi = await step("redo", "redo-ai"); check("Redo AI restores edited ZIP", sameDocument(ai, redoAi));
      }
    }
    check("original file remains unchanged", sha(fs.readFileSync(file)) === item.sourceSha256);
    item.completed = true; item.passed = item.checks.every(entry => entry.passed);
    console.log(`${item.passed ? "PASS" : "FAIL"} ${browserName} ${fixture.id}: ${item.checks.filter(entry => entry.passed).length}/${item.checks.length} checks`);
  } catch (error) {
    item.error = { message: error.message, stack: error.stack }; item.passed = false;
    console.error(`FAIL ${browserName} ${fixture.id}: ${error.message}`);
  } finally {
    await withinCloseLimit(() => page.close(), `${browserName} page.close`); writeReport();
  }
}

writeReport();
try {
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (const name of selected) {
    // launchServer exposes an owned process for bounded shutdown/kill through
    // Playwright's public API when the client close rejects or stalls.
    const browserServer = await browserTypes[name].launchServer({ headless: true });
    const processReport = { browser: name, pid: browserServer.process().pid, exited: false };
    report.browserProcesses.push(processReport);
    const owner = { name, server: browserServer, processReport, browserClosed: false, cleaned: false };
    owners.push(owner);
    try {
      owner.browser = await browserTypes[name].connect(browserServer.wsEndpoint(), { timeout: 30000 });
      report.browsers.launched += 1;
      for (const fixture of cases) await runCase(owner.browser, name, fixture, origin);
    } finally { await closeBrowser(owner); }
    if (report.cleanupErrors.length) throw new Error(`${name} cleanup failed`);
  }
  report.completed = true;
} catch (error) {
  report.failure = { message: error.message, stack: error.stack };
} finally {
  for (const owner of owners) if (!owner.cleaned) await closeBrowser(owner);
  try {
    if (server.listening) await withinCloseLimit(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())), "HTTP server.close");
  } catch (error) {
    report.cleanupErrors.push(error.message);
    for (const socket of sockets) socket.destroy();
    server.closeAllConnections();
    await new Promise(resolve => setImmediate(resolve));
  }
  report.serverClosed = !server.listening;
  report.browsersClosed = report.browsers.launched === report.browsers.closed;
  report.remainingSockets = sockets.size;
  try { report.runtimeUnchanged = equal(hashes(dist), runtimeHashes); }
  catch (error) { report.runtimeUnchanged = false; report.cleanupErrors.push(error.message); }
  try { report.harnessUnchanged = equal(harnessHashes(), initialHarnessHashes); }
  catch (error) { report.harnessUnchanged = false; report.cleanupErrors.push(error.message); }
  // Verify the absolute temporary target before recursive cleanup on Windows.
  assert.equal(path.dirname(path.resolve(temporary)), temporaryParent);
  try { fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }); }
  catch (error) { report.cleanupErrors.push(error.message); }
  report.temporaryRemoved = !fs.existsSync(temporary);
  report.endedAt = new Date().toISOString();
  report.passed = report.completed === true && report.cases.length === cases.length * selected.length && report.cases.every(item => item.passed) && report.errors.length === 0 && report.cleanupErrors.length === 0 && report.runtimeUnchanged && report.harnessUnchanged && report.browsersClosed && report.browserProcesses.length === selected.length && report.browserProcesses.every(child => child.exited) && report.serverClosed && report.remainingSockets === 0 && report.temporaryRemoved;
  writeReport();
}
if (!report.passed) process.exitCode = 1;
