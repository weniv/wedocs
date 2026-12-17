// HWPX 탭에서 실제 마우스·키보드로 표 선택, 서식, 지우기, 칸 여백을 확인한다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { preview } from "vite";
import { chromium, firefox, webkit } from "playwright";
import { sampleDocument } from "../tests/helpers.mjs";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { runCommand } from "../desktop/hwpx/commands.js";
import { child, findAll } from "../desktop/common/xml.js";
import { assertRhwp, waitDocument } from "./rhwp-test-utils.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-rhwp-table-"));
const fixture = sampleDocument("앞문단\n\n| 칸하나 | 칸둘 |\n| --- | --- |\n| 칸셋 | 칸넷 |\n| 칸다섯 | 칸여섯 |\n\n뒷문단");
runCommand(fixture, "format_table", { table: 1, format: { bold: false } });
const original = fixture.toBytes(), file = path.join(temp, "표 점검.hwpx");
// 둘째 줄(칸셋·칸넷)만 이중선인 표: Ctrl+Enter로 넣은 줄이 지금 줄의 테두리를 따르는지 본다 (rhwp 코어 패치 009)
const doubledFixture = HwpxDocument.load(original);
runCommand(doubledFixture, "set_table_cells", { table: 1, cells: [1, 2].map((col) => ({ row: 2, col, format: { border: { all: { type: "double", width_mm: 0.5 } } } })) });
const doubled = doubledFixture.toBytes();
fs.writeFileSync(file, original);
const option = (key) => process.argv.find((arg) => arg.startsWith(`--${key}=`))?.slice(key.length + 3);
const distDir = path.resolve(option("dist-dir") || path.join(root, "dist-web"));
const server = await preview({ configFile: path.join(root, "web/vite.config.js"), build: { outDir: distDir }, preview: { host: "127.0.0.1", port: 0 } });
const url = server.resolvedUrls.local[0];
const snapshots = path.join(root, "scratch/rhwp-table");
fs.mkdirSync(snapshots, { recursive: true });

// 칸의 테두리 굵기(위·아래·왼쪽·오른쪽)와 면색. header의 borderFill을 그대로 읽는다.
const cellBorder = (doc, id) => {
  const fill = findAll(doc.header.xml.root, "hh:borderFill").find((b) => b.attrs.id === id);
  const side = (name) => { const b = fill && child(fill, name); return b ? `${b.attrs.type} ${b.attrs.width}` : null; };
  const brush = fill && child(fill, "hc:fillBrush");
  return { borders: [side("hh:topBorder"), side("hh:bottomBorder"), side("hh:leftBorder"), side("hh:rightBorder")],
    face: (brush && child(brush, "hc:winBrush")?.attrs.faceColor) || "none" };
};

const inspect = async (frame) => {
  const bytes = await frame.evaluate(async () => Array.from(await window.__kodocsEditor.toBytes()));
  const doc = HwpxDocument.load(new Uint8Array(bytes));
  const tables = findAll(doc.sections[0].xml.root, "hp:tbl");
  const cells = tables.length ? findAll(tables[0], "hp:tc").map((cell) => {
    const runs = findAll(cell, "hp:run").filter((run) => findAll(run, "hp:t").length);
    return {
      bold: runs.every((run) => doc.header.charPr(run.attrs.charPrIDRef)?.bold === true),
      italic: runs.every((run) => doc.header.charPr(run.attrs.charPrIDRef)?.italic === true),
      underline: runs.every((run) => !!doc.header.charPr(run.attrs.charPrIDRef)?.underline),
      top: Number(child(cell, "hp:cellMargin")?.attrs.top),
      align: findAll(cell, "hp:p").map((p) => doc.header.paraPr(p.attrs.paraPrIDRef)?.align)[0],
      width: Number(child(cell, "hp:cellSz")?.attrs.width),
      height: Number(child(cell, "hp:cellSz")?.attrs.height),
      borderFill: cell.attrs.borderFillIDRef,
      ...cellBorder(doc, cell.attrs.borderFillIDRef),
    };
  }) : [];
  return { tables: tables.length, rows: tables.length ? findAll(tables[0], "hp:tr").length : 0, cells, text: doc.text(),
    lineBreaks: findAll(doc.sections[0].xml.root, "hp:lineBreak").length,
    pageBreaks: findAll(doc.sections[0].xml.root, "hp:p").filter((p) => p.attrs.pageBreak === "1").length };
};

