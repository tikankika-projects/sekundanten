import { spawnSync as probeSpawn } from 'node:child_process';
import { constants as probeFlags } from 'node:fs';
import { open as probeOpen } from 'node:fs/promises';
import { createServer as probeServer, createConnection as probeConnection } from 'node:net';
import filesystem from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { Server } from 'node:net';
import assert from 'node:assert/strict';
import { chmod, link, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { createUsageLock, familyTexts, openUsageLog, resolveUsageFolders, usageChoiceTool } from '../src/usage-log.ts';

const storeNeeds = process.platform === 'win32' ? ['an exclusive file lock'] : ['a Unix socket'];
const nativeNeeds = process.platform === 'darwin' ? ['a child process', 'an exclusive file lock'] : storeNeeds;
const facilities = await probeFacilities([...new Set([...storeNeeds, ...nativeNeeds])]);
async function probeFacilities(needs) {
  const refused = {}, root = await realpath(await mkdtemp(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'uf-')));
  try {
    if (needs.includes('a child process')) {
      try {
        const child = probeSpawn(process.execPath, ['-e', ''], { cwd: root, stdio: 'ignore', timeout: 1000, env: { ...process.env, NODE_OPTIONS: '' } });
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
            { cwd: root, encoding: 'utf8', timeout: 1000, env: { ...process.env, NODE_OPTIONS: '' } });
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

// Keep real socket rows and exercise their choice protocol separately with file-backed listener nodes.
function choiceTest(name, ...args) {
  const run = args.pop();
  storeTest(name, ...args, () => run(fixture));
  test('choice protocol: ' + name, { ...args[0], skip: process.platform === 'win32' ? 'The listener model uses the POSIX backend' : args[0]?.skip },
    t => run(work => fixture(work, t)));
}

async function withListenerFiles(t, settings, run) {
  const listeners = new Map(), inspect = filesystem.lstat, remove = filesystem.unlink;
  t.mock.method(Server.prototype, 'listen', function (pathname, callback) {
    listeners.set(this, pathname);
    void writeFile(pathname, '', { mode: 0o600 }).then(callback, error => this.emit('error', error));
    return this;
  });
  t.mock.getter(Server.prototype, 'listening', function () { return listeners.has(this); });
  t.mock.method(Server.prototype, 'close', function (callback) {
    const pathname = listeners.get(this); listeners.delete(this);
    void remove(pathname).catch(error => { if (error.code !== 'ENOENT') throw error; }).then(() => callback(), callback);
    return this;
  });
  t.mock.method(filesystem, 'lstat', async (...args) => {
    const stat = await inspect(...args);
    if (/[/\\]s-[0-9a-f]{16}$/.test(args[0])) { stat.isSocket = () => true; stat.isFile = () => false; }
    return stat;
  });
  // A modelled listener stays live until its holder releases it; rename still provides exclusion.
  settings.testHooks.lockConnect = async () => undefined;
  syncBuiltinESMExports();
  try { await run(); }
  finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
}

const facts = { tool: 'inspect', outcome: 'ok', code: 'OK', durationMs: 2, resultBytes: 42 };
const isSegment = pathname => /^usage-[0-9a-f-]{36}\.jsonl$/.test(basename(pathname));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

function delayNextClaim(settings) {
  const previous = settings.testHooks.lockStep;
  let delayed = false;
  settings.testHooks.lockStep = async (...args) => {
    await previous?.(...args);
    if (args[0] === 'claim' && !delayed) { delayed = true; await pause(1500); }
  };
  return () => assert.equal(delayed, true, 'the uncontended claim reached its delay');
}

async function drainChoiceWriter(session) {
  // Resume drains the private choice queue. Call only after checking the off state.
  let timer;
  try {
    const result = await Promise.race([session.continueWithLog(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Choice publication did not settle before fixture removal')), 10000);
    })]);
    assert.equal(result.status, 'resumed');
  } finally { clearTimeout(timer); }
}

for (const known of ['startup', 'off']) {
  test('P2: a choice read EPERM ' + (known === 'off' ? 'keeps the known off choice' : 'turns logging off at startup'), async () => fixture(async ({ settings, choice, off, saveChoice }) => {
    settings.testHooks.lockPlatform = process.platform;
    await saveChoice();
    const log = await openUsageLog(settings), session = log.session('client', 'unknown');
    if (known === 'off') {
      assert.equal((await session.admit(true)).logging, false);
      await writeFile(choice, off + ' ');
    }
    let reads = 0, closes = 0;
    settings.testHooks.open = async (pathname, ...args) => {
      const file = await open(pathname, ...args);
      if (pathname === choice) {
        file.readFile = async () => { reads++; throw Object.assign(new Error('fabricated choice read refusal'), { code: 'EPERM' }); };
        const close = file.close.bind(file);
        file.close = async () => { await close(); closes++; };
      }
      return file;
    };
    const admission = await session.admit(true);
    assert.equal(admission.kind, 'run'); assert.equal(admission.logging, false);
    assert.equal(reads, 1); assert.equal(closes, 1);
    assert.equal(await readFile(choice, 'utf8'), known === 'off' ? off + ' ' : off);
    delete settings.testHooks.open;
    assert.equal((await session.admit(true)).logging, false);
  }));
}
async function fixture(run, listenerModel) {
  // A short /tmp root keeps POSIX pathname sockets within their byte limits.
  const root = await realpath(await mkdtemp(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'ul-')));
  const settings = {
    serviceName: 'Fabricated Service', serviceVersion: '1.0.0', enabled: true, explicit: true,
    toolSuffix: 'xx', usageFolderName: 'fabricated-service', tools: ['inspect'], writingTools: [],
    documentKinds: ['draft'], clients: ['fabricated-client'], outcomes: ['ok'], codes: ['OK'], fallbackCode: 'OK',
    stateDirectory: join(root, 'state'), logDirectory: join(root, 'logs'), sharing: 'process-safe',
    texts: familyTexts('Fabricated Service'), now: () => Date.parse('2026-01-31T12:34:56.789Z'), lockWaitMs: 10000,
    testHooks: { platform: process.platform, lockPlatform: process.platform === 'win32' ? 'win32' : 'linux' },
  };
  const folders = resolveUsageFolders(settings), choice = join(settings.stateDirectory, 'usage-choice.json');
  const off = JSON.stringify({ format: 1, choice: 'off', at: new Date(settings.now()).toISOString() });
  const saveChoice = async (content = off) => {
    await mkdir(settings.stateDirectory, { recursive: true, mode: 0o700 });
    await writeFile(choice, content, { mode: 0o600 });
  };
  const rows = async () => {
    const names = await readdir(folders.parent).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    const values = [];
    for (const name of names.filter(isSegment)) values.push(...(await readFile(join(folders.parent, name), 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse));
    return values;
  };
  const stop = async session => {
    settings.testHooks.sync = async (file, pathname) => { if (isSegment(pathname)) throw new Error('fabricated sync failure'); await file.sync(); };
    assert.deepEqual(await session.settle(facts, [], true), { kind: 'cannot-write', blocks: [settings.texts.stop] });
    delete settings.testHooks.sync;
    assert.equal((await session.admit(true)).kind, 'stop');
  };
  const work = () => run({ settings, folders, root, choice, off, saveChoice, rows, stop });
  try { if (listenerModel) await withListenerFiles(listenerModel, settings, work); else await work(); }
  finally { await rm(root, { recursive: true, force: true }); }
}

async function readOnlyStatus(log, settings) {
  const hooks = settings.testHooks, mutations = [];
  settings.testHooks = { ...hooks,
    lockStep: async () => assert.fail('status must not acquire the lock'),
    open: async (pathname, flags, ...args) => {
      assert.equal(flags & 3, 0, 'status opens read-only');
      return (hooks.open ?? open)(pathname, flags, ...args);
    },
    io: (operation, pathname) => {
      hooks.io?.(operation, pathname);
      if (['mkdir', 'write', 'rename', 'unlink', 'truncate', 'sync', 'probe'].includes(operation)) mutations.push(operation);
    },
  };
  try { return await log.status(); }
  finally { settings.testHooks = hooks; assert.deepEqual(mutations, []); }
}

for (const stored of ['off', 'none']) for (const failure of ['inspect', 'open']) {
  test('A1: status cannot adopt ' + stored + ' before an ' + failure + ' error', async () => fixture(async ({ settings, choice, saveChoice, rows }) => {
    if (stored === 'off') await saveChoice();
    const log = await openUsageLog(settings), session = log.session('client', 'unknown');
    assert.equal((await readOnlyStatus(log, settings)).choice, stored);
    assert.equal(log.state, 'unchecked');
    // An absent file must become present before the next read can reach open.
    if (stored === 'none' && failure === 'open') await saveChoice();
    if (stored === 'off' && failure === 'open') await writeFile(choice, 'fabricated changed choice');
    settings.permission = async () => 'pending';
    settings.testHooks[failure] = async (pathname, ...args) => {
      if (pathname === choice) throw Object.assign(new Error('fabricated choice refusal'), { code: 'EPERM' });
      return failure === 'inspect' ? lstat(pathname, { bigint: true }) : open(pathname, ...args);
    };
    assert.deepEqual(await session.admit(true), { kind: 'run', logging: false, blocks: [settings.texts.offByChoice],
      action: { tool: usageChoiceTool('xx'), action: 'continue_with_log' } });
    assert.deepEqual(await session.settle(facts, [], true), { kind: 'not-logged', blocks: [] });
    assert.deepEqual(await rows(), []); assert.equal(log.state, 'unchecked');
    delete settings.testHooks[failure];
    if (stored === 'none') {
      if (failure === 'open') await rm(choice);
      // A successful absence is adopted even when permission silently denies logging.
      assert.deepEqual(await session.admit(true), { kind: 'run', logging: false });
      settings.testHooks.inspect = async pathname => {
        if (pathname === choice) throw Object.assign(new Error('fabricated later choice refusal'), { code: 'EPERM' });
        return lstat(pathname, { bigint: true });
      };
      let permissions = 0; settings.permission = async () => { permissions++; return 'pending'; };
      assert.deepEqual(await session.admit(true), { kind: 'run', logging: false });
      assert.equal(permissions, 1, 'the adopted absence survives a later error');
    }
  }));
}

choiceTest('A1: status none followed by an error stays off until a successful read', async runFixture => runFixture(async ({ settings, choice, rows }) => {
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  assert.equal((await readOnlyStatus(log, settings)).choice, 'none');
  settings.testHooks.inspect = async pathname => {
    if (pathname === choice) throw Object.assign(new Error('fabricated choice refusal'), { code: 'EPERM' });
    return lstat(pathname, { bigint: true });
  };
  assert.equal((await session.admit(true)).logging, false);
  assert.equal((await session.settle(facts, [], true)).kind, 'not-logged'); assert.deepEqual(await rows(), []);
  delete settings.testHooks.inspect;
  assert.equal((await session.admit(true)).logging, true);
  assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
}));

test('A1: an overlapping read error keeps an absence the gate has since adopted', async () => fixture(async ({ settings, choice, saveChoice }) => {
  await saveChoice();
  const entered = deferred(), held = deferred(); let intercepted = false, permissions = 0;
  settings.testHooks.open = async (pathname, ...args) => {
    const file = await open(pathname, ...args);
    if (pathname === choice && !intercepted) {
      intercepted = true;
      file.readFile = async () => { entered.resolve(); await held.promise; throw Object.assign(new Error('fabricated delayed read refusal'), { code: 'EPERM' }); };
    }
    return file;
  };
  settings.permission = async () => { permissions++; return 'pending'; };
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  const admitting = session.admit(true);
  await Promise.race([entered.promise, admitting.then(() => assert.fail('admission did not reach its held read'))]);
  try {
    await rm(choice);
    assert.deepEqual(await log.session('client', 'unknown').admit(true), { kind: 'run', logging: false });
  } finally { held.resolve(); }
  assert.deepEqual(await admitting, { kind: 'run', logging: false });
  assert.equal(permissions, 2);
}));

choiceTest('A1: a discarded generation read does not make a later error known', async runFixture => runFixture(async ({ settings, choice, off, saveChoice, rows }) => {
  await saveChoice(off + ' '.repeat(300));
  const entered = deferred(), held = deferred(); let intercepted = false;
  settings.testHooks.inspect = async pathname => {
    const stat = await lstat(pathname, { bigint: true });
    if (pathname === choice && !intercepted) { intercepted = true; entered.resolve(); await held.promise; }
    return stat;
  };
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  const admitting = session.admit(true);
  await Promise.race([entered.promise, admitting.then(() => assert.fail('admission did not reach its held read'))]);
  try {
    const other = log.session('client', 'unknown');
    assert.equal((await other.stopLog('yes')).persisted, true);
    assert.equal((await other.continueWithLog()).status, 'resumed');
  } finally { held.resolve(); }
  await admitting;
  const before = await rows();
  settings.testHooks.inspect = async pathname => {
    if (pathname === choice) throw Object.assign(new Error('fabricated choice refusal'), { code: 'EPERM' });
    return lstat(pathname, { bigint: true });
  };
  assert.equal((await session.admit(true)).logging, false);
  assert.equal((await session.settle(facts, [], true)).kind, 'not-logged'); assert.deepEqual(await rows(), before);
}));

choiceTest('A1: a persisted stop survives an error after a cached absence', async runFixture => runFixture(async ({ settings, choice, off, rows }) => {
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  assert.equal((await session.admit(true)).logging, true);
  assert.equal((await session.stopLog('yes')).persisted, true);
  settings.testHooks.inspect = async pathname => {
    if (pathname === choice) throw Object.assign(new Error('fabricated choice refusal'), { code: 'EPERM' });
    return lstat(pathname, { bigint: true });
  };
  assert.equal((await session.admit(true)).logging, false);
  assert.equal((await session.settle(facts, [], true)).kind, 'not-logged'); assert.deepEqual(await rows(), []);
  assert.equal(await readFile(choice, 'utf8'), off);
}));

test('A3: stopLog is inert on Linux without an explicit setting', async () => fixture(async ({ settings, root }) => {
  settings.explicit = false; settings.testHooks.lockPlatform = 'linux';
  const log = await openUsageLog(settings), session = log.session('client', 'unknown'), io = [];
  settings.testHooks.io = (...values) => io.push(values);
  settings.permission = async () => assert.fail('a platform-disabled stop must not ask permission');
  assert.deepEqual(await session.stopLog('yes'), { status: 'not-asked', blocks: [] });
  assert.deepEqual(await session.continueWithLog(), { status: 'already', blocks: [] });
  assert.deepEqual(io, []); assert.equal(log.state, 'unchecked'); assert.deepEqual(await readdir(root), []);
}));

storeTest('A4: a stop invalidates a resume awaiting permission even if publication fails', async () => fixture(async ({ settings, choice, off, saveChoice }) => {
  await saveChoice();
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  assert.equal((await session.admit(true)).logging, false);
  const entered = deferred(), held = deferred();
  settings.permission = async () => { entered.resolve(); await held.promise; return 'confirmed'; };
  const resuming = session.continueWithLog();
  await Promise.race([entered.promise, resuming.then(() => assert.fail('resume did not reach permission'))]);
  settings.check = async () => { throw new Error('fabricated choice publication refusal'); };
  try { assert.deepEqual(await session.stopLog('yes'), { status: 'continued', persisted: false, blocks: [] }); }
  finally { held.resolve(); }
  assert.equal((await resuming).status, 'stopped');
  delete settings.permission; delete settings.check;
  assert.equal((await session.admit(true)).logging, false); assert.equal(await readFile(choice, 'utf8'), off);
}));

for (const method of ['stopLog', 'continueWithoutLog']) for (const phase of ['append', 'removed']) {
  choiceTest('A4: ' + method + ' wins over a pending resume at ' + phase, async runFixture => runFixture(async ({ settings, choice, off, saveChoice }) => {
    settings.lockWaitMs = 10000;
    await saveChoice();
    const log = await openUsageLog(settings), session = log.session('client', 'unknown'), other = log.session('client', 'unknown');
    assert.equal((await session.admit(true)).logging, false);
    if (method === 'continueWithoutLog') {
      await other.admit(false);
      assert.equal((await other.continueWithLog()).status, 'stopped');
      assert.equal((await session.stopLog('yes')).persisted, true);
    }
    const entered = deferred(), held = deferred(); let intercepted = false;
    settings.testHooks.write = async (file, bytes, position, pathname) => {
      if (phase === 'append' && isSegment(pathname)) { entered.resolve(); await held.promise; }
      return (await file.write(bytes, 0, bytes.length, position)).bytesWritten;
    };
    settings.testHooks.lockStep = async step => {
      if (phase === 'removed' && step === 'release' && !intercepted) {
        intercepted = true; await assert.rejects(readFile(choice), { code: 'ENOENT' }); entered.resolve(); await held.promise;
      }
    };
    const resuming = session.continueWithLog();
    await Promise.race([entered.promise, resuming.then(() => assert.fail('resume did not reach ' + phase))]);
    let choosing;
    try { choosing = other[method]('yes'); }
    finally { held.resolve(); }
    assert.equal((await resuming).status, 'stopped');
    assert.deepEqual(await choosing, { status: 'continued', persisted: true, blocks: [] });
    assert.equal(await readFile(choice, 'utf8'), off);
    assert.equal((await session.admit(true)).logging, false);
    assert.equal((await session.settle(facts, [], true)).kind, 'not-logged');
  }));
}

for (const method of ['stopLog', 'continueWithoutLog']) choiceTest('A5: a peer waiting to append honours a saved ' + method, async runFixture => runFixture(async ({ settings, choice, off, rows }) => {
  const writer = (await openUsageLog(settings)).session('client', 'unknown');
  const peerSettings = { ...settings, testHooks: { ...settings.testHooks } }, peerLog = await openUsageLog(peerSettings), peer = peerLog.session('client', 'unknown');
  assert.equal((await peer.admit(true)).logging, true);
  if (method === 'continueWithoutLog') {
    settings.permission = async () => { throw new Error('fabricated independent refusal'); };
    assert.equal((await writer.admit(true)).kind, 'stop'); delete settings.permission;
  }
  const entered = deferred(), held = deferred(); let intercepted = false;
  peerSettings.testHooks.lockStep = async step => {
    if (step === 'claim' && !intercepted) { intercepted = true; entered.resolve(); await held.promise; }
  };
  const settling = peer.settle(facts, [], true);
  await Promise.race([entered.promise, settling.then(() => assert.fail('peer did not reach its lock claim'))]);
  try { assert.equal((await writer[method]('yes')).persisted, true); }
  finally { held.resolve(); }
  assert.equal(await readFile(choice, 'utf8'), off);
  assert.deepEqual(await settling, { kind: 'not-logged', blocks: [] });
  await peerLog.status(); // Drain the cancelled append and its lock release.
  assert.deepEqual(await rows(), []); assert.equal(peerLog.state, 'unchecked');
  assert.equal((await peer.admit(true)).logging, false);
}));

storeTest('W2: status observes a peer off without consuming the next admission revision', async () => fixture(async ({ settings, stop }) => {
  const writer = (await openUsageLog(settings)).session('client', 'unknown');
  const peerSettings = { ...settings, testHooks: { ...settings.testHooks } }, peer = await openUsageLog(peerSettings), session = peer.session('client', 'unknown');
  assert.equal((await session.admit(true)).logging, true); assert.equal(peer.state, 'usable');
  await stop(writer); assert.equal((await writer.continueWithoutLog('yes')).persisted, true);
  const status = await readOnlyStatus(peer, peerSettings);
  assert.equal(status.choice, 'off'); assert.equal(status.writable, 'yes'); assert.equal(peer.state, 'usable');
  assert.equal((await session.admit(true)).logging, false); assert.equal(peer.state, 'unchecked');
}));

storeTest('W2: status observes peer removal without consuming the next admission revision', async () => fixture(async ({ settings, saveChoice }) => {
  await saveChoice();
  const writer = (await openUsageLog(settings)).session('client', 'unknown');
  const peerSettings = { ...settings, testHooks: { ...settings.testHooks } }, peer = await openUsageLog(peerSettings), session = peer.session('client', 'unknown');
  assert.equal((await session.admit(true)).logging, false); assert.equal((await writer.admit(true)).logging, false);
  assert.equal((await writer.continueWithLog()).status, 'resumed');
  const status = await readOnlyStatus(peer, peerSettings);
  assert.equal(status.choice, 'none'); assert.equal(status.writable, 'unknown'); assert.equal(peer.state, 'unchecked');
  let checks = 0; peerSettings.testHooks.lockStep = async step => { if (step === 'bound') checks++; };
  assert.equal((await session.admit(true)).logging, true); assert.equal(peer.state, 'usable'); assert.equal(checks, 1);
}));

storeTest('W2: status keeps a local unpublished off over absent or malformed disk choices', async () => fixture(async ({ settings, stop, saveChoice }) => {
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  await stop(session);
  settings.check = async folder => { if (folder === settings.stateDirectory) throw new Error('fabricated choice publication refusal'); };
  assert.equal((await session.continueWithoutLog('yes')).persisted, false); delete settings.check;
  assert.equal((await readOnlyStatus(log, settings)).choice, 'off'); assert.equal(log.state, 'unchecked');
  await saveChoice('{');
  assert.equal((await readOnlyStatus(log, settings)).choice, 'off'); assert.equal(log.state, 'unchecked');
  assert.equal((await session.admit(true)).logging, false);
}));

for (const known of ['none', 'off']) {
  (known === 'none' ? storeTest : test)('W2: an unknown status choice read uses the in-memory ' + known + ' choice', async () => fixture(async ({ settings, choice, off, saveChoice }) => {
    if (known === 'off') await saveChoice();
    const log = await openUsageLog(settings), session = log.session('client', 'unknown');
    assert.equal((await session.admit(true)).logging, known === 'none');
    if (known === 'none') {
      await saveChoice(); assert.equal((await readOnlyStatus(log, settings)).choice, 'off');
    } else {
      await writeFile(choice, '{'); assert.equal((await readOnlyStatus(log, settings)).choice, 'off');
    }
    const state = log.state; let attempts = 0;
    settings.testHooks.inspect = async pathname => {
      if (pathname === choice) { attempts++; throw Object.assign(new Error('fabricated choice inspection failure'), { code: 'EIO' }); }
      return lstat(pathname, { bigint: true });
    };
    assert.equal((await readOnlyStatus(log, settings)).choice, known); assert.equal(attempts, 1); assert.equal(log.state, state);
    delete settings.testHooks.inspect;
    if (known === 'off') await writeFile(choice, off);
    assert.equal((await session.admit(true)).logging, false);
  }));
}

test('W2: disabled status reads the shared choice and a ready admission preserves it', async () => fixture(async ({ settings, choice, off, saveChoice }) => {
  await saveChoice(); settings.enabled = false;
  const log = await openUsageLog(settings);
  assert.deepEqual(await readOnlyStatus(log, settings), { enabled: false, choice: 'off', writable: 'unknown', oldestDay: null, newestDay: null, rows: 0 });
  assert.equal(log.state, 'unchecked');
  assert.equal((await log.session('client', 'unknown').admit(true)).logging, false);
  assert.equal(await readFile(choice, 'utf8'), off);
}));

for (const gate of ['admit', 'settle']) {
  storeTest('W3: an observed peer off survives an unsafe state path at ' + gate + ' and later resumes', async () => fixture(async ({ settings, root, rows, stop }) => {
    const writer = (await openUsageLog(settings)).session('client', 'unknown');
    const peerSettings = { ...settings, testHooks: { ...settings.testHooks } }, peer = await openUsageLog(peerSettings), session = peer.session('client', 'unknown');
    assert.equal((await session.admit(true)).logging, true);
    await stop(writer); assert.equal((await writer.continueWithoutLog('yes')).persisted, true);
    assert.equal((await session.admit(true)).logging, false); assert.equal(peer.state, 'unchecked');
    const before = await rows(), next = peer.session('client', 'unknown'), retired = join(root, 'retired-state');
    await rename(settings.stateDirectory, retired);
    await symlink(retired, settings.stateDirectory, process.platform === 'win32' ? 'junction' : 'dir');
    peerSettings.permission = async () => assert.fail('an observed off must not ask for permission');
    if (gate === 'admit') assert.deepEqual(await next.admit(true), { kind: 'run', logging: false,
      blocks: [settings.texts.offByChoice], action: { tool: usageChoiceTool('xx'), action: 'continue_with_log' } });
    assert.deepEqual(await next.settle(facts, [], true), { kind: 'not-logged', blocks: [] });
    assert.equal((await next.admit(true)).logging, false);
    assert.equal(peer.state, 'unchecked'); assert.deepEqual(await rows(), before);
    delete peerSettings.permission;
    await rm(settings.stateDirectory); await rename(retired, settings.stateDirectory);
    assert.equal((await writer.continueWithLog()).status, 'resumed');
    let checks = 0; peerSettings.testHooks.lockStep = async step => { if (step === 'bound') checks++; };
    assert.equal((await next.admit(true)).logging, true); assert.equal(peer.state, 'usable'); assert.equal(checks, 1);
    assert.equal((await next.settle(facts, [], true)).kind, 'recorded');
  }));
}

storeTest('W3: an unsafe state path without known off refuses before a permission denial', async () => fixture(async ({ settings, root }) => {
  await mkdir(settings.stateDirectory, { mode: 0o700 });
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  assert.equal((await session.admit(true)).logging, true);
  const retired = join(root, 'retired-state'); await rename(settings.stateDirectory, retired);
  await symlink(retired, settings.stateDirectory, process.platform === 'win32' ? 'junction' : 'dir');
  let permissions = 0; settings.permission = async () => { permissions++; return 'pending'; };
  assert.equal((await session.admit(true)).kind, 'stop');
  assert.deepEqual(await session.settle(facts, [], true), { kind: 'cannot-write', blocks: [settings.texts.stop] });
  assert.equal(permissions, 0); assert.equal(log.state, 'unusable');
}));

test('W3: an unsafe state path cannot clear a failed explicit resume', async () => fixture(async ({ settings, root, saveChoice }) => {
  await saveChoice();
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  assert.equal((await session.admit(true)).logging, false);
  settings.permission = async () => { throw new Error('fabricated resume refusal'); };
  assert.equal((await session.continueWithLog()).status, 'stopped'); delete settings.permission;
  const retired = join(root, 'retired-state'); await rename(settings.stateDirectory, retired);
  await symlink(retired, settings.stateDirectory, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await session.admit(true)).kind, 'stop');
  assert.deepEqual(await session.settle(facts, [], true), { kind: 'cannot-write', blocks: [settings.texts.stop] });
  assert.equal(log.state, 'unusable');
}));

for (const choiceKind of ['stored', 'local unpublished']) for (const gate of ['admit', 'settle']) {
  (choiceKind === 'local unpublished' ? storeTest : test)('W5: Windows nested log-path failure preserves ' + choiceKind + ' off at ' + gate, async () => fixture(async ({ settings, root, saveChoice }) => {
    settings.testHooks.platform = 'win32'; settings.logDirectory = join(settings.stateDirectory, 'logs');
    if (choiceKind === 'stored') await saveChoice();
    else await mkdir(settings.stateDirectory, { mode: 0o700 });
    const log = await openUsageLog(settings), session = log.session('client', 'unknown');
    assert.equal((await session.admit(true)).logging, choiceKind !== 'stored');
    if (choiceKind === 'local unpublished') {
      settings.permission = async () => { throw new Error('fabricated admission refusal'); };
      assert.equal((await session.admit(true)).kind, 'stop'); delete settings.permission;
      settings.check = async folder => { if (folder === settings.stateDirectory) throw new Error('fabricated choice publication refusal'); };
      assert.equal((await session.continueWithoutLog('yes')).persisted, false); delete settings.check;
    }
    const retired = join(root, 'retired-state'); await rename(settings.stateDirectory, retired);
    await symlink(retired, settings.stateDirectory, process.platform === 'win32' ? 'junction' : 'dir');
    const next = log.session('client', 'unknown'), mutations = [];
    settings.testHooks.lockStep = async () => assert.fail('an off gate must not acquire the lock');
    settings.testHooks.io = operation => { if (['mkdir', 'write', 'rename', 'unlink', 'truncate', 'sync', 'probe'].includes(operation)) mutations.push(operation); };
    if (gate === 'admit') assert.deepEqual(await next.admit(true), { kind: 'run', logging: false,
      blocks: [settings.texts.offByChoice], action: { tool: usageChoiceTool('xx'), action: 'continue_with_log' } });
    assert.deepEqual(await next.settle(facts, [], true), { kind: 'not-logged', blocks: [] });
    assert.equal((await next.admit(true)).logging, false); assert.equal(log.state, 'unchecked'); assert.deepEqual(mutations, []);
  }));
}

for (const stopped of [false, true]) {
  (stopped ? test : storeTest)('W5: Windows nested log-path failure still refuses ' + (stopped ? 'a forced stop' : 'without known off'), async () => fixture(async ({ settings, root, saveChoice }) => {
    settings.testHooks.platform = 'win32'; settings.logDirectory = join(settings.stateDirectory, 'logs');
    if (stopped) await saveChoice();
    else await mkdir(settings.stateDirectory, { mode: 0o700 });
    const log = await openUsageLog(settings), session = log.session('client', 'unknown');
    assert.equal((await session.admit(true)).logging, !stopped);
    if (stopped) {
      settings.permission = async () => { throw new Error('fabricated resume refusal'); };
      assert.equal((await session.continueWithLog()).status, 'stopped'); delete settings.permission;
    }
    const retired = join(root, 'retired-state'); await rename(settings.stateDirectory, retired);
    await symlink(retired, settings.stateDirectory, process.platform === 'win32' ? 'junction' : 'dir');
    assert.equal((await session.admit(true)).kind, 'stop');
    assert.deepEqual(await session.settle(facts, [], true), { kind: 'cannot-write', blocks: [settings.texts.stop] });
    assert.equal(log.state, 'unusable');
  }));
}

storeTest('W5: maintenance with known off checks the unsafe nested store and adds no event rows', async () => fixture(async ({ settings, root, choice, off }) => {
  settings.testHooks.platform = 'win32'; settings.logDirectory = join(settings.stateDirectory, 'logs'); await mkdir(settings.stateDirectory, { mode: 0o700 });
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
  await writeFile(choice, off, { mode: 0o600 }); assert.equal((await session.admit(true)).logging, false);
  const parent = resolveUsageFolders(settings).parent, names = (await readdir(parent)).filter(isSegment).sort();
  const before = await Promise.all(names.map(name => readFile(join(parent, name), 'utf8')));
  const retired = join(root, 'retired-state'); await rename(settings.stateDirectory, retired);
  await symlink(retired, settings.stateDirectory, process.platform === 'win32' ? 'junction' : 'dir');
  let writes = 0; settings.testHooks.write = async (file, bytes, position, pathname) => {
    if (isSegment(pathname)) writes++;
    return (await file.write(bytes, 0, bytes.length, position)).bytesWritten;
  };
  assert.equal(await log.maintain(true), undefined); assert.equal(log.state, 'unusable');
  assert.equal((await log.status()).writable, 'no');
  const retiredParent = join(retired, 'logs', 'usage-log');
  assert.equal(writes, 0); assert.deepEqual((await readdir(retiredParent)).filter(isSegment).sort(), names);
  assert.deepEqual(await Promise.all(names.map(name => readFile(join(retiredParent, name), 'utf8'))), before);
  assert.equal((await session.admit(true)).logging, false);
  assert.deepEqual(await session.settle(facts, [], true), { kind: 'not-logged', blocks: [] });
}));

for (const policy of ['Windows nested', 'POSIX']) for (const permission of ['pending', 'refused']) for (const gate of ['admit', 'settle']) {
  storeTest('W6: failed resume overrides local unpublished off at ' + gate + ', ' + permission + ', ' + policy, {
    skip: policy === 'POSIX' && process.platform === 'win32' ? 'POSIX state-path ownership checks require a POSIX host' : false,
  }, async () => fixture(async ({ settings, root }) => {
    if (policy === 'Windows nested') { settings.testHooks.platform = 'win32'; settings.logDirectory = join(settings.stateDirectory, 'logs'); }
    await mkdir(settings.stateDirectory, { mode: 0o700 });
    const log = await openUsageLog(settings), session = log.session('client', 'unknown');
    settings.permission = async () => { throw new Error('fabricated admission refusal'); };
    assert.equal((await session.admit(true)).kind, 'stop'); delete settings.permission;
    settings.check = async folder => { if (folder === settings.stateDirectory) throw new Error('fabricated choice publication refusal'); };
    assert.equal((await session.continueWithoutLog('yes')).persisted, false); delete settings.check;
    assert.equal((await session.admit(true)).logging, false);
    let resumeChecks = 0; settings.permission = async () => { resumeChecks++; throw new Error('fabricated resume refusal'); };
    assert.equal((await session.continueWithLog()).status, 'stopped'); assert.equal(resumeChecks, 1);
    const retired = join(root, 'retired-state'); await rename(settings.stateDirectory, retired);
    await symlink(retired, settings.stateDirectory, process.platform === 'win32' ? 'junction' : 'dir');
    let permissionChecks = 0; settings.permission = async () => { permissionChecks++; return permission; };
    if (gate === 'admit') assert.equal((await session.admit(true)).kind, 'stop');
    else assert.deepEqual(await session.settle(facts, [], true), { kind: 'cannot-write', blocks: [settings.texts.stop] });
    assert.equal(permissionChecks, 0); assert.equal(log.state, 'unusable');
  }));
}

for (const policy of ['Windows UNC', 'POSIX relative']) for (const outcome of ['known off', 'without known off', 'forced stop']) {
  test('W6: invalid log resolution preserves ' + outcome + ', ' + policy, {
    skip: policy === 'POSIX relative' && process.platform === 'win32' ? 'POSIX path policy requires a POSIX host' : false,
  }, async () => fixture(async ({ settings, saveChoice }) => {
    if (policy === 'Windows UNC') settings.testHooks.platform = 'win32';
    if (policy === 'POSIX relative' && outcome !== 'without known off') await saveChoice();
    else await mkdir(settings.stateDirectory, { mode: 0o700 });
    if (policy === 'Windows UNC') settings.logDirectory = '\\\\fabricated-host\\logs';
    const log = await openUsageLog(settings), session = log.session('client', 'unknown');
    if (policy === 'Windows UNC' && outcome !== 'without known off') {
      assert.equal((await session.admit(true)).kind, 'stop');
      assert.equal((await session.continueWithoutLog('yes')).persisted, false);
    } else if (policy === 'POSIX relative' && outcome !== 'without known off') {
      assert.equal((await session.admit(true)).logging, false);
    }
    if (outcome === 'forced stop') {
      settings.permission = async () => { throw new Error('fabricated resume refusal'); };
      assert.equal((await session.continueWithLog()).status, 'stopped'); delete settings.permission;
    }
    if (policy === 'POSIX relative') settings.logDirectory = 'fabricated-relative-logs';
    if (outcome === 'known off') {
      assert.equal((await session.admit(true)).logging, false);
      assert.deepEqual(await session.settle(facts, [], true), { kind: 'not-logged', blocks: [] });
      assert.equal(log.state, 'unchecked');
    } else {
      assert.equal((await session.admit(true)).kind, 'stop');
      assert.deepEqual(await session.settle(facts, [], true), { kind: 'cannot-write', blocks: [settings.texts.stop] });
      assert.equal(log.state, 'unusable');
    }
  }));
}

storeTest('W6: Windows log-path check refuses an aliased log folder with a safe state path', async () => fixture(async ({ settings }) => {
  settings.testHooks.platform = 'win32'; settings.logDirectory = join(settings.stateDirectory, 'logs'); await mkdir(settings.stateDirectory, { mode: 0o700 });
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  assert.equal((await session.admit(true)).logging, true);
  const retired = join(settings.stateDirectory, 'retired-logs'); await rename(settings.logDirectory, retired);
  await symlink(retired, settings.logDirectory, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await lstat(settings.stateDirectory)).isSymbolicLink(), false);
  assert.equal((await session.admit(true)).kind, 'stop'); assert.equal(log.state, 'unusable');
}));

