// 앱 자원이 바뀌면 실행 캐시만 비운다. 문서·보관본·설정·브라우저 저장소는 남긴다.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const runtimeCacheKey = (dist, version) => {
  const hash = crypto.createHash("sha256").update(String(version));
  for (const name of ["index.html", "tabs.html", "rhwp-studio/build.json"]) {
    try { hash.update(name).update(fs.readFileSync(path.join(dist, name))); } catch { hash.update(`missing:${name}`); }
  }
  return hash.digest("hex");
};

const prepareRuntimeCache = async ({ userData, session, key, origin }) => {
  const file = path.join(userData, "runtime-cache.json");
  try { if (JSON.parse(fs.readFileSync(file, "utf8")).key === key) return false; } catch { /* 처음 실행하거나 이전 판 */ }
  await session.clearCache();
  await session.clearCodeCaches({});
  // 이전 Studio의 서비스 워커가 새 로컬 자원을 가로채지 않게 한다.
  await session.clearStorageData({ origin, storages: ["serviceworkers", "cachestorage"] });
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ key }));
  fs.renameSync(`${file}.tmp`, file);
  return true;
};

module.exports = { runtimeCacheKey, prepareRuntimeCache };
