// 실제 Windows 메뉴 줄을 포함한 합성 HWPX 창을 촬영한다. 임시 사용자 설정만 쓴다.
const { app, BrowserWindow, Menu, webContents, desktopCapturer } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");
const temp = process.env.WEDOCS_SHELL_ROOT || fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-shell-electron-"));
const userData = path.join(temp, "user-data");
fs.mkdirSync(userData);
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ guideShown: true, windowBounds: { x: 40, y: 30, width: 1440, height: 1000 } }));
process.env.WEDOCS_USER_DATA = userData;
process.env.WEDOCS_SMOKE = "1";
app.setPath("userData", userData);
app.setAppPath(root);
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
const failures = [], cases = [];
const passed = (name) => { cases.push(name); console.log(`PASS Electron: ${name}`); };
app.on("web-contents-created", (_event, contents) => contents.on("console-message", (event) => {
  if (event.level === "error" && !/Autofill/.test(event.message)) failures.push(event.message);
}));
const wait = async (fn, label) => {
  const end = Date.now() + 120000;
  while (Date.now() < end) {
    let timeout;
    const value = await Promise.race([Promise.resolve().then(fn).catch(() => null),
      new Promise((resolve) => { timeout = setTimeout(() => resolve(null), 3000); })]).finally(() => clearTimeout(timeout));
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Electron check timed out: ${label}`);
};
require("../desktop/main/main.cjs");
(async () => {
  try {
    await app.whenReady();
    const { sampleDocument } = await import("../tests/helpers.mjs");
    const source = sampleDocument("# AI와 함께 쓰는 문서\n\n2026년 가을 · 문서 작업 안내\n\n문서의 내용에 집중하세요. AI가 고친 부분은 화면에서 바로 확인할 수 있어요.\n\n## 이번 주 작업\n\n| 할 일 | 진행 상태 |\n| --- | --- |\n| 문서 초안 정리 | 검토 중 |\n| 회의 내용 반영 | 준비됨 |\n| 최종 문서 확인 | 예정 |\n\n필요한 도구는 가까이에, 나머지는 더보기에 담았어요.").toBytes();
    const file = path.join(temp, "함께 쓰는 문서.hwpx"); fs.writeFileSync(file, source);
    const view = await wait(async () => {
      for (const contents of webContents.getAllWebContents()) if (/\/index\.html/.test(contents.getURL()) && await contents.executeJavaScript("!!window.kodocs")) return contents;
    }, "문서 탭");
    await view.executeJavaScript(`window.kodocs.openPaths(${JSON.stringify([file])})`);
    await wait(() => view.executeJavaScript("window.__kodocsEditor?.engine === 'rhwp' && typeof window.__kodocsEditor.look?.showMarginGuides === 'boolean'"), "HWPX 준비");
    const win = BrowserWindow.getAllWindows()[0];
    assert.deepEqual(Menu.getApplicationMenu().items.map((item) => item.label).filter((label) => ![app.name, "윈도우"].includes(label)), ["파일", "편집", "보기", "입력", "서식", "쪽", "표", "도구", "AI", "도움말"]);
    if (process.platform === "win32") { assert.equal(win.isMenuBarAutoHide(), false); assert.equal(win.isMenuBarVisible(), true); }
    passed("메뉴 10개·Windows 메뉴 줄 항상 보임");
    const item = (top, label) => Menu.getApplicationMenu().items.find((entry) => entry.label === top).submenu.items.find((entry) => entry.label === label);
    const size = await view.executeJavaScript("(async()=>{await window.__kodocsEditor.studio.focusTarget({kind:'body_paragraph',section:0,paragraph:0,charOffset:0,length:12});return window.__kodocsEditor.look.size;})()");
    item("서식", "글자 크게").click();
    await wait(() => view.executeJavaScript(`window.__kodocsEditor.look.size === ${size + 1}`), "네이티브 글자 크게");
    item("서식", "글자 작게").click();
    await wait(() => view.executeJavaScript(`window.__kodocsEditor.look.size === ${size}`), "네이티브 글자 작게");
    passed("네이티브 서식 메뉴의 실제 크기 변경");
    const margin = item("보기", "여백 표시"); assert.equal(margin.checked, true);
    margin.click(margin, win);
    await wait(() => view.executeJavaScript("window.__kodocsEditor.look.showMarginGuides === false"), "여백 끔");
    assert.equal(JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8")).showMarginGuides, false);
    item("파일", "새 문서").click();
    await wait(async () => {
      for (const contents of webContents.getAllWebContents()) if (contents !== view && /\/index\.html/.test(contents.getURL())
        && await contents.executeJavaScript("window.__kodocsEditor?.look?.showMarginGuides === false")) return true;
    }, "새 탭의 설정 복원");
    assert.equal(item("보기", "여백 표시").checked, false);
    const restore = item("보기", "여백 표시"); restore.click(restore, win);
    await wait(() => view.executeJavaScript("window.__kodocsEditor.look.showMarginGuides === true"), "여백 다시 켬");
    passed("네이티브 체크 메뉴·설정 저장·새 탭에서 복원");
    await view.executeJavaScript(`window.kodocs.openPaths(${JSON.stringify([file])})`);
    await view.executeJavaScript(`window.__kodocsEditor.studio.loadFile(new Uint8Array(${JSON.stringify(Array.from(source))}), '함께 쓰는 문서.hwpx', {skipUnsavedGuard:true,suppressDialogs:true})`);
    win.setBounds({ x: 40, y: 30, width: 1440, height: 1000 }); win.show(); win.focus();
    await view.executeJavaScript("window.__kodocsEditor.studio.element.contentDocument.fonts.ready.then(()=>true)");
    await wait(() => view.executeJavaScript("!!window.__kodocsEditor.studio.element.contentDocument.querySelector('.document-page-canvas')"), "쪽 렌더링");
    await new Promise((resolve) => setTimeout(resolve, 500));
    const sources = await desktopCapturer.getSources({ types: ["window"], thumbnailSize: { width: 1440, height: 1000 }, fetchWindowIcons: false });
    const capture = sources.find((source) => source.id === win.getMediaSourceId());
    assert.ok(capture && !capture.thumbnail.isEmpty(), "앱 창 전체 캡처");
    const shot = path.join(root, "scratch/shell-shots/followup-01-electron-hwpx.png");
    fs.writeFileSync(shot, capture.thumbnail.toPNG());
    passed("네이티브 메뉴 줄·HWPX를 포함한 Electron 창 PNG");
    await require("./shell-followup2-electron.cjs")({ root, temp, win, view, wait, passed });
    assert.deepEqual(failures, []);
    fs.writeFileSync(path.join(root, "scratch/shell-followup-electron.json"), JSON.stringify({ passed: true, cases, screenshot: path.relative(root, shot) }, null, 2));
    app.exit(0);
  } catch (error) {
    console.error(error);
    fs.writeFileSync(path.join(root, "scratch/shell-followup-electron.json"), JSON.stringify({ passed: false, cases, error: error.stack }, null, 2));
    app.exit(1);
  }
})();
