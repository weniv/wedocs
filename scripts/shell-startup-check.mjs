// 이전 프로필에 자동 보관본이 남아 있는 정상 시작 경로를 검사한다 (smoke 모드 아님).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { sampleDocument } from "../tests/helpers.mjs";
const require = createRequire(import.meta.url), root = fileURLToPath(new URL("../", import.meta.url));
const { writeBackup } = require("../desktop/main/backups.cjs");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-startup-")), results = [];
try {
  for (const mode of ["cli", "session"]) {
    const userData = path.join(temp, mode); fs.mkdirSync(userData);
    const document = path.join(root, "tests/fixtures/hwp-form.hwp");
    fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ guideShown: true, openFiles: mode === "session" ? [document] : [], aiFolders: [temp] }));
    const bytes = sampleDocument("# 자동 보관본 점검\n\n남아 있어야 하는 내용").toBytes();
    await writeBackup(path.join(userData, "backups"), "startup-test-backup", { format: "hwpx", name: "보관본 점검", bytes });
    const env = { ...process.env, WEDOCS_STARTUP_PROFILE: userData, WEDOCS_STARTUP_MODE: mode };
    for (const key of ["ELECTRON_RUN_AS_NODE", "WEDOCS_DEV_URL", "WEDOCS_SMOKE"]) delete env[key];
    const child = spawn(require("electron"), [fileURLToPath(new URL("./shell-startup-check.cjs", import.meta.url)), ...(mode === "cli" ? [document] : [])], { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; }); child.stderr.on("data", (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => child.kill(), 90000);
    const code = await new Promise((resolve, reject) => { child.on("error", reject); child.on("exit", resolve); }); clearTimeout(timer);
    assert.equal(code, 0, `${mode}: ${stdout}\n${stderr}`);
    assert.deepEqual(fs.readFileSync(path.join(userData, "backups/startup-test-backup.hwpx")), Buffer.from(bytes));
    assert.equal(JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8")).aiFolders[0], temp);
    assert.match(JSON.parse(fs.readFileSync(path.join(userData, "runtime-cache.json"), "utf8")).key, /^[a-f0-9]{64}$/);
    results.push({ mode, passed: true, pendingRecoveryQuestion: true, preservedBackup: true, preservedSetting: true });
    console.log(`PASS startup ${mode}: 복구 질문 응답 전 문서 열기·보관본·설정 보존`);
  }
} finally {
  fs.writeFileSync(path.join(root, "scratch/shell-startup-check.json"), JSON.stringify({ cases: results }, null, 2));
  await new Promise((resolve) => setTimeout(resolve, 500));
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}
