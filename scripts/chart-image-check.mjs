// 그래프 넣기(사람 길)와 그림 붙여넣기·끌어다 놓기를 실제 브라우저로 점검한다.
// 그래프 창 → PNG 그림 → HWPX(rhwp 패치 041)·DOCX 문서에 그림이 남는지, 저장한 바이트에 그림이 있는지, 실행 취소 한 번에 되돌아가는지 본다.
// npm run web:build 뒤에 node scripts/chart-image-check.mjs [--browser=chromium] [--shots=폴더]
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit } from "playwright";
import { preview } from "vite";
import { unzipSync, strFromU8 } from "fflate";
import { createBlankDocument as blankHwpx } from "../desktop/hwpx/blank.js";
import { fillBlankDocument } from "../desktop/hwpx/ops.js";
import { createBlankDocument as blankDocx } from "../desktop/docx/blank.js";
import { waitDocument } from "./rhwp-test-utils.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const selected = option("browser") || "chromium";
const shots = option("shots") ? path.resolve(option("shots")) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wedocs-chart-"));
const hwpx = blankHwpx();
fillBlankDocument(hwpx, "그래프 점검\n\n아래에 그래프를 넣어요.");
const files = { hwpx: path.join(temp, "그래프 점검.hwpx"), docx: path.join(temp, "그래프 점검.docx") };
fs.writeFileSync(files.hwpx, hwpx.toBytes());
fs.writeFileSync(files.docx, blankDocx().toBytes());

const server = await preview({ configFile: path.join(root, "web/vite.config.js"), build: { outDir: path.join(root, "dist-web") }, preview: { host: "127.0.0.1", port: 0, open: false } });
const url = `http://127.0.0.1:${server.httpServer.address().port}`;
const mod = process.platform === "darwin" ? "Meta" : "Control";

const saved = (frame) => frame.evaluate(async () => Array.from(await window.__kodocsEditor.toBytes()));
/** 저장할 바이트에 든 그림 수와 그림 파일 */
const pictures = async (frame, kind) => {
  const zip = unzipSync(new Uint8Array(await saved(frame)));
  if (kind === "hwpx") return { count: (strFromU8(zip["Contents/section0.xml"]).match(/<hp:pic\b/g) || []).length, media: Object.keys(zip).filter((name) => /^BinData\/.+\.png$/i.test(name)) };
  return { count: (strFromU8(zip["word/document.xml"]).match(/<w:drawing\b/g) || []).length, media: Object.keys(zip).filter((name) => /^word\/media\/.+\.png$/i.test(name)) };
};

