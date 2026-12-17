// 대소문자를 바꾼 사본의 위치는 원문 위치와 다를 수 있다(İ → i + 결합점).
// 정규식 문법을 모두 이스케이프해 글자 그대로 찾고, 원문 UTF-16 범위를 돌려준다.
export const findTextRanges = (text, needle, { from = 0, matchCase = false, limit = Infinity } = {}) => {
  if (!needle || limit <= 0) return [];
  const literal = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const expression = new RegExp(literal, matchCase ? "gu" : "giu");
  expression.lastIndex = from;
  const found = [];
  for (let match; found.length < limit && (match = expression.exec(text)); ) {
    found.push({ at: match.index, end: match.index + match[0].length });
  }
  return found;
};

/** 표시할 문맥만 안쪽으로 줄여 surrogate pair를 지킨다. 검색·치환의 원문
 * UTF-16 범위에는 쓰지 않는다. 예산 밖 글자를 문맥에 더하지 않는다. */
export const sliceTextContext = (text, from = 0, to = text.length) => {
  let start = Math.max(0, Math.min(from, text.length)), end = Math.max(start, Math.min(to, text.length));
  const high = code => code >= 0xd800 && code <= 0xdbff, low = code => code >= 0xdc00 && code <= 0xdfff;
  if (start > 0 && high(text.charCodeAt(start - 1)) && low(text.charCodeAt(start))) start++;
  if (end > start && high(text.charCodeAt(end - 1)) && low(text.charCodeAt(end))) end--;
  return text.slice(start, Math.max(start, end));
};
