// 머리글·바닥글과 쪽 번호: 구역(w:sectPr)마다 어느 파일(header1.xml …)을 쓰고, 쪽마다 무엇을 보일지 정한다.
// 그리는 일은 renderer/editor/docx/running.js, 쪽을 나누는 일은 renderer/editor/plugins.js가 한다.
// 머리글·바닥글 파일은 읽기만 한다 (저장할 때 원래 바이트 그대로 남는다).
import { child, elements, isEl } from "../common/xml.js";
import { formatNumber } from "./numbering.js";
import { TWIP, onOff } from "./styles.js";

const twip = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback) * TWIP;

/** 구역(w:sectPr)의 용지와 여백 (HWPUNIT) */
export const sectionPage = (sectPr) => {
  const size = child(sectPr, "w:pgSz")?.attrs || {}, margin = child(sectPr, "w:pgMar")?.attrs || {};
  const at = (value, fallback) => Math.abs(twip(value, fallback));
  return {
    width: at(size["w:w"], 11906),
    height: at(size["w:h"], 16838),
    left: at(margin["w:left"] ?? margin["w:start"], 1440),
    right: at(margin["w:right"] ?? margin["w:end"], 1440),
    top: at(margin["w:top"], 1440),
    bottom: at(margin["w:bottom"], 1440),
    header: 0,
    footer: 0,
    gutter: at(margin["w:gutter"], 0),
  };
};

/**
 * 구역들의 설정 (문서 차례). 머리글·바닥글을 적지 않은 구역은 앞 구역의 것을 잇는다.
 * @param {object[]} sectPrs 구역마다 w:sectPr (마지막은 본문 끝의 것)
 * newPage: 이 구역이 새 쪽에서 시작하는가 (w:type을 적지 않거나 용지 크기가 앞 구역과 다르면 새 쪽)
 */
export const sectionsOf = (ddoc, sectPrs) => {
  let before = null;
  return sectPrs.map((sectPr) => {
    const margin = child(sectPr, "w:pgMar")?.attrs || {}, numbers = child(sectPr, "w:pgNumType")?.attrs || {};
    const page = sectionPage(sectPr);
    const section = {
      page,
      newPage: !["continuous", "nextColumn"].includes(child(sectPr, "w:type")?.attrs["w:val"]) || (!!before && (before.page.width !== page.width || before.page.height !== page.height)),
      titlePage: onOff(child(sectPr, "w:titlePg")),
      start: numbers["w:start"] === undefined ? null : Number(numbers["w:start"]) || 0,
      format: numbers["w:fmt"] || "decimal",
      headerTop: twip(margin["w:header"], 720),
      footerBottom: twip(margin["w:footer"], 720),
      // 여백을 음수로 적으면 Word는 머리글이 커도 본문을 밀지 않는다
      fixedTop: Number(margin["w:top"]) < 0,
      fixedBottom: Number(margin["w:bottom"]) < 0,
      header: { ...before?.header },
      footer: { ...before?.footer },
    };
    for (const side of ["header", "footer"]) {
      for (const ref of elements(sectPr, `w:${side}Reference`)) {
        const rel = ddoc.relation(ref.attrs["r:id"]);
        if (rel?.path && ddoc.peek(rel.path)) section[side][ref.attrs["w:type"] || "default"] = rel.path;
      }
    }
    before = section;
    return section;
  });
};

/** 문서 설정: 짝수 쪽 머리글·바닥글을 따로 쓰는가 */
export const usesEvenPages = (ddoc) => {
  return onOff(child(ddoc.peekRelated("settings")?.root, "w:evenAndOddHeaders"));
};

/** 문서 설정: 기본 탭 간격 (HWPUNIT. 적지 않으면 720 = 1.27cm) */
export const defaultTabStop = (ddoc) => {
  const step = Number(child(ddoc.peekRelated("settings")?.root, "w:defaultTabStop")?.attrs["w:val"]);
  return (step > 0 ? step : 720) * TWIP;
};

/**
 * 쪽마다 보일 머리글·바닥글 파일과 쪽 번호 글.
 * @param {number[]} starts 구역마다 시작하는 쪽 (0부터)
 */
export const runningPages = (sections, starts, count, evenPages = false) => {
  const pages = [];
  let current = -1, number = 0;
  for (let k = 0; k < count; k += 1) {
    // 쪽 가운데에서 시작한 구역(이어서)은 그다음 쪽부터 머리글을 바꾼다
    let index = 0;
    sections.forEach((section, i) => { if (i > 0 && (starts[i] < k || (starts[i] === k && section.newPage))) index = i; });
    const section = sections[index], first = index !== current;
    number = first && section.start !== null ? section.start : number + 1;
    current = index;
    const kind = first && section.titlePage ? "first" : evenPages && number % 2 === 0 ? "even" : "default";
    pages.push({ section: index, header: section.header[kind] || null, footer: section.footer[kind] || null, number: formatNumber(number, section.format) });
  }
  const sizes = pages.reduce((map, page) => map.set(page.section, (map.get(page.section) || 0) + 1), new Map());
  return pages.map((page) => ({ ...page, total: String(count), sectionTotal: String(sizes.get(page.section)) }));
};

/** 쪽 번호 필드의 결과 자리에 넣는 표시 (사용자 정의 영역 글자라 문서 글과 겹치지 않는다) */
export const PAGE_MARKS = { PAGE: "\ue010", NUMPAGES: "\ue011", SECTIONPAGES: "\ue012" };
const markOf = (code) => PAGE_MARKS[/^\s*(PAGE|NUMPAGES|SECTIONPAGES)(?![A-Z])/i.exec(code || "")?.[1].toUpperCase()] || null;

/** 머리글·바닥글 사본에서 PAGE·NUMPAGES 필드의 마지막 결과(저장할 때의 번호)를 표시로 바꾼다. root를 고친다 */
export const markPageFields = (root) => {
  const fields = []; // 열려 있는 필드 { code, mark, done, result }
  const put = (text, field) => { text.children = [field.done ? "" : field.mark]; field.done = true; };
  const visit = (node, simple) => {
    // 토막을 돌면서 요소를 더할 수 있어 사본을 돈다
    for (const item of [...node.children]) {
      if (!isEl(item)) continue;
      const open = fields.at(-1);
      if (item.name === "w:fldChar") {
        const type = item.attrs["w:fldCharType"];
        if (type === "begin") fields.push({ code: "", mark: null, done: false, result: false });
        else if (type === "separate" && open) Object.assign(open, { mark: markOf(open.code), result: true });
        else if (type === "end" && open) {
          const mark = open.mark || markOf(open.code);
          // 결과가 비어 있던 필드
          if (mark && !open.done) node.children.splice(node.children.indexOf(item), 0, { name: "w:t", attrs: {}, children: [mark] });
          fields.pop();
        }
      } else if (item.name === "w:instrText") { if (open && !open.result) open.code += item.children.filter((text) => typeof text === "string").join(""); }
      else if (item.name === "w:t") {
        const field = simple || fields.find((one) => one.result && one.mark);
        if (field) put(item, field);
      } else if (item.name === "w:fldSimple") {
        const mark = markOf(item.attrs["w:instr"]);
        visit(item, mark ? { mark, done: false } : simple);
      } else if (item.name === "w:pgNum") Object.assign(item, { name: "w:t", attrs: {}, children: [PAGE_MARKS.PAGE] });
      else visit(item, simple);
    }
  };
  visit(root, null);
  return root;
};
