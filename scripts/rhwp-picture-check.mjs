// 그림 메뉴(패치 028)를 실제 브라우저로 점검한다: 그림 넣기 → 글 앞 → 폭·가로·세로 → 끌어 옮기기 → Shift 크기 바꾸기(029) → 되돌리기.
// npm run web:build 뒤에 npm run rhwp:picture (--browser=chromium,firefox,webkit)
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit } from "playwright";
import { preview } from "vite";
import { unzipSync, strFromU8, zlibSync } from "fflate";
import { createBlankDocument } from "../desktop/hwpx/blank.js";
import { fillBlankDocument } from "../desktop/hwpx/ops.js";
import { waitDocument, assertRhwp } from "./rhwp-test-utils.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const distDir = path.resolve(option("dist-dir") || path.join(root, "dist-web"));
const selected = option("browser") || "chromium,firefox,webkit";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wedocs-picture-"));
const fixture = createBlankDocument();
fillBlankDocument(fixture, "도장 점검\n\n성명: 홍길동 (인)\n\n셋째 문단입니다.");
const source = path.join(temp, "도장 점검.hwpx");
fs.writeFileSync(source, fixture.toBytes());

// 400×400 투명 배경 PNG (빨간 테두리)
const png = (() => {
  const size = 400, raw = new Uint8Array((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const d = Math.hypot(x - size / 2, y - size / 2), at = y * (size * 4 + 1) + 1 + x * 4;
      if (d > 170 && d < 190) raw.set([200, 40, 40, 255], at);
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (bytes) => { let c = 0xffffffff; for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const out = new Uint8Array(12 + data.length), view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
    return out;
  };
  const header = new Uint8Array(13), hv = new DataView(header.buffer);
  hv.setUint32(0, size); hv.setUint32(4, size); header.set([8, 6, 0, 0, 0], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", zlibSync(raw)), chunk("IEND", new Uint8Array())];
  return Buffer.concat(parts);
})();
const stamp = path.join(temp, "도장.png");
fs.writeFileSync(stamp, png);

const server = await preview({ configFile: path.join(root, "web/vite.config.js"), build: { outDir: distDir }, preview: { host: "127.0.0.1", port: 0, open: false } });
const url = `http://127.0.0.1:${server.httpServer.address().port}`;
const mod = process.platform === "darwin" ? "Meta" : "Control";
const HWP_PER_MM = 7200 / 25.4;

/** 저장할 문서의 그림 배치 (본문 첫 구역) */
const pictures = async (frame) => {
  const bytes = await frame.evaluate(async () => Array.from(await window.__kodocsEditor.toBytes()));
  const xml = strFromU8(unzipSync(new Uint8Array(bytes))["Contents/section0.xml"]);
  return [...xml.matchAll(/<hp:pic\b[\s\S]*?<\/hp:pic>/g)].map(([pic]) => {
    const attr = (tag, name) => pic.match(new RegExp(`<hp:${tag} [^>]*\\b${name}="([^"]*)"`))?.[1];
    const signed = (value) => (Number(value) | 0);
    return { wrap: pic.match(/textWrap="([^"]+)"/)?.[1], inline: attr("pos", "treatAsChar") === "1", h: signed(attr("pos", "horzOffset")), v: signed(attr("pos", "vertOffset")), width: Number(attr("sz", "width")), height: Number(attr("sz", "height")) };
  });
};

let failed = false;
try {
  for (const name of selected.split(",")) {
    const browser = await { chromium, firefox, webkit }[name].launch();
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
      await (await chooser).setFiles(source);
      await page.waitForFunction(() => document.title.includes("도장 점검") && !!document.querySelector("iframe.is-active")?.contentWindow?.__kodocsEditor, null, { timeout: 120000 });
      frame = await (await page.locator("iframe.is-active").elementHandle()).contentFrame();
      await waitDocument(frame);
      await assertRhwp(frame);
      const studioEl = frame.locator("iframe").first();
      const studio = await (await studioEl.elementHandle()).contentFrame();
      const bar = studio.locator(".wedocs-object-bar");
      const settle = () => page.waitForTimeout(400);

      // 그림 넣기: 커서 자리에 글자처럼 넣고 골라 그림 메뉴를 보인다
      await frame.evaluate(() => window.__kodocsEditor.focus());
      await page.keyboard.press(`${mod === "Meta" ? "Meta+ArrowDown" : "Control+End"}`);
      const imageChooser = page.waitForEvent("filechooser");
      await frame.getByRole("button", { name: "그림", exact: true }).click();
      await (await imageChooser).setFiles(stamp);
      await bar.waitFor({ state: "visible", timeout: 10000 });
      let [pic] = await pictures(frame);
      assert.equal(pic.inline, true, "넣은 그림은 글자처럼");
      assert.equal(await bar.getByRole("button", { name: /글자처럼 취급/ }).getAttribute("aria-pressed"), "true");
      assert.equal(await bar.getByLabel("가로 (mm)").isVisible(), false, "글자처럼 놓인 그림은 자리 칸이 없다");

      // 글 앞으로: 보이던 자리 그대로 띄운다
      const before = await studio.locator(".table-object-layer > div").first().boundingBox();
      await bar.getByRole("button", { name: /글 앞으로/ }).click();
      await settle();
      [pic] = await pictures(frame);
      assert.equal(pic.inline, false);
      assert.equal(pic.wrap, "IN_FRONT_OF_TEXT");
      const after = await studio.locator(".table-object-layer > div").first().boundingBox();
      assert.ok(Math.abs(after.x - before.x) < 2 && Math.abs(after.y - before.y) < 2, `띄워도 자리 그대로: ${JSON.stringify({ before, after })}`);

      // 폭 25mm: 높이는 비율대로
      await bar.getByLabel("폭 (mm)").fill("25");
      await bar.getByLabel("폭 (mm)").press("Enter");
      await settle();
      [pic] = await pictures(frame);
      assert.ok(Math.abs(pic.width - 25 * HWP_PER_MM) < 3, `폭 ${pic.width}`);

      // 가로 60mm, 세로 35mm: 쪽 왼쪽·위 끝에서 잰 자리
      for (const [label, value] of [["가로", "60"], ["세로", "35"]]) {
        await bar.getByLabel(`${label} (mm)`).fill(value);
        await bar.getByLabel(`${label} (mm)`).press("Enter");
        await settle();
      }
      assert.equal(await bar.getByLabel("가로 (mm)").inputValue(), "60.0");
      assert.equal(await bar.getByLabel("세로 (mm)").inputValue(), "35.0");
      const placed = await pictures(frame);

      // 끌어 옮기기
      const box = await studio.locator(".table-object-layer > div").first().boundingBox();
      const sx = box.x + box.width / 2, sy = box.y + box.height / 2;
      await page.mouse.move(sx, sy);
      await page.mouse.down();
      for (let i = 1; i <= 8; i += 1) { await page.mouse.move(sx + 5 * i, sy + 2.5 * i); await page.waitForTimeout(40); }
      await page.waitForTimeout(100);
      await page.mouse.up();
      await settle();
      assert.notEqual(await bar.getByLabel("가로 (mm)").inputValue(), "60.0", "끌면 가로 칸도 따라 바뀐다");

      // 오른쪽 아래 손잡이: Shift를 누른 채 끌면 비율을 지키고(패치 029), 그냥 끌면 가로·세로가 따로 바뀐다. 둘 다 되돌린다
      // 끌어 옮긴 자리는 다른 편집 없이도 바로 저장할 문서에 들어간다 (패치 030)
      const movedBox = await studio.locator(".table-object-layer > div").first().boundingBox();
      const moved = await pictures(frame);
      assert.notEqual(moved[0].h, placed[0].h, "끌어 옮긴 자리가 저장할 문서에도");
      // 내보내면 고르기 틀이 지워지므로 그림을 다시 눌러 고른다
      const reselect = async () => {
        if (await studio.locator(".table-object-layer > div").count()) return;
        await page.mouse.click(movedBox.x + movedBox.width / 2, movedBox.y + movedBox.height / 2);
        await settle();
      };
      const cornerDrag = async (dx, dy, shift) => {
        await reselect();
        const outline = await studio.locator(".table-object-layer > div").first().boundingBox();
        const cx = outline.x + outline.width - 1, cy = outline.y + outline.height - 1;
        await page.mouse.move(cx, cy);
        await page.mouse.down();
        if (shift) await page.keyboard.down("Shift");
        for (let i = 1; i <= 8; i += 1) { await page.mouse.move(cx + (dx * i) / 8, cy + (dy * i) / 8); await page.waitForTimeout(40); }
        await page.mouse.up();
        if (shift) await page.keyboard.up("Shift");
        await settle();
        return (await pictures(frame))[0];
      };
      const ratio = (p) => p.width / p.height;
      const kept = await cornerDrag(60, 10, true);
      assert.ok(kept.width > moved[0].width + 1000, `Shift로 끌면 커진다: ${kept.width}`);
      assert.ok(Math.abs(ratio(kept) - ratio(moved[0])) < 0.02, `Shift로 끌면 비율 그대로: ${ratio(moved[0])} → ${ratio(kept)}`);
      await page.keyboard.press(`${mod}+z`);
      await settle();
      assert.deepEqual(await pictures(frame), moved, "Shift 크기 바꾸기 되돌리기");
      const free = await cornerDrag(60, 10, false);
      assert.ok(Math.abs(ratio(free) - ratio(moved[0])) > 0.1, `그냥 끌면 비율이 바뀐다: ${ratio(free)}`);
      await page.keyboard.press(`${mod}+z`);
      await settle();
      assert.deepEqual(await pictures(frame), moved, "크기 바꾸기 되돌리기");

      // 두 번 누르면 개체 속성 창, 오른쪽 클릭 메뉴에 본문과의 배치 (패치 033). 창을 닫기만 하면 문서는 그대로다
      await reselect();
      const target = await studio.locator(".table-object-layer > div").first().boundingBox();
      await page.mouse.dblclick(target.x + target.width / 2, target.y + target.height / 2);
      const propsDialog = studio.locator(".dialog-wrap.pp-dialog");
      await propsDialog.waitFor({ state: "visible", timeout: 5000 });
      assert.match(await propsDialog.locator(".dialog-title").textContent(), /개체 속성/);
      await propsDialog.locator(".dialog-close").click();
      await propsDialog.waitFor({ state: "hidden" });
      assert.deepEqual(await pictures(frame), moved, "속성 창을 닫기만 하면 그대로");
      await reselect();
      await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2, { button: "right" });
      const contextMenu = studio.locator(".context-menu");
      await contextMenu.waitFor();
      const items = await contextMenu.locator(".md-item").allTextContents();
      for (const label of ["글자처럼 취급", "글 앞으로", "글 뒤로"]) assert.ok(items.some((text) => text.includes(label)), `오른쪽 클릭 메뉴: ${label}`);
      await contextMenu.locator(".md-item[data-cmd='insert:layout-behind']").click();
      await settle();
      assert.equal((await pictures(frame))[0].wrap, "BEHIND_TEXT", "오른쪽 클릭 → 글 뒤로");
      await page.keyboard.press(`${mod}+z`);
      await settle();
      assert.deepEqual(await pictures(frame), moved, "글 뒤로 되돌리기 한 번");

      // 되돌리기 한 번에 한 단계씩: 끌기 → 세로 → 가로 → 폭 → 글 앞 → 넣기
      const steps = [];
      for (let i = 0; i < 6; i += 1) {
        await page.keyboard.press(`${mod}+z`);
        await settle();
        steps.push(await pictures(frame));
      }
      assert.deepEqual(steps[0], placed, "끌기 되돌리기");
      assert.equal(steps[2][0].h, steps[3][0].h, "가로 되돌리기 뒤 폭 되돌리기는 자리를 바꾸지 않는다");
      assert.ok(Math.abs(steps[3][0].width - pic.width) > 1000, "폭 되돌리기");
      assert.equal(steps[4][0].inline, true, "글 앞 되돌리기");
      assert.equal(steps[5].length, 0, "그림 넣기 되돌리기");
      assert.deepEqual(errors, []);
      console.log(`PASS ${name}: 그림 메뉴`);
    } catch (error) {
      failed = true;
      console.error(`FAIL ${name}: ${error.message}`);
      await page.screenshot({ path: path.join(temp, `${name}-fail.png`) }).catch(() => {});
    } finally {
      await browser.close();
    }
  }
} finally {
  await new Promise((resolve) => server.httpServer.close(resolve));
  if (!failed) fs.rmSync(temp, { recursive: true, force: true });
  else console.error(`남겨 둔 화면: ${temp}`);
}
process.exitCode = failed ? 1 : 0;
