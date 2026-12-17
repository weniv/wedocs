// 그림 바이트의 형식과 크기 읽기 (PNG·JPEG·GIF·BMP). HWPX·DOCX 그림 넣기가 함께 쓴다.

/** 문서에 넣을 그림 한 장의 크기 상한 (사람이 붙이거나 끌어다 놓은 것, 20MB) */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/** 붙여넣기·끌어다 놓기가 받는 그림 파일 형식 (문서에 넣을 수 있는 PNG·JPEG·GIF·BMP) */
export const isInsertableImageType = (type) => /^image\/(png|jpe?g|gif|bmp)$/i.test(type || "");

/** 그림 바이트 → { width, height, ext } (픽셀). 모르는 형식이면 null */
export const imageInfo = (bytes) => {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const u16 = (i) => (b[i] << 8) | b[i + 1];
  const u32 = (i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { width: u32(16), height: u32(20), ext: "png" };
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return { width: b[6] | (b[7] << 8), height: b[8] | (b[9] << 8), ext: "gif" };
  if (b[0] === 0x42 && b[1] === 0x4d) {
    const width = b[18] | (b[19] << 8) | (b[20] << 16) | (b[21] << 24);
    const height = b[22] | (b[23] << 8) | (b[24] << 16) | (b[25] << 24);
    return { width: Math.abs(width), height: Math.abs(height), ext: "bmp" };
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = b[i + 1];
      const length = u16(i + 2);
      // SOF0~SOF15 (DHT·JPG·DAC 제외)
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: u16(i + 7), height: u16(i + 5), ext: "jpg" };
      i += 2 + length;
    }
  }
  return null;
};
