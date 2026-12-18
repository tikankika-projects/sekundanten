import { constants as probeFlags } from 'node:fs';
import { open as probeOpen } from 'node:fs/promises';
import { createServer as probeServer, createConnection as probeConnection } from 'node:net';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, link, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { createUsageLock, createUsageRows, familyTexts, openUsageLog, resolveUsageFolders } from '../src/usage-log.ts';

const storeNeeds = process.platform === 'win32' ? ['an exclusive file lock'] : ['a Unix socket'];
const symlinkNeeds = process.platform === 'win32' ? ['a file symlink'] : [];
const facilities = await probeFacilities([...storeNeeds, ...symlinkNeeds]);
const fileSymlinkSkip = facilities['a file symlink'] ? 'Windows refused symbolic links; Developer Mode or the symlink privilege is required' : false;
async function probeFacilities(needs) {
  const refused = {}, root = await realpath(await mkdtemp(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'uf-')));
  try {
    if (needs.includes('a file symlink')) {
      const target = join(root, 'target');
      await writeFile(target, 'fabricated probe', { mode: 0o600 });
      try { await symlink(target, join(root, 'link'), 'file'); }
      catch (error) { if (error.code !== 'EPERM') throw error; refused['a file symlink'] = error; }
    }
    if (needs.includes('a Unix socket')) {
      const server = probeServer(peer => peer.destroy()); let peer;
      try {
        const pathname = join(root, 's');
        await new Promise((resolve, reject) => { server.once('error', reject); server.listen(pathname, resolve); });
        await new Promise((resolve, reject) => {
          peer = probeConnection(pathname); peer.once('error', reject);
          peer.once('connect', () => { peer.destroy(); resolve(); });
        });
      } catch (error) { refused['a Unix socket'] = error; }
      finally {
        peer?.destroy();
        if (server.listening) await new Promise(resolve => server.close(error => { if (error) refused['a Unix socket'] = error; resolve(); }));
      }
    }
    if (needs.includes('an exclusive file lock')) {
      let file, second;
      try {
        if (process.platform === 'win32') {
          const flags = probeFlags.O_RDWR | probeFlags.O_CREAT | 0x10000000;
          file = await probeOpen(join(root, 'lock'), flags, 0o600);
          try { second = await probeOpen(join(root, 'lock'), flags, 0o600); }
          catch (error) { if (error.code !== 'EBUSY') throw error; }
        }
      } catch (error) { refused['an exclusive file lock'] = error; }
      finally {
        for (const handle of [second, file]) {
          try { await handle?.close(); } catch (error) { refused['an exclusive file lock'] ??= error; }
        }
      }
    }
  } finally { await rm(root, { recursive: true, force: true }); }
  return refused;
}
function withFacilities(needs, run, results = facilities) {
  return (...args) => {
    for (const need of needs) {
      const error = results[need];
      if (error) throw new Error(`This test needs ${need}, and this environment refused it (${error.code ?? 'no code'}). Run it outside the sandbox.`);
    }
    return run(...args);
  };
}
function facilityTest(needs, name, ...args) {
  const run = args.pop();
  return test(name, ...args, withFacilities(needs, run));
}
const storeTest = (...args) => facilityTest(storeNeeds, ...args);

