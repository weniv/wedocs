// 빌드 결과를 실제 브라우저에서 열기 → 입력 → 실행 취소/다시 실행 → 저장 → 재열기.
// --samples=<폴더>는 로컬 업무 문서 검사. 파일 내용은 서버·저장소에 보내지 않는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit } from 'playwright';
import { preview } from 'vite';
import { createWebFixtures } from './web-fixtures.mjs';
import { FORMATS } from '../desktop/formats.js';
import { isRhwp, waitDocument, typeAtStart, acceptLossIfShown, rhwpLayout, assertRhwp } from './rhwp-test-utils.mjs';

const option = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const root = fileURLToPath(new URL('../', import.meta.url));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'kodocs-web-'));
const report = [];
const pause = ms => new Promise(r => setTimeout(r, ms));
// ?? ?? ??? ?? ?? ?? ???. ?? ??? ?? ??? ??.
const offline = (target, url) => target.route('**/*', route => new URL(route.request().url()).origin === new URL(url).origin ? route.continue() : route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
let server;

// 종이의 실제 화면 좌표와 글자 좌표를 비교한다. 정수 offsetWidth를 쓰지 않는다.
function inspectLayout() {
  const e = window.__kodocsEditor, dom = e.view.dom, box = dom.getBoundingClientRect();
  const scale = box.width / parseFloat(getComputedStyle(dom).width);
  const sheets = document.querySelectorAll('.sheets > .sheet');
  // 구역마다 용지가 다르면 쪽은 가장 긴 용지의 높이로 벌려 놓고, 본문 자리는 쪽마다 다르다
  const stride = sheets.length > 1 ? parseFloat(sheets[1].style.top) : Infinity;
  // 원래 프로그램의 쪽 경계를 지키려고 아래 여백에 조금 넘치게 둔 쪽 (plugins.js paginationSlack)
  const slackPages = new Set((dom.dataset.paginationSlack || '').split(',').filter(Boolean).map(Number));
  const slack = parseFloat(dom.dataset.paginationSlackPx) || 0;
  const violations = [];
  const walker = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT);
  let text, lines = 0;
  while ((text = walker.nextNode())) {
    if (!text.textContent.trim() || text.parentElement.closest('.page-gap,.page-numbers,.docx-running,.is-floating')) continue;
    const range = document.createRange(); range.selectNodeContents(text);
    for (const r of range.getClientRects()) {
      if (r.width < 1 || r.height < 1) continue;
      lines++;
      const y = (r.top - box.top) / scale, end = (r.bottom - box.top) / scale;
      const k = Math.max(0, Math.floor((y + end) / 2 / stride)), start = k && k * stride, body = e.bodyArea(k);
      if (y < start + body.top - 3 || end > start + body.bottom + 3 + (slackPages.has(k) ? slack : 0)) {
        // 보고서에 사용자 문서 본문을 남기지 않는다.
        violations.push({ page: k + 1, top: y, bottom: end });
      }
    }
  }
  return { pages: document.querySelectorAll('.sheet').length, lines, violations };
}

async function activeFrame(page) {
  await page.waitForFunction(() => !!document.querySelector('iframe.is-active')?.contentWindow?.kodocs);
  return (await page.locator('iframe.is-active').elementHandle()).contentFrame();
}

async function open(page, file) {
  const frame = await activeFrame(page), chooser = page.waitForEvent('filechooser');
  await frame.evaluate(() => { void window.kodocs.openDialog(); });
  await (await chooser).setFiles(file);
  await page.waitForFunction(name => document.title.includes(name) && !!document.querySelector('iframe.is-active')?.contentWindow?.__kodocsEditor, path.basename(file), { timeout: 120000 });
  const loaded = await activeFrame(page);
  await loaded.evaluate(() => document.fonts.ready);
  await waitDocument(loaded);
  await pause(300);
  await loaded.evaluate(() => document.fonts.ready);
  await waitDocument(loaded);
  return loaded;
}

