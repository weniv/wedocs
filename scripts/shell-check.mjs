// 공통 막대의 실제 편집·커서 상태·팝오버를 검사하고 합성 문서 화면을 남긴다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { preview } from "vite";
import { chromium, firefox, webkit } from "playwright";
import { documentWithField, sampleDocument } from "../tests/helpers.mjs";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { firstTextCharPr, paragraphText } from "../desktop/hwpx/text.js";
import { createBlankDocument } from "../desktop/docx/blank.js";
import { fillBlankDocument } from "../desktop/docx/ops.js";
import { elements, findAll, parseXml, serializeNode } from "../desktop/common/xml.js";
import { PASTE_SAMPLES } from "../tests/fixtures/paste-samples.mjs";
import { DocxDocument } from "../desktop/docx/package.js";
import { waitDocument } from "./rhwp-test-utils.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-shell-"));
const shots = path.join(root, "scratch/shell-shots");
fs.mkdirSync(shots, { recursive: true });
const markdown = "# AI와 함께 쓰는 문서\n\n2026년 가을 · 문서 작업 안내\n\n문서의 내용에 집중하세요. AI가 고친 부분은 화면에서 바로 확인할 수 있어요.\n\n## 이번 주 작업\n\n| 할 일 | 진행 상태 |\n| --- | --- |\n| 문서 초안 정리 | 검토 중 |\n| 회의 내용 반영 | 준비됨 |\n| 최종 문서 확인 | 예정 |\n\n필요한 도구는 가까이에, 나머지는 더보기에 담았어요.";
const source = sampleDocument(markdown).toBytes();
const hwpxFile = path.join(temp, "문서 작업 안내.hwpx");
fs.writeFileSync(hwpxFile, source);
const word = createBlankDocument({ title: "함께 쓰는 Word 문서" });
fillBlankDocument(word, markdown);
const docxFile = path.join(temp, "함께 쓰는 문서.docx");
fs.writeFileSync(docxFile, word.toBytes());
const fieldFiles = [path.join(temp, "누름틀 신청서.hwpx"), path.join(temp, "콘텐츠 컨트롤.docx")];
// 누름틀 하나와, 창에 보이면 안 되는 하이퍼링크 필드 하나 (검토 11번)
const fieldHwpx = documentWithField();
fieldHwpx.sections[0].xml.root.children.push(parseXml('<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">'
  + '<hp:run charPrIDRef="0"><hp:ctrl><hp:fieldBegin id="901" type="HYPERLINK" name="" editable="0" dirty="0" zorder="-1" fieldid="902" metaTag="">'
  + '<hp:parameters cnt="1" name=""><hp:stringParam name="Command">https://example.invalid/;1;0;0;</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl><hp:t>링크</hp:t></hp:run>'
  + '<hp:run charPrIDRef="0"><hp:ctrl><hp:fieldEnd beginIDRef="901" fieldid="902"/></hp:ctrl><hp:t/></hp:run></hp:p>').root);
fs.writeFileSync(fieldFiles[0], fieldHwpx.toBytes());
// 글 콘텐츠 컨트롤이 든 Word 표본에, 두 문단짜리 서식 있는 텍스트 컨트롤을 더한다 (검토 6번)
const fieldDocx = DocxDocument.load(fs.readFileSync(fileURLToPath(new URL("../tests/fixtures/word-sample.docx", import.meta.url))));
const sectAt = fieldDocx.body.children.findIndex((node) => node.name === "w:sectPr");
fieldDocx.body.children.splice(sectAt < 0 ? fieldDocx.body.children.length : sectAt, 0, parseXml('<w:sdt xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:sdtPr><w:alias w:val="여러 문단 칸"/><w:id w:val="771"/></w:sdtPr>'
  + '<w:sdtContent><w:p><w:r><w:t>첫 문단</w:t></w:r></w:p><w:p><w:r><w:t>둘째 문단</w:t></w:r></w:p></w:sdtContent></w:sdt>').root);
fs.writeFileSync(fieldFiles[1], fieldDocx.toBytes());
const styledFile = path.join(temp, "표 스타일 문서.docx");
fs.copyFileSync(fileURLToPath(new URL("../tests/fixtures/word-styled-table.docx", import.meta.url)), styledFile);
const server = await preview({ configFile: path.join(root, "web/vite.config.js"), preview: { host: "127.0.0.1", port: 0, open: false } });
const url = `http://127.0.0.1:${server.httpServer.address().port}`;
const report = { checker: "simple-shell", startedAt: new Date().toISOString(), cases: [] };
const activeFrame = async (page) => (await page.locator("iframe.is-active").elementHandle()).contentFrame();
const inspect = async (frame) => {
  const doc = HwpxDocument.load(new Uint8Array(await frame.evaluate(async () => Array.from(await window.__kodocsEditor.toBytes()))));
  const paragraphs = elements(doc.sections[0].xml.root, "hp:p");
  const first = paragraphs.find((p) => paragraphText(p).trim()) || paragraphs[0];
  const char = doc.header.charPr(firstTextCharPr(first));
  return { char, font: doc.header.fontsOf(char).hangul, style: Number(first.attrs.styleIDRef),
    para: doc.header.paraPr(first.attrs.paraPrIDRef), tables: findAll(doc.sections[0].xml.root, "hp:tbl") };
};

