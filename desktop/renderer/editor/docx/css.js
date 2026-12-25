// DOCX 글자 모양·문단 모양·칸 테두리 → 화면 CSS (hwpx/css.js와 같은 이름: .cp-<번호>, .pp-<번호>, td.bf-<번호>).
// 번호는 styles.js가 매긴 짝 번호이고, 값은 스타일까지 겹친 결과다. 길이는 HWPUNIT(1/100 pt).
import { cssColor, fontStack, pt } from "../styles.js";

// Word의 "한 줄"은 글꼴이 정한 줄 높이다. 자주 쓰는 글꼴의 줄 높이(글자 크기 배)를 어림한다.
// 값은 Word(16.0, 호환 모드 15)가 한글과 숫자가 섞인 줄을 줄 간격 1로 그린 높이를 8~20pt에서 잰 것 (2026-11-23).
// 한글이 든 줄은 한글 글꼴의 줄 높이를 따른다: 바탕·굴림·돋움 계열은 1.3배, 맑은 고딕은 1.73배.
const LINE_FACTORS = [
  [/맑은 고딕|Malgun/i, 1.73],
  [/함초롬|HCR ?(Batang|Dotum)|Hamchorom/i, 1.7],
  [/나눔바른고딕|NanumBarunGothic/i, 1.5],
  [/나눔고딕|NanumGothic/i, 1.62],
  [/바탕|굴림|돋움|궁서|휴먼|KoPub|나눔|Nanum|Gulim|Dotum|Batang|Gungsuh/i, 1.3],
  [/Calibri|Aptos/i, 1.22],
  [/Cambria/i, 1.17],
  [/Arial|Helvetica|Times|Georgia|Verdana|Tahoma|Segoe/i, 1.15],
];
const lineFactor = (look) => {
  const face = `${look?.fonts?.hangul || ""} ${look?.fonts?.latin || ""}`;
  return LINE_FACTORS.find(([pattern]) => pattern.test(face))?.[1] ?? 1.2;
};

const BORDER_STYLES = { NONE: "none", SOLID: "solid", DOT: "dotted", DASH: "dashed", DASH_DOT: "dashed", DASH_DOT_DOT: "dashed", DOUBLE_SLIM: "double" };
const borderWidth = (width) => {
  const mm = parseFloat(String(width));
  if (!Number.isFinite(mm)) return "1px";
  return `${Math.max(1, Math.round(((mm / 25.4) * 96) * 100) / 100)}px`;
};
const borderCss = (side) => {
  const style = BORDER_STYLES[side?.type] || (side?.type && side.type !== "NONE" ? "solid" : "none");
  if (style === "none") return "none";
  return `${style === "double" ? "3px" : borderWidth(side.width)} ${style} ${cssColor(side.color, "#000")}`;
};

// 한글 글자가 없는 서양 글꼴. 한글 글꼴로 이런 글꼴을 고른 문서는 Word가 한글을 바탕으로 그린다
const LATIN_ONLY = /^(Arial|Arial Narrow|Calibri|Calibri Light|Cambria|Times New Roman|Verdana|Tahoma|Georgia|Segoe UI|Helvetica|Consolas|Courier New|Aptos|Garamond|Trebuchet MS|Century Gothic|Book Antiqua|Palatino Linotype)$/i;

const stackOf = (look) => fontStack(look.fonts.latin, LATIN_ONLY.test(look.fonts.hangul || "") ? "바탕" : look.fonts.hangul);

/** 글자 너비 (em). 화면에 실제로 쓰이는 글꼴로 잰다 */
const widths = new Map();
let ruler = null;
export const advanceOf = (look, char) => {
  if (typeof document === "undefined") return char === "가" ? 1 : 0.34;
  const stack = stackOf(look), key = `${char}${stack}`;
  if (!widths.has(key)) {
    ruler ||= document.createElement("canvas").getContext("2d");
    ruler.font = `100px ${stack}`;
    widths.set(key, Math.round(ruler.measureText(char).width * 10) / 1000);
  }
  return widths.get(key);
};
// 뒤늦게 온 글꼴로 다시 재게 한다 (CSS를 다시 쓰는 것은 editor.js)
if (typeof document !== "undefined") document.fonts?.addEventListener("loadingdone", () => widths.clear());
/** 빈칸을 한글 글자의 절반 너비로 만들려면 더할 너비 (em) */
export const spaceGap = (look) => Math.max(0, Math.round((advanceOf(look, "가") / 2 - advanceOf(look, " ")) * 1000) / 1000);

