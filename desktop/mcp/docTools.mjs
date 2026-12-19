// MCP 도구의 실제 일. server.cjs가 처음 도구를 부를 때 이 파일을 읽는다.
//
// 고치는 도구는 되도록 켜져 있는 wedocs 앱에서 실행한다: 문서를 탭으로 열고(꺼져 있으면 앱을 켠다), 앱 화면이
// 같은 명령(hwpx/commands.js 등, 형식마다)을 실행해 고친 곳을 바로 보여 준다. 사용자는 Ctrl+Z로 되돌리거나 그대로 저장할 수 있다.
// 앱을 켤 수 없을 때만 파일에 바로 실행하고, 원본 옆 '이름 (AI 수정).hwpx'(DOCX면 .docx)에 저장한다 (원본은 덮어쓰지 않는다).
// 옛 HWP(.hwp)는 읽기만 한다: HWPX로 바꿔(hwp/node.js) 읽고, 고친 것은 HWPX로 저장한다 (원본 .hwp는 그대로).
import fs from "node:fs";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { DEFAULT_FORMAT, DOC_EXTENSIONS, FORMATS, IMPORT_EXTENSIONS, OpError, formatOfName, importOfName, isFormatError } from "../formats.js";
import { hwpToHwpx } from "../hwp/node.js";
import { BridgeError, callApp, createBridge } from "./bridge.mjs";
import { canonicalPath, isAbsoluteFilePath, isInside, isInsideRealFolder } from "../common/pathAccess.cjs";
import { readFileWithRevision, writeFileSafely } from "../common/fileStorage.cjs";
import { imageInfo } from "../common/image.js";
import { normalizeChart } from "../common/chart.js";
import { assertXmlCommandInput, assertXmlMarkdownInput, assertXmlTextInput } from "../common/xmlText.js";
export { isFileStorageError } from "../common/fileStorage.cjs";

export class ToolError extends Error {}
// insert_image의 image_base64 상한: 디코드한 그림 10MB (base64 글은 그보다 1/3쯤 길다)
const MAX_IMAGE_BYTES = 10 * 1048576;
const MAX_IMAGE_BASE64 = Math.ceil(MAX_IMAGE_BYTES / 3) * 4;
export { OpError, BridgeError, isFormatError };

/** 읽을 수 있는 파일: HWPX·DOCX와 읽기만 하는 HWP */
const DOC_FILE = new RegExp(`\\.(${[...DOC_EXTENSIONS, ...IMPORT_EXTENSIONS].join("|")})$`, "i");
const DOC_LIST = [...DOC_EXTENSIONS, ...IMPORT_EXTENSIONS].map((ext) => `.${ext}`).join("·");
/** 열 수 없는 옛 형식 */
const OLD_FORMATS = [
  { test: /\.doc$/i, message: "옛 Word 파일(.doc)은 열 수 없어요. Word에서 '다른 이름으로 저장 → Word 문서(*.docx)'로 바꾼 파일을 주세요." },
];

const isMac = process.platform === "darwin";
const samePath = (a, b) => !!a && !!b && (isMac || process.platform === "linux" ? a === b : a.toLowerCase() === b.toLowerCase());

/** 폴더 밖이라 거절할 때: AI가 사용자에게 허락을 받는 길(request_folder_access)과 메뉴 자리를 함께 알린다 */
export const outsideMessage = (what, target) =>
  `${what}: ${target}\n` +
  "- request_folder_access 도구에 이 경로를 주면 사용자에게 허락을 물어요 (wedocs 창에 [허락]·[거절] 대화상자가 떠요). 허락하면 바로 다시 하면 돼요.\n" +
  "- 또는 사용자가 wedocs 메뉴 AI → 'AI가 볼 문서 폴더…'에서 폴더를 더하면 돼요.\n" +
  "- Claude·ChatGPT 앱에 연결한 폴더와 wedocs의 'AI가 볼 문서 폴더'는 따로예요. AI 앱이 이 파일을 볼 수 있어도 wedocs에서 허락받아야 다룰 수 있어요.";

const readSettings = (userDataDir) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(userDataDir, "settings.json"), "utf8"));
  } catch {
    return {};
  }
};

/** 원본 옆 작업 사본 이름. 이미 AI 사본이면 그 파일에 이어서 쓴다. HWP 원본의 사본은 HWPX다 */
export const workingCopyPath = (filePath) => {
  if (/ \(AI 수정(?: \d+)?\)\.[^.\\/]+$/i.test(filePath) && !importOfName(filePath)) return filePath;
  const { dir, name } = path.parse(filePath);
  const ext = `.${importOfName(filePath)?.to || path.extname(filePath).slice(1)}`;
  for (let n = 1; n < 1000; n += 1) {
    const suffix = ` (AI 수정${n > 1 ? ` ${n}` : ""})${ext}`;
    let basename = name + suffix;
    // NTFS의 UTF-16 길이와 Unix 파일 시스템의 UTF-8 byte 한도를 함께 지킨다.
    // 축약된 공통 접두사도 원본 이름의 hash로 구별하고, surrogate 쌍은 나누지 않는다.
    if (basename.length > 255 || Buffer.byteLength(basename, "utf8") > 255) {
      const tail = `~${createHash("sha256").update(path.basename(filePath)).digest("hex").slice(0, 10)}${suffix}`;
      let prefix = "", bytes = Buffer.byteLength(tail, "utf8");
      for (const character of name) {
        const size = Buffer.byteLength(character, "utf8");
        if (prefix.length + character.length + tail.length > 255 || bytes + size > 255) break;
        prefix += character; bytes += size;
      }
      basename = prefix + tail;
    }
    const candidate = path.join(dir, basename);
    if (!fs.existsSync(candidate)) return candidate;
  }
  throw new ToolError("저장할 새 파일 이름을 정하지 못했어요.");
};

