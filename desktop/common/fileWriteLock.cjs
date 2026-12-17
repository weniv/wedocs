// 서로 다른 MCP/앱 프로세스의 원본 검사 → 교체를 직렬화한다.
// 각 참여자는 자기 고유 파일만 쓴다. 고정 잠금 파일의 죽은 주인을 지우는 경쟁을 피한다.
// 번호 선택·대기는 bakery 방식: https://lamport.azurewebsites.net/pubs/bakery.pdf
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createHash, randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");

const localIdentity = () => {
  const identity = path.join(os.tmpdir(), `wenote-kodocs-lock-host-${process.getuid?.() ?? "user"}.id`);
  const temp = `${identity}.${process.pid}.${randomUUID()}.tmp`;
  let created = false;
  try {
    fs.writeFileSync(temp, randomUUID(), { flag: "wx", mode: 0o600 });
    created = true;
    try { fs.linkSync(temp, identity); } catch (error) { if (error.code !== "EEXIST") throw error; }
    const value = fs.readFileSync(identity, "utf8");
    if (/^[a-f0-9-]{36}$/.test(value)) return value;
  } catch { /* 확인할 수 없는 다른 프로세스는 살아 있는 것으로 기다린다. */ }
  finally { if (created) { try { fs.unlinkSync(temp); } catch {} } }
  return randomUUID();
};
// 이름이 같은 다른 호스트나 다른 사용자의 PID를 로컬의 끝난 PID로 오인하지 않는다.
const host = createHash("sha256").update(localIdentity()).digest("hex").slice(0, 16);
const PARTICIPANT = /^([a-f0-9]{16})-([1-9]\d*)-([a-f0-9-]{36})$/;
const ENTRY = /^([a-f0-9]{16}-[1-9]\d*-[a-f0-9-]{36})\.(?:choosing|json|done)$/;
// 실제 이름에 접미사를 붙이면 정상적인 긴 파일 이름도 255자 제한을 넘는다.
// 대소문자·Unicode 정규화가 같은 경로는 같은 잠금을 쓴다.
const fileKey = (filePath) => createHash("sha256").update(path.basename(filePath).normalize("NFC").toLowerCase()).digest("hex").slice(0, 32);
const lockDirectory = (filePath) => path.join(path.dirname(filePath), `.${fileKey(filePath)}.wenote-writes`);
// 다른 참여자가 지우는 중인 기록 파일을 열면 Windows는 EPERM·EBUSY, macOS는 EINVAL을 낸다.
// 그 참여자는 번호를 고르는 중으로 보고 잠시 뒤 다시 읽는다.
const TRANSIENT = new Set(["EPERM", "EBUSY", "EACCES", "EINVAL"]);
const REGISTER_RETRY = new Set(["EPERM", "EBUSY", "EINVAL"]);
const busyError = () => Object.assign(new Error("다른 연결이 이 파일을 저장하고 있어요. 잠시 뒤 다시 저장하거나 다른 이름으로 저장해 주세요."), { code: "FILE_BUSY" });
const dead = (pid) => {
  try { process.kill(pid, 0); return false; }
  catch (error) { return error.code === "ESRCH"; }
};