const charCss = (look, balance) => {
  const hangul = LATIN_ONLY.test(look.fonts.hangul || "") ? "바탕" : look.fonts.hangul;
  const stack = stackOf(look);
  const rules = [`font-family:${stack}`, `font-size:${look.size}pt`, `color:${cssColor(look.textColor, "#000000")}`];
  // 이 글자의 "한 줄" 높이(글자 크기 배). 배수 줄 간격 문단에서 줄 높이 = 배수 × 글꼴마다의 한 줄 (staticCss)
  rules.push(`--lf:${lineFactor({ fonts: { hangul, latin: look.fonts.latin } })}`);
  rules.push(`font-weight:${look.bold ? 700 : 400}`, `font-style:${look.italic ? "italic" : "normal"}`);
  const decorations = [];
  if (look.underline) decorations.push("underline");
  if (look.strike) decorations.push("line-through");
  rules.push(`text-decoration:${decorations.length ? decorations.join(" ") : "none"}`);
  if (look.underline?.shape === "double" || look.strike?.shape === "DOUBLE") rules.push("text-decoration-style:double");
  else if (/dot/i.test(look.underline?.shape || "")) rules.push("text-decoration-style:dotted");
  else if (/dash/i.test(look.underline?.shape || "")) rules.push("text-decoration-style:dashed");
  else if (/wav/i.test(look.underline?.shape || "")) rules.push("text-decoration-style:wavy");
  if (cssColor(look.underline?.color)) rules.push(`text-decoration-color:${look.underline.color}`);
  if (look.letterSpacing) rules.push(`--ls:${look.letterSpacing}pt`);
  if (balance) rules.push(`word-spacing:${spaceGap(look)}em`);
  rules.push(`letter-spacing:${look.letterSpacing ? `${look.letterSpacing}pt` : "normal"}`);
  if (cssColor(look.shadeColor)) rules.push(`background-color:${look.shadeColor}`);
  // 첨자의 높이는 Word가 그리는 만큼 (글꼴마다 조금 다르다: 위로 0.34~0.46, 아래로 0.06~0.16)
  const lift = (ratio) => `vertical-align:${Math.round(look.size * ratio * 100) / 100}pt`;
  if (look.supscript) rules.push(lift(0.36), "line-height:0", `font-size:${Math.round(look.size * 65) / 100}pt`);
  if (look.subscript) rules.push(lift(-0.12), "line-height:0", `font-size:${Math.round(look.size * 65) / 100}pt`);
  if (look.raise) rules.push("position:relative", `top:${-look.raise}pt`);
  if (look.caps) rules.push("text-transform:uppercase");
  if (look.smallCaps) rules.push("font-variant:small-caps");
  if (look.scale && look.scale !== 100) rules.push(`font-stretch:${Math.max(50, Math.min(200, look.scale))}%`);
  if (look.outline) rules.push("-webkit-text-stroke:0.4px currentColor", "color:transparent");
  // 숨긴 글(w:vanish): Word 화면처럼 감추면 고칠 수 없어서 흐리게 보인다
  if (look.hidden) rules.push("opacity:0.45", "text-decoration:underline dotted");
  return rules.join(";");
};

const ALIGN = { LEFT: "left", RIGHT: "right", CENTER: "center", JUSTIFY: "justify", DISTRIBUTE: "justify" };

