import { testTime } from './time.mjs';
import { cleanupAfterTest } from './helpers.mjs';
import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';

const script = resolve('tools/served-version.mjs');
const expected = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;

async function sandbox(t) {
  const root = await mkdtemp(join(await fixtureTemporaryParent(), 'sek-version-test-'));
  const home = join(root, 'home'), state = join(root, 'state');
  await mkdir(home);
  await mkdir(state);
  await mkdir(join(root, 'tmp'));
  cleanupAfterTest(t, () => rm(root, { recursive: true, force: true }));
  return { root, env: { PATH: process.env.PATH, ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, TEMP: join(root, 'tmp'), TMP: join(root, 'tmp') } : {}), HOME: home, USERPROFILE: home, SEKUNDANTEN_STATE_DIR: state, TMPDIR: join(root, 'tmp') } };
}

function command(options) {
  const args = options ? ['--input-type=module', '--eval',
    `import { main } from ${JSON.stringify(new URL('../tools/served-version.mjs', import.meta.url).href)}; await main(${JSON.stringify(options)});`]
    : [script];
  return args;
}

function run(env, options, nodeArgs = []) {
  return spawnSync(process.execPath, [...nodeArgs, ...command(options)], { cwd: process.cwd(), env, encoding: 'utf8', timeout: testTime(15000) });
}

async function fake(t, body) {
  const f = await sandbox(t);
  const serverPath = join(f.root, 'server.mjs');
  await writeFile(serverPath, body);
  return { ...f, options: { serverPath, timeoutMs: 3000 } };
}

test('served version asks the built production server and prints only its package version', async t => {
  const f = await sandbox(t);
  const result = run(f.env);
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, expected + '\n');
  assert.equal(result.stderr, '');
});

test('served version sends one initialise request with isolated home and state, then removes them', async t => {
  const served = [9, 8, 7].join('.');
  const f = await fake(t, `
    import { writeFileSync } from 'node:fs';
    process.stdin.once('data', data => {
      writeFileSync(new URL('./observed.json', import.meta.url), JSON.stringify({
        requests: data.toString().trim().split('\\n').map(JSON.parse),
        home: process.env.HOME, state: process.env.SEKUNDANTEN_STATE_DIR, args: process.argv.slice(2),
      }));
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { serverInfo: { version: ${JSON.stringify(served)} } } }) + '\\n');
    });
  `);
  const result = run(f.env, f.options);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, served + '\n');
  const observed = JSON.parse(await readFile(join(f.root, 'observed.json'), 'utf8'));
  assert.equal(observed.requests.length, 1);
  assert.equal(observed.requests[0].method, 'initialize');
  assert.deepEqual(observed.requests[0].params.capabilities, {});
  assert.notEqual(observed.home, f.env.HOME);
  assert.notEqual(observed.state, f.env.SEKUNDANTEN_STATE_DIR);
  assert.equal(existsSync(observed.home), false);
  assert.equal(existsSync(observed.state), false);
  assert.deepEqual(observed.args.slice(0, 2), ['--mode', 'local']);
  assert.equal(observed.args.includes('--experiment'), false);
  assert.equal(observed.args.at(-1), join(dirname(observed.state), 'diagnostics'));
  assert.equal(existsSync(observed.args.at(-1)), false);
});

test('served version fails without stdout when the server never answers and ignores termination', { skip: process.platform === 'win32' }, async t => {
  const f = await fake(t, `
    import { writeFileSync } from 'node:fs';
    writeFileSync(new URL('./observed.json', import.meta.url), JSON.stringify({ home: process.env.HOME, state: process.env.SEKUNDANTEN_STATE_DIR }));
    process.on('SIGTERM', () => {});
    process.stdin.resume();
  `);
  const result = run(f.env, f.options);
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /timed out/i);
  const observed = JSON.parse(await readFile(join(f.root, 'observed.json'), 'utf8'));
  assert.equal(existsSync(observed.home), false);
  assert.equal(existsSync(observed.state), false);
});

test('served version fails without stdout when the server exits', async t => {
  const f = await fake(t, 'process.exit(0);');
  const result = run(f.env, f.options);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'Served version failed: Server exited before initialise completed.\n');
});

