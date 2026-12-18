import { constants as probeFlags } from 'node:fs';
import { open as probeOpen } from 'node:fs/promises';
import { createServer as probeServer, createConnection as probeConnection } from 'node:net';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, link, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { createUsageLock, createUsageRows, familyTexts, openUsageLog, resolveUsageFolders, usageChoiceTool } from '../src/usage-log.ts';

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

const day = 86400_000;
const facts = { tool: 'inspect', outcome: 'ok', code: 'OK', durationMs: 2, resultBytes: 42 };
const segmentName = name => /^usage-[0-9a-f-]{36}\.jsonl$/.test(basename(name));
const pending = name => basename(name).startsWith('.usage-pending-');
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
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
function delayClaim(settings, which = 1, t) {
  const clock = controlledClock(t, false);
  const previous = settings.testHooks.lockStep;
  let claims = 0, delayed = false;
  settings.testHooks.lockStep = async (...args) => {
    await previous?.(...args);
    if (args[0] === 'claim' && ++claims === which) { delayed = true; clock.advance(1500); }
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
    testHooks: { platform: process.platform, lockPlatform: process.platform === 'win32' ? 'win32' : 'linux', reminderLockWaitMs: 10000 },
  };
  const folders = resolveUsageFolders(settings), marker = join(folders.parent, '.usage-reminder.json');
  const seed = async (name, bytes, directory = folders.parent) => {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(join(folders.parent, '.usage-log-store'), '{"format":1}', { mode: 0o600 });
    const target = join(directory, name); await writeFile(target, bytes, { mode: 0o600 }); return target;
  };
  const choice = async () => {
    await mkdir(settings.stateDirectory, { mode: 0o700 });
    await writeFile(join(settings.stateDirectory, 'usage-choice.json'), JSON.stringify({ format: 1, choice: 'off', at: new Date(time).toISOString() }), { mode: 0o600 });
  };
  const reminder = async offset => seed('.usage-reminder.json', JSON.stringify({ at: new Date(time + offset).toISOString() }));
  try { await run({ settings, root, folders, marker, seed, choice, reminder, advance: ms => { time += ms; } }); }
  finally { await rm(root, { recursive: true, force: true }); }
}

storeTest('N1: start is sent only on the first recorded settle in each client session', async () => fixture(async ({ settings, reminder }) => {
  await reminder(0); const log = await openUsageLog(settings), a = log.session('client', 'fabricated-client');
  assert.deepEqual((await a.settle(facts, [], true)).blocks, [settings.texts.start]);
  assert.deepEqual((await a.settle(facts, [], true)).blocks, []);
  assert.deepEqual((await log.session('client', 'fabricated-client').settle(facts, [], true)).blocks, [settings.texts.start]);
}));

storeTest('X1: texts with a setting name admit and settle as before', async () => fixture(async ({ settings, reminder }) => {
  settings.texts = familyTexts('Fabricated Service', { en: 'Usage log', sv: 'Användningslogg' });
  await reminder(0); const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  assert.equal((await session.admit(true)).logging, true);
  assert.deepEqual(await session.settle(facts, [], true), { kind: 'recorded', blocks: [settings.texts.start] });
  assert.match(settings.texts.start.en, /^The setting "Usage log" is on: /);
}));

storeTest('N2: shell replies omit the start notice', async () => fixture(async ({ settings, reminder }) => {
  await reminder(0); const session = (await openUsageLog(settings)).session('shell', 'fabricated-client');
  assert.deepEqual((await session.settle(facts, [], true)).blocks, []);
}));

storeTest('N3: reminder is due at seven days, not a millisecond before, and persists across starts', async () => fixture(async ({ settings, marker, reminder, advance }) => {
  await reminder(-7 * day + 1);
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  assert.deepEqual((await session.settle(facts, [], true)).blocks, [settings.texts.start]); advance(1);
  assert.deepEqual((await session.settle(facts, [], true)).blocks, [settings.texts.reminder]);
  assert.deepEqual(JSON.parse(await readFile(marker, 'utf8')), { at: new Date(settings.now()).toISOString() });
  assert.deepEqual((await (await openUsageLog(settings)).session('client', 'fabricated-client').settle(facts, [], true)).blocks, [settings.texts.start]);
  advance(7 * day); assert.deepEqual((await session.settle(facts, [], true)).blocks, [settings.texts.reminder]);
}));

storeTest('N3: the first marker starts the interval silently and the reminder follows seven days later', async () => fixture(async ({ settings, marker, advance }) => {
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  assert.deepEqual((await session.settle(facts, [], true)).blocks, [settings.texts.start]);
  assert.deepEqual(JSON.parse(await readFile(marker, 'utf8')), { at: new Date(settings.now()).toISOString() });
  advance(7 * day - 1); assert.deepEqual((await session.settle(facts, [], true)).blocks, []);
  advance(1); assert.deepEqual((await session.settle(facts, [], true)).blocks, [settings.texts.reminder]);
}));

storeTest('N4: confirmed box permission chooses the box reminder only', async () => fixture(async ({ settings, reminder }) => {
  settings.permission = async () => 'confirmed'; await reminder(-7 * day);
  const reply = await (await openUsageLog(settings)).session('client', 'fabricated-client').settle(facts, [], true);
  assert.deepEqual(reply.blocks, [settings.texts.start, settings.texts.boxReminder]);
}));

test('N5: no reminder, marker or rows when disabled, workspace unready or off by choice', async () => fixture(async ({ settings, folders, choice }) => {
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  assert.deepEqual(await session.settle(facts, [], false), { kind: 'not-logged', blocks: [] });
  settings.enabled = false; assert.deepEqual(await session.settle(facts, [], true), { kind: 'not-logged', blocks: [] });
  settings.enabled = true; await choice();
  assert.deepEqual(await (await openUsageLog(settings)).session('client', 'fabricated-client').settle(facts, [], true), { kind: 'not-logged', blocks: [] });
  await assert.rejects(lstat(folders.parent), { code: 'ENOENT' });
}));

async function reminderBlocks(delayedClaim = 0, t) {
  return fixture(async ({ settings, root, reminder }) => {
    const checkDelay = delayedClaim ? delayClaim(settings, delayedClaim, t) : () => {};
    await reminder(-7 * day); const reply = await (await openUsageLog(settings)).session('client', 'fabricated-client').settle(facts, [], true);
    assert.ok(reply.blocks.includes(settings.texts.reminder));
    for (const words of reply.blocks) for (const text of Object.values(words)) {
      assert.equal(text.includes(root), false); assert.equal(text.includes('usage-export.jsonl'), false);
    }
    checkDelay();
  });
}

storeTest('N6: reminder blocks contain no path or filename', t => reminderBlocks(0, t));
storeTest('delay: N6 reminder survives a slow source claim', { timeout: 30000 }, t => reminderBlocks(1, t));
storeTest('delay: N6 reminder survives a slow reminder claim', { timeout: 30000 }, t => reminderBlocks(2, t));

async function heldMarkerPublication(delayed = false, t) {
  return fixture(async ({ settings, marker, reminder }) => {
    settings.testHooks.reminderLockWaitMs = 10000;
    const checkDelay = delayed ? delayClaim(settings, 2, t) : () => {};
    await reminder(-7 * day); const entered = deferred(), held = deferred(); let done = false;
    settings.testHooks.sync = async (file, pathname) => { if (pending(pathname)) { entered.resolve(); await held.promise; } await file.sync(); };
    const settling = (await openUsageLog(settings)).session('client', 'fabricated-client').settle(facts, [], true);
    settling.then(() => { done = true; });
    await Promise.race([entered.promise, settling.then(() => assert.fail('did not reach reminder sync'))]);
    try {
      assert.equal(done, false); assert.notEqual(JSON.parse(await readFile(marker, 'utf8')).at, new Date(settings.now()).toISOString());
      await assert.rejects(underContention(t, settings, 1000));
    }
    finally { held.resolve(); }
    assert.deepEqual((await settling).blocks, [settings.texts.start, settings.texts.reminder]);
    if (process.platform !== 'win32') assert.equal((await lstat(marker)).mode & 0o777, 0o600);
    checkDelay();
  });
}

storeTest('A11: marker publication completes its sync before the reminder is attached',
  t => heldMarkerPublication(false, t));
storeTest('delay: marker publication survives a slow reminder claim', { timeout: 30000 },
  t => heldMarkerPublication(true, t));

for (const operation of ['write', 'sync', 'rename']) storeTest(`A11: failed reminder ${operation} keeps the recorded reply and gate`, async () => fixture(async ({ settings, marker, reminder }) => {
  settings.testHooks.reminderLockWaitMs = 10000;
  await reminder(-7 * day); const previous = await readFile(marker);
  if (operation === 'write') settings.testHooks.write = async (file, bytes, position, pathname) => {
    if (pending(pathname)) throw new Error('fabricated reminder failure'); return (await file.write(bytes, 0, bytes.length, position)).bytesWritten;
  };
  if (operation === 'sync') settings.testHooks.sync = async (file, pathname) => { if (pending(pathname)) throw new Error('fabricated reminder failure'); await file.sync(); };
  if (operation === 'rename') settings.testHooks.io = (op, pathname) => { if (op === 'rename' && pathname === marker) throw new Error('fabricated reminder failure'); };
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  assert.deepEqual(await session.settle(facts, [], true), { kind: 'recorded', blocks: [settings.texts.start] });
  assert.equal(log.state, 'usable'); assert.equal((await session.admit(true)).logging, true); assert.deepEqual(await readFile(marker), previous);
}));

storeTest('A2c: reminder writes require fresh service checks under the parent lock', async () => fixture(async ({ settings, marker, reminder }) => {
  await reminder(-7 * day); let checks = 0, previous = 0, writes = 0;
  settings.check = async () => { checks++; };
  settings.testHooks.io = (operation, pathname) => {
    if (pending(pathname) && ['open', 'write'].includes(operation) || operation === 'rename' && pathname === marker) {
      assert.ok(checks > previous); previous = checks; writes++;
    }
  };
  assert.ok((await (await openUsageLog(settings)).session('client', 'fabricated-client').settle(facts, [], true)).blocks.includes(settings.texts.reminder));
  assert.equal(writes, 3);
}));