try {
  for (const browserName of (option("browser") || "chromium,firefox,webkit").split(",")) {
    const browser = await { chromium, firefox, webkit }[browserName].launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() => { window.showOpenFilePicker = undefined; window.showSaveFilePicker = undefined; });
    await page.addInitScript(() => {
      let api;
      const listeners = new Map();
      Object.defineProperty(window, "kodocs", { configurable: true, get: () => api, set(value) {
        api = value;
        const original = api.on;
        api.on = (event, listener) => {
          if (!listeners.has(event)) listeners.set(event, new Set());
          listeners.get(event).add(listener);
          const off = original(event, listener);
          return () => { listeners.get(event).delete(listener); off(); };
        };
      } });
      window.__shellEvent = (event, payload) => { for (const listener of listeners.get(event) || []) listener(payload); };
    });
    // 테스트는 로컬 정적 파일만 받는다. 접속 통계도 로컬 응답으로 끝낸다.
    await page.route("**/*", (route) => {
      const requested = new URL(route.request().url());
      if (requested.origin === url) return route.continue();
      if (requested.hostname === "dev.wenivops.co.kr") return route.fulfill({ status: 200, body: "{}" });
      return route.abort();
    });
    let frame;
    const check = async (name, run) => {
      try { await run(); report.cases.push({ browser: browserName, name, passed: true }); console.log(`PASS ${browserName}: ${name}`); }
      catch (error) { report.cases.push({ browser: browserName, name, passed: false, error: error.message }); throw error; }
    };
    const shot = async (name) => {
      if (browserName !== "chromium") return;
      await frame.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: path.join(shots, (option("shots-prefix") || "") + name), animations: "disabled", caret: "initial" });
    };
    const selectFirst = () => frame.evaluate(async () => {
      await window.__kodocsEditor.studio.focusTarget({ kind: "body_paragraph", section: 0, paragraph: 0, charOffset: 0, length: 12 });
    });
    const open = async (file) => {
      frame = await activeFrame(page);
      const chooser = page.waitForEvent("filechooser");
      await frame.evaluate(() => void window.kodocs.openDialog());
      await (await chooser).setFiles(file);
      await page.waitForFunction((name) => document.title.includes(name) && !!document.querySelector("iframe.is-active")?.contentWindow?.__kodocsEditor, path.basename(file), { timeout: 120000 });
      frame = await activeFrame(page);
      await waitDocument(frame);
      await frame.getByRole("button", { name: "굵게 (Ctrl+B)", exact: true }).waitFor();
    };
    try {
      await page.goto(url);
      await page.waitForFunction(() => !!document.querySelector("iframe.is-active")?.contentWindow?.kodocs);
      await open(hwpxFile);
      const inner = await (await frame.locator(".rhwp-mount iframe").elementHandle()).contentFrame();
      await check("HWPX chrome·눈금자 숨김 / 공통 막대 하나 / 메뉴 열 개 (한글 차례 + AI)", async () => {
        assert.deepEqual(await page.locator(".menubar-menus .menubar-item").allTextContents(), ["파일", "편집", "보기", "입력", "서식", "쪽", "표", "도구", "AI", "도움말"]);
        for (const selector of ["#studio-header", "#icon-toolbar", "#style-bar", "#status-bar", "#h-ruler", "#v-ruler", "#ruler-corner"]) assert.equal(await inner.locator(selector).isVisible(), false, selector);
        // 1.4.0부터 막대는 둘: 한글의 기본 도구 상자(큰 아이콘 줄)와 서식 도구 상자(문서 도구)
        assert.deepEqual(await frame.getByRole("toolbar").evaluateAll((items) => items.map((item) => item.getAttribute("aria-label"))), ["기본 도구 상자", "문서 도구"]);
        assert.equal(await frame.locator(".rhwp-host-toolbar").count(), 0);
        assert.match(await inner.title(), /wedocs 한글 문서/);
        assert.match(await frame.locator(".status-pages").textContent(), /쪽 1\/\d+/);
        await shot("01-hwpx.png");
      });
      await check("공통 굵게 단추의 저장 결과와 눌림 상태 / Ctrl+B 유지", async () => {
        await selectFirst();
        const before = !!(await inspect(frame)).char.bold;
        await frame.getByRole("button", { name: "굵게 (Ctrl+B)", exact: true }).click();
        assert.equal(!!(await inspect(frame)).char.bold, !before);
        await frame.waitForFunction((value) => document.querySelector('[aria-label="굵게 (Ctrl+B)"]').getAttribute("aria-pressed") === String(value), !before);
        await frame.evaluate(() => window.__kodocsEditor.focus());
        await page.keyboard.press(process.platform === "darwin" ? "Meta+b" : "Control+b");
        assert.equal(!!(await inspect(frame)).char.bold, before);
      });
      await check("정렬 단추(넓은 창)·정렬 팝오버(좁은 창)의 저장 결과와 선택 표시", async () => {
        // 1.4.0: 넓은 창에서는 한글의 서식 도구 상자처럼 정렬 넷이 바로 보인다
        const buttons = frame.locator(".tb-align-buttons");
        await buttons.getByRole("button", { name: "가운데 정렬", exact: true }).click();
        assert.equal((await inspect(frame)).para.align, "CENTER");
        await frame.waitForFunction(() => document.querySelector('.tb-align-buttons [aria-label="가운데 정렬"]')?.getAttribute("aria-pressed") === "true");
        await buttons.getByRole("button", { name: "오른쪽 정렬", exact: true }).click();
        assert.equal((await inspect(frame)).para.align, "RIGHT");
        // 좁은 창에서는 정렬▾ 하나로 접힌다
        await page.setViewportSize({ width: 1000, height: 1000 });
        await frame.waitForFunction(() => getComputedStyle(document.querySelector(".tb-align-buttons")).display === "none");
        await frame.getByRole("button", { name: "정렬", exact: true }).click();
        await frame.locator(".tb-align-menu").getByRole("button", { name: "가운데 정렬", exact: true }).click();
        assert.equal((await inspect(frame)).para.align, "CENTER");
        await frame.getByRole("button", { name: "정렬", exact: true }).click();
        await frame.waitForFunction(() => document.querySelector('.tb-align-menu [aria-pressed="true"]')?.textContent.includes("가운데"));
        await page.keyboard.press("Escape");
        await page.setViewportSize({ width: 1440, height: 1000 });
      });
      await check("더보기의 글꼴·크기·줄 간격·색·형광펜 / 포커스·Esc", async () => {
        await selectFirst();
        await frame.getByRole("button", { name: "더보기", exact: true }).click();
        await frame.locator(".tb-more-menu").getByLabel("글꼴", { exact: true }).selectOption("맑은 고딕");
        await frame.locator(".tb-more-menu").getByLabel("글자 크기 (pt)", { exact: true }).selectOption("24");
        await frame.locator(".tb-more-menu").getByLabel("줄 간격 (%)", { exact: true }).selectOption("180");
        assert.equal((await inspect(frame)).char.size, 24);
        assert.equal((await inspect(frame)).font, "맑은 고딕");
        assert.equal((await inspect(frame)).para.lineSpacing.value, 180);
        await frame.waitForFunction(() => window.__kodocsEditor.look.font === "맑은 고딕" && window.__kodocsEditor.look.size === 24);
        await shot("04-more.png");
        await page.keyboard.press("Escape");
        assert.equal(await frame.getByRole("dialog", { name: "더보기", exact: true }).count(), 0);
        assert.equal(await frame.evaluate(() => document.activeElement?.getAttribute("aria-label")), "더보기");
        await frame.getByLabel("글자 색", { exact: true }).fill("#2e6ff2");
        await frame.getByRole("button", { name: "형광펜", exact: true }).click();
        assert.equal((await inspect(frame)).char.textColor.toLowerCase(), "#2e6ff2");
        assert.ok((await inspect(frame)).char.shadeColor);
      });
      await check("더보기의 취소선·첨자·목록·들여쓰기 / 저장 후 유지", async () => {
        await selectFirst();
        await frame.getByRole("button", { name: "더보기", exact: true }).click();
        await frame.locator(".tb-more-menu").getByRole("button", { name: "취소선", exact: true }).click();
        assert.ok((await inspect(frame)).char.strike);
        await frame.getByRole("button", { name: "위 첨자", exact: true }).click();
        assert.equal((await inspect(frame)).char.supscript, true);
        await frame.getByRole("button", { name: "아래 첨자", exact: true }).click();
        assert.equal((await inspect(frame)).char.subscript, true);
        assert.equal((await inspect(frame)).char.supscript, false);
        await frame.getByRole("button", { name: "아래 첨자", exact: true }).click();
        await frame.locator(".tb-more-menu").getByRole("button", { name: "취소선", exact: true }).click();
        await frame.locator(".tb-more-menu").getByRole("button", { name: "글머리표 목록", exact: true }).click();
        assert.equal((await inspect(frame)).para.heading.type, "BULLET");
        await frame.locator(".tb-more-menu").getByRole("button", { name: "번호 목록", exact: true }).click();
        assert.equal((await inspect(frame)).para.heading.type, "NUMBER");
        await frame.locator(".tb-more-menu").getByRole("button", { name: "번호 목록", exact: true }).click();
        await page.keyboard.press("Escape");
        // 주 막대의 목록 단추도 같은 명령이다
        await frame.locator(".tb-fold-list").getByRole("button", { name: "글머리표 목록", exact: true }).click();
        assert.equal((await inspect(frame)).para.heading.type, "BULLET");
        await frame.locator(".tb-fold-list").getByRole("button", { name: "글머리표 목록", exact: true }).click();
        await frame.getByRole("button", { name: "더보기", exact: true }).click();
        const before = (await inspect(frame)).para.left;
        await frame.getByRole("button", { name: "들여쓰기", exact: true }).click();
        assert.ok((await inspect(frame)).para.left > before);
        await frame.getByRole("button", { name: "내어쓰기", exact: true }).click();
        assert.equal((await inspect(frame)).para.left, before);
        await page.keyboard.press("Escape");
      });
      await check("표 크기 고르기 / 실제 표 삽입 / 표 안 팝오버 / 속성 창", async () => {
        await frame.evaluate(async () => { const e = window.__kodocsEditor; await e.studio.loadFile(new Uint8Array(await e.toBytes()), "문서 작업 안내.hwpx", { skipUnsavedGuard: true, suppressDialogs: true }); await e.focus(); });
        await page.keyboard.press(process.platform === "darwin" ? "Meta+End" : "Control+End");
        const before = (await inspect(frame)).tables.length;
        await frame.getByRole("button", { name: "표", exact: true }).click();
        await frame.getByRole("button", { name: "2줄 3칸 표", exact: true }).click();
        const tables = (await inspect(frame)).tables;
        assert.equal(tables.length, before + 1);
        assert.equal(tables.at(-1).attrs.rowCnt, "2");
        assert.equal(tables.at(-1).attrs.colCnt, "3");
        await frame.waitForFunction(() => window.__kodocsEditor.look.inTable);
        await frame.evaluate(async () => { const e = window.__kodocsEditor; await e.studio.kodocs("restoreView", { top: 0, left: 0 }); await e.focus(); });
        await shot("03-table.png");
        await frame.getByRole("button", { name: "표", exact: true }).click();
        assert.equal(await frame.getByRole("button", { name: "아래에 줄 넣기", exact: true }).isVisible(), true);
        await shot("08-table-tools.png");
        await frame.getByRole("button", { name: "아래에 줄 넣기", exact: true }).click();
        assert.equal((await inspect(frame)).tables.at(-1).attrs.rowCnt, "3");
        await frame.getByRole("button", { name: "표", exact: true }).click();
        await frame.getByRole("button", { name: "표/셀 속성…", exact: true }).click();
        await inner.locator(".tcp-dialog").waitFor();
        assert.ok((await inner.locator(".dialog-wrap").first().evaluate((el) => getComputedStyle(el).fontFamily)).includes("Pretendard"));
        await shot("06-table-dialog.png");
        await inner.locator(".tcp-dialog .dialog-close").click();
      });
      await check("커서 이동으로 서식 상태 갱신 / 확대 100% / AI 상태 세 가지", async () => {
        await frame.evaluate(() => window.__kodocsEditor.focus());
        await page.keyboard.press(process.platform === "darwin" ? "Meta+Home" : "Control+Home");
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowDown");
        await frame.evaluate(() => window.__kodocsEditor.command("zoom:in"));
        await frame.waitForFunction(() => window.__kodocsEditor.look.size !== 24 && window.__kodocsEditor.look.zoom !== 100);
        await frame.locator(".status-zoom").click();
        await frame.waitForFunction(() => window.__kodocsEditor.look.zoom === 100);
        assert.equal(await frame.locator(".tb-ai").getAttribute("data-state"), "disconnected");
        await frame.evaluate(() => window.__shellEvent("ai:settings", { aiConnected: true }));
        await frame.waitForFunction(() => document.querySelector(".tb-ai").dataset.state === "connected");
        await frame.evaluate(() => window.__shellEvent("ai:activity", { method: "apply", command: "replace_text" }));
        await frame.waitForFunction(() => document.querySelector(".tb-ai").dataset.state === "busy");
        await frame.waitForFunction(() => document.querySelector(".tb-ai").dataset.state === "connected");
        await frame.getByRole("button", { name: "AI 활동", exact: true }).click();
        assert.equal(await frame.locator(".ai-panel").isVisible(), true);
        await shot("05-ai-panel.png");
        await frame.getByRole("button", { name: "AI 활동", exact: true }).click();
      });
      await check("오른쪽 클릭 메뉴의 글꼴·항목·아이콘", async () => {
        await inner.locator(".document-page-canvas").first().click({ button: "right", position: { x: 170, y: 170 } });
        const menu = inner.locator(".context-menu");
        await menu.waitFor();
        assert.ok((await menu.evaluate((el) => getComputedStyle(el).fontFamily)).includes("Pretendard"));
        const allowed = ["edit:cut", "edit:copy", "edit:paste", "format:char-shape", "format:para-shape", "format:object-properties", "insert:picture-props", "insert:picture-delete", "table:insert-row-col", "table:delete-row-col",
          "table:insert-row-above", "table:insert-row-below", "table:insert-col-left", "table:insert-col-right", "table:delete-row", "table:delete-col", "table:delete", "table:cell-merge", "table:cell-split", "table:cell-props",
          // 1.3.0 (패치 031): 모양 복사·붙이기, 문단 번호 모양, 셀 테두리/배경·높이/너비 같게
          "edit:format-copy", "edit:format-paste", "format:para-num-shape", "table:border-each", "table:border-one", "table:cell-height-equal", "table:cell-width-equal"];
        const commands = await menu.locator("[data-cmd]").evaluateAll((items) => items.map((item) => item.dataset.cmd));
        assert.ok(commands.length > 0 && commands.every((command) => allowed.includes(command)));
        assert.equal(await menu.locator(".md-icon:visible").count(), 0);
        await shot("07-context-menu.png");
        await page.keyboard.press("Escape");
        const point = await frame.evaluate(async () => {
          const xml = new DOMParser().parseFromString(await window.__kodocsEditor.studio.getPageSvg(0), "image/svg+xml");
          const nodes = [...xml.querySelectorAll("text")];
          const clean = (text) => text.replace(/\s+/g, "");
          const at = nodes.map((node) => clean(node.textContent)).join("").indexOf("문서초안정리");
          if (at < 0) throw new Error("표 안 시험 글을 찾지 못했어요.");
          let count = 0;
          for (const node of nodes) {
            if (count + clean(node.textContent).length > at) return { x: Number(node.getAttribute("x")) + 2,
              y: Number(node.getAttribute("y")) - Number(node.getAttribute("font-size")) / 2, width: Number(xml.documentElement.getAttribute("width")) };
            count += clean(node.textContent).length;
          }
        });
        const canvas = await inner.locator(".document-page-canvas").first().boundingBox();
        const scale = canvas.width / point.width;
        await page.mouse.click(canvas.x + point.x * scale, canvas.y + point.y * scale, { button: "right" });
        await menu.waitFor();
        assert.equal(await menu.locator('[data-cmd="table:insert-row-col"]').count(), 1);
        assert.equal(await menu.locator('[data-cmd="table:delete-row-col"]').count(), 1);
        assert.equal(await menu.locator('[data-cmd="table:cell-props"]').count(), 1);
        await page.keyboard.press("Escape");
      });
      await check("더보기의 쪽 나누기 / 현재·전체 쪽 갱신", async () => {
        await frame.evaluate(() => window.__kodocsEditor.focus());
        await page.keyboard.press(process.platform === "darwin" ? "Meta+End" : "Control+End");
        await page.keyboard.press("ArrowDown");
        await frame.getByRole("button", { name: "더보기", exact: true }).click();
        await frame.locator(".tb-more-menu").getByRole("button", { name: "쪽 나누기", exact: true }).click();
        await frame.waitForFunction(() => window.__kodocsEditor.look.pageCount > 1 && window.__kodocsEditor.look.currentPage > 1
          && /쪽 [2-9]\/[2-9]/.test(document.querySelector(".status-pages")?.textContent || ""));
        assert.match(await frame.locator(".status-pages").textContent(), /쪽 [2-9]\/[2-9]/);
      });
      await check("DOCX 공통 막대·더보기·표 도구", async () => {
        await open(docxFile);
        assert.equal(await frame.locator(".rhwp-mount").count(), 0);
        // 1.4.0부터 막대는 둘: 한글의 기본 도구 상자(큰 아이콘 줄)와 서식 도구 상자(문서 도구)
        assert.deepEqual(await frame.getByRole("toolbar").evaluateAll((items) => items.map((item) => item.getAttribute("aria-label"))), ["기본 도구 상자", "문서 도구"]);
        await shot("02-docx.png");
        await frame.getByRole("button", { name: "더보기", exact: true }).click();
        assert.equal(await frame.locator(".tb-more-menu").getByLabel("글꼴", { exact: true }).isVisible(), true);
        assert.equal(await frame.getByRole("button", { name: "인쇄…", exact: true }).isVisible(), true);
        await page.keyboard.press("Escape");
      });
      await check("DOCX 주 막대의 스타일·글꼴·크기 상자와 Word 정렬 키", async () => {
        const bar = frame.locator(".tb-selects");
        for (const label of ["문단 스타일", "글꼴", "글자 크기 (pt)"]) assert.equal(await bar.getByLabel(label, { exact: true }).isVisible(), true, label);
        const first = frame.locator(".kodocs-editor p").filter({ hasText: /\S/ }).first();
        await first.click(); await page.keyboard.press("Home"); await page.keyboard.press("Shift+End");
        await bar.getByLabel("글자 크기 (pt)", { exact: true }).selectOption("20");
        await frame.waitForFunction(() => document.activeElement?.closest(".kodocs-editor"));
        await first.click();
        for (const [key, align] of [["Control+e", "center"], ["Control+r", "right"], ["Control+l", "left"], ["Control+j", "justify"]]) {
          await page.keyboard.press(key);
          assert.equal(await first.evaluate((el) => getComputedStyle(el).textAlign), align, key);
        }
      });
      await check("DOCX 붙여넣기 서식·표 마지막 칸 Tab·오른쪽 클릭 메뉴·문단 모양/셀 테두리 창 / 저장 결과", async () => {
        const saved = async () => DocxDocument.load(new Uint8Array(await frame.evaluate(async () => Array.from(await window.__kodocsEditor.toBytes()))));
        // 누르는 자리는 쪽 나누기 다시 재기로 표 안에 떨어질 수 있다(표 안에 붙이면 칸 붙여넣기가 된다). 커서를 문서 끝에 바로 둔다
        const toEnd = () => frame.evaluate(() => { const v = window.__kodocsEditor.view; v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.atEnd(v.state.doc))); v.focus(); });
        await toEnd(); await page.keyboard.press("Enter");
        // 웹·Word에서 복사한 HTML (같은 편집기 안 복사가 아닌 것)
        await frame.evaluate(() => window.__kodocsEditor.view.pasteHTML('<p><b>굵게붙임</b> <span style="color:#ff0000">빨강붙임</span></p><ul><li>목록붙임</li></ul><table border="1"><tr><td>가</td><td style="background:#ffff00">나</td></tr></table>'));
        // 쪽 나누기를 다시 잰 뒤에 누른다 (붙인 내용으로 아래 자리가 움직인다)
        const settled = () => frame.waitForFunction(() => document.querySelector(".kodocs-editor")?.dataset.paginationPending === "false");
        await settled();
        let doc = await saved();
        const body = serializeNode(doc.body);
        assert.match(body, /<w:b\/>.*?굵게붙임/s, "굵게");
        assert.match(body, /<w:color w:val="FF0000"\/>.*?빨강붙임/s, "글자 색");
        assert.match(body, /• 목록붙임/, "글머리표");
        const pasted = findAll(doc.body, "w:tbl").at(-1);
        assert.match(serializeNode(pasted), /<w:tcBorders>/, "표 테두리");
        assert.match(serializeNode(pasted), /w:fill="FFFF00"/, "칸 배경");
        // 첫 표 마지막 칸에서 Tab → 새 줄
        await settled();
        const rows = await frame.locator(".kodocs-editor table").first().locator("tr").count();
        // 누르는 자리는 쪽 나누기 다시 재기로 움직일 수 있어, 커서를 첫 표 마지막 칸 끝에 바로 둔다
        await frame.evaluate(() => {
          const v = window.__kodocsEditor.view; let end = null;
          v.state.doc.forEach((node, offset) => { if (end === null && node.type.name === "table") end = offset + node.nodeSize - 3; });
          v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.near(v.state.doc.resolve(end), -1))); v.focus();
        });
        await page.keyboard.press("Tab"); await page.keyboard.type("탭으로 넣은 줄");
        assert.equal(await frame.locator(".kodocs-editor table").first().locator("tr").count(), rows + 1);
        // 오른쪽 클릭 → 셀 테두리/배경 (누른 칸에 적용)
        await frame.locator(".kodocs-editor table").first().locator("td").nth(1).click({ button: "right" });
        await frame.locator(".ctx-menu").getByRole("menuitem", { name: /셀 테두리\/배경/ }).click();
        await frame.locator(".sd-dialog input[type=checkbox]").check();
        await frame.locator(".sd-dialog input[type=color]").fill("#ffff99");
        await frame.locator(".sd-dialog").getByRole("button", { name: "설정" }).click();
        await frame.locator(".sd-dialog").waitFor({ state: "detached" });
        // Alt+T 문단 모양: 첫 줄 들여쓰기 10pt, 문단 아래 12pt
        await toEnd();
        await page.keyboard.press("Alt+t");
        await frame.locator('.sd-dialog select[aria-label="첫 줄 모양"]').selectOption("indent");
        await frame.locator('.sd-dialog input[aria-label="첫 줄 간격 (pt)"]').fill("10");
        await frame.locator(".sd-dialog").getByLabel("문단 아래").fill("12");
        await page.keyboard.press("Enter");
        await frame.locator(".sd-dialog").waitFor({ state: "detached" });
        doc = await saved();
        const firstTable = findAll(doc.body, "w:tbl")[0];
        assert.match(serializeNode(firstTable), /탭으로 넣은 줄/);
        assert.match(serializeNode(findAll(firstTable, "w:tc")[1]), /w:fill="FFFF99"/, "누른 칸의 배경");
        assert.match(serializeNode(doc.body), /<w:spacing [^>]*w:after="240"[^>]*\/><w:ind [^>]*w:firstLine="200"/, "문단 모양");
      });
      await check("좁은 창의 AI 단추·팝오버 / 탭 틀을 누르면 닫힘", async () => {
        await page.setViewportSize({ width: 640, height: 800 });
        const box = await frame.locator(".tb-ai").boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= 640);
        await frame.getByRole("button", { name: "더보기", exact: true }).click();
        const panel = await frame.getByRole("dialog", { name: "더보기", exact: true }).boundingBox();
        assert.ok(panel.x >= 0 && panel.x + panel.width <= 640 && panel.y + panel.height <= 800);
        await page.locator(".menubar-brand").click();
        await frame.getByRole("dialog", { name: "더보기", exact: true }).waitFor({ state: "detached" });
        await page.setViewportSize({ width: 1440, height: 1000 });
      });
      await check("DOCX: 구글 문서·Word·Excel 모양 붙여넣기 / wedocs 문서끼리 복사 / 셀 창 그대로 / 입력 칸의 단축키 (검토 2·4·5·8·9·12·13)", async () => {
        await open(styledFile);
        // 문단마다 [글, 왼쪽 여백, 첫 줄, 토막 모양], 표마다 칸 [글, 테두리 종류, 배경]
        const blocks = () => frame.evaluate(() => {
          const e = window.__kodocsEditor, h = e.header, out = [];
          e.view.state.doc.forEach((node) => {
            if (node.type.name === "paragraph") {
              const pp = h.paraPr(node.attrs.paraPr) || {};
              const runs = [];
              node.forEach((n) => { if (n.isText) { const c = h.charPr(n.marks.find((m) => m.type.name === "cp")?.attrs.id) || {}; runs.push({ text: n.text, bold: !!c.bold, color: c.textColor || null, size: c.size }); } });
              out.push({ kind: "p", text: node.textContent, left: pp.left || 0, indent: pp.indent || 0, runs });
            } else if (node.type.name === "table") {
              const cells = [];
              node.descendants((cell) => { if (cell.type.name !== "table_cell") return true; const bf = h.borderFill(cell.attrs.borderFill); cells.push({ text: cell.textContent, border: bf?.top?.type || null, fill: bf?.fill || null }); return false; });
              out.push({ kind: "table", cells });
            }
          });
          return out;
        });
        const json = () => frame.evaluate(() => JSON.stringify(window.__kodocsEditor.view.state.doc.toJSON()));
        const pasteAfterFirstBody = async (html) => {
          await frame.evaluate((value) => {
            const v = window.__kodocsEditor.view; let at = null;
            v.state.doc.forEach((n, off) => { if (at === null && n.textContent.includes("본문 첫째")) at = off + n.nodeSize - 1; });
            v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.near(v.state.doc.resolve(at)))); v.focus();
            v.pasteHTML(value);
          }, html);
          const all = await blocks();
          return all.slice(all.findIndex((b) => b.kind === "p" && b.text.includes("본문 첫째")));
        };
        const original = await json();
        const undoAll = async () => { await frame.evaluate(() => window.__kodocsEditor.undo(1)); assert.equal(await json(), original, "Ctrl+Z 한 번이면 붙이기 전"); };
        // 4: 구글 문서 목록 (li > p): 기호와 글이 한 문단, 빈 문단 없음, 앞 문단에 기호가 붙지 않음
        let got = await pasteAfterFirstBody(PASTE_SAMPLES.google_list);
        assert.equal(got[0].text, "본문 첫째 문단입니다.");
        assert.deepEqual(got.slice(1, 3).map((b) => b.text), ["• 구글 항목 하나", "• 구글 항목 둘"]);
        assert.ok(got.slice(1, 3).every((b) => b.indent < 0), "내어쓰기");
        assert.equal(got[2].runs.find((r) => r.text.includes("둘")).bold, true);
        await undoAll();
        // 9: Word 표 앞에 빈 문단이 생기지 않고, 테두리·칸 배경·굵게가 온다
        got = await pasteAfterFirstBody(PASTE_SAMPLES.word_table);
        assert.match(got[0].text, /Word 굵게 보통$/);
        assert.equal(got[1].kind, "table", "표 앞에 공백 문단이 없다");
        assert.deepEqual(got[1].cells.map((c) => [c.text, c.border, c.fill]), [["칸1", "SOLID", null], ["칸2", "SOLID", "#FFFF00"]]);
        await undoAll();
        // 8: Excel (<style>의 class 규칙): 테두리·배경·굵게·빨강
        got = await pasteAfterFirstBody(PASTE_SAMPLES.excel);
        const excel = got.find((b) => b.kind === "table");
        assert.deepEqual(excel.cells.map((c) => [c.text, c.border, c.fill]), [["엑셀1", "SOLID", "#FFC000"], ["엑셀2", "SOLID", "#FFC000"]]);
        await undoAll();
        // 8: 한글 모양 HTML의 따옴표 든 값
        got = await pasteAfterFirstBody(PASTE_SAMPLES.hangul_like);
        assert.deepEqual(got[0].runs.filter((r) => r.text === "한글굵게").map((r) => [r.bold, r.color?.toUpperCase()]), [[true, "#FF0000"]]);
        await undoAll();
        // 13: 겹친 목록은 한 단계 더 들이고, Word 번호 목록(mso-list)은 목록 문단이 된다
        got = await pasteAfterFirstBody(PASTE_SAMPLES.nested_list);
        const item = (text) => got.find((b) => b.text === text);
        assert.ok(item("• 가-1").left > item("• 가").left, "겹친 목록");
        assert.ok(item("3. 셋") && item("4. 넷"), "ol start");
        await undoAll();
        got = await pasteAfterFirstBody(PASTE_SAMPLES.word_list);
        assert.equal(got[1].text, "1. 워드 번호");
        assert.ok(got[1].indent < 0);
        await undoAll();
        // B: "2) 참고"(글)·"<p>1. 첫째</p>"(HTML)를 문단 가운데에 붙이면 문단이 갈라지지 않는다. 목록 구조만 새 문단이다
        for (const [kind, value, expect] of [["text", "2) 참고", "본문 2) 참고첫째 문단입니다."], ["html", "<p>1. 첫째</p>", "본문 1. 첫째첫째 문단입니다."], ["html", "<span>• 점 글</span>", "본문 • 점 글첫째 문단입니다."]]) {
          const after = await frame.evaluate(([how, text]) => {
            const v = window.__kodocsEditor.view; let at = null;
            v.state.doc.forEach((n, off) => { if (at === null && n.textContent.includes("본문 첫째")) at = off + 1 + "본문 ".length; });
            v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.near(v.state.doc.resolve(at)))); v.focus();
            if (how === "text") v.pasteText(text); else v.pasteHTML(text);
            const texts = []; v.state.doc.forEach((n) => texts.push(n.textContent));
            return texts;
          }, [kind, value]);
          assert.ok(after.includes(expect), `${value}: ${JSON.stringify(after.slice(0, 4))}`);
          await undoAll();
        }
        // D: 창이 떠 있는 동안 AI가 고쳐도 문단 모양 창의 칸에 이어 쳐진다 (재검토 A)
        await frame.locator(".kodocs-editor > p").first().click();
        await page.keyboard.press("Alt+t");
        await frame.locator(".sd-dialog").getByLabel("문단 아래").focus();
        await page.keyboard.press("Control+a"); await page.keyboard.type("1");
        await frame.evaluate(() => window.__kodocsEditor.runAi("insert_content", { after: 1, markdown: "AI 문단" }));
        await page.keyboard.type("5");
        assert.equal(await frame.locator(".sd-dialog").getByLabel("문단 아래").inputValue(), "15");
        await page.keyboard.press("Escape");
        await frame.locator(".sd-dialog").waitFor({ state: "detached" });
        await frame.evaluate(() => window.__kodocsEditor.undo(1));
        assert.equal(await json(), original, "AI 문단만 되돌리면 원래대로");
        // 2: 셀 테두리/배경 창에서 아무것도 안 바꾸고 설정하면 문서가 그대로다
        await frame.locator(".kodocs-editor table").first().locator("td").nth(4).click({ button: "right" });
        await frame.locator(".ctx-menu").getByRole("menuitem", { name: /셀 테두리\/배경/ }).click();
        assert.equal(await frame.locator(".sd-dialog select").inputValue(), "keep");
        await frame.locator(".sd-dialog").getByRole("button", { name: "설정" }).click();
        await frame.locator(".sd-dialog").waitFor({ state: "detached" });
        assert.equal(await json(), original, "바꾼 것이 없으면 그대로");
        // 12: 찾기 막대의 입력 칸에서 Alt+T·Ctrl+D는 창을 열지 않는다. 문서 안에서는 연다
        await frame.locator(".kodocs-editor > p").first().click();
        await page.keyboard.press("Control+f");
        await frame.locator(".findbar input").first().waitFor();
        await frame.locator(".findbar input").first().focus();
        await page.keyboard.press("Alt+t"); await page.keyboard.press("Control+d");
        assert.equal(await frame.locator(".sd-dialog").count(), 0);
        await page.keyboard.press("Escape");
        await frame.locator(".kodocs-editor > p").first().click();
        await page.keyboard.press("Control+d");
        await frame.locator(".sd-dialog").filter({ hasText: "글자 모양" }).waitFor();
        await page.keyboard.press("Escape");
        // 5: 다른 wedocs 문서에서 복사한 "제목 문단"(16pt, 굵게 아님)은 붙인 문서에서도 그 모양이다. 같은 문서 안이면 번호 그대로
        const copied = await frame.evaluate(() => {
          const v = window.__kodocsEditor.view; let range = null;
          v.state.doc.forEach((n, off) => { if (!range && n.textContent === "제목 문단") range = [off + 1, off + n.nodeSize - 1]; });
          const slice = v.state.doc.slice(...range);
          const look = window.__kodocsEditor.header.charPr(v.state.doc.nodeAt(range[0]).marks[0].attrs.id);
          return { html: v.serializeForClipboard(slice).dom.innerHTML, bold: !!look.bold, size: look.size };
        });
        assert.match(copied.html, /data-wedocs-doc=/);
        assert.doesNotMatch(copied.html, /color:\s*#000000/i, "문서 기본 검정은 style에 적지 않는다");
        await open(docxFile);
        const pasted = await frame.evaluate((html) => {
          const v = window.__kodocsEditor.view;
          v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.atEnd(v.state.doc))); v.focus();
          v.pasteHTML(html);
          let look = null;
          v.state.doc.descendants((n) => { if (!look && n.isText && n.text === "제목 문단") look = window.__kodocsEditor.header.charPr(n.marks.find((m) => m.type.name === "cp").attrs.id); });
          return look && { bold: !!look.bold, size: look.size };
        }, copied.html);
        assert.deepEqual(pasted, { bold: copied.bold, size: copied.size }, "다른 문서의 같은 번호 모양이 아니라 복사한 모양");
        const same = await frame.evaluate(() => {
          const v = window.__kodocsEditor.view; let range = null;
          v.state.doc.descendants((n, pos) => { if (!range && n.isText && n.text.length > 3) range = [pos, pos + n.nodeSize, n.marks[0].attrs.id]; });
          const html = v.serializeForClipboard(v.state.doc.slice(range[0], range[1])).dom.innerHTML;
          v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.atEnd(v.state.doc))); v.pasteHTML(html);
          let last = null; v.state.doc.descendants((n) => { if (n.isText) last = n.marks[0].attrs.id; });
          return [range[2], last];
        });
        assert.equal(same[1], same[0], "같은 문서 안 복사는 번호 그대로");
      });
      await check("누름틀 채우기 창: 목록·Tab·한 번에 채우기·실행 취소 한 단계 (HWPX·DOCX)", async () => {
        for (const file of fieldFiles) {
          await open(file);
          const fields = () => frame.evaluate(async () => (await window.__kodocsEditor.runAi("list_fields", {})).text);
          assert.match(await fields(), /\(비었음\)/);
          await page.locator(".menubar-menus").getByRole("button", { name: "도구", exact: true }).click();
          await page.locator(".menu-panel .menu-item").filter({ hasText: "누름틀 채우기" }).click();
          const dialog = frame.getByRole("dialog", { name: "누름틀 채우기" });
          await dialog.waitFor();
          assert.equal(await frame.evaluate(() => !!document.activeElement?.closest(".fd-row")), true, "첫 칸에 초점");
          if (file.endsWith(".hwpx")) assert.equal(await dialog.locator(".fd-row").count(), 1, "하이퍼링크 필드는 보이지 않는다");
          else {
            const multi = dialog.locator(".fd-row").filter({ hasText: "여러 문단 칸" });
            assert.equal(await multi.locator("input").isDisabled(), true, "여러 문단 칸은 창에서 고치지 않는다");
            assert.match(await multi.textContent(), /여러 문단으로 된 칸/);
          }
          // 치는 사이에 AI가 문서를 고쳐도(한글 문서는 다시 싣는다) 이어 친 글은 창 칸에 들어간다 (재검토 A)
          await page.keyboard.type("홍");
          await frame.evaluate(() => window.__kodocsEditor.runAi("insert_content", { after: 1, markdown: "AI가 넣은 문단" }));
          const textBefore = await frame.evaluate(() => window.__kodocsEditor.text());
          await page.keyboard.type("길동");
          assert.equal(await frame.evaluate(() => document.activeElement?.closest(".fd-row") ? document.activeElement.value : null), "홍길동", "창 칸에 이어 쳐진다");
          assert.equal(await frame.evaluate(() => window.__kodocsEditor.text()), textBefore, "창 뒤 문서에는 AI가 넣은 문단만 들어간다");
          await page.keyboard.press("Enter");
          await dialog.waitFor({ state: "detached" });
          await frame.waitForFunction(async () => /'홍길동'/.test((await window.__kodocsEditor.runAi("list_fields", {})).text));
          await frame.evaluate(() => window.__kodocsEditor.focus());
          await page.keyboard.press("Control+z");
          await frame.waitForFunction(async () => /\(비었음\)/.test((await window.__kodocsEditor.runAi("list_fields", {})).text));
          // 창을 연 동안 AI가 누름틀을 고치면 채우지 않고 알린다 (검토 7번)
          await page.locator(".menubar-menus").getByRole("button", { name: "도구", exact: true }).click();
          await page.locator(".menu-panel .menu-item").filter({ hasText: "누름틀 채우기" }).click();
          await dialog.waitFor();
          await frame.evaluate(() => window.__kodocsEditor.runAi("fill_fields", { values: { "#1": "AI가 넣음" } }));
          await page.keyboard.type("사람"); await page.keyboard.press("Enter");
          await dialog.waitFor({ state: "detached" });
          await frame.locator(".notice").filter({ hasText: "누름틀이 바뀌었어요" }).waitFor();
          assert.match(await fields(), /'AI가 넣음'/);
        }
      });
      await check("이전 HWPX 편집기도 같은 막대와 더보기를 사용", async () => {
        await open(hwpxFile);
        await frame.getByRole("button", { name: "더보기", exact: true }).click();
        await frame.getByRole("button", { name: "편집기 바꾸기", exact: true }).click();
        await frame.locator(".kodocs-editor").waitFor();
        assert.equal(await frame.locator(".rhwp-mount").count(), 0);
        // 1.4.0부터 막대는 둘: 한글의 기본 도구 상자(큰 아이콘 줄)와 서식 도구 상자(문서 도구)
        assert.deepEqual(await frame.getByRole("toolbar").evaluateAll((items) => items.map((item) => item.getAttribute("aria-label"))), ["기본 도구 상자", "문서 도구"]);
        await frame.getByRole("button", { name: "더보기", exact: true }).click();
        assert.equal(await frame.locator(".tb-more-menu").getByLabel("글꼴", { exact: true }).isVisible(), true);
        await page.keyboard.press("Escape");
      });
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  }
} finally {
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(root, "scratch/shell-check.json"), JSON.stringify(report, null, 2) + "\n");
  await server.close();
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
}
