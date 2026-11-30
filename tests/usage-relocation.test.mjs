import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, link, lstat, mkdir, readFile, readdir, realpath, rename, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { UsageStore } from '../dist/usage-log.js';
import { acquireUsageLock } from '../dist/usage-lock.js';
import { defaultUsageParent } from '../dist/usage-location.js';
import { fixture, temporaryDirectory, cleanupAfterTest } from './helpers.mjs';
import { fixtureCredential } from '../tools/fixture-credential.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { testTime } from './time.mjs';
import { linuxLockOptions } from './usage-lock-fixture.mjs';

test('only Windows default usage moves to Local AppData; workspace-choice state and POSIX defaults stay separate', () => {
  assert.equal(defaultUsageParent('D:\\State', 'win32', { LOCALAPPDATA: 'C:\\Local', USERPROFILE: 'E:\\Profile' }), 'C:\\Local\\sekundanten\\logs');
  for (const platform of ['darwin', 'linux']) assert.equal(defaultUsageParent('/fabricated/state', platform, { LOCALAPPDATA: '/different' }), join('/fabricated/state', 'logs'));
});

for (const local of [undefined, '', 'relative', 'C:relative', '\\\\server\\share', '\\\\?\\C:\\Local', '\\\\.\\C:\\Local', 'C:\\Local\n'])
  test(`Windows usage has no fallback when Local AppData is missing or refused: ${JSON.stringify(local)}`, () => {
    assert.equal(defaultUsageParent('D:\\State', 'win32', { ...(local === undefined ? {} : { LOCALAPPDATA: local }) }), undefined);
  });

const segment = () => `usage-${randomUUID()}.jsonl`;
const pending = () => `.usage-pending-${randomUUID()}`;
const exportPending = () => `.pending-${randomUUID()}-${Buffer.from('usage-export.jsonl').toString('base64url')}`;
async function put(path, bytes = 'Fabricated old usage bytes\n') { await writeFile(path, bytes, { mode: 0o600 }); return bytes; }

test('retirement removes only recognised private usage files across UUID process folders, without copying or reading old rows', async t => {
  const outer = await temporaryDirectory(t, 'sek-usage-retirement-'), old = join(outer, 'old'), current = join(outer, 'new');
  await mkdir(old, { mode: 0o700 }); await mkdir(current, { mode: 0o700 });
  const child = join(old, randomUUID()); await mkdir(child, { mode: 0o700 });
  const removed = [];
  for (const directory of [old, child]) for (const name of [segment(), pending(), 'usage-export.jsonl', exportPending(), `.usage-owner-${randomUUID()}`]) {
    const path = join(directory, name); await put(path); removed.push(path);
  }
  const legacy = join(old, '.usage-lock'); await mkdir(legacy, { mode: 0o700 }); await put(join(legacy, 'owner'));
  const preserved = new Map();
  for (const directory of [old, child]) for (const name of ['delivery.jsonl', `.delivery-${randomUUID()}.jsonl`, '.usage-reminder.json', '.usage-maintenance.json', 'usage-log-choice.json', 'usage-other.jsonl', '.pending-other', 'Fabricated note.txt']) {
    const path = join(directory, name); preserved.set(path, await put(path, 'Fabricated unrelated bytes\n'));
  }
  const unexpected = join(old, `.usage-retired-${randomUUID()}`); await mkdir(unexpected, { mode: 0o700 });
  preserved.set(join(unexpected, 'owner'), await put(join(unexpected, 'owner')));
  preserved.set(join(unexpected, 'extra'), await put(join(unexpected, 'extra')));
  const pointer = join(outer, 'allowed-root'); preserved.set(pointer, await put(pointer));
  const store = new UsageStore(old, old, async () => false);
  store.read = async () => assert.fail('Retirement must not read old row contents');
  await store.retire();
  for (const path of removed) await assert.rejects(lstat(path), { code: 'ENOENT' });
  await assert.rejects(lstat(legacy), { code: 'ENOENT' });
  for (const [path, bytes] of preserved) assert.equal(await readFile(path, 'utf8'), bytes);
  assert.deepEqual(await readdir(current), []);
  assert.equal(await readFile(join(old, '.usage.lock'), 'utf8'), '');
});

