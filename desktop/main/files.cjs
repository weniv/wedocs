// 문서 파일(HWPX·DOCX) 읽고 쓰기 (메인 프로세스).
// 문서를 풀고 고치고 묶는 일은 문서 화면이 하고(desktop/formats.js), 여기서는 형식을 가려 바이트만 읽고 쓴다.
// 옛 HWP는 읽기만 한다: 여기서 HWPX로 바꿔(desktop/hwp) 화면에 HWPX로 넘기고, 저장은 새 HWPX 파일로 한다.
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { readFileWithRevision, writeFileSafely } = require("../common/fileStorage.cjs");
const { canonicalPath } = require("../common/pathAccess.cjs");

/** 다루는 형식: 확장자 → { ext, label } (desktop/formats.js의 FORMATS와 같은 목록) */
const DOC_TYPES = {
  hwpx: { ext: "hwpx", label: "HWPX 문서" },
  docx: { ext: "docx", label: "Word 문서" },
};
const DOC_EXTENSIONS = Object.keys(DOC_TYPES);

const extOf = (filePath) => path.extname(filePath || "").slice(1).toLowerCase();
/** 형식 id (모르는 파일이면 null) */
const formatOfPath = (filePath) => (DOC_TYPES[extOf(filePath)] ? extOf(filePath) : null);
const isDocPath = (filePath) => !!formatOfPath(filePath);
/** 읽기만 하는 옛 HWP (HWP 5.0·3.0). 열면 HWPX로 바꾼다 (desktop/formats.js의 IMPORTS) */
const HWP = { ext: "hwp", label: "HWP 문서", to: "hwpx" };
const isHwpPath = (filePath) => extOf(filePath) === HWP.ext;
/** 열 수 없는 옛 형식 (Word 97-2003) */
const OLD_FORMATS = {
  doc: "옛 Word 파일(.doc)은 열 수 없어요. Word에서 '다른 이름으로 저장 → Word 문서(*.docx)'로 바꾼 뒤 열어 주세요.",
};
const isOldDocPath = (filePath) => Object.hasOwn(OLD_FORMATS, extOf(filePath));
/** 열 수 있는 파일 (HWPX·DOCX, 읽기만 하는 HWP) */
const isOpenablePath = (filePath) => isDocPath(filePath) || isHwpPath(filePath);
const INSIDE_OLD = {
  docx: "이름은 DOCX지만 속은 옛 Word 파일(.doc)이에요. Word에서 Word 문서(*.docx)로 다시 저장해 주세요.",
};

const fileError = (message, code) => Object.assign(new Error(message), { code });
const isCompound = (bytes) => bytes[0] === 0xd0 && bytes[1] === 0xcf;
const toUint8 = (bytes) => new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** 문서 바이트를 읽는다 (HWPX·DOCX). zip이 아니면 알려 준다 */
const documentFormat = (filePath) => {
  if (isOldDocPath(filePath)) throw fileError(OLD_FORMATS[extOf(filePath)], "OLD_FORMAT");
  const format = formatOfPath(filePath);
  if (!format) throw fileError(`${DOC_EXTENSIONS.map((ext) => ext.toUpperCase()).join("·")}·HWP 문서만 열 수 있어요.`, "NOT_DOC");
  return format;
};
const validateDocument = (bytes, format) => {
  // zip은 PK로 시작한다. HWP 5.0·Word 97-2003(복합 문서)은 D0 CF 11 E0
  if (isCompound(bytes) && INSIDE_OLD[format]) throw fileError(INSIDE_OLD[format], "OLD_FORMAT");
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw fileError(`${DOC_TYPES[format].label} 파일이 아니에요.`, "NOT_DOC");
  return toUint8(bytes);
};
/** PK 확인 뒤 zip 속에 문서 내용이 있는지도 본다 (확장자만 docx·hwpx인 zip, 깨진 zip) */
let zipCheck = null;
const checkedDocument = async (bytes, format) => {
  const valid = validateDocument(bytes, format);
  zipCheck ??= import(pathToFileURL(path.join(__dirname, "../common/zipCheck.js")).href);
  const problem = (await zipCheck).documentZipProblem(valid, format, DOC_TYPES[format].label);
  if (problem) throw fileError(problem, "NOT_DOC");
  return valid;
};
const readDocumentFile = async (filePath) => {
  const format = documentFormat(filePath);
  return checkedDocument((await readFileWithRevision(filePath)).bytes, format);
};

