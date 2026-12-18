import { spawnSync as probeSpawn } from 'node:child_process';
import childProcesses from 'node:child_process';
import { constants as probeFlags } from 'node:fs';
import { open as probeOpen } from 'node:fs/promises';
import { createServer as probeServer, createConnection as probeConnection } from 'node:net';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';
import { createUsageLock, createUsageRows, familyTexts, openUsageLog, resolveUsageFolders } from '../src/usage-log.ts';

const childProbeTimeoutMs = 10000;
const storeNeeds = process.platform === 'win32' ? ['an exclusive file lock'] : ['a Unix socket'];
const nativeNeeds = process.platform === 'darwin' ? ['a child process', 'an exclusive file lock'] : storeNeeds;
const facilities = await probeFacilities([...new Set([...storeNeeds, ...nativeNeeds])]);
async function probeFacilities(needs) {
  const refused = {}, root = await realpath(await mkdtemp(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'uf-')));
  try {
    if (needs.includes('a child process')) {
      try {
        const child = probeSpawn(process.execPath, ['-e', ''], { cwd: root, stdio: 'ignore', timeout: childProbeTimeoutMs, env: { ...process.env, NODE_OPTIONS: '' } });
        if (child.error) refused['a child process'] = child.error;
      } catch (error) { refused['a child process'] = error; }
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
        if (process.platform === 'darwin' && !refused['a child process']) {
          const flags = probeFlags.O_RDWR | probeFlags.O_CREAT | (probeFlags.O_EXLOCK ?? 0x20) | probeFlags.O_NONBLOCK;
          file = await probeOpen(join(root, 'lock'), flags, 0o600);
          const script = "const fs=require('node:fs');try{fs.closeSync(fs.openSync(process.argv[1],Number(process.argv[2]),0o600));}catch(e){if(!['EAGAIN','EWOULDBLOCK'].includes(e.code))process.stdout.write(e.code??'no code');}";
          const child = probeSpawn(process.execPath, ['-e', script, join(root, 'lock'), String(flags)],
            { cwd: root, encoding: 'utf8', timeout: childProbeTimeoutMs, env: { ...process.env, NODE_OPTIONS: '' } });
          if (child.error) refused['a child process'] = child.error;
          const code = child.stdout?.trim();
          if (code) refused['an exclusive file lock'] = { code };
        }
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
const nativeTest = (...args) => facilityTest(nativeNeeds, ...args);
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

facilityTest(['a child process'], 'diagnostic: storage facility probe accepts an empty child after a parent-clock advance', { timeout: 30000 }, async t => {
  const launch = childProcesses.spawnSync, clock = controlledClock(t, false);
  t.mock.method(childProcesses, 'spawnSync', (executable, _args, options) => {
    assert.ok(options.timeout > 1500, 'the diagnostic child budget exceeds the controlled parent-clock advance');
    clock.advance(1500);
    return launch(executable, ['-e', ''], options);
  });
  syncBuiltinESMExports();
  try { assert.deepEqual(await probeFacilities(['a child process']), {}); }
  finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});

const minute = 60_000, day = 86400_000, segmentBytes = 512 * 1024;
const facts = { tool: 'inspect', outcome: 'ok', code: 'OK', durationMs: 2, resultBytes: 42 };
const edit = { act: 'changed', documentKind: 'draft' };
const isSegment = name => /^usage-[0-9a-f-]{36}\.jsonl$/.test(basename(name));

async function fixture(run, overrides = {}) {
  // A short /tmp root keeps POSIX pathname sockets within their byte limits.
  const root = await realpath(await mkdtemp(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'ul-')));
  let time = Date.parse('2026-01-31T12:34:56.789Z');
  const settings = {
    serviceName: 'Fabricated Service', serviceVersion: '1.0.0', enabled: true, explicit: true,
    toolSuffix: 'xx', usageFolderName: 'fabricated-service', tools: ['inspect', 'revise'], writingTools: ['revise'],
    documentKinds: ['draft'], clients: ['fabricated-client'], outcomes: ['ok', 'error'], codes: ['OK', 'FAILED'],
    fallbackCode: 'FAILED', stateDirectory: join(root, 'state'), logDirectory: join(root, 'logs'),
    sharing: 'process-safe', texts: familyTexts('Fabricated Service'), now: () => time,
    lockWaitMs: 10000, testHooks: { platform: process.platform, lockPlatform: process.platform === 'win32' ? 'win32' : 'linux' }, ...overrides,
  };
  const folders = resolveUsageFolders(settings);
  const row = at => ({ ...createUsageRows(settings, 'client', 'fabricated-client').open(), at });
  async function segment(content, directory = folders.parent) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(join(folders.parent, '.usage-log-store'), '{"format":1}', { mode: 0o600 });
    const name = join(directory, `usage-${randomUUID()}.jsonl`);
    await writeFile(name, content, { mode: 0o600 });
    return name;
  }
  try {
    await run({ settings, folders, root, row, segment,
      advance: amount => { time += amount; }, at: offset => new Date(time + offset).toISOString() });
  } finally { await rm(root, { recursive: true, force: true }); }
}
const line = value => Buffer.from(JSON.stringify(value) + '\n');

