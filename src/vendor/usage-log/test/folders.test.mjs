import { spawnSync as probeSpawn } from 'node:child_process';
import { constants as probeFlags } from 'node:fs';
import { open as probeOpen } from 'node:fs/promises';
import { createServer as probeServer, createConnection as probeConnection } from 'node:net';
import assert from 'node:assert/strict';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { familyTexts, openUsageLog, resolveUsageFolders } from '../src/usage-log.ts';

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

async function withFixture(run) {
  // A short /tmp root keeps POSIX pathname sockets within their byte limits.
  const root = await realpath(await mkdtemp(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'ul-')));
  try { await run(root); }
  finally { await rm(root, { recursive: true, force: true }); }
}

function settings(root, overrides = {}) {
  return {
    serviceName: 'Fabricated Service', serviceVersion: '1.0.0', enabled: true, explicit: true,
    toolSuffix: 'xx', usageFolderName: 'fabricated-service', tools: ['inspect'], writingTools: [],
    documentKinds: [], clients: [], outcomes: ['ok'], codes: ['OK'], fallbackCode: 'OK',
    stateDirectory: join(root, 'state'), logDirectory: join(root, 'logs'), sharing: 'process-safe',
    texts: familyTexts('Fabricated Service'), ...overrides,
  };
}

async function admission(value) {
  const log = await openUsageLog(value);
  const result = await log.session('client', 'unknown').admit(true);
  return { log, result };
}

for (const location of ['state', 'logs']) {
  test('P5: a path inspection EPERM refuses ' + location + ' without creating anything', async () => {
    await withFixture(async root => {
      const value = settings(root, { testHooks: { platform: 'win32' } }), io = [];
      const target = location === 'state' ? value.stateDirectory : value.logDirectory;
      let refused = false;
      value.testHooks.inspect = async pathname => {
        if (pathname === target) { refused = true; throw Object.assign(new Error('fabricated path inspection refusal'), { code: 'EPERM' }); }
        return lstat(pathname, { bigint: true });
      };
      value.testHooks.io = (...args) => io.push(args);
      const { result, log } = await admission(value);
      assert.equal(refused, true); assert.equal(result.kind, 'stop'); assert.equal(log.state, 'unusable');
      assert.deepEqual(await readdir(root), []);
      assert.equal(io.some(([operation]) => ['mkdir', 'open', 'write', 'rename', 'unlink', 'probe'].includes(operation)), false);
    });
  });
}

nativeTest('D1: a supplied directory resolves to its own usage-log parent and is checked', async () => {
  await withFixture(async root => {
    const calls = [];
    const value = settings(root, { check: async folder => { calls.push(folder); } });
    assert.equal(resolveUsageFolders(value).resolved, value.logDirectory);
    assert.equal(resolveUsageFolders(value).parent, join(root, 'logs', 'usage-log'));
    const { result } = await admission(value);
    assert.equal(result.kind, 'run');
    assert.equal(result.logging, true);
    assert.equal(calls[0], join(root, 'logs', 'usage-log'));
    assert.ok(calls.length >= 2, 'the service check is repeated at guarded boundaries');
    assert.ok(calls.every(folder => folder === join(root, 'logs', 'usage-log')));
  });
});

test('D2: without a supplied directory POSIX uses logs under the state folder', async () => {
  await withFixture(async root => {
    const value = settings(root, { logDirectory: undefined, testHooks: { platform: 'linux' } });
    assert.equal(resolveUsageFolders(value).resolved, join(root, 'state', 'logs'));
    assert.equal(resolveUsageFolders(value).parent, join(root, 'state', 'logs', 'usage-log'));
  });
});

test('D3: relative folders are unusable only at the first ready gate', async () => {
  await withFixture(async root => {
    for (const logDirectory of ['relative', '../fabricated']) {
      const io = [];
      const log = await openUsageLog(settings(root, { logDirectory, testHooks: { io: (...args) => io.push(args) } }));
      assert.equal(log.state, 'unchecked');
      const session = log.session('client', 'unknown');
      assert.deepEqual(await session.admit(false), { kind: 'run', logging: false });
      const result = await session.admit(true);
      assert.equal(result.kind, 'stop');
      assert.equal(log.state, 'unusable');
      assert.equal(result.reply.code, 'USAGE_LOG_UNUSABLE');
      assert.deepEqual(result.reply.action, { tool: 'usage_log_choice_xx', action: 'continue_without_log' });
      assert.deepEqual(result.reply.question, settings(root).texts.stop);
      assert.deepEqual(io, []);
    }
  });
});

