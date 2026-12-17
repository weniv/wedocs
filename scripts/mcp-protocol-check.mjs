// 실제 Electron + 독립 MCP 클라이언트 두 개로 저장 취소·동시 저장을 검사한다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url), root = fileURLToPath(new URL("../", import.meta.url));
const packageDir = process.argv.find((arg) => arg.startsWith("--package-dir="))?.slice("--package-dir=".length);
const appDir = packageDir ? path.resolve(packageDir, "resources/app.asar") : root;
if (packageDir && !fs.statSync(appDir).isFile()) throw new Error("--package-dir의 resources/app.asar를 확인해 주세요.");
const temporary = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wenote-mcp-protocol-")));
const report = process.argv.find((arg) => arg.startsWith("--report="))?.slice(9);
if (report) fs.mkdirSync(path.dirname(path.resolve(report)), { recursive: true });
const runtimeFiles = packageDir
  ? [appDir, path.join(path.resolve(packageDir), "resources/app.asar.unpacked/desktop/mcp/server.cjs")]
  : ["desktop/main/main.cjs", "desktop/mcp/server.cjs", "desktop/mcp/protocol.cjs", "desktop/mcp/docTools.mjs", "desktop/renderer/rhwp/adapter.js", "desktop/rhwp-core/build.json", "dist-desktop/index.html"].map(file => path.join(root, file));
const fingerprint = async () => Object.fromEntries(await Promise.all(runtimeFiles.map(async file => {
  const digest = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) digest.update(chunk);
  return [path.relative(root, file).replaceAll("\\", "/"), digest.digest("hex")];
})));
const runtimeIdentity = await fingerprint();
const env = { ...process.env, WENOTE_MCP_PROTOCOL_ROOT: temporary, WENOTE_MCP_PROTOCOL_APP: appDir, WENOTE_MCP_PROTOCOL_FIXTURES: root, WENOTE_MCP_PROTOCOL_MODERN: process.argv.includes("--modern") ? "1" : "0", ...(report ? { WENOTE_MCP_PROTOCOL_REPORT: path.resolve(report) } : {}) };
delete env.ELECTRON_RUN_AS_NODE; delete env.WEDOCS_DEV_URL;
const child = spawn(require("electron"), [path.join(root, "scripts/mcp-protocol-check.cjs")], { env, windowsHide: true, stdio: "inherit" });
const watchdog = setTimeout(() => { console.error("MCP protocol check exceeded 3 minutes."); child.kill(); }, 180_000);
try {
  process.exitCode = await new Promise((resolve) => { child.once("error", (error) => { console.error(error); resolve(1); }); child.once("exit", (code) => resolve(code ?? 1)); });
  const runtimeUnchanged = JSON.stringify(await fingerprint()) === JSON.stringify(runtimeIdentity);
  if (!runtimeUnchanged) process.exitCode = 1;
  if (report && fs.existsSync(path.resolve(report))) {
    const result = JSON.parse(fs.readFileSync(path.resolve(report), "utf8"));
    fs.writeFileSync(path.resolve(report), JSON.stringify({ ...result, runtimeIdentity, runtimeUnchanged, passed: result.passed && runtimeUnchanged }, null, 2) + "\n");
  }
} finally {
  clearTimeout(watchdog);
  await new Promise((resolve) => setTimeout(resolve, 300));
  fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