async function check(browser, browserName, item, url, round) {
  const file = item.file instanceof URL ? fileURLToPath(item.file) : item.file;
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  await offline(page, url);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => { window.showOpenFilePicker = undefined; window.showSaveFilePicker = undefined; });
  const result = { browser: browserName, file: path.basename(file), round };
  try {
    await page.goto(url);
    let frame = await open(page, file);
    if (/\.hwpx$/i.test(file)) {
      await assertRhwp(frame);
      const layout = await rhwpLayout(frame);
      assert.ok(layout.pages >= 1);
      if (item.rhwpPages) assert.equal(layout.pages, item.rhwpPages, '고정판 rhwp 쪽 수');
      if (item.minPages) assert.ok(layout.pages >= item.minPages);
      for (const expected of item.rhwpOnPage || []) assert.ok(layout.texts[expected.page - 1]?.includes(expected.text.replace(/\s+/g, '')), '명시한 쪽 나눔의 글 자리');
      for (const expected of item.shapes || []) assert.ok(layout.texts.some((text) => text.includes(expected.text.replace(/\s+/g, ''))), 'SVG에 글상자 본문을 그린다');
      const original = await frame.evaluate(() => window.__kodocsEditor.text());
      await typeAtStart(page, frame, '검증 완료 ');
      const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
      await page.keyboard.press(`${mod}+z`);
      assert.equal(await frame.evaluate(() => window.__kodocsEditor.text()), original, 'rhwp 타자 실행 취소');
      await page.keyboard.press(`${mod}+Shift+z`);
      const edited = await frame.evaluate(() => window.__kodocsEditor.text());
      assert.equal(edited.replace('검증 완료 ', ''), original);
      assert.ok(edited.includes('검증 완료 '));
      const download = page.waitForEvent('download', { timeout: 120000 });
      await page.keyboard.press(`${mod}+s`);
      await acceptLossIfShown(frame);
      const saved = path.join(temp, `${browserName}-${round}-${path.basename(file)}`);
      await (await download).saveAs(saved);
      assert.equal(FORMATS.hwpx.load(fs.readFileSync(saved)).text(), edited, 'rhwp 저장본을 독립 엔진으로 확인');
      frame = await open(page, saved);
      await assertRhwp(frame);
      assert.equal(await frame.evaluate(() => window.__kodocsEditor.text()), edited);
      assert.equal(await frame.evaluate(() => window.__kodocsEditor.studio.pageCount()), layout.pages, '재열어도 쪽 수 보존');
      assert.deepEqual(errors, []);
      Object.assign(result, { status: 'passed', pages: layout.pages, lines: layout.lines, engine: 'rhwp' });
      console.log(`PASS ${browserName} ${path.basename(file)} round=${round} rhwp pages=${layout.pages}`);
      return;
    }
    let layout = await frame.evaluate(inspectLayout);
    assert.equal(layout.violations.length, 0, `본문의 쪽 여백 침범: ${JSON.stringify(layout.violations.slice(0, 5))}`);
    if (item.pages) assert.equal(layout.pages, item.pages);
    if (item.minPages) assert.ok(layout.pages >= item.minPages);
    for (const expected of item.onPage || []) {
      // 글이 놓인 쪽 (쪽 나누기)
      const position = await frame.evaluate(text => {
        const e = window.__kodocsEditor, dom = e.view.dom, box = dom.getBoundingClientRect();
        const scale = box.width / parseFloat(getComputedStyle(dom).width);
        const sheets = document.querySelectorAll('.sheets > .sheet'), stride = sheets.length > 1 ? parseFloat(sheets[1].style.top) : Infinity;
        const walker = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT);
        for (let node; (node = walker.nextNode());) {
          const at = node.textContent.indexOf(text);
          if (at < 0) continue;
          const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + text.length);
          const y = (range.getBoundingClientRect().top - box.top) / scale;
          const k = Math.floor(y / stride);
          return { page: k + 1, offset: y - (k && k * stride), top: e.bodyArea(k).top };
        }
        return null;
      }, expected.text);
      assert.equal(position?.page, expected.page, `쪽 나누기: ${expected.text}`);
      if (expected.atTop) assert.ok(position.offset <= position.top + 32, `쪽 첫머리 여백 중복: ${JSON.stringify(position)}`);
    }
    for (const expected of item.shapes || []) {
      // 글상자: 상자와 그 안의 글이 보인다 (높이는 hp:sz대로)
      const shape = await frame.evaluate(text => {
        const box = [...document.querySelectorAll('.kodocs-editor .hwp-shape')].find(el => el.textContent.includes(text));
        return box ? { height: box.getBoundingClientRect().height / (box.getBoundingClientRect().width / box.offsetWidth || 1), badge: !!document.querySelector('.kodocs-editor .kind-shape') } : null;
      }, expected.text);
      assert.ok(shape, `글상자 글: ${expected.text}`);
      assert.ok(Math.abs(shape.height - expected.height) < 2, `글상자 높이 ${shape.height}`);
      assert.equal(shape.badge, false, '[그리기 개체] 표시 대신 그린다');
    }
    for (const expected of item.lines || []) {
      // 한글이 저장한 줄 나눔을 따른 문단의 줄 수
      const count = await frame.evaluate(text => {
        const p = [...document.querySelectorAll('.kodocs-editor p')].find(el => el.textContent.includes(text));
        const tops = new Set();
        const range = document.createRange(); range.selectNodeContents(p);
        for (const r of range.getClientRects()) if (r.height > 0.5 && r.width > 0.5) tops.add(Math.round(r.top));
        return tops.size;
      }, expected.text);
      if (expected.count) assert.equal(count, expected.count, `한글 줄 나눔 따르기: ${expected.text}`);
      if (expected.minCount) assert.ok(count >= expected.minCount, `엉터리 줄 배치는 접기: ${expected.text} (${count}줄)`);
    }
    // 외부 글꼴이 없는 Mac·Linux에서도 쓰는 번들 글꼴과 비정수 확대 배율.
    await frame.addStyleTag({ content: '.kodocs-editor,.kodocs-editor [class*=cp-]{font-family:KodocsSerif !important}' });
    await frame.evaluate(() => document.fonts.ready);
    for (const zoom of [0.85, 1.25, 1]) {
      await frame.evaluate(zoom => { document.querySelector('.kodocs').style.transform = `scale(${zoom})`; window.__kodocsEditor.remeasure(); }, zoom);
      await frame.waitForFunction(() => document.querySelector('.kodocs-editor')?.dataset.paginationPending === 'false');
      await pause(250);
      layout = await frame.evaluate(inspectLayout);
      assert.equal(layout.violations.length, 0, `배율 ${zoom}: ${JSON.stringify(layout.violations.slice(0, 5))}`);
    }
    const original = await frame.evaluate(() => window.__kodocsEditor.text());
    await frame.locator('.kodocs-editor').focus();
    await frame.evaluate(() => { const e = window.__kodocsEditor; let pos; e.view.state.doc.descendants((n, p) => { if (pos === undefined && n.isText && n.text.trim()) pos = p; }); e.view.dispatch(e.view.state.tr.setSelection(e.view.state.selection.constructor.near(e.view.state.doc.resolve(pos || 1)))); });
    await page.keyboard.insertText('검증 완료 ');
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    await page.keyboard.press(`${mod}+z`);
    assert.ok(await frame.evaluate(() => window.__kodocsEditor.text()) === original, '실행 취소 후 본문 보존');
    await page.keyboard.press(`${mod}+Shift+z`);
    const edited = await frame.evaluate(() => window.__kodocsEditor.text());
    assert.ok(edited.includes('검증 완료 '));
    assert.ok(edited.replace('검증 완료 ', '') === original, '고친 곳 밖의 본문 보존');
    const download = page.waitForEvent('download', { timeout: 120000 });
    await page.keyboard.press(`${mod}+s`);
    const saved = path.join(temp, `${browserName}-${round}-${path.basename(file)}`);
    await (await download).saveAs(saved);
    // 브라우저만 같은 오류를 반복하지 않도록 독립 Node 엔진으로도 읽는다.
    const format = path.extname(file).slice(1).toLowerCase();
    const reopened = FORMATS[format].load(fs.readFileSync(saved));
    assert.ok(reopened.text() === edited, 'Node 엔진에서 저장본 본문 일치');
    const source = FORMATS[format].load(fs.readFileSync(file));
    for (const [name, bytes] of source.files) {
      if (/^(BinData\/|word\/media\/)/.test(name)) assert.deepEqual(reopened.files.get(name), bytes, `그림 보존: ${name}`);
    }
    frame = await open(page, saved);
    assert.ok(await frame.evaluate(() => window.__kodocsEditor.text()) === edited, '브라우저에서 재열기 후 본문 일치');
    layout = await frame.evaluate(inspectLayout);
    assert.equal(layout.violations.length, 0, `다시 열기: ${JSON.stringify(layout.violations.slice(0, 5))}`);
    assert.deepEqual(errors, []);
    result.status = 'passed'; result.pages = layout.pages; result.lines = layout.lines;
    console.log(`PASS ${browserName} ${path.basename(file)} round=${round} pages=${layout.pages}`);
  } catch (error) {
    result.status = 'failed'; result.error = error.message;
    console.error(`FAIL ${browserName} ${path.basename(file)}: ${error.message}`);
    process.exitCode = 1;
  } finally { report.push(result); await page.close(); }
}