let hwpEngine = null;
/** HWP 바이트 → { bytes(HWPX), losses } */
const hwpToHwpx = async (bytes) => {
  hwpEngine ??= import(pathToFileURL(path.join(__dirname, "../hwp/node.js")).href);
  return (await hwpEngine).hwpToHwpx(bytes);
};

/**
 * 탭으로 열 문서를 읽는다.
 * HWPX·DOCX면 { filePath, bytes }, HWP면 HWPX로 바꿔 { sourcePath, name, format: "hwpx", importedFrom: "hwp", losses, bytes }.
 * 바꾼 문서에는 filePath가 없어서, 저장하면 새 HWPX 파일 이름을 묻는다 (원본 .hwp는 덮어쓰지 않는다).
 * 이름만 .hwpx이고 속이 옛 HWP인 파일도 같이 바꿔 연다.
 */
const readOpenableFile = async (filePath, { expectedCanonicalPath = canonicalPath(filePath) } = {}) => {
  const hwp = isHwpPath(filePath);
  const format = hwp ? null : documentFormat(filePath);
  const snapshot = await readFileWithRevision(filePath, { expectedCanonicalPath });
  const bytes = toUint8(snapshot.bytes);
  if (!hwp && (format !== HWP.to || !isCompound(bytes))) return { filePath, bytes: await checkedDocument(bytes, format), revision: { ...snapshot.revision, canonicalPath: expectedCanonicalPath } };
  // 이름은 .hwp인데 속이 HWPX(zip)면 그대로 HWPX로 연다 (저장은 역시 새 파일로)
  const converted = bytes[0] === 0x50 && bytes[1] === 0x4b ? { bytes, losses: 0 } : await hwpToHwpx(bytes);
  return { sourcePath: filePath, name: path.basename(filePath), format: HWP.to, importedFrom: HWP.ext, losses: converted.losses, bytes: converted.bytes };
};

/** 파일 읽기·저장 때 나오는 시스템 오류 코드를 쉬운 말로 옮긴다. 모르는 코드는 undefined. */
const describeFileCode = (code) => ({
  ENOENT: "파일이나 폴더가 없어요. 이동하거나 지워졌는지 확인해 주세요.",
  EIO: "저장 장치를 읽고 쓰지 못했어요. 장치나 네트워크 연결을 확인해 주세요.",
  ENETUNREACH: "네트워크 드라이브에 닿지 못했어요. 연결을 확인해 주세요.",
  UNKNOWN: "저장 장치를 읽고 쓰지 못했어요. 장치나 네트워크 연결을 확인해 주세요.",
  ENAMETOOLONG: "파일 이름이나 폴더 경로가 너무 길어요. 더 짧은 이름으로 저장해 주세요.",
  EROFS: "쓸 수 없는 저장 장치예요. 다른 곳에 저장해 주세요.",
}[code]);

const describeSaveError = (error) => {
  if (error.code === "READ_ONLY") return "읽기 전용 파일이에요. 파일 속성에서 읽기 전용을 풀거나 다른 이름으로 저장해 주세요.";
  if (error.code === "EEXIST") return "이미 있는 파일이에요. 다른 이름으로 저장해 주세요.";
  if (error.code === "EBUSY" || error.code === "EPERM") return "다른 프로그램(한글·Word 등)이 파일을 열고 있거나 읽기 전용 파일이라 저장하지 못했어요. 프로그램을 닫거나 파일 속성을 확인한 뒤 다시 저장해 주세요.";
  if (error.code === "EACCES") return "이 폴더에 저장할 권한이 없어요.";
  if (error.code === "ENOSPC") return "디스크 공간이 모자라요.";
  return describeFileCode(error.code) || error.message || String(error);
};

module.exports = { DOC_TYPES, DOC_EXTENSIONS, HWP, describeFileCode, describeSaveError, formatOfPath, isDocPath, isHwpPath, isOldDocPath, isOpenablePath, readDocumentFile, readOpenableFile, writeFileSafely };
