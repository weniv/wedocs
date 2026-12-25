// 고정 source와 패치로 Node·Studio가 함께 쓰는 WASM package를 만든다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { verifyRhwpCore } from "./rhwp-core-manifest.mjs";
import { coreSourceState, patchSourcePaths, recordPreparedSource, verifyPreparedSource, shareLocalCoreObjects } from "./rhwp-build-source.mjs";
import { createBuildStage, publishBuild } from "./rhwp-build-publish.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const upstream = JSON.parse(fs.readFileSync(new URL("./rhwp-version.json", import.meta.url), "utf8"));
const core = JSON.parse(fs.readFileSync(new URL("./rhwp-core-version.json", import.meta.url), "utf8"));
const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const work = path.resolve(option("work-dir") || fs.mkdtempSync(path.join(os.tmpdir(), "wenote-rhwp-core-")));
const source = path.join(work, "source");
const out = path.resolve(option("out-dir") || path.join(root, "desktop/rhwp-core"));
const patchDir = path.join(root, "patches/rhwp-core");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const patches = fs.readdirSync(patchDir).filter((name) => name.endsWith(".patch")).sort();
const patchHashes = Object.fromEntries(patches.map((name) => {
  const bytes = fs.readFileSync(path.join(patchDir, name));
  if (bytes.includes(13)) throw new Error(`${name}: 패치는 LF로 저장해 주세요.`);
  return [name, hash(bytes)];
}));
const prepared = path.join(work, "prepared.json");
const provenance = { upstream, core, patches: patchHashes };
const inspectSource = () => coreSourceState(source, { commit: upstream.commit, patchPaths: patchSourcePaths(patchDir) });
const run = (file, args, cwd = source, extra = {}) => execFileSync(file, args, { cwd, stdio: "inherit", ...extra });

// 표본 문서까지 받으면 수 GB라, 코어를 만드는 데 읽는 폴더만 받는다.
const SPARSE = ["/*", "!/*/", "/src/", "/crates/", "/vendor/", "/assets/", "/data/", "/template/", "/licenses/", "/scripts/wasm-pack-locked.*", "/.config/",
  "/bindings/Native/", "/tools/rhwp-subsecond/", "/tools/batch-convert/", "/tools/llm_verifier/", "/tools/*.toml",
  "/saved/*.hwp", "/saved/*.hwpx", "/mydocs/manual/*.md", "/mydocs/manual/recipes/", "/mydocs/tech/agent_roadmap/*.md"];