const day = 86400_000, segmentBytes = 512 * 1024, defaultExportBytes = 16 * 1024 * 1024;
const fileName = 'usage-export.jsonl';
const facts = { tool: 'inspect', outcome: 'ok', code: 'OK', durationMs: 2, resultBytes: 42 };
const line = value => Buffer.from(JSON.stringify(value) + '\n');
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const pending = pathname => basename(pathname).startsWith('.usage-pending-');
const nextTurn = () => new Promise(resolve => setImmediate(resolve));
const clocks = new WeakMap();
function controlledClock(t, timers = true) {
  let clock = clocks.get(t);
  if (!clock) {
    let time = 0, ticking = false;
    t.mock.method(performance, 'now', () => time);
    clock = {
      advance(ms) { time += ms; if (ticking) t.mock.timers.tick(ms); },
      timers() { if (!ticking) { t.mock.timers.enable({ apis: ['setTimeout'] }); ticking = true; } },
      get now() { return time; },
    };
    clocks.set(t, clock);
  }
  if (timers) clock.timers();
  return clock;
}
// Reach real contention, then spend the exact acquisition budget on the controlled clock.
async function underContention(t, settings, budget, start = next => createUsageLock(next).acquire(budget)) {
  const clock = controlledClock(t), reached = (() => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; })();
  let settled = false, bound = false, closed = false;
  const hooks = settings.testHooks;
  const contender = { ...settings, testHooks: { ...hooks, lockStep: async (...args) => {
    await hooks.lockStep?.(...args);
    if (args[0] === 'bound') bound = true;
    if (args[0] === 'contended') reached.resolve();
    if (args[0] === 'closed') closed = true;
  } } };
  const observed = Promise.resolve(start(contender)).then(value => { settled = true; return { value }; }, error => { settled = true; return { error }; });
  await Promise.race([reached.promise, observed.then(() => assert.fail('the operation did not reach contention'))]);
  clock.advance(budget - 1); await nextTurn();
  assert.equal(settled, false, 'contention cannot finish before its controlled budget');
  clock.advance(1); await nextTurn();
  assert.equal(settled, true, 'contention finishes at its controlled deadline');
  const outcome = await observed;
  // Expiry returns before an in-flight filesystem callback releases the claim.
  while (bound && !closed) { await nextTurn(); clock.advance(0); }
  if (outcome.error) throw outcome.error;
  return outcome.value;
}
function delayNextClaim(settings, t) {
  const clock = controlledClock(t, false);
  const previous = settings.testHooks.lockStep;
  let delayed = false;
  settings.testHooks.lockStep = async (...args) => {
    await previous?.(...args);
    if (args[0] === 'claim' && !delayed) { delayed = true; clock.advance(1500); }
  };
  return () => assert.equal(delayed, true, 'the uncontended claim reached its delay');
}
async function fixture(run) {
  // A short /tmp root keeps POSIX pathname sockets within their byte limits.
  const root = await realpath(await mkdtemp(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'ul-')));
  let time = Date.parse('2026-01-31T12:34:56.789Z');
  const settings = {
    serviceName: 'Fabricated Service', serviceVersion: '1.0.0', enabled: true, explicit: true,
    toolSuffix: 'xx', usageFolderName: 'fabricated-service', tools: ['inspect'], writingTools: [],
    documentKinds: ['draft'], clients: ['fabricated-client'], outcomes: ['ok'], codes: ['OK'], fallbackCode: 'OK',
    stateDirectory: join(root, 'state'), logDirectory: join(root, 'logs'), sharing: 'process-safe',
    texts: familyTexts('Fabricated Service'), now: () => time, lockWaitMs: 10000,
    testHooks: { platform: process.platform, lockPlatform: process.platform === 'win32' ? 'win32' : 'linux' },
  };
  const folders = resolveUsageFolders(settings), destination = join(folders.parent, fileName);
  const at = offset => new Date(time + offset).toISOString();
  const row = (offset = 0) => ({ ...createUsageRows(settings, 'client', 'fabricated-client').open(), at: at(offset) });
  const segment = async (content, directory = folders.parent, id = randomUUID()) => {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(join(folders.parent, '.usage-log-store'), '{"format":1}', { mode: 0o600 });
    const pathname = join(directory, `usage-${id}.jsonl`);
    await writeFile(pathname, content, { mode: 0o600 }); return pathname;
  };
  const copy = async content => {
    await mkdir(folders.parent, { recursive: true, mode: 0o700 });
    await writeFile(join(folders.parent, '.usage-log-store'), '{"format":1}', { mode: 0o600 });
    await writeFile(destination, content, { mode: 0o600 });
  };
  try { await run({ settings, folders, root, destination, at, row, segment, copy, advance: ms => { time += ms; } }); }
  finally { await rm(root, { recursive: true, force: true }); }
}
const failed = { status: 'failed', file: fileName, entries: 0 };
const values = bytes => bytes.toString('utf8').trim().split('\n').filter(Boolean).map(JSON.parse);

storeTest('E1 and E5: export returns exactly its status, basename and entry count with private output', async () => fixture(async ({ settings, destination, row, segment }) => {
  await segment(line(row()));
  const result = await (await openUsageLog(settings)).export();
  assert.deepEqual(result, { status: 'exported', file: fileName, entries: 1 });
  if (process.platform !== 'win32') assert.equal((await lstat(destination)).mode & 0o777, 0o600);
}));

test('E2: an absent parent stays absent and returns empty', async () => fixture(async ({ settings, root }) => {
  assert.deepEqual(await (await openUsageLog(settings)).export(), { status: 'empty', file: fileName, entries: 0 });
  assert.deepEqual(await readdir(root), []);
}));

storeTest('E2: only expired source rows yield an empty copy without changing the source', async () => fixture(async ({ settings, destination, row, segment }) => {
  const content = line(row(-31 * day)), source = await segment(content);
  assert.deepEqual(await (await openUsageLog(settings)).export(), { status: 'empty', file: fileName, entries: 0 });
  assert.equal((await readFile(destination)).length, 0); assert.deepEqual(await readFile(source), content);
}));

storeTest('Y4: the default export read cap is exactly 16 MiB without a large file', async () => fixture(async ({ settings, destination, copy }) => {
  await copy(Buffer.alloc(0));
  for (const reportedBytes of [defaultExportBytes, defaultExportBytes + 1]) {
    let read = false;
    settings.testHooks.open = async (pathname, ...args) => {
      const file = await open(pathname, ...args);
      if (pathname === destination) {
        const stat = file.stat.bind(file);
        file.stat = async (...options) => { const value = await stat(...options); value.size = BigInt(reportedBytes); return value; };
        file.readFile = async () => { read = true; throw new Error('fabricated boundary read stopped'); };
      }
      return file;
    };
    assert.deepEqual(await (await openUsageLog(settings)).export(), failed);
    assert.equal(read, reportedBytes === defaultExportBytes, 'the cap must admit exactly 16 MiB and refuse the next byte before reading');
  }
  assert.equal((await lstat(destination)).size, 0);
}));

