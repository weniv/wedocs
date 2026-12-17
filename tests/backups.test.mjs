// 자동 보관본 (main/backups.cjs): 쓰고, 새것부터 찾고, 지운다. 깨진 것은 건너뛴다
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { backupDir, backupTitle, clearBackup, listBackups, writeBackup } = require("../desktop/main/backups.cjs");

test("자동 보관본: 쓰고 새것부터 찾고 지운다", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-backup-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = backupDir(root);
  assert.deepEqual(listBackups(dir), [], "폴더가 없어도 된다");
  const bytes = new Uint8Array([0x50, 0x4b, 1, 2, 3]);
  const revision = { size: 100, sha256: "a".repeat(64) };
  assert.equal(await writeBackup(dir, "tab-aaaa-0001", { bytes, format: "hwpx", filePath: "C:/문서/계획서.hwpx", revision, losses: 2, name: "계획서.hwpx" }), true);
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(await writeBackup(dir, "tab-bbbb-0002", { bytes, format: "docx", name: "새 문서" }), true);
  const found = listBackups(dir);
  assert.deepEqual(found.map((item) => item.id), ["tab-bbbb-0002", "tab-aaaa-0001"], "새것부터");
  assert.equal(found[1].filePath, "C:/문서/계획서.hwpx");
  assert.deepEqual(found[1].revision, revision, "복구해도 처음 읽은 원본의 기준을 보존한다");
  assert.equal(found[1].losses, 2, "복구 후 저장에서도 앞서 확인한 변환 손실을 알 수 있다");
  assert.deepEqual(new Uint8Array(fs.readFileSync(found[1].file)), bytes);
  assert.equal(backupTitle(found[1]), "계획서.hwpx");
  assert.equal(backupTitle(found[0]), "새 문서");
  // 같은 탭이 다른 형식으로 다시 쓰면 앞 것을 지운다
  await writeBackup(dir, "tab-bbbb-0002", { bytes, format: "hwpx", name: "새 문서" });
  assert.ok(!fs.existsSync(path.join(dir, "tab-bbbb-0002.docx")));
  // 이름이 이상하거나 빈 바이트·모르는 형식은 쓰지 않는다
  assert.equal(await writeBackup(dir, "../밖", { bytes, format: "hwpx" }), false);
  assert.equal(await writeBackup(dir, "tab-cccc-0003", { bytes: new Uint8Array(), format: "hwpx" }), false);
  assert.equal(await writeBackup(dir, "tab-cccc-0003", { bytes, format: "pdf" }), false);
  // 짝이 맞지 않거나 깨진 것은 건너뛴다
  fs.writeFileSync(path.join(dir, "tab-dddd-0004.json"), "{ 깨진");
  fs.writeFileSync(path.join(dir, "tab-eeee-0005.json"), JSON.stringify({ format: "hwpx", savedAt: "2026-10-13T00:00:00Z" }));
  assert.equal(listBackups(dir).length, 2);
  await clearBackup(dir, "tab-aaaa-0001");
  await clearBackup(dir, "../../없는");
  assert.deepEqual(listBackups(dir).map((item) => item.id), ["tab-bbbb-0002"]);
  assert.ok(!fs.existsSync(path.join(dir, "tab-aaaa-0001.hwpx")));
});

test("자동 보관본: 짝 없이 남은 문서·json·쓰다 만 tmp는 켤 때 지우고, 지금 쓰는 탭 것과 1분 안 것은 남긴다", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-orphan-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = backupDir(root);
  const { cleanOrphans } = require("../desktop/main/backups.cjs");
  await writeBackup(dir, "tab-full-0001", { bytes: new Uint8Array([1, 2]), format: "hwpx" });
  const make = (name) => fs.writeFileSync(path.join(dir, name), "x");
  for (const name of ["tab-lone-0002.hwpx", "tab-lone-0003.json", "tab-busy-0004.docx", "tab-full-0001.hwpx.123.tmp", "tab-new-0005.hwpx"]) make(name);
  const old = Date.now() + 120_000;
  const removed = cleanOrphans(dir, new Set(["tab-busy-0004"]), old).sort();
  assert.deepEqual(removed, ["tab-full-0001.hwpx.123.tmp", "tab-lone-0002.hwpx", "tab-lone-0003.json", "tab-new-0005.hwpx"].sort());
  assert.ok(fs.existsSync(path.join(dir, "tab-busy-0004.docx")), "지금 탭이 쓰는 것은 남긴다");
  assert.deepEqual(listBackups(dir).map((item) => item.id), ["tab-full-0001"], "짝 맞는 보관본은 그대로");
  make("tab-fresh-0006.hwpx");
  assert.deepEqual(cleanOrphans(dir, new Set()), [], "1분 안에 쓴 것은 쓰는 중일 수 있어 남긴다");
});
