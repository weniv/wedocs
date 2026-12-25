// Word 문서의 쪽 나누기: Word로 뽑은 PDF와 쪽마다 같은 글이 놓이는지 본다.
// 견본(tests/fixtures/word-pages)은 Word로 만든 지어낸 글이고, pages.json은 그 PDF의 쪽별 글이다.
//   sections: 표지·본문 구역과 탭 머리글, even-odd-first: 첫 쪽·짝수 쪽 머리글과 전체 쪽수, tall-header: 여백보다 큰 머리글,
//   footnotes: 각주, tables: 행 나누기·머리글 행 반복·세로로 합친 칸·정한 높이
// 글자 폭이 글꼴에 달려 있어 맑은 고딕이 있는 Windows에서만 본다 (없으면 건너뛴다).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { preview } from "vite";
import { chromium, firefox, webkit } from "playwright";

const root = fileURLToPath(new URL("../", import.meta.url));
const folder = path.join(root, "tests/fixtures/word-pages");
// _papers: 쪽마다의 종이 크기 (pt, 구역마다 용지가 다른 견본)
const { _papers: papers, ...expected } = JSON.parse(fs.readFileSync(path.join(folder, "pages.json"), "utf8"));
if (!fs.existsSync(path.join(process.env.WINDIR || "/", "Fonts/malgun.ttf"))) {
  console.log("word:pages 건너뜀 - 맑은 고딕이 없어 Word와 줄을 견줄 수 없습니다.");
  process.exit(0);
}
const only = process.argv.find((arg) => arg.startsWith("--browser="))?.slice(10);
const browsers = Object.entries({ chromium, firefox, webkit }).filter(([name]) => !only || name === only);
assert.ok(browsers.length, `모르는 브라우저: ${only}`);
const server = await preview({ configFile: path.join(root, "web/vite.config.js"), preview: { host: "127.0.0.1", port: 0 } });
let failed = 0;
for (const [engine, type] of browsers) {
  const browser = await type.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.addInitScript(() => { window.showOpenFilePicker = undefined; window.showSaveFilePicker = undefined; });
    await page.goto(server.resolvedUrls.local[0]);
    const active = async () => (await page.locator("iframe.is-active").elementHandle()).contentFrame();
    await page.waitForFunction(() => !!document.querySelector("iframe.is-active")?.contentWindow?.kodocs);
    for (const [name, pages] of Object.entries(expected)) {
      const chooser = page.waitForEvent("filechooser");
      await (await active()).evaluate(() => { void window.kodocs.openDialog(); });
      await (await chooser).setFiles(path.join(folder, `${name}.docx`));
      await page.waitForFunction((title) => document.title.includes(title) && !!document.querySelector("iframe.is-active")?.contentWindow?.__kodocsEditor, name);
      const frame = await active();
      await frame.waitForFunction(() => document.fonts.status === "loaded" && document.querySelector(".kodocs-editor")?.dataset.paginationPending === "false");
      await page.waitForTimeout(400); // 종이는 쪽을 나눈 다음 그림 차례에 그려진다
      // 글자마다 놓인 쪽을 센다 (머리글·바닥글·각주·되풀이한 머리글 행도 함께)
      const found = await frame.evaluate(() => {
        const editor = document.querySelector(".kodocs-editor"), sheets = [...document.querySelectorAll(".sheets > .sheet")].map((el) => el.getBoundingClientRect());
        const out = sheets.map(() => ""), walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT), range = document.createRange();
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          for (let i = 0; i < node.length; i += 1) {
            if (/\s/.test(node.data[i])) continue;
            range.setStart(node, i);
            range.setEnd(node, i + 1);
            const r = range.getBoundingClientRect(), y = (r.top + r.bottom) / 2, k = sheets.findIndex((sheet) => y >= sheet.top && y <= sheet.bottom);
            if (r.height && k >= 0) out[k] += node.data[i];
          }
        }
        return out;
      });
      const sorted = (text) => [...text].sort().join("");
      const wrong = Array.from({ length: Math.max(pages.length, found.length) }, (_, k) => k).filter((k) => sorted(pages[k] || "") !== sorted(found[k] || ""));
      const sizes = papers[name] && await frame.evaluate(() => [...document.querySelectorAll(".sheets > .sheet")].map((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.width * 0.75), Math.round(r.height * 0.75)]; }));
      if (sizes) for (const [k, size] of papers[name].entries()) if (!wrong.includes(k) && size.some((value, i) => Math.abs(value - (sizes[k]?.[i] ?? 0)) > 1)) { console.log(`  ${k + 1}쪽 종이: Word ${size.join("×")}, wedocs ${sizes[k]?.join("×")}`); wrong.push(k); }
      // AI가 받는 화면 배치 보고: Word와 쪽이 같은 문서이니 본문 여백을 넘는 쪽이 없다고 나와야 한다 (머리글이나 가로 쪽을 넘침으로 세지 않는다)
      const over = (await frame.evaluate(() => window.__kodocsEditor.layoutInfo())).split("\n").find((line) => line.startsWith("본문 여백을 넘는"));
      if (!over?.endsWith(": 없음")) { console.log(`  배치 보고가 틀려요: ${over}`); failed += 1; }
      if (wrong.length) failed += 1;
      console.log(`${wrong.length ? "✗" : "✓"} ${engine} ${name}: Word ${pages.length}쪽, wedocs ${found.length}쪽${wrong.length ? `, 글이 다른 쪽 ${wrong.map((k) => `${k + 1}(${(pages[k] || "").length}자 / ${(found[k] || "").length}자)`).join(", ")}` : ", 쪽마다 같은 글"}`);
    }
  } finally {
    await browser.close();
  }
}
await server.close();
assert.equal(failed, 0, `쪽마다의 글이나 배치 보고가 Word와 다른 견본 ${failed}개`);
