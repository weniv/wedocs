// HWPX header(글자 모양·문단 모양·테두리)를 화면 CSS로 바꾼다.
// 글자 모양 id마다 .cp-<id>, 문단 모양마다 .pp-<id>, 테두리·배경마다 .bf-<id> 를 만든다.
// HWPUNIT(1/7200인치) = 1/100 pt.
import { cssColor, fontStack, pt } from "../styles.js";

const BORDER_STYLES = {
  NONE: "none",
  SOLID: "solid",
  DOT: "dotted",
  DASH: "dashed",
  DASH_DOT: "dashed",
  DASH_DOT_DOT: "dashed",
  LONG_DASH: "dashed",
  CIRCLE: "dotted",
  DOUBLE_SLIM: "double",
  SLIM_THICK: "double",
  THICK_SLIM: "double",
  SLIM_THICK_SLIM: "double",
};

/** "0.12 mm" → CSS 길이 (화면에서 너무 가늘어 사라지지 않게 최소 1px) */
const borderWidth = (width) => {
  const mm = parseFloat(String(width));
  if (!Number.isFinite(mm)) return "1px";
  const px = (mm / 25.4) * 96;
  return `${Math.max(1, Math.round(px * 100) / 100)}px`;
};

const borderCss = (side) => {
  const style = BORDER_STYLES[side.type] || (side.type && side.type !== "NONE" ? "solid" : "none");
  if (style === "none") return "none";
  return `${style === "double" ? "3px" : borderWidth(side.width)} ${style} ${cssColor(side.color, "#000")}`;
};

// 장평(가로 비율)은 글자 하나하나를 줄일 수 없어 자간으로 흉내 낸다 (한글 글자 폭 1em, 영문 0.5em 쯤의 가운데 값)
const RATIO_ADVANCE = 0.85;

/** 상대 크기를 넣은 글자 크기 (pt) */
const sizeOf = (charPr) => Math.round(charPr.size * (charPr.relSz?.hangul || 100)) / 100;

const charCss = (header, charPr) => {
  const fonts = header.fontsOf(charPr);
  const size = sizeOf(charPr);
  const rules = [`font-family:${fontStack(fonts.hangul, fonts.latin)}`, `font-size:${size}pt`, `color:${cssColor(charPr.textColor, "#000000")}`];
  rules.push(`font-weight:${charPr.bold ? 700 : 400}`);
  rules.push(`font-style:${charPr.italic ? "italic" : "normal"}`);
  const decorations = [];
  if (charPr.underline) decorations.push(charPr.underline.type === "TOP" ? "overline" : "underline");
  if (charPr.strike) decorations.push("line-through");
  rules.push(`text-decoration:${decorations.length ? decorations.join(" ") : "none"}`);
  if (cssColor(charPr.underline?.color) && charPr.underline.color !== "#000000") rules.push(`text-decoration-color:${charPr.underline.color}`);
  // 자간(%) → letter-spacing (글자 크기 비례), 장평은 자간에 더한다
  const ratio = Math.max(50, Math.min(200, charPr.ratio.hangul || 100));
  const spacing = charPr.spacing.hangul / 100 + ((ratio - 100) / 100) * RATIO_ADVANCE;
  // --fit-ls: 한글 줄 나눔을 따르는 문단이 넘칠 때 좁히는 값 (lines.js)
  rules.push(`letter-spacing:${spacing ? `calc(${Math.round(spacing * 1000) / 1000}em + var(--fit-ls, 0px))` : "var(--fit-ls, normal)"}`);
  // 한글은 음수 자간을 빈칸에는 두지 않는다 (한글 PDF: 자간 -38%에서 한글 글자는 0.62em, 빈칸은 제 너비).
  // CSS letter-spacing은 빈칸에도 붙어 빈칸이 음수 너비가 되며 글자가 겹치므로 word-spacing으로 되돌린다
  if (charPr.spacing.hangul < 0) rules.push(`word-spacing:${Math.round((-charPr.spacing.hangul / 100) * 1000) / 1000}em`);
  if (cssColor(charPr.shadeColor)) rules.push(`background-color:${charPr.shadeColor}`);
  if (charPr.supscript) rules.push("vertical-align:super", "font-size:" + `${Math.round(size * 70) / 100}pt`);
  if (charPr.subscript) rules.push("vertical-align:sub", "font-size:" + `${Math.round(size * 70) / 100}pt`);
  if (charPr.outline) rules.push("-webkit-text-stroke:0.4px currentColor", "color:transparent");
  return rules.join(";");
};

