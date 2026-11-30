import assert from 'node:assert/strict';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { spawn } from 'node:child_process';
import { readFile, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { flushFile, nativePath, openFile, openRegular, pathKey, replaceFile, supportedLocation, synchroniseDirectory, unlinkFile, verifyComponent } from '../dist/platform.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { Diagnostics } from '../dist/diagnostics.js';
import { MaterialAdd } from '../dist/material-add.js';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { Workspace } from '../dist/workspace.js';
import { WorkspaceRead, workspaceReadRef } from '../dist/workspace-read.js';
import { driveUnsupported } from '../dist/person-texts.js';
import { temporaryDirectory } from './helpers.mjs';

const fs = createRequire(import.meta.url)('node:fs/promises');
const children = createRequire(import.meta.url)('node:child_process');
async function zeroAt(path, action, held = false) {
  const original = held ? fs.open : fs.lstat;
  const zero = stat => new Proxy(stat, { get: (target, key) => key === 'ino' ? (typeof stat.ino === 'bigint' ? 0n : 0) : Reflect.get(target, key) });
  if (held) fs.open = async (name, ...args) => {
    const handle = await original(name, ...args);
    if (String(name) === path) { const inspect = handle.stat.bind(handle); handle.stat = async (...args) => zero(await inspect(...args)); }
    return handle;
  };
  else fs.lstat = async (name, ...args) => { const stat = await original(name, ...args); return String(name) === path ? zero(stat) : stat; };
  syncBuiltinESMExports();
  try { return await action(); } finally { if (held) fs.open = original; else fs.lstat = original; syncBuiltinESMExports(); }
}
async function folder(t) {
  const parent = await temporaryDirectory(t, 'sek-delivery-'), root = join(parent, 'Fabricated');
  const init = await WorkspaceInit.configure(process.cwd(), parent, 'fabricated', { stateDir: join(parent, 'state') });
  const made = await init.run({ location: root }, { askHost: async () => 'accept' }); assert.equal(made.ok, true);
  const binding = async () => ({ path: root, ref: made.workspace.ref });
  const reads = new WorkspaceRead('fabricated', binding);
  const store = await OwnWorkStore.connectFolder(root, 'Eget material', made.workspace.ref);
  return { parent, root, init, made, reads, store };
}
const refusal = reply => {
  assert.equal(reply.code, 'DRIVE_UNSUPPORTED', JSON.stringify(reply));
  assert.equal(reply.message, driveUnsupported.sv);
};

test('XML imports and ordinary XML reads use the inert attachment policy', async t => {
  const f = await folder(t), bytes = '<!DOCTYPE fabricated><fabricated>Example</fabricated>\n';
  const add = new MaterialAdd({ instance: 'fabricated', workspace: f.made.workspace.ref, under: workspaceReadRef('Eget material'), reads: f.reads, store: async () => f.store });
  const added = await add.add({ operationId: '12345678-1234-4234-8234-123456789abc', under: workspaceReadRef('Eget material'), name: 'Fabricated.xml', mediaType: 'application/xml', content: Buffer.from(bytes).toString('base64') });
  assert.equal(added.ok, true);
  await writeFile(join(f.root, 'Upper.XML'), bytes);
  for (const ref of [added.receipt.ref, workspaceReadRef('Upper.XML')]) {
    const read = await f.reads.read({ ref });
    assert.equal(read.mediaType, 'text/plain'); assert.equal(read.disposition, 'attachment'); assert.equal(read.inert, true);
    assert.equal(read.content, bytes); assert.equal(read.encoding, 'utf-8');
  }
});
test('diagnostic policy carries a fixed label for directories inside and outside the checkout', () => {
  for (const directory of [join(homedir(), 'Fabricated diagnostics'), resolve('.dev-local/diagnostics')])
    assert.equal(new Diagnostics(directory).describe().location, 'technical diagnostics');
});
test('injected Windows path guards run before opening, removing or inspecting', async () => {
  let calls = 0;
  for (const [name, code] of [['\\\\fabricated\\share\\file', 'UNC_UNSUPPORTED'], ['C:\\' + 'fabricated\\'.repeat(30), 'PATH_LIMIT'], ['\\\\?\\C:\\Fabricated', 'PATH_LIMIT'], ['C:\\' + 'f'.repeat(256), 'PATH_LIMIT']]) {
    assert.throws(() => nativePath(name, 'win32'), { code });
    assert.throws(() => pathKey(name, 'win32'), { code });
    await assert.rejects(openFile(name, 0, undefined, 'win32', async () => { calls++; }), { code });
    await assert.rejects(unlinkFile(name, 'win32', async () => { calls++; }), { code });
    await assert.rejects(openRegular(name, false, false, { platform: 'win32', inspect: async () => { calls++; } }), { code });
    await assert.rejects(flushFile(name, 'win32', async () => { calls++; }), { code });
    await assert.rejects(synchroniseDirectory(name, 'win32', async () => { calls++; }), { code });
    await assert.rejects(replaceFile(name, 'C:\\Fabricated', 'win32', async () => { calls++; }), { code });
    await assert.rejects(replaceFile('C:\\Fabricated', name, 'win32', async () => { calls++; }), { code });
    await assert.rejects(supportedLocation(name, 'win32', async () => { calls++; }), { code });
    await assert.rejects(verifyComponent(name, { platform: 'win32', inspect: async () => { calls++; } }), { code });
    assert.equal(nativePath(name, 'linux'), name);
  }
  assert.equal(calls, 0);
});
test('POSIX zero identities refuse workspace bindings, file reads and material writes', { skip: process.platform === 'win32' }, async t => {
  const f = await folder(t), workspace = await Workspace.configure(f.parent, f.init.config.layout, path => f.init.describe(path));
  await workspace.bind(f.root, f.made.workspace.ref);
  await writeFile(join(f.root, 'Fabricated.txt'), 'Fabricated\n');
  for (const location of [f.root, join(f.root, '.sekundanten.json'), join(f.root, 'Eget material')]) await zeroAt(location, async () => {
    refusal(await workspace.check());
    if (location === f.root) await assert.rejects(workspace.readBinding(), { code: 'DRIVE_UNSUPPORTED' });
    if (location !== join(f.root, '.sekundanten.json')) refusal(await f.reads.tree({}));
  });
  await zeroAt(join(f.root, 'Fabricated.txt'), async () => refusal(await f.reads.read({ ref: workspaceReadRef('Fabricated.txt') })));
  await zeroAt(join(f.root, 'Fabricated.txt'), async () => refusal(await f.reads.read({ ref: workspaceReadRef('Fabricated.txt') })), true);
  for (const held of [false, true]) await zeroAt(join(f.root, 'Eget material'), async () => {
    await assert.rejects(f.store.materialStorage().write('Eget material/Refused.txt', Buffer.from('Fabricated\n')), { code: 'DRIVE_UNSUPPORTED' });
  }, held);
  await assert.rejects(readFile(join(f.root, 'Eget material/Refused.txt')), { code: 'ENOENT' });
});
test('POSIX fallback own-work locking uses isolated Python and a neutral cwd', { skip: process.platform === 'win32' }, async t => {
  const f = await folder(t), calls = [], original = children.spawn, opener = fs.open;
  fs.open = async (name, flags, ...args) => {
    if (process.platform === 'darwin' && String(name).endsWith('/workspace.lock') && typeof flags === 'number' && (flags & 0x20))
      throw Object.assign(new Error('Fabricated unavailable native flag'), { code: 'ENOTSUP' });
    return opener(name, flags, ...args);
  };
  children.spawn = (command, args, options) => { calls.push({ command, args, options }); return original(command, args, options); }; syncBuiltinESMExports();
  try {
    const release = await f.store.materialStorage().lock(); await release();
    assert.ok(calls.length);
    for (const call of calls) {
      assert.ok(call.args.includes('-I')); assert.ok(call.args.includes('-S'));
      assert.ok(call.options.cwd); assert.notEqual(call.options.cwd, process.cwd()); assert.notEqual(call.options.cwd, f.root);
    }
  } finally { children.spawn = original; fs.open = opener; syncBuiltinESMExports(); }
});
test('POSIX Python lock refuses a symbolic link and creates a private regular lock', { skip: process.platform === 'win32' }, async t => {
  const root = await temporaryDirectory(t, 'sek-lock-'), target = join(root, 'target'), link = join(root, 'link');
  await writeFile(target, 'Fabricated unchanged\n'); await symlink(target, link);
  const run = pathname => new Promise(resolve => {
    const child = spawn('python3', ['-I', '-S', resolveHelper(), pathname], { cwd: root, stdio: ['pipe', 'pipe', 'ignore'] });
    let output = ''; child.stdout.on('data', data => { output += data; child.stdin.end(); });
    child.on('close', code => resolve({ code, output }));
  });
  assert.notEqual((await run(link)).code, 0); assert.equal(await readFile(target, 'utf8'), 'Fabricated unchanged\n');
  const path = join(root, 'private.lock'); assert.equal((await run(path)).code, 0);
  assert.equal((await fs.lstat(path)).mode & 0o777, 0o600);
});
function resolveHelper() { return resolve('dist/own-work-lock.py'); }
