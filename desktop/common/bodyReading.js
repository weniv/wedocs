import { OpError } from "./commands.js";

export const MAX_BODY_READ_CHARS = 18000;

const integer = (value, name, minimum, maximum = Number.MAX_SAFE_INTEGER) => {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw new OpError(`${name}에 ${minimum}~${maximum} 사이 정수를 주세요.`);
  return value;
};

/** Cursor는 from/to로 선택하고 빈 문단을 묶은 표시 문자열의 UTF-16 위치다. */
export const prepareBodyReading = args => {
  const from = integer(args.from === undefined ? 1 : args.from, "from", 1);
  const to = args.to === undefined ? null : integer(args.to, "to", 1);
  if (to !== null && to < from) throw new OpError("to는 from 이상의 문서 블록 번호로 주세요.");
  return { from, to, fromProvided: args.from !== undefined, offset: integer(args.offset === undefined ? 0 : args.offset, "offset", 0),
    maxChars: integer(args.max_chars === undefined ? MAX_BODY_READ_CHARS : args.max_chars, "max_chars", 256, MAX_BODY_READ_CHARS) };
};

/** 블록 머리와 표 안쪽 줄을 유지하고, 같은 모양의 빈 문단만 세 개부터 묶는다. */
const readingBlocks = text => {
  if (!text) return [];
  const blocks = [];
  for (const line of String(text).split("\n")) {
    const head = line.match(/^\[(\d+)\] /);
    if (head || !blocks.length) blocks.push({ index: head ? Number(head[1]) : null, lines: [line] });
    else blocks.at(-1).lines.push(line);
  }
  const empty = block => block.lines.length === 1 ? block.lines[0].match(/^\[\d+\] ((?:\(.*\) )?)\(빈 문단\)$/)?.[1] ?? null : null;
  const merged = [];
  for (let i = 0; i < blocks.length;) {
    const label = empty(blocks[i]); let j = i + 1;
    if (label !== null) while (j < blocks.length && empty(blocks[j]) === label && blocks[j].index === blocks[j - 1].index + 1) j++;
    if (label !== null && j - i >= 3) merged.push({ last: blocks[j - 1].index, text: `[${blocks[i].index}~${blocks[j - 1].index}] ${label}(빈 문단 ${j - i}개)` });
    else for (let k = i; k < j; k++) merged.push({ last: blocks[k].index, text: blocks[k].lines.join("\n") });
    i = j;
  }
  return merged;
};

const emptyReading = ({ from, total }) => total !== null && from > total ? `블록 ${from}이(가) 없어요 (전체 ${total}블록).` : "(읽을 블록이 없어요)";

/** 이미 만들어진 표시 문자열을 읽는다. 문서 변경이나 저장은 하지 않는다. */
const bodyPage = (text, { offset, maxChars }) => {
  if (offset > text.length) throw new OpError(`offset은 전체 본문 글 길이 ${text.length} 이하여야 해요. 문서나 읽기 조건을 바꿨으면 offset: 0에서 다시 읽어 주세요.`);
  const high = code => code >= 0xd800 && code <= 0xdbff, low = code => code >= 0xdc00 && code <= 0xdfff;
  if (offset > 0 && high(text.charCodeAt(offset - 1)) && low(text.charCodeAt(offset))) {
    throw new OpError("offset이 글자 중간이에요. 이전 응답의 next_offset을 그대로 쓰거나 offset: 0에서 다시 읽어 주세요.");
  }
  let end = Math.min(offset + maxChars, text.length);
  if (high(text.charCodeAt(end - 1)) && low(text.charCodeAt(end))) end--;
  return { text: text.slice(offset, end), offset, nextOffset: end < text.length ? end : null, totalChars: text.length, maxChars };
};

const formatBodyPage = (page, { from, to, fromProvided }) => {
  const meta = `※ 본문 읽기: from=${from}, to=${to ?? "null"}, offset=${page.offset}, next_offset=${page.nextOffset ?? "null"}, 전체 길이=${page.totalChars}. to=null은 문서 끝까지예요. max_chars는 본문 길이 예산이고 이 안내는 별도예요. 문서나 읽기 조건을 바꿨으면 offset: 0에서 다시 읽어 주세요.`;
  const next = page.nextOffset === null ? "본문을 끝까지 읽었어요." : `이어서 읽기: 같은 path에 ${JSON.stringify({ ...(fromProvided ? { from } : {}), ...(to === null ? {} : { to }), offset: page.nextOffset, max_chars: page.maxChars })}을 주세요.`;
  return `${page.text}\n${meta}\n${next}`;
};

/** 기본 읽기는 블록 경계에서 멈춘다. 첫 블록 하나가 너무 길거나 offset을
 * 명시하면 같은 from/to 범위 전체를 문자 cursor로 이어 읽는다. 메타는 별도다. */
export const shapeReading = (text, { from = 1, to = null, fromProvided = true, total = null, maxChars = MAX_BODY_READ_CHARS, offset } = {}) => {
  const blocks = readingBlocks(text), empty = emptyReading({ from, total });
  if (offset !== undefined || blocks[0]?.text.length > maxChars) {
    return formatBodyPage(bodyPage(blocks.length ? blocks.map(block => block.text).join("\n") : empty, { offset: offset ?? 0, maxChars }), { from, to, fromProvided });
  }
  if (!blocks.length) return empty;
  const out = []; let size = 0, last = null;
  for (const block of blocks) {
    if (out.length && size + block.text.length + 1 > maxChars) break;
    out.push(block.text); size += block.text.length + 1; last = block.last ?? last;
  }
  const shown = out.join("\n");
  return out.length < blocks.length && last !== null ? `${shown}\n… 길어서 블록 ${from}~${last}까지만 보여요${total !== null ? ` (전체 ${total}블록)` : ""}. 이어서 읽으려면 from: ${last + 1}을 주세요.` : shown;
};
