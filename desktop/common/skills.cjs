// 스킬: 문서 종류마다 쓰는 법을 적은 SKILL.md 폴더. Claude·Codex가 쓰는 스킬과 같은 꼴이다.
// 앱 안에는 AI가 없다. 연결된 AI 앱이 MCP의 use_skill 도구나 프롬프트(/ 또는 + 메뉴)로 읽어 간다.
// 기본 스킬은 앱에 들어 있고(desktop/skills), 내 스킬은 사용자 데이터 폴더의 skills에 둔다. 이름이 같으면 내 스킬이 이긴다.
// 켜고 끄기는 settings.json의 skills에 둔다. MCP 서버(다른 프로세스)가 부탁마다 다시 읽으므로 끄면 바로 듣는다.
const fs = require("node:fs");
const path = require("node:path");

/** auto: AI가 알맞을 때 스스로 쓴다 · manual: 사용자가 이름을 부를 때만 · off: 쓰지 않는다 */
const SKILL_STATES = ["auto", "manual", "off"];
const CHECK_STYLES = ["general", "official", "report"];
const SKILL_FILE = "SKILL.md";
const MAX_SKILL_BYTES = 512 * 1024;
const MAX_FILES = 200;
const MAX_TOTAL_BYTES = 30 * 1048576;
const PAGE_CHARS = 20000;
const TEXT_FILE = /\.(md|markdown|txt|csv|tsv|json|xml|html?|ya?ml)$/i;
const BUILTIN_DIR = path.resolve(__dirname, "../skills");

class SkillError extends Error {}

// ── SKILL.md 읽기 ─────────────────────────────────────────────────────

const unquote = (value) => {
  const text = value.trim();
  if (/^".*"$/s.test(text)) { try { return JSON.parse(text); } catch { return text.slice(1, -1); } }
  if (/^'.*'$/s.test(text)) return text.slice(1, -1).replace(/''/g, "'");
  return text.replace(/\s+#.*$/, "");
};

/** frontmatter에서 쓰는 만큼만 읽는다: 한 줄 값, 여러 줄 값(> · |, 들여 쓴 이어 쓰기), 한 단계 안쪽(metadata:) */
const parseFrontmatter = (source) => {
  const out = {};
  const lines = source.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(lines[index]);
    if (!match) continue;
    const inner = [];
    while (index + 1 < lines.length && (/^\s+\S/.test(lines[index + 1]) || !lines[index + 1].trim())) inner.push(lines[(index += 1)]);
    const value = match[2].trim(), text = inner.map((line) => line.trim());
    if (/^[>|][+-]?$/.test(value)) out[match[1]] = (value[0] === "|" ? text.join("\n") : text.join(" ")).trim();
    else if (value) out[match[1]] = unquote([value, ...text].filter(Boolean).join(" "));
    else out[match[1]] = Object.fromEntries(inner.map((line) => /^\s+([A-Za-z][\w-]*):\s*(.*)$/.exec(line)).filter(Boolean).map((item) => [item[1], unquote(item[2])]));
  }
  return out;
};

const oneLine = (value, limit) => {
  const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return text.length > limit ? `${Array.from(text).slice(0, limit - 1).join("")}…` : text;
};

/** SKILL.md 글 → { name, title, description, group, check, example, body } */
const parseSkill = (source) => {
  const text = String(source).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const match = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text);
  const head = match ? parseFrontmatter(match[1]) : {};
  const extra = head.metadata && typeof head.metadata === "object" ? head.metadata : {};
  const body = (match ? text.slice(match[0].length) : text).trim();
  if (!body) throw new SkillError("SKILL.md에 쓰는 법(본문)이 없어요.");
  const heading = /^#\s+(.+)$/m.exec(body)?.[1] || "";
  const name = oneLine(head.name, 80);
  const title = oneLine(extra.title || head.title, 60) || (/[가-힣]/.test(heading) ? oneLine(heading, 60) : "") || name || oneLine(heading, 60);
  if (!name && !title) throw new SkillError("SKILL.md에 이름(name)이나 제목(#)이 없어요.");
  const description = oneLine(head.description, 1024) || oneLine(body.split("\n").find((line) => line.trim() && !line.startsWith("#")), 200);
  return { name, title, description, group: oneLine(extra.group, 30), check: CHECK_STYLES.includes(extra.check) ? extra.check : "general", example: oneLine(extra.example, 300), body };
};