test('served version removes temporary files when an exited server leaves stdout open in a helper', async t => {
  const f = await fake(t, `
    import { spawn } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    const helper = spawn(process.execPath, ['--eval', 'setInterval(() => {}, 1000);'], {
      detached: true, stdio: ['ignore', 'inherit', 'ignore'],
    });
    helper.unref();
    writeFileSync(new URL('./observed.json', import.meta.url), JSON.stringify({
      pid: helper.pid, home: process.env.HOME, state: process.env.SEKUNDANTEN_STATE_DIR,
    }));
    process.exit(0);
  `);
  const started = Date.now();
  const child = spawn(process.execPath, command(f.options), { cwd: process.cwd(), env: f.env });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  let timer;
  try {
    const result = await Promise.race([
      new Promise((accept, reject) => {
        child.once('error', reject);
        child.once('close', (code, signal) => accept({ code, signal }));
      }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Shutdown timed out.')), testTime(6000)); }),
    ]);
    const observed = JSON.parse(await readFile(join(f.root, 'observed.json'), 'utf8'));
    assert.ok(Date.now() - started < 6000, 'Shutdown must finish within the bounded timeout.');
    assert.equal(result.code, 1);
    assert.equal(result.signal, null);
    assert.equal(stdout, '');
    assert.equal(stderr, 'Served version failed: Server exited before initialise completed.\n');
    assert.equal(existsSync(observed.home), false);
    assert.equal(existsSync(observed.state), false);
    await assertTemporaryRemoved(f);
  } finally {
    clearTimeout(timer);
    child.kill('SIGKILL');
    const observed = JSON.parse(await readFile(join(f.root, 'observed.json'), 'utf8'));
    try { process.kill(observed.pid, 'SIGKILL'); } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
});

for (const [name, result] of [
  ['missing version', { serverInfo: {} }],
  ['non-string version', { serverInfo: { version: 3 } }],
  ['invalid version', { serverInfo: { version: 'invalid' } }],
  ['version suffix', { serverInfo: { version: expected + '-test' } }],
]) {
  test(`served version refuses ${name} without stdout`, async t => {
    const f = await fake(t, `process.stdin.once('data', () => process.stdout.write(${JSON.stringify(JSON.stringify({ jsonrpc: '2.0', id: 1, result }) + '\n')}));`);
    const output = run(f.env, f.options);
    assert.equal(output.status, 1);
    assert.equal(output.stdout, '');
    assert.match(output.stderr, /invalid.*version/i);
  });
}

async function assertTemporaryRemoved(f) {
  assert.deepEqual(await readdir(f.env.TMPDIR), []);
}

async function preload(f, body) {
  const path = join(f.root, 'preload.mjs');
  await writeFile(path, body);
  return ['--import', pathToFileURL(path).href];
}

for (const [name, body, message] of [
  ['missing server entry point', undefined, 'Server exited before initialise completed.'],
  ['non-JSON stdout', "process.stdin.once('data', () => process.stdout.write('invalid\\n'));", 'Server reply is invalid.'],
  ['oversized reply', "process.stdin.once('data', () => process.stdout.write('x'.repeat(65537)));", 'Server reply is too large.'],
]) {
  test(`served version removes temporary files after ${name}`, async t => {
    const f = await fake(t, body ?? '');
    if (body === undefined) f.options.serverPath = join(f.root, 'missing.mjs');
    const result = run(f.env, f.options);
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, `Served version failed: ${message}\n`);
    await assertTemporaryRemoved(f);
  });
}

test('served version passes only the allowed environment to the child', async t => {
  const f = await fake(t, `
    process.stdin.once('data', () => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { serverInfo: { version: [1, 2, 3].join('.') } } }) + '\\n'));
  `);
  const nodeArgs = await preload(f, `
    import cp from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const spawn = cp.spawn;
    cp.spawn = (command, args, options) => {
      writeFileSync(new URL('./environment.json', import.meta.url), JSON.stringify(options.env));
      return spawn(command, args, options);
    };
    syncBuiltinESMExports();
  `);
  const allowed = { ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, TEMP: f.env.TEMP, TMP: f.env.TMP } : {}), PATH: process.env.PATH, TMPDIR: f.env.TMPDIR, LANG: 'C', LC_ALL: 'C', NODE_NO_WARNINGS: '1', NODE_SEK_TEST: 'fabricated' };
  const result = run({ ...f.env, ...allowed, SEK_TEST_PRIVATE: 'fabricated', SEKUNDANTEN_PROFILE: 'fabricated' }, f.options, nodeArgs);
  assert.equal(result.status, 0, result.stderr);
  const observed = JSON.parse(await readFile(join(f.root, 'environment.json'), 'utf8'));
  assert.deepEqual(observed, { ...allowed, HOME: observed.HOME, ...(process.platform === 'win32' ? { USERPROFILE: observed.HOME } : {}), SEKUNDANTEN_STATE_DIR: observed.SEKUNDANTEN_STATE_DIR });
  assert.notEqual(observed.HOME, f.env.HOME);
  assert.notEqual(observed.SEKUNDANTEN_STATE_DIR, f.env.SEKUNDANTEN_STATE_DIR);
  await assertTemporaryRemoved(f);
});

test('served version reports a clean-up failure once with empty stdout', async t => {
  const f = await fake(t, `process.stdin.once('data', () => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { serverInfo: { version: [1, 2, 3].join('.') } } }) + '\\n'));`);
  const nodeArgs = await preload(f, `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    fs.promises.rm = async () => {
      fs.appendFileSync(new URL('./removals.txt', import.meta.url), 'attempt\\n');
      throw new Error('Fabricated clean-up failure.\\nSecond line.');
    };
    syncBuiltinESMExports();
  `);
  const result = run(f.env, f.options, nodeArgs);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'Served version failed: Fabricated clean-up failure. Second line.\n');
  assert.equal(await readFile(join(f.root, 'removals.txt'), 'utf8'), 'attempt\n');
});

