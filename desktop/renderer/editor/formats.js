// 편집기가 쓰는 형식별 짝: 엔진(desktop/formats.js)에 화면 쪽 일을 더한다.
//   toEditor(문서, store) → 편집기 문서, fromEditor(편집기 문서, 문서, store) → 문서 본문을 다시 쓴다
//   css(header) → 글자·문단 모양 CSS, page(문서) → 용지 (HWPUNIT)
//   newPicture(문서, 바이트, 그림 정보, 최대 너비) → 글자처럼 놓을 그림 XML
//   renderObject(종류, XML, 그림 주소, 노드) → 형식이 그리는 개체 화면 (없으면 null)
//   plugins(문서) → 형식만 쓰는 편집기 덧붙이기 (check(view)가 있으면 쪽 나누기가 재기 전에 부른다)
import { FORMATS, formatById } from "../../formats.js";
import { pageOf as hwpxPageOf } from "../../hwpx/ops.js";
import { makePicture as makeHwpxPicture } from "../../hwpx/picture.js";
import { docToHwpx, hwpxToDoc } from "./hwpx/convert.js";
import { headerCss } from "./hwpx/css.js";
import { renderObject as renderHwpxObject } from "./hwpx/objects.js";
import { linesPlugin } from "./hwpx/lines.js";
import { pageOf as docxPageOf } from "../../docx/ops.js";
import { makePicture as makeDocxPicture } from "../../docx/picture.js";
import { docToDocx, docxToDoc } from "./docx/convert.js";
import { docxCss } from "./docx/css.js";
import { renderObject as renderDocxObject } from "./docx/objects.js";
import { numberingPlugin } from "./docx/plugins.js";

/** 용지에서 본문 폭 (HWPUNIT) */
export const bodyWidth = (page) => page.width - page.left - page.right - page.gutter;

const EDITOR_FORMATS = {
  hwpx: {
    ...FORMATS.hwpx,
    toEditor: hwpxToDoc,
    fromEditor: docToHwpx,
    css: (header) => headerCss(header),
    page: (doc) => hwpxPageOf(doc.sections[0].xml.root),
    newPicture: (doc, bytes, info, maxWidth) => makeHwpxPicture({ binaryId: doc.addBinary(bytes, info.ext), pixelWidth: info.width, pixelHeight: info.height, maxWidth }),
    renderObject: renderHwpxObject,
    plugins: (doc) => [linesPlugin(doc)],
  },
  docx: {
    ...FORMATS.docx,
    toEditor: docxToDoc,
    fromEditor: (pmDoc, doc, store) => docToDocx(pmDoc, doc, store, { bodyWidth: bodyWidth(docxPageOf(doc)) }),
    css: (header) => docxCss(header),
    page: (doc) => docxPageOf(doc),
    newPicture: (doc, bytes, info, maxWidth) => {
      doc.ensureNamespace("wp", "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing");
      doc.ensureNamespace("r", "http://schemas.openxmlformats.org/officeDocument/2006/relationships");
      return makeDocxPicture({ relId: doc.addBinary(bytes, info.ext), pixelWidth: info.width, pixelHeight: info.height, maxWidth });
    },
    renderObject: renderDocxObject,
    plugins: (doc) => [numberingPlugin(doc)],
  },
};

/** 형식 id → 편집기 형식 (모르면 기본 형식) */
export const editorFormat = (id) => EDITOR_FORMATS[id] || EDITOR_FORMATS[formatById(id).id];
