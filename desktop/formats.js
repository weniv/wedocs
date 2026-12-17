// 문서 형식 목록. 화면(브라우저)과 MCP 서버(Node)가 형식을 가리지 않고 같은 짜임으로 문서를 다루게 한다.
//
// 형식마다 엔진(hwpx/, docx/)이 있고, 엔진 문서는 같은 모양을 갖춘다:
//   load(bytes) → 문서 { header(글자·문단 모양), toBytes(), text(), title, binary(id), binData, addBinary(bytes, ext) }
//   createBlank({ title, appVersion }) → 빈 문서, fillBlank(문서, markdown, { plain })
//   runCommand(문서, 이름, 인자) → AI 편집 명령 (common/commands.js가 이름·결과 글을 맞춘다)
import { HwpxDocument, HwpxError, MIMETYPE as HWPX_TYPE } from "./hwpx/package.js";
import { createBlankDocument as blankHwpx } from "./hwpx/blank.js";
import { fillBlankDocument as fillHwpx, listFields as listHwpxFields } from "./hwpx/ops.js";
import { runCommand as runHwpx } from "./hwpx/commands.js";
import { DocxDocument, DocxError, MIMETYPE as DOCX_TYPE } from "./docx/package.js";
import { createBlankDocument as blankDocx } from "./docx/blank.js";
import { fillBlankDocument as fillDocx, listFields as listDocxFields } from "./docx/ops.js";
import { runCommand as runDocx } from "./docx/commands.js";
import { HwpError } from "./hwp/convert.js";

export { OpError } from "./common/commands.js";

export const FORMATS = {
  hwpx: {
    id: "hwpx",
    ext: "hwpx",
    label: "HWPX 문서",
    mediaType: HWPX_TYPE,
    load: (bytes) => HwpxDocument.load(bytes),
    createBlank: (options) => blankHwpx(options),
    fillBlank: (doc, markdown, options) => fillHwpx(doc, markdown, options),
    runCommand: (doc, name, args) => runHwpx(doc, name, args),
    // 누름틀 목록 (AI의 list_fields와 같은 것, 화면의 누름틀 채우기 창이 쓴다)
    listFields: (doc) => listHwpxFields(doc),
  },
  docx: {
    id: "docx",
    ext: "docx",
    label: "Word 문서",
    mediaType: DOCX_TYPE,
    load: (bytes) => DocxDocument.load(bytes),
    createBlank: (options) => blankDocx(options),
    fillBlank: (doc, markdown, options) => fillDocx(doc, markdown, options),
    runCommand: (doc, name, args) => runDocx(doc, name, args),
    listFields: (doc) => listDocxFields(doc),
  },
};

export const DEFAULT_FORMAT = "hwpx";

/** 다루는 문서 확장자 (점 없이) */
export const DOC_EXTENSIONS = Object.values(FORMATS).map((format) => format.ext);

const extOf = (name) => {
  const match = /\.([^./\\]+)$/.exec(String(name || ""));
  return match ? match[1].toLowerCase() : "";
};

/** 파일 이름의 형식 (모르는 확장자면 null) */
export const formatOfName = (name) => FORMATS[extOf(name)] || null;

/** 형식 id → 형식 (모르면 기본 형식) */
export const formatById = (id) => FORMATS[id] || FORMATS[DEFAULT_FORMAT];

/**
 * 읽기만 하는 형식. 열 때 to 형식으로 바꾸고(hwp/convert.js), 저장은 to 형식의 새 파일로만 한다 (원본은 덮어쓰지 않는다).
 * 바꾸는 엔진(rhwp WASM)은 곳마다 따로 띄운다: Node는 hwp/node.js, 웹은 web/client/shared/hwp.js
 */
export const IMPORTS = {
  hwp: { id: "hwp", ext: "hwp", label: "HWP 문서", to: "hwpx" },
};
export const IMPORT_EXTENSIONS = Object.keys(IMPORTS);

/** 파일 이름이 읽기만 하는 형식이면 그 형식 (아니면 null) */
export const importOfName = (name) => IMPORTS[extOf(name)] || null;

/** 파일 이름 끝의 문서 확장자를 뗀다 (읽기만 하는 .hwp도) */
export const stripDocExtension = (name) => String(name || "").replace(new RegExp(`\\.(${[...DOC_EXTENSIONS, ...IMPORT_EXTENSIONS].join("|")})$`, "i"), "");

/** 문서를 읽지 못한 오류 (형식이 아니거나 망가진 파일) */
export const isFormatError = (error) => error instanceof HwpxError || error instanceof DocxError || error instanceof HwpError;
