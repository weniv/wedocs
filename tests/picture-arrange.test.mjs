// 겹친 그림의 차례 바꾸기 (맨 앞으로·앞으로·뒤로·맨 뒤로): 계산 규칙, AI(set_picture order), 저장했다 다시 읽어도 남는지.
// HWPX는 hp:pic의 zOrder, DOCX는 wp:anchor의 relativeHeight(글 앞/글 뒤 층별)에 적힌다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { HwpDocument, initSync } from "@rhwp/core";
import { unzipSync, strFromU8 } from "fflate";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { runCommand as runHwpx } from "../desktop/hwpx/commands.js";
import { DocxDocument } from "../desktop/docx/package.js";
import { createBlankDocument as blankDocx } from "../desktop/docx/blank.js";
import { fillBlankDocument as fillDocx } from "../desktop/docx/ops.js";
import { runCommand as runDocx } from "../desktop/docx/commands.js";
import { planZOrder } from "../desktop/common/pictures.js";
import { sampleDocument, SAMPLE_MARKDOWN, TINY_PNG } from "./helpers.mjs";

initSync({ module: fs.readFileSync(new URL(import.meta.resolve("@rhwp/core/rhwp_bg.wasm"))) });

/** 계획을 적용한 새 z 목록 */
const apply = (zs, target, op) => {
  const next = zs.slice();
  for (const { index, z } of planZOrder(zs, target, op)) next[index] = z;
  return next;
};
/** 겹침 차례(위로 갈수록 큰 수) 순으로 번호를 늘어놓는다: 아래 → 위 */
const stack = (zs) => zs.map((z, index) => ({ z, index })).sort((a, b) => a.z - b.z || a.index - b.index).map((item) => item.index);

test("planZOrder: 한글과 같은 규칙으로 맨 앞·맨 뒤·한 칸을 계산한다", () => {
  // 서로 다른 값: 한 칸은 이웃과 맞바꾸고, 맨 앞·맨 뒤는 끝 값을 넘어선다
  assert.deepEqual(stack(apply([1, 2, 3], 0, "front")), [1, 2, 0]);
  assert.deepEqual(stack(apply([1, 2, 3], 2, "back")), [2, 0, 1]);
  assert.deepEqual(stack(apply([1, 2, 3], 0, "forward")), [1, 0, 2]);
  assert.deepEqual(stack(apply([1, 2, 3], 2, "backward")), [0, 2, 1]);
  // 이미 끝이면 바꿀 것이 없다
  assert.deepEqual(planZOrder([1, 2, 3], 2, "front"), []);
  assert.deepEqual(planZOrder([1, 2, 3], 2, "forward"), []);
  assert.deepEqual(planZOrder([1, 2, 3], 0, "back"), []);
  assert.deepEqual(planZOrder([1, 2, 3], 0, "backward"), []);
  assert.deepEqual(planZOrder([5], 0, "front"), []);
  // 값이 모두 같으면(넣은 그림은 다 같은 값이다) 문서 차례가 곧 겹침 차례. 한 칸은 정말 한 칸이다
  assert.deepEqual(stack(apply([1, 1, 1], 0, "front")), [1, 2, 0]);
  assert.deepEqual(stack(apply([1, 1, 1], 2, "back")), [2, 0, 1]);
  assert.deepEqual(stack(apply([1, 1, 1], 0, "forward")), [1, 0, 2]);
  assert.deepEqual(stack(apply([1, 1, 1], 2, "backward")), [0, 2, 1]);
  assert.deepEqual(stack(apply([1, 1, 1], 1, "backward")), [1, 0, 2]);
  assert.deepEqual(planZOrder([1, 1, 1], 2, "front"), [], "같은 값이어도 이미 맨 앞이면 값을 건드리지 않는다");
  // 차례 값은 음수가 되지 않는다: 0 밑으로 내려가면 모두 올려 차례만 지킨다
  const down = apply([0, 0, 0], 2, "back");
  assert.ok(Math.min(...down) >= 0, `음수 없음: ${down}`);
  assert.deepEqual(stack(down), [2, 0, 1]);
  // 앞으로 한 칸씩 세 번이면 맨 앞에 닿는다
  let zs = [1, 1, 1, 1];
  for (let i = 0; i < 3; i += 1) zs = apply(zs, 0, "forward");
  assert.deepEqual(stack(zs), [1, 2, 3, 0]);
  assert.deepEqual(planZOrder(zs, 0, "forward"), []);
});