storeTest('E3 and A1d: newest rows fit within the export cap and every source byte remains', async () => fixture(async ({ settings, destination, row, segment }) => {
  const exportBytes = 16 * 1024, rowBytes = exportBytes / 32;
  settings.testHooks.exportBytes = exportBytes;
  const sources = [], bytes = [], log = await openUsageLog(settings);
  for (let i = 0; i < 33; i++) {
    const value = row(-1000 + i), encoded = JSON.stringify(value);
    const content = i === 32 ? line(value) : Buffer.from(encoded + ' '.repeat(rowBytes - Buffer.byteLength(encoded) - 1) + '\n');
    const id = `10000000-0000-4000-8000-${String(32 - i).padStart(12, '0')}`;
    bytes.push(content); sources.push(await segment(content, resolveUsageFolders(settings).parent, id));
    if (i === 31) {
      assert.deepEqual(await log.export(), { status: 'exported', file: fileName, entries: 32 });
      assert.equal((await readFile(destination)).length, exportBytes);
    }
  }
  assert.ok(Buffer.concat(bytes).length > exportBytes);
  const result = await log.export();
  assert.deepEqual(result, { status: 'truncated', file: fileName, entries: 32 });
  const exported = await readFile(destination);
  assert.ok(exported.length <= exportBytes); assert.ok(exported.equals(Buffer.concat(bytes.slice(1))), 'export must keep the newest row bytes exactly');
  for (let i = 0; i < sources.length; i++) assert.deepEqual(await readFile(sources[i]), bytes[i]);
}));

storeTest('E6: export keeps row bytes and includes the exact 30-day boundary', async () => fixture(async ({ settings, destination, row, segment }) => {
  const old = line(row(-30 * day - 1)), boundary = Buffer.from('  ' + JSON.stringify(row(-30 * day)) + ' \r\n');
  const fresh = Buffer.from('\t' + JSON.stringify(row()) + '\n');
  const source = await segment(Buffer.concat([fresh, old, boundary]));
  assert.equal((await (await openUsageLog(settings)).export()).entries, 2);
  assert.deepEqual(await readFile(destination), Buffer.concat([boundary, fresh]));
  assert.deepEqual(await readFile(source), Buffer.concat([fresh, old, boundary]));
}));

storeTest('equal timestamps use parent-first, sorted filename order and original line order', async () => fixture(async ({ settings, folders, destination, row, segment }) => {
  const a = line(row()), b = line(row()), c = line(row()), d = line(row()), e = line(row());
  let reads = 0;
  settings.testHooks.readdir = async (...args) => { reads++; return (await readdir(...args)).reverse(); };
  await segment(c, folders.parent, '10000000-0000-4000-8000-000000000002');
  await segment(Buffer.concat([a, b]), folders.parent, '10000000-0000-4000-8000-000000000001');
  await segment(d, join(folders.parent, 'a0000000-0000-4000-8000-000000000001'));
  await segment(e, join(folders.parent, 'a0000000-0000-4000-8000-000000000002'));
  assert.equal((await (await openUsageLog(settings)).export()).entries, 5);
  assert.ok(reads >= 4);
  assert.deepEqual(await readFile(destination), Buffer.concat([a, b, c, d, e]));
}));

storeTest('E7: a second export atomically replaces the one copy', async () => fixture(async ({ settings, folders, destination, row, segment }) => {
  const a = line(row(-1000)), b = line(row()); await segment(a);
  const log = await openUsageLog(settings); await log.export();
  const before = await lstat(destination, { bigint: true });
  await segment(b);
  assert.equal((await log.export()).entries, 2);
  assert.deepEqual(await readFile(destination), Buffer.concat([a, b]));
  assert.notEqual((await lstat(destination, { bigint: true })).ino, before.ino);
  assert.deepEqual((await readdir(folders.parent)).filter(name => name.includes('export')), [fileName]);
}));

storeTest('export is independent of enabled and does not touch the state folder', async () => fixture(async ({ settings, destination, row, segment }) => {
  await segment(line(row())); settings.enabled = false;
  const touched = [];
  settings.testHooks.io = (operation, pathname) => { if (pathname.startsWith(settings.stateDirectory)) touched.push(operation); };
  assert.equal((await (await openUsageLog(settings)).export()).status, 'exported');
  assert.deepEqual(touched, []); assert.equal(values(await readFile(destination)).length, 1);
}));

test('E4: unsafe configured parents return the fixed failed reply', async () => fixture(async ({ settings }) => {
  settings.logDirectory = 'fabricated-relative';
  assert.deepEqual(await (await openUsageLog(settings)).export(), failed);
}));

storeTest('A1: export refuses an invalid complete source row and preserves all neighbours', async () => fixture(async ({ settings, row, segment }) => {
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  await session.admit(true);
  const bytes = Buffer.concat([line(row()), Buffer.from('{"fabricated":"invalid"}\n'), line(row())]);
  const source = await segment(bytes);
  assert.deepEqual(await log.export(), failed); assert.deepEqual(await readFile(source), bytes);
  assert.equal(log.state, 'unusable'); assert.equal((await session.admit(true)).kind, 'stop');
}));

