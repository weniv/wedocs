// 새 HWPX 문서 (빈 문서). 기본 글꼴·글자 모양·문단 모양·스타일을 갖춘 header와 A4 한 쪽짜리 본문을 만든다.
// 값은 OWPML(KS X 6101) 형식을 따르고, 한글(한컴오피스)에서 열리는지 시험으로 확인한다 (tests/blank.test.mjs,
// scripts/hancom-check.mjs).
import { HwpxDocument } from "./package.js";

const NS = {
  ha: "http://www.hancom.co.kr/hwpml/2011/app",
  hp: "http://www.hancom.co.kr/hwpml/2011/paragraph",
  hp10: "http://www.hancom.co.kr/hwpml/2016/paragraph",
  hs: "http://www.hancom.co.kr/hwpml/2011/section",
  hc: "http://www.hancom.co.kr/hwpml/2011/core",
  hh: "http://www.hancom.co.kr/hwpml/2011/head",
  hhs: "http://www.hancom.co.kr/hwpml/2011/history",
  hm: "http://www.hancom.co.kr/hwpml/2011/master-page",
  hpf: "http://www.hancom.co.kr/schema/2011/hpf",
  dc: "http://purl.org/dc/elements/1.1/",
  opf: "http://www.idpf.org/2007/opf/",
  ooxmlchart: "http://www.hancom.co.kr/hwpml/2016/ooxmlchart",
  hwpunitchar: "http://www.hancom.co.kr/hwpml/2016/HwpUnitChar",
  epub: "http://www.idpf.org/2007/ops",
  config: "urn:oasis:names:tc:opendocument:xmlns:config:1.0",
};
const XMLNS = Object.entries(NS)
  .map(([prefix, uri]) => ` xmlns:${prefix}="${uri}"`)
  .join("");
const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>';
const LANGS = ["HANGUL", "LATIN", "HANJA", "JAPANESE", "OTHER", "SYMBOL", "USER"];
const langAttrs = (value) => ["hangul", "latin", "hanja", "japanese", "other", "symbol", "user"].map((lang) => `${lang}="${value}"`).join(" ");

export const BODY_FONT = "함초롬바탕";
export const SANS_FONT = "함초롬돋움";

// 글꼴: 0 = 바탕(명조), 1 = 돋움(고딕)
const fontfaces = () => {
  const font = (id, face, family) =>
    `<hh:font id="${id}" face="${face}" type="TTF" isEmbedded="0"><hh:typeInfo familyType="${family}" weight="6" proportion="4" contrast="0" strokeVariation="1" armStyle="1" letterform="1" midline="1" xHeight="1"/></hh:font>`;
  return `<hh:fontfaces itemCnt="${LANGS.length}">${LANGS.map(
    (lang) => `<hh:fontface lang="${lang}" fontCnt="2">${font(0, BODY_FONT, "FCAT_MYUNGJO")}${font(1, SANS_FONT, "FCAT_GOTHIC")}</hh:fontface>`
  ).join("")}</hh:fontfaces>`;
};

const border = (name, type = "NONE", width = "0.1 mm") => `<hh:${name} type="${type}" width="${width}" color="#000000"/>`;
const borderFill = (id, { line = "NONE", width = "0.1 mm", brush = false } = {}) =>
  `<hh:borderFill id="${id}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">` +
  `<hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/>` +
  ["leftBorder", "rightBorder", "topBorder", "bottomBorder"].map((name) => border(name, line, width)).join("") +
  `<hh:diagonal type="SOLID" width="0.1 mm" color="#000000"/>` +
  (brush ? `<hc:fillBrush><hc:winBrush faceColor="none" hatchColor="#999999" alpha="0"/></hc:fillBrush>` : "") +
  `</hh:borderFill>`;

// 1: 쪽 테두리용(선 없음), 2: 글자 모양용(선 없음), 3: 표 칸(가는 실선)
const borderFills = () => `<hh:borderFills itemCnt="3">${borderFill(1)}${borderFill(2, { brush: true })}${borderFill(3, { line: "SOLID", width: "0.12 mm" })}</hh:borderFills>`;

