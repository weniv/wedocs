// HWPX·DOCX 안의 XML을 읽고 쓴다. 고치지 않은 곳은 읽은 그대로 다시 쓰도록 모든 것을 남긴다
// (선언, 주석, 공백 글, 속성 순서). 화면(브라우저)과 메인·MCP(Node)에서 같은 코드를 쓴다.
//
// 나무 모양: 요소는 { name, attrs, children }, 글은 그냥 문자열, 그 밖(주석·CDATA·처리 지시)은 { raw }.
// 빈 요소를 <a></a>로 적은 것은 closeTag: true로 기억해 그대로 다시 쓴다 (<a/>로 바꾸지 않는다).
// 여는 태그를 다시 만든 모양과 다르게 적었으면 src(읽은 글)·canon(다시 만든 모양)을 남겨, 속성이 그대로면 읽은 글을 쓴다.
// 글도 문자 참조·따옴표·CDATA처럼 다시 쓴 모양이 다를 수 있으면 부모의 rawText에 읽은 글을 남긴다.
// attrs는 보통 객체다 (넣은 순서가 곧 쓰는 순서).

const ENTITIES = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

const decode = (text) =>
  text.indexOf("&") < 0
    ? text
    : text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, name) => {
        if (name[0] === "#") {
          const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
          return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
        }
        return ENTITIES[name] ?? whole;
      });

