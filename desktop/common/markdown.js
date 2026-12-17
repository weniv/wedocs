// 마크다운 → 문단 설계도. AI가 글을 넣거나 새 문서를 만들 때 쓴다.
// 설계도: { kind: "heading"|"paragraph"|"list"|"quote"|"code"|"table"|"pageBreak"|"rule", ... }
// 글은 토막 줄 runs: [{ text, bold, italic, strike, underline, code }] (줄 바꿈은 text 안의 \n)
import { Lexer } from "marked";

const flagsOf = (base, extra) => ({ ...base, ...extra });

/** 글 토큰 → 토막 줄 */
const inlineRuns = (tokens = [], flags = {}) => {
  const runs = [];
  let underline = false;
  const push = (text, extra = {}) => {
    if (!text) return;
    const run = { text, ...flags, ...(underline ? { underline: true } : {}), ...extra };
    const last = runs[runs.length - 1];
    const same = last && ["bold", "italic", "strike", "underline", "code"].every((key) => !!last[key] === !!run[key]);
    if (same) last.text += text;
    else runs.push(run);
  };
  for (const token of tokens) {
    switch (token.type) {
      case "strong":
        runs.push(...inlineRuns(token.tokens, flagsOf(flags, { bold: true, ...(underline ? { underline: true } : {}) })));
        break;
      case "em":
        runs.push(...inlineRuns(token.tokens, flagsOf(flags, { italic: true, ...(underline ? { underline: true } : {}) })));
        break;
      case "del":
        // 취소선은 ~~두 개~~만 받는다. GFM은 물결표 하나도 취소선으로 보는데, 한국 문서의 '3. 2.~3. 6.', '14:00~16:00'이
        // 한 문단에 두 번 나오면 물결표가 사라지고 그 사이 글에 취소선이 그어졌다.
        if (String(token.raw).startsWith("~~")) runs.push(...inlineRuns(token.tokens, flagsOf(flags, { strike: true })));
        else {
          push("~");
          runs.push(...inlineRuns(token.tokens, underline ? flagsOf(flags, { underline: true }) : flags));
          push("~");
        }
        break;
      case "codespan":
        push(decodeEntities(token.text), { code: true });
        break;
      case "br":
        push("\n");
        break;
      case "link":
        runs.push(...inlineRuns(token.tokens, flags));
        break;
      case "image":
        push(token.text ? `[그림: ${token.text}]` : "[그림]");
        break;
      case "html":
        if (/^<u>$/i.test(token.text.trim())) underline = true;
        else if (/^<\/u>$/i.test(token.text.trim())) underline = false;
        else if (/^<br\s*\/?>$/i.test(token.text.trim())) push("\n");
        else push(token.text);
        break;
      case "escape":
        push(token.text);
        break;
      case "text":
        if (token.tokens?.length) runs.push(...inlineRuns(token.tokens, flags));
        else push(decodeEntities(token.text));
        break;
      default:
        push(decodeEntities(token.raw || token.text || ""));
    }
  }
  return mergeRuns(runs);
};

const mergeRuns = (runs) => {
  const out = [];
  for (const run of runs) {
    const last = out[out.length - 1];
    if (last && ["bold", "italic", "strike", "underline", "code"].every((key) => !!last[key] === !!run[key])) last.text += run.text;
    else out.push({ ...run });
  }
  return out;
};

const decodeEntities = (text) =>
  String(text).replace(/&(amp|lt|gt|quot|#39);/g, (_whole, name) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[name]);

const PAGE_BREAK = /^\s*(<!--\s*page\s*break\s*-->|\\pagebreak|\[\[쪽 나누기\]\]|\[\[page break\]\])\s*$/i;

/**
 * 줄 첫머리의 날짜를 번호 목록으로 읽지 않게 한다. 마크다운은 '2026. 3. 2.(월)'을 2026번 → 3번 → 2번 목록으로 읽어
 * 연도와 월이 글에서 사라졌다. 코드 블록 안은 그대로 둔다.
 */
const protectDates = (source) => {
  let fence = null;
  return source.split("\n").map((line) => {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark) {
      if (!fence) fence = mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length) fence = null;
      return line;
    }
    if (fence) return line;
    return line
      .replace(/^(\s*(?:>\s*)*(?:(?:[-*+]|\d{1,3}[.)])\s+)?)(\d{4})\.(?=\s+\d{1,2}\.)/, "$1$2\\.")
      // 'N. 월. 일.': 앞의 수가 항목 번호면 날짜만, '26. 3. 5.'처럼 해면 통째로 글로 둔다
      .replace(/^(\s*(?:>\s*)*)(\d{1,2})\.(\s+)(\d{1,2})\.(?=\s+\d{1,2}\.)/, (_whole, lead, first, gap, second) => (Number(first) > 12 ? `${lead}${first}\\.${gap}${second}.` : `${lead}${first}.${gap}${second}\\.`))
      .replace(/^(\s*(?:>\s*)*(?:[-*+]\s+)?)(\d{1,2})\.(?=\s+\d{1,2}\.(?:\s|[(~]|까지|부터|$))/, "$1$2\\.");
  }).join("\n");
};

const TABLE_LINE = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/;

/** 글자 그대로 넣는 한 줄의 토막: **굵게**만 알아듣고 나머지 기호·띄어쓰기는 그대로 둔다 */
const plainRuns = (line) => {
  const runs = [];
  for (const part of line.split(/(\*\*(?=\S).+?\S\*\*|\*\*\S\*\*)/)) {
    if (!part) continue;
    const bold = /^\*\*(.+)\*\*$/.exec(part);
    runs.push(bold ? { text: bold[1], bold: true } : { text: part });
  }
  return mergeRuns(runs);
};

