import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, readdir, lstat, link, symlink, rename, chmod, unlink } from 'node:fs/promises';
import { join, basename } from 'node:path';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { UsageStore, usageLimits, usageRowSchema } from '../dist/usage-log.js';
import { acquireUsageLock } from '../dist/usage-lock.js';
import { temporaryDirectory } from './helpers.mjs';
import { fixture, cleanupAfterTest } from './helpers.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fixtureCredential } from '../tools/fixture-credential.mjs';
import { testTime } from './time.mjs';
import { usageExportTexts } from '../dist/person-texts.js';

const now = Date.parse('2026-11-26T12:34:56.789Z');
const row = (at = now) => ({ at: new Date(at).toISOString(), kind: 'connection.open', session: randomUUID(),
  route: 'client', client: 'unknown', serviceVersion: '0.0.0' });
const serialise = value => JSON.stringify(value) + '\n';
const result = (status, entries) => ({ status, file: 'usage-export.jsonl', entries });
const storeAt = (parent, options = {}) => new UsageStore(options.directory ?? parent, parent, async () => false,
  options.check ?? (async () => {}), () => now, options.limits ?? usageLimits, options.lock);
async function segment(parent, content) {
  const path = join(parent, `usage-${randomUUID()}.jsonl`);
  await writeFile(path, content, { mode: 0o600 }); return path;
}

test('export before a usage folder exists is empty and creates nothing', async t => {
  const outer = await temporaryDirectory(t, 'sek-export-empty-'), parent = join(outer, 'logs');
  assert.deepEqual(await storeAt(parent).export(), result('empty', 0));
  await assert.rejects(lstat(parent), { code: 'ENOENT' });
});

test('export copies only current strict rows unchanged across process folders with logging off', async t => {
  const parent = await temporaryDirectory(t, 'sek-export-rows-'), directory = join(parent, randomUUID());
  await mkdir(directory, { mode: 0o700 });
  const old = serialise(row(now - 31 * 86400_000));
  const first = row(now - 1000), second = row();
  const firstBytes = '  ' + JSON.stringify(first, null, 0) + ' \r\n', secondBytes = serialise(second);
  const sources = [await segment(parent, old + firstBytes), await segment(directory, secondBytes)];
  const excluded = { 'delivery.jsonl': 'Fabricated diagnostic content', '.usage-reminder.json': 'Fabricated preference',
    'usage-export.jsonl': serialise(row()), 'usage-other.jsonl': 'Fabricated unrelated file' };
  for (const [name, bytes] of Object.entries(excluded)) await writeFile(join(parent, name), bytes, { mode: 0o600 });
  assert.deepEqual(await storeAt(parent, { directory }).export(), result('exported', 2));
  assert.equal(await readFile(join(parent, 'usage-export.jsonl'), 'utf8'), firstBytes + secondBytes);
  assert.equal(await readFile(sources[0], 'utf8'), old + firstBytes);
  assert.equal(await readFile(sources[1], 'utf8'), secondBytes);
  for (const name of Object.keys(excluded).filter(name => name !== 'usage-export.jsonl'))
    assert.equal(await readFile(join(parent, name), 'utf8'), excluded[name]);
  if (process.platform !== 'win32') assert.equal((await lstat(join(parent, 'usage-export.jsonl'))).mode & 0o077, 0);
  assert.deepEqual((await readdir(parent)).filter(name => name.startsWith('.pending-')), []);
});

test('an empty snapshot replaces an earlier safe export with an empty file', async t => {
  const parent = await temporaryDirectory(t, 'sek-export-replace-empty-');
  await writeFile(join(parent, 'usage-export.jsonl'), serialise(row()), { mode: 0o600 });
  assert.deepEqual(await storeAt(parent).export(), result('empty', 0));
  assert.equal(await readFile(join(parent, 'usage-export.jsonl'), 'utf8'), '');
});

test('the real 16 MiB export bound keeps exactly the newest rows without changing their bytes', async t => {
  const parent = await temporaryDirectory(t, 'sek-export-bound-');
  const lines = Array.from({ length: 70 }, (_, index) => {
    const line = serialise(row(now - (70 - index) * 1000));
    return ' '.repeat(256 * 1024 - Buffer.byteLength(line)) + line;
  });
  // Reverse order ensures directory enumeration cannot stand in for newest-first selection.
  for (const line of [...lines].reverse()) await segment(parent, line);
  assert.deepEqual(await storeAt(parent).export(), result('truncated', 64));
  const exported = await readFile(join(parent, 'usage-export.jsonl'));
  assert.equal(exported.length, 16 * 1024 * 1024);
  assert.equal(exported.toString(), lines.slice(-64).join(''));
  assert.equal((await readdir(parent)).filter(name => /^usage-[a-f0-9-]{36}\.jsonl$/.test(name)).length, 70);
});