async function checkRejectedFiles(browser, url) {
  const page = await browser.newPage();
  await offline(page, url);
  await page.addInitScript(() => { window.showOpenFilePicker = undefined; });
  try {
    await page.goto(url);
    for (const name of ['옛 문서.hwp', '손상.hwpx']) {
      const file = path.join(temp, name); fs.writeFileSync(file, 'not a document');
      const frame = await activeFrame(page), chooser = page.waitForEvent('filechooser');
      await frame.evaluate(() => { void window.kodocs.openDialog(); });
      await (await chooser).setFiles(file);
      await page.locator('[role=alertdialog]').waitFor();
      const text = await page.locator('[role=alertdialog]').innerText();
      assert.match(text, name.endsWith('.hwp') ? /HWP 문서가 아니에요/ : /파일이 아니/);
      await page.getByRole('button', { name: '확인', exact: true }).click();
    }
  } finally { await page.close(); }
}

// studio가 응답하지 않으면 정해진 시간 뒤 이전 편집기로 연다.
async function checkRhwpFallback(browser, browserName, url, file) {
  const page = await browser.newPage();
  await offline(page, url);
  await page.addInitScript(() => { window.showOpenFilePicker = undefined; window.showSaveFilePicker = undefined; });
  await page.route('**/rhwp-studio/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Waiting</title>' }));
  try {
    await page.goto(url);
    const frame = await open(page, file instanceof URL ? fileURLToPath(file) : file);
    assert.equal(await isRhwp(frame), false);
    assert.match(await frame.locator('.notice').innerText(), /이전 편집기로 열었어요/);
    await page.unroute('**/rhwp-studio/**');
    await page.locator('.menubar-item').filter({ hasText: /^도구$/ }).click();
    await page.locator('.menu-item').filter({ hasText: /한글 문서 편집기 바꾸기/ }).click();
    await frame.waitForFunction(() => window.__kodocsEditor?.engine === 'rhwp', null, { timeout: 60000 });
    console.log(`PASS ${browserName} studio timeout fallback / switch back`);
  } finally { await page.close(); }
}

