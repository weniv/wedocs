import { OpError } from "./commands.js";

// 한 번의 AI 부탁이 화면을 오래 막지 않도록 큰 추가 작업은 나누어 실행한다.
export const MAX_INSERTED_ROWS = 1000;
const MAX_INSERTED_CELLS = 10000;

export const prepareTableRows = ({ afterRow, rows, count, total }) => {
  const after = afterRow === undefined || afterRow === null ? total : afterRow;
  if (!Number.isInteger(after) || after < 0 || after > total) throw new OpError(`after_row는 0~${total} 사이 정수여야 해요.`);
  if (!Array.isArray(rows)) throw new OpError("rows에 행별 칸 글을 배열로 주세요.");
  if (count !== undefined && (!Number.isInteger(count) || count < 1 || count > MAX_INSERTED_ROWS)) throw new OpError(`count는 1~${MAX_INSERTED_ROWS} 사이 정수여야 해요. 많은 행은 여러 번에 나눠 넣어 주세요.`);
  for (const row of rows) {
    if (!Array.isArray(row) || row.some((value) => typeof value !== "string")) throw new OpError("rows의 각 행에 칸별 글자열 배열을 주세요.");
  }
  const newCount = Math.max(rows.length, count || 0, rows.length ? 0 : 1);
  if (newCount > MAX_INSERTED_ROWS) throw new OpError(`한 번에 ${MAX_INSERTED_ROWS}행까지 넣을 수 있어요. 여러 번에 나눠 넣어 주세요.`);
  return { after, newCount };
};

/** 병합된 행을 본뜰 때 입력 글이 사라질 열이 없는지 모든 행을 먼저 검사한다. */
export const acceptsTableRowValues = (rows, model) => rows.every((row) =>
  model.cells.every((cell) => row.slice(cell.col + 1, cell.col + cell.colSpan).every((value) => !value))
);

export const validateTableRowCells = (rows, model, colCount, newCount) => {
  if (newCount * model.cells.length > MAX_INSERTED_CELLS) throw new OpError(`한 번에 새 칸 ${MAX_INSERTED_CELLS}개까지 넣을 수 있어요. 행을 여러 번에 나눠 넣어 주세요.`);
  rows.forEach((row, index) => {
    if (row.length > colCount) throw new OpError(`새 ${index + 1}행에 ${row.length}열을 주었지만 표는 ${colCount}열이에요.`);
    for (const cell of model.cells) for (let offset = 1; offset < cell.colSpan; offset += 1) {
      const col = cell.col + offset;
      if (row[col]) throw new OpError(`새 ${index + 1}행의 ${col + 1}열은 ${cell.col + 1}~${cell.col + cell.colSpan}열을 합친 칸이에요. 글은 첫 열에만 주고 나머지 열은 빈 글로 주세요.`);
    }
  });
};