/** 폴더·명령 이름으로 쓸 id. 터미널 첫 부탁에도 들어가므로 글자·숫자·-_만 남긴다 */
const skillId = (name) => Array.from(String(name || "").normalize("NFC").trim().toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "")).slice(0, 60).join("").replace(/-+$/, "");

// ── 폴더에서 불러오기 ─────────────────────────────────────────────────

/** 스킬 폴더에 함께 든 파일 (SKILL.md 빼고, 상대 경로). 링크는 따라가지 않는다 */
const listFiles = (dir) => {
  const out = [];
  const visit = (folder, depth) => {
    let entries;
    try { entries = fs.readdirSync(folder, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (out.length >= MAX_FILES || entry.name.startsWith(".") || entry.name === "__MACOSX") continue;
      const full = path.join(folder, entry.name);
      if (entry.isDirectory() && depth < 4) visit(full, depth + 1);
      else if (entry.isFile()) {
        const relative = path.relative(dir, full).split(path.sep).join("/");
        if (relative !== SKILL_FILE) out.push(relative);
      }
    }
  };
  visit(dir, 0);
  return out.sort();
};

const readFolder = (dir, source) => {
  const file = path.join(dir, SKILL_FILE);
  // 링크는 따라가지 않는다 (폴더 밖 파일이 스킬 글로 들어오지 않게)
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return null;
  if (stat.size > MAX_SKILL_BYTES) throw new SkillError("SKILL.md가 너무 커요 (512KB까지).");
  const skill = parseSkill(fs.readFileSync(file, "utf8"));
  return { ...skill, id: skillId(path.basename(dir)), source, dir, files: source === "user" ? listFiles(dir) : [] };
};

const loadFrom = (root, source) => {
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const dir = path.join(root, entry.name);
    try {
      const skill = readFolder(dir, source);
      if (skill?.id) out.push(skill);
    } catch (error) {
      // 한 스킬이 깨졌다고 나머지까지 숨기지 않는다. 화면에는 까닭을 보인다
      out.push({ id: skillId(entry.name), title: entry.name, name: "", description: "", group: "", check: "general", example: "", body: "", source, dir, files: [], error: error.message });
    }
  }
  return out;
};

const GROUPS = ["공공 문서", "업무 문서", "문서 손질"];
const compact = (value) => String(value || "").normalize("NFC").replace(/[\s·・/_-]+/g, "").toLowerCase();

/**
 * @param {{ userDataDir: string, builtinDir?: string }} options
 */
