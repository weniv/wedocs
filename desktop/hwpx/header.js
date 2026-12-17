// header.xml: 글꼴, 테두리·배경(borderFill), 글자 모양(charPr), 문단 모양(paraPr), 스타일.
// 본문은 이것들을 id로 가리킨다 (charPrIDRef, paraPrIDRef, styleIDRef, borderFillIDRef).
//
// 읽기: charPr(id)·paraPr(id)·borderFill(id)는 화면·AI가 쓰기 좋은 값으로 풀어 준다.
// 쓰기: ensureCharPr(바탕 id, 바꿀 것)은 바탕을 복사해 고친 모양을 찾거나 새로 더하고 그 id를 돌려준다.
//       이미 같은 모양이 있으면 새로 만들지 않는다. 목록의 itemCnt도 맞춘다.
import { child, childPath, cloneNode, elements, serializeNode } from "../common/xml.js";

export const LANGS = ["hangul", "latin", "hanja", "japanese", "other", "symbol", "user"];
const FONT_LANGS = ["HANGUL", "LATIN", "HANJA", "JAPANESE", "OTHER", "SYMBOL", "USER"];

// 글자 모양 안의 요소 순서 (한글이 쓰는 순서)
const CHAR_ORDER = ["fontRef", "ratio", "spacing", "relSz", "offset", "italic", "bold", "underline", "strikeout", "outline", "shadow", "emboss", "engrave", "supscript", "subscript"];