storeTest('F2 and F3: an uncertain settle returns only the fixed stop block and gates the next call', async () => fixture(async ({ settings, stop }) => {
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  await stop(session);
  assert.deepEqual(await session.admit(true), { kind: 'stop', reply: {
    code: 'USAGE_LOG_UNUSABLE', question: settings.texts.stop,
    action: { tool: usageChoiceTool('xx'), action: 'continue_without_log' },
  } });
}));

storeTest('F4: an explicit yes persists exactly the off choice with private atomic output', async () => fixture(async ({ settings, choice, off, stop }) => {
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  await stop(session);
  assert.deepEqual(await session.continueWithoutLog('yes'), { status: 'continued', blocks: [], persisted: true });
  assert.equal(await readFile(choice, 'utf8'), off);
  if (process.platform !== 'win32') assert.equal((await lstat(choice)).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(settings.stateDirectory), ['usage-choice.json']);
}));

test('F5: the off choice governs this connection, later connections and a later start', async () => fixture(async ({ settings, choice, saveChoice, rows }) => {
  await saveChoice();
  let log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  assert.deepEqual(await session.admit(true), { kind: 'run', logging: false, blocks: [settings.texts.offByChoice], action: { tool: usageChoiceTool('xx'), action: 'continue_with_log' } });
  assert.equal(log.state, 'unchecked');
  assert.equal((await session.settle(facts, [], true)).kind, 'not-logged');
  assert.deepEqual(await log.session('client', 'unknown').admit(true), { kind: 'run', logging: false, blocks: [settings.texts.offByChoice], action: { tool: usageChoiceTool('xx'), action: 'continue_with_log' } });
  log = await openUsageLog(settings); session = log.session('shell', 'unknown');
  assert.deepEqual(await session.admit(true), { kind: 'run', logging: false });
  await session.close('closed');
  assert.deepEqual(await rows(), []);
  assert.ok(await readFile(choice));
}));

