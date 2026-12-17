// 다른 프로그램(웹·Word·Excel·한글)에서 복사한 HTML을 붙일 때 굵게·기울임·밑줄·취소선·글자 색, 목록, 표 테두리·배경을 살린다.
// 편집기 짜임(schema.js)은 이 문서의 글자 모양 번호(span[data-cp])만 읽으므로, 붙이기 전에 HTML을 그 모양으로 바꾼다.
// 모양 번호는 문서 머리(header)의 ensureCharPr·ensureParaPr·ensureBorderFill로 얻는다 (서식 명령·AI 명령과 같은 길).
// 같은 문서 안에서 복사한 것은 이미 이 짜임이라 그대로 둔다. 다른 wedocs 문서에서 복사한 것은 번호가 다른 모양을
// 가리키므로, 복사할 때 적어 둔 모양(data-wedocs-look, editor.js의 clipboardSerializer)으로 다시 번호를 매긴다.

/** 붙인 표 칸의 테두리·배경 번호를 schema.js의 table_cell이 읽는 속성 */
export const PASTE_BORDER_ATTR = "data-wedocs-paste-bf";
/** 복사한 문서를 알아보는 속성과, 복사한 글자 모양 (editor.js가 복사할 때 적는다) */
export const COPY_DOC_ATTR = "data-wedocs-doc";
export const COPY_LOOK_ATTR = "data-wedocs-look";

const BOLD_TAGS = new Set(["b", "strong"]);
const ITALIC_TAGS = new Set(["i", "em"]);
const UNDERLINE_TAGS = new Set(["u", "ins"]);
const STRIKE_TAGS = new Set(["s", "strike", "del"]);
// 글을 바로 품지 않는 틀 요소: 그 안의 공백뿐인 글은 감싸지 않는다 (감싸면 HTML 파서가 표 앞으로 밀어내 빈 문단이 생긴다)
const STRUCTURE_TAGS = new Set(["table", "thead", "tbody", "tfoot", "tr", "colgroup", "ul", "ol", "dl", "html"]);
// 글도 품는 틀 요소: 블록 옆(또는 처음·끝)의 공백뿐인 글만 뺀다. <li><b>가</b> <b>나</b></li>의 사이 공백은 지킨다
const CONTAINER_TAGS = new Set(["body", "div", "td", "th", "li", "section", "article", "blockquote"]);
const BLOCK_SELECTOR = "p, div, table, ul, ol, li, h1, h2, h3, h4, h5, h6, blockquote, section, article, pre";

const NAMED_COLORS = {
  black: "#000000", white: "#FFFFFF", red: "#FF0000", lime: "#00FF00", blue: "#0000FF", yellow: "#FFFF00", cyan: "#00FFFF", aqua: "#00FFFF",
  magenta: "#FF00FF", fuchsia: "#FF00FF", silver: "#C0C0C0", gray: "#808080", grey: "#808080", maroon: "#800000", olive: "#808000",
  green: "#008000", purple: "#800080", teal: "#008080", navy: "#000080", orange: "#FFA500", darkred: "#8B0000", darkblue: "#00008B",
  darkgreen: "#006400", darkgray: "#A9A9A9", darkgrey: "#A9A9A9", lightgray: "#D3D3D3", lightgrey: "#D3D3D3", pink: "#FFC0CB", brown: "#A52A2A",
  gold: "#FFD700", violet: "#EE82EE", indigo: "#4B0082", orangered: "#FF4500", darkyellow: "#808000", darkcyan: "#008B8B", darkmagenta: "#8B008B",
};

