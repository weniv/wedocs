const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { readFileWithRevision, writeFileSafely } = require("../../desktop/common/fileStorage.cjs");

process.on("message", async (request) => {
  try {
    if (request.mode === "hold") {
      const { acquireFileWriteLock } = require("../../desktop/common/fileWriteLock.cjs");
      await acquireFileWriteLock(request.file);
      process.send({ acquired: true });
      return;
    }
    if (request.mode === "increment") {
      for (let index = 0; index < request.count; ) {
        try {
          const snapshot = await readFileWithRevision(request.file);
          await writeFileSafely(request.file, Buffer.from(String(Number(snapshot.bytes.toString()) + 1)), { expectedRevision: snapshot.revision });
          index += 1;
        } catch (error) { if (error.code !== "FILE_CHANGED") throw error; }
      }
      process.send({ done: true, success: true }, () => process.exit(0));
      return;
    }
    const rename = fs.promises.rename;
    fs.promises.rename = async (from, to) => {
      // 두 프로세스가 원본 검사를 마친 뒤 rename을 경쟁하는 구간을 넓힌다.
      if (path.resolve(to) === path.resolve(request.file)) await delay(request.delayRename || 0);
      return rename(from, to);
    };
    await writeFileSafely(request.file, Buffer.from(request.text), { expectedRevision: request.revision });
    process.send({ done: true, success: true }, () => process.exit(0));
  } catch (error) {
    process.send({ done: true, success: false, code: error.code, message: error.message }, () => process.exit(0));
  }
});
process.send({ ready: true });