test('D4: Windows UNC folders are refused before filesystem inspection', async () => {
  await withFixture(async root => {
    for (const logDirectory of ['\\\\fabricated\\share\\log', '//fabricated/share/log']) {
      const io = [];
      const { result } = await admission(settings(root, { logDirectory,
        testHooks: { platform: 'win32', io: (...args) => io.push(args) } }));
      assert.equal(result.kind, 'stop');
      assert.deepEqual(io, []);
    }
  });
});

test('D5: Windows device folders are refused before filesystem inspection', async () => {
  await withFixture(async root => {
    for (const logDirectory of ['\\\\?\\C:\\fabricated', '\\\\.\\fabricated']) {
      const io = [];
      const { result } = await admission(settings(root, { logDirectory,
        testHooks: { platform: 'win32', io: (...args) => io.push(args) } }));
      assert.equal(result.kind, 'stop');
      assert.deepEqual(io, []);
    }
  });
});

test('D6: a symbolic link anywhere on the path is refused', async () => {
  await withFixture(async root => {
    const target = join(root, 'target'), link = join(root, 'link');
    await mkdir(target, { mode: 0o700 });
    await symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir');
    const { result } = await admission(settings(root, { logDirectory: join(link, 'missing') }));
    assert.equal(result.kind, 'stop');
    assert.deepEqual(await readdir(target), []);
  });
});

test('D7: POSIX group or other permissions on an existing parent are refused', {
  skip: process.platform === 'win32' ? 'POSIX ownership and mode bits do not apply on Windows' : false,
}, async () => {
  await withFixture(async root => {
    const parent = join(root, 'logs', 'usage-log');
    await mkdir(parent, { recursive: true, mode: 0o700 });
    for (const mode of [0o720, 0o740, 0o710, 0o702, 0o704, 0o701]) {
      await chmod(parent, mode);
      const { result } = await admission(settings(root));
      assert.equal(result.kind, 'stop', `mode ${mode.toString(8)}`);
    }
  });
});

const posixOnly = { skip: process.platform === 'win32' ? 'POSIX ownership and mode bits do not apply on Windows' : false };
for (const location of ['supplied logs', 'state', 'state logs']) for (const existing of [false, true]) {
  for (const mode of [0o770, 0o707, 0o777]) {
    test('X3: unsafe ' + location + ' mode ' + mode.toString(8) + ' is refused with store ' + existing, posixOnly, async () => {
      await withFixture(async root => {
        const value = settings(root, { testHooks: { lockPlatform: 'linux' } });
        if (location !== 'supplied logs') delete value.logDirectory;
        const folders = resolveUsageFolders(value);
        const ancestor = location === 'supplied logs' ? value.logDirectory
          : location === 'state' ? value.stateDirectory : join(value.stateDirectory, 'logs');
        await mkdir(existing ? folders.parent : ancestor, { recursive: true, mode: 0o700 });
        await chmod(ancestor, mode);
        assert.equal((await admission(value)).result.kind, 'stop');
        assert.equal((await lstat(ancestor)).mode & 0o7777, mode);
      });
    });
  }
}
for (const location of ['supplied logs', 'state']) for (const existing of [false, true]) {
  test('X3: foreign-owned ' + location + ' is refused with store ' + existing, posixOnly, async () => {
    await withFixture(async root => {
      const value = settings(root, { testHooks: { lockPlatform: 'linux' } });
      if (location === 'state') delete value.logDirectory;
      const folders = resolveUsageFolders(value), ancestor = value.logDirectory ?? value.stateDirectory;
      await mkdir(existing ? folders.parent : ancestor, { recursive: true, mode: 0o700 });
      value.testHooks.inspect = async pathname => {
        const stat = await lstat(pathname, { bigint: true });
        if (pathname === ancestor) stat.uid = BigInt(process.getuid()) + 1n;
        return stat;
      };
      assert.equal((await admission(value)).result.kind, 'stop');
    });
  });
}
for (const location of ['supplied logs', 'state']) {
  storeTest('X3: 0755 ' + location + ' is accepted before and after store creation', posixOnly, async () => {
    await withFixture(async root => {
      const value = settings(root, { testHooks: { lockPlatform: 'linux' } });
      if (location === 'state') delete value.logDirectory;
      const ancestor = value.logDirectory ?? value.stateDirectory;
      await mkdir(ancestor, { mode: 0o755 }); await chmod(ancestor, 0o755);
      for (let attempt = 0; attempt < 2; attempt++) {
        assert.equal((await admission(value)).result.logging, true);
        assert.equal((await lstat(ancestor)).mode & 0o777, 0o755);
        assert.equal((await lstat(resolveUsageFolders(value).parent)).mode & 0o777, 0o700);
      }
    });
  });
}
for (const kind of ['sticky', 'root-owned']) {
  storeTest('X3: a safe ' + kind + ' ancestor is accepted before and after store creation', posixOnly, async () => {
    await withFixture(async root => {
      const value = settings(root, { testHooks: { lockPlatform: 'linux' } });
      await mkdir(value.logDirectory, { mode: 0o700 });
      await chmod(value.logDirectory, kind === 'sticky' ? 0o1777 : 0o755);
      value.testHooks.inspect = async pathname => {
        const stat = await lstat(pathname, { bigint: true });
        if (kind === 'root-owned' && pathname === value.logDirectory) stat.uid = 0n;
        return stat;
      };
      for (let attempt = 0; attempt < 2; attempt++) assert.equal((await admission(value)).result.logging, true);
    });
  });
}