const createSkills = ({ userDataDir, builtinDir = BUILTIN_DIR }) => {
  const userDir = path.join(userDataDir, "skills");
  let lastStates = null;
  /**
   * 켜고 끈 것. 설정 파일이 없으면(처음) 모두 켜진 것이고, 있는데 못 읽으면 바로 앞에 읽은 것을 쓴다.
   * 그것도 없으면 null: 사용자가 끈 스킬이 AI에게 열리지 않게 모두 끈 것으로 본다
   */
  const states = () => {
    const file = path.join(userDataDir, "settings.json");
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const value = JSON.parse(fs.readFileSync(file, "utf8")).skills;
        return (lastStates = value && typeof value === "object" && !Array.isArray(value) ? value : {});
      } catch (error) {
        if (error.code === "ENOENT" && attempt === 2) return lastStates ?? {};
        // 앱이 설정을 바꿔 넣는 짧은 사이일 수 있다
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
      }
    }
    return lastStates;
  };

  /** 모든 스킬 (꺼진 것·깨진 것도). 기본 스킬은 묶음 차례대로, 내 스킬은 맨 앞에 */
  const list = () => {
    const saved = states(), mine = loadFrom(userDir, "user"), builtin = loadFrom(builtinDir, "builtin");
    const own = new Set(mine.filter((skill) => !skill.error).map((skill) => skill.id)), shipped = new Set(builtin.map((skill) => skill.id));
    const order = (skill) => (skill.source === "user" ? -1 : (GROUPS.indexOf(skill.group) + GROUPS.length + 1) % (GROUPS.length + 1));
    return [...mine.map((skill) => ({ ...skill, group: "내 스킬", overrides: shipped.has(skill.id) })), ...builtin.filter((skill) => !own.has(skill.id))]
      .map((skill) => ({ ...skill, state: skill.error || !saved ? "off" : SKILL_STATES.includes(saved[skill.id]) && Object.hasOwn(saved, skill.id) ? saved[skill.id] : "auto" }))
      .sort((a, b) => order(a) - order(b) || a.title.localeCompare(b.title, "ko"));
  };
  const usable = () => list().filter((skill) => skill.state !== "off");

  /** 이름(id)이나 한글 제목으로 찾는다. 꺼 둔 스킬은 거절한다 */
  const find = (name) => {
    const all = list(), wanted = compact(name);
    // 고쳐 쓰던 사본이 깨졌으면 같은 이름의 기본 스킬을 쓴다
    const pick = (match) => all.find((item) => !item.error && match(item)) || all.find(match);
    const skill = pick((item) => item.id === String(name).normalize("NFC").trim()) || pick((item) => wanted && [item.id, item.title, item.name].some((value) => compact(value) === wanted));
    if (!skill || skill.error) throw new SkillError(`'${name}' 스킬이 없어요.${skill?.error ? ` (${skill.error})` : ""} use_skill을 이름 없이 부르면 쓸 수 있는 스킬을 보여 줘요.`);
    if (skill.state === "off") throw new SkillError(`'${skill.title}' 스킬은 사용자가 꺼 두었어요. 쓰려면 wedocs의 AI → 스킬…에서 켜 달라고 알려 주세요.`);
    return skill;
  };

  const pageOf = (text, page = 1) => {
    const total = Math.max(1, Math.ceil(text.length / PAGE_CHARS));
    if (page > total) throw new SkillError(`page는 1~${total}로 주세요.`);
    const part = text.slice((page - 1) * PAGE_CHARS, page * PAGE_CHARS);
    return total > 1 ? `${part}\n… ${page}/${total}쪽이에요.${page < total ? ` 이어 읽으려면 page: ${page + 1}을 주세요.` : ""}` : part;
  };

  /** AI에게 줄 스킬 글. 모든 스킬에 같은 마무리를 붙인다 */
  const textOf = (skill, page) => {
    const extra = [];
    if (skill.files.length) extra.push(`- 함께 든 파일: ${skill.files.slice(0, 40).join(", ")}${skill.files.length > 40 ? " …" : ""}. 글 파일은 use_skill에 name과 file을 주어 필요할 때만 읽는다.`);
    if (skill.files.some((file) => /\.(py|js|mjs|cjs|ts|sh|ps1|bat|cmd|exe)$/i.test(file))) extra.push("- 이 스킬에 든 프로그램은 실행하지 않는다. 같은 일을 wedocs 도구로 한다.");
    return pageOf(`${skill.body}\n\n## wedocs 공통\n${[
      "- 사용자가 준 내용과 문서에 있는 내용만 쓴다. 모르는 이름·숫자·날짜·법령은 지어내지 않고 ○○로 두었다가 마지막에 모아 알린다.",
      "- 열린 문서나 양식의 서식이 이 스킬보다 먼저다. 사용자가 따로 부탁한 것도 이 스킬보다 먼저다.",
      `- 다 쓴 뒤 check_document(style: "${skill.check}")로 점검한다. [틀림]은 앞뒤를 보고 고치고, 무엇이 맞는지 모르면 사용자에게 묻는다.`,
      "- 저장은 사용자가 부탁했을 때만 한다.",
      ...extra,
    ].join("\n")}`, page);
  };

  const readFile = (skill, file, page) => {
    const wanted = String(file).normalize("NFC").replace(/\\/g, "/").replace(/^\.\//, "");
    const found = skill.files.find((item) => item.normalize("NFC") === wanted);
    if (!found) throw new SkillError(`'${skill.title}' 스킬에 '${file}' 파일이 없어요.${skill.files.length ? ` 든 파일: ${skill.files.slice(0, 40).join(", ")}` : ""}`);
    const full = path.join(skill.dir, ...found.split("/"));
    if (!TEXT_FILE.test(found)) throw new SkillError(`'${found}'은(는) 글 파일이 아니라 읽을 수 없어요.`);
    if (fs.statSync(full).size > MAX_SKILL_BYTES) throw new SkillError(`'${found}'이(가) 너무 커요 (512KB까지).`);
    return pageOf(fs.readFileSync(full, "utf8").replace(/^\uFEFF/, ""), page);
  };

  /** use_skill 도구 */
  const use = ({ name, file, page } = {}) => {
    if (!name) {
      if (file) throw new SkillError("file은 name과 함께 주세요.");
      const items = usable();
      if (!items.length) return { text: "켜 둔 스킬이 없어요. wedocs의 AI → 스킬…에서 켤 수 있어요.", skill: null };
      return { text: ["쓸 수 있는 스킬. 알맞은 것이 있으면 use_skill에 name을 주어 쓰는 법을 읽고 시작한다.",
        ...items.map((skill) => `- ${skill.id} (${skill.title}${skill.state === "manual" ? ", 사용자가 이름을 부를 때만" : ""}): ${skill.description}`)].join("\n"), skill: null };
    }
    const skill = find(name);
    return { text: file ? readFile(skill, file, page) : textOf(skill, page), skill };
  };

  return {
    userDir, list, usable, find, use,
    /** 서버 안내(instructions)와 use_skill 설명에 넣을 한 줄 목록: AI가 스스로 써도 되는 것만 */
    summary: () => usable().filter((skill) => skill.state === "auto").map((skill) => `${skill.id}(${skill.title})`).join(", "),
    /** MCP 프롬프트: 사용자가 / 나 + 메뉴에서 고른다 */
    prompts: () => usable().map((skill) => ({
      name: skill.id, title: skill.title, description: skill.description,
      arguments: [{ name: "request", title: "부탁할 일", description: skill.example ? `예: ${skill.example}` : "무엇을 쓰거나 고칠지", required: false }],
    })),
    prompt: (name, request) => {
      const skill = find(name);
      const wish = typeof request === "string" ? request.trim() : "";
      return { description: skill.description, messages: [{ role: "user", content: { type: "text",
        text: `wedocs로 아래 '${skill.title}' 스킬에 따라 문서 일을 해 줘.\n\n${wish ? `부탁: ${wish}` : "먼저 get_open_documents로 지금 보는 문서를 확인하고, 무엇을 쓰거나 고칠지 짧게 물어봐 줘."}\n\n<skill name="${skill.id}">\n${textOf(skill)}\n</skill>` } }] };
    },
  };
};