for (const kind of ['malformed', 'symlink', 'hard link', 'oversized']) storeTest(`a ${kind} reminder marker suppresses only the reminder`, { skip: kind === 'symlink' && fileSymlinkSkip }, async () => fixture(async ({ settings, root, marker, seed }) => {
  const foreign = join(root, 'foreign-marker'); await writeFile(foreign, '{"at":"2020-01-01T00:00:00.000Z"}', { mode: 0o600 });
  if (kind === 'symlink' || kind === 'hard link') {
    await seed('unrecognised', 'fabricated'); if (kind === 'symlink') await symlink(foreign, marker); else await link(foreign, marker);
  } else await seed('.usage-reminder.json', kind === 'malformed' ? 'fabricated invalid marker' : '{"at":"2020-01-01T00:00:00.000Z"}' + ' '.repeat(257));
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  assert.deepEqual(await session.settle(facts, [], true), { kind: 'recorded', blocks: [settings.texts.start] });
  assert.equal(log.state, 'usable'); assert.equal(await readFile(foreign, 'utf8'), '{"at":"2020-01-01T00:00:00.000Z"}');
}));

storeTest('two log instances attach only one simultaneously due reminder', async () => fixture(async ({ settings, reminder }) => {
  settings.testHooks.reminderLockWaitMs = 10000;
  await reminder(-7 * day);
  const a = (await openUsageLog(settings)).session('client', 'fabricated-client'), b = (await openUsageLog(settings)).session('client', 'fabricated-client');
  const replies = await Promise.all([a.settle(facts, [], true), b.settle(facts, [], true)]);
  assert.equal(replies.flatMap(reply => reply.blocks).filter(block => block === settings.texts.reminder).length, 1);
}));

// The peer is released on A's completed reply or on A's reminder contention, so a retry cannot deadlock.
storeTest('two instances retain one due reminder across a safe lock replacement', {
  skip: process.platform === 'win32' ? 'The pathname socket backend requires POSIX' : false, timeout: 2000,
}, async t => fixture(async ({ settings, folders, marker, reminder }) => {
  await reminder(-7 * day);
  const fixed = join(folders.parent, '.usage-lock.d');
  const peerBound = deferred(), allowPeer = deferred(), peerWriting = deferred(), finishPeer = deferred();
  const peer = { ...settings, testHooks: { ...settings.testHooks } };
  let claims = 0, peerClaims = 0, reminderBound = false, captured = false, aWork, bWork;
  peer.testHooks.lockStep = async step => {
    if (step === 'claim') peerClaims++;
    if (step === 'bound' && peerClaims === 1) { peerBound.resolve(); await allowPeer.promise; }
  };
  peer.testHooks.sync = async (file, pathname) => {
    if (segmentName(pathname)) { peerWriting.resolve(); await finishPeer.promise; }
    await file.sync();
  };
  settings.testHooks.lockStep = async step => {
    if (step === 'claim') claims++;
    if (step === 'bound' && claims === 2) reminderBound = true;
    if (step === 'contended' && claims === 2) finishPeer.resolve();
  };
  settings.testHooks.inspect = async pathname => {
    const stat = await lstat(pathname, { bigint: true });
    if (pathname === fixed && reminderBound && !captured) {
      captured = true;
      assert.deepEqual(await readdir(fixed), []);
      allowPeer.resolve(); await Promise.race([peerWriting.promise, bWork.then(() => assert.fail('B did not reach its write'))]);
      assert.notEqual((await lstat(fixed, { bigint: true })).ino, stat.ino);
    }
    return stat;
  };
  try {
    const aLog = await openUsageLog(settings), bLog = await openUsageLog(peer);
    bWork = bLog.session('client', 'fabricated-client').settle(facts, [], true);
    await Promise.race([peerBound.promise, bWork.then(() => assert.fail('B did not bind'))]);
    aWork = aLog.session('client', 'fabricated-client').settle(facts, [], true);
    aWork.then(() => finishPeer.resolve(), () => finishPeer.resolve());
    const replies = await Promise.all([aWork, bWork]);
    assert.equal(captured, true);
    assert.deepEqual(replies.map(reply => reply.kind), ['recorded', 'recorded']);
    assert.equal(replies.flatMap(reply => reply.blocks).filter(block => block === settings.texts.reminder).length, 1);
    assert.equal(JSON.parse(await readFile(marker, 'utf8')).at, new Date(settings.now()).toISOString());
    assert.equal(aLog.state, 'usable'); assert.equal(bLog.state, 'usable');
  } finally {
    allowPeer.resolve(); finishPeer.resolve();
    await Promise.allSettled([aWork, bWork].filter(Boolean));
  }
}));

test('O1: off-by-choice notice and action appear once per client session, never on shell', async () => fixture(async ({ settings, choice }) => {
  await choice(); const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  const notice = { kind: 'run', logging: false, blocks: [settings.texts.offByChoice], action: { tool: usageChoiceTool('xx'), action: 'continue_with_log' } };
  assert.deepEqual(await session.admit(false), { kind: 'run', logging: false });
  assert.deepEqual(await session.admit(true), notice); assert.deepEqual(await session.admit(true), { kind: 'run', logging: false });
  assert.deepEqual(await log.session('client', 'fabricated-client').admit(true), notice);
  assert.deepEqual(await log.session('shell', 'fabricated-client').admit(true), { kind: 'run', logging: false });
}));

for (const permission of ['pending', 'refused']) test(`B1/B2: ${permission} permission writes nothing and does not stop`, async () => fixture(async ({ settings, root }) => {
  settings.permission = async () => permission;
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  assert.deepEqual(await session.admit(true), { kind: 'run', logging: false });
  assert.deepEqual(await session.settle(facts, [], true), { kind: 'not-logged', blocks: [] });
  await log.maintain(true); await session.close('closed'); assert.equal(log.state, 'unchecked'); assert.deepEqual(await readdir(root), []);
}));

storeTest('B3 and A8a: removeAll removes recognised private usage files only, across UUID children', async () => fixture(async ({ settings, folders, seed }) => {
  const child = join(folders.parent, 'abcdefab-cdef-4abc-8def-abcdefabcdef');
  const removed = [];
  for (const directory of [folders.parent, child]) {
    for (const name of [`usage-${randomUUID()}.jsonl`, 'usage-export.jsonl', '.usage-reminder.json', '.usage-maintenance.json']) removed.push(await seed(name, 'fabricated invalid rows', directory));
    const old = await seed(`.usage-pending-${randomUUID()}`, 'fabricated old pending', directory);
    const at = new Date(settings.now() - 3600_001); await utimes(old, at, at); removed.push(old);
  }
  const foreign = await seed('unrecognised.jsonl', 'fabricated foreign'), young = await seed(`.usage-pending-${randomUUID()}`, 'fabricated young pending');
  const unrelated = join(folders.resolved, 'active.jsonl'); await writeFile(unrelated, 'fabricated older store');
  const log = await openUsageLog(settings); await log.removeAll();
  for (const name of removed) await assert.rejects(lstat(name), { code: 'ENOENT' });
  assert.equal(await readFile(foreign, 'utf8'), 'fabricated foreign'); assert.equal(await readFile(young, 'utf8'), 'fabricated young pending');
  assert.equal(await readFile(unrelated, 'utf8'), 'fabricated older store'); assert.ok(await readFile(join(folders.parent, '.usage-log-store')));
}));

test('removeAll on an absent store creates nothing', async () => fixture(async ({ settings, root }) => {
  await (await openUsageLog(settings)).removeAll(); assert.deepEqual(await readdir(root), []);
}));

async function contendedRemoval(delayed = false, t) {
  return fixture(async ({ settings, seed }) => {
    const checkDelay = delayed ? delayClaim(settings, 1, t) : () => {};
    settings.lockWaitMs = 10000; const source = await seed(`usage-${randomUUID()}.jsonl`, 'fabricated');
    const release = await createUsageLock(settings).acquire();
    settings.lockWaitMs = 1000;
    try { await assert.rejects(underContention(t, settings, 1000, next => openUsageLog(next).then(log => log.removeAll()))); assert.equal(await readFile(source, 'utf8'), 'fabricated'); }
    finally { await release(); }
    checkDelay();
  });
}

storeTest('removeAll honours the same parent lock without taking over a held owner', t => contendedRemoval(false, t));
storeTest('delay: removeAll contention survives a slow holder claim', { timeout: 30000 }, t => contendedRemoval(true, t));

storeTest('A2c: removeAll calls the service check freshly before every unlink', async () => fixture(async ({ settings, seed }) => {
  const a = await seed(`usage-${randomUUID()}.jsonl`, 'fabricated'), b = await seed('usage-export.jsonl', 'fabricated');
  let checks = 0, previous = 0, deletions = 0;
  settings.check = async () => { checks++; };
  settings.testHooks.io = (operation, pathname) => { if (operation === 'unlink' && [a, b].includes(pathname)) { assert.ok(checks > previous); previous = checks; deletions++; } };
  await (await openUsageLog(settings)).removeAll(); assert.equal(deletions, 2);
}));

storeTest('removeAll preserves a file replaced after its snapshot', async () => fixture(async ({ settings, seed }) => {
  const source = await seed(`usage-${randomUUID()}.jsonl`, 'fabricated original'); let inspected = false, changed = false;
  settings.testHooks.inspect = async pathname => { const stat = await lstat(pathname, { bigint: true }); if (pathname === source) inspected = true; return stat; };
  settings.check = async () => { if (inspected && !changed) { changed = true; await writeFile(source, 'fabricated changed'); } };
  await assert.rejects((await openUsageLog(settings)).removeAll()); assert.ok(changed); assert.equal(await readFile(source, 'utf8'), 'fabricated changed');
}));

