// 브라우저에서 파일 고르기·읽기·내려받기. 탭 틀(host)과 문서 화면(doc)이 함께 쓴다 (wepdf 웹판과 같은 짜임).
//
// Chrome·Edge는 파일 접근 API(showOpenFilePicker)로 고른 파일을 그 자리에 다시 저장할 수 있다.
// 그 밖의 브라우저는 <input type=file>로 열고, 저장하면 내려받기 폴더에 내려받는다.
// 고르기 창은 탭 틀(맨 위 창)에서 띄운다. 사용자가 누른 것(활성화)은 문서 화면(iframe)에서 맨 위 창으로 올라가지만 거꾸로는 가지 않아서다.

import { documentZipProblem } from "../../../desktop/common/zipCheck.js";
import { assertFileUnchanged, fileRevision } from "./fileSafety.js";

export const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".bmp"];
export const MAX_DOC_BYTES = 200 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 50 * 1024 * 1024;

/** 다루는 형식 (desktop/formats.js와 같은 목록) */
const DOC_TYPES = {
  hwpx: { ext: ".hwpx", label: "HWPX 문서", mime: "application/hwp+zip" },
  docx: { ext: ".docx", label: "Word 문서", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
};
/** 읽기만 하는 옛 HWP. 열면 HWPX로 바꾸고(shared/hwp.js), 저장은 새 HWPX 파일로 한다 (desktop/formats.js의 IMPORTS) */
const HWP = { ext: ".hwp", label: "HWP 문서", mime: "application/x-hwp", to: "hwpx" };
/** 열 수 없는 옛 형식과 안내 */
const OLD_TYPES = {
  ".doc": "옛 Word 파일(.doc)은 열 수 없어요. Word에서 '다른 이름으로 저장 → Word 문서(*.docx)'로 바꾼 뒤 열어 주세요.",
};
const INSIDE_OLD = {
  docx: "이름은 DOCX지만 속은 옛 Word 파일(.doc)이에요. Word에서 Word 문서(*.docx)로 다시 저장해 주세요.",
};

const extOf = (name) => (/\.[^.]+$/.exec(name || "")?.[0] || "").toLowerCase();
/** 파일 이름의 형식 id (모르면 null) */
export const formatOfName = (name) => Object.keys(DOC_TYPES).find((id) => DOC_TYPES[id].ext === extOf(name)) || null;
const isOldName = (name) => Object.hasOwn(OLD_TYPES, extOf(name));
const isHwpName = (name) => extOf(name) === HWP.ext;
export const isDocFile = (file) => !!formatOfName(file.name) || isHwpName(file.name) || isOldName(file.name);

export const readBytes = async (file) => new Uint8Array(await file.arrayBuffer());

const isZip = (bytes) => bytes[0] === 0x50 && bytes[1] === 0x4b;
const isCompound = (bytes) => bytes[0] === 0xd0 && bytes[1] === 0xcf;

/**
 * 문서 바이트를 읽는다: { format, bytes }. zip이 아니면 알려 준다 (desktop/main/files.cjs readOpenableFile과 같다).
 * 옛 HWP(이름만 .hwpx인 HWP도)는 이 브라우저 안에서 HWPX로 바꿔 { format: "hwpx", bytes, importedFrom: "hwp", losses }.
 */
export const readDocument = async (file) => {
  if (isOldName(file.name)) throw new Error(OLD_TYPES[extOf(file.name)]);
  const hwp = isHwpName(file.name);
  const format = hwp ? HWP.to : formatOfName(file.name);
  if (!format) throw new Error(`${[...Object.values(DOC_TYPES).map((type) => type.ext), HWP.ext].join("·")} 문서만 열 수 있어요.`);
  if (file.size > MAX_DOC_BYTES) throw new Error("200MB보다 큰 문서는 열 수 없어요.");
  const bytes = await readBytes(file);
  // zip은 PK로 시작한다. HWP 5.0·Word 97-2003(복합 문서)은 D0 CF 11 E0
  if ((hwp && !isZip(bytes)) || (format === HWP.to && isCompound(bytes))) {
    const { hwpToHwpx } = await import("./hwp.js");
    const converted = await hwpToHwpx(bytes);
    return { format: HWP.to, bytes: converted.bytes, importedFrom: "hwp", losses: converted.losses };
  }
  if (hwp) return { format: HWP.to, bytes, importedFrom: "hwp", losses: 0 };
  if (isCompound(bytes) && INSIDE_OLD[format]) throw new Error(INSIDE_OLD[format]);
  if (!isZip(bytes)) throw new Error(`${DOC_TYPES[format].label} 파일이 아니에요.`);
  const problem = documentZipProblem(bytes, format, DOC_TYPES[format].label);
  if (problem) throw new Error(problem);
  return { format, bytes };
};

/** 형식의 확장자 (".hwpx") */
export const extensionOf = (format) => (DOC_TYPES[format] || DOC_TYPES.hwpx).ext;

/** 맨 위 창 (탭 틀). 문서 화면을 따로 열었으면 그 창 */
export const topWindow = () => {
  try {
    return window.top.kodocsHost ? window.top : window;
  } catch {
    return window;
  }
};

export const canPickHandles = () => typeof topWindow().showOpenFilePicker === "function";
export const canSaveHandles = () => typeof topWindow().showSaveFilePicker === "function";

const docPickerType = (id) => ({ description: DOC_TYPES[id].label, accept: { [DOC_TYPES[id].mime]: [DOC_TYPES[id].ext] } });
const PICKER_TYPES = {
  doc: [...Object.keys(DOC_TYPES).map(docPickerType), { description: `${HWP.label} (HWPX로 바꿔 열기)`, accept: { [HWP.mime]: [HWP.ext] } }],
  image: [{ description: "그림", accept: { "image/*": IMAGE_EXTENSIONS } }],
};
const ACCEPT = { doc: [...Object.values(DOC_TYPES).map((type) => type.ext), HWP.ext, ...Object.keys(OLD_TYPES)].join(","), image: IMAGE_EXTENSIONS.join(",") };

const isAbort = (error) => error?.name === "AbortError";

/**
 * 파일을 고른다. kind: "doc"(열기) | "image"(그림 넣기)
 * @returns {Promise<null | Array<{ file: File, handle: FileSystemFileHandle | null }>>} 취소하면 null
 */
export const pickFiles = async ({ kind = "doc", multiple = true, id = "wedocs-open" } = {}) => {
  const win = topWindow();
  if (typeof win.showOpenFilePicker === "function") {
    try {
      const handles = await win.showOpenFilePicker({ id, multiple, types: PICKER_TYPES[kind], excludeAcceptAllOption: false });
      return Promise.all(handles.map(async (handle) => ({ file: await handle.getFile(), handle })));
    } catch (error) {
      if (isAbort(error)) return null;
      // 막혀 있으면(정책·iframe 등) 평범한 고르기 창으로
      console.warn("[wedocs] 파일 접근 API를 쓰지 못해 기본 고르기 창을 띄워요.", error);
    }
  }
  return pickWithInput(win.document, { accept: ACCEPT[kind], multiple });
};

const pickWithInput = (doc, { accept, multiple }) =>
  new Promise((resolve) => {
    const input = doc.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = "none";
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      input.remove();
      resolve(value);
    };
    input.addEventListener("change", () => finish(input.files?.length ? [...input.files].map((file) => ({ file, handle: null })) : null));
    input.addEventListener("cancel", () => finish(null));
    doc.body.appendChild(input);
    input.click();
  });