const num = (value, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

/** 문단 모양의 여백·줄 간격. hp:switch가 있으면 HwpUnitChar 쪽(case)이 한글이 쓰는 값이다 */
const layoutSwitch = (paraPr) =>
  elements(paraPr, "hp:switch").find((sw) => [...elements(sw, "hp:case"), ...elements(sw, "hp:default")].some((branch) => child(branch, "hh:margin"))) || null;
const paraLayoutNodes = (paraPr) => {
  const sw = layoutSwitch(paraPr);
  if (sw) {
    const preferred = elements(sw, "hp:case").find((branch) => child(branch, "hh:margin")) || child(sw, "hp:default");
    return { margin: child(preferred, "hh:margin"), lineSpacing: child(preferred, "hh:lineSpacing") };
  }
  return { margin: child(paraPr, "hh:margin"), lineSpacing: child(paraPr, "hh:lineSpacing") };
};

const marginValue = (margin, name) => {
  const node = child(margin, `hc:${name}`) || child(margin, `hh:${name}`);
  if (!node) return 0;
  return num(node.attrs.value ?? node.children.find((item) => typeof item === "string"));
};

const parseCharPr = (node) => {
  if (!node) return null;
  const a = node.attrs;
  const langMap = (name, fallback) => {
    const item = child(node, `hh:${name}`);
    return Object.fromEntries(LANGS.map((lang) => [lang, num(item?.attrs[lang], fallback)]));
  };
  const underline = child(node, "hh:underline");
  const strike = child(node, "hh:strikeout");
  return {
    id: num(a.id),
    height: num(a.height, 1000),
    size: num(a.height, 1000) / 100,
    textColor: a.textColor || "#000000",
    shadeColor: a.shadeColor && a.shadeColor !== "none" ? a.shadeColor : null,
    borderFillIDRef: a.borderFillIDRef,
    fontRef: langMap("fontRef", 0),
    ratio: langMap("ratio", 100),
    spacing: langMap("spacing", 0),
    relSz: langMap("relSz", 100),
    offset: langMap("offset", 0),
    bold: !!child(node, "hh:bold"),
    italic: !!child(node, "hh:italic"),
    underline: underline && underline.attrs.type && underline.attrs.type !== "NONE" ? { type: underline.attrs.type, shape: underline.attrs.shape, color: underline.attrs.color } : null,
    // 한글은 취소선을 끈 모양에도 shape 값을 남길 때가 있다 (예: 3D). 선 모양이 아니면 끈 것으로 본다
    strike: strike && strike.attrs.shape && !["NONE", "3D"].includes(strike.attrs.shape) ? { shape: strike.attrs.shape, color: strike.attrs.color } : null,
    outline: child(node, "hh:outline")?.attrs.type && child(node, "hh:outline").attrs.type !== "NONE",
    supscript: !!child(node, "hh:supscript"),
    subscript: !!child(node, "hh:subscript"),
    emboss: !!child(node, "hh:emboss"),
    engrave: !!child(node, "hh:engrave"),
  };
};

const parseParaPr = (node) => {
  if (!node) return null;
  const align = child(node, "hh:align");
  const heading = child(node, "hh:heading");
  const breakSetting = child(node, "hh:breakSetting");
  const border = child(node, "hh:border");
  const { margin, lineSpacing } = paraLayoutNodes(node);
  return {
    id: num(node.attrs.id),
    align: align?.attrs.horizontal || "JUSTIFY",
    verticalAlign: align?.attrs.vertical || "BASELINE",
    heading: heading ? { type: heading.attrs.type || "NONE", idRef: num(heading.attrs.idRef), level: num(heading.attrs.level) } : { type: "NONE", idRef: 0, level: 0 },
    indent: marginValue(margin, "intent"),
    left: marginValue(margin, "left"),
    right: marginValue(margin, "right"),
    prev: marginValue(margin, "prev"),
    next: marginValue(margin, "next"),
    lineSpacing: { type: lineSpacing?.attrs.type || "PERCENT", value: num(lineSpacing?.attrs.value, 160) },
    keepWithNext: breakSetting?.attrs.keepWithNext === "1",
    pageBreakBefore: breakSetting?.attrs.pageBreakBefore === "1",
    borderFillIDRef: border?.attrs.borderFillIDRef,
    borderOffset: border
      ? { left: num(border.attrs.offsetLeft), right: num(border.attrs.offsetRight), top: num(border.attrs.offsetTop), bottom: num(border.attrs.offsetBottom) }
      : null,
  };
};

const parseBorder = (node) => (node ? { type: node.attrs.type || "NONE", width: node.attrs.width || "0.1 mm", color: node.attrs.color || "#000000" } : { type: "NONE", width: "0.1 mm", color: "#000000" });

const parseBorderFill = (node) => {
  if (!node) return null;
  const brush = childPath(node, "hc:fillBrush/hc:winBrush");
  const face = brush?.attrs.faceColor;
  const gradation = childPath(node, "hc:fillBrush/hc:gradation");
  return {
    id: num(node.attrs.id),
    left: parseBorder(child(node, "hh:leftBorder")),
    right: parseBorder(child(node, "hh:rightBorder")),
    top: parseBorder(child(node, "hh:topBorder")),
    bottom: parseBorder(child(node, "hh:bottomBorder")),
    fill: face && face !== "none" ? face : gradation ? elements(gradation, "hc:color")[0]?.attrs.value || null : null,
    // 그러데이션 (fill은 첫 색으로 남겨 둔다)
    gradation: gradation
      ? { type: gradation.attrs.type || "LINEAR", angle: num(gradation.attrs.angle), colors: elements(gradation, "hc:color").map((item) => item.attrs.value).filter(Boolean) }
      : null,
    slash: child(node, "hh:slash")?.attrs.type && child(node, "hh:slash").attrs.type !== "NONE",
    backSlash: child(node, "hh:backSlash")?.attrs.type && child(node, "hh:backSlash").attrs.type !== "NONE",
  };
};

/** 문단 머리(글머리표·번호)의 모양: paraHead */
const parseParaHead = (node) => ({
  level: num(node.attrs.level),
  start: num(node.attrs.start, 1),
  align: node.attrs.align || "LEFT",
  autoIndent: node.attrs.autoIndent !== "0",
  textOffset: node.attrs.textOffsetType === "PERCENT" || !node.attrs.textOffsetType ? num(node.attrs.textOffset, 50) : 50,
  numFormat: node.attrs.numFormat || "DIGIT",
  charPrIDRef: node.attrs.charPrIDRef,
  text: node.children.filter((item) => typeof item === "string").join(""),
});

const parseBullet = (node) =>
  node ? { id: num(node.attrs.id), char: node.attrs.char || "", image: node.attrs.useImage === "1", head: child(node, "hh:paraHead") ? parseParaHead(child(node, "hh:paraHead")) : null } : null;

const parseNumbering = (node) => (node ? { id: num(node.attrs.id), start: num(node.attrs.start, 1), levels: elements(node, "hh:paraHead").map(parseParaHead) } : null);

/** 요소의 자리에 맞춰 넣거나 뺀다 (order: 이름 없이 local 이름 순서) */
const setChild = (node, prefix, name, order, attrs) => {
  const full = `${prefix}:${name}`;
  const index = node.children.findIndex((item) => item.name === full);
  if (attrs === null) {
    if (index >= 0) node.children.splice(index, 1);
    return;
  }
  if (index >= 0) {
    node.children[index] = { name: full, attrs: { ...node.children[index].attrs, ...attrs }, children: node.children[index].children };
    return;
  }
  const rank = order.indexOf(name);
  let at = node.children.length;
  for (let i = 0; i < node.children.length; i += 1) {
    const other = node.children[i].name?.split(":")[1];
    if (order.indexOf(other) > rank) {
      at = i;
      break;
    }
  }
  node.children.splice(at, 0, { name: full, attrs, children: [] });
};

/** id를 뺀 모양 (같은 모양 찾기용) */
const signature = (node) => {
  const copy = cloneNode(node);
  delete copy.attrs.id;
  return serializeNode(copy);
};

/** 한글 단위(HWPUNIT, 1/100 pt)로 */
const hwpUnit = (pt) => Math.round(pt * 100);

/**
 * @param {{ prolog, root, epilog }} xml parseXml 결과
 */
export const createHeader = (xml) => {
  const head = xml.root;
  const refList = child(head, "hh:refList");
  const list = (name) => child(refList, `hh:${name}`);
  const caches = new Map();
  let version = 0;

  const indexOf = (listName, itemName) => {
    const key = listName;
    if (!caches.has(key)) caches.set(key, new Map(elements(list(listName), `hh:${itemName}`).map((item) => [String(item.attrs.id), item])));
    return caches.get(key);
  };
  const charNodes = () => indexOf("charProperties", "charPr");
  const paraNodes = () => indexOf("paraProperties", "paraPr");
  const borderNodes = () => indexOf("borderFills", "borderFill");
  const styleNodes = () => indexOf("styles", "style");
  const bulletNodes = () => indexOf("bullets", "bullet");
  const numberingNodes = () => indexOf("numberings", "numbering");
  const parsed = new Map();
  const memo = (kind, id, parse, nodes) => {
    const key = `${kind}:${id}`;
    if (!parsed.has(key)) parsed.set(key, parse(nodes().get(String(id))));
    return parsed.get(key);
  };

  const fontLists = () => {
    if (!caches.has("fonts")) {
      const map = new Map();
      for (const face of elements(list("fontfaces"), "hh:fontface")) {
        map.set(String(face.attrs.lang || "").toUpperCase(), face);
      }
      caches.set("fonts", map);
    }
    return caches.get("fonts");
  };

  const fontFace = (lang, id) => {
    const face = fontLists().get(String(lang).toUpperCase());
    const font = elements(face, "hh:font").find((item) => String(item.attrs.id) === String(id));
    return font?.attrs.face || null;
  };

  const changed = () => {
    version += 1;
    parsed.clear();
  };

  /** 목록 끝에 더하고 itemCnt를 맞춘다 */
  const appendTo = (listName, itemName, node) => {
    const container = list(listName);
    const map = indexOf(listName, itemName);
    const ids = [...map.keys()].map(Number).filter(Number.isFinite);
    const id = ids.length ? Math.max(...ids) + 1 : 0;
    node.attrs = { id: String(id), ...Object.fromEntries(Object.entries(node.attrs).filter(([key]) => key !== "id")) };
    container.children.push(node);
    container.attrs.itemCnt = String(elements(container, `hh:${itemName}`).length);
    map.set(String(id), node);
    changed();
    return id;
  };

  const findSame = (listName, itemName, node) => {
    const target = signature(node);
    for (const [id, item] of indexOf(listName, itemName)) if (signature(item) === target) return Number(id);
    return null;
  };

  /** 글꼴 이름을 모든 언어 목록에 넣고 언어별 id를 돌려준다 */
  const ensureFont = (faceName) => {
    const result = {};
    const container = list("fontfaces");
    for (const lang of FONT_LANGS) {
      let face = fontLists().get(lang);
      if (!face) {
        face = { name: "hh:fontface", attrs: { lang, fontCnt: "0" }, children: [] };
        container.children.push(face);
        container.attrs.itemCnt = String(elements(container, "hh:fontface").length);
        caches.delete("fonts");
      }
      const fonts = elements(face, "hh:font");
      const existing = fonts.find((item) => item.attrs.face === faceName);
      if (existing) {
        result[lang.toLowerCase()] = num(existing.attrs.id);
        continue;
      }
      const id = fonts.length ? Math.max(...fonts.map((item) => num(item.attrs.id))) + 1 : 0;
      face.children.push({
        name: "hh:font",
        attrs: { id: String(id), face: faceName, type: "TTF", isEmbedded: "0" },
        children: [
          {
            name: "hh:typeInfo",
            attrs: { familyType: "FCAT_GOTHIC", weight: "6", proportion: "4", contrast: "0", strokeVariation: "1", armStyle: "1", letterform: "1", midline: "1", xHeight: "1" },
            children: [],
          },
        ],
      });
      face.attrs.fontCnt = String(elements(face, "hh:font").length);
      result[lang.toLowerCase()] = id;
      changed();
    }
    return result;
  };

  /**
   * 바탕 글자 모양을 고친 모양의 id.
   * @param {number|string} baseId
   * @param {{ bold?, italic?, underline?, strike?, size?, color?, font?, shade?, supscript?, subscript? }} patch
   */
  const ensureCharPr = (baseId, patch = {}) => {
    const base = charNodes().get(String(baseId)) || [...charNodes().values()][0];
    if (!base) throw new Error("글자 모양이 하나도 없는 문서예요.");
    const node = cloneNode(base);
    if (patch.size !== undefined) node.attrs.height = String(hwpUnit(patch.size));
    if (patch.color !== undefined) node.attrs.textColor = patch.color || "#000000";
    if (patch.shade !== undefined) node.attrs.shadeColor = patch.shade || "none";
    if (patch.font) {
      const ids = ensureFont(patch.font);
      setChild(node, "hh", "fontRef", CHAR_ORDER, Object.fromEntries(LANGS.map((lang) => [lang, String(ids[lang])])));
    }
    if (patch.bold !== undefined) setChild(node, "hh", "bold", CHAR_ORDER, patch.bold ? {} : null);
    if (patch.italic !== undefined) setChild(node, "hh", "italic", CHAR_ORDER, patch.italic ? {} : null);
    if (patch.underline !== undefined) {
      const current = child(node, "hh:underline");
      setChild(node, "hh", "underline", CHAR_ORDER, { type: patch.underline ? "BOTTOM" : "NONE", shape: current?.attrs.shape || "SOLID", color: current?.attrs.color || "#000000" });
    }
    if (patch.strike !== undefined) {
      const current = child(node, "hh:strikeout");
      setChild(node, "hh", "strikeout", CHAR_ORDER, { shape: patch.strike ? "SOLID" : "NONE", color: current?.attrs.color || "#000000" });
    }
    if (patch.supscript !== undefined) {
      setChild(node, "hh", "supscript", CHAR_ORDER, patch.supscript ? {} : null);
      if (patch.supscript) setChild(node, "hh", "subscript", CHAR_ORDER, null);
    }
    if (patch.subscript !== undefined) {
      setChild(node, "hh", "subscript", CHAR_ORDER, patch.subscript ? {} : null);
      if (patch.subscript) setChild(node, "hh", "supscript", CHAR_ORDER, null);
    }
    if (signature(node) === signature(base)) return num(base.attrs.id);
    return findSame("charProperties", "charPr", node) ?? appendTo("charProperties", "charPr", node);
  };

  const setMargin = (margin, name, value) => {
    if (!margin) return;
    let node = child(margin, `hc:${name}`);
    if (!node) {
      node = { name: `hc:${name}`, attrs: { value: "0", unit: "HWPUNIT" }, children: [] };
      margin.children.push(node);
    }
    node.attrs.value = String(Math.round(value));
  };

  /**
   * 바탕 문단 모양을 고친 모양의 id.
   * @param {{ align?, indent?, left?, right?, prev?, next?, lineSpacing? }} patch 여백은 HWPUNIT, lineSpacing은 % 값
   */
  const ensureParaPr = (baseId, patch = {}) => {
    const base = paraNodes().get(String(baseId)) || [...paraNodes().values()][0];
    if (!base) throw new Error("문단 모양이 하나도 없는 문서예요.");
    const node = cloneNode(base);
    if (patch.align) {
      const align = child(node, "hh:align");
      if (align) align.attrs.horizontal = patch.align;
      else node.children.unshift({ name: "hh:align", attrs: { horizontal: patch.align, vertical: "BASELINE" }, children: [] });
    }
    for (const key of ["pageBreakBefore", "keepWithNext"]) if (patch[key] !== undefined) {
      let setting = child(node, "hh:breakSetting");
      if (!setting) {
        setting = { name: "hh:breakSetting", attrs: {}, children: [] };
        const heading = node.children.findIndex((item) => item.name === "hh:heading");
        node.children.splice(heading >= 0 ? heading + 1 : 1, 0, setting);
      }
      setting.attrs[key] = patch[key] ? "1" : "0";
    }
    if (patch.heading !== undefined) {
      const heading = child(node, "hh:heading");
      if (heading) Object.assign(heading.attrs, patch.heading);
    }
    // case(HwpUnitChar)와 default(옛 단위, 두 배)를 함께 고친다
    const targets = [];
    const sw = layoutSwitch(node);
    if (sw) {
      for (const branch of [...elements(sw, "hp:case"), ...elements(sw, "hp:default")]) {
        targets.push({ margin: child(branch, "hh:margin"), lineSpacing: child(branch, "hh:lineSpacing"), scale: branch.name === "hp:default" ? 2 : 1 });
      }
    } else targets.push({ margin: child(node, "hh:margin"), lineSpacing: child(node, "hh:lineSpacing"), scale: 1 });
    for (const target of targets) {
      for (const [key, name] of [["indent", "intent"], ["left", "left"], ["right", "right"], ["prev", "prev"], ["next", "next"]]) {
        if (patch[key] !== undefined) setMargin(target.margin, name, patch[key] * target.scale);
      }
      if (patch.lineSpacing !== undefined && target.lineSpacing) {
        target.lineSpacing.attrs.type = "PERCENT";
        target.lineSpacing.attrs.value = String(Math.round(patch.lineSpacing));
      }
    }
    if (signature(node) === signature(base)) return num(base.attrs.id);
    return findSame("paraProperties", "paraPr", node) ?? appendTo("paraProperties", "paraPr", node);
  };

  /**
   * 테두리·배경 id. 같은 것이 있으면 그것을 쓴다.
   * @param {{ border?: "SOLID"|"NONE", width?: string, color?: string, fill?: string|null }} spec
   */
  const ensureBorderFill = ({ border = "SOLID", width = "0.12 mm", color = "#000000", fill = null } = {}) => {
    const side = (name) => ({ name: `hh:${name}`, attrs: { type: border, width, color }, children: [] });
    const node = {
      name: "hh:borderFill",
      attrs: { id: "0", threeD: "0", shadow: "0", centerLine: "NONE", breakCellSeparateLine: "0" },
      children: [
        { name: "hh:slash", attrs: { type: "NONE", Crooked: "0", isCounter: "0" }, children: [] },
        { name: "hh:backSlash", attrs: { type: "NONE", Crooked: "0", isCounter: "0" }, children: [] },
        side("leftBorder"),
        side("rightBorder"),
        side("topBorder"),
        side("bottomBorder"),
        { name: "hh:diagonal", attrs: { type: "SOLID", width: "0.1 mm", color: "#000000" }, children: [] },
        ...(fill
          ? [{ name: "hc:fillBrush", attrs: {}, children: [{ name: "hc:winBrush", attrs: { faceColor: fill, hatchColor: "#000000", alpha: "0" }, children: [] }] }]
          : []),
      ],
    };
    return findSame("borderFills", "borderFill", node) ?? appendTo("borderFills", "borderFill", node);
  };

  /** baseId 테두리·배경에서 배경만 바꾼 id (네 변·대각선 등은 그대로). 셀 테두리/배경 창이 배경만 바꿀 때 */
  const ensureBorderFillLike = (baseId, { fill = null } = {}) => {
    const base = borderNodes().get(String(baseId));
    if (!base) return ensureBorderFill({ fill });
    const node = cloneNode(base);
    node.children = node.children.filter((item) => item.name !== "hc:fillBrush");
    if (fill) node.children.push({ name: "hc:fillBrush", attrs: {}, children: [{ name: "hc:winBrush", attrs: { faceColor: fill, hatchColor: "#000000", alpha: "0" }, children: [] }] });
    return findSame("borderFills", "borderFill", node) ?? appendTo("borderFills", "borderFill", node);
  };

  /**
   * baseId 테두리·배경에서 준 변·배경만 바꾼 id (AI의 칸 테두리). 주지 않은 변·대각선·그러데이션은 그대로 둔다.
   * @param {{ sides?: Record<"left"|"right"|"top"|"bottom", { type?: string, width?: string, color?: string }>, fill?: string|null }} patch
   *   fill: undefined는 배경 그대로, null은 배경 지우기
   */
  const ensureBorderFillWith = (baseId, { sides = {}, fill } = {}) => {
    let base = borderNodes().get(String(baseId));
    if (!base) base = borderNodes().get(String(ensureBorderFill({ border: "NONE" })));
    const node = cloneNode(base);
    const order = ["hh:slash", "hh:backSlash", "hh:leftBorder", "hh:rightBorder", "hh:topBorder", "hh:bottomBorder", "hh:diagonal"];
    for (const [side, change] of Object.entries(sides)) {
      const name = `hh:${side}Border`;
      let border = child(node, name);
      if (!border) {
        border = { name, attrs: { type: "NONE", width: "0.1 mm", color: "#000000" }, children: [] };
        // 한글의 차례(slash, backSlash, left, right, top, bottom, diagonal)에 맞춰 끼운다
        const rank = order.indexOf(name);
        const at = node.children.findIndex((item) => typeof item !== "string" && order.indexOf(item.name) > rank);
        node.children.splice(at < 0 ? node.children.length : at, 0, border);
      }
      const next = { ...border.attrs };
      if (change.type) next.type = change.type;
      // 없는 선에 굵기·색만 주면 실선으로 그린다 (선이 보이기를 바란 것이므로)
      else if ((change.width || change.color) && (next.type || "NONE") === "NONE") next.type = "SOLID";
      if (change.width) next.width = change.width;
      if (change.color) next.color = change.color;
      border.attrs = next;
    }
    if (fill !== undefined) {
      node.children = node.children.filter((item) => item.name !== "hc:fillBrush");
      if (fill) node.children.push({ name: "hc:fillBrush", attrs: {}, children: [{ name: "hc:winBrush", attrs: { faceColor: fill, hatchColor: "#000000", alpha: "0" }, children: [] }] });
    }
    if (signature(node) === signature(base)) return num(base.attrs.id);
    return findSame("borderFills", "borderFill", node) ?? appendTo("borderFills", "borderFill", node);
  };

  const parseStyle = (node) =>
    node && {
      id: num(node.attrs.id),
      type: node.attrs.type || "PARA",
      name: node.attrs.name || "",
      engName: node.attrs.engName || "",
      paraPr: num(node.attrs.paraPrIDRef),
      charPr: num(node.attrs.charPrIDRef),
      next: num(node.attrs.nextStyleIDRef),
    };

  return {
    xml,
    get version() {
      return version;
    },
    charPr: (id) => memo("char", id, parseCharPr, charNodes),
    paraPr: (id) => memo("para", id, parseParaPr, paraNodes),
    borderFill: (id) => memo("border", id, parseBorderFill, borderNodes),
    style: (id) => parseStyle(styleNodes().get(String(id))),
    styles: () => [...styleNodes().values()].map(parseStyle),
    styleByName: (name) => [...styleNodes().values()].map(parseStyle).find((style) => style.name === name || style.engName === name) || null,
    charPrIds: () => [...charNodes().keys()].map(Number),
    paraPrIds: () => [...paraNodes().keys()].map(Number),
    borderFillIds: () => [...borderNodes().keys()].map(Number),
    /** 글머리표 (char, head: 문단 머리 모양) */
    bullet: (id) => memo("bullet", id, parseBullet, bulletNodes),
    /** 문단 번호 (levels: 수준마다 문단 머리 모양, text는 "^1." 꼴) */
    numbering: (id) => memo("numbering", id, parseNumbering, numberingNodes),
    numberingIds: () => [...numberingNodes().keys()].map(Number),
    fontFace,
    /** 문서에 든 글꼴 이름들 (언어별) */
    fontNames: (lang = "HANGUL") => elements(fontLists().get(lang), "hh:font").map((font) => font.attrs.face).filter(Boolean),
    /** 글자 모양이 쓰는 한글·영문 글꼴 이름 */
    fontsOf: (charPr) => ({ hangul: fontFace("HANGUL", charPr.fontRef.hangul), latin: fontFace("LATIN", charPr.fontRef.latin) }),
    ensureFont,
    ensureCharPr,
    ensureParaPr,
    ensureBorderFill,
    ensureBorderFillLike,
    ensureBorderFillWith,
    /** 구역 수 (secCnt) */
    setSectionCount: (count) => {
      head.attrs.secCnt = String(count);
    },
  };
};