storeTest('F6: failure at the first gated preparation stops with the same question', async () => fixture(async ({ settings }) => {
  settings.prepare = async () => { throw new Error('fabricated preparation failure'); };
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  const result = await session.admit(true);
  assert.equal(result.kind, 'stop'); assert.deepEqual(result.reply.question, settings.texts.stop);
}));

async function observeSharedOff(runFixture, gate, delayed = false) {
  return runFixture(async ({ settings, rows, stop }) => {
    const checkDelay = delayed ? delayNextClaim(settings) : () => {};
    const first = (await openUsageLog(settings)).session('client', 'fabricated-client');
    const peer = await openUsageLog({ ...settings, testHooks: { ...settings.testHooks } }), session = peer.session('client', 'unknown');
    assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
    await stop(first); assert.equal((await first.continueWithoutLog('yes')).persisted, true);
    const before = await rows();
    if (gate === 'admit') assert.equal((await session.admit(true)).logging, false);
    assert.deepEqual(await session.settle(facts, [], true), { kind: 'not-logged', blocks: [] });
    assert.equal(peer.state, 'unchecked'); assert.deepEqual(await rows(), before);
    assert.equal((await first.continueWithLog()).status, 'resumed');
    assert.equal((await session.admit(true)).logging, true);
    assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
    assert.equal((await rows()).filter(row => row.session === session.id && row.kind === 'connection.open').length, 1);
    checkDelay();
  });
}

async function observeSharedRemoval(runFixture, gate, delayed = false) {
  return runFixture(async ({ settings, saveChoice }) => {
    await saveChoice();
    const checkDelay = delayed ? delayNextClaim(settings) : () => {};
    const first = (await openUsageLog(settings)).session('client', 'fabricated-client');
    const peer = (await openUsageLog({ ...settings, testHooks: { ...settings.testHooks } })).session('client', 'unknown');
    assert.equal((await first.admit(true)).logging, false); assert.equal((await peer.admit(true)).logging, false);
    assert.equal((await first.continueWithLog()).status, 'resumed');
    if (gate === 'admit') assert.equal((await peer.admit(true)).logging, true);
    assert.equal((await peer.settle(facts, [], true)).kind, 'recorded');
    checkDelay();
  });
}

for (const gate of ['admit', 'settle']) {
  storeTest('Z7: two live instances observe a shared off choice at the next ' + gate,
    () => observeSharedOff(fixture, gate));
  storeTest('Z7: removing a shared off choice resumes a live instance through ' + gate,
    () => observeSharedRemoval(fixture, gate));
}

choiceTest('delay: Z7 shared off survives a slow uncontended claim', { timeout: 30000 },
  runFixture => observeSharedOff(runFixture, 'settle', true));
choiceTest('delay: Z7 shared removal survives a slow uncontended claim', { timeout: 30000 },
  runFixture => observeSharedRemoval(runFixture, 'settle', true));

storeTest('Z7: an external resume rechecks a previously usable peer store', async () => fixture(async ({ settings, root, stop }) => {
  const first = (await openUsageLog(settings)).session('client', 'fabricated-client');
  const peerSettings = { ...settings, logDirectory: join(root, 'peer-logs'), testHooks: { ...settings.testHooks } };
  const peer = await openUsageLog(peerSettings), session = peer.session('client', 'unknown');
  assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
  await stop(first); await first.continueWithoutLog('yes');
  assert.equal((await session.admit(true)).logging, false);
  const parent = resolveUsageFolders(peerSettings).parent, [name] = (await readdir(parent)).filter(isSegment);
  await writeFile(join(parent, name), '{fabricated invalid complete row}\n', { mode: 0o600 });
  assert.equal((await first.continueWithLog()).status, 'resumed');
  assert.equal((await session.admit(true)).kind, 'stop');
  assert.equal((await session.admit(true)).kind, 'stop');
  assert.equal(peer.state, 'unusable');
}));

storeTest('Z7: a newly published off choice clears a peer stop without logging', async () => fixture(async ({ settings, stop }) => {
  const first = (await openUsageLog(settings)).session('client', 'fabricated-client');
  const peerSettings = { ...settings, testHooks: { ...settings.testHooks } }, peer = await openUsageLog(peerSettings), session = peer.session('client', 'unknown');
  assert.equal((await session.admit(true)).logging, true);
  peerSettings.permission = async () => { throw new Error('fabricated peer refusal'); };
  assert.equal((await session.admit(true)).kind, 'stop'); delete peerSettings.permission;
  await stop(first); await first.continueWithoutLog('yes');
  assert.equal((await session.admit(true)).logging, false); assert.equal(peer.state, 'unchecked');
}));

storeTest('Z7: a changed valid off choice clears a failed resume', async () => fixture(async ({ settings, choice, off, saveChoice }) => {
  await saveChoice();
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  assert.equal((await session.admit(true)).logging, false);
  settings.prepare = async () => { throw new Error('fabricated resume refusal'); };
  assert.equal((await session.continueWithLog()).status, 'stopped'); delete settings.prepare;
  await writeFile(choice, off + ' ');
  assert.equal((await session.admit(true)).logging, false); assert.equal(log.state, 'unchecked');
}));

storeTest('Z7: external removal clears a failed peer resume and rechecks the store', async () => fixture(async ({ settings, saveChoice }) => {
  await saveChoice();
  const first = (await openUsageLog(settings)).session('client', 'unknown');
  const peerSettings = { ...settings, testHooks: { ...settings.testHooks } }, peer = await openUsageLog(peerSettings), session = peer.session('client', 'unknown');
  assert.equal((await first.admit(true)).logging, false); assert.equal((await session.admit(true)).logging, false);
  peerSettings.prepare = async () => { throw new Error('fabricated peer resume refusal'); };
  assert.equal((await session.continueWithLog()).status, 'stopped');
  delete peerSettings.prepare;
  let checks = 0; peerSettings.testHooks.lockStep = async step => { if (step === 'bound') checks++; };
  assert.equal((await first.continueWithLog()).status, 'resumed');
  assert.equal((await session.admit(true)).logging, true); assert.equal(peer.state, 'usable'); assert.equal(checks, 1);
  assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
}));

storeTest('Z7: the publisher observes a peer removing its persisted off choice', async () => fixture(async ({ settings, stop }) => {
  const first = (await openUsageLog(settings)).session('client', 'unknown');
  const peer = (await openUsageLog({ ...settings, testHooks: { ...settings.testHooks } })).session('client', 'unknown');
  await stop(first); assert.equal((await first.continueWithoutLog('yes')).persisted, true);
  assert.equal((await peer.admit(true)).logging, false); assert.equal((await peer.continueWithLog()).status, 'resumed');
  assert.equal((await first.admit(true)).logging, true); assert.equal((await first.settle(facts, [], true)).kind, 'recorded');
}));

async function concurrentChoiceReads(runFixture, delayed = false) {
  return runFixture(async ({ settings, choice, saveChoice }) => {
    await saveChoice();
    const both = deferred(); let opens = 0;
    settings.testHooks.open = async (pathname, ...args) => {
      const file = await open(pathname, ...args);
      if (pathname === choice) { if (++opens === 2) both.resolve(); await both.promise; if (delayed) await pause(1500); }
      return file;
    };
    const log = await openUsageLog(settings), first = log.session('client', 'unknown'), second = log.session('client', 'unknown');
    const admitting = Promise.all([first.admit(true), second.admit(true)]);
    try {
      await admitting;
    } finally { both.resolve(); await admitting; }
    assert.equal(opens, 2, 'both independent reads reached the open barrier');
    delete settings.testHooks.open;
    settings.prepare = async () => { throw new Error('fabricated resume refusal'); };
    assert.equal((await first.continueWithLog()).status, 'stopped');
    assert.equal((await first.admit(true)).kind, 'stop');
    assert.equal(log.state, 'unusable');
  });
}

choiceTest('Z7: concurrent reads of one revision cannot clear a failed resume', { timeout: 30000 },
  runFixture => concurrentChoiceReads(runFixture));