/** 저장할 파일을 고른다 (파일 접근 API가 있을 때만). 문서 형식 그대로 저장한다. 취소하면 null */
export const pickSaveHandle = async (suggestedName, format = "hwpx") => {
  const win = topWindow();
  try {
    return await win.showSaveFilePicker({ id: "wedocs-save", suggestedName, types: [docPickerType(DOC_TYPES[format] ? format : "hwpx")] });
  } catch (error) {
    if (isAbort(error)) return null;
    throw error;
  }
};

/** 그 파일에 쓸 수 있게 허락을 받는다 (처음 한 번 묻는다). 사용자가 누른 직후에 불러야 한다 */
export const ensureWritable = async (handle) => {
  const options = { mode: "readwrite" };
  if ((await handle.queryPermission?.(options)) === "granted") return true;
  return (await handle.requestPermission?.(options)) === "granted";
};

export const writeHandle = async (handle, bytes, expected = null) => {
  await assertFileUnchanged(handle, expected);
  const writable = await handle.createWritable();
  try {
    await writable.write(bytes);
    await writable.close();
    return fileRevision(await handle.getFile());
  } catch (error) {
    await writable.abort?.().catch(() => {});
    throw error;
  }
};

/** 파일 접근 API가 없으면 내려받기로 저장한다 */
export const download = (bytes, name) => {
  const win = topWindow();
  const type = DOC_TYPES[formatOfName(name)]?.mime || "application/octet-stream";
  // 문서 화면(iframe)을 닫아도 내려받기가 끊기지 않게 맨 위 창의 주소로 만든다
  const url = win.URL.createObjectURL(new win.Blob([bytes], { type }));
  const link = win.document.createElement("a");
  link.href = url;
  link.download = name;
  link.style.display = "none";
  win.document.body.appendChild(link);
  link.click();
  link.remove();
  win.setTimeout(() => win.URL.revokeObjectURL(url), 60 * 1000);
};

export const describeWriteError = (error) => {
  if (error?.name === "NotAllowedError") return "이 파일에 쓸 수 있게 허락하지 않았어요. 다른 이름으로 저장해 주세요.";
  if (error?.name === "NoModificationAllowedError" || error?.name === "InvalidStateError") {
    return "다른 프로그램(한글·Word 등)이 이 파일을 쓰고 있거나 쓸 수 없는 곳이에요. 그 프로그램에서 닫거나 다른 이름으로 저장해 주세요.";
  }
  if (error?.name === "QuotaExceededError") return "디스크에 남은 자리가 없어요.";
  return error?.message || String(error);
};