nativeTest('P1: EPERM at a segment second inspection refuses status and settle without losing rows', async () => {
  await fixture(async ({ settings, row, segment, at }) => {
    settings.testHooks.lockPlatform = process.platform;
    const log = await openUsageLog(settings), session = log.session('client', 'unknown');
    assert.equal((await session.admit(true)).logging, true);
    const bytes = line(row(at(0))), target = await segment(bytes);
    await segment(bytes);
    let inspections = 0;
    settings.testHooks.inspect = async pathname => {
      if (pathname === target && ++inspections === 2) throw Object.assign(new Error('fabricated second inspection refusal'), { code: 'EPERM' });
      return lstat(pathname, { bigint: true });
    };
    assert.deepEqual(await log.status(), { enabled: true, choice: 'none', writable: 'no', oldestDay: null, newestDay: null, rows: 0 });
    assert.equal(inspections, 2); assert.equal(log.state, 'usable');
    inspections = 0;
    assert.deepEqual(await session.settle(facts, [], true), { kind: 'cannot-write', blocks: [settings.texts.stop] });
    assert.equal(inspections, 2); assert.equal(log.state, 'unusable');
    assert.deepEqual(await readFile(target), bytes);
  });
});

nativeTest('P6: a segment read EPERM refuses status and closes the reader', async () => {
  await fixture(async ({ settings, row, segment, at }) => {
    settings.testHooks.lockPlatform = process.platform;
    const log = await openUsageLog(settings);
    assert.equal((await log.session('client', 'unknown').admit(true)).logging, true);
    const target = await segment(line(row(at(0))));
    let reads = 0, closed = false;
    settings.testHooks.open = async (pathname, ...args) => {
      const file = await open(pathname, ...args);
      if (pathname === target) {
        file.readFile = async () => { reads++; throw Object.assign(new Error('fabricated segment read refusal'), { code: 'EPERM' }); };
        const close = file.close.bind(file);
        file.close = async () => { await close(); closed = true; };
      }
      return file;
    };
    const status = await log.status();
    assert.equal(status.writable, 'no'); assert.equal(status.rows, 0);
    assert.equal(reads, 1); assert.equal(closed, true); assert.equal(log.state, 'usable');
  });
});

nativeTest('P7: EPERM at the final status revision refuses the snapshot', async () => {
  await fixture(async ({ settings, row, segment, at }) => {
    settings.testHooks.lockPlatform = process.platform;
    const log = await openUsageLog(settings);
    assert.equal((await log.session('client', 'unknown').admit(true)).logging, true);
    const bytes = line(row(at(0))), target = await segment(bytes);
    let closed = false, refused = false;
    settings.testHooks.open = async (pathname, ...args) => {
      const file = await open(pathname, ...args);
      if (pathname === target) {
        const close = file.close.bind(file);
        file.close = async () => { await close(); closed = true; };
      }
      return file;
    };
    settings.testHooks.inspect = async pathname => {
      if (pathname === target && closed) { refused = true; throw Object.assign(new Error('fabricated final revision refusal'), { code: 'EPERM' }); }
      return lstat(pathname, { bigint: true });
    };
    const status = await log.status();
    assert.equal(refused, true); assert.equal(status.writable, 'no'); assert.equal(status.rows, 0);
    assert.equal(log.state, 'usable'); assert.deepEqual(await readFile(target), bytes);
  });
});

nativeTest('P8: a maintenance marker open EPERM refuses append rather than counting as absent', async () => {
  await fixture(async ({ settings, folders }) => {
    settings.testHooks.lockPlatform = process.platform;
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
    const [target] = await segments(folders.parent), before = await readFile(target);
    let attempts = 0;
    settings.testHooks.open = async (pathname, ...args) => {
      if (basename(pathname) === '.usage-maintenance.json') { attempts++; throw Object.assign(new Error('fabricated maintenance read refusal'), { code: 'EPERM' }); }
      return open(pathname, ...args);
    };
    assert.deepEqual(await session.settle(facts, [], true), { kind: 'cannot-write', blocks: [settings.texts.stop] });
    assert.equal(attempts, 1); assert.deepEqual(await readFile(target), before);
  });
});
async function segments(directory) {
  return (await readdir(directory).catch(error => { if (error.code === 'ENOENT') return []; throw error; }))
    .filter(isSegment).map(name => join(directory, name));
}
async function rows(directory) {
  const values = [];
  for (const name of await segments(directory)) {
    values.push(...(await readFile(name, 'utf8')).trim().split('\n').filter(Boolean).map(value => JSON.parse(value)));
  }
  return values;
}

async function orderedBatch(delayed = false, t) {
  await fixture(async ({ settings, folders }) => {
    const checkDelay = delayed ? delayNextClaim(settings, t) : () => {};
    let writes = 0, synced = false;
    settings.testHooks.write = async (file, bytes, position, pathname) => {
      if (isSegment(pathname)) writes++;
      return (await file.write(bytes, 0, bytes.length, position)).bytesWritten;
    };
    settings.testHooks.sync = async (file, pathname) => {
      await file.sync();
      if (isSegment(pathname)) synced = true;
    };
    const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
    assert.equal((await session.admit(true)).logging, true);
    const result = await session.settle(facts, [edit], true);
    assert.equal(result.kind, 'recorded');
    assert.equal(synced, true);
    assert.equal(writes, 1);
    assert.deepEqual((await rows(folders.parent)).map(row => row.kind), ['connection.open', 'call', 'edit']);
    assert.ok((await rows(folders.parent)).every(row => row.session === session.id));
    checkDelay();
  }, { lockWaitMs: 10000 });
}
storeTest('F1: settle writes one ordered batch and acknowledges it after sync', t => orderedBatch(false, t));
storeTest('delay: F1 acknowledges its ordered batch after a slow uncontended claim', { timeout: 30000 }, t => orderedBatch(true, t));

