import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { temporaryDirectory } from './helpers.mjs';

const runner = pathToFileURL(resolve('tools/run-tests.mjs')).href;
function environment() {
  const env = { ...process.env };
  for (const key of ['NODE_TEST_CONTEXT', 'SEK_TEST_FILE', 'SEK_TEST_RESULTS_FILE', 'SEK_TEST_PROCESS_LOG', 'SEK_TEST_SHARD']) delete env[key];
  return env;
}
async function fixture(t, source) {
  const root = await temporaryDirectory(t, 'sek-runner-cleanup-'), file = join(root, 'fabricated.test.mjs'), driver = join(root, 'driver.mjs');
  await writeFile(file, '');
  await writeFile(driver, await source({ root, file }));
  const result = spawnSync(process.execPath, [driver], { env: environment(), encoding: 'utf8', timeout: testTime(12_000) });
  assert.equal(result.error, undefined);
  assert.ok(!result.stderr.includes(root), 'Diagnostics must contain only the file label and code');
  return { ...result, root };
}

for (const transient of [false, true]) test(`observation removal is retried and cannot stop the next file (transient: ${transient})`, async t => {
  const result = await fixture(t, ({ root, file }) => `
    import assert from 'node:assert/strict';
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    import { basename } from 'node:path';
    import { runTestFile } from ${JSON.stringify(runner)};
    const remove = fs.rm, observed = new Set(); let attempts = 0;
    fs.rm = async (path, options) => {
      if (basename(path).startsWith('sek-test-process-')) {
        observed.add(path); attempts++;
        if (${!transient} || attempts === 1) throw Object.assign(Error('Fabricated private removal detail'), { code: 'EPERM' });
      }
      return remove(path, options);
    };
    syncBuiltinESMExports();
    let code;
    try { code = await runTestFile(${JSON.stringify(file)}); }
    finally { fs.rm = remove; syncBuiltinESMExports(); for (const path of observed) await remove(path, { recursive: true, force: true }); }
    assert.equal(code, ${transient ? 0 : 1}); assert.equal(attempts, ${transient ? 2 : 3});
    assert.equal(await runTestFile(${JSON.stringify(file)}), 0);
    console.log('Fabricated next file completed');
  `);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Fabricated next file completed/);
  if (transient) assert.equal(result.stderr, '');
  else assert.equal(result.stderr, 'Test file fabricated.test.mjs observation removal failed (EPERM).\n');
});

