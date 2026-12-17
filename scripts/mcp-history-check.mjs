// Actual Electron + MCP history oracle. All documents and settings are temporary.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const require = createRequire(import.meta.url), repo = fileURLToPath(new URL("../", import.meta.url));
const arguments_ = process.argv.slice(2), allowed = new Set(["seeds", "random-steps", "report", "package-dir"]);
for (const argument of arguments_) {
  if (["--help", "--check-structure"].includes(argument)) continue;
  const match = /^--([^=]+)=(.+)$/.exec(argument);
  if (!match || !allowed.has(match[1])) throw new Error(`Unknown option: ${argument}. Use --help.`);
}
const option = (name, fallback) => arguments_.find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const options = { seeds: Number(option("seeds", 2)), randomSteps: Number(option("random-steps", 0)) };
if (!Number.isSafeInteger(options.seeds) || options.seeds < 1 || options.seeds > 64) throw new Error("--seeds must be an integer from 1 to 64.");
if (!Number.isSafeInteger(options.randomSteps) || options.randomSteps < 0 || options.randomSteps > 100) throw new Error("--random-steps must be an integer from 0 to 100.");
if (arguments_.includes("--help")) {
  console.log("node scripts/mcp-history-check.mjs [--seeds=2] [--random-steps=0] [--report=scratch/mcp-history-check.json] [--package-dir=.../win-unpacked] [--check-structure]\nDefault: short deterministic HWPX/DOCX history, cancellation, save and reopen checks. Add --seeds=8 --random-steps=48 for longer seeded sequences. Run npm run build first. Package mode loads app.asar in the local Electron test host and runs stdio with the packaged executable; it does not install the application.");
  process.exit(0);
}
const packageDir = option("package-dir", "") && path.resolve(option("package-dir"));
const appDir = packageDir ? path.join(packageDir, "resources/app.asar") : repo;
const server = path.join(packageDir ? `${appDir}.unpacked` : appDir, "desktop/mcp/server.cjs");
const mcpRuntime = packageDir ? path.join(packageDir, "wedocs.exe") : process.execPath;
const report = path.resolve(option("report", "scratch/mcp-history-check.json"));
const sha = (data) => createHash("sha256").update(data).digest("hex");
assert.ok(fs.existsSync(appDir), "Application directory or app.asar exists.");
assert.ok(fs.existsSync(server), "Actual stdio entry exists.");
assert.ok(fs.existsSync(mcpRuntime), "Actual stdio runtime exists.");
const read = packageDir ? (relative) => require("@electron/asar").extractFile(appDir, path.normalize(relative)) : (relative) => fs.readFileSync(path.join(appDir, relative));
const manifestPath = "dist-desktop/rhwp-studio/build.json", manifest = JSON.parse(read(manifestPath));
for (const relative of ["desktop/main/main.cjs", "desktop/main/aiRequests.cjs", "desktop/mcp/protocol.cjs", "desktop/mcp/docTools.mjs", "desktop/formats.js", "dist-desktop/index.html", "dist-desktop/tabs.html"]) assert.ok(read(relative).length > 0, relative);
const wasmHash = manifest.core.hashes["rhwp_bg.wasm"];
for (const relative of ["desktop/rhwp-core/rhwp_bg.wasm", "node_modules/@rhwp/core/rhwp_bg.wasm"]) assert.equal(sha(read(relative)), wasmHash, relative);
for (const [relative, hash] of Object.entries(manifest.hashes)) assert.equal(sha(read(`dist-desktop/rhwp-studio/${relative}`)), hash, relative);
const structure = { mode: packageDir ? "asar" : "source", coreVersion: manifest.core.coreVersion, wasmSha256: wasmHash,
  desktopIndexSha256: sha(read("dist-desktop/index.html")), studioManifestSha256: sha(read(manifestPath)), verifiedStudioFiles: Object.keys(manifest.hashes).length,
  stdioExecutable: path.basename(mcpRuntime), uiHost: "local Electron with the selected application path", passed: true };
if (arguments_.includes("--check-structure")) { console.log(JSON.stringify(structure, null, 2)); process.exit(0); }

const temporary = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wenote-mcp-history-")));
const env = { ...process.env, WENOTE_MCP_HISTORY_ROOT: temporary, WENOTE_MCP_HISTORY_APP: appDir, WENOTE_MCP_HISTORY_SERVER: server,
  WENOTE_MCP_HISTORY_RUNTIME: mcpRuntime, WENOTE_MCP_HISTORY_REPORT: report, WENOTE_MCP_HISTORY_OPTIONS: JSON.stringify(options) };
delete env.ELECTRON_RUN_AS_NODE; delete env.WEDOCS_DEV_URL;
const child = spawn(require("electron"), [path.join(repo, "scripts/mcp-history-check.cjs")], { env, windowsHide: true, stdio: "inherit" });
const watchdog = setTimeout(() => { console.error("MCP history host exceeded 32 minutes."); child.kill(); }, 32 * 60_000);
try { process.exitCode = await new Promise((resolve) => { child.once("error", (error) => { console.error(error); resolve(1); }); child.once("exit", (code) => resolve(code ?? 1)); }); }
finally {
  clearTimeout(watchdog);
  assert.equal(path.dirname(temporary), fs.realpathSync(os.tmpdir()));
  fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