let failed = false;
try {
  for (const name of selected.split(",")) {
    const browser = await { chromium, firefox, webkit }[name].launch();
    for (const kind of ["hwpx", "docx"]) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript(() => { window.showOpenFilePicker = undefined; window.showSaveFilePicker = undefined; });
      await page.route("https://dev.wenivops.co.kr/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
      try {
        await page.goto(url);
        await page.waitForFunction(() => !!document.querySelector("iframe.is-active")?.contentWindow?.kodocs);
        let frame = await (await page.locator("iframe.is-active").elementHandle()).contentFrame();
        const chooser = page.waitForEvent("filechooser");
        await frame.evaluate(() => void window.kodocs.openDialog());
        await (await chooser).setFiles(files[kind]);
        await page.waitForFunction(() => document.title.includes("그래프 점검") && !!document.querySelector("iframe.is-active")?.contentWindow?.__kodocsEditor, null, { timeout: 120000 });
        frame = await (await page.locator("iframe.is-active").elementHandle()).contentFrame();
        await waitDocument(frame);
        assert.equal((await pictures(frame, kind)).count, 0, `${kind}: 처음엔 그림이 없다`);
        // 커서를 문서 끝에
        await frame.evaluate(() => window.__kodocsEditor.focus());
        await page.keyboard.press(`${mod}+End`);

        // 그래프 창: 잘못 적으면 넣기가 막히고, 바르게 적으면 미리보기가 보인다
        await frame.getByRole("button", { name: "그래프 넣기" }).first().click();
        const dialog = frame.getByRole("dialog", { name: "그래프 넣기" });
        await dialog.waitFor({ state: "visible" });
        await dialog.getByLabel("종류").selectOption("pie");
        await dialog.getByLabel("제목").fill("월별 매출 비중");
        await dialog.getByLabel("자료", { exact: true }).fill("월, 매출\n1월, 120\n2월, 150\n3월, 90\n4월, 하나");
        assert.ok(await dialog.getByRole("button", { name: "넣기" }).isDisabled(), "숫자가 아닌 값이 있으면 넣을 수 없다");
        await dialog.getByLabel("자료", { exact: true }).fill("월, 매출\n1월, 120\n2월, 150\n3월, 90\n4월, 180");
        assert.ok(await dialog.getByRole("img", { name: "미리보기" }).locator("svg").count(), "미리보기 SVG");
        if (shots) await page.screenshot({ path: path.join(shots, `${kind}-1-dialog.png`) });
        await dialog.getByRole("button", { name: "넣기" }).click();
        await dialog.waitFor({ state: "detached" });
        await page.waitForTimeout(1000);
        let result = await pictures(frame, kind);
        assert.equal(result.count, 1, `${kind}: 그래프 그림이 한 개 들어갔다`);
        assert.equal(result.media.length, 1, `${kind}: PNG 파일이 한 개`);
        const png = unzipSync(new Uint8Array(await saved(frame)))[result.media[0]];
        assert.deepEqual(Array.from(png.slice(0, 4)), [0x89, 0x50, 0x4e, 0x47]);
        if (shots) { fs.writeFileSync(path.join(shots, `${kind}-chart.png`), png); fs.writeFileSync(path.join(shots, `saved.${kind}`), Buffer.from(await saved(frame))); await page.screenshot({ path: path.join(shots, `${kind}-2-inserted.png`) }); }

        // 실행 취소 한 번에 그림 하나가 사라진다
        await frame.evaluate(() => window.__kodocsEditor.undo());
        await page.waitForTimeout(600);
        assert.equal((await pictures(frame, kind)).count, 0, `${kind}: 실행 취소 한 번으로 그래프가 사라진다`);
        await frame.evaluate(() => window.__kodocsEditor.redo());
        await page.waitForTimeout(600);
        assert.equal((await pictures(frame, kind)).count, 1, `${kind}: 다시 실행`);

        // 붙여넣기·끌어다 놓기 (그림 파일): 고른 그림은 바꿔 넣게 되니, 글 문단 끝에 커서를 두고 한다
        if (kind === "docx") {
          await frame.evaluate(() => window.__kodocsEditor.runAi("insert_content", { markdown: "그림을 붙일 문단" }));
          await page.waitForTimeout(600);
          await frame.locator(".kodocs-editor p", { hasText: "그림을 붙일 문단" }).click();
          await page.keyboard.press("End");
        }
        const pngBase64 = Buffer.from(png).toString("base64");
        const outcome = await frame.evaluate(async (data) => {
          const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
          const make = () => { const transfer = new DataTransfer(); transfer.items.add(new File([bytes], "붙임.png", { type: "image/png" })); return transfer; };
          const editor = window.__kodocsEditor;
          const rhwp = editor.engine === "rhwp";
          const doc = rhwp ? editor.studio.element.contentDocument : document;
          // rhwp는 숨은 입력 칸이 붙여넣기를 받고, 끌어다 놓기는 가운데 문서 칸이 받는다
          const pasteTarget = rhwp ? doc.querySelector('textarea[aria-label="문서 편집 입력"]') : document.querySelector(".kodocs-editor");
          const pasteHandled = !pasteTarget.dispatchEvent(new ClipboardEvent("paste", { clipboardData: make(), bubbles: true, cancelable: true }));
          await new Promise((resolve) => setTimeout(resolve, 800));
          const spot = (rhwp ? doc.getElementById("scroll-container") : [...document.querySelectorAll(".kodocs-editor p")].find((p) => /붙일/.test(p.textContent))).getBoundingClientRect();
          const at = rhwp ? { x: spot.left + 80, y: spot.top + 40 } : { x: spot.left + Math.min(40, spot.width / 2), y: spot.top + spot.height / 2 };
          const dropTarget = rhwp ? doc.getElementById("scroll-container") : [...document.querySelectorAll(".kodocs-editor p")].find((p) => /붙일/.test(p.textContent));
          const dropHandled = !dropTarget.dispatchEvent(new DragEvent("drop", { dataTransfer: make(), bubbles: true, cancelable: true, clientX: at.x, clientY: at.y }));
          return { pasteHandled, dropHandled };
        }, pngBase64);
        // rhwp는 끌어다 놓은 그림을 넣기 전에 한 번 물어본다 (상류의 보안 확인). 열기를 누른다
        if (kind === "hwpx") {
          const studio = await (await frame.locator("iframe").first().elementHandle()).contentFrame();
          await studio.locator(".dialog-btn-primary").click({ timeout: 5000 });
        }
        await page.waitForTimeout(1200);
        result = await pictures(frame, kind);
        console.log(`${name}/${kind}: 붙여넣기·끌어다 놓기 뒤 그림 ${result.count}개`, JSON.stringify(outcome));
        assert.equal(result.count, 3, `${kind}: 붙여넣기 한 장 + 끌어다 놓기 한 장이 더 들어간다`);
        if (shots) await page.screenshot({ path: path.join(shots, `${kind}-3-after-paste-drop.png`) });
        assert.deepEqual(errors, [], `${kind}: 화면 오류 없음`);
        console.log(`ok ${name}/${kind}`);
      } catch (error) {
        failed = true;
        console.error(`FAIL ${name}/${kind}:`, error.message);
        if (shots) await page.screenshot({ path: path.join(shots, `${kind}-fail.png`) }).catch(() => {});
      }
      await page.close();
    }
    await browser.close();
  }
} finally {
  await server.close();
  fs.rmSync(temp, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
