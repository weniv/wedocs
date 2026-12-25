// DOCX 목록 번호 (word/numbering.xml). 문단은 w:numPr(numId, ilvl)로 목록 정의를 가리키고, 번호 글(1. 가. • …)은
// Word가 그릴 때 센다. 여기서는 정의를 읽어 번호 글을 세고(화면·AI 읽기), 새 목록 정의를 더한다(AI가 넣는 목록).
//
// numId → w:num → w:abstractNum(수준 0~8: 시작 번호, 번호 모양, 번호 글 틀 "%1.", 들여쓰기)
// 같은 abstractNum을 쓰는 목록은 번호를 이어 센다. 수준의 startOverride가 있는 목록은 따로 센다.
import { child, elements, parseXml } from "../common/xml.js";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const val = (el) => (el ? el.attrs["w:val"] : undefined);
const num = (value, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

// ── 번호 모양 ────────────────────────────────────────────────────────

const roman = (n) => {
  if (n <= 0 || n >= 4000) return String(n);
  const table = [
    [1000, "M"],
    [900, "CM"],
    [500, "D"],
    [400, "CD"],
    [100, "C"],
    [90, "XC"],
    [50, "L"],
    [40, "XL"],
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"],
  ];
  let out = "";
  let rest = n;
  for (const [value, letters] of table) {
    while (rest >= value) {
      out += letters;
      rest -= value;
    }
  }
  return out;
};
/** A, B, … Z, AA, BB … (Word 방식: 같은 글자를 겹친다) */
const letters = (n) => {
  if (n <= 0) return String(n);
  const letter = String.fromCharCode(65 + ((n - 1) % 26));
  return letter.repeat(Math.floor((n - 1) / 26) + 1);
};
const cycle = (list) => (n) => (n > 0 ? list[(n - 1) % list.length] : String(n));
const GANADA = cycle([..."가나다라마바사아자차카타파하"]);
const CHOSUNG = cycle([..."ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ"]);
const CIRCLED = (n) => (n >= 1 && n <= 20 ? String.fromCharCode(0x2460 + n - 1) : `(${n})`);
const DIGITS_KO = ["", "일", "이", "삼", "사", "오", "육", "칠", "팔", "구"];
const koreanDigital = (n) => {
  if (n <= 0 || n >= 10000) return String(n);
  const units = ["", "십", "백", "천"];
  const digits = String(n).split("").map(Number);
  return digits
    .map((digit, index) => {
      const unit = units[digits.length - 1 - index];
      if (!digit) return "";
      return (digit === 1 && unit ? "" : DIGITS_KO[digit]) + unit;
    })
    .join("");
};
const COUNTING_KO = ["", "하나", "둘", "셋", "넷", "다섯", "여섯", "일곱", "여덟", "아홉", "열"];
const DIGITS_HANJA = ["〇", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
const hanja = (n) => {
  if (n <= 0 || n >= 100) return String(n).split("").map((digit) => DIGITS_HANJA[Number(digit)]).join("");
  if (n < 10) return DIGITS_HANJA[n];
  const tens = Math.floor(n / 10);
  return `${tens > 1 ? DIGITS_HANJA[tens] : ""}十${n % 10 ? DIGITS_HANJA[n % 10] : ""}`;
};
const ORDINAL = (n) => {
  const tail = n % 100 >= 11 && n % 100 <= 13 ? "th" : { 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th";
  return `${n}${tail}`;
};

/** 번호 하나를 번호 모양으로 */
export const formatNumber = (n, format) => {
  switch (format) {
    case "decimalZero":
      return n < 10 ? `0${n}` : String(n);
    case "upperRoman":
      return roman(n);
    case "lowerRoman":
      return roman(n).toLowerCase();
    case "upperLetter":
      return letters(n);
    case "lowerLetter":
      return letters(n).toLowerCase();
    case "ordinal":
      return ORDINAL(n);
    case "ganada":
      return GANADA(n);
    case "chosung":
      return CHOSUNG(n);
    case "decimalEnclosedCircle":
    case "decimalEnclosedCircleChinese":
    case "ideographEnclosedCircle":
      return CIRCLED(n);
    case "decimalEnclosedParen":
      return `(${n})`;
    case "numberInDash":
      return `- ${n} -`;
    case "decimalEnclosedFullstop":
      return `${n}.`;
    case "decimalFullWidth":
    case "decimalFullWidth2":
      return String(n).replace(/\d/g, (digit) => String.fromCharCode(0xff10 + Number(digit)));
    case "koreanDigital":
    case "koreanLegal":
      return koreanDigital(n);
    case "koreanCounting":
      return COUNTING_KO[n] || String(n);
    case "koreanDigital2":
    case "ideographDigital":
    case "ideographTraditional":
    case "chineseCounting":
    case "chineseCountingThousand":
    case "japaneseCounting":
      return hanja(n);
    case "none":
      return "";
    default:
      return String(n);
  }
};

// Symbol·Wingdings 글꼴의 글머리 글자(사용자 영역 글자) → 보통 글자
const SYMBOL_BULLETS = { 0xb7: "•", 0xa7: "▪", 0xd8: "➢", 0xfc: "✓", 0x76: "❖", 0x6e: "■", 0x71: "❑", 0x6c: "●", 0xa8: "◆", 0x9f: "•", 0x77: "◆", 0x75: "◆", 0xaf: "★" };
/** 글머리 기호 글 (lvlText와 그 수준 글꼴) */
export const bulletText = (text, font = "") => {
  const value = String(text ?? "");
  if (!value) return "";
  const code = value.codePointAt(0);
  const symbolFont = /symbol|wingdings|webdings/i.test(font);
  if (code >= 0xf000 && code <= 0xf0ff) return SYMBOL_BULLETS[code - 0xf000] || "•";
  if (symbolFont) return SYMBOL_BULLETS[code] || "•";
  if (value === "o" && /courier/i.test(font)) return "◦";
  return value;
};

// ── 정의 읽기 ────────────────────────────────────────────────────────

const parseLevel = (lvl) => {
  if (!lvl) return null;
  const rFonts = child(child(lvl, "w:rPr"), "w:rFonts");
  return {
    ilvl: num(lvl.attrs["w:ilvl"]),
    start: num(val(child(lvl, "w:start")), 1),
    format: val(child(lvl, "w:numFmt")) || "decimal",
    text: val(child(lvl, "w:lvlText")) ?? "",
    align: val(child(lvl, "w:lvlJc")) || "left",
    suffix: val(child(lvl, "w:suff")) || "tab",
    legal: !!child(lvl, "w:isLgl"),
    restart: child(lvl, "w:lvlRestart") ? num(val(child(lvl, "w:lvlRestart"))) : null,
    font: rFonts?.attrs["w:ascii"] || rFonts?.attrs["w:hAnsi"] || "",
    pPr: child(lvl, "w:pPr"),
    rPr: child(lvl, "w:rPr"),
  };
};

const EMPTY_NUMBERING = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:numbering xmlns:w="${W}"></w:numbering>`;

/**
 * @param {import("./package.js").DocxDocument} doc
 */
export const createNumbering = (doc) => {
  let xml = doc.relatedPart?.("numbering") || null;
  let cache = null;

  const read = () => {
    if (cache) return cache;
    const abstracts = new Map();
    const nums = new Map();
    for (const el of elements(xml?.root, "w:abstractNum")) {
      abstracts.set(el.attrs["w:abstractNumId"], {
        el,
        levels: new Map(elements(el, "w:lvl").map((lvl) => [num(lvl.attrs["w:ilvl"]), parseLevel(lvl)])),
        numStyleLink: val(child(el, "w:numStyleLink")) || null,
      });
    }
    for (const el of elements(xml?.root, "w:num")) {
      const overrides = new Map();
      for (const override of elements(el, "w:lvlOverride")) {
        const ilvl = num(override.attrs["w:ilvl"]);
        const start = child(override, "w:startOverride");
        overrides.set(ilvl, { start: start ? num(val(start)) : null, level: parseLevel(child(override, "w:lvl")) });
      }
      nums.set(el.attrs["w:numId"], { abstractId: val(child(el, "w:abstractNumId")), overrides });
    }
    cache = { abstracts, nums };
    return cache;
  };

  /** 목록 스타일(numStyleLink)이 가리키는 목록의 abstractNum */
  const linkedAbstract = (styleId, depth = 0) => {
    if (depth > 4) return null;
    const styles = doc.relatedPart?.("styles");
    const style = elements(styles?.root, "w:style").find((item) => item.attrs["w:styleId"] === styleId);
    const numId = val(child(child(child(style, "w:pPr"), "w:numPr"), "w:numId"));
    const entry = numId ? read().nums.get(numId) : null;
    const abstract = entry ? read().abstracts.get(entry.abstractId) : null;
    return abstract?.numStyleLink ? linkedAbstract(abstract.numStyleLink, depth + 1) : abstract ? { id: entry.abstractId, abstract } : null;
  };

  /** 목록의 abstractNum: { id, abstract } */
  const abstractOf = (numId) => {
    const entry = read().nums.get(String(numId));
    if (!entry) return null;
    const abstract = read().abstracts.get(entry.abstractId);
    if (!abstract) return null;
    if (abstract.numStyleLink) return linkedAbstract(abstract.numStyleLink) || { id: entry.abstractId, abstract };
    return { id: entry.abstractId, abstract };
  };

  /** 목록 numId의 수준 ilvl 정의 (덮어쓴 것까지) */
  const level = (numId, ilvl = 0) => {
    const entry = read().nums.get(String(numId));
    if (!entry) return null;
    const override = entry.overrides.get(Number(ilvl));
    if (override?.level) return override.level;
    const base = abstractOf(numId)?.abstract.levels.get(Number(ilvl)) || null;
    if (base && override?.start !== null && override?.start !== undefined) return { ...base, start: override.start };
    return base;
  };

  /**
   * 번호 세기: 문서 차례로 부르면 문단마다 번호 글을 준다.
   * @returns {(numId, ilvl) => { text, level } | null}
   */
  const counter = () => {
    const counts = new Map(); // 셈 열쇠 → [수준별 번호]
    return (numId, ilvl = 0) => {
      const entry = read().nums.get(String(numId));
      const found = abstractOf(numId);
      if (!entry || !found) return null;
      const lvl = level(numId, ilvl);
      if (!lvl) return null;
      // startOverride가 있는 목록은 따로 센다
      const own = [...entry.overrides.values()].some((item) => item.start !== null || item.level);
      const key = own ? `num:${numId}` : `abs:${found.id}`;
      if (!counts.has(key)) counts.set(key, []);
      const values = counts.get(key);
      const depth = Number(ilvl);
      values[depth] = values[depth] === undefined ? lvl.start : values[depth] + 1;
      // 아래 수준은 다시 센다 (lvlRestart가 0이면 다시 세지 않는다)
      for (let deeper = depth + 1; deeper < 9; deeper += 1) {
        const inner = level(numId, deeper);
        if (inner?.restart === 0) continue;
        if (inner?.restart && inner.restart - 1 > depth) continue;
        values[deeper] = undefined;
      }
      if (lvl.format === "bullet") return { text: bulletText(lvl.text, lvl.font), level: lvl };
      const text = String(lvl.text).replace(/%([1-9])/g, (_whole, digit) => {
        const at = Number(digit) - 1;
        const other = at === depth ? lvl : level(numId, at);
        const value = values[at] ?? other?.start ?? 1;
        const format = lvl.legal && at !== depth ? "decimal" : other?.format || "decimal";
        return formatNumber(value, format);
      });
      return { text, level: lvl };
    };
  };

  /**
   * 새 목록 정의를 더하고 numId를 돌려준다 (AI가 넣는 목록).
   * @param {"bullet"|"decimal"} kind
   */
  const addList = (kind = "bullet") => {
    if (!xml) {
      xml = doc.relatedPart("numbering", { create: () => EMPTY_NUMBERING });
      if (!xml) xml = parseXml(EMPTY_NUMBERING);
    }
    const { abstracts, nums } = read();
    const nextId = (ids) => String(Math.max(-1, ...[...ids].map(Number).filter(Number.isFinite)) + 1);
    const abstractId = nextId(abstracts.keys());
    const numId = String(Math.max(0, ...[...nums.keys()].map(Number).filter(Number.isFinite)) + 1);
    const BULLETS = ["●", "○", "■"];
    const FORMATS = [
      ["decimal", "%1."],
      ["ganada", "%2."],
      ["decimal", "%3)"],
    ];
    const levels = Array.from({ length: 9 }, (_item, ilvl) => {
      const bullet = kind === "bullet";
      const [format, text] = bullet ? ["bullet", BULLETS[ilvl % 3]] : FORMATS[ilvl % 3];
      const left = 400 + ilvl * 400;
      return {
        name: "w:lvl",
        attrs: { "w:ilvl": String(ilvl) },
        children: [
          { name: "w:start", attrs: { "w:val": "1" }, children: [] },
          { name: "w:numFmt", attrs: { "w:val": format }, children: [] },
          { name: "w:lvlText", attrs: { "w:val": text }, children: [] },
          { name: "w:lvlJc", attrs: { "w:val": "left" }, children: [] },
          { name: "w:pPr", attrs: {}, children: [{ name: "w:ind", attrs: { "w:left": String(left), "w:hanging": "400" }, children: [] }] },
        ],
      };
    });
    const abstract = {
      name: "w:abstractNum",
      attrs: { "w:abstractNumId": abstractId },
      children: [{ name: "w:multiLevelType", attrs: { "w:val": "hybridMultilevel" }, children: [] }, ...levels],
    };
    // abstractNum은 모두 w:num 앞에 둔다 (스키마 차례)
    const firstNum = xml.root.children.findIndex((item) => item.name === "w:num");
    if (firstNum >= 0) xml.root.children.splice(firstNum, 0, abstract);
    else xml.root.children.push(abstract);
    xml.root.children.push({ name: "w:num", attrs: { "w:numId": numId }, children: [{ name: "w:abstractNumId", attrs: { "w:val": abstractId }, children: [] }] });
    cache = null;
    return numId;
  };

  return { level, counter, addList, has: (numId) => read().nums.has(String(numId)) };
};