storeTest('removeAll refuses a redirected UUID child without following it', { skip: fileSymlinkSkip }, async () => fixture(async ({ settings, root, folders, seed }) => {
  await seed('unrecognised', 'fabricated'); const foreign = join(root, 'foreign'); await mkdir(foreign, { mode: 0o700 });
  const source = join(foreign, `usage-${randomUUID()}.jsonl`); await writeFile(source, 'fabricated', { mode: 0o600 });
  await symlink(foreign, join(folders.parent, 'abcdefab-cdef-4abc-8def-abcdefabcdef'));
  await assert.rejects((await openUsageLog(settings)).removeAll()); assert.equal(await readFile(source, 'utf8'), 'fabricated');
}));

test('A12: status before preparation is exact, read-only and does not prepare the store', async () => fixture(async ({ settings, root }) => {
  const touches = []; settings.testHooks.io = (operation, pathname) => { touches.push({ operation, pathname }); };
  settings.prepare = async () => assert.fail('status must not prepare');
  const log = await openUsageLog(settings);
  assert.deepEqual(await log.status(), { enabled: true, choice: 'none', writable: 'unknown', oldestDay: null, newestDay: null, rows: 0 });
  assert.equal(log.state, 'unchecked'); assert.deepEqual(await readdir(root), []);
  assert.equal(touches.some(({ operation }) => ['mkdir', 'write', 'rename', 'unlink', 'truncate', 'sync'].includes(operation)), false);
}));

test('status reads complete source rows across folders without changing old rows or tails', async () => fixture(async ({ settings, folders, seed }) => {
  const rows = createUsageRows(settings, 'client', 'fabricated-client'), now = rows.open();
  const old = { ...now, at: '2025-11-01T00:00:00.000Z' }, content = JSON.stringify(old) + '\n' + '{"tail":';
  const a = await seed(`usage-${randomUUID()}.jsonl`, content), child = join(folders.parent, 'abcdefab-cdef-4abc-8def-abcdefabcdef');
  const b = await seed(`usage-${randomUUID()}.jsonl`, JSON.stringify(now) + '\n', child);
  const before = await lstat(a, { bigint: true });
  settings.testHooks.open = async (pathname, flags, ...rest) => { assert.equal(flags & 3, 0, 'status opened a writable handle'); return open(pathname, flags, ...rest); };
  const log = await openUsageLog(settings);
  assert.deepEqual(await log.status(), { enabled: true, choice: 'none', writable: 'unknown', oldestDay: '2025-11-01', newestDay: '2026-01-31', rows: 2 });
  assert.equal(await readFile(a, 'utf8'), content); assert.ok(await readFile(b)); assert.equal((await lstat(a, { bigint: true })).mtimeNs, before.mtimeNs);
}));

function disappearAfterListing(settings, directory, pathname) {
  let removed = false;
  settings.testHooks.readdir = async (folder, ...args) => {
    const names = await readdir(folder, ...args);
    if (!removed && folder === directory && args.length === 0) {
      assert.ok(names.includes(basename(pathname)), 'the disappearing segment was listed');
      await rm(pathname); removed = true;
    }
    return names;
  };
  return () => removed;
}

for (const prepared of [false, true]) for (const location of ['parent', 'child']) {
  (prepared ? storeTest : test)('L2b: status skips a listed segment that disappears in ' + location + ', prepared ' + prepared, async () => fixture(async ({ settings, folders, seed }) => {
    const log = await openUsageLog(settings);
    if (prepared) assert.equal((await log.session('client', 'unknown').admit(true)).logging, true);
    const row = createUsageRows(settings, 'client', 'fabricated-client').open();
    const kept = [{ ...row, at: '2026-01-15T00:00:00.000Z' }, { ...row, at: '2026-01-20T00:00:00.000Z' }];
    await seed(`usage-${randomUUID()}.jsonl`, kept.map(value => JSON.stringify(value) + '\n').join(''));
    const directory = location === 'parent' ? folders.parent : join(folders.parent, randomUUID());
    const gone = await seed(`usage-${randomUUID()}.jsonl`, JSON.stringify({ ...row, at: '2025-12-31T00:00:00.000Z' }) + '\n', directory);
    const before = await log.status();
    assert.equal(before.rows, 3); assert.equal(before.writable, prepared ? 'yes' : 'unknown');
    const removed = disappearAfterListing(settings, directory, gone), mutations = [];
    settings.testHooks.lockStep = async () => assert.fail('status must not acquire the lock');
    settings.testHooks.open = async (pathname, flags, ...args) => { assert.equal(flags & 3, 0, 'status opens read-only'); return open(pathname, flags, ...args); };
    settings.testHooks.io = operation => { if (['mkdir', 'write', 'rename', 'unlink', 'truncate', 'sync', 'probe'].includes(operation)) mutations.push(operation); };
    const result = await log.status();
    assert.equal(removed(), true, 'the removal happened between listing and reading');
    assert.deepEqual(result, { enabled: true, choice: 'none', writable: before.writable, oldestDay: '2026-01-15', newestDay: '2026-01-20', rows: 2 });
    assert.equal(log.state, prepared ? 'usable' : 'unchecked');
    assert.deepEqual(mutations, []);
  }));
}

for (const code of ['ENOENT', 'EACCES', 'EIO']) {
  storeTest('L2b: status handles a segment read failure narrowly: ' + code, async () => fixture(async ({ settings, seed }) => {
    const log = await openUsageLog(settings);
    await log.session('client', 'unknown').admit(true);
    const content = JSON.stringify(createUsageRows(settings, 'client', 'unknown').open()) + '\n';
    const target = await seed(`usage-${randomUUID()}.jsonl`, content);
    await seed(`usage-${randomUUID()}.jsonl`, content);
    let read = false, closed = false;
    settings.testHooks.open = async (pathname, ...args) => {
      const file = await open(pathname, ...args);
      if (pathname === target) {
        file.readFile = async () => { read = true; throw Object.assign(new Error('fabricated read failure'), { code }); };
        const close = file.close.bind(file);
        file.close = async () => { await close(); closed = true; };
      }
      return file;
    };
    const result = await log.status();
    assert.equal(read, true); assert.equal(closed, true, 'the failing reader is closed');
    assert.equal(result.writable, code === 'ENOENT' ? 'yes' : 'no');
    assert.equal(result.rows, code === 'ENOENT' ? 1 : 0);
    assert.equal(log.state, 'usable', 'status does not mutate the gate');
  }));
}

for (const operation of ['append', 'maintain', 'export']) {
  storeTest('L2b: a missing listed segment still refuses guarded ' + operation, async () => fixture(async ({ settings, folders, seed }) => {
    const log = await openUsageLog(settings), session = log.session('client', 'unknown');
    await session.admit(true);
    const target = await seed(`usage-${randomUUID()}.jsonl`, JSON.stringify(createUsageRows(settings, 'client', 'unknown').open()) + '\n');
    const removed = disappearAfterListing(settings, folders.parent, target);
    if (operation === 'append') assert.equal((await session.settle(facts, [], true)).kind, 'cannot-write');
    else if (operation === 'maintain') { await log.maintain(true); assert.equal(log.state, 'unusable'); }
    else assert.equal((await log.export()).status, 'failed');
    assert.equal(removed(), true);
  }));
}

function changeDuringSegmentRead(settings, target, phase, change, defect) {
  let changed = false, closed = false;
  const apply = async () => { if (!changed) { changed = true; await change(); } };
  settings.testHooks.open = async (pathname, flags, ...args) => {
    const file = await open(pathname, flags, ...args);
    if (pathname !== target) return file;
    assert.equal(flags & 3, 0, 'the intercepted source open is read-only');
    const stat = file.stat.bind(file), read = file.readFile.bind(file), close = file.close.bind(file);
    let inspections = 0;
    file.stat = async (...values) => {
      if (phase === 'between lstat and fstat') await apply();
      if (changed && defect === 'stat error') throw Object.assign(new Error('fabricated held-stat failure'), { code: 'EIO' });
      const value = await stat(...values);
      // Windows fixtures supply the POSIX unlinked-handle link count for this race.
      if (phase === 'between lstat and fstat' && process.platform === 'win32') value.nlink = 0n;
      if (changed && defect === 'identity') value.ino = 0n;
      if (changed && defect === 'links') value.nlink = 2n;
      if (changed && defect === 'kind') value.isFile = () => false;
      if (changed && defect === 'mode') value.mode |= 0o020n;
      if (changed && defect === 'owner') value.uid += 1n;
      if (++inspections === 1 && phase === 'after open verification') await apply();
      return value;
    };
    file.readFile = async (...values) => {
      const content = await read(...values);
      if (phase === 'after read') await apply();
      return content;
    };
    file.close = async () => { try { await close(); } finally { closed = true; } };
    if (phase === 'after open') await apply();
    return file;
  };
  return () => ({ changed, closed });
}

for (const location of ['parent', 'child']) {
  storeTest('W1: status skips a segment unlinked between lstat and fstat in ' + location, async () => fixture(async ({ settings, folders, seed }) => {
    const log = await openUsageLog(settings);
    await log.session('client', 'unknown').admit(true);
    const row = createUsageRows(settings, 'client', 'unknown').open();
    await seed(`usage-${randomUUID()}.jsonl`, JSON.stringify({ ...row, at: '2026-01-20T00:00:00.000Z' }) + '\n');
    const directory = location === 'parent' ? folders.parent : join(folders.parent, randomUUID());
    const target = await seed(`usage-${randomUUID()}.jsonl`, JSON.stringify({ ...row, at: '2026-01-15T00:00:00.000Z' }) + '\n', directory);
    const before = await log.status(), mutations = [];
    const observed = changeDuringSegmentRead(settings, target, 'between lstat and fstat', () => rm(target));
    settings.testHooks.lockStep = async () => assert.fail('status must not acquire the lock');
    settings.testHooks.io = operation => { if (['mkdir', 'write', 'rename', 'unlink', 'truncate', 'sync', 'probe'].includes(operation)) mutations.push(operation); };
    assert.deepEqual(await log.status(), { ...before, oldestDay: '2026-01-20', newestDay: '2026-01-20', rows: 1 });
    assert.deepEqual(observed(), { changed: true, closed: true });
    assert.deepEqual(mutations, []); assert.equal(log.state, 'usable');
  }));
}