async function simulated(t, mode, image = 'node.exe', inspection = 'match', mutate) {
  const result = await fixture(t, async ({ root, file }) => {
    let moduleURL = runner;
    if (mutate) {
      const copy = join(root, 'runner-mutant.mjs');
      const source = (await readFile(new URL(runner), 'utf8')).replace("from './fixture-directory.mjs'",
        `from ${JSON.stringify(new URL('../tools/fixture-directory.mjs', import.meta.url).href)}`)
        .replace("from '../tests/time.mjs'", `from ${JSON.stringify(new URL('./time.mjs', import.meta.url).href)}`);
      await writeFile(copy, mutate(source)); moduleURL = pathToFileURL(copy).href;
    }
    return `
    import assert from 'node:assert/strict';
    import { EventEmitter } from 'node:events';
    import { PassThrough } from 'node:stream';
    import { createRequire, syncBuiltinESMExports } from 'node:module';
    import { writeFileSync } from 'node:fs';
    import { runTestFile } from ${JSON.stringify(moduleURL)};
    const cp = createRequire(import.meta.url)('node:child_process');
    Object.defineProperty(process, 'platform', { value: ${JSON.stringify(['eperm', 'posix-orphan'].includes(mode) ? 'darwin' : 'win32')} });
    const calls = [], signals = [], rootPid = 424242, loggedPid = 424243;
    let live = true, unreferenced = false, finished = false;
    const keepAlive = setInterval(() => {}, 1000);
    process.kill = (pid, signal) => {
      if (signal !== 0) signals.push({ pid, signal });
      if (pid === loggedPid && signal === 0 && live) {
        if (${['eperm', 'windows-eperm'].includes(mode)}) throw Object.assign(Error(), { code: 'EPERM' });
        return true;
      }
      throw Object.assign(Error(), { code: 'ESRCH' });
    };
    const child = Object.assign(new EventEmitter(), { pid: rootPid, exitCode: null, signalCode: null,
      stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true, unref: () => { unreferenced = true; clearInterval(keepAlive); } });
    const ended = () => { if (finished) return; finished = true; clearInterval(keepAlive); child.exitCode = 0; child.emit('exit', 0); child.emit('close', 0); };
    cp.spawn = (_program, _args, options) => {
      if (${mode !== 'settlement'}) writeFileSync(options.env.SEK_TEST_PROCESS_LOG, JSON.stringify({ id: 'fabricated', pid: loggedPid, parent: rootPid, event: 'spawn', image: ${JSON.stringify(image)} }) + '\\n');
      if (${mode !== 'root-live' && mode !== 'settlement'}) queueMicrotask(ended);
      return child;
    };
    cp.spawnSync = (program, args, options) => {
      calls.push({ program, args, timeout: options.timeout });
      assert.ok(options.timeout > 0 && options.timeout <= 5000);
      if (program === 'tasklist') {
        assert.ok(options.timeout <= 1000);
        if (${inspection === 'timeout'}) return { error: Object.assign(Error(), { code: 'ETIMEDOUT' }), status: null, signal: 'SIGTERM' };
        if (${inspection === 'bad'}) return { status: 0, signal: null, stdout: 'Fabricated invalid output', stderr: '' };
        return { status: 0, signal: null, stdout: ${JSON.stringify('"' + (inspection === 'mismatch' ? 'foreign.exe' : image) + '","424243","Console","1","12 K"\r\n')}, stderr: '' };
      }
      assert.equal(program, 'taskkill');
      const pid = Number(args[args.indexOf('/PID') + 1]);
      if (pid === rootPid) { if (${mode !== 'settlement'}) queueMicrotask(ended); }
      else { assert.equal(pid, loggedPid); if (${mode !== 'persistent'}) live = false; }
      return { status: 0, signal: null };
    };
    const timeout = globalThis.setTimeout;
    globalThis.setTimeout = (action, ms, ...args) => timeout(action, ms === 5000 ? 40 : ms, ...args);
    syncBuiltinESMExports();
    const code = await runTestFile(${JSON.stringify(file)}, [], ${mode === 'root-live' || mode === 'settlement' ? 20 : 5000});
    writeFileSync(${JSON.stringify(join(root, 'outcome.json'))}, JSON.stringify({ code, calls, signals, unreferenced, destroyed: child.stdout.destroyed && child.stderr.destroyed }));
  `;
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return { ...result, outcome: JSON.parse(await readFile(join(result.root, 'outcome.json'), 'utf8')) };
}

test('the settlement bound completes even when the root never reports exit or close', async t => {
  const { outcome, stderr } = await simulated(t, 'settlement');
  assert.equal(outcome.code, 1); assert.equal(outcome.unreferenced, true); assert.equal(outcome.destroyed, true);
  assert.match(stderr, /fabricated.test.mjs process exit remains unconfirmed/);
  assert.match(stderr, /worker and detached grandchildren are not logged/i);
});

test('normal root exit reports observed children and persistent survivors', async t => {
  const { outcome, stderr } = await simulated(t, 'persistent');
  assert.equal(outcome.code, 1);
  assert.match(stderr, /fabricated.test.mjs left live observed children: 424243/);
  assert.match(stderr, /fabricated.test.mjs still has live observed children after termination: 424243/);
});

test('a live Windows root is the only taskkill target until it exits', async t => {
  const { outcome } = await simulated(t, 'root-live', 'node.exe', 'mismatch');
  assert.equal(outcome.code, 1);
  assert.equal(outcome.calls[0].program, 'taskkill');
  assert.deepEqual(outcome.calls[0].args, ['/PID', '424242', '/T', '/F']);
  assert.equal(outcome.calls.filter(call => call.program === 'taskkill').length, 1);
});

for (const inspection of ['match', 'mismatch', 'timeout', 'bad']) test(`a recorded Windows PID is unowned after root exit even when its image matches (${inspection})`, async t => {
  const { outcome, stderr } = await simulated(t, 'orphan', 'node.exe', inspection);
  assert.equal(outcome.code, 1, 'A surviving recorded PID must fail the run');
  assert.deepEqual(outcome.calls, [], 'Neither an image lookup nor taskkill can establish ownership after root exit');
  assert.deepEqual(outcome.signals, []);
  assert.match(stderr, /fabricated.test.mjs observed PID 424243 identity unconfirmed; not signalled/);
});

test('a recorded POSIX group is unowned once its detached root has exited', async t => {
  const { outcome, stderr } = await simulated(t, 'posix-orphan');
  assert.equal(outcome.code, 1); assert.deepEqual(outcome.signals, []);
  assert.match(stderr, /identity unconfirmed; not signalled/);
});

test('POSIX EPERM excludes a recorded PID outside our user without signalling it', async t => {
  const { outcome, stderr } = await simulated(t, 'eperm');
  assert.equal(outcome.code, 0); assert.equal(stderr, '');
  assert.deepEqual(outcome.calls, []); assert.deepEqual(outcome.signals, []);
});

test('Windows EPERM keeps a recorded PID unconfirmed and fails without signalling it', async t => {
  const { outcome, stderr } = await simulated(t, 'windows-eperm');
  assert.equal(outcome.code, 1); assert.match(stderr, /identity unconfirmed; not signalled/);
  assert.deepEqual(outcome.calls, []); assert.deepEqual(outcome.signals, []);
});


test('child observation records an image basename without arguments, environment or paths', async t => {
  const result = await fixture(t, ({ root }) => `
    import assert from 'node:assert/strict';
    import { spawn } from 'node:child_process';
    import { readFile } from 'node:fs/promises';
    import { basename } from 'node:path';
    process.env.SEK_TEST_PROCESS_LOG = ${JSON.stringify(join(root, 'images.jsonl'))};
    await import(${JSON.stringify(pathToFileURL(resolve('tools/test-child-observer.mjs')).href)});
    const child = spawn(process.execPath, ['-e', 'process.exit(0)', 'Fabricated argument'], { stdio: 'ignore' });
    await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    const rows = (await readFile(process.env.SEK_TEST_PROCESS_LOG, 'utf8')).trim().split('\\n').map(JSON.parse);
    assert.deepEqual(rows.map(row => row.event), ['spawn', 'exit']);
    for (const row of rows) {
      assert.equal(row.image, basename(process.execPath));
      assert.deepEqual(Object.keys(row).sort(), ['event','id','image','parent','pid']);
    }
  `);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});


async function probeOwnershipModel(source, site, platform, mutate = value => value) {
  const main = source.slice(source.indexOf('async function main()'));
  const functionStart = main.indexOf('  function killRow(child)');
  const functions = main.slice(functionStart, main.indexOf('  const watchdog', functionStart));
  const extraStart = main.indexOf('  function unconfirmedPids(');
  const extra = extraStart < 0 ? '' : main.slice(extraStart, functionStart);
  let body;
  if (site === 'root') body = 'killRow(child);';
  if (site === 'watchdog') body = main.slice(main.indexOf('  const watchdog'), main.indexOf('  const hardStop'));
  if (site === 'row-timeout') body = main.slice(main.indexOf('    const timer = setTimeout'), main.indexOf('    let exit;', main.indexOf('    const timer = setTimeout')));
  if (site === 'row-finally') body = main.slice(main.indexOf('      clearTimeout(timer);'), main.indexOf('    const location =')).replace(/\n    }\s*$/, '');
  if (site === 'main-finally') {
    const final = main.indexOf('  finally {', main.indexOf("report('probe-error'"));
    body = main.slice(final + '  finally {'.length, main.indexOf('    const cleanup =', final));
  }
  assert.ok(body, site);
  const calls = [], reports = [], modelProcess = { platform, exitCode: 0, kill(pid, signal) { if (signal !== 0) calls.push({ pid, signal }); return true; } };
  const child = { pid: 424242, exitCode: 0, signalCode: null, kill: signal => { calls.push({ handle: true, signal }); } };
  const context = { process: modelProcess, child, children: new Map([[child, Promise.resolve()]]), descendants: new Set([424243]), owned: new Set([424243]),
    unconfirmed: new Set(), cleanupFailed: false, expired: false, timedOut: false, timer: 0, started: 0, budgetMs: 10,
    performance: { now: () => 0 }, report: (name, row) => reports.push({ name, ...row }), clearTimeout() {},
    setTimeout: action => { action(); return 0; }, spawnSync: (program, args) => { calls.push({ program, args }); return { status: 0 }; }, cleanChildren: async () => {} };
  await runInNewContext(`(async () => { ${mutate(extra + functions + body)} })()`, context);
  return { calls, reports, code: modelProcess.exitCode, failed: context.cleanupFailed };
}
for (const platform of ['win32', 'darwin']) for (const site of ['root', 'watchdog', 'row-timeout', 'row-finally', 'main-finally'])
  test(`probe ${site} leaves reused PIDs unowned on ${platform}`, async () => {
    const source = await readFile(new URL('../tools/windows-lock-probe.mjs', import.meta.url), 'utf8');
    const result = await probeOwnershipModel(source, site, platform);
    assert.deepEqual(result.calls, [], 'No signal may target a reused row or descendant PID');
    assert.equal(result.code, 1); assert.equal(result.failed, true);
    assert.ok(result.reports.some(row => row.detail === 'identity unconfirmed; not signalled'));
  });

async function fixtureOwnershipModel(source, index, platform, mutate = value => value) {
  const marker = index === 0 ? 'cleanupAfterTest(t, async () => {' : 'cleanupAfterTest(t,async()=>{';
  const start = source.indexOf(marker), end = source.indexOf(index === 0 ? "  }, 'close');" : "  },'close');", start);
  assert.ok(start >= 0 && end > start);
  const helperStart = source.indexOf('async function confirmRecordedExit(');
  const helper = helperStart < 0 ? '' : source.slice(helperStart, source.indexOf("test('file guard", helperStart));
  const calls = [], diagnostics = [], modelProcess = { platform, kill(pid, signal) { if (signal !== 0) calls.push({ pid, signal }); return true; } };
  const context = { testTime, process: modelProcess, workerPid: 'worker', serverPid: 'server', readFile: async () => '424243', readPid: async () => 424243,
    pidPaths: [{ group: 'group', child: 'child' }], Object, closed: Promise.resolve(), child: { exitCode: 0, signalCode: null, kill: signal => calls.push({ signal }) },
    absent: () => false, t: { diagnostic: value => diagnostics.push(value) }, spawnSync: (program, args) => calls.push({ program, args }),
    setTimeout: action => { action(); return 0; } };
  let rejected;
  try { await runInNewContext(`(async () => { ${mutate(helper + source.slice(start + marker.length, end))} })()`, context); }
  catch (error) { rejected = error.message; }
  return { calls, diagnostics, rejected };
}
for (const platform of ['win32', 'darwin']) for (const index of [0, 1]) test(`fixture ${index} refuses reused recorded PIDs on ${platform}`, async () => {
  const source = await readFile(new URL('./test-runner.test.mjs', import.meta.url), 'utf8');
  const result = await fixtureOwnershipModel(source, index, platform);
  assert.deepEqual(result.calls, [], 'Fixture cleanup must never signal a PID read from a file');
  assert.match(result.rejected ?? '', /identity unconfirmed; not signalled/);
  assert.ok(result.diagnostics.some(value => value.includes('identity unconfirmed; not signalled')));
});


test('mutating the runner root-ownership guard is caught on Windows and POSIX', async t => {
  for (const mode of ['orphan', 'posix-orphan']) {
    const result = await simulated(t, mode, 'node.exe', 'match', source => {
      assert.equal(source.split('if (!rootLives) {').length, 2);
      return source.replace('if (!rootLives) {', 'if (false) {');
    });
    assert.throws(() => { assert.deepEqual(result.outcome.calls, []); assert.deepEqual(result.outcome.signals, []); },
      'The no-signal model must reject a disabled ownership guard');
  }
});

test('each probe cleanup entry rejects a mutation that signals a reused PID', async () => {
  const source = await readFile(new URL('../tools/windows-lock-probe.mjs', import.meta.url), 'utf8');
  for (const platform of ['win32', 'darwin']) for (const site of ['root', 'watchdog', 'row-timeout', 'row-finally', 'main-finally']) {
    const result = await probeOwnershipModel(source, site, platform, code => {
      if (site === 'root') {
        const guard = 'if (child.exitCode !== null || child.signalCode !== null || !children.has(child)) {';
        assert.ok(code.includes(guard)); return code.replace(guard, 'if (false) {');
      }
      const collection = ['watchdog', 'main-finally'].includes(site) ? 'descendants' : 'owned';
      const observation = `unconfirmedPids(${collection});`;
      assert.ok(code.includes(observation));
      return code.replace(observation, `for (const pid of ${collection}) process.kill(pid, 'SIGKILL');`);
    });
    assert.throws(() => assert.deepEqual(result.calls, []), `${platform}/${site}: reject signalling by recorded PID`);
  }
});

test('mutating fixture absence confirmation is caught by both cleanup hooks', async () => {
  const source = await readFile(new URL('./test-runner.test.mjs', import.meta.url), 'utf8');
  for (const platform of ['win32', 'darwin']) for (const index of [0, 1]) {
    const result = await fixtureOwnershipModel(source, index, platform, code => {
      assert.ok(code.includes('if (!gone) {')); return code.replace('if (!gone) {', 'if (false) {');
    });
    assert.throws(() => assert.match(result.rejected ?? '', /identity unconfirmed; not signalled/),
      `${platform}/${index}: unconfirmed cleanup must fail the fixture`);
  }
});


test('mutations of the platform-specific EPERM rule are caught', async t => {
  for (const mode of ['eperm', 'windows-eperm']) {
    const result = await simulated(t, mode, 'node.exe', 'match', source => {
      const guard = "if (error.code === 'ESRCH' || process.platform !== 'win32' && error.code === 'EPERM') return false;";
      assert.ok(source.includes(guard));
      return source.replace(guard, mode === 'eperm' ? "if (error.code === 'ESRCH') return false;"
        : "if (error.code === 'ESRCH' || error.code === 'EPERM') return false;");
    });
    assert.throws(() => assert.equal(result.outcome.code, mode === 'eperm' ? 0 : 1), 'Keep the distinct POSIX and Windows EPERM classifications');
  }
});
