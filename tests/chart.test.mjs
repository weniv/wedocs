// 차트(SVG 그리기·자료 읽기)와 AI 도구 insert_chart·insert_image(image_base64)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { unzipSync, strFromU8 } from "fflate";
import { CHART_TYPES, chartSvg, normalizeChart, parseChartTable } from "../desktop/common/chart.js";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { sampleDocument, TINY_PNG } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { createServer } = require("../desktop/mcp/server.cjs");
const { startBridge } = require("../desktop/main/aiBridge.cjs");

const SPEC = { title: "월별 <매출> & 비용", labels: ["1월", "2월", "3월"], series: [{ name: "매출", values: [120, 150, 90] }, { name: "비용", values: [80, 100, 60] }] };

test("chartSvg: 네 종류 모두 숫자 오류(NaN) 없이 SVG를 그리고 제목의 특수문자를 막는다", () => {
  for (const type of Object.keys(CHART_TYPES)) {
    const { svg, width, height } = chartSvg({ ...SPEC, type });
    assert.match(svg, /^<svg [^>]*width="640" height="400"/);
    assert.equal(width, 640);
    assert.equal(height, 400);
    assert.doesNotMatch(svg, /NaN|undefined|Infinity/, type);
    assert.match(svg, /월별 &lt;매출&gt; &amp; 비용/);
    assert.doesNotMatch(svg, /<매출>/);
    assert.equal((svg.match(/<svg/g) || []).length, 1);
  }
  const bars = chartSvg({ ...SPEC, type: "bar" }).svg;
  assert.equal((bars.match(/<rect [^>]*stroke-width="0.6"/g) || []).length, 6 + 2, "막대 6개 + 범례 2개");
  assert.match(chartSvg({ ...SPEC, type: "pie" }).svg, /%/);
});

test("chartSvg: 음수·0·큰 값·긴 이름·한 항목도 그린다", () => {
  for (const type of ["bar", "barh", "line"]) {
    const { svg } = chartSvg({ type, labels: ["가", "나", "아주아주아주 긴 항목 이름입니다 정말로"], series: [{ values: [-5, 0, 12345678] }] });
    assert.doesNotMatch(svg, /NaN|Infinity/);
  }
  assert.doesNotMatch(chartSvg({ type: "bar", labels: ["하나"], series: [{ values: [0] }] }).svg, /NaN|Infinity/);
  assert.doesNotMatch(chartSvg({ type: "pie", labels: ["하나"], series: [{ values: [7] }] }).svg, /NaN/);
  const many = Array.from({ length: 40 }, (_, i) => `항목${i}`);
  assert.doesNotMatch(chartSvg({ type: "line", labels: many, series: [{ values: many.map((_, i) => i) }] }).svg, /NaN/);
});

test("chartSvg: 금액을 반올림하지 않고 쉼표를 찍고, 긴 항목 이름을 자르지 않는다", () => {
  const values = [160000, 123456, 87000, 1234567, 54000];
  for (const type of ["bar", "barh", "line"]) {
    const { svg } = chartSvg({ type, labels: ["감귤 5kg 선물 상자", "감귤 10kg 가정용", "한라봉 3kg", "천혜향 3kg", "귤피차 20티백"], series: [{ name: "금액(원)", values }] });
    for (const value of ["160,000", "123,456", "87,000", "1,234,567", "54,000"]) assert.ok(svg.includes(`>${value}<`), `${type} ${value}`);
    assert.doesNotMatch(svg, />\d{6,}</);
    assert.match(svg, />감귤 5kg 선물 상자</, type);
  }
  // 칸이 좁으면 낱말 사이에서 두 줄로 나눈다
  const narrow = chartSvg({ type: "bar", labels: ["감귤 5kg 선물 상자", "감귤 10kg 가정용", "한라봉 3kg", "천혜향 3kg", "귤피차 20티백", "감귤 잼 세트", "청귤 음료"], series: [{ values: [1, 2, 3, 4, 5, 6, 7] }] }).svg;
  assert.match(narrow, />감귤 5kg</); assert.match(narrow, />선물 상자</); assert.doesNotMatch(narrow, /…/);
  // 눈금 글이 그림 왼쪽 밖으로 나가지 않는다
  const { svg } = chartSvg({ type: "bar", labels: ["가"], series: [{ values: [1234567890] }] });
  const tick = svg.match(/<text x="([\d.]+)"[^>]*text-anchor="end"[^>]*>1,500,000,000</);
  assert.ok(tick && Number(tick[1]) > "1,500,000,000".length * 5);
});

