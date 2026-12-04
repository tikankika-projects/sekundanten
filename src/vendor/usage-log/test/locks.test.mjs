import { spawnSync as probeSpawn } from 'node:child_process';
import { constants as probeFlags } from 'node:fs';
import { open as probeOpen } from 'node:fs/promises';
import { createServer as probeServer, createConnection as probeConnection } from 'node:net';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import childProcesses from 'node:child_process';
import { EventEmitter } from 'node:events';
import { constants } from 'node:fs';
import filesystem from 'node:fs/promises';
import { chmod, link, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createConnection, createServer, Server } from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createUsageLock, createUsageRows, familyTexts, openUsageLog, resolveUsageFolders, UsageLogError } from '../src/usage-log.ts';

const childProbeTimeoutMs = 10000;
const storeNeeds = process.platform === 'win32' ? ['an exclusive file lock'] : ['a Unix socket'];
const nativeNeeds = process.platform === 'darwin' ? ['a child process', 'an exclusive file lock'] : storeNeeds;
const facilities = await probeFacilities([...new Set([...storeNeeds, ...nativeNeeds, ...(process.platform === 'win32' ? [] : ['a child process', 'a Unix socket'])])]);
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
const socketTest = (...args) => facilityTest(['a Unix socket'], ...args);
const processSocketTest = (...args) => facilityTest(['a child process', 'a Unix socket'], ...args);
const modelSocketOptions = { skip: process.platform === 'win32' ? 'The pathname socket backend requires POSIX' : false, timeout: 30000 };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function delayClaim(settings) {
  const previous = settings.testHooks.lockStep;
  let delayed = false;
  settings.testHooks.lockStep = async (...args) => {
    await previous?.(...args);
    if (args[0] === 'claim' && !delayed) { delayed = true; await pause(1500); }
  };
  return () => assert.equal(delayed, true, 'the uncontended claim reached its delay');
}

facilityTest(['a child process'], 'delay: a capability probe waits for a slow child', { timeout: 30000 }, async t => {
  const launch = childProcesses.spawnSync;
  t.mock.method(childProcesses, 'spawnSync', (executable, _args, options) =>
    launch(executable, ['-e', 'setTimeout(() => {}, 1500)'], options));
  syncBuiltinESMExports();
  try { assert.deepEqual(await probeFacilities(['a child process']), {}); }
  finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});

for (const [label, need] of [['Q1', 'a child process'], ['Q2a', 'a Unix socket'], ['Q2b', 'an exclusive file lock']]) {
  test(label + ': refusal of ' + need + ' fails with the exact diagnostic', () => {
    let ran = false, skipped = false;
    const wrapped = withFacilities([need], () => { ran = true; }, { [need]: { code: 'EPERM' } });
    assert.throws(() => wrapped({ skip: () => { skipped = true; } }), {
      name: 'Error', message: 'This test needs ' + need + ', and this environment refused it (EPERM). Run it outside the sandbox.',
    });
    assert.equal(ran, false); assert.equal(skipped, false);
  });
}

test('Q2c: a refused facility without an error code says no code', () => {
  assert.throws(() => withFacilities(['a Unix socket'], () => assert.fail('refused body ran'), { 'a Unix socket': {} })({}), {
    name: 'Error', message: 'This test needs a Unix socket, and this environment refused it (no code). Run it outside the sandbox.',
  });
});

test('Q3: a granted probe leaves the body, arguments and result unchanged', () => {
  const context = {}, result = {}; let calls = 0;
  const wrapped = withFacilities(['a child process', 'a Unix socket', 'an exclusive file lock'], value => {
    assert.equal(value, context); calls++; return result;
  }, {});
  assert.equal(wrapped(context), result); assert.equal(calls, 1);
});

function acceptedSocketProbe(pathname) {
  return new Promise(resolve => {
    const peer = createConnection(pathname);
    let code;
    peer.setTimeout(1000, () => { code = 'ETIMEDOUT'; peer.destroy(); });
    peer.once('error', error => { code = error.code ?? 'UNKNOWN'; });
    // The fixture listener closes after accepting, before another probe can queue.
    peer.once('close', () => resolve(code));
  });
}

async function fixture(run, overrides = {}) {
  // A short /tmp root keeps POSIX pathname sockets within their byte limits.
  const root = await realpath(await mkdtemp(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'ul-')));
  const settings = {
    serviceName: 'Fabricated Service', serviceVersion: '1.0.0', enabled: true, explicit: true,
    toolSuffix: 'xx', usageFolderName: 'fabricated-service', tools: ['inspect'], writingTools: [],
    documentKinds: [], clients: [], outcomes: ['ok'], codes: ['OK'], fallbackCode: 'OK',
    stateDirectory: join(root, 'state'), logDirectory: join(root, 'logs'), sharing: 'process-safe',
    texts: familyTexts('Fabricated Service'), lockWaitMs: 10000, testHooks: { platform: process.platform, lockPlatform: process.platform === 'win32' ? 'win32' : 'linux' }, ...overrides,
  };
  if (process.platform === 'darwin' && settings.testHooks.lockPlatform === 'linux') settings.testHooks.lockConnect = acceptedSocketProbe;
  try { await run(settings, resolveUsageFolders(settings), root); }
  finally { await rm(root, { recursive: true, force: true }); }
}
const lockError = error => error instanceof UsageLogError && error.code === 'USAGE_LOCK_UNAVAILABLE';

const permissionError = () => Object.assign(new Error('fabricated operation refusal'), { code: 'EPERM' });

// Private files represent listener nodes for protocol tests that need no socket facility.
async function withSocketFiles(t, settings, run, closeCode) {
  const listeners = new Map(), inspect = settings.testHooks.inspect, remove = filesystem.unlink;
  t.mock.method(Server.prototype, 'listen', function (pathname, callback) {
    listeners.set(this, pathname);
    void writeFile(pathname, '', { mode: 0o600 }).then(callback, error => this.emit('error', error));
    return this;
  });
  t.mock.getter(Server.prototype, 'listening', function () { return listeners.has(this); });
  t.mock.method(Server.prototype, 'close', function (callback) {
    const pathname = listeners.get(this); listeners.delete(this);
    void remove(pathname).catch(error => { if (error.code !== 'ENOENT') throw error; }).then(
      () => callback(closeCode ? Object.assign(new Error('fabricated close refusal'), { code: closeCode }) : undefined), callback);
    return this;
  });
  settings.testHooks.inspect = async pathname => {
    const stat = await (inspect ? inspect(pathname) : lstat(pathname, { bigint: true }));
    if (/[/\\]s-[0-9a-f]{16}$/.test(pathname)) { stat.isSocket = () => true; stat.isFile = () => false; }
    return stat;
  };
  try { await run(); }
  finally { settings.testHooks.inspect = inspect; t.mock.restoreAll(); syncBuiltinESMExports(); }
}

function refuseFilesystem(t, operation, matches) {
  const original = filesystem[operation]; let attempts = 0;
  t.mock.method(filesystem, operation, async (...args) => {
    if (matches(...args)) { attempts++; throw permissionError(); }
    return original(...args);
  });
  syncBuiltinESMExports();
  return () => attempts;
}

test('P3: Windows second-open EPERM cannot prove exclusion or record rows', async () => {
  await fixture(async (settings, folders) => {
    let opens = 0, closed = false;
    settings.testHooks = { platform: 'win32', lockPlatform: 'win32', open: async (pathname, flags, ...args) => {
      if (pathname !== join(folders.parent, '.usage.lock')) return open(pathname, flags, ...args);
      if (++opens === 2) throw permissionError();
      const file = await open(pathname, constants.O_RDWR | constants.O_CREAT, ...args), close = file.close.bind(file);
      file.close = async () => { await close(); closed = true; };
      return file;
    } };
    const log = await openUsageLog(settings), session = log.session('client', 'unknown');
    assert.deepEqual(await session.settle({ tool: 'inspect', outcome: 'ok', code: 'OK', durationMs: 1, resultBytes: 1 }, [], true),
      { kind: 'cannot-write', blocks: [settings.texts.stop] });
    assert.equal(opens, 2); assert.equal(closed, true); assert.equal(log.state, 'unusable');
    assert.deepEqual(await readdir(folders.parent), ['.usage.lock']);
  });
});

for (const backend of ['darwin', 'win32']) {
  test('P4: initial ' + backend + ' lock-open EPERM refuses without a busy retry', async () => {
    await fixture(async (settings, folders) => {
      let opens = 0, contention = 0;
      settings.testHooks = { platform: process.platform, lockPlatform: backend, probe: async () => true,
        open: async pathname => { assert.equal(pathname, join(folders.parent, '.usage.lock')); opens++; throw permissionError(); },
        lockStep: async step => { if (step === 'contended') contention++; } };
      await assert.rejects(createUsageLock(settings).acquire(), lockError);
      assert.equal(opens, 1); assert.equal(contention, 0); assert.deepEqual(await readdir(folders.parent), []);
    });
  });
}