const paraCss = (header, para) => {
  const rules = [`text-align:${ALIGN[para.align] || "left"}`];
  if (para.align === "DISTRIBUTE") rules.push("text-align-last:justify");
  // 들여쓰기: 양수는 첫 줄 들여쓰기, 음수는 내어쓰기 (첫 줄은 왼쪽 여백에서, 나머지 줄은 더 안쪽에서)
  const indent = para.indent;
  rules.push(`padding-left:${pt(para.left)}`, `padding-right:${pt(para.right)}`, `text-indent:${pt(indent)}`);
  // 문단 위·아래 간격. Word는 앞 문단의 아래 간격과 다음 문단의 위 간격 가운데 큰 쪽만 둔다(더하지 않는다).
  // 여기서는 각자 다 두고, 맞닿은 두 문단의 겹치는 몫은 plugins.js(spacingPlugin)가 뒤 문단의 위 간격에서 뺀다.
  // 테두리가 있는 변: Word는 글과 테두리 사이에 w:space만 두고 위·아래 간격은 테두리 바깥에 둔다
  const top = para.borders?.top, bottom = para.borders?.bottom;
  const hasTop = top && top.type !== "NONE", hasBottom = bottom && bottom.type !== "NONE";
  if (hasTop) rules.push(`padding-top:${top.space || 0}pt`, `margin-top:${pt(para.prev)}`);
  else rules.push(`padding-top:${pt(para.prev)}`);
  if (hasBottom) rules.push(`padding-bottom:${bottom.space || 0}pt`, `margin-bottom:${pt(para.next)}`);
  else rules.push(`padding-bottom:${pt(para.next)}`);
  const { type, value } = para.lineSpacing;
  const factor = lineFactor(header.paragraphLook(para.id));
  // 칸 안 마지막 줄의 줄 간격을 덜어 내는 규칙(app.css)이 --lh를 쓴다
  if (type === "PERCENT") rules.push(`--lh:${Math.max(0.5, (value / 100) * factor)}`, "line-height:var(--lh)");
  else if (type === "FIXED") rules.push(`line-height:${pt(value)}`);
  else if (type === "AT_LEAST") rules.push(`line-height:max(${factor}em, ${pt(value)})`);
  for (const side of ["top", "bottom", "left", "right"]) {
    const css = borderCss(para.borders?.[side]);
    if (css !== "none") rules.push(`border-${side}:${css}`);
  }
  if (cssColor(para.shade)) rules.push(`background-color:${para.shade}`);
  // 한글 낱말 가운데서도 줄을 바꾸는 문단 (영문 낱말은 그대로 둔다)
  if (para.breakWords) rules.push("word-break:normal");
  return rules.join(";");
};

/** 맞붙은 테두리(border-collapse)가 칸 안쪽으로 차지하는 몫 (px). 브라우저는 1px보다 가는 선도 1px로 잡는다 */
const insideEdge = (side) => {
  const css = borderCss(side), width = parseFloat(css) * (/^[\d.]+pt/.test(css) ? 96 / 72 : 1);
  return width > 0 ? Math.max(1, Math.floor(width)) / 2 : 0;
};

const fillCss = (fill) => {
  const rules = [];
  for (const side of ["left", "right", "top", "bottom"]) rules.push(`border-${side}:${borderCss(fill[side])}`);
  if (cssColor(fill.fill)) rules.push(`background-color:${fill.fill}`);
  if (fill.margins) {
    for (const side of ["top", "bottom"]) rules.push(`padding-${side}:${(fill.margins[side] || 0) / 20}pt`);
    // Word의 칸 여백은 테두리 가운데에서 잰다. 테두리 몫을 빼지 않으면 글 폭이 Word보다 좁아 줄이 먼저 바뀐다
    for (const side of ["left", "right"]) rules.push(`padding-${side}:max(0px, ${(fill.margins[side] || 0) / 20}pt - ${insideEdge(fill[side])}px)`);
  }
  return rules.join(";");
};

