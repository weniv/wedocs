// DOCX 스타일·글자 모양·문단 모양. 화면·명령에는 HWPX header(hwpx/header.js)와 같은 모양으로 내준다.
//
// Word는 글자 모양을 토막(w:r)마다 w:rPr로 직접 적고, 스타일은 이름(styleId)으로 가리킨다. 실제 모양은 차례로 겹쳐 정한다:
//   문서 기본값(docDefaults) → 표 스타일 → 문단 스타일(basedOn 따라) → 글자 스타일(w:rStyle) → 직접 모양(w:rPr)
// 편집기는 HWPX처럼 글자 모양을 번호(cp)로 다루므로, 여기서 (문단 스타일·표 스타일, 직접 모양) 짝마다 번호를 매긴다.
// 같은 짝은 같은 번호다. 문단 모양(pp)도 (문단 스타일·표 스타일, 직접 w:pPr) 짝마다 번호를 매긴다.
//   charPr(번호) → 겹친 결과(화면·도구 막대·AI가 쓰기 좋은 값), ensureCharPr(번호, 바꿀 것) → 직접 모양을 고친 짝의 번호
//   runProps(번호) → 저장할 때 토막에 쓸 직접 w:rPr, paragraphProps(문단 번호, 빈 문단 글자 번호) → 문단의 w:pPr
// 길이는 HWPX처럼 HWPUNIT(1/100 pt)로 내준다. Word는 twip(1/20 pt)을 쓴다: HWPUNIT = twip × 5.
import { child, cloneNode, elements, serializeNode } from "../common/xml.js";

export const TWIP = 5; // HWPUNIT / twip

const val = (el, name = "w:val") => (el ? el.attrs[name] : undefined);
const num = (value, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};
/** 켜고 끄는 값 (w:b 등): val이 없으면 켬 */
export const onOff = (el) => !!el && !["0", "false", "off", "none"].includes(String(el.attrs["w:val"] ?? "true").toLowerCase());

// 요소 순서 (ECMA-376 CT_RPr, CT_PPr, CT_TcPr). Word는 순서가 어긋나면 파일이 망가졌다고 본다.
export const RPR_ORDER = ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "dstrike", "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing", "w", "kern", "position", "sz", "szCs", "highlight", "u", "effect", "bdr", "shd", "fitText", "vertAlign", "rtl", "cs", "em", "lang", "eastAsianLayout", "specVanish", "oMath"];
export const PPR_ORDER = ["pStyle", "keepNext", "keepLines", "pageBreakBefore", "framePr", "widowControl", "numPr", "suppressLineNumbers", "pBdr", "shd", "tabs", "suppressAutoHyphens", "kinsoku", "wordWrap", "overflowPunct", "topLinePunct", "autoSpaceDE", "autoSpaceDN", "bidi", "adjustRightInd", "snapToGrid", "spacing", "ind", "contextualSpacing", "mirrorIndents", "suppressOverlap", "jc", "textDirection", "textAlignment", "textboxTightWrap", "outlineLvl", "divId", "cnfStyle", "rPr", "sectPr"];
export const TCPR_ORDER = ["cnfStyle", "tcW", "gridSpan", "hMerge", "vMerge", "tcBorders", "shd", "noWrap", "tcMar", "textDirection", "tcFitText", "vAlign", "hideMark", "headers", "cellIns", "cellDel", "cellMerge"];

/** 순서 목록에서의 자리. w:로 시작하지 않는 것(w14: 등)과 모르는 것은 끝, 바뀐 내용 기록(*PrChange)은 맨 끝 */
const rankOf = (order, name) => {
  if (/PrChange$/.test(name)) return 10_000;
  if (!name.startsWith("w:")) return 5_000;
  const index = order.indexOf(name.slice(2));
  return index < 0 ? 5_000 : index;
};

/**
 * 요소 안에 자식(w:이름)을 순서에 맞춰 넣거나(attrs) 바꾸거나 뺀다(attrs === null).
 * @param {{ replace?: boolean }} options replace: 있는 요소의 속성을 attrs로 바꾼다 (기본은 더한다)
 */
export const setChild = (node, name, order, attrs, { replace = false } = {}) => {
  const full = `w:${name}`;
  const index = node.children.findIndex((item) => item.name === full);
  if (attrs === null) {
    if (index >= 0) node.children.splice(index, 1);
    return null;
  }
  if (index >= 0) {
    const current = node.children[index];
    current.attrs = replace ? { ...attrs } : { ...current.attrs, ...attrs };
    return current;
  }
  const created = { name: full, attrs: { ...attrs }, children: [] };
  const rank = rankOf(order, full);
  let at = node.children.length;
  for (let i = 0; i < node.children.length; i += 1) {
    const other = node.children[i];
    if (typeof other === "string" || !other.name) continue;
    if (rankOf(order, other.name) > rank) {
      at = i;
      break;
    }
  }
  node.children.splice(at, 0, created);
  return created;
};

/** 이미 있는 요소(el)를 순서에 맞는 자리에 넣는다 (같은 이름이 있으면 바꾼다) */
export const placeChild = (node, el, order) => {
  const index = node.children.findIndex((item) => item.name === el.name);
  if (index >= 0) {
    node.children[index] = el;
    return el;
  }
  const rank = rankOf(order, el.name);
  let at = node.children.length;
  for (let i = 0; i < node.children.length; i += 1) {
    const other = node.children[i];
    if (typeof other !== "string" && other.name && rankOf(order, other.name) > rank) {
      at = i;
      break;
    }
  }
  node.children.splice(at, 0, el);
  return el;
};

/** 내장 스타일의 한국어 이름 (Word 한국어판 화면 이름) */
const KOREAN_NAMES = {
  Normal: "표준",
  Title: "제목",
  Subtitle: "부제",
  "List Paragraph": "목록 단락",
  "List Bullet": "글머리 기호",
  "List Number": "번호 매기기",
  "List Bullet 2": "글머리 기호 2",
  "List Number 2": "번호 매기기 2",
  Quote: "인용",
  "Intense Quote": "강한 인용",
  "No Spacing": "간격 없음",
  caption: "캡션",
  "TOC Heading": "목차 제목",
  header: "머리글",
  footer: "바닥글",
  "footnote text": "각주 텍스트",
  "endnote text": "미주 텍스트",
  "Body Text": "본문",
  "Plain Text": "일반 텍스트",
  "Normal (Web)": "표준 (웹)",
  "Table Grid": "표 구분선",
  "Normal Table": "표준 표",
  "No List": "목록 없음",
  "Default Paragraph Font": "기본 단락 글꼴",
  Hyperlink: "하이퍼링크",
  Strong: "굵게",
  Emphasis: "강조",
  "Placeholder Text": "개체 틀 텍스트",
};
const koreanName = (name) => {
  if (!name) return "";
  if (KOREAN_NAMES[name]) return KOREAN_NAMES[name];
  const heading = /^heading (\d)$/i.exec(name);
  if (heading) return `제목 ${heading[1]}`;
  const toc = /^toc (\d)$/i.exec(name);
  if (toc) return `목차 ${toc[1]}`;
  return name;
};