/**
 * @param {{ userDataDir: string, launch?: () => void, live?: boolean }} options
 *   launch: 앱을 켜는 함수 (server.cjs). live=false면 앱을 쓰지 않는다 (시험용)
 */
export const createDocTools = ({ userDataDir, launch, live = true }) => {
  const context = new AsyncLocalStorage();
  const active = () => {
    if (context.getStore()?.signal?.aborted) throw new BridgeError("AI 부탁을 취소했어요.", "CANCELLED");
  };
  const report = (...args) => { if (!context.getStore()?.signal?.aborted) context.getStore()?.progress?.(...args); };
  const connection = createBridge({ userDataDir, launch });
  const listedSessions = new WeakMap();
  const targetSession = Symbol("document session");
  const explicitTab = Symbol("explicit document tab");
  const optionsFor = (options = {}) => ({ ...options, signal: Object.hasOwn(options, "signal") ? options.signal : context.getStore()?.signal });
  const bridge = {
    current: (options) => connection.current(optionsFor(options)),
    ensure: (options) => connection.ensure(optionsFor(options)),
    call: (method, params, options) => connection.call(method, params, optionsFor(options)),
  };
  const folders = () => {
    const value = readSettings(userDataDir).aiFolders;
    return Array.isArray(value) ? value.filter(isAbsoluteFilePath) : [];
  };
  const allowedDiskTarget = (filePath, message = "AI가 볼 수 있는 폴더 밖의 파일이에요") => {
    const roots = folders().map(canonicalPath).filter(Boolean);
    const target = canonicalPath(filePath);
    if (!target || !roots.some((root) => isInside(root, target))) throw new ToolError(outsideMessage(message, filePath));
    return target;
  };

  /** 앱이 켜져 있으면 열린 문서 목록 (꺼져 있으면 null) */
  const openDocuments = async () => {
    if (!live) return null;
    const session = await bridge.current();
    if (!session) return null;
    try {
      const documents = await callApp(session, "list", {}, optionsFor());
      if (!Array.isArray(documents)) return null;
      listedSessions.set(documents, session.token);
      return documents;
    } catch (error) {
      if (error.code === "CANCELLED") throw error;
      return null;
    }
  };

  /** 앱 탭이 그 파일을 열었나 (HWP를 바꿔 연 탭은 원본 .hwp 경로로도) */
  const holds = (doc, filePath) => samePath(doc.path, filePath) || samePath(doc.source, filePath);
  const allowed = (filePath, open) => folders().some((folder) => isInsideRealFolder(folder, filePath)) || (open || []).some((doc) => holds(doc, filePath));

  /** 경로 풀기: 절대 경로 또는 첫 폴더 기준 상대 경로. "tab:번호"는 앱의 저장하지 않은 탭 */
  const resolveInput = async (input, { mustExist = true } = {}) => {
    if (typeof input !== "string" || !input.trim()) throw new ToolError(`path에 문서(${DOC_LIST}) 파일 경로를 주세요.`);
    const raw = input.trim().replace(/^["']|["']$/g, "");
    const open = await openDocuments();
    active();
    if (/^tab:\d+$/i.test(raw)) {
      const tab = Number(raw.slice(4));
      const doc = (open || []).find((item) => item.tab === tab);
      if (!doc) {
        // 탭 번호는 1부터 세는 자리가 아니라 앱이 탭마다 붙인 번호다. 열린 탭 번호를 함께 알려 다시 묻지 않게 한다
        const tabs = (open || []).map((item) => `tab:${item.tab} ${item.title}${item.active ? " (지금 보는 탭)" : ""}`);
        throw new ToolError(`wedocs에 ${raw} 탭이 없어요. 탭 번호는 탭 차례가 아니라 앱이 붙인 번호예요.${tabs.length ? `\n열린 탭: ${tabs.join(", ")}` : open === null ? " wedocs가 꺼져 있어요." : " 열린 문서가 없어요."}`);
      }
      return { tab, loadId: doc.loadId, [targetSession]: listedSessions.get(open), [explicitTab]: true, path: doc.path || null, source: doc.source || null, title: doc.title, format: doc.format || null };
    }
    const base = folders()[0];
    const filePath = path.isAbsolute(raw) ? path.normalize(raw) : base ? path.resolve(base, raw) : null;
    if (!filePath) throw new ToolError("상대 경로를 쓰려면 AI가 볼 문서 폴더가 있어야 해요. 절대 경로를 주세요.");
    const old = OLD_FORMATS.find((item) => item.test.test(filePath));
    if (old) throw new ToolError(old.message);
    if (!DOC_FILE.test(filePath)) throw new ToolError(`문서 파일(${DOC_LIST})만 다룰 수 있어요.`);
    if (!allowed(filePath, open)) {
      throw new ToolError(`${outsideMessage("AI가 볼 수 있는 폴더 밖의 파일이에요", filePath)}\n- 사용자가 앱에서 이 파일을 열어도 다룰 수 있어요.`);
    }
    const tabDoc = (open || []).find((doc) => holds(doc, filePath));
    if (mustExist && !tabDoc && !fs.existsSync(filePath)) throw new ToolError(`파일이 없어요: ${filePath}`);
    return { tab: tabDoc?.tab ?? null, loadId: tabDoc?.loadId, [targetSession]: open ? listedSessions.get(open) : undefined, path: filePath, title: path.basename(filePath), expectedCanonicalPath: tabDoc ? undefined : allowedDiskTarget(filePath) };
  };

  /** 파일을 읽어 { format, doc }. HWP는 HWPX로 바꿔 읽는다 */
  const loadFile = async (filePath) => {
    const imported = importOfName(filePath);
    const format = imported ? FORMATS[imported.to] : formatOfName(filePath);
    if (!format) throw new ToolError(`문서 파일(${DOC_LIST})만 다룰 수 있어요: ${filePath}`);
    try {
      const expectedCanonicalPath = allowedDiskTarget(filePath);
      const snapshot = await readFileWithRevision(filePath, { expectedCanonicalPath });
      let bytes = snapshot.bytes;
      // 이름은 .hwp인데 속이 HWPX(zip)면 그대로 읽는다
      if (imported && !(bytes[0] === 0x50 && bytes[1] === 0x4b)) {
        report(`옛 HWP를 HWPX로 바꾸는 중: ${path.basename(filePath)}`);
        bytes = (await hwpToHwpx(bytes)).bytes;
      }
      return { format, doc: format.load(bytes), revision: snapshot.revision, resolvedPath: expectedCanonicalPath };
    } catch (error) {
      if (isFormatError(error)) throw new ToolError(`${path.basename(filePath)}: ${error.message}`);
      throw error;
    }
  };

  /** 파일에 바로 명령 실행 (앱을 쓰지 않을 때) */
  const runOnFile = async (filePath, name, args) => {
    const { format, doc, revision, resolvedPath } = await loadFile(filePath);
    active();
    return { doc, revision, resolvedPath, result: format.runCommand(doc, name, args) };
  };

  /** 폴더 안 문서 파일 (깊이 4, 500개까지) */
  const scan = (folder) => {
    const found = [];
    const visit = (dir, depth) => {
      if (depth > 4 || found.length >= 500) return;
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) visit(full, depth + 1);
        else if (DOC_FILE.test(entry.name) && !entry.name.startsWith("~") && isInsideRealFolder(folder, full)) found.push(full);
      }
    };
    visit(folder, 0);
    return found;
  };

  const describeOpen = (docs) =>
    docs.length
      // 저장된 문서에도 tab:번호를 보인다. 번호는 탭 차례가 아니라 앱이 붙인 번호라 AI가 짐작할 수 없다 (안내 탭 등이 번호를 먼저 쓴다)
      ? `${docs.map((doc) => `- ${doc.active ? "[지금 보는 탭] " : ""}${describeDoc(doc)}${doc.path ? ` (tab:${doc.tab})` : ""}${doc.dirty ? " (저장하지 않은 고친 내용 있음)" : ""}`).join("\n")}\n(path에는 파일 경로나 괄호 안의 "tab:번호"를 그대로 주세요. 번호는 탭 차례가 아니라 앱이 붙인 번호예요.)`
      : "(열린 문서 없음)";
  /** 옛 HWP를 바꿔 연(아직 HWPX로 저장 안 한) 문서면 원본 .hwp 경로 */
  const hwpSourceOf = (target) => (importOfName(target.path) ? target.path : !target.path && target.source ? target.source : null);
  const describeDoc = (doc) =>
    doc.path || (doc.source ? `${doc.source} (옛 HWP를 HWPX로 바꿔 연 탭 tab:${doc.tab}. 저장하면 새 HWPX 파일이 돼요)` : `tab:${doc.tab} (저장 안 한 새 문서 '${doc.title}')`);

  // 앱이 나중에 켜져도 이 연결에서 만든 작업 사본의 앞 수정을 이어 간다.
  const copies = new Map();
  const copyBindings = new Map();
  // 사본을 만들 때 원본의 크기·수정 시각. 원본이 그 뒤 바뀌면 옛 사본에 이어 쓰지 않는다.
  const copyOrigins = new Map();
  const originStamp = (filePath) => { try { const st = fs.statSync(filePath); return `${st.size}:${Math.round(st.mtimeMs)}`; } catch { return null; } };
  const copyKey = (filePath) => {
    const resolved = path.resolve(filePath);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  // tab:ID names the exact live document, including a saved original or a copy
  // reopened after Save As. Legacy path aliases must not redirect that choice.
  const previousCopy = (target) => target.path && !target[explicitTab] ? copies.get(copyKey(target.path)) : null;
  const followCopyPath = (previous, next) => {
    if (samePath(previous, next)) return;
    let followed = false;
    for (const [key, copy] of copies) {
      if (samePath(copy, previous)) { copies.set(key, next); followed = true; }
    }
    if (followed) copies.set(copyKey(previous), next);
    const binding = copyBindings.get(copyKey(previous));
    if (binding) copyBindings.set(copyKey(next), binding);
  };
  const workingTarget = async (target) => {
    let copy = previousCopy(target);
    if (!copy) return target;
    const binding = copyBindings.get(copyKey(copy));
    if (binding && live) {
      const open = await openDocuments();
      const sameSession = open && listedSessions.get(open) === binding.session;
      const document = sameSession ? open.find((item) => item.tab === binding.tab && item.loadId === binding.loadId) : null;
      if (!document?.path) {
        throw new ToolError("앞서 수정한 사본을 열었던 앱 연결이나 문서가 바뀌었어요. 예전 사본을 자동으로 다시 열지 않았어요. get_open_documents로 지금 작업할 문서의 경로를 확인해 주세요.");
      }
      followCopyPath(copy, document.path);
      copy = document.path;
    }
    try {
      // 현재 폴더 권한과 열린 탭도 다시 확인한다. 사본이 없어졌으면 원본에서 다시 시작하지 않는다.
      return await resolveInput(copy);
    } catch (error) {
      if (error instanceof ToolError && !fs.existsSync(copy)) {
        throw new ToolError(`앞서 수정한 사본 파일이 없어요: ${copy}\n원본에서 조용히 다시 시작하지 않았어요. list_documents로 사본을 확인해 주세요.`);
      }
      throw error;
    }
  };
  const resolveWorkingInput = async (input) => workingTarget(await resolveInput(input));
  const callTarget = async (target, method, params) => {
    const session = await bridge.current();
    if (!session || target[targetSession] !== session.token) throw new BridgeError("앱 연결이 바뀌었어요. get_open_documents로 문서를 다시 확인해 주세요.", "STALE_DOCUMENT");
    return callApp(session, method, { ...params, expectedLoadId: target.loadId }, optionsFor());
  };

  // ── 읽기 ──

  const readCommand = async (name, args) => {
    const target = await resolveInput(args.path);
    let copy = previousCopy(target), copyNotice = "";
    if (copy) {
      try {
        copy = (await workingTarget(target)).path;
        copyNotice = `\n※ 위 내용은 원본이에요. 이 연결에서 고친 내용은 사본에 있어요: ${copy}\n이어서 읽거나 고칠 때는 이 사본 경로를 path로 주세요.`;
      } catch (error) {
        if (!(error instanceof ToolError)) throw error;
        copyNotice = "\n※ 위 내용은 원본이에요. 앞서 수정한 사본의 현재 위치를 확인하지 못했어요. get_open_documents와 list_documents로 작업 문서를 확인해 주세요.";
      }
    }
    if (target.tab !== null && live) {
      const result = await callTarget(target, "read", { tab: target.tab, command: name, args });
      return `${result.text}${copyNotice}`;
    }
    const result = (await runOnFile(target.path, name, args)).result.text;
    return (name === "document_info" ? `${result}\n화면 배치는 open_document로 앱에 연 뒤 document_info로 확인해 주세요.` : result) + copyNotice;
  };

  // ── 고치기 ──

  /** 앱에서 고친다. 앱을 켤 수 없으면 null */
  const editLive = async (target, name, args) => {
    if (!live) return null;
    let tab = target.tab;
    if (!(await bridge.current())) report("wedocs를 켜는 중…");
    const session = await bridge.ensure({ start: true });
    if (!session) return null;
    if (tab !== null && target[targetSession] !== session.token) throw new BridgeError("앱 연결이 바뀌었어요. get_open_documents로 문서를 다시 확인해 주세요.", "STALE_DOCUMENT");
    let expectedLoadId = target.loadId;
    if (tab === null) {
      report(`앱에서 여는 중: ${path.basename(target.path)}`);
      const opened = await callApp(session, "open", { path: target.path, expectedCanonicalPath: target.expectedCanonicalPath }, optionsFor());
      tab = opened.tab;
      expectedLoadId = opened.loadId;
    }
    const result = await callApp(session, "apply", { tab, expectedLoadId, command: name, args }, optionsFor());
    const appliedLoadId = result.loadId ?? expectedLoadId;
    if (target.path && appliedLoadId !== undefined) copyBindings.set(copyKey(target.path), { tab, loadId: appliedLoadId, session: session.token });
    const hwp = hwpSourceOf(target) ? " 옛 HWP를 HWPX로 바꿔 연 탭이라, 저장하면 원본은 그대로 두고 새 HWPX 파일로 저장돼요." : "";
    return `${result.text}\n→ wedocs의 '${result.title}' 탭에서 바로 고쳤어요 (아직 저장 안 함). 사용자가 화면에서 확인하고 Ctrl+Z로 되돌리거나 저장할 수 있어요.${hwp}`;
  };

  const editFile = async (target, name, args) => {
    const key = copyKey(target.path);
    const known = copies.get(key);
    let continuing = !!known && fs.existsSync(known);
    let originChanged = false;
    const nowStamp = continuing && copyOrigins.has(key) ? originStamp(target.path) : null;
    // 원본이 지워졌거나 옮겨졌으면(null) 비교하지 않고 사본에 이어 간다
    if (nowStamp !== null && copyOrigins.get(key) !== nowStamp) { continuing = false; originChanged = true; }
    // 기준 시각은 원본을 읽기 전에 잰다 (읽는 사이 원본이 바뀌어도 옛 사본이 새 기준으로 굳지 않게)
    const stampBefore = continuing ? null : originStamp(target.path);
    const { doc, result, revision, resolvedPath } = await runOnFile(continuing ? known : target.path, name, args);
    active();
    // 읽은 실제 파일 옆에 저장한다. 대기 중 원래 junction이 바뀌어도 다른 곳에 쓰지 않는다.
    let output = continuing ? resolvedPath : workingCopyPath(resolvedPath);
    const hwp = importOfName(target.path) ? " (옛 HWP라 HWPX로)" : "";
    const bytes = doc.toBytes();
    for (;;) {
      try {
        await writeFileSafely(output, bytes, {
          ...(continuing || output === resolvedPath ? { expectedRevision: revision } : { exclusive: true }),
          signal: context.getStore()?.signal,
        });
        break;
      } catch (error) {
        if (error.code !== "EEXIST" || continuing || output === resolvedPath) throw error;
        output = workingCopyPath(resolvedPath);
      }
    }
    if (output !== target.path) { copies.set(key, output); if (!continuing) copyOrigins.set(key, stampBefore); }
    const changedNote = originChanged ? "\n※ 앞서 만든 사본을 만든 뒤 원본이 바뀌어서, 옛 사본에 잇지 않고 지금 원본에서 새 사본을 만들었어요." : "";
    return `${result.text}\n→ wedocs를 켤 수 없어 파일에 바로 고쳤어요. 원본은 그대로 두고 ${continuing ? "앞서 만든 사본에 이어서" : `새 파일에${hwp}`} 저장했어요: ${output}${changedNote}\n(이어서 고칠 때는 이 파일을 path로 주세요.)`;
  };

  const editCommand = async (name, args) => {
    assertXmlCommandInput(name, args, OpError);
    let target;
    try { target = await resolveInput(args.path); } catch (error) {
      // 원본이 지워지거나 옮겨졌어도 앞서 만든 사본이 있으면 거기에 이어 간다
      const loose = error instanceof ToolError && /^파일이 없어요/.test(error.message) ? await resolveInput(args.path, { mustExist: false }) : null;
      const copy = loose?.path ? copies.get(copyKey(loose.path)) : null;
      if (!copy || !fs.existsSync(copy)) throw error;
      target = loose;
    }
    const current = await workingTarget(target);
    const knownLiveDocument = current.path && copyBindings.has(copyKey(current.path));
    try {
      const done = await editLive(current, name, args);
      if (done !== null) return done;
      if (knownLiveDocument) throw new ToolError("앞서 편집한 앱 문서에 닿지 못했어요. 오래된 파일 사본에 다시 실행하지 않았어요. get_open_documents로 작업 문서를 확인해 주세요.");
    } catch (error) {
      // 앱이 명령을 거절한 것(블록 번호 틀림 등)은 그대로 알린다
      // 이미 보낸 편집의 결과가 불확실하면 디스크의 오래된 내용으로 재실행하지 않는다.
      if (!(error instanceof BridgeError) || !["UNREACHABLE", "CLOSED"].includes(error.code) || error.requestSent || knownLiveDocument) throw error;
    }
    if (target[explicitTab]) throw new ToolError("지정한 탭에 닿지 못해 편집하지 않았어요. get_open_documents로 문서를 다시 확인해 주세요.");
    if (target.tab !== null && !target.path) throw new ToolError("저장하지 않은 새 문서는 앱이 켜져 있어야 고칠 수 있어요.");
    return editFile(target, name, args);
  };

  const tools = {
    list_documents: async ({ folder } = {}) => {
      const roots = folders();
      const open = (await openDocuments()) || [];
      if (folder) {
        const resolved = path.resolve(folder);
        if (!roots.some((root) => isInsideRealFolder(root, resolved))) throw new ToolError(outsideMessage("AI가 볼 수 있는 폴더 밖이에요", resolved));
        roots.splice(0, roots.length, resolved);
      }
      // 열린 문서를 먼저 적는다 (파일이 많아 결과가 길면 뒤쪽 목록부터 잘린다: server.cjs capOutput)
      const lines = ["wedocs에 열린 문서:", open.length ? describeOpen(open) : "(앱이 꺼져 있거나 열린 문서 없음)", ""];
      if (!roots.length) lines.push("AI가 볼 문서 폴더가 아직 없어요. request_folder_access로 사용자에게 허락을 묻거나, 사용자가 wedocs 메뉴 AI → 'AI가 볼 문서 폴더…'에서 고를 수 있어요.");
      for (const root of roots) {
        const files = scan(root);
        lines.push(`폴더 ${root} (${files.length}개${files.length >= 500 ? ", 500개까지만 봤어요. folder로 좁혀 주세요" : ""})`);
        for (const file of files) lines.push(`- ${path.relative(root, file)}`);
      }
      return lines.join("\n");
    },

    get_open_documents: async () => {
      const open = await openDocuments();
      if (open === null) return "wedocs가 꺼져 있어요. open_document로 문서를 열면 앱이 켜져요.";
      return describeOpen(open);
    },

    open_document: async ({ path: input } = {}) => {
      const target = await resolveInput(input);
      if (!live) throw new ToolError("앱을 쓸 수 없어요.");
      if (target.tab !== null) {
        await callTarget(target, "focus", { tab: target.tab });
        return `이미 열려 있는 '${target.title}' 탭을 앞으로 가져왔어요.`;
      }
      report(`앱에서 여는 중: ${path.basename(target.path)}`);
      const opened = await bridge.call("open", { path: target.path, expectedCanonicalPath: target.expectedCanonicalPath });
      const hwp = opened.importedFrom ? " 옛 HWP 문서라 HWPX로 바꿔 열었어요. 저장하면 새 HWPX 파일이 돼요 (원본 .hwp는 그대로)." : "";
      return `wedocs에서 '${opened.title}'을(를) 열었어요 (tab:${opened.tab}).${hwp}`;
    },

    create_document: async ({ markdown = "", title = "", path: output, folder, format: requested, plain = false } = {}) => {
      assertXmlTextInput({ markdown, title }, OpError);
      assertXmlMarkdownInput(markdown, OpError, { plain });
      const name = String(title || "새 문서").replace(/[\\/:*?"<>|]/g, " ").trim()
        .slice(0, 80).replace(/[\uD800-\uDBFF]$/u, "") || "새 문서";
      // 형식: path 확장자 → format 인자 → 기본(HWPX)
      const format = formatOfName(output) || FORMATS[String(requested || "").toLowerCase()] || FORMATS[DEFAULT_FORMAT];
      let filePath;
      if (output) {
        filePath = path.isAbsolute(output) ? path.normalize(output) : folders()[0] ? path.resolve(folders()[0], output) : null;
        if (!filePath) throw new ToolError("저장할 경로(path)를 절대 경로로 주세요.");
        if (formatOfName(filePath) !== format) filePath += `.${format.ext}`;
      } else {
        const base = folder ? path.resolve(folder) : folders()[0];
        if (!base) throw new ToolError("새 문서를 저장할 폴더가 없어요. path를 주거나, 사용자가 메뉴 AI → 'AI가 볼 문서 폴더…'를 골라야 해요.");
        filePath = path.join(base, `${name}.${format.ext}`);
      }
      if (!folders().some((root) => isInsideRealFolder(root, filePath))) throw new ToolError(outsideMessage("AI가 볼 수 있는 폴더 안에만 새 문서를 만들 수 있어요. 여기는 밖이에요", path.dirname(filePath)));
      // 비동기 쓰기는 허락 검사 때의 실제 폴더를 사용한다. 나중의 junction 변경을 따라가지 않는다.
      filePath = allowedDiskTarget(filePath);
      if (output && fs.existsSync(filePath)) throw new ToolError(`이미 있는 파일이에요 (덮어쓰지 않아요): ${filePath}`);
      const doc = format.createBlank({ title: title || name });
      if (markdown.trim()) format.fillBlank(doc, markdown, { plain });
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const bytes = doc.toBytes();
      const basePath = filePath;
      for (let n = 2; ; n += 1) {
        active();
        try {
          await writeFileSafely(filePath, bytes, { exclusive: true, signal: context.getStore()?.signal });
          break;
        } catch (error) {
          if (error.code !== "EEXIST") throw error;
          if (output) throw new ToolError(`이미 있는 파일이에요 (덮어쓰지 않아요): ${filePath}`);
          filePath = path.join(path.dirname(basePath), `${path.parse(basePath).name} (${n}).${format.ext}`);
        }
      }
      let shown = "";
      if (live) {
        try {
          const opened = await bridge.call("open", { path: filePath, reveal: true });
          shown = `\nwedocs에서 열었어요 (tab:${opened.tab}).`;
        } catch {
          shown = "";
        }
      }
      return `새 문서를 만들었어요: ${filePath}${shown}`;
    },

    save_document: async ({ path: input, save_as: saveAs } = {}) => {
      const target = await resolveWorkingInput(input);
      if (target.tab === null) return "앱에 열려 있지 않은 문서예요. 고친 내용은 이미 파일에 있어요.";
      let as = null;
      // 옛 HWP를 바꿔 연 탭(아직 HWPX로 저장 안 함): 원본 .hwp에는 쓰지 않고, save_as가 없으면 원본 옆 '같은 이름.hwpx'에 저장한다
      const hwpSource = hwpSourceOf(target);
      const fromHwp = !!hwpSource;
      const saveTo = saveAs || (fromHwp ? path.join(path.dirname(hwpSource), `${path.parse(hwpSource).name}.${importOfName(hwpSource).to}`) : null);
      if (saveTo) {
        // 문서 형식 그대로 저장한다 (저장 안 한 새 탭은 앱이 알려 준 형식, HWP를 바꿔 연 탭은 HWPX)
        const format = (fromHwp && FORMATS[importOfName(hwpSource).to]) || formatOfName(target.path) || FORMATS[target.format] || FORMATS[DEFAULT_FORMAT];
        as = path.isAbsolute(saveTo) ? path.normalize(saveTo) : path.resolve(path.dirname(target.path || hwpSource || folders()[0] || "."), saveTo);
        if (formatOfName(as) !== format) as += `.${format.ext}`;
        if (!folders().some((root) => isInsideRealFolder(root, as)) && !samePath(as, target.path)) throw new ToolError(outsideMessage("AI가 볼 수 있는 폴더 안에만 저장할 수 있어요. 여기는 밖이에요", path.dirname(as)));
        if (fs.existsSync(as) && !samePath(as, target.path)) {
          throw new ToolError(`이미 있는 파일이에요 (덮어쓰지 않아요): ${as}${fromHwp && !saveAs ? "\nsave_as에 다른 .hwpx 이름을 주세요." : ""}`);
        }
        const actual = canonicalPath(as);
        if (!actual) throw new ToolError(`저장할 실제 폴더를 확인하지 못했어요: ${as}`);
        as = actual;
      } else if (!target.path) throw new ToolError("저장한 적 없는 새 문서예요. save_as에 경로를 주세요.");
      const result = await callTarget(target, "save", { tab: target.tab, path: as });
      if (target.path && typeof result.path === "string") followCopyPath(target.path, result.path);
      return `저장했어요: ${result.path}`;
    },

    undo_last_edit: async ({ path: input, steps = 1 } = {}) => {
      if (!Number.isInteger(steps) || steps < 1 || steps > 50) throw new ToolError("steps는 1~50 사이의 정수로 주세요.");
      const target = await resolveWorkingInput(input);
      if (target.tab === null) throw new ToolError("앱에 열린 문서만 되돌릴 수 있어요.");
      const result = await callTarget(target, "undo", { tab: target.tab, steps });
      return `${result.count}번 되돌렸어요.`;
    },

    insert_image: async ({ image_path: imagePath, image_base64: imageBase64, ...args } = {}) => {
      // 그림 파일 없이 바이트를 바로 줄 수도 있다 (AI가 만든 그림). 폴더 허락이 필요 없는 대신 크기·형식을 검사한다
      if (imageBase64 !== undefined) {
        if (typeof imagePath === "string" && imagePath.trim()) throw new ToolError("image_path와 image_base64 가운데 하나만 주세요.");
        if (typeof imageBase64 !== "string" || !imageBase64.trim()) throw new ToolError("image_base64에 그림 바이트를 base64 글로 주세요.");
        const text = imageBase64.replace(/^data:image\/[a-z+]+;base64,/i, "").replace(/\s+/g, "");
        if (text.length > MAX_IMAGE_BASE64) throw new ToolError(`그림이 너무 커요. ${Math.floor(MAX_IMAGE_BYTES / 1048576)}MB 이하로 줄여 주세요.`);
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 === 1) throw new ToolError("image_base64가 올바른 base64 글이 아니에요.");
        const bytes = Buffer.from(text, "base64");
        const info = imageInfo(bytes);
        if (!info || !info.width || !info.height) throw new ToolError("PNG·JPEG·GIF·BMP 그림만 넣을 수 있어요.");
        active();
        return editCommand("insert_image", { ...args, data: bytes.toString("base64") });
      }
      if (typeof imagePath !== "string" || !imagePath.trim()) throw new ToolError("image_path에 그림 파일 경로를, 또는 image_base64에 그림 바이트를 주세요.");
      const base = folders()[0];
      const file = path.isAbsolute(imagePath) ? path.normalize(imagePath) : base ? path.resolve(base, imagePath) : null;
      if (!file) throw new ToolError("상대 경로를 쓰려면 AI가 볼 문서 폴더가 있어야 해요. image_path에 절대 경로를 주세요.");
      // 문서는 앱에 열려 있으면 폴더 밖이어도 다루지만, 그림 파일은 폴더 허락이 있어야 읽는다 (열린 문서 옆 파일이라도 AI가 마음대로 읽지 않게)
      const expectedCanonicalPath = allowedDiskTarget(file, "그림은 AI가 볼 수 있는 문서 폴더 안에 있어야 해요 (문서가 앱에 열려 있어도 그림 파일은 따로 허락이 필요해요). 이 그림은 밖이에요");
      if (!/\.(png|jpe?g|gif|bmp)$/i.test(file)) throw new ToolError("PNG·JPEG·GIF·BMP 그림만 넣을 수 있어요.");
      if (!fs.existsSync(file)) throw new ToolError(`그림 파일이 없어요: ${file}`);
      const data = Buffer.from((await readFileWithRevision(file, { expectedCanonicalPath })).bytes).toString("base64");
      active();
      return editCommand("insert_image", { ...args, data });
    },

    // 차트: 앱 화면이 SVG를 캔버스에서 PNG로 그려 insert_image와 같은 길로 넣는다 (Node에는 캔버스가 없다).
    // 그래서 앱이 켜져 있어야 한다 (꺼져 있으면 켠다). 앱을 못 켜면 까닭을 알린다
    insert_chart: async ({ type, title, labels, series, ...place } = {}) => {
      let chart;
      try { chart = normalizeChart({ type, title, labels, series }); } catch (error) { throw new ToolError(error.message); }
      active();
      try {
        return await editCommand("insert_chart", { ...place, ...chart, width: undefined, height: undefined });
      } catch (error) {
        if (error instanceof OpError && /알 수 없는 명령: insert_chart/.test(error.message)) throw new ToolError("그래프는 wedocs 앱 화면에서 그려서 넣어요. wedocs를 켜고 다시 시도해 주세요.");
        throw error;
      }
    },

    // 다른 도구와 함께(차례 밖에서) 돌 수 있어 진행 알림·취소를 ctx로 받는다 (server.cjs)
    request_folder_access: async ({ path: input, reason } = {}, { progress = () => {}, signal = null } = {}) => {
      if (typeof input !== "string" || !input.trim()) throw new ToolError("path에 AI가 볼 폴더(또는 그 안의 파일) 경로를 주세요.");
      const raw = input.trim().replace(/^["']|["']$/g, "");
      if (!path.isAbsolute(raw)) throw new ToolError(`path는 절대 경로로 주세요: ${raw}`);
      // 파일 경로를 주면 그 파일이 든 폴더
      let folder = path.normalize(raw);
      const info = (() => {
        try {
          return fs.statSync(folder);
        } catch {
          return null;
        }
      })();
      // 문서 파일 경로면 그 파일이 든 폴더 (아직 없는 문서여도). 점이 든 폴더 이름(2026.10)은 파일로 보지 않는다
      if (info?.isFile() || (!info && DOC_FILE.test(folder))) folder = path.dirname(folder);
      if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) throw new ToolError(`폴더가 없어요: ${folder}`);
      const already = folders().find((root) => isInsideRealFolder(root, folder));
      if (already) return `이미 볼 수 있어요: ${folder} (AI가 볼 문서 폴더 ${path.resolve(already)} 안)`;
      // 허락은 앱 창에서만 받는다. 앱이 꺼져 있으면 켜지 않고 알린다 (사용자 모르게 대화상자가 뜨지 않게)
      const session = live ? await bridge.current() : null;
      if (!session) {
        throw new ToolError(
          `wedocs가 꺼져 있어 허락을 물을 수 없어요: ${folder}\n사용자에게 wedocs를 켜 달라고 한 뒤 다시 부르세요. 또는 사용자가 메뉴 AI → 'AI가 볼 문서 폴더…'에서 직접 더할 수 있어요.`
        );
      }
      let result;
      const requestId = randomUUID();
      progress("wedocs 창에서 사용자에게 묻는 중…");
      // AI 앱이 부탁을 거두면(MCP 취소) 앱의 대화상자도 닫는다
      const cancelled = new Promise((resolve) => {
        if (!signal) return;
        const stop = () => {
          bridge.call("cancelFolderRequest", { folder, requestId }, { start: false, timeout: 5000, signal: null }).catch(() => {});
          resolve({ status: "cancelled", folder });
        };
        if (signal.aborted) stop();
        else signal.addEventListener("abort", stop, { once: true });
      });
      try {
        result = await Promise.race([bridge.call("requestFolder", { folder, requestId, reason: typeof reason === "string" ? reason : "" }, { start: false, timeout: 5 * 60_000 }), cancelled]);
      } catch (error) {
        if (error instanceof BridgeError && error.code === "TIMEOUT") {
          bridge.call("cancelFolderRequest", { folder, requestId }, { start: false, timeout: 5000, signal: null }).catch(() => {});
          throw new ToolError(`사용자가 5분 동안 답하지 않아 물음을 닫았어요. 다시 부르거나 사용자에게 직접 물어보세요: ${folder}`);
        }
        throw error;
      }
      if (result.status === "cancelled") throw new ToolError(`허락 묻기를 거뒀어요 (더하지 않았어요): ${result.folder}`);
      if (result.status === "added") return `사용자가 허락해서 AI가 볼 문서 폴더에 더했어요: ${result.folder}\n이제 이 폴더 안의 문서를 다룰 수 있어요. 아까 하려던 일을 다시 하세요.`;
      if (result.status === "already") return `이미 볼 수 있어요: ${result.folder}`;
      throw new ToolError(`사용자가 거절했어요: ${result.folder}\n이 폴더의 문서는 다룰 수 없어요. 사용자에게 다른 방법(문서를 AI가 볼 폴더로 옮기기 등)을 물어보세요.`);
    },

    find_text: async (args = {}) => {
      if (args.path) return readCommand("find_text", args);
      // 폴더 전체에서
      if (!args.query) throw new ToolError("query에 찾을 글을 주세요.");
      const open = (await openDocuments()) || [];
      const files = folders().flatMap((root) => scan(path.resolve(root)));
      const lines = [];
      const total = Math.min(files.length, 200);
      for (const [index, file] of files.slice(0, 200).entries()) {
        report(`찾는 중 (${index + 1}/${total}): ${path.basename(file)}`, index + 1, total);
        try {
          const tabDoc = open.find((doc) => holds(doc, file));
          const text = tabDoc
            ? (await callTarget({ ...tabDoc, [targetSession]: listedSessions.get(open) }, "read", { tab: tabDoc.tab, command: "find_text", args: { query: args.query, limit: 10 } })).text
            : (await runOnFile(file, "find_text", { query: args.query, limit: 10 })).result.text;
          if (!/찾지 못했어요/.test(text)) lines.push(`■ ${file}\n${text}`);
        } catch {
          // 열 수 없는 파일은 건너뛴다
        }
        if (lines.length >= 30) break;
      }
      return lines.length ? lines.join("\n") : `'${args.query}'을(를) 어느 문서에서도 찾지 못했어요.`;
    },
  };

  for (const name of ["read_document", "document_info", "check_document", "list_fields", "list_pictures"]) tools[name] = (args = {}) => readCommand(name, args);
  for (const name of ["replace_text", "set_paragraph_text", "insert_content", "delete_blocks", "set_table_cells", "format_table", "insert_table_rows", "delete_table_rows", "insert_table", "insert_design", "set_picture", "delete_picture", "fill_fields", "format_text", "format_paragraphs"]) {
    tools[name] = (args = {}) => editCommand(name, args);
  }
  // 진행 알림·취소는 요청별 문맥에 두어 다른 요청과 섞이지 않게 한다.
  const withProgress = Object.fromEntries(
    Object.entries(tools).map(([name, run]) => [
      name,
      async (args = {}, { progress, signal } = {}) => {
        const notify = typeof progress === "function" ? progress : () => {};
        try {
          return await context.run({ progress: notify, signal }, () => {
            active();
            return run(args, { progress: notify, signal });
          });
        } catch (error) {
          if (signal?.aborted) throw new BridgeError("AI 부탁을 취소했어요.", "CANCELLED");
          throw error;
        }
      },
    ])
  );
  /** AI가 읽은 스킬을 켜져 있는 앱에 알린다 (앱을 새로 켜지는 않는다) */
  const noteSkill = async (skill) => {
    const session = live ? await connection.current({}) : null;
    if (session) await callApp(session, "skill", skill, { timeout: 3000 });
  };
  return { tools: withProgress, resolveInput, bridge, noteSkill };
};
