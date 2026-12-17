// HWP(옛 한글 바이너리, HWP 5.0·3.0) 읽기.
//
// rhwp(@rhwp/core, MIT)로 HWPX를 만든다. 화면은 rhwp-studio, AI 명령은 우리 HWPX 엔진이 맡는다.
// 저장은 늘 HWPX로 하고 원본 .hwp는 덮어쓰지 않는다.
// rhwp를 띄우는 일은 곳마다 다르다 (Node: hwp/node.js, 웹: web/client/shared/hwp.js). 여기에는 띄운 rhwp를 받아 바꾸는 일만 있다.

export const HWP_EXT = "hwp";

export class HwpError extends Error {
  constructor(message, code = "HWP") {
    super(message);
    this.code = code;
  }
}

/** HWP 5.0은 복합 문서(D0 CF 11 E0 A1 B1 1A E1), HWP 3.0은 "HWP Document File"로 시작한다 */
const CFB = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const HWP3 = "HWP Document File";
export const looksLikeHwp = (bytes) =>
  !!bytes && bytes.length >= 32 && (CFB.every((byte, index) => bytes[index] === byte) || String.fromCharCode(...bytes.subarray(0, HWP3.length)) === HWP3);

const describe = (error) => {
  const message = String(error?.message || error || "");
  if (/비밀번호|암호|password|encrypt/i.test(message)) return new HwpError("암호가 걸린 HWP 문서는 열 수 없어요. 한글에서 암호를 풀고 저장한 뒤 열어 주세요.", "HWP_LOCKED");
  if (/배포용|distribut|drm/i.test(message)) return new HwpError("배포용(보안) HWP 문서는 열 수 없어요.", "HWP_LOCKED");
  return new HwpError(`HWP 문서를 읽지 못했어요.${message ? ` (${message.slice(0, 200)})` : ""}`, "HWP_BAD");
};

/**
 * HWP 바이트 → HWPX 바이트.
 * @param {{ HwpDocument: Function }} rhwp 띄운(init 끝난) @rhwp/core 모듈
 * @param {Uint8Array} bytes
 * @returns {{ bytes: Uint8Array, losses: number }} losses: rhwp가 HWPX로 옮기지 못했다고 알린 것의 수
 */
export const convertHwp = (rhwp, bytes) => {
  if (!looksLikeHwp(bytes)) throw new HwpError("HWP 문서가 아니에요.", "NOT_HWP");
  let source = null;
  let output = null;
  try {
    source = new rhwp.HwpDocument(bytes);
    output = source.exportHwpxWithReport();
    let losses = 0;
    try {
      losses = Number(JSON.parse(output.contentLoss())?.count) || 0;
    } catch {
      // 보고서를 읽지 못해도 문서는 연다
    }
    return { bytes: output.takeBytes(), losses };
  } catch (error) {
    throw error instanceof HwpError ? error : describe(error);
  } finally {
    // WASM 메모리는 쓰레기 수거가 되지 않으니 바로 놓는다
    output?.free?.();
    source?.free?.();
  }
};