const TYPE_NAMES = { paragraph: "PARA", character: "CHAR", table: "TABLE", numbering: "NUMBERING" };

// ── 겹쳐 정하기 ──────────────────────────────────────────────────────

const FONT_SLOTS = ["ascii", "hAnsi", "eastAsia", "cs"];
const themeAttrOf = (slot) => (slot === "cs" ? "w:cstheme" : `w:${slot}Theme`);

/** w:rPr 하나를 props에 겹친다 (뒤에 겹친 것이 이긴다) */
const applyRPr = (props, rPr) => {
  if (!rPr) return;
  for (const el of rPr.children) {
    if (typeof el === "string" || !el.name) continue;
    switch (el.name) {
      case "w:rFonts":
        for (const slot of FONT_SLOTS) {
          // 테마 글꼴이 이름보다 앞선다 (같은 요소 안에서)
          if (el.attrs[themeAttrOf(slot)]) props.fonts[slot] = { theme: el.attrs[themeAttrOf(slot)] };
          else if (el.attrs[`w:${slot}`]) props.fonts[slot] = { name: el.attrs[`w:${slot}`] };
        }
        break;
      case "w:b":
        props.bold = onOff(el);
        break;
      case "w:i":
        props.italic = onOff(el);
        break;
      case "w:strike":
        props.strike = onOff(el);
        break;
      case "w:dstrike":
        props.dstrike = onOff(el);
        break;
      case "w:caps":
        props.caps = onOff(el);
        break;
      case "w:smallCaps":
        props.smallCaps = onOff(el);
        break;
      case "w:outline":
        props.outline = onOff(el);
        break;
      case "w:shadow":
        props.shadow = onOff(el);
        break;
      case "w:emboss":
        props.emboss = onOff(el);
        break;
      case "w:imprint":
        props.imprint = onOff(el);
        break;
      case "w:vanish":
        props.vanish = onOff(el);
        break;
      case "w:color": {
        const value = val(el);
        props.color = value && value.toLowerCase() !== "auto" ? `#${value.toUpperCase()}` : null;
        break;
      }
      case "w:sz":
        if (val(el) !== undefined) props.size = num(val(el), 20) / 2;
        break;
      case "w:spacing":
        props.spacing = num(val(el));
        break;
      case "w:w":
        props.scale = num(val(el), 100);
        break;
      case "w:position":
        props.position = num(val(el));
        break;
      case "w:highlight": {
        const value = val(el);
        props.highlight = value && value !== "none" ? value : null;
        break;
      }
      case "w:shd": {
        const fill = el.attrs["w:fill"];
        props.shade = fill && fill.toLowerCase() !== "auto" ? `#${fill.toUpperCase()}` : null;
        break;
      }
      case "w:u": {
        const value = val(el) || "single";
        props.underline = value === "none" ? null : { val: value, color: el.attrs["w:color"] && el.attrs["w:color"] !== "auto" ? `#${el.attrs["w:color"].toUpperCase()}` : null };
        break;
      }
      case "w:vertAlign":
        props.vertAlign = val(el) || "baseline";
        break;
      default:
    }
  }
};

const JC = { left: "LEFT", start: "LEFT", center: "CENTER", right: "RIGHT", end: "RIGHT", both: "JUSTIFY", distribute: "DISTRIBUTE", lowKashida: "JUSTIFY", mediumKashida: "JUSTIFY", highKashida: "JUSTIFY", thaiDistribute: "DISTRIBUTE" };

