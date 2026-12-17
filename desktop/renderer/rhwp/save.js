import { HwpxDocument } from "../../hwpx/package.js";

/** 두 엔진이 모두 다시 읽은 바이트만 파일에 쓴다. */
export const validateHwpxForSave = async (bytes, validateCore) => {
  if (!(bytes instanceof Uint8Array) || !bytes.length) throw new Error("저장할 문서가 비어 있어요.");
  HwpxDocument.load(bytes);
  const result = await validateCore(bytes);
  if (!Number.isSafeInteger(result?.pageCount) || result.pageCount < 1) throw new Error("저장할 문서의 쪽을 다시 읽지 못했어요.");
  return bytes;
};

export const lossCount = (report) => {
  if (report?.schemaVersion !== 1 || report.outputFormat !== "hwpx" || !Number.isSafeInteger(report.count)
    || report.count < 0 || !Array.isArray(report.losses) || report.losses.length !== report.count) {
    throw new Error("옮기지 못한 내용의 보고서를 확인하지 못했어요. 저장을 멈췄어요.");
  }
  return report.count;
};