storeTest('export ignores an unacknowledged incomplete tail without repairing source bytes', async () => fixture(async ({ settings, destination, row, segment }) => {
  const complete = line(row()), content = Buffer.concat([complete, Buffer.from('{"incomplete":'), Buffer.from([255])]);
  const source = await segment(content);
  assert.equal((await (await openUsageLog(settings)).export()).entries, 1);
  assert.deepEqual(await readFile(destination), complete); assert.deepEqual(await readFile(source), content);
}));

for (const kind of ['hard link', 'oversized']) storeTest(`export rejects ${kind} source without deleting it`, async () => fixture(async ({ settings, root, row, segment }) => {
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  await session.admit(true);
  const bytes = kind === 'oversized' ? Buffer.alloc(segmentBytes + 1, 32) : line(row());
  const source = await segment(bytes);
  if (kind === 'hard link') await link(source, join(root, 'foreign-linked.jsonl'));
  assert.deepEqual(await log.export(), failed); assert.deepEqual(await readFile(source), bytes);
  assert.equal(log.state, 'unusable'); assert.equal((await session.admit(true)).kind, 'stop');
}));

async function heldExportPublication(delayed = false, t) {
  return fixture(async ({ settings, destination, row, segment, copy }) => {
    settings.lockWaitMs = 10000;
    const checkDelay = delayed ? delayNextClaim(settings, t) : () => {};
    const previous = line(row(-1000)); await copy(previous); await segment(line(row()));
    const entered = deferred(), held = deferred(); let done = false;
    settings.testHooks.sync = async (file, pathname) => { if (pending(pathname)) { entered.resolve(); await held.promise; } await file.sync(); };
    const exporting = (await openUsageLog(settings)).export(); exporting.then(() => { done = true; });
    await Promise.race([entered.promise, exporting.then(() => assert.fail('export did not reach its held sync'))]);
    try {
      assert.equal(done, false); assert.deepEqual(await readFile(destination), previous);
      await assert.rejects(underContention(t, settings, 500));
    } finally { held.resolve(); }
    assert.equal((await exporting).status, 'exported');
    checkDelay();
  });
}

storeTest('export publication waits for temporary sync and holds the same parent lock', { timeout: 30000 },
  t => heldExportPublication(false, t));
storeTest('delay: export publication survives a slow uncontended claim', { timeout: 30000 },
  t => heldExportPublication(true, t));

async function failedExportPublication(operation, delayed = false, t) {
  return fixture(async ({ settings, destination, row, segment, copy }) => {
    const previous = line(row(-1000)); await copy(previous); const sourceBytes = line(row()), source = await segment(sourceBytes);
    const checkDelay = delayed ? delayNextClaim(settings, t) : () => {};
    const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
    await session.admit(true);
    if (operation === 'write') settings.testHooks.write = async () => { throw new Error('fabricated export write failure'); };
    else settings.testHooks.sync = async () => { throw new Error('fabricated export sync failure'); };
    assert.deepEqual(await log.export(), failed);
    assert.deepEqual(await readFile(destination), previous); assert.deepEqual(await readFile(source), sourceBytes);
    assert.equal(log.state, 'usable'); assert.equal((await session.admit(true)).logging, true);
    checkDelay();
  });
}

for (const operation of ['write', 'sync']) {
  storeTest(`failed export ${operation} preserves the previous copy and the usable gate`,
    t => failedExportPublication(operation, false, t));
  storeTest(`delay: failed export ${operation} preserves the gate after a slow claim`, { timeout: 30000 },
    t => failedExportPublication(operation, true, t));
}

async function refusedExportCheck(delayed = false, t) {
  return fixture(async ({ settings, row, segment }) => {
    await segment(line(row()));
    const checkDelay = delayed ? delayNextClaim(settings, t) : () => {};
    const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client'); await session.admit(true);
    settings.check = async () => { throw new Error('fabricated export refusal'); };
    assert.deepEqual(await log.export(), failed); assert.equal(log.state, 'usable');
    checkDelay();
  });
}

storeTest('a refused export service check does not create a new stop', t => refusedExportCheck(false, t));
storeTest('delay: a refused export service check preserves the gate after a slow claim', { timeout: 30000 },
  t => refusedExportCheck(true, t));

storeTest('an export lock timeout leaves the gate unchanged', async t => fixture(async ({ settings, row, segment }) => {
  settings.lockWaitMs = 500; await segment(line(row()));
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client'); await session.admit(true);
  const release = await createUsageLock(settings).acquire();
  const hooks = settings.testHooks;
  try {
    assert.deepEqual(await underContention(t, settings, 500, next => { settings.testHooks = next.testHooks; return log.export(); }), failed);
    assert.equal(log.state, 'usable');
  }
  finally { settings.testHooks = hooks; await release(); }
}));

storeTest('successful export never clears an existing stop', async () => fixture(async ({ settings, row, segment }) => {
  await segment(line(row()));
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client'); await session.admit(true);
  settings.testHooks.write = async () => { throw new Error('fabricated settle failure'); };
  assert.equal((await session.settle(facts, [], true)).kind, 'cannot-write'); delete settings.testHooks.write;
  assert.equal((await log.export()).status, 'exported');
  assert.equal((await session.admit(true)).kind, 'stop');
}));