test('X3: a root-owned usage parent is still private to the process user', {
  skip: process.platform === 'win32' || process.getuid?.() === 0 ? 'Requires a non-root POSIX process' : false,
}, async () => {
  await withFixture(async root => {
    const value = settings(root), { parent } = resolveUsageFolders(value);
    await mkdir(parent, { recursive: true, mode: 0o700 });
    value.testHooks = { inspect: async pathname => {
      const stat = await lstat(pathname, { bigint: true });
      if (pathname === parent) stat.uid = 0n;
      return stat;
    } };
    assert.equal((await admission(value)).result.kind, 'stop');
  });
});

storeTest('X3: a 0755 state directory supports private choices across restarts', posixOnly, async () => {
  await withFixture(async root => {
    const value = settings(root, { testHooks: { lockPlatform: 'linux' } });
    await mkdir(value.stateDirectory, { mode: 0o755 }); await chmod(value.stateDirectory, 0o755);
    let session = (await openUsageLog(value)).session('client', 'unknown');
    assert.equal((await session.admit(true)).logging, true);
    value.permission = async () => { throw new Error('fabricated refusal'); };
    assert.equal((await session.admit(true)).kind, 'stop');
    delete value.permission;
    assert.equal((await session.continueWithoutLog('yes')).persisted, true);
    const choice = join(value.stateDirectory, 'usage-choice.json');
    assert.equal((await lstat(choice)).mode & 0o777, 0o600);
    session = (await openUsageLog(value)).session('client', 'unknown');
    assert.equal((await session.admit(true)).logging, false);
    assert.equal((await session.continueWithLog()).status, 'resumed');
    await assert.rejects(readFile(choice), { code: 'ENOENT' });
    assert.equal((await lstat(value.stateDirectory)).mode & 0o777, 0o755);
  });
});

for (const mode of [0o755, 0o777]) {
  (mode === 0o755 ? storeTest : test)('X3: nearest creation ancestor mode ' + mode.toString(8) + ' follows the ancestor rule', posixOnly, async () => {
    await withFixture(async root => {
      await chmod(root, mode);
      const value = settings(root, { testHooks: { lockPlatform: 'linux' } });
      const { result } = await admission(value);
      assert.equal(result.kind, mode === 0o755 ? 'run' : 'stop');
      if (mode === 0o755) assert.equal(result.logging, true);
      else assert.deepEqual(await readdir(root), []);
    });
  });
}
test('X3: a trailing separator cannot hide an unsafe supplied directory', posixOnly, async () => {
  await withFixture(async root => {
    const value = settings(root, { logDirectory: join(root, 'logs') + '/', testHooks: { lockPlatform: 'linux' } });
    await mkdir(resolveUsageFolders(value).parent, { recursive: true, mode: 0o700 });
    await chmod(join(root, 'logs'), 0o777);
    assert.equal((await admission(value)).result.kind, 'stop');
  });
});