/**
 * 공문처럼 번호·띄어쓰기를 글자 그대로 써야 하는 글 → 문단 설계도. 한 줄이 한 문단이고 빈 줄은 빈 문단이다.
 * 마크다운으로 읽으면 앞을 네 칸 띄운 '    1)'이 코드가 되고 '1.'이 Word 자동 번호가 된다.
 * 표(| |)와 쪽 나누기, **굵게**만 알아듣는다.
 */
const plainToBlocks = (source) => {
  const blocks = [];
  const lines = source.replace(/\n+$/, "").split("\n");
  if (lines.length === 1 && !lines[0]) return blocks;
  for (let index = 0; index < lines.length; index += 1) {
    if (TABLE_LINE.test(lines[index]) && TABLE_RULE.test(lines[index + 1] || "")) {
      const table = [];
      while (index < lines.length && TABLE_LINE.test(lines[index])) table.push(lines[index++].trim());
      index -= 1;
      blocks.push(...markdownToBlocks(table.join("\n")));
    } else if (PAGE_BREAK.test(lines[index])) blocks.push({ kind: "pageBreak" });
    else blocks.push({ kind: "paragraph", runs: plainRuns(lines[index].replace(/\s+$/, "")) });
  }
  return blocks;
};

/**
 * @param {string} markdown
 * @param {{ plain?: boolean }} [options] plain: 마크다운으로 읽지 않고 줄마다 글자 그대로 (plainToBlocks)
 * @returns {Array<object>} 문단 설계도
 */
export const markdownToBlocks = (markdown, { plain = false } = {}) => {
  if (plain) return plainToBlocks(String(markdown || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n"));
  const blocks = [];
  let source = String(markdown || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  // 문서 머리 정보를 구분선·Setext 제목으로 오해하지 않는다. YAML을 실행하거나
  // 값을 바꾸지 않고 원문을 코드 문단으로 보존한다 (wenote에서 가져온 문서 포함).
  const frontmatter = /^---[ \t]*\n([\s\S]*?)\n(?:---|\.\.\.)[ \t]*(?:\n|$)/.exec(source);
  if (frontmatter) {
    blocks.push({ kind: "code", text: frontmatter[1] });
    source = source.slice(frontmatter[0].length);
  }
  const tokens = new Lexer({ gfm: true, breaks: true }).lex(protectDates(source));
  const visit = (list, depth = 0, quote = false) => {
    for (const token of list) {
      switch (token.type) {
        case "heading":
          blocks.push({ kind: "heading", level: token.depth, runs: inlineRuns(token.tokens) });
          break;
        case "paragraph": {
          const raw = token.text.trim();
          if (PAGE_BREAK.test(raw)) blocks.push({ kind: "pageBreak" });
          else blocks.push({ kind: quote ? "quote" : "paragraph", runs: inlineRuns(token.tokens) });
          break;
        }
        case "text":
          blocks.push({ kind: quote ? "quote" : "paragraph", runs: inlineRuns(token.tokens || [{ type: "text", text: token.text }]) });
          break;
        case "list": {
          let number = Number(token.start) || 1;
          for (const item of token.items) {
            const inner = item.tokens || [];
            const first = inner.find((child) => child.type === "text" || child.type === "paragraph");
            const marker = token.ordered ? `${number}.` : depth === 0 ? "•" : depth === 1 ? "-" : "·";
            const runs = first ? inlineRuns(first.tokens || [{ type: "text", text: first.text }]) : [];
            if (item.task) runs.unshift({ text: item.checked ? "☑ " : "☐ " });
            blocks.push({ kind: "list", ordered: token.ordered, level: depth, marker, runs });
            const rest = inner.filter((child) => child !== first);
            for (const child of rest) {
              if (child.type === "list") visit([child], depth + 1, quote);
              else if (child.type !== "space") visit([child], depth + 1, quote);
            }
            number += 1;
          }
          break;
        }
        case "blockquote":
          visit(token.tokens, depth, true);
          break;
        case "code":
          blocks.push({ kind: "code", text: token.text });
          break;
        case "table":
          blocks.push({
            kind: "table",
            header: token.header.map((cell) => inlineRuns(cell.tokens)),
            rows: token.rows.map((row) => row.map((cell) => inlineRuns(cell.tokens))),
            align: token.align,
          });
          break;
        case "hr":
          blocks.push({ kind: "rule" });
          break;
        case "html": {
          const raw = token.text.trim();
          if (PAGE_BREAK.test(raw)) blocks.push({ kind: "pageBreak" });
          else if (raw) blocks.push({ kind: "paragraph", runs: [{ text: raw.replace(/<[^>]+>/g, "") }] });
          break;
        }
        case "space":
          break;
        default:
          if (token.text) blocks.push({ kind: "paragraph", runs: [{ text: token.text }] });
      }
    }
  };
  visit(tokens);
  return blocks;
};

/** 마크다운 한 줄 → 토막 줄 (표 칸·문단 글 고치기에 쓴다) */
export const markdownInline = (text) => {
  const tokens = new Lexer({ gfm: true, breaks: true }).inlineTokens(String(text || ""));
  return inlineRuns(tokens);
};

/** 토막 줄의 글 */
export const runsText = (runs) => runs.map((run) => run.text).join("");