/** CSS 색 → #RRGGBB (알 수 없으면 null) */
export const hexColor = (value) => {
  const text = String(value || "").trim().toLowerCase().replace(/^["']|["']$/g, "").replace(/\s*!important$/, "");
  if (!text || text === "inherit" || text === "initial" || text === "currentcolor" || text === "windowtext" || text === "auto" || text === "transparent") return null;
  let match = /^#([0-9a-f]{6})$/.exec(text);
  if (match) return `#${match[1].toUpperCase()}`;
  match = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(text);
  if (match) return `#${match.slice(1).map((c) => c + c).join("").toUpperCase()}`;
  match = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(text);
  if (match) {
    if (match[4] !== undefined && Number(match[4]) === 0) return null;
    return `#${match.slice(1, 4).map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
  }
  return NAMED_COLORS[text] || null;
};

/** style 속성 글 → { 이름: 값 }. 값의 따옴표는 벗긴다 (한글 HTML의 font-weight:"bold") */
export const parseStyle = (styleText) => {
  const result = {};
  for (const part of String(styleText || "").split(";")) {
    const at = part.indexOf(":");
    if (at < 0) continue;
    result[part.slice(0, at).trim().toLowerCase()] = part.slice(at + 1).trim().toLowerCase().replace(/^["']([^"']*)["']$/, "$1");
  }
  return result;
};

/**
 * <style> 안의 단순한 class 규칙(Excel의 .xl65{…}, Word의 p.MsoNormal{…}) → { ".이름" | "태그.이름": 선언 글 }
 * 붙일 때는 요소의 style 앞에 합친다 (요소에 직접 적은 style이 이긴다).
 */
const MAX_STYLE_CHARS = 512 * 1024;
export const classRules = (cssText) => {
  const rules = {};
  // 정규식이 되짚지 않게 '}'로 먼저 나누고 조각마다 마지막 '{'로 가른다. 너무 큰 스타일은 앞부분만 읽는다
  // (중괄호 없는 긴 글에서 정규식이 수십 초 멈췄다)
  const css = String(cssText || "").slice(0, MAX_STYLE_CHARS).replace(/\/\*[\s\S]*?\*\//g, "").replace(/<!--|-->/g, "");
  for (const chunk of css.split("}")) {
    const open = chunk.lastIndexOf("{");
    if (open < 0) continue;
    const selectors = chunk.slice(0, open), body = chunk.slice(open + 1);
    if (selectors.length > 2000 || selectors.includes("@")) continue;
    for (const raw of selectors.split(",")) {
      const selector = raw.trim().toLowerCase();
      if (/^([a-z][a-z0-9]*)?\.[\w-]+$/.test(selector)) rules[selector] = `${rules[selector] ? `${rules[selector]};` : ""}${body.trim()}`;
    }
  }
  return rules;
};

/** 복사한 wedocs 글자 모양(data-wedocs-look)을 믿을 만한 값만 읽는다 */
export const parseCopiedLook = (text) => {
  try {
    const value = JSON.parse(String(text || ""));
    if (!value || typeof value !== "object") return null;
    const look = {};
    for (const key of ["bold", "italic", "underline", "strike"]) if (typeof value[key] === "boolean") look[key] = value[key];
    if (typeof value.color === "string" && /^#[0-9A-F]{6}$/i.test(value.color)) look.color = value.color.toUpperCase();
    if (typeof value.size === "number" && value.size >= 1 && value.size <= 200) look.size = value.size;
    if (typeof value.font === "string" && value.font.length && value.font.length <= 100) look.font = value.font;
    return look;
  } catch { return null; }
};

/**
 * 요소 하나가 글자에 더하는 모양. 바깥 요소에서 물려받은 inherited에 덮어쓴다.
 * @returns {{ bold: boolean, italic: boolean, underline: boolean, strike: boolean, color: string|null, size?: number, font?: string }}
 */
export const inlineLook = (tagName, styleText, inherited = { bold: false, italic: false, underline: false, strike: false, color: null }) => {
  const tag = String(tagName || "").toLowerCase();
  const style = parseStyle(styleText);
  const look = { ...inherited };
  if (BOLD_TAGS.has(tag) || /^h[1-6]$/.test(tag) || tag === "th") look.bold = true;
  if (ITALIC_TAGS.has(tag)) look.italic = true;
  if (UNDERLINE_TAGS.has(tag)) look.underline = true;
  if (STRIKE_TAGS.has(tag)) look.strike = true;
  const weight = style["font-weight"];
  if (weight) look.bold = weight === "bold" || weight === "bolder" || Number(weight) >= 600;
  if (style["font-style"]) look.italic = /italic|oblique/.test(style["font-style"]);
  const decoration = style["text-decoration"] ?? style["text-decoration-line"];
  if (decoration !== undefined) {
    if (/none/.test(decoration)) { look.underline = false; look.strike = false; }
    if (/underline/.test(decoration)) look.underline = true;
    if (/line-through/.test(decoration)) look.strike = true;
  }
  if (style.color) look.color = hexColor(style.color) ?? look.color;
  return look;
};

/** 표·칸에 보이는 테두리가 있는지 (HTML border 속성 또는 style의 border) */
export const hasVisibleBorder = (borderAttr, styleText) => {
  if (borderAttr !== null && borderAttr !== undefined && borderAttr !== "" && Number(borderAttr) > 0) return true;
  const style = parseStyle(styleText);
  return Object.entries(style).some(([name, value]) => /^border(-(top|bottom|left|right))?(-style)?$/.test(name)
    && !/\bnone\b|\bhidden\b/.test(value) && !/^0(px|pt)?\b/.test(value) && /solid|dotted|dashed|double|groove|ridge|inset|outset|\d/.test(value));
};

/** 칸 배경색 (bgcolor 속성 또는 background(-color)) */
export const cellBackground = (bgcolorAttr, styleText) => {
  const style = parseStyle(styleText);
  const value = style["background-color"] ?? style.background ?? bgcolorAttr;
  const color = hexColor(String(value || "").split(/\s+/)[0]);
  return color && color !== "#FFFFFF" ? color : null;
};

/** Word 목록 문단의 기호 글(1. 가. ① ·)이 번호면 그 글, 아니면 글머리표 */
export const wordListMarker = (text) => {
  const value = String(text || "").replace(/[\s ]+/g, "");
  if (/^(\d{1,3}|[a-zA-Z]|[ivxlcIVXLC]{1,6}|[가-힣])[.)]$|^\(\d{1,3}\)$|^[①-⑳]$/.test(value)) return `${value} `;
  return "• ";
};

const isBlock = (node) => node?.nodeType === 1 && node.matches(BLOCK_SELECTOR);
/** 짜임 사이의 공백(줄바꿈·들여쓰기)인지: 표·목록 틀 안이거나, 틀 요소 안에서 블록 옆·처음·끝에 있다 */
const isLayoutSpace = (text) => {
  const parent = text.parentNode?.nodeName.toLowerCase();
  if (STRUCTURE_TAGS.has(parent)) return true;
  if (!CONTAINER_TAGS.has(parent)) return false;
  const prev = text.previousSibling, next = text.nextSibling;
  return !prev || !next || isBlock(prev) || isBlock(next);
};

/**
 * 붙일 HTML을 이 문서의 모양 번호로 바꾼다.
 * @param {string} html
 * @param {{ header, baseCp: string, basePara: string, docId?: string, report?: { listStart?: boolean } }} context
 *   report.listStart: 붙인 것이 실제 목록 구조(ul·ol·Word mso-list)에서 만든 목록 문단으로 시작하는지 (editor.js가 새 문단으로 붙인다)
 */
export const prepareExternalHtml = (html, { header, baseCp, basePara, docId = "", report = {} }) => {
  report.listStart = false;
  if (!html) return html;
  const fromEditor = /data-pm-slice/.test(html);
  if (fromEditor) {
    const ids = [...html.matchAll(new RegExp(`${COPY_DOC_ATTR}="([^"]*)"`, "g"))].map((match) => match[1]);
    // 같은 문서에서 복사한 것: 모양 번호가 그대로 맞다
    if (ids.length && docId && ids.every((id) => id === docId)) return html;
  }
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const body = parsed.body;
  // <style>의 class 규칙을 요소 style 앞에 합친다 (Excel·Word·한글은 서식을 class에 둔다)
  const rules = classRules([...parsed.querySelectorAll("style")].map((el) => el.textContent).join("\n"));
  if (Object.keys(rules).length) {
    for (const el of body.querySelectorAll("[class]")) {
      const tag = el.tagName.toLowerCase();
      const inherited = [...el.classList].flatMap((name) => [rules[`.${name.toLowerCase()}`], rules[`${tag}.${name.toLowerCase()}`]]).filter(Boolean);
      if (inherited.length) el.setAttribute("style", `${inherited.join(";")};${el.getAttribute("style") || ""}`);
    }
  }
  // 다른 문서·다른 편집기의 번호와 바깥에서 온 같은 이름 속성은 믿지 않는다. 복사한 wedocs 글자 모양만 따로 읽는다
  for (const el of body.querySelectorAll(`[${COPY_LOOK_ATTR}]`)) {
    el.wedocsLook = parseCopiedLook(el.getAttribute(COPY_LOOK_ATTR));
    el.removeAttribute(COPY_LOOK_ATTR);
  }
  for (const el of body.querySelectorAll(`[${PASTE_BORDER_ATTR}], [data-cp], [data-pp], [data-pm-slice], [${COPY_DOC_ATTR}]`)) {
    for (const name of [PASTE_BORDER_ATTR, "data-cp", "data-pp", "data-pm-slice", COPY_DOC_ATTR]) el.removeAttribute(name);
  }
  const base = header.charPr(baseCp) || {};
  const baseLook = { bold: !!base.bold, italic: !!base.italic, underline: !!base.underline, strike: !!base.strike, color: null };
  const cpCache = new Map();
  const cpFor = (look) => {
    const key = JSON.stringify(look);
    if (!cpCache.has(key)) {
      const patch = { bold: look.bold, italic: look.italic, underline: look.underline, strike: look.strike };
      if (look.color) patch.color = look.color;
      if (look.size) patch.size = look.size;
      if (look.font) patch.font = look.font;
      cpCache.set(key, String(header.ensureCharPr(baseCp, patch)));
    }
    return cpCache.get(key);
  };
  // 글 토막마다 바깥 요소들의 모양을 겹쳐 글자 모양 번호를 붙인다
  const walk = (node, look) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === 3) {
        if (!child.nodeValue) continue;
        if (!child.nodeValue.trim() && isLayoutSpace(child)) { child.remove(); continue; }
        const span = parsed.createElement("span");
        span.setAttribute("data-cp", cpFor(look));
        child.replaceWith(span);
        span.appendChild(child);
      } else if (child.nodeType === 1) {
        if (/^(style|script|head|title|meta|link|template)$/i.test(child.tagName)) { child.remove(); continue; }
        const next = inlineLook(child.tagName, child.getAttribute("style"), look);
        walk(child, child.wedocsLook ? { ...next, ...child.wedocsLook } : next);
      } else if (child.nodeType === 8) child.remove();
    }
  };
  walk(body, baseLook);

  // 목록: 한 줄마다 문단 하나, 앞에 기호 글자와 내어쓰기 (도구 막대 목록·AI 목록과 같은 모양). 겹친 목록은 한 단계마다 더 들인다
  const paraPr = header.paraPr(basePara) || {};
  const listPara = (depth) => String(header.ensureParaPr(basePara, { left: (paraPr.left || 0) + 1200 * (depth + 1), indent: -1200 }));
  const markerSpan = (text) => {
    const marker = parsed.createElement("span");
    marker.setAttribute("data-cp", cpFor(baseLook));
    marker.textContent = text;
    return marker;
  };
  const listDepth = (list) => { let depth = 0; for (let el = list.parentElement; el; el = el.parentElement) if (/^(ul|ol)$/i.test(el.tagName)) depth += 1; return depth; };
  for (const list of [...body.querySelectorAll("ul, ol")].reverse()) {
    const ordered = list.tagName.toLowerCase() === "ol";
    const depth = listDepth(list);
    let number = Number(list.getAttribute("start") || 1);
    const paragraphs = [];
    for (const li of [...list.children].filter((el) => el.tagName.toLowerCase() === "li")) {
      // 한 항목 안의 글을 문단 조각으로 나눈다: <li><p>…</p></li>(구글 문서·Word 웹판)이면 그 <p> 안의 글만 옮긴다
      const segments = [];
      let current = [];
      const flush = () => { if (current.some((node) => node.nodeType === 1 || node.nodeValue.trim())) segments.push({ nodes: current }); current = []; };
      for (const node of [...li.childNodes]) {
        if (node.nodeType === 1 && (node.hasAttribute("data-wedocs-list") || node.tagName.toLowerCase() === "table")) { flush(); segments.push({ ready: node }); }
        else if (node.nodeType === 1 && node.matches(BLOCK_SELECTOR)) { flush(); current = [...node.childNodes]; flush(); }
        else current.push(node);
      }
      flush();
      let first = true;
      for (const segment of segments) {
        if (segment.ready) { paragraphs.push(segment.ready); continue; }
        const p = parsed.createElement("p");
        p.setAttribute("data-pp", listPara(depth));
        p.setAttribute("data-wedocs-list", "");
        if (first) p.append(markerSpan(ordered ? `${number}. ` : "• "));
        p.append(...segment.nodes);
        paragraphs.push(p);
        first = false;
      }
      number += 1;
    }
    list.replaceWith(...paragraphs);
  }
  // Word의 목록 문단(mso-list): 기호 글(mso-list:Ignore)을 목록 기호로 바꾸고 내어쓰기를 준다
  for (const p of body.querySelectorAll("p")) {
    const level = /mso-list:\s*\S+\s+level(\d+)/i.exec(p.getAttribute("style") || "");
    if (!level) continue;
    const ignore = [...p.querySelectorAll("span")].find((span) => /mso-list:\s*ignore/i.test(span.getAttribute("style") || ""));
    const marker = wordListMarker(ignore?.textContent || "");
    ignore?.remove();
    p.setAttribute("data-pp", listPara(Math.max(0, Number(level[1]) - 1)));
    p.setAttribute("data-wedocs-list", "");
    p.prepend(markerSpan(marker));
  }

  // 표: 보이는 테두리와 칸 배경을 이 문서의 테두리·배경 번호로
  for (const table of body.querySelectorAll("table")) {
    const tableBorder = hasVisibleBorder(table.getAttribute("border"), table.getAttribute("style"));
    for (const cell of table.querySelectorAll("td, th")) {
      if (cell.closest("table") !== table) continue;
      const border = tableBorder || hasVisibleBorder(cell.getAttribute("border"), cell.getAttribute("style"));
      const fill = cellBackground(cell.getAttribute("bgcolor"), cell.getAttribute("style"));
      if (!border && !fill) continue;
      cell.setAttribute(PASTE_BORDER_ATTR, String(header.ensureBorderFill({ border: border ? "SOLID" : "NONE", width: "0.12 mm", fill })));
    }
  }
  // 문단·표를 품은 글자 요소(구글 문서의 <b id="docs-internal-guid…">)는 벗긴다. 글자 모양은 이미 글 토막에 붙였다
  for (const el of [...body.querySelectorAll("b, strong, i, em, u, s, span, font, a, sup, sub, small, big, mark")].reverse()) {
    if (el.querySelector(BLOCK_SELECTOR)) el.replaceWith(...el.childNodes);
  }
  // 목록 구조에서 만든 문단으로 시작할 때만 알린다. "1. 목적" 같은 보통 글은 목록이 아니다
  report.listStart = !!body.firstElementChild?.hasAttribute("data-wedocs-list");
  for (const p of body.querySelectorAll("[data-wedocs-list]")) p.removeAttribute("data-wedocs-list");
  return body.innerHTML;
};