async function unexpectedConnect(t, code, delayed = false) {
  return fixture(async (settings, folders) => withSocketFiles(t, settings, async () => {
    const holder = await createUsageLock(settings).acquire(), fixed = join(folders.parent, '.usage-lock.d');
    const [name] = await readdir(fixed), before = await lstat(join(fixed, name), { bigint: true });
    let attempts = 0;
    settings.testHooks.lockConnect = async () => { attempts++; return code; };
    const checkDelay = delayed ? delayClaim(settings) : () => {};
    try {
      await assert.rejects(createUsageLock(settings).acquire(), lockError);
      assert.equal(attempts, 1, 'an unknown failure must not be classified as a busy listener');
      assert.equal((await lstat(join(fixed, name), { bigint: true })).ino, before.ino);
      await holder.verify();
    } finally { await holder(); }
    checkDelay();
  }));
}

for (const code of ['EPERM', 'EIO', 'EACCES', 'UNKNOWN', 'ETIMEDOUT']) {
  test('P9: an unexpected fixed-socket connect ' + code + ' refuses without another busy retry', modelSocketOptions,
    t => unexpectedConnect(t, code));
}
test('delay: P9 reaches the connect refusal after a slow claim', modelSocketOptions,
  t => unexpectedConnect(t, 'EPERM', true));

async function retryBusyHolder(t, delayed = false) {
  return fixture(async (settings, folders) => withSocketFiles(t, settings, async () => {
    const checkDelay = delayed ? delayClaim(settings) : () => {};
    const holder = await createUsageLock(settings).acquire(), fixed = join(folders.parent, '.usage-lock.d');
    const [name] = await readdir(fixed), socket = join(fixed, name), before = await lstat(socket, { bigint: true });
    let connects = 0, acquired;
    const removed = [];
    const contender = { ...settings, testHooks: { ...settings.testHooks,
      io: (operation, pathname) => { if (operation === 'unlink' && pathname === socket) removed.push(pathname); },
      lockStep: async step => { assert.notEqual(step, 'recover', 'a full backlog is not a dead listener'); },
      lockConnect: async pathname => {
        assert.equal(pathname, socket); connects++;
        await holder.verify();
        assert.equal((await lstat(socket, { bigint: true })).ino, before.ino);
        if (connects === 2) await holder();
        return 'EAGAIN';
      },
    } };
    try {
      acquired = await createUsageLock(contender).acquire();
      assert.equal(connects, 2, 'acquisition retries EAGAIN while the holder remains live');
      await acquired.verify();
    } finally { await acquired?.(); await holder(); }
    assert.deepEqual(removed, [], 'the contender never unlinks the observed holder socket');
    assert.deepEqual(await readdir(fixed), []);
    checkDelay();
  }));
}

test('P9b: EAGAIN retries a live holder until release without recovering its socket', modelSocketOptions,
  t => retryBusyHolder(t));
test('delay: P9b succeeds after a slow uncontended claim', modelSocketOptions,
  t => retryBusyHolder(t, true));

test('P10: a private leftover connect EPERM preserves the leftover and permits an independent claim', {
  skip: process.platform === 'win32' ? 'The pathname socket backend requires POSIX' : false,
}, async t => fixture(async (settings, folders) => {
  const directory = join(folders.parent, '.ul-1111111111111111'), socket = join(directory, 's-1111111111111111');
  await mkdir(directory, { recursive: true, mode: 0o700 }); await writeFile(socket, '', { mode: 0o600 });
  const before = await lstat(socket, { bigint: true }), time = Date.now();
  settings.now = () => time;
  settings.testHooks.inspect = async pathname => {
    const stat = await lstat(pathname, { bigint: true });
    if (pathname === directory) stat.ctimeMs = BigInt(time - 60_001);
    return stat;
  };
  let attempts = 0;
  settings.testHooks.lockConnect = async () => { attempts++; return 'EPERM'; };
  await withSocketFiles(t, settings, async () => {
    const release = await createUsageLock(settings).acquire(); await release();
    assert.equal(attempts, 1); assert.equal((await lstat(socket, { bigint: true })).ino, before.ino);
    assert.deepEqual(await readdir(directory), ['s-1111111111111111']);
  });
}));

test('P11: a claim rename EPERM is a refusal rather than contention', {
  skip: process.platform === 'win32' ? 'The pathname socket backend requires POSIX' : false,
}, async t => fixture(async (settings, folders) => withSocketFiles(t, settings, async () => {
  const attempts = refuseFilesystem(t, 'rename', (_from, to) => to === join(folders.parent, '.usage-lock.d'));
  let contention = 0;
  settings.testHooks.lockStep = async step => { if (step === 'contended') contention++; };
  await assert.rejects(createUsageLock(settings).acquire(), lockError);
  assert.equal(attempts(), 1); assert.equal(contention, 0); assert.deepEqual(await readdir(folders.parent), []);
})));

test('P12: a dead-socket unlink EPERM refuses recovery and preserves its node', {
  skip: process.platform === 'win32' ? 'The pathname socket backend requires POSIX' : false,
}, async t => fixture(async (settings, folders) => withSocketFiles(t, settings, async () => {
  const fixed = join(folders.parent, '.usage-lock.d'), socket = join(fixed, 's-1111111111111111');
  await mkdir(fixed, { recursive: true, mode: 0o700 }); await writeFile(socket, '', { mode: 0o600 });
  const before = await lstat(socket, { bigint: true }), attempts = refuseFilesystem(t, 'unlink', pathname => pathname === socket);
  settings.testHooks.lockConnect = async () => 'ECONNREFUSED';
  await assert.rejects(createUsageLock(settings).acquire(), lockError);
  assert.equal(attempts(), 1); assert.equal((await lstat(socket, { bigint: true })).ino, before.ino);
})));

test('P13: a release unlink EPERM is reported and preserves the socket node', {
  skip: process.platform === 'win32' ? 'The pathname socket backend requires POSIX' : false,
}, async t => fixture(async (settings, folders) => withSocketFiles(t, settings, async () => {
  const release = await createUsageLock(settings).acquire(), fixed = join(folders.parent, '.usage-lock.d');
  const [name] = await readdir(fixed), socket = join(fixed, name), before = await lstat(socket, { bigint: true });
  const attempts = refuseFilesystem(t, 'unlink', pathname => pathname === socket);
  await assert.rejects(release(), { code: 'EPERM' });
  assert.equal(attempts(), 1); assert.equal((await lstat(socket, { bigint: true })).ino, before.ino);
})));

test('P14: a failed claim with rmdir EPERM remains present after refusal', {
  skip: process.platform === 'win32' ? 'The pathname socket backend requires POSIX' : false,
}, async t => fixture(async (settings, folders) => withSocketFiles(t, settings, async () => {
  const attempts = refuseFilesystem(t, 'rmdir', pathname => /[/\\]\.ul-[0-9a-f]{16}$/.test(pathname));
  settings.testHooks.lockStep = async step => { if (step === 'bound') throw new Error('fabricated claim failure'); };
  await assert.rejects(createUsageLock(settings).acquire(), lockError);
  assert.equal(attempts(), 1);
  const names = await readdir(folders.parent);
  assert.equal(names.length, 1); assert.match(names[0], /^\.ul-[0-9a-f]{16}$/);
  assert.deepEqual(await readdir(join(folders.parent, names[0])), []);
})));

for (const code of ['EPERM', 'ERR_SERVER_NOT_RUNNING']) {
  test('P15: listener close handles ' + code + ' narrowly', {
    skip: process.platform === 'win32' ? 'The pathname socket backend requires POSIX' : false,
  }, async t => fixture(async (settings, folders) => withSocketFiles(t, settings, async () => {
    const release = await createUsageLock(settings).acquire();
    if (code === 'EPERM') await assert.rejects(release(), { code });
    else await release();
    assert.deepEqual(await readdir(join(folders.parent, '.usage-lock.d')), []);
  }, code)));
}

// Each unsafe observation names a stat that differs from the real empty fixed folder, so a retry would win.
const linkStat = async root => { await symlink(root, join(root, 'link')); return lstat(join(root, 'link'), { bigint: true }); };
const zeroInode = async (_root, stat) => Object.assign(stat, { ino: 0n });
for (const [label, pass, unsafe] of [
  // Private permission bits, as macOS allows on a link, leave only the kind check to refuse it.
  ['first observation is a symbolic link', 1, async root => Object.assign(await linkStat(root), { mode: 0o120700n })],
  ['first observation has inode zero', 1, zeroInode],
  ['first observation is not private', 1, async root => { await mkdir(join(root, 'open')); await chmod(join(root, 'open'), 0o755); return lstat(join(root, 'open'), { bigint: true }); }],
  ['second observation is a symbolic link', 2, linkStat],
  ['second observation has inode zero', 2, zeroInode],
]) {
  test('P17: an unsafe fixed folder refuses without a retry when its ' + label, {
    skip: process.platform === 'win32' ? 'The pathname socket backend requires POSIX' : false, timeout: 2000,
  }, async t => fixture(async (settings, folders, root) => withSocketFiles(t, settings, async () => {
    const fixed = join(folders.parent, '.usage-lock.d'), inspect = settings.testHooks.inspect;
    await mkdir(fixed, { recursive: true, mode: 0o700 });
    let observations = 0, contention = 0;
    settings.testHooks.lockStep = async step => { if (step === 'contended') contention++; };
    settings.testHooks.inspect = async pathname => {
      const stat = await (inspect ? inspect(pathname) : lstat(pathname, { bigint: true }));
      return pathname === fixed && ++observations === pass ? unsafe(root, stat) : stat;
    };
    await assert.rejects(createUsageLock(settings).acquire(), lockError);
    assert.equal(observations, pass, 'an unsafe observation is not observed again'); assert.equal(contention, 0);
    assert.deepEqual(await readdir(folders.parent), ['.usage-lock.d']); assert.deepEqual(await readdir(fixed), []);
  })));
}