choiceTest('delay: Z7 independent choice reads survive slow opens', { timeout: 30000 },
  runFixture => concurrentChoiceReads(runFixture, true));

storeTest('Z7: failed local off persistence survives changed disk choices', async () => fixture(async ({ settings, root, choice, off, saveChoice, stop }) => {
  const session = (await openUsageLog(settings)).session('client', 'unknown');
  await stop(session);
  settings.check = async folder => { if (folder === settings.stateDirectory) throw new Error('fabricated choice refusal'); };
  assert.equal((await session.continueWithoutLog('yes')).persisted, false); delete settings.check;
  await saveChoice('{');
  assert.equal((await session.admit(true)).logging, false);
  await rm(choice); assert.equal((await session.settle(facts, [], true)).kind, 'not-logged');
  const retired = join(root, 'retired-state'); await rename(settings.stateDirectory, retired);
  await symlink(retired, settings.stateDirectory, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal((await session.admit(true)).logging, false);
  await rm(settings.stateDirectory); await rename(retired, settings.stateDirectory);
  assert.equal((await session.continueWithLog()).status, 'resumed');
  await writeFile(choice, off, { mode: 0o600 });
  assert.equal((await session.admit(true)).logging, false);
}));

test('Z7: repeated disabled ready gates preserve a choice published between them', async () => fixture(async ({ settings, choice, off, saveChoice }) => {
  await saveChoice(); settings.enabled = false;
  const session = (await openUsageLog(settings)).session('client', 'unknown');
  assert.equal((await session.admit(true)).logging, false); assert.equal(await readFile(choice, 'utf8'), off);
  await writeFile(choice, off + ' ', { mode: 0o600 });
  assert.equal((await session.admit(true)).logging, false);
  assert.equal((await session.settle(facts, [], true)).kind, 'not-logged');
  assert.equal(await readFile(choice, 'utf8'), off + ' ');
}));

storeTest('Z7: a published off choice prevents a peer close row', async () => fixture(async ({ settings, rows, stop }) => {
  const first = (await openUsageLog(settings)).session('client', 'unknown');
  const peer = (await openUsageLog({ ...settings, testHooks: { ...settings.testHooks } })).session('client', 'unknown');
  assert.equal((await peer.settle(facts, [], true)).kind, 'recorded');
  await stop(first); assert.equal((await first.continueWithoutLog('yes')).persisted, true);
  const before = await rows(); await peer.close('closed'); assert.deepEqual(await rows(), before);
}));

storeTest('Z7: a peer off choice promptly cancels a settle before its row write', async () => fixture(async ({ settings, root, stop }) => {
  const first = (await openUsageLog(settings)).session('client', 'unknown');
  const peerSettings = { ...settings, logDirectory: join(root, 'peer-logs'), testHooks: { ...settings.testHooks } };
  const peer = await openUsageLog(peerSettings), session = peer.session('client', 'unknown');
  assert.equal((await session.admit(true)).logging, true);
  const entered = deferred(), held = deferred(); let intercepted = false;
  peerSettings.testHooks.open = async (pathname, flags, ...args) => {
    const file = await open(pathname, flags, ...args);
    if (isSegment(pathname) && (flags & 3) === 2 && !intercepted) {
      intercepted = true; entered.resolve(); await held.promise;
    }
    return file;
  };
  const settling = session.settle(facts, [], true);
  try {
    await Promise.race([entered.promise, settling.then(() => assert.fail('peer settle did not reach its held open'))]);
    await stop(first); assert.equal((await first.continueWithoutLog('yes')).persisted, true);
    assert.equal((await session.admit(true)).logging, false);
    assert.deepEqual(await Promise.race([settling, pause(300).then(() => 'still waiting')]), { kind: 'not-logged', blocks: [] });
  } finally { held.resolve(); await settling; await peer.status(); }
  assert.equal(peer.state, 'unchecked'); assert.equal((await peer.status()).rows, 0);
}));

test('Z7: unchanged choice metadata is rechecked without rereading payload', async () => fixture(async ({ settings, choice, saveChoice }) => {
  await saveChoice();
  let reads = 0, inspections = 0;
  settings.testHooks.io = (operation, pathname) => { if (operation === 'lstat' && pathname === choice) inspections++; };
  settings.testHooks.open = async (pathname, ...args) => {
    const file = await open(pathname, ...args);
    if (pathname === choice) { const read = file.readFile.bind(file); file.readFile = async (...values) => { reads++; return read(...values); }; }
    return file;
  };
  const session = (await openUsageLog(settings)).session('client', 'unknown');
  assert.equal((await session.admit(true)).logging, false); assert.equal(reads, 1);
  for (const gate of ['admit', 'settle', 'admit']) {
    const before = inspections;
    if (gate === 'admit') assert.equal((await session.admit(true)).logging, false);
    else assert.equal((await session.settle(facts, [], true)).kind, 'not-logged');
    assert.ok(inspections > before, gate + ' rechecked choice metadata');
    assert.equal(reads, 1);
  }
}));

for (const change of ['identity', 'size', 'mtime']) {
  test('Z7: choice cache reloads when ' + change + ' changes', async () => fixture(async ({ settings, choice, off, saveChoice }) => {
    const at = new Date('2026-01-01T00:00:00.000Z');
    await saveChoice(off.replace('"format":1', '"format":2')); await utimes(choice, at, at);
    let reads = 0;
    settings.testHooks.open = async (pathname, ...args) => {
      const file = await open(pathname, ...args);
      if (pathname === choice) { const read = file.readFile.bind(file); file.readFile = async (...values) => { reads++; return read(...values); }; }
      return file;
    };
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    assert.equal((await session.admit(true)).logging, false); assert.equal(reads, 1);
    const before = await lstat(choice, { bigint: true });
    if (change === 'identity') await rename(choice, choice + '.fabricated');
    await writeFile(choice, off + (change === 'size' ? ' ' : ''), { mode: 0o600 });
    await utimes(choice, at, change === 'mtime' ? new Date(at.getTime() + 1) : at);
    const after = await lstat(choice, { bigint: true });
    assert.equal(after.ino === before.ino, change !== 'identity');
    assert.equal(after.size === before.size, change !== 'size');
    assert.equal(after.mtimeNs === before.mtimeNs, change !== 'mtime');
    assert.equal((await session.admit(true)).logging, false); assert.equal(reads, 2);
  }));
}

test('Z7: a changed malformed choice stays off and its unchanged bytes are cached', async () => fixture(async ({ settings, choice, saveChoice }) => {
  await saveChoice();
  const session = (await openUsageLog(settings)).session('client', 'unknown');
  assert.equal((await session.admit(true)).logging, false);
  await writeFile(choice, '{', { mode: 0o600 });
  let reads = 0;
  settings.testHooks.open = async (pathname, ...args) => {
    const file = await open(pathname, ...args);
    if (pathname === choice) { const read = file.readFile.bind(file); file.readFile = async (...values) => { reads++; return read(...values); }; }
    return file;
  };
  assert.equal((await session.admit(true)).logging, false); assert.equal(reads, 1);
  assert.equal((await session.admit(true)).logging, false); assert.equal(reads, 1);
}));

for (const code of ['EACCES', 'EIO']) {
  storeTest('Z7: an unreadable changed choice keeps known none and recovers after ' + code, async () => fixture(async ({ settings, choice, saveChoice }) => {
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    assert.equal((await session.admit(true)).logging, true);
    await saveChoice(); let attempted = false, closed = code === 'EACCES';
    settings.testHooks.open = async (pathname, ...args) => {
      if (pathname === choice && code === 'EACCES') { attempted = true; throw Object.assign(new Error('fabricated unreadable choice'), { code }); }
      const file = await open(pathname, ...args);
      if (pathname === choice) {
        file.readFile = async () => { attempted = true; throw Object.assign(new Error('fabricated unreadable choice'), { code }); };
        const close = file.close.bind(file); file.close = async () => { await close(); closed = true; };
      }
      return file;
    };
    assert.equal((await session.admit(true)).logging, true); assert.equal(attempted, true); assert.equal(closed, true);
    delete settings.testHooks.open;
    assert.equal((await session.admit(true)).logging, false);
  }));
}

for (const code of ['EPERM', 'EACCES', 'EIO']) {
  storeTest('Z8: a choice read failure retains an observed off choice: ' + code, async () => fixture(async ({ settings, choice, off, saveChoice, rows }) => {
    await saveChoice();
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    assert.equal((await session.admit(true)).logging, false);
    await writeFile(choice, off + ' '); let attempts = 0, closes = 0;
    settings.testHooks.open = async (pathname, ...args) => {
      if (pathname === choice && code === 'EACCES') { attempts++; throw Object.assign(new Error('fabricated choice refusal'), { code }); }
      const file = await open(pathname, ...args);
      if (pathname === choice) {
        file.readFile = async () => { attempts++; throw Object.assign(new Error('fabricated choice read failure'), { code }); };
        const close = file.close.bind(file); file.close = async () => { await close(); closes++; };
      }
      return file;
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.equal((await session.admit(true)).logging, false);
      assert.deepEqual(await session.settle(facts, [], true), { kind: 'not-logged', blocks: [] });
    }
    assert.equal(attempts, 4); assert.equal(closes, code === 'EACCES' ? 0 : attempts); assert.deepEqual(await rows(), []);
    let reads = 0;
    settings.testHooks.open = async (pathname, ...args) => {
      const file = await open(pathname, ...args);
      if (pathname === choice) { const read = file.readFile.bind(file); file.readFile = async (...values) => { reads++; return read(...values); }; }
      return file;
    };
    assert.equal((await session.admit(true)).logging, false);
    assert.equal((await session.admit(true)).logging, false); assert.equal(reads, 1); delete settings.testHooks.open;
    settings.prepare = async () => { throw new Error('fabricated resume refusal'); };
    assert.equal((await session.continueWithLog()).status, 'stopped'); delete settings.prepare;
    settings.testHooks.inspect = async pathname => {
      if (pathname === choice) throw Object.assign(new Error('fabricated choice inspection failure'), { code });
      return lstat(pathname, { bigint: true });
    };
    assert.equal((await session.admit(true)).kind, 'stop'); delete settings.testHooks.inspect;
    assert.equal((await session.admit(true)).kind, 'stop');
    await writeFile(choice, off + '  ');
    settings.testHooks.open = async (pathname, ...args) => {
      if (pathname === choice) throw Object.assign(new Error('fabricated choice removal race'), { code: 'ENOENT' });
      return open(pathname, ...args);
    };
    assert.equal((await session.admit(true)).logging, true);
    assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
    assert.equal((await rows()).filter(row => row.kind === 'call').length, 1);
    delete settings.testHooks.open;
    await writeFile(choice, off + '   '); assert.equal((await session.admit(true)).logging, false);
    settings.testHooks.inspect = async pathname => {
      if (pathname === choice) throw Object.assign(new Error('fabricated choice inspection failure'), { code });
      return lstat(pathname, { bigint: true });
    };
    assert.equal((await session.admit(true)).logging, false); delete settings.testHooks.inspect;
    await rm(choice);
    let checks = 0; settings.testHooks.lockStep = async step => { if (step === 'bound') checks++; };
    assert.equal((await session.admit(true)).logging, true); assert.equal(checks, 1);
  }));

  test('Z8: an unreadable first choice read turns logging off: ' + code, async () => fixture(async ({ settings, root, choice, off, saveChoice, rows }) => {
    await saveChoice(); let attempts = 0;
    const before = await lstat(choice, { bigint: true });
    settings.testHooks.open = async (pathname, ...args) => {
      if (pathname === choice) { attempts++; throw Object.assign(new Error('fabricated first choice read failure'), { code }); }
      return open(pathname, ...args);
    };
    const log = await openUsageLog(settings), session = log.session('client', 'unknown');
    assert.deepEqual(await readOnlyStatus(log, settings), { enabled: true, choice: 'off', writable: 'unknown', oldestDay: null, newestDay: null, rows: 0 });
    assert.equal(log.state, 'unchecked');
    assert.deepEqual(await session.admit(false), { kind: 'run', logging: false });
    assert.deepEqual(await session.admit(true), { kind: 'run', logging: false, blocks: [settings.texts.offByChoice],
      action: { tool: usageChoiceTool('xx'), action: 'continue_with_log' } });
    assert.deepEqual(await session.admit(true), { kind: 'run', logging: false });
    assert.deepEqual(await session.settle(facts, [], true), { kind: 'not-logged', blocks: [] });
    await session.close('closed');
    assert.ok(attempts >= 4); assert.deepEqual(await rows(), []); assert.deepEqual(await readdir(root), ['state']);
    assert.equal(await readFile(choice, 'utf8'), off);
    const after = await lstat(choice, { bigint: true });
    assert.deepEqual([after.ino, after.size, after.mtimeNs], [before.ino, before.size, before.mtimeNs]);
    delete settings.testHooks.open;
    assert.equal((await log.session('client', 'unknown').admit(true)).logging, false);
  }));
}

for (const gate of ['admit', 'settle']) {
  storeTest('Z7: cached absent choice cannot bypass an unsafe state path at ' + gate, async () => fixture(async ({ settings, root }) => {
    await mkdir(settings.stateDirectory, { mode: 0o700 });
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    assert.equal((await session.admit(true)).logging, true);
    const retired = join(root, 'retired-state'); await rename(settings.stateDirectory, retired);
    await symlink(retired, settings.stateDirectory, process.platform === 'win32' ? 'junction' : 'dir');
    if (gate === 'admit') assert.equal((await session.admit(true)).kind, 'stop');
    else assert.equal((await session.settle(facts, [], true)).kind, 'cannot-write');
  }));
}

for (const fault of ['links', 'mode']) {
  test('A2: a cached off choice is read afresh after restoring safe ' + fault, {
    skip: process.platform === 'win32' && fault === 'mode' ? 'POSIX choice file permissions' : false,
  }, async () => fixture(async ({ settings, choice, root, saveChoice }) => {
    await saveChoice();
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    assert.equal((await session.admit(true)).logging, false);
    let reads = 0;
    settings.testHooks.open = async (pathname, ...args) => {
      const file = await open(pathname, ...args);
      if (pathname === choice) {
        const read = file.readFile.bind(file);
        file.readFile = (...values) => { reads++; return read(...values); };
      }
      return file;
    };
    if (fault === 'links') await link(choice, join(root, 'linked-choice')); else await chmod(choice, 0o644);
    assert.equal((await session.admit(true)).logging, false); assert.equal(reads, 0);
    if (fault === 'links') await rm(join(root, 'linked-choice')); else await chmod(choice, 0o600);
    assert.equal((await session.admit(true)).logging, false); assert.equal(reads, 1);
  }));

  choiceTest('Z7: cached choice rechecks file safety after ' + fault + ' changes', {
    skip: process.platform === 'win32' && fault === 'mode' ? 'POSIX choice file permissions' : false,
  }, async runFixture => runFixture(async ({ settings, choice, off, root, saveChoice }) => {
    const at = new Date('2026-01-01T00:00:00.000Z');
    const session = (await openUsageLog(settings)).session('client', 'unknown');
    assert.equal((await session.admit(true)).logging, true);
    await saveChoice(); await utimes(choice, at, at);
    let reads = 0;
    settings.testHooks.open = async (pathname, ...args) => {
      const file = await open(pathname, ...args);
      if (pathname === choice) {
        const read = file.readFile.bind(file);
        file.readFile = (...values) => { reads++; return read(...values); };
      }
      return file;
    };
    if (fault === 'links') await link(choice, join(root, 'linked-choice')); else await chmod(choice, 0o644);
    assert.equal((await session.admit(true)).logging, true); assert.equal(reads, 0);
    if (fault === 'links') await rm(join(root, 'linked-choice')); else await chmod(choice, 0o600);
    assert.equal((await session.admit(true)).logging, false); assert.equal(reads, 1);
    if (fault === 'links') await link(choice, join(root, 'linked-choice')); else await chmod(choice, 0o644);
    assert.equal((await session.admit(true)).logging, false); assert.equal(reads, 1);
    if (fault === 'links') await rm(join(root, 'linked-choice')); else await chmod(choice, 0o600);
    assert.equal((await session.admit(true)).logging, false); assert.equal(reads, 2);
    assert.equal(await readFile(choice, 'utf8'), off);
  }));
}

storeTest('F7: successful maintenance cannot clear the stop without a choice', async () => fixture(async ({ settings, stop }) => {
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  await stop(session); await log.maintain(true);
  assert.equal((await session.admit(true)).kind, 'stop');
}));

storeTest('F8: failed choice persistence still turns logging off for this process', async () => fixture(async ({ settings, choice, stop }) => {
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  await stop(session);
  settings.check = async folder => { if (folder === settings.stateDirectory) throw new Error('fabricated state refusal'); };
  assert.deepEqual(await session.continueWithoutLog('yes'), { status: 'continued', blocks: [], persisted: false });
  assert.deepEqual(await session.admit(true), { kind: 'run', logging: false, blocks: [settings.texts.offByChoice], action: { tool: usageChoiceTool('xx'), action: 'continue_with_log' } });
  await assert.rejects(readFile(choice), { code: 'ENOENT' });
  settings.check = async () => {};
  assert.equal((await (await openUsageLog(settings)).session('client', 'unknown').admit(true)).logging, true);
}));

storeTest('F9: resuming never replays the call whose row failed', async () => fixture(async ({ settings, rows, stop }) => {
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  await stop(session); await session.continueWithoutLog('yes');
  assert.equal((await session.continueWithLog()).status, 'resumed');
  assert.equal((await session.settle({ ...facts, resultBytes: 99 }, [], true)).kind, 'recorded');
  assert.deepEqual((await rows()).filter(row => row.kind === 'call').map(row => row.resultBytes), [99]);
}));

storeTest('C1: resume syncs an open row before removing the choice and permits the next settle', async () => fixture(async ({ settings, choice, saveChoice, rows }) => {
  await saveChoice();
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  await session.admit(true);
  let synced = false;
  settings.testHooks.sync = async (file, pathname) => {
    if (isSegment(pathname)) { assert.ok(await readFile(choice)); synced = true; }
    await file.sync();
  };
  assert.deepEqual(await session.continueWithLog(), { status: 'resumed', blocks: [] });
  assert.equal(synced, true);
  await assert.rejects(readFile(choice), { code: 'ENOENT' });
  delete settings.testHooks.sync;
  assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
  assert.deepEqual((await rows()).map(row => row.kind), ['connection.open', 'call']);
}));

storeTest('C2: an unsuccessful resume returns stopped and the next admission stops', async () => fixture(async ({ settings, choice, saveChoice }) => {
  await saveChoice();
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  await session.admit(true);
  settings.prepare = async () => { throw new Error('fabricated persistent failure'); };
  assert.deepEqual(await session.continueWithLog(), { status: 'stopped', blocks: [settings.texts.stop] });
  assert.equal((await session.admit(true)).kind, 'stop');
  assert.ok(await readFile(choice));
}));

test('C3a: all seven disabled operations leave the choice untouched', async () => fixture(async ({ settings, root, choice, off, saveChoice }) => {
  await saveChoice(); settings.enabled = false;
  const before = await lstat(choice, { bigint: true }), io = [];
  settings.testHooks.io = (...value) => io.push(value);
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  assert.deepEqual(await session.admit(true), { kind: 'run', logging: false });
  assert.deepEqual(await session.settle(facts, [], true), { kind: 'not-logged', blocks: [] });
  assert.deepEqual(io, [], 'disabled admission and settle perform no filesystem work');
  await log.maintain(true);
  assert.deepEqual(io, [], 'disabled maintenance performs no filesystem work');
  assert.deepEqual(await session.continueWithoutLog('yes'), { status: 'not-asked', blocks: [] });
  assert.deepEqual(await session.continueWithLog(), { status: 'already', blocks: [] });
  assert.deepEqual(await session.stopLog('yes'), { status: 'not-asked', blocks: [] });
  assert.deepEqual(io, [], 'disabled choices perform no filesystem work');
  await session.close('closed');
  assert.deepEqual(io, [], 'disabled close performs no filesystem work');
  assert.equal(await readFile(choice, 'utf8'), off);
  const after = await lstat(choice, { bigint: true });
  assert.deepEqual([after.ino, after.size, after.mtimeNs], [before.ino, before.size, before.mtimeNs]);
  assert.deepEqual(await readdir(root), ['state']);
}));

nativeTest('C3b: an enabled restart retains the off choice until the person resumes logging', async () => fixture(async ({ settings, saveChoice }) => {
  await saveChoice(); settings.enabled = false;
  const disabled = await openUsageLog(settings), first = disabled.session('client', 'fabricated-client');
  await first.admit(true); await first.settle(facts, [], true); await disabled.maintain(true); await first.close('closed');
  // Exercise the host's native lock rather than an injected socket backend.
  const enabled = { ...settings, enabled: true, testHooks: { ...settings.testHooks, lockPlatform: process.platform } };
  const session = (await openUsageLog(enabled)).session('client', 'fabricated-client');
  assert.deepEqual(await session.admit(true), { kind: 'run', logging: false, blocks: [settings.texts.offByChoice],
    action: { tool: usageChoiceTool('xx'), action: 'continue_with_log' } });
  assert.deepEqual(await session.settle(facts, [], true), { kind: 'not-logged', blocks: [] });
  assert.deepEqual(await session.continueWithLog(), { status: 'resumed', blocks: [] });
  assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
}));

test('continueWithoutLog on a healthy unprepared session still returns not-asked', async () => fixture(async ({ settings, root }) => {
  const io = []; settings.testHooks.io = (...value) => io.push(value);
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  assert.deepEqual(await session.continueWithoutLog('yes'), { status: 'not-asked', blocks: [] });
  assert.deepEqual(io, []); assert.equal(log.state, 'unchecked'); assert.deepEqual(await readdir(root), []);
}));

for (const answer of ['no', 'YES', undefined, null, 1]) test('stopLog refuses an answer other than yes: ' + String(answer), async () => fixture(async ({ settings, root }) => {
  const io = []; settings.testHooks.io = (...value) => io.push(value);
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  assert.deepEqual(await session.stopLog(answer), { status: 'not-asked', blocks: [] });
  assert.deepEqual(io, []); assert.equal(log.state, 'unchecked'); assert.deepEqual(await readdir(root), []);
}));

for (const lifecycle of ['closing', 'shutting down']) test('stopLog changes nothing while ' + lifecycle, async () => fixture(async ({ settings, root }) => {
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  const ending = lifecycle === 'closing' ? session.close('closed') : log.shutdown(0);
  const io = []; settings.testHooks.io = (...value) => io.push(value);
  assert.deepEqual(await session.stopLog('yes'), { status: 'not-asked', blocks: [] });
  await ending;
  assert.deepEqual(io, []); assert.equal(log.state, 'unchecked'); assert.deepEqual(await readdir(root), []);
}));

test('stopLog is already off unless a failed resume renews the stop', async () => fixture(async ({ settings, choice, off, saveChoice }) => {
  await saveChoice();
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  assert.equal((await session.admit(true)).logging, false);
  const before = await lstat(choice, { bigint: true }), io = [];
  settings.testHooks.io = (...value) => io.push(value);
  assert.deepEqual(await session.stopLog('yes'), { status: 'already', blocks: [] });
  assert.deepEqual(await session.stopLog('no'), { status: 'not-asked', blocks: [] });
  assert.deepEqual(io, []); assert.equal(log.state, 'unchecked');
  const after = await lstat(choice, { bigint: true });
  assert.deepEqual([after.ino, after.size, after.mtimeNs], [before.ino, before.size, before.mtimeNs]);
  settings.permission = async () => { throw new Error('fabricated resume permission refusal'); };
  assert.deepEqual(await session.continueWithLog(), { status: 'stopped', blocks: [settings.texts.stop] });
  settings.check = async () => { throw new Error('fabricated renewed choice publication refusal'); };
  assert.deepEqual(await session.stopLog('yes'), { status: 'continued', persisted: false, blocks: [] });
  assert.equal(log.state, 'unchecked'); assert.equal((await session.admit(true)).logging, false);
  assert.equal(await readFile(choice, 'utf8'), off);
}));

test('stopLog with a refused publication turns this process off without a pending question', async () => fixture(async ({ settings, root, choice, rows }) => {
  let checks = 0;
  settings.check = async () => { checks++; throw new Error('fabricated publication refusal before acquisition'); };
  settings.permission = async () => assert.fail('stopLog must not ask permission');
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  assert.deepEqual(await session.stopLog('yes'), { status: 'continued', persisted: false, blocks: [] });
  assert.ok(checks > 0); assert.equal(log.state, 'unchecked');
  assert.deepEqual(await session.admit(true), { kind: 'run', logging: false, blocks: [settings.texts.offByChoice],
    action: { tool: usageChoiceTool('xx'), action: 'continue_with_log' } });
  assert.deepEqual(await session.settle(facts, [], true), { kind: 'not-logged', blocks: [] });
  assert.equal((await log.status()).choice, 'off');
  await assert.rejects(readFile(choice), { code: 'ENOENT' });
  assert.deepEqual(await rows(), []); assert.deepEqual(await readdir(root), []);
}));

storeTest('stopLog stops a healthy log and a peer until continueWithLog resumes them', async () => fixture(async ({ settings, choice, off, rows }) => {
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  const peer = (await openUsageLog({ ...settings, testHooks: { ...settings.testHooks } })).session('client', 'unknown');
  assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
  assert.equal((await peer.settle(facts, [], true)).kind, 'recorded');
  const before = await rows();
  assert.deepEqual(await session.continueWithoutLog('yes'), { status: 'not-asked', blocks: [] });
  assert.deepEqual(await session.stopLog('yes'), { status: 'continued', persisted: true, blocks: [] });
  assert.equal(await readFile(choice, 'utf8'), off);
  if (process.platform !== 'win32') assert.equal((await lstat(choice)).mode & 0o777, 0o600);
  for (const current of [session, peer]) {
    assert.equal((await current.admit(true)).logging, false);
    assert.deepEqual(await current.settle(facts, [], true), { kind: 'not-logged', blocks: [] });
  }
  const notice = { kind: 'run', logging: false, blocks: [settings.texts.offByChoice],
    action: { tool: usageChoiceTool('xx'), action: 'continue_with_log' } };
  assert.deepEqual(await log.session('client', 'unknown').admit(true), notice);
  const restarted = (await openUsageLog(settings)).session('client', 'unknown');
  assert.deepEqual(await restarted.admit(true), notice);
  assert.deepEqual(await restarted.admit(true), { kind: 'run', logging: false });
  assert.deepEqual(await log.session('shell', 'unknown').admit(true), { kind: 'run', logging: false });
  await peer.close('closed'); assert.deepEqual(await rows(), before);
  assert.deepEqual(await session.continueWithLog(), { status: 'resumed', blocks: [] });
  await assert.rejects(readFile(choice), { code: 'ENOENT' });
  assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
  assert.equal((await restarted.admit(true)).logging, true);
  assert.equal((await rows()).filter(row => row.session === session.id && row.kind === 'connection.open').length, 1);
}));

storeTest('stopLog persistence failure keeps a healthy process off and preserves its rows', async () => fixture(async ({ settings, choice, rows }) => {
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
  const before = await rows();
  settings.check = async folder => { if (folder === settings.stateDirectory) throw new Error('fabricated state publication refusal'); };
  assert.deepEqual(await session.stopLog('yes'), { status: 'continued', persisted: false, blocks: [] });
  assert.equal((await session.admit(true)).logging, false);
  assert.deepEqual(await session.settle(facts, [], true), { kind: 'not-logged', blocks: [] });
  assert.deepEqual(await rows(), before); assert.equal((await log.status()).choice, 'off');
  await assert.rejects(readFile(choice), { code: 'ENOENT' });
  delete settings.check;
  assert.equal((await (await openUsageLog(settings)).session('client', 'unknown').admit(true)).logging, true);
  assert.equal((await session.admit(true)).logging, false);
  assert.deepEqual(await session.continueWithLog(), { status: 'resumed', blocks: [] });
}));

for (const failure of ['write', 'resume']) storeTest('stopLog replaces a pending stop after a failed ' + failure, async () => fixture(async ({ settings, choice, off, saveChoice, stop }) => {
  if (failure === 'resume') await saveChoice();
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  if (failure === 'write') await stop(session);
  else {
    assert.equal((await session.admit(true)).logging, false);
    settings.prepare = async () => { throw new Error('fabricated resume refusal'); };
    assert.equal((await session.continueWithLog()).status, 'stopped'); delete settings.prepare;
  }
  assert.equal((await session.admit(true)).kind, 'stop');
  assert.deepEqual(await session.stopLog('yes'), { status: 'continued', persisted: true, blocks: [] });
  assert.equal(await readFile(choice, 'utf8'), off); assert.equal(log.state, 'unchecked');
  assert.equal((await session.admit(true)).logging, false);
  assert.deepEqual(await session.settle(facts, [], true), { kind: 'not-logged', blocks: [] });
}));

storeTest('C4: continuing without a question or with an answer other than yes changes nothing', async () => fixture(async ({ settings, root, choice, stop }) => {
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  assert.deepEqual(await session.continueWithoutLog('yes'), { status: 'not-asked', blocks: [] });
  assert.deepEqual(await session.continueWithLog(), { status: 'already', blocks: [] });
  assert.deepEqual(await readdir(root), []);
  await stop(session);
  assert.deepEqual(await session.continueWithoutLog('no'), { status: 'not-asked', blocks: [] });
  await assert.rejects(readFile(choice), { code: 'ENOENT' });
  assert.equal((await session.admit(true)).kind, 'stop');
}));

for (const [name, method, off] of [
  ['C5a: disabled continueWithoutLog preserves the stopped gate without I/O or permission', 'continueWithoutLog', false],
  ['C5b: disabled continueWithLog preserves the off-choice gate without I/O or permission', 'continueWithLog', true],
  ['C5c: disabled stopLog preserves the stopped gate without I/O or permission', 'stopLog', false],
  ['C5d: disabled stopLog preserves the off-choice gate without I/O or permission', 'stopLog', true],
]) test(name, async () => {
  const io = []; let permissions = 0;
  const settings = {
    serviceName: 'Fabricated Service', serviceVersion: '1.0.0', enabled: true, explicit: true,
    toolSuffix: 'xx', usageFolderName: 'fabricated-service', tools: ['inspect'], writingTools: [],
    documentKinds: [], clients: [], outcomes: ['ok'], codes: ['OK'], fallbackCode: 'OK',
    stateDirectory: '/srv/fabricated/state', logDirectory: '/srv/fabricated/logs', sharing: 'process-safe',
    texts: familyTexts('Fabricated Service'),
    permission: async () => { permissions++; return 'confirmed'; },
    testHooks: {
      platform: 'linux', lockPlatform: 'linux',
      io: (...value) => io.push(value),
      inspect: async () => { throw Object.assign(new Error('fabricated inspection refusal'), { code: 'EIO' }); },
    },
  };
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  assert.equal((await session.admit(true)).kind, 'stop');
  assert.equal(log.state, 'unusable');
  if (off) {
    assert.deepEqual(await session.continueWithoutLog('yes'), { status: 'continued', persisted: false, blocks: [] });
    assert.equal(log.state, 'unchecked');
  }
  const state = log.state;
  settings.enabled = false; io.length = 0; permissions = 0;
  const result = method === 'continueWithLog' ? await session.continueWithLog() : await session[method]('yes');
  assert.deepEqual(result, { status: method === 'continueWithLog' ? 'already' : 'not-asked', blocks: [] });
  assert.deepEqual(io, []);
  assert.equal(permissions, 0);
  assert.equal(log.state, state);
});

async function offBeforeHeldSettle(runFixture, method, delayed = false) {
  return runFixture(async ({ settings, choice, rows }) => {
    settings.lockWaitMs = 500;
    const log = await openUsageLog(settings), heldSession = log.session('client', 'fabricated-client');
    const entered = deferred(), held = deferred(), completed = deferred();
    settings.testHooks.sync = async (file, pathname) => {
      if (isSegment(pathname)) { entered.resolve(); await held.promise; }
      await file.sync();
      if (isSegment(pathname)) completed.resolve();
    };
    const settling = heldSession.settle(facts, [], true);
    await Promise.race([entered.promise, settling.then(() => assert.fail('settle did not reach its held sync'))]);
    const stopped = log.session('client', 'fabricated-client');
    if (method === 'continueWithoutLog') {
      settings.permission = async () => { throw new Error('fabricated permission failure'); };
      assert.equal((await stopped.admit(true)).kind, 'stop');
      settings.permission = async () => 'confirmed';
    }
    let done = false, unlogging, slowed = false; settling.then(() => { done = true; });
    try {
      const choosing = stopped[method]('yes');
      assert.deepEqual(await heldSession.admit(true), { kind: 'run', logging: false, blocks: [settings.texts.offByChoice], action: { tool: usageChoiceTool('xx'), action: 'continue_with_log' } });
      const result = await Promise.race([choosing, pause(1200).then(() => 'still waiting')]);
      assert.deepEqual(result, { status: 'continued', blocks: [], persisted: false });
      assert.equal(done, false);
      if (delayed) {
        const inspect = settings.testHooks.inspect;
        settings.testHooks.inspect = async pathname => {
          if (pathname === choice && !slowed) { slowed = true; await pause(500); }
          return inspect ? inspect(pathname) : lstat(pathname, { bigint: true });
        };
      }
      unlogging = heldSession.settle(facts, [], true);
      const unlogged = await unlogging;
      assert.equal(unlogged.kind, 'not-logged');
      if (delayed) assert.equal(slowed, true, 'the off settle reached its delayed choice read');
    } finally { held.resolve(); await settling; if (unlogging) await unlogging; }
    assert.deepEqual(await settling, { kind: 'recorded', blocks: [settings.texts.start] });
    await completed.promise;
    assert.equal((await rows()).filter(row => row.kind === 'call').length, 1);
    const status = await log.status();
    assert.equal(status.choice, 'off');
    assert.notEqual(status.writable, 'no');
    assert.equal(log.state, 'unchecked');
    assert.equal((await heldSession.admit(true)).logging, false);
    await drainChoiceWriter(heldSession);
  });
}

for (const method of ['continueWithoutLog', 'stopLog']) {
  choiceTest(method === 'continueWithoutLog'
    ? 'A5a: choosing off resolves before a held settle and changes admissions immediately'
    : 'A5a: stopLog resolves before a held settle and changes admissions immediately', { timeout: 30000 },
    runFixture => offBeforeHeldSettle(runFixture, method));
  choiceTest('delay: A5a off settle survives a slow choice read with ' + method, { timeout: 30000 },
    runFixture => offBeforeHeldSettle(runFixture, method, true));
}

test('A3: disabled operations before workspace readiness leave the choice untouched', async () => fixture(async ({ settings, saveChoice, choice }) => {
  await saveChoice(); settings.enabled = false;
  const io = [];
  settings.testHooks.io = (...value) => io.push(value);
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  await session.admit(false); await session.settle(facts, [], false); await log.maintain(false); await session.close('closed');
  assert.deepEqual(io, []); assert.ok(await readFile(choice));
}));

test('settle rechecks a newly loaded off choice at the call that chose the workspace', async () => fixture(async ({ settings, saveChoice, rows }) => {
  await saveChoice();
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  await session.admit(false);
  assert.equal((await session.settle(facts, [], true)).kind, 'not-logged');
  assert.deepEqual(await rows(), []);
}));

storeTest('an already-open connection resumes without a duplicate open and counts off calls', async () => fixture(async ({ settings, rows, stop }) => {
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  await session.settle(facts, [], true);
  await stop(session); await session.continueWithoutLog('yes');
  await session.settle(facts, [], true);
  await session.continueWithLog(); await session.close('closed');
  const saved = await rows();
  assert.equal(saved.filter(row => row.kind === 'connection.open').length, 1);
  assert.equal(saved.at(-1).calls, 3);
}));

storeTest('choice publication syncs its temporary before rename and never writes the target in place', async () => fixture(async ({ settings, choice, stop }) => {
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  await stop(session);
  const entered = deferred(), held = deferred();
  settings.testHooks.sync = async (file, pathname) => {
    if (pathname.startsWith(settings.stateDirectory)) { entered.resolve(); await held.promise; }
    await file.sync();
  };
  const choosing = session.continueWithoutLog('yes');
  await Promise.race([entered.promise, choosing.then(() => assert.fail('choice did not reach its held sync'))]);
  try {
    await assert.rejects(readFile(choice), { code: 'ENOENT' });
    assert.deepEqual(await session.admit(true), { kind: 'run', logging: false, blocks: [settings.texts.offByChoice], action: { tool: usageChoiceTool('xx'), action: 'continue_with_log' } });
  } finally { held.resolve(); }
  assert.equal((await choosing).persisted, true);
}));

storeTest('F8 budget: a timed-out choice sync cannot publish after its deadline', async () => fixture(async ({ settings, choice, stop }) => {
  settings.lockWaitMs = 500;
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  await stop(session);
  const entered = deferred(), held = deferred(), finished = deferred();
  settings.testHooks.sync = async (file, pathname) => {
    if (pathname.startsWith(settings.stateDirectory)) { entered.resolve(); await held.promise; }
    await file.sync();
    if (pathname.startsWith(settings.stateDirectory)) finished.resolve();
  };
  let timedOut = false, lateRenames = 0;
  settings.testHooks.io = (operation, pathname) => { if (operation === 'rename' && pathname === choice && timedOut) lateRenames++; };
  const choosing = session.continueWithoutLog('yes');
  await Promise.race([entered.promise, choosing.then(() => assert.fail('choice did not reach its held sync'))]);
  try {
    const start = performance.now();
    assert.equal((await choosing).persisted, false); timedOut = true;
    assert.ok(performance.now() - start < 900);
    assert.deepEqual(await session.admit(true), { kind: 'run', logging: false, blocks: [settings.texts.offByChoice], action: { tool: usageChoiceTool('xx'), action: 'continue_with_log' } });
  } finally { held.resolve(); }
  await finished.promise;
  // A later choice mutation drains the old writer before removing its output.
  delete settings.testHooks.sync;
  assert.equal((await session.continueWithLog()).status, 'resumed');
  assert.equal(lateRenames, 0);
  await assert.rejects(readFile(choice), { code: 'ENOENT' });
}));

storeTest('A2c: choice mkdir, writable open, write, rename and unlink each require the state check', async () => fixture(async ({ settings, choice, stop }) => {
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  await stop(session);
  let checks = 0, previous = 0;
  settings.check = async folder => { if (folder === settings.stateDirectory) checks++; };
  settings.testHooks.io = (operation, pathname) => {
    if (pathname.startsWith(settings.stateDirectory) && ['mkdir', 'open', 'write', 'rename', 'unlink'].includes(operation)) {
      assert.ok(checks > previous, `no new state check before ${operation}`); previous = checks;
    }
  };
  assert.equal((await session.continueWithoutLog('yes')).persisted, true);
  assert.equal((await session.continueWithLog()).status, 'resumed');
  await assert.rejects(readFile(choice), { code: 'ENOENT' });
}));

for (const [name, content] of [
  ['empty', ''], ['bad JSON', '{'], ['other shape', '[]'], ['wrong format', '{"format":2,"choice":"off","at":"2026-01-31T12:34:56.789Z"}'],
  ['extra field', '{"format":1,"choice":"off","at":"2026-01-31T12:34:56.789Z","extra":true}'],
  ['wrong choice', '{"format":1,"choice":"on","at":"2026-01-31T12:34:56.789Z"}'],
  ['invalid time', '{"format":1,"choice":"off","at":"yesterday"}'], ['256 bytes', ' '.repeat(256)], ['257 bytes', ' '.repeat(257)], ['oversized', ' '.repeat(1024) + '{"format":1,"choice":"off","at":"2026-01-31T12:34:56.789Z"}'],
]) for (const phase of ['startup', 'later read']) test(`a present choice means off at ${phase}: ${name}`, async () => fixture(async ({ settings, choice, saveChoice, rows }) => {
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  if (phase === 'later read') assert.equal((await readOnlyStatus(log, settings)).choice, 'none');
  await saveChoice(content); let reads = 0;
  settings.testHooks.open = async (pathname, ...args) => {
    const file = await open(pathname, ...args);
    if (pathname === choice) { const read = file.readFile.bind(file); file.readFile = async (...values) => { reads++; return read(...values); }; }
    return file;
  };
  assert.equal((await readOnlyStatus(log, settings)).choice, 'off');
  assert.deepEqual(await session.admit(true), { kind: 'run', logging: false, blocks: [settings.texts.offByChoice],
    action: { tool: usageChoiceTool('xx'), action: 'continue_with_log' } });
  assert.deepEqual(await session.settle(facts, [], true), { kind: 'not-logged', blocks: [] });
  assert.equal(reads, Buffer.byteLength(content) <= 256 ? 1 : 0);
  assert.deepEqual(await rows(), []); assert.equal(await readFile(choice, 'utf8'), content);
}));

for (const fault of ['inspection', 'open', 'read', 'kind', 'symlink', 'links', 'owner', 'mode']) {
  test('an unsafe or unreadable first choice means off without mutation: ' + fault, {
    skip: process.platform === 'win32' && ['owner', 'mode'].includes(fault) ? 'POSIX choice ownership and mode checks' : false,
  }, async () => fixture(async ({ settings, root, choice, off, saveChoice, rows }) => {
    await saveChoice();
    const foreign = join(root, 'foreign-choice');
    if (fault === 'kind') { await rm(choice); await mkdir(choice, { mode: 0o700 }); }
    if (fault === 'symlink') { await rename(choice, foreign); await symlink(foreign, choice); }
    if (fault === 'links') await link(choice, foreign);
    if (fault === 'mode') await chmod(choice, 0o644);
    settings.testHooks.inspect = async pathname => {
      if (pathname === choice && fault === 'inspection') throw Object.assign(new Error('fabricated choice inspection refusal'), { code: 'EIO' });
      const stat = await lstat(pathname, { bigint: true });
      if (pathname === choice && fault === 'owner') stat.uid += 1n;
      return stat;
    };
    let opens = 0, closes = 0;
    settings.testHooks.open = async (pathname, ...args) => {
      if (pathname === choice) opens++;
      if (pathname === choice && fault === 'open') throw Object.assign(new Error('fabricated choice open refusal'), { code: 'EACCES' });
      const file = await open(pathname, ...args);
      if (pathname === choice && fault === 'read') {
        file.readFile = async () => { throw Object.assign(new Error('fabricated choice read refusal'), { code: 'EPERM' }); };
        const close = file.close.bind(file); file.close = async () => { await close(); closes++; };
      }
      return file;
    };
    settings.permission = async () => assert.fail('an initial off must not ask permission');
    const log = await openUsageLog(settings), session = log.session('client', 'unknown');
    assert.equal((await readOnlyStatus(log, settings)).choice, 'off');
    assert.deepEqual(await session.admit(true), { kind: 'run', logging: false, blocks: [settings.texts.offByChoice],
      action: { tool: usageChoiceTool('xx'), action: 'continue_with_log' } });
    assert.deepEqual(await session.settle(facts, [], true), { kind: 'not-logged', blocks: [] });
    assert.equal(log.state, 'unchecked'); assert.deepEqual(await rows(), []);
    if (['inspection', 'kind', 'symlink', 'links', 'owner', 'mode'].includes(fault)) assert.equal(opens, 0);
    if (fault === 'read') assert.equal(closes, 3);
    if (fault === 'kind') assert.deepEqual(await readdir(choice), []);
    else assert.equal(await readFile(choice, 'utf8'), off);
  }));
}

test('an unreadable initial choice cannot clear a failed resume on repeated errors', async () => fixture(async ({ settings, choice, saveChoice }) => {
  await saveChoice();
  settings.testHooks.open = async (pathname, ...args) => {
    if (pathname === choice) throw Object.assign(new Error('fabricated choice refusal'), { code: 'EACCES' });
    return open(pathname, ...args);
  };
  settings.permission = async () => { throw new Error('fabricated resume refusal'); };
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  assert.equal((await session.admit(true)).logging, false);
  assert.deepEqual(await session.continueWithLog(), { status: 'stopped', blocks: [settings.texts.stop] });
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal((await session.admit(true)).kind, 'stop');
    assert.deepEqual(await session.settle(facts, [], true), { kind: 'cannot-write', blocks: [settings.texts.stop] });
  }
  assert.equal(log.state, 'unusable');
}));

