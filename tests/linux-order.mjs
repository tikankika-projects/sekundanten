// Test-only Darwin model of descriptor-relative Linux lookup; this does not test procfs.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';

assert.equal(process.platform, 'darwin', 'The Linux-order model requires Darwin');
const original = { ...fs }, directories = new Map();
const mapped = pathname => {
  const held = /^\/proc\/self\/fd\/(\d+)(?:\/(.+))?$/.exec(String(pathname));
  if (!held) return pathname;
  const parent = directories.get(Number(held[1]));
  assert.ok(parent, 'A held path must refer to an open directory');
  return held[2] ? join(parent, held[2]) : parent;
};
fs.open = async (pathname, flags, ...args) => {
  const selected = mapped(pathname), handle = await original.open(selected, flags, ...args);
  if (typeof flags === 'number' && (flags & constants.O_DIRECTORY)) {
    const fd = handle.fd, close = handle.close.bind(handle);
    directories.set(fd, selected);
    handle.close = async () => { directories.delete(fd); return close(); };
  }
  return handle;
};
fs.rename = async (from, to) => {
  const source = mapped(from), destination = mapped(to);
  await original.rename(source, destination);
  // Renaming a directory retains every descriptor opened below it.
  for (const [fd, parent] of directories) {
    if (parent === source || parent.startsWith(source + '/')) directories.set(fd, destination + parent.slice(source.length));
  }
};
fs.link = (from, to) => original.link(mapped(from), mapped(to));
for (const method of ['stat', 'lstat', 'readFile', 'unlink']) fs[method] = (pathname, ...args) => original[method](mapped(pathname), ...args);
syncBuiltinESMExports();
Object.defineProperty(process, 'platform', { ...Object.getOwnPropertyDescriptor(process, 'platform'), value: 'linux' });
