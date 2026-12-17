// rhwp가 그린 쪽을 지금의 인쇄 미리보기에 넘긴다.
export const rhwpPages = async (studio) => {
  const count = await studio.pageCount(), pages = [];
  const fontCss = (studio.element.contentDocument?.querySelector("#rhwp-web-font-faces")?.textContent || "")
    .replaceAll('url("fonts/', 'url("/rhwp-studio/fonts/');
  for (let page = 0; page < count; page += 1) {
    const text = await studio.getPageSvg(page);
    const xml = new DOMParser().parseFromString(text, "image/svg+xml");
    const svg = xml.documentElement;
    if (svg.localName !== "svg" || xml.querySelector("parsererror")) throw new Error("인쇄할 쪽을 읽지 못했어요.");
    // 문서에 든 실행 코드와 바깥 자료는 인쇄 화면에서도 읽지 않는다.
    svg.querySelectorAll("script,foreignObject,iframe,object,embed,a,style").forEach((node) => node.remove());
    for (const node of [svg, ...svg.querySelectorAll("*")]) for (const attr of [...node.attributes]) {
      if (/^on/i.test(attr.name) || (/href$/i.test(attr.name) && !/^(?:#|data:image\/(?:png|jpeg|gif|webp|bmp);)/i.test(attr.value))
        || (/url\s*\(/i.test(attr.value) && !/^url\(#[\w.-]+\)$/.test(attr.value))) node.removeAttribute(attr.name);
    }
    const box = (svg.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
    const width = box[2] || parseFloat(svg.getAttribute("width"));
    const height = box[3] || parseFloat(svg.getAttribute("height"));
    if (!(width > 0 && height > 0)) throw new Error("인쇄할 용지 크기를 읽지 못했어요.");
    pages.push({ width: width * 72 / 96, height: height * 72 / 96, create: () => {
      const node = document.importNode(svg, true);
      if (fontCss && !/https?:|@import|javascript:/i.test(fontCss)) {
        const style = document.createElementNS("http://www.w3.org/2000/svg", "style");
        style.textContent = fontCss;
        node.prepend(style);
      }
      node.style.cssText = "display:block;width:100%;height:100%";
      return node;
    } });
  }
  return pages;
};