/** DOCX만 쓰는 화면 모양 (감싸개, 목록 번호, 지운 글, 쪽 나누기 표시) */
const staticCss = (scope) =>
  [
    // Word 표 칸의 기본 안 여백 (좌우 5.4pt, 위아래 0). 한글과 달리 칸 첫 줄 위·마지막 줄 아래의 줄 간격을 덜지 않는다
    `${scope} .kodocs-editor td{padding:0 5.4pt}`,
    // 한글과 영문·숫자 사이의 자동 간격(글자 크기의 1/4)과 넓히지 않을 빈칸 (spaces.js가 표시한다).
    // 브라우저의 text-autospace는 1/8만 띄워 줄이 Word보다 늦게 바뀐다
    `${scope} .kodocs-editor{text-autospace:no-autospace}`,
    `${scope} .docx-as{letter-spacing:calc(var(--ls, 0pt) + 0.25em)}`,
    `${scope} .docx-sp{word-spacing:0}`,
    // 낱말 단위로 줄을 바꾸는 문단의 기호 앞뒤: 끊지 않는 글자(U+2060)를 둔다. 문서 글에는 들어가지 않고,
    // 그리지 않으므로(hidden) 인쇄한 PDF에서 찾거나 복사할 때도 섞이지 않는다
    `${scope} .docx-nb::after{content:"\\2060";visibility:hidden}`,
    `${scope} .kodocs-editor td > p:first-child,${scope} .kodocs-editor td > p:last-child{margin-top:0;margin-bottom:0}`,
    // 한글 표의 바깥 여백(1mm, app.css)은 Word 표에 없다. Word는 표 바로 위·아래에 앞뒤 문단을 붙인다
    `${scope} .kodocs-editor table.hwp-table{margin-top:0;margin-bottom:0}`,
    `${scope} .wrap-hyperlink{cursor:text}`,
    `${scope} .wrap-ins,${scope} .wrap-moveTo{text-decoration:underline;text-decoration-color:#2f6fec}`,
    `${scope} .wrap-sdt{background:rgba(47,111,236,0.07);border-radius:2px}`,
    `${scope} .docx-num{display:inline-block;text-indent:0;white-space:pre}`,
    `${scope} .docx-del{color:#c0392b;text-decoration:line-through}`,
    `${scope} .docx-page-break{display:inline-block;width:0;border-left:1px dashed #9aa5b8;height:1em;vertical-align:middle}`,
    // 위 첨자·각주 번호는 줄을 높이지 않는다 (Word처럼)
    `${scope} .hwp-note{line-height:0}`,
    `${scope} .docx-note-line{display:inline-block;width:144pt;border-top:0.6pt solid currentColor;vertical-align:0.2em}`,
    `${scope} .docx-comment{display:inline-block;width:6px;height:6px;margin:0 1px;border-radius:50%;background:#e6a23c;vertical-align:super}`,
    `${scope} .docx-ctx-top{padding-top:0 !important;margin-top:0 !important}`,
    `${scope} .docx-ctx-bottom{padding-bottom:0 !important;margin-bottom:0 !important}`,
    `${scope} .block-object.kind-hidden{display:none}`,
    `${scope} .block-object{padding:2pt 4pt;border:1px dashed #c3cad6;color:#6b7383;font-size:9pt;user-select:none}`,
  ].join("\n");

/**
 * DOCX 모양 전체 → CSS 글
 * @param {ReturnType<import("../../../docx/styles.js").createDocxStyles>} header
 */
export const docxCss = (header, scope = ".kodocs") => {
  const lines = [staticCss(scope)];
  for (const id of header.charPrIds()) {
    const look = header.charPr(id);
    if (look) lines.push(`${scope} .cp-${id}{${charCss(look, header.balanceSpaces)}}`);
  }
  for (const id of header.paraPrIds()) {
    const para = header.paraPr(id);
    if (para) lines.push(`${scope} .pp-${id}{${paraCss(header, para)}}`);
    // 한 줄보다 좁은 배수 줄 간격: 문단 글꼴로 정한 줄 높이가 글자 글꼴보다 작으면 줄이 겹친다.
    // 글자 모양(.cp-)마다 한 줄 높이(--lf)를 두고 문단의 글자(링크 등 감싸개 안 포함)에 그 글꼴로 배수를 곱한다. 글상자 속 문단은 따로 정한다
    if (para?.lineSpacing.type === "PERCENT" && para.lineSpacing.value < 100) {
      const m = Math.max(0.05, para.lineSpacing.value / 100);
      const sel = [`p.pp-${id}[class*="cp-"]`, `p.pp-${id} > [class*="cp-"]`, `p.pp-${id} > * > [class*="cp-"]`].map((item) => `${scope} .kodocs-editor ${item}`).join(",");
      lines.push(`${sel}{line-height:max(0.5em, calc(${m} * var(--lf, 1.2) * 1em))}`);
    }
  }
  for (const id of header.borderFillIds()) {
    const fill = header.borderFill(id);
    if (fill) lines.push(`${scope} .kodocs-editor td.bf-${id}{${fillCss(fill)}}`);
  }
  return lines.join("\n");
};
