// 고정한 rhwp를 새 작업 폴더에서 빌드한다. Rust는 쓰지 않는다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { unzipSync } from "fflate";
import { verifyRhwpCore, verifyRhwpStudio } from "./rhwp-core-manifest.mjs";
import { studioSourceState, recordPreparedSource, verifyPreparedSource } from "./rhwp-build-source.mjs";
import { copyTree, createBuildStage, publishBuild } from "./rhwp-build-publish.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const version = JSON.parse(fs.readFileSync(new URL("./rhwp-version.json", import.meta.url), "utf8"));
const option = (key) => process.argv.find((arg) => arg.startsWith(`--${key}=`))?.slice(key.length + 3);
const work = path.resolve(option("work-dir") || fs.mkdtempSync(path.join(os.tmpdir(), "wedocs-rhwp-")));
fs.mkdirSync(work, { recursive: true });
const source = path.join(work, "source");
const run = (file, args, cwd = source, extra = {}) => execFileSync(file, args, { cwd, stdio: "inherit", ...extra });
const npmCli = [process.env.npm_execpath, path.join(path.dirname(process.execPath), "node_modules/npm/bin/npm-cli.js"), path.resolve(path.dirname(process.execPath), "../lib/node_modules/npm/bin/npm-cli.js")].find((file) => file && fs.existsSync(file));
const npm = (args, cwd) => {
  if (!npmCli) throw new Error("npm run rhwp:build로 실행해 주세요.");
  return run(process.execPath, [npmCli, ...args], cwd);
};
// studio가 빌드할 때 읽는 것만 꺼낸다. 표본 문서까지 받으면 수백 MB가 된다.
const PARTS = ["rhwp-studio", "rhwp-shared", "npm/editor", "vendor/npm", "assets/fonts", "src/renderer/square_gradient.sksl", "LICENSE", "THIRD_PARTY_LICENSES.md"];
const SDK_FILES = ["index.js", "transport.js", "origin.js", "origin.d.ts", "document-agent-contract.js", "password-save-contract.js", "index.d.ts"];
const patchDir = path.join(root, "patches/rhwp-studio");
const patchFiles = fs.readdirSync(patchDir).filter((name) => name.endsWith(".patch")).sort();
const patchHashes = Object.fromEntries(patchFiles.map((name) => [name, createHash("sha256").update(fs.readFileSync(path.join(patchDir, name))).digest("hex")]));
const provenance = { ...version, patches: patchHashes };
const prepared = path.join(work, "prepared.json");
const inspectSource = () => studioSourceState(source);
if (fs.existsSync(path.join(source, "rhwp-studio/package.json"))) verifyPreparedSource(prepared, provenance, inspectSource);

