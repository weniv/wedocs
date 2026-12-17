import { sampleDocument } from "../helpers.mjs";
import { escapeAttr, escapeText, findAll, parseXml } from "../../desktop/common/xml.js";

// ParaList fieldBegin(zorder: xs:integer)와 Core MetaTagType(mixed text)의 작은 계약 입력.
export const FIELD_METADATA_CASES = [
  { type: "CLICK_HERE" },
  { type: "HYPERLINK", zorder: "-1", metaTagAttribute: "" },
  { type: "MEMO", zorder: "42", metaTagAttribute: '메타 & " < > \'', metaTagText: '  child & <tag> " \' 😀\n\t  ', parameters: true },
  { type: "FORMULA", zorder: "1234567890123456789012345678901234567890", metaTagAttribute: "", metaTagText: "" },
  { type: "CLICK_HERE", zorder: "-1234567890123456789012345678901234567890", metaTagText: "CDATA & <value> 😀", cdata: true },
  { type: "FORMULA", zorder: "+000007", parameters: true },
  { type: "CLICK_HERE", zorder: "\t +000007 \n", metaTagAttribute: "\tmeta\nvalue\r", parameters: true },
  { type: 'FUTURE&"<TYPE', zorder: "-1", metaTagAttribute: "future", metaTagText: "opaque text", parameters: true },
  { type: "HYPERLINK", foreignAttributes: true, parameters: true },
];

export const documentWithFieldMetadata = (value = {}) => {
  const doc = sampleDocument("metadata fixture");
  const attributes = [
    'id="777"', `type="${escapeAttr(value.type || "CLICK_HERE")}"`,
    'name="metadata field"', 'editable="1"', 'dirty="1"', 'fieldid="555"',
    ...["zorder"].filter((name) => value[name] !== undefined).map((name) => `${name}="${escapeAttr(value[name])}"`),
    ...(value.metaTagAttribute === undefined ? [] : [`metaTag="${escapeAttr(value.metaTagAttribute)}"`]),
    ...(value.foreignAttributes ? ['xmlns:m="urn:wenote:metadata-extension" m:zorder="66" m:metaTag="extension"'] : []),
  ];
  const parameters = value.parameters ? '<hp:parameters cnt="1" name=""><hp:stringParam name="Direction">안내</hp:stringParam></hp:parameters>' : "";
  const meta = value.metaTagText === undefined ? "" : `<hp:metaTag>${value.cdata ? `<![CDATA[${value.metaTagText}]]>` : escapeText(value.metaTagText)}</hp:metaTag>`;
  const field = parameters || meta ? `<hp:fieldBegin ${attributes.join(" ")}>${parameters}${meta}</hp:fieldBegin>` : `<hp:fieldBegin ${attributes.join(" ")}/>`;
  doc.sections[0].xml.root.children.push(parseXml(`<hp:p id="1" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:ctrl>${field}</hp:ctrl><hp:t>범위값</hp:t><hp:ctrl><hp:fieldEnd beginIDRef="777" fieldid="555"/></hp:ctrl><hp:t>바깥</hp:t></hp:run></hp:p>`).root);
  return doc;
};

export const fieldMetadata = (doc) => {
  const field = doc.sections.flatMap((section) => findAll(section.xml.root, "hp:fieldBegin"))[0];
  if (!field) throw new Error("metadata fixture field missing");
  const child = findAll(field, "hp:metaTag")[0];
  return {
    type: field.attrs.type, name: field.attrs.name,
    zorder: field.attrs.zorder ?? null,
    metaTagAttribute: field.attrs.metaTag ?? null,
    metaTagText: child ? child.children.filter((node) => typeof node === "string").join("") : null,
  };
};