storeTest('changed source bytes during publication prevent replacement and mark unusable', async () => fixture(async ({ settings, destination, row, segment, copy }) => {
  const previous = line(row(-1000)), original = line(row()); await copy(previous); const source = await segment(original);
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client'); await session.admit(true);
  const changed = Buffer.from(' ' + original.toString('utf8'));
  settings.testHooks.sync = async (file, pathname) => { await file.sync(); if (pending(pathname)) await writeFile(source, changed); };
  assert.deepEqual(await log.export(), failed); assert.deepEqual(await readFile(destination), previous);
  assert.deepEqual(await readFile(source), changed); assert.equal(log.state, 'unusable');
}));

storeTest('a redirected process folder cannot supply an export snapshot', async () => fixture(async ({ settings, folders, root, destination, row, segment, copy }) => {
  const previous = line(row(-1000)); await copy(previous);
  const directory = join(folders.parent, randomUUID()); await segment(line(row()), directory);
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client'); await session.admit(true);
  settings.testHooks.sync = async (file, pathname) => {
    await file.sync();
    if (pending(pathname)) { await rename(directory, join(root, 'moved-source')); await mkdir(directory, { mode: 0o700 }); }
  };
  assert.deepEqual(await log.export(), failed); assert.deepEqual(await readFile(destination), previous); assert.equal(log.state, 'unusable');
}));

for (const change of ['introduced', 'replaced']) storeTest(`a destination ${change} during publication is preserved without a new stop`, async () => fixture(async ({ settings, destination, row, segment, copy }) => {
  await segment(line(row())); if (change === 'replaced') await copy(line(row(-1000)));
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client'); await session.admit(true);
  const concurrent = Buffer.from('fabricated concurrent destination');
  settings.testHooks.sync = async (file, pathname) => { await file.sync(); if (pending(pathname)) await writeFile(destination, concurrent, { mode: 0o600 }); };
  assert.deepEqual(await log.export(), failed); assert.deepEqual(await readFile(destination), concurrent); assert.equal(log.state, 'usable');
}));

storeTest('unsafe previous export targets are neither followed nor replaced', { skip: fileSymlinkSkip }, async () => fixture(async ({ settings, root, destination, row, segment }) => {
  await segment(line(row())); const foreign = join(root, 'foreign.jsonl'), bytes = line(row(-1000)); await writeFile(foreign, bytes, { mode: 0o600 });
  await symlink(foreign, destination);
  assert.deepEqual(await (await openUsageLog(settings)).export(), failed);
  assert.deepEqual(await readFile(foreign), bytes); assert.equal((await lstat(destination)).isSymbolicLink(), true);
}));

storeTest('a safe malformed previous copy can be replaced by an explicit new export', async () => fixture(async ({ settings, destination, row, segment, copy }) => {
  const bytes = line(row()); await segment(bytes); await copy(Buffer.from('fabricated old copy'));
  assert.equal((await (await openUsageLog(settings)).export()).status, 'exported'); assert.deepEqual(await readFile(destination), bytes);
}));

storeTest('A2c: every export writable open, write and rename requires a fresh service check', async () => fixture(async ({ settings, row, segment }) => {
  await segment(line(row())); let checks = 0, previous = 0;
  settings.check = async () => { checks++; };
  settings.testHooks.io = (operation, pathname) => {
    if (pending(pathname) && ['open', 'write'].includes(operation) || operation === 'rename' && basename(pathname) === fileName) {
      assert.ok(checks > previous, `no new service check before ${operation}`); previous = checks;
    }
  };
  assert.equal((await (await openUsageLog(settings)).export()).status, 'exported');
}));

storeTest('A8a: foreign files in the resolved folder are never read or changed by export', async () => fixture(async ({ settings, folders, row, segment }) => {
  await segment(line(row()));
  const names = ['active.jsonl', 'segment-x.jsonl'].map(name => join(folders.resolved, name));
  for (const name of names) await writeFile(name, 'fabricated foreign file');
  const touched = [];
  settings.testHooks.io = (operation, pathname) => { if (names.includes(pathname)) touched.push(operation); };
  assert.equal((await (await openUsageLog(settings)).export()).status, 'exported'); assert.deepEqual(touched, []);
  for (const name of names) assert.equal(await readFile(name, 'utf8'), 'fabricated foreign file');
}));

storeTest('A10: maintenance removes a copy whose rows have all expired', async () => fixture(async ({ settings, destination, row, copy }) => {
  await copy(line(row(-31 * day))); await (await openUsageLog(settings)).maintain(true);
  await assert.rejects(readFile(destination), { code: 'ENOENT' });
}));

storeTest('A10: maintenance preserves younger export row bytes during a mixed-age rewrite', async () => fixture(async ({ settings, destination, row, copy }) => {
  const fresh = Buffer.from('  ' + JSON.stringify(row()) + ' \r\n'), boundary = line(row(-30 * day));
  await copy(Buffer.concat([line(row(-31 * day)), boundary, fresh]));
  await (await openUsageLog(settings)).maintain(true); assert.deepEqual(await readFile(destination), Buffer.concat([boundary, fresh]));
}));

for (const empty of [false, true]) storeTest(`A10: an export file older than 30 days is removed${empty ? ', including empty output' : ' even with younger rows'}`, async () => fixture(async ({ settings, destination, row, copy, at }) => {
  await copy(empty ? Buffer.alloc(0) : line(row()));
  const old = new Date(at(-31 * day)); await utimes(destination, old, old);
  await (await openUsageLog(settings)).maintain(true); await assert.rejects(readFile(destination), { code: 'ENOENT' });
}));

