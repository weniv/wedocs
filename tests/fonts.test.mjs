// 앱에 넣은 글꼴: 파일·라이선스·글꼴 이름이 서로 맞는다
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FACES, fontFaceCss } from "../desktop/renderer/lib/fonts.js";
import { fontStack } from "../desktop/renderer/editor/styles.js";
import { HwpxDocument } from "../desktop/hwpx/package.js";
import { sampleDocument } from "./helpers.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fontDir = path.join(root, "desktop/fonts");
const PICKABLE = ["나눔명조", "리디바탕", "나눔스퀘어 네오", "페이퍼로지", "나눔손글씨 펜", "D2Coding"];

test("앱 글꼴: desktop/fonts의 파일과 @font-face 목록이 맞고, 글꼴마다 라이선스가 있다", () => {
  const files = new Set(FACES.map((face) => face.file));
  assert.deepEqual([...files].sort(), fs.readdirSync(fontDir).sort());
  const notices = fs.readFileSync(path.join(root, "scripts/third-party-notices.mjs"), "utf8");
  for (const license of notices.match(/"[\w-]+-LICENSE\.txt"/g).map((name) => JSON.parse(name))) assert.ok(fs.existsSync(path.join(root, "desktop/licenses", license)), license);
  for (const name of ["NanumMyeongjo", "RIDIBatang", "NanumSquareNeo", "Paperlogy", "NanumPen", "D2Coding"]) assert.ok(notices.includes(`"${name}-LICENSE.txt"`), name);
  const css = fontFaceCss();
  assert.match(css, /font-family:"리디바탕";src:url\("app-fonts\/RIDIBatang\.otf"\) format\("opentype"\)/);
  assert.match(css, /font-family:"NanumMyeongjo";src:url\("app-fonts\/NanumMyeongjo-Bold\.ttf"\) format\("truetype"\);font-weight:700/);
});

test("앱 글꼴: 글꼴 목록의 이름과 문서가 쓰는 영문 이름이 모두 앱 글꼴로 그려진다", () => {
  const families = new Set(FACES.map((face) => face.family));
  const toolbar = fs.readFileSync(path.join(root, "desktop/renderer/components/Toolbar.jsx"), "utf8").match(/const COMMON_FONTS = \[([^\]]+)\]/)[1];
  for (const name of PICKABLE) assert.ok(toolbar.includes(`"${name}"`), `도구 막대 글꼴 목록에 ${name}`);
  for (const name of [...PICKABLE, "NanumMyeongjo", "RIDIBatang", "NanumSquare Neo", "Paperlogy", "페이퍼로지 7 Bold", "Nanum Pen"]) {
    const first = fontStack(name, name).split(", ")[0].slice(1, -1);
    assert.ok(families.has(first), `${name} → ${first}`);
  }
  assert.match(fontStack("페이퍼로지", "페이퍼로지"), /^"페이퍼로지", "Paperlogy", "KodocsSans"/);
  assert.match(fontStack("리디바탕", null), /"KodocsSerif"/);
});

test("앱 글꼴: 글꼴 목록에서 고른 이름은 HWPX에 그 이름 그대로 저장된다", () => {
  const doc = HwpxDocument.load(sampleDocument("본문").toBytes());
  const ids = doc.header.ensureFont("페이퍼로지");
  const reopened = HwpxDocument.load(doc.toBytes());
  assert.equal(reopened.header.fontFace("HANGUL", ids.hangul), "페이퍼로지");
  assert.equal(reopened.header.fontFace("LATIN", ids.latin), "페이퍼로지");
});