/** 그러데이션 → CSS 배경 그림 (한글 각도 90 = 왼쪽에서 오른쪽, 0 = 위에서 아래) */
const gradientCss = (gradation) => {
  const valid = gradation.colors.map((color) => cssColor(color)).filter(Boolean);
  const colors = valid.length > 1 ? valid : [...valid, ...valid];
  if (!colors.length) return null;
  if (gradation.type === "RADIAL" || gradation.type === "SQUARE" || gradation.type === "CONICAL") return `radial-gradient(${colors.join(", ")})`;
  return `linear-gradient(${(((180 - gradation.angle) % 360) + 360) % 360}deg, ${colors.join(", ")})`;
};

const fillRules = (fill) => {
  const rules = [];
  if (cssColor(fill.fill)) rules.push(`background-color:${fill.fill}`);
  const gradient = fill.gradation ? gradientCss(fill.gradation) : null;
  if (gradient) rules.push(`background-image:${gradient}`);
  return rules;
};

const ALIGN = { LEFT: "left", RIGHT: "right", CENTER: "center", JUSTIFY: "justify", DISTRIBUTE: "justify", DISTRIBUTE_SPACE: "justify" };

const paraCss = (header, paraPr) => {
  const rules = [`text-align:${ALIGN[paraPr.align] || "justify"}`];
  if (paraPr.align === "DISTRIBUTE" || paraPr.align === "DISTRIBUTE_SPACE") rules.push("text-align-last:justify");
  // 들여쓰기: 양수는 첫 줄 들여쓰기, 음수는 내어쓰기 (첫 줄은 왼쪽 여백에서, 나머지 줄은 더 안쪽에서)
  const indent = paraPr.indent;
  const left = paraPr.left + (indent < 0 ? -indent : 0);
  rules.push(`padding-left:${pt(left)}`, `padding-right:${pt(paraPr.right)}`, `text-indent:${pt(indent)}`);
  // 문단 위·아래 간격 (한글은 겹치지 않고 더한다 → margin 대신 padding)
  rules.push(`padding-top:${pt(paraPr.prev)}`, `padding-bottom:${pt(paraPr.next)}`);
  const { type, value } = paraPr.lineSpacing;
  // 한글은 줄 간격을 글자 아래에 더하고 칸(표)의 마지막 줄 뒤에는 더하지 않는다 → 칸 안에서는 --lh로 덜어 낸다 (app.css)
  if (type === "PERCENT") rules.push(`--lh:${Math.max(0.5, value / 100)}`, "line-height:var(--lh)");
  else if (type === "FIXED") rules.push(`line-height:${pt(value)}`);
  else if (type === "BETWEEN_LINES") rules.push(`line-height:calc(1.2em + ${pt(value)})`);
  else if (type === "AT_LEAST") rules.push(`line-height:max(1.2, ${pt(value)})`);
  if (paraPr.borderFillIDRef && paraPr.borderFillIDRef !== "0") {
    const fill = header.borderFill(paraPr.borderFillIDRef);
    if (fill) {
      for (const side of ["left", "right", "top", "bottom"]) {
        const css = borderCss(fill[side]);
        if (css !== "none") rules.push(`border-${side}:${css}`);
      }
      rules.push(...fillRules(fill));
    }
  }
  return rules.join(";");
};

const fillCss = (fill) => {
  const rules = [];
  for (const side of ["left", "right", "top", "bottom"]) rules.push(`border-${side}:${borderCss(fill[side])}`);
  rules.push(...fillRules(fill));
  return rules.join(";");
};

// ── 문단 머리 (글머리표·번호) ──────────────────────────────────────────
// 한글은 머리를 왼쪽 여백 자리에 그리고, 머리 너비 + 띄움(글자 크기의 textOffset%) 뒤에서 글을 시작한다.
// 자동 내어쓰기(autoIndent)면 둘째 줄부터도 글 시작 자리에 맞춘다.

// 기호 글꼴(Wingdings·Symbol) 자리의 글머리표 → 보통 글자
const SYMBOL_BULLETS = {
  "\uf06c": "●",
  "\uf06e": "■",
  "\uf06f": "□",
  "\uf071": "❑",
  "\uf075": "◆",
  "\uf076": "❖",
  "\uf077": "◆",
  "\uf09f": "•",
  "\uf0a1": "○",
  "\uf0a7": "▪",
  "\uf0a8": "□",
  "\uf0b7": "•",
  "\uf0d8": "➢",
  "\uf0e0": "→",
  "\uf0e8": "➔",
  "\uf0fc": "✓",
  "\uf0fe": "☑",
};

const bulletChar = (char) => {
  const value = SYMBOL_BULLETS[char] ?? char;
  // 그 밖의 기호 글꼴 자리(U+F000~F0FF)는 보통 글머리표로
  return /^[\uf000-\uf0ff]$/.test(value) ? "•" : value;
};

