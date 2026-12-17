import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { rhwpAssets } from "../scripts/rhwp-assets.mjs";

// 웹 화면 빌드 (npm run web:dev, npm run web:build)
// 문서 화면은 데스크톱 화면(desktop/renderer)을 그대로 쓰고, 통로(window.kodocs)만 web/client/doc/bridge.js로 바꾼다.
// HWPX를 읽고 고치고 묶는 일(desktop/hwpx)은 데스크톱처럼 화면이 하므로 서버가 없다. 빌드한 화면을 nginx가 내준다.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

// 문서 글꼴(desktop/fonts)은 app-fonts/ 주소로 읽는다 (데스크톱 main.cjs serveApp과 같은 주소).
// 개발 서버는 여기서 내주고, 빌드에는 그대로 복사한다. 라이선스 글도 함께 둔다 (메뉴 도움말)
const FONT_DIR = path.join(root, "desktop/fonts");
const TEXT_FILES = { "LICENSE.txt": "LICENSE", "THIRD-PARTY-NOTICES.txt": "THIRD-PARTY-NOTICES.txt" };
const appFiles = {
  name: "wedocs-web-files",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const url = decodeURIComponent((req.url || "").split("?")[0]);
      if (url.startsWith("/app-fonts/")) {
        const file = path.join(FONT_DIR, url.slice("/app-fonts/".length));
        if (!file.startsWith(FONT_DIR + path.sep) || !fs.existsSync(file)) return next();
        res.setHeader("Content-Type", file.endsWith(".otf") ? "font/otf" : "font/ttf");
        fs.createReadStream(file).pipe(res);
        return undefined;
      }
      const text = TEXT_FILES[url.slice(1)];
      if (text && fs.existsSync(path.join(root, text))) {
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        fs.createReadStream(path.join(root, text)).pipe(res);
        return undefined;
      }
      return next();
    });
  },
  writeBundle(options) {
    const out = options.dir;
    fs.mkdirSync(path.join(out, "app-fonts"), { recursive: true });
    for (const name of fs.readdirSync(FONT_DIR)) fs.copyFileSync(path.join(FONT_DIR, name), path.join(out, "app-fonts", name));
    for (const [name, source] of Object.entries(TEXT_FILES)) {
      if (fs.existsSync(path.join(root, source))) fs.copyFileSync(path.join(root, source), path.join(out, name));
    }
  },
};

export default defineConfig({
  root: path.join(root, "web/client"),
  base: "./",
  publicDir: false,
  plugins: [appFiles, rhwpAssets(), react()],
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  server: { port: 5187, strictPort: false, fs: { allow: [root] } },
  build: {
    outDir: path.join(root, "dist-web"),
    emptyOutDir: true,
    target: "es2022",
    chunkSizeWarningLimit: 4000,
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        index: path.join(root, "web/client/index.html"),
        doc: path.join(root, "web/client/doc.html"),
      },
    },
  },
});