test('D8: a throwing service check refuses the folder without exposing its error', async () => {
  await withFixture(async root => {
    let checked = 0;
    const { log, result } = await admission(settings(root, {
      check: async () => { checked++; throw Error('fabricated private detail'); },
    }));
    assert.equal(checked, 1);
    assert.equal(log.state, 'unusable');
    assert.equal(result.kind, 'stop');
    assert.doesNotMatch(JSON.stringify(result), /fabricated private detail/);
    assert.deepEqual(await readdir(root), []);
  });
});

test('POSIX per-process folders cannot hide unsafe parent permissions', {
  skip: process.platform === 'win32' ? 'POSIX mode bits do not apply on Windows' : false,
}, async () => {
  await withFixture(async root => {
    const value = settings(root, { sharing: 'per-process' });
    const folders = resolveUsageFolders(value);
    await mkdir(folders.directory, { recursive: true, mode: 0o700 });
    await chmod(folders.parent, 0o755);
    assert.equal((await admission(value)).result.kind, 'stop');
  });
});

test('POSIX refuses an unsafe existing process folder or nearest creation ancestor', {
  skip: process.platform === 'win32' ? 'POSIX mode bits do not apply on Windows' : false,
}, async () => {
  await withFixture(async root => {
    const value = settings(root, { sharing: 'per-process' });
    const folders = resolveUsageFolders(value);
    await mkdir(folders.directory, { recursive: true, mode: 0o700 });
    await chmod(folders.directory, 0o755);
    assert.equal((await admission(value)).result.kind, 'stop');
    await rm(join(root, 'logs'), { recursive: true });
    await mkdir(join(root, 'logs'), { mode: 0o775 });
    await chmod(join(root, 'logs'), 0o775);
    assert.equal((await admission(settings(root))).result.kind, 'stop');
  });
});

test('dot components are refused rather than hiding a redirected ancestor', async () => {
  await withFixture(async root => {
    const logDirectory = join(root, 'logs') + '/child/../store';
    assert.equal((await admission(settings(root, { logDirectory }))).result.kind, 'stop');
  });
});

test('D9 and A3a: open, session, maintain(false) and admit(false) do no I/O', async () => {
  await withFixture(async root => {
    const io = [];
    const callbacks = [];
    const log = await openUsageLog(settings(root, {
      check: async () => { callbacks.push('check'); throw Error('check before readiness'); },
      prepare: async () => { callbacks.push('prepare'); throw Error('prepare before readiness'); },
      testHooks: { io: (...args) => io.push(args) },
    }));
    const session = log.session('client', 'unknown');
    await log.maintain(false);
    assert.deepEqual(await session.admit(false), { kind: 'run', logging: false });
    assert.deepEqual(io, []);
    assert.deepEqual(callbacks, []);
    assert.deepEqual(await readdir(root), []);
  });
});

