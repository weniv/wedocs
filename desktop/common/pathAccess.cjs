const fs = require("node:fs");
const path = require("node:path");
const isAbsoluteFilePath = (value) => typeof value === "string" && !!value.trim() && !value.includes("\0") && path.isAbsolute(value);

const isInside = (folder, file) => {
  const relative = path.relative(folder, file);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
};

// 아직 없는 파일도 실제 상위 폴더까지 검사한다. 하위 정션·링크를 통해
// 허락한 폴더 밖으로 나가는 경로를 문자열만 보고 허락하지 않는다.
const canonicalPath = (file) => {
  let candidate = path.resolve(file);
  const suffix = [];
  while (true) {
    try { return path.join(fs.realpathSync(candidate), ...suffix.reverse()); }
    catch (error) {
      if (!["ENOENT", "ENOTDIR"].includes(error.code)) return null;
      const parent = path.dirname(candidate);
      if (parent === candidate) return null;
      suffix.push(path.basename(candidate));
      candidate = parent;
    }
  }
};

const isInsideRealFolder = (folder, file) => {
  const root = canonicalPath(folder), target = canonicalPath(file);
  return !!root && !!target && isInside(root, target);
};

module.exports = { canonicalPath, isAbsoluteFilePath, isInside, isInsideRealFolder };
