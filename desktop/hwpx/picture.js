// 그림 개체(hp:pic) 만들기. 그림 크기 읽기는 common/image.js.

let serial = 0;
const newId = () => String(1_100_000_000 + ((Date.now() % 100_000_000) * 7 + (serial += 1)) % 900_000_000);

const el = (name, attrs = {}, children = []) => ({ name, attrs, children });

// HWPX는 자리(vertOffset·horzOffset)를 부호 없는 32비트로 적는다. 음수는 한글·rhwp처럼 2^32를 더해 적는다 (-1000 → 4294966296)
const offsetText = (value) => String(value < 0 ? 2 ** 32 + Math.round(value) : Math.round(value));

/**
 * 그림 개체. 기본은 글자처럼 다루는 그림(문단 안에 글자 하나처럼 놓인다).
 * float를 주면 글 앞으로(front)·글 뒤로(behind) 띄워, 그 문단의 왼쪽 위에서 x·y(HWPUNIT, 음수 가능)만큼 옮긴 자리에 놓는다.
 * @param {{ binaryId: string, pixelWidth: number, pixelHeight: number, width?: number, maxWidth?: number, float?: { wrap: "front"|"behind", x: number, y: number } }} options width·maxWidth는 HWPUNIT
 */
export const pictureSize = ({ pixelWidth, pixelHeight, width, maxWidth = 42520 }) => {
  const orgW = Math.max(1, Math.round(pixelWidth * 75));
  const orgH = Math.max(1, Math.round(pixelHeight * 75));
  let w = width ? Math.round(width) : orgW;
  if (w > maxWidth) w = maxWidth;
  return { width: w, height: Math.max(1, Math.round((orgH * w) / orgW)) };
};

export const makePicture = ({ binaryId, pixelWidth, pixelHeight, width, maxWidth = 42520, comment = "그림입니다.", float = null }) => {
  const orgW = Math.max(1, Math.round(pixelWidth * 75));
  const orgH = Math.max(1, Math.round(pixelHeight * 75));
  let w = width ? Math.round(width) : orgW;
  if (w > maxWidth) w = maxWidth;
  const h = Math.max(1, Math.round((orgH * w) / orgW));
  const scaleX = (w / orgW).toFixed(6);
  const scaleY = (h / orgH).toFixed(6);
  const matrix = (name, e1, e5) => el(name, { e1: String(e1), e2: "0", e3: "0", e4: "0", e5: String(e5), e6: "0" });
  return el(
    "hp:pic",
    { id: newId(), zOrder: float ? "1" : "0", numberingType: "PICTURE", textWrap: float ? (float.wrap === "behind" ? "BEHIND_TEXT" : "IN_FRONT_OF_TEXT") : "TOP_AND_BOTTOM", textFlow: "BOTH_SIDES", lock: "0", dropcapstyle: "None", href: "", groupLevel: "0", instid: newId(), reverse: "0" },
    [
      el("hp:offset", { x: "0", y: "0" }),
      el("hp:orgSz", { width: String(orgW), height: String(orgH) }),
      el("hp:curSz", { width: String(w), height: String(h) }),
      el("hp:flip", { horizontal: "0", vertical: "0" }),
      el("hp:rotationInfo", { angle: "0", centerX: String(Math.round(w / 2)), centerY: String(Math.round(h / 2)), rotateimage: "1" }),
      el("hp:renderingInfo", {}, [matrix("hc:transMatrix", 1, 1), matrix("hc:scaMatrix", scaleX, scaleY), matrix("hc:rotMatrix", 1, 1)]),
      el("hc:img", { binaryItemIDRef: binaryId, bright: "0", contrast: "0", effect: "REAL_PIC", alpha: "0" }),
      el("hp:imgRect", {}, [
        el("hc:pt0", { x: "0", y: "0" }),
        el("hc:pt1", { x: String(orgW), y: "0" }),
        el("hc:pt2", { x: String(orgW), y: String(orgH) }),
        el("hc:pt3", { x: "0", y: String(orgH) }),
      ]),
      el("hp:imgClip", { left: "0", right: String(orgW), top: "0", bottom: String(orgH) }),
      el("hp:inMargin", { left: "0", right: "0", top: "0", bottom: "0" }),
      el("hp:imgDim", { dimwidth: String(orgW), dimheight: String(orgH) }),
      el("hp:effects"),
      el("hp:sz", { width: String(w), widthRelTo: "ABSOLUTE", height: String(h), heightRelTo: "ABSOLUTE", protect: "0" }),
      el("hp:pos", float
        // 띄운 그림: 문단 기준 자리. 표 칸 밖으로 조금 넘쳐도(도장) 잘리지 않게 본문 영역 제한(flowWithText)을 끄고 겹침을 허용한다
        ? { treatAsChar: "0", affectLSpacing: "0", flowWithText: "0", allowOverlap: "1", holdAnchorAndSO: "0", vertRelTo: "PARA", horzRelTo: "PARA", vertAlign: "TOP", horzAlign: "LEFT", vertOffset: offsetText(float.y), horzOffset: offsetText(float.x) }
        : {
          treatAsChar: "1",
          affectLSpacing: "0",
          flowWithText: "1",
          allowOverlap: "0",
          holdAnchorAndSO: "0",
          vertRelTo: "PARA",
          horzRelTo: "COLUMN",
          vertAlign: "TOP",
          horzAlign: "LEFT",
          vertOffset: "0",
          horzOffset: "0",
        }),
      el("hp:outMargin", { left: "0", right: "0", top: "0", bottom: "0" }),
      el("hp:shapeComment", {}, [comment]),
    ]
  );
};