fs.mkdirSync(work, { recursive: true });
if (fs.existsSync(path.join(source, "Cargo.toml"))) {
  verifyPreparedSource(prepared, provenance, inspectSource);
} else {
  if (fs.existsSync(source) && fs.readdirSync(source).length) throw new Error("완성되지 않은 코어 작업 폴더예요. 새 --work-dir을 골라 주세요.");
  fs.mkdirSync(source, { recursive: true });
  const local = path.resolve(option("source") || path.join(root, "scratch/rhwp-src"));
  let available = false;
  try {
    available = execFileSync("git", ["rev-parse", "--verify", `${upstream.commit}^{commit}`], {
      cwd: local, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    }).trim() === upstream.commit;
  } catch { /* 로컬 clone이 없으면 같은 commit만 받는다. */ }
  run("git", ["init", "--quiet"]);
  if (available) shareLocalCoreObjects(local, source);
  run("git", ["config", "core.autocrlf", "false"]);
  run("git", ["config", "core.longpaths", "true"]);
  run("git", ["sparse-checkout", "set", "--no-cone", ...SPARSE], source, { env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
  if (available) {
    run("git", ["checkout", "--quiet", "--detach", upstream.commit]);
  } else {
    run("git", ["remote", "add", "origin", upstream.repository]);
    run("git", ["fetch", "--filter=blob:none", "--depth=1", "origin", upstream.commit]);
    run("git", ["checkout", "--detach", "FETCH_HEAD"]);
  }
  for (const name of patches) {
    const patch = path.join(patchDir, name);
    // Windows checkout 설정에 관계없이 원래 LF 문맥에 패치한다.
    for (const match of fs.readFileSync(patch, "utf8").matchAll(/^\+\+\+ b\/(.+)$/gm)) {
      const file = path.resolve(source, match[1]);
      if (!file.startsWith(source + path.sep)) throw new Error("코어 패치의 경로가 작업 폴더를 벗어나요.");
      if (fs.existsSync(file)) fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n"));
    }
    run("git", ["apply", "--check", patch]);
    run("git", ["apply", patch]);
  }
  recordPreparedSource(prepared, provenance, inspectSource());
}
if (process.argv.includes("--prepare-only")) {
  console.log(`Prepared core: ${source}`);
  process.exit(0);
}

let buildEnv = { ...process.env };
if (process.platform === "win32" && !buildEnv.VCINSTALLDIR) {
  const vswhere = path.join(buildEnv["ProgramFiles(x86)"] || "C:/Program Files (x86)", "Microsoft Visual Studio/Installer/vswhere.exe");
  let install = option("vs-dir");
  if (!install && fs.existsSync(vswhere)) install = execFileSync(vswhere, ["-latest", "-products", "*", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"], { encoding: "utf8" }).trim();
  if (!install) throw new Error("Visual Studio C++ Build Tools 또는 --vs-dir이 필요해요.");
  const shell = path.join(install, "Common7/Tools/Launch-VsDevShell.ps1");
  const literal = (value) => `'${value.replaceAll("'", "''")}'`;
  const command = `$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); & ${literal(shell)} -Arch amd64 -HostArch amd64 -SkipAutomaticLocation | Out-Null; [Environment]::GetEnvironmentVariables('Process') | ConvertTo-Json -Compress`;
  // 환경 값은 빌드 자식에만 전달하고 출력·오류 보고서에는 남기지 않는다.
  try {
    const output = execFileSync("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 4 * 1024 * 1024 });
    buildEnv = { ...buildEnv, ...JSON.parse(output.replace(/^\uFEFF/, "")) };
  } catch { throw new Error("Visual Studio 빌드 환경을 읽지 못했어요. Developer PowerShell에서 다시 실행해 주세요."); }
}
const toolDirs = [option("wasm-pack"), option("wasm-bindgen")].filter(Boolean).map((file) => path.dirname(path.resolve(file)));
const pathKey = Object.keys(buildEnv).find((name) => name.toLowerCase() === "path") || "PATH";
buildEnv[pathKey] = [...toolDirs, buildEnv[pathKey]].filter(Boolean).join(path.delimiter);
buildEnv.RUSTUP_TOOLCHAIN = core.rustToolchain;
buildEnv.CARGO_TARGET_DIR = path.join(source, "target/pr-review");
buildEnv.CARGO_BUILD_JOBS = String(option("jobs") || 3);
buildEnv.CARGO_INCREMENTAL = "0";
delete buildEnv.RUSTFLAGS;
buildEnv.CARGO_ENCODED_RUSTFLAGS = [
  `--remap-path-prefix=${buildEnv.CARGO_HOME || path.join(os.homedir(), ".cargo")}=/cargo`,
  `--remap-path-prefix=${buildEnv.RUSTUP_HOME || path.join(os.homedir(), ".rustup")}=/rustup`,
  `--remap-path-prefix=${source}=/rhwp`,
  `--remap-path-prefix=${buildEnv.CARGO_TARGET_DIR}=/rhwp-target`,
].join("\x1f");
const versionOf = (tool) => execFileSync(tool, ["--version"], { env: buildEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
if (!versionOf("rustc").startsWith(`rustc ${core.rustToolchain} `)) throw new Error("고정 Rust toolchain을 설치해 주세요.");
if (versionOf("wasm-pack") !== `wasm-pack ${core.wasmPackVersion}`) throw new Error(`wasm-pack ${core.wasmPackVersion}가 필요해요.`);
if (versionOf("wasm-bindgen") !== `wasm-bindgen ${core.wasmBindgenVersion}`) throw new Error(`wasm-bindgen-cli ${core.wasmBindgenVersion}가 필요해요.`);
const args = ["--target", "web", "--out-dir", "pkg", "--release", "--no-opt", "--mode", "no-install"];
// 앱은 PDF 가져오기를 쓰지 않는다. 빼면 WASM이 작아지고 PDF 해석기가 함께 실리지 않는다.
const cargoArgs = ["--no-default-features", "--features", core.cargoFeatures.join(",")];
// upstream wrapper가 cargo metadata와 build 모두 Cargo.lock을 고정한다.
if (process.platform === "win32") {
  // `-File`로 넘기면 PowerShell이 `--`를 먹는다. 배열로 직접 준다.
  const literal = (value) => `'${value.replaceAll("'", "''")}'`;
  const command = `& ${literal(path.join(source, "scripts/wasm-pack-locked.ps1"))} -WasmPackArguments @(${[...args, "--", ...cargoArgs].map(literal).join(",")}); exit $LASTEXITCODE`;
  run("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command], source, { env: buildEnv });
} else {
  run("bash", [path.join(source, "scripts/wasm-pack-locked.sh"), ...args, "--", ...cargoArgs], source, { env: buildEnv });
}

verifyPreparedSource(prepared, provenance, inspectSource);
const assets = ["rhwp.js", "rhwp.d.ts", "rhwp_bg.wasm", "rhwp_bg.wasm.d.ts"];
const generated = path.join(source, "pkg");
for (const name of assets) if (!fs.statSync(path.join(generated, name)).isFile()) throw new Error(`코어 산출물이 없어요: ${name}`);
const binary = fs.readFileSync(path.join(generated, "rhwp_bg.wasm"));
for (const hostPath of [source, os.homedir()]) {
  if ([hostPath, hostPath.replaceAll("\\", "/")].some((value) => binary.includes(Buffer.from(value)))) {
    throw new Error("WASM에 빌드 호스트 경로가 남았어요. 경로 remap 설정을 확인해 주세요.");
  }
}
const stage = createBuildStage(out);
try {
  for (const name of assets) {
    const bytes = fs.readFileSync(path.join(generated, name));
    fs.writeFileSync(path.join(stage, name), name.endsWith(".wasm") ? bytes : bytes.toString("utf8").replace(/\r\n/g, "\n"));
  }
  fs.writeFileSync(path.join(stage, "LICENSE"), fs.readFileSync(path.join(source, "LICENSE"), "utf8").replace(/\r\n/g, "\n"));
  const metadata = {
    name: "@rhwp/core", version: core.version, private: true,
    description: "wenote kodocs bundled rhwp core", type: "module", main: "rhwp.js", types: "rhwp.d.ts", license: "MIT",
    repository: { type: "git", url: upstream.repository },
    files: [...assets, "LICENSE", "README.md", "build.json"],
    wenote: { upstreamVersion: upstream.version, upstreamCommit: upstream.commit, buildManifest: "build.json" },
  };
  fs.writeFileSync(path.join(stage, "package.json"), JSON.stringify(metadata, null, 2) + "\n");
  fs.writeFileSync(path.join(stage, "README.md"), `# 위노트에 포함한 rhwp 코어\n\nrhwp ${upstream.version}, commit \`${upstream.commit}\`에 \`patches/rhwp-core\`의 패치를 적용한 ${core.version}입니다. MIT 라이선스는 원문 그대로 포함합니다.\n\n일반 앱 빌드는 Rust 없이 이 package를 사용합니다. 코어를 바꿀 때는 \`npm run rhwp:core:build\`, 이어 \`npm run rhwp:build\`로 Studio에도 같은 WASM을 반영합니다. 필요한 고정 도구와 재검증 절차는 저장소 README를 따릅니다. \`build.json\`은 source·패치·도구·산출물 지문을 기록합니다.\n`);
  const hashes = Object.fromEntries([...assets, "LICENSE", "README.md", "package.json"].map((name) => [name, hash(fs.readFileSync(path.join(stage, name)))]));
  fs.writeFileSync(path.join(stage, "build.json"), JSON.stringify({
    ...upstream, coreVersion: core.version, rustToolchain: core.rustToolchain,
    wasmPackVersion: core.wasmPackVersion, wasmBindgenVersion: core.wasmBindgenVersion, cargoFeatures: core.cargoFeatures,
    optimization: "cargo-release-no-wasm-opt", pathRemapping: true,
    cargoLockHash: hash(fs.readFileSync(path.join(source, "Cargo.lock"))), patches: patchHashes, hashes,
  }, null, 2) + "\n");
  verifyRhwpCore(stage);
  verifyPreparedSource(prepared, provenance, inspectSource);
  publishBuild([{ stage, target: out }]);
} finally {
  try { fs.rmSync(stage, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
  catch { console.warn(`빌드 staging을 남겨 두었어요: ${stage}`); }
}
console.log(`Built core ${core.version} (${upstream.commit.slice(0, 8)}): ${out}`);