try {
  for (const name of (option("browser") || "chromium,firefox,webkit").split(",")) {
    // 스크롤 막대를 실제 창처럼 보인다 (막대가 생기며 문서를 미는지도 본다)
    const browser = await { chromium, firefox, webkit }[name].launch(name === "chromium" ? { ignoreDefaultArgs: ["--hide-scrollbars"] } : {});
    const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => { window.showOpenFilePicker = undefined; window.showSaveFilePicker = undefined; });
    await page.route("https://dev.wenivops.co.kr/**", (route) => route.fulfill({ status: 200, body: "{}" }));
    try {
      await page.goto(url);
      await page.waitForFunction(() => !!document.querySelector("iframe.is-active")?.contentWindow?.kodocs);
      let frame = await (await page.locator("iframe.is-active").elementHandle()).contentFrame();
      const chooser = page.waitForEvent("filechooser");
      await frame.evaluate(() => void window.kodocs.openDialog());
      await (await chooser).setFiles(file);
      await page.waitForFunction(() => document.title.includes("표 점검") && !!document.querySelector("iframe.is-active")?.contentWindow?.__kodocsEditor, null, { timeout: 120000 });
      frame = await (await page.locator("iframe.is-active").elementHandle()).contentFrame();
      await waitDocument(frame);
      await assertRhwp(frame);
      const inner = await (await frame.locator(".rhwp-mount iframe").elementHandle()).contentFrame();
      const mod = process.platform === "darwin" ? "Meta" : "Control";
      const reset = async (source = original) => {
        await frame.evaluate((bytes) => window.__kodocsEditor.studio.loadFile(new Uint8Array(bytes), "표 점검.hwpx", { skipUnsavedGuard: true, suppressDialogs: true }), Array.from(source));
        await inner.locator(".document-page-canvas").first().waitFor();
        await page.waitForTimeout(120);
      };
      const point = async (text) => {
        const pos = await frame.evaluate(async (target) => {
          const xml = new DOMParser().parseFromString(await window.__kodocsEditor.studio.getPageSvg(0), "image/svg+xml");
          const nodes = [...xml.querySelectorAll("text")], joined = nodes.map((n) => n.textContent).join("");
          const at = joined.indexOf(target);
          if (at < 0) throw new Error("시험 글의 자리가 없어요.");
          let count = 0, node;
          for (const item of nodes) { if (count + item.textContent.length > at) { node = item; break; } count += item.textContent.length; }
          return { x: Number(node.getAttribute("x")) + 2, y: Number(node.getAttribute("y")) - Number(node.getAttribute("font-size")) / 2,
            width: Number(xml.documentElement.getAttribute("width")) };
        }, text);
        const canvas = await inner.locator(".document-page-canvas").first().boundingBox();
        const scale = canvas.width / pos.width;
        return { x: canvas.x + pos.x * scale, y: canvas.y + pos.y * scale };
      };
      const click = async (text) => { const p = await point(text); await page.mouse.click(p.x, p.y); };
      const key = async (value) => { await page.keyboard.press(value); await page.waitForTimeout(70); };

      // 커서가 표에 들어가도 도구 상자 높이가 그대로라 문서가 밀리지 않는다. 밀리면 누르고 떼는 사이 커서가 다른 줄 칸으로 간다.
      // 이름이 다 들어가는 폭·표 도구가 더해질 때만 넘치는 폭·아이콘만 보이는 폭·아이콘도 넘치는 폭을 모두 본다.
      const place = () => frame.evaluate(() => { const box = document.querySelector(".toolbox"), rect = document.querySelector(".rhwp-mount iframe").getBoundingClientRect();
        return { top: rect.top, toolbox: box.offsetHeight, compact: box.dataset.compact, scroll: box.dataset.scroll, fits: box.dataset.scroll === "on" || box.scrollWidth <= box.clientWidth + 1 }; });
      const looks = new Set();
      for (const width of [1920, 1600, 1536, 1366, 1180, 1100, 900]) {
        await page.setViewportSize({ width, height: 1000 });
        await reset(); await page.waitForTimeout(150);
        await click("앞문단"); await page.waitForTimeout(250);
        const outside = await place(), target = await point("칸하나");
        await page.mouse.move(target.x, target.y); await page.mouse.down(); await page.waitForTimeout(120); await page.mouse.up(); await page.waitForTimeout(250);
        const inside = await place();
        assert.ok(await frame.getByRole("button", { name: "셀 합치기" }).isVisible(), `${width}px: 표 도구가 보인다`);
        assert.deepEqual([inside.top, inside.toolbox], [outside.top, outside.toolbox], `${width}px: 표에 들어가도 문서 자리가 그대로`);
        assert.ok(outside.fits && inside.fits, `${width}px: 잘려 숨은 단추가 없다`);
        await page.keyboard.insertText("가"); await page.waitForTimeout(70);
        assert.match((await inspect(frame)).text, /앞문단\s+가칸하나\s+칸둘/, `${width}px: 누른 칸에 커서가 간다`);
        looks.add(`${outside.compact}→${inside.compact}/${inside.scroll}`);
      }
      assert.ok(looks.has("false→false/none") && looks.has("false→true/none") && looks.has("true→true/none") && looks.has("true→true/on"), `네 가지 모습을 모두 봤다: ${[...looks].join(", ")}`);
      await page.setViewportSize({ width: 1280, height: 1000 });
      await reset(); await page.waitForTimeout(150);
      console.log(`PASS ${name}: caret stays in the clicked cell at every window width / document does not shift`);

      // F5 블록 네 칸에만 적용하고, 선택을 유지한 채 다시 끈다.
      await click("칸하나");
      await key("F5"); await key("F5"); await key("ArrowRight"); await key("ArrowDown");
      await key(`${mod}+b`);
      assert.deepEqual((await inspect(frame)).cells.map((c) => c.bold), [true, true, true, true, false, false], "F5 블록의 모든 칸에 굵게");
      await key(`${mod}+b`);
      assert.ok((await inspect(frame)).cells.every((c) => !c.bold), "선택을 놓지 않고 굵게 해제");
      // F5 세 번째 단계: 표 전체.
      await key("F5");
      for (const [shortcut, prop] of [["b", "bold"], ["i", "italic"], ["u", "underline"]]) {
        await key(`${mod}+${shortcut}`);
        assert.ok((await inspect(frame)).cells.every((c) => c[prop]), `전체 칸 ${prop}`);
        await key(`${mod}+${shortcut}`);
        assert.ok((await inspect(frame)).cells.every((c) => !c[prop]), `전체 칸 ${prop} 해제`);
      }
      // 셀 편집에서 Esc: 표 개체 전체 선택에도 같은 서식 명령을 쓴다.
      await key("Escape"); await key("Escape");
      await key(`${mod}+b`);
      assert.ok((await inspect(frame)).cells.every((c) => c.bold), "표 개체 전체 선택에서 굵게");
      console.log(`PASS ${name}: F5 block / whole table Ctrl+B/I/U`);

      // 글에서 표 안까지 닿은 선택은 표 전체를 포함한다.
      for (const method of ["drag", "shift-click", "shift-arrow"]) {
        await reset();
        const first = await point("앞문단"), last = await point("칸여섯");
        if (method === "drag") {
          await page.mouse.move(first.x, first.y); await page.mouse.down();
          await page.mouse.move(last.x, last.y, { steps: 18 }); await page.mouse.up();
        } else {
          await page.mouse.click(first.x, first.y);
          if (method === "shift-click") { await page.keyboard.down("Shift"); await page.mouse.click(last.x, last.y); await page.keyboard.up("Shift"); }
          else { await key("End"); await key("Shift+ArrowDown"); }
        }
        assert.ok(await inner.locator(".selection-layer > div:visible").count(), `${method}: 선택이 보인다`);
        if (process.env.RHWP_TABLE_DEBUG) console.log(method, await frame.evaluate(() => window.__kodocsEditor.studio.getSelectionContext()));
        await key("Delete");
        const deleted = await inspect(frame);
        assert.equal(deleted.tables, 0, `${method}: 닿은 표를 통째로 지운다`);
        assert.ok(deleted.text.includes("뒷문단"), "선택 밖 글 보존");
        await key(`${mod}+z`);
        assert.equal((await inspect(frame)).tables, 1, "표째 지우기도 실행 취소");
      }
      console.log(`PASS ${name}: cross-table drag / Shift+click / Shift+arrow / Delete / undo`);

      for (const action of ["cut", "type", ...(name === "chromium" ? ["ime"] : [])]) {
        await reset();
        const first = await point("앞문단"), last = await point("칸여섯");
        await page.mouse.click(first.x, first.y);
        await page.keyboard.down("Shift"); await page.mouse.click(last.x, last.y); await page.keyboard.up("Shift");
        if (action === "cut") await key(`${mod}+x`);
        else if (action === "type") await page.keyboard.insertText("새글");
        else {
          const cdp = await page.context().newCDPSession(page);
          await cdp.send("Input.imeSetComposition", { text: "한", selectionStart: 1, selectionEnd: 1 });
          await cdp.send("Input.insertText", { text: "한글" });
          await cdp.detach();
        }
        await page.waitForTimeout(120);
        const changed = await inspect(frame);
        assert.equal(changed.tables, 0, `${action}: 표째 바꾸기`);
        assert.ok(changed.text.includes("뒷문단"));
        if (action !== "cut") assert.ok(changed.text.includes(action === "type" ? "새글" : "한글"));
      }
      console.log(`PASS ${name}: cross-table cut / typing${name === "chromium" ? ' / Hangul IME' : ''}`);

      // 공통 표 팝오버에서 studio의 표/셀 속성을 연다.
      await reset(); await click("칸셋");
      await frame.getByRole("button", { name: "표", exact: true }).click();
      await frame.getByRole("button", { name: "표/셀 속성…", exact: true }).click();
      const dialog = inner.locator(".tcp-dialog");
      await dialog.waitFor();
      await dialog.locator('.dialog-tab[data-tab="cell"]').click();
      await dialog.getByText("안 여백 지정", { exact: true }).click();
      await dialog.locator('.dialog-tab-panel[data-tab="cell"] .dialog-margin-grid input').nth(2).fill("2.5");
      await dialog.locator(".dialog-btn-primary").click();
      await page.waitForTimeout(150);
      const padded = await inspect(frame);
      assert.ok(Math.abs(padded.cells[2].top - 2.5 * 7200 / 25.4) <= 2, "칸 위 여백 저장");
      await key(`${mod}+z`);
      assert.ok(Math.abs((await inspect(frame)).cells[2].top - padded.cells[2].top) > 10, "칸 여백도 실행 취소");
      await reset(); await click("앞문단");
      await key("Shift+Enter");
      assert.equal((await inspect(frame)).lineBreaks, 1, "앱 메뉴의 줄 바꿈도 studio에 반영");
      console.log(`PASS ${name}: host table popover / studio dialog / saved margin / undo / line break`);

      // 한컴처럼 표 칸의 Ctrl+Enter는 아래에 줄을 넣고, 표 밖에서는 쪽 나누기 그대로다 (rhwp 패치 022).
      await reset(); await click("칸셋");
      await key(`${mod}+Enter`);
      const rowAdded = await inspect(frame);
      assert.equal(rowAdded.rows, 4, "표 안 Ctrl+Enter는 줄 추가");
      assert.equal(rowAdded.pageBreaks, 0, "표 안 Ctrl+Enter는 쪽을 나누지 않는다");
      assert.ok(rowAdded.text.includes("칸다섯"), "다른 줄 보존");
      await key(`${mod}+z`);
      assert.equal((await inspect(frame)).rows, 3, "줄 추가도 실행 취소");
      await click("앞문단");
      await key(`${mod}+Enter`);
      const paged = await inspect(frame);
      assert.equal(paged.pageBreaks, 1, "표 밖 Ctrl+Enter는 쪽 나누기");
      assert.equal(paged.rows, 3);
      console.log(`PASS ${name}: Ctrl+Enter adds a row inside a table / page break outside`);

      // 한컴처럼 넣은 줄은 커서가 있던 줄의 테두리를 이어받는다. 예전에는 아래 줄(실선)을 따라 이중선이 한 줄로 바뀌었다.
      await reset(doubled); await click("칸셋");
      const before = (await inspect(frame)).cells;
      assert.match(before[2].borders[1], /^DOUBLE/, "둘째 줄 아래 변은 이중선");
      assert.doesNotMatch(before[4].borders[1], /^DOUBLE/, "셋째 줄 아래 변은 이중선이 아니다");
      await key(`${mod}+Enter`);
      const inherited = (await inspect(frame)).cells;
      assert.equal(inherited.length, 8);
      assert.deepEqual(inherited.slice(4, 6).map((c) => c.borderFill), before.slice(2, 4).map((c) => c.borderFill), "아래에 넣은 줄은 지금 줄(이중선) 테두리");
      assert.deepEqual(inherited.slice(6, 8).map((c) => c.borderFill), before.slice(4, 6).map((c) => c.borderFill), "원래 아래 줄은 그대로");
      await key(`${mod}+z`);
      assert.equal((await inspect(frame)).rows, 3);
      console.log(`PASS ${name}: Ctrl+Enter row keeps the current row's double border`);

      // F5 없이 칸에서 Ctrl+방향키로 그 칸 크기를 바꾸고, 글 입력 자리는 그대로다.
      await reset(); await click("칸하나");
      const sized = (await inspect(frame)).cells;
      await key("Control+ArrowRight");
      const wider = (await inspect(frame)).cells;
      assert.ok(wider[0].width > sized[0].width, "Ctrl+→로 칸 너비가 늘어난다");
      await key("Control+ArrowDown");
      const taller = (await inspect(frame)).cells;
      assert.ok(taller[0].height > sized[0].height, "Ctrl+↓로 줄 높이가 늘어난다");
      await page.keyboard.insertText("Q");
      await page.waitForTimeout(120);
      assert.ok((await inspect(frame)).text.includes("Q칸하나") || (await inspect(frame)).text.includes("칸Q하나"), "크기를 바꾼 뒤에도 같은 칸에 입력");
      await key(`${mod}+z`); await key(`${mod}+z`); await key(`${mod}+z`);
      assert.equal((await inspect(frame)).cells[0].width, sized[0].width, "칸 크기 조절도 실행 취소");
      // 표 개체를 고른 상태의 Ctrl+방향키는 표 전체를 비율대로 키운다.
      await click("칸하나"); await key("Escape");
      const whole = (await inspect(frame)).cells;
      await key("Control+ArrowRight");
      const grown = (await inspect(frame)).cells;
      assert.ok(grown.every((c, i) => c.width > whole[i].width), "표 개체 Ctrl+→는 모든 칸을 넓힌다");
      console.log(`PASS ${name}: Ctrl+Arrow resizes the cell without F5 / the whole table when selected`);

      // F5 한 번 뒤 Shift+↓로 블록을 넓히고, 표/셀 속성에서 바꾼 항목만 고른 칸 모두에 준다.
      await reset(); await click("칸하나");
      await key("F5"); await key("Shift+ArrowDown");
      const beforeProps = (await inspect(frame)).cells;
      await frame.getByRole("button", { name: "표", exact: true }).click();
      await frame.getByRole("button", { name: "표/셀 속성…", exact: true }).click();
      const props = inner.locator(".tcp-dialog");
      await props.waitFor();
      await props.locator('.dialog-tab[data-tab="cell"]').click();
      await props.getByText("안 여백 지정", { exact: true }).click();
      await props.locator('.dialog-tab-panel[data-tab="cell"] .dialog-margin-grid input').nth(2).fill("3");
      await props.locator(".dialog-btn-primary").click();
      await page.waitForTimeout(150);
      const multi = (await inspect(frame)).cells;
      const mm3 = 3 * 7200 / 25.4;
      assert.ok(Math.abs(multi[0].top - mm3) <= 2 && Math.abs(multi[2].top - mm3) <= 2, "블록의 두 칸 모두 위 여백");
      assert.equal(multi[1].top, beforeProps[1].top, "블록 밖 칸은 그대로");
      assert.equal(multi[4].top, beforeProps[4].top, "블록 밖 아래 칸도 그대로");
      await key(`${mod}+z`);
      const restored = (await inspect(frame)).cells;
      assert.ok(restored[0].top === beforeProps[0].top && restored[2].top === beforeProps[2].top, "여러 칸 속성도 한 번에 실행 취소");
      console.log(`PASS ${name}: F5 then Shift+Arrow extends / cell properties apply to every selected cell / undo`);

      // 셀 모드 표/셀 속성에도 테두리·배경 탭이 있고, 칸의 지금 선 굵기로 열린다 (rhwp 패치 032).
      const openCellProps = async () => {
        await frame.getByRole("button", { name: "표", exact: true }).click();
        await frame.getByRole("button", { name: "표/셀 속성…", exact: true }).click();
        const tcp = inner.locator(".tcp-dialog");
        await tcp.waitFor();
        await tcp.locator('.dialog-tab[data-tab="border"]').click();
        return tcp;
      };
      await reset(); await click("칸넷");
      const plain = (await inspect(frame)).cells;
      let tcp = await openCellProps();
      assert.equal(await tcp.locator('.dialog-tab[data-tab="background"]').count(), 1, "셀 모드에도 배경 탭");
      const borderPanel = tcp.locator('.dialog-tab-panel[data-tab="border"]');
      const widthSelect = borderPanel.locator("select").first();
      assert.equal(await widthSelect.inputValue(), "1", "칸의 0.12mm 선으로 연다");
      for (const side of ["위", "아래", "왼쪽", "오른쪽", "모두"]) {
        assert.equal(await borderPanel.getByRole("button", { name: side, exact: true }).getAttribute("aria-pressed"), "true", `${side} 단추가 눌려 보인다`);
      }
      await tcp.locator(".dialog-btn-primary").click();
      await page.waitForTimeout(150);
      assert.deepEqual((await inspect(frame)).cells.map((c) => c.borderFill), plain.map((c) => c.borderFill), "아무것도 안 바꾸면 테두리 그대로");
      tcp = await openCellProps();
      await widthSelect.selectOption({ label: "0.5mm" });
      await tcp.locator(".dialog-btn-primary").click();
      await page.waitForTimeout(150);
      const thickBytes = await frame.evaluate(async () => Array.from(await window.__kodocsEditor.toBytes()));
      const thick = (await inspect(frame)).cells;
      assert.deepEqual(thick[3].borders, ["SOLID 0.5 mm", "SOLID 0.5 mm", "SOLID 0.5 mm", "SOLID 0.5 mm"], "고른 칸 네 변이 0.5mm");
      assert.equal(thick[0].borders[0], plain[0].borders[0], "다른 칸의 바깥 변은 그대로");
      assert.equal(thick[3].face, plain[3].face, "배경은 그대로");
      await key(`${mod}+z`);
      assert.deepEqual((await inspect(frame)).cells.map((c) => c.borders), plain.map((c) => c.borders), "테두리 굵기도 실행 취소 한 번에");
      await frame.evaluate((bytes) => window.__kodocsEditor.studio.loadFile(new Uint8Array(bytes), "표 점검.hwpx", { skipUnsavedGuard: true, suppressDialogs: true }), thickBytes);
      await inner.locator(".document-page-canvas").first().waitFor();
      await page.waitForTimeout(120);
      assert.deepEqual((await inspect(frame)).cells[3].borders, thick[3].borders, "저장했다 다시 열어도 0.5mm");
      await click("칸넷");
      tcp = await openCellProps();
      assert.equal(await widthSelect.inputValue(), "7", "다시 연 칸은 0.5mm로 열린다");
      await key("Escape");
      await tcp.waitFor({ state: "hidden" });
      // F5 블록: 배경 탭에서 고른 면색이 블록의 두 칸 모두에 들어가고, 칸마다의 테두리는 그대로다.
      await reset(); await click("칸셋");
      await key("F5"); await key("Shift+ArrowRight");
      tcp = await openCellProps();
      await tcp.locator('.dialog-tab[data-tab="background"]').click();
      await tcp.locator('.dialog-tab-panel[data-tab="background"] input[type=color]').first().fill("#ffff99");
      await tcp.locator(".dialog-btn-primary").click();
      await page.waitForTimeout(150);
      const filled = (await inspect(frame)).cells;
      assert.deepEqual(filled.map((c) => c.face.toUpperCase()), [plain[0].face, plain[1].face, "#FFFF99", "#FFFF99", plain[4].face, plain[5].face].map((f) => f.toUpperCase()), "블록의 두 칸에만 배경");
      assert.deepEqual(filled.map((c) => c.borders), plain.map((c) => c.borders), "배경만 바꾸면 테두리 그대로");
      await key(`${mod}+z`);
      assert.deepEqual((await inspect(frame)).cells.map((c) => c.face), plain.map((c) => c.face), "블록 배경도 실행 취소 한 번에");
      console.log(`PASS ${name}: cell-mode border/background tabs / current width / save-reopen / one undo / F5 block background`);

      // 한컴 표 단축키 (rhwp 패치 027): Ctrl+Backspace 줄 지우기, F5 블록 글자 키, 블록 정렬.
      await reset(); await click("칸셋");
      await key("Control+Backspace");
      const rowGone = await inspect(frame);
      assert.equal(rowGone.rows, 2, "Ctrl+Backspace는 지금 줄을 지운다");
      assert.ok(!rowGone.text.includes("칸셋") && !rowGone.text.includes("칸넷") && rowGone.text.includes("칸다섯"), "그 줄만 지운다");
      await page.keyboard.insertText("R");
      await page.waitForTimeout(120);
      assert.ok((await inspect(frame)).text.includes("R칸다섯"), "지운 뒤 커서는 아래 줄 같은 칸");
      await key(`${mod}+z`); await key(`${mod}+z`);
      assert.equal((await inspect(frame)).rows, 3, "줄 지우기도 실행 취소");
      await click("칸하나");
      await key("F5"); await key("F5"); await key("ArrowDown");
      await key("Control+Backspace");
      assert.equal((await inspect(frame)).rows, 1, "F5 블록의 Ctrl+Backspace는 고른 줄 모두");
      await key(`${mod}+z`);
      await click("앞문단"); await key("Control+Backspace");
      const word = await inspect(frame);
      assert.equal(word.rows, 3, "표 밖 Ctrl+Backspace는 단어 지우기 그대로");

      await reset(); await click("칸하나");
      await key("F5"); await key("F5"); await key("ArrowRight"); await key("ArrowDown");
      await key("Control+Shift+C");
      const centered = (await inspect(frame)).cells;
      assert.deepEqual(centered.map((c) => c.align), ["CENTER", "CENTER", "CENTER", "CENTER", centered[4].align, centered[5].align], "F5 블록 Ctrl+Shift+C는 고른 칸 모두 가운데");
      assert.notEqual(centered[4].align, "CENTER", "블록 밖은 그대로");
      await key("Control+Shift+R");
      assert.equal((await inspect(frame)).cells[3].align, "RIGHT", "블록을 유지해 이어서 오른쪽 정렬");
      const border = inner.locator(".dialog-wrap", { hasText: "셀 테두리/배경" });
      for (const letter of ["l", "c"]) {
        await key(letter);
        await border.waitFor();
        // 패치 032: 칸의 지금 굵기(0.12mm)로 열고, 변 단추에 이름과 눌림 상태가 있다. 같은 선이 있는 변을 다시 누르면 선을 없앤다.
        assert.equal(await border.locator("select").first().inputValue(), "1", `${letter}: 칸의 0.12mm 선으로 연다`);
        const right = border.getByRole("button", { name: "오른쪽", exact: true });
        assert.equal(await right.getAttribute("aria-pressed"), "true", `${letter}: 선이 있는 변은 눌려 보인다`);
        await right.click();
        assert.equal(await right.getAttribute("aria-pressed"), "false", `${letter}: 다시 누르면 선을 없앤다`);
        await key("Escape");
        await border.waitFor({ state: "hidden" });
      }
      assert.equal((await inspect(frame)).text.includes("l") || (await inspect(frame)).text.includes("c"), false, "글자 키는 칸에 입력되지 않는다");
      await key("p");
      await inner.locator(".tcp-dialog").waitFor();
      await key("Escape");
      await inner.locator(".tcp-dialog").waitFor({ state: "hidden" });

      await reset(); await click("칸하나");
      await key("Control+ArrowRight"); await key("Control+ArrowRight"); await key("Control+ArrowRight");
      await key("Control+ArrowDown"); await key("Control+ArrowDown");
      await key("F5"); await key("F5"); await key("ArrowRight"); await key("ArrowDown"); await key("ArrowDown");
      await key("w");
      const even = (await inspect(frame)).cells;
      assert.ok(Math.abs(even[0].width - even[1].width) <= 1, "W: 칸 너비를 같게");
      await key("h");
      const level = (await inspect(frame)).cells;
      assert.ok(level[0].height === level[2].height && level[2].height === level[4].height, "H: 줄 높이를 같게");
      console.log(`PASS ${name}: Ctrl+Backspace row delete / F5 block Ctrl+Shift+C·R / L·C·P dialogs / W·H equalize`);

      // AI가 다시 연 문서도 단축키로 되돌리고, 새 글을 쓰면 다시 실행을 버린다.
      await reset();
      await frame.evaluate(() => window.__kodocsEditor.runAi("replace_text", { find: "앞문단", replace: "AI수정" }));
      await click("AI수정");
      await key(`${mod}+z`);
      const undone = await inspect(frame);
      assert.ok(undone.text.includes("앞문단") && !undone.text.includes("AI수정"), "Ctrl+Z로 AI 수정 전 문서 복구");
      await click("앞문단");
      await page.keyboard.insertText("직접쓴글");
      await key(`${mod}+Shift+z`);
      const retyped = await inspect(frame);
      assert.ok(retyped.text.includes("직접쓴글") && !retyped.text.includes("AI수정"), "새로 쓴 뒤에는 앞선 AI 수정을 다시 실행하지 않는다");
      assert.deepEqual(errors, []);
      console.log(`PASS ${name}: AI snapshot Ctrl+Z / discard redo after typing`);
    } catch (error) {
      await page.screenshot({ path: path.join(snapshots, `${name}-failure.png`) }).catch(() => {});
      console.error(`FAIL ${name}: ${error.message}`);
      process.exitCode = 1;
    } finally { await browser.close(); }
  }
} finally { await server.close(); fs.rmSync(temp, { recursive: true, force: true }); }
