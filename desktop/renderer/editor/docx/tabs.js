// Word 문서의 탭: 정해 둔 탭 자리(왼쪽·가운데·오른쪽·소수점)와 채움 선(차례의 점선 등)을 Word처럼 그린다.
// 자리를 정하는 규칙은 Word로 재었다 (2026-12-25, Word 16.0):
//   - 지금 자리보다 오른쪽에 있는 첫 탭 자리로 간다. 내어쓰기 문단은 둘째 줄이 시작하는 자리도 탭 자리다.
//   - 정해 둔 자리를 모두 지났으면 기본 탭(w:defaultTabStop)의 배수로 간다. 마지막으로 정해 둔 자리보다 앞의 기본 탭은 쓰지 않는다.
//   - 오른쪽·가운데 탭 뒤의 글은 탭 자리에 맞춰 당기고, 자리가 모자라면 탭의 너비가 0이 된다. 탭 자리가 본문 폭을 넘으면 폭의 끝에 맞춘다.
// 탭의 너비는 앞뒤 글의 너비에 달려 있어 화면을 재야 안다. 쪽을 나누기 바로 앞(check)에 재고, 너비만 장식으로 단다 (문서는 바꾸지 않는다).
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { defaultTabStop } from "../../../docx/running.js";

const HWP_TO_PX = 96 / 7200;
const LEADERS = { dot: "dot", middleDot: "dot", hyphen: "dash", underscore: "solid", heavy: "solid" };

/**
 * 탭이 갈 자리.
 * @param {number} at 탭이 시작하는 자리 (문단이 놓인 단의 왼쪽 끝에서, px)
 * @param {{ stops: { pos: number, type: string, leader?: string }[], hang?: number, step: number }} rule
 *   stops: 정해 둔 탭 (자리 차례), hang: 내어쓰기 문단의 왼쪽 자리 (아니면 0), step: 기본 탭 간격 (모두 px)
 * @returns {{ pos: number, type: string, leader?: string }}
 */
export const nextStop = (at, { stops, hang = 0, step }) => {
  const own = [...stops, ...(hang > 0 ? [{ pos: hang, type: "left" }] : [])].sort((a, b) => a.pos - b.pos);
  const found = own.find((stop) => stop.pos > at + 0.5);
  return found || { pos: (Math.floor((at + 0.5) / step) + 1) * step, type: "left" };
};

/** 탭 뒤 글(너비 size, 소수점 앞까지 whole)을 그 자리에 맞출 때 탭의 너비. edge: 본문 폭의 끝 */
export const tabWidth = (at, stop, { size, whole = size, edge }) => {
  const back = { center: size / 2, right: size, end: size, decimal: whole }[stop.type];
  // 반올림으로 뒤 글이 다음 줄로 넘어가지 않게 조금 남긴다
  const right = back === undefined ? edge : edge - size - 0.25;
  return Math.max(0, Math.min(stop.pos - (back || 0), right) - at);
};

/** 문단 모양 → 탭 규칙 (px) */
export const tabRules = (para, step) => ({
  stops: (para?.tabs || []).map((stop) => ({ ...stop, pos: stop.pos * HWP_TO_PX })),
  hang: para && para.indent < 0 ? para.left * HWP_TO_PX : 0,
  step: step * HWP_TO_PX,
});

export const leaderClass = (stop) => (LEADERS[stop.leader] ? ` hwp-tab-leader-${LEADERS[stop.leader]}` : "");

const px = (value) => parseFloat(value) || 0;

/** 범위의 글이 차지한 줄들 { left, right, top, bottom } (화면 좌표) */
const linesOf = (range, from) => {
  const lines = [];
  for (const rect of range.getClientRects()) {
    // 문단 가운데에서 쪽을 나눈 띠는 문단보다 왼쪽에서 시작한다
    if (!rect.width || rect.left < from - 1) continue;
    const line = lines.at(-1);
    if (line && rect.top < line.bottom - 1) Object.assign(line, { left: Math.min(line.left, rect.left), right: Math.max(line.right, rect.right), top: Math.min(line.top, rect.top), bottom: Math.max(line.bottom, rect.bottom) });
    else lines.push({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom });
  }
  return lines;
};
const widthOf = (lines) => lines.reduce((sum, line) => sum + line.right - line.left, 0);

