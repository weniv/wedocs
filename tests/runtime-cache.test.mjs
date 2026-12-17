import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";
const { runtimeCacheKey, prepareRuntimeCache } = createRequire(import.meta.url)("../desktop/main/runtimeCache.cjs");

const workspace = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-cache-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("같은 버전에서도 앱·Studio 자원이 바뀌면 실행 캐시 지문이 바뀐다", (t) => {
  const dist = workspace(t);
  fs.mkdirSync(path.join(dist, "rhwp-studio"));
  for (const file of ["index.html", "tabs.html", "rhwp-studio/build.json"]) fs.writeFileSync(path.join(dist, file), file);
  const before = runtimeCacheKey(dist, "0.9.0");
  assert.equal(runtimeCacheKey(dist, "0.9.0"), before);
  fs.appendFileSync(path.join(dist, "rhwp-studio/build.json"), "changed");
  assert.notEqual(runtimeCacheKey(dist, "0.9.0"), before);
  assert.notEqual(runtimeCacheKey(dist, "0.9.1"), runtimeCacheKey(dist, "0.9.0"));
});

test("이전 프로필 업그레이드는 실행 캐시만 정리하고 문서·보관본·설정을 보존한다", async (t) => {
  const userData = workspace(t), calls = [];
  const preserved = ["settings.json", "backups/saved.hwpx", "Local Storage/leveldb/value", "IndexedDB/value", "document.hwpx"];
  for (const file of preserved) { fs.mkdirSync(path.dirname(path.join(userData, file)), { recursive: true }); fs.writeFileSync(path.join(userData, file), `preserve:${file}`); }
  const session = { clearCache: async () => calls.push("http"), clearCodeCaches: async (options) => calls.push(["code", options]), clearStorageData: async (options) => calls.push(["storage", options]) };
  const options = { userData, session, key: "new-resources", origin: "kodocs://app/" };
  assert.equal(await prepareRuntimeCache(options), true);
  assert.deepEqual(calls, ["http", ["code", {}], ["storage", { origin: options.origin, storages: ["serviceworkers", "cachestorage"] }]]);
  for (const file of preserved) assert.equal(fs.readFileSync(path.join(userData, file), "utf8"), `preserve:${file}`);
  assert.equal(await prepareRuntimeCache(options), false);
  assert.equal(calls.length, 3);
  assert.equal(await prepareRuntimeCache({ ...options, key: "next-resources" }), true);
  assert.equal(calls.length, 6);
});

test("정리에 실패하면 완료로 표시하지 않고 다음 실행에서 다시 시도한다", async (t) => {
  const userData = workspace(t);
  const options = { userData, key: "upgrade", origin: "kodocs://app/", session: { clearCache: async () => { throw new Error("busy"); } } };
  await assert.rejects(prepareRuntimeCache(options), /busy/);
  assert.equal(fs.existsSync(path.join(userData, "runtime-cache.json")), false);
});