test('P18: a fixed folder replaced on every pass ends at the deadline as contention, leaving no claim', {
  skip: process.platform === 'win32' ? 'The pathname socket backend requires POSIX' : false, timeout: 2000,
}, async t => fixture(async (settings, folders, root) => withSocketFiles(t, settings, async () => {
  const fixed = join(folders.parent, '.usage-lock.d'), inspect = settings.testHooks.inspect;
  await mkdir(fixed, { recursive: true, mode: 0o700 });
  let observations = 0, closed;
  const done = new Promise(resolve => { closed = resolve; });
  settings.testHooks.lockStep = async step => { if (step === 'closed') closed(); };
  settings.testHooks.inspect = async pathname => {
    const stat = await (inspect ? inspect(pathname) : lstat(pathname, { bigint: true }));
    if (pathname === fixed && ++observations % 2 === 1) {
      const fresh = join(root, `fresh-${observations}`);
      await mkdir(fresh, { mode: 0o700 }); await rename(fresh, fixed);
    }
    return stat;
  };
  const started = performance.now();
  await assert.rejects(createUsageLock(settings).acquire(), lockError);
  // Timers may fire a little early; load only lengthens the wait.
  assert.ok(performance.now() - started >= 550, 'the replacement retries until the deadline');
  await done; // The timer refuses first; the claim's own cleanup ends after it.
  assert.ok(observations > 2, 'a safe replacement is observed again');
  assert.deepEqual(await readdir(folders.parent), ['.usage-lock.d']); assert.deepEqual(await readdir(fixed), []);
}), { lockWaitMs: 600 }));

test('P16: a macOS probe child open EPERM never proves exclusion or caches capability', async t => fixture(async (settings, folders) => {
  const exits = [];
  settings.testHooks = { platform: process.platform, lockPlatform: 'darwin', open: (pathname, _flags, ...args) => open(pathname, constants.O_RDWR | constants.O_CREAT, ...args) };
  t.mock.method(childProcesses, 'spawn', (_executable, args) => {
    const child = new EventEmitter(), result = { argv: ['node', args[2], args[3]] };
    child.kill = () => true;
    runInNewContext(args[1], { process: result, require: name => {
      assert.equal(name, 'node:fs');
      return { openSync: () => { throw permissionError(); }, closeSync: () => assert.fail('a refused open has no handle') };
    } });
    exits.push(result.exitCode); queueMicrotask(() => child.emit('close', result.exitCode));
    return child;
  });
  syncBuiltinESMExports();
  try {
    const lock = createUsageLock(settings);
    await assert.rejects(lock.acquire(), lockError); await assert.rejects(lock.acquire(), lockError);
    assert.deepEqual(exits, [2, 2]); assert.deepEqual(await readdir(folders.parent), []);
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
}));

socketTest('K7: Node closes a renamed pathname listener without unlinking the fixed socket', {
  skip: process.platform === 'win32' ? 'Pathname Unix sockets require POSIX' : false,
}, async () => {
  // A short /tmp root keeps POSIX pathname sockets within their byte limits.
  const root = await realpath(await mkdtemp('/tmp/ul-'));
  const claim = join(root, 'claim'), fixed = join(root, 'fixed');
  const server = createServer(peer => peer.destroy());
  try {
    await mkdir(claim, { mode: 0o700 });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(join(claim, 's'), resolve); });
    server.unref();
    await rename(claim, fixed);
    const before = await lstat(join(fixed, 's'), { bigint: true });
    await new Promise((resolve, reject) => {
      const peer = createConnection(join(fixed, 's'));
      peer.once('error', reject); peer.once('connect', () => { peer.destroy(); resolve(); });
    });
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    assert.equal((await lstat(join(fixed, 's'), { bigint: true })).ino, before.ino);
    await new Promise(resolve => {
      const peer = createConnection(join(fixed, 's'));
      peer.once('connect', () => { peer.destroy(); assert.fail('the closed listener accepted a peer'); });
      peer.once('error', error => { assert.equal(error.code, 'ECONNREFUSED'); resolve(); });
    });
  } finally {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
});

nativeTest('L1: macOS proves exclusion with a second process in the store parent', {
  skip: process.platform !== 'darwin' ? 'The real two-process exclusive-open test requires macOS' : false,
}, async () => {
  await fixture(async (settings, folders) => {
    const lock = createUsageLock(settings);
    const release = await lock.acquire();
    try {
      const flags = constants.O_RDWR | constants.O_CREAT | (constants.O_EXLOCK ?? 0x20) | constants.O_NONBLOCK;
      const source = "const fs=require('node:fs');try{const fd=fs.openSync(process.argv[1],Number(process.argv[2]),0o600);fs.closeSync(fd);process.exitCode=1;}catch(e){process.exitCode=['EAGAIN','EWOULDBLOCK'].includes(e.code)?0:2;}";
      const child = spawnSync(process.execPath, ['-e', source, join(folders.parent, '.usage.lock'), String(flags)],
        { timeout: 1000, env: { ...process.env, NODE_OPTIONS: '' } });
      assert.equal(child.status, 0, child.stderr?.toString());
      assert.equal((await readdir(folders.parent)).some(name => name.startsWith('.usage-probe-')), false);
    } finally { await release(); }
    assert.ok((await readdir(folders.parent)).includes('.usage.lock'));
  }, { testHooks: { platform: process.platform, lockPlatform: 'darwin' }, lockWaitMs: 5000 });
});

test('L2: a failed macOS probe refuses instead of selecting another backend', async () => {
  await fixture(async (settings, folders) => {
    let probes = 0;
    settings.testHooks = { platform: process.platform, lockPlatform: 'darwin', probe: async () => { probes++; return false; } };
    const lock = createUsageLock(settings);
    await assert.rejects(lock.acquire(), lockError);
    await assert.rejects(lock.acquire(), lockError);
    assert.equal(probes, 2, 'a failed probe is never retained as capability');
    assert.deepEqual(await readdir(folders.parent), []);
  });
});

nativeTest('L3: Windows checks EBUSY on every acquisition and keeps the lock file', {
  skip: process.platform !== 'win32' ? 'Share-denying native opens are exercised by the Windows workflow' : false,
}, async () => {
  await fixture(async (settings, folders) => {
    const lock = createUsageLock(settings);
    for (let index = 0; index < 2; index++) {
      const release = await lock.acquire();
      try {
        await assert.rejects(open(join(folders.parent, '.usage.lock'), constants.O_RDWR | constants.O_CREAT | 0x10000000), { code: 'EBUSY' });
      } finally { await release(); }
    }
    assert.ok((await readdir(folders.parent)).includes('.usage.lock'));
  }, { testHooks: { platform: process.platform, lockPlatform: 'win32' } });
});

socketTest('K9: explicit Linux ignores an old cooperative lock and preserves its identity', { skip: process.platform === 'win32' ? 'The old Linux claim applies to POSIX socket fixtures' : false }, async () => {
  await fixture(async (settings, folders) => {
    await mkdir(folders.parent, { recursive: true, mode: 0o700 });
    const name = join(folders.parent, '.usage.lock');
    await writeFile(name, 'fabricated-left-token', { mode: 0o600 });
    const before = await lstat(name, { bigint: true });
    const release = await createUsageLock(settings).acquire();
    await release.verify(); await release();
    const after = await lstat(name, { bigint: true });
    assert.equal(after.ino, before.ino); assert.equal(after.ctimeNs, before.ctimeNs);
    assert.equal(await readFile(name, 'utf8'), 'fabricated-left-token');
  });
});

test('L5: Linux without an explicit setting performs no logging I/O', async () => {
  await fixture(async settings => {
    const io = [];
    settings.explicit = false;
    settings.testHooks.lockPlatform = 'linux';
    settings.testHooks.io = (...args) => io.push(args);
    const log = await openUsageLog(settings);
    await log.maintain(true);
    assert.deepEqual(await log.session('client', 'unknown').admit(true), { kind: 'run', logging: false });
    await assert.rejects(createUsageLock(settings).acquire(), lockError);
    assert.deepEqual(io, []);
  });
});

nativeTest('a successful macOS probe is retained across acquisitions', {
  skip: process.platform !== 'darwin' ? 'The retained native capability proof requires macOS' : false,
}, async () => {
  await fixture(async settings => {
    let probes = 0;
    settings.testHooks.io = operation => { if (operation === 'probe') probes++; };
    const lock = createUsageLock(settings);
    await (await lock.acquire())();
    await (await lock.acquire())();
    assert.equal(probes, 1);
  }, { testHooks: { platform: process.platform, lockPlatform: 'darwin' }, lockWaitMs: 5000 });
});