test('retirement preserves unsafe links, hard links, public files and redirected process folders', async t => {
  const parent = await temporaryDirectory(t, 'sek-retirement-unsafe-'), outside = join(parent, 'outside');
  await mkdir(outside, { mode: 0o700 });
  const target = join(outside, 'Fabricated.txt'), bytes = await put(target);
  const hard = join(parent, segment()); await link(target, hard);
  const soft = join(parent, segment());
  try { await symlink(target, soft); }
  catch (error) {
    if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes(error.code)) { t.skip('File symlinks need Windows account permission'); return; }
    throw error;
  }
  const redirected = join(parent, randomUUID()); await symlink(outside, redirected, process.platform === 'win32' ? 'junction' : 'dir');
  const publicFile = join(parent, segment()); await put(publicFile);
  if (process.platform !== 'win32') await chmod(publicFile, 0o644);
  await new UsageStore(parent, parent, async () => false).retire();
  assert.equal((await lstat(soft)).isSymbolicLink(), true);
  assert.equal((await lstat(redirected)).isSymbolicLink(), true);
  assert.equal(await readFile(hard, 'utf8'), bytes); assert.equal(await readFile(target, 'utf8'), bytes);
  if (process.platform !== 'win32') assert.equal(await readFile(publicFile, 'utf8'), bytes);
});

test('retirement requires the existing old-parent usage lock and retries without touching unrelated files', async t => {
  const parent = await temporaryDirectory(t, 'sek-retirement-busy-'), path = join(parent, segment());
  const bytes = await put(path), store = new UsageStore(parent, parent, async () => false, undefined, undefined, undefined,
    async (path, options) => { assert.equal(path, join(parent, '.usage.lock')); assert.equal(options.budgetMs, 1000); throw Object.assign(Error('Fabricated contention'), { code: 'WRITER_BUSY' }); });
  await assert.rejects(store.retire(), { code: 'USAGE_UNAVAILABLE' });
  assert.equal(await readFile(path, 'utf8'), bytes);
  await new UsageStore(parent, parent, async () => false).retire();
  await assert.rejects(lstat(path), { code: 'ENOENT' });
});

for (const backend of process.platform === 'win32' ? ['native'] : ['native', 'linux'])
test(`retirement preserves old rows when a root swap is refused by Windows or detected on POSIX (${backend})`, async t => {
  const outer = await temporaryDirectory(t, 'sek-retirement-swap-'), parent = join(outer, 'old'), displaced = join(outer, 'displaced');
  await mkdir(parent, { mode: 0o700 }); const name = segment(), bytes = await put(join(parent, name));
  let checks = 0, swapError;
  const store = new UsageStore(parent, parent, async () => false, async () => {
    if (++checks === 3) {
      try { await rename(parent, displaced); }
      catch (error) { swapError = error; throw error; }
      await mkdir(parent, { mode: 0o700 }); await put(join(parent, 'Fabricated.txt'));
    }
  }, undefined, undefined, backend === 'linux' ? (path, options) => acquireUsageLock(path, { ...options, ...linuxLockOptions }) : undefined);
  const linux = backend === 'linux' || process.platform === 'linux';
  if (linux) {
    // Release refuses changed ancestors and still closes the kernel resource.
    await assert.rejects(store.retire(), { code: 'WRITER_UNAVAILABLE' });
  } else await store.retire();
  if (process.platform === 'win32') {
    // The share-denying usage-lock handle prevents renaming its parent.
    assert.ok(['EPERM', 'EACCES', 'EBUSY'].includes(swapError?.code));
    assert.equal(await readFile(join(parent, name), 'utf8'), bytes);
    await assert.rejects(lstat(displaced), { code: 'ENOENT' });
    return;
  }
  assert.equal(swapError, undefined);
  assert.equal(await readFile(join(displaced, name), 'utf8'), bytes);
  assert.equal(await readFile(join(parent, 'Fabricated.txt'), 'utf8'), 'Fabricated old usage bytes\n');
  assert.deepEqual(await readdir(parent), ['Fabricated.txt']);
  if (linux) {
    await assert.rejects(lstat(join(displaced, '.usage.lock.held')), { code: 'ENOENT' });
    // Reusing the displaced parent needs no manual lock removal.
    await new UsageStore(displaced, displaced, async () => false, undefined, undefined, undefined,
      (path, options) => acquireUsageLock(path, { ...options, ...linuxLockOptions })).retire();
    await assert.rejects(lstat(join(displaced, name)), { code: 'ENOENT' });
  }
});

