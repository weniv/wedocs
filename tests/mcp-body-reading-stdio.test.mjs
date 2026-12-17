import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runBodyReadingCheck } from "../scripts/mcp-body-reading-check.mjs";

for (const modern of [false, true]) test(`본문 읽기 실제 stdio ${modern ? "modern" : "legacy"}: 두 형식·범위·묶기·cursor·원본 SHA를 검증한다`, { timeout: 45000 }, async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wenote-body-stdio-test-")));
  try {
    const report = await runBodyReadingCheck({ root, modern });
    assert.equal(report.passed, true, report.error); assert.equal(report.checks.length, 2);
    assert.equal(report.childExit.code, 0); assert.equal(report.childExit.signal, null); assert.equal(report.childExit.unresolvedRequests, 0);
    assert.equal(report.childExit.protocolError, null);
    assert.equal(report.sourceHashesUnchanged, true);
    for (const check of report.checks) {
      assert.ok(check.bodyChars > 50000); assert.ok(check.explicit.pages > 100);
      assert.equal(check.auto.sha256, check.explicit.sha256); assert.equal(check.auto.sha256, check.budgetOnly.sha256);
      assert.equal(check.sourceFilesUnchanged, true); assert.equal(check.endCursorNull, true);
    }
  } finally {
    assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir())); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
