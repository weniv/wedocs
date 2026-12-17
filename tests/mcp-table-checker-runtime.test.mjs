// Checker boundaries only: no WASM initialization, production mutation or UI.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { checkTableReadingStructure, startTableReadingClient } from "../scripts/mcp-table-reading-check.mjs";
const asar = createRequire(import.meta.url)("@electron/asar");
const sha = value => createHash("sha256").update(value).digest("hex");

const fakePackage = async (t, fault = null) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wenote-table-runtime-")));
  t.after(() => { assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir())); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  const content = path.join(root, "content"), directory = path.join(root, "package"), archive = path.join(directory, "resources/app.asar");
  const write = (relative, bytes) => { const target = path.join(content, relative); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, bytes); };
  const wasm = "synthetic WASM bytes; structure checks do not execute them", binding = "synthetic JS binding";
  const core = { coreVersion: "0.0.0-fixture", hashes: { "rhwp.js": sha(binding), "rhwp_bg.wasm": sha(wasm) } };
  const studio = { core, hashes: { "assets/rhwp_bg-fixture.wasm": sha(wasm) } };
  for (const file of ["desktop/main/main.cjs", "desktop/main/aiRequests.cjs", "desktop/mcp/server.cjs", "desktop/mcp/protocol.cjs", "desktop/mcp/docTools.mjs", "desktop/mcp/bridge.mjs", "desktop/formats.js", "desktop/common/tableReading.js", "dist-desktop/tabs.html"]) write(file, "synthetic structure file");
  for (const prefix of ["desktop/rhwp-core", "node_modules/@rhwp/core"]) {
    write(`${prefix}/build.json`, JSON.stringify(fault === "node-manifest" && prefix.startsWith("node_modules") ? { ...core, coreVersion: "different core" } : core));
    write(`${prefix}/package.json`, JSON.stringify({ version: core.coreVersion }));
    write(`${prefix}/rhwp.js`, binding); write(`${prefix}/rhwp_bg.wasm`, fault === "node-wasm" && prefix.startsWith("node_modules") ? "wrong WASM" : wasm);
  }
  write("dist-desktop/rhwp-studio/build.json", JSON.stringify(studio));
  write("dist-desktop/rhwp-studio/assets/rhwp_bg-fixture.wasm", wasm);
  write("dist-desktop/index.html", '<script type="module" src="./assets/index-fixture.js"></script>');
  write("dist-desktop/assets/index-fixture.js", '/* ※ 표 읽기: table= */');
  fs.mkdirSync(path.dirname(archive), { recursive: true }); await asar.createPackage(content, archive);
  fs.writeFileSync(path.join(directory, "wedocs.exe"), "not executed by structure tests");
  const unpacked = path.join(`${archive}.unpacked`, "desktop/mcp/server.cjs"); fs.mkdirSync(path.dirname(unpacked), { recursive: true });
  fs.writeFileSync(unpacked, "synthetic structure file");
  return { root, directory, archive, unpacked };
};

test("표 checker: scripts/tests가 없는 실제 asar를 선택하고 정규화한 내부 경로로 Node/vendor/Studio를 검증한다", async t => {
  const item = await fakePackage(t), { runtime, structure } = checkTableReadingStructure(item.directory);
  assert.equal(structure.passed, true, structure.error); assert.equal(runtime.appDir, item.archive);
  assert.equal(runtime.server, item.unpacked); assert.equal(runtime.executable, path.join(item.directory, "wedocs.exe"));
  assert.equal(structure.stdioUsesPackagedExecutable, true); assert.equal(structure.uiHostUsesPackagedExecutable, false);
  assert.equal(structure.coreVersion, "0.0.0-fixture"); assert.equal(structure.verifiedStudioFiles, 1);
  assert.equal(asar.listPackage(item.archive).some(file => /(?:^|[\\/])(?:scripts|tests)[\\/]/.test(file)), false);
});

for (const fault of ["node-wasm", "node-manifest"]) test(`표 checker: ${fault} 불일치를 창 실행 전에 거절한다`, async t => {
  const item = await fakePackage(t, fault), { structure } = checkTableReadingStructure(item.directory);
  assert.equal(structure.passed, false); assert.match(structure.error, /node_modules.*rhwp_bg\.wasm|Node and Studio/);
});

for (const modern of [false, true]) test(`표 checker ${modern ? "modern" : "legacy"}: 선택한 stdio entry와 Node 환경을 쓰고 EOF·미결0을 확인한다`, { timeout: 10000 }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wenote-table-client-"))), server = path.join(root, "selected-server.cjs");
  fs.writeFileSync(server, `const readline=require('node:readline');
const lines=readline.createInterface({input:process.stdin});
lines.on('line',line=>{const m=JSON.parse(line);if(m.id===undefined)return;
const modern=!!m.params?._meta;
let result=m.method==='initialize'?{protocolVersion:'2025-06-18'}:m.method==='server/discover'?{supportedVersions:['2026-07-28']}: {content:[{type:'text',text:JSON.stringify({entry:__filename,noLive:process.argv.includes('--no-live'),asNode:process.env.ELECTRON_RUN_AS_NODE})}]};
if(modern)result={resultType:'complete',...result};process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n');});`);
  const client = startTableReadingClient({ root, modern, live: false, runtime: { appDir: root, server, executable: process.execPath, packaged: true } });
  try {
    await client.ready(); const result = JSON.parse(await client.tool("selected_fixture", {}));
    assert.equal(result.entry, server); assert.equal(result.noLive, true); assert.equal(result.asNode, "1");
  } finally {
    const exit = await client.stop(); assert.deepEqual(exit, { code: 0, signal: null, unresolvedRequests: 0, protocolError: null });
    assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir())); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
