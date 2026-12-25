// Word 문서의 머리글·바닥글·쪽 번호와 각주·미주 내용을 쪽마다 그린다. 보이고 인쇄될 뿐 여기서 고치지는 않는다 (파일은 그대로 저장된다).
// 어느 쪽에 무엇을 보일지는 docx/running.js가 정하고, 쪽 나누기(plugins.js)가 구역이 시작하는 쪽을 알려 준다.
import { DOMSerializer, Fragment } from "prosemirror-model";
import { child, cloneNode, elements, findFirst } from "../../../common/xml.js";
import { REL_TYPES } from "../../../docx/package.js";
import { PAGE_MARKS, defaultTabStop, markPageFields, runningPages, sectionsOf, usesEvenPages } from "../../../docx/running.js";
import { createImageCache, objectNodeView } from "../objectView.js";
import { schema } from "../schema.js";
import { docxBlocks } from "./convert.js";
import { renderObject } from "./objects.js";
import { placesPlugin } from "./places.js";
import { markSpaces } from "./spaces.js";
import { leaderClass, nextStop, tabRules, tabWidth } from "./tabs.js";

const HWP_TO_PX = 96 / 7200, EMU_TO_PX = 96 / 914400;
const SVG = "http://www.w3.org/2000/svg";
const MARK_NAMES = new Map([[PAGE_MARKS.PAGE, "number"], [PAGE_MARKS.NUMPAGES, "total"], [PAGE_MARKS.SECTIONPAGES, "sectionTotal"]]);
const MARKS = new RegExp(`[${[...MARK_NAMES.keys()].join("")}]`);
const textOf = (el) => (el?.children || []).filter((item) => typeof item === "string").join("");
const px = (value) => (parseFloat(value) || 0) * (/in$/.test(value) ? 96 : /cm$/.test(value) ? 96 / 2.54 : /mm$/.test(value) ? 96 / 25.4 : /px$/.test(value) ? 1 : 96 / 72);
const vmlStyle = (shape) => Object.fromEntries(String(shape?.attrs.style || "").split(";").map((part) => part.split(":").map((text) => text.trim())));

