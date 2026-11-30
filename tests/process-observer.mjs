// Test-only observation around the real server: no replacement transport or lock.
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const { OwnWorkStore } = await import(pathToFileURL(join(process.env.SEK_PROCESS_PACKAGE, 'dist/own-work-store.js')));
const heldPhase = () => {
  try { return readFileSync(process.env.SEK_PROCESS_HOLD, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
};
const connectFolder = OwnWorkStore.connectFolder;
OwnWorkStore.connectFolder = async function (...args) {
  const store = await connectFolder.apply(this, args);
  const fault = store.fault;
  store.fault = phase => {
    fault?.(phase);
    if (phase === 'after_create_prepared' && heldPhase() === 'prepared') {
      writeFileSync(process.env.SEK_PROCESS_READY, 'prepared');
      // Stop at the synchronous production fault point until this process is killed.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    }
  };
  return store;
};
const lock = OwnWorkStore.prototype.lock;
OwnWorkStore.prototype.lock = async function (...args) {
  const release = await lock.apply(this, args);
  if (await readFile(process.env.SEK_PROCESS_HOLD, 'utf8').catch(() => '') === 'hold') {
    await writeFile(process.env.SEK_PROCESS_READY, 'held');
    await new Promise(() => {});
  }
  return release;
};

// Record exactly the bytes successfully appended, including an inode later lost
// during rotation. Each process has its own observation file outside the workspace.
const fs = createRequire(import.meta.url)('node:fs/promises');
// Pause real filesystem work at reproducible cross-process boundaries. The
// production set-up, upgrade and pointer implementations still run unchanged.
const mkdir = fs.mkdir;
fs.mkdir = async (path, ...args) => {
  const phase = heldPhase();
  if (phase === 'upgrade' && /(?:^|[/\\])Osorterat$/.test(String(path))) {
    await writeFile(process.env.SEK_PROCESS_READY, phase);
    while (heldPhase() === phase) await pause(10);
  }
  const result = await mkdir(path, ...args);
  if (phase === 'setup' && String(path) === join(process.env.SEK_PROCESS_SETUP_ROOT, 'mallar')) {
    await writeFile(process.env.SEK_PROCESS_READY, phase);
    while (heldPhase() === phase) await pause(10);
  }
  return result;
};
let scanning = false;
const catalogue = OwnWorkStore.prototype.strictCatalogue;
OwnWorkStore.prototype.strictCatalogue = async function (...args) {
  scanning = true;
  try { return await catalogue.apply(this, args); }
  finally { scanning = false; }
};
const readdir = fs.readdir;
fs.readdir = async (...args) => {
  const names = await readdir(...args);
  if (scanning && await readFile(process.env.SEK_PROCESS_HOLD, 'utf8').catch(() => '') === 'scan') {
    await writeFile(process.env.SEK_PROCESS_READY, 'scan');
    while (await readFile(process.env.SEK_PROCESS_HOLD, 'utf8').catch(() => '') === 'scan') await pause(10);
  }
  return names;
};
const open = fs.open;
fs.open = async (path, ...args) => {
  const handle = await open(path, ...args);
  if (/(?:^|[/\\])(?:calls|events)\.jsonl$/.test(String(path))) {
    const write = handle.write.bind(handle);
    handle.write = async (bytes, ...rest) => {
      const result = await write(bytes, ...rest);
      if (result.bytesWritten === bytes.length)
        await appendFile(process.env.SEK_PROCESS_OBSERVED, bytes);
      return result;
    };
  }
  return handle;
};
syncBuiltinESMExports();
