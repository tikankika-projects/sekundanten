import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';
import { requireNativePython } from './python-precondition.mjs';
import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { chmod, lstat, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { openInHeldDirectory, directoryFlags, flushFile, openFlags, openRegular, pathHandleStat, pathAncestors, replaceFile, reservedName, sameIdentity, samePath, storedBase, synchroniseDirectory, validStoredSegment, verifyComponent, withinPath } from '../dist/platform.js';
import { workspaceReadAdmitted } from '../dist/workspace-read.js';
import { Diagnostics } from '../dist/diagnostics.js';
import { acquireLock, discoverInterpreter, interpreterCandidates, lockReady } from '../dist/python-lock.js';

const unresolved = async command => command;
const ioError = code => Object.assign(new Error('Fabricated failure'), { code });
test('Windows drive and UNC paths use native separators, volume boundaries and case folding', () => {
  assert.ok(samePath('C:\\Study\\Notes', 'c:/study/notes', 'win32'));
  assert.ok(withinPath('C:\\Study', 'c:/STUDY/notes', 'win32'));
  assert.ok(!withinPath('C:\\Study', 'C:\\Study-other', 'win32'));
  assert.ok(!withinPath('C:\\Study', 'D:\\Study\\notes', 'win32'));
  assert.throws(() => withinPath('\\\\host\\share', '\\\\host\\share\\note', 'win32'), { code: 'UNC_UNSUPPORTED' });

  assert.deepEqual(pathAncestors('C:\\Study\\Notes', 'win32'), ['C:\\', 'C:\\Study', 'C:\\Study\\Notes']);
  assert.deepEqual(pathAncestors('\\\\host\\share\\Study', 'win32'), ['\\\\host\\share\\', '\\\\host\\share\\Study']);
  assert.ok(!samePath('/Study/Notes', '/study/notes', 'darwin'));
  assert.ok(!samePath('/Study/Notes', '/study/notes', 'linux'));
});
test('stored names avoid Windows devices and illegal suffixes while titles need no rewriting', () => {
  for (const name of ['CON', 'nul.txt', 'COM1', 'lpt9', 'COM¹', 'trailing.', 'trailing ']) assert.ok(reservedName(name));
  for (const title of ['CON', 'NUL', 'aux.', 'LPT1', 'Fabricated: title?']) {
    const stored = storedBase(title, 'Material', 'win32');
    assert.ok(validStoredSegment(stored + '.md', 'win32'));
    assert.ok(!reservedName(stored));
  }
  for (const name of ['a:b', 'a?', 'a|b', 'COM1.md', 'folder.', '..', 'C:\\note']) assert.ok(!validStoredSegment(name, 'win32'));
});
test('optional filesystem flags are feature-tested and bigint zero is unknown', () => {
  assert.equal(openFlags(2, 'win32', {}), 2);
  assert.equal(openFlags(2, 'win32', { O_NOFOLLOW: 4 }), 6);
  assert.equal(openFlags(2, 'linux', { O_NONBLOCK: 8 }), 10);
  assert.equal(openFlags(2, 'darwin', { O_NOFOLLOW: 4 }, true), 2 | 0x20000000);
  assert.equal(typeof directoryFlags(), 'number');
  assert.ok(sameIdentity({ dev: 1n, ino: 9007199254740993n }, { dev: 1n, ino: 9007199254740993n }));
  assert.ok(!sameIdentity({ dev: 1n, ino: 9007199254740993n }, { dev: 1n, ino: 9007199254740992n }));
  assert.ok(!sameIdentity({ dev: 1n, ino: 0n }, { dev: 1n, ino: 0n }));
});
test('directory sync suppresses only Windows refusal codes and always closes opened handles', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sek-directory-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const identity = await lstat(root, { bigint: true });
  const identityOpener = async () => ({ stat: async () => identity, close: async () => {} });
  let closed = 0;
  const opener = async () => ({ stat: async () => identity, sync: async () => { throw ioError('EPERM'); }, close: async () => { closed++; } });
  await synchroniseDirectory(root, 'win32', opener, identityOpener);
  assert.equal(closed, 1);
  await assert.rejects(synchroniseDirectory('fabricated', 'linux', opener), { code: 'EPERM' });
  await assert.rejects(synchroniseDirectory(root, 'win32', async () => { throw ioError('EIO'); }), { code: 'EIO' });
  await assert.rejects(synchroniseDirectory(root, 'win32', async () => ({ stat: async () => identity, sync: async () => { throw ioError('EIO'); }, close: async () => { closed++; } }), identityOpener), { code: 'EIO' });
  assert.equal(closed, 3);
});
test('Windows file flush requests write access and file sync failures propagate', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sek-flush-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'fabricated.txt'); await writeFile(path, 'Fabricated bytes\n');
  await flushFile(path, 'win32', async (name, writable) => { assert.equal(writable, true); return openRegular(name, writable); });
  await assert.rejects(flushFile(path, 'win32', async (name, writable) => {
    const handle = await openRegular(name, writable); handle.sync = async () => { throw ioError('EIO'); }; return handle;
  }), { code: 'EIO' });
  assert.equal(await readFile(path, 'utf8'), 'Fabricated bytes\n');
});
test('replacement retries are bounded without unlinking or swallowing other failures', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sek-replacement-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'source.txt'), target = join(root, 'target.txt');
  await writeFile(source, 'Fabricated source\n'); await writeFile(target, 'Fabricated target\n');
  let attempts = 0; const pauses = [];
  await replaceFile(source, target, 'win32', async () => { if (++attempts < 3) throw ioError('EBUSY'); }, async ms => { pauses.push(ms); });
  assert.equal(attempts, 3); assert.deepEqual(pauses, [10, 20]);
  attempts = 0;
  await assert.rejects(replaceFile(source, target, 'win32', async () => { attempts++; throw ioError('EPERM'); }, async () => {}), { code: 'FILE_OPEN', message: 'Another program has the file open.' });
  assert.equal(attempts, 4);
  await assert.rejects(replaceFile(source, target, 'win32', async () => { throw ioError('EIO'); }), { code: 'EIO' });
  await assert.rejects(replaceFile('old', 'new', 'linux', async () => { throw ioError('EBUSY'); }), { code: 'EBUSY' });
});
test('interpreter priority, explicit overrides and CRLF handshakes are portable', () => {
  assert.deepEqual(interpreterCandidates('win32'), [{ command: 'py', args: ['-3'] }, { command: 'python', args: [] }]);
  assert.deepEqual(interpreterCandidates('linux'), [{ command: 'python3', args: [] }]);
  assert.deepEqual(interpreterCandidates('win32', 'C:\\Python\\python.exe'), [{ command: 'C:\\Python\\python.exe', args: [] }]);
  assert.deepEqual(interpreterCandidates('win32', 'C:\\Users\\fabricated\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe'), []);
  assert.deepEqual(interpreterCandidates('win32', ''), []);
  for (const output of ['locked\n', 'locked\r\n']) assert.ok(lockReady(output));
  for (const output of ['unlocked\n', 'locked', 'locked\nextra']) assert.ok(!lockReady(output));
});
function fakeSpawn(replies, calls) {
  return (command, args) => {
    calls.push([command, args]);
    const child = new EventEmitter(); child.stdout = new PassThrough();
    child.kill = () => { queueMicrotask(() => child.emit('close', 1)); return true; };
    const reply = replies.shift();
    queueMicrotask(() => {
      if (reply?.error) child.emit('error', ioError('ENOENT'));
      else if (!reply?.hang) { child.stdout.write(reply?.output ?? ''); child.emit('close', reply?.code ?? 0); }
    });
    return child;
  };
}
test('interpreter validation falls back, rejects Store aliases and fails closed on broken runtimes', async () => {
  const calls = [];
  assert.equal(await discoverInterpreter(Date.now() + 1000, { platform: 'win32', resolveExecutable: unresolved, spawnProcess: fakeSpawn([{ error: true }, { output: 'C:\\Python\\python.exe\r\n' }], calls) }), 'C:\\Python\\python.exe');
  assert.deepEqual(calls.map(call => call[0]), ['py', 'python']);
  for (const replies of [[{ code: 1 }, { error: true }], [{ output: 'C:\\Microsoft\\WindowsApps\\python.exe\n' }, { output: '' }], [{ output: 'noise\nmore\n' }, { code: 1 }]])
    await assert.rejects(discoverInterpreter(Date.now() + 1000, { platform: 'win32', resolveExecutable: unresolved, spawnProcess: fakeSpawn(replies, []) }), { code: 'WRITER_UNAVAILABLE' });
  await assert.rejects(discoverInterpreter(Date.now() + 1000, { resolveExecutable: unresolved, spawnProcess: () => { throw ioError('ENOENT'); } }), { code: 'WRITER_UNAVAILABLE' });
  const overrideCalls = [];
  await assert.rejects(discoverInterpreter(Date.now() + 1000, { override: 'fabricated-python', resolveExecutable: unresolved, spawnProcess: fakeSpawn([{ error: true }], overrideCalls) }), { code: 'WRITER_UNAVAILABLE' });
  assert.equal(overrideCalls.length, 1);
});
test('interpreter probes terminate inside their deadline', async () => {
  const started = Date.now();
  await assert.rejects(discoverInterpreter(Date.now() + 40, { platform: 'win32', resolveExecutable: unresolved, spawnProcess: fakeSpawn([{ hang: true }], []) }), { code: 'WRITER_UNAVAILABLE' });
  assert.ok(Date.now() - started < 500);
});
for (const platform of ['win32', 'linux']) test(`cold interpreter probe keeps the ${platform} allowance`, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const started = Promise.withResolvers();
  let child, killed = false;
  const probing = discoverInterpreter(Date.now() + 5000, { platform, resolveExecutable: unresolved,
    spawnProcess: () => {
      child = new EventEmitter(); child.stdout = new PassThrough();
      child.kill = () => { killed = true; queueMicrotask(() => child.emit('close', 1)); return true; };
      queueMicrotask(started.resolve);
      return child;
    } });
  const result = platform === 'win32' ? probing : assert.rejects(probing, { code: 'WRITER_UNAVAILABLE' });
  await started.promise;
  t.mock.timers.tick(1500);
  if (platform === 'win32') {
    assert.equal(killed, false);
    child.stdout.write('C:\\Python\\python.exe\n'); child.emit('close', 0);
    assert.equal(await result, 'C:\\Python\\python.exe');
  } else {
    await result;
    assert.equal(killed, true);
  }
});
async function nativeLockExclusion(t, afterAcquire = async () => {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sek-lock-')));
  t.after(() => rm(root, { recursive: true, force: true,
    ...(process.platform === 'win32' ? { maxRetries: 5, retryDelay: 100 } : {}) }));
  const helper = join(process.cwd(), 'dist/own-work-lock.py'), path = join(root, 'workspace.lock');
  const first = await acquireLock(helper, path);
  let interpreter;
  try {
    await afterAcquire(path);
    interpreter = await discoverInterpreter(Date.now() + 2000);
    const contender = spawn(interpreter, [helper, path, '0.08'], { stdio: ['pipe', 'pipe', 'pipe'] });
    const ended = new Promise(resolve => contender.once('close', resolve));
    let output = ''; contender.stdout.on('data', bytes => { output += bytes; });
    try {
      if (process.platform === 'win32') assert.equal(await ended, 75);
      else await new Promise(resolve => setTimeout(resolve, 120));
      assert.equal(output, '');
    } finally { contender.kill(); await ended; }
  } finally { await first(); }
  const child = spawn(interpreter, [helper, path, '1'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const ended = new Promise(resolve => child.once('close', resolve));
  try {
    await new Promise((resolve, reject) => { child.once('error', reject); child.stdout.once('data', bytes => {
      if (lockReady(String(bytes))) resolve(); else reject(new Error('Helper did not acquire the lock'));
    }); });
  } finally { child.kill(); await ended; }
  const reacquired = await acquireLock(helper, path);
  try { reacquired.verify(); }
  finally { await reacquired(); }
  await readFile(path);
}

test('a failed native lock assertion releases ownership before fixture hooks', async t => {
  if (!await requireNativePython(t)) return;
  const hooks = [], failure = new Error('Fabricated assertion failure');
  let pathname;
  try {
    await assert.rejects(nativeLockExclusion({ after: hook => hooks.push(hook) }, async path => {
      pathname = path; throw failure;
    }), error => error === failure);
    const release = await acquireLock(join(process.cwd(), 'dist/own-work-lock.py'), pathname);
    try { release.verify(); }
    finally { await release(); }
  } finally {
    for (const hook of hooks.reverse()) await hook();
  }
});

test('the native lock excludes a second process, survives helper death and is never unlinked', async t => {
  if (!await requireNativePython(t)) return;
  await nativeLockExclusion(t);
});

test('Windows diagnostics skip only the POSIX mode policy', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sek-diagnostic-policy-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  await chmod(root, 0o755);
  const row = { timestamp: new Date().toISOString(), requestId: '11111111-1111-4111-8111-111111111111', instanceId: '22222222-2222-4222-8222-222222222222',
    operation: 'support_discover', outcome: 'prepared', build: 'a'.repeat(64), releaseIdentity: 'b'.repeat(64), prepared: [] };
  if (process.platform !== 'win32') assert.equal(await new Diagnostics(root, 'linux').append(row), 'unavailable');
  const log = new Diagnostics(root, 'win32');
  assert.equal(await log.append(row), 'recorded');
  assert.equal(await log.append({ ...row, text: 'Fabricated forbidden field' }), 'unavailable');
  await writeFile(log.path, 'Fabricated corrupt log');
  assert.equal(await log.append(row), 'unavailable');
});

test('Windows fallback checks path metadata around each handle when optional flags are absent', async t => {
  const root = await realpath(await mkdtemp(join(await fixtureTemporaryParent(), 'sek-no-follow-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pathname = join(root, 'fabricated.txt'); await writeFile(pathname, 'Fabricated bytes.');
  const stat = await lstat(pathname, { bigint: true });
  let opened = 0, closed = 0, inspected = 0;
  const handle = { stat: async () => stat, close: async () => { closed++; } };
  const adapters = { platform: 'win32', flags: {}, inspect: async () => { inspected++; return stat; },
    opener: async (_path, flags) => { opened++; assert.equal(flags & constants.O_ACCMODE, 0); return handle; } };
  await (await openRegular(pathname, false, false, adapters)).close();
  assert.equal(inspected, 5); assert.equal(opened, 3); assert.equal(closed, 3);
  await assert.rejects(openRegular(pathname, false, false, { ...adapters,
    inspect: async () => ({ ...stat, isFile: () => true, isSymbolicLink: () => true }) }), { code: 'UNSAFE_FILE' });
  assert.equal(opened, 3);
});
test('case aliases cannot expose service-private entries on Windows', () => {
  for (const platform of ['win32']) for (const path of ['_SYSTEM/logs', 'portfolio/DESKTOP.INI', '.SEKUNDANTEN.JSON', 'portfolio/.JOURNAL/record'])
    assert.equal(workspaceReadAdmitted(path, platform), false);
  assert.equal(workspaceReadAdmitted('portfolio/DESKTOP.INI', 'linux'), false);
});

for (const kind of ['symbolic link', 'junction', 'redirection', 'cloud placeholder', 'unreadable']) {
  test(`Windows component policy handles a simulated ${kind}`, async () => {
    const pathname = 'C:\\Study\\Fabricated';
    const adapters = { platform: 'win32', inspect: async () => {
      if (kind === 'unreadable') throw ioError('EACCES');
      return { isSymbolicLink: () => ['symbolic link', 'junction'].includes(kind), reparsePoint: kind === 'cloud placeholder' };
    }, canonical: async name => kind === 'redirection' ? 'D:\\Elsewhere' : name.toLowerCase() };
    if (kind === 'cloud placeholder') assert.equal((await verifyComponent(pathname, adapters)).reparsePoint, true);
    else await assert.rejects(verifyComponent(pathname, adapters), { code: kind === 'unreadable' ? 'EACCES' : 'UNSAFE_PATH' });
  });
}

test('Windows handle identity inspection retries transient opens without admitting an unverifiable file', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sek-handle-retry-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pathname = join(root, 'Fabricated.txt'); await writeFile(pathname, 'Fabricated bytes.');
  const identity = await lstat(pathname, { bigint: true });
  let calls = 0, closed = 0;
  const opener = async () => {
    calls++;
    if (calls < 3) throw ioError('EPERM');
    return { stat: async () => identity, close: async () => { closed++; } };
  };
  assert.ok(sameIdentity(await pathHandleStat(pathname, false, 'win32', lstat, opener), identity));
  assert.equal(calls, 3); assert.equal(closed, 1);
  calls = 0;
  await assert.rejects(pathHandleStat(pathname, false, 'win32', lstat, async () => {
    calls++; throw ioError('EACCES');
  }), { code: 'EACCES' });
  assert.equal(calls, 5);
  calls = 0;
  await assert.rejects(pathHandleStat(pathname, false, 'win32', lstat, async () => {
    calls++; throw ioError('EIO');
  }), { code: 'EIO' });
  assert.equal(calls, 1);
});

test('held-directory absence distinguishes a removed folder from unavailable procfs', async () => {
  for (const nlink of [0, 0n, 1, 1n]) {
    const directory = { fd: 42, stat: async () => ({ isDirectory: () => true, nlink }) };
    await assert.rejects(openInHeldDirectory(directory, 'fabricated', 0, 0o600, async () => { throw ioError('ENOENT'); }),
      { code: nlink === 0 || nlink === 0n ? 'WORKSPACE_BINDING_CHANGED' : 'WRITER_UNAVAILABLE' });
  }
  const original = ioError('EIO');
  await assert.rejects(openInHeldDirectory({ fd: 42 }, 'fabricated', 0, 0o600, async () => { throw original; }), error => error === original);
});

test('stored bases preserve Unicode on every platform and replace only unsafe filename characters', () => {
  for (const platform of ['darwin', 'linux', 'win32']) {
    assert.equal(storedBase('Årlig läsning – övning', 'Material', platform), 'Årlig läsning – övning');
    assert.equal(storedBase('O\u0308vning åäö', 'Material', platform), 'Övning åäö');
    assert.equal(storedBase('Test: a/b\\c?', 'Material', platform), 'Test  a b c');
    const long = storedBase('🎓'.repeat(100), 'Material', platform);
    assert.ok(Buffer.byteLength(long + ' 100.md') <= 255);
    assert.ok(validStoredSegment(long + '.md', platform));
  }
});

test('Windows device stems with extensions become saveable names', () => {
  for (const [title, expected] of [['aux.tar', 'file aux.tar'], ['CON.v2', 'file CON.v2'], ['nul. test', 'file nul. test']]) {
    const base = storedBase(title, 'Utan titel', 'win32');
    assert.equal(base, expected);
    assert.ok(validStoredSegment(base + '.md', 'win32'));
  }
});

test('stored bases shorten divided words only at whitespace in the last 30 code points', () => {
  const cases = [
    ['short title', 'A short title', 'A short title'],
    ['nearby boundary', 'x'.repeat(90) + ' dividedword', 'x'.repeat(90)],
    ['last boundary', 'x'.repeat(75) + ' middle dividedwordlongeragain', 'x'.repeat(75) + ' middle'],
    ['first boundary in window', 'x'.repeat(70) + ' ' + 'y'.repeat(40), 'x'.repeat(70)],
    ['boundary before window', 'x'.repeat(69) + ' ' + 'y'.repeat(40), 'x'.repeat(69) + ' ' + 'y'.repeat(30)],
    ['no boundary', 'x'.repeat(105), 'x'.repeat(100)],
    ['complete title at limit', 'x'.repeat(90) + ' ' + 'y'.repeat(9), 'x'.repeat(90) + ' ' + 'y'.repeat(9)],
    ['word ends at limit', 'x'.repeat(90) + ' ' + 'y'.repeat(9) + ' next', 'x'.repeat(90) + ' ' + 'y'.repeat(9)],
    ['Unicode whitespace', 'å'.repeat(90) + '\u00a0' + 'ö'.repeat(20), 'å'.repeat(90)],
    ['window counts code points', 'x'.repeat(70) + ' ' + '🎓'.repeat(20) + 'a'.repeat(20), 'x'.repeat(70)],
    ['Unicode code points and byte limit', '🎓'.repeat(54) + ' ' + '界'.repeat(10), '🎓'.repeat(54)],
    ['byte-limited window counts code points', '界'.repeat(50) + ' ' + '🎓'.repeat(30), '界'.repeat(50)],
    ['byte limit without boundary', '🎓'.repeat(70), '🎓'.repeat(60)],
    ['word ends at byte limit', '🎓'.repeat(50) + ' ' + '界'.repeat(13) + ' next', '🎓'.repeat(50) + ' ' + '界'.repeat(13)],
  ];
  for (const platform of ['darwin', 'linux', 'win32']) {
    for (const [label, title, expected] of cases) {
      const actual = storedBase(title, 'Material', platform);
      assert.equal(actual, expected, platform + ': ' + label);
      assert.ok(Array.from(actual).length <= 100);
      assert.ok(Buffer.byteLength(actual) <= 240);
    }
  }
});

test('stored names remove format controls and lone surrogates but keep complete characters', () => {
  for (const platform of ['darwin', 'linux', 'win32']) {
    for (const [title, expected] of [['ab\u202Ecd', 'abcd'], ['a\u200b\u030a', 'å'], ['\u200B\u2066', 'Utan titel'], ['a\ud800b\udc00', 'ab'], ['🎓', '🎓']])
      assert.equal(storedBase(title, 'Utan titel', platform), expected);
  }
});
