import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { testTime } from './time.mjs';
import { acquireLock, discoverInterpreter, PythonNotFoundError, savingRefusalTexts } from '../dist/python-lock.js';

function fabricatedInterpreter({ platform = 'linux', delay = 0 } = {}) {
  const executable = platform === 'win32' ? 'C:\\fabricated\\python.exe' : '/fabricated/python';
  const calls = [];
  let currentDelay = delay;
  let helperFailure;
  const spawnProcess = (command, args, options) => {
    calls.push({ command, args, options });
    const failure = !args.includes('-c') && helperFailure;
    if (failure) helperFailure = undefined;
    if (failure === 'throw') throw Object.assign(new Error('Fabricated interpreter spawn failure'), { code: 'ENOENT' });
    const child = new EventEmitter();
    let timer;
    const close = () => { clearTimeout(timer); child.exitCode = 0; child.emit('close', 0); };
    Object.assign(child, { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
      exitCode: null, signalCode: null, ref() {}, unref() {}, kill() { close(); return true; } });
    if (args.includes('-c')) timer = setTimeout(() => { child.stdout.write(executable + '\n'); close(); }, currentDelay);
    else if (failure === 'error') queueMicrotask(() => {
      child.emit('error', Object.assign(new Error('Fabricated interpreter spawn failure'), { code: 'ENOENT' }));
      close();
    });
    else {
      queueMicrotask(() => child.stdout.write('locked\n'));
      child.stdin.once('finish', close);
    }
    return child;
  };
  const options = { platform, override: executable, resolveExecutable: async () => executable, spawnProcess };
  return { executable, options, calls, setDelay: value => { currentDelay = value; }, failHelper: value => { helperFailure = value; } };
}

for (const platform of ['linux', 'win32']) test(`a found ${platform} interpreter that does not answer in time is slow, not missing`, async () => {
  const f = fabricatedInterpreter({ platform, delay: testTime(2000) });
  await assert.rejects(discoverInterpreter(Date.now() + testTime(400), f.options), error => {
    assert.equal(error.code, 'WRITER_UNAVAILABLE'); assert.equal(error.effect, 'none');
    assert.equal(error instanceof PythonNotFoundError, false);
    assert.match(error.personTexts.sv, /^Python startar långsamt/);
    assert.match(error.personTexts.en, /^Python is starting slowly/);
    assert.match(error.personTexts.en, /Nothing has been saved.*Try again/);
    assert.deepEqual(savingRefusalTexts(error), error.personTexts);
    return true;
  });
  assert.equal(f.calls.length, 1); assert.ok(f.calls[0].args.includes('-c'));
  f.setDelay(0);
  assert.equal(await discoverInterpreter(Date.now() + testTime(1000), f.options), f.executable, 'a timeout is not cached');
});

for (const failure of ['error', 'throw']) test(`a cached interpreter is rediscovered after helper spawn failure: ${failure}`, async () => {
  const f = fabricatedInterpreter();
  await discoverInterpreter(Date.now() + testTime(1000), f.options);
  f.failHelper(failure);
  await assert.rejects(acquireLock('fabricated-helper.py', 'fabricated.lock', f.options), { code: 'WRITER_UNAVAILABLE' });
  const release = await acquireLock('fabricated-helper.py', 'fabricated.lock', f.options);
  try { release.verify(); }
  finally { await release(); }
  assert.equal(f.calls.filter(call => call.args.includes('-c')).length, 2);
});

test('a successful interpreter is reused for locking in this process without another probe', async () => {
  const f = fabricatedInterpreter();
  assert.equal(await discoverInterpreter(Date.now() + testTime(1000), f.options), f.executable);
  const release = await acquireLock('fabricated-helper.py', 'fabricated.lock', f.options);
  try { release.verify(); }
  finally { await release(); }
  assert.equal(f.calls.filter(call => call.args.includes('-c')).length, 1);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].command, f.executable);
  assert.deepEqual(f.calls[1].args.slice(0, 2), ['-I', '-S']);
  await assert.rejects(discoverInterpreter(Date.now() + testTime(1000), { ...f.options, override: '',
    resolveExecutable: async () => { assert.fail('an empty override must not resolve'); } }), PythonNotFoundError);
});

for (const [platform, delay] of [['linux', 1200], ['win32', 3200]]) test(`${platform} retains its existing per-probe bound and gives slow-start advice`, async () => {
  const f = fabricatedInterpreter({ platform, delay });
  const started = performance.now();
  await assert.rejects(discoverInterpreter(Date.now() + 5000, f.options), error => {
    assert.match(error.personTexts?.en ?? '', /^Python is starting slowly/); return true;
  });
  assert.ok(performance.now() - started < 4500, 'discovery remains inside the five-second acquisition budget');
});

for (const scenario of ['PATH search expires', 'no candidate is found']) test(`${scenario} retains the not-found text without launching a probe`, async () => {
  let spawned = false;
  const expires = scenario === 'PATH search expires';
  await assert.rejects(discoverInterpreter(Date.now() + testTime(expires ? 400 : 1000), {
    platform: 'linux', override: 'fabricated-search-python',
    resolveExecutable: async () => {
      if (expires) await new Promise(resolve => setTimeout(resolve, testTime(2000)));
      return expires ? '/fabricated/python' : undefined;
    },
    spawnProcess: () => { spawned = true; assert.fail('discovery must not start an expired or absent candidate'); },
  }), error => {
    assert.ok(error instanceof PythonNotFoundError);
    assert.match(error.personTexts.en, /not found/); assert.doesNotMatch(error.personTexts.en, /starting slowly/);
    return true;
  });
  assert.equal(spawned, false);
});

for (const budgetMs of [undefined, 1000]) test(`writer-lock forwards its ${budgetMs ?? 'default'} ms window to the Python helper`, async () => {
  const { acquireLock: writerLock } = await import('../dist/writer-lock.js');
  const f = fabricatedInterpreter();
  const started = Date.now();
  const release = await writerLock('fabricated-helper.py', 'fabricated.lock', { ...f.options,
    ...(budgetMs === undefined ? {} : { budgetMs }) });
  await release();
  const helper = f.calls.find(call => !call.args.includes('-c'));
  const seconds = Number(helper.args.at(-1));
  assert.ok(seconds <= ((budgetMs ?? 5000) - 50) / 1000);
  assert.ok(seconds >= ((budgetMs ?? 5000) - 50 - (Date.now() - started)) / 1000);
});

test('writer-lock forwards the Python 50 ms window with the existing 0.01 second floor', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { acquireLock: writerLock } = await import('../dist/writer-lock.js');
  const f = fabricatedInterpreter();
  const release = await writerLock('fabricated-helper.py', 'fabricated.lock', { ...f.options, budgetMs: 50 });
  await release();
  const helper = f.calls.find(call => !call.args.includes('-c'));
  assert.ok(helper, 'the fabricated interpreter must reach the helper');
  assert.equal(helper.args.at(-1), '0.01');
});