test('exports and expiry use only the new parent after old usage retirement', async t => {
  const outer = await temporaryDirectory(t, 'sek-retirement-export-'), old = join(outer, 'old'), current = join(outer, 'new');
  await mkdir(old, { mode: 0o700 }); await mkdir(current, { mode: 0o700 });
  const row = at => JSON.stringify({ at, kind: 'connection.open', session: randomUUID(), route: 'client', client: 'unknown', serviceVersion: '0.0.0' }) + '\n';
  await put(join(old, segment()), row(new Date().toISOString()));
  const kept = await put(join(current, segment()), row(new Date().toISOString()));
  await new UsageStore(old, old, async () => false).retire();
  const store = new UsageStore(current, current, async () => false);
  await store.maintain();
  assert.deepEqual(await store.export(), { status: 'exported', file: 'usage-export.jsonl', entries: 1 });
  assert.equal(await readFile(join(current, 'usage-export.jsonl'), 'utf8'), kept);
});

test('retirement preserves a private file substituted after its checked handle closes', async t => {
  const parent = await temporaryDirectory(t, 'sek-retirement-leaf-swap-'), path = join(parent, segment()), saved = join(parent, 'Saved old row.txt');
  const originalBytes = await put(path), open = fs.open; let swapped = false;
  cleanupAfterTest(t, () => { fs.open = open; syncBuiltinESMExports(); }, 'close');
  fs.open = async (name, ...args) => {
    const file = await open(name, ...args);
    if (name === path) {
      const close = file.close.bind(file);
      file.close = async () => {
        await close();
        if (!swapped) { swapped = true; await rename(path, saved); await put(path, 'Fabricated replacement private file\n'); }
      };
    }
    return file;
  };
  syncBuiltinESMExports();
  await new UsageStore(parent, parent, async () => false).retire();
  assert.equal(swapped, true);
  assert.equal(await readFile(saved, 'utf8'), originalBytes);
  assert.equal(await readFile(path, 'utf8'), 'Fabricated replacement private file\n');
});

async function windowsClient(t, { missing = false, supplied = false } = {}) {
  const f = await fixture();
  const outer = await temporaryDirectory(t, 'sek-windows-usage-'), state = join(outer, 'state'), old = join(state, 'logs'), local = join(outer, 'local');
  await mkdir(old, { recursive: true, mode: 0o700 }); await mkdir(local, { mode: 0o700 });
  const parent = supplied === 'old' ? old : supplied === 'child' ? join(old, randomUUID())
    : supplied ? join(outer, 'supplied') : join(local, 'sekundanten', 'logs');
  const row = (at = Date.now()) => JSON.stringify({ at: new Date(at).toISOString(), kind: 'connection.open', session: randomUUID(), route: 'client', client: 'unknown', serviceVersion: '0.0.0' }) + '\n';
  const oldFile = join(old, segment()), oldBytes = await put(oldFile, row(Date.now() - 1000));
  const diagnostic = join(old, 'delivery.jsonl'); await put(diagnostic, 'Fabricated diagnostics\n');
  await mkdir(parent, { recursive: true, mode: 0o700 }); const current = await put(join(parent, segment()), row());
  const client = new Client({ name: 'fabricated-windows-usage', version: '1' });
  cleanupAfterTest(t, () => client.close(), 'close');
  const { rm } = await import('node:fs/promises'); cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  await client.connect(new StdioClientTransport({ command: process.execPath, stderr: 'pipe',
    args: ['dist/index.js', '--bundle', f.path, '--workspace-parent', f.root, '--developer-mode', 'false', ...(supplied ? ['--log-dir', parent] : [])],
    env: { ...process.env, ...await fixtureCredential(outer), SEKUNDANTEN_STATE_DIR: state, LOCALAPPDATA: missing ? undefined : local } }));
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  return { ...f, state, old, oldFile, oldBytes, diagnostic, parent, current, client, call };
}

