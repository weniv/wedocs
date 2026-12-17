// 그림 끌어 옮기기·겹침 순서(맨 앞으로·앞으로·뒤로·맨 뒤로)를 실제 브라우저로 점검한다. HWPX(rhwp)와 DOCX(ProseMirror) 모두.
// 빨간 그림과 파란 그림을 겹쳐 넣고 → 글 앞으로 띄워 → 끌어 겹치고 → 오른쪽 클릭·그림 막대·(DOCX는) 메뉴로 차례를 바꿔,
// 화면에서 겹친 자리의 색이 실제로 바뀌는지, 저장했다 다시 열어도 자리·차례가 남는지 본다.
// 또 붙여넣은 그림이 쪽 귀퉁이에 떠서 앞 그림과 겹치지 않고 커서 자리에 글자처럼 들어가는지도 본다 (HWPX).
// npm run web:build 뒤에 npm run picture:arrange (--browser=chromium)
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit } from "playwright";
import { preview } from "vite";
import { unzipSync, strFromU8, unzlibSync, zlibSync } from "fflate";
import { createBlankDocument } from "../desktop/hwpx/blank.js";
import { fillBlankDocument } from "../desktop/hwpx/ops.js";
import { createBlankDocument as blankDocx } from "../desktop/docx/blank.js";
import { fillBlankDocument as fillDocx } from "../desktop/docx/ops.js";
import { waitDocument } from "./rhwp-test-utils.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const distDir = path.resolve(option("dist-dir") || path.join(root, "dist-web"));
const selected = option("browser") || "chromium,firefox,webkit";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wedocs-arrange-"));
const mod = process.platform === "darwin" ? "Meta" : "Control";

// ── 단색 PNG (빨강·파랑) ──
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
const solid = (rgb, width = 160, height = 160) => {
  const raw = new Uint8Array((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) raw.set(rgb, y * (width * 3 + 1) + 1 + x * 3);
  const header = new Uint8Array(13), view = new DataView(header.buffer);
  view.setUint32(0, width); view.setUint32(4, height); header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", zlibSync(raw)), chunk("IEND", new Uint8Array())]);
};
const RED = [220, 40, 40], BLUE = [40, 60, 220];
const redFile = path.join(temp, "빨강.png"), blueFile = path.join(temp, "파랑.png");
fs.writeFileSync(redFile, solid(RED));
fs.writeFileSync(blueFile, solid(BLUE));

// ── 화면 사진에서 한 점의 색 읽기 (8비트 RGB·RGBA PNG) ──
const pixelReader = (png) => {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const width = view.getUint32(16), height = view.getUint32(20), channels = png[25] === 6 ? 4 : 3;
  const parts = [];
  for (let at = 8; at < png.length;) { const length = view.getUint32(at), type = String.fromCharCode(...png.subarray(at + 4, at + 8)); if (type === "IDAT") parts.push(png.subarray(at + 8, at + 8 + length)); at += 12 + length; }
  const data = unzlibSync(Buffer.concat(parts)), stride = width * channels, out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = data[y * (stride + 1)], row = data.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), prev = y ? out.subarray((y - 1) * stride, y * stride) : new Uint8Array(stride), cur = out.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x += 1) {
      const a = x >= channels ? cur[x - channels] : 0, b = prev[x], c = x >= channels ? prev[x - channels] : 0;
      const paeth = () => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
      cur[x] = (row[x] + [0, a, b, (a + b) >> 1, paeth()][filter]) & 255;
    }
  }
  return (x, y) => [...out.subarray(y * stride + x * channels, y * stride + x * channels + 3)];
};
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 14);
/** 화면(page) 위 (x, y)에 보이는 색이 red/blue 가운데 무엇인지 */
const colorAt = async (page, x, y) => {
  const shot = await page.screenshot();
  const rgb = pixelReader(shot)(Math.round(x), Math.round(y));
  return near(rgb, RED) ? "red" : near(rgb, BLUE) ? "blue" : `other(${rgb})`;
};

const server = await preview({ configFile: path.join(root, "web/vite.config.js"), build: { outDir: distDir }, preview: { host: "127.0.0.1", port: 0, open: false } });
const url = `http://127.0.0.1:${server.httpServer.address().port}`;

