// AI 편집 명령 목록. 이름 → (문서, 인자) → { text, edit }
// MCP 서버(파일에 실행)와 앱 화면(열린 문서에 바로 실행)이 같은 목록을 쓴다. 그래서 어디서 실행해도 결과 글이 같다.
// 형식(HWPX·DOCX)마다 편집 명령(ops)은 따로 있고, 명령 이름·인자·결과 글은 여기서 하나로 맞춘다.
import { formatTableReading } from "./tableReading.js";
import { MAX_BODY_READ_CHARS, prepareBodyReading, shapeReading } from "./bodyReading.js";
import { assertXmlCommandInput } from "./xmlText.js";
import { sliceTextContext } from "./textSearch.js";
import { describePicture } from "./pictures.js";
import { CHECK_STYLES, checkOutline, describeFindings } from "./docRules.js";
import { DESIGN_KINDS, insertDesign } from "./design.js";
export { shapeReading } from "./bodyReading.js";

/** 명령이 거절한 부탁 (블록 번호 틀림 등). AI에게 그대로 알린다 */
export class OpError extends Error {}

/** 모든 입력 대상을 먼저 확정한다. 뒤 항목이 잘못돼도 앞 칸이 일부 바뀌지 않게 한다. */
export const prepareFieldValues = (fields, values) => {
  if (!values || typeof values !== "object" || Array.isArray(values) || !Object.keys(values).length) {
    throw new OpError("values에 { 누름틀 이름 또는 안내문: 넣을 글 }을 주세요.");
  }
  const requests = [];
  const missing = [];
  const selected = new Set();
  for (const [key, value] of Object.entries(values)) {
    if (typeof value !== "string") throw new OpError(`누름틀 '${key}'에 넣을 값은 글자열로 주세요.`);
    let matches = [];
    if (/^#\d+$/.test(key)) {
      const field = fields[Number(key.slice(1)) - 1];
      if (field) matches = [field];
    } else if (key.trim()) {
      for (const match of [
        (field) => field.name && field.name === key,
        (field) => field.tag && field.tag === key,
        (field) => field.direction && field.direction === key,
        (field) => field.direction && field.direction.includes(key),
      ]) {
        matches = fields.filter(match);
        if (matches.length) break;
      }
    }
    if (!matches.length) { missing.push(key); continue; }
    if (matches.length > 1) throw new OpError(`누름틀 '${key}'이(가) 여러 개예요. list_fields의 '#번호'로 한 칸을 지정해 주세요.`);
    const field = matches[0];
    if (selected.has(field)) throw new OpError(`같은 누름틀을 두 번 지정했어요 ('${key}'). 한 칸에는 값 하나만 주세요.`);
    selected.add(field);
    requests.push({ key, value, field });
  }
  if (missing.length) throw new OpError(`누름틀을 찾지 못했어요: ${missing.join(", ")}. list_fields로 목록을 확인해 주세요. 요청한 칸은 모두 그대로 두었어요.`);
  return requests;
};

