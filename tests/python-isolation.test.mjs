import { testTime } from './time.mjs';
import { requireNativePython } from './python-precondition.mjs';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { acquireLock, discoverInterpreter, PythonNotFoundError, PythonStartingSlowlyError } from '../dist/python-lock.js';

test('the native Python precondition skips only a missing interpreter on Windows', async t => {
  const required = process.env.SEK_REQUIRE_PYTHON;
  delete process.env.SEK_REQUIRE_PYTHON;
  t.after(() => {
    if (required === undefined) delete process.env.SEK_REQUIRE_PYTHON;
    else process.env.SEK_REQUIRE_PYTHON = required;
  });
  const skips = [], context = { skip: reason => skips.push(reason) };
  const missingError = new PythonNotFoundError();
  const missing = async () => { throw missingError; };
  for (const platform of ['darwin', 'linux']) {
    assert.equal(await requireNativePython(context, { platform, discover: () => assert.fail('POSIX must retain its native backend checks') }), true);
  }
  assert.equal(await requireNativePython(context, { platform: 'win32', discover: async () => 'C:\\Python\\python.exe' }), true);
  assert.equal(skips.length, 0);
  assert.equal(await requireNativePython(context, { platform: 'win32', discover: missing }), false);
  assert.equal(skips.length, 1);
  process.env.SEK_REQUIRE_PYTHON = '1';
  await assert.rejects(requireNativePython(context, { platform: 'win32', discover: missing }), error => error === missingError);
  delete process.env.SEK_REQUIRE_PYTHON;
  for (const error of [new PythonStartingSlowlyError(), Object.assign(new Error('Fabricated writer failure'), { code: 'WRITER_UNAVAILABLE' })]) {
    await assert.rejects(requireNativePython(context, { platform: 'win32', discover: async () => { throw error; } }), actual => actual === error);
  }
  assert.equal(skips.length, 1);
});

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sek-python-isolation-')));
  t.after(() => rm(root, { recursive: true, force: true })); return root;
}
test('an idle unreleased Python helper cannot keep its parent alive and releases on EOF', async t => {
  if (!await requireNativePython(t)) return;
  const root = await fixture(t), helper = resolve('dist/own-work-lock.py'), pathname = join(root, 'workspace.lock');
  const module = pathToFileURL(resolve('dist/python-lock.js')).href;
  const source = `import { acquireLock } from ${JSON.stringify(module)};
    const release = await acquireLock(process.argv[1], process.argv[2]);
    release.verify(); process.stdout.write('held');`;
  const result = await promisify(execFile)(process.execPath,
    ['--input-type=module', '-e', source, helper, pathname], { timeout: testTime(5000) });
  assert.equal(result.stdout, 'held');
  assert.equal(result.stderr, '');
  const next = await acquireLock(helper, pathname);
  try { next.verify(); }
  finally { await next(); }
});

test('an awaited Python release keeps its parent alive until the helper closes', async t => {
  if (!await requireNativePython(t)) return;
  const root = await fixture(t), helper = resolve('dist/own-work-lock.py'), pathname = join(root, 'workspace.lock');
  const module = pathToFileURL(resolve('dist/python-lock.js')).href;
  const source = `import { acquireLock } from ${JSON.stringify(module)};
    import { spawn } from 'node:child_process';
    const release = await acquireLock(process.argv[1], process.argv[2], { spawnProcess: (...args) => {
      const child = spawn(...args);
      if (!args[1].includes('-c')) {
        const end = child.stdin.end.bind(child.stdin);
        child.stdin.end = () => { setTimeout(end, 100).unref(); return child.stdin; };
      }
      return child;
    } });
    const completed = release();
    try { release.verify(); throw new Error('Released lock must not verify'); }
    catch (error) { if (error.code !== 'WRITER_UNAVAILABLE') throw error; }
    await completed; process.stdout.write('released');`;
  const result = await promisify(execFile)(process.execPath,
    ['--input-type=module', '-e', source, helper, pathname], { timeout: testTime(5000) });
  assert.equal(result.stdout, 'released'); assert.equal(result.stderr, '');
  const next = await acquireLock(helper, pathname);
  try { next.verify(); }
  finally { await next(); }
});