const acquireFileWriteLock = async (filePath, { signal, timeoutMs = 10000 } = {}) => {
  const dir = lockDirectory(filePath);
  const name = `${host}-${process.pid}-${randomUUID()}`, own = path.join(dir, name);
  let registered = false;
  const deadline = performance.now() + timeoutMs;
  const check = () => { signal?.throwIfAborted(); if (performance.now() >= deadline) throw busyError(); };
  const pause = async () => { check(); await delay(20, undefined, { signal }); };
  const exists = async (file) => {
    try { await fs.promises.stat(file); return true; }
    catch (error) { if (error.code === "ENOENT") return false; throw error; }
  };
  const create = async (file, text = "") => {
    const handle = await fs.promises.open(file, "wx");
    try { if (text) await handle.writeFile(text); }
    finally { await handle.close(); }
  };
  const remove = async (file) => {
    const until = performance.now() + 1000;
    for (;;) {
      try { await fs.promises.rm(file, { force: true }); return true; }
      catch (error) {
        if (!["EPERM", "EBUSY"].includes(error.code) || performance.now() >= until) return false;
        await delay(20);
      }
    }
  };
  const clean = async (base) => {
    const removed = await Promise.all([remove(`${base}.json`), remove(`${base}.choosing`)]);
    // .done을 먼저 없애면 아직 남은 번호를 진행 중인 저장으로 오인한다.
    if (removed.every(Boolean)) await remove(`${base}.done`);
  };
  const release = async () => {
    if (registered) {
      registered = false;
      // 새 파일로 완료를 공개한다. 다른 reader가 번호 파일을 열고 있어도 rename하지 않는다.
      await create(`${own}.done`).catch(() => {});
      await clean(own);
    }
    // 새 참여자가 들어오는 도중 비면 mkdir/open을 재시도한다. 비어 있을 때만 지운다.
    await fs.promises.rmdir(dir).catch(() => {});
  };
  const participants = async () => [...new Set((await fs.promises.readdir(dir)).map((file) => file.match(ENTRY)?.[1]).filter(Boolean))];
  const read = async (id) => {
    try { return await readEntry(id); }
    catch (error) { if (TRANSIENT.has(error.code)) return { name: id, choosing: true, ticket: 0 }; throw error; }
  };
  const readEntry = async (id) => {
    const match = id.match(PARTICIPANT);
    if (!match) return null;
    const full = path.join(dir, id), pid = Number(match[2]);
    // 다른 컴퓨터의 PID나 생존 여부를 알 수 없는 주인은 임의로 지우지 않는다.
    if (match[1] === host && dead(pid)) {
      await clean(full);
      return null;
    }
    if (await exists(`${full}.done`)) { await clean(full); return null; }
    // 번호를 고르는 중에는 기다린다. 번호 파일은 한 번 완성하면 다시 고치지 않는다.
    if (await exists(`${full}.choosing`)) return { name: id, choosing: true, ticket: 0 };
    try {
      const value = JSON.parse(await fs.promises.readFile(`${full}.json`, "utf8"));
      const ticket = Number.isSafeInteger(value.ticket) && value.ticket > 0 ? value.ticket : 0;
      return { name: id, choosing: !ticket, ticket };
    } catch (error) {
      if (error.code === "ENOENT") return null;
      // 생성 직후 아직 기록을 쓰는 중이거나 읽을 수 없으면 번호 선택 중으로 기다린다.
      if (error instanceof SyntaxError) return { name: id, choosing: true, ticket: 0 };
      throw error;
    }
  };
  try {
    for (;;) {
      check();
      // 다른 참여자가 빈 폴더를 지우는 순간과 겹치면 macOS의 recursive mkdir도 ENOENT를 낸다.
      try { await fs.promises.mkdir(dir, { recursive: true }); }
      catch (error) { if (error.code === "ENOENT" && fs.existsSync(path.dirname(dir))) continue; throw error; }
      try {
        const handle = await fs.promises.open(`${own}.choosing`, "wx");
        registered = true;
        await handle.close();
        break;
      }
      // 폴더가 지워지는 순간에 만들면 ENOENT, macOS는 EINVAL, Windows는 EPERM이 난다
      catch (error) { if (error.code !== "ENOENT" && !REGISTER_RETRY.has(error.code)) throw error; await pause(); }
    }
    let maximum = 0;
    for (const file of await participants()) {
      const current = await read(file);
      if (current) maximum = Math.max(maximum, current.ticket);
    }
    if (maximum >= Number.MAX_SAFE_INTEGER) throw busyError();
    const ticket = maximum + 1;
    await create(`${own}.json`, JSON.stringify({ ticket }));
    for (;;) {
      check();
      try { await fs.promises.rm(`${own}.choosing`, { force: true }); break; }
      catch (error) { if (!["EPERM", "EBUSY"].includes(error.code)) throw error; await pause(); }
    }
    // 이후 새 참여자는 이미 공개한 이 번호보다 큰 번호를 고른다.
    for (const file of await participants()) {
      if (file === name) continue;
      for (;;) {
        check();
        const current = await read(file);
        if (!current || (!current.choosing && (current.ticket > ticket || (current.ticket === ticket && file > name)))) break;
        await pause();
      }
    }
    check();
    return release;
  } catch (error) { await release(); throw error; }
};

