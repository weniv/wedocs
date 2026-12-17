// 웹판에서 옛 HWP → HWPX. rhwp WASM(@rhwp/core, 약 12MB)은 처음 HWP를 열 때만 내려받아 띄운다.
// 바꾸는 일은 이 브라우저 안에서만 한다 (문서는 서버로 가지 않는다). 바꾸는 방법은 데스크톱과 같다 (desktop/hwp/convert.js).
import { convertHwp } from "../../../desktop/hwp/convert.js";

export { looksLikeHwp } from "../../../desktop/hwp/convert.js";

let loading = null;
const loadRhwp = () => {
  loading ??= Promise.all([import("@rhwp/core"), import("@rhwp/core/rhwp_bg.wasm?url")])
    .then(async ([rhwp, { default: wasmUrl }]) => {
      await rhwp.default({ module_or_path: wasmUrl });
      return rhwp;
    })
    .catch((error) => {
      loading = null;
      throw new Error(`HWP를 여는 데 필요한 파일을 불러오지 못했어요. 인터넷 연결을 확인하고 다시 열어 주세요. (${error?.message || error})`);
    });
  return loading;
};

/** @returns {Promise<{ bytes: Uint8Array, losses: number }>} */
export const hwpToHwpx = async (bytes) => convertHwp(await loadRhwp(), bytes);