const charPr = (id, { height = 1000, font = 0, color = "#000000", spacing = 0, bold = false } = {}) =>
  `<hh:charPr id="${id}" height="${height}" textColor="${color}" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="2">` +
  `<hh:fontRef ${langAttrs(font)}/><hh:ratio ${langAttrs(100)}/><hh:spacing ${langAttrs(spacing)}/><hh:relSz ${langAttrs(100)}/><hh:offset ${langAttrs(0)}/>` +
  (bold ? "<hh:bold/>" : "") +
  `<hh:underline type="NONE" shape="SOLID" color="#000000"/><hh:strikeout shape="NONE" color="#000000"/><hh:outline type="NONE"/><hh:shadow type="NONE" color="#C0C0C0" offsetX="10" offsetY="10"/></hh:charPr>`;

// 글자 모양 (id 차례가 곧 아래 스타일이 가리키는 번호)
export const CHAR = { body: 0, pageNumber: 1, header: 2, note: 3, memo: 4, tocTitle: 5, toc: 6, heading1: 7, heading2: 8, heading3: 9 };
const charProperties = () => {
  const items = [
    charPr(CHAR.body, { font: 0 }),
    charPr(CHAR.pageNumber, { font: 1 }),
    charPr(CHAR.header, { height: 900, font: 1 }),
    charPr(CHAR.note, { height: 900, font: 0 }),
    charPr(CHAR.memo, { height: 900, font: 1, spacing: -5 }),
    charPr(CHAR.tocTitle, { height: 1600, font: 1, color: "#2E74B5" }),
    charPr(CHAR.toc, { height: 1100, font: 1 }),
    // 제목 (마크다운 #, ##, ###): 돋움 굵게
    charPr(CHAR.heading1, { height: 1600, font: 1, bold: true }),
    charPr(CHAR.heading2, { height: 1400, font: 1, bold: true }),
    charPr(CHAR.heading3, { height: 1200, font: 1, bold: true }),
  ];
  return `<hh:charProperties itemCnt="${items.length}">${items.join("")}</hh:charProperties>`;
};

const margins = ({ indent = 0, left = 0, right = 0, prev = 0, next = 0 }, scale) =>
  `<hh:margin><hc:intent value="${indent * scale}" unit="HWPUNIT"/><hc:left value="${left * scale}" unit="HWPUNIT"/><hc:right value="${right * scale}" unit="HWPUNIT"/><hc:prev value="${prev * scale}" unit="HWPUNIT"/><hc:next value="${next * scale}" unit="HWPUNIT"/></hh:margin>`;

/** 문단 모양. 여백은 HWPUNIT(1/100 pt). 옛 단위(default)는 두 배로 함께 적는다 (한글이 쓰는 방식) */
const paraPr = (id, { align = "JUSTIFY", heading = null, tab = 0, condense = 0, lineSpacing = 160, breakNonLatin = "KEEP_WORD", ...margin } = {}) => {
  const head = heading === null ? `<hh:heading type="NONE" idRef="0" level="0"/>` : `<hh:heading type="OUTLINE" idRef="0" level="${heading}"/>`;
  const line = `<hh:lineSpacing type="PERCENT" value="${lineSpacing}" unit="HWPUNIT"/>`;
  return (
    `<hh:paraPr id="${id}" tabPrIDRef="${tab}" condense="${condense}" fontLineHeight="0" snapToGrid="1" suppressLineNumbers="0" checked="0">` +
    `<hh:align horizontal="${align}" vertical="BASELINE"/>${head}` +
    `<hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="${breakNonLatin}" widowOrphan="0" keepWithNext="0" keepLines="0" pageBreakBefore="0" lineWrap="BREAK"/>` +
    `<hh:autoSpacing eAsianEng="0" eAsianNum="0"/>` +
    `<hp:switch><hp:case hp:required-namespace="${NS.hwpunitchar}">${margins(margin, 1)}${line}</hp:case><hp:default>${margins(margin, 2)}${line}</hp:default></hp:switch>` +
    `<hh:border borderFillIDRef="2" offsetLeft="0" offsetRight="0" offsetTop="0" offsetBottom="0" connect="0" ignoreMargin="0"/></hh:paraPr>`
  );
};