export const tabsKey = new PluginKey("docx-tabs");

/** @param {import("../../../docx/package.js").DocxDocument} ddoc */
export const tabsPlugin = (ddoc) => {
  const step = defaultTabStop(ddoc);
  const found = new WeakMap(); // 맨 위 블록 → 그 안의 탭 있는 문단 (고친 블록만 다시 찾는다)
  let settled = new WeakMap(); // 문단 노드 → 마지막으로 맞춘 때의 모습 (같으면 다시 재지 않는다)

  const paragraphsOf = (block) => {
    if (!found.has(block)) {
      const list = [];
      const look = (node, at) => {
        const tabs = [];
        // end: 탭 뒤 글이 끝나는 자리 (다음 탭·줄 바꿈 앞, 없으면 문단 끝)
        node.forEach((item, offset) => {
          const open = tabs.at(-1);
          if (item.type.name === "tab") { if (open && open.end === null) open.end = offset; tabs.push({ offset, end: null, start: tabs.start || 0 }); }
          else if (item.type.name === "br") { if (open && open.end === null) open.end = offset; tabs.start = offset + 1; }
        });
        for (const tab of tabs) tab.end ??= node.content.size;
        if (tabs.length) list.push({ node, at, tabs });
      };
      if (block.isTextblock) look(block, 0);
      else block.descendants((node, pos) => { if (!node.isTextblock) return true; look(node, pos + 1); return false; });
      found.set(block, list);
    }
    return found.get(block);
  };

  /** 문단 하나의 탭 너비들. 화면에 없으면 null */
  const measure = (view, pos, { node, tabs }, scale) => {
    const p = view.nodeDOM(pos), box = p.getBoundingClientRect(), style = getComputedStyle(p);
    const x = (value) => (value - box.left) / scale;
    const start = px(style.paddingLeft), edge = box.width / scale - px(style.paddingRight);
    const rules = tabRules(ddoc.header.paraPr(node.attrs.paraPr), step), inside = pos + 1;
    const range = document.createRange();
    const linesIn = (from, to) => {
      if (to <= from) return [];
      const a = view.domAtPos(inside + from, 1), b = view.domAtPos(inside + to, -1);
      range.setStart(a.node, a.offset);
      range.setEnd(b.node, b.offset);
      return linesOf(range, box.left);
    };
    const out = [];
    let before = null; // 같은 줄로 이어진 앞 탭 { offset, right: 새 끝, moved: 옮겨진 거리, bottom }
    for (const [i, tab] of tabs.entries()) {
      const el = view.nodeDOM(inside + tab.offset);
      if (el?.nodeType !== 1) return null;
      const rect = el.getBoundingClientRect(), text = linesIn(tab.offset + 1, tab.end), size = widthOf(text) / scale;
      if (before && before.start !== tab.start) before = null; // 줄 바꿈 뒤
      const shifted = (line) => (before && line.top < before.bottom - 1 ? before.moved : 0);
      let at = x(rect.left) + shifted(rect);
      // 소수점 탭: 소수점 앞까지의 너비
      const place = (from) => {
        const stop = nextStop(from, rules);
        let whole = size;
        if (stop.type === "decimal") {
          const dot = node.textBetween(tab.offset + 1, tab.end, "", "\ufffc").search(/\.(?=\d|$)/);
          if (dot >= 0) whole = widthOf(linesIn(tab.offset + 1, tab.offset + 1 + dot)) / scale;
        }
        return { stop, width: tabWidth(from, stop, { size, whole, edge }), whole };
      };
      let put = place(at);
      const first = i > 0 && tabs[i - 1].start === tab.start ? tabs[i - 1].offset + 1 : tab.start;
      if (x(rect.left) <= start + 1 && tab.offset > tab.start) {
        // 탭이 다음 줄로 밀려나 있다: 앞줄에 들어갈 수 있으면 앞줄 끝에서 다시 셈한다
        const last = linesIn(first, tab.offset).at(-1), end = last ? x(last.right) + shifted(last) : before?.right;
        const back = end === undefined ? null : place(end);
        if (back && (["center", "right", "end", "decimal"].includes(back.stop.type) ? end + size <= edge : back.stop.pos < edge - 1)) { at = end; put = back; }
      } else if (put.stop.pos > edge + 0.5 && !["center", "right", "end", "decimal"].includes(put.stop.type) && at > start + 1) {
        put.width = edge - at + 2; // 남은 자리에 들지 않으면 탭부터 다음 줄로 간다
      }
      out.push({ offset: tab.offset, width: Math.round(put.width * 10) / 10, stop: put.stop });
      before = { start: tab.start, right: at + put.width, moved: at + put.width - x(rect.right), bottom: Math.max(rect.bottom, text[0]?.bottom || 0) };
    }
    return out;
  };

  const plugin = new Plugin({
    key: tabsKey,
    state: {
      init: () => DecorationSet.empty,
      apply: (tr, set) => tr.getMeta(tabsKey) || (tr.docChanged ? set.map(tr.mapping, tr.doc) : set),
    },
    props: { decorations: (state) => tabsKey.getState(state) },
    view: () => {
      const onFonts = () => { settled = new WeakMap(); };
      document.fonts?.addEventListener("loadingdone", onFonts);
      return { destroy: () => document.fonts?.removeEventListener("loadingdone", onFonts) };
    },
  });
  /** 쪽을 나누기 전에: 고친 문단의 탭을 다시 잰다. 바꾼 것이 있으면 true (글이 옮겨졌으니 한 번 더 부른다) */
  plugin.check = (view) => {
    const set = tabsKey.getState(view.state), drop = [], add = [];
    let scale = 0;
    view.state.doc.forEach((block, offset) => {
      for (const item of paragraphsOf(block)) {
        const pos = offset + item.at, p = view.nodeDOM(pos);
        if (p?.nodeType !== 1) continue;
        const old = set.find(pos, pos + item.node.nodeSize), look = `${p.clientWidth}|${p.querySelector(":scope > .docx-num")?.textContent || ""}`;
        if (settled.get(item.node) === look && old.length === item.tabs.length) continue;
        scale ||= view.dom.getBoundingClientRect().width / (px(getComputedStyle(view.dom).width) || 1) || 1;
        const tabs = measure(view, pos, item, scale);
        if (!tabs) continue;
        const next = tabs.map((tab) => {
          const node = item.node.childAfter(tab.offset).node, underline = ddoc.header.charPr(node.attrs.cp)?.underline;
          const at = pos + 1 + tab.offset, name = `hwp-tab-fixed${leaderClass(tab.stop) || (underline && underline.shape !== "words" ? " hwp-tab-underline" : "")}`;
          return { at, width: tab.width, name, make: () => Decoration.node(at, at + 1, { class: name, style: `width:${tab.width}px` }, { width: tab.width, name }) };
        });
        if (old.length === next.length && next.every((tab, i) => old[i].from === tab.at && old[i].spec.name === tab.name && Math.abs(old[i].spec.width - tab.width) <= 0.3)) { settled.set(item.node, look); continue; }
        drop.push(...old);
        add.push(...next.map((tab) => tab.make()));
      }
    });
    if (!add.length) return false;
    view.dispatch(view.state.tr.setMeta(tabsKey, set.remove(drop).add(view.state.doc, add)).setMeta("addToHistory", false));
    return true;
  };
  return plugin;
};
