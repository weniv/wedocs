// 글자처럼 놓는 그림(w:drawing / wp:inline) 만들기. 그림 크기 읽기는 common/image.js.
// 크기: HWPUNIT(1/100 pt)으로 받고 EMU(1/914400 인치 = 1/12700 pt)로 쓴다.

const EMU_PER_HWPUNIT = 127;
const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const PIC = "http://schemas.openxmlformats.org/drawingml/2006/picture";

let serial = 0;
/** 문서 안에서 겹치지 않을 개체 번호 (wp:docPr id) */
const newDocPrId = () => 100_000 + ((Date.now() % 1_000_000) * 13 + (serial += 1)) % 900_000_000;

const el = (name, attrs = {}, children = []) => ({ name, attrs, children });

/**
 * @param {{ relId: string, pixelWidth: number, pixelHeight: number, width?: number, maxWidth?: number, name?: string }} options width·maxWidth는 HWPUNIT
 */
/**
 * float: { wrap: "front"|"behind", x, y (HWPUNIT, 음수 가능), relative: "character"|"column" }
 *   character: 그림을 단 글자·줄 기준 (도장을 그 글 위에), column: 단·문단 기준
 */
export const makePicture = ({ relId, pixelWidth, pixelHeight, width, maxWidth = 45130, name = "그림", float = null }) => {
  // 96 dpi: 1px = 0.75 pt = 75 HWPUNIT (HWPX makePicture와 같다)
  const naturalW = Math.max(1, Math.round(pixelWidth * 75));
  const naturalH = Math.max(1, Math.round(pixelHeight * 75));
  let w = width ? Math.round(width) : naturalW;
  if (w > maxWidth) w = maxWidth;
  const h = Math.max(1, Math.round((naturalH * w) / naturalW));
  const cx = String(w * EMU_PER_HWPUNIT);
  const cy = String(h * EMU_PER_HWPUNIT);
  const id = String(newDocPrId());
  const holder = float
    ? (children) => el("wp:anchor", { distT: "0", distB: "0", distL: "0", distR: "0", simplePos: "0", relativeHeight: String(251_659_264 + (serial % 1000)), behindDoc: float.wrap === "behind" ? "1" : "0", locked: "0", layoutInCell: "1", allowOverlap: "1" }, [
      el("wp:simplePos", { x: "0", y: "0" }),
      el("wp:positionH", { relativeFrom: float.relative === "character" ? "character" : "column" }, [el("wp:posOffset", {}, [String(Math.round(float.x * EMU_PER_HWPUNIT))])]),
      el("wp:positionV", { relativeFrom: float.relative === "character" ? "line" : "paragraph" }, [el("wp:posOffset", {}, [String(Math.round(float.y * EMU_PER_HWPUNIT))])]),
      children[0], children[1],
      el("wp:wrapNone"),
      ...children.slice(2),
    ])
    : (children) => el("wp:inline", { distT: "0", distB: "0", distL: "0", distR: "0" }, children);
  return el("w:drawing", {}, [
    holder([
      el("wp:extent", { cx, cy }),
      el("wp:effectExtent", { l: "0", t: "0", r: "0", b: "0" }),
      el("wp:docPr", { id, name: `${name} ${id}` }),
      el("wp:cNvGraphicFramePr", {}, [el("a:graphicFrameLocks", { "xmlns:a": A, noChangeAspect: "1" })]),
      el("a:graphic", { "xmlns:a": A }, [
        el("a:graphicData", { uri: PIC }, [
          el("pic:pic", { "xmlns:pic": PIC }, [
            el("pic:nvPicPr", {}, [el("pic:cNvPr", { id: "0", name: `${name}.png` }), el("pic:cNvPicPr")]),
            el("pic:blipFill", {}, [el("a:blip", { "r:embed": relId }), el("a:stretch", {}, [el("a:fillRect")])]),
            el("pic:spPr", {}, [el("a:xfrm", {}, [el("a:off", { x: "0", y: "0" }), el("a:ext", { cx, cy })]), el("a:prstGeom", { prst: "rect" }, [el("a:avLst")])]),
          ]),
        ]),
      ]),
    ]),
  ]);
};

/** 그림 개체의 크기 (HWPUNIT): wp:extent */
export const drawingSize = (drawing) => {
  const holder = drawing.children.find((item) => item.name === "wp:inline" || item.name === "wp:anchor");
  const extent = holder?.children.find((item) => item.name === "wp:extent");
  return { width: Math.round(Number(extent?.attrs.cx || 0) / EMU_PER_HWPUNIT), height: Math.round(Number(extent?.attrs.cy || 0) / EMU_PER_HWPUNIT) };
};
