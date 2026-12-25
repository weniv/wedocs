import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { coreSourceState, studioSourceState, patchSourcePaths, recordPreparedSource, verifyPreparedSource, shareLocalCoreObjects } from "../scripts/rhwp-build-source.mjs";
import { publishBuild } from "../scripts/rhwp-build-publish.mjs";
import { verifyRhwpCore, verifyRhwpStudio } from "../scripts/rhwp-core-manifest.mjs";

const repo = fileURLToPath(new URL("../", import.meta.url));
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const json = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value); };
const hashes = (dir) => Object.fromEntries(fs.readdirSync(dir, { recursive: true }).filter((name) => fs.lstatSync(path.join(dir, name)).isFile()).sort().map((name) => [name, digest(fs.readFileSync(path.join(dir, name)))]));
const temporary = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-build-한글 공백-"));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  });
  return dir;
};
const git = (source, ...args) => execFileSync("git", args, { cwd: source, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const coreFixture = (dir) => {
  const source = path.join(dir, "source");
  write(path.join(source, "Cargo.toml"), "[package]\nname='source-fixture'\nversion='0.1.0'\n");
  write(path.join(source, "Cargo.lock"), "locked fixture\n");
  write(path.join(source, "LICENSE"), "MIT fixture\n");
  write(path.join(source, "src/parser/hwpx/section.rs"), "original source\n");
  write(path.join(source, "rhwp-studio/public/rhwp.js"), "generated wrapper entry\n");
  git(source, "init", "--quiet");
  git(source, "config", "core.autocrlf", "false");
  git(source, "add", ".");
  git(source, "-c", "user.name=Build Test", "-c", "user.email=build-test@example.invalid", "commit", "--quiet", "-m", "source fixture");
  const commit = git(source, "rev-parse", "HEAD");
  write(path.join(source, "src/parser/hwpx/section.rs"), "expected patched source\n");
  return { source, commit, patchPaths: new Set(["src/parser/hwpx/section.rs"]) };
};

test("코어 패치 경로: text와 binary·한글·공백 fixture를 Git 원문 경로로 확인한다", (t) => {
  const dir = temporary(t), { source } = coreFixture(dir), patches = path.join(dir, "patches");
  const fixture = "tests/fixtures/한글 공백.hwpx";
  write(path.join(source, fixture), Buffer.from([0, 255, 1, 0, 2]));
  git(source, "add", "-N", ".");
  const patch = execFileSync("git", ["diff", "--binary"], { cwd: source, stdio: ["ignore", "pipe", "pipe"] });
  assert.ok(patch.includes(Buffer.from("GIT binary patch")));
  write(path.join(patches, "001-fixture.patch"), patch);
  assert.deepEqual([...patchSourcePaths(patches)].sort(), ["src/parser/hwpx/section.rs", fixture].sort());
});

test("코어 패치 경로: Git 하위 폴더와 Git 정보 없는 사본의 cwd에서도 경로를 생략하지 않는다", (t) => {
  const dir = temporary(t), { source } = coreFixture(dir), patches = [path.join(source, "patches"), path.join(dir, "patches")];
  const fixture = "tests/fixtures/한글 공백.hwpx";
  write(path.join(source, fixture), Buffer.from([0, 255, 1, 0, 2]));
  git(source, "add", "-N", ".");
  const patch = execFileSync("git", ["diff", "--binary"], { cwd: source, stdio: ["ignore", "pipe", "pipe"] });
  for (const directory of patches) write(path.join(directory, "001-fixture.patch"), patch);
  const nested = path.join(source, "src"), mirror = path.join(source, "scratch", "별도 사본"), outside = path.join(dir, "standalone");
  fs.mkdirSync(mirror, { recursive: true }); fs.mkdirSync(outside);
  write(path.join(source, ".gitignore"), "scratch/\n");
  const helper = new URL("../scripts/rhwp-build-source.mjs", import.meta.url).href;
  for (const directory of patches) for (const cwd of [nested, mirror, outside]) {
    const code = `import {patchSourcePaths} from ${JSON.stringify(helper)};process.stdout.write(JSON.stringify([...patchSourcePaths(${JSON.stringify(directory)})].sort()));`;
    const child = spawnSync(process.execPath, ["--input-type=module", "--eval", code], { cwd, encoding: "utf8", windowsHide: true });
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(JSON.parse(child.stdout), ["src/parser/hwpx/section.rs", fixture].sort(), `cwd=${cwd}`);
  }
});

test("코어 캐시: 다른 HEAD·허용 패치 수정·그 밖의 소스 추가를 거절한다", (t) => {
  const dir = temporary(t), fixture = coreFixture(dir), file = path.join(dir, "prepared.json");
  const provenance = { commit: fixture.commit, patches: "fixed" };
  const inspect = () => coreSourceState(fixture.source, fixture);
  recordPreparedSource(file, provenance, inspect());
  assert.doesNotThrow(() => verifyPreparedSource(file, provenance, inspect));
  write(path.join(fixture.source, "target/compiler-cache.bin"), "generated");
  write(path.join(fixture.source, "pkg/rhwp.js"), "generated");
  write(path.join(fixture.source, "rhwp-studio/public/rhwp.js"), "Unix wrapper regenerated");
  assert.doesNotThrow(() => verifyPreparedSource(file, provenance, inspect));
  write(path.join(fixture.source, "src/parser/hwpx/section.rs"), "unexpected later modification\n");
  assert.throws(() => verifyPreparedSource(file, provenance, inspect), /새 --work-dir/);
  write(path.join(fixture.source, "src/parser/hwpx/section.rs"), "expected patched source\n");
  write(path.join(fixture.source, "src/unreviewed.rs"), "new source\n");
  assert.throws(() => verifyPreparedSource(file, provenance, inspect), /새 --work-dir/);
  fs.unlinkSync(path.join(fixture.source, "src/unreviewed.rs"));
  write(path.join(fixture.source, "Cargo.lock"), "unreviewed lock\n");
  assert.throws(() => verifyPreparedSource(file, provenance, inspect), /새 --work-dir/);
  assert.throws(() => coreSourceState(fixture.source, { ...fixture, commit: "0".repeat(40) }), /새 --work-dir/);
  fs.unlinkSync(path.join(fixture.source, ".git/HEAD"));
  assert.throws(() => verifyPreparedSource(file, provenance, inspect), /새 --work-dir/);
});

test("이전 prepared 형식은 검증 없이 이관하지 않는다", (t) => {
  const dir = temporary(t), file = path.join(dir, "prepared.json"), provenance = { version: "old" };
  write(file, JSON.stringify(provenance));
  assert.throws(() => verifyPreparedSource(file, provenance, () => ({})), /새 --work-dir/);
});

test("shallow source도 pack 복사나 원본 설정 변경 없이 별도 Git 저장소로 읽는다", (t) => {
  const dir = temporary(t), fixture = coreFixture(path.join(dir, "original"));
  const local = path.join(dir, "shallow"), source = path.join(dir, "borrowed");
  git(dir, "clone", "--quiet", "--depth=1", pathToFileURL(fixture.source).href, local);
  const before = digest(fs.readFileSync(path.join(local, ".git/config")));
  assert.equal(git(local, "rev-parse", "--is-shallow-repository"), "true");
  fs.mkdirSync(source);
  git(source, "init", "--quiet");
  shareLocalCoreObjects(local, source);
  git(source, "config", "core.autocrlf", "false");
  git(source, "checkout", "--quiet", "--detach", fixture.commit);
  assert.equal(git(source, "rev-parse", "HEAD"), fixture.commit);
  assert.equal(fs.readFileSync(path.join(source, "src/parser/hwpx/section.rs"), "utf8"), "original source\n");
  assert.equal(fs.readdirSync(path.join(source, ".git/objects/pack")).length, 0);
  assert.equal(digest(fs.readFileSync(path.join(local, ".git/config"))), before);
  assert.equal(git(source, "rev-parse", "--is-shallow-repository"), "true");
});

test("Studio 캐시: 생성 폴더는 허용하고 원본·추가 소스는 검출한다", (t) => {
  const dir = temporary(t), source = path.join(dir, "source"), file = path.join(dir, "prepared.json");
  write(path.join(source, "rhwp-studio/src/editor.ts"), "original");
  write(path.join(source, "rhwp-studio/package-lock.json"), "locked");
  const inspect = () => studioSourceState(source), provenance = { version: "fixed" };
  recordPreparedSource(file, provenance, inspect());
  for (const name of ["pkg/rhwp.js", "rhwp-studio/node_modules/tool.js", "rhwp-studio/dist/index.html", "rhwp-studio/public/fonts/font.woff2", ".git/config"]) write(path.join(source, name), "generated");
  assert.doesNotThrow(() => verifyPreparedSource(file, provenance, inspect));
  write(path.join(source, "rhwp-studio/src/editor.ts"), "changed");
  assert.throws(() => verifyPreparedSource(file, provenance, inspect), /새 --work-dir/);
  write(path.join(source, "rhwp-studio/src/editor.ts"), "original");
  write(path.join(source, "rhwp-studio/src/extra.ts"), "new source");
  assert.throws(() => verifyPreparedSource(file, provenance, inspect), /새 --work-dir/);
});

const outputSet = (dir) => ["studio", "sdk", "license.txt"].map((name) => {
  const target = path.join(dir, name), stage = path.join(dir, "staging", name);
  if (name.endsWith(".txt")) { write(target, "previous " + name); write(stage, "next " + name); }
  else { write(path.join(target, "output"), "previous " + name); write(path.join(stage, "output"), "next " + name); }
  return { target, stage };
});

test("Studio·SDK·license를 함께 교체하고 성공한 뒤 이전 backup만 정리한다", (t) => {
  const dir = temporary(t), outputs = outputSet(dir);
  publishBuild(outputs);
  for (const { target } of outputs) assert.match(fs.readFileSync(target.endsWith(".txt") ? target : path.join(target, "output"), "utf8"), /^next /);
  assert.equal(fs.readdirSync(dir).some((name) => name.includes("-backup-")), false);
});

test("SDK 교체가 EPERM으로 실패하면 앞서 교체한 Studio까지 복원한다", (t) => {
  const dir = temporary(t), outputs = outputSet(dir), old = hashes(dir);
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (from === outputs[1].stage && to === outputs[1].target) { const error = new Error("SDK publish EPERM"); error.code = "EPERM"; throw error; }
    return rename(from, to);
  };
  try { assert.throws(() => publishBuild(outputs), /SDK publish EPERM/); } finally { fs.renameSync = rename; }
  assert.deepEqual(hashes(dir), old);
});

test("복원도 실패하면 이전 backup을 보존하고 경로를 오류에 담는다", (t) => {
  const dir = temporary(t), outputs = outputSet(dir), rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if ((from === outputs[1].stage && to === outputs[1].target) || (String(from).includes(".studio-backup-") && to === outputs[0].target)) {
      const error = new Error("publish/restore EPERM"); error.code = "EPERM"; throw error;
    }
    return rename(from, to);
  };
  try {
    assert.throws(() => publishBuild(outputs), (error) => error instanceof AggregateError && error.errors.some((item) => /보관 경로: .*studio-backup-/.test(item.message)));
  } finally { fs.renameSync = rename; }
  const backup = fs.readdirSync(dir).find((name) => name.startsWith(".studio-backup-"));
  assert.ok(backup);
  assert.equal(fs.readFileSync(path.join(dir, backup, "output"), "utf8"), "previous studio");
  assert.equal(fs.readFileSync(path.join(outputs[1].target, "output"), "utf8"), "previous sdk");
});

