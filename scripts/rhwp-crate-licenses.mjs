// 옛 HWP 읽기에 쓰는 @rhwp/core(rhwp WASM)에 정적으로 묶인 Rust crate들의 라이선스 원문을 모아
// desktop/licenses/rhwp-crates.txt에 쓴다. scripts/third-party-notices.mjs가 이 파일을 THIRD-PARTY-NOTICES.txt에 붙인다.
//
// @rhwp/core를 올릴 때마다 한 번 돌린다 (cargo와 인터넷이 필요하다. npm run build는 이 파일만 읽어 오프라인으로 돈다).
//   git clone --depth 1 --branch v<@rhwp/core 버전> https://github.com/edwardkim/rhwp.git <폴더>
//   node scripts/rhwp-crate-licenses.mjs <폴더>
//
// 고르는 법: rhwp 저장소의 Cargo.lock 그대로(--locked) wasm32-unknown-unknown 대상, 일반 의존성만(개발·빌드 전용과
// 절차 매크로는 WASM에 들어가지 않으므로 뺀다) `cargo tree`로 모은다. rhwp 작업 공간의 crate(rhwp, rhwp-*)는 rhwp의 MIT로 덮인다.
// GPL·LGPL·AGPL·SSPL 같은 라이선스만 고를 수 있는 crate가 있으면 쓰지 않고 멈춘다.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const checkout = process.argv[2] && path.resolve(process.argv[2]);
if (!checkout || !fs.existsSync(path.join(checkout, "Cargo.lock"))) {
  console.error("사용법: node scripts/rhwp-crate-licenses.mjs <rhwp 저장소 폴더 (@rhwp/core 버전 태그)>");
  process.exit(2);
}
const corePackage = JSON.parse(fs.readFileSync(path.join(root, "node_modules/@rhwp/core/package.json"), "utf8"));
const coreVersion = corePackage.version;
const upstreamVersion = corePackage.wenote?.upstreamVersion || coreVersion;
const rhwpVersion = fs.readFileSync(path.join(checkout, "Cargo.toml"), "utf8").match(/^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m)?.[1];
if (rhwpVersion !== upstreamVersion) throw new Error(`rhwp 저장소는 ${rhwpVersion}, 코어의 원본판은 ${upstreamVersion}이에요. 고정한 source를 받아 주세요.`);
let commit = "";
try {
  commit = execFileSync("git", ["-C", checkout, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
} catch {
  // git 저장소가 아니면 커밋을 적지 않는다
}
if (corePackage.wenote) {
  const build = JSON.parse(fs.readFileSync(path.join(root, "node_modules/@rhwp/core/build.json"), "utf8"));
  const cargoLockHash = crypto.createHash("sha256").update(fs.readFileSync(path.join(checkout, "Cargo.lock"))).digest("hex");
  if (commit !== corePackage.wenote.upstreamCommit || build.cargoLockHash !== cargoLockHash) throw new Error("코어를 만든 source commit·Cargo.lock과 라이선스 source가 달라요.");
}

const cargo = (args) => execFileSync("cargo", args, { cwd: checkout, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
// 코어를 만들 때 켠 기능과 같은 것만 센다 (앱이 쓰지 않는 PDF 가져오기 등은 묶이지 않는다).
const { cargoFeatures } = JSON.parse(fs.readFileSync(path.join(root, "scripts/rhwp-core-version.json"), "utf8"));
const tree = cargo(["tree", "--locked", "-p", "rhwp", "--no-default-features", "--features", cargoFeatures.join(","), "--target", "wasm32-unknown-unknown", "-e", "normal,no-proc-macro", "--prefix", "none", "-f", "{p}"]);
const wanted = new Set(
  tree
    .split(/\r?\n/)
    .map((line) => line.trim().match(/^(\S+) v(\S+)/))
    .filter(Boolean)
    .map(([, name, version]) => `${name}@${version}`)
);
const metadata = JSON.parse(cargo(["metadata", "--locked", "--format-version", "1", "--filter-platform", "wasm32-unknown-unknown"]));
const workspace = new Set(metadata.workspace_members);
const crates = metadata.packages
  .filter((item) => wanted.has(`${item.name}@${item.version}`) && !workspace.has(item.id))
  .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version, undefined, { numeric: true }));

// 라이선스 식 하나라도 '고를 수 있는' 너그러운 라이선스가 있어야 한다 (A OR B면 하나만 괜찮아도 된다)
const COPYLEFT = /\b(A?GPL|LGPL|SSPL|CC-BY-NC|BUSL|EUPL|OSL|MPL)\b/i;
const usable = (expression) => {
  if (!expression) return false;
  // AND로 묶인 것은 모두, OR로 묶인 것은 하나만 괜찮으면 된다 (괄호는 한 단계까지)
  const groups = expression.replace(/\//g, " OR ").split(/\s+AND\s+/i);
  return groups.every((group) => group.replace(/[()]/g, "").split(/\s+OR\s+/i).some((item) => item.trim() && !COPYLEFT.test(item)));
};
const blocked = crates.filter((item) => !usable(item.license));
if (blocked.length) throw new Error(`쓸 수 없는(또는 적혀 있지 않은) 라이선스: ${blocked.map((item) => `${item.name} ${item.version} (${item.license || "없음"})`).join(", ")}`);

/** Apache License 2.0 원문이면 { body: 조항 끝까지, tail: 표본 문구가 아닌 저작권 부록 } */
const splitApache = (text) => {
  if (!/Apache License/.test(text) || !/Version 2\.0, January 2004/.test(text)) return null;
  const end = text.search(/END OF TERMS AND CONDITIONS/i);
  if (end < 0) return null;
  const cut = end + "END OF TERMS AND CONDITIONS".length;
  const appendix = text.slice(cut).trim();
  // 부록(적용 방법 안내)은 표본 문구다. 실제 저작권자를 적은 줄만 남긴다
  const owners = appendix.split("\n").filter((line) => /^\s*(copyright\b|\(c\)|©)/i.test(line) && !/\[yyyy\]|\[name of copyright owner\]|\{yyyy\}|\{name of copyright owner\}/i.test(line));
  return { body: text.slice(0, cut).trim(), tail: owners.map((line) => line.trim()).join("\n") };
};

const LICENSE_FILE = /^(licen[cs]e|copying|notice|copyright|unlicense|authors)([.\-_]|$)/i;
const texts = new Map(); // 정규화한 원문 해시 → { id, text }
const crateEntries = [];
const noFile = [];
for (const item of crates) {
  const dir = path.dirname(item.manifest_path);
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((name) => LICENSE_FILE.test(name) && fs.statSync(path.join(dir, name)).isFile());
  } catch {
    // 아래에서 알린다
  }
  if (item.license_file && !names.includes(path.basename(item.license_file))) names.push(path.relative(dir, path.resolve(dir, item.license_file)));
  const files = names.sort().map((name) => {
    let text = fs.readFileSync(path.join(dir, name), "utf8").replace(/\r\n/g, "\n").trim();
    // Apache-2.0 본문은 crate마다 같으니 한 번만 싣고, 뒤에 붙은 저작권 줄(부록)만 따로 남긴다
    const apache = splitApache(text);
    if (apache) {
      if (!texts.has("apache")) texts.set("apache", { id: "Apache-2.0", text: apache.body });
      if (!apache.tail) return `${name} → [Apache-2.0]`;
      text = apache.tail;
      name = `${name} → [Apache-2.0] +`;
    }
    const hash = crypto.createHash("sha1").update(text.replace(/\s+/g, " ")).digest("hex");
    if (!texts.has(hash)) texts.set(hash, { id: `T${texts.size + 1}`, text });
    return `${name} → [${texts.get(hash).id}]`;
  });
  if (!files.length) noFile.push(item.name);
  crateEntries.push(
    [
      `${item.name} ${item.version}`,
      `  License: ${item.license}`,
      `  Source: ${item.repository || `https://crates.io/crates/${item.name}`}`,
      ...(item.authors?.length ? [`  Authors: ${item.authors.join(", ")}`] : []),
      ...(files.length ? files.map((line) => `  ${line}`) : ["  (이 crate 묶음에는 라이선스 파일이 없어요. 위 License의 표준 원문을 따릅니다.)"]),
    ].join("\n")
  );
}

const out = [
  `rhwp ${coreVersion} (@rhwp/core WASM) — statically linked Rust crates`,
  "",
  "옛 HWP 읽기에 쓰는 @rhwp/core의 rhwp_bg.wasm에는 아래 Rust crate들이 함께 묶여 있습니다. 각 crate는 자기 라이선스를 따릅니다.",
  `Source: https://github.com/edwardkim/rhwp/tree/${commit || `v${upstreamVersion}`} (upstream ${upstreamVersion})`,
  ...(corePackage.wenote ? ["Local core patches and build fingerprints: desktop/rhwp-core/build.json (also included in @rhwp/core)."] : []),
  "Selection: Cargo.lock --locked, target wasm32-unknown-unknown, normal dependencies only (no dev/build/proc-macro).",
  `Features: --no-default-features --features ${cargoFeatures.join(",")}`,
  "rhwp workspace crates (rhwp, rhwp-contracts, rhwp-ooxml-chart, rhwp-password-crypto) are covered by the rhwp MIT license above.",
  "Where a crate offers a choice of licenses (A OR B), wedocs uses it under a permissive option (MIT, Apache-2.0, BSD, Zlib …).",
  "This section is generated by scripts/rhwp-crate-licenses.mjs.",
  "",
  `Crates: ${crates.length}`,
  "",
  crateEntries.join("\n\n"),
  "",
  "-".repeat(72),
  "License texts (shared texts are printed once and referenced as [T#] above)",
  ...[...texts.values()].map(({ id, text }) => `\n[${id}]\n${text}`),
  "",
].join("\n");

fs.writeFileSync(path.join(root, "desktop/licenses/rhwp-crates.txt"), out);
console.log(`rhwp ${coreVersion}: crate ${crates.length}개, 라이선스 원문 ${texts.size}가지${noFile.length ? `, 파일 없음 ${noFile.length}개 (${noFile.join(", ")})` : ""}.`);