for (const gate of ['admit', 'settle']) choiceTest('a resumed unreadable choice treats a later read error as off at ' + gate, async runFixture => runFixture(async ({ settings, choice, saveChoice, rows }) => {
  await saveChoice();
  settings.testHooks.open = async (pathname, ...args) => {
    if (pathname === choice) throw Object.assign(new Error('fabricated choice refusal'), { code: 'EACCES' });
    return open(pathname, ...args);
  };
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  assert.equal((await session.admit(true)).logging, false);
  assert.deepEqual(await session.continueWithLog(), { status: 'resumed', blocks: [] });
  await assert.rejects(readFile(choice), { code: 'ENOENT' });
  const before = await rows();
  assert.deepEqual(before.map(row => row.kind), ['connection.open']);
  // Publish a peer's stop before this gate has accepted any successful read.
  await saveChoice();
  if (gate === 'admit') assert.equal((await session.admit(true)).logging, false);
  assert.deepEqual(await session.settle(facts, [], true), { kind: 'not-logged', blocks: [] });
  await log.status(); // Drain any cancelled append before checking the stored rows.
  assert.deepEqual(await rows(), before);
  assert.equal((await session.admit(true)).logging, false);
}));

choiceTest('a refused unreadable-choice resume retains its stop on repeated errors', async runFixture => runFixture(async ({ settings, choice, off, saveChoice }) => {
  await saveChoice();
  settings.testHooks.open = async (pathname, ...args) => {
    if (pathname === choice) throw Object.assign(new Error('fabricated choice refusal'), { code: 'EACCES' });
    return open(pathname, ...args);
  };
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  assert.equal((await session.admit(true)).logging, false);
  settings.check = async folder => { if (folder === settings.stateDirectory) throw new Error('fabricated removal refusal'); };
  assert.deepEqual(await session.continueWithLog(), { status: 'stopped', blocks: [settings.texts.stop] });
  delete settings.check;
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal((await session.admit(true)).kind, 'stop');
    assert.deepEqual(await session.settle(facts, [], true), { kind: 'cannot-write', blocks: [settings.texts.stop] });
  }
  assert.equal(await readFile(choice, 'utf8'), off); assert.equal(log.state, 'unusable');
}));