test('F10: settle before workspace readiness creates nothing', async () => {
  await fixture(async ({ settings, root }) => {
    const io = [];
    settings.testHooks.io = (...value) => io.push(value);
    const log = await openUsageLog(settings), session = log.session('client', 'unknown');
    assert.deepEqual(await session.admit(false), { kind: 'run', logging: false });
    assert.deepEqual(await session.settle(facts, [edit], false), { kind: 'not-logged', blocks: [] });
    assert.deepEqual(io, []);
    assert.deepEqual(await readdir(root), []);
  });
});

storeTest('F11: held sync keeps settle pending and retains the lock', async t => {
  await fixture(async ({ settings }) => {
    let entered, unblock;
    const started = new Promise(resolve => { entered = resolve; });
    const held = new Promise(resolve => { unblock = resolve; });
    settings.testHooks.sync = async (file, pathname) => {
      if (isSegment(pathname)) { entered(); await held; }
      await file.sync();
    };
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    const pending = session.settle(facts, [], true);
    let settled = false;
    pending.then(() => { settled = true; });
    try {
      await Promise.race([started, pending.then(() => assert.fail('settle acknowledged before sync'))]);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(settled, false);
      await assert.rejects(underContention(t, settings, 1000));
    } finally { unblock(); }
    assert.equal((await pending).kind, 'recorded');
  });
});

async function retainedRowBytes(delayed = false, t) {
  await fixture(async ({ settings, folders, row, segment, at }) => {
    const checkDelay = delayed ? delayNextClaim(settings, t) : () => {};
    const fresh = Buffer.from('  ' + JSON.stringify(row(at(0))) + ' \r\n');
    const name = await segment(Buffer.concat([line(row(at(-31 * day))), fresh]));
    const log = await openUsageLog(settings);
    await log.maintain(true);
    assert.deepEqual(await readFile(name), fresh);
    assert.equal(JSON.parse(await readFile(join(folders.parent, '.usage-maintenance.json'), 'utf8')).at, at(0));
    checkDelay();
  });
}
storeTest('S1: expiry removes old rows and keeps younger row bytes unchanged', t => retainedRowBytes(false, t));
storeTest('delay: S1 retains exact younger row bytes after a slow uncontended claim', { timeout: 30000 }, t => retainedRowBytes(true, t));

storeTest('S2: an all-expired segment is removed', async () => {
  await fixture(async ({ settings, row, segment, at }) => {
    const name = await segment(line(row(at(-31 * day))));
    await (await openUsageLog(settings)).maintain(true);
    await assert.rejects(readFile(name), { code: 'ENOENT' });
  });
});

storeTest('S3: rotation keeps each segment within 512 KiB without dropping a batch', async () => {
  await fixture(async ({ settings, folders }) => {
    const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
    for (let batch = 0; batch < 3; batch++) {
      assert.equal((await session.settle(facts, Array.from({ length: 1100 }, () => edit), true)).kind, 'recorded');
    }
    const names = await segments(folders.parent);
    assert.equal(names.length, 2);
    for (const name of names) assert.ok((await lstat(name)).size <= segmentBytes);
    const saved = await rows(folders.parent);
    assert.equal(saved.filter(row => row.kind === 'connection.open').length, 1);
    assert.equal(saved.filter(row => row.kind === 'call').length, 3);
    assert.equal(saved.filter(row => row.kind === 'edit').length, 3300);
  });
});

storeTest('S4 and A1c: capacity refusal removes no acknowledged segment', async () => {
  await fixture(async ({ settings, folders, row, segment, at }) => {
    const original = line(row(at(0)));
    const name = await segment(original);
    settings.capacityBytes = original.length + 1;
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    const result = await session.settle(facts, [], true);
    assert.equal(result.kind, 'cannot-write');
    assert.deepEqual(result.blocks, [settings.texts.stop]);
    assert.deepEqual(await readFile(name), original);
    assert.deepEqual(await segments(folders.parent), [name]);
    assert.equal((await session.admit(true)).kind, 'stop');
  });
});

test('S5: maintenance of an absent parent creates nothing', async () => {
  await fixture(async ({ settings, root }) => {
    await (await openUsageLog(settings)).maintain(true);
    assert.deepEqual(await readdir(root), []);
  });
});

storeTest('S6 and A1a: invalid complete rows preserve the file and neighbours', async () => {
  await fixture(async ({ settings, folders, row, segment, at }) => {
    const good = line(row(at(0)));
    const original = Buffer.concat([good, Buffer.from('{"fabricated":"invalid"}\n'), good]);
    const name = await segment(original), neighbour = await segment(good);
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    assert.equal((await session.settle(facts, [], true)).kind, 'cannot-write');
    assert.deepEqual(await readFile(name), original);
    assert.deepEqual(await readFile(neighbour), good);
    assert.equal((await segments(folders.parent)).length, 2);
  });
});

storeTest('A1b: only the incomplete tail is truncated before the next recorded batch', async () => {
  await fixture(async ({ settings, row, segment, at }) => {
    const complete = line(row(at(0)));
    const name = await segment(Buffer.concat([complete, Buffer.from('{"kind":')]));
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
    assert.deepEqual(await readFile(name), complete);
  });
});

storeTest('A1d source: more than 16 MiB remains in the source store', async () => {
  await fixture(async ({ settings, folders, row, segment, at }) => {
    const entry = line({ ...row(at(0)), kind: 'call', ...facts }), names = [];
    const perSegment = Math.floor(segmentBytes / entry.length);
    const content = Buffer.concat(Array(perSegment).fill(entry));
    let total = 0;
    while (total <= 16 * 1024 * 1024) { names.push(await segment(content)); total += content.length; }
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
    for (const name of names) assert.equal((await lstat(name)).size, content.length);
    assert.equal((await segments(folders.parent)).length, names.length + 1);
  });
});

