// 복원한 메뉴·여백 설정·공통 테마를 합성 문서로 확인한다. 외부 요청은 보내지 않는다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { preview } from "vite";
import { chromium, firefox, webkit } from "playwright";
import { sampleDocument } from "../tests/helpers.mjs";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { child, elements, findAll } from "../desktop/common/xml.js";
import { firstTextCharPr, paragraphText } from "../desktop/hwpx/text.js";
import { waitDocument } from "./rhwp-test-utils.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-shell-followup-"));
const shots = path.join(root, "scratch/shell-shots");
fs.mkdirSync(shots, { recursive: true });
const source = sampleDocument("# 함께 쓰는 문서\n\nAI와 함께 문서를 살펴보고 고쳐 보세요.\n\n| 첫째칸 | 둘째칸 |\n| --- | --- |\n| 셋째칸 | 넷째칸 |\n| 다섯째칸 | 여섯째칸 |\n\n문서의 내용에 집중하세요.").toBytes();
const file = path.join(temp, "화면 추가 점검.hwpx");
fs.writeFileSync(file, source);
const server = await preview({ configFile: path.join(root, "web/vite.config.js"), preview: { host: "127.0.0.1", port: 0, open: false } });
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const report = { checker: "shell-followup", startedAt: new Date().toISOString(), cases: [] };
const activeFrame = async (page) => (await page.locator("iframe.is-active").elementHandle()).contentFrame();
const inspect = async (frame) => {
  const doc = HwpxDocument.load(new Uint8Array(await frame.evaluate(async () => Array.from(await window.__kodocsEditor.toBytes()))));
  const p = elements(doc.sections[0].xml.root, "hp:p").find((node) => paragraphText(node).trim());
  const table = findAll(doc.sections[0].xml.root, "hp:tbl")[0];
  return { size: doc.header.charPr(firstTextCharPr(p)).size, firstLength: paragraphText(p).length,
    breaks: findAll(doc.sections[0].xml.root, "hp:lineBreak").length,
    margins: table ? findAll(table, "hp:tc").map((cell) => ({ ...child(cell, "hp:cellMargin")?.attrs })) : [] };
};

