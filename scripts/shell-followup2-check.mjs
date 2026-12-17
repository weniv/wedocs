// 새 앱 메뉴, 저장 결과, 창 크기·확대 배율을 합성 문서로 확인한다. 외부 요청은 차단한다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { preview } from "vite";
import { chromium, firefox, webkit } from "playwright";
import { sampleDocument } from "../tests/helpers.mjs";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { child, findAll, serializeXml } from "../desktop/common/xml.js";
import { waitDocument } from "./rhwp-test-utils.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-followup2-"));
const shots = path.join(root, "scratch/shell-shots");
fs.mkdirSync(shots, { recursive: true });
const fixture = sampleDocument("# 함께 쓰는 문서\n\n메뉴에서 문서의 모양을 다듬어 보세요.\n\n| 첫째칸 | 둘째칸 |\n| --- | --- |\n| 셋째칸 | 넷째칸 |\n| 다섯째칸 | 여섯째칸 |\n\n마지막 문단입니다.");
const cells = findAll(fixture.sections[0].xml.root, "hp:tc");
for (const [i, cell] of cells.entries()) {
  child(cell, "hp:cellSz").attrs.width = String(i % 2 ? 26000 : 16000);
  child(cell, "hp:cellSz").attrs.height = String([3600, 4800, 6000][Math.floor(i / 2)]);
}
const source = fixture.toBytes(), file = path.join(temp, "메뉴 점검.hwpx");
fs.writeFileSync(file, source);
const server = await preview({ configFile: path.join(root, "web/vite.config.js"), preview: { host: "127.0.0.1", port: 0, open: false } });
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const report = { checker: "shell-followup2", cases: [], geometry: [] };
const activeFrame = async (page) => (await page.locator("iframe.is-active").elementHandle()).contentFrame();
const read = async (frame) => HwpxDocument.load(new Uint8Array(await frame.evaluate(async () => Array.from(await window.__kodocsEditor.toBytes()))));
const dimensions = async (frame) => findAll((await read(frame)).sections[0].xml.root, "hp:tc").map((cell) => ({ ...child(cell, "hp:cellSz").attrs }));
const preparePage = async (browser, scale = 1) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: scale });
  await page.addInitScript(() => { window.showOpenFilePicker = undefined; window.showSaveFilePicker = undefined; });
  await page.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.fulfill({ status: 200, body: "{}" }));
  await page.goto(origin);
  await page.waitForFunction(() => !!document.querySelector("iframe.is-active")?.contentWindow?.kodocs);
  return page;
};
const open = async (page, filename) => {
  const previous = await activeFrame(page), chooser = page.waitForEvent("filechooser");
  await previous.evaluate(() => void window.kodocs.openDialog());
  await (await chooser).setFiles(filename);
  await page.waitForFunction((name) => document.title.includes(name) && !!document.querySelector("iframe.is-active")?.contentWindow?.__kodocsEditor, path.basename(filename, path.extname(filename)), { timeout: 120000 });
  const frame = await activeFrame(page); await waitDocument(frame);
  const inner = await (await frame.locator(".rhwp-mount iframe").elementHandle()).contentFrame();
  await inner.locator(".document-page-canvas").first().waitFor();
  return { frame, inner };
};
const row = (page, label) => page.locator(".menu-panel .menu-item").filter({ has: page.locator(".menu-label").getByText(label, { exact: true }) });
const topMenu = async (page, frame, top) => {
  await page.locator(".menubar-brand").click();
  await frame.evaluate(() => window.__kodocsEditor?.focus());
  await page.locator(".menubar-menus").getByRole("button", { name: top, exact: true }).click();
};
const menu = async (page, frame, top, label, sub) => {
  await topMenu(page, frame, top);
  if (sub) await row(page, sub).click();
  await row(page, label).click();
};
const clickCell = async (page, frame, inner) => {
  const point = await frame.evaluate(async () => {
    const xml = new DOMParser().parseFromString(await window.__kodocsEditor.studio.getPageSvg(0), "image/svg+xml");
    const nodes = [...xml.querySelectorAll("text")], at = nodes.map((node) => node.textContent).join("").indexOf("첫째칸");
    let count = 0;
    for (const node of nodes) {
      if (at >= 0 && count + node.textContent.length > at) return { x: Number(node.getAttribute("x")) + 2, y: Number(node.getAttribute("y")) - Number(node.getAttribute("font-size")) / 2, width: parseFloat(xml.documentElement.getAttribute("width")) };
      count += node.textContent.length;
    }
    throw new Error("합성 표 위치 없음");
  });
  const box = await inner.locator(".document-page-canvas").first().boundingBox(), scale = box.width / point.width;
  await page.mouse.click(box.x + point.x * scale, box.y + point.y * scale);
  await frame.waitForFunction(() => window.__kodocsEditor.look.inTable);
};
const zoomTo = async (frame, inner, percent) => {
  await frame.evaluate(() => window.__kodocsEditor.studio.commands.execute("view:zoom-dialog", {}, { allowDialog: true }));
  await inner.locator('input[name="zoom-choice"][value="custom"]').check();
  await inner.locator('input[aria-describedby="zoom-dialog-custom-error"]').fill(String(percent));
  await inner.locator(".zoom-dialog .dialog-btn-primary").click();
  await frame.waitForFunction((value) => window.__kodocsEditor.look.zoom === value, percent);
};

