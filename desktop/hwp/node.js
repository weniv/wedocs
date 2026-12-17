// Node(앱 메인 프로세스, MCP 서버)에서 HWP → HWPX. rhwp WASM은 처음 HWP를 열 때 한 번만 띄운다.
import fs from "node:fs";
import { createRequire } from "node:module";
import { convertHwp } from "./convert.js";

export { HwpError, looksLikeHwp } from "./convert.js";

let loading = null;
const loadRhwp = () => {
  loading ??= import("@rhwp/core").then((rhwp) => {
    const wasm = fs.readFileSync(createRequire(import.meta.url).resolve("@rhwp/core/rhwp_bg.wasm"));
    rhwp.initSync({ module: wasm });
    return rhwp;
  });
  return loading;
};

/** @returns {Promise<{ bytes: Uint8Array, losses: number }>} */
export const hwpToHwpx = async (bytes) => convertHwp(await loadRhwp(), bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
