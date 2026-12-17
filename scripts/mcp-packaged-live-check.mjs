// Windows packaged executable + real stdio MCP, using only temporary documents/configuration.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import * as asar from '@electron/asar';
import { unzipSync } from 'fflate';
import { tableReadingFormats } from '../tests/helpers/table-reading.mjs';
import { readSession, callApp } from '../desktop/mcp/bridge.mjs';
const repository = fileURLToPath(new URL('../', import.meta.url));
const usage = `Usage: node scripts/mcp-packaged-live-check.mjs --package-dir=<win-unpacked> [--report=<JSON>] [--prepare-only]

Launches the normal Windows packaged executable, connects to an ephemeral loopback
CDP endpoint, and checks real manual/MCP edits, Undo/Redo, invalid Undo rejection,
Save As, fresh reopen, source preservation, package identity, and normal exit for
HWPX and DOCX. All documents, user data, and CLI configuration are temporary.

  --package-dir  Required unpacked Windows package directory; relative to your cwd.
  --report       JSON report; defaults to <repo>/scratch/mcp-packaged-live-report.json.
  --prepare-only Verify package/core identity and write a report without launching an app.
  --help, -h     Show this help without launching an app.

This does not test an installer, installed shortcut, or system registration.
Unsupported operating systems fail instead of reporting a successful skip.
`;
if (process.argv.includes('--help') || process.argv.includes('-h')) { console.log(usage); process.exit(0); }
if (process.platform !== 'win32') throw new Error('This packaged executable check requires Windows; no check was run.');
const options = {};
for (let index = 2; index < process.argv.length; index++) {
  const argument = process.argv[index];
  if (argument === '--prepare-only') { options.prepareOnly = true; continue; }
  const match = argument.match(/^--(package-dir|report)(?:=(.*))?$/);
  if (!match) throw new Error('Unknown argument. See --help.');
  const value = match[2] ?? process.argv[++index];
  if (!value || value.startsWith('--')) throw new Error('An option is missing its path. See --help.');
  if (options[match[1]] !== undefined) throw new Error('Duplicate option. See --help.');
  options[match[1]] = value;
}
if (!options['package-dir']) throw new Error('--package-dir is required. See --help.');
const packageDir = fs.realpathSync(path.resolve(options['package-dir']));
const executable = path.join(packageDir, 'wedocs.exe'), archive = path.join(packageDir, 'resources/app.asar');
const server = path.join(packageDir, 'resources/app.asar.unpacked/desktop/mcp/server.cjs');
const reportFile = path.resolve(options.report ?? path.join(repository, 'scratch/mcp-packaged-live-report.json'));
assert.ok(reportFile !== packageDir && !reportFile.startsWith(packageDir + path.sep), 'Report must be outside the package directory.');
fs.mkdirSync(path.dirname(reportFile), { recursive: true });
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const archiveFile = name => asar.extractFile(archive, path.join(...name.split('/')));
const unpackedRoot = path.join(packageDir, 'resources/app.asar.unpacked');
const hashUnpacked = (directory = unpackedRoot, result = {}) => {
  for (const item of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const file = path.join(directory, item.name);
    assert.ok(!item.isSymbolicLink(), 'Unpacked runtime must contain regular files/directories.');
    if (item.isDirectory()) hashUnpacked(file, result);
    else if (item.isFile()) result[path.relative(unpackedRoot, file).replaceAll('\\', '/')] = sha(fs.readFileSync(file));
  }
  return result;
};
const identity = () => ({ executable: sha(fs.readFileSync(executable)), asar: sha(fs.readFileSync(archive)), server: sha(fs.readFileSync(server)), docTools: sha(archiveFile('desktop/mcp/docTools.mjs')), coreManifest: sha(archiveFile('node_modules/@rhwp/core/build.json')), coreBinding: sha(archiveFile('node_modules/@rhwp/core/rhwp.js')), coreWasm: sha(archiveFile('node_modules/@rhwp/core/rhwp_bg.wasm')), studioManifest: sha(archiveFile('dist-desktop/rhwp-studio/build.json')), unpackedFiles: hashUnpacked() });
const prepared = { createdAt: new Date().toISOString(), checkerSha256: sha(fs.readFileSync(fileURLToPath(import.meta.url))), packageDir, executable, identity: identity(), core: JSON.parse(archiveFile('node_modules/@rhwp/core/build.json')), packageVersion: JSON.parse(archiveFile('package.json')).version, isolation: { userData: 'explicit --user-data-dir before application JavaScript', debug: 'ephemeral port 0, Electron44 TCPServerSocketFactory loopback 127.0.0.1', source: ['https://github.com/electron/electron/blob/v44.6.0/shell/app/electron_main_delegate.cc#L237', 'https://github.com/electron/electron/blob/v44.6.0/shell/browser/ui/devtools_manager_delegate.cc#L62'] }, installedLauncherClaim: false };
assert.match(prepared.core.hashes?.['rhwp_bg.wasm'] ?? '', /^[0-9a-f]{64}$/);
assert.equal(prepared.identity.coreWasm, prepared.core.hashes['rhwp_bg.wasm'], 'Core WASM must match its packaged build manifest.');
assert.equal(prepared.identity.coreBinding, prepared.core.hashes['rhwp.js'], 'Core binding must match its packaged build manifest.');
if (options.prepareOnly) {
  fs.writeFileSync(reportFile, JSON.stringify({ ...prepared, preparedOnly: true, normalExecutableLaunched: false }, null, 2) + '\n');
  console.log(JSON.stringify({ preparedOnly: true, normalExecutableLaunched: false, packageDir, asar: prepared.identity.asar, coreWasm: prepared.identity.coreWasm }));
  process.exit(0);
}
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wenote-packaged-live-'))), user = path.join(root, 'user'), docs = path.join(root, 'docs');
for (const folder of [user, docs, path.join(root, 'home'), path.join(root, 'roaming'), path.join(root, 'local'), path.join(root, 'codex'), path.join(root, 'claude')]) fs.mkdirSync(folder, { recursive: true });
fs.writeFileSync(path.join(user, 'settings.json'), JSON.stringify({ guideShown: true, aiFolders: [docs], recentFiles: [], openFiles: [] }));
const isolatedEnv = { ...process.env };
for (const key of Object.keys(isolatedEnv)) if (/^(?:path|electron_run_as_node|wedocs_smoke|wedocs_dev_url|node_options)$/i.test(key)) delete isolatedEnv[key];
Object.assign(isolatedEnv, { PATH: [path.join(process.env.SystemRoot, 'System32'), process.env.SystemRoot].join(';'), USERPROFILE: path.join(root, 'home'), APPDATA: path.join(root, 'roaming'), LOCALAPPDATA: path.join(root, 'local'), CODEX_HOME: path.join(root, 'codex'), CLAUDE_CONFIG_DIR: path.join(root, 'claude'), WEDOCS_USER_DATA: user });
const terminal = createRequire(import.meta.url)('../desktop/main/terminal.cjs');
assert.equal(terminal.findCli('claude', isolatedEnv), null); assert.equal(terminal.findCli('codex', isolatedEnv), null);
const report = { ...prepared, startedAt: new Date().toISOString(), temporaryRoot: root, preparedOnly: false, normalExecutableLaunched: false, passed: false, checks: [], limits: ['Windows unpacked actual executable smoke; does not claim installer/shortcut/system-registration behavior.', 'Uses normal packaged main without dev/smoke hooks or production modifications; child-only profile/config/PATH isolation and documented Chromium debugging flags.', 'Text and byte bodies are never printed. Snapshots keep only hashes, lengths, and history metadata.'] };
const save = () => fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n');
const stage = value => { report.stage = value; save(); };
const within = async (promise, milliseconds, label) => {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => { const error = new Error('Checker timeout'); error.name = 'CheckerTimeoutError'; error.check = label; reject(error); }, milliseconds); })]); }
  finally { clearTimeout(timer); }
};
const waitFor = async (read, label, limit = 45000) => {
  const start = Date.now();
  while (Date.now() - start < limit) {
    const value = await Promise.resolve().then(read).catch(() => null);
    if (value) return value;
    if (hostError) throw new Error('Packaged executable could not start.');
    if (host && host.exitCode !== null) throw new Error(`packaged host exited during ${label}`);
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw new Error(`packaged live timeout: ${label}`);
};
let host, browser, mcp, endpoint = null, hostExit, hostError = null, hostStderrBytes = 0;
const closeApplication = async () => {
  if (!browser) return;
  const connected = browser; browser = null;
  report.closeMethod = 'CDP Browser.close with owned host exit as completion'; save();
  try {
    const cdp = await within(connected.newBrowserCDPSession(), 3000, 'browser CDP session');
    // Electron intentionally quits without a Browser.close response. The process
    // exit is the completion signal; waiting for the CDP response can hang.
    await within(Promise.race([cdp.send('Browser.close').catch(() => null), hostExit]), 10000, 'normal packaged host quit');
  } catch (error) { report.closeRequestError = error.name; save(); }
  await within(connected.close().catch(() => null), 3000, 'CDP transport disconnect').catch(error => { report.disconnectError = error.name; });
};
const client = () => {
  const child = spawn(executable, [server, `--app=${archive}`, '--user-data', user], { cwd: root, env: { ...isolatedEnv, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = readline.createInterface({ input: child.stdout }), pending = new Map();
  let serial = 0, stderrBytes = 0;
  const exited = new Promise(resolve => { child.once('exit', (code, signal) => resolve({ code, signal })); child.once('error', error => resolve({ code: null, signal: null, spawnError: error.name })); });
  child.stderr.on('data', data => { stderrBytes += data.length; });
  const fail = error => { for (const item of pending.values()) { clearTimeout(item.timer); item.reject(error); } pending.clear(); };
  child.on('error', fail); child.stdin.on('error', fail); child.once('exit', () => fail(new Error('owned MCP child exited')));
  lines.on('line', line => { let message; try { message = JSON.parse(line); } catch { fail(new Error('non-JSON MCP stdout')); return; } const item = pending.get(message.id); if (item) { pending.delete(message.id); clearTimeout(item.timer); item.resolve(message); } });
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial, timer = setTimeout(() => { pending.delete(id); reject(new Error(`packaged MCP timeout: ${method}`)); }, 90000);
    pending.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {}, 'io.modelcontextprotocol/clientInfo': { name: 'wenote-normal-exe-check', version: '1' } } } }) + '\n');
  });
  return {
    child, request,
    async tool(name, args, error = false) {
      const reply = await request('tools/call', { name, arguments: args });
      assert.equal(reply.error, undefined);
      assert.equal(reply.result.isError === true, error, `${name} error contract`);
      return reply.result;
    },
    async stop() {
      if (child.exitCode === null) child.stdin.end();
      const exit = await within(exited, 3000, 'MCP EOF exit').catch(() => null);
      if (!exit) child.kill();
      lines.close();
      return { ...(exit ?? await exited), stderrBytes, pending: pending.size, forcedCleanup: !exit };
    },
  };
};
const digestZip = bytes => sha(JSON.stringify(Object.entries(unzipSync(new Uint8Array(bytes))).map(([name, value]) => [name, sha(value)]).sort(([a], [b]) => a.localeCompare(b))));
const text = page => page.evaluate(async () => await window.__kodocsEditor.text());
const snapshot = async page => {
  const state = await page.evaluate(async () => { const e = window.__kodocsEditor, s = e.engine === 'rhwp' ? await e.studio.kodocs('state') : null; return { text: await e.text(), dirty: e.dirty, format: e.format, engine: e.engine ?? 'legacy', native: s && { documentEpoch: s.documentEpoch, changeSeq: s.changeSeq, dirty: s.dirty, canUndo: s.canUndo, canRedo: s.canRedo }, bytes: Array.from(s ? await e.toBytes() : e.hdoc.toBytes({ touch: false })) }; });
  const { bytes, text: body, ...metadata } = state; return { ...metadata, textSha256: sha(body), textChars: body.length, zipSha256: digestZip(bytes) };
};
const documentPage = async (format, anchor) => waitFor(async () => { for (const context of browser.contexts()) for (const page of context.pages()) if (await page.evaluate(async ({ format, anchor }) => window.__kodocsEditor?.format === format && String(await window.__kodocsEditor.text()).includes(anchor), { format, anchor }).catch(() => false)) return page; }, `${format} document renderer`);
const invalidUndo = async (input, page, label) => { const before = await snapshot(page); for (const steps of [0, 1.5, null]) { await mcp.tool('undo_last_edit', { path: input, steps }, true); assert.deepEqual(await snapshot(page), before, `invalid Undo preserved ${label}`); } return before; };
const run = async () => {
  host = spawn(executable, [`--user-data-dir=${user}`, '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1'], { cwd: root, env: isolatedEnv, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  report.normalExecutableLaunched = true; report.hostPid = host.pid; stage('normal-host-started');
  hostExit = new Promise(resolve => {
    host.once('exit', (code, signal) => resolve({ code, signal }));
    host.once('error', error => { hostError = error.name; report.hostSpawnError = error.name; resolve({ code: null, signal: null, spawnError: error.name }); });
  });
  const stderr = readline.createInterface({ input: host.stderr });
  stderr.on('line', line => { hostStderrBytes += Buffer.byteLength(line); const match = line.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[^\s]+)/); if (match) endpoint = match[1]; });
  await waitFor(() => endpoint, 'loopback ephemeral CDP endpoint');
  browser = await chromium.connectOverCDP(endpoint, { timeout: 30000 }); report.debugHost = new URL(endpoint).hostname; report.debugPort = Number(new URL(endpoint).port); stage('normal-host-cdp-connected');
  const ps = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const actualProcess = JSON.parse(execFileSync(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); Get-CimInstance Win32_Process -Filter 'ProcessId = ${host.pid}' | Select-Object ProcessId,ExecutablePath,ParentProcessId | ConvertTo-Json -Compress`], { encoding: 'utf8', windowsHide: true, timeout: 15000 }));
  assert.equal(fs.realpathSync(actualProcess.ExecutablePath).toLowerCase(), fs.realpathSync(executable).toLowerCase()); report.actualProcess = actualProcess;
  const session = await waitFor(() => readSession(user), 'bridge lease in explicit temp userData');
  assert.equal(session.pid, host.pid); report.bridgePidMatchesHost = true; stage('normal-executable-and-temp-bridge-verified');
  const start = await waitFor(async () => { for (const context of browser.contexts()) for (const page of context.pages()) if (await page.locator('.start .button.primary').count().catch(() => 0)) return page; }, 'normal first start view');
  await start.locator('.start .button.primary').click();
  await waitFor(async () => (await callApp(readSession(user), 'list')).some(item => !item.path), 'blank keeper document');
  mcp = client(); report.mcpPid = mcp.child.pid;
  const discover = await mcp.request('server/discover'); assert.equal(discover.error, undefined); assert.equal(discover.result.resultType, 'complete'); stage('packaged-modern-mcp-connected');
  for (const format of ['hwpx', 'docx']) {
    report.active = format; stage(`${format}-open`);
    const api = tableReadingFormats[format], doc = api.blank(), anchor = `PACKAGED_${format.toUpperCase()}_ANCHOR`, replacement = `AI_${format.toUpperCase()}_CHANGED`, manual = `MANUAL_${format.toUpperCase()} `;
    api.ops.fillBlankDocument(doc, `${anchor}\n\nSecond paragraph for history.`);
    const bytes = doc.toBytes(), file = path.join(docs, `original.${format}`), output = path.join(docs, `saved.${format}`); fs.writeFileSync(file, bytes);
    const originalSha = sha(bytes); await mcp.tool('open_document', { path: file });
    const page = await documentPage(format, anchor), before = await snapshot(page), baselineText = await text(page);
    assert.equal(before.dirty, false); assert.equal(before.engine === 'rhwp', format === 'hwpx');
    stage(`${format}-manual-input`); await page.bringToFront(); await page.evaluate(async () => await window.__kodocsEditor.focus());
    await page.keyboard.press('Control+Home'); await page.keyboard.insertText(manual);
    await waitFor(async () => (await text(page)).startsWith(manual), `${format} real manual input`);
    stage(`${format}-mcp-edit-and-invalid-undo`); await mcp.tool('replace_text', { path: file, find: anchor, replace: replacement });
    const expected = manual + baselineText.replace(anchor, replacement);
    assert.equal(await text(page), expected); const applied = await invalidUndo(file, page, 'applied state');
    stage(`${format}-undo-redo-history`); await mcp.tool('undo_last_edit', { path: file }); assert.equal(await text(page), manual + baselineText);
    const redoPending = await invalidUndo(file, page, 'redo-pending state');
    await page.keyboard.press('Control+y'); await waitFor(async () => (await text(page)) === expected, `${format} redo after rejected requests`);
    await mcp.tool('undo_last_edit', { path: file }); await mcp.tool('undo_last_edit', { path: file }); assert.equal(await text(page), baselineText);
    await page.keyboard.press('Control+y'); await page.keyboard.press('Control+y'); await waitFor(async () => (await text(page)) === expected, `${format} manual+AI Redo`);
    stage(`${format}-save-as`); await mcp.tool('save_document', { path: file, save_as: output });
    await waitFor(async () => !(await snapshot(page)).dirty, `${format} saved clean`);
    const saved = await snapshot(page); assert.equal(digestZip(fs.readFileSync(output)), saved.zipSha256); assert.equal(sha(fs.readFileSync(file)), originalSha);
    await page.evaluate(() => window.kodocs.answerClose(true));
    await waitFor(async () => !(await callApp(readSession(user), 'list')).some(item => item.path === output), 'saved tab closed');
    stage(`${format}-fresh-reopen`); await mcp.tool('open_document', { path: output }); const reopened = await documentPage(format, replacement);
    assert.notEqual(reopened, page); assert.equal(await text(reopened), expected); const afterReopen = await snapshot(reopened); assert.equal(afterReopen.dirty, false);
    assert.equal(sha(fs.readFileSync(file)), originalSha);
    report.checks.push({ format, engine: before.engine, before, applied, redoPending, saved, reopened: afterReopen, invalidUndoRejected: 6, manualAndAiUndoRedo: true, saveAndFreshReopen: true, originalUnchanged: true, originalSha256: originalSha }); save();
    await reopened.evaluate(() => window.kodocs.answerClose(true));
  }
  assert.deepEqual(identity(), prepared.identity); report.packageUnchanged = true; delete report.active; stage('functional-checks-and-package-hashes-passed');
  report.mcpExit = await within(mcp.stop(), 10000, 'MCP EOF cleanup'); mcp = null; stage('mcp-eof-exited'); assert.equal(report.mcpExit.code, 0); assert.equal(report.mcpExit.pending, 0); assert.equal(report.mcpExit.forcedCleanup, false);
  await closeApplication();
  report.hostExit = await within(hostExit, 10000, 'host exit'); stage('normal-host-exited');
  assert.equal(report.hostExit?.code, 0); report.passed = true;
};
try { await within(run(), 300000, 'overall packaged live check'); }
catch (error) { report.errorType = error.name; if (error.check) report.failedCheck = error.check; /* Never serialize third-party messages, document bodies, or environment values. */ }
finally {
  if (mcp) report.mcpExit = await within(mcp.stop(), 10000, 'failed-run MCP cleanup').catch(() => null);
  if (browser) await closeApplication().catch(() => {});
  if (host?.exitCode === null) { const done = await within(hostExit, 3000, 'failed-run host exit').catch(() => null); if (!done) { report.forcedHostCleanup = true; host.kill(); report.cleanupExit = await within(hostExit, 5000, 'owned host kill completion').catch(() => null); } else report.cleanupExit = done; }
  report.hostStderrBytes = hostStderrBytes;
  try {
    assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir()), 'Cleanup stays inside the OS temporary directory.');
    assert.ok(path.basename(root).startsWith('wenote-packaged-live-'), 'Cleanup only targets this check profile.');
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); report.temporaryProfileRemoved = !fs.existsSync(root);
  } catch (error) { report.profileCleanupError = error.name; report.passed = false; }
  report.endedAt = new Date().toISOString(); save();
}
console.log(JSON.stringify({ passed: report.passed, checks: report.checks.length, normalExecutableLaunched: report.normalExecutableLaunched, errorType: report.errorType, report: reportFile }));
if (!report.passed) process.exitCode = 1;
