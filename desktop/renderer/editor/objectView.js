// 개체(object 노드) 화면: 그림은 그림으로, 보이지 않는 것(구역 설정·필드 끝)은 숨기고, 나머지는 작은 표시로 그린다.
// 그림·글 안 표처럼 형식마다 XML이 다른 것은 형식이 그린다 (hwpx/objects.js, docx/objects.js의 renderObject).

/** 그림 바이트 → blob 주소 (문서마다 한 번). fdoc: 형식 문서 (binary·binData) */
export const createImageCache = (fdoc) => {
  const urls = new Map();
  return {
    url(id) {
      if (!urls.has(id)) {
        const bytes = fdoc.binary(id);
        if (!bytes) return null;
        const type = fdoc.binData.get(id)?.mediaType || "image/png";
        urls.set(id, URL.createObjectURL(new Blob([bytes], { type: type === "image/jpg" ? "image/jpeg" : type })));
      }
      return urls.get(id);
    },
    dispose() {
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    },
  };
};

/**
 * @param {{ store, images, renderObject?: (kind, el, images, node, doc) => HTMLElement | null, doc? }} context
 */
export const objectNodeView = (context) => (node) => {
  const el = context.store.get(node.attrs.xml);
  const { kind, label } = node.attrs;
  let dom = el && context.renderObject ? context.renderObject(kind, el, context.images, node, context.doc) : null;
  if (!dom) dom = drawObject(kind, label, el);
  dom.contentEditable = "false";
  dom.classList.add(`cp-${node.attrs.cp}`);
  return { dom, ignoreMutation: () => true, stopEvent: () => false };
};

/** 형식이 그리지 않은 개체: 종류에 맞는 작은 표시 */
const drawObject = (kind, label, el) => {
  let dom;
  switch (kind) {
    case "pic":
    case "tbl":
      dom = document.createElement("span");
      break;
    case "hidden":
    case "fieldEnd":
      dom = document.createElement("span");
      dom.className = "hwp-hidden";
      break;
    case "fieldBegin":
      dom = document.createElement("span");
      dom.className = "hwp-field-begin";
      dom.title = label ? `누름틀: ${label}` : "누름틀";
      break;
    case "inline":
      dom = document.createElement("span");
      dom.className = "hwp-inline";
      dom.textContent = label;
      break;
    case "note": {
      dom = document.createElement("sup");
      dom.className = "hwp-note";
      const inner = el?.children.find((item) => item.name);
      dom.textContent = inner?.attrs.number || "*";
      dom.title = "각주·미주";
      break;
    }
    case "auto":
      dom = document.createElement("span");
      dom.className = "hwp-auto";
      dom.textContent = "#";
      dom.title = "자동 번호(쪽 번호 등)";
      break;
    default:
      dom = document.createElement("span");
      dom.className = `hwp-badge kind-${kind}`;
      dom.textContent = label || "[개체]";
      dom.title = "wedocs가 아직 그리지 못하는 개체예요. 저장해도 그대로 남아요.";
  }
  return dom;
};

/** 누름틀 안내 글 (필드 시작 바로 뒤가 필드 끝이면 비어 있는 누름틀) */
export const emptyFields = (doc) => {
  const found = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let prev = null;
    node.forEach((inline, offset) => {
      if (prev && prev.node.attrs.kind === "fieldBegin" && inline.type.name === "object" && inline.attrs.kind === "fieldEnd") {
        found.push({ pos: pos + 1 + offset, label: prev.node.attrs.label || "입력" });
      }
      prev = inline.type.name === "object" ? { node: inline } : { node: { attrs: {} } };
    });
    return false;
  });
  return found;
};