export const PARA = { body: 0, text: 1, outline1: 2, header: 9, note: 10, memo: 11, tocTitle: 12, toc1: 13, caption: 16, center: 17, right: 18, list1: 19 };
const paraProperties = () => {
  const items = [
    paraPr(PARA.body),
    paraPr(PARA.text, { left: 1500 }),
    // 개요 1~7
    ...Array.from({ length: 7 }, (_, level) => paraPr(PARA.outline1 + level, { heading: level, tab: 1, condense: 20, left: 1000 * (level + 1) })),
    paraPr(PARA.header, { lineSpacing: 150, breakNonLatin: "BREAK_WORD" }),
    paraPr(PARA.note, { indent: -1310, lineSpacing: 130 }),
    paraPr(PARA.memo, { align: "LEFT", lineSpacing: 130, breakNonLatin: "BREAK_WORD" }),
    paraPr(PARA.tocTitle, { align: "LEFT", tab: 1, condense: 20, prev: 1200, next: 300, breakNonLatin: "BREAK_WORD" }),
    paraPr(PARA.toc1, { align: "LEFT", tab: 2, next: 700, breakNonLatin: "BREAK_WORD" }),
    paraPr(PARA.toc1 + 1, { align: "LEFT", tab: 2, left: 1100, next: 700, breakNonLatin: "BREAK_WORD" }),
    paraPr(PARA.toc1 + 2, { align: "LEFT", tab: 2, left: 2200, next: 700, breakNonLatin: "BREAK_WORD" }),
    paraPr(PARA.caption, { lineSpacing: 150, next: 800 }),
    // 마크다운으로 만들 때 쓰는 모양: 가운데, 오른쪽, 목록(내어쓰기)
    paraPr(PARA.center, { align: "CENTER" }),
    paraPr(PARA.right, { align: "RIGHT" }),
    paraPr(PARA.list1, { align: "LEFT", left: 1000, indent: -1000 }),
    paraPr(PARA.list1 + 1, { align: "LEFT", left: 2500, indent: -1000 }),
    paraPr(PARA.list1 + 2, { align: "LEFT", left: 4000, indent: -1000 }),
    // 제목 문단: 위아래 띄움
    paraPr(PARA.list1 + 3, { align: "LEFT", prev: 1200, next: 400, breakNonLatin: "KEEP_WORD" }),
  ];
  return `<hh:paraProperties itemCnt="${items.length}">${items.join("")}</hh:paraProperties>`;
};
export const PARA_HEADING = PARA.list1 + 3;

const STYLES = [
  ["PARA", "바탕글", "Normal", PARA.body, CHAR.body],
  ["PARA", "본문", "Body", PARA.text, CHAR.body],
  ...Array.from({ length: 7 }, (_, level) => ["PARA", `개요 ${level + 1}`, `Outline ${level + 1}`, PARA.outline1 + level, CHAR.body]),
  ["CHAR", "쪽 번호", "Page Number", PARA.body, CHAR.pageNumber],
  ["PARA", "머리말", "Header", PARA.header, CHAR.header],
  ["PARA", "각주", "Footnote", PARA.note, CHAR.note],
  ["PARA", "미주", "Endnote", PARA.note, CHAR.note],
  ["PARA", "메모", "Memo", PARA.memo, CHAR.memo],
  ["PARA", "차례 제목", "TOC Heading", PARA.tocTitle, CHAR.tocTitle],
  ["PARA", "차례 1", "TOC 1", PARA.toc1, CHAR.toc],
  ["PARA", "차례 2", "TOC 2", PARA.toc1 + 1, CHAR.toc],
  ["PARA", "차례 3", "TOC 3", PARA.toc1 + 2, CHAR.toc],
  ["PARA", "캡션", "Caption", PARA.caption, CHAR.body],
];
const styles = () =>
  `<hh:styles itemCnt="${STYLES.length}">${STYLES.map(
    ([type, name, engName, para, char], id) =>
      `<hh:style id="${id}" type="${type}" name="${name}" engName="${engName}" paraPrIDRef="${para}" charPrIDRef="${char}" nextStyleIDRef="${type === "CHAR" ? 0 : id}" langID="1042" lockForm="0"/>`
  ).join("")}</hh:styles>`;