// 옛 HWP: 브라우저 안에서 HWPX로 바꿔 열고, 고쳐 저장하면 새 HWPX 파일(이름.hwpx)이 된다
async function checkHwpImport(browser, browserName, url) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  await offline(page, url);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => { window.showOpenFilePicker = undefined; window.showSaveFilePicker = undefined; });
  const result = { browser: browserName, file: 'hwp-form.hwp', round: 0 };
  try {
    await page.goto(url);
    const frame = await open(page, fileURLToPath(new URL('../tests/fixtures/hwp-form.hwp', import.meta.url)));
    await assertRhwp(frame);
    assert.match(await frame.locator('.notice').innerText(), /HWP 문서를 HWPX로 바꿔 열었어요/);
    assert.equal(await frame.locator('.status-import').count(), 1);
    const original = await frame.evaluate(() => window.__kodocsEditor.text());
    assert.match(original, /해커톤 지원신청서/);
    await typeAtStart(page, frame, '검증 완료 ');
    const edited = await frame.evaluate(() => window.__kodocsEditor.text());
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    const download = page.waitForEvent('download', { timeout: 120000 });
    await page.keyboard.press(`${mod}+s`);
    await acceptLossIfShown(frame);
    const done = await download;
    assert.equal(done.suggestedFilename(), 'hwp-form.hwpx', 'HWP는 같은 이름의 .hwpx로 저장한다');
    const saved = path.join(temp, `${browserName}-hwp-form.hwpx`);
    await done.saveAs(saved);
    assert.ok(FORMATS.hwpx.load(fs.readFileSync(saved)).text() === edited, 'Node 엔진에서 저장본 본문 일치');
    await frame.waitForFunction(() => !document.querySelector('.status-import'));
    assert.deepEqual(errors, []);
    result.status = 'passed';
    console.log(`PASS ${browserName} hwp-form.hwp → hwp-form.hwpx`);
  } catch (error) {
    result.status = 'failed'; result.error = error.message;
    console.error(`FAIL ${browserName} hwp-form.hwp: ${error.message}`);
    process.exitCode = 1;
  } finally { report.push(result); await page.close(); }
}