/** Word 워터마크(글자 모양 도형, v:textpath). 상자를 채우는 글로 그린다 */
const watermarkDom = (el) => {
  const shape = elements(el, "v:shape").find((item) => child(item, "v:textpath")), path = child(shape, "v:textpath");
  if (!path?.attrs.string) return null;
  const style = vmlStyle(shape), width = px(style.width), height = px(style.height);
  if (!width || !height) return null;
  const dom = document.createElement("span"), svg = document.createElementNS(SVG, "svg"), text = document.createElementNS(SVG, "text");
  dom.className = "hwp-pic is-floating is-behind";
  svg.setAttribute("width", width); svg.setAttribute("height", height);
  Object.entries({ x: 0, y: height * 0.82, "font-size": height, textLength: width, lengthAdjust: "spacingAndGlyphs", fill: /^#[0-9a-f]{3,6}|^[a-z]+/i.exec(shape.attrs.fillcolor || "")?.[0] || "silver", "fill-opacity": parseFloat(child(shape, "v:fill")?.attrs.opacity) || 0.5 }).forEach(([name, value]) => text.setAttribute(name, value));
  text.textContent = path.attrs.string;
  svg.append(text);
  dom.append(svg);
  if (parseFloat(style.rotation)) dom.style.rotate = `${parseFloat(style.rotation)}deg`;
  return dom;
};

/** 띄운 그림의 자리: 무엇을 기준으로(쪽·여백·문단) 얼마나 떨어졌는지 */
const placeOf = (el) => {
  if (el?.name === "w:pict") {
    const style = vmlStyle(el.children.find((item) => item.name?.startsWith("v:") && /position:\s*absolute/.test(item.attrs.style || "")));
    const at = (name, edge) => ({ from: style[`mso-position-${name}-relative`] || "text", align: style[`mso-position-${name}`]?.replace("absolute", "") || null, at: px(style[`margin-${edge}`]) });
    return style.position ? { x: at("horizontal", "left"), y: at("vertical", "top") } : null;
  }
  const anchor = el && findFirst(el, "wp:anchor");
  if (!anchor || child(anchor, "wp:wrapTopAndBottom")) return null;
  const axis = (name) => {
    const position = child(anchor, name);
    return { from: position?.attrs.relativeFrom || "paragraph", align: textOf(child(position, "wp:align")) || null, at: (Number(textOf(child(position, "wp:posOffset"))) || 0) * EMU_TO_PX };
  };
  return { x: axis("wp:positionH"), y: axis("wp:positionV") };
};

/**
 * @param {{ ddoc, store, mount: HTMLElement, page: () => object }} options page: 용지 (HWPUNIT). onStyles: 새 글자 모양을 읽었을 때
 */
export const createRunning = ({ ddoc, store, mount, page, onStyles }) => {
  const evenPages = usesEvenPages(ddoc), step = defaultTabStop(ddoc);
  const finalSection = elements(ddoc.body, "w:sectPr").at(-1) || { name: "w:sectPr", attrs: {}, children: [] };
  const caches = new Map(); // 파일 → { nodes, images }
  const drawn = new Map(); // 파일·번호 자릿수 → { dom, height }
  let plan = [];
  let notes = [], tail = []; // 쪽마다의 각주, 글 끝의 미주 { ref, top }
  let endRefs = [];

  let read = null; // 마지막으로 읽은 구역들 { doc, sections }
  let tall = 0; // 가장 긴 쪽의 높이 (HWPUNIT). 쪽은 모두 이 높이의 자리에 놓는다
  /** 문서 맨 위 블록에서 구역이 시작하는 자리들 { index, page, … } */
  const sectionsIn = (doc) => {
    if (read?.doc === doc) return read.sections;
    const ends = new Map(); // 구역 설정 열쇠 → 그 설정을 가진 마지막 문단 (문단을 나누면 여럿이 갖는다)
    doc.forEach((node, _offset, index) => { const key = node.attrs.extra?.["@sectPr"]; if (key) { ends.delete(key); ends.set(key, index); } });
    const sections = sectionsOf(ddoc, [...[...ends.keys()].map((key) => store.get(key)), finalSection]);
    const first = [0, ...[...ends.values()].map((index) => index + 1)];
    read = { doc, sections: sections.map((section, i) => ({ ...section, index: first[i] })) };
    tall = Math.max(...sections.map((section) => section.page.height));
    return read.sections;
  };
  const roomOf = (geometry) => geometry.width - geometry.left - geometry.right - geometry.gutter;
  /** 첫 구역 용지의 가운데에 맞춰 놓은 종이의 왼쪽 끝 (HWPUNIT, 넓은 종이는 음수) */
  const paperLeft = (geometry) => (page().width - geometry.width) / 2;
  /** 첫 구역의 글 자리에서 이 구역의 글 자리로 옮길 거리 { left, right, width } (HWPUNIT). 같은 자리면 null */
  const shiftOf = (section) => {
    const base = page(), own = section.page, width = roomOf(own);
    const left = paperLeft(own) + own.left + own.gutter - base.left - base.gutter, right = roomOf(base) - left - width;
    return left || right ? { left, right, width } : null;
  };

  const partOf = (path) => {
    if (!caches.has(path)) {
      const images = createImageCache(ddoc.imagesOf(path)), root = markPageFields(cloneNode(ddoc.peek(path).root));
      caches.set(path, { nodes: docxBlocks(ddoc, root, store), images });
      onStyles?.();
    }
    return caches.get(path);
  };

  /** 블록들을 그린다. label: 각주면 그 번호 */
  const build = ({ nodes, images }, label = "") => {
    const base = DOMSerializer.fromSchema(schema);
    const view = objectNodeView({ store, images, renderObject, doc: ddoc });
    const serializer = new DOMSerializer({
      ...base.nodes,
      object: (node) => {
        const el = store.get(node.attrs.xml);
        if (/^w:(footnoteRef|endnoteRef|separator|continuationSeparator)$/.test(el?.name)) {
          const mark = document.createElement("span");
          mark.className = el.name.endsWith("Ref") ? `cp-${node.attrs.cp}` : "docx-note-line";
          if (el.name.endsWith("Ref")) mark.textContent = label;
          return mark;
        }
        const dom = (el?.name === "w:pict" && watermarkDom(el)) || view(node).dom, place = placeOf(el);
        if (place) {
          dom.classList.remove("is-block", "is-wrapped");
          Object.assign(dom.style, { float: "", margin: "", shapeOutside: "" });
          dom.classList.add("is-floating");
          dom.place = place;
        }
        return dom;
      },
      tab: (node) => {
        const dom = document.createElement("span"), el = store.get(node.attrs.xml);
        dom.className = `hwp-tab cp-${node.attrs.cp}`;
        if (el?.name === "w:ptab") dom.dataset.to = el.attrs["w:alignment"] || "left";
        return dom;
      },
    }, base.marks);
    const box = document.createElement("div");
    box.append(serializer.serializeFragment(Fragment.from(nodes)));
    // 빈 문단도 한 줄 높이를 갖는다
    for (const p of box.querySelectorAll("p:empty")) p.append(document.createElement("br"));
    // 번호 자리를 요소로 바꿔 쪽마다 글만 갈아 끼운다
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT), texts = [];
    while (walker.nextNode()) if (MARKS.test(walker.currentNode.data)) texts.push(walker.currentNode);
    for (const text of texts) {
      text.replaceWith(...text.data.split(new RegExp(`(${MARKS.source})`)).filter(Boolean).map((piece) => {
        if (!MARK_NAMES.has(piece)) return document.createTextNode(piece);
        const dom = document.createElement("span");
        dom.dataset.count = MARK_NAMES.get(piece);
        return dom;
      }));
    }
    return box;
  };
  const fill = (box, info) => { for (const dom of box.querySelectorAll("[data-count]")) dom.textContent = info[dom.dataset.count]; };

  /** 탭 자리까지 빈 칸을 늘린다 (가운데·오른쪽 탭은 뒤 글의 너비만큼 당긴다) */
  const layoutTabs = (box, width) => {
    const scale = box.getBoundingClientRect().width / width || 1;
    for (const p of box.querySelectorAll("p")) {
      const tabs = [...p.querySelectorAll(".hwp-tab")];
      if (!tabs.length) continue;
      const left = p.getBoundingClientRect().left, x = (rect, side) => (rect[side] - left) / scale;
      const rules = tabRules(ddoc.header.paraPr(/\bpp-(\d+)/.exec(p.className)?.[1]), step);
      for (const [i, tab] of tabs.entries()) {
        Object.assign(tab.style, { display: "inline-block", width: "0" });
        const at = x(tab.getBoundingClientRect(), "left"), range = document.createRange();
        range.setStartAfter(tab);
        if (tabs[i + 1]) range.setEndBefore(tabs[i + 1]); else range.setEndAfter(p.lastChild);
        const rects = [...range.getClientRects()], size = rects.length ? Math.max(...rects.map((rect) => x(rect, "right"))) - at : 0;
        const own = tab.dataset.to && { pos: ({ left: 0, center: p.clientWidth / 2, right: p.clientWidth })[tab.dataset.to], type: tab.dataset.to };
        const stop = own || nextStop(at, rules), leader = leaderClass(stop).trim();
        if (leader) tab.classList.add(leader);
        tab.style.width = `${Math.min(tabWidth(at, stop, { size, edge: p.clientWidth }), Math.max(0, p.clientWidth - at - size))}px`;
      }
    }
  };

  /** 틀(w:framePr) 문단: 글 흐름에서 빼 가로 자리에 놓는다 (옛 방식으로 넣은 쪽 번호) */
  const placeFrame = (p, geometry, width) => {
    const frame = ddoc.header.paraPr(/\bpp-(\d+)/.exec(p.className)?.[1])?.frame;
    if (!frame || frame["w:dropCap"]) return;
    const fromPage = frame["w:hAnchor"] === "page", left = (geometry.left + geometry.gutter) * HWP_TO_PX;
    Object.assign(p.style, { position: "absolute", left: fromPage ? `${-left}px` : "0", width: `${fromPage ? geometry.width * HWP_TO_PX : width}px` });
    const align = frame["w:xAlign"];
    if (align) p.style.textAlign = { center: "center", right: "right", outside: "right" }[align] || "left";
    else if (Number(frame["w:x"])) p.style.paddingLeft = `${(Number(frame["w:x"]) / 20) * (96 / 72)}px`;
  };

  /** 그린 것 하나 (번호의 자릿수가 같으면 다시 재지 않는다) */
  const draw = (path, info) => {
    const digits = (text) => String(text).replace(/\d/g, "0"), key = [path, digits(info.number), digits(info.total), digits(info.sectionTotal), Math.round(roomOf(info.page))].join("|");
    if (!drawn.has(key)) drawn.set(key, measure(build(partOf(path)), info));
    return drawn.get(key);
  };

  /** 각주·미주 하나, 또는 구분선. 파일에 내용이 없으면 null */
  const drawNote = (kind, id, label) => {
    const key = `${kind}:${id}:${label}`;
    if (!drawn.has(key)) {
      const path = ddoc.relatedPath(REL_TYPES[kind]), root = path && ddoc.peek(path)?.root;
      const el = elements(root, kind === "footnotes" ? "w:footnote" : "w:endnote").find((item) => (id === "separator" ? item.attrs["w:type"] === id : item.attrs["w:id"] === id));
      if (el && !caches.has(path)) caches.set(path, { images: createImageCache(ddoc.imagesOf(path)) });
      const nodes = el && docxBlocks(ddoc, el, store);
      if (nodes) onStyles?.();
      drawn.set(key, nodes?.length ? measure(build({ nodes, images: caches.get(path).images }, label)) : null);
    }
    return drawn.get(key);
  };
  const separator = (kind = "footnotes") => drawNote(kind, "separator", "");

  // 문단 노드 → 그 안의 각주 번호들 (고친 문단만 다시 찾는다)
  const found = new WeakMap();
  const refsOf = (block) => {
    if (!found.has(block)) {
      const list = [];
      const look = (node, pos) => {
        if (node.type.name !== "object" || node.attrs.kind !== "note") return;
        const el = store.get(node.attrs.xml), kind = { "w:footnoteReference": "footnotes", "w:endnoteReference": "endnotes" }[el?.name];
        if (kind) list.push({ at: pos, kind, id: el.attrs["w:id"], label: node.attrs.label });
      };
      if (block.isTextblock) block.forEach((node, offset) => look(node, offset + 1));
      else block.descendants((node, pos) => look(node, pos + 1));
      found.set(block, list);
    }
    return found.get(block);
  };
  /** 문서의 각주 번호 자리와 그 내용의 높이. 미주는 따로 모아 둔다 */
  const notesIn = (doc) => {
    const out = [];
    endRefs = [];
    doc.forEach((block, offset) => {
      for (const { at, kind, id, label } of refsOf(block)) {
        const item = drawNote(kind, id, label);
        if (item) (kind === "footnotes" ? out : endRefs).push({ pos: offset + at, item, height: item.height, key: `${kind}${id}:${label}` });
      }
    });
    return out;
  };
  const endNotes = () => { const line = endRefs.length && separator("endnotes"); return line ? [{ item: line, height: line.height, key: "line" }, ...endRefs] : endRefs; };

  /** 화면 밖에서 한 번 그려 높이와 띄운 그림의 자리를 잰다 */
  const measure = (dom, info = {}) => {
    const geometry = info.page || page(), width = roomOf(geometry) * HWP_TO_PX;
    const host = document.createElement("div");
    host.className = "kodocs-editor";
    host.style.cssText = `position:absolute;visibility:hidden;left:0;top:0;padding:0;min-height:0;width:${width}px`;
    dom.className = "docx-running-box";
    dom.style.width = `${width}px`;
    host.append(dom);
    mount.append(host);
    try {
      fill(dom, info);
      markSpaces(dom, ddoc.header);
      for (const p of dom.querySelectorAll("p")) placeFrame(p, geometry, width);
      // 맞닿은 문단의 위·아래 간격은 Word처럼 큰 쪽만 둔다
      for (const p of dom.querySelectorAll("p + p")) {
        const above = parseFloat(getComputedStyle(p.previousElementSibling).paddingBottom) || 0, own = parseFloat(getComputedStyle(p).paddingTop) || 0;
        if (above && own) p.style.paddingTop = `${own - Math.min(above, own)}px`;
      }
      layoutTabs(dom, width);
      const box = dom.getBoundingClientRect(), scale = box.width / width || 1;
      const item = { dom, height: box.height / scale };
      item.floats = [...dom.querySelectorAll(".is-floating")].filter((float) => float.place).map((float, index) => {
        const base = (float.closest("td,p") || dom).getBoundingClientRect();
        float.dataset.float = index;
        return { ...float.place, left: (base.left - box.left) / scale, top: (base.top - box.top) / scale, width: float.offsetWidth, height: float.offsetHeight };
      });
      return item;
    } finally { host.remove(); }
  };

  /** 이 쪽의 본문이 첫 구역의 본문 자리보다 위·아래로 얼마나 안쪽인가 (HWPUNIT): 머리글이 여백보다 커 밀어낸 높이 + 구역의 여백·용지 차이 */
  const insetOf = (section, info) => {
    const geometry = section.page, base = page();
    const over = (path, edge, margin, fixed) => (path && !fixed ? Math.max(0, edge + draw(path, info).height / HWP_TO_PX - margin) : 0);
    return {
      header: over(info.header, section.headerTop, geometry.top, section.fixedTop) + geometry.top - base.top,
      footer: over(info.footer, section.footerBottom, geometry.bottom, section.fixedBottom) + geometry.bottom - base.bottom + tall - geometry.height,
    };
  };

  /** 구역이 시작하는 쪽들로 쪽마다 보일 것을 정한다. 본문 자리가 바뀌면 true */
  const update = (sections, starts, count, placed = {}) => {
    const before = plan;
    notes = placed.notes || [];
    tail = placed.endNotes || [];
    plan = runningPages(sections, starts, count, evenPages).map((info) => {
      const section = sections[info.section], one = { ...info, page: section.page, headerTop: section.headerTop, footerBottom: section.footerBottom };
      return { ...one, inset: insetOf(section, one) };
    });
    return plan.some((info, k) => { const old = (before[k] || before.at(-1))?.inset; return !old || Math.abs(old.header - info.inset.header) > 10 || Math.abs(old.footer - info.inset.footer) > 10; });
  };

  /** 쪽마다의 머리글·바닥글 (쪽 나누기가 문서 끝에 얹는다) */
  const layer = ({ stride, H }) => {
    const [root, back, front] = ["docx-running", "docx-running-back", "docx-running-front"].map((name) => Object.assign(document.createElement("div"), { className: name }));
    const base = page();
    /** 이 쪽 종이의 왼쪽 끝 x, 너비 W, 높이 tallness, 글 자리의 왼쪽(종이에서) left와 너비 width (px) */
    const paperOf = (geometry = base) => ({ x: paperLeft(geometry) * HWP_TO_PX, W: geometry.width * HWP_TO_PX, height: geometry.height * HWP_TO_PX, left: (geometry.left + geometry.gutter) * HWP_TO_PX, width: roomOf(geometry) * HWP_TO_PX });
    root.contentEditable = "false";
    const under = Object.assign(document.createElement("div"), { className: "docx-running-notes" });
    root.append(back, front, under);
    const putNote = (item, k, top) => {
      const dom = item.dom.cloneNode(true);
      const { x, left, width } = paperOf(plan[k]?.page);
      dom.dataset.page = k;
      Object.assign(dom.style, { left: `${x + left}px`, top: `${top}px`, width: `${width}px` });
      under.append(dom);
    };
    for (const { ref, top } of tail) putNote(ref.item, Math.floor(top / stride), top);
    plan.forEach((info, k) => {
      const geometry = info.page, { x: edge, W, height: tallness, left, width } = paperOf(geometry);
      // 각주는 본문 자리의 맨 아래에 붙인다
      if (notes[k]?.length) {
        const line = separator(), list = [...(line ? [{ item: line, height: line.height }] : []), ...notes[k]];
        let top = k * stride + H - (base.bottom + info.inset.footer) * HWP_TO_PX - list.reduce((sum, one) => sum + one.height, 0);
        for (const one of list) { putNote(one.item, k, top); top += one.height; }
      }
      for (const side of ["header", "footer"]) {
        if (!info[side]) continue;
        const item = draw(info[side], info), dom = item.dom.cloneNode(true);
        const top = side === "header" ? info.headerTop * HWP_TO_PX : tallness - info.footerBottom * HWP_TO_PX - item.height;
        fill(dom, info);
        dom.dataset.page = k;
        Object.assign(dom.style, { left: `${edge + left}px`, top: `${k * stride + top}px`, width: `${width}px` });
        // 쪽·여백 기준으로 띄운 그림을 문단 기준 자리로 바꾼다
        for (const float of dom.querySelectorAll("[data-float]")) {
          const one = item.floats[float.dataset.float], bodyTop = geometry.top * HWP_TO_PX, bodyBottom = tallness - geometry.bottom * HWP_TO_PX;
          const put = ({ from, align, at }, frames, own, size) => {
            const [start, end] = frames[from] || own, room = end - start - size;
            return start + ({ center: room / 2, right: room, bottom: room, outside: room }[align] ?? (align ? 0 : at));
          };
          const x = put(one.x, { page: [0, W], margin: [left, left + width], column: [left, left + width], leftMargin: [0, left], rightMargin: [left + width, W] }, [left + one.left, left + width], one.width);
          const y = put(one.y, { page: [0, tallness], margin: [bodyTop, bodyBottom], topMargin: [0, bodyTop], bottomMargin: [bodyBottom, tallness] }, [top + one.top, top + item.height], one.height);
          const behind = float.classList.contains("is-behind");
          Object.assign(float.style, { left: `${behind ? edge + x : x - left - one.left}px`, top: `${behind ? k * stride + y : y - top - one.top}px`, right: "auto", transform: "none" });
          if (behind) { float.dataset.page = k; back.append(float); }
        }
        front.append(dom);
      }
    });
    return root;
  };

  return {
    plugins: [placesPlugin({ ddoc, store, running: { sectionsIn, shiftOf } })],
    sectionsIn,
    shiftOf,
    /** 쪽을 놓는 자리의 높이: 가장 긴 용지 (HWPUNIT) */
    tall: () => tall,
    /** 쪽마다의 종이 { x, width, height } (px, x는 편집기 왼쪽 끝에서). 모두 첫 구역과 같으면 null */
    papers: () => (plan.some(({ page: own }) => own.width !== page().width || own.height !== page().height)
      ? plan.map(({ page: own }) => ({ x: paperLeft(own) * HWP_TO_PX, width: own.width * HWP_TO_PX, height: own.height * HWP_TO_PX })) : null),
    update,
    layer,
    notesIn,
    endNotes,
    separatorHeight: () => separator()?.height || 0,
    /** 쪽 k에서 본문을 밀어내는 높이 (HWPUNIT). 아직 재지 않은 쪽은 마지막으로 잰 쪽과 같게 본다 */
    inset: (k) => (plan[k] || plan.at(-1))?.inset || { header: 0, footer: 0 },
    signature: () => {
      const shown = plan.some((info) => info.header || info.footer) ? plan.map((info) => [info.header, info.footer, info.number, info.total, info.sectionTotal].join(":")).join(",") : "";
      const under = [...notes.map((list, k) => (list?.length ? `${k}=${list.map((ref) => ref.key).join(" ")}` : "")), ...tail.map(({ ref, top }) => `${ref.key}@${Math.round(top)}`)].filter(Boolean).join(",");
      return shown || under ? `${shown}|${under}` : "";
    },
    /** 뒤늦게 온 글꼴: 높이와 탭 자리를 다시 잰다 */
    reset: () => drawn.clear(),
    dispose: () => { for (const { images } of caches.values()) images.dispose(); },
  };
};