const COUNTER_STYLES = {
  DIGIT: "decimal",
  CIRCLED_DIGIT: "hwp-circled-decimal",
  ROMAN_CAPITAL: "upper-roman",
  ROMAN_SMALL: "lower-roman",
  LATIN_CAPITAL: "upper-alpha",
  LATIN_SMALL: "lower-alpha",
  CIRCLED_LATIN_CAPITAL: "hwp-circled-upper-alpha",
  CIRCLED_LATIN_SMALL: "hwp-circled-lower-alpha",
  HANGUL_SYLLABLE: "hwp-hangul",
  CIRCLED_HANGUL_SYLLABLE: "hwp-circled-hangul",
  HANGUL_JAMO: "hwp-hangul-jamo",
  CIRCLED_HANGUL_JAMO: "hwp-circled-hangul-jamo",
  HANGUL_PHONETIC: "korean-hangul-formal",
  IDEOGRAPH: "cjk-decimal",
  CIRCLED_IDEOGRAPH: "cjk-decimal",
};

const counterStyle = (name, system, symbols) =>
  `@counter-style ${name}{system:${system};symbols:${symbols
    .split(" ")
    .map((item) => `"${item}"`)
    .join(" ")};fallback:decimal}`;

const COUNTER_RULES = [
  counterStyle("hwp-circled-decimal", "fixed", "① ② ③ ④ ⑤ ⑥ ⑦ ⑧ ⑨ ⑩ ⑪ ⑫ ⑬ ⑭ ⑮ ⑯ ⑰ ⑱ ⑲ ⑳"),
  counterStyle("hwp-circled-upper-alpha", "fixed", "Ⓐ Ⓑ Ⓒ Ⓓ Ⓔ Ⓕ Ⓖ Ⓗ Ⓘ Ⓙ Ⓚ Ⓛ Ⓜ Ⓝ Ⓞ Ⓟ Ⓠ Ⓡ Ⓢ Ⓣ Ⓤ Ⓥ Ⓦ Ⓧ Ⓨ Ⓩ"),
  counterStyle("hwp-circled-lower-alpha", "fixed", "ⓐ ⓑ ⓒ ⓓ ⓔ ⓕ ⓖ ⓗ ⓘ ⓙ ⓚ ⓛ ⓜ ⓝ ⓞ ⓟ ⓠ ⓡ ⓢ ⓣ ⓤ ⓥ ⓦ ⓧ ⓨ ⓩ"),
  counterStyle("hwp-hangul", "alphabetic", "가 나 다 라 마 바 사 아 자 차 카 타 파 하"),
  counterStyle("hwp-circled-hangul", "fixed", "㉮ ㉯ ㉰ ㉱ ㉲ ㉳ ㉴ ㉵ ㉶ ㉷ ㉸ ㉹ ㉺ ㉻"),
  counterStyle("hwp-hangul-jamo", "alphabetic", "ㄱ ㄴ ㄷ ㄹ ㅁ ㅂ ㅅ ㅇ ㅈ ㅊ ㅋ ㅌ ㅍ ㅎ"),
  counterStyle("hwp-circled-hangul-jamo", "fixed", "㉠ ㉡ ㉢ ㉣ ㉤ ㉥ ㉦ ㉧ ㉨ ㉩ ㉪ ㉫ ㉬ ㉭"),
];

const LEVELS = 10;
const counterName = (numbering, level) => `hwpn${numbering}-${level}`;
const cssString = (text) => `"${String(text).replace(/["\\]/g, (ch) => `\\${ch}`).replace(/\n/g, " ")}"`;

/** 번호 머리 글 "^1." → CSS content와 어림 너비(em) */
const numberContent = (numbering, text) => {
  const parts = [];
  let width = 0;
  for (const piece of String(text).split(/(\^\d)/)) {
    if (!piece) continue;
    const match = /^\^(\d)$/.exec(piece);
    if (match) {
      const level = Math.max(0, Number(match[1]) - 1);
      const format = numbering.levels.find((item) => item.level === level + 1)?.numFormat || "DIGIT";
      const style = COUNTER_STYLES[format] || "decimal";
      parts.push(`counter(${counterName(numbering.id, level)},${style})`);
      width += style === "decimal" || style.endsWith("roman") ? 0.6 : style.endsWith("alpha") ? 0.65 : 1;
    } else {
      parts.push(cssString(piece));
      for (const ch of piece) width += /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af\u2460-\u24ff\u3200-\u32ff]/.test(ch) ? 1 : /[0-9A-Za-z]/.test(ch) ? 0.6 : 0.35;
    }
  }
  return { content: parts.join(" "), width };
};

