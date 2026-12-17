// 그림 찾기 공통: 문서 XML 트리에서 이름이 같은 개체를 찾고 그 조상 줄(trail: 뿌리 → 바로 위)을 함께 돌려준다.
// HWPX(hp:pic)와 DOCX(w:drawing)의 set_picture·delete_picture·list_pictures가 함께 쓴다.

/** root 아래에서 test(node)가 참인 요소를 차례로: { node, trail } */
export const collectWithTrail = (root, test) => {
  const out = [];
  const trail = [];
  const visit = (node) => {
    if (!node || typeof node === "string" || !node.name) return;
    if (test(node)) out.push({ node, trail: [...trail] });
    trail.push(node);
    for (const item of node.children || []) visit(item);
    trail.pop();
  };
  visit(root);
  return out;
};

/** 그림 번호(1부터) 확인: 없으면 이유를 적은 Error를 만들 글 */
export const pictureNumber = (value, count) => {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) return { error: "picture에 그림 번호(1부터)를 주세요. list_pictures로 번호를 볼 수 있어요." };
  if (number > count) return { error: count ? `그림 ${number}이(가) 없어요 (그림 ${count}개). list_pictures로 번호를 확인해 주세요.` : "이 문서에는 그림이 없어요." };
  return { number };
};

export const ARRANGE_ORDERS = ["front", "back", "forward", "backward"];
export const ORDER_LABELS = { front: "맨 앞으로", back: "맨 뒤로", forward: "앞으로", backward: "뒤로" };

/**
 * 겹침 차례(z) 바꾸기 계획. 한글 문서 화면(rhwp 코어 패치 010)과 같은 규칙이다:
 * (z, 문서 차례)로 줄을 세워, 맨 앞/뒤는 가장 큰 값+1 / 가장 작은 값-1로, 한 칸은 이웃과 z를 맞바꾼다.
 * 값이 같은 것들(넣은 그림은 모두 같은 값이다)이 있으면 먼저 줄 선 차례대로 서로 다른 값으로 다시 매긴 뒤 옮긴다 — 한 칸이 정말 한 칸이 되게.
 * 값은 음수가 되지 않는다(한글·Word 파일의 값은 0 이상이다): 0 밑으로 내려가면 모두 같은 만큼 올린다.
 * @param {number[]} zs 겹치는 개체들의 z (문서 차례)
 * @param {number} target 옮길 개체의 zs 안 차례
 * @returns {{ index: number, z: number }[]} 바뀌는 것만 (이미 맨 앞·맨 뒤면 빈 목록)
 */
export const planZOrder = (zs, target, op) => {
  const order = zs.map((z, index) => ({ z, index })).sort((a, b) => a.z - b.z || a.index - b.index);
  const at = order.findIndex((item) => item.index === target);
  if (at < 0) return [];
  const tie = order.some((item, k) => k > 0 && item.z === order[k - 1].z);
  const base = order[0].z;
  const work = order.map((item, k) => ({ index: item.index, z: tie ? base + k : item.z }));
  const baseline = work.map((item) => item.z);
  const last = work.length - 1;
  if (op === "front") { if (at !== last) work[at].z = work[last].z + 1; }
  else if (op === "back") { if (at !== 0) work[at].z = work[0].z - 1; }
  else if (op === "forward") { if (at < last) [work[at].z, work[at + 1].z] = [work[at + 1].z, work[at].z]; }
  else if (op === "backward") { if (at > 0) [work[at].z, work[at - 1].z] = [work[at - 1].z, work[at].z]; }
  if (work.every((item, k) => item.z === baseline[k])) return [];
  const low = Math.min(...work.map((item) => item.z));
  const shift = low < 0 ? -low : 0;
  return work.map((item) => ({ index: item.index, z: item.z + shift })).filter((item) => item.z !== zs[item.index]).sort((a, b) => (a.index === target ? -1 : 0) - (b.index === target ? -1 : 0));
};

/** 크기·자리 인자 검사 (mm 숫자) */
export const checkPictureArgs = (OpError, { width_mm: widthMm, height_mm: heightMm, wrap, x_mm: xMm, y_mm: yMm, order }) => {
  for (const [name, value] of [["width_mm", widthMm], ["height_mm", heightMm], ["x_mm", xMm], ["y_mm", yMm]]) {
    if (value !== undefined && !(typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1000)) throw new OpError(`${name}는 mm 숫자예요.`);
  }
  if (widthMm !== undefined && !(widthMm > 0)) throw new OpError("width_mm는 0보다 커야 해요.");
  if (heightMm !== undefined && !(heightMm > 0)) throw new OpError("height_mm는 0보다 커야 해요.");
  if (wrap !== undefined && !["inline", "front", "behind"].includes(wrap)) throw new OpError("wrap은 inline(글자처럼), front(글 앞으로), behind(글 뒤로) 중 하나예요.");
  if (order !== undefined && !ARRANGE_ORDERS.includes(order)) throw new OpError("order는 front(맨 앞으로), back(맨 뒤로), forward(앞으로 한 칸), backward(뒤로 한 칸) 중 하나예요.");
  if (widthMm === undefined && heightMm === undefined && wrap === undefined && xMm === undefined && yMm === undefined && order === undefined) throw new OpError("바꿀 것을 주세요: width_mm·height_mm(크기), wrap(배치), x_mm·y_mm(띄운 그림의 자리), order(겹침 순서).");
};

const LAYOUT = { inline: "글자처럼", front: "글 앞으로", behind: "글 뒤로", wrap: "글과 어울림" };
/** list_pictures 한 줄 */
export const describePicture = (number, info) => {
  const place = info.table ? `표 칸 안(블록 ${info.block ?? "?"})` : `블록 ${info.block ?? "?"}`;
  const spot = info.layout !== "inline" && info.x !== null && info.y !== null ? `, 자리 x ${info.x}mm y ${info.y}mm` : "";
  const stack = info.stack ? `, 겹침 순서 위에서 ${info.stack.rank}번째/${info.stack.total}` : "";
  return `그림 ${number}: ${place}, ${LAYOUT[info.layout] || info.layout}, 폭 ${info.width}mm × 높이 ${info.height}mm${spot}${stack}`;
};