// rawGt: 글 안의 '>'를 그대로 쓴다 (한글은 '>'를 &gt;로 바꾸지 않는다). "]]>"의 '>'만은 늘 바꾼다
export const escapeText = (text, { apos = false, quot = false, rawGt = false } = {}) =>
  String(text).replace(/[&<>'"]/g, (ch, at, all) =>
    ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : ch === ">" ? (rawGt && !(all[at - 1] === "]" && all[at - 2] === "]") ? ch : "&gt;") : ch === "'" ? (apos ? "&apos;" : ch) : quot ? "&quot;" : ch
  );
export const escapeAttr = (text) =>
  String(text).replace(/[&<>"\n\r\t]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "\n": "&#10;", "\r": "&#13;", "\t": "&#9;" })[ch]);

export class XmlError extends Error {}

const ATTR = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g;

/**
 * XML 글 → { prolog: 루트 앞의 것들(선언 등, 글 그대로), root, epilog }
 * @param {string} text
 */
export const parseXml = (text) => {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const stack = [];
  const prolog = [];
  const epilog = [];
  // 글 안의 ' " 를 문서가 어떻게 적었는지 (&apos; &quot;로만 적었으면 다시 쓸 때도 그렇게)
  const marks = { apos: false, rawApos: false, quot: false, rawQuot: false, gt: false, rawGt: false };
  const readText = (raw) => {
    if (raw.includes("'")) marks.rawApos = true;
    if (raw.includes('"')) marks.rawQuot = true;
    if (raw.includes("&apos;")) marks.apos = true;
    if (raw.includes("&quot;")) marks.quot = true;
    if (raw.includes(">")) marks.rawGt = true;
    if (raw.includes("&gt;")) marks.gt = true;
    return decode(raw);
  };
  let root = null;
  let index = 0;
  const length = source.length;

  // 글을 다시 쓴 모양이 읽은 글과 다를 수 있으면(문자 참조, 따옴표, '>', CDATA) 부모에 읽은 글을 남긴다:
  // rawText[자식 자리] = { text, raw }. 쓸 때 그 자리 글이 같으면 읽은 글을 쓴다
  const appendText = (raw, text = readText(raw)) => {
    if (stack.length && /[&>"']|^<!\[CDATA\[/.test(raw)) {
      const parent = stack[stack.length - 1];
      (parent.rawText ||= {})[parent.children.length] = { text, raw };
    }
    append(text);
  };
  const append = (node) => {
    if (stack.length) stack[stack.length - 1].children.push(node);
    else if (!root) {
      if (typeof node === "string") {
        if (node.trim()) throw new XmlError("루트 앞에 글이 있어요.");
        prolog.push(node);
      } else prolog.push(node.raw ?? node);
    } else epilog.push(typeof node === "string" ? node : node.raw);
  };

  while (index < length) {
    const lt = source.indexOf("<", index);
    if (lt < 0) {
      appendText(source.slice(index));
      break;
    }
    if (lt > index) appendText(source.slice(index, lt));
    const next = source[lt + 1];
    if (next === "?") {
      const end = source.indexOf("?>", lt + 2);
      if (end < 0) throw new XmlError("처리 지시가 닫히지 않았어요.");
      append({ raw: source.slice(lt, end + 2) });
      index = end + 2;
      continue;
    }
    if (next === "!") {
      if (source.startsWith("<!--", lt)) {
        const end = source.indexOf("-->", lt + 4);
        if (end < 0) throw new XmlError("주석이 닫히지 않았어요.");
        append({ raw: source.slice(lt, end + 3) });
        index = end + 3;
      } else if (source.startsWith("<![CDATA[", lt)) {
        const end = source.indexOf("]]>", lt + 9);
        if (end < 0) throw new XmlError("CDATA가 닫히지 않았어요.");
        appendText(source.slice(lt, end + 3), source.slice(lt + 9, end));
        index = end + 3;
      } else {
        const end = source.indexOf(">", lt + 2);
        if (end < 0) throw new XmlError("선언이 닫히지 않았어요.");
        append({ raw: source.slice(lt, end + 1) });
        index = end + 1;
      }
      continue;
    }
    if (next === "/") {
      const end = source.indexOf(">", lt + 2);
      if (end < 0) throw new XmlError("닫는 태그가 끝나지 않았어요.");
      const name = source.slice(lt + 2, end).trim();
      const open = stack.pop();
      if (!open || open.name !== name) throw new XmlError(`태그 짝이 맞지 않아요: </${name}>`);
      if (!open.children.length) open.closeTag = true;
      if (!stack.length) root = open;
      index = end + 1;
      continue;
    }
    // 여는 태그: 속성 값 안의 '>'를 건너뛰며 끝을 찾는다
    let cursor = lt + 1;
    let quote = null;
    while (cursor < length) {
      const ch = source[cursor];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === ">") break;
      cursor += 1;
    }
    if (cursor >= length) throw new XmlError("태그가 끝나지 않았어요.");
    const selfClosing = source[cursor - 1] === "/";
    const inner = source.slice(lt + 1, selfClosing ? cursor - 1 : cursor);
    const space = inner.search(/[\s]/);
    const name = space < 0 ? inner : inner.slice(0, space);
    const attrs = {};
    if (space >= 0) {
      ATTR.lastIndex = 0;
      const rest = inner.slice(space);
      let match;
      while ((match = ATTR.exec(rest))) attrs[match[1]] = decode(match[3] ?? match[4] ?? "");
    }
    const element = { name, attrs, children: [] };
    // 여는 태그를 다시 만든 모양이 읽은 글과 다르면(속성 사이 공백, " />", &#xA; 같은 문자 참조) 읽은 글을 남긴다.
    // 속성을 고치지 않았으면 쓸 때 그대로 쓴다 (serializeNode)
    const written = source.slice(lt, selfClosing ? cursor - 1 : cursor);
    const canon = openTag(name, attrs);
    if (written !== canon) {
      element.src = written;
      element.canon = canon;
    }
    if (!stack.length && root) throw new XmlError("루트가 둘이에요.");
    if (stack.length) stack[stack.length - 1].children.push(element);
    if (selfClosing) {
      if (!stack.length) root = element;
    } else stack.push(element);
    index = cursor + 1;
  }
  if (stack.length) throw new XmlError(`<${stack[stack.length - 1].name}>이(가) 닫히지 않았어요.`);
  if (!root) throw new XmlError("XML이 비었어요.");
  return { prolog, root, epilog, entities: { apos: marks.apos && !marks.rawApos, quot: marks.quot && !marks.rawQuot, rawGt: marks.rawGt && !marks.gt } };
};

/** 여는 태그 (끝의 > 또는 /> 앞까지) */
const openTag = (name, attrs) => {
  let out = "<" + name;
  for (const key in attrs) out += " " + key + '="' + escapeAttr(attrs[key]) + '"';
  return out;
};

/** 요소 하나(또는 글)를 XML 글로. entities: 글 안의 ' "를 &apos; &quot;로 쓸지 */
export const serializeNode = (node, entities) => {
  const out = [];
  const visit = (item) => {
    if (typeof item === "string") {
      out.push(escapeText(item, entities));
      return;
    }
    if (item.raw !== undefined) {
      out.push(item.raw);
      return;
    }
    const open = openTag(item.name, item.attrs);
    out.push(item.src !== undefined && open === item.canon ? item.src : open);
    if (!item.children.length && !item.closeTag) {
      out.push("/>");
      return;
    }
    out.push(">");
    const rawText = item.rawText;
    item.children.forEach((child, index) => {
      const kept = rawText && typeof child === "string" ? rawText[index] : undefined;
      if (kept && kept.text === child) out.push(kept.raw);
      else visit(child);
    });
    out.push("</", item.name, ">");
  };
  visit(node);
  return out.join("");
};

/** parseXml 결과 → XML 글 */
export const serializeXml = ({ prolog = [], root, epilog = [], entities }) =>
  prolog.map((item) => (typeof item === "string" ? item : item.raw ?? "")).join("") + serializeNode(root, entities) + epilog.join("");

// ── 나무 다루기 ────────────────────────────────────────────────────────

export const el = (name, attrs = {}, children = []) => ({ name, attrs, children });
export const isEl = (node, name) => !!node && typeof node === "object" && node.name !== undefined && (name === undefined || node.name === name);
export const elements = (node, name) => (node?.children || []).filter((child) => isEl(child, name));
export const child = (node, name) => (node?.children || []).find((item) => isEl(item, name)) || null;
/** 경로로 찾기: path("hp:pagePr/hp:margin") */
export const childPath = (node, path) => path.split("/").reduce((current, name) => (current ? child(current, name) : null), node);

/** 아래쪽 모든 요소를 차례로 (자기 자신 포함). visit이 false를 돌려주면 그 아래로 들어가지 않는다 */
export const walk = (node, visit) => {
  if (!isEl(node)) return;
  if (visit(node) === false) return;
  for (const item of node.children) walk(item, visit);
};

export const findAll = (node, name) => {
  const found = [];
  walk(node, (item) => {
    if (item.name === name) found.push(item);
  });
  return found;
};

export const findFirst = (node, name) => {
  let found = null;
  walk(node, (item) => {
    if (found) return false;
    if (item.name === name) {
      found = item;
      return false;
    }
    return true;
  });
  return found;
};

/** 깊은 복사 */
export const cloneNode = (node) => {
  if (typeof node === "string") return node;
  if (node.raw !== undefined) return { raw: node.raw };
  const copy = { name: node.name, attrs: { ...node.attrs }, children: node.children.map(cloneNode) };
  if (node.closeTag) copy.closeTag = true;
  if (node.src !== undefined) {
    copy.src = node.src;
    copy.canon = node.canon;
  }
  if (node.rawText) copy.rawText = node.rawText;
  return copy;
};

/** 이름 앞의 접두사를 뺀 이름 (hp:t → t) */
export const localName = (name) => name.slice(name.indexOf(":") + 1);