test("normalizeChart: 틀린 입력은 이유를 알린다", () => {
  assert.throws(() => normalizeChart(null), /비었어요/);
  assert.throws(() => normalizeChart({ type: "radar", labels: ["a"], series: [{ values: [1] }] }), /차트 종류/);
  assert.throws(() => normalizeChart({ labels: [], series: [{ values: [] }] }), /항목 이름/);
  assert.throws(() => normalizeChart({ labels: ["a", "b"], series: [{ values: [1] }] }), /같은 수/);
  assert.throws(() => normalizeChart({ labels: ["a"], series: [{ values: ["abc"] }] }), /숫자가 아닌/);
  assert.throws(() => normalizeChart({ labels: ["a"], series: [{ values: [Infinity] }] }), /숫자가 아닌/);
  assert.throws(() => normalizeChart({ type: "pie", labels: ["a", "b"], series: [{ values: [-1, 2] }] }), /0 이상/);
  assert.throws(() => normalizeChart({ type: "pie", labels: ["a"], series: [{ values: [0] }] }), /0보다 큰/);
  assert.throws(() => normalizeChart({ labels: Array(61).fill("a"), series: [{ values: Array(61).fill(1) }] }), /60개/);
  assert.throws(() => normalizeChart({ title: "가".repeat(101), labels: ["a"], series: [{ values: [1] }] }), /제목/);
  assert.equal(normalizeChart({ labels: ["a"], series: [{ values: ["1,200"] }] }).series[0].values[0], 1200, "쉼표 든 숫자 글");
});

test("parseChartTable: 쉼표·탭, 머리 줄, 여러 묶음, 틀린 값", () => {
  assert.deepEqual(parseChartTable("1월, 120\n2월, 150"), { labels: ["1월", "2월"], series: [{ name: "", values: [120, 150] }] });
  assert.deepEqual(parseChartTable("월\t매출\t비용\n1월\t10\t5\n2월\t20\t8"), { labels: ["1월", "2월"], series: [{ name: "매출", values: [10, 20] }, { name: "비용", values: [5, 8] }] });
  assert.deepEqual(parseChartTable("항목, 값\n가, 1\n나, 2").series[0], { name: "값", values: [1, 2] });
  assert.deepEqual(parseChartTable("가, 1\n\n나, 2.5\r\n").labels, ["가", "나"]);
  assert.throws(() => parseChartTable(""), /적어 주세요/);
  assert.throws(() => parseChartTable("가"), /나눠 적어/);
  assert.throws(() => parseChartTable("항목, 값\n가, 1\n나, 하나"), /2번째 줄 '나'/);
});

const setup = ({ live = false } = {}) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kodocs-chart-")));
  const userDataDir = path.join(root, "user"), docs = path.join(root, "docs");
  fs.mkdirSync(userDataDir);
  fs.mkdirSync(docs);
  fs.writeFileSync(path.join(userDataDir, "settings.json"), JSON.stringify({ aiFolders: [docs] }));
  fs.writeFileSync(path.join(docs, "계획서.hwpx"), sampleDocument().toBytes());
  const messages = [];
  const server = createServer({ userDataDir, live, write: (message) => messages.push(message) });
  const ready = server.handle({ jsonrpc: "2.0", id: "init", method: "initialize", params: { protocolVersion: "2025-06-18" } });
  let id = 0;
  const call = async (name, args = {}) => {
    await ready;
    id += 1;
    await server.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
    const result = messages.find((message) => message.id === id).result;
    return { text: result.content[0].text, error: !!result.isError };
  };
  return { root, userDataDir, docs, call, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
};
const pictureCount = (file) => (strFromU8(unzipSync(new Uint8Array(fs.readFileSync(file)))["Contents/section0.xml"]).match(/<hp:pic\b/g) || []).length;

