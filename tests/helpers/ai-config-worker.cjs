const fs = require("node:fs");
const path = require("node:path");

const [file, coordination, name] = process.argv.slice(2);
const sleep = new Int32Array(new SharedArrayBuffer(4));
const gate = (phase) => {
  fs.writeFileSync(path.join(coordination, `${name}.${phase}.ready`), "");
  const until = Date.now() + 60000;
  while (!fs.existsSync(path.join(coordination, `${name}.${phase}.go`))) {
    if (Date.now() > until) throw new Error(`config worker timeout: ${phase}`);
    Atomics.wait(sleep, 0, 0, 10);
  }
};
const unlink = fs.unlinkSync;
let stale = false;
fs.unlinkSync = (target, ...args) => {
  if (target === `${file}.wenote-ai.lock` && !stale) {
    stale = true;
    gate("stale");
  }
  return unlink(target, ...args);
};
const read = fs.readFileSync;
fs.readFileSync = (target, ...args) => {
  const result = read(target, ...args);
  if (target === file && stale) gate("snapshot");
  return result;
};
try {
  const { createChatGPTConfig } = require("../../desktop/main/aiConfig.cjs");
  createChatGPTConfig({ serverName: name }).connectServer({ command: `${name}.exe`, args: [] }, file);
  fs.writeFileSync(path.join(coordination, `${name}.result.json`), JSON.stringify({ success: true }));
} catch (error) {
  fs.writeFileSync(path.join(coordination, `${name}.result.json`), JSON.stringify({ success: false, message: error.message }));
}