/** 문단 모양의 머리 CSS (없으면 빈 목록) */
const headCss = (header, scope, id, paraPr) => {
  const { type, idRef, level } = paraPr.heading || {};
  if (!type || type === "NONE") return [];
  let head;
  let content;
  let width;
  const counters = [];
  if (type === "BULLET") {
    const bullet = header.bullet(idRef);
    if (!bullet || bullet.image || !bullet.char) return [];
    head = bullet.head;
    const char = bulletChar(bullet.char);
    content = cssString(char);
    // 좁은 글머리표(-, –, ·)는 반 글자 폭, 나머지(□, ○, • …)는 한 글자 폭
    width = /^[-–‐−·*+>]$/.test(char) ? 0.5 : 1;
  } else {
    const numbering = header.numbering(idRef || 1);
    if (!numbering) return [];
    head = numbering.levels.find((item) => item.level === level + 1);
    if (!head?.text) return [];
    ({ content, width } = numberContent(numbering, head.text));
    const resets = [];
    for (let deeper = level + 1; deeper < LEVELS; deeper += 1) {
      const start = numbering.levels.find((item) => item.level === deeper + 1)?.start ?? 1;
      resets.push(`${counterName(numbering.id, deeper)} ${start - 1}`);
    }
    counters.push(`counter-increment:${counterName(numbering.id, level)}`);
    if (resets.length) counters.push(`counter-reset:${resets.join(" ")}`);
  }
  const gap = (head?.textOffset ?? 50) / 100;
  const look = head && head.charPrIDRef && head.charPrIDRef !== "4294967295" ? header.charPr(head.charPrIDRef) : null;
  const before = [`content:${content}`, "display:inline-block", `min-width:${width}em`, `margin-right:${gap}em`, "text-indent:0", "text-align:left", "white-space:pre"];
  if (look) {
    const fonts = header.fontsOf(look);
    before.push(`font-family:${fontStack(fonts.hangul, fonts.latin)}`, `font-size:${sizeOf(look)}pt`, `color:${cssColor(look.textColor, "#000000")}`, `font-weight:${look.bold ? 700 : 400}`);
  }
  const lines = [];
  if (counters.length) lines.push(`${scope} .pp-${id}{${counters.join(";")}}`);
  lines.push(`${scope} .pp-${id}::before{${before.join(";")}}`);
  // 자동 내어쓰기: 둘째 줄을 머리 뒤 글 시작 자리에 맞춘다 (들여쓰기가 따로 없을 때)
  if (head?.autoIndent !== false && !paraPr.indent) {
    const hang = Math.round((width + gap) * 100) / 100;
    lines.push(`${scope} .pp-${id}{padding-left:calc(${pt(paraPr.left)} + ${hang}em);text-indent:-${hang}em}`, `${scope} .pp-${id}.has-right-tab{padding-left:${pt(paraPr.left)}}`);
  }
  return lines;
};

/** 문서 첫머리에서 번호를 시작 값으로 (번호 모양 start) */
const counterResets = (header, scope) => {
  const resets = [];
  for (const id of header.numberingIds?.() || []) {
    const numbering = header.numbering(id);
    if (!numbering) continue;
    for (const head of numbering.levels) if (head.level >= 1 && head.level <= LEVELS) resets.push(`${counterName(numbering.id, head.level - 1)} ${head.start - 1}`);
  }
  return resets.length ? [`${scope} .kodocs-editor{counter-reset:${resets.join(" ")}}`] : [];
};

/**
 * 문서 header 전체 → CSS 글. 문서 화면 바깥(.page) 안에서만 쓰이게 앞에 scope를 붙인다.
 * @param {ReturnType<import("../../../hwpx/header.js").createHeader>} header
 */
export const headerCss = (header, scope = ".kodocs") => {
  const lines = [...COUNTER_RULES, ...counterResets(header, scope)];
  for (const id of header.charPrIds()) {
    const charPr = header.charPr(id);
    if (charPr) lines.push(`${scope} .cp-${id}{${charCss(header, charPr)}}`);
  }
  for (const id of header.paraPrIds()) {
    const paraPr = header.paraPr(id);
    if (paraPr) lines.push(`${scope} .pp-${id}{${paraCss(header, paraPr)}}`, ...headCss(header, scope, id, paraPr));
  }
  for (const id of header.borderFillIds()) {
    const fill = header.borderFill(id);
    if (fill) lines.push(`${scope} td.bf-${id}{${fillCss(fill)}}`);
  }
  return lines.join("\n");
};