try {
  for (const browserName of (option("browser") || "chromium,firefox,webkit").split(",")) {
    const browser = await { chromium, firefox, webkit }[browserName].launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() => {
      window.showOpenFilePicker = undefined; window.showSaveFilePicker = undefined;
      window.print = () => { window.__printedSvg = document.querySelector(".print-output svg")?.outerHTML; setTimeout(() => window.dispatchEvent(new Event("afterprint")), 0); };
    });
    await page.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue()
      : new URL(route.request().url()).hostname === "dev.wenivops.co.kr" ? route.fulfill({ status: 200, body: "{}" }) : route.abort());
    let frame, inner;
    const check = async (name, run) => {
      try { await run(); report.cases.push({ browser: browserName, name, passed: true }); console.log(`PASS ${browserName}: ${name}`); }
      catch (error) { report.cases.push({ browser: browserName, name, passed: false, error: error.stack }); throw error; }
    };
    const shot = async (name) => {
      if (browserName !== "chromium") return;
      await inner.evaluate(() => document.fonts.ready);
      await page.waitForFunction(() => !document.querySelector(".host-toast"));
      await page.screenshot({ path: path.join(shots, `followup-${name}.png`), animations: "disabled", caret: "initial" });
    };
    const open = async () => {
      frame = await activeFrame(page);
      const chooser = page.waitForEvent("filechooser");
      await frame.evaluate(() => void window.kodocs.openDialog());
      await (await chooser).setFiles(file);
      await page.waitForFunction(() => document.title.includes("화면 추가 점검") && !!document.querySelector("iframe.is-active")?.contentWindow?.__kodocsEditor, null, { timeout: 120000 });
      frame = await activeFrame(page); await waitDocument(frame);
      inner = await (await frame.locator(".rhwp-mount iframe").elementHandle()).contentFrame();
      const shown = await page.evaluate(() => localStorage.getItem("wenote-kodocs-web:showMarginGuides") !== "false");
      await frame.waitForFunction((expected) => window.__kodocsEditor.look?.showMarginGuides === expected, shown);
    };
    const menu = async (top, label, sub) => {
      await page.locator(".menubar-brand").click();
      await frame.evaluate(() => window.__kodocsEditor.focus());
      await page.locator(".menubar-menus").getByRole("button", { name: top, exact: true }).click();
      const row = (text) => page.locator(".menu-panel .menu-item").filter({ has: page.getByText(text, { exact: true }) });
      if (sub) await row(sub).click();
      await row(label).click();
    };
    const selectFirst = async () => frame.evaluate((length) => window.__kodocsEditor.studio.focusTarget({ kind: "body_paragraph", section: 0, paragraph: 0, charOffset: 0, length }), (await inspect(frame)).firstLength);
    const reset = async () => {
      await frame.evaluate((bytes) => window.__kodocsEditor.studio.loadFile(new Uint8Array(bytes), "화면 추가 점검.hwpx", { skipUnsavedGuard: true, suppressDialogs: true }), Array.from(source));
      await inner.locator(".document-page-canvas").first().waitFor();
    };
    const clickCell = async () => {
      const point = await frame.evaluate(async () => {
        const xml = new DOMParser().parseFromString(await window.__kodocsEditor.studio.getPageSvg(0), "image/svg+xml");
        const nodes = [...xml.querySelectorAll("text")];
        const at = nodes.map((node) => node.textContent).join("").indexOf("첫째칸");
        let count = 0;
        for (const node of nodes) {
          if (count + node.textContent.length > at && at >= 0) return { x: Number(node.getAttribute("x")) + 2,
            y: Number(node.getAttribute("y")) - Number(node.getAttribute("font-size")) / 2, width: parseFloat(xml.documentElement.getAttribute("width")) };
          count += node.textContent.length;
        }
        throw new Error("합성 표의 자리를 찾지 못했어요.");
      });
      const box = await inner.locator(".document-page-canvas").first().boundingBox(), scale = box.width / point.width;
      await page.mouse.click(box.x + point.x * scale, box.y + point.y * scale);
      await frame.waitForFunction(() => window.__kodocsEditor.look.inTable);
    };
    const assertMargin = (margins, vertical, horizontal) => {
      const unit = (mm) => Math.round(mm * 7200 / 25.4);
      for (const item of margins) for (const key of ["top", "bottom", "left", "right"]) assert.equal(Number(item[key]), unit(["top", "bottom"].includes(key) ? vertical : horizontal), key);
    };
    try {
      await page.goto(origin);
      await page.waitForFunction(() => !!document.querySelector("iframe.is-active")?.contentWindow?.kodocs);
      await open();
      await check("메뉴 10개(한글 차례 + AI)·서식/입력/쪽/표 항목·rhwp 메뉴 숨김", async () => {
        assert.deepEqual(await page.locator(".menubar-item").allTextContents(), ["파일", "편집", "보기", "입력", "서식", "쪽", "표", "도구", "AI", "도움말"]);
        for (const top of ["서식", "입력", "쪽", "표"]) {
          await page.locator(".menubar-menus").getByRole("button", { name: top, exact: true }).click();
          assert.equal(await page.locator(".menu-panel button:disabled").count(), 0);
          await page.keyboard.press("Escape");
          await frame.evaluate(() => window.__kodocsEditor.focus());
        }
        for (const selector of ["#studio-header", "#icon-toolbar", "#style-bar", "#status-bar"]) assert.equal(await inner.locator(selector).isVisible(), false);
      });
      let svgOn;
      await check("여백 기본 켬·캔버스에서만 표시·색과 길이·문서 변경 없음", async () => {
        assert.equal(await frame.evaluate(() => window.__kodocsEditor.look.showMarginGuides), true);
        const before = await frame.evaluate(() => window.__kodocsEditor.studio.kodocs("state"));
        svgOn = await frame.evaluate(() => window.__kodocsEditor.studio.getPageSvg(0));
        await inner.evaluate(() => { const canvas = document.querySelector(".document-page-canvas"); window.__guidePixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height); });
        await shot("02-guides-on");
        await menu("보기", "여백 표시");
        await frame.waitForFunction(() => window.__kodocsEditor.look.showMarginGuides === false);
        await inner.waitForFunction(() => {
          const canvas = document.querySelector(".document-page-canvas"), old = window.__guidePixels;
          const next = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
          let changed = 0;
          for (let i = 0; i < next.length; i += 4) if (next[i] !== old.data[i] || next[i + 1] !== old.data[i + 1] || next[i + 2] !== old.data[i + 2]) changed++;
          return changed > 40 && changed < 4000;
        });
        const evidence = await inner.evaluate(() => {
          const canvas = document.querySelector(".document-page-canvas"), old = window.__guidePixels;
          const next = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
          const points = [], colors = new Set();
          for (let i = 0; i < next.length; i += 4) if (next[i] !== old.data[i] || next[i + 1] !== old.data[i + 1] || next[i + 2] !== old.data[i + 2]) {
            if (next[i] !== 255 || next[i + 1] !== 255 || next[i + 2] !== 255) throw new Error("여백 외 문서 화소가 바뀌었어요.");
            points.push({ x: (i / 4) % canvas.width, y: Math.floor(i / 4 / canvas.width) });
            colors.add(Array.from(old.data.slice(i, i + 3)).join(","));
          }
          const x = Math.min(...points.map((point) => point.x)), y = Math.min(...points.map((point) => point.y));
          const corner = points.filter((point) => point.x < x + 40 && point.y < y + 40);
          return { changed: points.length, colors: [...colors], cornerWidth: Math.max(...corner.map((p) => p.x)) - x + 1,
            cornerHeight: Math.max(...corner.map((p) => p.y)) - y + 1, scale: canvas.width / parseFloat(canvas.style.width) };
        });
        // 소수점 쪽 좌표의 안티앨리어싱을 고려해 #D9DBE0과 흰색의 혼합인지 확인한다.
        assert.ok(evidence.colors.some((color) => {
          const [r, g, b] = color.split(",").map(Number), alpha = (255 - r) / 38;
          return r < 233 && Math.abs(g - (255 - 36 * alpha)) < 1.5 && Math.abs(b - (255 - 31 * alpha)) < 1.5;
        }), JSON.stringify(evidence));
        assert.ok(evidence.cornerWidth <= 17 * evidence.scale && evidence.cornerHeight <= 17 * evidence.scale, JSON.stringify(evidence));
        report.guideEvidence = evidence;
        await shot("03-guides-off");
        const after = await frame.evaluate(() => window.__kodocsEditor.studio.kodocs("state"));
        assert.equal(after.documentEpoch, before.documentEpoch); assert.equal(after.changeSeq, before.changeSeq); assert.equal(after.dirty, before.dirty);
        assert.equal(await frame.evaluate(() => window.__kodocsEditor.studio.getPageSvg(0)), svgOn);
      });
      await check("여백 설정 저장·새 탭·새로 열기 후 복원", async () => {
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("wenote-kodocs-web:showMarginGuides"))), false);
        await page.reload();
        await page.waitForFunction(() => !!document.querySelector("iframe.is-active")?.contentWindow?.kodocs);
        await open();
        assert.equal(await frame.evaluate(() => window.__kodocsEditor.look.showMarginGuides), false);
        await menu("보기", "여백 표시");
        await frame.waitForFunction(() => window.__kodocsEditor.look.showMarginGuides === true);
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("wenote-kodocs-web:showMarginGuides"))), true);
      });
      await check("여백 켬/끔의 인쇄·PDF 출력 SVG 동일", async () => {
        const outputs = [];
        for (const shown of [true, false]) {
          if (!shown) { await menu("보기", "여백 표시"); await frame.waitForFunction(() => !window.__kodocsEditor.look.showMarginGuides); }
          await menu("파일", "PDF로 내보내기…");
          const dialog = frame.locator(".print-preview"); await dialog.waitFor();
          await dialog.getByRole("button", { name: "PDF로 저장…", exact: true }).click();
          await frame.waitForFunction(() => !!window.__printedSvg);
          outputs.push(await frame.evaluate(() => window.__printedSvg));
          await frame.evaluate(() => { window.__printedSvg = null; });
          await dialog.getByRole("button", { name: "닫기", exact: true }).click();
        }
        assert.equal(outputs[0], outputs[1]);
        assert.ok(!outputs[0].includes("PAGE_MARGIN_GUIDE"));
        await menu("보기", "여백 표시"); await frame.waitForFunction(() => window.__kodocsEditor.look.showMarginGuides);
      });
      await check("서식 메뉴의 글자 크게/작게가 저장 결과에 반영", async () => {
        await selectFirst(); const before = (await inspect(frame)).size;
        await menu("서식", "글자 크게"); assert.equal((await inspect(frame)).size, before + 1);
        await menu("서식", "글자 작게"); assert.equal((await inspect(frame)).size, before);
      });
      await check("입력 메뉴의 줄 바꿈이 실제 HWPX에 반영", async () => {
        await reset(); await selectFirst();
        await frame.evaluate(() => window.__kodocsEditor.focus()); await page.keyboard.press("ArrowRight");
        const before = (await inspect(frame)).breaks;
        await menu("입력", "줄 바꿈"); assert.equal((await inspect(frame)).breaks, before + 1);
      });
      await check("메뉴로 잇는 rhwp 대화상자·주 막대 글자 크기·스타일 단축키·Ctrl+H", async () => {
        const dialogs = [["서식", "글자 모양…", "글자 모양"], ["서식", "문단 모양…", "문단 모양"], ["서식", "스타일…", "스타일"],
          ["서식", "문단 번호/글머리표 모양…", "문단 번호/글머리표"], ["편집", "찾아가기…", "찾아가기"], ["입력", "하이퍼링크…", "하이퍼링크"],
          ["입력", "문자표…", "문자표 입력"], ["입력", "책갈피…", "책갈피"], ["쪽", "쪽 테두리/배경…", "쪽 테두리/배경"], ["쪽", "다단…", "다단 설정"],
          ["쪽", "새 번호로 시작…", "새 번호로 시작"]];
        for (const [top, label, title] of dialogs) {
          await reset(); await selectFirst();
          await menu(top, label);
          const dialog = inner.locator(".dialog-wrap").filter({ has: inner.locator(".dialog-title", { hasText: title }) });
          await dialog.waitFor();
          await dialog.locator(".dialog-close").click(); await dialog.waitFor({ state: "detached" });
        }
        await reset(); await selectFirst();
        const before = (await inspect(frame)).size;
        await frame.locator('.toolbar select[aria-label="글자 크기 (pt)"]').selectOption(String(before + 4));
        await frame.waitForFunction((size) => window.__kodocsEditor.look?.size === size, before + 4);
        assert.equal((await inspect(frame)).size, before + 4, "주 막대의 크기 상자가 저장 결과에 반영");
        assert.equal(await inner.evaluate(() => document.activeElement?.getAttribute("aria-label")), "문서 편집 입력", "고른 뒤 문서로 초점이 돌아온다");
        await reset(); await selectFirst(); await page.keyboard.press("ArrowRight");
        await page.keyboard.press("Control+3");
        await frame.waitForFunction(() => window.__kodocsEditor.look?.style === window.__kodocsEditor.look?.styles?.[2]?.id);
        // Ctrl+0은 스타일이 아니라 메뉴대로 배율 100% (검토 10번)
        const styleBefore = await frame.evaluate(() => window.__kodocsEditor.look.style);
        await page.keyboard.press("Control+=");
        await frame.waitForFunction(() => window.__kodocsEditor.look?.zoom !== 100);
        await page.keyboard.press("Control+0");
        await frame.waitForFunction(() => window.__kodocsEditor.look?.zoom === 100);
        assert.equal(await frame.evaluate(() => window.__kodocsEditor.look.style), styleBefore);
        await page.keyboard.press("Control+h");
        await inner.locator(".find-dialog").filter({ hasText: "바꿀 내용" }).waitFor();
        await page.keyboard.press("Escape");
      });
      await check("두 번 누르기: 이모지·확장 한자·문장부호·숫자가 섞인 문단과 표 칸에서 누른 낱말만 바뀐다 (글자 단위)", async () => {
        // rhwp의 글자 위치는 유니코드 글자 단위다. UTF-16과 섞으면 이모지 뒤에서 다른 글자를 고르고 지운다 (검토 1번)
        const mixed = sampleDocument("😀😀 hello world\n\n가나(다라)마바, 𠀀𠀁 한자 123번 끝.\n\n❤️abc def\n\n| 😀 칸 글자 | 둘 |\n| --- | --- |\n| 셋 | 넷 |").toBytes();
        const texts = async () => findAll(HwpxDocument.load(new Uint8Array(await frame.evaluate(async () => Array.from(await window.__kodocsEditor.toBytes())))).sections[0].xml.root, "hp:p").map((p) => paragraphText(p));
        const cases = [
          { down: 0, right: 9, expect: "😀😀 hello Z" },
          { down: 0, right: 0, expect: "Z hello world", note: "이모지 묶음" },
          { down: 1, right: 3, expect: "가나(Z)마바, 𠀀𠀁 한자 123번 끝." },
          { down: 1, right: 10, expect: "가나(다라)마바, Z 한자 123번 끝.", note: "확장 한자" },
          { down: 1, right: 16, expect: "가나(다라)마바, 𠀀𠀁 한자 Z 끝.", note: "숫자와 한글이 붙은 낱말" },
          { down: 2, right: 2, expect: "❤️Z def", note: "변형 선택자(FE0F)는 앞 이모지에 붙어 남는다 (재검토 C)" },
          { down: 3, right: 2, expect: "😀 Z 글자", note: "표 칸" },
        ];
        for (const item of cases) {
          await frame.evaluate((bytes) => window.__kodocsEditor.studio.loadFile(new Uint8Array(bytes), "섞인 글.hwpx", { skipUnsavedGuard: true, suppressDialogs: true }), Array.from(mixed));
          await inner.locator(".document-page-canvas").first().waitFor();
          await frame.evaluate(() => window.__kodocsEditor.focus());
          await page.keyboard.press("Control+Home");
          for (let i = 0; i < item.down; i += 1) await page.keyboard.press("ArrowDown");
          await page.keyboard.press("Home");
          for (let i = 0; i < item.right; i += 1) await page.keyboard.press("ArrowRight");
          await inner.waitForTimeout(150);
          const box = await inner.locator(".caret").boundingBox();
          await page.mouse.dblclick(box.x + 3, box.y + box.height / 2);
          await page.keyboard.type("Z");
          await frame.waitForFunction(() => window.__kodocsEditor.look?.canUndo);
          assert.ok((await texts()).includes(item.expect), `${item.note || item.expect}: ${JSON.stringify((await texts()).filter((t) => t.includes("Z")))}`);
        }
      });
      await check("F3: 친 뒤 다른 문단에서 다시 낱말부터 / rhwp 창이 열린 동안 AI가 고치면 창을 닫고 글이 문서에 들어가지 않는다", async () => {
        const three = sampleDocument("첫째 문단의 글. 둘째 문장.\n\n다른 문단의 글. 끝 문장.\n\n셋째 문단은 그대로 남는다.").toBytes();
        const texts = async () => findAll(HwpxDocument.load(new Uint8Array(await frame.evaluate(async () => Array.from(await window.__kodocsEditor.toBytes())))).sections[0].xml.root, "hp:p").map((p) => paragraphText(p)).filter((t) => t.trim());
        await frame.evaluate((bytes) => window.__kodocsEditor.studio.loadFile(new Uint8Array(bytes), "세 문단.hwpx", { skipUnsavedGuard: true, suppressDialogs: true }), Array.from(three));
        await inner.locator(".document-page-canvas").first().waitFor();
        await frame.evaluate(() => window.__kodocsEditor.focus());
        await page.keyboard.press("Control+Home");
        await page.keyboard.press("F3"); await page.keyboard.press("F3"); await page.keyboard.type("Z");
        await page.keyboard.press("ArrowDown"); await page.keyboard.press("Home");
        await page.keyboard.press("F3"); await page.keyboard.press("F3"); await page.keyboard.type("Y");
        await frame.waitForFunction(() => window.__kodocsEditor.look?.canUndo);
        const after = await texts();
        assert.ok(after.includes("셋째 문단은 그대로 남는다."), `셋째 문단: ${JSON.stringify(after)}`);
        assert.equal(after.length, 3, `문단 수: ${JSON.stringify(after)}`);
        // rhwp 문단 모양 창에서 치던 중 AI가 문서를 고친다
        await reset(); await frame.evaluate(() => window.__kodocsEditor.focus()); await page.keyboard.press("Control+Home");
        await page.keyboard.press("Alt+t");
        const paraDialog = inner.locator(".dialog-wrap").filter({ has: inner.locator(".dialog-title", { hasText: "문단 모양" }) });
        await paraDialog.waitFor();
        await inner.waitForFunction(() => !!document.activeElement?.closest(".dialog-wrap"), null, { timeout: 2000 });
        const before = await frame.evaluate(() => window.__kodocsEditor.text());
        await frame.evaluate(() => window.__kodocsEditor.runAi("insert_content", { after: 1, markdown: "AI가 넣은 문단" }));
        await paraDialog.waitFor({ state: "detached" });
        await page.keyboard.type("QQQ");
        const now = await frame.evaluate(() => window.__kodocsEditor.text());
        assert.equal(now.includes("QQQ"), false, "창 뒤 문서에 글이 들어가지 않는다");
        assert.ok(now.includes("AI가 넣은 문단") && before.length < now.length);
        await frame.locator(".notice").filter({ hasText: "넣던 값은 적용되지 않았어요" }).waitFor();
        // rhwp 찾기 칸·찾아 바꾸기 칸에서 치는(한글 조합 포함) 사이에 AI가 고쳐도 이어 친 글은 그 칸에 들어간다 (마지막 확인 1)
        const cdp = await page.context().newCDPSession(page);
        for (const [key, selector] of [["Control+f", ".find-dialog-input"], ["Control+h", ".find-dialog input[type=text]"]]) {
          await reset(); await frame.evaluate(() => window.__kodocsEditor.focus()); await page.keyboard.press("Control+Home");
          await page.keyboard.press(key);
          const field = inner.locator(selector).filter({ visible: true }).last();
          await field.waitFor();
          await field.focus();
          await page.keyboard.type("ab");
          const bodyBefore = await frame.evaluate(() => window.__kodocsEditor.text());
          await frame.evaluate(() => window.__kodocsEditor.runAi("insert_content", { after: 1, markdown: "AI가 넣은 문단" }));
          await page.keyboard.type("cd");
          await cdp.send("Input.imeSetComposition", { text: "ㄱ", selectionStart: 1, selectionEnd: 1 });
          await cdp.send("Input.imeSetComposition", { text: "가", selectionStart: 1, selectionEnd: 1 });
          // 조합 중이면 AI 부탁을 거절하거나("글자 입력을 마친 뒤"), 받아들여 다시 실어도 조합한 글은 그 칸에 남아야 한다
          const refused = await frame.evaluate(() => window.__kodocsEditor.runAi("insert_content", { after: 1, markdown: "AI가 또 넣은 문단" }).then(() => null, (error) => error.message));
          assert.ok(refused === null || /글자 입력을 마친 뒤/.test(refused), refused);
          // 조합 중에 AI가 문서를 다시 실으면 브라우저가 칸의 조합을 그 자리에서 확정한다(가). 사람이 이어 확정한 것도 그 칸에 들어간다
          await cdp.send("Input.insertText", { text: "가" });
          await page.keyboard.type("Z");
          assert.match(await field.inputValue(), /^abcd가{1,2}Z$/, `${key} 칸에 이어 쳐진다: ${await field.inputValue()}`);
          const bodyAfter = await frame.evaluate(() => window.__kodocsEditor.text());
          for (const typed of ["cd", "Z", "가Z"]) assert.equal(bodyAfter.includes(typed) && !bodyBefore.includes(typed), false, `${key}: 본문에 "${typed}"가 들어가지 않는다`);
          if (refused === null) assert.ok(bodyAfter.includes("AI가 또 넣은 문단"));
          await page.keyboard.press("Escape");
        }
      });
      await check("두 번 눌러 낱말·세 번 눌러 문단 / 선택 없는 Alt+L / 문단 모양 Esc / 이어 친 글 한 번에 되돌리기", async () => {
        await reset(); await frame.evaluate(() => window.__kodocsEditor.focus());
        await page.keyboard.press("Control+Home");
        const caret = await inner.locator(".caret").boundingBox(), y = caret.y + caret.height / 2;
        const firstText = async () => HwpxDocument.load(new Uint8Array(await frame.evaluate(async () => Array.from(await window.__kodocsEditor.toBytes()))))
          .sections[0].xml.root.children.map((p) => paragraphText(p)).find((text) => text.trim());
        const before = await firstText();
        await page.mouse.dblclick(caret.x + 12, y); await page.keyboard.type("Z");
        await frame.waitForFunction(() => window.__kodocsEditor.look?.canUndo);
        assert.equal(await firstText(), `Z${before.slice(before.search(/\s/))}`, "첫 낱말만 바뀐다");
        await reset(); await frame.evaluate(() => window.__kodocsEditor.focus()); await page.keyboard.press("Control+Home");
        await page.mouse.click(caret.x + 12, y, { clickCount: 3 }); await page.keyboard.type("Z");
        await frame.waitForFunction(() => window.__kodocsEditor.look?.canUndo);
        assert.equal(await firstText(), "Z", "문단 글 전체가 바뀐다");
        await reset(); await frame.evaluate(() => window.__kodocsEditor.focus()); await page.keyboard.press("Control+Home");
        await page.keyboard.press("Alt+l");
        const charDialog = inner.locator(".dialog-wrap").filter({ has: inner.locator(".dialog-title", { hasText: "글자 모양" }) });
        await charDialog.waitFor(); await charDialog.locator(".dialog-close").click(); await charDialog.waitFor({ state: "detached" });
        await frame.evaluate(() => window.__kodocsEditor.focus()); await page.keyboard.press("Alt+t");
        const paraDialog = inner.locator(".dialog-wrap").filter({ has: inner.locator(".dialog-title", { hasText: "문단 모양" }) });
        await paraDialog.waitFor();
        await inner.waitForFunction(() => !!document.activeElement?.closest(".dialog-wrap"), null, { timeout: 2000 });
        await page.keyboard.press("Escape"); await paraDialog.waitFor({ state: "detached" });
        await reset(); await frame.evaluate(() => window.__kodocsEditor.focus()); await page.keyboard.press("Control+Home");
        await page.keyboard.type("abc def ghi", { delay: 80 }); await page.keyboard.press("Control+z");
        await frame.waitForFunction(() => !window.__kodocsEditor.look?.canUndo);
        assert.equal(await firstText(), before, "쉬지 않고 친 글은 한 번에 되돌린다");
      });
      await check("더보기 묶음·크기 조정·줄 바꿈·맨 아래 찾아 바꾸기", async () => {
        await reset(); await selectFirst();
        await frame.getByRole("button", { name: "더보기", exact: true }).click();
        assert.deepEqual(await frame.locator(".tb-more-menu .tb-popover-heading").allTextContents(), ["글자와 문단", "넣기", "문서"]);
        assert.match((await frame.locator(".tb-more-menu .tb-menu-item").last().textContent()), /찾아 바꾸기/);
        await shot("04-more");
        const size = (await inspect(frame)).size;
        await frame.getByRole("button", { name: "글자 크게", exact: true }).click(); assert.equal((await inspect(frame)).size, size + 1);
        await frame.getByRole("button", { name: "더보기", exact: true }).click();
        await frame.getByRole("button", { name: "글자 작게", exact: true }).click(); assert.equal((await inspect(frame)).size, size);
        await frame.evaluate(() => window.__kodocsEditor.focus()); await page.keyboard.press("ArrowRight");
        await frame.getByRole("button", { name: "더보기", exact: true }).click();
        const before = (await inspect(frame)).breaks;
        await frame.getByRole("button", { name: "줄 바꿈", exact: true }).click(); assert.equal((await inspect(frame)).breaks, before + 1);
        await frame.getByRole("button", { name: "더보기", exact: true }).click();
        await frame.getByRole("button", { name: "찾아 바꾸기…", exact: true }).click();
        await inner.locator(".find-dialog").waitFor();
        assert.match(await inner.locator(".find-dialog-title").textContent(), /찾|바꾸/);
        assert.match(await inner.locator(".find-dialog").evaluate((el) => getComputedStyle(el).fontFamily), /Pretendard/);
        await page.keyboard.press("Escape");
      });
      await check("표 메뉴·팝오버 여백 3종이 표 전체에 적용", async () => {
        await reset(); await clickCell();
        await menu("표", "기본", "칸 안 여백");
        assertMargin((await inspect(frame)).margins, .5, 1.8);
        await frame.getByRole("button", { name: "표", exact: true }).click();
        await shot("08-table-tools");
        await frame.getByLabel("칸 안 여백", { exact: true }).selectOption("roomy");
        assertMargin((await inspect(frame)).margins, 1.5, 2.5);
        await menu("표", "아주 넉넉하게", "칸 안 여백");
        assertMargin((await inspect(frame)).margins, 3, 3.5);
      });
      await check("F5로 고른 칸만 여백 적용·한 번의 실행 취소/다시 실행", async () => {
        await reset(); await clickCell(); const before = (await inspect(frame)).margins;
        await page.keyboard.press("F5"); await page.keyboard.press("F5"); await page.keyboard.press("ArrowRight");
        await frame.getByRole("button", { name: "표", exact: true }).click();
        await frame.getByLabel("칸 안 여백", { exact: true }).selectOption("wide");
        const changed = (await inspect(frame)).margins;
        assertMargin(changed.slice(0, 2), 3, 3.5); assert.deepEqual(changed.slice(2), before.slice(2));
        assert.equal(await frame.evaluate(() => window.__kodocsEditor.undo()), 1); assert.deepEqual((await inspect(frame)).margins, before);
        assert.equal(await frame.evaluate(() => window.__kodocsEditor.redo()), 1); assert.deepEqual((await inspect(frame)).margins, changed);
      });
      await check("표 만들기: 도구 상자 '표'는 단추 아래 크기 고르기·실행 취소 한 번, 메뉴 '표 만들기…'는 상세 창", async () => {
        // 예전에는 도구 상자 '표'가 rhwp의 크기 고르기 칸을 문서 한가운데에 띄웠다 (단추 자리를 iframe 안에서 몰라서)
        await reset();
        await selectFirst(); await page.keyboard.press("Home"); // 표 밖 첫 문단 맨 앞에 커서만
        const readDoc = () => frame.evaluate(async () => JSON.stringify(await window.__kodocsEditor.runAi("read_document")));
        const before = await readDoc();
        const button = frame.locator(".toolbox").getByRole("button", { name: "표 만들기" });
        await button.click();
        const picker = frame.getByRole("dialog", { name: "표 만들기" }); await picker.waitFor();
        const [b, p] = [await button.boundingBox(), await picker.boundingBox()];
        assert.ok(Math.abs(p.y - (b.y + b.height + 8)) < 3 && Math.abs(p.x - b.x) < 3, `단추 아래가 아니에요: ${JSON.stringify({ b, p })}`);
        assert.equal(await inner.locator(".modal-overlay, .dialog-wrap").count(), 0);
        await picker.getByRole("button", { name: "2줄 3칸 표" }).click();
        await picker.waitFor({ state: "detached" });
        await frame.waitForFunction(async () => JSON.stringify(await window.__kodocsEditor.runAi("read_document")).includes("2행 × 3열"));
        await frame.evaluate(() => window.__kodocsEditor.focus()); await page.keyboard.press("Control+z");
        await frame.waitForFunction(async (text) => JSON.stringify(await window.__kodocsEditor.runAi("read_document")) === text, before);
        await menu("표", "표 만들기…");
        const dialog = inner.locator(".dialog-wrap").filter({ has: inner.locator(".dialog-title", { hasText: "표 만들기" }) });
        await dialog.waitFor(); await shot("08b-table-create-detail");
        await dialog.locator(".dialog-close").click(); await dialog.waitFor({ state: "detached" });
        assert.equal(await readDoc(), before);
      });
      await check("표/셀·글자·문단 모양의 공통 테마와 확인/취소", async () => {
        await reset(); await clickCell();
        const dialogs = [["table:cell-props", "05-table-dialog"], ["format:char-shape", "06-char-dialog"], ["format:para-shape", "07-para-dialog"]];
        for (const [command, photo] of dialogs) {
          if (command !== "table:cell-props") await selectFirst();
          const result = await frame.evaluate((id) => window.__kodocsEditor.studio.commands.execute(id, undefined, { allowDialog: true }), command);
          assert.equal(result.ok, true);
          const dialog = inner.locator(".modal-overlay .dialog-wrap"); await dialog.waitFor();
          const style = await dialog.evaluate((el) => {
            const css = getComputedStyle(el), title = getComputedStyle(el.querySelector(".dialog-title"));
            const primary = getComputedStyle(el.querySelector(".dialog-btn-primary"));
            const cancel = [...el.querySelectorAll(".dialog-btn:not(.dialog-btn-primary)")].find((button) => /취소/.test(button.textContent));
            const section = el.querySelector("fieldset, .dialog-section");
            return { font: css.fontFamily, radius: css.borderRadius, shadow: css.boxShadow, title: title.backgroundColor,
              primary: primary.backgroundColor, cancel: cancel && getComputedStyle(cancel).backgroundColor,
              section: section && getComputedStyle(section).borderTopWidth };
          });
          assert.match(style.font, /Pretendard/); assert.equal(style.radius, "10px"); assert.notEqual(style.shadow, "none");
          assert.equal(style.title, "rgb(255, 255, 255)"); assert.equal(style.primary, "rgb(46, 111, 242)");
          if (style.cancel) assert.equal(style.cancel, "rgb(255, 255, 255)");
          if (style.section) assert.equal(style.section, "0px");
          await shot(photo); await dialog.locator(".dialog-close").click(); await dialog.waitFor({ state: "detached" });
        }
      });
      await check("오른쪽 클릭 메뉴·쪽 경계·선택/커서 토큰", async () => {
        await reset(); await clickCell();
        await inner.locator(".document-page-canvas").first().click({ button: "right", position: { x: 180, y: 160 } });
        const context = inner.locator(".context-menu"); await context.waitFor();
        const style = await context.evaluate((el) => ({ font: getComputedStyle(el).fontFamily, radius: getComputedStyle(el).borderRadius }));
        assert.match(style.font, /Pretendard/); assert.equal(style.radius, "10px"); assert.equal(await context.locator(".md-icon:visible").count(), 0);
        await shot("09-context-menu"); await page.keyboard.press("Escape");
        assert.deepEqual(await inner.evaluate(() => {
          const css = getComputedStyle(document.documentElement);
          return ["--doc-workspace", "--selection-fill", "--caret-color"].map((key) => css.getPropertyValue(key).trim());
        }), ["#e4e6ea", "#dee8ff", "#2e6ff2"]);
        assert.equal(await inner.locator(".document-page-canvas").first().evaluate((el) => getComputedStyle(el).boxShadow), "none");
        await selectFirst();
        await inner.locator(".selection-highlight").first().waitFor({ state: "visible" });
        // 1.5.2부터 캐럿은 한컴 한글처럼 검정(rhwp 기본값, 패치 035), 글자 블록은 흰 상자를 difference로 겹친 반전(패치 039)
        assert.equal(await inner.locator(".caret").first().evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(0, 0, 0)");
        assert.equal(await inner.locator(".selection-highlight").first().evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(255, 255, 255)");
        assert.equal(await inner.locator(".selection-layer").first().evaluate((el) => getComputedStyle(el).mixBlendMode), "difference");
        assert.deepEqual(errors, []);
      });
    } finally { await browser.close(); }
  }
} finally {
  fs.writeFileSync(path.join(root, "scratch/shell-followup-check.json"), JSON.stringify(report, null, 2));
  await server.close(); fs.rmSync(temp, { recursive: true, force: true });
}
console.log(`Shell follow-up: ${report.cases.filter((entry) => entry.passed).length}/${report.cases.length} passed.`);