storeTest('W1: status refuses a replacement between lstat and fstat', async () => fixture(async ({ settings, seed }) => {
  const log = await openUsageLog(settings);
  await log.session('client', 'unknown').admit(true);
  const content = JSON.stringify(createUsageRows(settings, 'client', 'unknown').open()) + '\n';
  const target = await seed(`usage-${randomUUID()}.jsonl`, content);
  await seed(`usage-${randomUUID()}.jsonl`, content);
  const identity = await lstat(target, { bigint: true });
  const observed = changeDuringSegmentRead(settings, target, 'between lstat and fstat', async () => {
    await rm(target); await writeFile(target, content, { mode: 0o600 });
  });
  const result = await log.status();
  assert.deepEqual(observed(), { changed: true, closed: true });
  assert.notEqual((await lstat(target, { bigint: true })).ino, identity.ino);
  assert.equal(result.writable, 'no'); assert.equal(result.rows, 0); assert.equal(log.state, 'usable');
}));

for (const operation of ['append', 'maintain', 'export']) {
  storeTest('W1: a segment unlinked between lstat and fstat still refuses guarded ' + operation, async () => fixture(async ({ settings, seed }) => {
    const log = await openUsageLog(settings), session = log.session('client', 'unknown');
    await session.admit(true);
    const content = JSON.stringify(createUsageRows(settings, 'client', 'unknown').open()) + '\n';
    const target = await seed(`usage-${randomUUID()}.jsonl`, content);
    const neighbour = await seed(`usage-${randomUUID()}.jsonl`, content);
    const observed = changeDuringSegmentRead(settings, target, 'between lstat and fstat', () => rm(target));
    if (operation === 'append') assert.equal((await session.settle(facts, [], true)).kind, 'cannot-write');
    else if (operation === 'maintain') { await log.maintain(true); assert.equal(log.state, 'unusable'); }
    else assert.equal((await log.export()).status, 'failed');
    assert.deepEqual(observed(), { changed: true, closed: true }); assert.equal(await readFile(neighbour, 'utf8'), content);
  }));
}

for (const defect of ['identity', 'kind', 'mode', 'owner']) {
  storeTest('W1: an fstat-boundary disappearance does not conceal a held-handle ' + defect + ' fault', {
    skip: process.platform === 'win32' && ['mode', 'owner'].includes(defect) ? 'POSIX held-file ownership and mode checks' : false,
  }, async () => fixture(async ({ settings, seed }) => {
    const log = await openUsageLog(settings);
    await log.session('client', 'unknown').admit(true);
    const content = JSON.stringify(createUsageRows(settings, 'client', 'unknown').open()) + '\n';
    const target = await seed(`usage-${randomUUID()}.jsonl`, content);
    const observed = changeDuringSegmentRead(settings, target, 'between lstat and fstat', () => rm(target), defect);
    const result = await log.status();
    assert.deepEqual(observed(), { changed: true, closed: true });
    assert.equal(result.writable, 'no'); assert.equal(result.rows, 0); assert.equal(log.state, 'usable');
  }));
}

function changeAtFinalRevision(settings, paths, target, change) {
  const closed = new Set(); let changed = false;
  settings.testHooks.open = async (pathname, flags, ...args) => {
    const file = await open(pathname, flags, ...args);
    if (paths.includes(pathname)) {
      assert.equal(flags & 3, 0, 'the intercepted source open is read-only');
      const close = file.close.bind(file);
      file.close = async () => { await close(); closed.add(pathname); };
    }
    return file;
  };
  settings.testHooks.inspect = async pathname => {
    if (!changed && closed.size === paths.length && pathname === target) { changed = true; await change(); }
    return lstat(pathname, { bigint: true });
  };
  return () => ({ changed, closed: closed.size });
}

for (const location of ['parent', 'child']) {
  storeTest('W1: final status revision tolerates a removed segment in ' + location, async () => fixture(async ({ settings, folders, seed }) => {
    const log = await openUsageLog(settings);
    await log.session('client', 'unknown').admit(true);
    const row = createUsageRows(settings, 'client', 'unknown').open();
    const neighbour = await seed(`usage-${randomUUID()}.jsonl`, JSON.stringify({ ...row, at: '2026-01-20T00:00:00.000Z' }) + '\n');
    const directory = location === 'parent' ? folders.parent : join(folders.parent, randomUUID());
    const target = await seed(`usage-${randomUUID()}.jsonl`, JSON.stringify({ ...row, at: '2026-01-15T00:00:00.000Z' }) + '\n', directory);
    const before = await log.status(), mutations = [];
    assert.equal(before.rows, 2);
    const observed = changeAtFinalRevision(settings, [target, neighbour], target, () => rm(target));
    settings.testHooks.lockStep = async () => assert.fail('status must not acquire the lock');
    settings.testHooks.io = operation => { if (['mkdir', 'write', 'rename', 'unlink', 'truncate', 'sync', 'probe'].includes(operation)) mutations.push(operation); };
    assert.deepEqual(await log.status(), before);
    assert.deepEqual(observed(), { changed: true, closed: 2 });
    assert.deepEqual(mutations, []); assert.equal(log.state, 'usable');
  }));
}

for (const change of ['replacement', 'changed bytes', 'read failure']) {
  storeTest('W1: final status revision still refuses ' + change, async () => fixture(async ({ settings, seed }) => {
    const log = await openUsageLog(settings);
    await log.session('client', 'unknown').admit(true);
    const content = JSON.stringify(createUsageRows(settings, 'client', 'unknown').open()) + '\n';
    const target = await seed(`usage-${randomUUID()}.jsonl`, content), neighbour = await seed(`usage-${randomUUID()}.jsonl`, content);
    const identity = await lstat(target, { bigint: true });
    const observed = changeAtFinalRevision(settings, [target, neighbour], target, async () => {
      if (change === 'read failure') throw Object.assign(new Error('fabricated final inspection failure'), { code: 'EIO' });
      if (change === 'replacement') await rename(target, target + '.fabricated');
      await writeFile(target, content + (change === 'changed bytes' ? ' ' : ''), { mode: 0o600 });
    });
    const result = await log.status();
    assert.deepEqual(observed(), { changed: true, closed: 2 });
    if (change === 'replacement') assert.notEqual((await lstat(target, { bigint: true })).ino, identity.ino);
    assert.equal(result.writable, 'no'); assert.equal(result.rows, 0); assert.equal(log.state, 'usable');
  }));
}

for (const operation of ['append', 'maintain', 'export']) {
  storeTest('W1: post-scan disappearance still refuses guarded ' + operation, async () => fixture(async ({ settings, seed }) => {
    const log = await openUsageLog(settings), session = log.session('client', 'unknown');
    await session.admit(true);
    const content = JSON.stringify(createUsageRows(settings, 'client', 'unknown').open()) + '\n';
    const target = await seed(`usage-${randomUUID()}.jsonl`, content + '{'), neighbour = await seed(`usage-${randomUUID()}.jsonl`, content);
    const observed = changeAtFinalRevision(settings, [target, neighbour], target, () => rm(target));
    if (operation === 'append') assert.equal((await session.settle(facts, [], true)).kind, 'cannot-write');
    else if (operation === 'maintain') { await log.maintain(true); assert.equal(log.state, 'unusable'); }
    else assert.equal((await log.export()).status, 'failed');
    assert.deepEqual(observed(), { changed: true, closed: 2 }); assert.equal(await readFile(neighbour, 'utf8'), content);
  }));
}

for (const phase of ['after open', 'after open verification', 'after read']) for (const location of ['parent', 'child']) {
  storeTest('status skips a segment missing ' + phase + ' in ' + location, async () => fixture(async ({ settings, folders, seed }) => {
    const log = await openUsageLog(settings);
    await log.session('client', 'unknown').admit(true);
    const row = createUsageRows(settings, 'client', 'unknown').open();
    const kept = { ...row, at: '2026-01-20T00:00:00.000Z' };
    await seed(`usage-${randomUUID()}.jsonl`, JSON.stringify(kept) + '\n');
    const directory = location === 'parent' ? folders.parent : join(folders.parent, randomUUID());
    const target = await seed(`usage-${randomUUID()}.jsonl`, JSON.stringify({ ...row, at: '2026-01-15T00:00:00.000Z' }) + '\n', directory);
    const before = await log.status(), mutations = [];
    const observed = changeDuringSegmentRead(settings, target, phase, () => rm(target));
    settings.testHooks.lockStep = async () => assert.fail('status must not acquire the lock');
    settings.testHooks.io = operation => { if (['mkdir', 'write', 'rename', 'unlink', 'truncate', 'sync', 'probe'].includes(operation)) mutations.push(operation); };
    assert.deepEqual(await log.status(), { ...before, oldestDay: '2026-01-20', newestDay: '2026-01-20', rows: 1 });
    assert.deepEqual(observed(), { changed: true, closed: true });
    assert.deepEqual(mutations, []);
    assert.equal(log.state, 'usable');
  }));
}

