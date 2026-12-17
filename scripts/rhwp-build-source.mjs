// 재사용하는 빌드 작업 폴더에 수동 수정이 섞이면 고정판으로 표시하지 않는다.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const normalized = (name) => name.replaceAll("\\", "/");
const freshWork = (cause) => new Error("빌드 작업 폴더의 source 또는 캐시 형식이 달라요. 새 --work-dir을 골라 주세요.", { cause });

export const shareLocalCoreObjects = (local, source) => {
  const gitPath = (name) => execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-path", name], {
    cwd: local, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  // shallow repo의 git clone --shared는 로컬 최적화를 무시하고 전체 pack을 다시 전송한다.
  // 독립 .git에 object lookup과 shallow 경계만 공유하면 원본 설정을 바꾸지 않고 피할 수 있다.
  const objects = fs.realpathSync(gitPath("objects"));
  fs.mkdirSync(path.join(source, ".git/objects/info"), { recursive: true });
  fs.writeFileSync(path.join(source, ".git/objects/info/alternates"), normalized(objects) + "\n");
  const shallow = gitPath("shallow");
  if (fs.existsSync(shallow)) fs.copyFileSync(shallow, path.join(source, ".git/shallow"));
};

export const patchSourcePaths = (dir) => {
  dir = path.resolve(dir);
  let cwd = dir;
  // git apply는 저장소 하위 cwd 밖의 경로를 --numstat에서도 생략한다.
  // 패치 폴더가 속한 Git 루트에서 읽고, Git 없는 소스 사본도 그대로 지원한다.
  try {
    cwd = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    }).replace(/\r?\n$/, "");
  } catch { /* Git 밖에서는 patchdir 자체에 prefix 필터가 없다. */ }
  const paths = new Set();
  for (const name of fs.readdirSync(dir).filter(name => name.endsWith(".patch")).sort()) {
    // binary diff에는 ---/+++가 없다. Git의 NUL 구분 출력은 한글·공백 경로도 원문으로 준다.
    const records = execFileSync("git", ["apply", "--numstat", "-z", path.resolve(dir, name)], {
      cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    }).split("\0");
    for (let index = 0; index < records.length; index += 1) {
      if (!records[index]) continue;
      const match = /^(?:\d+|-)\t(?:\d+|-)\t([\s\S]*)$/.exec(records[index]);
      if (!match) throw new Error("코어 패치의 경로 목록을 읽지 못했어요.");
      if (match[1]) paths.add(match[1]);
      else { paths.add(records[++index]); paths.add(records[++index]); }
    }
  }
  return paths;
};

export const coreSourceState = (source, { commit, patchPaths }) => {
  const git = (args) => execFileSync("git", args, { cwd: source, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd();
  const head = git(["rev-parse", "HEAD"]);
  if (head !== commit) throw freshWork();
  // wasm-pack의 Unix wrapper가 복사하는 별도 Studio 진입점만 생성물로 취급한다.
  const generated = [":!target", ":!pkg", ":!rhwp-studio/public/rhwp.js", ":!rhwp-studio/public/rhwp_bg.wasm"];
  const changed = git(["diff", "--no-ext-diff", "--no-textconv", "--name-only", "-z", "HEAD", "--", ".", ...generated]).split("\0").filter(Boolean);
  const added = git(["ls-files", "--others", "-z", "--", ".", ...generated]).split("\0").filter(Boolean);
  const files = {};
  for (const name of [...new Set([...changed, ...added])].sort()) {
    if (!patchPaths.has(name)) throw freshWork();
    const file = path.join(source, name);
    if (fs.existsSync(file) && !fs.lstatSync(file).isFile()) throw freshWork();
    files[name] = fs.existsSync(file) ? hash(fs.readFileSync(file)) : null;
  }
  return { head, files };
};

export const studioSourceState = (source) => {
  const files = {};
  const ignored = new Set([".git", "pkg", "rhwp-studio/node_modules", "rhwp-studio/dist", "rhwp-studio/public/fonts"]);
  const walk = (relative = "") => {
    for (const entry of fs.readdirSync(path.join(source, relative), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, "en"))) {
      const name = normalized(path.join(relative, entry.name));
      if (ignored.has(name)) continue;
      if (entry.isDirectory()) walk(name);
      else if (entry.isFile()) files[name] = hash(fs.readFileSync(path.join(source, name)));
      else throw freshWork();
    }
  };
  walk();
  return { files };
};

export const recordPreparedSource = (file, provenance, state) => {
  fs.writeFileSync(file, JSON.stringify({ format: 2, provenance, state }));
};

export const verifyPreparedSource = (file, provenance, inspect) => {
  let prepared;
  try { prepared = JSON.parse(fs.readFileSync(file, "utf8")); } catch { throw freshWork(); }
  if (prepared.format !== 2 || JSON.stringify(prepared.provenance) !== JSON.stringify(provenance)) throw freshWork();
  let state;
  try { state = inspect(); } catch (error) { throw freshWork(error); }
  if (JSON.stringify(prepared.state) !== JSON.stringify(state)) throw freshWork();
  return state;
};
