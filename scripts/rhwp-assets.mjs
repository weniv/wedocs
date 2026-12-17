// 개발·제품 빌드에서 같은 studio 파일을 내준다. rhwp를 다시 받지 않는다.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { verifyRhwpStudio } from "./rhwp-core-manifest.mjs";
import { copyTree } from "./rhwp-build-publish.mjs";
const dir = fileURLToPath(new URL("../desktop/rhwp-studio/", import.meta.url));
const require = createRequire(import.meta.url);
const verify = () => verifyRhwpStudio(dir, {
  coreDir: path.dirname(require.resolve("@rhwp/core/package.json")),
  sdkDir: fileURLToPath(new URL("../desktop/rhwp-sdk/", import.meta.url)),
});
const types = { ".html": "text/html; charset=utf-8", ".js": "application/javascript", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json" };
export const rhwpAssets = () => ({
  name: "kodocs-rhwp-studio",
  configureServer(server) {
    verify();
    server.middlewares.use("/rhwp-studio", (req, res, next) => {
      const relative = decodeURIComponent((req.url || "/").split("?")[0]).replace(/^\/+/, "") || "index.html";
      const file = path.resolve(dir, relative);
      if (!file.startsWith(dir) || !fs.existsSync(file) || !fs.statSync(file).isFile() || !["GET", "HEAD"].includes(req.method)) return next();
      res.setHeader("Content-Type", types[path.extname(file)] || "application/octet-stream");
      fs.createReadStream(file).pipe(res);
    });
  },
  writeBundle(options) {
    if (!fs.existsSync(path.join(dir, "build.json"))) throw new Error("고정한 rhwp-studio 빌드가 없어요. npm run rhwp:build를 먼저 실행해 주세요.");
    verify();
    copyTree(dir, path.join(options.dir, "rhwp-studio"));
  },
});
