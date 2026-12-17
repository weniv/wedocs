import { OpError } from "./commands.js";

export const MAX_TABLE_READ_CHARS = 18000;
export const TABLE_READ_OPTIONS = ["offset", "max_chars", "row_from", "row_to"];

const integer = (value, name, minimum, maximum = Number.MAX_SAFE_INTEGER) => {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new OpError(`${name}에 ${minimum}~${maximum} 사이 정수를 주세요.`);
  }
  return value;
};

/** from/to는 문서 블록이다. 이 범위는 선택한 표의 물리 행만 가리킨다. */
export const prepareTableReading = (args, rowCount) => {
  const offset = integer(args.offset === undefined ? 0 : args.offset, "offset", 0);
  const maxChars = integer(args.max_chars === undefined ? MAX_TABLE_READ_CHARS : args.max_chars, "max_chars", 256, MAX_TABLE_READ_CHARS);
  const rowFrom = integer(args.row_from === undefined ? 1 : args.row_from, "row_from", 1);
  const requestedTo = args.row_to === undefined ? null : integer(args.row_to, "row_to", 1);
  if (requestedTo !== null && requestedTo < rowFrom) throw new OpError("row_to는 row_from 이상의 표 행 번호로 주세요.");
  if (rowFrom > rowCount && (rowCount > 0 || args.row_from !== undefined || args.row_to !== undefined)) {
    throw new OpError(`row_from은 표의 전체 ${rowCount}행 안에서 골라 주세요.`);
  }
  return { offset, maxChars, rowFrom, rowTo: Math.min(requestedTo ?? rowCount, rowCount), rowCount };
};

/** 합친 칸은 고른 행과 겹치면 원래 시작 좌표로 한 번 읽는다. */
export const tableCellInRows = (cell, { rowFrom, rowTo }) => cell.row + 1 <= rowTo && cell.row + cell.rowSpan >= rowFrom;

/** 긴 칸 안의 줄을 split 배열로 모두 복제하지 않는다. */
export function* tableParagraphLines(text) {
  let start = 0, end;
  while ((end = text.indexOf("\n", start)) >= 0) {
    yield text.slice(start, end);
    start = end + 1;
  }
  yield text.slice(start);
}

/**
 * 전체 길이는 끝까지 순회해 센다. 전체 표 문자열은 만들지 않고 요청 구간과
 * surrogate 경계 확인용 두 글자만 보관한다. 원래 문단/표 모델의 메모리와는 별도다.
 */
export const collectTableReading = (lines, { offset, maxChars }) => {
  const collectFrom = Math.max(0, offset - 1), collectTo = offset + maxChars + 1;
  const chunks = [];
  let totalChars = 0, bufferedChars = 0, lineCount = 0;
  const append = (piece) => {
    const from = Math.max(0, collectFrom - totalChars), to = Math.min(piece.length, collectTo - totalChars);
    if (to > from) {
      const kept = piece.slice(from, to);
      chunks.push(kept);
      bufferedChars += kept.length;
    }
    totalChars += piece.length;
  };
  for (const line of lines) {
    if (lineCount++) append("\n");
    append(String(line));
  }
  if (offset > totalChars) throw new OpError(`offset은 전체 표 글 길이 ${totalChars} 이하여야 해요. 문서를 고쳤으면 offset: 0에서 다시 읽어 주세요.`);
  const collected = chunks.join(""), start = offset - collectFrom;
  const high = (value) => value >= 0xd800 && value <= 0xdbff;
  const low = (value) => value >= 0xdc00 && value <= 0xdfff;
  if (offset > 0 && high(collected.charCodeAt(start - 1)) && low(collected.charCodeAt(start))) {
    throw new OpError("offset이 글자 중간이에요. 이전 응답의 next_offset을 그대로 쓰거나 offset: 0에서 다시 읽어 주세요.");
  }
  let end = Math.min(start + maxChars, collected.length);
  if (high(collected.charCodeAt(end - 1)) && low(collected.charCodeAt(end))) end -= 1;
  const text = collected.slice(start, end), next = offset + text.length;
  return { text, offset, maxChars, totalChars, nextOffset: next < totalChars ? next : null, bufferedChars, scannedLines: lineCount };
};

/** 18k는 본문 예산이다. 재요청 안내는 별도로 붙여도 MCP의 24k 상한 안이다. */
export const formatTableReading = (page, args) => {
  if (page.nextOffset === null && !TABLE_READ_OPTIONS.some(key => args[key] !== undefined)) return page.text;
  const meta = `※ 표 읽기: table=${JSON.stringify(page.table)}, row_from=${page.rowFrom}, row_to=${page.rowTo}, offset=${page.offset}, next_offset=${page.nextOffset ?? "null"}, 전체 길이=${page.totalChars}. max_chars는 본문 길이 예산이고 이 안내는 별도예요. 문서를 고쳤으면 offset: 0에서 다시 읽어 주세요.`;
  const next = page.nextOffset === null ? "표를 끝까지 읽었어요." : `이어서 읽기: 같은 path에 ${JSON.stringify({ table: page.table, row_from: page.rowFrom, row_to: page.rowTo, ...(args.include_format ? { include_format: true } : {}), offset: page.nextOffset, max_chars: page.maxChars })}을 주세요.`;
  return `${page.text}\n${meta}\n${next}`;
};
