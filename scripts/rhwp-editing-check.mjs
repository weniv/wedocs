// 엔진 경계를 넘는 편집·저장 회귀를 실제 브라우저와 WASM으로 검증한다.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit } from "playwright";
import { preview } from "vite";
import { createBlankDocument } from "../desktop/hwpx/blank.js";
import { fillBlankDocument, listFields } from "../desktop/hwpx/ops.js";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { elements } from "../desktop/common/xml.js";
import { paragraphText, firstTextCharPr } from "../desktop/hwpx/text.js";
import { waitDocument, assertRhwp, typeAtStart } from "./rhwp-test-utils.mjs";
import { documentWithBinaryChecksumError } from "../tests/helpers/hwpx-loss.mjs";
import { documentWithHighlightedField } from "../tests/helpers/hwpx-field.mjs";
// 보고서를 자주 바꿔 쓰면 Windows에서 rename이 잠깐 EPERM으로 막힌다
import { renameWithRetry } from "./rhwp-build-publish.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-editing-"));
const fixture = createBlankDocument();
fillBlankDocument(fixture, "원문\n\n둘째 문단\n\n| 항목 | 내용 |\n| --- | --- |\n| 장소 | 미정 |");
const original = fixture.toBytes(), source = path.join(temp, "편집 점검.hwpx");
fs.writeFileSync(source, original);
const lossSource = documentWithBinaryChecksumError(), lossFile = path.join(temp, "손실 점검.hwpx");
fs.writeFileSync(lossFile, lossSource);
const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const distDir = path.resolve(option("dist-dir") || path.join(root, "dist-web"));
const selected = option("browser") || "chromium,firefox,webkit";
const onlyCheck = option("check");
const repetitions = Number(option("repeat") || 1);
if (!Number.isSafeInteger(repetitions) || repetitions < 1 || repetitions > 100) throw new Error("--repeat는 1~100 사이 정수로 주세요.");
const reportPath = path.resolve(option("report") || path.join(root, "scratch/rhwp-editing-check.json"));
const manifest = JSON.parse(fs.readFileSync(path.join(distDir, "rhwp-studio/build.json"), "utf8"));
const appAssets = () => fs.readdirSync(path.join(distDir, "assets")).sort();
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const runtimeHashes = () => {
  const hashes = {};
  const visit = directory => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(file);
      else hashes[path.relative(distDir, file).replaceAll("\\", "/")] = sha(fs.readFileSync(file));
    }
  };
  visit(distDir);
  return hashes;
};
const harnessFile = fileURLToPath(import.meta.url);
const report = { startedAt: new Date().toISOString(), appAssets: appAssets(), runtimeHashes: runtimeHashes(), harnessSha256: sha(fs.readFileSync(harnessFile)), engineCommit: manifest.commit, engineCore: manifest.core, enginePatches: manifest.patches, checks: [] };
const writeReport = () => {
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(`${reportPath}.${process.pid}.tmp`, JSON.stringify(report, null, 2) + "\n");
  renameWithRetry(`${reportPath}.${process.pid}.tmp`, reportPath);
};
const server = await preview({ configFile: path.join(root, "web/vite.config.js"), build: { outDir: distDir }, preview: { host: "127.0.0.1", port: 0, open: false } });
const url = `http://127.0.0.1:${server.httpServer.address().port}`;
const mod = process.platform === "darwin" ? "Meta" : "Control";

