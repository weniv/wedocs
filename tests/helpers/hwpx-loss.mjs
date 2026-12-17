// 그림 바이트는 정상이고 ZIP의 CRC만 틀린 작은 문서. 실제 rhwp 손실 보고 경로를 재현한다.
import { sampleDocument, TINY_PNG } from "../helpers.mjs";
import { insertImage } from "../../desktop/hwpx/ops.js";

export const documentWithBinaryChecksumError = () => {
  const doc = sampleDocument("그림 보존 검사");
  insertImage(doc, { data: TINY_PNG });
  const bytes = Buffer.from(doc.toBytes());
  let end = bytes.length - 22;
  while (end >= 0 && bytes.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error("ZIP 끝 레코드가 없음");
  let at = bytes.readUInt32LE(end + 16), changed = false;
  for (let index = 0; index < bytes.readUInt16LE(end + 10); index += 1) {
    if (bytes.readUInt32LE(at) !== 0x02014b50) throw new Error("ZIP 중앙 디렉터리 오류");
    const nameLength = bytes.readUInt16LE(at + 28), extra = bytes.readUInt16LE(at + 30), comment = bytes.readUInt16LE(at + 32);
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    if (name.startsWith("BinData/")) {
      const crc = (bytes.readUInt32LE(at + 16) ^ 0xffffffff) >>> 0;
      bytes.writeUInt32LE(crc, at + 16);
      bytes.writeUInt32LE(crc, bytes.readUInt32LE(at + 42) + 14);
      changed = true;
    }
    at += 46 + nameLength + extra + comment;
  }
  if (!changed) throw new Error("시험용 그림이 없음");
  return bytes;
};
