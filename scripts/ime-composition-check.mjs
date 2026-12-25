// Chromium CDP preedit regression. This does not test a Windows/macOS IME.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import { createBlankDocument as blankHwpx } from "../desktop/hwpx/blank.js";
import { createBlankDocument as blankDocx } from "../desktop/docx/blank.js";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { DocxDocument } from "../desktop/docx/package.js";
import * as hwpxOps from "../desktop/hwpx/ops.js";
import * as docxOps from "../desktop/docx/ops.js";
import { waitDocument } from "./rhwp-test-utils.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SELF = fileURLToPath(import.meta.url);
const REPORT_CHECKER = "ime-composition-check";
const REPORT_VERSION = 1;
const REPORT_SCOPE = "Chromium CDP browser preedit; NOT actual OS IME or stdio MCP.";
const HELP = `Usage: node scripts/ime-composition-check.mjs [--dist-dir PATH] [--report PATH]

Headless Chromium CDP browser preedit; NOT an actual OS IME or stdio MCP test.
Input.imeSetComposition produces browser composition start/update events. The
Input.insertText commit is calibrated against a plain textarea; its compositionend
may have isTrusted=false. That limitation is recorded, never treated as OS proof.

Serve the existing bundle with the normal web Vite preview configuration. Use
synthetic HWPX/DOCX in a temporary directory and an isolated browser context.
Check composing read/edit/Undo/Redo rejection, continuation, committed retries,
history, table preservation, save serialization, strict XML and fresh reopen.
No Electron, physical keyboard, OS focus, input language or profile operations.

--dist-dir PATH  Existing web bundle (default: dist-web).
--report PATH    JSON evidence (default: scratch/ime-composition-check.json).
                 Existing files must be reports from this checker.
--help           Show this text without starting a browser or server.
Relative paths are resolved from the repository containing this script.
`;

function optionsFor(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--help") {
      if (args.length !== 1) throw new Error("Use --help by itself.");
      return { help: true };
    }
    const match = /^--(dist-dir|report)(?:=(.*))?$/.exec(arg);
    if (!match || Object.hasOwn(options, match[1])) throw new Error(`Unknown or duplicate option: ${arg}`);
    const value = match[2] ?? args[++index];
    if (typeof value !== "string" || !value.trim() || value.startsWith("--") || value.includes("\0")) {
      throw new Error(`A nonempty path is required for --${match[1]}.`);
    }
    options[match[1]] = value;
  }
  return options;
}