test("insert_image: image_base64로 그림 파일 없이 넣고, 크기·형식·인자를 검사한다", async () => {
  const env = setup();
  try {
    const base64 = Buffer.from(TINY_PNG).toString("base64");
    const done = await env.call("insert_image", { path: "계획서.hwpx", image_base64: `data:image/png;base64,${base64}`, after: 1 });
    assert.equal(done.error, false, done.text);
    const copy = path.join(env.docs, "계획서 (AI 수정).hwpx");
    assert.equal(pictureCount(copy), 1);
    assert.equal((await env.call("insert_image", { path: "계획서.hwpx", image_base64: "이건 그림이 아니에요" })).error, true);
    assert.match((await env.call("insert_image", { path: "계획서.hwpx", image_base64: Buffer.from("not an image at all").toString("base64") })).text, /PNG·JPEG·GIF·BMP/);
    assert.match((await env.call("insert_image", { path: "계획서.hwpx", image_base64: "A".repeat(14 * 1024 * 1024) })).text, /너무 커요/);
    assert.match((await env.call("insert_image", { path: "계획서.hwpx", image_base64: base64, image_path: "x.png" })).text, /하나만/);
    assert.match((await env.call("insert_image", { path: "계획서.hwpx" })).text, /image_path.*image_base64/);
    assert.equal(pictureCount(copy), 1, "거절한 부탁은 문서를 바꾸지 않는다");
  } finally { env.cleanup(); }
});

test("insert_chart (앱 없이): 입력 오류는 이유를 알리고, 앱이 없으면 앱이 필요하다고 알린다", async () => {
  const env = setup();
  try {
    const bad = await env.call("insert_chart", { path: "계획서.hwpx", labels: ["a", "b"], series: [{ values: [1] }] });
    assert.equal(bad.error, true);
    assert.match(bad.text, /같은 수/);
    const off = await env.call("insert_chart", { path: "계획서.hwpx", type: "bar", labels: ["a"], series: [{ values: [1] }] });
    assert.equal(off.error, true);
    assert.match(off.text, /wedocs/);
    assert.ok(!fs.existsSync(path.join(env.docs, "계획서 (AI 수정).hwpx")), "앱 없이는 사본도 만들지 않는다");
  } finally { env.cleanup(); }
});

test("insert_chart (앱 켜짐): 앱에 차트 정보와 자리 인자를 그대로 부탁한다", async () => {
  const env = setup({ live: true });
  const seen = [];
  const bridge = startBridge({
    userDataDir: env.userDataDir, version: "test",
    handlers: {
      ping: async () => ({ version: "test" }),
      list: async () => [{ tab: 1, path: path.join(env.docs, "계획서.hwpx"), title: "계획서.hwpx", dirty: false, active: true }],
      open: async () => ({ tab: 1, title: "계획서.hwpx" }),
      apply: async ({ command, args }) => { seen.push({ command, args }); return { text: "차트를 넣었어요.", title: "계획서.hwpx" }; },
    },
  });
  try {
    for (let i = 0; i < 50 && !fs.existsSync(path.join(env.userDataDir, "ai-session.json")); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    const done = await env.call("insert_chart", { path: "계획서.hwpx", type: "line", title: "추이", labels: ["1월", "2월"], series: [{ name: "매출", values: [1, 2] }], after: 1, width_mm: 120 });
    assert.equal(done.error, false, done.text);
    assert.match(done.text, /바로 고쳤어요/);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].command, "insert_chart");
    assert.equal(seen[0].args.type, "line");
    assert.equal(seen[0].args.after, 1);
    assert.equal(seen[0].args.width_mm, 120);
    assert.deepEqual(seen[0].args.labels, ["1월", "2월"]);
  } finally { bridge.stop(); env.cleanup(); }
});