storeTest('A3b: the workspace-choosing call is saved and carries the start block', async () => {
  await fixture(async ({ settings, folders }) => {
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    assert.equal((await session.admit(false)).logging, false);
    const result = await session.settle(facts, [], true);
    assert.equal(result.kind, 'recorded');
    assert.deepEqual(result.blocks, [settings.texts.start]);
    assert.deepEqual((await rows(folders.parent)).map(row => row.kind), ['connection.open', 'call']);
  });
});

storeTest('A3c: failed preparation on the workspace-choosing call stops the next admission', async () => {
  await fixture(async ({ settings, folders }) => {
    settings.prepare = async () => { throw Error('fabricated preparation failure'); };
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    await session.admit(false);
    assert.deepEqual(await session.settle(facts, [], true), { kind: 'cannot-write', blocks: [settings.texts.stop] });
    assert.equal((await session.admit(true)).kind, 'stop');
    assert.deepEqual(await segments(folders.parent), []);
  });
});

for (const failure of ['open', 'write', 'short-write', 'sync']) {
  storeTest(`failed ${failure} returns cannot-write and restores the preceding batch`, async () => {
    await fixture(async ({ settings, folders }) => {
      let fail = false;
      settings.testHooks.open = async (name, flags, mode) => {
        if (fail && failure === 'open' && isSegment(name)) throw Error('fabricated open failure');
        return open(name, flags, mode);
      };
      settings.testHooks.write = async (file, bytes, position, pathname) => {
        if (fail && isSegment(pathname) && ['write', 'short-write'].includes(failure)) {
          const length = Math.floor(bytes.length / 2);
          const result = await file.write(bytes, 0, length, position);
          if (failure === 'write') throw Error('fabricated write failure');
          return result.bytesWritten;
        }
        return (await file.write(bytes, 0, bytes.length, position)).bytesWritten;
      };
      settings.testHooks.sync = async (file, pathname) => {
        if (fail && failure === 'sync' && isSegment(pathname)) throw Error('fabricated sync failure');
        await file.sync();
      };
      const session = (await openUsageLog(settings)).session('client', 'unknown');
      assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
      const [name] = await segments(folders.parent), before = await readFile(name);
      fail = true;
      assert.deepEqual(await session.settle(facts, [edit], true), { kind: 'cannot-write', blocks: [settings.texts.stop] });
      assert.deepEqual(await readFile(name), before);
    });
  });
}

storeTest('hourly activity maintenance uses the marker and does not expire earlier', async () => {
  await fixture(async ({ settings, row, segment, at, advance }) => {
    const name = await segment(line(row(at(-30 * day + minute))));
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    await session.admit(true);
    advance(2 * minute);
    assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
    assert.ok((await lstat(name)).isFile());
    advance(60 * minute);
    assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
    await assert.rejects(readFile(name), { code: 'ENOENT' });
  });
});

storeTest('maintenance reads the parent and UUID process folders', async () => {
  await fixture(async ({ settings, folders, row, segment, at }) => {
    const child = join(folders.parent, randomUUID());
    const name = await segment(line(row(at(-31 * day))), child);
    const fresh = line(row(at(0))), other = await segment(fresh);
    await (await openUsageLog(settings)).maintain(true);
    await assert.rejects(readFile(name), { code: 'ENOENT' });
    assert.deepEqual(await readFile(other), fresh);
  });
});

storeTest('settle rechecks enabled and permission after admission', async () => {
  await fixture(async ({ settings, folders }) => {
    let permission = 'confirmed';
    settings.permission = async () => permission;
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    await session.admit(true);
    settings.enabled = false;
    assert.equal((await session.settle(facts, [], true)).kind, 'not-logged');
    settings.enabled = true;
    permission = 'pending';
    assert.equal((await session.settle(facts, [], true)).kind, 'not-logged');
    permission = 'refused';
    assert.equal((await session.settle(facts, [], true)).kind, 'not-logged');
    assert.deepEqual(await segments(folders.parent), []);
  });
});

async function checkedPreparation(delayed = false, t) {
  await fixture(async ({ settings, folders }) => {
    settings.lockWaitMs = 10000;
    let checks = 0, prepared = false;
    settings.check = async () => { if (++checks === 2) throw Error('fabricated after-lock refusal'); };
    let session = (await openUsageLog(settings)).session('client', 'unknown');
    assert.equal((await session.settle(facts, [], true)).kind, 'cannot-write');
    assert.deepEqual(await segments(folders.parent), []);
    settings.check = async () => {};
    settings.prepare = async () => { prepared = true; assert.deepEqual(await segments(folders.parent), []); };
    const checkDelay = delayed ? delayNextClaim(settings, t) : () => {};
    session = (await openUsageLog(settings)).session('client', 'unknown');
    assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
    assert.equal(prepared, true);
    checkDelay();
  });
}
storeTest('A2a and A2b: settle checks after acquisition and prepare precedes the first segment', t => checkedPreparation(false, t));
storeTest('delay: A2a and A2b prepare and record after a slow uncontended claim', { timeout: 30000 }, t => checkedPreparation(true, t));

storeTest('D10 writes into a UUID process folder with private files and directories', async () => {
  await fixture(async ({ settings, folders }) => {
    settings.sharing = 'per-process';
    const expected = resolveUsageFolders(settings);
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
    assert.equal((await segments(folders.parent)).length, 0);
    const [name] = await segments(expected.directory);
    assert.equal(dirname(name), expected.directory);
    if (process.platform !== 'win32') {
      assert.equal((await lstat(name)).mode & 0o777, 0o600);
      assert.equal((await lstat(expected.directory)).mode & 0o777, 0o700);
    }
  });
});