// 개요 번호 모양 (1. 가. 1) 가) (1) (가) ① …)
const numberings = () => {
  const levels = [
    ["DIGIT", "^1."],
    ["HANGUL_SYLLABLE", "^2."],
    ["DIGIT", "^3)"],
    ["HANGUL_SYLLABLE", "^4)"],
    ["DIGIT", "(^5)"],
    ["HANGUL_SYLLABLE", "(^6)"],
    ["CIRCLED_DIGIT", "^7"],
  ];
  const heads = levels
    .map(
      ([format, text], index) =>
        `<hh:paraHead start="1" level="${index + 1}" align="LEFT" useInstWidth="1" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="${format}" charPrIDRef="4294967295" checkable="${index === 6 ? 1 : 0}">${text}</hh:paraHead>`
    )
    .join("");
  return `<hh:numberings itemCnt="1"><hh:numbering id="1" start="0">${heads}</hh:numbering></hh:numberings>`;
};

const headerXml = () =>
  `${DECL}<hh:head${XMLNS} version="1.5" secCnt="1"><hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/><hh:refList>` +
  fontfaces() +
  borderFills() +
  charProperties() +
  `<hh:tabProperties itemCnt="3"><hh:tabPr id="0" autoTabLeft="0" autoTabRight="0"/><hh:tabPr id="1" autoTabLeft="1" autoTabRight="0"/><hh:tabPr id="2" autoTabLeft="0" autoTabRight="1"/></hh:tabProperties>` +
  numberings() +
  paraProperties() +
  styles() +
  `</hh:refList><hh:compatibleDocument targetProgram="HWP201X"><hh:layoutCompatibility/></hh:compatibleDocument><hh:docOption><hh:linkinfo path="" pageInherit="0" footnoteInherit="0"/></hh:docOption><hh:trackchageConfig flags="56"/></hh:head>`;

/** 용지: A4 세로, 한글 기본 여백 (왼쪽·오른쪽 30mm, 위 20mm, 아래 15mm, 머리말·꼬리말 15mm) */
export const PAGE = { width: 59528, height: 84186, left: 8504, right: 8504, top: 5668, bottom: 4252, header: 4252, footer: 4252, gutter: 0 };

const secPr = (page = PAGE) => {
  const note = (place, length) =>
    `<hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/><hp:noteLine length="${length}" type="SOLID" width="0.12 mm" color="#000000"/><hp:noteSpacing betweenNotes="${place === "EACH_COLUMN" ? 283 : 0}" belowLine="567" aboveLine="850"/><hp:numbering type="CONTINUOUS" newNum="1"/><hp:placement place="${place}" beneathText="0"/>`;
  const pageBorder = (type) =>
    `<hp:pageBorderFill type="${type}" borderFillIDRef="1" textBorder="PAPER" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="1417" right="1417" top="1417" bottom="1417"/></hp:pageBorderFill>`;
  return (
    `<hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" tabStopVal="4000" tabStopUnit="HWPUNIT" outlineShapeIDRef="1" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0">` +
    `<hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/><hp:startNum pageStartsOn="BOTH" page="0" pic="0" tbl="0" equation="0"/>` +
    `<hp:visibility hideFirstHeader="0" hideFirstFooter="0" hideFirstMasterPage="0" border="SHOW_ALL" fill="SHOW_ALL" hideFirstPageNum="0" hideFirstEmptyLine="0" showLineNumber="0"/>` +
    `<hp:lineNumberShape restartType="0" countBy="0" distance="0" startNumber="0"/>` +
    `<hp:pagePr landscape="WIDELY" width="${page.width}" height="${page.height}" gutterType="LEFT_ONLY"><hp:margin header="${page.header}" footer="${page.footer}" gutter="${page.gutter}" left="${page.left}" right="${page.right}" top="${page.top}" bottom="${page.bottom}"/></hp:pagePr>` +
    `<hp:footNotePr>${note("EACH_COLUMN", -1)}</hp:footNotePr><hp:endNotePr>${note("END_OF_DOCUMENT", 14692344)}</hp:endNotePr>` +
    pageBorder("BOTH") +
    pageBorder("EVEN") +
    pageBorder("ODD") +
    `</hp:secPr>`
  );
};

const sectionXml = () =>
  `${DECL}<hs:sec${XMLNS}><hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">` +
  `<hp:run charPrIDRef="0">${secPr()}<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl></hp:run>` +
  `<hp:run charPrIDRef="0"><hp:t/></hp:run></hp:p></hs:sec>`;