for (const phase of ['after open', 'after open verification', 'after read']) {
  storeTest('status refuses a replaced segment ' + phase, async () => fixture(async ({ settings, seed }) => {
    const log = await openUsageLog(settings);
    await log.session('client', 'unknown').admit(true);
    const content = JSON.stringify(createUsageRows(settings, 'client', 'unknown').open()) + '\n';
    const target = await seed(`usage-${randomUUID()}.jsonl`, content);
    await seed(`usage-${randomUUID()}.jsonl`, content);
    const before = await lstat(target, { bigint: true });
    const observed = changeDuringSegmentRead(settings, target, phase, async () => {
      await rename(target, target + '.fabricated');
      await writeFile(target, content, { mode: 0o600 });
    });
    const result = await log.status();
    assert.deepEqual(observed(), { changed: true, closed: true });
    assert.notEqual((await lstat(target, { bigint: true })).ino, before.ino);
    assert.equal(result.writable, 'no'); assert.equal(result.rows, 0);
    assert.equal(result.oldestDay, null); assert.equal(result.newestDay, null);
    assert.equal(log.state, 'usable');
  }));
}

for (const operation of ['append', 'maintain', 'export']) {
  storeTest('post-open disappearance still refuses guarded ' + operation, async () => fixture(async ({ settings, seed }) => {
    const log = await openUsageLog(settings), session = log.session('client', 'unknown');
    await session.admit(true);
    const content = JSON.stringify(createUsageRows(settings, 'client', 'unknown').open()) + '\n';
    const target = await seed(`usage-${randomUUID()}.jsonl`, content);
    const neighbour = await seed(`usage-${randomUUID()}.jsonl`, content);
    const observed = changeDuringSegmentRead(settings, target, 'after open', () => rm(target));
    if (operation === 'append') assert.equal((await session.settle(facts, [], true)).kind, 'cannot-write');
    else if (operation === 'maintain') { await log.maintain(true); assert.equal(log.state, 'unusable'); }
    else assert.equal((await log.export()).status, 'failed');
    assert.deepEqual(observed(), { changed: true, closed: true });
    assert.equal(await readFile(neighbour, 'utf8'), content);
  }));
}

for (const defect of ['identity', 'links', 'kind', 'stat error', 'mode', 'owner']) {
  storeTest('a missing pathname does not conceal a held-handle ' + defect + ' fault', {
    skip: process.platform === 'win32' && ['mode', 'owner'].includes(defect) ? 'POSIX held-file ownership and mode checks' : false,
  }, async () => fixture(async ({ settings, seed }) => {
    const log = await openUsageLog(settings);
    await log.session('client', 'unknown').admit(true);
    const content = JSON.stringify(createUsageRows(settings, 'client', 'unknown').open()) + '\n';
    const target = await seed(`usage-${randomUUID()}.jsonl`, content);
    const observed = changeDuringSegmentRead(settings, target, 'after open', () => rm(target), defect);
    const result = await log.status();
    assert.deepEqual(observed(), { changed: true, closed: true });
    assert.equal(result.writable, 'no'); assert.equal(result.rows, 0);
    assert.equal(log.state, 'usable');
  }));
}

storeTest('status skips a missing named file returned as undefined by inspection', async () => fixture(async ({ settings, seed }) => {
  const log = await openUsageLog(settings);
  await log.session('client', 'unknown').admit(true);
  const content = JSON.stringify(createUsageRows(settings, 'client', 'unknown').open()) + '\n';
  const target = await seed(`usage-${randomUUID()}.jsonl`, content);
  await seed(`usage-${randomUUID()}.jsonl`, content);
  const observed = changeDuringSegmentRead(settings, target, 'after open', async () => {
    settings.testHooks.inspect = async pathname => pathname === target ? undefined : lstat(pathname, { bigint: true });
  });
  const result = await log.status();
  assert.deepEqual(observed(), { changed: true, closed: true });
  assert.equal(result.writable, 'yes'); assert.equal(result.rows, 1);
}));

storeTest('status exposes the current disabled/off choice and prepared or stopped gate', async () => fixture(async ({ settings, choice }) => {
  await choice(); let log = await openUsageLog(settings); const session = log.session('client', 'fabricated-client'); await session.admit(true);
  assert.equal((await log.status()).choice, 'off'); assert.equal((await log.status()).writable, 'unknown');
  settings.enabled = false; assert.equal((await log.status()).enabled, false);
  settings.enabled = true; await rm(join(settings.stateDirectory, 'usage-choice.json'));
  log = await openUsageLog(settings); const active = log.session('client', 'fabricated-client'); await active.admit(true);
  assert.equal((await log.status()).writable, 'yes');
  settings.testHooks.write = async () => { throw new Error('fabricated write failure'); }; await active.settle(facts, [], true);
  assert.equal((await log.status()).writable, 'no'); assert.equal((await active.admit(true)).kind, 'stop');
}));

storeTest('A11: an initial marker failure retries silently and starts the interval at the successful write', async () => fixture(async ({ settings, marker, advance }) => {
  settings.testHooks.reminderLockWaitMs = 10000;
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  settings.testHooks.sync = async (file, pathname) => { if (pending(pathname)) throw new Error('fabricated marker failure'); await file.sync(); };
  assert.deepEqual(await session.settle(facts, [], true), { kind: 'recorded', blocks: [settings.texts.start] });
  await assert.rejects(readFile(marker), { code: 'ENOENT' }); assert.equal(log.state, 'usable');
  delete settings.testHooks.sync; advance(day);
  assert.deepEqual((await session.settle(facts, [], true)).blocks, []);
  assert.deepEqual(JSON.parse(await readFile(marker, 'utf8')), { at: new Date(settings.now()).toISOString() });
  advance(7 * day - 1); assert.deepEqual((await session.settle(facts, [], true)).blocks, []);
  advance(1); assert.deepEqual((await session.settle(facts, [], true)).blocks, [settings.texts.reminder]);
}));

storeTest('a due shell reminder is separate from the client-only start notice', async () => fixture(async ({ settings, reminder }) => {
  settings.testHooks.reminderLockWaitMs = 10000; await reminder(-7 * day);
  assert.deepEqual((await (await openUsageLog(settings)).session('shell', 'fabricated-client').settle(facts, [], true)).blocks, [settings.texts.reminder]);
}));

storeTest('a malformed reminder date or extra field cannot trigger or reset a reminder', async () => fixture(async ({ settings, seed, marker }) => {
  await seed('.usage-reminder.json', '{"at":"2020-01-01T00:00:00.000Z","extra":true}');
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  assert.deepEqual((await session.settle(facts, [], true)).blocks, [settings.texts.start]);
  await writeFile(marker, '{"at":"fabricated invalid date"}');
  assert.deepEqual((await session.settle(facts, [], true)).blocks, []);
  assert.equal(await readFile(marker, 'utf8'), '{"at":"fabricated invalid date"}');
}));

storeTest('a marker replaced during publication is preserved and suppresses that reminder', async () => fixture(async ({ settings, reminder, marker }) => {
  settings.testHooks.reminderLockWaitMs = 10000;
  await reminder(-7 * day); const concurrent = JSON.stringify({ at: new Date(settings.now() + day).toISOString() });
  settings.testHooks.sync = async (file, pathname) => { await file.sync(); if (pending(pathname)) await writeFile(marker, concurrent); };
  const log = await openUsageLog(settings);
  assert.deepEqual((await log.session('client', 'fabricated-client').settle(facts, [], true)).blocks, [settings.texts.start]);
  assert.equal(await readFile(marker, 'utf8'), concurrent); assert.equal(log.state, 'usable');
}));

storeTest('a changed parent identity prevents reminder publication', async () => fixture(async ({ settings, folders, reminder, marker }) => {
  settings.testHooks.reminderLockWaitMs = 10000;
  await reminder(-7 * day); const previous = await readFile(marker); let changed = false, checkedChange = false;
  settings.testHooks.inspect = async pathname => { const stat = await lstat(pathname, { bigint: true }); if (changed && pathname === folders.parent) { checkedChange = true; stat.ino += 1n; } return stat; };
  settings.testHooks.sync = async (file, pathname) => { await file.sync(); if (pending(pathname)) changed = true; };
  const log = await openUsageLog(settings);
  assert.deepEqual((await log.session('client', 'fabricated-client').settle(facts, [], true)).blocks, [settings.texts.start]);
  assert.equal(checkedChange, true, 'the changed parent identity was checked after marker sync');
  assert.deepEqual(await readFile(marker), previous);
}));

storeTest('the reminder rechecks service permission after the row sync', async () => fixture(async ({ settings, reminder, marker }) => {
  await reminder(-7 * day); const previous = await readFile(marker); let allowed = true;
  settings.permission = async () => allowed ? 'confirmed' : 'pending';
  settings.testHooks.sync = async (file, pathname) => { await file.sync(); if (segmentName(pathname)) allowed = false; };
  assert.deepEqual((await (await openUsageLog(settings)).session('client', 'fabricated-client').settle(facts, [], true)).blocks, [settings.texts.start]);
  assert.deepEqual(await readFile(marker), previous);
}));

for (const kind of ['symlink', 'hard link', 'mode']) storeTest(`removeAll refuses an unsafe ${kind} entry without changing it`, {
  skip: process.platform === 'win32' && kind === 'mode' ? 'POSIX mode bits do not apply on Windows' : kind === 'symlink' && fileSymlinkSkip,
}, async () => fixture(async ({ settings, root, folders, seed }) => {
  const foreign = join(root, 'foreign'); await writeFile(foreign, 'fabricated foreign', { mode: 0o600 });
  await seed('unrecognised', 'fabricated'); const target = join(folders.parent, 'usage-export.jsonl');
  if (kind === 'symlink') await symlink(foreign, target);
  else if (kind === 'hard link') await link(foreign, target);
  else { await writeFile(target, 'fabricated', { mode: 0o600 }); await chmod(target, 0o644); }
  const before = await lstat(target, { bigint: true });
  await assert.rejects((await openUsageLog(settings)).removeAll());
  assert.equal((await lstat(target, { bigint: true })).ino, before.ino); assert.equal(await readFile(foreign, 'utf8'), 'fabricated foreign');
}));

storeTest('removeAll preserves a temporary exactly one hour old', async () => fixture(async ({ settings, seed }) => {
  const source = await seed(`.usage-pending-${randomUUID()}`, 'fabricated');
  const boundary = new Date(settings.now() - 3600_000); await utimes(source, boundary, boundary);
  const actual = await lstat(source, { bigint: true }); settings.now = () => Number(actual.mtimeMs) + 3600_000;
  await (await openUsageLog(settings)).removeAll(); assert.equal(await readFile(source, 'utf8'), 'fabricated');
}));