try {
  for (const name of selected.split(",")) {
    const browser = await { chromium, firefox, webkit }[name].launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, acceptDownloads: true });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() => { window.showOpenFilePicker = undefined; window.showSaveFilePicker = undefined; });
    await page.addInitScript(() => {
      const post = MessagePort.prototype.postMessage;
      window.__exportTransfers = 0;
      MessagePort.prototype.postMessage = function(message, transfer) {
        if (message?.type === "rhwp-response" && message.result?.bytes instanceof Uint8Array
          && Array.isArray(transfer) && transfer.includes(message.result.bytes.buffer)) window.__exportTransfers += 1;
        return post.apply(this, arguments);
      };
    });
    await page.route("https://dev.wenivops.co.kr/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
    try {
      await page.goto(url);
      await page.waitForFunction(() => !!document.querySelector("iframe.is-active")?.contentWindow?.kodocs);
      let frame = await (await page.locator("iframe.is-active").elementHandle()).contentFrame();
      const chooser = page.waitForEvent("filechooser");
      await frame.evaluate(() => void window.kodocs.openDialog());
      await (await chooser).setFiles(source);
      await page.waitForFunction(() => document.title.includes("편집 점검") && !!document.querySelector("iframe.is-active")?.contentWindow?.__kodocsEditor, null, { timeout: 120000 });
      frame = await (await page.locator("iframe.is-active").elementHandle()).contentFrame();
      await waitDocument(frame);
      await assertRhwp(frame);
      const reset = () => frame.evaluate(async (data) => {
        const editor = window.__kodocsEditor;
        await editor.toBytes();
        await editor.studio.loadFile(new Uint8Array(data), "편집 점검.hwpx", { skipUnsavedGuard: true, suppressDialogs: true });
        await editor.text();
      }, Array.from(original));
      const text = () => frame.evaluate(() => window.__kodocsEditor.text());
      const ai = (find, replace) => frame.evaluate(({ find, replace }) => window.__kodocsEditor.runAi("replace_text", { find, replace }), { find, replace });
      const check = async (label, run) => {
        if (onlyCheck && !label.includes(onlyCheck)) return;
        for (let repetition = 1; repetition <= repetitions; repetition += 1) {
          const began = performance.now();
          try {
            await run();
            const jsHeap = await frame.evaluate(() => {
              const memory = window.__kodocsEditor?.studio?.element?.contentWindow?.performance?.memory;
              return memory ? { used: memory.usedJSHeapSize, total: memory.totalJSHeapSize, limit: memory.jsHeapSizeLimit } : null;
            });
            report.checks.push({ browser: name, check: label, repetition, passed: true, elapsedMs: Math.round(performance.now() - began), jsHeap });
            console.log(`PASS ${name} [${repetition}/${repetitions}]: ${label}`);
          } catch (error) {
            report.checks.push({ browser: name, check: label, repetition, passed: false, elapsedMs: Math.round(performance.now() - began), error: error.message });
            console.error(`FAIL ${name}: ${label}: ${error.message}`);
            process.exitCode = 1;
            if (process.argv.includes("--fail-fast")) throw error;
          }
          writeReport();
        }
      };

      await check("export transfers its owned buffer and leaves the live engine intact", async () => {
        const result = await frame.evaluate(async () => {
          const studio = window.__kodocsEditor.studio;
          const output = await studio.kodocs("export");
          return { bytes: output.bytes.length, transfers: studio.element.contentWindow.__exportTransfers, pages: await studio.pageCount() };
        });
        assert.ok(result.bytes > 1000);
        assert.ok(result.transfers > 0);
        assert.ok(result.pages > 0);
        assert.match(await text(), /원문/);
      });

      await check("late manual input survives AI replacement", async () => {
        await reset();
        await frame.evaluate(() => {
          const studio = window.__kodocsEditor.studio;
          const original = studio.kodocs.bind(studio);
          let inject = true;
          studio.kodocs = async (operation, args) => {
            const result = await original(operation, args);
            if (operation === "view" && inject) {
              inject = false;
              // 키 이벤트가 이미 iframe에 전달된 경우를 재현한다.
              const input = studio.element.contentDocument.querySelector('textarea[aria-label="문서 편집 입력"]');
              input.value = "직접 입력";
              input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "직접 입력" }));
            }
            return result;
          };
          window.__restoreKodocs = () => { studio.kodocs = original; };
        });
        try {
          await assert.rejects(ai("원문", "AI 수정"), /문서가 바뀌/);
          assert.match(await text(), /직접 입력/);
        } finally { await frame.evaluate(() => window.__restoreKodocs()); }
      });

      await check("host toolbar uses the shared manual and AI history", async () => {
        await reset();
        await frame.evaluate(() => {
          const studio = window.__kodocsEditor.studio, original = studio.kodocs.bind(studio);
          window.__hostHistoryFlags = [];
          studio.kodocs = async (operation, args) => {
            const result = await original(operation, args);
            if (operation === "hostHistory") window.__hostHistoryFlags.push(args);
            return result;
          };
          window.__restoreHostHistoryProbe = () => { studio.kodocs = original; };
        });
        try {
          await typeAtStart(page, frame, "수동 접두 ");
          await ai("원문", "메뉴로 되돌릴 AI 편집");
          const invoke = async (command, expected) => {
            await frame.getByRole("button", { name: command === "edit:undo" ? "실행 취소 (Ctrl+Z)" : "다시 실행 (Ctrl+Y)", exact: true }).click();
            await frame.waitForFunction(async (value) => (await window.__kodocsEditor.text()).startsWith(value), expected);
            assert.ok((await text()).startsWith(expected));
          };
          await invoke("edit:undo", "수동 접두 원문");
          await invoke("edit:undo", "원문");
          await invoke("edit:redo", "수동 접두 원문");
          await invoke("edit:redo", "수동 접두 메뉴로 되돌릴 AI 편집");
        } finally {
          await page.keyboard.press("Escape");
          await frame.evaluate(() => window.__kodocsEditor.toBytes());
          await frame.evaluate(() => window.__restoreHostHistoryProbe());
        }
      });

      await check("typing during save remains unsaved and prevents close", async () => {
        await reset();
        await ai("원문", "저장할 내용");
        await frame.evaluate(() => {
          const original = window.kodocs.save;
          window.__finishSave = null;
          window.__saveWaiting = false;
          window.kodocs.save = async (options) => {
            window.__saveWaiting = true;
            await new Promise((resolve) => { window.__finishSave = resolve; });
            return original(options);
          };
          window.__restoreSave = () => { window.kodocs.save = original; };
          window.__closeAnswer = null;
          const close = window.kodocs.answerClose;
          window.kodocs.answerClose = (confirmed) => { window.__closeAnswer = confirmed; };
          window.__restoreClose = () => { window.kodocs.answerClose = close; };
          window.parent.kodocsHost.action(window, "closeTab");
        });
        const closeDialog = page.getByRole("alertdialog");
        await closeDialog.waitFor();
        await closeDialog.getByRole("button", { name: "저장", exact: true }).click();
        await frame.waitForFunction(() => window.__saveWaiting);
        await typeAtStart(page, frame, "추가 입력 ");
        const download = page.waitForEvent("download");
        await frame.evaluate(() => window.__finishSave());
        const savedFile = path.join(temp, `${name}-saved.hwpx`);
        await (await download).saveAs(savedFile);
        await frame.waitForFunction(() => window.__closeAnswer !== null);
        assert.equal(await frame.evaluate(() => window.__closeAnswer), false);
        assert.equal(await frame.evaluate(() => window.__kodocsEditor.dirty), true);
        assert.match(await text(), /추가 입력/);
        assert.doesNotMatch(HwpxDocument.load(fs.readFileSync(savedFile)).text(), /추가 입력/);
        await frame.evaluate(() => { window.__restoreSave(); window.__restoreClose(); });
      });

      await check("manual and AI history undo and redo in order", async () => {
        await reset();
        const stages = [await text()];
        await typeAtStart(page, frame, "직접 하나 "); stages.push(await text());
        await ai("원문", "AI 하나"); stages.push(await text());
        await typeAtStart(page, frame, "직접 둘 "); stages.push(await text());
        await ai("AI 하나", "AI 둘"); stages.push(await text());
        for (let i = stages.length - 2; i >= 0; i -= 1) {
          assert.equal(await frame.evaluate(() => window.__kodocsEditor.undo()), 1);
          assert.equal(await text(), stages[i], `undo stage ${i}`);
        }
        for (let i = 1; i < stages.length; i += 1) {
          assert.equal(await frame.evaluate(() => window.__kodocsEditor.redo()), 1);
          assert.equal(await text(), stages[i], `redo stage ${i}`);
        }
      });

      await check("native formatting history survives AI and new typing discards redo", async () => {
        await reset();
        const properties = () => frame.evaluate(async () => {
          const bytes = await window.__kodocsEditor.toBytes();
          return Array.from(bytes);
        }).then((bytes) => {
          const doc = HwpxDocument.load(new Uint8Array(bytes));
          const paragraph = elements(doc.sections[0].xml.root, "hp:p").find((item) => paragraphText(item).trim());
          return !!doc.header.charPr(firstTextCharPr(paragraph)).bold;
        });
        const initialBold = await properties();
        await frame.evaluate(async () => {
          const editor = window.__kodocsEditor;
          await editor.command("edit:selectAll");
          await editor.command("format:bold");
        });
        assert.notEqual(await properties(), initialBold, "선택한 본문에 굵게 반영");
        await ai("미정", "회의실");
        await frame.evaluate(() => window.__kodocsEditor.focus());
        await page.keyboard.press(`${mod}+z`);
        assert.match(await text(), /미정/);
        assert.notEqual(await properties(), initialBold, "AI 실행 취소 뒤 서식 유지");
        await page.keyboard.press(`${mod}+z`);
        assert.equal(await properties(), initialBold, "코어 snapshot을 쓰는 서식 명령도 복구");
        await page.keyboard.press(`${mod}+Shift+z`);
        assert.notEqual(await properties(), initialBold, "서식 다시 실행");
        await typeAtStart(page, frame, "새 분기 ");
        assert.equal(await frame.evaluate(() => window.__kodocsEditor.redo()), 0);
        assert.match(await text(), /미정/);
      });

      await check("new AI branches discard old native redo and preserve later manual undo", async () => {
        await reset();
        const initial = await text(), prefix = "정상 수동😀 ", discarded = "버릴 é ";
        const next = initial.replace("원문", "새 AI 👩‍💻");
        await typeAtStart(page, frame, prefix);
        await typeAtStart(page, frame, discarded);
        assert.equal(await frame.evaluate(() => window.__kodocsEditor.undo()), 1);
        assert.equal(await text(), prefix + initial);
        await ai("원문", "새 AI 👩‍💻");
        for (let i = 0; i < 2; i += 1) {
          assert.equal(await frame.evaluate(() => window.__kodocsEditor.undo()), 1);
          assert.equal(await text(), prefix + initial);
          assert.equal(await frame.evaluate(() => window.__kodocsEditor.undo()), 1);
          assert.equal(await text(), initial);
          assert.equal(await frame.evaluate(() => window.__kodocsEditor.redo()), 1);
          assert.equal(await text(), prefix + initial, "복원 뒤 새로 Undo한 수동 편집부터 다시 실행한다");
          assert.equal(await frame.evaluate(() => window.__kodocsEditor.redo()), 1);
          assert.equal(await text(), prefix + next, "AI 이전에 폐기한 수동 편집은 되살리지 않는다");
          assert.equal(await frame.evaluate(() => window.__kodocsEditor.redo()), 0);
        }
        assert.equal(await frame.evaluate(() => window.__kodocsEditor.undo()), 1);
        await typeAtStart(page, frame, "새 갈래 ");
        assert.equal(await frame.evaluate(() => window.__kodocsEditor.redo()), 0);
        assert.equal(await frame.evaluate(() => window.__kodocsEditor.undo(2)), 2);
        assert.equal(await text(), initial);
        for (const expected of [prefix + initial, "새 갈래 " + prefix + initial]) {
          assert.equal(await frame.evaluate(() => window.__kodocsEditor.redo()), 1);
          assert.equal(await text(), expected);
        }
        assert.equal(await frame.evaluate(() => window.__kodocsEditor.redo()), 0);
      });

      await check("history limit releases retained engines and branching releases redo", async () => {
        await reset();
        await text();
        await frame.evaluate(() => {
          const studio = window.__kodocsEditor.studio, original = studio.kodocs.bind(studio);
          const sessions = new Set();
          studio.kodocs = async (operation, args) => {
            const result = await original(operation, args);
            if (operation === "captureSession") sessions.add(result.id);
            if (operation === "discardSession") sessions.delete(args.id);
            return result;
          };
          window.__retainedSessions = sessions;
          window.__restoreSessionProbe = () => { studio.kodocs = original; };
        });
        try {
          let token = "원문";
          for (let i = 1; i <= 25; i += 1) { await ai(token, `연속 수정 ${i}`); token = `연속 수정 ${i}`; }
          assert.equal(await frame.evaluate(() => window.__retainedSessions.size), 20);
          assert.equal(await frame.evaluate(() => window.__kodocsEditor.undo(50)), 20);
          let redone = 0;
          for (let i = 0; i < 25; i += 1) redone += await frame.evaluate(() => window.__kodocsEditor.redo());
          assert.equal(redone, 20);
          assert.match(await text(), /연속 수정 25/);
          assert.equal(await frame.evaluate(() => window.__kodocsEditor.undo(50)), 20);
          await typeAtStart(page, frame, "새 분기 ");
          await text();
          await frame.evaluate(() => window.__kodocsEditor.studio.kodocs("state"));
          assert.equal(await frame.evaluate(() => window.__retainedSessions.size), 0, "더 이상 다시 실행할 수 없는 코어를 해제한다");
          assert.equal(await frame.evaluate(() => window.__kodocsEditor.redo()), 0);
        } finally { await frame.evaluate(() => window.__restoreSessionProbe()); }
      });
      await check("highlighted memo range survives native export, AI edit and undo", async () => {
        const source = documentWithHighlightedField({ prefix: "😀" }).toBytes();
        await frame.evaluate(async (data) => {
          const editor = window.__kodocsEditor;
          await editor.toBytes();
          await editor.studio.loadFile(new Uint8Array(data), "필드 점검.hwpx", { skipUnsavedGuard: true, suppressDialogs: true });
          await editor.text();
        }, Array.from(source));
        const assertRange = async (expectedText) => {
          const doc = HwpxDocument.load(new Uint8Array(await frame.evaluate(async () => Array.from(await window.__kodocsEditor.toBytes()))));
          assert.match(doc.text(), expectedText);
          const fields = listFields(doc);
          assert.equal(fields.length, 1);
          assert.equal(fields[0].type, "MEMO");
          assert.equal(fields[0].text, "범위안쪽 ");
        };
        await assertRange(/첫 문단/);
        await ai("첫 문단", "AI 수정한 문단");
        await assertRange(/AI 수정한 문단/);
        assert.equal(await frame.evaluate(() => window.__kodocsEditor.undo()), 1);
        await assertRange(/첫 문단/);
        await reset();
      });
      await check("real engine content loss requires confirmation after AI editing", async () => {
        const previousFrame = frame, downloads = [], track = (download) => downloads.push(download);
        page.on("download", track);
        try {
          const chooser = page.waitForEvent("filechooser");
          await frame.evaluate(() => void window.kodocs.openDialog());
          await (await chooser).setFiles(lossFile);
          await page.waitForFunction(() => document.title.includes("손실 점검"));
          frame = await (await page.locator("iframe.is-active").elementHandle()).contentFrame();
          await waitDocument(frame);
          await assertRhwp(frame);
          await ai("그림 보존 검사", "손실 확인 뒤 저장할 내용");
          assert.equal(await frame.evaluate(() => window.__kodocsEditor.backupLosses), 1);
          const save = async () => { await frame.evaluate(() => window.__kodocsEditor.focus()); await page.keyboard.press(`${mod}+s`); };
          const dialog = frame.locator(".rhwp-loss-dialog");
          await save();
          await dialog.waitFor();
          assert.match(await dialog.textContent(), /1군데/);
          await dialog.getByRole("button", { name: "취소", exact: true }).click();
          await dialog.waitFor({ state: "detached" });
          await frame.evaluate(() => window.__kodocsEditor.toBytes());
          assert.equal(downloads.length, 0);
          assert.equal(await frame.evaluate(() => window.__kodocsEditor.dirty), true);
          const download = page.waitForEvent("download");
          await save();
          await dialog.waitFor();
          await dialog.getByRole("button", { name: "확인하고 저장", exact: true }).click();
          const saved = path.join(temp, `${name}-confirmed-loss.hwpx`);
          await (await download).saveAs(saved);
          await frame.waitForFunction(() => !window.__kodocsEditor.dirty);
          assert.equal(await frame.evaluate(() => window.__kodocsEditor.backupLosses), 0);
          const doc = HwpxDocument.load(fs.readFileSync(saved));
          assert.match(doc.text(), /손실 확인 뒤 저장할 내용/);
          assert.ok([...doc.binData.values()].some((item) => doc.files.get(item.path).length === 0));
          assert.deepEqual(fs.readFileSync(lossFile), lossSource, "취소·다운로드 모두 원본을 바꾸지 않는다");
          await page.evaluate(() => window.kodocsHost.action(document.querySelector("iframe.is-active").contentWindow, "closeTab"));
          await page.waitForFunction(() => document.title.includes("편집 점검"));
        } finally { page.off("download", track); frame = previousFrame; }
      });
      assert.deepEqual(errors, [], "브라우저에서 처리되지 않은 오류");
    } finally { await browser.close(); }
  }
} finally {
  report.finishedAt = new Date().toISOString();
  report.appAssetsUnchanged = JSON.stringify(report.appAssets) === JSON.stringify(appAssets());
  report.runtimeAssetsUnchanged = JSON.stringify(report.runtimeHashes) === JSON.stringify(runtimeHashes());
  report.harnessUnchanged = report.harnessSha256 === sha(fs.readFileSync(harnessFile));
  if (!report.appAssetsUnchanged || !report.runtimeAssetsUnchanged || !report.harnessUnchanged) process.exitCode = 1;
  writeReport();
  await server.close();
  fs.rmSync(temp, { recursive: true, force: true });
}