test('D10: sharing selects the parent or a process UUID child, never a session UUID', async () => {
  await withFixture(async root => {
    const shared = resolveUsageFolders(settings(root));
    const separate = resolveUsageFolders(settings(root, { sharing: 'per-process' }));
    assert.equal(shared.directory, shared.parent);
    assert.equal(dirname(separate.directory), separate.parent);
    assert.match(separate.directory.slice(separate.parent.length + 1), /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
    assert.equal(resolveUsageFolders(settings(root, { sharing: 'per-process' })).directory, separate.directory);
    const log = await openUsageLog(settings(root));
    assert.notEqual(log.session('client', 'unknown').id, separate.directory.slice(separate.parent.length + 1));
  });
});

nativeTest('A8b: Windows default uses injected LOCALAPPDATA, never the state folder', async () => {
  await withFixture(async root => {
    const localAppData = join(root, 'local-app-data');
    await mkdir(localAppData, { mode: 0o700 });
    const value = settings(root, { logDirectory: undefined,
      testHooks: { platform: 'win32', localAppData } });
    assert.equal(resolveUsageFolders(value).parent, join(localAppData, 'fabricated-service', 'usage-log'));
    assert.equal((await admission(value)).result.kind, 'run');
    assert.deepEqual(await readdir(root), ['local-app-data']);
  });
});

test('A8c: missing, relative, UNC or device LOCALAPPDATA makes Windows unusable', async () => {
  await withFixture(async root => {
    for (const localAppData of [undefined, '', 'relative', '\\\\fabricated\\share', '\\\\?\\C:\\fabricated']) {
      const { result } = await admission(settings(root, { logDirectory: undefined,
        testHooks: { platform: 'win32', localAppData } }));
      assert.equal(result.kind, 'stop');
    }
  });
});

test('Windows rejects a mapped path whose nearest existing ancestor resolves to UNC', async () => {
  await withFixture(async root => {
    const seen = [];
    const { result } = await admission(settings(root, {
      testHooks: { platform: 'win32', nativeRealpath: async path => {
        seen.push(path); return '\\\\fabricated\\share';
      } },
    }));
    assert.deepEqual(seen, [root]);
    assert.equal(result.kind, 'stop');
  });
});

test('POSIX refuses a parent owned by another user', {
  skip: process.platform === 'win32' ? 'POSIX user ownership does not apply on Windows' : false,
}, async () => {
  await withFixture(async root => {
    const parent = join(root, 'logs', 'usage-log');
    await mkdir(parent, { recursive: true, mode: 0o700 });
    const { result } = await admission(settings(root, { testHooks: { inspect: async path => {
      const value = await lstat(path, { bigint: true });
      if (path === parent) value.uid += 1n;
      return value;
    } } }));
    assert.equal(result.kind, 'stop');
  });
});

test('an existing non-directory path is refused', async () => {
  await withFixture(async root => {
    const path = join(root, 'file');
    await writeFile(path, 'fabricated', { mode: 0o600 });
    const io = [];
    assert.equal((await admission(settings(root, { logDirectory: join(path, 'logs'),
      testHooks: { io: (...args) => io.push(args) } }))).result.kind, 'stop');
    assert.deepEqual(io[io.length - 1], ['lstat', path]);
    assert.equal(await readFile(path, 'utf8'), 'fabricated');
  });
});

nativeTest('read-only folder checks preserve foreign files in the resolved folder', async () => {
  await withFixture(async root => {
    const resolved = join(root, 'logs');
    await mkdir(resolved, { mode: 0o700 });
    for (const name of ['active.jsonl', 'segment-x.jsonl']) {
      await writeFile(join(resolved, name), 'fabricated foreign bytes', { mode: 0o600 });
    }
    const { log, result } = await admission(settings(root));
    assert.equal(result.kind, 'run');
    await log.maintain(true);
    for (const name of ['active.jsonl', 'segment-x.jsonl']) {
      assert.equal(await readFile(join(resolved, name), 'utf8'), 'fabricated foreign bytes');
    }
    assert.deepEqual((await readdir(resolved)).sort(), ['active.jsonl', 'segment-x.jsonl', 'usage-log']);
    const owned = await readdir(join(resolved, 'usage-log'));
    assert.ok(owned.every(name => ['.usage-log-store', '.usage.lock', '.usage-lock.d'].includes(name)));
  });
});

test('a missing parent remains absent during maintain(true)', async () => {
  await withFixture(async root => {
    const log = await openUsageLog(settings(root));
    await log.maintain(true);
    assert.deepEqual(await readdir(root), []);
  });
});

test('C3c: disabled maintenance creates no missing log parent or ancestors', async () => {
  await withFixture(async root => {
    const value = settings(root, { enabled: false, logDirectory: join(root, 'absent', 'nested', 'logs') });
    await (await openUsageLog(value)).maintain(true);
    assert.deepEqual(await readdir(root), []);
    for (const pathname of [join(root, 'absent'), join(root, 'absent', 'nested'), value.logDirectory, resolveUsageFolders(value).parent]) {
      await assert.rejects(lstat(pathname), { code: 'ENOENT' });
    }
  });
});

test('disabled logging leaves the choice and log folders untouched at either readiness', async () => {
  await withFixture(async root => {
    const io = [], value = settings(root, { enabled: false, testHooks: { io: (...args) => io.push(args) } });
    await mkdir(value.stateDirectory, { mode: 0o700 });
    const choice = join(value.stateDirectory, 'usage-choice.json');
    const off = '{"format":1,"choice":"off","at":"2026-01-31T12:34:56.789Z"}';
    await writeFile(choice, off, { mode: 0o600 });
    let prepared = false;
    value.prepare = async () => { prepared = true; };
    const log = await openUsageLog(value), session = log.session('client', 'unknown');
    assert.deepEqual(await session.admit(false), { kind: 'run', logging: false });
    assert.deepEqual(io, []);
    assert.deepEqual(await session.admit(true), { kind: 'run', logging: false });
    assert.equal(prepared, false);
    assert.deepEqual(io, []);
    assert.equal(await readFile(choice, 'utf8'), off);
    await assert.rejects(lstat(join(root, 'logs')), { code: 'ENOENT' });
  });
});