if (!fs.existsSync(path.join(source, "rhwp-studio/package.json"))) {
  if (fs.existsSync(source) && fs.readdirSync(source).length) throw new Error("완성되지 않은 Studio 작업 폴더예요. 새 --work-dir을 골라 주세요.");
  fs.mkdirSync(source, { recursive: true });
  const local = path.resolve(option("source") || path.join(root, "scratch/rhwp-src"));
  let available = false;
  try { available = execFileSync("git", ["rev-parse", "--verify", `${version.commit}^{commit}`], { cwd: local, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() === version.commit; } catch { /* 새 환경이면 받는다 */ }
  if (available) {
    // 일부만 받은(partial) clone에서 git archive는 쓰지 않을 표본 문서 수 GB까지 먼저 받으려 한다.
    const archive = execFileSync("git", ["archive", "--format=zip", version.commit, ...PARTS], { cwd: local, maxBuffer: 128 * 1024 * 1024, env: { ...process.env, GIT_NO_LAZY_FETCH: "1" } });
    for (const [name, bytes] of Object.entries(unzipSync(archive))) {
      if (name.endsWith("/") || name === "rhwp-studio/public/fonts") continue;
      const file = path.join(source, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, bytes);
    }
    // 상위 저장소의 하위 폴더로 해석되면 git apply가 경로를 건너뛴다.
    run("git", ["init", "--quiet"], source);
    run("git", ["config", "core.autocrlf", "false"], source);
  } else {
    run("git", ["init", "--quiet"], source);
    run("git", ["config", "core.autocrlf", "false"], source);
    run("git", ["config", "core.longpaths", "true"], source);
    run("git", ["remote", "add", "origin", version.repository], source);
    run("git", ["sparse-checkout", "set", "--no-cone", ...PARTS.map((name) => `/${name}`)], source);
    run("git", ["fetch", "--filter=blob:none", "--depth=1", "origin", version.commit], source);
    run("git", ["checkout", "--detach", "FETCH_HEAD"], source);
  }
  // archive/checkout와 Windows의 전역 Git 설정에 상관없이 같은 LF 문맥에 패치한다.
  // 글꼴·WASM 같은 바이너리는 건드리지 않는다.
  for (const name of fs.readdirSync(source, { recursive: true }).filter((name) => !name.startsWith(".git/") && !name.startsWith(".git\\")
    && /\.(?:ts|js|json|html|css|md|txt|svg)$|(?:^|[\\/])(?:LICENSE|COPYING|NOTICE)$/.test(name))) {
    const file = path.join(source, name);
    if (fs.statSync(file).isFile()) fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n"));
  }
  for (const name of patchFiles) {
    run("git", ["apply", "--check", path.join(patchDir, name)]);
    run("git", ["apply", path.join(patchDir, name)]);
  }
  recordPreparedSource(prepared, provenance, inspectSource());
}

const require = createRequire(import.meta.url);
const lf = (text) => text.replace(/\r+\n?/g, "\n");
const coreDir = path.dirname(require.resolve("@rhwp/core/package.json"));
const { build: coreBuild } = verifyRhwpCore(coreDir);
fs.mkdirSync(path.join(source, "pkg"), { recursive: true });
for (const name of ["rhwp.js", "rhwp_bg.wasm", "rhwp.d.ts"]) fs.copyFileSync(path.join(coreDir, name), path.join(source, "pkg", name));
const studio = path.join(source, "rhwp-studio");
const fonts = path.join(studio, "public/fonts");
if (fs.existsSync(fonts) && (!fs.lstatSync(fonts).isDirectory() || fs.lstatSync(fonts).isSymbolicLink())) fs.unlinkSync(fonts);
copyTree(path.join(source, "assets/fonts"), fonts);
// 재사용한 node_modules의 수동 수정도 결과에 섞이지 않게 lockfile대로 다시 설치한다.
npm(["ci", "--ignore-scripts", "--no-audit", "--no-fund"], studio);
if (process.argv.includes("--prepare-only")) {
  console.log(`Prepared: ${source}`);
  process.exit(0);
}
run(process.execPath, [path.join(studio, "node_modules/typescript/bin/tsc"), "--noEmit"], studio);
run(process.execPath, [path.join(studio, "node_modules/vite/bin/vite.js"), "build", "--base=./"], studio, {
  // 앱 안에는 LLM을 두지 않고 문서를 밖으로 보내지 않는다: rhwp의 AI 도우미(제공자 SDK 포함)를 통째로 뺀다.
  env: { ...process.env, RHWP_WITHOUT_HWPCTRL: "1", RHWP_WITHOUT_AI: "1", RHWP_DISABLE_EXTERNAL_WEBFONTS: "1" },
});
if (fs.existsSync(path.join(studio, "dist/sw.js")) || !fs.existsSync(path.join(source, "npm/editor/origin.js"))) {
  throw new Error("studio 패치가 적용되지 않았어요. 결과물은 바꾸지 않았어요.");
}
const leaked = fs.readdirSync(path.join(studio, "dist"), { recursive: true }).filter((name) => /\.js$/.test(name))
  .filter((name) => /api\.(?:anthropic|openai)\.com|generativelanguage\.googleapis/.test(fs.readFileSync(path.join(studio, "dist", name), "utf8")));
if (leaked.length) throw new Error(`AI 제공자 코드가 결과물에 남았어요: ${leaked.join(", ")}`);
verifyPreparedSource(prepared, provenance, inspectSource);

const out = path.join(root, "desktop/rhwp-studio");
const sdk = path.join(root, "desktop/rhwp-sdk");
const license = path.join(root, "desktop/licenses/rhwp-studio.txt");
const stage = createBuildStage(out);
const stagedOut = path.join(stage, "studio");
const stagedSdk = path.join(stage, "sdk");
const stagedLicense = path.join(stage, "license.txt");
try {
  const built = path.join(studio, "dist");
  copyTree(built, stagedOut, (file) => {
    const name = path.relative(built, file).replaceAll("\\", "/");
    // 예제 문서·그림과 별도 배포용 WASM 진입점은 앱에서 쓰지 않는다.
    return !/^samples(?:\/|$)/.test(name) && !/^rhwp(?:\.js|\.d\.ts|_bg\.wasm\.d\.ts)$/.test(name);
  });
  // Git과 운영체제가 줄 끝을 바꿔도 파일 지문이 같게 한다.
  for (const name of fs.readdirSync(stagedOut, { recursive: true }).filter((name) => /\.(html|css|js|json|svg|txt|md)$/.test(name))) {
    const file = path.join(stagedOut, name);
    fs.writeFileSync(file, lf(fs.readFileSync(file, "utf8")));
  }
  fs.mkdirSync(stagedSdk, { recursive: true });
  for (const name of SDK_FILES) fs.writeFileSync(path.join(stagedSdk, name), lf(fs.readFileSync(path.join(source, "npm/editor", name), "utf8")));
  fs.writeFileSync(path.join(stagedSdk, "LICENSE"), lf(fs.readFileSync(path.join(source, "LICENSE"), "utf8")));

  // 묶인 npm 모듈의 고지는 함께 싣는다. CI에는 빌드 작업 폴더가 필요 없다.
  const notices = [];
  const bundled = ["@noble/hashes", "canvaskit-wasm", "pixelmatch", "pngjs"];
  for (const name of bundled) {
    const dir = path.join(studio, "node_modules", name);
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    const files = fs.readdirSync(dir).filter((file) => /^(license|copying|notice)([.-]|$)/i.test(file));
    if (!files.length) throw new Error(`License text missing: ${name}`);
    notices.push(`${name} ${pkg.version}\nLicense: ${pkg.license}\n\n${files.map((file) => fs.readFileSync(path.join(dir, file), "utf8")).join("\n")}`);
  }
  fs.writeFileSync(stagedLicense, lf(`rhwp-studio / @rhwp/editor ${version.version}\nCommit: ${version.commit}\n\n${fs.readFileSync(path.join(source, "LICENSE"), "utf8")}\n\n${notices.join("\n\n")}`).replace(/[ \t]+$/gm, ""));
  const hashes = {};
  for (const file of fs.readdirSync(stagedOut, { recursive: true }).filter((file) => fs.statSync(path.join(stagedOut, file)).isFile()).sort()) {
    hashes[file.replaceAll("\\", "/")] = createHash("sha256").update(fs.readFileSync(path.join(stagedOut, file))).digest("hex");
  }
  const sdkHashes = Object.fromEntries([...SDK_FILES, "LICENSE"].map((name) => [name, createHash("sha256").update(fs.readFileSync(path.join(stagedSdk, name))).digest("hex")]));
  fs.writeFileSync(path.join(stagedOut, "build.json"), JSON.stringify({ ...version, core: coreBuild, patches: patchHashes, sdkHashes, hashes }, null, 2) + "\n");
  verifyPreparedSource(prepared, provenance, inspectSource);
  verifyRhwpStudio(stagedOut, { coreDir, sdkDir: stagedSdk });
  publishBuild([{ stage: stagedOut, target: out }, { stage: stagedSdk, target: sdk }, { stage: stagedLicense, target: license }]);
} finally {
  try { fs.rmSync(stage, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
  catch { console.warn(`빌드 staging을 남겨 두었어요: ${stage}`); }
}
console.log(`Built rhwp ${version.version} (${version.commit.slice(0, 8)}).`);