// Node 22.2x의 Windows fs.cpSync는 한글이 든 대상 경로에 아무것도 복사하지 않는 일이 있어 직접 복사한다.
const copyDir = (from, to) => {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name), target = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(source, target); else fs.copyFileSync(source, target);
  }
};

const copyProject = (dir) => {
  const project = path.join(dir, "project");
  for (const name of ["build-rhwp-core.mjs", "build-rhwp-studio.mjs", "rhwp-core-manifest.mjs", "rhwp-build-source.mjs", "rhwp-build-publish.mjs", "rhwp-assets.mjs", "rhwp-core-version.json", "rhwp-version.json"]) write(path.join(project, "scripts", name), fs.readFileSync(path.join(repo, "scripts", name)));
  for (const name of ["rhwp-core", "rhwp-studio"]) copyDir(path.join(repo, "patches", name), path.join(project, "patches", name));
  for (const [name, target] of [["@rhwp/core", path.join(repo, "desktop/rhwp-core")], ["fflate", path.join(repo, "node_modules/fflate")]]) {
    fs.mkdirSync(path.dirname(path.join(project, "node_modules", name)), { recursive: true });
    fs.symlinkSync(target, path.join(project, "node_modules", name), "junction");
  }
  const preload = path.join(dir, "compiler-stub.mjs");
  write(preload, `import fs from 'node:fs';\nimport cp from 'node:child_process';\nimport {syncBuiltinESMExports} from 'node:module';\nconst run=cp.execFileSync,write=fs.writeFileSync,versions=JSON.parse(process.env.BUILD_TEST_TOOLS);\ncp.execFileSync=function(file,args,options){if(file==='git')return run(file,args,options);if(args?.includes('--version')){if(file==='rustc')return 'rustc '+versions.rustToolchain+' (fixture)';if(file==='wasm-pack')return 'wasm-pack '+versions.wasmPackVersion;if(file==='wasm-bindgen')return 'wasm-bindgen '+versions.wasmBindgenVersion;}return '';};\nfs.writeFileSync=function(file,...args){if(process.env.BUILD_TEST_WRITE_FAULT==='1'&&String(file).endsWith('rhwp.d.ts')){const error=new Error('simulated publish write EPERM');error.code='EPERM';throw error;}return write.call(this,file,...args);};\nsyncBuiltinESMExports();\n`);
  const run = (script, args = [], env = {}) => spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, path.join(project, "scripts", script), ...args], {
    cwd: project, encoding: "utf8", windowsHide: true, env: { ...process.env, VCINSTALLDIR: "test-only", BUILD_TEST_TOOLS: JSON.stringify(json(path.join(project, "scripts/rhwp-core-version.json"))), ...env },
  });
  return { project, run };
};