storeTest('fresh empty copies remain until their file age expires', async () => fixture(async ({ settings, destination, copy }) => {
  await copy(Buffer.alloc(0)); await (await openUsageLog(settings)).maintain(true); assert.equal((await readFile(destination)).length, 0);
}));

storeTest('a safe malformed export copy is discarded without blocking source maintenance', async () => fixture(async ({ settings, destination, row, segment, copy }) => {
  const old = line(row(-31 * day)), source = await segment(old), invalid = Buffer.from('{"fabricated":"invalid"}\n'); await copy(invalid);
  const log = await openUsageLog(settings); await log.maintain(true);
  assert.equal(log.state, 'usable');
  await assert.rejects(readFile(source), { code: 'ENOENT' }); await assert.rejects(readFile(destination), { code: 'ENOENT' });
  assert.equal((await log.session('client', 'fabricated-client').admit(true)).logging, true);
}));

storeTest('export expiry obeys workspace readiness and the hourly activity cadence', async () => fixture(async ({ settings, destination, row, copy, advance }) => {
  await copy(line(row(-30 * day + 30 * 60_000)));
  const log = await openUsageLog(settings); await log.maintain(false); assert.ok(await readFile(destination)); await log.maintain(true);
  const session = log.session('client', 'fabricated-client'); advance(31 * 60_000); await session.settle(facts, [], true);
  assert.ok(await readFile(destination)); advance(30 * 60_000); await session.settle(facts, [], true);
  await assert.rejects(readFile(destination), { code: 'ENOENT' });
}));

storeTest('an oversized previous copy is rejected by export and discarded during maintenance', async () => fixture(async ({ settings, destination, row, segment, copy }) => {
  const exportBytes = 4 * 1024;
  settings.testHooks.exportBytes = exportBytes;
  await segment(line(row()));
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client'); await session.admit(true);
  const oversized = Buffer.alloc(exportBytes + 1, 32); await copy(oversized);
  assert.deepEqual(await log.export(), failed); assert.deepEqual(await readFile(destination), oversized); assert.equal(log.state, 'usable');
  await log.maintain(true); await assert.rejects(readFile(destination), { code: 'ENOENT' });
  assert.equal(log.state, 'usable');
}));

storeTest('a safe incomplete export copy is discarded without blocking logging', async () => fixture(async ({ settings, destination, row, segment, copy }) => {
  const original = line(row(-31 * day)), source = await segment(original);
  const incomplete = Buffer.concat([line(row()), Buffer.from(JSON.stringify(row()))]); await copy(incomplete);
  const log = await openUsageLog(settings); await log.maintain(true);
  assert.equal(log.state, 'usable');
  await assert.rejects(readFile(destination), { code: 'ENOENT' }); await assert.rejects(readFile(source), { code: 'ENOENT' });
  assert.equal((await log.session('client', 'fabricated-client').admit(true)).logging, true);
}));

for (const changed of [false, true]) storeTest(`a publication-boundary service refusal ${changed ? 'also detects changed source' : 'leaves an unchanged source gate usable'}`, async () => fixture(async ({ settings, destination, row, segment, copy }) => {
  const previous = line(row(-1000)), original = line(row()); await copy(previous); const source = await segment(original);
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client'); await session.admit(true);
  let refuse = false;
  settings.check = async () => { if (refuse) throw new Error('fabricated publication refusal'); };
  settings.testHooks.sync = async (file, pathname) => {
    await file.sync();
    if (pending(pathname)) { if (changed) await writeFile(source, Buffer.concat([original, line(row())])); refuse = true; }
  };
  assert.deepEqual(await log.export(), failed); assert.deepEqual(await readFile(destination), previous);
  assert.equal(log.state, changed ? 'unusable' : 'usable');
}));

storeTest('export drains an accepted settle before starting its lock budget and snapshots that batch', async t => fixture(async ({ settings, destination }) => {
  const clock = controlledClock(t);
  settings.lockWaitMs = 500;
  const entered = deferred(), held = deferred();
  settings.testHooks.sync = async (file, pathname) => {
    if (/^usage-[0-9a-f-]{36}\.jsonl$/.test(basename(pathname))) { entered.resolve(); await held.promise; }
    await file.sync();
  };
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  const settling = session.settle(facts, [], true);
  await Promise.race([entered.promise, settling.then(() => assert.fail('settle did not reach its held sync'))]);
  let done = false; const exporting = log.export(); exporting.then(() => { done = true; });
  try { clock.advance(600); await nextTurn(); assert.equal(done, false); }
  finally { held.resolve(); }
  assert.equal((await settling).kind, 'recorded'); assert.equal((await exporting).entries, 2);
  assert.deepEqual(values(await readFile(destination)).map(row => row.kind), ['connection.open', 'call']);
}));

