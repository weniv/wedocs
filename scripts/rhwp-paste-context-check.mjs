// Real browser keyboard routes around native paste, subsequent typing and export.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';
import { chromium, firefox, webkit } from 'playwright';
import { HwpxDocument } from '../desktop/hwpx/package.js';
import { listFields } from '../desktop/hwpx/ops.js';
import { findAll } from '../desktop/common/xml.js';
import { waitDocument } from './rhwp-test-utils.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const options = {};
for (const argument of process.argv.slice(2)) {
  if (argument === '--help' && process.argv.length === 3) {
    console.log('node scripts/rhwp-paste-context-check.mjs [--dist-dir=dist-web] [--report=scratch/rhwp-paste-context.json] [--browser=chromium,firefox,webkit]\nTwo generated HWPX inputs in each headless browser: pending bold must not revive after paste, and typing outside a field must remain outside after export and fresh parsing. Uses browser keyboard events and synthetic ClipboardEvent, with exact payload capture. Paths are relative to this repository. Existing output must be a report owned by this checker. Build the web runtime first. No OS keyboard or clipboard operations.');
    process.exit(0);
  }
  const match = /^--(dist-dir|report|browser)=(.+)$/.exec(argument);
  if (!match || Object.hasOwn(options, match[1])) throw new Error(`Unknown or duplicate option: ${argument}. Use --help.`);
  options[match[1]] = match[2];
}
const types = { chromium, firefox, webkit };
const selected = (options.browser || 'chromium,firefox,webkit').split(',');
assert.ok(selected.length > 0 && new Set(selected).size === selected.length && selected.every(name => Object.hasOwn(types, name)), 'Choose unique browser names: chromium,firefox,webkit.');
const dist = fs.realpathSync(path.resolve(root, options['dist-dir'] || 'dist-web'));
const inside = (parent, child) => { const relative = path.relative(parent, child); return !relative || relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative); };
const lstat = file => { try { return fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };
function reportTarget(requested) {
  const target = path.resolve(root, requested || 'scratch/rhwp-paste-context.json');
  assert.equal(path.extname(target).toLowerCase(), '.json', 'Report must be a JSON file.');
  assert.ok(!inside(dist, target), 'Report cannot overwrite the selected runtime.');
  const entry = lstat(target);
  assert.ok(!entry || entry.isFile() && !entry.isSymbolicLink(), 'Existing report must be a regular file.');
  let ancestor = path.dirname(target);
  const missing = [];
  while (!fs.existsSync(ancestor)) {
    assert.ok(!lstat(ancestor)?.isSymbolicLink(), 'Report cannot use a dangling link.');
    missing.unshift(path.basename(ancestor));
    const parent = path.dirname(ancestor); assert.notEqual(parent, ancestor); ancestor = parent;
  }
  const resolved = path.join(fs.realpathSync(ancestor), ...missing, path.basename(target));
  assert.ok(!inside(dist, resolved), 'Report cannot overwrite the runtime through a link.');
  const resolvedEntry = lstat(resolved);
  if (resolvedEntry) {
    assert.ok(resolvedEntry.isFile() && !resolvedEntry.isSymbolicLink(), 'Report must be a regular file.');
    const previous = JSON.parse(fs.readFileSync(resolved, 'utf8'));
    assert.ok(previous.checker === 'rhwp-paste-context-check' && previous.reportVersion === 1
      && Array.isArray(previous.cases) && previous.runtimeBefore && typeof previous.harnessSha256 === 'string', 'Existing file is not this checker\'s report.');
  }
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  return resolved;
}
const output = reportTarget(options.report);
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const fileHash = file => hash(fs.readFileSync(file));
const identity = () => Object.fromEntries(fs.readdirSync(dist, { recursive: true }).filter(name => fs.lstatSync(path.join(dist, name)).isFile()).sort().map(name => [name.replaceAll('\\', '/'), fileHash(path.join(dist, name))]));
const fixtures = ['pending-format', 'field-outside'].map(kind => ({ kind, file: path.join(root, 'tests/fixtures', `rhwp-paste-${kind}.hwpx`) }));
const sourceHashes = Object.fromEntries(fixtures.map(f => [f.kind, fileHash(f.file)]));
const before = identity(), self = fileHash(fileURLToPath(import.meta.url));
const report = { checker: 'rhwp-paste-context-check', reportVersion: 1, startedAt: new Date().toISOString(), scope: 'Headless real browser keyboard route + synthetic onPaste; no OS keyboard or clipboard.',
  dist, manifest: JSON.parse(fs.readFileSync(path.join(dist, 'rhwp-studio/build.json'))), sourceHashes, runtimeBefore: before, harnessSha256: self,
  cases: [], pageErrors: [], cleanupErrors: [], passed: false };
const write = () => fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
const bounded = async (promise, label) => { let timer; try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Cleanup timed out: ${label}`)), 10000); })]); } finally { clearTimeout(timer); } };
const textOf = node => typeof node === 'string' ? node : (node?.children ?? []).map(textOf).join('');
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
let server, activeProcess;
const watchdog = setTimeout(() => { report.timedOut = true; void activeProcess?.kill().catch(error => report.cleanupErrors.push(error.message)); }, 300000);
watchdog.unref();
try {
  server = await preview({ configFile: path.join(root, 'web/vite.config.js'), logLevel: 'error', build: { outDir: dist }, preview: { host: '127.0.0.1', port: 0, strictPort: true } });
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  for (const name of selected) {
    const type = types[name];
    const owned = await type.launchServer({ headless: true });
    activeProcess = owned;
    let browser;
    try {
      browser = await type.connect(owned.wsEndpoint());
      for (const fixture of fixtures) {
        const row = { browser: name, kind: fixture.kind, passed: false };
        report.cases.push(row);
        const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
        page.on('pageerror', error => report.pageErrors.push({ browser: name, kind: fixture.kind, message: error.message }));
        await page.addInitScript(() => { window.showOpenFilePicker = undefined; window.showSaveFilePicker = undefined; });
        await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
        try {
          const original = HwpxDocument.load(fs.readFileSync(fixture.file));
          const originalText = original.text();
          assert.ok(!/[XYZ]/.test(originalText), 'Generated input has no marker characters');
          assert.ok(originalText.length >= 6, 'Generated input supports the tested selection');
          const expectedText = fixture.kind === 'pending-format'
            ? originalText.slice(0, 4) + 'XYZ' + originalText.slice(6)
            : 'XYZ' + originalText;
          row.originalTextSha256 = hash(originalText); row.expectedTextSha256 = hash(expectedText);
          await page.goto(origin);
          await page.waitForFunction(() => !!document.querySelector('iframe.is-active')?.contentWindow?.kodocs);
          let frame = await (await page.locator('iframe.is-active').elementHandle()).contentFrame();
          const chooser = page.waitForEvent('filechooser');
          await frame.evaluate(() => void window.kodocs.openDialog());
          await (await chooser).setFiles(fixture.file);
          await page.waitForFunction(() => document.querySelector('iframe.is-active')?.contentWindow?.__kodocsEditor?.engine === 'rhwp', null, { timeout: 30000 });
          frame = await (await page.locator('iframe.is-active').elementHandle()).contentFrame();
          await waitDocument(frame);
          const inner = await (await frame.locator('.rhwp-mount iframe').elementHandle()).contentFrame();
          await inner.locator('.document-page-canvas').first().waitFor();
          await frame.evaluate(() => window.__kodocsEditor.focus());
          await page.keyboard.press(mod === 'Meta' ? 'Meta+ArrowUp' : 'Control+Home');
          await page.keyboard.press('Home');
          if (fixture.kind === 'pending-format') {
            for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
            await page.keyboard.press(`${mod}+b`);
            await page.keyboard.press('Shift+ArrowLeft');
            await page.keyboard.press('Shift+ArrowLeft');
          } else {
            await page.keyboard.press('Shift+ArrowLeft');
          }
          // Do not request formatting state between selection and paste: such a
          // read can normalize a pending format and conceal the regression.
          row.paste = await inner.evaluate(() => {
            const target = document.querySelector('textarea[aria-label="문서 편집 입력"]');
            if (!target || document.activeElement !== target) throw new Error('Native editor input is not focused');
            const data = new DataTransfer(); data.setData('text/plain', 'XY');
            const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
            Object.defineProperty(event, 'clipboardData', { value: data });
            let observed;
            target.addEventListener('paste', value => { observed = value.clipboardData.getData('text/plain'); }, { once: true, capture: true });
            target.dispatchEvent(event);
            return { observed, defaultPrevented: event.defaultPrevented, trusted: event.isTrusted };
          });
          assert.equal(row.paste.observed, 'XY'); assert.equal(row.paste.defaultPrevented, true);
          await page.keyboard.insertText('Z');
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          const bytes = Uint8Array.from(await frame.evaluate(async () => Array.from(await window.__kodocsEditor.toBytes())));
          const doc = HwpxDocument.load(bytes);
          row.exportSha256 = hash(bytes); row.textSha256 = hash(doc.text());
          assert.equal(doc.text(), expectedText, 'The selected replacement or start insertion and next input reach the exact expected positions');
          row.exactExpectedText = true;
          if (fixture.kind === 'pending-format') {
            const runs = doc.sections.flatMap(section => findAll(section.xml.root, 'hp:run')).filter(run => findAll(run, 'hp:t').some(text => textOf(text).includes('Z')));
            assert.equal(runs.length, 1, 'Unique typed marker has one character style');
            row.typedCharacterBold = doc.header.charPr(runs[0].attrs.charPrIDRef)?.bold === true;
            assert.equal(row.typedCharacterBold, false, 'Paste cannot revive stale bold on subsequent input');
          } else {
            const initialFields = listFields(original), finalFields = listFields(doc);
            assert.equal(initialFields.length, 1); assert.equal(finalFields.length, 1);
            row.beforeFieldLength = initialFields[0].text.length; row.afterFieldLength = finalFields[0].text.length;
            row.beforeFieldTextSha256 = hash(initialFields[0].text); row.afterFieldTextSha256 = hash(finalFields[0].text);
            assert.equal(row.afterFieldLength, row.beforeFieldLength, 'Input outside a field start remains outside');
            assert.equal(finalFields[0].text, initialFields[0].text, 'The exported field keeps its exact original value');
          }
          row.passed = true;
        } catch (error) { row.error = error.message; }
        finally { try { await bounded(page.close(), 'page'); } catch (error) { report.cleanupErrors.push(error.message); } write(); }
        console.log(JSON.stringify(row));
      }
    } finally {
      try { if (browser) await bounded(browser.close(), `${name} connection`); } catch (error) { report.cleanupErrors.push(error.message); }
      try { await bounded(owned.close(), `${name} process`); }
      catch (error) {
        report.cleanupErrors.push(error.message);
        try { await bounded(owned.kill(), `${name} forced process`); }
        catch (killError) {
          report.cleanupErrors.push(killError.message);
          const child = owned.process();
          if (child.exitCode === null && child.signalCode === null) {
            try {
              child.kill('SIGKILL');
              await bounded(new Promise(resolve => {
                if (child.exitCode !== null || child.signalCode !== null) resolve();
                else child.once('exit', resolve);
              }), `${name} child exit`);
            } catch (exitError) { report.cleanupErrors.push(exitError.message); }
          }
        }
      }
      if (owned.process().exitCode === null && owned.process().signalCode === null) report.cleanupErrors.push(`${name} process remains live`);
      activeProcess = null;
    }
  }
  report.completed = true;
} catch (error) { report.error = error.message; }
finally {
  clearTimeout(watchdog);
  if (server) {
    try { await bounded(new Promise((resolve, reject) => { server.httpServer.close(error => error ? reject(error) : resolve()); server.httpServer.closeAllConnections?.(); }), 'preview server'); }
    catch (error) { report.cleanupErrors.push(error.message); }
  }
  report.runtimeUnchanged = JSON.stringify(identity()) === JSON.stringify(before);
  report.harnessUnchanged = fileHash(fileURLToPath(import.meta.url)) === self;
  report.fixturesUnchanged = fixtures.every(f => fileHash(f.file) === sourceHashes[f.kind]);
  report.endedAt = new Date().toISOString();
  report.passed = report.completed === true && report.cases.length === fixtures.length * selected.length && report.cases.every(row => row.passed) && report.pageErrors.length === 0 && report.cleanupErrors.length === 0 && report.runtimeUnchanged && report.harnessUnchanged && report.fixturesUnchanged && !report.timedOut;
  write();
}
console.log(JSON.stringify({ passed: report.passed, cases: report.cases.filter(row => row.passed).length, report: output }));
if (!report.passed) process.exitCode = 1;
