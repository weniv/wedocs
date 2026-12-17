// 빌드한 웹 화면에서 실제 출력 DOM을 만든 뒤 Chromium PDF의 쪽 수를 비교한다.
// npm run web:build && npm run print:smoke
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { preview } from "vite";
import { FORMATS } from "../desktop/formats.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-print-"));
let server, browser;
const pdfPageCount = (bytes) => (bytes.toString("latin1").match(/\/Type\s*\/Page\b/g) || []).length;
try {
  server = await preview({ configFile: path.join(root, "web/vite.config.js"), preview: { host: "127.0.0.1", port: 0, strictPort: true } });
  const url = server.resolvedUrls.local[0];
  browser = await chromium.launch({ headless: true });
  for (const format of ["hwpx", "docx"]) {
    const doc = FORMATS[format].createBlank({ title: "인쇄 시험" });
    const body = Array.from({ length: 120 }, (_, i) => `문단 ${i + 1} · 쪽 경계를 넘어도 본문과 여백을 유지합니다.`).join("\n\n");
    FORMATS[format].fillBlank(doc, `# 인쇄 시험\n\n${body}\n\n| 항목 | 내용 |\n| --- | --- |\n${Array.from({ length: 70 }, (_, i) => `| ${i + 1} | 여러 쪽에 걸친 표 |`).join("\n")}`);
    const file = path.join(temp, `print.${format}`);
    fs.writeFileSync(file, doc.toBytes());
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() => { window.showOpenFilePicker = undefined; window.showSaveFilePicker = undefined; });
    await page.goto(url);
    await page.waitForFunction(() => !!document.querySelector("iframe.is-active")?.contentWindow?.kodocs);
    let frame = await (await page.locator("iframe.is-active").elementHandle()).contentFrame();
    const chooser = page.waitForEvent("filechooser");
    await frame.evaluate(() => { void window.kodocs.openDialog(); });
    await (await chooser).setFiles(file);
    await page.waitForFunction((name) => document.title.includes(name) && !!document.querySelector("iframe.is-active")?.contentWindow?.__kodocsEditor, path.basename(file));
    frame = await (await page.locator("iframe.is-active").elementHandle()).contentFrame();
    await frame.evaluate(() => {
      window.print = () => {
        const copy = document.documentElement.cloneNode(true);
        copy.querySelectorAll("script").forEach((node) => node.remove());
        const base = document.createElement("base");
        base.href = document.baseURI;
        copy.querySelector("head").prepend(base);
        window.__printTestHtml = `<!doctype html>${copy.outerHTML}`;
        setTimeout(() => window.dispatchEvent(new Event("afterprint")), 0);
      };
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "p", code: "KeyP", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await frame.waitForSelector(".print-preview[open]");
    const count = Number(await frame.locator('[aria-label="미리볼 쪽"]').getAttribute("max"));
    assert.ok(count > 1);
    assert.equal(count, format === "hwpx" ? await frame.evaluate(() => window.__kodocsEditor.studio.pageCount()) : await frame.locator(".sheets > .sheet").count());
    const jobs = [];
    for (const [range, expected] of [["", count], ["2", 1]]) {
      await frame.locator(".print-preview-range input").fill(range);
      await frame.evaluate(() => { window.__printTestHtml = null; });
      await frame.locator(".print-preview").getByRole("button", { name: "인쇄…", exact: true }).click();
      await frame.waitForFunction(() => !!window.__printTestHtml && !document.body.classList.contains("wenote-printing"));
      jobs.push({ range, expected, html: await frame.evaluate(() => window.__printTestHtml) });
    }
    await frame.locator(".print-preview").getByRole("button", { name: "닫기", exact: true }).click();
    assert.equal(await frame.locator(".print-output").count(), 0);
    assert.deepEqual(errors, []);
    await page.close();
    const output = await browser.newPage();
    // 실행할 스크립트 없이 같은 출처에서 스타일·글꼴만 읽는다.
    await output.goto(`${url}LICENSE.txt`);
    for (const { range, expected, html } of jobs) {
      await output.setContent(html);
      await output.evaluate(() => document.fonts.ready);
      const pdf = await output.pdf({ preferCSSPageSize: true, printBackground: true, displayHeaderFooter: false, margin: { top: 0, bottom: 0, left: 0, right: 0 } });
      assert.equal(pdfPageCount(pdf), expected, `${format}: 미리보기와 PDF 쪽 수 (범위: ${range || "전체"})`);
    }
    console.log(`PASS ${format}: 미리보기 ${count}쪽 = PDF ${count}쪽, 선택한 2쪽만 저장 = PDF 1쪽`);
    await output.close();
  }
} finally {
  await browser?.close();
  if (server) await new Promise((resolve) => server.httpServer.close(resolve));
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
}