for (const absence of ['inspection', 'open']) test('an adopted ENOENT at ' + absence + ' keeps known none on a later read failure', async () => fixture(async ({ settings, choice, saveChoice }) => {
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  if (absence === 'open') {
    await saveChoice();
    settings.testHooks.open = async (pathname, ...args) => {
      if (pathname === choice) throw Object.assign(new Error('fabricated choice removal race'), { code: 'ENOENT' });
      return open(pathname, ...args);
    };
  }
  assert.equal((await readOnlyStatus(log, settings)).choice, 'none');
  settings.permission = async () => 'pending';
  assert.deepEqual(await session.admit(true), { kind: 'run', logging: false });
  settings.testHooks.inspect = async pathname => {
    if (pathname === choice) throw Object.assign(new Error('fabricated later choice refusal'), { code: 'EPERM' });
    return lstat(pathname, { bigint: true });
  };
  assert.equal((await readOnlyStatus(log, settings)).choice, 'none');
  assert.equal(log.state, 'unchecked');
}));

for (const usable of [true, false]) storeTest('ENOENT after an unreadable start rechecks the store: usable ' + usable, async () => fixture(async ({ settings, folders, choice, saveChoice }) => {
  await saveChoice();
  settings.testHooks.open = async (pathname, ...args) => {
    if (pathname === choice) throw Object.assign(new Error('fabricated choice refusal'), { code: 'EPERM' });
    return open(pathname, ...args);
  };
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  assert.equal((await session.admit(true)).logging, false);
  delete settings.testHooks.open; await rm(choice);
  let checks = 0; settings.testHooks.lockStep = async step => { if (step === 'bound') checks++; };
  if (!usable) settings.prepare = async () => { throw new Error('fabricated store refusal'); };
  const admission = await session.admit(true);
  assert.equal(checks, 1);
  assert.equal(admission.kind, usable ? 'run' : 'stop');
  if (usable) assert.equal(admission.logging, true);
  assert.equal((await log.status()).choice, 'none'); assert.equal(log.state, usable ? 'usable' : 'unusable');
  if (usable) assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
  else assert.deepEqual((await readdir(folders.parent)).filter(isSegment), []);
}));

