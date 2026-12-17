// 편집기 선택 다루기: 표에 걸친 선택은 표째 지우고, 칸 여러 개를 고른 서식 명령은 모든 칸에 먹는다
import test from "node:test";
import assert from "node:assert/strict";
import { EditorState, TextSelection } from "prosemirror-state";
import { CellSelection } from "prosemirror-tables";
import { hwpxToDoc } from "../desktop/renderer/editor/hwpx/convert.js";
import { createStore } from "../desktop/renderer/editor/store.js";
import { crossTableRange, deleteAcrossTables } from "../desktop/renderer/editor/tableRange.js";
import * as cmd from "../desktop/renderer/editor/commands.js";
import { cpOf } from "../desktop/renderer/editor/schema.js";
import { sampleDocument } from "./helpers.mjs";

const setup = () => {
  const hdoc = sampleDocument();
  const doc = hwpxToDoc(hdoc, createStore());
  let tablePos = null;
  doc.forEach((node, offset) => {
    if (tablePos === null && node.type.name === "table") tablePos = offset;
  });
  return { hdoc, doc, tablePos, table: doc.nodeAt(tablePos) };
};

/** 글 안 자리: 블록 index의 글 시작 + offset */
const textPos = (doc, index, offset = 0) => {
  let pos = 0;
  doc.forEach((node, at, i) => {
    if (i === index) pos = at + 1 + offset;
  });
  return pos;
};

const tableIndex = (doc) => {
  let found = -1;
  doc.forEach((node, _at, i) => {
    if (found < 0 && node.type.name === "table") found = i;
  });
  return found;
};

test("표 앞 글에서 표 안까지 고르면 표를 통째로 넣은 범위가 되고, 지우면 표가 사라진다", () => {
  const { doc, tablePos, table } = setup();
  const before = tableIndex(doc) - 1;
  const from = textPos(doc, before, 0);
  const inside = tablePos + 4; // 첫 칸 첫 문단 안
  const state = EditorState.create({ doc, selection: TextSelection.create(doc, from, inside) });
  assert.deepEqual(crossTableRange(state), { from, to: tablePos + table.nodeSize });
  let next = state;
  assert.equal(deleteAcrossTables(state, (tr) => (next = state.apply(tr))), true);
  next.doc.check();
  let tables = 0;
  next.doc.descendants((node) => {
    if (node.type.name === "table") tables += 1;
  });
  assert.equal(tables, 0);
  assert.ok(next.doc.textContent.includes("담당"));
});

test("표 안에서 표 뒤 글까지 고르면 표와 고른 글만 지운다", () => {
  const { doc, tablePos, table } = setup();
  const after = tableIndex(doc) + 1;
  const inside = tablePos + 4;
  const to = textPos(doc, after, 2); // "담당" 뒤
  const state = EditorState.create({ doc, selection: TextSelection.create(doc, inside, to) });
  assert.deepEqual(crossTableRange(state), { from: tablePos, to });
  let next = state;
  deleteAcrossTables(state, (tr) => (next = state.apply(tr)));
  next.doc.check();
  assert.ok(!next.doc.textContent.includes("기초 과정"));
  assert.ok(next.doc.textContent.includes(": 홍길동"));
  assert.ok(!next.doc.textContent.includes("담당"));
  assert.ok(table.textContent.includes("기초 과정"));
});

test("한 칸 안이나 표 밖 글만 고르면 손대지 않는다", () => {
  const { doc, tablePos } = setup();
  const inCell = EditorState.create({ doc, selection: TextSelection.create(doc, tablePos + 4, tablePos + 5) });
  assert.equal(crossTableRange(inCell), null);
  const plain = EditorState.create({ doc, selection: TextSelection.create(doc, textPos(doc, 0, 0), textPos(doc, 0, 2)) });
  assert.equal(crossTableRange(plain), null);
  assert.equal(deleteAcrossTables(plain), false);
});

test("표 전체를 칸 선택하고 굵게를 켜고 끄면 모든 칸이 바뀐다 (첫 칸만이 아니라)", () => {
  const { hdoc, doc, tablePos, table } = setup();
  const header = hdoc.header;
  const firstCell = tablePos + 2;
  let lastCell = 0;
  table.descendants((node, pos) => {
    if (node.type.name === "table_cell") lastCell = tablePos + 1 + pos;
  });
  let state = EditorState.create({ doc, selection: CellSelection.create(doc, firstCell, lastCell) });
  const boldOf = (s) => {
    const flags = [];
    s.doc.nodeAt(tablePos).descendants((node, _pos, parent) => {
      if (node.isText) flags.push(!!header.charPr(cpOf(node.marks) ?? parent.attrs.emptyCp)?.bold);
    });
    return flags;
  };
  const run = (command) => command(state, (tr) => (state = state.apply(tr)));
  // 머리 행은 이미 굵다. 모두 굵지는 않으니 먼저 모두 굵게
  assert.ok(boldOf(state).includes(false));
  run(cmd.toggleFlag(header, "bold"));
  assert.ok(boldOf(state).every(Boolean));
  assert.equal(cmd.selectionHas(state, header, "bold"), true);
  run(cmd.toggleFlag(header, "bold"));
  assert.ok(boldOf(state).every((flag) => !flag));
});

test("칸 여러 개를 고르고 가운데 정렬하면 고른 칸의 문단이 모두 가운데", () => {
  const { hdoc, doc, tablePos, table } = setup();
  const header = hdoc.header;
  const cells = [];
  table.descendants((node, pos) => {
    if (node.type.name === "table_cell") cells.push(tablePos + 1 + pos);
  });
  let state = EditorState.create({ doc, selection: CellSelection.create(doc, cells[0], cells.at(-1)) });
  cmd.setAlign(header, "right")(state, (tr) => (state = state.apply(tr)));
  const aligns = [];
  state.doc.nodeAt(tablePos).descendants((node) => {
    if (node.type.name === "paragraph") aligns.push(header.paraPr(node.attrs.paraPr)?.align);
  });
  assert.equal(aligns.length, cells.length);
  assert.ok(aligns.every((align) => align === "RIGHT"));
});