storeTest('only usage temporaries older than an hour are cleaned', async () => {
  await fixture(async ({ settings, folders, row, segment, at }) => {
    await segment(line(row(at(0))));
    const old = join(folders.parent, `.usage-pending-${randomUUID()}`);
    const fresh = join(folders.parent, `.usage-pending-${randomUUID()}`);
    await writeFile(old, 'fabricated old temporary', { mode: 0o600 });
    await writeFile(fresh, 'fabricated live temporary', { mode: 0o600 });
    await utimes(old, new Date(at(-2 * 60 * minute)), new Date(at(-2 * 60 * minute)));
    await utimes(fresh, new Date(at(0)), new Date(at(0)));
    await (await openUsageLog(settings)).maintain(true);
    await assert.rejects(readFile(old), { code: 'ENOENT' });
    assert.equal(await readFile(fresh, 'utf8'), 'fabricated live temporary');
  });
});

storeTest('unsafe segments are refused without deletion', { skip: process.platform === 'win32' ? 'POSIX mode test' : false }, async () => {
  await fixture(async ({ settings, row, segment, at }) => {
    const content = line(row(at(0))), name = await segment(content);
    await chmod(name, 0o644);
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    assert.equal((await session.settle(facts, [], true)).kind, 'cannot-write');
    assert.deepEqual(await readFile(name), content);
  });
});

storeTest('successful maintenance never clears a failed-settle stop', async () => {
  await fixture(async ({ settings }) => {
    let fail = false;
    settings.testHooks.sync = async (file, pathname) => {
      if (fail && isSegment(pathname)) throw Error('fabricated sync failure');
      await file.sync();
    };
    const log = await openUsageLog(settings), session = log.session('client', 'unknown');
    await session.settle(facts, [], true);
    fail = true;
    assert.equal((await session.settle(facts, [], true)).kind, 'cannot-write');
    fail = false;
    await log.maintain(true);
    assert.equal((await session.admit(true)).kind, 'stop');
  });
});

storeTest('an opened segment is closed if its next identity check fails', async () => {
  await fixture(async ({ settings }) => {
    let inspections = 0, closed = false;
    settings.testHooks.inspect = async pathname => {
      if (isSegment(pathname) && ++inspections === 3) throw Error('fabricated identity failure');
      return lstat(pathname, { bigint: true });
    };
    settings.testHooks.open = async (pathname, flags, mode) => {
      const file = await open(pathname, flags, mode);
      if (isSegment(pathname)) {
        const close = file.close.bind(file);
        file.close = async () => { await close(); closed = true; };
      }
      return file;
    };
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    assert.equal((await session.settle(facts, [], true)).kind, 'cannot-write');
    assert.equal(closed, true);
  });
});

storeTest('a UUID directory redirected after a read cannot receive a retention write', async () => {
  await fixture(async ({ settings, folders, root, row, segment, at }) => {
    const child = join(folders.parent, randomUUID()), outside = join(root, 'fabricated-outside');
    const content = Buffer.concat([line(row(at(-31 * day))), line(row(at(0)))]);
    const name = await segment(content, child);
    let read = false, redirected = false;
    settings.testHooks.io = (operation, pathname) => { if (operation === 'open' && pathname === name) read = true; };
    settings.check = async () => {
      if (read && !redirected) {
        redirected = true;
        await rename(child, outside);
        await symlink(outside, child, process.platform === 'win32' ? 'junction' : 'dir');
      }
    };
    const log = await openUsageLog(settings);
    await log.maintain(true);
    assert.equal(redirected, true);
    assert.equal(log.state, 'unusable');
    assert.deepEqual(await readFile(join(outside, basename(name))), content);
  });
});

storeTest('an oversized batch is refused before any segment is opened for writing', async () => {
  await fixture(async ({ settings, folders }) => {
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    assert.equal((await session.settle(facts, Array.from({ length: 5000 }, () => edit), true)).kind, 'cannot-write');
    assert.deepEqual(await segments(folders.parent), []);
  });
});

storeTest('segment writable open, write and rollback truncate each require a fresh check', async () => {
  await fixture(async ({ settings }) => {
    let checked = false, fail = false;
    const boundaries = [];
    settings.check = async () => { checked = true; };
    const consume = operation => { assert.equal(checked, true, operation); checked = false; boundaries.push(operation); };
    settings.testHooks.open = async (pathname, flags, mode) => {
      if (isSegment(pathname) && (flags & 3) !== 0) consume('open');
      return open(pathname, flags, mode);
    };
    settings.testHooks.io = (operation, pathname) => {
      if (operation === 'mkdir') consume(operation);
      if (isSegment(pathname) && ['write', 'truncate'].includes(operation)) consume(operation);
    };
    settings.testHooks.write = async (file, bytes, position) => fail ? 0
      : (await file.write(bytes, 0, bytes.length, position)).bytesWritten;
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
    fail = true;
    assert.equal((await session.settle(facts, [], true)).kind, 'cannot-write');
    assert.deepEqual(boundaries.filter(value => value !== 'mkdir'), ['open', 'write', 'open', 'write', 'truncate']);
  });
});