storeTest('a lock manager refuses a changed store parent before creating it', async () => {
  await fixture(async (settings, _folders, root) => {
    const lock = createUsageLock(settings);
    await (await lock.acquire())();
    settings.logDirectory = join(root, 'other-logs');
    await assert.rejects(lock.acquire(), lockError);
    await assert.rejects(readdir(settings.logDirectory), { code: 'ENOENT' });
  });
});

storeTest('a service check cannot redirect marker publication away from the held lock', async () => {
  await fixture(async (settings, _folders, root) => {
    const other = join(root, 'other-logs');
    const parent = join(other, 'usage-log');
    await mkdir(parent, { recursive: true, mode: 0o700 });
    let checks = 0;
    settings.check = async () => { if (++checks === 2) settings.logDirectory = other; };
    await assert.rejects(createUsageLock(settings).withLock(async () => {}));
    assert.deepEqual(await readdir(parent), []);
  });
});

storeTest('a lock manager refuses a replaced parent at the same path', async () => {
  await fixture(async (settings, folders) => {
    const lock = createUsageLock(settings);
    await (await lock.acquire())();
    await rename(folders.parent, join(folders.resolved, 'retired-fabricated-store'));
    await mkdir(folders.parent, { mode: 0o700 });
    await assert.rejects(lock.acquire(), lockError);
    assert.deepEqual(await readdir(folders.parent), []);
  });
});

