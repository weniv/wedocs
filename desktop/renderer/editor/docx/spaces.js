// Word 문서의 글자 사이: 한글과 맞닿은 빈칸의 너비와, 한글과 영문·숫자 사이의 자동 간격.
// 줄이 바뀌는 자리가 여기서 갈린다. Word로 찍은 PDF에서 잰 값이다 (2026-12-25, Word 16.0):
//   - 한국어 Word가 만든 문서(호환 설정 balanceSingleByteDoubleByteWidth)의 빈칸은 한글 글자의 절반 너비다. 영문 글꼴의
//     빈칸(0.23~0.35자)보다 넓다. 영문·숫자·기호 사이의 빈칸 하나만 글꼴 너비 그대로 둔다.
//   - 자동 간격(w:autoSpaceDE·autoSpaceDN)은 글자 크기의 1/4이다. 괄호·문장 부호와는 띄우지 않는다.
//   - 낱말 단위로 줄을 바꾸는 문단은 빈칸과 붙임표(-–—) 뒤에서만 줄을 바꾼다. 브라우저는 '했습니다(모두'의 괄호 앞에서도 바꾼다.
//   - 호환 모드 14 이하의 문서는 줄 끝의 문장 부호 하나가 넘치면 여백으로 내민다 (다음 줄로 넘기지 않는다).
// 빈칸은 글자 모양 CSS(css.js)가 모두 넓혀 두고, 여기서는 넓히지 않을 빈칸과 띄울 경계 등을 표시한다.
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { cpOf } from "../schema.js";
import { advanceOf, spaceGap } from "./css.js";

const WIDE = /[\u1100-\u11ff\u2e80-\u4dbf\u4e00-\u9fff\ua960-\ua97f\uac00-\ud7ff\uf900-\ufaff\ufe30-\ufe4f\uff01-\uff60\uffe0-\uffe6]/;
const LETTER = /[\u1100-\u11ff\u3040-\u30ff\u3131-\u318f\u3400-\u4dbf\u4e00-\u9fff\ua960-\ua97f\uac00-\ud7ff\uf900-\ufaff]/;
// 줄 끝에서 여백으로 내미는 부호
const HANGS = ")]}%!?.,:;\u2019\u201d\u2032\u2033\u2103）」』》〉，．！？：；";
const DASH = /[-\u2013\u2014]/;
const WORD = /[\p{L}\p{N}\p{M}]/u;
const kindOf = (char) => (LETTER.test(char) ? "wide" : /[0-9]/.test(char) ? "digit" : /[A-Za-z\u00c0-\u024f]/.test(char) ? "latin" : "");

/**
 * 글 한 문단에서 표시할 자리. 글이 아닌 것(탭·그림)은 "\ufffc"로 준다.
 * sp: 넓히지 않는 빈칸, as: 뒤에 자동 간격, nb: 뒤에서 줄을 바꾸지 않음, hp: 줄 끝이면 여백으로 내미는 부호 (바로 뒤 빈칸이 자리를 채운다)
 * @returns {{ from: number, to: number, name: "docx-sp" | "docx-as" | "docx-nb" | "docx-hp" }[]}
 */
export const spaceRanges = (text, { balance = false, latin = false, digit = false, keep = false, hang = false } = {}) => {
  const out = [];
  if ((keep || hang) && WIDE.test(text)) {
    for (let i = 0; i < text.length; i += 1) {
      const char = text[i], next = text[i + 1];
      if (hang && i > 0 && HANGS.includes(char) && (next === undefined || next === " ") && !/\s/.test(text[i - 1])) out.push({ from: i, to: i + 1, name: "docx-hp" });
      // 글자·숫자끼리는 CSS(keep-all)가 이미 끊지 않는다
      if (keep && next && char !== " " && next !== " " && char !== "\ufffc" && next !== "\ufffc" && !DASH.test(char) && (WIDE.test(char) || WIDE.test(next)) && !(WORD.test(char) && WORD.test(next)))
        out.push({ from: i, to: i + 1, name: "docx-nb" });
    }
  }
  if (balance) {
    for (let at = text.indexOf(" "); at >= 0; at = text.indexOf(" ", at + 1)) {
      const before = text[at - 1], after = text[at + 1];
      if (before && after && before !== " " && after !== " " && !WIDE.test(before) && !WIDE.test(after)) out.push({ from: at, to: at + 1, name: "docx-sp" });
    }
  }
  if (latin || digit) {
    let last = kindOf(text[0] || "");
    for (let i = 1; i < text.length; i += 1) {
      const kind = kindOf(text[i]), other = last === "wide" ? kind : kind === "wide" ? last : "";
      if ((other === "latin" && latin) || (other === "digit" && digit)) out.push({ from: i - 1, to: i, name: "docx-as" });
      last = kind;
    }
  }
  return out;
};

const rulesOf = (header, id) => {
  const para = header.paraPr(id), auto = para?.autoSpace || {};
  return { balance: header.balanceSpaces, latin: auto.latin !== false, digit: auto.digit !== false, keep: !para?.breakWords, hang: !!para?.hangPunct && !["RIGHT", "CENTER"].includes(para.align) };
};

export const spacesKey = new PluginKey("docx-spaces");