test('native Windows uses Local AppData only for default usage and retires old rows without moving pointer state or diagnostics', { skip: process.platform !== 'win32' }, async t => {
  const f = await windowsClient(t);
  const reply = await f.call('usage_export_sek');
  assert.deepEqual(reply.structuredContent, { status: 'exported', file: 'usage-export.jsonl', entries: 1 });
  assert.equal(await readFile(join(f.parent, 'usage-export.jsonl'), 'utf8'), f.current);
  const deadline = Date.now() + testTime(10000);
  while (Date.now() < deadline && await lstat(f.oldFile).catch(() => undefined)) await new Promise(resolve => setTimeout(resolve, 20));
  await assert.rejects(lstat(f.oldFile), { code: 'ENOENT' });
  assert.equal(await readFile(f.diagnostic, 'utf8'), 'Fabricated diagnostics\n');
  const args = { location: join(f.root, 'Study') }, asked = (await f.call('init_workspace_sek', args)).structuredContent;
  assert.equal((await f.call('init_workspace_sek', { ...args, confirm: asked.confirmation.token })).structuredContent.ok, true);
  // A launch preset writes the basis pointer, without a remembered allowed-root.
  const pointer = createHash('sha256').update(await realpath(f.root), 'utf8').digest('hex');
  assert.equal(await readFile(join(f.state, pointer), 'utf8'), 'Study');
  await assert.rejects(lstat(join(f.parent, pointer)), { code: 'ENOENT' });
});

test('native Windows missing Local AppData offers a failed export without falling back to old usage rows', { skip: process.platform !== 'win32' }, async t => {
  const f = await windowsClient(t, { missing: true });
  assert.deepEqual((await f.call('usage_export_sek')).structuredContent, { status: 'failed', file: 'usage-export.jsonl', entries: 0 });
  assert.equal(await readFile(f.oldFile, 'utf8'), f.oldBytes);
  assert.ok((await f.call('sekundanten_start')).structuredContent.releaseIdentity);
  await assert.rejects(lstat(join(f.parent, 'usage-export.jsonl')), { code: 'ENOENT' });
});

for (const supplied of [true, 'old', 'child']) test(`native Windows supplied log directories stay unchanged and do not trigger retirement (${supplied})`, { skip: process.platform !== 'win32' }, async t => {
  const f = await windowsClient(t, { missing: true, supplied });
  assert.deepEqual((await f.call('usage_export_sek')).structuredContent, { status: 'exported', file: 'usage-export.jsonl', entries: supplied === 'old' ? 2 : 1 });
  assert.equal(await readFile(f.oldFile, 'utf8'), f.oldBytes);
  const exported = await readFile(join(f.parent, 'usage-export.jsonl'), 'utf8');
  if (supplied !== 'old') assert.equal(exported, f.current);
  else {
    const expected = [f.oldBytes, f.current].sort((a, b) => Date.parse(JSON.parse(a).at) - Date.parse(JSON.parse(b).at));
    assert.equal(exported, expected.join(''));
  }
});
