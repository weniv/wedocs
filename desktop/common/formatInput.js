// 글자·문단 모양 값 검사. MCP 스키마와 ops가 같은 기준을 쓴다 (깨진 값이 성공으로 저장되지 않게).
const range = (name, value, min, max, unit) => {
  const number = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof number !== "number" || !Number.isFinite(number) || number < min || number > max) {
    throw new RangeError(`${name}은(는) ${min}~${max}${unit} 사이의 숫자여야 해요.`);
  }
  return number;
};

/** 글자 모양: size 1~200pt, color "#RRGGBB". 어긋나면 ErrorType으로 던진다. */
export const checkTextLook = (patch, ErrorType = Error) => {
  try {
    if (patch.size !== undefined && patch.size !== null && patch.size !== "") range("size", patch.size, 1, 200, "pt");
    if (patch.color !== undefined && patch.color !== null && patch.color !== "" && !/^#[0-9A-Fa-f]{6}$/.test(String(patch.color))) {
      throw new RangeError('color는 "#C00000"처럼 #과 16진수 6자리여야 해요.');
    }
  } catch (error) { throw new ErrorType(error.message); }
};

/** 문단 모양: 줄 간격 1~1000%, 여백·들여쓰기 ±1000pt, 문단 간격 0~1000pt. */
export const checkParagraphLook = ({ lineSpacing, left, indent, before, after }, ErrorType = Error) => {
  try {
    if (lineSpacing !== undefined) range("line_spacing", lineSpacing, 1, 1000, "%");
    if (left !== undefined) range("left", left, -1000, 1000, "pt");
    if (indent !== undefined) range("indent", indent, -1000, 1000, "pt");
    if (before !== undefined) range("space_before", before, 0, 1000, "pt");
    if (after !== undefined) range("space_after", after, 0, 1000, "pt");
  } catch (error) { throw new ErrorType(error.message); }
};