test("코어 파일 쓰기 실패는 기존 package를 보존하고 정상 재시도는 검증 후 교체한다", (t) => {
  const dir = temporary(t), { project, run } = copyProject(dir), work = path.join(dir, "work"), fixture = coreFixture(work);
  const versionFile = path.join(project, "scripts/rhwp-version.json"), upstream = { ...json(versionFile), commit: fixture.commit };
  write(versionFile, JSON.stringify(upstream));
  const patches = Object.fromEntries(fs.readdirSync(path.join(project, "patches/rhwp-core")).sort().map((name) => [name, digest(fs.readFileSync(path.join(project, "patches/rhwp-core", name)))]));
  recordPreparedSource(path.join(work, "prepared.json"), { upstream, core: json(path.join(project, "scripts/rhwp-core-version.json")), patches }, coreSourceState(fixture.source, { ...fixture, patchPaths: patchSourcePaths(path.join(project, "patches/rhwp-core")) }));
  for (const name of ["rhwp.js", "rhwp.d.ts", "rhwp_bg.wasm.d.ts"]) write(path.join(fixture.source, "pkg", name), "next compiler output");
  write(path.join(fixture.source, "pkg/rhwp_bg.wasm"), Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]));
  const out = path.join(project, "desktop/rhwp-core");
  write(path.join(out, "rhwp.js"), "previous valid wrapper"); write(path.join(out, "build.json"), "previous manifest");
  const before = hashes(out), result = run("build-rhwp-core.mjs", [`--work-dir=${work}`], { BUILD_TEST_WRITE_FAULT: "1" });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /simulated publish write EPERM/);
  assert.deepEqual(hashes(out), before);
  const retry = run("build-rhwp-core.mjs", [`--work-dir=${work}`]);
  assert.equal(retry.status, 0, retry.stdout + retry.stderr);
  assert.equal(json(path.join(out, "build.json")).commit, upstream.commit);
  assert.equal(fs.readFileSync(path.join(out, "rhwp.js"), "utf8"), "next compiler output");
  assert.equal(fs.readdirSync(path.dirname(out)).some((name) => name.includes("-backup-")), false);
});