storeTest('removeAll preserves parent and child replacements at the unlink boundary', async () => fixture(async ({ settings, folders, seed }) => {
  const child = join(folders.parent, 'abcdefab-cdef-4abc-8def-abcdefabcdef');
  const source = await seed(`usage-${randomUUID()}.jsonl`, 'fabricated', child); let inspected = false, changed = false;
  settings.testHooks.inspect = async pathname => {
    const stat = await lstat(pathname, { bigint: true }); if (pathname === source) inspected = true;
    if (changed && pathname === child) stat.ino += 1n; return stat;
  };
  settings.check = async () => { if (inspected) changed = true; };
  await assert.rejects((await openUsageLog(settings)).removeAll()); assert.equal(await readFile(source, 'utf8'), 'fabricated');
}));

storeTest('a service refusal prevents removeAll and leaves the stop unchanged', async () => fixture(async ({ settings, seed }) => {
  const source = await seed(`usage-${randomUUID()}.jsonl`, 'fabricated invalid row\n');
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  assert.equal((await session.admit(true)).kind, 'stop');
  settings.check = async () => { throw new Error('fabricated refusal'); };
  await assert.rejects(log.removeAll()); assert.equal(await readFile(source, 'utf8'), 'fabricated invalid row\n');
  delete settings.check; await log.removeAll(); assert.equal((await session.admit(true)).kind, 'stop');
}));

test('status reads a stored off choice before preparation without loading the gate', async () => fixture(async ({ settings, choice }) => {
  await choice(); const log = await openUsageLog(settings);
  assert.deepEqual(await log.status(), { enabled: true, choice: 'off', writable: 'unknown', oldestDay: null, newestDay: null, rows: 0 });
  assert.equal(log.state, 'unchecked');
}));

test('status does not read recognised source names from a parent without the ownership marker', async () => fixture(async ({ settings, folders, seed }) => {
  const source = await seed(`usage-${randomUUID()}.jsonl`, JSON.stringify(createUsageRows(settings, 'client', 'fabricated-client').open()) + '\n');
  await rm(join(folders.parent, '.usage-log-store')); const opened = [];
  settings.testHooks.io = (operation, pathname) => { if (operation === 'open') opened.push(pathname); };
  const log = await openUsageLog(settings), result = await log.status();
  assert.equal(result.writable, 'unknown'); assert.equal(result.rows, 0); assert.equal(log.state, 'unchecked');
  assert.equal(opened.includes(source), false);
}));

test('status keeps an unprepared writable result unknown after a source read failure', async () => fixture(async ({ settings, seed }) => {
  const source = await seed(`usage-${randomUUID()}.jsonl`, 'fabricated invalid row\n');
  const log = await openUsageLog(settings);
  assert.deepEqual(await log.status(), { enabled: true, choice: 'none', writable: 'unknown', oldestDay: null, newestDay: null, rows: 0 });
  assert.equal(log.state, 'unchecked'); assert.equal(await readFile(source, 'utf8'), 'fabricated invalid row\n');
}));

storeTest('disabling logging after the row sync suppresses the due reminder', async () => fixture(async ({ settings, reminder, marker }) => {
  await reminder(-7 * day); const previous = await readFile(marker);
  settings.testHooks.sync = async (file, pathname) => { await file.sync(); if (segmentName(pathname)) settings.enabled = false; };
  assert.deepEqual((await (await openUsageLog(settings)).session('client', 'fabricated-client').settle(facts, [], true)).blocks, [settings.texts.start]);
  assert.deepEqual(await readFile(marker), previous);
}));

storeTest('a service refusal at the reminder write keeps its marker and recorded reply', async () => fixture(async ({ settings, reminder, marker }) => {
  settings.testHooks.reminderLockWaitMs = 10000;
  await reminder(-7 * day); const previous = await readFile(marker); let refuse = false, refused = false;
  settings.testHooks.io = (operation, pathname) => { if (operation === 'open' && pathname === marker) refuse = true; };
  settings.check = async () => { if (refuse) { refused = true; throw new Error('fabricated reminder check refusal'); } };
  const log = await openUsageLog(settings);
  assert.deepEqual((await log.session('client', 'fabricated-client').settle(facts, [], true)).blocks, [settings.texts.start]);
  assert.equal(refused, true, 'the service check refused reminder processing');
  assert.deepEqual(await readFile(marker), previous); assert.equal(log.state, 'usable');
}));

test('status takes date extrema rather than relying on source row order', async () => fixture(async ({ settings, seed }) => {
  const row = createUsageRows(settings, 'client', 'fabricated-client').open();
  const values = [row, { ...row, at: '2025-11-01T00:00:00.000Z' }, { ...row, at: '2025-12-01T00:00:00.000Z' }];
  await seed(`usage-${randomUUID()}.jsonl`, values.map(value => JSON.stringify(value) + '\n').join(''));
  const result = await (await openUsageLog(settings)).status();
  assert.equal(result.oldestDay, '2025-11-01'); assert.equal(result.newestDay, '2026-01-31'); assert.equal(result.rows, 3);
}));

test('an ownership marker with unexpected bytes prevents a status source read', async () => fixture(async ({ settings, folders, seed }) => {
  const source = await seed(`usage-${randomUUID()}.jsonl`, JSON.stringify(createUsageRows(settings, 'client', 'fabricated-client').open()) + '\n');
  await writeFile(join(folders.parent, '.usage-log-store'), '{"format":2}'); const opened = [];
  settings.testHooks.io = (operation, pathname) => { if (operation === 'open') opened.push(pathname); };
  const log = await openUsageLog(settings); assert.equal((await log.status()).rows, 0); assert.equal(opened.includes(source), false);
}));

test('status rejects a source revision changed after its read without changing the gate', async () => fixture(async ({ settings, seed }) => {
  const bytes = JSON.stringify(createUsageRows(settings, 'client', 'fabricated-client').open()) + '\n';
  const source = await seed(`usage-${randomUUID()}.jsonl`, bytes);
  settings.testHooks.open = async (pathname, ...args) => {
    const file = await open(pathname, ...args);
    if (pathname === source) {
      const close = file.close.bind(file);
      file.close = async () => { await close(); await writeFile(source, ' ' + bytes); };
    }
    return file;
  };
  const log = await openUsageLog(settings); assert.equal((await log.status()).rows, 0); assert.equal(log.state, 'unchecked');
}));

test('status rejects a process directory identity changed after reading its segment', async () => fixture(async ({ settings, folders, seed }) => {
  const child = join(folders.parent, 'abcdefab-cdef-4abc-8def-abcdefabcdef');
  const source = await seed(`usage-${randomUUID()}.jsonl`, JSON.stringify(createUsageRows(settings, 'client', 'fabricated-client').open()) + '\n', child);
  let changed = false;
  settings.testHooks.open = async (pathname, ...args) => {
    const file = await open(pathname, ...args);
    if (pathname === source) { const close = file.close.bind(file); file.close = async () => { await close(); changed = true; }; }
    return file;
  };
  settings.testHooks.inspect = async pathname => { const stat = await lstat(pathname, { bigint: true }); if (changed && pathname === child) stat.ino += 1n; return stat; };
  assert.equal((await (await openUsageLog(settings)).status()).rows, 0);
}));

storeTest('a marker replaced just after its snapshot read is never adopted', async () => fixture(async ({ settings, reminder, marker }) => {
  settings.testHooks.reminderLockWaitMs = 10000;
  await reminder(-7 * day); const concurrent = JSON.stringify({ at: new Date(settings.now() + day).toISOString() }); let changed = false;
  settings.testHooks.open = async (pathname, ...args) => {
    const file = await open(pathname, ...args);
    if (pathname === marker) {
      const close = file.close.bind(file); file.close = async () => { await close(); if (!changed) { changed = true; await writeFile(marker, concurrent); } };
    }
    return file;
  };
  assert.deepEqual((await (await openUsageLog(settings)).session('client', 'fabricated-client').settle(facts, [], true)).blocks, [settings.texts.start]);
  assert.equal(changed, true, 'the reminder marker was replaced after its snapshot read');
  assert.equal(await readFile(marker, 'utf8'), concurrent);
}));

storeTest('removeAll validates every file before deleting any recognised neighbour', async () => fixture(async ({ settings, folders, seed }) => {
  const a = await seed('.usage-maintenance.json', 'fabricated first'), b = await seed('usage-export.jsonl', 'fabricated second');
  const names = (await readdir(folders.parent)).filter(name => [basename(a), basename(b)].includes(name));
  const unsafe = join(folders.parent, names.at(-1));
  settings.testHooks.inspect = async pathname => { const stat = await lstat(pathname, { bigint: true }); if (pathname === unsafe) stat.nlink = 2n; return stat; };
  await assert.rejects((await openUsageLog(settings)).removeAll());
  assert.equal(await readFile(a, 'utf8'), 'fabricated first'); assert.equal(await readFile(b, 'utf8'), 'fabricated second');
}));

storeTest('a clock moved outside the row date format cannot publish an invalid reminder marker', async () => fixture(async ({ settings, marker, reminder, advance }) => {
  settings.testHooks.reminderLockWaitMs = 10000;
  await reminder(-7 * day); const previous = await readFile(marker); let moved = false;
  settings.testHooks.sync = async (file, pathname) => {
    await file.sync(); if (segmentName(pathname)) { advance(Date.parse('+010000-01-31T12:34:56.789Z') - settings.now()); moved = true; }
  };
  assert.deepEqual(await (await openUsageLog(settings)).session('client', 'fabricated-client').settle(facts, [], true), { kind: 'recorded', blocks: [settings.texts.start] });
  assert.equal(moved, true, 'the clock moved outside the row date format after the source sync');
  assert.deepEqual(await readFile(marker), previous);
}));