// 설정 저장 API는 동기식이다. 같은 번호·참여자 형식을 쓰되 기다리는 대신
// 사용 중임을 알린다. 기존 PID 잠금의 죽은 주인을 여러 앱이 동시에 정리하는
// 경우에도 서로가 새로 만든 잠금을 지우지 않게 바깥에서 이 잠금을 잡는다.
const acquireFileWriteLockSync = (filePath) => {
  const dir = lockDirectory(filePath), name = `${host}-${process.pid}-${randomUUID()}`;
  const own = path.join(dir, name), until = performance.now() + 1000;
  let registered = false;
  const exists = (file) => { try { fs.statSync(file); return true; } catch (error) { if (error.code === "ENOENT") return false; throw error; } };
  const clean = (base) => {
    const removed = [".json", ".choosing"].map((suffix) => {
      try { fs.rmSync(`${base}${suffix}`, { force: true }); return true; } catch { return false; }
    });
    if (removed.every(Boolean)) { try { fs.rmSync(`${base}.done`, { force: true }); } catch {} }
  };
  const release = () => {
    if (registered) {
      registered = false;
      try { fs.writeFileSync(`${own}.done`, "", { flag: "wx" }); } catch {}
      clean(own);
    }
    try { fs.rmdirSync(dir); } catch {}
  };
  const participants = () => [...new Set(fs.readdirSync(dir).map((file) => file.match(ENTRY)?.[1]).filter(Boolean))];
  const read = (id) => {
    try { return readEntry(id); }
    catch (error) { if (TRANSIENT.has(error.code)) return { choosing: true, ticket: 0 }; throw error; }
  };
  const readEntry = (id) => {
    const match = id.match(PARTICIPANT), full = path.join(dir, id);
    if (!match) return null;
    if ((match[1] === host && dead(Number(match[2]))) || exists(`${full}.done`)) { clean(full); return null; }
    if (exists(`${full}.choosing`)) return { choosing: true, ticket: 0 };
    try {
      const value = JSON.parse(fs.readFileSync(`${full}.json`, "utf8"));
      const ticket = Number.isSafeInteger(value.ticket) && value.ticket > 0 ? value.ticket : 0;
      return { choosing: !ticket, ticket };
    } catch (error) {
      if (error.code === "ENOENT") return null;
      if (error instanceof SyntaxError) return { choosing: true, ticket: 0 };
      throw error;
    }
  };
  try {
    for (;;) {
      try { fs.mkdirSync(dir, { recursive: true }); }
      catch (error) { if (error.code === "ENOENT" && fs.existsSync(path.dirname(dir))) continue; throw error; }
      try { fs.writeFileSync(`${own}.choosing`, "", { flag: "wx" }); registered = true; break; }
      catch (error) { if (error.code !== "ENOENT" && !REGISTER_RETRY.has(error.code)) throw error; if (performance.now() >= until) throw busyError(); }
    }
    let maximum = 0;
    for (const id of participants()) maximum = Math.max(maximum, read(id)?.ticket || 0);
    if (maximum >= Number.MAX_SAFE_INTEGER) throw busyError();
    const ticket = maximum + 1;
    fs.writeFileSync(`${own}.json`, JSON.stringify({ ticket }), { flag: "wx" });
    fs.rmSync(`${own}.choosing`, { force: true });
    for (const id of participants()) {
      if (id === name) continue;
      const current = read(id);
      if (current && (current.choosing || current.ticket < ticket || (current.ticket === ticket && id < name))) throw busyError();
    }
    return release;
  } catch (error) { release(); throw error; }
};

module.exports = { acquireFileWriteLock, acquireFileWriteLockSync, fileKey };