/** @param {import("../../../docx/package.js").DocxDocument} ddoc */
export const spacesPlugin = (ddoc) => {
  let editor = null;
  const decorate = (node, pos) => {
    const text = node.textBetween(0, node.content.size, "", "\ufffc");
    // 글 아닌 노드는 모두 크기가 1이라 글자 자리가 곧 문서 자리다
    if (text.length !== node.content.size) return [];
    const header = ddoc.header, at = (offset) => pos + 1 + offset;
    const ranges = spaceRanges(text, rulesOf(header, node.attrs.paraPr)), narrow = new Set(ranges.filter((item) => item.name === "docx-sp").map((item) => item.from));
    const lookAt = (offset) => header.charPr(cpOf(node.childAfter(offset).node?.marks || []) ?? node.attrs.emptyCp);
    const out = [];
    for (const { from, to, name } of ranges) {
      if (name !== "docx-hp") { out.push(Decoration.inline(at(from), at(to), { class: name })); continue; }
      // 부호의 자리를 없애고(왼쪽으로 당겨 셈하고 그림만 제자리에) 바로 뒤 빈칸을 그만큼 넓힌다. 줄 끝의 빈칸은 줄 너비에 들지 않아 부호만 여백에 남는다
      const look = lookAt(from), width = look && advanceOf(look, text[from]);
      if (!width) continue;
      out.push(Decoration.inline(at(from), at(to), { style: `margin-left:-${width}em;position:relative;left:${width}em` }, { hang: true }));
      const space = text[to] === " " && lookAt(to);
      if (space) out.push(Decoration.inline(at(to), at(to + 1), { style: `word-spacing:${(width * look.size) / space.size + (header.balanceSpaces && !narrow.has(to) ? spaceGap(space) : 0)}em` }));
    }
    return out;
  };
  const all = (doc) => {
    const list = [];
    doc.descendants((node, pos) => { if (!node.isTextblock) return true; list.push(...decorate(node, pos)); return false; });
    return DecorationSet.create(doc, list);
  };
  /** 바뀐 문단만 다시 표시한다 */
  const refresh = (doc, set, { from, to }) => {
    const drop = [], add = [];
    doc.nodesBetween(Math.max(0, from - 1), Math.min(doc.content.size, to + 1), (node, pos) => {
      if (!node.isTextblock) return true;
      drop.push(...set.find(pos, pos + node.nodeSize));
      add.push(...decorate(node, pos));
      return false;
    });
    return set.remove(drop).add(doc, add);
  };
  return new Plugin({
    key: spacesKey,
    state: {
      init: (_config, state) => ({ set: all(state.doc), dirty: null }),
      apply(tr, value) {
        if (tr.getMeta(spacesKey) === "fonts") return { set: all(tr.doc), dirty: null };
        if (!tr.docChanged && !value.dirty) return value;
        let { set, dirty } = value;
        if (tr.docChanged) {
          set = set.map(tr.mapping, tr.doc);
          if (dirty) dirty = { from: tr.mapping.map(dirty.from, -1), to: tr.mapping.map(dirty.to, 1) };
          tr.mapping.maps.forEach((map, index) => {
            const rest = tr.mapping.slice(index + 1), step = tr.steps[index];
            const add = (_a, _b, from, to) => {
              const start = rest.map(from, -1), end = rest.map(to, 1);
              dirty = { from: Math.min(dirty?.from ?? start, start), to: Math.max(dirty?.to ?? end, end) };
            };
            // 글자 모양·속성만 바꾼 단계는 자리가 밀리지 않아 지도가 비어 있다
            if (map.ranges.length) map.forEach(add);
            else add(0, 0, step.from ?? step.pos ?? 0, step.to ?? (step.pos ?? tr.doc.content.size - 1) + 1);
          });
        }
        // 한글을 조합하는 동안 글자 둘레의 DOM을 바꾸면 조합이 끊긴다. 조합이 끝난 뒤 다음 변화 때 맞춘다
        if (!dirty || tr.getMeta("composition") !== undefined || editor?.composing) return { set, dirty };
        return { set: refresh(tr.doc, set, dirty), dirty: null };
      },
    },
    props: { decorations: (state) => spacesKey.getState(state).set },
    view: (view) => {
      editor = view;
      // 뒤늦게 온 글꼴: 문장 부호의 너비를 다시 잰다
      const onFonts = () => { if (!view.composing && spacesKey.getState(view.state).set.find(undefined, undefined, (spec) => spec.hang).length) view.dispatch(view.state.tr.setMeta(spacesKey, "fonts").setMeta("addToHistory", false)); };
      document.fonts?.addEventListener("loadingdone", onFonts);
      return { destroy: () => { editor = null; document.fonts?.removeEventListener("loadingdone", onFonts); } };
    },
  });
};

/** 편집기 밖에 그린 글(머리글·바닥글)에 같은 표시를 단다 */
export const markSpaces = (root, header) => {
  for (const p of root.querySelectorAll("p")) {
    const id = /\bpp-(\d+)/.exec(p.className)?.[1];
    if (id === undefined) continue;
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT), texts = [];
    let text = "";
    while (walker.nextNode()) { texts.push({ node: walker.currentNode, at: text.length }); text += walker.currentNode.data; }
    for (const { from, name } of spaceRanges(text, { ...rulesOf(header, id), hang: false }).reverse()) {
      const { node, at } = texts.findLast((item) => item.at <= from);
      if (node.parentElement.classList.contains(name)) continue;
      const char = node.splitText(from - at), dom = document.createElement("span");
      char.splitText(1);
      dom.className = name;
      char.replaceWith(dom);
      dom.append(char);
    }
  }
};