for (const phase of ['lock acquisition', 'marker sync']) for (const cancellation of ['shutdown', 'off choice']) {
  storeTest(`A11: ${cancellation} during reminder ${phase} preserves the acknowledged recorded reply`, async t => fixture(async ({ settings, folders, marker, reminder }) => {
    const clock = controlledClock(t);
    settings.testHooks.reminderLockWaitMs = cancellation === 'off choice' && phase === 'lock acquisition' ? 10000 : 50;
    await reminder(-7 * day); const previousMarker = await readFile(marker);
    const entered = deferred(), held = deferred(); let acquisitions = 0;
    const choiceContended = deferred(), allowChoice = deferred(), markerReleased = deferred();
    let markerNode, choiceCanRetry = false;
    const setTimer = globalThis.setTimeout;
    t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => {
      const timer = setTimer(callback, delay, ...args);
      if (choiceCanRetry && delay <= 20) queueMicrotask(() => clock.advance(delay));
      return timer;
    });
    settings.testHooks.lockStep = async (step, pathname) => {
      if (step === 'claim' && ++acquisitions === 2 && phase === 'lock acquisition') {
        entered.resolve(); await held.promise;
      }
      if (step === 'bound' && acquisitions === 2) markerNode = basename(pathname);
      if (step === 'closed' && basename(pathname) === markerNode) markerReleased.resolve();
      if (step === 'contended' && acquisitions === 3 && phase === 'marker sync') {
        choiceContended.resolve(); await allowChoice.promise;
      }
    };
    settings.testHooks.sync = async (file, pathname) => {
      if (pending(pathname) && phase === 'marker sync') { entered.resolve(); await held.promise; }
      await file.sync();
    };
    const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
    const other = log.session('client', 'fabricated-client');
    const settling = session.settle(facts, [], true);
    await Promise.race([entered.promise, settling.then(() => assert.fail('did not reach the held reminder'))]);
    const names = (await readdir(folders.parent)).filter(segmentName), saved = await Promise.all(names.map(name => readFile(join(folders.parent, name))));
    assert.equal(saved.flatMap(bytes => bytes.toString('utf8').trim().split('\n').map(JSON.parse)).length, 2);
    let choosing;
    try {
      if (cancellation === 'shutdown') {
        const stopping = log.shutdown(phase === 'lock acquisition' ? 0 : 100);
        if (phase === 'marker sync') clock.advance(100);
        await stopping;
      }
      else {
        settings.permission = async () => { throw new Error('fabricated independent admission refusal'); };
        assert.equal((await other.admit(true)).kind, 'stop'); delete settings.permission;
        choosing = other.continueWithoutLog('yes');
        if (phase === 'lock acquisition') {
          assert.equal((await choosing).persisted, true);
          assert.equal(clock.now, 0, 'the controlled clock has not advanced at all');
          assert.ok(clock.now < settings.testHooks.reminderLockWaitMs, 'the reminder budget is demonstrably unexpired when no returns');
        } else await Promise.race([choiceContended.promise, choosing.then(() => assert.fail('the off choice did not contend with the held marker'))]);
      }
      let returned = false; settling.then(() => { returned = true; });
      await nextTurn(); assert.equal(returned, true, 'cancellation returns the acknowledged call without its held reminder');
      assert.deepEqual(await settling, { kind: 'recorded', blocks: [settings.texts.start] });
      if (cancellation === 'shutdown') assert.equal(log.state, 'usable');
      const admission = await session.admit(true); assert.equal(admission.kind, 'run'); assert.equal(admission.logging, false);
    } finally {
      held.resolve(); await settling;
      if (choosing && phase === 'marker sync') {
        await markerReleased.promise;
        choiceCanRetry = true; allowChoice.resolve();
      }
      if (choosing) await choosing;
      await log.status();
    }
    assert.deepEqual(await readFile(marker), previousMarker);
    if (cancellation === 'shutdown') assert.equal(log.state, 'usable', 'late reminder completion must not create a stop');
    for (let i = 0; i < names.length; i++) assert.deepEqual(await readFile(join(folders.parent, names[i])), saved[i]);
    if (cancellation === 'off choice') {
      assert.equal((await session.continueWithLog()).status, 'resumed');
      assert.deepEqual((await session.settle(facts, [], true)).blocks, [settings.texts.reminder]);
      const rows = (await Promise.all((await readdir(folders.parent)).filter(segmentName).map(name => readFile(join(folders.parent, name), 'utf8')))).flatMap(bytes => bytes.trim().split('\n').map(JSON.parse));
      assert.equal(rows.filter(row => row.kind === 'connection.open' && row.session === session.id).length, 1);
    }
  }));
}

for (const cancellation of ['shutdown', 'off choice']) storeTest(`A11: late ${cancellation} cannot append a reminder to an already returned reply`, async () => fixture(async ({ settings, marker, reminder }) => {
  settings.testHooks.reminderLockWaitMs = 10000;
  await reminder(-7 * day);
  const entered = deferred(), held = deferred(); let published = false, interrupted = false, cancelling;
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client'), other = log.session('client', 'fabricated-client');
  settings.testHooks.sync = async (file, pathname) => { if (pending(pathname)) { entered.resolve(); await held.promise; } await file.sync(); };
  settings.testHooks.io = (operation, pathname) => { if (operation === 'rename' && pathname === marker) published = true; };
  settings.testHooks.lockStep = async step => {
    if (published && !interrupted && step === 'release') {
      interrupted = true;
      if (cancellation === 'shutdown') cancelling = log.shutdown(0);
      else cancelling = other.continueWithoutLog('yes');
    }
  };
  const settling = session.settle(facts, [], true);
  await Promise.race([entered.promise, settling.then(() => assert.fail('did not reach the held marker sync'))]);
  try {
    if (cancellation === 'off choice') {
      settings.permission = async () => { throw new Error('fabricated independent admission refusal'); };
      assert.equal((await other.admit(true)).kind, 'stop'); delete settings.permission;
    }
  } finally { held.resolve(); }
  const reply = await settling;
  if (cancelling) await cancelling;
  await log.status();
  assert.equal(interrupted, true); assert.deepEqual(reply, { kind: 'recorded', blocks: [settings.texts.start] });
  assert.deepEqual(JSON.parse(await readFile(marker, 'utf8')), { at: new Date(settings.now()).toISOString() });
}));

function holdReminderLock(settings, delayed = false, t) {
  let attempts = 0, blockedAt, holding, ready = false, cleaned = false;
  const contended = deferred();
  const otherSettings = { ...settings, testHooks: { platform: process.platform, lockPlatform: process.platform === 'win32' ? 'win32' : 'linux' } };
  const checkDelay = delayed ? delayClaim(otherSettings, 1, t) : () => {};
  const other = createUsageLock(otherSettings);
  settings.testHooks.lockStep = async step => {
    if (step === 'claim' && ++attempts === 2) blockedAt = performance.now();
    if (step === 'contended' && attempts === 2) contended.resolve();
    if (step === 'closed' && attempts === 2) cleaned = true;
    // Prepare the holder after the source releases, before the reminder deadline starts.
    if (step === 'closed' && attempts === 1) {
      holding = other.acquire(); await holding; ready = true;
    }
  };
  return { checkDelay, contended: contended.promise, get cleaned() { return cleaned; }, get ready() { return ready; }, get attempts() { return attempts; }, get blockedAt() { return blockedAt; },
    async release() { if (holding) { await (await holding)(); holding = undefined; } } };
}

for (const budget of [undefined, 1000]) {
  storeTest('Y2b: reminder acquisition timer uses ' + (budget === undefined ? 'the default 50 ms' : 'the internal override'), async t => fixture(async ({ settings, reminder }) => {
    await reminder(-7 * day);
    settings.testHooks.reminderLockWaitMs = budget;
    let rowsSynced = false;
    const budgets = [], setTimer = globalThis.setTimeout;
    settings.testHooks.sync = async (file, pathname) => {
      await file.sync();
      if (segmentName(pathname)) rowsSynced = true;
    };
    t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => {
      if (rowsSynced) budgets.push(delay);
      return setTimer(callback, delay, ...args);
    });
    const reply = await (await openUsageLog(settings)).session('client', 'unknown').settle(facts, [], true);
    assert.equal(reply.kind, 'recorded');
    assert.deepEqual(budgets, [budget ?? 50], 'only the reminder acquisition starts a timer after the rows are synced');
  }));
}

storeTest('Y1: a marker that is not due makes no reminder lock attempt', async () => fixture(async ({ settings, marker, reminder }) => {
  await reminder(-day); const previous = await readFile(marker);
  let acquisitions = 0;
  settings.testHooks.lockStep = async step => { if (step === 'claim') acquisitions++; };
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  assert.deepEqual(await session.settle(facts, [], true), { kind: 'recorded', blocks: [settings.texts.start] });
  assert.equal(acquisitions, 1, 'only the source append takes the parent lock');
  assert.deepEqual(await readFile(marker), previous);
  assert.equal(log.state, 'usable');
}));

async function expireReminder(t, held, settling) {
  const clock = controlledClock(t); let returned = false;
  settling.then(() => { returned = true; });
  await Promise.race([held.contended, settling.then(() => assert.fail('the reminder did not reach contention'))]);
  clock.advance(49); await nextTurn();
  assert.equal(returned, false, 'the 50 ms reminder budget has not expired');
  clock.advance(1); await nextTurn();
  assert.equal(returned, true, 'the reminder returns at its exact controlled deadline');
  const reply = await settling;
  while (!held.cleaned) { await nextTurn(); clock.advance(0); }
  return reply;
}
async function reminderContention(delayed = false, t) {
  controlledClock(t);
  return fixture(async ({ settings, marker, reminder }) => {
    settings.testHooks.reminderLockWaitMs = 50;
    await reminder(-7 * day); const previous = await readFile(marker);
    const held = holdReminderLock(settings, delayed, t), log = await openUsageLog(settings);
    try {
      const reply = await expireReminder(t, held, log.session('client', 'fabricated-client').settle(facts, [], true));
      assert.equal(held.attempts, 2, 'the reminder reached its acquisition attempt');
      assert.equal(held.ready, true, 'the holder setup finished before the reminder budget');
      const elapsed = performance.now() - held.blockedAt;
      assert.deepEqual(reply, { kind: 'recorded', blocks: [settings.texts.start] });
      assert.equal(elapsed, 50, 'the reminder spends its exact controlled acquisition budget');
      assert.deepEqual(await readFile(marker), previous);
      assert.equal(log.state, 'usable');
    } finally { await held.release(); }
    held.checkDelay();
  });
}