for (const kind of ['marked store', 'unmarked parent', 'absent parent']) {
  test('C3d inert: disabled maintenance leaves ' + kind + ' untouched', async () => {
    await fixture(async ({ settings, folders, root, row, segment, at }) => {
      if (kind === 'absent parent') settings.logDirectory = join(root, 'absent', 'nested', 'logs');
      else {
        const fresh = Buffer.from('  ' + JSON.stringify(row(at(0))) + ' \r\n');
        await segment(Buffer.concat([line(row(at(-31 * day))), fresh]));
        if (kind === 'unmarked parent') await rm(join(folders.parent, '.usage-log-store'));
      }
      await mkdir(settings.stateDirectory, { mode: 0o700 });
      await writeFile(join(settings.stateDirectory, 'usage-choice.json'),
        JSON.stringify({ format: 1, choice: 'off', at: at(0) }), { mode: 0o600 });
      const snapshot = async pathname => {
        // Access time may change when this test reads the snapshot itself.
        const current = await lstat(pathname, { bigint: true });
        const { atimeMs, atimeNs, ...stat } = current;
        const content = current.isDirectory()
          ? await Promise.all((await readdir(pathname)).sort().map(async name => [name, await snapshot(join(pathname, name))]))
          : await readFile(pathname);
        return { stat, content };
      };
      const before = await snapshot(root), io = [];
      let permissions = 0, preparations = 0;
      settings.enabled = false;
      settings.testHooks.lockPlatform = process.platform;
      settings.testHooks.io = (...args) => io.push(args);
      settings.permission = async () => { permissions++; return 'confirmed'; };
      settings.prepare = async () => { preparations++; };
      const log = await openUsageLog(settings), state = log.state;
      await log.maintain(true);
      assert.deepEqual(io, [], 'disabled maintenance performs no filesystem work');
      assert.equal(permissions, 0, 'disabled maintenance never asks for permission');
      assert.equal(preparations, 0, 'disabled maintenance never prepares the store');
      assert.equal(log.state, state);
      assert.deepEqual(await snapshot(root), before);
    });
  });
}

nativeTest('C3d next start: enabled maintenance expires rows retained while disabled', async () => {
  await fixture(async ({ settings, row, segment, at }) => {
    const fresh = Buffer.from('  ' + JSON.stringify(row(at(0))) + ' \r\n');
    const original = Buffer.concat([line(row(at(-31 * day))), fresh]), source = await segment(original);
    settings.enabled = false;
    await (await openUsageLog(settings)).maintain(true);
    assert.deepEqual(await readFile(source), original);
    const enabled = { ...settings, enabled: true, testHooks: { ...settings.testHooks, lockPlatform: process.platform } };
    const log = await openUsageLog(enabled);
    await log.maintain(true);
    assert.equal(log.state, 'usable');
    assert.deepEqual(await readFile(source), fresh);
  });
});

storeTest('a later settle cannot clear the stop or replay a failed batch', async () => {
  await fixture(async ({ settings, folders }) => {
    let fail = false;
    settings.testHooks.sync = async (file, pathname) => {
      if (fail && isSegment(pathname)) throw Error('fabricated sync failure');
      await file.sync();
    };
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    await session.settle(facts, [], true);
    const [name] = await segments(folders.parent), saved = await readFile(name);
    fail = true;
    assert.equal((await session.settle(facts, [edit], true)).kind, 'cannot-write');
    fail = false;
    assert.equal((await session.settle(facts, [], true)).kind, 'cannot-write');
    assert.deepEqual(await readFile(name), saved);
  });
});

storeTest('an oversized existing segment is preserved and makes logging unusable', async () => {
  await fixture(async ({ settings, row, segment, at }) => {
    const entry = line({ ...row(at(0)), kind: 'call', ...facts });
    const content = Buffer.concat(Array(Math.floor(segmentBytes / entry.length) + 1).fill(entry));
    const name = await segment(content);
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    assert.equal((await session.settle(facts, [], true)).kind, 'cannot-write');
    assert.deepEqual(await readFile(name), content);
  });
});

storeTest('retention refuses a source changed after the snapshot was read', async () => {
  await fixture(async ({ settings, row, segment, at }) => {
    const original = Buffer.concat([line(row(at(-31 * day))), line(row(at(0)))]);
    const changed = Buffer.concat([original, line(row(at(0)))]), name = await segment(original);
    let read = false, modified = false;
    settings.testHooks.io = (operation, pathname) => { if (operation === 'open' && pathname === name) read = true; };
    settings.check = async () => {
      if (read && !modified) { modified = true; await writeFile(name, changed); }
    };
    const log = await openUsageLog(settings);
    await log.maintain(true);
    assert.equal(log.state, 'unusable');
    assert.deepEqual(await readFile(name), changed);
  });
});

storeTest('retention candidate open, write and rename each require a fresh check', async () => {
  await fixture(async ({ settings, row, segment, at }) => {
    const fresh = line(row(at(0))), name = await segment(Buffer.concat([line(row(at(-31 * day))), fresh]));
    let checked = false;
    const boundaries = [];
    const consume = operation => { assert.equal(checked, true, operation); checked = false; boundaries.push(operation); };
    settings.check = async () => { checked = true; };
    settings.testHooks.open = async (pathname, flags, mode) => {
      if (pathname === name && (flags & 3) === 0) checked = false;
      if (basename(pathname).startsWith('.usage-pending-')) consume('open');
      return open(pathname, flags, mode);
    };
    settings.testHooks.io = (operation, pathname) => {
      if (operation === 'write' && basename(pathname).startsWith('.usage-pending-')) consume('write');
      if (operation === 'rename' && pathname === name) consume('rename');
    };
    await (await openUsageLog(settings)).maintain(true);
    assert.deepEqual(await readFile(name), fresh);
    assert.deepEqual(boundaries, ['open', 'write', 'rename', 'open', 'write']);
  });
});