const fixtures = {
  hwpx: () => { const doc = createBlankDocument(); fillBlankDocument(doc, "겹침 점검\n\n첫째 문단입니다."); return { name: "겹침.hwpx", bytes: doc.toBytes() }; },
  docx: () => { const doc = blankDocx({ title: "겹침" }); fillDocx(doc, "겹침 점검\n\n첫째 문단입니다."); return { name: "겹침.docx", bytes: doc.toBytes() }; },
};

let failed = false;
try {
  for (const name of selected.split(",")) {
    const browser = await { chromium, firefox, webkit }[name].launch();
    for (const kind of ["hwpx", "docx"]) {
      // Firefox의 Word 문서 화면은 글자처럼 → 글 앞으로 바꿀 때 그림 자리가 달라져(잰 자리가 어긋남, 이번 작업 전부터) 이 점검의 겹침 배치를 못 만든다. 건너뛴다
      if (name === "firefox" && kind === "docx") { console.log(`skip ${name}/${kind}: Word 문서 글 앞 전환 자리 (알려진 차이)`); continue; }
      const fixture = fixtures[kind]();
      const source = path.join(temp, fixture.name);
      fs.writeFileSync(source, fixture.bytes);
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
        await page.waitForFunction((title) => document.title.includes(title) && !!document.querySelector("iframe.is-active")?.contentWindow?.__kodocsEditor, "겹침", { timeout: 120000 });
        frame = await (await page.locator("iframe.is-active").elementHandle()).contentFrame();
        await waitDocument(frame);
        const rhwp = kind === "hwpx";
        const studio = rhwp ? await (await frame.locator("iframe").first().elementHandle()).contentFrame() : null;
        // Word 문서는 고친 뒤 쪽 나누기를 다시 재며 자리가 움직이니 끝날 때까지 기다린다
        const settle = async () => {
          await page.waitForTimeout(500);
          if (!rhwp) await frame.waitForFunction(() => document.querySelector(".kodocs-editor")?.dataset.paginationPending === "false", null, { timeout: 30000 });
          await page.waitForTimeout(200);
        };
        const saved = async () => unzipSync(new Uint8Array(await frame.evaluate(async () => Array.from(await window.__kodocsEditor.toBytes()))));
        /** 저장할 문서의 그림 (문서 차례): { wrap, z, x, y } — HWPX는 한글 단위, DOCX는 EMU */
        const pictures = async () => {
          const files = await saved();
          if (rhwp) {
            return [...strFromU8(files["Contents/section0.xml"]).matchAll(/<hp:pic\b[\s\S]*?<\/hp:pic>/g)].map(([pic]) => ({
              inline: /<hp:pos [^>]*treatAsChar="1"/.test(pic), wrap: pic.match(/textWrap="(\w+)"/)[1], z: Number(pic.match(/zOrder="(-?\d+)"/)[1]),
              x: Number(pic.match(/<hp:pos [^>]*horzOffset="(\d+)"/)?.[1]), y: Number(pic.match(/<hp:pos [^>]*vertOffset="(\d+)"/)?.[1]),
            }));
          }
          return [...strFromU8(files["word/document.xml"]).matchAll(/<w:drawing>[\s\S]*?<\/w:drawing>/g)].map(([drawing]) => ({
            inline: drawing.startsWith("<w:drawing><wp:inline"), behind: /behindDoc="1"/.test(drawing), z: Number(drawing.match(/relativeHeight="(\d+)"/)?.[1] ?? 0),
            x: Number(drawing.match(/<wp:positionH[^>]*>\s*<wp:posOffset>(-?\d+)/)?.[1]), y: Number(drawing.match(/<wp:positionV[^>]*>\s*<wp:posOffset>(-?\d+)/)?.[1]),
          }));
        };
        /** 고른 그림의 화면 상자 */
        const selectedBox = async () => rhwp
          ? studio.locator(".table-object-layer > div").first().boundingBox()
          : frame.locator(".kodocs-editor .hwp-pic.is-dragging, .kodocs-editor .hwp-pic").first().boundingBox();
        const bar = rhwp ? studio.locator(".wedocs-object-bar") : frame.locator(".picture-bar");
        const clickLayout = async (label) => { await bar.getByRole(rhwp ? "button" : "radio", { name: new RegExp(label) }).first().click(); await settle(); };
        const insert = async (file) => {
          const chosen = page.waitForEvent("filechooser");
          await frame.getByRole("button", { name: "그림", exact: true }).click();
          await (await chosen).setFiles(file);
          await bar.waitFor({ state: "visible", timeout: 15000 });
          await settle();
        };

        // 화면에서 두 그림이 겹친 자리: 파랑의 왼쪽 위 모서리와 빨강의 오른쪽 아래 모서리는 어느 쪽이 위여도 보이므로, 그 둘과 그림 크기로 겹침 자리를 구한다
        const SHIFT = 50;
        const locate = (shot, size) => {
          let blue = null, red = null;
          for (let y = 150; y < 950; y += 2) {
            for (let x = 150; x < 1250; x += 2) {
              const rgb = shot(x, y);
              if (near(rgb, BLUE)) blue = blue ? { x: Math.min(blue.x, x), y: Math.min(blue.y, y) } : { x, y };
              else if (near(rgb, RED)) red = red ? { x: Math.max(red.x, x), y: Math.max(red.y, y) } : { x, y };
            }
          }
          assert.ok(blue && red, `${kind}: 화면에 빨강·파랑 그림이 보인다`);
          const redTL = { x: red.x - size, y: red.y - size };
          return {
            blueTL: blue, redBR: red, redTL,
            overlap: { x: (redTL.x + blue.x + size) / 2, y: (redTL.y + blue.y + size) / 2 },
            // 빨강만 보이는 곳(파랑 오른쪽 가장자리 밖)
            redOnly: { x: red.x - 12, y: red.y - size / 2 },
          };
        };
        const geometry = async (size) => { const shot = pixelReader(await page.screenshot()); return { shot, ...locate(shot, size) }; };
        const top = async () => {
          const g = await geometry(size);
          const rgb = g.shot(Math.round(g.overlap.x), Math.round(g.overlap.y));
          return near(rgb, RED) ? "red" : near(rgb, BLUE) ? "blue" : `other(${rgb})`;
        };

        // 1) 빨강 → 파랑 차례로 넣는다 (글자처럼)
        await frame.evaluate(() => window.__kodocsEditor.focus());
        await page.keyboard.press(`${mod}+End`);
        await insert(redFile);
        // Word 문서는 고른 그림 위에 넣으면 바꿔 넣으니, 고르기를 풀고(→) 넣는다
        if (!rhwp) { await frame.locator(".kodocs-editor p", { hasText: "첫째" }).click({ position: { x: 8, y: 6 } }); await page.keyboard.press("End"); }
        await insert(blueFile);
        let pics = await pictures();
        assert.equal(pics.length, 2, `${kind}: 그림 두 장`);
        assert.ok(pics.every((pic) => pic.inline), `${kind}: 넣은 그림은 글자처럼`);

        // 2) 둘 다 글 앞으로 띄운다: 파랑(방금 넣어 골라진 것) → 빨강(눌러서 고른다)
        await clickLayout("글 앞");
        const size = rhwp ? (await selectedBox()).width : (await frame.locator(".kodocs-editor .hwp-pic img").nth(1).boundingBox()).width;
        if (rhwp) {
          const blueBox = await selectedBox();
          await page.mouse.click(blueBox.x - size / 2, blueBox.y + size / 2);
        } else {
          await frame.locator(".kodocs-editor .hwp-pic img").first().click();
        }
        await settle();
        await clickLayout("글 앞");
        pics = await pictures();
        assert.ok(pics.every((pic) => !pic.inline), `${kind}: 둘 다 띄웠다`);

        // 3) 빨강(지금 고른 것)을 끌어 파랑의 오른쪽 아래(+80,+80)에 겹쳐 놓는다
        const redBox = await selectedBox();
        const grab = { x: redBox.x + redBox.width / 2, y: redBox.y + redBox.height / 2 };
        const before0 = pixelReader(await page.screenshot());
        let blueTL = null;
        for (let y = 150; y < 950; y += 2) for (let x = 150; x < 1250; x += 2) if (near(before0(x, y), BLUE)) blueTL = blueTL ? { x: Math.min(blueTL.x, x), y: Math.min(blueTL.y, y) } : { x, y };
        assert.ok(blueTL, `${kind}: 파랑 그림이 보인다`);
        const move = { x: blueTL.x + SHIFT - redBox.x, y: blueTL.y + SHIFT - redBox.y };
        await page.mouse.move(grab.x, grab.y);
        await page.mouse.down();
        for (let i = 1; i <= 12; i += 1) { await page.mouse.move(grab.x + (move.x * i) / 12, grab.y + (move.y * i) / 12); await page.waitForTimeout(30); }
        await page.mouse.up();
        await settle();
        const dragged = await pictures();
        assert.ok(dragged.some((pic, i) => pic.x !== pics[i].x || pic.y !== pics[i].y), `${kind}: 끌어 옮긴 자리가 저장할 문서에 남는다`);
        assert.equal(await top(), "blue", `${kind}: 같은 값이면 나중에 넣은 파랑이 위`);

        // 4) 겹친 그림의 차례: 손 길마다 화면의 색이 바뀐다
        const pickRed = async () => { const g = await geometry(size); await page.mouse.click(g.redOnly.x, g.redOnly.y); await bar.waitFor({ state: "visible", timeout: 5000 }); await settle(); };
        const orderButton = (key) => rhwp
          ? bar.getByRole("button", { name: new RegExp(`^${{ front: "맨 앞으로", forward: "앞으로", backward: "뒤로", back: "맨 뒤로" }[key]}:`) })
          : bar.getByRole("button", { name: { front: "맨 앞", forward: "앞", backward: "뒤", back: "맨 뒤" }[key], exact: true });
        await pickRed();

        // 4-1) 오른쪽 클릭 메뉴
        const menuItem = async (command, label) => {
          const g = await geometry(size);
          await page.mouse.click(g.redOnly.x, g.redOnly.y, { button: "right" });
          const item = rhwp ? studio.locator(`.context-menu .md-item[data-cmd='${command}']`) : frame.locator(".ctx-menu").getByRole("menuitem", { name: label, exact: true });
          await item.waitFor({ state: "visible", timeout: 5000 });
          await item.click();
          await settle();
        };
        await menuItem(rhwp ? "insert:arrange-front" : "", "맨 앞으로");
        assert.equal(await top(), "red", `${kind}: 오른쪽 클릭 → 맨 앞으로`);
        const afterFront = await pictures();
        assert.ok(afterFront[0].z > afterFront[1].z, `${kind}: 저장할 문서에서 빨강(첫 그림)의 차례가 파랑보다 위: ${afterFront.map((pic) => pic.z)}`);
        await menuItem(rhwp ? "insert:arrange-back" : "", "맨 뒤로");
        assert.equal(await top(), "blue", `${kind}: 오른쪽 클릭 → 맨 뒤로`);
        assert.ok((await pictures())[0].z < (await pictures())[1].z, `${kind}: 맨 뒤로 → 저장 값`);

        // 4-2) 그림 막대 단추: 앞으로 → 뒤로 → 맨 앞 → (실행 취소 한 번) → 맨 뒤
        await orderButton("forward").click();
        await settle();
        assert.equal(await top(), "red", `${kind}: 막대 앞으로`);
        await orderButton("backward").click();
        await settle();
        assert.equal(await top(), "blue", `${kind}: 막대 뒤로`);
        await orderButton("front").click();
        await settle();
        assert.equal(await top(), "red", `${kind}: 막대 맨 앞`);
        await frame.evaluate(() => window.__kodocsEditor.undo());
        await settle();
        assert.equal(await top(), "blue", `${kind}: 실행 취소 한 번으로 맨 앞 이전 차례`);
        await pickRed();
        await orderButton("front").click();
        await settle();
        assert.equal(await top(), "red");
        // 이미 맨 앞에서 또 맨 앞: 바뀌는 것이 없다
        const before = JSON.stringify(await pictures());
        await orderButton("front").click();
        await settle();
        assert.equal(JSON.stringify(await pictures()), before, `${kind}: 이미 맨 앞이면 그대로`);

        // 4-3) AI(set_picture order): 첫 그림(빨강)을 맨 뒤로 → 파랑이 위
        await frame.evaluate(() => window.__kodocsEditor.runAi("set_picture", { picture: 1, order: "back" }));
        await settle();
        assert.equal(await top(), "blue", `${kind}: AI set_picture order=back`);
        await frame.evaluate(() => window.__kodocsEditor.runAi("set_picture", { picture: 1, order: "front" }));
        await settle();
        assert.equal(await top(), "red", `${kind}: AI set_picture order=front`);

        // 5) 저장했다 다시 열어도 자리·차례가 남는다
        const finalPics = await pictures();
        const reopened = path.join(temp, `다시-${kind}.${kind}`);
        fs.writeFileSync(reopened, Buffer.from(await frame.evaluate(async () => Array.from(await window.__kodocsEditor.toBytes()))));
        const second = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
        await second.addInitScript(() => { window.showOpenFilePicker = undefined; window.showSaveFilePicker = undefined; });
        await second.route("https://dev.wenivops.co.kr/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
        await second.goto(url);
        await second.waitForFunction(() => !!document.querySelector("iframe.is-active")?.contentWindow?.kodocs);
        let frame2 = await (await second.locator("iframe.is-active").elementHandle()).contentFrame();
        const chooser2 = second.waitForEvent("filechooser");
        await frame2.evaluate(() => void window.kodocs.openDialog());
        await (await chooser2).setFiles(reopened);
        await second.waitForFunction(() => document.title.includes("다시") && !!document.querySelector("iframe.is-active")?.contentWindow?.__kodocsEditor, null, { timeout: 120000 });
        frame2 = await (await second.locator("iframe.is-active").elementHandle()).contentFrame();
        await waitDocument(frame2);
        await second.waitForTimeout(1000);
        const reopenedPics = await frame2.evaluate(async () => Array.from(await window.__kodocsEditor.toBytes()));
        const files2 = unzipSync(new Uint8Array(reopenedPics));
        const key = rhwp ? "Contents/section0.xml" : "word/document.xml";
        const re = rhwp ? /zOrder="(-?\d+)"/g : /relativeHeight="(\d+)"/g;
        const z2 = [...strFromU8(files2[key]).matchAll(re)].map((m) => Number(m[1]));
        assert.ok(z2.length >= 2 && z2[0] > z2[1], `${kind}: 다시 연 문서에도 빨강(첫 그림)이 위: ${z2}`);
        // 화면에서도 빨강이 위
        const shot2 = pixelReader(await second.screenshot());
        const found2 = locate(shot2, size);
        assert.equal(near(shot2(Math.round(found2.overlap.x), Math.round(found2.overlap.y)), RED), true, `${kind}: 다시 연 화면에서 겹친 자리가 빨강`);
        assert.equal(finalPics.length, 2);
        await second.close();

        // 6) 붙여넣은 그림은 쪽 귀퉁이에 떠서 앞 그림과 겹치지 않고 커서 자리에 글자처럼 들어간다 (HWPX)
        // (Firefox는 합성 붙여넣기 이벤트가 clipboardData를 싣지 않아 건너뛴다)
        if (rhwp && name !== "firefox") {
          // 그림 고르기를 풀고(빈 곳 누르기) 커서를 문서 끝에 둔다
          await page.mouse.click(600, 900);
          await frame.evaluate(() => window.__kodocsEditor.focus());
          await page.keyboard.press(`${mod}+End`);
          await settle();
          const count = (await pictures()).length;
          await frame.evaluate(async (data) => {
            const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
            const transfer = new DataTransfer();
            transfer.items.add(new File([bytes], "붙임.png", { type: "image/png" }));
            const doc = window.__kodocsEditor.studio.element.contentDocument;
            doc.querySelector('textarea[aria-label="문서 편집 입력"]').dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
          }, fs.readFileSync(blueFile).toString("base64"));
          await page.waitForTimeout(1200);
          const pasted = await pictures();
          assert.equal(pasted.length, count + 1, `${kind}: 붙여넣은 그림이 하나 늘었다`);
          assert.equal(pasted.filter((pic) => pic.inline).length, 1, `${kind}: 붙여넣은 그림은 글자처럼 (쪽 귀퉁이에 뜨지 않는다)`);
        }
        assert.deepEqual(errors, [], `${kind}: 화면 오류 없음`);
        console.log(`ok ${name}/${kind}`);
      } catch (error) {
        failed = true;
        console.error(`FAIL ${name}/${kind}: ${error.message}`);
        await page.screenshot({ path: path.join(temp, `${name}-${kind}-fail.png`) }).catch(() => {});
      }
      await page.close();
    }
    await browser.close();
  }
} finally {
  await new Promise((resolve) => server.httpServer.close(resolve));
  if (!failed) fs.rmSync(temp, { recursive: true, force: true });
  else console.error(`남겨 둔 화면: ${temp}`);
}
process.exit(failed ? 1 : 0);