storeTest('cap eviction keeps the latest source-order rows when timestamps tie', async () => fixture(async ({ settings, folders, destination, row, segment }) => {
  const exportBytes = 16 * 1024, rowBytes = exportBytes / 32;
  settings.testHooks.exportBytes = exportBytes;
  const bytes = [];
  for (let i = 0; i < 48; i++) {
    const encoded = JSON.stringify(row()), content = Buffer.from(encoded + ' '.repeat(rowBytes - Buffer.byteLength(encoded) - 1) + '\n');
    const id = `10000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    await segment(content, folders.parent, id); bytes.push(content);
  }
  assert.deepEqual(await (await openUsageLog(settings)).export(), { status: 'truncated', file: fileName, entries: 32 });
  assert.ok((await readFile(destination)).equals(Buffer.concat(bytes.slice(16))), 'tied rows must retain their source order at the cap');
}));

storeTest('a changed process directory identity is rejected even when its files still match', async () => fixture(async ({ settings, folders, row, segment }) => {
  const directory = join(folders.parent, randomUUID()); await segment(line(row()), directory);
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client'); await session.admit(true);
  let changed = false;
  settings.testHooks.inspect = async pathname => { const stat = await lstat(pathname, { bigint: true }); if (changed && pathname === directory) stat.ino += 1n; return stat; };
  settings.testHooks.sync = async (file, pathname) => { await file.sync(); if (pending(pathname)) changed = true; };
  assert.deepEqual(await log.export(), failed); assert.equal(log.state, 'unusable');
}));

storeTest('a destination introduced after the absent snapshot is never adopted for replacement', async () => fixture(async ({ settings, destination, row, segment }) => {
  await segment(line(row()));
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client'); await session.admit(true);
  const concurrent = Buffer.from('fabricated concurrent destination'); let introduced = false;
  settings.testHooks.inspect = async pathname => {
    try { return await lstat(pathname, { bigint: true }); }
    catch (error) {
      if (pathname === destination && error.code === 'ENOENT' && !introduced) { introduced = true; await writeFile(destination, concurrent, { mode: 0o600 }); }
      throw error;
    }
  };
  assert.deepEqual(await log.export(), failed); assert.deepEqual(await readFile(destination), concurrent); assert.equal(log.state, 'usable');
}));

storeTest('a destination changed just after its snapshot read is preserved', async () => fixture(async ({ settings, destination, row, segment, copy }) => {
  await segment(line(row())); await copy(line(row(-1000)));
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client'); await session.admit(true);
  const concurrent = Buffer.from('fabricated changed destination'); let changed = false;
  settings.testHooks.open = async (pathname, ...args) => {
    const file = await open(pathname, ...args);
    if (pathname === destination) {
      const close = file.close.bind(file);
      file.close = async () => { await close(); if (!changed) { changed = true; await writeFile(destination, concurrent); } };
    }
    return file;
  };
  assert.deepEqual(await log.export(), failed); assert.ok(changed);
  assert.deepEqual(await readFile(destination), concurrent); assert.equal(log.state, 'usable');
}));

storeTest('an export file exactly 30 days old is retained', async () => fixture(async ({ settings, destination, row, copy, at, advance }) => {
  const bytes = line(row()); await copy(bytes); const boundary = new Date(at(-30 * day)); await utimes(destination, boundary, boundary);
  const actual = await lstat(destination, { bigint: true }); advance(Number(actual.mtimeMs) + 30 * day - settings.now());
  await (await openUsageLog(settings)).maintain(true); assert.deepEqual(await readFile(destination), bytes);
}));

storeTest('maintenance preserves an export replaced after the expiry snapshot', async () => fixture(async ({ settings, destination, row, copy, at }) => {
  await copy(line(row(-31 * day))); const old = new Date(at(-31 * day)); await utimes(destination, old, old);
  const concurrent = line(row()); let inspected = false, changed = false;
  settings.testHooks.inspect = async pathname => { const stat = await lstat(pathname, { bigint: true }); if (pathname === destination) inspected = true; return stat; };
  settings.check = async () => { if (inspected && !changed) { changed = true; await writeFile(destination, concurrent); } };
  const log = await openUsageLog(settings); await log.maintain(true);
  assert.ok(changed); assert.equal(log.state, 'usable'); assert.deepEqual(await readFile(destination), concurrent);
}));

storeTest('a service check can refuse export expiry without stopping logging', async () => fixture(async ({ settings, destination, row, copy }) => {
  const bytes = line(row(-31 * day)); await copy(bytes); let inspected = false, checks = 0;
  settings.testHooks.inspect = async pathname => { const stat = await lstat(pathname, { bigint: true }); if (pathname === destination) inspected = true; return stat; };
  settings.check = async () => { if (inspected && ++checks === 2) throw new Error('fabricated expiry refusal'); };
  const log = await openUsageLog(settings); await log.maintain(true);
  assert.equal(log.state, 'usable'); assert.deepEqual(await readFile(destination), bytes);
  const session = log.session('client', 'fabricated-client');
  assert.equal((await session.admit(true)).logging, true); assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
}));

storeTest('per-process export writes the parent snapshot and includes sibling sources', async () => fixture(async ({ settings, folders, destination, row, segment }) => {
  settings.sharing = 'per-process';
  const a = line(row(-1000)), b = line(row()); await segment(a); await segment(b, join(folders.parent, randomUUID()));
  assert.deepEqual(await (await openUsageLog(settings)).export(), { status: 'exported', file: fileName, entries: 2 });
  assert.deepEqual(await readFile(destination), Buffer.concat([a, b]));
  await assert.rejects(lstat(resolveUsageFolders(settings).directory), { code: 'ENOENT' });
}));

storeTest('export reads retained rows while the in-memory choice is off', async () => fixture(async ({ settings, row, segment }) => {
  await segment(line(row())); await mkdir(settings.stateDirectory, { mode: 0o700 });
  const choice = join(settings.stateDirectory, 'usage-choice.json'), bytes = Buffer.from(JSON.stringify({ format: 1, choice: 'off', at: new Date(settings.now()).toISOString() }));
  await writeFile(choice, bytes, { mode: 0o600 });
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  assert.equal((await session.admit(true)).logging, false);
  const touched = [];
  settings.testHooks.io = (operation, pathname) => { if (pathname.startsWith(settings.stateDirectory)) touched.push(operation); };
  assert.equal((await log.export()).status, 'exported'); assert.deepEqual(touched, []);
  assert.deepEqual(await readFile(choice), bytes); assert.equal(log.state, 'unchecked');
}));

for (const kind of ['symlink', 'hard link', 'directory', 'mode', 'owner']) storeTest(`unsafe derived ${kind} entries are skipped without changing the logging gate`, {
  skip: process.platform === 'win32' && ['mode', 'owner'].includes(kind) ? 'POSIX ownership and mode bits do not apply on Windows' : kind === 'symlink' && fileSymlinkSkip,
}, async () => fixture(async ({ settings, root, destination, row, segment }) => {
  const sourceBytes = line(row()), source = await segment(sourceBytes), foreign = join(root, 'foreign-copy.jsonl');
  await writeFile(foreign, sourceBytes, { mode: 0o600 });
  if (kind === 'symlink') await symlink(foreign, destination);
  else if (kind === 'hard link') await link(foreign, destination);
  else if (kind === 'directory') await mkdir(destination, { mode: 0o700 });
  else {
    await writeFile(destination, sourceBytes, { mode: 0o600 });
    if (kind === 'mode') await chmod(destination, 0o644);
    else settings.testHooks.inspect = async pathname => { const stat = await lstat(pathname, { bigint: true }); if (pathname === destination) stat.uid += 1n; return stat; };
  }
  const before = await lstat(destination, { bigint: true });
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  assert.equal((await session.admit(true)).logging, true); assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
  assert.equal((await lstat(destination, { bigint: true })).ino, before.ino);
  assert.deepEqual(await readFile(foreign), sourceBytes); assert.ok((await readFile(source)).subarray(0, sourceBytes.length).equals(sourceBytes));
  assert.deepEqual(await log.export(), failed); assert.equal(log.state, 'usable');
}));

storeTest('copy cleanup cannot mutate a store whose parent identity changed', async () => fixture(async ({ settings, folders, destination, row, segment, copy }) => {
  await segment(line(row())); const bytes = line(row(-31 * day)); await copy(bytes); let changed = false;
  settings.testHooks.inspect = async pathname => {
    const stat = await lstat(pathname, { bigint: true });
    if (pathname === destination) changed = true;
    if (changed && pathname === folders.parent) stat.ino += 1n;
    return stat;
  };
  const log = await openUsageLog(settings); await log.maintain(true);
  assert.equal(log.state, 'unusable'); assert.deepEqual(await readFile(destination), bytes);
}));

storeTest('a skipped copy operation cannot conceal changed source rows', async () => fixture(async ({ settings, destination, row, segment, copy }) => {
  const original = line(row()), source = await segment(original), bytes = line(row(-31 * day)); await copy(bytes);
  let inspected = false, changed = false;
  settings.testHooks.inspect = async pathname => { const stat = await lstat(pathname, { bigint: true }); if (pathname === destination) inspected = true; return stat; };
  settings.check = async () => {
    if (inspected && !changed) { changed = true; await writeFile(source, Buffer.concat([original, line(row())])); throw new Error('fabricated copy refusal'); }
  };
  const log = await openUsageLog(settings); await log.maintain(true);
  assert.equal(log.state, 'unusable'); assert.deepEqual(await readFile(destination), bytes);
}));

for (const [name, clock] of [['not a number', NaN], ['unsupported year', Date.parse('+010000-01-31T12:34:56.789Z')]]) {
  storeTest(`an invalid clock cannot expire acknowledged source rows: ${name}`, async () => fixture(async ({ settings, row, segment }) => {
    const bytes = line(row()), source = await segment(bytes);
    settings.now = () => clock; const log = await openUsageLog(settings);
    await log.maintain(true); assert.equal(log.state, 'unusable'); assert.deepEqual(await readFile(source), bytes);
  }));
  storeTest(`export refuses an invalid clock without publishing or changing the gate: ${name}`, async () => fixture(async ({ settings, destination, row, segment }) => {
    const bytes = line(row()), source = await segment(bytes);
    settings.now = () => clock; const log = await openUsageLog(settings);
    assert.deepEqual(await log.export(), failed); assert.equal(log.state, 'unchecked'); assert.deepEqual(await readFile(source), bytes);
    await assert.rejects(readFile(destination), { code: 'ENOENT' });
  }));
}