storeTest('a tail-only segment is truncated to zero rather than removed as expired', async () => {
  await fixture(async ({ settings, segment }) => {
    const name = await segment(Buffer.from('{"kind":'));
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
    assert.deepEqual(await readFile(name), Buffer.alloc(0));
  });
});

storeTest('capacity is checked after expiry has freed old rows', async () => {
  await fixture(async ({ settings, row, segment, at }) => {
    const old = line(row(at(-31 * day))), name = await segment(Buffer.concat(Array(20).fill(old)));
    settings.capacityBytes = 1000;
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
    await assert.rejects(readFile(name), { code: 'ENOENT' });
  });
});

storeTest('the service check can refuse creation of the process folder after preparation', async () => {
  await fixture(async ({ settings }) => {
    settings.sharing = 'per-process';
    const directory = resolveUsageFolders(settings).directory;
    let armed = false, refuse = false;
    settings.check = async () => { if (refuse) throw Error('fabricated creation refusal'); };
    settings.testHooks.open = async (pathname, flags, mode) => {
      if (armed && basename(pathname) === '.usage-log-store' && (flags & 3) === 0) refuse = true;
      return open(pathname, flags, mode);
    };
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    await session.admit(true);
    await assert.rejects(readdir(directory), { code: 'ENOENT' });
    armed = true;
    assert.equal((await session.settle(facts, [], true)).kind, 'cannot-write');
    await assert.rejects(readdir(directory), { code: 'ENOENT' });
  });
});

storeTest('K9: an old Linux claim survives recording, export, expiry and removal unchanged', {
  skip: process.platform === 'win32' ? 'The old Linux claim applies to POSIX socket fixtures' : false,
}, async () => {
  await fixture(async ({ settings, folders, row, segment, at, advance }) => {
    const old = await segment(line(row(at(-29 * day))));
    const name = join(folders.parent, '.usage.lock');
    await writeFile(name, 'fabricated-left-token', { mode: 0o600 });
    await utimes(name, new Date('2000-01-01'), new Date('2000-01-01'));
    const before = await lstat(name, { bigint: true }), touched = [];
    settings.testHooks.io = (operation, pathname) => { if (pathname === name) touched.push(operation); };
    const log = await openUsageLog(settings), session = log.session('client', 'unknown');
    assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
    assert.equal((await log.export()).status, 'exported');
    advance(2 * day); await log.maintain(true);
    await assert.rejects(lstat(old), { code: 'ENOENT' });
    await log.removeAll(); assert.deepEqual(await segments(folders.parent), []);
    assert.equal(await readFile(name, 'utf8'), 'fabricated-left-token');
    const after = await lstat(name, { bigint: true });
    assert.equal(after.ino, before.ino); assert.equal(after.ctimeNs, before.ctimeNs);
    assert.deepEqual(touched, [], 'the old claim is never inspected or opened');
  });
});

const changedLists = [
  ['removed tool', { tools: ['inspect'], writingTools: [] }],
  ['removed outcome', { outcomes: ['fresh'] }],
  ['removed code', { codes: ['FRESH'], fallbackCode: 'FRESH' }],
  ['removed client kind', { clients: ['fresh-client'] }],
  ['removed document kind', { documentKinds: ['fresh-kind'] }],
  ['promoted writing tool', { writingTools: ['inspect', 'revise'] }],
  ['all changes', { tools: ['inspect', 'fresh'], writingTools: ['inspect'],
    outcomes: ['fresh'], codes: ['FRESH'], fallbackCode: 'FRESH',
    clients: ['fresh-client'], documentKinds: ['fresh-kind'] }],
];
for (const [name, overrides] of changedLists) {
  storeTest('X1: stored rows survive ' + name + ' across admission, append, maintenance, export and status', async () => {
    await fixture(async ({ settings, folders }) => {
      const oldLog = await openUsageLog(settings), old = oldLog.session('client', 'fabricated-client');
      assert.equal((await old.settle(facts, [], true)).kind, 'recorded');
      assert.equal((await old.settle({ ...facts, tool: 'revise' }, [edit], true)).kind, 'recorded');
      await old.close('closed');
      await oldLog.shutdown(5000);
      const [source] = await segments(folders.parent);
      const original = Buffer.from((await readFile(source, 'utf8')).trim().split('\n')
        .map(value => '  ' + value + '  \r\n').join(''));
      await writeFile(source, original);
      const storedLines = original.toString('utf8').match(/[^\n]*\n/g);
      const expected = Buffer.from(storedLines.toSorted((a, b) =>
        Date.parse(JSON.parse(a).at) - Date.parse(JSON.parse(b).at)).join(''));
      const next = { ...settings, ...overrides, serviceVersion: '2.0.0' };
      const log = await openUsageLog(next), session = log.session('client', next.clients[0]);
      assert.equal((await log.status()).rows, 5);
      assert.deepEqual(await session.admit(true), { kind: 'run', logging: true });
      await log.maintain(true);
      assert.equal(log.state, 'usable');
      assert.deepEqual(await log.export(), { status: 'exported', file: 'usage-export.jsonl', entries: 5 });
      assert.deepEqual(await readFile(join(folders.parent, 'usage-export.jsonl')), expected);
      assert.equal((await session.settle({ ...facts, outcome: next.outcomes[0], code: next.codes[0] },
        [{ ...edit, documentKind: next.documentKinds[0] }], true)).kind, 'recorded');
      assert.deepEqual(await readFile(source), original);
      const status = await log.status();
      assert.equal(status.writable, 'yes');
      assert.equal(status.rows, 8);
      assert.equal((await log.export()).entries, 8);
      const exported = (await readFile(join(folders.parent, 'usage-export.jsonl'), 'utf8')).match(/[^\n]*\n/g);
      for (const value of storedLines) assert.ok(exported.includes(value), 'each historical row keeps its exact bytes');
      await log.shutdown(5000);
    }, { lockWaitMs: 10000 });
  });
}