/** 그림의 배치: inline(글자처럼), front(글 앞으로), behind(글 뒤로), wrap(그 밖: 어울림·자리 차지) */
export const pictureLayout = (pic) => {
  const pos = pic.children.find((item) => item.name === "hp:pos");
  if (pos?.attrs.treatAsChar === "1") return "inline";
  const wrap = pic.attrs.textWrap;
  return wrap === "BEHIND_TEXT" ? "behind" : wrap === "IN_FRONT_OF_TEXT" ? "front" : "wrap";
};

const sub = (pic, name) => pic.children.find((item) => item.name === name);

/**
 * 이미 만든 그림(hp:pic)의 크기·배치·자리를 고친다. 바꾸라고 한 것만 건드린다 (자르기·테두리 등 나머지 속성은 그대로).
 * @param {{ widthMm?: number, heightMm?: number, wrap?: "inline"|"front"|"behind", xMm?: number, yMm?: number, hwpPerMm: number }} change
 */
export const patchPicture = (pic, { widthMm, heightMm, wrap, xMm, yMm, hwpPerMm }) => {
  const sz = sub(pic, "hp:sz"), cur = sub(pic, "hp:curSz"), org = sub(pic, "hp:orgSz"), pos = sub(pic, "hp:pos");
  if (widthMm !== undefined || heightMm !== undefined) {
    const oldW = Number(sz?.attrs.width) || Number(cur?.attrs.width) || 1, oldH = Number(sz?.attrs.height) || Number(cur?.attrs.height) || 1;
    // 하나만 주면 비율대로
    const w = Math.max(1, Math.round(widthMm !== undefined ? widthMm * hwpPerMm : (oldW * heightMm * hwpPerMm) / oldH));
    const h = Math.max(1, Math.round(heightMm !== undefined ? heightMm * hwpPerMm : (oldH * w) / oldW));
    for (const node of [sz, cur]) if (node) { node.attrs.width = String(w); node.attrs.height = String(h); }
    const orgW = Number(org?.attrs.width) || w, orgH = Number(org?.attrs.height) || h;
    const matrix = sub(sub(pic, "hp:renderingInfo") || { children: [] }, "hc:scaMatrix");
    if (matrix) { matrix.attrs.e1 = (w / orgW).toFixed(6); matrix.attrs.e5 = (h / orgH).toFixed(6); }
    const rotation = sub(pic, "hp:rotationInfo");
    if (rotation) { rotation.attrs.centerX = String(Math.round(w / 2)); rotation.attrs.centerY = String(Math.round(h / 2)); }
  }
  if (pos && (wrap !== undefined || xMm !== undefined || yMm !== undefined)) {
    const layout = wrap ?? pictureLayout(pic);
    if (layout === "inline") {
      Object.assign(pos.attrs, { treatAsChar: "1", flowWithText: "1", allowOverlap: "0", vertRelTo: "PARA", horzRelTo: "COLUMN", vertAlign: "TOP", horzAlign: "LEFT", vertOffset: "0", horzOffset: "0" });
      pic.attrs.textWrap = "TOP_AND_BOTTOM";
      pic.attrs.zOrder = "0";
    } else {
      if (pos.attrs.treatAsChar === "1") {
        Object.assign(pos.attrs, { treatAsChar: "0", affectLSpacing: "0", flowWithText: "0", allowOverlap: "1", vertRelTo: "PARA", horzRelTo: "PARA", vertAlign: "TOP", horzAlign: "LEFT", vertOffset: "0", horzOffset: "0" });
      }
      if (wrap !== undefined) { pic.attrs.textWrap = wrap === "behind" ? "BEHIND_TEXT" : "IN_FRONT_OF_TEXT"; pic.attrs.zOrder = "1"; }
      if (xMm !== undefined) pos.attrs.horzOffset = offsetText(xMm * hwpPerMm);
      if (yMm !== undefined) pos.attrs.vertOffset = offsetText(yMm * hwpPerMm);
    }
  }
};