test("Studio SDK 누락은 세 산출물을 보존하고 정상 재시도는 함께 교체한다", (t) => {
  const dir = temporary(t), { project, run } = copyProject(dir), work = path.join(dir, "work"), source = path.join(work, "source");
  write(path.join(source, "rhwp-studio/package.json"), "{}");
  write(path.join(source, "rhwp-studio/dist/index.html"), "next compiled Studio");
  write(path.join(source, "assets/fonts/test.woff2"), "font fixture");
  for (const name of ["index.js", "transport.js", "origin.js"]) write(path.join(source, "npm/editor", name), "SDK fixture");
  const patches = Object.fromEntries(fs.readdirSync(path.join(project, "patches/rhwp-studio")).sort().map((name) => [name, digest(fs.readFileSync(path.join(project, "patches/rhwp-studio", name)))]));
  recordPreparedSource(path.join(work, "prepared.json"), { ...json(path.join(project, "scripts/rhwp-version.json")), patches }, studioSourceState(source));
  const desktop = path.join(project, "desktop");
  write(path.join(desktop, "rhwp-studio/index.html"), "previous Studio"); write(path.join(desktop, "rhwp-studio/build.json"), "previous manifest");
  write(path.join(desktop, "rhwp-sdk/index.js"), "previous SDK"); write(path.join(desktop, "licenses/rhwp-studio.txt"), "previous license");
  const before = hashes(desktop), result = run("build-rhwp-studio.mjs", [`--work-dir=${work}`]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /origin\.d\.ts/);
  assert.deepEqual(hashes(desktop), before);
  for (const name of ["origin.d.ts", "document-agent-contract.js", "password-save-contract.js", "index.d.ts"]) write(path.join(source, "npm/editor", name), "SDK fixture " + name);
  write(path.join(source, "LICENSE"), "MIT fixture");
  write(path.join(source, "rhwp-studio/dist/assets/rhwp_bg-fixture.wasm"), fs.readFileSync(path.join(repo, "desktop/rhwp-core/rhwp_bg.wasm")));
  for (const name of ["@noble/hashes", "canvaskit-wasm", "pixelmatch", "pngjs"]) {
    write(path.join(source, "rhwp-studio/node_modules", name, "package.json"), JSON.stringify({ version: "1.0.0", license: "MIT" }));
    write(path.join(source, "rhwp-studio/node_modules", name, "LICENSE"), "MIT fixture");
  }
  recordPreparedSource(path.join(work, "prepared.json"), { ...json(path.join(project, "scripts/rhwp-version.json")), patches }, studioSourceState(source));
  const retry = run("build-rhwp-studio.mjs", [`--work-dir=${work}`]);
  assert.equal(retry.status, 0, retry.stdout + retry.stderr);
  assert.equal(fs.readFileSync(path.join(desktop, "rhwp-studio/index.html"), "utf8"), "next compiled Studio");
  assert.equal(fs.readFileSync(path.join(desktop, "rhwp-sdk/index.js"), "utf8"), "SDK fixture");
  assert.match(fs.readFileSync(path.join(desktop, "licenses/rhwp-studio.txt"), "utf8"), /MIT fixture/);
  assert.equal(fs.readdirSync(desktop).some((name) => name.includes("-backup-")), false);
});