// 자동 보관본: 고친 뒤 조금 있으면 이 브라우저(IndexedDB)에 남고, 저장하지 않고 닫았다 다시 들어오면 되살릴지 묻는다
async function checkAutosave(browser, browserName, url, item) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await offline(context, url);
  const result = { browser: browserName, file: `자동 보관본 ${path.basename(item.file)}`, round: 0 };
  const errors = [];
  try {
    await context.addInitScript(() => { window.showOpenFilePicker = undefined; window.showSaveFilePicker = undefined; });
    const first = await context.newPage();
    first.on('pageerror', e => errors.push(e.message));
    await first.goto(url);
    const frame = await open(first, item.file instanceof URL ? fileURLToPath(item.file) : item.file);
    await typeAtStart(first, frame, '보관 확인 ');
    const backups = () => new Promise((resolve) => {
      const request = indexedDB.open('wenote-kodocs');
      request.onsuccess = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('backups')) return resolve(0);
        const all = db.transaction('backups').objectStore('backups').count();
        all.onsuccess = () => resolve(all.result);
        all.onerror = () => resolve(0);
      };
      request.onerror = () => resolve(0);
    });
    // waitForFunction은 Promise를 참으로 보므로 직접 기다린다
    for (let waited = 0; !(await first.evaluate(backups)); waited += 500) {
      assert.ok(waited < 20000, '고친 뒤 20초 안에 자동 보관본이 생긴다');
      await pause(500);
    }
    // 첫 창이 살아 있는 동안 연 다른 창은 그 창의 보관본을 되살리자고 하지 않는다
    const other = await context.newPage();
    await other.goto(url);
    await pause(2500);
    assert.equal(await other.locator('[role=alertdialog]').count(), 0, '살아 있는 창의 보관본은 묻지 않는다');
    await other.close({ runBeforeUnload: false });
    // 저장하지 않고 닫는다 (브라우저가 갑자기 닫힌 것처럼)
    await first.close({ runBeforeUnload: false });
    const second = await context.newPage();
    second.on('pageerror', e => errors.push(e.message));
    await second.goto(url);
    // 새 창은 켤 때 한 번만 살아 있는 창(Web Locks)을 본다. 느린 러너에서는 방금 닫은 창의 자물쇠가 남아 있을 수 있어 한 번 다시 불러온다.
    try { await second.locator('[role=alertdialog]').waitFor({ timeout: 15000 }); }
    catch {
      console.log(`RETRY ${browserName} 자동 보관본: 닫은 창의 자물쇠가 남아 다시 불러옴`);
      await second.reload();
      await second.locator('[role=alertdialog]').waitFor({ timeout: 15000 });
    }
    assert.match(await second.locator('[role=alertdialog]').innerText(), /저장하지 않은 문서 1개를 되살릴까요/);
    await second.getByRole('button', { name: '되살리기', exact: true }).click();
    await second.waitForFunction(async () => {
      for (const f of document.querySelectorAll('iframe')) {
        const e = f.contentWindow?.__kodocsEditor;
        if (e && (await e.text()).includes('보관 확인 ') && e.dirty) return true;
      }
      return false;
    }, null, { timeout: 60000 });
    assert.deepEqual(errors, []);
    result.status = 'passed';
    console.log(`PASS ${browserName} 자동 보관본 되살리기`);
  } catch (error) {
    result.status = 'failed'; result.error = error.message;
    console.error(`FAIL ${browserName} 자동 보관본: ${error.message}`);
    process.exitCode = 1;
  } finally { report.push(result); await context.close(); }
}

try {
  const folder = option('samples');
  const files = folder ? fs.readdirSync(folder).filter(n => /\.(hwpx|docx)$/i.test(n)).map(n => ({ file: path.resolve(folder, n) })) : createWebFixtures(temp);
  assert.ok(files.length, '검사할 HWPX/DOCX 파일이 없습니다.');
  let url = option('url');
  if (!url) {
    server = await preview({ configFile: path.join(root, 'web/vite.config.js'), preview: { host: '127.0.0.1', port: 0, open: false } });
    url = server.resolvedUrls.local[0];
  }
  for (const name of (option('browser') || 'chromium,firefox,webkit').split(',')) {
    assert.ok({ chromium, firefox, webkit }[name], `Unknown browser: ${name}`);
    const browser = await ({ chromium, firefox, webkit }[name]).launch({ headless: true });
    try {
      await checkRejectedFiles(browser, url);
      await checkHwpImport(browser, name, url);
      if (!folder) await checkRhwpFallback(browser, name, url, files.find((item) => /\.hwpx$/i.test(String(item.file))).file);
      if (!folder) await checkAutosave(browser, name, url, files[0]);
      for (let round = 1; round <= Number(option('repeat') || 1); round++) for (const item of files) await check(browser, name, item, url, round);
    }
    finally { await browser.close(); }
  }
} finally {
  if (option('report')) fs.writeFileSync(option('report'), JSON.stringify(report, null, 2));
  await server?.close();
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
}