test('L6: the source spawns only the Node process for the macOS probe', async () => {
  const source = await readFile(new URL('../src/usage-log.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /python/i);
  assert.doesNotMatch(source, /\bprocess\.(?:on|once|addListener)\s*\(/);
  assert.doesNotMatch(source, /execFile|execSync|spawnSync/);
  assert.equal([...source.matchAll(/\bspawn\(/g)].length, 1);
  assert.match(source, /spawn\(process\.execPath,\s*\['-e'/);
  assert.match(source, /NODE_OPTIONS:\s*''/);
});

socketTest('Linux release removes only its own socket and is idempotent', { skip: process.platform === 'win32' ? 'Pathname Unix sockets require POSIX' : false }, async () => {
  await fixture(async (settings, folders) => {
    const lock = createUsageLock(settings), fixed = join(folders.parent, '.usage-lock.d');
    const release = await lock.acquire();
    await release.verify();
    await release(); await release();
    assert.deepEqual(await readdir(fixed), []);
    await assert.rejects(release.verify(), lockError);
    const changed = await lock.acquire(), [name] = await readdir(fixed);
    await rename(join(fixed, name), join(folders.parent, 'fabricated-retired-socket'));
    await writeFile(join(fixed, name), 'fabricated-other-owner', { mode: 0o600 });
    await assert.rejects(changed.verify(), lockError);
    await changed();
    assert.equal(await readFile(join(fixed, name), 'utf8'), 'fabricated-other-owner');
  });
});

socketTest('Z2: repeated server errors after acquisition do not throw and release cleans its socket', {
  skip: process.platform === 'win32' ? 'Pathname Unix sockets require POSIX' : false,
}, async t => {
  const listen = Server.prototype.listen;
  let server;
  t.mock.method(Server.prototype, 'listen', function (...args) { server = this; return listen.apply(this, args); });
  await fixture(async (settings, folders) => {
    const fixed = join(folders.parent, '.usage-lock.d');
    const release = await createUsageLock(settings).acquire();
    assert.ok(server);
    const closed = new Promise(resolve => server.once('close', resolve));
    try {
      const [name] = await readdir(fixed), before = await lstat(join(fixed, name), { bigint: true });
      for (let attempt = 0; attempt < 3; attempt++) {
        assert.doesNotThrow(() => server.emit('error', Object.assign(new Error('fabricated accept failure'), { code: 'EMFILE' })));
      }
      assert.equal(server.listening, true);
      await release.verify();
      assert.deepEqual(await readdir(fixed), [name]);
      assert.equal((await lstat(join(fixed, name), { bigint: true })).ino, before.ino);
    } finally { await release(); await closed; }
    assert.equal(server.listening, false);
    assert.deepEqual(await readdir(fixed), []);
  });
});

test('Z2: listen-time server errors still refuse acquisition and remove the private claim', {
  skip: process.platform === 'win32' ? 'Pathname Unix sockets require POSIX' : false,
}, async t => {
  let server;
  t.mock.method(Server.prototype, 'listen', function () {
    server = this;
    queueMicrotask(() => this.emit('error', Object.assign(new Error('fabricated bind refusal'), { code: 'EADDRINUSE' })));
    return this;
  });
  await fixture(async (settings, folders) => {
    await assert.rejects(createUsageLock(settings).acquire(), lockError);
    assert.ok(server);
    assert.equal(server.listening, false);
    assert.deepEqual(await readdir(folders.parent), []);
  });
});

socketTest('Linux release rechecks its socket after the final service boundary', { skip: process.platform === 'win32' ? 'Pathname Unix sockets require POSIX' : false }, async () => {
  await fixture(async (settings, folders) => {
    const fixed = join(folders.parent, '.usage-lock.d');
    let change = false, name;
    settings.check = async () => {
      if (!change) return;
      change = false;
      [name] = await readdir(fixed);
      await rename(join(fixed, name), join(folders.parent, 'fabricated-retired-socket'));
      await writeFile(join(fixed, name), 'fabricated-new-owner', { mode: 0o600 });
    };
    const release = await createUsageLock(settings).acquire();
    change = true;
    await release();
    assert.equal(await readFile(join(fixed, name), 'utf8'), 'fabricated-new-owner');
  });
});

test('a Windows runtime that permits the second open is refused and closes both handles', async () => {
  await fixture(async settings => {
    const live = new Set();
    settings.testHooks = { platform: process.platform, lockPlatform: 'win32', open: async (name, _flags, mode) => {
      const handle = await open(name, constants.O_RDWR | constants.O_CREAT, mode);
      live.add(handle);
      const close = handle.close.bind(handle);
      handle.close = async () => { live.delete(handle); await close(); };
      return handle;
    } };
    await assert.rejects(createUsageLock(settings).acquire(), lockError);
    assert.equal(live.size, 0);
  });
});

test('unsupported platforms refuse without creating the store', async () => {
  await fixture(async (settings, _folders, root) => {
    settings.testHooks = { platform: process.platform, lockPlatform: 'freebsd' };
    await assert.rejects(createUsageLock(settings).acquire(), lockError);
    assert.deepEqual(await readdir(root), []);
  });
});

test('lock opens refuse a symbolic link, a hard link or broad POSIX permissions', async () => {
  await fixture(async (settings, folders, root) => {
    await mkdir(folders.parent, { recursive: true, mode: 0o700 });
    settings.testHooks.lockPlatform = 'win32';
    const outside = join(root, 'fabricated'), name = join(folders.parent, '.usage.lock');
    await writeFile(outside, 'fabricated', { mode: 0o600 });
    if (process.platform !== 'win32') {
      await symlink(outside, name);
      await assert.rejects(createUsageLock(settings).acquire(), lockError);
      await rm(name);
    }
    await link(outside, name);
    await assert.rejects(createUsageLock(settings).acquire(), lockError);
    await rm(name);
    if (process.platform !== 'win32') {
      await writeFile(name, 'fabricated', { mode: 0o600 });
      await chmod(name, 0o644);
      await assert.rejects(createUsageLock(settings).acquire(), lockError);
    }
    assert.equal(await readFile(outside, 'utf8'), 'fabricated');
  });
});

async function lateHandleClosure(delayed = false) {
  await fixture(async settings => {
    settings.lockWaitMs = 100;
    let unblock, onClosed, closed = false, opened;
    const held = new Promise(resolve => { unblock = resolve; });
    const closedSignal = new Promise(resolve => { onClosed = resolve; });
    settings.testHooks = { platform: process.platform, lockPlatform: 'win32', open: async (name, _flags, mode) => {
      const handle = await open(name, constants.O_RDWR | constants.O_CREAT, mode);
      const close = handle.close.bind(handle);
      handle.close = async () => { if (delayed) await pause(1500); await close(); closed = true; onClosed(); };
      opened = handle;
      await held;
      return handle;
    } };
    const started = performance.now();
    try {
      await assert.rejects(createUsageLock(settings).acquire(), lockError);
      assert.ok(performance.now() - started < 1500);
    } finally { unblock(); }
    try {
      await closedSignal;
      assert.ok(opened);
      assert.equal(closed, true);
    } finally { await closedSignal; }
  });
}

test('a held lock open times out and a late handle is closed', { timeout: 30000 }, () => lateHandleClosure());
test('delay: an expired acquisition waits for a slow handle close', { timeout: 30000 }, () => lateHandleClosure(true));

async function lockedPreparation(settings, folders, delayed = false) {
  const checkDelay = delayed ? delayClaim(settings) : () => {};
  let prepared = 0;
  settings.prepare = async folder => {
    prepared++;
    assert.equal(folder, folders.parent);
    await assert.rejects(createUsageLock(settings).acquire(400), lockError);
    assert.equal((await readdir(folder)).some(name => name.startsWith('usage-')), false);
  };
  const lock = createUsageLock(settings);
  await lock.withLock(async () => {});
  await lock.withLock(async () => {});
  assert.equal(prepared, 1);
  assert.equal(await readFile(join(folders.parent, '.usage-log-store'), 'utf8'), '{"format":1}');
  assert.deepEqual(await readdir(folders.parent), process.platform === 'win32' ? ['.usage-log-store', '.usage.lock'] : ['.usage-lock.d', '.usage-log-store']);
  checkDelay();
}

storeTest('locked preparation publishes exactly the store marker and runs prepare once',
  () => fixture((settings, folders) => lockedPreparation(settings, folders)));
test('lock protocol: delay: preparation succeeds after a slow holder claim', modelSocketOptions,
  t => fixture((settings, folders) => withSocketFiles(t, settings, () => {
    // A listener file is no socket: native Linux connects with ECONNREFUSED, a dead holder, and macOS with ENOTSOCK.
    // The model answers as the holder's live listener does, so the inner acquisition waits out its budget.
    settings.testHooks.lockConnect = async () => undefined;
    return lockedPreparation(settings, folders, true);
  })));

storeTest('prepare runs once for the same store across managers in one process', async () => {
  await fixture(async settings => {
    let prepared = 0;
    settings.prepare = async () => { prepared++; };
    await createUsageLock(settings).withLock(async () => {});
    await createUsageLock(settings).withLock(async () => {});
    assert.equal(prepared, 1);
  });
});

storeTest('an unmarked parent with foreign files is refused and left untouched', async () => {
  await fixture(async (settings, folders) => {
    await mkdir(folders.parent, { recursive: true, mode: 0o700 });
    await writeFile(join(folders.parent, 'foreign.txt'), 'fabricated', { mode: 0o600 });
    await assert.rejects(createUsageLock(settings).withLock(async () => {}));
    assert.deepEqual(await readdir(folders.parent), process.platform === 'win32' ? ['.usage.lock', 'foreign.txt'] : ['.usage-lock.d', 'foreign.txt']);
    assert.equal(await readFile(join(folders.parent, 'foreign.txt'), 'utf8'), 'fabricated');
  });
});

storeTest('A2a: the second service check is after the lock and before payload bytes', async () => {
  await fixture(async (settings, folders) => {
    let checks = 0;
    settings.check = async () => {
      checks++;
      if (checks === 2) {
        assert.ok((await readdir(folders.parent)).includes(process.platform === 'win32' ? '.usage.lock' : '.usage-lock.d'));
        throw Error('fabricated refusal after lock');
      }
    };
    await assert.rejects(createUsageLock(settings).acquire());
    assert.equal((await readdir(folders.parent)).some(name => !['.usage.lock', '.usage-lock.d'].includes(name)), false);
  });
});

storeTest('an invalid existing marker refuses without changing its bytes', async () => {
  await fixture(async (settings, folders) => {
    await mkdir(folders.parent, { recursive: true, mode: 0o700 });
    const name = join(folders.parent, '.usage-log-store');
    await writeFile(name, '{"format":2}', { mode: 0o600 });
    await assert.rejects(createUsageLock(settings).withLock(async () => {}));
    assert.equal(await readFile(name, 'utf8'), '{"format":2}');
  });
});

storeTest('every marker open rechecks link count, ownership and POSIX permissions', async () => {
  await fixture(async (settings, folders, root) => {
    const lock = createUsageLock(settings);
    await lock.withLock(async () => {});
    const name = join(folders.parent, '.usage-log-store');
    const extra = join(root, 'fabricated-marker-link');
    await link(name, extra);
    await assert.rejects(lock.withLock(async () => {}));
    await rm(extra);
    if (process.platform !== 'win32') {
      await chmod(name, 0o644);
      await assert.rejects(lock.withLock(async () => {}));
      await chmod(name, 0o600);
      settings.testHooks.inspect = async pathname => {
        const value = await lstat(pathname, { bigint: true });
        if (pathname === name) value.uid += 1n;
        return value;
      };
      await assert.rejects(lock.withLock(async () => {}));
    }
    assert.equal(await readFile(name, 'utf8'), '{"format":1}');
  });
});

storeTest('prepare failure stops first admission before any store payload', async () => {
  await fixture(async (settings, folders) => {
    settings.prepare = async () => { throw Error('fabricated prepare detail'); };
    const log = await openUsageLog(settings);
    const result = await log.session('client', 'unknown').admit(true);
    assert.equal(result.kind, 'stop');
    assert.equal(log.state, 'unusable');
    assert.doesNotMatch(JSON.stringify(result), /fabricated prepare detail/);
    assert.deepEqual(await readdir(folders.parent), process.platform === 'win32' ? ['.usage.lock'] : ['.usage-lock.d']);
  });
});

storeTest('marker writable open and write each have a fresh service check', async () => {
  await fixture(async settings => {
    let checked = false, boundaries = 0;
    settings.check = async () => { checked = true; };
    settings.testHooks.io = (operation, pathname) => {
      if (pathname.endsWith('.usage-log-store') && ['open', 'write'].includes(operation)) {
        assert.equal(checked, true, operation);
        checked = false;
        boundaries++;
      }
    };
    await createUsageLock(settings).withLock(async () => {});
    assert.equal(boundaries, 2);
  });
});

const posixSocket = { skip: process.platform === 'win32' ? 'Pathname Unix sockets require POSIX' : false };
const fixedName = '.usage-lock.d', socketName = 's-1111111111111111';
const defer = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function seedListener(parent, directory, dead = true) {
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const initial = join(parent, 'fabricated-bind');
  await mkdir(initial, { mode: 0o700 });
  const server = createServer(peer => peer.destroy());
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(join(initial, socketName), resolve); });
  server.unref();
  await chmod(join(initial, socketName), 0o600);
  await rename(initial, directory);
  if (dead) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return server;
}

function setClaimTimes(settings, directory, age, modifiedAge = age, socketAge = age) {
  const now = Date.now(), socket = join(directory, socketName);
  settings.now = () => now;
  settings.testHooks.inspect = async pathname => {
    const stat = await lstat(pathname, { bigint: true });
    if (pathname === directory || pathname === socket) {
      stat.ctimeMs = BigInt(now - (pathname === directory ? age : socketAge));
      stat.ctimeNs = stat.ctimeMs * 1_000_000n;
      stat.mtimeMs = BigInt(now - (pathname === directory ? modifiedAge : socketAge));
      stat.mtimeNs = stat.mtimeMs * 1_000_000n;
    }
    return stat;
  };
}

socketTest('Z4: injected Linux fixtures wait for peer close before another live probe', {
  skip: process.platform !== 'darwin' ? 'The fixture acceptance barrier applies to injected Linux on macOS' : false,
}, async () => {
  await fixture(async (settings, folders) => {
    const fixed = join(folders.parent, fixedName), peers = [], closed = defer();
    const server = createServer(peer => peers.push(peer));
    await mkdir(fixed, { recursive: true, mode: 0o700 });
    try {
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(join(fixed, socketName), resolve); });
      await chmod(join(fixed, socketName), 0o600);
      const before = await lstat(join(fixed, socketName), { bigint: true });
      settings.testHooks.lockStep = async step => { if (step === 'closed') closed.resolve(); };
      try {
        await assert.rejects(createUsageLock(settings).acquire(500), lockError);
        assert.equal(peers.length, 1, 'one unacknowledged connection must not become a retry burst');
        assert.equal((await lstat(join(fixed, socketName), { bigint: true })).ino, before.ino);
      } finally {
        for (const peer of peers) peer.destroy();
        await closed.promise;
      }
    } finally {
      for (const peer of peers) peer.destroy();
      if (server.listening) await new Promise(resolve => server.close(resolve));
    }
  });
});

socketTest('K3: a paused recoverer cannot unlink a successor socket or acquire beside it', posixSocket, async () => {
  await fixture(async (settings, folders) => {
    const fixed = join(folders.parent, fixedName), entered = defer(), resume = defer();
    await seedListener(folders.parent, fixed);
    const firstSettings = { ...settings, testHooks: { ...settings.testHooks, lockStep: async step => {
      if (step === 'recover') { entered.resolve(); await resume.promise; }
    } } };
    const first = createUsageLock(firstSettings).acquire(500);
    const refused = assert.rejects(first, lockError);
    await Promise.race([entered.promise, first.then(() => assert.fail('recoverer acquired before its pause'), () => assert.fail('recoverer did not reach the dead socket'))]);
    const second = await createUsageLock(settings).acquire();
    try {
      const [name] = await readdir(fixed), before = await lstat(join(fixed, name), { bigint: true });
      resume.resolve(); await refused;
      await second.verify();
      assert.equal((await lstat(join(fixed, name), { bigint: true })).ino, before.ino);
      assert.deepEqual(await readdir(fixed), [name]);
    } finally { resume.resolve(); await second(); await refused; }
  });
});

async function liveHolderRefusal(settings, folders, result, delayed = false) {
  const holder = await createUsageLock(settings).acquire();
  const fixed = join(folders.parent, fixedName), [name] = await readdir(fixed);
  const before = await lstat(join(fixed, name), { bigint: true });
  let probes = 0;
  const contender = { ...settings, testHooks: { ...settings.testHooks,
    lockStep: async step => { if (result === 'real connection' && step === 'contended') probes++; },
    ...(result === 'real connection' ? {} : { lockConnect: async () => { probes++; return result; } }) } };
  const checkDelay = delayed ? delayClaim(contender) : () => {};
  try {
    await assert.rejects(createUsageLock(contender).acquire(['EACCES', 'EIO', 'ETIMEDOUT'].includes(result) ? 10000 : 80), lockError);
    assert.ok(probes > 0, 'the contention connect was reached');
    assert.deepEqual(await readdir(fixed), [name]);
    assert.equal((await lstat(join(fixed, name), { bigint: true })).ino, before.ino);
    await holder.verify();
  } finally { await holder(); }
  checkDelay();
}

for (const result of ['real connection', undefined, 'ENOENT', 'EACCES', 'EIO', 'ETIMEDOUT']) {
  socketTest('K4: a live holder is untouched on connect result ' + (result ?? 'connected'), posixSocket,
    () => fixture((settings, folders) => liveHolderRefusal(settings, folders, result)));
}
test('lock protocol: delay: K4 reaches an unexpected connect refusal after a slow claim', modelSocketOptions,
  t => fixture((settings, folders) => withSocketFiles(t, settings, () => liveHolderRefusal(settings, folders, 'EIO', true))));

async function unsafeFixedDirectory(settings, folders, root, kind, delayed = false) {
  const fixed = join(folders.parent, fixedName);
  await seedListener(folders.parent, fixed);
  const socket = join(fixed, socketName);
  if (kind.startsWith('empty directory')) await rm(socket);
  if (kind.endsWith('owner')) settings.testHooks.inspect = async pathname => {
    const stat = await lstat(pathname, { bigint: true });
    if (pathname === (kind === 'socket owner' ? socket : fixed)) stat.uid += 1n;
    return stat;
  };
  if (kind.endsWith('mode')) await chmod(kind === 'socket mode' ? socket : fixed, kind === 'socket mode' ? 0o620 : 0o710);
  else if (kind === 'link' || kind === 'file') {
    await rm(socket);
    if (kind === 'link') await symlink(join(root, 'fabricated-missing'), socket);
    else await writeFile(socket, 'fabricated', { mode: 0o600 });
  } else if (kind === 'hard link') await link(socket, join(root, 'fabricated-linked-socket'));
  else if (kind === 'two entries') await writeFile(join(fixed, 'fabricated'), '', { mode: 0o600 });
  else if (kind === 'wrong name') await rename(socket, join(fixed, 'fabricated'));
  let connects = 0;
  settings.testHooks.lockConnect = async () => { connects++; return 'ECONNREFUSED'; };
  const directoryBefore = await lstat(fixed, { bigint: true });
  const names = await readdir(fixed), snapshots = await Promise.all(names.map(name => lstat(join(fixed, name), { bigint: true })));
  const inspect = settings.testHooks.inspect;
  let inspected = false;
  settings.testHooks.inspect = async pathname => {
    const stat = await (inspect ? inspect(pathname) : lstat(pathname, { bigint: true }));
    if (pathname === fixed) inspected = true;
    return stat;
  };
  const checkDelay = delayed ? delayClaim(settings) : () => {};
  await assert.rejects(createUsageLock(settings).acquire(), lockError);
  assert.equal(inspected, true, 'the fixed directory was inspected before refusal');
  assert.equal(connects, 0, 'unsafe entries are refused before any connect');
  assert.deepEqual(await readdir(fixed), names);
  assert.equal((await lstat(fixed, { bigint: true })).ino, directoryBefore.ino);
  for (const [index, name] of names.entries()) {
    const stat = await lstat(join(fixed, name), { bigint: true });
    assert.equal(stat.ino, snapshots[index].ino); assert.equal(stat.ctimeNs, snapshots[index].ctimeNs);
  }
  checkDelay();
}

for (const kind of ['link', 'file', 'hard link', 'two entries', 'socket mode', 'socket owner', 'directory mode', 'directory owner', 'empty directory mode', 'empty directory owner', 'wrong name']) {
  socketTest('K5: an unsafe fixed lock directory refuses unchanged: ' + kind, posixSocket,
    () => fixture((settings, folders, root) => unsafeFixedDirectory(settings, folders, root, kind)));
}
test('lock protocol: delay: K5 inspects an unsafe directory after a slow claim', modelSocketOptions,
  t => fixture((settings, folders, root) => withSocketFiles(t, settings, () => unsafeFixedDirectory(settings, folders, root, 'directory mode', true))));

test('K6: an overlong UTF-8 socket parent refuses before creating anything', posixSocket, async () => {
  await fixture(async (settings, _folders, root) => {
    settings.logDirectory = join(root, 'é'.repeat(40));
    const log = await openUsageLog(settings);
    assert.deepEqual(await log.session('client', 'unknown').settle({ tool: 'inspect', outcome: 'ok', code: 'OK', durationMs: 1, resultBytes: 1 }, [], true),
      { kind: 'cannot-write', blocks: [settings.texts.stop] });
    assert.deepEqual(await readdir(root), [], 'no parent, random directory or truncated socket is created');
  });
});

socketTest('K6: the longest permitted parent binds and a parent one byte longer refuses', posixSocket, async () => {
  await fixture(async (settings, _folders, root) => {
    const maximum = (process.platform === 'darwin' ? 103 : 107) - 40;
    settings.logDirectory = join(root, 'a'.repeat(maximum - Buffer.byteLength(root) - 11));
    assert.equal(Buffer.byteLength(resolveUsageFolders(settings).parent), maximum);
    await (await createUsageLock(settings).acquire())();
    settings.logDirectory += 'a';
    await assert.rejects(createUsageLock(settings).acquire(), lockError);
    await assert.rejects(lstat(settings.logDirectory), { code: 'ENOENT' });
  });
});

for (const kind of ['dead socket', 'live socket', 'old empty', 'recent empty', 'foreign entry']) {
  socketTest('K8: pre-rename leftovers: ' + kind, posixSocket, async () => {
    await fixture(async (settings, folders) => {
      const leftover = join(folders.parent, '.ul-1111111111111111');
      let server;
      if (kind.endsWith('socket')) server = await seedListener(folders.parent, leftover, kind === 'dead socket');
      else {
        await mkdir(leftover, { recursive: true, mode: 0o700 });
        if (kind === 'old empty') await utimes(leftover, new Date(Date.now() - 3600_001), new Date(Date.now() - 3600_001));
        if (kind === 'foreign entry') await writeFile(join(leftover, 'fabricated'), 'fabricated', { mode: 0o600 });
      }
      const before = await lstat(leftover, { bigint: true });
      if (kind.endsWith('socket')) setClaimTimes(settings, leftover, 60_001);
      try {
        const release = await createUsageLock(settings).acquire();
        await release.verify(); await release();
        if (kind === 'dead socket' || kind === 'old empty') await assert.rejects(lstat(leftover), { code: 'ENOENT' });
        else assert.equal((await lstat(leftover, { bigint: true })).ino, before.ino);
      } finally { if (server?.listening) await new Promise(resolve => server.close(resolve)); }
    });
  });
}

for (const [name, age, modifiedAge, socketAge, removed, invalidClock] of [
  ['young, with old mtime and socket', 0, 3600_001, 3600_001, false],
  ['just below 60 seconds', 59_999, 3600_001, 3600_001, false],
  ['exactly 60 seconds', 60_000, 3600_001, 3600_001, false],
  ['older than 60 seconds, with fresh mtime and socket', 60_001, 0, 0, true],
  ['future ctime', -1, 3600_001, 3600_001, false],
  ['invalid clock', 60_001, 0, 0, false, true],
]) {
  socketTest('Z3: dead private claim cleanup uses directory ctime: ' + name, posixSocket, async () => {
    await fixture(async (settings, folders) => {
      const directory = join(folders.parent, '.ul-1111111111111111'), socket = join(directory, socketName);
      await seedListener(folders.parent, directory);
      const before = await lstat(directory, { bigint: true }), socketBefore = await lstat(socket, { bigint: true });
      setClaimTimes(settings, directory, age, modifiedAge, socketAge);
      if (invalidClock) settings.now = () => NaN;
      let recoveries = 0;
      settings.testHooks.lockStep = async (step, pathname) => { if (step === 'recover' && pathname === socket) recoveries++; };
      const release = await createUsageLock(settings).acquire();
      try { await release.verify(); } finally { await release(); }
      assert.equal(recoveries, removed ? 1 : 0);
      if (removed) await assert.rejects(lstat(directory), { code: 'ENOENT' });
      else {
        const after = await lstat(directory, { bigint: true }), socketAfter = await lstat(socket, { bigint: true });
        assert.equal(after.ino, before.ino); assert.equal(after.ctimeNs, before.ctimeNs);
        assert.equal(socketAfter.ino, socketBefore.ino); assert.equal(socketAfter.ctimeNs, socketBefore.ctimeNs);
        assert.deepEqual(await readdir(directory), [socketName]);
      }
    });
  });
}

socketTest('Z3: a claim directory changed during listing uses its fresh ctime', posixSocket, async () => {
  await fixture(async (settings, folders) => {
    const directory = join(folders.parent, '.ul-1111111111111111'), socket = join(directory, socketName);
    await seedListener(folders.parent, directory);
    const before = await lstat(directory, { bigint: true }), socketBefore = await lstat(socket, { bigint: true });
    const now = Date.now();
    settings.now = () => now;
    let changed = false, recoveries = 0;
    settings.testHooks.inspect = async pathname => {
      const stat = await lstat(pathname, { bigint: true });
      if (pathname === directory && !changed) {
        changed = true;
        stat.ctimeMs = BigInt(now - 60_001); stat.ctimeNs = stat.ctimeMs * 1_000_000n;
        const transient = join(directory, 'fabricated-setup');
        await writeFile(transient, '', { mode: 0o600 }); await rm(transient);
      }
      return stat;
    };
    settings.testHooks.lockStep = async (step, pathname) => { if (step === 'recover' && pathname === socket) recoveries++; };
    const release = await createUsageLock(settings).acquire();
    try { await release.verify(); } finally { await release(); }
    assert.equal(changed, true); assert.equal(recoveries, 0);
    assert.equal((await lstat(directory, { bigint: true })).ino, before.ino);
    assert.equal((await lstat(socket, { bigint: true })).ino, socketBefore.ino);
    assert.deepEqual(await readdir(directory), [socketName]);
  });
});

for (const backend of ['darwin', 'win32']) for (const name of ['.usage-lock.d', '.ul-1111111111111111']) {
  test('Z5: unmarked ' + backend + ' parent refuses Linux lock directory ' + name, async () => {
    await fixture(async (settings, folders) => {
      const directory = join(folders.parent, name), native = join(folders.parent, '.usage.lock');
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(join(directory, 'fabricated'), 'fabricated retained bytes', { mode: 0o600 });
      const before = await lstat(directory, { bigint: true });
      let held = false, opens = 0, prepared = false, worked = false;
      settings.prepare = async () => { prepared = true; };
      settings.testHooks = {
        platform: process.platform, lockPlatform: backend, probe: async () => true,
        open: async (pathname, flags, ...args) => {
          if (pathname !== native) return open(pathname, flags, ...args);
          opens++;
          if (held) throw Object.assign(new Error('fabricated native lock busy'), { code: backend === 'win32' ? 'EBUSY' : 'EAGAIN' });
          const file = await open(pathname, constants.O_RDWR | constants.O_CREAT, ...args), close = file.close.bind(file);
          held = true;
          file.close = async () => { try { await close(); } finally { held = false; } };
          return file;
        },
      };
      await assert.rejects(createUsageLock(settings).withLock(async () => { worked = true; }), lockError);
      assert.equal(opens, backend === 'win32' ? 2 : 1, 'the selected native lock was acquired and checked');
      assert.equal(held, false); assert.equal(prepared, false); assert.equal(worked, false);
      await assert.rejects(lstat(join(folders.parent, '.usage-log-store')), { code: 'ENOENT' });
      const after = await lstat(directory, { bigint: true });
      assert.equal(after.ino, before.ino); assert.equal(after.ctimeNs, before.ctimeNs);
      assert.deepEqual(await readdir(directory), ['fabricated']);
      assert.equal(await readFile(join(directory, 'fabricated'), 'utf8'), 'fabricated retained bytes');
      assert.deepEqual((await readdir(folders.parent)).sort(), [name, '.usage.lock'].sort());
    });
  });
}

socketTest('marker preparation accepts only the fixed and private lock directory names', posixSocket, async () => {
  await fixture(async (settings, folders) => {
    await mkdir(join(folders.parent, '.ul-1111111111111111'), { recursive: true, mode: 0o700 });
    await createUsageLock(settings).withLock(async () => {});
    assert.equal(await readFile(join(folders.parent, '.usage-log-store'), 'utf8'), '{"format":1}');
  });
});

for (const kind of ['file', 'link', 'broad mode']) socketTest('marker preparation refuses a private lock name that is a ' + kind, posixSocket, async () => {
  await fixture(async (settings, folders, root) => {
    await mkdir(folders.parent, { recursive: true, mode: 0o700 });
    const pathname = join(folders.parent, '.ul-1111111111111111');
    if (kind === 'file') await writeFile(pathname, 'fabricated', { mode: 0o600 });
    else if (kind === 'link') await symlink(join(root, 'fabricated-missing'), pathname);
    else { await mkdir(pathname, { mode: 0o700 }); await chmod(pathname, 0o710); }
    const before = await lstat(pathname, { bigint: true });
    await assert.rejects(createUsageLock(settings).withLock(async () => {}), UsageLogError);
    assert.equal((await lstat(pathname, { bigint: true })).ino, before.ino);
    await assert.rejects(lstat(join(folders.parent, '.usage-log-store')), { code: 'ENOENT' });
  });
});

socketTest('socket verification rejects a changed bound socket identity', posixSocket, async () => {
  await fixture(async settings => {
    const release = await createUsageLock(settings).acquire();
    try {
      settings.testHooks.inspect = async pathname => {
        const stat = await lstat(pathname, { bigint: true });
        if (/\/s-[a-f0-9]{16}$/.test(pathname)) stat.ino += 1n;
        return stat;
      };
      await assert.rejects(release.verify(), lockError);
    } finally { delete settings.testHooks.inspect; await release(); }
  });
});

socketTest('socket verification and release refuse a replaced parent and still close the listener', posixSocket, async () => {
  await fixture(async (settings, folders) => {
    let closed = false;
    settings.testHooks.lockStep = async step => { if (step === 'closed') closed = true; };
    const release = await createUsageLock(settings).acquire();
    const retired = join(folders.resolved, 'fabricated-retired');
    await rename(folders.parent, retired); await mkdir(folders.parent, { mode: 0o700 });
    await assert.rejects(release.verify(), lockError);
    await assert.rejects(release());
    assert.equal(closed, true); assert.deepEqual(await readdir(folders.parent), []);
  });
});

// Every child imports the same source and receives fabricated settings as data.
const childPrelude = `
  import assert from 'node:assert/strict';
  import { lstat, readFile, readdir } from 'node:fs/promises';
  import { createConnection } from 'node:net';
  import { join } from 'node:path';
  import { createUsageLock, openUsageLog, resolveUsageFolders } from ${JSON.stringify(new URL('../src/usage-log.ts', import.meta.url).href)};
  const { settings, fixtureData } = JSON.parse(process.argv[1]), folders = resolveUsageFolders(settings);
  ${acceptedSocketProbe.toString()}
  if (process.platform === 'darwin' && settings.testHooks.lockPlatform === 'linux') settings.testHooks.lockConnect = acceptedSocketProbe;
  const reportAndWait = kind => {
    const next = new Promise(resolve => process.once('message', resolve));
    process.send({ kind }); return next;
  };
`;
function lockChild(t, settings, body, fixtureData = {}) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', childPrelude + body, JSON.stringify({ settings, fixtureData })],
    { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...process.env, NODE_OPTIONS: '' } });
  let output = '', errors = '', waiting;
  const messages = [];
  child.stdout.on('data', bytes => { output += bytes; });
  child.stderr.on('data', bytes => { errors += bytes; });
  child.on('message', value => {
    if (waiting) { const resolve = waiting; waiting = undefined; resolve(value); }
    else messages.push(value);
  });
  const closed = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  });
  return {
    child, closed,
    message: () => Promise.race([
      messages.length ? Promise.resolve(messages.shift()) : new Promise(resolve => { waiting = resolve; }),
      closed.then(() => assert.fail('Child exited before the expected message: ' + errors)),
    ]),
    async finished() {
      assert.deepEqual(await closed, { code: 0, signal: null }, errors);
      assert.equal(output, '', 'lock workers emit no stdout');
    },
  };
}
const holderBody = `
  const release = await createUsageLock(settings).acquire();
  assert.equal(await reportAndWait('held'), 'release');
  await release(); process.send({ kind: 'released' }); process.disconnect();
`;
const recoveryBody = `
  let time = Date.parse('2026-01-31T12:00:00.000Z'); settings.now = () => time;
  const log = await openUsageLog(settings), session = log.session('client', 'unknown');
  const facts = { tool: 'inspect', outcome: 'ok', code: 'OK', durationMs: 1, resultBytes: 1 };
  assert.equal((await session.settle(facts, [], true)).kind, 'recorded');
  assert.deepEqual(await log.export(), { status: 'exported', file: 'usage-export.jsonl', entries: 3 });
  assert.equal((await readFile(join(folders.parent, 'usage-export.jsonl'), 'utf8')).trim().split('\\n').length, 3);
  time += 2 * 86400_000; await log.maintain(true);
  await assert.rejects(lstat(join(folders.parent, fixtureData.oldSegment)), { code: 'ENOENT' });
  assert.equal((await log.export()).entries, 2);
  await log.removeAll();
  assert.deepEqual((await readdir(folders.parent)).sort(), ['.usage-lock.d', '.usage-log-store']);
  assert.deepEqual(await readdir(join(folders.parent, '.usage-lock.d')), []);
  process.disconnect();
`;
const contentionBody = `
  const fixed = join(folders.parent, '.usage-lock.d'), [name] = await readdir(fixed);
  const before = await lstat(join(fixed, name), { bigint: true });
  let contended = false;
  settings.testHooks.lockStep = async step => { if (step === 'contended') contended = true; };
  const lock = createUsageLock(settings), started = performance.now();
  await assert.rejects(lock.acquire(100), error => error.code === 'USAGE_LOCK_UNAVAILABLE');
  const elapsed = performance.now() - started;
  assert.equal(contended, true, 'the contender reached the held directory');
  assert.ok(elapsed >= 70 && elapsed < 1500, 'busy acquisition stays within its budget and scheduling margin: ' + elapsed);
  assert.deepEqual(await readdir(fixed), [name]);
  assert.equal((await lstat(join(fixed, name), { bigint: true })).ino, before.ino);
  assert.equal(await reportAndWait('busy'), 'retry');
  const release = await lock.acquire(); await release.verify();
  assert.equal(await reportAndWait('acquired'), 'release');
  await release(); process.disconnect();
`;