test("제품 빌드 검증은 Studio·Node 코어 혼합과 파일 변경을 거절한다", (t) => {
  const dir = temporary(t), studio = path.join(dir, "studio"), sdk = path.join(dir, "sdk"), coreDir = path.join(repo, "desktop/rhwp-core");
  const core = verifyRhwpCore(coreDir).build, version = json(path.join(repo, "scripts/rhwp-version.json"));
  write(path.join(studio, "index.html"), "synthetic Studio");
  write(path.join(studio, "assets/rhwp_bg-fixture.wasm"), fs.readFileSync(path.join(coreDir, "rhwp_bg.wasm")));
  for (const name of ["index.js", "transport.js", "origin.js", "origin.d.ts", "document-agent-contract.js", "password-save-contract.js", "index.d.ts", "LICENSE"]) write(path.join(sdk, name), "SDK " + name);
  const patchDir = path.join(repo, "patches/rhwp-studio");
  const patches = Object.fromEntries(fs.readdirSync(patchDir).sort().map((name) => [name, digest(fs.readFileSync(path.join(patchDir, name)))]));
  const manifest = { ...version, core, patches, hashes: Object.fromEntries(Object.entries(hashes(studio)).map(([name, value]) => [name.replaceAll("\\", "/"), value])), sdkHashes: hashes(sdk) };
  write(path.join(studio, "build.json"), JSON.stringify(manifest));
  assert.doesNotThrow(() => verifyRhwpStudio(studio, { coreDir, sdkDir: sdk }));
  write(path.join(studio, "build.json"), JSON.stringify({ ...manifest, core: { ...core, coreVersion: "other-engine" } }));
  assert.throws(() => verifyRhwpStudio(studio, { coreDir, sdkDir: sdk }), /지문/);
  write(path.join(studio, "build.json"), JSON.stringify(manifest));
  write(path.join(studio, "index.html"), "unrecorded change");
  assert.throws(() => verifyRhwpStudio(studio, { coreDir, sdkDir: sdk }), /지문/);
});

test("실제 Vite asset 복사와 개발 서버도 혼합 코어를 제공하기 전에 거절한다", async (t) => {
  const dir = temporary(t), { project } = copyProject(dir);
  const version = json(path.join(project, "scripts/rhwp-version.json"));
  const core = verifyRhwpCore(path.join(repo, "desktop/rhwp-core")).build;
  write(path.join(project, "desktop/rhwp-studio/index.html"), "stale Studio");
  write(path.join(project, "desktop/rhwp-studio/build.json"), JSON.stringify({ ...version, core: { ...core, coreVersion: "another-core" } }));
  const { rhwpAssets } = await import(pathToFileURL(path.join(project, "scripts/rhwp-assets.mjs")));
  const out = path.join(dir, "dist");
  assert.throws(() => rhwpAssets().writeBundle({ dir: out }), /지문/);
  assert.equal(fs.existsSync(out), false);
  assert.throws(() => rhwpAssets().configureServer({ middlewares: { use() { assert.fail("must not serve stale assets"); } } }), /지문/);
});
