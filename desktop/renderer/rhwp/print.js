// rhwp가 그린 쪽을 인쇄 미리보기에 넘긴다.
// 100쪽이 넘는 문서도 바로 뜨게 쪽 크기만 먼저 받고, 쪽 그림은 보거나 출력할 쪽만 그때 받는다.
import { compactText, needsCleaning, scopeIds } from "./pageSvg.js";

const IMAGE = /^data:image\/(?:png|jpeg|gif|webp|bmp|svg\+xml);/i;
const LINK = /^(?:https?:|mailto:)/i;

/** 문서에 든 실행 코드와 바깥 자료는 인쇄 화면에서도 읽지 않는다. 누를 수 있는 주소만 PDF에 남긴다. */
const clean = (svg) => {
  svg.querySelectorAll("script,foreignObject,iframe,object,embed,style,animate,animateTransform,animateMotion,set,handler").forEach((node) => node.remove());
  for (const node of [svg, ...svg.querySelectorAll("*")]) {
    if (node !== svg && node.namespaceURI !== "http://www.w3.org/2000/svg") { node.remove(); continue; }
    for (const attr of [...node.attributes]) {
      const href = /href$/i.test(attr.name);
      if (/^on/i.test(attr.name)
        || (href && !(attr.value.startsWith("#") || (node.localName === "a" ? LINK : IMAGE).test(attr.value)))
        || (!href && /url\s*\(/i.test(attr.value) && !/^url\(#[\w.-]+\)$/.test(attr.value))) node.removeAttribute(attr.name);
    }
  }
};

/** 같은 그림(머리말 로고 등)이 쪽마다 되풀이되어도 자료는 한 벌만 둔다. */
const imageStore = () => {
  const urls = new Map();
  return {
    replace: (svg) => svg.replace(/(\s(?:xlink:)?href=")(data:image\/(png|jpeg|gif|webp|bmp);base64,([A-Za-z0-9+/=\s]+))"/g, (whole, head, data, type, base64) => {
      if (!urls.has(data)) {
        try {
          const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
          urls.set(data, URL.createObjectURL(new Blob([bytes], { type: `image/${type}` })));
        } catch { return whole; }
      }
      return `${head}${urls.get(data)}"`;
    }),
    clear: () => { for (const url of urls.values()) URL.revokeObjectURL(url); urls.clear(); },
  };
};

/** studio가 읽어 둔 글꼴을 이 화면에서도 쓴다. 앱이 만든 blob 주소만 받아들인다. */
export const localFontCss = (text) => (text || "").split("\n")
  .filter((rule) => /^@font-face\s*\{[^{}]*\}$/.test(rule.trim()))
  .filter((rule) => { const urls = [...rule.matchAll(/url\(\s*["']?([^"')]*)/g)]; return urls.length > 0 && urls.every(([, url]) => /^blob:/.test(url)); })
  .join("\n");

export const rhwpPages = async (studio) => {
  const state = await studio.kodocs("state");
  const sizes = await studio.kodocs("pages");
  const images = imageStore();
  const fonts = document.createElement("style");
  document.head.append(fonts);
  const syncFonts = () => {
    const css = localFontCss(studio.element.contentDocument?.querySelector("#rhwp-web-font-faces")?.textContent);
    if (fonts.textContent !== css) fonts.textContent = css;
  };
  syncFonts();
  const toNode = (index, raw) => {
    const unsafe = needsCleaning(raw);
    const text = images.replace(scopeIds(compactText(raw), `p${index + 1}-`));
    const xml = new DOMParser().parseFromString(text, "image/svg+xml");
    if (xml.documentElement.localName !== "svg" || xml.querySelector("parsererror")) throw new Error(`${index + 1}쪽을 읽지 못했어요.`);
    const svg = document.adoptNode(xml.documentElement);
    if (unsafe) clean(svg);
    svg.style.cssText = "display:block;width:100%;height:100%";
    return svg;
  };
  /** 엔진에 여러 쪽을 한 번에 부탁하되, 한 번에 0.5초 안팎만 그려 화면이 멈춘 듯 보이지 않게 한다. */
  const render = async function* (indices) {
    const left = [...indices];
    while (left.length) {
      const svgs = await studio.kodocs("printPages", { pages: left.slice(0, 200), ms: 500 });
      if (!svgs.length) throw new Error(`${left[0] + 1}쪽을 그리지 못했어요.`);
      syncFonts();
      for (const raw of svgs) yield toNode(left.shift(), raw);
    }
  };
  return {
    pages: sizes.map(({ width, height }, index) => ({ width: width * 72 / 96, height: height * 72 / 96, create: async () => (await render([index]).next()).value })),
    render,
    // 미리보기가 떠 있는 동안 AI가 문서를 고칠 수 있다.
    changed: async () => {
      const now = await studio.kodocs("state");
      return now.documentEpoch !== state.documentEpoch || now.changeSeq !== state.changeSeq;
    },
    dispose: () => { fonts.remove(); images.clear(); },
  };
};
