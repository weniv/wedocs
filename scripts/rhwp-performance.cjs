// smoke와 같은 실제 Electron 앱에서 숫자만 모은다.
const { app, webContents, dialog } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const temp = process.env.WENOTE_RHWP_PERF_ROOT, root = process.env.WENOTE_RHWP_PERF_APP;
if (!temp || !root) throw new Error("node scripts/rhwp-performance.mjs");
const copy = path.join(temp, "performance.hwpx"), userData = path.join(temp, "user-data");
fs.mkdirSync(userData, { recursive: true });
process.env.WEDOCS_USER_DATA = userData;
process.env.WEDOCS_SMOKE = "1";
app.setPath("userData", userData);
app.setAppPath(root);
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
let stage = "start";
const metrics = { measuredAt: new Date().toISOString(), sourceBytes: fs.statSync(copy).size };
const began = performance.now();
const progress = setInterval(() => fs.writeFileSync(path.join(root, "scratch/rhwp-performance-progress.json"), JSON.stringify({ stage, elapsedMs: Math.round(performance.now() - began) })), 1000);
dialog.showMessageBox = async () => ({ response: 1 });
const waitFor = async (fn, timeout = 300000) => {
  const end = performance.now() + timeout;
  while (performance.now() < end) {
    let timer;
    const result = await Promise.race([
      Promise.resolve().then(fn).catch(() => null),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), Math.min(10000, end - performance.now())); }),
    ]).finally(() => clearTimeout(timer));
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("TIMEOUT");
};
require(path.join(root, "desktop/main/main.cjs"));
(async () => {
  try {
    await app.whenReady();
    const view = await waitFor(async () => {
      for (const contents of webContents.getAllWebContents()) if (/\/index\.html$/.test(contents.getURL()) && await contents.executeJavaScript("!!document.querySelector('.start')")) return contents;
      return null;
    }, 30000);
    stage = "open";
    const started = performance.now();
    await view.executeJavaScript(`window.kodocs.openPaths([${JSON.stringify(copy)}])`);
    const engine = await waitFor(() => view.executeJavaScript("window.__kodocsEditor?.engine || (window.__kodocsEditor ? 'legacy' : null)"));
    if (engine !== "rhwp") { metrics.fallback = true; throw new Error("FALLBACK"); }
    metrics.openMs = Math.round(performance.now() - started);
    const memory = () => app.getAppMetrics().find((metric) => metric.pid === view.getOSProcessId())?.memory || null;
    metrics.openMemory = memory();
    metrics.pages = await view.executeJavaScript("window.__kodocsEditor.studio.pageCount()");
    stage = "read";
    metrics.readMs = await view.executeJavaScript("(async () => { const start = performance.now(); await window.__kodocsEditor.runAi('read_document', { from: 1, to: 1 }); return Math.round(performance.now() - start); })()");
    metrics.readMemory = memory();
    const edits = Number(process.env.WENOTE_RHWP_PERF_EDITS || 0);
    if (edits) {
      metrics.edits = [];
      for (let i = 1; i <= edits; i += 1) {
        stage = `edit-${i}`;
        const editMs = await view.executeJavaScript(`(async () => {
          const start = performance.now();
          await window.__kodocsEditor.runAi('insert_content', { after: 0, markdown: '성능 점검 ${i}' });
          return Math.round(performance.now() - start);
        })()`);
        metrics.edits.push({ editMs, memory: memory() });
      }
      if (process.env.WENOTE_RHWP_PERF_RECOVER === "1") {
        stage = "backup";
        const backupStarted = performance.now(), dir = path.join(userData, "backups");
        const backup = await waitFor(async () => {
          if (!fs.existsSync(dir)) return null;
          for (const name of fs.readdirSync(dir).filter((value) => value.endsWith(".json"))) {
            const meta = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
            const file = path.join(dir, `${name.slice(0, -5)}.hwpx`);
            if (meta.filePath === copy && meta.revision?.sha256 && fs.existsSync(file) && fs.statSync(file).size > 0) return file;
          }
          return null;
        }, 90000);
        metrics.backupMs = Math.round(performance.now() - backupStarted);
        metrics.backupBytes = fs.statSync(backup).size;
        stage = "crash-recovery";
        const recoveryStarted = performance.now();
        view.forcefullyCrashRenderer();
        await waitFor(async () => !view.isCrashed() && view.executeJavaScript(`(async () => {
          const editor = window.__kodocsEditor;
          return editor?.engine === 'rhwp' && editor.dirty && (await editor.text()).includes('성능 점검 ${edits}');
        })()`), 120000);
        metrics.recovered = true;
        metrics.recoveryMs = Math.round(performance.now() - recoveryStarted);
        metrics.recoveredMemory = memory();
      }
      stage = "undo";
      const undoStarted = performance.now();
      metrics.undoSteps = await view.executeJavaScript(`window.__kodocsEditor.undo(${edits})`);
      metrics.undoMs = Math.round(performance.now() - undoStarted);
      metrics.undoMemory = memory();
    }
    stage = "save";
    Object.assign(metrics, await view.executeJavaScript(`(async () => {
      const start = performance.now(), timer = setInterval(() => document.querySelector('.rhwp-loss-dialog button:last-child')?.click(), 100);
      try {
        const e = window.__kodocsEditor, snapshot = await e.prepareSave();
        if (!snapshot) return { saved: false, saveMs: Math.round(performance.now() - start) };
        const result = await window.kodocs.save({ bytes: snapshot.bytes, format: 'hwpx' });
        if (result && !result.error) await e.markSaved(snapshot.version);
        return { saved: !!result && !result.error, saveMs: Math.round(performance.now() - start) };
      } finally { clearInterval(timer); }
    })()`));
    metrics.savedBytes = fs.statSync(copy).size;
    metrics.savedMemory = memory();
    metrics.totalMs = Math.round(performance.now() - began);
  } catch (error) {
    metrics.failed = true;
    metrics.failedStage = stage;
    metrics.errorType = error.name;
    metrics.elapsedMs = Math.round(performance.now() - began);
  }
  clearInterval(progress);
  console.log(JSON.stringify(metrics));
  app.exit(metrics.failed || !metrics.saved ? 1 : 0);
})();
