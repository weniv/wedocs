// 글을 찾지 못했거나 여러 곳에서 찾았을 때 AI에게 줄 도움말 (replace_text·format_text, 형식 공용).
// AI는 read_document로 읽은 글을 find에 그대로 주곤 하는데, 읽은 글의 " / "(칸 안 문단 사이)·"⏎"(줄 바꿈)나 띄어쓰기가
// 실제 글과 달라 찾지 못하는 일이 잦다. 그럴 때 실제 글을 찾아 알려 주고, 여러 곳이면 자리마다 앞뒤 글을 보여 준다.

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);
const placeOf = (item) => `블록 ${item.block}${item.where ? ` ${item.where}` : ""}`;

/**
 * 띄어쓰기를 무시하고 찾은 실제 글들 (서로 다른 것만, 몇 개까지)
 * @param {string} needle
 * @param {Array<{ block: number, where: string, text: string }>} paragraphs
 */
const looseMatches = (needle, paragraphs, limit = 5) => {
  const key = needle.replace(/\s+/g, "").toLowerCase();
  if (!key) return [];
  const found = [];
  for (const item of paragraphs) {
    // 공백을 뺀 글자 → 원래 자리
    const positions = [];
    let squeezed = "";
    for (let i = 0; i < item.text.length; i += 1) {
      if (/\s/.test(item.text[i])) continue;
      positions.push(i);
      squeezed += item.text[i].toLowerCase();
    }
    let at = squeezed.indexOf(key);
    while (at >= 0 && found.length < limit) {
      const actual = item.text.slice(positions[at], positions[at + key.length - 1] + 1);
      if (!found.some((other) => other.actual === actual)) found.push({ ...item, actual });
      at = squeezed.indexOf(key, at + key.length);
    }
    if (found.length >= limit) break;
  }
  return found;
};

/**
 * 찾지 못했을 때의 오류 글
 * @param {string} needle 찾은 글
 * @param {Array<{ block: number, where: string, text: string }>} paragraphs 찾아본 문단들 (block으로 좁혔으면 그 블록만)
 * @param {{ block?: number }} [options]
 */
export const notFoundMessage = (needle, paragraphs, { block } = {}) => {
  const lines = [`'${clip(needle, 40)}'을(를) ${block ? `블록 ${block}에서 ` : ""}찾지 못했어요.`];
  if (/ \/ |⏎/.test(needle)) {
    lines.push("read_document의 ' / '는 칸 안 문단 사이, '⏎'는 줄 바꿈 표시예요. 문단마다 따로 찾거나, 표 칸은 set_table_cells로 칸 글을 통째로 바꾸세요.");
  }
  const parts = needle.split(/ \/ |⏎/).filter((part) => part.trim());
  const loose = looseMatches(parts.length > 1 ? parts[0] : needle, paragraphs);
  if (loose.length) {
    lines.push(`${parts.length > 1 ? "앞 문단은 " : "띄어쓰기만 다른 글이 "}있어요: ${loose.map((item) => `'${clip(item.actual, 60)}' (${placeOf(item)})`).join(", ")}. find에 이 글을 그대로 주세요.`);
  } else {
    lines.push("read_document로 글을 확인해 주세요 (띄어쓰기까지 같아야 해요).");
  }
  return lines.join("\n");
};

/**
 * 여러 곳에서 찾았을 때의 오류 글: 자리마다 앞뒤 글을 보여 주고 좁히는 법을 알린다
 * @param {string} needle
 * @param {Array<{ block: number, where: string, text: string, at: number }>} targets
 */
export const manyMessage = (needle, targets) => {
  const shown = targets.slice(0, 8).map((target, index) => {
    const before = target.text.slice(Math.max(0, target.at - 15), target.at);
    const after = target.text.slice(target.at + needle.length, target.at + needle.length + 15);
    return `${index + 1}) ${placeOf(target)}: …${before}【${target.text.slice(target.at, target.at + needle.length)}】${after}…`;
  });
  const blocks = new Set(targets.map((target) => target.block));
  return [
    `'${clip(needle, 40)}'이(가) ${targets.length}곳에 있어요:`,
    ...shown,
    ...(targets.length > shown.length ? [`… 외 ${targets.length - shown.length}곳`] : []),
    `한 곳만 바꾸려면 앞뒤 글을 더 붙여 그곳에만 맞게 find를 주세요${blocks.size > 1 ? " (또는 block으로 좁히기)" : ""}. 모두 바꾸려면 all: true.`,
  ].join("\n");
};