const childTestTimeoutMs = 60000;
for (const native of [false, true]) {
  const platformName = native ? 'native Linux' : 'injected Linux on macOS';
  const skip = native
    ? process.platform !== 'linux' ? 'Requires native Linux on the Linux test machine' : false
    : process.platform !== 'darwin' ? 'Injected Linux pathname sockets are exercised on macOS' : false;
  processSocketTest('K1: a SIGKILLed holder recovers in a fresh process for record, export, expiry and removal (' + platformName + ')',
    { skip, timeout: childTestTimeoutMs }, async t => {
      await fixture(async (settings, folders) => {
        const old = createUsageRows(settings, 'client', 'unknown').open();
        old.at = new Date(Date.parse('2026-01-31T12:00:00.000Z') - 29 * 86400_000).toISOString();
        const oldSegment = 'usage-' + old.session + '.jsonl';
        await mkdir(folders.parent, { recursive: true, mode: 0o700 });
        await writeFile(join(folders.parent, '.usage-log-store'), '{"format":1}', { mode: 0o600 });
        await writeFile(join(folders.parent, oldSegment), JSON.stringify(old) + '\n', { mode: 0o600 });
        const holder = lockChild(t, settings, holderBody);
        assert.deepEqual(await holder.message(), { kind: 'held' });
        const fixed = join(folders.parent, '.usage-lock.d'), [name] = await readdir(fixed);
        const before = await lstat(join(fixed, name), { bigint: true });
        assert.equal(holder.child.kill('SIGKILL'), true);
        assert.deepEqual(await holder.closed, { code: null, signal: 'SIGKILL' });
        assert.equal((await lstat(join(fixed, name), { bigint: true })).ino, before.ino, 'the crash left the socket on disk');
        // The fresh worker only calls the module; there is no manual recovery act.
        await lockChild(t, settings, recoveryBody, { oldSegment }).finished();
      }, { testHooks: native ? {} : { lockPlatform: 'linux' } });
    });

  processSocketTest('K2: two processes exclude each other until the holder releases (' + platformName + ')',
    { skip, timeout: childTestTimeoutMs }, async t => {
      await fixture(async (settings, folders) => {
        const holder = lockChild(t, settings, holderBody);
        assert.deepEqual(await holder.message(), { kind: 'held' });
        const fixed = join(folders.parent, '.usage-lock.d'), [name] = await readdir(fixed);
        const before = await lstat(join(fixed, name), { bigint: true });
        const contender = lockChild(t, settings, contentionBody);
        assert.deepEqual(await contender.message(), { kind: 'busy' });
        assert.deepEqual(await readdir(fixed), [name]);
        assert.equal((await lstat(join(fixed, name), { bigint: true })).ino, before.ino);
        const released = holder.message(); holder.child.send('release');
        assert.deepEqual(await released, { kind: 'released' }); await holder.finished();
        const acquired = contender.message(); contender.child.send('retry');
        assert.deepEqual(await acquired, { kind: 'acquired' });
        await assert.rejects(lstat(join(fixed, name)), { code: 'ENOENT' });
        const [successor] = await readdir(fixed); assert.notEqual(successor, name);
        assert.equal((await lstat(join(fixed, successor))).isSocket(), true);
        contender.child.send('release'); await contender.finished();
        assert.deepEqual(await readdir(fixed), []);
      }, { testHooks: native ? {} : { lockPlatform: 'linux' } });
    });
}