const FORMATS = {
  hwpx: {
    make: () => sampleDocument(),
    reload: (doc) => HwpxDocument.load(doc.toBytes()),
    run: runHwpx,
    // 파일에 적힌 겹침 값 (그림 차례대로)
    stored: (doc) => [...strFromU8(unzipSync(doc.toBytes())["Contents/section0.xml"]).matchAll(/<hp:pic\b[^>]*\bzOrder="(-?\d+)"/g)].map((m) => Number(m[1])),
  },
  docx: {
    make: () => { const doc = blankDocx({ title: "시험" }); fillDocx(doc, SAMPLE_MARKDOWN); return DocxDocument.load(doc.toBytes()); },
    reload: (doc) => DocxDocument.load(doc.toBytes()),
    run: runDocx,
    stored: (doc) => [...strFromU8(unzipSync(doc.toBytes())["word/document.xml"]).matchAll(/<wp:anchor\b[^>]*\brelativeHeight="(\d+)"/g)].map((m) => Number(m[1])),
  },
};


/** 그림 번호별 위에서 몇 번째인지 (list_pictures의 "겹침 순서"). 한 그림뿐인 층은 순서가 없어 0 */
const ranks = (run) => Object.fromEntries(run("list_pictures").text.split("\n").slice(1).map((line) => [Number(line.match(/^그림 (\d+):/)[1]), Number(line.match(/위에서 (\d+)번째/)?.[1] ?? 0)]));
/** 위 → 아래 그림 번호 줄 */
const column = (r) => Object.keys(r).map(Number).sort((a, b) => r[a] - r[b]);
/** 모형: 그림 p에 op를 한 뒤의 순위 */
const expected = (before, p, op) => {
  const line = column(before), at = line.indexOf(p);
  line.splice(at, 1);
  const to = { front: 0, back: line.length, forward: Math.max(0, at - 1), backward: Math.min(line.length, at + 1) }[op];
  line.splice(to, 0, p);
  return Object.fromEntries(line.map((number, index) => [number, index + 1]));
};

for (const [name, format] of Object.entries(FORMATS)) {
  test(`${name}: set_picture order로 겹친 그림의 차례를 바꾸고 저장해도 남는다`, () => {
    const doc = format.make();
    const run = (command, args = {}) => format.run(doc, command, args);
    for (let i = 0; i < 3; i += 1) run("insert_image", { data: TINY_PNG, after: 1, width_mm: 30, wrap: "front", x_mm: 10 + i * 5, y_mm: 10 });
    let now = ranks(run);
    assert.deepEqual(column(now).slice().sort(), [1, 2, 3]);
    assert.match(run("list_pictures").text, /겹침 순서 위에서 \d번째\/3/);

    // 네 가지를 번갈아 해 본다: 모형과 같은 줄이 되어야 한다 (이미 맨 앞·맨 뒤면 그대로)
    for (const [p, op] of [[1, "front"], [1, "back"], [2, "forward"], [3, "backward"], [2, "front"], [2, "front"], [3, "back"], [1, "forward"], [1, "backward"], [2, "backward"]]) {
      const want = expected(now, p, op);
      const result = run("set_picture", { picture: p, order: op });
      now = ranks(run);
      assert.deepEqual(now, want, `그림 ${p} ${op}`);
      assert.match(result.text, new RegExp(`겹침 순서 위에서 ${want[p]}번째/3`));
    }
    // 순서만 바꿨을 뿐 자리·크기는 그대로
    assert.match(run("list_pictures").text, /그림 1: .*글 앞으로, 폭 30mm.*자리 x \d+mm y 10mm/);

    // 저장했다 다시 읽어도 차례가 남는다
    const again = format.reload(doc);
    assert.deepEqual(ranks((command, args = {}) => format.run(again, command, args)), now);
    const stored = format.stored(doc);
    assert.equal(stored.length, 3);
    assert.ok(stored.every((z) => z >= 0), `음수 없음: ${stored}`);
    assert.equal(new Set(stored).size, 3, `값이 서로 다르다: ${stored}`);

    // 거절: 알 수 없는 차례, 글자처럼 놓인 그림
    assert.throws(() => run("set_picture", { picture: 1, order: "top" }), /front.*back.*forward.*backward/);
    run("insert_image", { data: TINY_PNG, after: 1, width_mm: 20 });
    const inlineLine = run("list_pictures").text.split("\n").find((line) => /글자처럼/.test(line));
    const inline = Number(inlineLine.match(/^그림 (\d+)/)[1]);
    assert.throws(() => run("set_picture", { picture: inline, order: "front" }), /글자처럼 놓인 그림은 겹침 순서가 없어요/);
    // wrap을 함께 주면 띄우고 차례도 바꾼다
    assert.match(run("set_picture", { picture: inline, wrap: "front", order: "back" }).text, /글 앞으로.*위에서 4번째\/4/);
  });
}