for (const removal of ['allowed', 'refused']) storeTest('continue_with_log removes an unreadable choice only when removal is ' + removal, async () => fixture(async ({ settings, choice, off, saveChoice }) => {
  await saveChoice(); let reads = 0;
  settings.testHooks.open = async (pathname, ...args) => {
    const file = await open(pathname, ...args);
    if (pathname === choice) file.readFile = async () => { reads++; throw Object.assign(new Error('fabricated choice read refusal'), { code: 'EACCES' }); };
    return file;
  };
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  assert.equal((await session.admit(true)).logging, false); assert.equal(reads, 1);
  if (removal === 'refused') settings.check = async folder => { if (folder === settings.stateDirectory) throw new Error('fabricated removal refusal'); };
  assert.deepEqual(await session.continueWithLog(), removal === 'allowed' ? { status: 'resumed', blocks: [] } : { status: 'stopped', blocks: [settings.texts.stop] });
  assert.equal(reads, 1, 'removal needs no payload read');
  if (removal === 'allowed') {
    await assert.rejects(readFile(choice), { code: 'ENOENT' });
    assert.equal((await session.admit(true)).logging, true);
    assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
  } else {
    assert.equal(await readFile(choice, 'utf8'), off);
    assert.equal((await session.admit(true)).kind, 'stop');
  }
}));

storeTest('an unsafe existing choice is not followed, overwritten or removed', async () => fixture(async ({ settings, root, choice, off }) => {
  await mkdir(settings.stateDirectory, { mode: 0o700 });
  const target = join(root, 'foreign.json'); await writeFile(target, off, { mode: 0o600 });
  await symlink(target, choice);
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  assert.equal((await session.admit(true)).logging, false);
  settings.permission = async () => { throw new Error('fabricated resume refusal'); };
  assert.equal((await session.continueWithLog()).status, 'stopped'); delete settings.permission;
  assert.equal((await session.continueWithoutLog('yes')).persisted, false);
  assert.equal(await readFile(target, 'utf8'), off);
  assert.equal((await lstat(choice)).isSymbolicLink(), true);
}));

for (const fault of ['links', 'mode']) choiceTest('every choice open rechecks hard links and POSIX permissions: ' + fault, {
  skip: process.platform === 'win32' && fault === 'mode' ? 'POSIX choice file permissions' : false,
}, async runFixture => runFixture(async ({ settings, choice, root, saveChoice }) => {
  const session = (await openUsageLog(settings)).session('client', 'unknown');
  assert.equal((await session.admit(true)).logging, true);
  await saveChoice();
  let reads = 0;
  settings.testHooks.open = async (pathname, ...args) => {
    if (pathname !== choice) return open(pathname, ...args);
    // The path was safe at the initial inspection; change it at the open boundary.
    if (fault === 'links') await link(choice, join(root, 'linked.json')); else await chmod(choice, 0o644);
    const file = await open(pathname, ...args), read = file.readFile.bind(file);
    file.readFile = (...values) => { reads++; return read(...values); };
    return file;
  };
  assert.equal((await session.admit(true)).logging, true); assert.equal(reads, 0);
  if (fault === 'links') await rm(join(root, 'linked.json')); else await chmod(choice, 0o600);
  settings.testHooks.open = async (pathname, ...args) => {
    const file = await open(pathname, ...args);
    if (pathname === choice) {
      const read = file.readFile.bind(file);
      file.readFile = (...values) => { reads++; return read(...values); };
    }
    return file;
  };
  assert.equal((await session.admit(true)).logging, false); assert.equal(reads, 1);
  if (fault === 'links') await link(choice, join(root, 'linked.json')); else await chmod(choice, 0o644);
  assert.equal((await session.admit(true)).logging, false); assert.equal(reads, 1);
  if (fault === 'links') await rm(join(root, 'linked.json')); else await chmod(choice, 0o600);
  assert.equal((await session.admit(true)).logging, false); assert.equal(reads, 2);
}));

storeTest('concurrent resumes cannot turn a successful resume back into a stop', async () => fixture(async ({ settings, saveChoice, rows }) => {
  await saveChoice();
  const log = await openUsageLog(settings), a = log.session('client', 'fabricated-client'), b = log.session('client', 'unknown');
  await a.admit(true); await b.admit(true);
  const results = await Promise.all([a.continueWithLog(), b.continueWithLog()]);
  assert.deepEqual(results.map(result => result.status), ['resumed', 'already']);
  assert.equal((await a.admit(true)).logging, true);
  assert.equal((await b.settle(facts, [], true)).kind, 'recorded');
  assert.equal((await rows()).filter(row => row.kind === 'connection.open').length, 2);
}));

storeTest('a synced resume open is not duplicated after a failed choice removal', async () => fixture(async ({ settings, choice, saveChoice, rows }) => {
  await saveChoice();
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  await session.admit(true);
  settings.check = async folder => { if (folder === settings.stateDirectory) throw new Error('fabricated removal refusal'); };
  assert.equal((await session.continueWithLog()).status, 'stopped');
  assert.equal((await rows()).filter(row => row.kind === 'connection.open').length, 1);
  assert.ok(await readFile(choice));
  settings.check = async () => {};
  assert.equal((await session.continueWithoutLog('yes')).status, 'continued');
  assert.equal((await session.continueWithLog()).status, 'resumed');
  assert.equal((await rows()).filter(row => row.kind === 'connection.open').length, 1);
}));

storeTest('close writes nothing while off even when maintenance has prepared the store', async () => fixture(async ({ settings, saveChoice, rows }) => {
  const first = (await openUsageLog(settings)).session('client', 'fabricated-client');
  await first.settle(facts, [], true);
  await saveChoice();
  const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
  await session.admit(true); await log.maintain(true);
  assert.equal(log.state, 'unchecked');
  const before = await rows();
  await session.close('closed');
  assert.deepEqual(await rows(), before);
}));

storeTest('repeated off choices are already continued and never rewrite the choice', async () => fixture(async ({ settings, choice, stop }) => {
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  await stop(session); await session.continueWithoutLog('yes');
  const before = await lstat(choice, { bigint: true }), io = [];
  settings.testHooks.io = (...value) => io.push(value);
  assert.deepEqual(await session.continueWithoutLog('yes'), { status: 'already', blocks: [] });
  assert.deepEqual(io, []);
  const after = await lstat(choice, { bigint: true });
  assert.equal(after.ino, before.ino); assert.equal(after.mtimeNs, before.mtimeNs);
}));

storeTest('a symbolic link in the state path refuses choice persistence without following it', async () => fixture(async ({ settings, root, choice, stop }) => {
  const target = join(root, 'foreign-state'); await mkdir(target, { mode: 0o700 });
  await symlink(target, settings.stateDirectory, process.platform === 'win32' ? 'junction' : 'dir');
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  await stop(session);
  assert.equal((await session.continueWithoutLog('yes')).persisted, false);
  assert.deepEqual(await readdir(target), []);
  await assert.rejects(readFile(choice), { code: 'ENOENT' });
}));

test('disabled admission preserves an unsafe choice and never touches its target', async () => fixture(async ({ settings, root, choice, off }) => {
  await mkdir(settings.stateDirectory, { mode: 0o700 });
  const target = join(root, 'foreign.json'); await writeFile(target, off, { mode: 0o600 });
  await symlink(target, choice); settings.enabled = false;
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  assert.deepEqual(await session.admit(true), { kind: 'run', logging: false });
  assert.equal(await readFile(target, 'utf8'), off);
  assert.equal((await lstat(choice)).isSymbolicLink(), true);
  assert.deepEqual((await readdir(root)).sort(), ['foreign.json', 'state']);
}));

storeTest('a replaced state directory cannot publish a substituted temporary', async () => fixture(async ({ settings, root, choice, stop }) => {
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  await stop(session);
  let temporary;
  settings.testHooks.sync = async (file, pathname) => {
    await file.sync();
    if (pathname.startsWith(settings.stateDirectory)) {
      temporary = join(settings.stateDirectory, basename(pathname));
      await rename(settings.stateDirectory, join(root, 'moved-state'));
      await mkdir(settings.stateDirectory, { mode: 0o700 });
      await writeFile(temporary, 'fabricated foreign temporary', { mode: 0o600 });
    }
  };
  assert.equal((await session.continueWithoutLog('yes')).persisted, false);
  assert.equal(await readFile(temporary, 'utf8'), 'fabricated foreign temporary');
  await assert.rejects(readFile(choice), { code: 'ENOENT' });
}));

storeTest('resume drains the underlying expired choice writer before starting its lock budget', async () => fixture(async ({ settings, choice, stop }) => {
  settings.lockWaitMs = 500;
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  await stop(session);
  const entered = deferred(), held = deferred();
  settings.testHooks.sync = async (file, pathname) => {
    if (pathname.startsWith(settings.stateDirectory)) { entered.resolve(); await held.promise; }
    await file.sync();
  };
  const choosing = session.continueWithoutLog('yes');
  await Promise.race([entered.promise, choosing.then(() => assert.fail('choice did not reach its held sync'))]);
  assert.equal((await choosing).persisted, false);
  let resumed = false;
  const resuming = session.continueWithLog(); resuming.then(() => { resumed = true; });
  try { await pause(600); assert.equal(resumed, false); }
  finally { held.resolve(); }
  assert.equal((await resuming).status, 'resumed');
  await assert.rejects(readFile(choice), { code: 'ENOENT' });
}));

test('disabled admission preserves the choice without permission to log', async () => fixture(async ({ settings, root, choice, off, saveChoice }) => {
  await saveChoice(); settings.enabled = false; settings.permission = async () => 'pending';
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  assert.deepEqual(await session.admit(true), { kind: 'run', logging: false });
  assert.equal(await readFile(choice, 'utf8'), off);
  assert.deepEqual(await readdir(root), ['state']);
}));

storeTest('the failed settle itself makes the explicit choice available before another admission', async () => fixture(async ({ settings }) => {
  settings.testHooks.sync = async () => { throw new Error('fabricated sync failure'); };
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  assert.equal((await session.settle(facts, [], true)).kind, 'cannot-write');
  delete settings.testHooks.sync;
  assert.equal((await session.continueWithoutLog('yes')).status, 'continued');
}));

storeTest('a first-admission preparation failure makes the explicit choice available', async () => fixture(async ({ settings, choice }) => {
  settings.prepare = async () => { throw new Error('fabricated preparation failure'); };
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  assert.equal((await session.admit(true)).kind, 'stop');
  assert.equal((await session.continueWithoutLog('yes')).persisted, true);
  assert.ok(await readFile(choice));
}));

storeTest('a late initial choice read cannot overwrite the explicit in-memory off choice', async () => fixture(async ({ settings, choice, saveChoice }) => {
  await saveChoice('{');
  const entered = deferred(), held = deferred();
  let intercepted = false, otherRead = false;
  settings.testHooks.open = async (pathname, ...args) => {
    if (pathname === choice && !intercepted) {
      intercepted = true; entered.resolve(); await held.promise;
      throw Object.assign(new Error('fabricated absent choice'), { code: 'ENOENT' });
    }
    if (pathname === choice && !otherRead) {
      otherRead = true;
      throw Object.assign(new Error('fabricated absent choice'), { code: 'ENOENT' });
    }
    return open(pathname, ...args);
  };
  const log = await openUsageLog(settings), a = log.session('client', 'fabricated-client');
  const admitting = a.admit(true);
  await entered.promise;
  const b = log.session('client', 'unknown');
  settings.permission = async () => { throw new Error('fabricated permission failure'); };
  assert.equal((await b.admit(true)).kind, 'stop');
  settings.permission = async () => 'confirmed';
  try { assert.equal((await b.continueWithoutLog('yes')).persisted, true); }
  finally { held.resolve(); }
  assert.deepEqual(await admitting, { kind: 'run', logging: false, blocks: [settings.texts.offByChoice], action: { tool: usageChoiceTool('xx'), action: 'continue_with_log' } });
  assert.deepEqual(await a.admit(true), { kind: 'run', logging: false });
}));

