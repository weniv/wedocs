const { app, BrowserWindow, dialog, session, webContents } = require("electron");
const path = require("node:path");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname, ".."), userData = process.env.WEDOCS_STARTUP_PROFILE;
if (!userData) throw new Error("Run npm run shell:startup.");
process.env.WEDOCS_USER_DATA = userData;
app.setPath("userData", userData); app.setAppPath(root);
app.commandLine.appendSwitch("disable-background-networking");
let pendingRecoveryQuestion = false;
const crashes = [];
dialog.showMessageBox = async (...args) => {
  const options = args.at(-1);
  if (/되살릴까요/.test(options.message || "")) { pendingRecoveryQuestion = true; return new Promise(() => {}); }
  return { response: 1 };
};
app.on("web-contents-created", (_event, contents) => contents.on("render-process-gone", (_event, details) => crashes.push(details.reason)));
app.on("child-process-gone", (_event, details) => crashes.push(details.reason));
app.on("ready", () => session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (_details, callback) => callback({ cancel: true })));
require("../desktop/main/main.cjs");
(async () => {
  try {
    await app.whenReady();
    const until = Date.now() + 60000;
    let opened = false;
    while (!opened && Date.now() < until) {
      for (const contents of webContents.getAllWebContents()) if (/\/index\.html/.test(contents.getURL())) {
        opened = await contents.executeJavaScript("window.__kodocsEditor?.engine==='rhwp' && !!window.__kodocsEditor.look && !document.querySelector('.start')").catch(() => false);
        if (opened) break;
      }
      if (!opened) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(opened, true, "질문에 답하기 전에 문서를 연다");
    assert.equal(pendingRecoveryQuestion, true, "보관본 질문도 빠뜨리지 않는다");
    assert.ok(BrowserWindow.getAllWindows().some((win) => win.getTitle().includes("hwp-form")));
    assert.deepEqual(crashes, []);
    console.log("normal startup with pending backup prompt ok"); app.exit(0);
  } catch (error) { console.error(error); app.exit(1); }
})();