/** w:pPr 하나를 props에 겹친다 */
const applyPPr = (props, pPr) => {
  if (!pPr) return;
  for (const el of pPr.children) {
    if (typeof el === "string" || !el.name) continue;
    switch (el.name) {
      case "w:jc":
        if (JC[val(el)]) props.align = JC[val(el)];
        break;
      case "w:ind": {
        const a = el.attrs;
        const pick = (...names) => names.map((name) => a[`w:${name}`]).find((value) => value !== undefined);
        // 같은 w:ind 안에서는 글자 단위(…Chars)가 twip보다 앞선다. 한쪽만 적힌 w:ind는 앞에 겹친 글자 단위를 지운다
        const left = pick("left", "start");
        const leftChars = pick("leftChars", "startChars");
        if (left !== undefined || leftChars !== undefined) {
          props.ind.left = num(left);
          props.ind.leftChars = num(leftChars);
        }
        const right = pick("right", "end");
        const rightChars = pick("rightChars", "endChars");
        if (right !== undefined || rightChars !== undefined) {
          props.ind.right = num(right);
          props.ind.rightChars = num(rightChars);
        }
        // 첫 줄 들여쓰기와 내어쓰기는 함께 쓰지 않는다: 뒤에 겹친 쪽이 앞의 것을 지운다
        if (a["w:hanging"] !== undefined || a["w:hangingChars"] !== undefined) {
          props.ind.hanging = num(a["w:hanging"]);
          props.ind.hangingChars = num(a["w:hangingChars"]);
          props.ind.firstLine = 0;
          props.ind.firstLineChars = 0;
        } else if (a["w:firstLine"] !== undefined || a["w:firstLineChars"] !== undefined) {
          props.ind.firstLine = num(a["w:firstLine"]);
          props.ind.firstLineChars = num(a["w:firstLineChars"]);
          props.ind.hanging = 0;
          props.ind.hangingChars = 0;
        }
        break;
      }
      case "w:spacing": {
        const a = el.attrs;
        for (const key of ["before", "after", "line", "lineRule", "beforeLines", "afterLines", "beforeAutospacing", "afterAutospacing"]) {
          if (a[`w:${key}`] !== undefined) props.spacing[key] = a[`w:${key}`];
        }
        break;
      }
      case "w:keepNext":
        props.keepNext = onOff(el);
        break;
      case "w:keepLines":
        props.keepLines = onOff(el);
        break;
      case "w:widowControl":
        props.widowControl = onOff(el);
        break;
      case "w:wordWrap":
        props.wordWrap = onOff(el);
        break;
      case "w:overflowPunct":
        props.hangPunct = onOff(el);
        break;
      case "w:framePr":
        props.frame = el.attrs;
        break;
      case "w:autoSpaceDE":
        props.autoSpaceDE = onOff(el);
        break;
      case "w:autoSpaceDN":
        props.autoSpaceDN = onOff(el);
        break;
      case "w:pageBreakBefore":
        props.pageBreakBefore = onOff(el);
        break;
      case "w:contextualSpacing":
        props.contextual = onOff(el);
        break;
      case "w:tabs":
        // 탭 자리는 겹칠수록 더해진다. clear는 앞에 겹친 같은 자리를 지운다
        props.tabs = new Map(props.tabs);
        for (const tab of el.children) {
          if (typeof tab === "string" || tab.name !== "w:tab") continue;
          const at = num(tab.attrs["w:pos"]);
          if (val(tab) === "clear") props.tabs.delete(at);
          else if (val(tab) !== "bar") props.tabs.set(at, { type: val(tab) || "left", leader: tab.attrs["w:leader"] || "none" });
        }
        break;
      case "w:outlineLvl":
        props.outline = num(val(el), 9);
        break;
      case "w:numPr": {
        const numId = val(child(el, "w:numId"));
        const ilvl = val(child(el, "w:ilvl"));
        props.numPr = { numId: numId ?? props.numPr?.numId ?? null, ilvl: num(ilvl, props.numPr?.ilvl ?? 0) };
        break;
      }
      case "w:shd": {
        const fill = el.attrs["w:fill"];
        props.shade = fill && fill.toLowerCase() !== "auto" ? `#${fill.toUpperCase()}` : null;
        break;
      }
      case "w:pBdr":
        for (const side of ["top", "bottom", "left", "right"]) {
          const border = child(el, `w:${side}`) || (side === "left" ? child(el, "w:start") : side === "right" ? child(el, "w:end") : null);
          // w:space: 글과 테두리 사이 (pt). Word는 문단 위·아래 간격을 테두리 바깥에 둔다 (화면 css.js)
          if (border) props.borders[side] = { ...parseBorder(border), space: num(border.attrs["w:space"], 0) };
        }
        break;
      default:
    }
  }
};

// ── 테두리 ───────────────────────────────────────────────────────────