async function offDuringResume(runFixture, delayed = false) {
  return runFixture(async ({ settings, saveChoice }) => {
    settings.lockWaitMs = 10000;
    const checkDelay = delayed ? delayNextClaim(settings) : () => {};
    await saveChoice();
    const log = await openUsageLog(settings), a = log.session('client', 'fabricated-client'), b = log.session('client', 'unknown');
    await a.admit(true); await b.admit(false);
    const entered = deferred(), held = deferred();
    settings.testHooks.sync = async (file, pathname) => {
      if (isSegment(pathname)) { entered.resolve(); await held.promise; }
      await file.sync();
    };
    const resuming = a.continueWithLog();
    await Promise.race([entered.promise, resuming.then(() => assert.fail('resume did not reach its held sync'))]);
    let choosing;
    try {
      assert.equal((await b.continueWithLog()).status, 'stopped');
      choosing = b.continueWithoutLog('yes');
    } finally { held.resolve(); }
    assert.equal((await choosing).status, 'continued');
    assert.equal((await resuming).status, 'stopped');
    assert.deepEqual(await a.admit(true), { kind: 'run', logging: false });
    assert.deepEqual(await b.admit(true), { kind: 'run', logging: false, blocks: [settings.texts.offByChoice], action: { tool: usageChoiceTool('xx'), action: 'continue_with_log' } });
    await drainChoiceWriter(a);
    checkDelay();
  });
}

choiceTest('a later explicit off choice wins over an older held resume', { timeout: 30000 },
  runFixture => offDuringResume(runFixture));
choiceTest('delay: a later off choice survives a slow resume claim', { timeout: 30000 },
  runFixture => offDuringResume(runFixture, true));

async function offDuringPreparation(runFixture, delayed = false) {
  return runFixture(async ({ settings, folders }) => {
    settings.lockWaitMs = 10000;
    const checkDelay = delayed ? delayNextClaim(settings) : () => {};
    const entered = deferred(), held = deferred();
    settings.prepare = async () => { entered.resolve(); await held.promise; };
    const log = await openUsageLog(settings), a = log.session('client', 'fabricated-client');
    const admitting = a.admit(true);
    await Promise.race([entered.promise, admitting.then(() => assert.fail('admission did not reach its held preparation'))]);
    const b = log.session('client', 'unknown');
    settings.permission = async () => { throw new Error('fabricated permission failure'); };
    assert.equal((await b.admit(true)).kind, 'stop');
    settings.permission = async () => 'confirmed';
    let choosing;
    try { choosing = b.continueWithoutLog('yes'); }
    finally { held.resolve(); }
    assert.equal((await choosing).status, 'continued');
    assert.deepEqual(await admitting, { kind: 'run', logging: false, blocks: [settings.texts.offByChoice], action: { tool: usageChoiceTool('xx'), action: 'continue_with_log' } });
    await assert.rejects(readFile(join(folders.parent, '.usage-log-store')), { code: 'ENOENT' });
    await drainChoiceWriter(a);
    checkDelay();
  });
}

choiceTest('an admission awaiting preparation cannot turn logging on after an explicit off choice', { timeout: 30000 },
  runFixture => offDuringPreparation(runFixture));
choiceTest('delay: an off choice survives a slow preparation claim', { timeout: 30000 },
  runFixture => offDuringPreparation(runFixture, true));

for (const gate of ['disabled', 'permission']) test(`resume refuses to write while ${gate} prevents logging`, async () => fixture(async ({ settings, choice, saveChoice, rows }) => {
  await saveChoice();
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  await session.admit(true);
  if (gate === 'disabled') settings.enabled = false;
  else settings.permission = async () => 'pending';
  assert.equal((await session.continueWithLog()).status, gate === 'disabled' ? 'already' : 'stopped');
  assert.ok(await readFile(choice)); assert.deepEqual(await rows(), []);
}));

test('an existing off choice does not become a stop when permission later throws', async () => fixture(async ({ settings, saveChoice }) => {
  await saveChoice();
  const session = (await openUsageLog(settings)).session('client', 'fabricated-client');
  assert.deepEqual(await session.admit(true), { kind: 'run', logging: false, blocks: [settings.texts.offByChoice], action: { tool: usageChoiceTool('xx'), action: 'continue_with_log' } });
  settings.permission = async () => { throw new Error('fabricated later permission failure'); };
  assert.deepEqual(await session.admit(true), { kind: 'run', logging: false });
}));

storeTest('F7: an older preparation completing cannot clear a concurrent stop', async () => fixture(async ({ settings }) => {
  const entered = deferred(), held = deferred();
  settings.prepare = async () => { entered.resolve(); await held.promise; };
  const log = await openUsageLog(settings), a = log.session('client', 'fabricated-client');
  const admitting = a.admit(true);
  await Promise.race([entered.promise, admitting.then(() => assert.fail('admission did not reach its held preparation'))]);
  const b = log.session('client', 'unknown');
  settings.permission = async () => { throw new Error('fabricated permission failure'); };
  assert.equal((await b.admit(true)).kind, 'stop');
  settings.permission = async () => 'confirmed'; held.resolve();
  assert.equal((await admitting).kind, 'stop');
  assert.equal((await b.admit(true)).kind, 'stop');
}));

storeTest('F7: an older successful settle cannot clear a concurrent stop', async () => fixture(async ({ settings }) => {
  const entered = deferred(), held = deferred();
  settings.testHooks.sync = async (file, pathname) => {
    if (isSegment(pathname)) { entered.resolve(); await held.promise; }
    await file.sync();
  };
  const log = await openUsageLog(settings), a = log.session('client', 'fabricated-client');
  const settling = a.settle(facts, [], true);
  await Promise.race([entered.promise, settling.then(() => assert.fail('settle did not reach its held sync'))]);
  const b = log.session('client', 'unknown');
  settings.permission = async () => { throw new Error('fabricated permission failure'); };
  assert.equal((await b.admit(true)).kind, 'stop');
  settings.permission = async () => 'confirmed'; held.resolve();
  assert.equal((await settling).kind, 'recorded');
  assert.equal((await b.admit(true)).kind, 'stop');
}));

for (const method of ['continueWithoutLog', 'stopLog']) for (const phase of ['lock wait', 'writable open', 'last write check', 'last identity check']) {
  storeTest((method === 'stopLog' ? 'stopLog: ' : '') + 'X2: choosing off before the row write returns not-logged during ' + phase, async () => fixture(async ({ settings, folders, choice, off, rows }) => {
    // This row measures cancellation, so let publication finish within the longer budget.
    settings.lockWaitMs = 10000;
    const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
    assert.equal((await session.admit(true)).logging, true);
    const entered = deferred(), held = deferred();
    let intercepted = false, opened = false, inspections = 0, writes = 0, release;
    if (phase === 'lock wait') release = await createUsageLock(settings).acquire();
    settings.testHooks.lockStep = async step => { if (phase === 'lock wait' && step === 'contended') entered.resolve(); };
    settings.testHooks.open = async (pathname, flags, ...args) => {
      if (isSegment(pathname) && (flags & 3) === 2) {
        const file = await open(pathname, flags, ...args);
        opened = true;
        if (phase === 'writable open') { entered.resolve(); await held.promise; }
        return file;
      }
      return open(pathname, flags, ...args);
    };
    settings.check = async () => {
      if (phase === 'last write check' && opened && !intercepted) {
        intercepted = true; entered.resolve(); await held.promise;
      }
    };
    settings.testHooks.inspect = async pathname => {
      const stat = await lstat(pathname, { bigint: true });
      if (phase === 'last identity check' && opened && isSegment(pathname) && ++inspections === 3) {
        entered.resolve(); await held.promise;
      }
      return stat;
    };
    settings.testHooks.write = async (file, bytes, position, pathname) => {
      if (isSegment(pathname)) writes++;
      return (await file.write(bytes, 0, bytes.length, position)).bytesWritten;
    };
    const settling = session.settle(facts, [], true);
    let choosing;
    try {
      await Promise.race([entered.promise, settling.then(() => assert.fail('settle did not reach ' + phase))]);
      const other = log.session('client', 'unknown');
      if (method === 'continueWithoutLog') {
        settings.permission = async () => { throw new Error('fabricated independent refusal'); };
        assert.equal((await other.admit(true)).kind, 'stop');
        delete settings.permission;
      }
      choosing = other[method]('yes');
      assert.equal((await session.admit(true)).logging, false);
      assert.deepEqual(await Promise.race([settling, pause(300).then(() => 'still waiting')]),
        { kind: 'not-logged', blocks: [] });
    } finally {
      held.resolve();
      if (release) await release();
      await settling;
      if (choosing) await choosing;
      await log.status();
    }
    assert.deepEqual(await settling, { kind: 'not-logged', blocks: [] });
    assert.deepEqual(await choosing, { status: 'continued', persisted: true, blocks: [] });
    assert.equal(await readFile(choice, 'utf8'), off);
    assert.deepEqual(await readdir(settings.stateDirectory), ['usage-choice.json']);
    const status = await log.status();
    assert.equal(status.choice, 'off');
    assert.notEqual(status.writable, 'no');
    assert.equal(log.state, 'unchecked');
    assert.equal(writes, 0);
    assert.deepEqual(await rows(), []);
    assert.deepEqual((await readdir(folders.parent)).filter(isSegment), []);
    assert.equal((await session.admit(true)).logging, false);
    assert.deepEqual(await session.settle(facts, [], true), { kind: 'not-logged', blocks: [] });
  }));
}

for (const change of ['non-empty segment', 'replacement after close', 'fresh service check', 'service refusal']) {
  storeTest('Y3: cancelled empty-segment cleanup respects ' + change, async () => fixture(async ({ settings, folders }) => {
    settings.lockWaitMs = 10000;
    const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
    const entered = deferred(), held = deferred();
    let target, closed = false, checked = false, removed = 0, replacement, other;
    settings.check = async folder => {
      if (closed && folder === folders.parent) {
        checked = true;
        if (change === 'service refusal') throw new Error('fabricated cleanup refusal');
      }
    };
    settings.testHooks.io = (operation, pathname) => {
      if (operation === 'unlink' && pathname === target) { assert.equal(checked, true); removed++; }
    };
    settings.testHooks.open = async (pathname, flags, ...args) => {
      const file = await open(pathname, flags, ...args);
      if (isSegment(pathname) && (flags & 3) === 2 && !target) {
        target = pathname;
        if (change === 'non-empty segment') await file.writeFile('fabricated retained bytes');
        const close = file.close.bind(file);
        file.close = async () => {
          await close(); closed = true; checked = false;
          if (change === 'replacement after close') {
            await rename(pathname, pathname + '.fabricated');
            await writeFile(pathname, '', { mode: 0o600 });
            replacement = await lstat(pathname, { bigint: true });
          }
        };
        entered.resolve(); await held.promise;
      }
      return file;
    };
    const settling = session.settle(facts, [], true);
    let choosing;
    try {
      await Promise.race([entered.promise, settling.then(() => assert.fail('did not reach the held open'))]);
      other = log.session('client', 'unknown');
      settings.permission = async () => { throw new Error('fabricated independent refusal'); };
      assert.equal((await other.admit(true)).kind, 'stop'); delete settings.permission;
      choosing = other.continueWithoutLog('yes');
    } finally { held.resolve(); await settling; if (choosing) await choosing; await log.status(); }
    assert.deepEqual(await settling, { kind: 'not-logged', blocks: [] });
    assert.equal((await choosing).status, 'continued');
    assert.equal(log.state, 'unchecked');
    if (change === 'fresh service check') {
      assert.equal(removed, 1);
      await assert.rejects(lstat(target), { code: 'ENOENT' });
    } else {
      assert.equal(removed, 0);
      assert.equal(await readFile(target, 'utf8'), change === 'non-empty segment' ? 'fabricated retained bytes' : '');
      if (replacement) assert.equal((await lstat(target, { bigint: true })).ino, replacement.ino);
    }
    // These guards may refuse publication. Drain it after checking the protected files.
    delete settings.check; delete settings.testHooks.open; delete settings.testHooks.io;
    await drainChoiceWriter(other);
  }));
}

for (const method of ['continueWithoutLog', 'stopLog']) for (const failure of ['none', 'write', 'sync']) {
  storeTest((method === 'stopLog' ? 'stopLog: ' : '') + 'X2: choosing off during the row write keeps its actual result: ' + failure, async () => fixture(async ({ settings, folders, rows }) => {
    settings.lockWaitMs = 10000;
    const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
    const entered = deferred(), held = deferred();
    settings.testHooks.write = async (file, bytes, position, pathname) => {
      if (isSegment(pathname)) {
        entered.resolve(); await held.promise;
        if (failure === 'write') throw new Error('fabricated write failure after choice');
      }
      return (await file.write(bytes, 0, bytes.length, position)).bytesWritten;
    };
    settings.testHooks.sync = async (file, pathname) => {
      if (isSegment(pathname) && failure === 'sync') throw new Error('fabricated sync failure after choice');
      await file.sync();
    };
    const settling = session.settle(facts, [], true);
    let choosing;
    try {
      await Promise.race([entered.promise, settling.then(() => assert.fail('settle did not reach its row write'))]);
      const other = log.session('client', 'unknown');
      if (method === 'continueWithoutLog') {
        settings.permission = async () => { throw new Error('fabricated independent refusal'); };
        assert.equal((await other.admit(true)).kind, 'stop');
        delete settings.permission;
      }
      choosing = other[method]('yes');
    } finally { held.resolve(); }
    const result = await settling;
    assert.deepEqual(await choosing, { status: 'continued', persisted: true, blocks: [] });
    const status = await log.status();
    assert.equal(status.choice, 'off');
    if (failure === 'none') {
      assert.deepEqual(result, { kind: 'recorded', blocks: [settings.texts.start] });
      assert.notEqual(status.writable, 'no');
      assert.equal(log.state, 'unchecked');
      assert.deepEqual((await rows()).map(row => row.kind), ['connection.open', 'call']);
      await assert.rejects(readFile(join(folders.parent, '.usage-reminder.json')), { code: 'ENOENT' });
    } else {
      assert.deepEqual(result, { kind: 'cannot-write', blocks: [settings.texts.stop] });
      assert.equal(status.writable, 'no');
      assert.deepEqual(await rows(), []);
    }
    assert.equal((await session.admit(true)).logging, false);
    assert.deepEqual(await session.settle(facts, [], true), { kind: 'not-logged', blocks: [] });
  }));
}

for (const expired of [false, true]) {
  storeTest('X4: an already-open resume has no segment write with expiry ' + expired, async () => fixture(async ({ settings, folders, choice, rows, stop }) => {
    let time = settings.now();
    settings.now = () => time;
    const log = await openUsageLog(settings), session = log.session('client', 'fabricated-client');
    assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
    await stop(session);
    assert.equal((await session.continueWithoutLog('yes')).persisted, true);
    if (expired) { time += 31 * 86400_000; await log.maintain(true); }
    const before = (await readdir(folders.parent)).filter(isSegment);
    const snapshots = await Promise.all(before.map(name => readFile(join(folders.parent, name))));
    const operations = [];
    settings.testHooks.io = (operation, pathname) => {
      if (isSegment(pathname) && ['write', 'sync'].includes(operation)) operations.push(operation);
    };
    settings.testHooks.open = async (pathname, flags, ...args) => {
      if (isSegment(pathname) && (flags & 3) === 2) operations.push('writable');
      return open(pathname, flags, ...args);
    };
    assert.equal((await session.continueWithLog()).status, 'resumed');
    await assert.rejects(readFile(choice), { code: 'ENOENT' });
    assert.deepEqual((await readdir(folders.parent)).filter(isSegment), before);
    assert.deepEqual(operations, []);
    for (let i = 0; i < before.length; i++) assert.deepEqual(await readFile(join(folders.parent, before[i])), snapshots[i]);
    if (expired) assert.deepEqual(before, []);
    delete settings.testHooks.io; delete settings.testHooks.open;
    assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
    assert.deepEqual((await rows()).map(row => row.kind),
      expired ? ['call'] : ['connection.open', 'call', 'call']);
  }));
}