/** rhwp로 다시 내보낸 HWPX의 그림 겹침 값 (문서 차례) */
const exportedZ = (rhwp) => [...strFromU8(unzipSync(rhwp.exportHwpx())["Contents/section0.xml"]).matchAll(/<hp:pic\b[^>]*\bzOrder="(-?\d+)"/g)].map((m) => Number(m[1]));

test("hwpx: AI가 고친 차례를 rhwp가 읽고(zOrder) 다시 내보내도 그대로다", () => {
  const doc = sampleDocument();
  for (let i = 0; i < 2; i += 1) runHwpx(doc, "insert_image", { data: TINY_PNG, after: 1, width_mm: 30, wrap: "front", x_mm: 10, y_mm: 10 });
  runHwpx(doc, "set_picture", { picture: 1, order: "front" });
  const rhwp = new HwpDocument(doc.toBytes());
  try {
    const z = exportedZ(rhwp);
    assert.equal(z.length, 2);
    assert.ok(z[0] > z[1], `첫 그림이 위: ${z}`);
  } finally { rhwp.free(); }
});

test("hwpx: 한글 문서 화면의 명령(코어 changeShapeZOrder)이 그림도 앞·뒤로 옮기고 되돌린다", () => {
  const doc = sampleDocument();
  for (let i = 0; i < 3; i += 1) runHwpx(doc, "insert_image", { data: TINY_PNG, after: 1, width_mm: 30, wrap: "front", x_mm: 10 + i, y_mm: 10 });
  const rhwp = new HwpDocument(doc.toBytes());
  try {
    // 그림이 든 문단·컨트롤 자리를 찾는다
    const spots = [];
    for (let para = 0; para < rhwp.getParagraphCount(0); para += 1) {
      for (let control = 0; control < 6; control += 1) { try { rhwp.getPictureProperties(0, para, control); spots.push([para, control]); } catch { /* 그림이 아님 */ } }
    }
    assert.equal(spots.length, 3);
    const change = (spot, op) => JSON.parse(rhwp.changeShapeZOrder(0, spot[0], spot[1], op));
    // 같은 값으로 시작해도 한 칸은 한 칸: 첫 그림을 앞으로 → 둘째 그림 바로 위, 셋째 아래
    const forward = change(spots[0], "forward");
    assert.equal(forward.ok, true);
    assert.ok(forward.moves.length >= 1, "되돌리기용 변경 기록이 온다");
    let z = exportedZ(rhwp);
    assert.ok(z[1] < z[0] && z[0] < z[2], `첫 그림이 둘째 위, 셋째 아래: ${z}`);
    // 맨 앞으로 → 셋째 위
    change(spots[0], "front");
    z = exportedZ(rhwp);
    assert.ok(z[0] > z[1] && z[0] > z[2], `첫 그림이 맨 위: ${z}`);
    // 이미 맨 앞이면 바뀌는 것이 없다
    assert.deepEqual(change(spots[0], "front").moves ?? [], []);
    // 맨 뒤로 → 음수가 아니다
    change(spots[0], "back");
    z = exportedZ(rhwp);
    assert.ok(z[0] < z[1] && z[0] < z[2] && Math.min(...z) >= 0, `첫 그림이 맨 아래, 음수 없음: ${z}`);
    // 기록한 변경(moves)의 앞 값을 그대로 대입하면 되돌아간다 (되돌리기)
    const done = change(spots[0], "front");
    rhwp.applyShapeZOrderPairs(0, JSON.stringify(done.moves.map((m) => ({ ppi: m.ppi, ci: m.ci, z: m.before }))));
    z = exportedZ(rhwp);
    assert.ok(z[0] < z[1] && z[0] < z[2], `되돌리면 다시 맨 아래: ${z}`);
  } finally { rhwp.free(); }
});