const brokenStoredRows = [
  ['extra field', row => ({ ...row, extra: 'fabricated' })],
  ['missing field', row => { const { serviceVersion, ...rest } = row; return rest; }],
  ['timestamp', row => ({ ...row, at: '2026-02-30T12:34:56.789Z' })],
  ['UUID', row => ({ ...row, session: 'fabricated-not-a-uuid' })],
  ['route', row => ({ ...row, route: 'fabricated' })],
  ['version', row => ({ ...row, serviceVersion: 'with spaces' })],
  ['kind', row => ({ ...row, kind: 'fabricated' })],
  ['tool token', row => ({ ...row, kind: 'call', ...facts, tool: 'with spaces' })],
  ['outcome token', row => ({ ...row, kind: 'call', ...facts, outcome: 'with/slash' })],
  ['code token', row => ({ ...row, kind: 'call', ...facts, code: '' })],
  ['client token', row => ({ ...row, client: 'x'.repeat(65) })],
  ['document-kind token', row => ({ ...row, kind: 'edit', ...edit, at: row.at.slice(0, 16) + ':00.000Z', documentKind: 'line\nbreak' })],
  ['duration', row => ({ ...row, kind: 'call', ...facts, durationMs: -1 })],
  ['result size', row => ({ ...row, kind: 'call', ...facts, resultBytes: 0.5 })],
  ['close reason', row => ({ ...row, kind: 'connection.close', end: 'fabricated', calls: 0 })],
  ['call count', row => ({ ...row, kind: 'connection.close', end: 'closed', calls: -1 })],
  ['edit act', row => ({ ...row, kind: 'edit', ...edit, at: row.at.slice(0, 16) + ':00.000Z', act: 'fabricated' })],
  ['edit rounding', row => ({ ...row, kind: 'edit', ...edit })],
];
for (const [name, broken] of brokenStoredRows) {
  storeTest('X1: a stored shape defect remains unusable: ' + name, async () => {
    await fixture(async ({ settings, row, at, segment }) => {
      const original = line(broken(row(at(0)))), source = await segment(original);
      const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
      assert.equal((await session.admit(true)).kind, 'stop');
      assert.equal((await session.settle(facts, [], true)).kind, 'cannot-write');
      assert.equal((await log.export()).status, 'failed');
      assert.equal((await log.status()).writable, 'no');
      assert.deepEqual(await readFile(source), original);
    }, { lockWaitMs: 10000 });
  });
}

for (const child of [false, true]) {
  storeTest('X4: expiry removes a safe empty segment in child ' + child, async () => {
    await fixture(async ({ settings, folders, segment }) => {
      const directory = child ? join(folders.parent, randomUUID()) : folders.parent;
      const name = await segment(Buffer.alloc(0), directory);
      const log = await openUsageLog(settings);
      await log.maintain(true);
      await assert.rejects(readFile(name), { code: 'ENOENT' });
      assert.equal(log.state, 'usable');
    }, { lockWaitMs: 10000 });
  });
}
storeTest('X4: the next expiry removes a repaired empty tail segment', async () => {
  await fixture(async ({ settings, segment }) => {
    const name = await segment(Buffer.from('{"fabricated":"incomplete"'));
    const log = await openUsageLog(settings);
    await log.maintain(true);
    assert.equal((await readFile(name)).length, 0);
    await log.maintain(true);
    await assert.rejects(readFile(name), { code: 'ENOENT' });
  }, { lockWaitMs: 10000 });
});
for (const gate of ['disabled', 'off']) for (const during of gate === 'disabled' ? [true] : [false, true]) {
  storeTest('X4: maintenance retains unchecked health while ' + gate + ', changed during work ' + during, async () => {
    await fixture(async ({ settings, row, at, segment }) => {
      const name = await segment(line(row(at(-31 * day))));
      const log = await openUsageLog(settings);
      if (gate === 'off' && !during) {
        await mkdir(settings.stateDirectory, { mode: 0o700 });
        await writeFile(join(settings.stateDirectory, 'usage-choice.json'),
          JSON.stringify({ format: 1, choice: 'off', at: at(0) }), { mode: 0o600 });
      }
      let changed = false, choosing;
      if (during) settings.check = async () => {
        if (changed) return;
        changed = true;
        if (gate === 'disabled') settings.enabled = false;
        else {
          const session = log.session('client', 'fabricated-client');
          settings.permission = async () => { throw new Error('fabricated independent refusal'); };
          assert.equal((await session.admit(true)).kind, 'stop');
          delete settings.permission;
          choosing = session.continueWithoutLog('yes');
        }
      };
      await log.maintain(true);
      if (choosing) assert.equal((await choosing).status, 'continued');
      await assert.rejects(readFile(name), { code: 'ENOENT' });
      assert.equal(log.state, 'unchecked');
      const status = await log.status();
      assert.equal(status.writable, 'unknown');
      assert.equal(status.enabled, gate !== 'disabled');
      assert.equal(status.choice, gate === 'off' ? 'off' : 'none');
    }, { lockWaitMs: 10000 });
  });
}