storeTest('Y1: reminder contention returns the recorded reply after a 50 ms acquisition budget',
  t => reminderContention(false, t));
storeTest('delay: reminder contention starts after a slow holder claim', { timeout: 30000 },
  t => reminderContention(true, t));

async function reminderBackoffRetry(delayed = false, t) {
  controlledClock(t);
  return fixture(async ({ settings, marker, reminder, advance }) => {
    settings.testHooks.reminderLockWaitMs = 50;
    await reminder(-7 * day); const previous = await readFile(marker);
    const held = holdReminderLock(settings, false, t), log = await openUsageLog(settings);
    const session = log.session('client', 'fabricated-client');
    try {
      assert.deepEqual((await expireReminder(t, held, session.settle(facts, [], true))).blocks, [settings.texts.start]);
      assert.equal(held.attempts, 2, 'the skipped reminder reached its acquisition attempt');
    } finally { await held.release(); }
    settings.testHooks.reminderLockWaitMs = 10000;
    for (const elapsed of [0, 59_999]) {
      advance(elapsed);
      const before = held.attempts;
      assert.deepEqual(await session.settle(facts, [], true), { kind: 'recorded', blocks: [] });
      assert.equal(held.attempts - before, 1, 'back-off permits only the source lock');
      assert.deepEqual(await readFile(marker), previous);
    }
    advance(1);
    const checkDelay = delayed ? delayClaim(settings, 2, t) : () => {};
    const before = held.attempts;
    assert.deepEqual(await session.settle(facts, [], true), { kind: 'recorded', blocks: [settings.texts.reminder] });
    assert.equal(held.attempts - before, 2, 'the due reminder retries after back-off');
    assert.deepEqual(JSON.parse(await readFile(marker, 'utf8')), { at: new Date(settings.now()).toISOString() });
    assert.equal(log.state, 'usable');
    checkDelay();
  });
}

storeTest('Y1: a skipped reminder backs off for 60 seconds and retries at the boundary',
  t => reminderBackoffRetry(false, t));
storeTest('delay: reminder retry survives a slow claim after back-off', { timeout: 30000 },
  t => reminderBackoffRetry(true, t));

storeTest('Y1: reminder back-off is shared by log instances using the same parent', async t => fixture(async ({ settings, reminder }) => {
  settings.testHooks.reminderLockWaitMs = 50;
  await reminder(-7 * day);
  controlledClock(t);
  const held = holdReminderLock(settings, false, t);
  try {
    await expireReminder(t, held, (await openUsageLog(settings)).session('client', 'unknown').settle(facts, [], true));
    assert.equal(held.attempts, 2, 'the first log instance reached the reminder acquisition');
  } finally { await held.release(); }
  const before = held.attempts;
  const reply = await (await openUsageLog(settings)).session('client', 'unknown').settle(facts, [], true);
  assert.deepEqual(reply, { kind: 'recorded', blocks: [settings.texts.start] });
  assert.equal(held.attempts - before, 1, 'the process back-off also covers another handle');
}));

storeTest('Y1: the due marker is rechecked after the reminder acquires the lock', async () => fixture(async ({ settings, marker, reminder }) => {
  await reminder(-7 * day);
  const current = JSON.stringify({ at: new Date(settings.now()).toISOString() });
  let acquisitions = 0;
  settings.testHooks.lockStep = async step => {
    if (step === 'claim' && ++acquisitions === 2) await writeFile(marker, current);
  };
  assert.deepEqual(await (await openUsageLog(settings)).session('client', 'unknown').settle(facts, [], true),
    { kind: 'recorded', blocks: [settings.texts.start] });
  assert.equal(await readFile(marker, 'utf8'), current);
}));

storeTest('Y1: a per-operation budget cannot extend the configured acquisition bound', async t => fixture(async ({ settings }) => {
  const held = await createUsageLock(settings).acquire();
  settings.lockWaitMs = 50;
  try {
    await assert.rejects(underContention(t, settings, 50, next => createUsageLock(next).acquire(1000)), error => error.code === 'USAGE_LOCK_UNAVAILABLE');
  } finally { await held(); }
}));

storeTest('Y1: a pending reminder claim is bounded by the 50 ms timer', async t => fixture(async ({ settings }) => {
  const clock = controlledClock(t);
  settings.testHooks.reminderLockWaitMs = 50;
  const entered = deferred(), held = deferred(), completed = deferred();
  let acquisitions = 0;
  settings.testHooks.lockStep = async step => {
    if (step === 'claim' && ++acquisitions === 2) {
      entered.resolve(); await held.promise; completed.resolve();
      throw Object.assign(new Error('fabricated late contention'), { code: 'EEXIST' });
    }
  };
  const log = await openUsageLog(settings);
  const settling = log.session('client', 'unknown').settle(facts, [], true);
  try {
    await Promise.race([entered.promise, settling.then(() => assert.fail('did not reach the held acquisition'))]);
    clock.advance(49); await nextTurn();
    let returned = false; settling.then(() => { returned = true; }); await nextTurn();
    assert.equal(returned, false, 'the pending claim retains the full 50 ms budget');
    clock.advance(1); await nextTurn();
    assert.equal(returned, true, 'the held claim returns at its controlled deadline');
    assert.deepEqual(await settling, { kind: 'recorded', blocks: [settings.texts.start] });
    assert.equal(log.state, 'usable');
  } finally { held.resolve(); await settling; await completed.promise; }
}));

storeTest('Y1: a marker publication failure does not start acquisition back-off', async () => fixture(async ({ settings, marker }) => {
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  settings.testHooks.sync = async (file, pathname) => {
    if (pending(pathname)) throw new Error('fabricated marker sync failure');
    await file.sync();
  };
  assert.deepEqual(await session.settle(facts, [], true), { kind: 'recorded', blocks: [settings.texts.start] });
  await assert.rejects(readFile(marker), { code: 'ENOENT' });
  delete settings.testHooks.sync;
  assert.deepEqual(await session.settle(facts, [], true), { kind: 'recorded', blocks: [] });
  assert.deepEqual(JSON.parse(await readFile(marker, 'utf8')), { at: new Date(settings.now()).toISOString() });
  assert.equal(log.state, 'usable');
}));

storeTest('L2a: a reminder store-marker failure after acquisition retries at the next due settle', async () => fixture(async ({ settings, folders, marker, reminder }) => {
  settings.testHooks.reminderLockWaitMs = 10000;
  await reminder(-7 * day);
  const previous = await readFile(marker), storeMarker = join(folders.parent, '.usage-log-store'), time = settings.now();
  let acquisitions = 0, failedReads = 0, refuseMarker = false;
  settings.testHooks.lockStep = async step => {
    if (step === 'claim' && ++acquisitions === 2) refuseMarker = true;
  };
  settings.testHooks.open = async (pathname, ...args) => {
    const file = await open(pathname, ...args);
    if (pathname === storeMarker && refuseMarker) {
      refuseMarker = false;
      file.readFile = async () => { failedReads++; return '{"format":2}'; };
    }
    return file;
  };
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  assert.deepEqual(await session.settle(facts, [], true), { kind: 'recorded', blocks: [settings.texts.start] });
  assert.equal(acquisitions, 2, 'the reminder reached its lock');
  assert.equal(failedReads, 1, 'the acquired reminder failed its store-marker check');
  assert.equal(log.state, 'usable');
  assert.deepEqual(await readFile(marker), previous);
  assert.equal(await readFile(storeMarker, 'utf8'), '{"format":1}');
  assert.deepEqual(await session.settle(facts, [], true), { kind: 'recorded', blocks: [settings.texts.reminder] });
  assert.equal(settings.now(), time, 'no back-off interval has elapsed');
  assert.equal(acquisitions, 4, 'the next settle tries both the source and due reminder locks');
  assert.equal(log.state, 'usable');
  assert.deepEqual(JSON.parse(await readFile(marker, 'utf8')), { at: new Date(time).toISOString() });
}));

storeTest('Y1: a late successful reminder bind releases its lock', async t => fixture(async ({ settings, folders }) => {
  const clock = controlledClock(t);
  settings.testHooks.reminderLockWaitMs = 50;
  const entered = deferred(), held = deferred(), completed = deferred();
  let acquisitions = 0;
  let late = false;
  settings.testHooks.lockStep = async step => {
    if (step === 'bound' && ++acquisitions === 2) {
      late = true; entered.resolve(); await held.promise;
    }
    if (step === 'closed' && late) completed.resolve();
  };
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  const settling = session.settle(facts, [], true);
  try {
    await Promise.race([entered.promise, settling.then(() => assert.fail('did not reach the held acquisition'))]);
    let returned = false; settling.then(() => { returned = true; });
    clock.advance(50); await nextTurn();
    assert.equal(returned, true, 'the held bind returns at its controlled deadline');
    assert.deepEqual(await settling, { kind: 'recorded', blocks: [settings.texts.start] });
  } finally { held.resolve(); await settling; await completed.promise; }
  if (process.platform !== 'win32') assert.deepEqual(await readdir(join(folders.parent, '.usage-lock.d')), []);
  assert.deepEqual(await session.settle(facts, [], true), { kind: 'recorded', blocks: [] });
  assert.equal(log.state, 'usable');
}));