const BORDER_TYPES = {
  nil: "NONE",
  none: "NONE",
  single: "SOLID",
  thick: "SOLID",
  dotted: "DOT",
  dashed: "DASH",
  dashSmallGap: "DASH",
  dotDash: "DASH_DOT",
  dotDotDash: "DASH_DOT_DOT",
  double: "DOUBLE_SLIM",
  triple: "DOUBLE_SLIM",
  thinThickSmallGap: "DOUBLE_SLIM",
  thickThinSmallGap: "DOUBLE_SLIM",
  wave: "SOLID",
};
/** w:top 등 테두리 → { type, width: "0.12 mm", color } (HWPX borderFill과 같은 모양) */
export const parseBorder = (el) => {
  if (!el) return { type: "NONE", width: "0.1 mm", color: "#000000" };
  const type = BORDER_TYPES[val(el)] || (val(el) ? "SOLID" : "NONE");
  // sz: 1/8 pt
  const mm = (num(el.attrs["w:sz"], 4) / 8) * 0.3528;
  const color = el.attrs["w:color"] && el.attrs["w:color"] !== "auto" ? `#${el.attrs["w:color"].toUpperCase()}` : "#000000";
  return { type, width: `${Math.round(mm * 100) / 100} mm`, color };
};
/** { type, width, color } → w:sz (1/8 pt) */
export const borderSize = (width) => Math.max(2, Math.round(((parseFloat(String(width)) || 0.12) / 0.3528) * 8));
const BORDER_VALUES = { SOLID: "single", DOT: "dotted", DASH: "dashed", DASH_DOT: "dotDash", DASH_DOT_DOT: "dotDotDash", DOUBLE_SLIM: "double" };
/** { type, width, color } → w:top 등의 속성 */
export const borderAttrs = (side) =>
  !side || side.type === "NONE"
    ? { "w:val": "nil" }
    : { "w:val": BORDER_VALUES[side.type] || "single", "w:sz": String(borderSize(side.width)), "w:space": "0", "w:color": (side.color || "#000000").replace(/^#/, "").toUpperCase() === "000000" ? "auto" : (side.color || "").replace(/^#/, "").toUpperCase() };

/** 표 스타일·표의 w:tblBorders → { top, bottom, left, right, insideH, insideV } (없는 쪽은 빠진다) */
export const parseTableBorders = (tblBorders) => {
  const result = {};
  if (!tblBorders) return result;
  for (const [side, names] of Object.entries({ top: ["top"], bottom: ["bottom"], left: ["left", "start"], right: ["right", "end"], insideH: ["insideH"], insideV: ["insideV"] })) {
    const el = names.map((name) => child(tblBorders, `w:${name}`)).find(Boolean);
    if (el) result[side] = parseBorder(el);
  }
  return result;
};

/** w:tblCellMar·w:tcMar → { top, bottom, left, right } (twip, 없는 쪽은 빠진다) */
export const parseMargins = (el) => {
  const result = {};
  for (const [side, names] of Object.entries({ top: ["top"], bottom: ["bottom"], left: ["left", "start"], right: ["right", "end"] })) {
    const item = names.map((name) => child(el, `w:${name}`)).find(Boolean);
    if (item && (item.attrs["w:type"] || "dxa") === "dxa") result[side] = num(item.attrs["w:w"]);
  }
  return result;
};

// ── 테마 글꼴 ────────────────────────────────────────────────────────

const readTheme = (doc) => {
  const path = doc.relatedPath?.("http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme");
  const xml = path ? doc.part(path) : null;
  const scheme = xml ? findDeep(xml.root, "a:fontScheme") : null;
  const read = (name) => {
    const font = child(scheme, name);
    const face = (tag) => child(font, tag)?.attrs.typeface || "";
    const script = (code) => elements(font, "a:font").find((item) => item.attrs.script === code)?.attrs.typeface || "";
    return { latin: face("a:latin"), ea: face("a:ea") || script("Hang") || script("Jpan") || script("Hans"), cs: face("a:cs"), hang: script("Hang") };
  };
  return { major: read("a:majorFont"), minor: read("a:minorFont") };
};

const findDeep = (node, name) => {
  if (!node || typeof node === "string" || !node.name) return null;
  if (node.name === name) return node;
  for (const item of node.children) {
    const found = findDeep(item, name);
    if (found) return found;
  }
  return null;
};

const FALLBACK_LATIN = "Calibri";
const FALLBACK_HANGUL = "맑은 고딕";

// ── 문서 스타일 ──────────────────────────────────────────────────────

/**
 * @param {import("./package.js").DocxDocument} doc
 */
export const createDocxStyles = (doc, previous = null) => {
  const stylesXml = doc.relatedPart?.("styles") || null;
  const root = stylesXml?.root || null;
  const theme = readTheme(doc);
  const compat = child(doc.peekRelated?.("settings")?.root, "w:compat");
  // 호환 모드 (적지 않으면 Word 2007 방식). Word 2013부터의 방식(15)은 문장 부호를 여백으로 내밀지 않고, 표의 테두리를 여백에 맞춘다
  const oldLayout = !elements(compat, "w:compatSetting").some((el) => el.attrs["w:name"] === "compatibilityMode" && Number(el.attrs["w:val"]) >= 15);
  const defaults = {
    rPr: child(child(child(root, "w:docDefaults"), "w:rPrDefault"), "w:rPr"),
    pPr: child(child(child(root, "w:docDefaults"), "w:pPrDefault"), "w:pPr"),
  };
  let version = 0;

  // 스타일 목록 (번호는 styles.xml에 적힌 차례)
  const list = elements(root, "w:style").map((el, index) => ({
    index,
    el,
    id: el.attrs["w:styleId"] || "",
    type: el.attrs["w:type"] || "paragraph",
    name: val(child(el, "w:name")) || el.attrs["w:styleId"] || "",
    basedOn: val(child(el, "w:basedOn")) || null,
    next: val(child(el, "w:next")) || null,
    isDefault: onOff({ attrs: { "w:val": el.attrs["w:default"] ?? "0" } }),
    hidden: !!child(el, "w:semiHidden") || !!child(el, "w:hidden"),
    pPr: child(el, "w:pPr"),
    rPr: child(el, "w:rPr"),
    tblPr: child(el, "w:tblPr"),
    tcPr: child(el, "w:tcPr"),
  }));
  const byId = new Map(list.map((style) => [style.id, style]));
  const defaultOf = (type) => list.find((style) => style.type === type && style.isDefault)?.id || null;
  const defaultParagraph = defaultOf("paragraph");
  const defaultCharacter = defaultOf("character");
  const defaultTable = defaultOf("table");

  /** basedOn을 따라 맨 위 스타일부터 차례로 */
  const chainOf = (id) => {
    const chain = [];
    const seen = new Set();
    let style = id ? byId.get(id) : null;
    while (style && !seen.has(style.id)) {
      chain.unshift(style);
      seen.add(style.id);
      style = style.basedOn ? byId.get(style.basedOn) : null;
    }
    return chain;
  };

  // 본문에서 쓰는 문단 스타일 (도구 막대에 숨긴 스타일도 보이게)
  let used = null;
  const usedStyles = () => {
    if (used) return used;
    used = new Set();
    const visit = (node) => {
      if (!node || typeof node === "string" || !node.name) return;
      if (node.name === "w:pStyle" && node.attrs["w:val"]) used.add(node.attrs["w:val"]);
      for (const item of node.children) visit(item);
    };
    visit(doc.body);
    return used;
  };

  // ── 짝 번호 ──
  // 맥락(ctx): { pStyle, tblStyle } — 문단 스타일(없으면 기본 문단 스타일)과 그 문단을 품은 표의 스타일
  const contextKey = (ctx) => `${ctx?.pStyle || ""}\u0001${ctx?.tblStyle || ""}`;
  const normalizeContext = (ctx = {}) => ({ pStyle: ctx.pStyle && byId.has(ctx.pStyle) ? ctx.pStyle : defaultParagraph, tblStyle: ctx.tblStyle || null });
  const isEmpty = (el) => !el || !el.children.some((item) => typeof item !== "string" && item.name);

  const chars = []; // { ctx, rPr }
  const charKeys = new Map();
  const paras = []; // { ctx, pPr }
  const paraKeys = new Map();
  const fills = []; // { left, right, top, bottom, fill }
  const fillKeys = new Map();
  const parsedChars = new Map();
  const parsedParas = new Map();

  const cleanRPr = (rPr) => {
    if (isEmpty(rPr)) return null;
    const copy = cloneNode(rPr);
    copy.attrs = {};
    copy.children = copy.children.filter((item) => typeof item !== "string");
    return copy;
  };
  /** 문단의 직접 모양: pStyle(맥락으로 따로 든다)·rPr(문단 기호 글자 모양)·sectPr(구역)은 뺀다 */
  const cleanPPr = (pPr) => {
    if (!pPr) return null;
    const copy = cloneNode(pPr);
    copy.attrs = {};
    copy.children = copy.children.filter((item) => typeof item !== "string" && !["w:pStyle", "w:rPr", "w:sectPr"].includes(item.name));
    return isEmpty(copy) ? null : copy;
  };

  const internChar = (ctx, rPr) => {
    const context = normalizeContext(ctx);
    const clean = cleanRPr(rPr);
    const key = `${contextKey(context)}\u0002${clean ? serializeNode(clean) : ""}`;
    if (charKeys.has(key)) return charKeys.get(key);
    chars.push({ ctx: context, rPr: clean });
    const id = String(chars.length - 1);
    charKeys.set(key, id);
    version += 1;
    return id;
  };
  const internPara = (ctx, pPr, { clean = true } = {}) => {
    const context = normalizeContext(ctx);
    const direct = clean ? cleanPPr(pPr) : isEmpty(pPr) ? null : pPr;
    const key = `${contextKey(context)}\u0002${direct ? serializeNode(direct) : ""}`;
    if (paraKeys.has(key)) return paraKeys.get(key);
    paras.push({ ctx: context, pPr: direct });
    const id = String(paras.length - 1);
    paraKeys.set(key, id);
    version += 1;
    return id;
  };

  // 번호 0은 기본 맥락(기본 문단 스타일, 직접 모양 없음): 편집기가 새로 만드는 문단·칸의 기본값이 "0"이다
  internChar({}, null);
  internPara({}, null);

  // ── 겹친 결과 ──

  const themeFont = (name) => {
    const scheme = /^major/i.test(name) ? theme.major : theme.minor;
    if (/HAnsi$/i.test(name)) return scheme.latin;
    if (/EastAsia$/i.test(name)) return scheme.ea || scheme.hang || scheme.latin;
    if (/Bidi$/i.test(name)) return scheme.cs || scheme.latin;
    return scheme.latin;
  };
  const fontName = (slot) => (slot ? (slot.theme ? themeFont(slot.theme) : slot.name) : null) || null;

  /** 직접 모양을 빼고 겹친 글자 모양 (스타일까지) */
  const inheritedCharProps = (ctx, rStyle) => {
    const props = { fonts: {} };
    applyRPr(props, defaults.rPr);
    if (ctx.tblStyle) for (const style of chainOf(ctx.tblStyle)) applyRPr(props, style.rPr);
    for (const style of chainOf(ctx.pStyle)) applyRPr(props, style.rPr);
    for (const style of chainOf(rStyle || defaultCharacter)) applyRPr(props, style.rPr);
    return props;
  };
  const charProps = ({ ctx, rPr }) => {
    const props = inheritedCharProps(ctx, val(child(rPr, "w:rStyle")));
    applyRPr(props, rPr);
    return props;
  };

  const HIGHLIGHTS = {
    yellow: "#FFFF00",
    green: "#00FF00",
    cyan: "#00FFFF",
    magenta: "#FF00FF",
    blue: "#0000FF",
    red: "#FF0000",
    darkBlue: "#000080",
    darkCyan: "#008080",
    darkGreen: "#008000",
    darkMagenta: "#800080",
    darkRed: "#800000",
    darkYellow: "#808000",
    darkGray: "#808080",
    lightGray: "#C0C0C0",
    black: "#000000",
    white: "#FFFFFF",
  };

  const describeChar = (id, props) => {
    const size = props.size ?? 10;
    const latin = fontName(props.fonts.ascii) || fontName(props.fonts.hAnsi) || FALLBACK_LATIN;
    const hangul = fontName(props.fonts.eastAsia) || latin || FALLBACK_HANGUL;
    const scale = props.scale || 100;
    return {
      id: Number(id),
      size,
      height: Math.round(size * 100),
      textColor: props.color || "#000000",
      shadeColor: (props.highlight && HIGHLIGHTS[props.highlight]) || props.shade || null,
      bold: !!props.bold,
      italic: !!props.italic,
      underline: props.underline ? { type: "BOTTOM", shape: props.underline.val, color: props.underline.color } : null,
      strike: props.strike || props.dstrike ? { shape: props.dstrike ? "DOUBLE" : "SOLID" } : null,
      supscript: props.vertAlign === "superscript",
      subscript: props.vertAlign === "subscript",
      outline: !!props.outline,
      shadow: !!props.shadow,
      emboss: !!props.emboss,
      engrave: !!props.imprint,
      caps: !!props.caps,
      smallCaps: !!props.smallCaps,
      hidden: !!props.vanish,
      letterSpacing: (props.spacing || 0) / 20,
      raise: (props.position || 0) / 2,
      fonts: { hangul, latin },
      // HWPX 모양과 같은 이름 (자간·장평을 쓰는 곳)
      spacing: { hangul: 0 },
      ratio: { hangul: scale },
      scale,
    };
  };

  const charPr = (id) => {
    const key = String(id);
    if (!parsedChars.has(key)) {
      const entry = chars[Number(key)];
      parsedChars.set(key, entry ? describeChar(key, charProps(entry)) : null);
    }
    return parsedChars.get(key);
  };

  /** 문단 모양을 겹친다 (번호 매기기 수준의 들여쓰기는 스타일 다음, 직접 모양 앞) */
  const paraProps = ({ ctx, pPr }) => {
    const props = { ind: {}, spacing: {}, borders: {} };
    applyPPr(props, defaults.pPr);
    if (ctx.tblStyle) for (const style of chainOf(ctx.tblStyle)) applyPPr(props, style.pPr);
    for (const style of chainOf(ctx.pStyle)) applyPPr(props, style.pPr);
    const direct = child(pPr, "w:numPr");
    const numId = direct ? val(child(direct, "w:numId")) ?? props.numPr?.numId : props.numPr?.numId;
    const ilvl = direct && child(direct, "w:ilvl") ? num(val(child(direct, "w:ilvl"))) : props.numPr?.ilvl ?? 0;
    if (numId && numId !== "0") {
      const level = doc.numbering?.level(numId, ilvl);
      if (level?.pPr) applyPPr(props, level.pPr);
    }
    applyPPr(props, pPr);
    props.numPr = numId && numId !== "0" ? { numId: String(numId), ilvl } : null;
    return props;
  };

  const describePara = (id, entry) => {
    const props = paraProps(entry);
    // 글자 단위(…Chars, 1/100 글자)는 그 문단 글자 크기로 바꾼다
    const charTwips = (inheritedCharProps(entry.ctx, null).size ?? 10) * 20;
    const ind = props.ind;
    const twipsOf = (twips, chars) => (chars ? (chars / 100) * charTwips : twips || 0);
    const left = twipsOf(ind.left, ind.leftChars);
    const right = twipsOf(ind.right, ind.rightChars);
    const hanging = twipsOf(ind.hanging, ind.hangingChars);
    const firstLine = twipsOf(ind.firstLine, ind.firstLineChars);
    const sp = props.spacing;
    const lineTwips = 240;
    const before = sp.beforeAutospacing && onOff({ attrs: { "w:val": sp.beforeAutospacing } }) ? 280 : sp.beforeLines ? (num(sp.beforeLines) / 100) * lineTwips : num(sp.before);
    const after = sp.afterAutospacing && onOff({ attrs: { "w:val": sp.afterAutospacing } }) ? 280 : sp.afterLines ? (num(sp.afterLines) / 100) * lineTwips : num(sp.after);
    const rule = sp.lineRule || "auto";
    const line = sp.line !== undefined ? num(sp.line, 240) : null;
    const lineSpacing =
      line === null
        ? { type: "PERCENT", value: 100 }
        : rule === "exact"
          ? { type: "FIXED", value: Math.abs(line) * TWIP }
          : rule === "atLeast"
            ? { type: "AT_LEAST", value: line * TWIP }
            : { type: "PERCENT", value: Math.round((line / 240) * 100) };
    const outline = props.outline !== undefined && props.outline < 9 ? props.outline : null;
    return {
      id: Number(id),
      styleId: entry.ctx.pStyle,
      align: props.align || "LEFT",
      indent: (hanging ? -hanging : firstLine) * TWIP,
      left: left * TWIP,
      right: right * TWIP,
      prev: before * TWIP,
      next: after * TWIP,
      lineSpacing,
      keepWithNext: !!props.keepNext,
      keepLines: !!props.keepLines,
      // 스타일 어디에도 적지 않으면 켜진 것이다 (Word의 '단락의 첫 줄/마지막 줄 분리 방지')
      widowControl: props.widowControl !== false,
      // 한글과 영문(DE)·숫자(DN) 사이의 자동 간격. 적지 않으면 켜진 것이고, 한국어 Word의 기본 스타일은 꺼 둔다
      autoSpace: { latin: props.autoSpaceDE !== false, digit: props.autoSpaceDN !== false },
      // 한글 낱말 가운데서도 줄을 바꾼다 (Word의 '한글 단어 잘림 허용'. 한국어 Word의 기본 스타일이 켜 둔다)
      breakWords: props.wordWrap === false,
      // 줄 끝의 문장 부호 하나가 넘치면 여백으로 내민다 (끄지 않으면 켜진 것. 호환 모드 14 이하에서만 한다)
      hangPunct: oldLayout && props.hangPunct !== false,
      // 틀(w:framePr): 옛 방식으로 넣은 쪽 번호처럼 글 흐름 밖에 놓은 문단
      frame: props.frame || null,
      pageBreakBefore: !!props.pageBreakBefore,
      contextual: !!props.contextual,
      // 탭 자리 (문단이 놓인 단의 왼쪽 끝에서, HWPUNIT)
      tabs: [...(props.tabs || [])].map(([at, tab]) => ({ pos: at * TWIP, ...tab })).sort((a, b) => a.pos - b.pos),
      numbering: props.numPr,
      outlineLevel: outline,
      heading: { type: props.numPr ? "NUMBER" : outline !== null ? "OUTLINE" : "NONE", idRef: 0, level: outline ?? props.numPr?.ilvl ?? 0 },
      shade: props.shade || null,
      borders: props.borders,
    };
  };

  const paraPr = (id) => {
    const key = String(id);
    if (!parsedParas.has(key)) {
      const entry = paras[Number(key)];
      parsedParas.set(key, entry ? describePara(key, entry) : null);
    }
    return parsedParas.get(key);
  };

  // ── 고친 모양 만들기 ──

  const toggles = { bold: "b", italic: "i", strike: "strike" };

  /**
   * 바탕 글자 모양(번호)의 직접 모양을 고친 짝의 번호.
   * @param {{ bold?, italic?, underline?, strike?, size?, color?, font?, shade?, supscript?, subscript? }} patch
   */
  const ensureCharPr = (baseId, patch = {}) => {
    const base = chars[Number(baseId)] || chars[Number(internChar({}, null))];
    const rPr = base.rPr ? cloneNode(base.rPr) : { name: "w:rPr", attrs: {}, children: [] };
    const inherited = inheritedCharProps(base.ctx, val(child(rPr, "w:rStyle")));
    for (const [key, name] of Object.entries(toggles)) {
      if (patch[key] === undefined) continue;
      if (patch[key]) setChild(rPr, name, RPR_ORDER, {}, { replace: true });
      else if (inherited[key]) setChild(rPr, name, RPR_ORDER, { "w:val": "0" }, { replace: true });
      else setChild(rPr, name, RPR_ORDER, null);
      if (key === "bold") setChild(rPr, "bCs", RPR_ORDER, null);
      if (key === "italic") setChild(rPr, "iCs", RPR_ORDER, null);
      if (key === "strike") setChild(rPr, "dstrike", RPR_ORDER, null);
    }
    if (patch.underline !== undefined) {
      if (patch.underline) setChild(rPr, "u", RPR_ORDER, { "w:val": "single" }, { replace: true });
      else if (inherited.underline) setChild(rPr, "u", RPR_ORDER, { "w:val": "none" }, { replace: true });
      else setChild(rPr, "u", RPR_ORDER, null);
    }
    if (patch.size !== undefined) {
      const halfPoints = String(Math.max(1, Math.round(Number(patch.size) * 2)));
      setChild(rPr, "sz", RPR_ORDER, { "w:val": halfPoints }, { replace: true });
      setChild(rPr, "szCs", RPR_ORDER, { "w:val": halfPoints }, { replace: true });
    }
    if (patch.color !== undefined) {
      // themeColor가 있으면 Word는 val보다 그것을 쓴다 → 속성을 갈아 끼운다
      if (patch.color) setChild(rPr, "color", RPR_ORDER, { "w:val": String(patch.color).replace(/^#/, "").toUpperCase() }, { replace: true });
      else setChild(rPr, "color", RPR_ORDER, null);
    }
    if (patch.font) {
      const hint = child(rPr, "w:rFonts")?.attrs["w:hint"];
      const name = String(patch.font);
      setChild(rPr, "rFonts", RPR_ORDER, { "w:ascii": name, "w:eastAsia": name, "w:hAnsi": name, "w:cs": name, ...(hint ? { "w:hint": hint } : {}) }, { replace: true });
    }
    if (patch.shade !== undefined) {
      if (patch.shade) setChild(rPr, "shd", RPR_ORDER, { "w:val": "clear", "w:color": "auto", "w:fill": String(patch.shade).replace(/^#/, "").toUpperCase() }, { replace: true });
      else setChild(rPr, "shd", RPR_ORDER, null);
    }
    if (patch.supscript !== undefined || patch.subscript !== undefined) {
      const value = patch.supscript ? "superscript" : patch.subscript ? "subscript" : null;
      if (value) setChild(rPr, "vertAlign", RPR_ORDER, { "w:val": value }, { replace: true });
      else setChild(rPr, "vertAlign", RPR_ORDER, null);
    }
    return Number(internChar(base.ctx, rPr));
  };

  const ALIGN_VALUES = { LEFT: "left", CENTER: "center", RIGHT: "right", JUSTIFY: "both", DISTRIBUTE: "distribute", DISTRIBUTE_SPACE: "distribute" };

  /**
   * 바탕 문단 모양(번호)의 직접 모양을 고친 짝의 번호.
   * @param {{ align?, indent?, left?, right?, prev?, next?, lineSpacing? }} patch 여백은 HWPUNIT, lineSpacing은 %
   */
  const ensureParaPr = (baseId, patch = {}) => {
    const base = paras[Number(baseId)] || paras[Number(internPara({}, null))];
    const pPr = base.pPr ? cloneNode(base.pPr) : { name: "w:pPr", attrs: {}, children: [] };
    if (patch.align) setChild(pPr, "jc", PPR_ORDER, { "w:val": ALIGN_VALUES[patch.align] || "left" }, { replace: true });
    if (patch.pageBreakBefore !== undefined) setChild(pPr, "pageBreakBefore", PPR_ORDER, { "w:val": patch.pageBreakBefore ? "1" : "0" }, { replace: true });
    if (patch.numbering !== undefined) {
      if (patch.numbering) {
        const numPr = setChild(pPr, "numPr", PPR_ORDER, {}, { replace: true });
        numPr.children = [
          { name: "w:ilvl", attrs: { "w:val": String(patch.numbering.ilvl || 0) }, children: [] },
          { name: "w:numId", attrs: { "w:val": String(patch.numbering.numId) }, children: [] },
        ];
      } else setChild(pPr, "numPr", PPR_ORDER, null);
    }
    const twips = (value) => String(Math.round(Number(value) / TWIP));
    if (patch.left !== undefined || patch.right !== undefined || patch.indent !== undefined) {
      const ind = setChild(pPr, "ind", PPR_ORDER, {});
      const drop = (...names) => names.forEach((name) => delete ind.attrs[`w:${name}`]);
      if (patch.left !== undefined) {
        drop("leftChars", "startChars", "start");
        ind.attrs["w:left"] = twips(patch.left);
      }
      if (patch.right !== undefined) {
        drop("rightChars", "endChars", "end");
        ind.attrs["w:right"] = twips(patch.right);
      }
      if (patch.indent !== undefined) {
        drop("firstLine", "firstLineChars", "hanging", "hangingChars");
        if (Number(patch.indent) < 0) ind.attrs["w:hanging"] = twips(-Number(patch.indent));
        else ind.attrs["w:firstLine"] = twips(patch.indent);
      }
    }
    if (patch.prev !== undefined || patch.next !== undefined || patch.lineSpacing !== undefined) {
      const spacing = setChild(pPr, "spacing", PPR_ORDER, {});
      const drop = (...names) => names.forEach((name) => delete spacing.attrs[`w:${name}`]);
      if (patch.prev !== undefined) {
        drop("beforeLines", "beforeAutospacing");
        spacing.attrs["w:before"] = twips(patch.prev);
      }
      if (patch.next !== undefined) {
        drop("afterLines", "afterAutospacing");
        spacing.attrs["w:after"] = twips(patch.next);
      }
      if (patch.lineSpacing !== undefined) {
        spacing.attrs["w:line"] = String(Math.round(Number(patch.lineSpacing) * 2.4));
        spacing.attrs["w:lineRule"] = "auto";
      }
    }
    return Number(internPara(base.ctx, pPr, { clean: false }));
  };

  // ── 테두리·배경 (표 칸) ──

  /** spec: { left, right, top, bottom, fill, margins? } — margins는 칸 안 여백(twip) */
  const internFill = (spec) => {
    const key = JSON.stringify([spec.left, spec.right, spec.top, spec.bottom, spec.fill || null, spec.margins || null]);
    if (fillKeys.has(key)) return fillKeys.get(key);
    fills.push({ left: spec.left, right: spec.right, top: spec.top, bottom: spec.bottom, fill: spec.fill || null, margins: spec.margins || null, slash: false, backSlash: false });
    const id = fills.length - 1;
    fillKeys.set(key, id);
    version += 1;
    return id;
  };

  /**
   * 테두리·배경 번호 (HWPX ensureBorderFill과 같은 부름).
   * @param {{ border?: "SOLID"|"NONE", width?: string, color?: string, fill?: string|null }} spec
   */
  const ensureBorderFill = ({ border = "SOLID", width = "0.12 mm", color = "#000000", fill = null } = {}) => {
    const side = { type: border, width, color };
    return internFill({ left: side, right: side, top: side, bottom: side, fill });
  };

  /** baseId 테두리·배경에서 배경만 바꾼 번호 (네 변·칸 여백은 그대로). 셀 테두리/배경 창이 배경만 바꿀 때 */
  const ensureBorderFillLike = (baseId, { fill = null } = {}) => {
    const base = fills[Number(baseId)];
    if (!base) return ensureBorderFill({ fill });
    return internFill({ ...base, fill: fill || null });
  };

  // ── 저장할 때 ──

  /** 글자 모양 번호 → 토막에 쓸 직접 w:rPr (없으면 null) */
  const runProps = (id) => {
    const entry = chars[Number(id)];
    return entry?.rPr ? cloneNode(entry.rPr) : null;
  };

  /**
   * 문단의 w:pPr: 문단 스타일, 직접 모양, 문단 기호 글자 모양(빈 문단의 글자), 구역 설정 차례로.
   * @param {Element|null} sectPr
   */
  const paragraphProps = (paraId, emptyCharId, sectPr = null) => {
    const entry = paras[Number(paraId)] || paras[Number(internPara({}, null))];
    const pPr = entry.pPr ? cloneNode(entry.pPr) : { name: "w:pPr", attrs: {}, children: [] };
    const change = pPr.children.filter((item) => /PrChange$/.test(item.name || ""));
    pPr.children = pPr.children.filter((item) => !change.includes(item));
    if (entry.ctx.pStyle && entry.ctx.pStyle !== defaultParagraph) setChild(pPr, "pStyle", PPR_ORDER, { "w:val": entry.ctx.pStyle }, { replace: true });
    const markRPr = emptyCharId !== undefined && emptyCharId !== null ? runProps(emptyCharId) : null;
    if (markRPr) pPr.children.push(markRPr);
    if (sectPr) pPr.children.push(sectPr);
    pPr.children.push(...change);
    return pPr.children.length ? pPr : null;
  };

  /** 문단 모양 번호의 문단 스타일 id (styleId) */
  const paragraphStyleOf = (paraId) => paras[Number(paraId)]?.ctx.pStyle || defaultParagraph;
  const contextOfChar = (id) => chars[Number(id)]?.ctx || normalizeContext({});
  const contextOfPara = (id) => paras[Number(id)]?.ctx || normalizeContext({});

  /** 같은 직접 모양을 다른 맥락(문단 스타일)으로 옮긴 번호 */
  const moveChar = (id, ctx) => internChar(ctx, chars[Number(id)]?.rPr || null);
  const movePara = (id, ctx) => internPara(ctx, paras[Number(id)]?.pPr || null, { clean: false });

  // ── 스타일 목록 (도구 막대·AI) ──

  const describeStyle = (style) =>
    style && {
      id: style.index,
      styleId: style.id,
      type: TYPE_NAMES[style.type] || "OTHER",
      name: koreanName(style.name),
      engName: style.name,
      paraPr: style.type === "paragraph" ? Number(internPara({ pStyle: style.id }, null)) : 0,
      charPr: style.type === "paragraph" ? Number(internChar({ pStyle: style.id }, null)) : 0,
      next: byId.get(style.next)?.index ?? style.index,
      hidden: style.hidden && !usedStyles().has(style.id) && style.id !== defaultParagraph,
    };

  const fontNames = () => {
    const names = new Set();
    const tablePath = doc.relatedPath?.("http://schemas.openxmlformats.org/officeDocument/2006/relationships/fontTable");
    const table = tablePath ? doc.part(tablePath) : null;
    for (const font of elements(table?.root, "w:font")) if (font.attrs["w:name"]) names.add(font.attrs["w:name"]);
    for (const scheme of [theme.minor, theme.major]) for (const face of [scheme.latin, scheme.ea]) if (face) names.add(face);
    return [...names].filter((name) => !/^(Symbol|Wingdings|Webdings|MT Extra)/i.test(name));
  };

  // 현재 화면과 Undo가 가진 번호를 유지한다. XML을 다시 파싱한 순서로 번호를 새로 매기지 않는다.
  if (previous) {
    for (const entry of previous.chars) internChar(entry.ctx, entry.rPr);
    for (const entry of previous.paras) internPara(entry.ctx, entry.pPr ? cloneNode(entry.pPr) : null, { clean: false });
    for (const fill of previous.fills) internFill(structuredClone(fill));
    version = previous.version;
  }

  return {
    xml: stylesXml,
    cloneForDocument: (target) => createDocxStyles(target, { chars, paras, fills, version }),
    get version() {
      return version;
    },
    // 한국어 Word의 호환 설정: 한글과 맞닿은 빈칸을 한글 글자의 절반 너비로 (화면 css.js·spaces.js)
    oldLayout,
    balanceSpaces: onOff(child(compat, "w:balanceSingleByteDoubleByteWidth")),
    // ── HWPX header와 같은 부름 ──
    charPr,
    paraPr,
    borderFill: (id) => fills[Number(id)] || null,
    style: (id) => describeStyle(list[Number(id)]),
    styles: () => list.map(describeStyle),
    styleByName: (name) => describeStyle(list.find((style) => style.name === name || koreanName(style.name) === name || style.id === name)),
    charPrIds: () => chars.map((_entry, index) => index),
    paraPrIds: () => paras.map((_entry, index) => index),
    borderFillIds: () => fills.map((_entry, index) => index),
    fontNames,
    fontsOf: (look) => look.fonts,
    ensureCharPr,
    ensureParaPr,
    ensureBorderFill,
    ensureBorderFillLike,
    ensureFont: () => ({}),
    // ── DOCX ──
    charId: (ctx, rPr) => internChar(ctx, rPr),
    paraId: (ctx, pPr) => internPara(ctx, pPr),
    fillId: (spec) => internFill(spec),
    contextOfChar,
    contextOfPara,
    moveChar,
    movePara,
    runProps,
    paragraphProps,
    paragraphStyleOf,
    /** 스타일 id(styleId) → 목록 번호 (없으면 기본 문단 스타일 번호) */
    styleIndex: (styleId) => byId.get(styleId || defaultParagraph)?.index ?? 0,
    styleById: (styleId) => describeStyle(byId.get(styleId)),
    hasStyle: (styleId) => byId.has(styleId),
    /** 내장 이름(예: "heading 1", "Table Grid")의 styleId */
    styleIdByName: (name) => list.find((style) => style.name.toLowerCase() === String(name).toLowerCase())?.id || null,
    defaultParagraphStyle: defaultParagraph,
    defaultTableStyle: defaultTable,
    /** 표 스타일의 테두리 (basedOn 따라 겹친다) */
    tableStyleBorders: (styleId) => {
      const borders = {};
      for (const style of chainOf(styleId || defaultTable)) Object.assign(borders, parseTableBorders(child(style.tblPr, "w:tblBorders")));
      return borders;
    },
    /** 표 스타일의 칸 여백 (twip) */
    tableStyleCellMargins: (styleId) => {
      const margins = {};
      for (const style of chainOf(styleId || defaultTable)) Object.assign(margins, parseMargins(child(style.tblPr, "w:tblCellMar")));
      return margins;
    },
    /** 표 스타일이 정한 가로 자리 { align, indent: twip 또는 null } */
    tableStylePlace: (styleId) => {
      const place = { align: null, indent: null };
      for (const style of chainOf(styleId || defaultTable)) {
        const align = val(child(style.tblPr, "w:jc")), indent = child(style.tblPr, "w:tblInd");
        if (align) place.align = align;
        if (indent && (indent.attrs["w:type"] || "dxa") === "dxa") place.indent = num(indent.attrs["w:w"]);
      }
      return place;
    },
    /** 문단 글자 크기 (pt, 직접 모양을 빼고) */
    paragraphFontSize: (paraId) => inheritedCharProps(contextOfPara(paraId), null).size ?? 10,
    /** 문단 스타일까지 겹친 글자 모양 (직접 모양 없이): 줄 높이 어림 등 */
    paragraphLook: (paraId) => describeChar(-1, inheritedCharProps(contextOfPara(paraId), null)),
    /** 저장 직전에 할 일 (지금은 없다: 스타일 파일은 고치지 않는다) */
    flush: () => {},
  };
};
