// 디자인 조각 창(사람 길)과 문서 점검 창을 실제 브라우저로 본다: 메뉴 → 창 → 넣기 → 저장 바이트 → 실행 취소 한 번 → 다시 실행, 두 형식.
// npm run web:build 뒤에 npm run design:check [-- --browser=chromium,webkit] [-- --shots=폴더]
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit } from "playwright";
import { preview } from "vite";
import { FORMATS } from "../desktop/formats.js";
import { DESIGN_KINDS } from "../desktop/common/design.js";
import { waitDocument } from "./rhwp-test-utils.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const shots = option("shots") ? path.resolve(option("shots")) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wedocs-design-"));
const server = await preview({ configFile: path.join(root, "web/vite.config.js"), build: { outDir: path.join(root, "dist-web") }, preview: { host: "127.0.0.1", port: 0, open: false } });
const url = `http://127.0.0.1:${server.httpServer.address().port}`;
let failed = false;
try {
  for (const name of (option("browser") || "chromium").split(",")) {
    const browser = await { chromium, firefox, webkit }[name].launch();
    for (const kind of ["hwpx", "docx"]) {
      const file = path.join(temp, `디자인 점검.${kind}`), blank = await FORMATS[kind].createBlank();
      FORMATS[kind].runCommand(blank, "insert_content", { after: 0, plain: true, markdown: "첫 문단이에요.\n회의는 2026. 12. 21.(화)에 해요." });
      fs.writeFileSync(file, await blank.toBytes());
      const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } }), errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript(() => { window.showOpenFilePicker = undefined; window.showSaveFilePicker = undefined; });
      await page.route("https://dev.wenivops.co.kr/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
      try {
        await page.goto(url);
        await page.waitForFunction(() => !!document.querySelector("iframe.is-active")?.contentWindow?.kodocs);
        let frame = await (await page.locator("iframe.is-active").elementHandle()).contentFrame();
        const chooser = page.waitForEvent("filechooser");
        await frame.evaluate(() => void window.kodocs.openDialog());
        await (await chooser).setFiles(file);
        await page.waitForFunction(() => document.title.includes("디자인 점검") && !!document.querySelector("iframe.is-active")?.contentWindow?.__kodocsEditor, null, { timeout: 120000 });
        frame = await (await page.locator("iframe.is-active").elementHandle()).contentFrame();
        await waitDocument(frame);
        const read = async () => {
          const doc = await FORMATS[kind].load(new Uint8Array(await frame.evaluate(async () => Array.from(await window.__kodocsEditor.toBytes()))));
          return FORMATS[kind].runCommand(doc, "read_document", {}).text;
        };
        const tables = async () => ((await read()).match(/^\[\d+\] 표/gm) || []).length;
        const menu = async (top, item) => {
          // 문서가 막 바뀐 때는 메뉴가 다시 그려질 수 있어 몇 번 다시 연다
          for (let attempt = 1; ; attempt += 1) {
            try {
              await page.getByRole("button", { name: top, exact: true }).or(page.getByRole("menuitem", { name: top, exact: true })).first().click({ timeout: 4000 });
              await page.getByRole("menuitem", { name: item }).or(page.getByRole("button", { name: item })).first().click({ timeout: 4000 });
              return;
            } catch (error) {
              if (attempt === 4) throw error;
              await page.keyboard.press("Escape");
            }
          }
        };
        const pages = () => frame.evaluate(() => window.__kodocsEditor.studio?.pageCount() ?? document.querySelectorAll(".sheets > .sheet").length);
        let expected = 0;
        for (const label of Object.values(DESIGN_KINDS)) {
          await menu("입력", "디자인 조각…");
          const dialog = frame.getByRole("dialog", { name: "디자인 조각 넣기" });
          await dialog.waitFor({ state: "visible" });
          await dialog.getByLabel("조각", { exact: true }).selectOption({ label });
          if (label === "일정표") {
            const rows = dialog.getByLabel("할 일", { exact: true }), sample = await rows.inputValue();
            await rows.fill("교육 | 13월");
            assert.ok(await dialog.getByRole("button", { name: "넣기" }).isDisabled(), "기간에 없는 이름이면 넣을 수 없다");
            await rows.fill(sample);
          }
          if (label === "요약 상자") {
            await frame.waitForFunction(() => [...document.querySelectorAll(".dd-dialog option")].some((item) => item.textContent.includes("첫 문단이에요")));
            const value = await dialog.locator("option", { hasText: "첫 문단이에요" }).getAttribute("value");
            await dialog.getByLabel("넣을 자리").selectOption(value);
          }
          if (shots) await page.screenshot({ path: path.join(shots, `${name}-${kind}-${label}.png`) });
          await dialog.getByRole("button", { name: "넣기" }).click();
          await dialog.waitFor({ state: "detached" });
          expected += 1;
          await assert.doesNotReject(async () => { const end = Date.now() + 15000; while (await tables() !== expected) { if (Date.now() > end) throw new Error(`${label}: 표 ${await tables()}개, 기대 ${expected}개`); await page.waitForTimeout(200); } });
          if (label === "요약 상자") {
            const text = await read();
            assert.ok(text.indexOf("첫 문단이에요") < text.indexOf("무엇을 한다") && text.indexOf("무엇을 한다") < text.indexOf("회의는"), "고른 문단 바로 뒤에 들어간다");
          }
          const after = await read();
          await frame.evaluate(() => window.__kodocsEditor.undo());
          await page.waitForTimeout(700);
          assert.equal(await tables(), expected - 1, `${label}: 실행 취소 한 번에 조각 하나가 사라진다`);
          await frame.evaluate(() => window.__kodocsEditor.redo());
          await page.waitForTimeout(700);
          assert.equal(await read(), after, `${label}: 다시 실행`);
        }
        // 표지 하나로만 쪽이 늘고(한글은 글꼴에 따라 한 쪽까지 더), 새 쪽 첫 문단에서 Enter를 쳐도 쪽이 또 나뉘지 않는다
        const count = await pages();
        assert.ok(count >= 2 && count <= 4, `쪽 수 ${count}`);
        await frame.evaluate(async () => {
          const editor = window.__kodocsEditor, places = [...(await editor.runAi("read_document")).text.matchAll(/^\[(\d+)\]/gm)];
          await editor.runAi("format_paragraphs", { from: Number(places.at(-1)[1]), page_break: true });
          editor.focus();
        });
        assert.equal(await (async () => { await page.waitForTimeout(1500); return pages(); })(), count + 1, "쪽을 나누면 한 쪽 는다");
        await page.keyboard.press(`${process.platform === "darwin" ? "Meta" : "Control"}+End`);
        for (let i = 0; i < 3; i += 1) await page.keyboard.press("Enter");
        await page.waitForTimeout(1500);
        assert.ok(await pages() <= count + 1, `Enter 세 번 뒤 쪽 수 ${await pages()}, 앞 ${count}`);
        await menu("도구", "문서 점검…");
        const check = frame.getByRole("dialog", { name: "문서 점검" });
        await check.getByText(/월요일|\(월\)/).first().waitFor({ state: "visible" });
        if (shots) await page.screenshot({ path: path.join(shots, `${name}-${kind}-점검.png`) });
        await page.keyboard.press("Escape");
        await check.waitFor({ state: "detached" });
        assert.deepEqual(errors, []);
        console.log(`통과: ${name} ${kind}`);
      } catch (error) {
        failed = true;
        await page.screenshot({ path: path.join(temp, `${name}-${kind}-fail.png`) }).catch(() => {});
        console.error(`실패: ${name} ${kind}`, error.message, temp);
      }
      await page.close();
    }
    await browser.close();
  }
} finally {
  await new Promise((done) => server.httpServer.close(done));
}
process.exit(failed ? 1 : 0);