// Reverse is a control that also passed the former selection algorithm; forward
// and interleaved reproduce the defect with different segment enumerations.
for (const enumeration of ['forward', 'reverse', 'interleaved']) test(`mixed-size export selects the complete newest-first candidate set at 16 MiB (${enumeration === 'reverse' ? 'reverse control' : enumeration})`, async t => {
  const parent = await temporaryDirectory(t, 'sek-export-mixed-');
  const sized = (second, length) => {
    const line = serialise(row(now - (9 - second) * 1000));
    return { second, line: ' '.repeat(length - Buffer.byteLength(line)) + line };
  };
  const fixed = [];
  for (let remaining = usageLimits.parentBytes - 1000; remaining;) {
    const bytes = Math.min(usageLimits.segmentBytes, remaining);
    fixed.push(sized(9, bytes)); remaining -= bytes;
  }
  const mixed = [[4, 300], [3, 400], [5, 400], [6, 500], [7, 200], [2, 300]].map(([second, bytes]) => sized(second, bytes));
  const all = [...fixed, ...mixed];
  const source = enumeration === 'forward' ? all : enumeration === 'reverse' ? [...all].reverse()
    : [...mixed.filter((_, index) => index % 2), ...fixed.slice(0, 16).reverse(), ...mixed.filter((_, index) => !(index % 2)), ...fixed.slice(16)];
  for (const [index, value] of source.entries()) {
    const uuid = `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
    await writeFile(join(parent, `usage-${uuid}.jsonl`), value.line, { mode: 0o600 });
  }
  assert.deepEqual(await storeAt(parent).export(), result('truncated', fixed.length + 3));
  const bytes = await readFile(join(parent, 'usage-export.jsonl'));
  assert.equal(bytes.length, usageLimits.parentBytes);
  const lines = bytes.toString('utf8').split('\n').filter(Boolean).map(line => line + '\n');
  assert.deepEqual(new Set(lines), new Set([...fixed, ...mixed.filter(value => [4, 6, 7].includes(value.second))].map(value => value.line)));
  const times = lines.map(line => Date.parse(JSON.parse(line).at));
  assert.deepEqual(times, [...times].sort((a, b) => a - b), 'publish in chronological order');
  assert.equal((await readdir(parent)).filter(name => /^usage-[a-f0-9-]{36}\.jsonl$/.test(name)).length, source.length);
});

for (const fault of ['directory', 'unreadable', 'publication']) test(`an unusable export copy cannot stop source expiry or usage recording (${fault})`, async t => {
  const parent = await temporaryDirectory(t, 'sek-export-expiry-fault-'), copy = join(parent, 'usage-export.jsonl');
  const expired = row(now - 31 * 86400_000), fresh = row(now - 86400_000), added = row();
  await segment(parent, serialise(expired) + serialise(fresh));
  const store = new UsageStore(parent, parent, async () => true, undefined, () => now);
  if (fault === 'directory') await mkdir(copy, { mode: 0o700 });
  else {
    await writeFile(copy, (fault === 'publication' ? serialise(expired) : '') + serialise(fresh), { mode: 0o600 });
    if (fault === 'unreadable') {
      const read = store.read.bind(store);
      store.read = (path, maximum) => path === copy ? Promise.reject(Object.assign(Error('Fabricated export read failure'), { code: 'EIO' })) : read(path, maximum);
    } else {
      const rename = fs.rename;
      cleanupAfterTest(t, () => { fs.rename = rename; syncBuiltinESMExports(); }, 'close');
      fs.rename = (from, to) => basename(String(to)) === 'usage-export.jsonl'
        ? Promise.reject(Object.assign(Error('Fabricated export publication failure'), { code: 'EIO' })) : rename(from, to);
      syncBuiltinESMExports();
    }
  }
  assert.equal(await store.append(added), 'recorded');
  const rows = [];
  for (const name of await readdir(parent)) if (/^usage-[a-f0-9-]{36}\.jsonl$/.test(name))
    rows.push(...(await readFile(join(parent, name), 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse));
  assert.deepEqual(new Set(rows.map(value => value.session)), new Set([fresh.session, added.session]));
  assert.ok(rows.every(value => usageRowSchema.safeParse(value).success));
  if (fault === 'directory') assert.equal((await lstat(copy)).isDirectory(), true);
  else assert.equal(await readFile(copy, 'utf8'), (fault === 'publication' ? serialise(expired) : '') + serialise(fresh));
});

test('export-expiry containment refuses a changed root on POSIX and a held Windows root cannot be swapped', async t => {
  const outer = await temporaryDirectory(t, 'sek-export-expiry-root-'), parent = join(outer, 'logs'), displaced = join(outer, 'displaced');
  await mkdir(parent, { mode: 0o700 });
  const path = await segment(parent, serialise(row())), copy = join(parent, 'usage-export.jsonl');
  await writeFile(copy, serialise(row()), { mode: 0o600 });
  const store = new UsageStore(parent, parent, async () => true, undefined, () => now), read = store.read.bind(store);
  let attempted = false, swapError;
  store.read = async (path, maximum) => {
    if (path === copy) {
      attempted = true;
      try { await rename(parent, displaced); }
      catch (error) { swapError = error; throw error; }
      await mkdir(parent, { mode: 0o700 });
      throw Object.assign(Error('Fabricated export read failure'), { code: 'EIO' });
    }
    return read(path, maximum);
  };
  const added = row(), outcome = await store.append(added);
  assert.equal(attempted, true, 'the export read must reach the swap attempt');
  if (process.platform === 'win32') {
    // The native lock prevents the rename; export failure is contained and the
    // unchanged source root remains eligible for recording.
    assert.ok(['EPERM', 'EACCES', 'EBUSY'].includes(swapError?.code));
    assert.equal(outcome, 'recorded');
    await assert.rejects(lstat(displaced), { code: 'ENOENT' });
    assert.ok((await lstat(path)).isFile());
    assert.ok((await lstat(copy)).isFile());
    const rows = [];
    for (const name of await readdir(parent)) if (/^usage-[a-f0-9-]{36}\.jsonl$/.test(name))
      rows.push(...(await readFile(join(parent, name), 'utf8')).trim().split('\n').map(JSON.parse));
    assert.ok(rows.some(value => value.session === added.session));
    return;
  }
  assert.equal(swapError, undefined);
  assert.equal(outcome, 'unavailable');
  assert.ok((await lstat(join(displaced, basename(path)))).isFile());
  assert.deepEqual(await readdir(parent), []);
});

test('a usage root swapped before lock acquisition refuses recording on every platform', async t => {
  const outer = await temporaryDirectory(t, 'sek-export-root-before-lock-'), parent = join(outer, 'logs'), displaced = join(outer, 'earlier');
  await mkdir(parent, { mode: 0o700 });
  const bytes = serialise(row()), source = await segment(parent, bytes);
  const store = new UsageStore(parent, parent, async () => true, undefined, () => now, undefined, async (path, options) => {
    // No open lock handle exists yet, so this substitution can occur on Windows too.
    await rename(parent, displaced); await mkdir(parent, { mode: 0o700 });
    return acquireUsageLock(path, options);
  });
  assert.equal(await store.append(row()), 'unavailable');
  assert.equal(await readFile(join(displaced, basename(source)), 'utf8'), bytes);
  assert.deepEqual(await readdir(parent), ['.usage.lock']);
});

for (const code of ['WRITER_BUSY', 'WRITER_UNAVAILABLE', 'DRIVE_UNSUPPORTED']) test(`export cannot mutate without its existing usage lock: ${code}`, async t => {
  const parent = await temporaryDirectory(t, 'sek-export-lock-'), source = serialise(row());
  const path = await segment(parent, source), previous = join(parent, 'usage-export.jsonl');
  await writeFile(previous, 'Earlier fabricated export', { mode: 0o600 });
  const store = storeAt(parent, { lock: async (lock, options) => {
    assert.equal(lock, join(parent, '.usage.lock')); assert.equal(options.budgetMs, 1000);
    throw Object.assign(Error('Fabricated lock failure'), { code });
  } });
  assert.deepEqual(await store.export(), result('failed', 0));
  assert.equal(await readFile(previous, 'utf8'), 'Earlier fabricated export');
  assert.equal(await readFile(path, 'utf8'), source);
});

for (const bad of ['not JSON\n', serialise({ ...row(), text: 'Fabricated private text' }), serialise({ ...row(), name: 'Fabricated name' }), serialise({ ...row(), path: '/fabricated/private' })])
  test('invalid or private row fields fail the whole export while preserving every source and earlier export', async t => {
    const parent = await temporaryDirectory(t, 'sek-export-invalid-'), previous = join(parent, 'usage-export.jsonl');
    const source = await segment(parent, bad);
    await writeFile(previous, 'Earlier fabricated export', { mode: 0o600 });
    const reply = await storeAt(parent).export();
    assert.deepEqual(reply, result('failed', 0));
    assert.equal(JSON.stringify(reply).includes(parent), false);
    assert.equal(await readFile(source, 'utf8'), bad);
    assert.equal(await readFile(previous, 'utf8'), 'Earlier fabricated export');
  });

for (const entry of ['source', 'destination', 'process']) for (const kind of ['symbolic', 'hard']) {
  if (entry === 'process' && kind === 'hard') continue;
  test(`${kind} links at the ${entry} are refused without unlinking any entry`, async t => {
    const parent = await temporaryDirectory(t, 'sek-export-link-'), outside = await temporaryDirectory(t, 'sek-export-outside-');
    const target = join(outside, 'fabricated-target'), targetBytes = serialise(row()); await writeFile(target, targetBytes, { mode: 0o600 });
    const path = join(parent, entry === 'source' ? `usage-${randomUUID()}.jsonl` : entry === 'destination' ? 'usage-export.jsonl' : randomUUID());
    try {
      if (entry === 'process') await symlink(outside, path, process.platform === 'win32' ? 'junction' : 'dir');
      else if (kind === 'symbolic') await symlink(target, path);
      else await link(target, path);
    } catch (error) {
      if (kind !== 'symbolic' || process.platform !== 'win32' || error.code !== 'EPERM') throw error;
      t.skip('Windows symlink privilege is unavailable'); return;
    }
    const before = await lstat(path);
    assert.deepEqual(await storeAt(parent).export(), result('failed', 0));
    assert.equal((await lstat(path)).ino, before.ino);
    assert.equal(await readFile(target, 'utf8'), targetBytes);
  });
}

for (const unsafe of ['oversized', 'directory', 'permissions']) test(`unsafe ${unsafe} source is preserved on failure`, async t => {
  if (unsafe === 'permissions' && process.platform === 'win32') { t.skip('POSIX mode-bit assertion'); return; }
  const parent = await temporaryDirectory(t, 'sek-export-unsafe-'), path = join(parent, `usage-${randomUUID()}.jsonl`);
  if (unsafe === 'directory') await mkdir(path);
  else await writeFile(path, unsafe === 'oversized' ? 'x'.repeat(usageLimits.segmentBytes + 1) : serialise(row()), { mode: 0o600 });
  if (unsafe === 'permissions') await chmod(path, 0o644);
  const before = await lstat(path);
  assert.deepEqual(await storeAt(parent).export(), result('failed', 0));
  assert.equal((await lstat(path)).ino, before.ino);
  await assert.rejects(lstat(join(parent, 'usage-export.jsonl')), { code: 'ENOENT' });
});

test('atomic publication failure preserves sources and the earlier export', async t => {
  const fs = (await import('node:fs/promises')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const parent = await temporaryDirectory(t, 'sek-export-publish-failure-'), path = await segment(parent, serialise(row()));
  const previous = join(parent, 'usage-export.jsonl'); await writeFile(previous, 'Earlier fabricated export', { mode: 0o600 });
  const move = fs.rename;
  let attempted = false;
  fs.rename = async (source, destination) => {
    // Linux publishes relative to a held directory through /proc/self/fd.
    if (basename(String(destination)) === 'usage-export.jsonl') {
      attempted = true;
      throw Object.assign(Error('Fabricated publication failure'), { code: 'EIO' });
    }
    return move(source, destination);
  };
  syncBuiltinESMExports();
  try { assert.deepEqual(await storeAt(parent).export(), result('failed', 0)); }
  finally { fs.rename = move; syncBuiltinESMExports(); }
  assert.equal(attempted, true, 'the publication must reach the injected rename failure');
  assert.equal(await readFile(previous, 'utf8'), 'Earlier fabricated export');
  assert.equal(usageRowSchema.safeParse(JSON.parse(await readFile(path, 'utf8'))).success, true);
  assert.deepEqual((await readdir(parent)).filter(name => name.startsWith('.pending-')), []);
});

test('failed export cleanup preserves a temporary replaced by an unsafe link', async t => {
  const fs = (await import('node:fs/promises')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const parent = await temporaryDirectory(t, 'sek-export-temporary-swap-'), source = await segment(parent, serialise(row()));
  const outside = await temporaryDirectory(t, 'sek-export-temporary-outside-'), target = join(outside, 'fabricated-target');
  const original = 'Fabricated target kept unchanged'; await writeFile(target, original, { mode: 0o600 });
  const probe = join(outside, 'probe');
  try { await symlink(target, probe); await unlink(probe); }
  catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    t.skip('Windows symlink privilege is unavailable'); return;
  }
  const previous = join(parent, 'usage-export.jsonl'); await writeFile(previous, 'Earlier fabricated export', { mode: 0o600 });
  const open = fs.open;
  let temporary;
  fs.open = async (path, ...args) => {
    const handle = await open(path, ...args);
    if (!temporary && String(path).split(/[\\/]/).at(-1).startsWith('.pending-')) {
      // The held Linux descriptor closes before the post-export assertion.
      temporary = join(parent, basename(String(path)));
      await unlink(path); await symlink(target, path);
    }
    return handle;
  };
  syncBuiltinESMExports();
  try { assert.deepEqual(await storeAt(parent).export(), result('failed', 0)); }
  finally { fs.open = open; syncBuiltinESMExports(); }
  assert.ok(temporary);
  assert.equal((await lstat(temporary)).isSymbolicLink(), true, 'cleanup must not unlink the substituted entry');
  assert.equal(await readFile(target, 'utf8'), original);
  assert.equal(await readFile(previous, 'utf8'), 'Earlier fabricated export');
  assert.equal(usageRowSchema.safeParse(JSON.parse(await readFile(source, 'utf8'))).success, true);
});

for (const replacement of ['directory', 'link']) test(`a usage-root swap to a ${replacement} is refused or prevents publication and preserves the earlier export`, async t => {
  const outer = await temporaryDirectory(t, 'sek-export-root-swap-'), parent = join(outer, 'logs'), displaced = join(outer, 'earlier');
  const outside = await temporaryDirectory(t, 'sek-export-swap-outside-');
  await mkdir(parent, { mode: 0o700 }); await segment(parent, serialise(row()));
  await writeFile(join(parent, 'usage-export.jsonl'), 'Earlier fabricated export', { mode: 0o600 });
  const store = storeAt(parent), read = store.read.bind(store);
  let swapped = false, attempted = false, swapError;
  store.read = async (path, maximum) => {
    const content = await read(path, maximum);
    if (!swapped && /^usage-[a-f0-9-]{36}\.jsonl$/.test(path.split(/[\\/]/).at(-1))) {
      attempted = true;
      try { await rename(parent, displaced); }
      catch (error) { swapError = error; throw error; }
      swapped = true;
      if (replacement === 'directory') await mkdir(parent, { mode: 0o700 });
      else await symlink(outside, parent, process.platform === 'win32' ? 'junction' : 'dir');
    }
    return content;
  };
  assert.deepEqual(await store.export(), result('failed', 0));
  assert.equal(attempted, true, 'the source read must reach the swap attempt');
  if (process.platform === 'win32') {
    // The share-denying lock keeps its parent in place until export returns.
    assert.ok(['EPERM', 'EACCES', 'EBUSY'].includes(swapError?.code));
    assert.equal(swapped, false);
    await assert.rejects(lstat(displaced), { code: 'ENOENT' });
    assert.equal(await readFile(join(parent, 'usage-export.jsonl'), 'utf8'), 'Earlier fabricated export');
    assert.deepEqual(await readdir(outside), []);
    return;
  }
  assert.equal(swapped, true);
  assert.equal(swapError, undefined);
  assert.equal(await readFile(join(displaced, 'usage-export.jsonl'), 'utf8'), 'Earlier fabricated export');
  assert.deepEqual(await readdir(outside), []);
  assert.deepEqual(await readdir(parent), []);
});

test('export drains a preceding queued append and captures it without requiring logging permission', async t => {
  const parent = await temporaryDirectory(t, 'sek-export-drain-'), entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const store = new UsageStore(parent, parent, async () => { entered.resolve(); await resume.promise; return true; }, async () => {}, () => now);
  const expected = row(), append = store.append(expected);
  await entered.promise;
  let settled = false;
  const exported = store.export().then(reply => { settled = true; return reply; });
  await Promise.resolve(); assert.equal(settled, false);
  resume.resolve(); assert.equal(await append, 'recorded');
  assert.deepEqual(await exported, result('exported', 1));
  assert.equal(await readFile(join(parent, 'usage-export.jsonl'), 'utf8'), serialise(expected));
});

test('a destination introduced during the snapshot is preserved instead of overwritten', async t => {
  const parent = await temporaryDirectory(t, 'sek-export-destination-race-'), source = await segment(parent, serialise(row()));
  const destination = join(parent, 'usage-export.jsonl'), store = storeAt(parent), read = store.read.bind(store);
  store.read = async (path, maximum) => {
    const content = await read(path, maximum);
    if (path === source) await writeFile(destination, 'Fabricated concurrent destination', { mode: 0o600 });
    return content;
  };
  assert.deepEqual(await store.export(), result('failed', 0));
  assert.equal(await readFile(destination, 'utf8'), 'Fabricated concurrent destination');
  assert.equal(usageRowSchema.safeParse(JSON.parse(await readFile(source, 'utf8'))).success, true);
});

for (const code of ['EIO', 'EMFILE', 'EAGAIN']) test(`a transient source read failure preserves the source and earlier export: ${code}`, async t => {
  const parent = await temporaryDirectory(t, 'sek-export-transient-'), bytes = serialise(row()), source = await segment(parent, bytes);
  const destination = join(parent, 'usage-export.jsonl'); await writeFile(destination, 'Earlier fabricated export', { mode: 0o600 });
  const store = storeAt(parent), read = store.read.bind(store);
  store.read = async (path, maximum) => {
    if (path === source) throw Object.assign(Error('Fabricated transient failure'), { code });
    return read(path, maximum);
  };
  assert.deepEqual(await store.export(), result('failed', 0));
  assert.equal(await readFile(destination, 'utf8'), 'Earlier fabricated export');
  assert.equal(await readFile(source, 'utf8'), bytes);
});

test('lost usage-lock ownership after reading refuses publication and keeps the earlier export', async t => {
  const parent = await temporaryDirectory(t, 'sek-export-lock-lost-'), source = await segment(parent, serialise(row()));
  const previous = join(parent, 'usage-export.jsonl'); await writeFile(previous, 'Earlier fabricated export', { mode: 0o600 });
  let held = true;
  const store = storeAt(parent, { lock: async () => Object.assign(async () => {}, { verify: async () => {
    if (!held) throw Object.assign(Error('Fabricated ownership loss'), { code: 'WRITER_UNAVAILABLE' });
  } }) });
  const read = store.read.bind(store);
  store.read = async (path, maximum) => { const content = await read(path, maximum); if (path === source) held = false; return content; };
  assert.deepEqual(await store.export(), result('failed', 0));
  assert.equal(await readFile(previous, 'utf8'), 'Earlier fabricated export');
});

test('expiry and refusal cleanup include export rows and only recognised export temporaries', async t => {
  const parent = await temporaryDirectory(t, 'sek-export-expiry-'), path = join(parent, 'usage-export.jsonl');
  const fresh = serialise(row()), old = serialise(row(now - 31 * 86400_000));
  await writeFile(path, old + fresh, { mode: 0o600 });
  const pending = join(parent, `.pending-${randomUUID()}-${Buffer.from('usage-export.jsonl').toString('base64url')}`), unrelated = join(parent, '.pending-unrecognised-export');
  await writeFile(pending, 'Fabricated interrupted snapshot', { mode: 0o600 });
  await writeFile(unrelated, 'Fabricated unrelated file', { mode: 0o600 });
  const store = storeAt(parent);
  await store.maintain();
  assert.equal(await readFile(path, 'utf8'), fresh);
  await assert.rejects(lstat(pending), { code: 'ENOENT' });
  assert.equal(await readFile(unrelated, 'utf8'), 'Fabricated unrelated file');
  await new UsageStore(parent, parent, async () => false, async () => {}, () => now + 31 * 86400_000).maintain();
  await assert.rejects(lstat(path), { code: 'ENOENT' });
  await writeFile(path, fresh, { mode: 0o600 });
  await store.remove();
  await assert.rejects(lstat(path), { code: 'ENOENT' });
  assert.equal(await readFile(unrelated, 'utf8'), 'Fabricated unrelated file');
});

async function stdio(t, options = {}) {
  const f = await fixture();
  cleanupAfterTest(t, async () => { const { rm } = await import('node:fs/promises'); await rm(f.root, { recursive: true, force: true }); });
  const outer = await temporaryDirectory(t, 'sek-export-stdio-'), state = join(outer, 'state');
  const local = join(outer, 'local-app-data'); await mkdir(local, { mode: 0o700 });
  const logs = options.fallback ? process.platform === 'win32' ? join(local, 'sekundanten', 'logs') : join(state, 'logs') : join(outer, 'logs');
  const developer = options.developer ?? false;
  if (options.rows) {
    await mkdir(logs, { recursive: true, mode: 0o700 });
    await segment(logs, options.rows);
  }
  const source = join(outer, 'source.md'); await writeFile(source, 'Fabricated source material.\n');
  const args = options.profile ? ['--experiment', options.profile,
    ...(options.profile === 'making-content-intelligible' ? ['--source', source, '--source-origin', 'Fabricated source'] : [])]
    : ['--bundle', f.path, ...(options.mode === 'box' ? [] : ['--workspace-parent', f.root])];
  const client = new Client({ name: 'fabricated-export', version: '1' }, options.language
    ? { capabilities: { experimental: { 'nova-ps-extension': { personLanguage: options.language } } } } : undefined);
  cleanupAfterTest(t, () => client.close(), 'close');
  await client.connect(new StdioClientTransport({ command: process.execPath, stderr: 'pipe', args: ['dist/index.js', ...args,
    '--developer-mode', String(developer), ...(options.fallback ? [] : ['--log-dir', logs]),
    ...(options.route ? ['--route', options.route, '--client-label', 'fabricated-export'] : []),
    ...(options.bridge ? ['--connection-mode', 'bridged'] : []), ...(options.mode ? ['--mode', options.mode, '--client-label', 'fabricated-export'] : [])],
  env: { ...process.env, ...await fixtureCredential(outer), SEKUNDANTEN_STATE_DIR: state, LOCALAPPDATA: local } }));
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  return { ...f, outer, state, logs, client, call };
}

for (const developer of [true, false]) test(`real client exports on request, before setup and with developer mode ${developer}`, { timeout: testTime(30000) }, async t => {
  const f = await stdio(t, { developer, fallback: true });
  const tool = (await f.client.listTools()).tools.find(tool => tool.name === 'usage_export_sek');
  assert.ok(tool); assert.equal(tool.inputSchema.additionalProperties, false);
  assert.deepEqual(Object.keys(tool.outputSchema.properties).sort(), ['entries', 'file', 'status']);
  const empty = await f.call('usage_export_sek');
  assert.deepEqual(empty.structuredContent, result('empty', 0));
  assert.deepEqual(JSON.parse(empty.content[0].text), empty.structuredContent);
  assert.equal(empty.content[1].text, usageExportTexts.empty.sv);
  await assert.rejects(lstat(f.logs), { code: 'ENOENT' });
  const location = join(f.root, 'Study');
  const asked = (await f.call('init_workspace_sek', { location })).structuredContent;
  assert.equal((await f.call('init_workspace_sek', { location, confirm: asked.confirmation.token })).structuredContent.ok, true);
  if (!developer) {
    // Ordinary mode creates diagnostics only; Windows usage has a separate root.
    await mkdir(f.logs, { recursive: true, mode: 0o700 });
    await segment(f.logs, serialise(row(Date.now())));
  }
  await f.call('sekundanten_start');
  const exported = await f.call('usage_export_sek');
  assert.equal(exported.structuredContent.status, 'exported');
  assert.equal(exported.content[1].text, usageExportTexts.exported.sv);
  assert.deepEqual(Object.keys(exported.structuredContent).sort(), ['entries', 'file', 'status']);
  for (const secret of [f.root, f.logs, f.state, location]) assert.equal(JSON.stringify(exported).includes(secret), false);
  const bytes = await readFile(join(f.logs, 'usage-export.jsonl'), 'utf8');
  const values = bytes.trim().split('\n').map(JSON.parse);
  assert.equal(values.length, exported.structuredContent.entries);
  assert.ok(values.every(value => usageRowSchema.safeParse(value).success));
  if (developer) assert.ok(values.some(value => value.kind === 'call' && value.tool === 'sekundanten_start'), 'preceding observer work is drained');
  else assert.equal(values.length, 1, 'disabled mode exports the retained row without adding usage');
  assert.equal(values.some(value => value.kind === 'call' && value.tool === 'usage_export_sek'), false, 'the current call follows its snapshot');
});

test('an ordinary connection can export retained rows before a workspace choice', async t => {
  const kept = serialise(row(Date.now()));
  const f = await stdio(t, { developer: false, rows: kept });
  assert.deepEqual((await f.call('usage_export_sek')).structuredContent, result('exported', 1));
  assert.equal(await readFile(join(f.logs, 'usage-export.jsonl'), 'utf8'), kept);
});

for (const language of ['sv', 'en']) test(`export status wording follows the announced ${language} language without a path`, async t => {
  const f = await stdio(t, { language, rows: serialise(row(Date.now())) });
  const reply = await f.call('usage_export_sek');
  assert.equal(reply.content[1].text, usageExportTexts.exported[language]);
  for (const path of [f.logs, f.state, f.root]) assert.equal(JSON.stringify(reply).includes(path), false);
  assert.deepEqual(reply.structuredContent, result('exported', 1));
});

for (const options of [{ route: 'shell' }, { bridge: true }, { mode: 'box' },
  { profile: 'making-content-intelligible' }, { profile: 'reviewing-and-reworking-text' }])
  test(`usage export is neither listed nor callable on excluded launch ${JSON.stringify(options)}`, async t => {
    const f = await stdio(t, options);
    assert.equal((await f.client.listTools()).tools.some(tool => tool.name === 'usage_export_sek'), false);
    assert.equal((await f.call('usage_export_sek')).isError, true);
    await assert.rejects(lstat(join(f.logs, 'usage-export.jsonl')), { code: 'ENOENT' });
  });

test('export refuses extra arguments before changing an existing export', async t => {
  const f = await stdio(t, { rows: serialise(row(Date.now())) });
  const path = join(f.logs, 'usage-export.jsonl'), previous = serialise(row(Date.now()));
  await writeFile(path, previous, { mode: 0o600 });
  for (const arguments_ of [{ destination: 'fabricated-elsewhere' }, { recipient: 'fabricated-recipient' }, { text: 'Fabricated private content' }])
    assert.equal((await f.call('usage_export_sek', arguments_)).isError, true);
  assert.equal(await readFile(path, 'utf8'), previous);
});

test('the real tool reports a busy export with exactly three fields and fixed path-free wording', { timeout: testTime(15000) }, async t => {
  const f = await stdio(t, { rows: serialise(row(Date.now())) });
  const previous = join(f.logs, 'usage-export.jsonl'), previousBytes = serialise(row(Date.now()));
  await writeFile(previous, previousBytes, { mode: 0o600 });
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const held = storeAt(f.logs).control(async () => { entered.resolve(); await resume.promise; });
  await entered.promise;
  try {
    const reply = await f.call('usage_export_sek');
    assert.deepEqual(reply.structuredContent, result('failed', 0));
    assert.equal(reply.isError, true);
    assert.equal(reply.content[1].text, usageExportTexts.failed.sv);
    assert.equal(JSON.stringify(reply).includes(f.logs), false);
    assert.equal(await readFile(previous, 'utf8'), previousBytes);
  } finally { resume.resolve(); await held; }
});

test('three real processes export while appending, rotating and expiring the same log parent', { timeout: testTime(45000) }, async t => {
  const { spawn } = await import('node:child_process');
  const { setTimeout: pause } = await import('node:timers/promises');
  const parent = await temporaryDirectory(t, 'sek-export-processes-');
  await segment(parent, serialise(row(now - 31 * 86400_000)));
  const source = `
    import { UsageStore } from ${JSON.stringify(new URL('../dist/usage-log.js', import.meta.url).href)};
    import { mkdir } from 'node:fs/promises'; import { join } from 'node:path'; import { randomUUID } from 'node:crypto';
    const parent = process.argv[1], now = Number(process.argv[2]), directory = join(parent, randomUUID());
    await mkdir(directory, { mode: 0o700 });
    const store = new UsageStore(directory, parent, async () => true, async () => {}, () => now,
      { segmentBytes: 480, parentBytes: 4000, maxAgeDays: 30 });
    async function retry(work, successful) {
      for (let attempt = 0; attempt < 15; attempt++) { const value = await work(); if (successful(value)) return value; }
      throw Error('Fabricated concurrent operation did not settle');
    }
    process.on('message', async () => {
      try {
        for (let index = 0; index < 6; index++) {
          await retry(() => store.append({ at: new Date(now - index).toISOString(), kind: 'connection.open',
            session: randomUUID(), route: 'client', client: 'unknown', serviceVersion: '0.0.0' }), value => value === 'recorded');
          await store.maintain();
          const value = await retry(() => store.export(), value => value.status === 'exported' || value.status === 'truncated');
          process.send({ snapshot: value });
        }
        process.send({ done: true });
      } catch { process.send({ failed: true }); }
    }); process.send({ ready: true });
  `;
  const peers = await Promise.all(Array.from({ length: 3 }, async () => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', source, parent, String(now)], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    const closed = new Promise(resolve => child.once('close', resolve));
    cleanupAfterTest(t, async () => { if (child.exitCode === null) child.kill('SIGKILL'); await closed; }, 'close');
    const ready = Promise.withResolvers(), done = Promise.withResolvers();
    const snapshots = [];
    child.on('message', value => {
      if (value.ready) ready.resolve();
      if (value.snapshot) snapshots.push(value.snapshot);
      if (value.done) done.resolve();
      if (value.failed) done.reject(Error('Fabricated concurrent operation failed'));
    });
    await ready.promise;
    return { child, done: done.promise, snapshots };
  }));
  let complete = false, observations = 0;
  const finished = Promise.all(peers.map(peer => peer.done)).finally(() => { complete = true; });
  for (const peer of peers) peer.child.send('run');
  while (!complete) {
    const content = await readFile(join(parent, 'usage-export.jsonl')).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
    if (content) {
      assert.ok(content.length <= 4000);
      const values = content.toString().trim().split('\n').filter(Boolean).map(JSON.parse);
      assert.ok(values.every(value => usageRowSchema.safeParse(value).success && Date.parse(value.at) >= now - 30 * 86400_000));
      observations++;
    }
    await pause(5);
  }
  await finished;
  assert.ok(observations > 0, 'complete snapshots must be observable while writers race');
  for (const peer of peers) {
    assert.equal(peer.snapshots.length, 6);
    assert.ok(peer.snapshots.every(value => value.entries > 0));
  }
});