socketTest('native Linux rename refuses a non-empty fixed lock directory', {
  skip: process.platform !== 'linux' ? 'Requires native Linux on the Linux test machine' : false,
}, async () => {
  await fixture(async (_settings, folders) => {
    const fixed = join(folders.parent, '.usage-lock.d'), claim = join(folders.parent, '.ul-2222222222222222');
    const server = await seedListener(folders.parent, fixed, false);
    try {
      await mkdir(claim, { mode: 0o700 });
      const before = await lstat(join(fixed, socketName), { bigint: true });
      await assert.rejects(rename(claim, fixed), error => ['ENOTEMPTY', 'EEXIST'].includes(error.code));
      assert.equal((await lstat(join(fixed, socketName), { bigint: true })).ino, before.ino);
      assert.equal((await lstat(claim)).isDirectory(), true);
    } finally { await new Promise(resolve => server.close(resolve)); }
  });
});

for (const operation of ['maintain', 'export', 'status', 'removeAll']) {
  socketTest('store operations preserve lock directories without reading their payload: ' + operation, posixSocket, async () => {
    await fixture(async (settings, folders) => {
      const privateDirectory = join(folders.parent, '.ul-1111111111111111'), fixed = join(folders.parent, '.usage-lock.d');
      const privateServer = await seedListener(folders.parent, privateDirectory, false);
      let fixedServer;
      try {
        const row = createUsageRows(settings, 'client', 'unknown').open(), name = 'usage-' + row.session + '.jsonl';
        const ignored = join(privateDirectory, name);
        await writeFile(ignored, 'fabricated invalid payload\n', { mode: 0o600 });
        await writeFile(join(folders.parent, '.usage-log-store'), '{"format":1}', { mode: 0o600 });
        await writeFile(join(folders.parent, name), JSON.stringify(row) + '\n', { mode: 0o600 });
        const privateBefore = await lstat(privateDirectory, { bigint: true }), ignoredBefore = await lstat(ignored, { bigint: true });
        let heldDirectory, heldSocket, heldName, released = false;
        const snapshot = async () => {
          heldDirectory = await lstat(fixed, { bigint: true });
          [heldName] = await readdir(fixed); heldSocket = await lstat(join(fixed, heldName), { bigint: true });
        };
        if (operation === 'status') { fixedServer = await seedListener(folders.parent, fixed, false); await snapshot(); }
        else settings.prepare = snapshot;
        settings.testHooks.readdir = async (pathname, ...args) => {
          assert.equal([fixed, privateDirectory].includes(pathname), false, 'the store must not traverse lock directories');
          return readdir(pathname, ...args);
        };
        settings.testHooks.open = async (pathname, ...args) => {
          assert.equal(pathname.startsWith(fixed + '/') || pathname.startsWith(privateDirectory + '/'), false, 'lock payload must not be opened');
          return open(pathname, ...args);
        };
        settings.testHooks.lockStep = async step => {
          if (step !== 'release') return;
          released = true;
          assert.equal((await lstat(fixed, { bigint: true })).ino, heldDirectory.ino);
          assert.equal((await lstat(join(fixed, heldName), { bigint: true })).ino, heldSocket.ino);
          assert.equal(await readFile(ignored, 'utf8'), 'fabricated invalid payload\n');
        };
        const log = await openUsageLog(settings);
        if (operation === 'maintain') { await log.maintain(true); assert.equal(log.state, 'usable'); }
        else if (operation === 'export') assert.equal((await log.export()).entries, 1);
        else if (operation === 'status') assert.equal((await log.status()).rows, 1);
        else { await log.removeAll(); await assert.rejects(lstat(join(folders.parent, name)), { code: 'ENOENT' }); }
        assert.equal(released, operation !== 'status');
        assert.equal((await lstat(fixed, { bigint: true })).ino, heldDirectory.ino);
        assert.deepEqual(await readdir(fixed), operation === 'status' ? [heldName] : []);
        assert.equal((await lstat(privateDirectory, { bigint: true })).ino, privateBefore.ino);
        assert.equal((await lstat(ignored, { bigint: true })).ino, ignoredBefore.ino);
        assert.equal(await readFile(ignored, 'utf8'), 'fabricated invalid payload\n');
      } finally {
        if (fixedServer) await new Promise(resolve => fixedServer.close(resolve));
        await new Promise(resolve => privateServer.close(resolve));
      }
    });
  });
}
