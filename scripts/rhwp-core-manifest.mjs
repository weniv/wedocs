// Node 변환기와 Studio에 서로 다른 코어가 섞이는 것을 빌드 전에 검출한다.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const project = fileURLToPath(new URL("../", import.meta.url));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const verifyRhwpCore = (dir) => {
  const upstream = JSON.parse(fs.readFileSync(path.join(project, "scripts/rhwp-version.json"), "utf8"));
  const expected = JSON.parse(fs.readFileSync(path.join(project, "scripts/rhwp-core-version.json"), "utf8"));
  const metadata = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  const build = JSON.parse(fs.readFileSync(path.join(dir, "build.json"), "utf8"));
  const patchDir = path.join(project, "patches/rhwp-core");
  const patches = Object.fromEntries(fs.readdirSync(patchDir).filter((name) => name.endsWith(".patch")).sort().map((name) => {
    const bytes = fs.readFileSync(path.join(patchDir, name));
    if (bytes.includes(13)) throw new Error(`${name}: 코어 패치는 LF로 저장해 주세요.`);
    return [name, hash(bytes)];
  }));
  const invalid = () => { throw new Error("rhwp 코어의 고정판·패치·산출물 지문이 달라요. npm run rhwp:core:build 뒤 npm run rhwp:build를 실행해 주세요."); };
  if (metadata.name !== "@rhwp/core" || metadata.version !== expected.version
    || metadata.wenote?.upstreamVersion !== upstream.version || metadata.wenote?.upstreamCommit !== upstream.commit
    || build.coreVersion !== expected.version || build.version !== upstream.version || build.commit !== upstream.commit
    || build.repository !== upstream.repository || build.rustToolchain !== expected.rustToolchain
    || build.wasmPackVersion !== expected.wasmPackVersion || build.wasmBindgenVersion !== expected.wasmBindgenVersion
    || JSON.stringify(build.cargoFeatures) !== JSON.stringify(expected.cargoFeatures)
    || build.optimization !== "cargo-release-no-wasm-opt" || build.pathRemapping !== true
    || !/^[a-f0-9]{64}$/.test(build.cargoLockHash || "")
    || JSON.stringify(build.patches) !== JSON.stringify(patches)) invalid();
  const files = ["rhwp.js", "rhwp.d.ts", "rhwp_bg.wasm", "rhwp_bg.wasm.d.ts", "LICENSE", "README.md", "package.json"];
  if (JSON.stringify(Object.keys(build.hashes || {}).sort()) !== JSON.stringify([...files].sort())) invalid();
  for (const name of files) if (hash(fs.readFileSync(path.join(dir, name))) !== build.hashes[name]) invalid();
  return { metadata, build };
};

export const verifyRhwpStudio = (dir, { coreDir, sdkDir }) => {
  const invalid = () => { throw new Error("rhwp Studio·SDK·Node 코어의 고정판 또는 산출물 지문이 달라요. npm run rhwp:build를 실행해 주세요."); };
  const version = JSON.parse(fs.readFileSync(path.join(project, "scripts/rhwp-version.json"), "utf8"));
  const build = JSON.parse(fs.readFileSync(path.join(dir, "build.json"), "utf8"));
  const { build: core } = verifyRhwpCore(coreDir);
  if (build.repository !== version.repository || build.commit !== version.commit || build.version !== version.version
    || !isDeepStrictEqual(build.core, core)) invalid();
  const patchDir = path.join(project, "patches/rhwp-studio");
  const patches = Object.fromEntries(fs.readdirSync(patchDir).filter((name) => name.endsWith(".patch")).sort().map((name) => {
    const bytes = fs.readFileSync(path.join(patchDir, name));
    if (bytes.includes(13)) invalid();
    return [name, hash(bytes)];
  }));
  if (!isDeepStrictEqual(build.patches, patches)) invalid();
  const files = fs.readdirSync(dir, { recursive: true }).filter((name) => {
    const entry = fs.lstatSync(path.join(dir, name));
    if (!entry.isDirectory() && !entry.isFile()) invalid();
    return entry.isFile() && name !== "build.json";
  }).map((name) => name.replaceAll("\\", "/")).sort();
  if (!isDeepStrictEqual(Object.keys(build.hashes || {}).sort(), files)) invalid();
  for (const name of files) if (hash(fs.readFileSync(path.join(dir, name))) !== build.hashes[name]) invalid();
  const wasm = files.filter((name) => /(?:^|\/)rhwp_bg(?:-[^/]+)?\.wasm$/.test(name));
  if (wasm.length !== 1 || build.hashes[wasm[0]] !== core.hashes["rhwp_bg.wasm"]) invalid();
  const sdkFiles = ["index.js", "transport.js", "origin.js", "origin.d.ts", "document-agent-contract.js", "password-save-contract.js", "index.d.ts", "LICENSE"];
  if (!isDeepStrictEqual(Object.keys(build.sdkHashes || {}).sort(), sdkFiles.sort())) invalid();
  for (const name of sdkFiles) if (hash(fs.readFileSync(path.join(sdkDir, name))) !== build.sdkHashes[name]) invalid();
  return { build, core };
};