const escape = (text) => String(text).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);

const contentHpf = ({ title = "", creator = "" } = {}) => {
  const now = new Date();
  const iso = now.toISOString().replace(/\.\d+Z$/, "Z");
  return (
    `${DECL}<opf:package${XMLNS} version="" unique-identifier="" id=""><opf:metadata>` +
    (title ? `<opf:title>${escape(title)}</opf:title>` : "<opf:title/>") +
    `<opf:language>ko</opf:language><opf:meta name="creator" content="text">${escape(creator)}</opf:meta><opf:meta name="subject" content="text"/><opf:meta name="description" content="text"/>` +
    `<opf:meta name="lastsaveby" content="text">${escape(creator)}</opf:meta><opf:meta name="CreatedDate" content="text">${iso}</opf:meta><opf:meta name="ModifiedDate" content="text">${iso}</opf:meta>` +
    `<opf:meta name="keyword" content="text"/></opf:metadata>` +
    `<opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/><opf:item id="settings" href="settings.xml" media-type="application/xml"/></opf:manifest>` +
    `<opf:spine><opf:itemref idref="header" linear="yes"/><opf:itemref idref="section0" linear="yes"/></opf:spine></opf:package>`
  );
};

const CONTAINER =
  `${DECL}<ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:hpf="${NS.hpf}"><ocf:rootfiles>` +
  `<ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/><ocf:rootfile full-path="Preview/PrvText.txt" media-type="text/plain"/>` +
  `<ocf:rootfile full-path="META-INF/container.rdf" media-type="application/rdf+xml"/></ocf:rootfiles></ocf:container>`;

const RDF_PKG = "http://www.hancom.co.kr/hwpml/2016/meta/pkg#";
const CONTAINER_RDF =
  `${DECL}<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">` +
  `<rdf:Description rdf:about=""><ns0:hasPart xmlns:ns0="${RDF_PKG}" rdf:resource="Contents/header.xml"/></rdf:Description>` +
  `<rdf:Description rdf:about="Contents/header.xml"><rdf:type rdf:resource="${RDF_PKG}HeaderFile"/></rdf:Description>` +
  `<rdf:Description rdf:about=""><ns0:hasPart xmlns:ns0="${RDF_PKG}" rdf:resource="Contents/section0.xml"/></rdf:Description>` +
  `<rdf:Description rdf:about="Contents/section0.xml"><rdf:type rdf:resource="${RDF_PKG}SectionFile"/></rdf:Description>` +
  `<rdf:Description rdf:about=""><rdf:type rdf:resource="${RDF_PKG}Document"/></rdf:Description></rdf:RDF>`;

const MANIFEST = `${DECL}<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>`;
const SETTINGS = `${DECL}<ha:HWPApplicationSetting xmlns:ha="${NS.ha}" xmlns:config="${NS.config}"><ha:CaretPosition listIDRef="0" paraIDRef="0" pos="0"/></ha:HWPApplicationSetting>`;
const versionXml = (appVersion) =>
  `${DECL}<hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="1" buildNumber="0" os="1" xmlVersion="1.5" application="wedocs" appVersion="${escape(appVersion)}"/>`;

/**
 * 빈 HWPX 문서
 * @param {{ title?: string, creator?: string, appVersion?: string }} [options]
 */
export const createBlankDocument = ({ title = "", creator = "", appVersion = "0.1.0" } = {}) => {
  const encoder = new TextEncoder();
  const files = new Map([
    ["mimetype", "application/hwp+zip"],
    ["version.xml", versionXml(appVersion)],
    ["Contents/header.xml", headerXml()],
    ["Contents/section0.xml", sectionXml()],
    ["Preview/PrvText.txt", ""],
    ["settings.xml", SETTINGS],
    ["META-INF/container.rdf", CONTAINER_RDF],
    ["Contents/content.hpf", contentHpf({ title, creator })],
    ["META-INF/container.xml", CONTAINER],
    ["META-INF/manifest.xml", MANIFEST],
  ]);
  const doc = new HwpxDocument();
  for (const [name, text] of files) doc.files.set(name, encoder.encode(text));
  // 한 번 묶었다 다시 읽어 load()와 똑같은 상태로 만든다
  return HwpxDocument.load(doc.toBytes({ touch: false }));
};