test("hwpx: 겹침 차례가 쪽 그림(SVG)에서 그려지는 차례에 닿는다 (먼저 그려진 것이 아래)", () => {
  const doc = sampleDocument();
  // 가로 자리가 서로 다른 그림 셋 (문서 차례대로 10·20·30mm, 문단 기준이라 같은 세로)
  for (let i = 0; i < 3; i += 1) runHwpx(doc, "insert_image", { data: TINY_PNG, after: 1, width_mm: 30, wrap: "front", x_mm: 10 + i * 10, y_mm: 10 });
  const rhwp = new HwpDocument(doc.toBytes());
  try {
    const spots = [];
    for (let para = 0; para < rhwp.getParagraphCount(0); para += 1) {
      for (let control = 0; control < 6; control += 1) { try { rhwp.getPictureProperties(0, para, control); spots.push([para, control]); } catch { /* 그림이 아님 */ } }
    }
    assert.equal(spots.length, 3);
    // 그림 번호(가로 자리 작은 순 0·1·2)를 그려지는 차례대로: 앞 것이 아래, 뒤 것이 위
    const drawn = () => {
      const xs = [...rhwp.renderPageSvg(0).matchAll(/<image[^>]*?\bx="([\d.]+)"/g)].map((m) => Number(m[1]));
      const sorted = [...xs].sort((a, b) => a - b);
      return xs.map((x) => sorted.indexOf(x));
    };
    const byLeft = spots.map((spot) => [JSON.parse(rhwp.getPictureProperties(0, spot[0], spot[1])).horzOffset, spot]).sort((a, b) => a[0] - b[0]).map(([, spot]) => spot);
    const [first] = byLeft;
    assert.equal(drawn().length, 3);
    rhwp.changeShapeZOrder(0, first[0], first[1], "front");
    assert.equal(drawn().at(-1), 0, `맨 앞으로: 첫 그림이 맨 나중에(맨 위로) 그려진다 (${drawn()})`);
    rhwp.changeShapeZOrder(0, first[0], first[1], "back");
    assert.equal(drawn()[0], 0, `맨 뒤로: 첫 그림이 맨 먼저(맨 아래로) 그려진다 (${drawn()})`);
    rhwp.changeShapeZOrder(0, first[0], first[1], "forward");
    assert.equal(drawn()[1], 0, `앞으로 한 칸: 가운데 (${drawn()})`);
  } finally { rhwp.free(); }
});

test("docx: 글 앞·글 뒤는 층이 달라 같은 층끼리만 차례를 겨룬다", () => {
  const doc = blankDocx({ title: "시험" });
  fillDocx(doc, SAMPLE_MARKDOWN);
  for (const wrap of ["front", "behind", "front"]) runDocx(doc, "insert_image", { data: TINY_PNG, after: 1, width_mm: 30, wrap, x_mm: 10, y_mm: 10 });
  const run = (command, args = {}) => runDocx(doc, command, args);
  const behind = Number(run("list_pictures").text.split("\n").find((line) => /글 뒤로/.test(line)).match(/^그림 (\d+)/)[1]);
  const fronts = [1, 2, 3].filter((n) => n !== behind);
  const before = ranks(run);
  assert.equal(before[behind], 0, "글 뒤 층에는 그림이 하나뿐");
  run("set_picture", { picture: fronts[0], order: before[fronts[0]] === 1 ? "back" : "front" });
  const after = ranks(run);
  assert.notEqual(after[fronts[0]], before[fronts[0]], "같은 층의 순서가 바뀐다");
  assert.equal(after[behind], 0);
  const xml = strFromU8(unzipSync(doc.toBytes())["word/document.xml"]);
  assert.equal([...xml.matchAll(/behindDoc="1"/g)].length, 1, "글 뒤 그림은 그대로");
});