for (const firstEvent of ['input', 'exit']) {
  test(`served version uses one exit message when ${firstEvent} closes first`, async t => {
    const f = await sandbox(t);
    const nodeArgs = await preload(f, `
      import cp from 'node:child_process';
      import { EventEmitter } from 'node:events';
      import { PassThrough } from 'node:stream';
      import { syncBuiltinESMExports } from 'node:module';
      cp.spawn = () => {
        const child = new EventEmitter();
        child.stdin = new PassThrough();
        child.stdout = new PassThrough();
        child.kill = () => { queueMicrotask(() => child.emit('close')); return true; };
        queueMicrotask(() => {
          const input = () => child.stdin.emit('error', new Error('Fabricated closed input.'));
          const exit = () => child.emit('exit', 0);
          ${firstEvent === 'input' ? 'input(); exit();' : 'exit(); input();'}
        });
        return child;
      };
      syncBuiltinESMExports();
    `);
    const result = run(f.env, { timeoutMs: 3000 }, nodeArgs);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'Served version failed: Server exited before initialise completed.\n');
    await assertTemporaryRemoved(f);
  });
}

test('served version handles repeated child errors', async t => {
  const f = await sandbox(t);
  const nodeArgs = await preload(f, `
    import cp from 'node:child_process';
    import { EventEmitter } from 'node:events';
    import { PassThrough } from 'node:stream';
    import { syncBuiltinESMExports } from 'node:module';
    cp.spawn = () => {
      const child = new EventEmitter();
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.kill = () => { queueMicrotask(() => child.emit('close')); return true; };
      queueMicrotask(() => {
        child.emit('error', new Error('Fabricated spawn failure.'));
        child.emit('error', new Error('Fabricated second failure.'));
      });
      return child;
    };
    syncBuiltinESMExports();
  `);
  const result = run(f.env, { timeoutMs: 3000 }, nodeArgs);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'Served version failed: Server could not start.\n');
  await assertTemporaryRemoved(f);
});

test('served version bounds shutdown even when the child never reports exit', async t => {
  const f = await sandbox(t);
  const nodeArgs = await preload(f, `
    import cp from 'node:child_process';
    import { EventEmitter } from 'node:events';
    import { PassThrough } from 'node:stream';
    import { syncBuiltinESMExports } from 'node:module';
    cp.spawn = () => {
      const child = new EventEmitter();
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.kill = () => true;
      child.stdin.once('data', () => child.stdout.write(JSON.stringify({
        jsonrpc: '2.0', id: 1, result: { serverInfo: { version: [1, 2, 3].join('.') } },
      }) + '\\n'));
      return child;
    };
    syncBuiltinESMExports();
  `);
  const started = Date.now();
  const result = run(f.env, { timeoutMs: 3000 }, nodeArgs);
  assert.equal(result.error, undefined);
  assert.ok(Date.now() - started < 5000, 'Shutdown must finish within the bounded timeout.');
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'Served version failed: Server shutdown timed out.\n');
  await assertTemporaryRemoved(f);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`served version cleans up its child and temporary files on ${signal}`, { skip: process.platform === 'win32' }, async t => {
    const f = await fake(t, `
      import { renameSync, writeFileSync } from 'node:fs';
      process.on('SIGTERM', () => {});
      writeFileSync(new URL('./ready.tmp', import.meta.url), JSON.stringify({ pid: process.pid }));
      renameSync(new URL('./ready.tmp', import.meta.url), new URL('./ready.json', import.meta.url));
      process.stdin.resume();
    `);
    const child = spawn(process.execPath, command(f.options), { env: f.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const closed = new Promise((accept, reject) => {
      child.once('error', reject);
      child.once('close', (code, exitSignal) => accept({ code, exitSignal }));
    });
    let serverPid;
    cleanupAfterTest(t, async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      if (serverPid) { try { process.kill(serverPid, 'SIGKILL'); } catch {} }
      await closed;
    }, 'close');
    const deadline = Date.now() + testTime(3000);
    while (!existsSync(join(f.root, 'ready.json'))) {
      assert.ok(Date.now() < deadline, 'Fake server must start within the bounded timeout.');
      await new Promise(accept => setTimeout(accept, 20));
    }
    serverPid = JSON.parse(await readFile(join(f.root, 'ready.json'), 'utf8')).pid;
    child.kill(signal);
    let timer;
    const result = await Promise.race([
      closed,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Signal clean-up timed out.')), testTime(3000)); }),
    ]).finally(() => clearTimeout(timer));
    assert.equal(result.code, 1);
    assert.equal(result.exitSignal, null);
    assert.equal(stdout, '');
    assert.equal(stderr, `Served version failed: Interrupted by ${signal}.\n`);
    assert.throws(() => process.kill(serverPid, 0), { code: 'ESRCH' });
    serverPid = undefined;
    await assertTemporaryRemoved(f);
  });
}