/** base64 → 바이트 (Node·브라우저 함께) */
const base64ToBytes = (text) => {
  const binary = atob(String(text));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

/**
 * read_document 한 번에 돌려줄 글 길이. AI 앱이 도구 결과를 받는 한도(Claude Code는 기본 25,000토큰)를 넘지 않게
 * 한글 기준으로 넉넉히 잡는다. 넘으면 블록 경계에서 자르고 이어 읽을 from을 알린다.
 */
export const READ_LIMIT = MAX_BODY_READ_CHARS;

/** 읽은 글에서 칸 글이 잘렸거나(…) 안쪽 표가 든 표 번호들 */
export const clippedTables = (text) => {
  const found = new Set();
  let current = null;
  for (const line of String(text).split("\n")) {
    const head = line.match(/^(?:\[\d+\] |\s+)표 (\d+) \(/);
    if (head) {
      current = Number(head[1]);
      continue;
    }
    if (current !== null && /^\s+\(\d+,\d+\)/.test(line) && (/…(?: \||$)/.test(line) || line.includes("[안쪽 표 "))) found.add(current);
    else if (/^\[\d+/.test(line)) current = null;
  }
  return [...found];
};

/** 바뀐 문단을 몇 개 보여 준다 (바꾼 자리 앞뒤로) */
const changedLines = (changed = [], replacement = "") => {
  if (!changed.length) return "";
  const lines = changed.slice(0, 3).map((item) => {
    const start = Math.max(0, item.at - 30);
    const end = Math.min(item.text.length, item.at + replacement.length + 30);
    const excerpt = `${start > 0 ? "…" : ""}${sliceTextContext(item.text, start, end)}${end < item.text.length ? "…" : ""}`.replace(/\n/g, "⏎");
    return `- 블록 ${item.block}${item.where ? ` ${item.where}` : ""}: ${excerpt || "(빈 문단)"}`;
  });
  return `\n바뀐 글:\n${lines.join("\n")}${changed.length > 3 ? `\n… 외 문단 ${changed.length - 3}개` : ""}`;
};

const blocksLabel = (blocks = []) => (blocks.length ? ` (블록 ${blocks.slice(0, 12).join(", ")}${blocks.length > 12 ? " …" : ""})` : "");

/**
 * 형식의 편집 명령으로 명령 목록을 만든다.
 * @param {object} ops readDocument, documentInfo, findText, listFields, replaceText … (hwpx/ops.js와 같은 이름·인자)
 */
export const createCommands = (ops) => {
  /** 읽기 명령: 문서를 바꾸지 않는다 */
  const READ_COMMANDS = {
    read_document: (doc, args) => {
      if (args.table !== undefined && args.table !== null) {
        return formatTableReading(ops.readTablePage(doc, args), args);
      }
      if (["row_from", "row_to"].some(key => args[key] !== undefined)) throw new OpError("row_from·row_to는 table과 함께 주세요. 문서 블록은 from·to로 골라요.");
      const range = prepareBodyReading(args);
      const text = shapeReading(ops.readDocument(doc, { from: range.from, to: range.to ?? Infinity, maxChars: Infinity }),
        { ...range, offset: args.offset !== undefined || args.max_chars !== undefined ? range.offset : undefined, total: ops.listBlocks ? ops.listBlocks(doc).length : null });
      const clipped = clippedTables(text);
      return clipped.length ? `${text}\n※ 칸 글이 길어 잘렸거나 안쪽 표가 있는 표: ${clipped.map((n) => `표 ${n}`).join(", ")}. read_document에 table: 번호를 주면 칸 글 전체를 읽어요 (안쪽 표는 '1-1'처럼 주면 그 표만 읽고, set_table_cells·insert_table_rows에도 같은 번호를 써요).` : text;
    },
    document_info: (doc) => ops.documentInfo(doc),
    check_document: (doc, args) => {
      const style = args.style ?? "general";
      if (!Object.hasOwn(CHECK_STYLES, style)) throw new OpError(`style은 ${Object.keys(CHECK_STYLES).join("·")} 중 하나로 주세요.`);
      return describeFindings(checkOutline(ops.documentOutline(doc), { style }), { style });
    },
    /** 화면의 '넣을 자리' 고르기용 블록 목록 (AI 도구로는 내놓지 않는다. AI는 read_document를 쓴다) */
    list_places: (doc) => JSON.stringify(ops.documentOutline(doc).flatMap((item, index, all) => {
      if (all.findIndex((other) => other.block === item.block) !== index) return [];
      const text = (item.kind === "table" ? item.cells.find((cell) => cell.text.trim())?.text ?? "" : item.text).replace(/\s+/g, " ").trim();
      return text ? [{ block: item.block, text: `${item.kind === "table" ? "표: " : ""}${[...text].slice(0, 40).join("")}${[...text].length > 40 ? "…" : ""}` }] : [];
    })),
    list_pictures: (doc) => {
      const pictures = ops.listPictures(doc);
      if (!pictures.length) return "이 문서에는 그림이 없어요.";
      return [`그림 ${pictures.length}개 (문서 차례대로 번호):`, ...pictures.map((info, index) => describePicture(index + 1, info))].join("\n");
    },
    find_text: (doc, args) => {
      const results = ops.findText(doc, args.query, { limit: args.limit ?? 50 });
      if (!results.length) return `'${args.query}'을(를) 찾지 못했어요.`;
      return results.map((item) => `[${item.block}]${item.where ? ` ${item.where}` : ""} …${item.before}【${item.match}】${item.after}…`).join("\n");
    },
    list_fields: (doc, args) => {
      for (const key of ["from", "to"]) {
        if (args[key] !== undefined && (!Number.isSafeInteger(args[key]) || args[key] < 1)) throw new OpError(`${key}에 1 이상의 필드 번호를 주세요.`);
      }
      if (args.from !== undefined && args.to !== undefined && args.to < args.from) throw new OpError("to는 from 이상의 필드 번호로 주세요.");
      const fields = ops.listFields(doc);
      if (!fields.length) return "이 문서에는 누름틀(필드)이 없어요.";
      const from = args.from ?? 1, to = Math.min(args.to ?? fields.length, fields.length);
      if (from > fields.length) return `필드 #${from}이(가) 없어요 (전체 ${fields.length}개).`;
      let shortened = false;
      const clip = (value, limit) => {
        const text = String(value).replace(/\r\n|\r|\n/g, "⏎");
        if (text.length <= limit) return text;
        shortened = true;
        const end = /[\uD800-\uDBFF]/.test(text[limit - 1]) ? limit - 1 : limit;
        return `${text.slice(0, end)}…`;
      };
      const lines = [];
      let size = 0, last = from - 1;
      for (let index = from - 1; index < to; index += 1) {
        const field = fields[index];
        const line = `#${index + 1} [${field.block}]${field.where ? ` ${clip(field.where, 512)}` : ""} ${field.name ? `이름 '${clip(field.name, 2000)}' ` : ""}${field.direction ? `안내 '${clip(field.direction, 4000)}' ` : ""}= ${field.text ? `'${clip(field.text, 8000)}'` : "(비었음)"}${field.readOnly ? ` (${clip(field.type || "필드", 64)} · 읽기 전용: ${clip(field.readOnlyReason || "fill_fields로 입력할 수 없어요", 512)})` : ""}`;
        if (lines.length && size + line.length + 1 > READ_LIMIT - 256) break;
        lines.push(line); size += line.length + 1; last = index + 1;
      }
      if (last < fields.length) lines.push(`… 필드 #${from}~#${last}까지만 보여요 (전체 ${fields.length}개). 이어서 읽으려면 list_fields에 from: ${last + 1}을 주세요.`);
      if (shortened) lines.push("※ 긴 이름·안내·현재 글은 일부만 보여요. 필드는 #번호로 지정하고, 전체 본문은 read_document로 나눠 읽어 주세요.");
      return lines.join("\n");
    },
  };

  /** 고치기 명령: 문서를 바꾸고 무엇을 했는지 글로 돌려준다 */
  const EDIT_COMMANDS = {
    replace_text: (doc, args) => {
      const result = ops.replaceText(doc, { find: args.find, replace: args.replace ?? "", all: !!args.all, block: args.block, matchCase: !!args.match_case });
      return `${result.count}곳을 바꿨어요${blocksLabel(result.blocks)}.${changedLines(result.changed, String(args.replace ?? ""))}`;
    },
    set_paragraph_text: (doc, args) => {
      ops.setParagraphText(doc, { block: args.block, text: args.text ?? "" });
      return `블록 ${args.block}의 글을 바꿨어요.`;
    },
    insert_content: (doc, args) => {
      const result = ops.insertContent(doc, { after: args.after, before: args.before, markdown: args.markdown, like: args.like, plain: !!args.plain });
      return `문단 ${result.count}개를 넣었어요${blocksLabel(result.blocks)}.`;
    },
    delete_blocks: (doc, args) => {
      const result = ops.deleteBlocks(doc, { from: args.from, to: args.to ?? args.from });
      return `블록 ${result.count}개를 지웠어요. 뒤 블록 번호가 앞당겨졌으니 다시 읽어 주세요.`;
    },
    set_table_cells: (doc, args) => {
      const result = ops.setTableCells(doc, { table: args.table, cells: args.cells });
      return `표 ${args.table}의 칸 ${result.count}개를 고쳤어요.${result.notes?.length ? `\n${result.notes.join("\n")}` : ""}`;
    },
    format_table: (doc, args) => {
      const result = ops.formatTable(doc, { table: args.table, format: args.format });
      return `표 ${args.table}의 칸 ${result.count}개 서식을 바꿨어요.`;
    },
    insert_table_rows: (doc, args) => {
      const result = ops.insertTableRows(doc, { table: args.table, after_row: args.after_row, rows: args.rows || [], count: args.count });
      return `표 ${args.table}에 행 ${result.count}개를 넣었어요.`;
    },
    delete_table_rows: (doc, args) => {
      const result = ops.deleteTableRows(doc, { table: args.table, from: args.from, to: args.to ?? args.from });
      return `표 ${args.table}의 행 ${result.count}개를 지웠어요.`;
    },
    insert_table: (doc, args) => {
      const result = ops.insertTable(doc, { after: args.after, rows: args.rows, header: args.header !== false, widths: args.widths });
      return `표 ${result.table}을(를) 넣었어요 (블록 ${result.blocks.join(", ")}).`;
    },
    insert_design: (doc, args) => {
      const result = insertDesign(ops, doc, args);
      return `'${DESIGN_KINDS[args.kind]}' 조각을 넣었어요 (블록 ${result.blocks.join(", ")}, 표 ${result.table}).`;
    },
    insert_image: (doc, args) => {
      const data = typeof args.data === "string" ? base64ToBytes(args.data) : args.data;
      const { after, width_mm, align, table, row, col, near_text, wrap, x_mm, y_mm } = args;
      const result = ops.insertImage(doc, { after, data, width_mm, align, table, row, col, near_text, wrap, x_mm, y_mm });
      const where = table !== undefined ? `표 ${table} 칸(${row},${col})` : near_text !== undefined ? `'${near_text}' 자리` : "";
      const how = wrap === "front" ? ", 글 앞으로" : wrap === "behind" ? ", 글 뒤로" : "";
      return `그림을 넣었어요 (${where ? `${where}, ` : ""}블록 ${result.blocks.join(", ")}${how}${result.picture ? `, 그림 ${result.picture}번` : ""}).${result.notes?.length ? `\n${result.notes.join("\n")}` : ""}`;
    },
    set_picture: (doc, args) => {
      const result = ops.setPicture(doc, args);
      return `그림 ${args.picture}을(를) 고쳤어요 (${describePicture(args.picture, result.info).replace(/^그림 \d+: /, "")}).`;
    },
    delete_picture: (doc, args) => {
      const result = ops.deletePicture(doc, { picture: args.picture });
      return `그림 ${args.picture}을(를) 지웠어요${result.removedParagraph ? " (그림만 있던 문단도 함께)" : ""}. 뒤 그림 번호와 블록 번호가 바뀌었을 수 있으니 다시 확인해 주세요.`;
    },
    fill_fields: (doc, args) => {
      const result = ops.fillFields(doc, { values: args.values });
      return `누름틀 ${result.count}개를 채웠어요${blocksLabel(result.blocks)}.${result.missing.length ? ` 찾지 못한 것: ${result.missing.join(", ")}` : ""}`;
    },
    format_text: (doc, args) => {
      const { find, all, block, bold, italic, underline, strike, color, size, font } = args;
      const result = ops.formatText(doc, { find, all: !!all, block, bold, italic, underline, strike, color, size, font });
      return `${result.count}곳의 글자 모양을 바꿨어요${blocksLabel(result.blocks)}.`;
    },
    format_paragraphs: (doc, args) => {
      const result = ops.formatParagraphs(doc, args);
      return `문단 ${result.count}개의 모양을 바꿨어요${blocksLabel(result.blocks)}.`;
    },
  };

  const isReadCommand = (name) => Object.hasOwn(READ_COMMANDS, name);
  const isEditCommand = (name) => Object.hasOwn(EDIT_COMMANDS, name);

  /** 명령 하나 실행 */
  const runCommand = (doc, name, args = {}) => {
    if (isReadCommand(name)) return { text: READ_COMMANDS[name](doc, args), edited: false };
    if (isEditCommand(name)) {
      assertXmlCommandInput(name, args, OpError);
      return { text: EDIT_COMMANDS[name](doc, args), edited: true };
    }
    throw new OpError(`알 수 없는 명령: ${name}`);
  };

  return { READ_COMMANDS, EDIT_COMMANDS, isReadCommand, isEditCommand, runCommand };
};