// ── 가져오기 ──────────────────────────────────────────────────────────

const safeParts = (name) => {
  const parts = String(name).normalize("NFC").replace(/\\/g, "/").split("/").filter((part) => part && part !== ".");
  // 윈도우에서 다른 자리를 가리키는 이름(드라이브·장치·끝 점)과 상위 폴더를 막는다
  if (!parts.length || /^[A-Za-z]:/.test(name) || String(name).startsWith("/") || parts.some((part) => part === ".." || /[<>:"|?*\u0000-\u001f]/.test(part) || /[. ]$/.test(part) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part))) return null;
  return parts;
};

/** { 상대 경로: 바이트 } → 스킬 묶음들 [{ id, title, description, files: Map }]. SKILL.md가 든 폴더마다 하나 */
const collectSkills = (entries, fallbackName) => {
  const files = new Map();
  let total = 0;
  for (const [name, bytes] of entries) {
    if (/\/$/.test(name)) continue;
    const parts = safeParts(name);
    if (!parts) throw new SkillError(`안전하지 않은 파일 이름이 들어 있어 가져오지 않았어요: ${name}`);
    // Mac이 zip에 넣는 파일과 숨은 파일은 빼고 가져온다
    if (parts.some((part) => part === "__MACOSX" || part.startsWith("."))) continue;
    total += bytes.length;
    if (files.size >= MAX_FILES || total > MAX_TOTAL_BYTES) throw new SkillError("스킬에 든 파일이 너무 많거나 커요 (200개, 30MB까지).");
    files.set(parts.join("/"), bytes);
  }
  const roots = [...files.keys()].filter((name) => /(^|\/)SKILL\.md$/i.test(name)).map((name) => name.slice(0, -SKILL_FILE.length)).sort((a, b) => a.length - b.length);
  // 스킬 안 예시로 든 SKILL.md는 따로 가져오지 않는다
  const tops = roots.filter((root) => !roots.some((other) => other !== root && root.startsWith(other)));
  if (!tops.length) throw new SkillError("SKILL.md가 없어요. 스킬은 SKILL.md가 든 폴더나 .zip·.skill 파일이에요.");
  return tops.map((root) => {
    const own = new Map();
    for (const [name, bytes] of files) if (name.startsWith(root)) own.set(/^SKILL\.md$/i.test(name.slice(root.length)) ? SKILL_FILE : name.slice(root.length), bytes);
    const source = own.get(SKILL_FILE);
    if (source.length > MAX_SKILL_BYTES) throw new SkillError("SKILL.md가 너무 커요 (512KB까지).");
    const skill = parseSkill(Buffer.from(source).toString("utf8"));
    const id = skillId(skill.name) || skillId(root.split("/").filter(Boolean).at(-1)) || skillId(fallbackName) || skillId(skill.title);
    if (!id) throw new SkillError("스킬 이름을 정하지 못했어요. SKILL.md에 name을 적어 주세요.");
    return { id, title: skill.title, description: skill.description, files: own };
  });
};

/** 고른 파일(.md·.zip·.skill)이나 폴더를 읽는다. 아직 저장하지 않는다 */
const readSkillSource = (target) => {
  const stat = fs.statSync(target), base = path.basename(target).replace(/\.(md|markdown|zip|skill)$/i, "");
  if (stat.isDirectory()) {
    const names = fs.lstatSync(path.join(target, SKILL_FILE), { throwIfNoEntry: false })?.isFile() ? [SKILL_FILE, ...listFiles(target)] : listFiles(target);
    let total = 0;
    return collectSkills(names.map((name) => {
      const full = path.join(target, ...name.split("/"));
      if ((total += fs.statSync(full).size) > MAX_TOTAL_BYTES) throw new SkillError("스킬에 든 파일이 너무 커요 (30MB까지).");
      return [name, fs.readFileSync(full)];
    }), base);
  }
  if (stat.size > MAX_TOTAL_BYTES) throw new SkillError("파일이 너무 커요 (30MB까지).");
  const bytes = fs.readFileSync(target);
  if (/\.(md|markdown)$/i.test(target)) return collectSkills([[SKILL_FILE, bytes]], base);
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new SkillError("zip으로 열리지 않는 파일이에요. .md·.zip·.skill 파일이나 폴더를 골라 주세요.");
  let total = 0, count = 0;
  let files;
  try {
    files = require("fflate").unzipSync(new Uint8Array(bytes), { filter: (file) => {
      count += 1;
      total += file.originalSize;
      if (count > MAX_FILES * 2 || total > MAX_TOTAL_BYTES) throw new SkillError("스킬에 든 파일이 너무 많거나 커요 (200개, 30MB까지).");
      return true;
    } });
  } catch (error) {
    throw error instanceof SkillError ? error : new SkillError("압축을 풀지 못했어요. 파일이 깨졌는지 확인해 주세요.");
  }
  return collectSkills(Object.entries(files), base);
};

/** 스킬 하나를 내 스킬 폴더에 쓴다. 다 쓴 뒤 자리를 바꿔 넣어 반쯤 쓴 스킬이 남지 않게 한다. 있던 폴더는 부르는 쪽이 먼저 치운다 */
const writeSkill = (userDir, skill) => {
  const target = path.join(userDir, skill.id), temporary = path.join(userDir, `.${skill.id}.${process.pid}.tmp`);
  if (fs.existsSync(target)) throw new SkillError(`'${skill.title}' 스킬이 이미 있어요.`);
  fs.rmSync(temporary, { recursive: true, force: true });
  try {
    for (const [name, bytes] of skill.files) {
      const file = path.join(temporary, ...name.split("/"));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, bytes);
    }
    fs.renameSync(temporary, target);
  } catch (error) {
    fs.rmSync(temporary, { recursive: true, force: true });
    throw error;
  }
  return target;
};

module.exports = { SKILL_STATES, SkillError, parseSkill, skillId, createSkills, readSkillSource, writeSkill };