try {
  for (const browserName of (option("browser") || "chromium,firefox,webkit").split(",")) {
    const browser = await { chromium, firefox, webkit }[browserName].launch();
    const page = await preparePage(browser), errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    let { frame, inner } = await open(page, file);
    const check = async (name, run) => {
      try { await run(); report.cases.push({ browser: browserName, name, passed: true }); console.log(`PASS ${browserName}: ${name}`); }
      catch (error) { report.cases.push({ browser: browserName, name, passed: false, error: error.stack }); await page.screenshot({ path: path.join(shots, `followup2-failure-${browserName}.png`) }); throw error; }
    };
    const shot = async (name) => { if (browserName === "chromium") await page.screenshot({ path: path.join(shots, `followup2-${name}.png`), animations: "disabled" }); };
    const reset = async () => {
      await frame.evaluate((bytes) => window.__kodocsEditor.studio.loadFile(new Uint8Array(bytes), "메뉴 점검.hwpx", { skipUnsavedGuard: true, suppressDialogs: true }), Array.from(source));
      await inner.locator(".document-page-canvas").first().waitFor();
    };
    try {
      await check("파일·쪽·입력·표·보기 메뉴와 편집 용지 공통 테마", async () => {
        for (const [top, labels, photo] of [["파일", ["편집 용지…"], "01-file-menu"], ["쪽", ["머리말", "꼬리말", "쪽 번호 넣기"], "02-page-menu"], ["입력", ["각주", "미주"], "02-insert-menu"], ["표", ["셀 테두리/배경…", "셀 높이를 같게", "셀 너비를 같게"], "03-table-menu"], ["보기", ["조판 부호", "문단 부호"], "04-view-menu"]]) {
          await topMenu(page, frame, top);
          for (const label of labels) assert.equal(await row(page, label).isEnabled(), true, label);
          await shot(photo); await page.keyboard.press("Escape");
        }
        await menu(page, frame, "파일", "편집 용지…");
        const dialog = inner.locator(".modal-overlay .dialog-wrap"); await dialog.waitFor();
        assert.match(await dialog.locator(".dialog-title").textContent(), /편집 용지/);
        assert.match(await dialog.evaluate((node) => getComputedStyle(node).fontFamily), /Pretendard/);
        assert.equal(await dialog.evaluate((node) => getComputedStyle(node).borderRadius), "10px");
        await shot("05-page-setup"); await dialog.locator(".dialog-close").click();
      });
      await check("머리말·꼬리말 진입·닫기 버튼·Esc·쪽 번호 저장과 다시 열기", async () => {
        await menu(page, frame, "쪽", "머리말");
        await frame.getByRole("button", { name: /머리말 닫기/ }).waitFor();
        await page.keyboard.insertText("함께 쓰는 문서");
        await shot("06-header-editing");
        await frame.getByRole("button", { name: /머리말 닫기/ }).click();
        await frame.waitForFunction(() => !window.__kodocsEditor.look.headerFooterMode);
        await menu(page, frame, "쪽", "꼬리말");
        await frame.waitForFunction(() => window.__kodocsEditor.look.headerFooterMode === "footer");
        await page.keyboard.press("Escape"); await frame.waitForFunction(() => !window.__kodocsEditor.look.headerFooterMode);
        await menu(page, frame, "쪽", "쪽 번호 넣기");
        await frame.waitForFunction(() => window.__kodocsEditor.look.headerFooterMode === "footer");
        await frame.getByRole("button", { name: /꼬리말 닫기/ }).click();
        const before = await read(frame);
        assert.ok(findAll(before.sections[0].xml.root, "hp:header").length);
        assert.ok(findAll(before.sections[0].xml.root, "hp:footer").length);
        const xml = serializeXml(before.sections[0].xml);
        assert.match(xml, /함께 쓰는 문서/); assert.match(xml, /PAGE_NUM|pageNum|pageNumber/i);
        const download = page.waitForEvent("download"); await menu(page, frame, "파일", "저장");
        const saved = await download, savedFile = path.join(temp, `저장 결과-${browserName}.hwpx`); await saved.saveAs(savedFile);
        const disk = HwpxDocument.load(fs.readFileSync(savedFile));
        assert.match(serializeXml(disk.sections[0].xml), /함께 쓰는 문서/);
        assert.ok(findAll(disk.sections[0].xml.root, "hp:footer").length);
        ({ frame, inner } = await open(page, savedFile));
        assert.match(serializeXml((await read(frame)).sections[0].xml), /함께 쓰는 문서/);
        await menu(page, frame, "쪽", "꼬리말");
        await frame.waitForFunction(() => window.__kodocsEditor.look.headerFooterMode === "footer");
        await page.keyboard.press("Escape");
      });
      await check("각주 삽입과 셀 테두리/배경 대화상자", async () => {
        await reset();
        await frame.evaluate(() => window.__kodocsEditor.focus());
        await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowUp" : "Control+Home");
        await menu(page, frame, "입력", "각주");
        assert.ok(findAll((await read(frame)).sections[0].xml.root, "hp:footNote").length);
        await page.keyboard.press("Escape"); await reset(); await clickCell(page, frame, inner);
        await menu(page, frame, "표", "셀 테두리/배경…");
        const dialog = inner.locator(".modal-overlay .dialog-wrap"); await dialog.waitFor();
        assert.match(await dialog.locator(".dialog-title").textContent(), /테두리|배경/);
        await shot("07-cell-border"); await dialog.locator(".dialog-close").click();
      });
      await check("서로 다른 셀 너비·높이 균등화·실행 취소/다시 실행·저장", async () => {
        await reset(); await clickCell(page, frame, inner);
        const before = await dimensions(frame); assert.ok(new Set(before.map((cell) => cell.width)).size > 1); assert.ok(new Set(before.map((cell) => cell.height)).size > 1);
        await menu(page, frame, "표", "셀 너비를 같게"); const widths = await dimensions(frame);
        assert.equal(new Set(widths.map((cell) => cell.width)).size, 1);
        assert.equal(await frame.evaluate(() => window.__kodocsEditor.undo()), 1); assert.deepEqual(await dimensions(frame), before);
        assert.equal(await frame.evaluate(() => window.__kodocsEditor.redo()), 1); assert.deepEqual(await dimensions(frame), widths);
        await clickCell(page, frame, inner); await menu(page, frame, "표", "셀 높이를 같게");
        const same = await dimensions(frame); assert.equal(new Set(same.map((cell) => cell.height)).size, 1);
        assert.equal(await frame.evaluate(() => window.__kodocsEditor.undo()), 1); assert.deepEqual(await dimensions(frame), widths);
        assert.equal(await frame.evaluate(() => window.__kodocsEditor.redo()), 1); assert.deepEqual(await dimensions(frame), same);
        const bytes = await frame.evaluate(async () => Array.from(await window.__kodocsEditor.toBytes()));
        await frame.evaluate((bytes) => window.__kodocsEditor.studio.loadFile(new Uint8Array(bytes), "균등화 저장.hwpx", { skipUnsavedGuard: true, suppressDialogs: true }), bytes);
        assert.deepEqual(await dimensions(frame), same);
      });
      await check("조판·문단 부호 체크가 엔진 명령과 메뉴 양쪽에서 갱신", async () => {
        for (const [label, key, command] of [["조판 부호", "showControlCodes", "view:ctrl-mark"], ["문단 부호", "showParagraphMarks", "view:para-mark"]]) {
          const before = await frame.evaluate((key) => window.__kodocsEditor.look[key], key);
          await menu(page, frame, "보기", label);
          await frame.waitForFunction(({ key, before }) => window.__kodocsEditor.look[key] === !before, { key, before });
          await topMenu(page, frame, "보기"); assert.equal(await row(page, label).getAttribute("aria-checked"), String(!before)); await page.keyboard.press("Escape");
          await frame.evaluate((id) => window.__kodocsEditor.studio.commands.execute(id), command);
          await frame.waitForFunction(({ key, before }) => window.__kodocsEditor.look[key] === before, { key, before });
          await topMenu(page, frame, "보기"); assert.equal(await row(page, label).getAttribute("aria-checked"), String(before)); await page.keyboard.press("Escape");
        }
      });
      // 1.3.0부터 셀 테두리/배경은 두 형식 모두 된다(Word 문서는 wedocs의 창). 한글 문서에만 있는 새 항목은 흐리게 둔다
      const assertDisabled = async () => {
        for (const [top, labels] of [["파일", ["편집 용지…"]], ["쪽", ["머리말", "꼬리말", "쪽 번호 넣기"]], ["입력", ["각주", "미주"]], ["표", ["셀 높이를 같게", "셀 너비를 같게"]], ["서식", ["스타일…", "문단 번호/글머리표 모양…"]], ["편집", ["찾아가기…", "모양 복사"]], ["보기", ["조판 부호", "문단 부호"]]]) {
          await topMenu(page, frame, top); for (const label of labels) assert.equal(await row(page, label).isDisabled(), true, label); await page.keyboard.press("Escape");
        }
      };
      await check("이전 HWPX 편집기와 DOCX 탭은 새 메뉴 비활성", async () => {
        await page.locator(".menubar-brand").click();
        await frame.getByRole("button", { name: "더보기", exact: true }).click(); await frame.getByRole("button", { name: "편집기 바꾸기", exact: true }).click();
        await frame.waitForFunction(() => window.__kodocsEditor?.engine !== "rhwp" && !!window.__kodocsEditor); await waitDocument(frame); await assertDisabled();
        await menu(page, frame, "파일", "새 Word 문서");
        await page.waitForFunction(() => document.querySelector("iframe.is-active")?.contentWindow?.__kodocsEditor?.format === "docx");
        frame = await activeFrame(page); await waitDocument(frame); await assertDisabled();
      });
      await check("브라우저 오류 없음", async () => assert.deepEqual(errors, []));
      await page.close();

      for (const scale of [1, 1.25, 1.5, 2]) {
        const layoutPage = await preparePage(browser, scale);
        const { frame: layoutFrame, inner: layoutInner } = await open(layoutPage, path.join(root, "tests/fixtures/hwp-form.hwp"));
        await check(`화면 배율 ${scale * 100}% · 문서 100/125/150/200% · 크기 변경과 탭 복귀`, async () => {
          for (const zoom of [100, 125, 150, 200]) {
            await zoomTo(layoutFrame, layoutInner, zoom);
            for (const width of [2140, 1440, 900, 2560, 2140]) {
              await layoutPage.setViewportSize({ width, height: 1440 });
              await layoutInner.waitForFunction((width) => document.querySelector("#scroll-container").clientWidth >= width - 20, width);
              await layoutPage.waitForTimeout(150);
              const geometry = await layoutInner.evaluate(() => {
                const canvas = document.querySelector(".document-page-canvas"), scroller = document.querySelector("#scroll-container");
                const a = canvas.getBoundingClientRect(), b = scroller.getBoundingClientRect();
                return { viewport: scroller.clientWidth, pageWidth: a.width, left: a.x - b.x, centerError: a.x + a.width / 2 - b.x - scroller.clientWidth / 2, scrollLeft: scroller.scrollLeft };
              });
              report.geometry.push({ browser: browserName, scale, zoom, width, ...geometry });
              assert.ok(Math.abs(geometry.centerError) < 2, JSON.stringify({ scale, zoom, width, ...geometry }));
              if (browserName === "chromium" && scale === 1 && zoom === 100 && width === 2140) await layoutPage.screenshot({ path: path.join(shots, "followup2-08-wide-centered.png") });
            }
            await menu(layoutPage, layoutFrame, "파일", "새 Word 문서");
            await layoutPage.waitForFunction(() => document.querySelector("iframe.is-active")?.contentWindow?.__kodocsEditor?.format === "docx");
            await layoutPage.setViewportSize({ width: 1440, height: 1440 });
            await layoutPage.locator(".tab").filter({ hasText: "hwp-form" }).click();
            await layoutPage.setViewportSize({ width: 2140, height: 1440 });
            await layoutPage.waitForTimeout(200);
            assert.ok(await layoutInner.evaluate(() => {
              const a = document.querySelector(".document-page-canvas").getBoundingClientRect(), s = document.querySelector("#scroll-container"), b = s.getBoundingClientRect();
              return Math.abs(a.x + a.width / 2 - b.x - s.clientWidth / 2) < 2;
            }), "탭 복귀 후 가운데");
          }
        });
        await layoutPage.close();
      }
    } finally { await browser.close(); }
  }
} finally {
  const suffix = option("browser") ? `-${option("browser").replaceAll(",", "-")}` : "";
  fs.writeFileSync(path.join(root, `scratch/shell-followup2-check${suffix}.json`), JSON.stringify(report, null, 2));
  await server.close(); fs.rmSync(temp, { recursive: true, force: true });
}
console.log(`Shell follow-up 2: ${report.cases.filter((entry) => entry.passed).length}/${report.cases.length} passed.`);