test('Python probes and lock helpers use isolated imports and a private neutral cwd', async t => {
  if (!await requireNativePython(t)) return;
  const root = await fixture(t), calls = [];
  const spawnProcess = (command, args, options) => {
    calls.push({ command, args, options }); return spawn(command, args, options);
  };
  await discoverInterpreter(Date.now() + 2000, { spawnProcess });
  assert.ok(calls[0].args.includes('-I')); assert.ok(calls[0].args.includes('-S'));
  assert.ok(calls[0].options.cwd); assert.notEqual(calls[0].options.cwd, process.cwd()); assert.notEqual(calls[0].options.cwd, root);
  calls.length = 0;
  const release = await acquireLock(resolve('dist/own-work-lock.py'), join(root, 'workspace.lock'), { spawnProcess });
  try {
    assert.equal(calls.length, 1, 'the successful interpreter probe is reused');
    assert.equal(calls[0].args.includes('-c'), false);
    for (const call of calls) { assert.ok(call.args.includes('-I')); assert.ok(call.args.includes('-S')); assert.ok(call.options.cwd); assert.notEqual(call.options.cwd, process.cwd()); }
    const neutral = await stat(calls.at(-1).options.cwd); assert.equal(neutral.isDirectory(), true);
    if (process.platform !== 'win32') { assert.equal(neutral.mode & 0o077, 0); assert.equal(neutral.uid, process.getuid()); }
  } finally { await release(); }
});

test('planted Python modules and sitecustomize cannot run during discovery or locking', async t => {
  if (!await requireNativePython(t)) return;
  const root = await fixture(t), marker = join(root, 'planted-module-ran');
  const source = `open(${JSON.stringify(marker)}, 'w').write('Fabricated planted module')\nraise RuntimeError('Fabricated planted module')\n`;
  for (const name of ['fcntl.py', 'msvcrt.py', 'sitecustomize.py']) await writeFile(join(root, name), source);
  const previous = process.env.PYTHONPATH; process.env.PYTHONPATH = root;
  try {
    await discoverInterpreter(Date.now() + 2000);
    const release = await acquireLock(resolve('dist/own-work-lock.py'), join(root, 'workspace.lock')); await release();
    await assert.rejects(readFile(marker), { code: 'ENOENT' });
  } finally { if (previous === undefined) delete process.env.PYTHONPATH; else process.env.PYTHONPATH = previous; }
});

test('a resolved Windows Store alias is refused before any candidate is executed', async () => {
  let spawned = 0;
  await assert.rejects(discoverInterpreter(Date.now() + 2000, { platform: 'win32',
    resolveExecutable: async () => 'C:\\Users\\fabricated\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe',
    spawnProcess: () => { spawned++; throw new Error('A Store alias must not run'); },
  }), { code: 'WRITER_UNAVAILABLE' });
  assert.equal(spawned, 0);
});

for (const platform of ['win32', 'linux']) for (const closes of [true, false]) test(`${platform} lock release refuses a helper which ignores EOF (close after kill: ${closes})`, { timeout: testTime(6000) }, async () => {
  let helper, kills = 0;
  const executable = platform === 'win32' ? 'C:\\fabricated\\python.exe' : '/fabricated/python';
  const references = [];
  const release = await acquireLock('Fabricated-helper', 'C:\\fabricated\\workspace.lock', {
    platform, resolveExecutable: async () => executable,
    spawnProcess: (_command, args) => {
      const child = new EventEmitter();
      Object.assign(child, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
        exitCode: null, signalCode: null, ref() { references.push(true); }, unref() { references.push(false); }, kill() {
          kills++;
          if (closes) { child.signalCode = 'SIGKILL'; queueMicrotask(() => child.emit('close', null)); }
          return true;
        } });
      queueMicrotask(() => {
        if (args.includes('-c')) { child.stdout.write(executable + '\n'); child.exitCode = 0; child.emit('close', 0); }
        else { helper = child; child.stdout.write('locked\n'); }
      });
      return child;
    },
  });
  assert.deepEqual(references, [false]);
  await assert.rejects(release(), { code: 'WRITER_UNAVAILABLE', effect: 'unknown' });
  assert.deepEqual(references, closes ? [false, true] : [false, true, false]);
  assert.equal(kills, 1);
  assert.throws(() => release.verify(), { code: 'WRITER_UNAVAILABLE' });
  await assert.rejects(release(), { code: 'WRITER_UNAVAILABLE' });
  assert.equal(kills, 1);
  helper.stdin.destroy(); helper.stdout.destroy(); helper.stderr.destroy();
});