const sha = (value) => crypto.createHash("sha256").update(value).digest("hex");
const fileSha = (file) => sha(fs.readFileSync(file));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function bounded(promise, milliseconds, label) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Cleanup deadline exceeded: ${label}`)), milliseconds);
    })]);
  } finally { clearTimeout(timer); }
}
const inside = (parent, file) => {
  const relative = path.relative(parent, file);
  return !relative || relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

function reportTarget(dist, requested) {
  const file = path.resolve(ROOT, requested ?? "scratch/ime-composition-check.json");
  assert.equal(path.extname(file).toLowerCase(), ".json", "The report path must end with .json.");
  assert.ok(!inside(dist, file), "The report cannot overwrite the web bundle.");
  let ancestor = path.dirname(file);
  const missing = [];
  while (!fs.existsSync(ancestor)) {
    assert.ok(!fs.lstatSync(ancestor, { throwIfNoEntry: false })?.isSymbolicLink(), "The report directory cannot contain a dangling symbolic link.");
    missing.unshift(path.basename(ancestor));
    const parent = path.dirname(ancestor);
    assert.notEqual(parent, ancestor, "The report directory has no existing ancestor.");
    ancestor = parent;
  }
  const resolved = path.join(fs.realpathSync(ancestor), ...missing, path.basename(file));
  assert.ok(!inside(dist, resolved), "The report cannot overwrite the web bundle through a link.");
  const stat = fs.lstatSync(resolved, { throwIfNoEntry: false });
  if (stat) {
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), "The report must be a regular file, without a symbolic link.");
    let previous;
    try { previous = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(resolved))); }
    catch { throw new Error("An existing report must be valid UTF-8 JSON from this checker."); }
    assert.ok(ownedReport(previous), "Refusing to overwrite an existing file that is not this checker's report.");
  }
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  return resolved;
}

function ownedReport(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (Object.hasOwn(value, "checker") || Object.hasOwn(value, "reportVersion")) {
    if (value.checker !== REPORT_CHECKER || value.reportVersion !== REPORT_VERSION) return false;
  }
  // Pre-marker reports from the earlier maintained checker are also owned.
  // The exact scope and its own harness fingerprint distinguish them from
  // application settings, build manifests and unrelated JSON reports.
  return value.scope === REPORT_SCOPE && value.actualOsIme === false
    && typeof value.startedAt === "string" && Number.isFinite(Date.parse(value.startedAt))
    && Array.isArray(value.cases) && value.harnessBefore && typeof value.harnessBefore === "object"
    && Object.entries(value.harnessBefore).some(([name, digest]) =>
      name.replaceAll("\\", "/") === "scripts/ime-composition-check.mjs" && typeof digest === "string" && /^[a-f0-9]{64}$/i.test(digest));
}

function runtimeIdentity(directory) {
  const files = {};
  const visit = (relative = "") => {
    for (const entry of fs.readdirSync(path.join(directory, relative), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = path.join(relative, entry.name);
      if (entry.isSymbolicLink()) throw new Error("The web bundle must contain regular files/directories, without symbolic links.");
      if (entry.isDirectory()) visit(name);
      else if (entry.isFile()) files[name.replaceAll("\\", "/")] = fileSha(path.join(directory, name));
    }
  };
  visit();
  return files;
}

const formats = {
  hwpx: { blank: blankHwpx, ops: hwpxOps, load: (bytes) => HwpxDocument.load(bytes) },
  docx: { blank: blankDocx, ops: docxOps, load: (bytes) => DocxDocument.load(bytes) },
};
const commands = ["control", "read", "format", "replace", "undo", "redo", "toBytes", "prepareSave"];
const composingMessage = "글자 입력을 마친 뒤 다시 시도해 주세요.";

// Only synthetic text enters this observer. It observes events; it does not
// dispatch DOM events or change the editor's composition handlers.
function installObserver({ selector, control = false }) {
  const target = document.querySelector(selector);
  if (!target) throw new Error("Composition input target was not found.");
  const events = [];
  let active = false;
  let sequence = 0;
  let overflow = false;
  for (const type of ["compositionstart", "compositionupdate", "compositionend", "beforeinput", "input"]) {
    document.addEventListener(type, (event) => {
      if (event.target !== target && !target.contains(event.target)) return;
      if (events.length >= 256) { overflow = true; return; }
      if (type === "compositionstart") active = true;
      if (type === "compositionend") active = false;
      const points = typeof event.data === "string" ? Array.from(event.data, (ch) => ch.codePointAt(0)) : [];
      events.push({ sequence: ++sequence, type, trusted: event.isTrusted,
        dataLength: typeof event.data === "string" ? event.data.length : 0,
        points: points.length <= 16 ? points : null,
        inputType: event.inputType ?? null, isComposing: event.isComposing ?? null });
    }, { capture: true, passive: true });
  }
  window.__wenoteCompositionCheck = () => ({
    active, overflow, events: events.map((event) => ({ ...event })),
    focused: document.activeElement === target || target.contains(document.activeElement),
    controlValue: control ? target.value : undefined,
  });
}

const audit = (frame) => frame.evaluate(() => window.__wenoteCompositionCheck());
const compositionTrust = (observation) => Object.fromEntries(
  ["compositionstart", "compositionupdate", "compositionend"].map((type) =>
    [type, observation.events.filter((event) => event.type === type).map((event) => event.trusted)]),
);
const browserCompositionComplete = (observation) => !observation.active && !observation.overflow
  && ["compositionstart", "compositionupdate"].every((type) => observation.events.some((event) => event.type === type && event.trusted))
  && observation.events.some((event) => event.type === "compositionend");

async function compose(cdp, text) {
  await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
  await pause(80);
}

async function documentState(frame) {
  const state = await frame.evaluate(async () => {
    const editor = window.__kodocsEditor;
    if (editor.engine === "rhwp") return { engine: "rhwp", dirty: editor.dirty, native: await editor.studio.kodocs("state") };
    const history = editor.view.state.plugins.find((plugin) => plugin.key.startsWith("history$"))?.getState(editor.view.state);
    return {
      engine: "generic", dirty: editor.dirty, composing: editor.view.composing,
      model: editor.view.state.doc.toJSON(), selection: editor.view.state.selection.toJSON(),
      history: history ? { done: history.done.eventCount, undone: history.undone.eventCount } : null,
      domText: editor.view.dom.textContent,
      css: [...document.querySelectorAll("style")].map((style) => style.textContent),
      xmlParts: [...editor.hdoc.parts].map(([name, xml]) => [name, xml]),
      header: { version: editor.hdoc.header.version, chars: editor.hdoc.header.charPrIds(), paras: editor.hdoc.header.paraPrIds(), fills: editor.hdoc.header.borderFillIds() },
    };
  });
  if (state.engine === "rhwp") return state;
  const { model, domText, css, xmlParts, ...rest } = state;
  return { ...rest, modelSha256: sha(JSON.stringify(model)), domTextSha256: sha(domText),
    cssSha256: sha(JSON.stringify(css)), xmlPartSha256: Object.fromEntries(xmlParts.map(([name, xml]) => [name, sha(JSON.stringify(xml))])) };
}

const textState = (frame) => frame.evaluate(async () => {
  const editor = window.__kodocsEditor;
  return { text: await editor.text(), dirty: editor.dirty, engine: editor.engine ?? "generic", format: editor.format };
});

function zipEvidence(bytes) {
  const entries = unzipSync(bytes);
  const digests = Object.fromEntries(Object.entries(entries).sort(([a], [b]) => a.localeCompare(b)).map(([name, data]) => [name, sha(data)]));
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const xml = Object.entries(entries).filter(([name]) => /\.(?:xml|rels)$/i.test(name)).map(([name, data]) => [name, decoder.decode(data)]);
  return { sha256: sha(bytes), zipSha256: sha(JSON.stringify(digests)), entries: digests, xml };
}

async function strictXml(frame, xml) {
  const result = await frame.evaluate((parts) => {
    const failed = [];
    for (const [name, content] of parts) {
      const parsed = new DOMParser().parseFromString(content, "application/xml");
      if (parsed.querySelector("parsererror")) failed.push(name);
    }
    return { checked: parts.length, failed };
  }, xml);
  assert.deepEqual(result.failed, [], "Saved ZIP contains invalid XML.");
  return result;
}

async function openFixture(context, origin, format, bytes, name, pageErrors) {
  const page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push({ fixture: name, message: error.message }));
  try {
    await page.goto(origin);
    await page.waitForFunction(() => !!document.querySelector("iframe.is-active")?.contentWindow?.kodocs);
    await page.evaluate(async ({ data, name }) => {
      const source = document.querySelector("iframe.is-active").contentWindow;
      await window.kodocsHost.openEntries(source, [{ file: new File([new Uint8Array(data)], name) }]);
    }, { data: Array.from(bytes), name });
    await page.waitForFunction((format) => document.querySelector("iframe.is-active")?.contentWindow?.__kodocsEditor?.format === format, format, { timeout: 90000 });
    const frame = await (await page.locator("iframe.is-active").elementHandle()).contentFrame();
    await waitDocument(frame);
    return { page, frame };
  } catch (error) {
    await page.close();
    throw error;
  }
}

async function focusBody(frame, format, marker) {
  if (format === "docx") {
    await frame.evaluate(() => {
      const editor = window.__kodocsEditor;
      let position;
      editor.view.state.doc.descendants((node, at) => { if (position === undefined && node.isText) position = at; });
      const selection = editor.view.state.selection.constructor.near(editor.view.state.doc.resolve(position ?? 1));
      editor.view.dispatch(editor.view.state.tr.setSelection(selection).setMeta("addToHistory", false));
      editor.focus();
    });
    await frame.evaluate(installObserver, { selector: ".ProseMirror" });
    return frame;
  }
  await frame.evaluate(async (marker) => {
    const editor = window.__kodocsEditor;
    const result = await editor.studio.focusTarget({ kind: "body_paragraph", section: 0, paragraph: 0, charOffset: 0, length: marker.length });
    if (!result.focused) throw new Error("Native body target could not be focused.");
    await editor.focus();
  }, marker);
  const input = frame.childFrames().find((child) => child.url().includes("rhwp-studio"));
  assert.ok(input, "Native input iframe was not found.");
  await input.locator('textarea[aria-label="문서 편집 입력"]').focus();
  await input.evaluate(installObserver, { selector: 'textarea[aria-label="문서 편집 입력"]' });
  return input;
}

async function invoke(frame, command, text = "") {
  const name = { read: "read_document", format: "format_text", replace: "replace_text" }[command] ?? command;
  const find = text.includes("AI_SENTINEL") ? "AI_SENTINEL" : "IME_SENTINEL";
  const args = command === "format" ? { find, bold: true } : command === "replace" ? { find, replace: "AI_SENTINEL" } : {};
  const response = await frame.evaluate(async ({ name, args }) => {
    try {
      const editor = window.__kodocsEditor;
      let result;
      if (name === "undo" || name === "redo") result = await editor[name]();
      else if (name === "toBytes") result = { bytes: Array.from(await editor.toBytes()) };
      else if (name === "prepareSave") {
        const saved = await editor.prepareSave();
        result = { version: saved.version, bytes: Array.from(saved.bytes) };
      } else result = await editor.runAi(name, args);
      return { success: true, result };
    } catch (error) { return { success: false, error: error.message }; }
  }, { name, args });
  return { request: { name, args }, response };
}

async function plainCalibration(context) {
  const page = await context.newPage();
  try {
    await page.setContent('<!doctype html><meta charset="utf-8"><title>CDP composition calibration</title><textarea id="plain-control"></textarea>');
    await page.locator("#plain-control").focus();
    await page.evaluate(installObserver, { selector: "#plain-control", control: true });
    const cdp = await context.newCDPSession(page);
    await compose(cdp, "ㄱ");
    const jamo = await audit(page);
    await compose(cdp, "가");
    const syllable = await audit(page);
    await compose(cdp, "간");
    await cdp.send("Input.insertText", { text: "간" });
    await pause(150);
    const committed = await audit(page);
    assert.equal(jamo.controlValue, "ㄱ");
    assert.equal(syllable.controlValue, "가");
    assert.equal(syllable.active, true);
    assert.equal(committed.controlValue, "간");
    assert.ok(browserCompositionComplete(committed));
    await cdp.detach();
    return { kind: "plain-textarea", passed: true, jamo, syllable, committed, trust: compositionTrust(committed) };
  } finally { await page.close(); }
}

async function checkDocument({ context, origin, temp, format, command, calibration, pageErrors, row }) {
  const api = formats[format];
  const marker = `IME_SENTINEL_${format}_${command}`;
  const doc = api.blank();
  api.ops.fillBlankDocument(doc, `${marker}\n\nKEEP_SECOND_PARAGRAPH\n\n| KEEP_HEAD_A | KEEP_HEAD_B |\n| --- | --- |\n| KEEP_CELL_A | KEEP_CELL_B |`);
  const original = new Uint8Array(doc.toBytes());
  const name = `${format}-${command}.${format}`;
  const source = path.join(temp, name);
  fs.writeFileSync(source, original);
  row.sourceSha256 = sha(original);
  const { page, frame } = await openFixture(context, origin, format, original, name, pageErrors);
  let input;
  try {
    row.baseline = await textState(frame);
    assert.equal(row.baseline.engine === "rhwp", format === "hwpx");
    input = await focusBody(frame, format, marker);
    const cdp = await context.newCDPSession(page);
    if (format === "hwpx") {
      // Public focusTarget places the caret at this short paragraph's end.
      // This is a headless browser key event, never a physical OS key.
      await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Home", code: "Home", windowsVirtualKeyCode: 36 });
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Home", code: "Home", windowsVirtualKeyCode: 36 });
    }
    await compose(cdp, "ㄱ");
    await compose(cdp, "가");
    // 수정 표시는 엔진이 알린 뒤 0.1초쯤 늦게 온다. 부탁을 거절해도 아무것도 바뀌지 않았는지 보려면 그 뒤부터 견준다.
    if (format === "hwpx") await frame.waitForFunction(() => window.__kodocsEditor.dirty, null, { timeout: 3000 });
    row.before = await documentState(frame);
    row.beforeEvents = await audit(input);
    assert.equal(row.beforeEvents.active, true, "The request must occur during preedit.");
    assert.equal(row.beforeEvents.focused, true);
    assert.equal(row.before.composing ?? row.before.native?.composing, true);

    if (command !== "control") {
      Object.assign(row, await invoke(frame, command));
      if (row.response.result?.bytes) {
        const bytes = new Uint8Array(row.response.result.bytes);
        const zipped = zipEvidence(bytes);
        row.serializedWhileComposing = { byteLength: bytes.length, sha256: zipped.sha256, zipSha256: zipped.zipSha256,
          text: api.load(bytes).text(), version: row.response.result.version ?? null,
          xml: await strictXml(frame, zipped.xml) };
        delete row.response.result.bytes;
      }
    }
    row.afterRequest = await documentState(frame);
    row.afterRequestEvents = await audit(input);
    const rejectionRequired = command !== "control" && (format === "hwpx" || !["toBytes", "prepareSave"].includes(command));
    row.rejectionRequired = rejectionRequired;
    row.requestContractPassed = command === "control" || (rejectionRequired
      ? row.response.success === false && row.response.error === composingMessage
      : row.response.success === true);
    row.rejectionUnchanged = !rejectionRequired || JSON.stringify(row.before) === JSON.stringify(row.afterRequest);
    row.noEarlyCompositionEnd = !row.afterRequestEvents.events.slice(row.beforeEvents.events.length).some((event) => event.type === "compositionend");
    assert.equal(row.afterRequestEvents.active, true, "The request ended browser composition.");

    // Continue even when the old bundle violates the request contract. This
    // retains evidence of the misplaced/duplicate committed text as well.
    await compose(cdp, "간");
    row.furtherUpdate = await documentState(frame);
    row.furtherUpdateEvents = await audit(input);
    await cdp.send("Input.insertText", { text: "간" });
    await pause(180);
    row.committed = await textState(frame);
    row.committedEvents = await audit(input);
    row.trust = compositionTrust(row.committedEvents);
    row.expectedText = `간${row.baseline.text}`;
    // Negative-baseline evidence records the actual successful replace too.
    if (command === "replace" && row.response.success) row.expectedText = row.expectedText.replace("IME_SENTINEL", "AI_SENTINEL");
    row.textPassed = row.committed.text === row.expectedText;
    row.compositionPassed = browserCompositionComplete(row.committedEvents)
      && JSON.stringify(row.trust.compositionend) === JSON.stringify(calibration.trust.compositionend);

    const prepared = await frame.evaluate(async () => {
      const value = await window.__kodocsEditor.prepareSave();
      return { version: value.version, bytes: Array.from(value.bytes) };
    });
    const bytes = new Uint8Array(prepared.bytes);
    const zipped = zipEvidence(bytes);
    const saved = path.join(temp, `${format}-${command}-saved.${format}`);
    fs.writeFileSync(saved, bytes);
    const reopened = api.load(fs.readFileSync(saved));
    const { xml, ...savedEvidence } = zipped;
    row.saved = { ...savedEvidence, byteLength: bytes.length, version: prepared.version, xml: await strictXml(frame, xml) };
    row.savedTextPassed = reopened.text() === row.committed.text;
    row.tablePassed = api.ops.listTables(reopened).length === 1 && reopened.text().includes("KEEP_CELL_A") && reopened.text().includes("KEEP_CELL_B");
    row.sourceUnchanged = fileSha(source) === row.sourceSha256;

    row.history = [];
    for (let index = 0; index < 6; index += 1) {
      const count = await frame.evaluate(() => window.__kodocsEditor.undo());
      await pause(90);
      const state = await textState(frame);
      row.history.push({ direction: "undo", count, state });
      if (!count || state.text === row.baseline.text) break;
    }
    const undone = row.history.filter((step) => step.count > 0).length;
    for (let index = 0; index < undone; index += 1) {
      const count = await frame.evaluate(() => window.__kodocsEditor.redo());
      await pause(90);
      row.history.push({ direction: "redo", count, state: await textState(frame) });
    }
    row.undoPassed = row.history.some((step) => step.direction === "undo" && step.state.text === row.baseline.text);
    row.redoPassed = (await textState(frame)).text === row.committed.text;

    const fresh = await openFixture(context, origin, format, bytes, `${format}-${command}-reopened.${format}`, pageErrors);
    try { row.reopened = await textState(fresh.frame); }
    finally { await fresh.page.close(); }
    row.reopenPassed = row.reopened.text === row.committed.text && row.reopened.dirty === false;

    if (["read", "format", "replace"].includes(command)) {
      await frame.evaluate(() => window.__kodocsEditor.focus());
      const before = await textState(frame);
      const retry = await invoke(frame, command, before.text);
      const after = await textState(frame);
      const expected = command === "replace" ? before.text.replace(retry.request.args.find, retry.request.args.replace) : before.text;
      const retryBytes = new Uint8Array(await frame.evaluate(async () => Array.from(await window.__kodocsEditor.toBytes())));
      row.retry = { ...retry, before, after, passed: retry.response.success && after.text === expected && api.load(retryBytes).text() === expected };
      if (format === "docx" && command === "format") {
        row.retry.fontWeight = await frame.evaluate(() => {
          const walker = document.createTreeWalker(window.__kodocsEditor.view.dom, NodeFilter.SHOW_TEXT);
          while (walker.nextNode()) if (/IME_SENTINEL|AI_SENTINEL/.test(walker.currentNode.textContent)) return getComputedStyle(walker.currentNode.parentElement).fontWeight;
          return null;
        });
        row.retry.passed = row.retry.passed && Number(row.retry.fontWeight) >= 600;
      }
    }
    row.passed = row.requestContractPassed && row.rejectionUnchanged && row.noEarlyCompositionEnd
      && row.textPassed && row.compositionPassed && row.savedTextPassed && row.tablePassed
      && row.sourceUnchanged && row.undoPassed && row.redoPassed && row.reopenPassed && row.retry?.passed !== false;
    await cdp.detach();
  } catch (error) {
    row.error = error.stack;
    row.finalState = await documentState(frame).catch(() => null);
    if (input) row.finalEvents = await audit(input).catch(() => null);
    row.passed = false;
  } finally { await page.close(); }
}

async function main() {
  const options = optionsFor(process.argv.slice(2));
  if (options.help) { console.log(HELP); return; }
  const dist = fs.realpathSync(path.resolve(ROOT, options["dist-dir"] ?? "dist-web"));
  for (const name of ["index.html", "doc.html", "rhwp-studio/build.json"]) assert.ok(fs.statSync(path.join(dist, name)).isFile(), `Missing web asset: ${name}`);
  const realReport = reportTarget(dist, options.report);
  const harnessFiles = [SELF, path.join(ROOT, "scripts/rhwp-test-utils.mjs")];
  const harnessBefore = Object.fromEntries(harnessFiles.map((file) => [path.relative(ROOT, file), fileSha(file)]));
  const runtimeBefore = runtimeIdentity(dist);
  const studio = JSON.parse(fs.readFileSync(path.join(dist, "rhwp-studio/build.json"), "utf8"));
  const wasm = Object.entries(runtimeBefore).filter(([name]) => name.endsWith(".wasm") && name.includes("rhwp_bg"));
  assert.ok(wasm.length > 0 && wasm.every(([, digest]) => digest === studio.core.hashes["rhwp_bg.wasm"]), "The bundle's core assets must match its manifest.");
  const tempBase = fs.realpathSync(os.tmpdir());
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(tempBase, "wenote-ime-composition-")));
  const report = {
    checker: REPORT_CHECKER, reportVersion: REPORT_VERSION,
    startedAt: new Date().toISOString(), scope: REPORT_SCOPE,
    limitations: ["CDP commit compositionend trust is calibrated and recorded separately from trusted start/update.",
      "Commands call the renderer endpoint used by MCP; no stdio transport or desktop save writer is exercised.",
      "Save evidence uses the editor's save snapshot, a temporary output file, strict XML and fresh Node/browser reopen."],
    actualOsIme: false, physicalInputCalls: 0, osFocusLanguageProfileCalls: 0, electronProcesses: 0,
    dist, coreVersion: studio.core.coreVersion, wasm, runtimeBefore, harnessBefore,
    temporaryRoot: temp, cases: [], blockedOrigins: [], pageErrors: [], cleanupErrors: [], passed: false,
  };
  const writeReport = () => fs.writeFileSync(realReport, `${JSON.stringify(report, null, 2)}\n`);
  let server;
  let browserServer;
  let browser;
  let watchdog;
  try {
    // CLI/path rejection and --help need neither a server nor a browser runtime.
    const [{ preview }, { chromium }] = await Promise.all([import("vite"), import("playwright")]);
    server = await preview({ configFile: path.join(ROOT, "web/vite.config.js"), logLevel: "error",
      build: { outDir: dist }, preview: { host: "127.0.0.1", port: 0, strictPort: true, open: false } });
    const address = server.httpServer.address();
    assert.ok(address && typeof address !== "string" && address.address === "127.0.0.1");
    const origin = `http://127.0.0.1:${address.port}`;
    browserServer = await chromium.launchServer({ headless: true });
    report.browserPid = browserServer.process().pid;
    browser = await chromium.connect(browserServer.wsEndpoint());
    report.browserVersion = browser.version();
    const context = await browser.newContext({ viewport: { width: 1280, height: 960 }, acceptDownloads: false });
    await context.route("**/*", (route) => {
      const url = route.request().url();
      if (url.startsWith(`${origin}/`) || /^(?:data:|blob:|about:)/.test(url)) return route.continue();
      const blocked = new URL(url).origin;
      if (!report.blockedOrigins.includes(blocked)) report.blockedOrigins.push(blocked);
      return route.abort();
    });
    watchdog = setTimeout(() => { report.timedOut = true; void browser.close(); }, 300000);
    watchdog.unref();
    const calibration = await plainCalibration(context);
    report.cases.push(calibration);
    for (const format of ["docx", "hwpx"]) {
      for (const command of commands) {
        const row = { kind: format, command, passed: false };
        report.cases.push(row);
        try { await checkDocument({ context, origin, temp, format, command, calibration, pageErrors: report.pageErrors, row }); }
        catch (error) { row.error = error.stack; }
        writeReport();
        console.log(JSON.stringify({ format, command, passed: row.passed, rejectionUnchanged: row.rejectionUnchanged, textPassed: row.textPassed }));
      }
    }
    report.completed = true;
  } catch (error) { report.error = error.stack; }
  finally {
    clearTimeout(watchdog);
    report.browserConnectionClosed = !browser;
    if (browser) {
      try {
        await bounded(browser.close(), 10000, "browser connection");
        report.browserConnectionClosed = !browser.isConnected();
      } catch (error) { report.cleanupErrors.push({ stage: "browser connection", message: error.message }); }
    }
    report.browserProcessClosed = !browserServer;
    if (browserServer) {
      try {
        await bounded(browserServer.close(), 10000, "owned browser process");
        report.browserProcessClosed = browserServer.process().exitCode !== null || browserServer.process().signalCode !== null;
      } catch (error) {
        report.cleanupErrors.push({ stage: "owned browser process", message: error.message });
        try {
          await bounded(browserServer.kill(), 5000, "owned browser forced cleanup");
          report.browserForcedCleanup = true;
        } catch (failure) { report.cleanupErrors.push({ stage: "owned browser forced cleanup", message: failure.message }); }
      }
    }
    report.previewServerClosed = !server;
    if (server) {
      try {
        await bounded(new Promise((resolve, reject) => {
          server.httpServer.close((error) => error ? reject(error) : resolve());
          server.httpServer.closeAllConnections?.();
        }), 5000, "Vite preview server");
        report.previewServerClosed = !server.httpServer.listening;
      } catch (error) { report.cleanupErrors.push({ stage: "Vite preview server", message: error.message }); }
    }
    try {
      report.runtimeAfter = runtimeIdentity(dist);
      report.runtimeUnchanged = JSON.stringify(report.runtimeAfter) === JSON.stringify(runtimeBefore);
      report.harnessAfter = Object.fromEntries(harnessFiles.map((file) => [path.relative(ROOT, file), fileSha(file)]));
      report.harnessUnchanged = JSON.stringify(report.harnessAfter) === JSON.stringify(harnessBefore);
    } catch (error) { report.cleanupErrors.push({ stage: "asset verification", message: error.message }); }
    try {
      // Verify the resolved recursive target is our newly created temporary tree.
      const removal = fs.realpathSync(temp);
      assert.ok(inside(tempBase, removal) && path.basename(removal).startsWith("wenote-ime-composition-"));
      fs.rmSync(removal, { recursive: true, force: true });
      report.temporaryFilesRemoved = !fs.existsSync(removal);
    } catch (error) { report.cleanupErrors.push({ stage: "temporary files", message: error.message }); }
    report.endedAt = new Date().toISOString();
    report.passed = report.completed === true && report.cases.length === 17 && report.cases.every((row) => row.passed)
      && report.runtimeUnchanged && report.harnessUnchanged && report.temporaryFilesRemoved
      && report.pageErrors.length === 0 && !report.timedOut && report.cleanupErrors.length === 0
      && report.browserConnectionClosed && report.browserProcessClosed && report.previewServerClosed;
    writeReport();
  }
  console.log(JSON.stringify({ passed: report.passed, cases: report.cases.filter((row) => row.passed).length,
    total: report.cases.length, actualOsIme: false, report: realReport }));
  if (!report.passed) process.exitCode = 1;
}

await main().catch((error) => { console.error(error.message); process.exitCode = 1; });
