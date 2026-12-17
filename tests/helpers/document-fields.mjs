// 개인 문서 대신 쓰는 작은 합성 양식. MCP 단위 검사와 실제 Electron 검사가 같은 입력을 쓴다.
import { parseXml } from "../../desktop/common/xml.js";
import { sampleDocument } from "../helpers.mjs";
import { HwpxDocument } from "../../desktop/hwpx/package.js";
import { createBlankDocument as createDocx } from "../../desktop/docx/blank.js";
import { DocxDocument } from "../../desktop/docx/package.js";

const escape = (value) => String(value).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);
export const begin = (id, { type = "CLICK_HERE", name = `필드${id}`, editable = "1", direction = "" } = {}) =>
  `<hp:ctrl><hp:fieldBegin id="${id}" type="${type}" name="${escape(name)}" editable="${editable}" dirty="0" zorder="-1" fieldid="${id}" metaTag=""><hp:parameters cnt="1" name=""><hp:stringParam name="Direction">${escape(direction)}</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl>`;
export const end = (id) => `<hp:ctrl><hp:fieldEnd beginIDRef="${id}" fieldid="${id}"/></hp:ctrl>`;
export const text = (value) => `<hp:t>${escape(value)}</hp:t>`;
export const field = (id, options = {}, value = `원래${id}`) => `${begin(id, options)}${text(value)}${end(id)}`;
export const withHwpxFields = (...paragraphs) => {
  const doc = sampleDocument("양식 본문");
  for (const contents of paragraphs) doc.sections[0].xml.root.children.push(parseXml(`<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">${contents}</hp:run></hp:p>`).root);
  return HwpxDocument.load(doc.toBytes());
};
export const control = (id, { name = `필드${id}`, type = "text", lock = "", content = `원래${id}`, nested = false } = {}) =>
  `<w:sdt><w:sdtPr><w:id w:val="${id}"/><w:alias w:val="${escape(name)}"/>${lock ? `<w:lock w:val="${lock}"/>` : ""}${type === "checkbox" ? '<w14:checkbox><w14:checked w14:val="0"/></w14:checkbox>' : type === "richText" ? "" : `<w:${type}/>`}</w:sdtPr><w:sdtContent>${nested ? content : `<w:r><w:t>${escape(content)}</w:t></w:r>`}</w:sdtContent></w:sdt>`;
export const withDocxFields = (contents) => {
  const doc = createDocx();
  if (contents.includes("w14:")) doc.ensureNamespace("w14", "http://schemas.microsoft.com/office/word/2010/wordml");
  if (contents.includes("w15:")) doc.ensureNamespace("w15", "http://schemas.microsoft.com/office/word/2012/wordml");
  doc.body.children.unshift(parseXml(`<w:p>${contents}</w:p>`).root);
  return DocxDocument.load(doc.toBytes());
};
