import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { BoxUsage } from '../dist/usage-box.js';
import { UsageStore, usageLimits } from '../dist/usage-log.js';
import { acquireUsageLock as acquireLock } from '../dist/usage-lock.js';
import { acquireLock as acquirePythonLock } from '../dist/python-lock.js';
import { usageLoggingStopped, usageLoggingStopIncomplete } from '../dist/person-texts.js';
import { cleanupAfterTest, temporaryDirectory } from './helpers.mjs';
import { testTime } from './time.mjs';

const fresh = () => ({ at: new Date().toISOString(), kind: 'connection.open', session: randomUUID(),
  route: 'shell', client: 'unknown', serviceVersion: '0.0.0' });
const busy = async () => { throw Object.assign(Error('Fabricated contention'), { code: 'WRITER_BUSY' }); };
const segment = path => /usage-[a-f0-9-]{36}\.jsonl$/.test(String(path));

async function rows(parent) {
  const result = [];
  for (const entry of await fs.readdir(parent, { withFileTypes: true })) {
    const path = join(parent, entry.name);
    if (entry.isDirectory()) result.push(...await rows(path));
    else if (segment(path)) result.push(...(await fs.readFile(path, 'utf8')).split('\n').filter(Boolean).map(JSON.parse));
  }
  return result;
}
async function slot(t, existing, lock = acquireLock) {
  const outer = await temporaryDirectory(t, 'sek-usage-refusal-'), state = join(outer, 'state'), parent = join(outer, 'logs');
  await fs.mkdir(state, { mode: 0o700 }); await fs.mkdir(parent, { mode: 0o700 });
  const directory = join(parent, randomUUID());
  await fs.writeFile(join(state, 'usage-log-provision.json'), JSON.stringify({ format: 1, onePerson: true, logParent: parent }), { mode: 0o600 });
  await fs.writeFile(join(state, 'usage-log-choice.json'), JSON.stringify({ format: 1, parent, status: 'confirmed' }), { mode: 0o600 });
  const box = new BoxUsage(state, directory, async () => {});
  const store = new UsageStore(directory, parent, () => box.permitted(), async () => {}, Date.now, usageLimits, lock);
  await store.maintain();
  const earlier = fresh();
  if (existing) assert.equal(await store.append(earlier), 'recorded');
  const action = (await box.actions()).find(action => action.name === 'usage.stop');
  const peer = new UsageStore(directory, parent, () => box.permitted(), async () => {}, Date.now, usageLimits, lock);
  return { state, parent, directory, box, store, peer, earlier, action };
}
function intercept(t, overrides) {
  const originals = Object.fromEntries(Object.keys(overrides).map(name => [name, fs[name]]));
  for (const [name, wrap] of Object.entries(overrides)) fs[name] = wrap(originals[name]);
  syncBuiltinESMExports();
  const restore = () => { Object.assign(fs, originals); syncBuiltinESMExports(); };
  cleanupAfterTest(t, restore, 'close'); return restore;
}

// Register before starting work or awaiting a barrier, including on failed assertions.
function raceFixture(t) {
  const resume = Promise.withResolvers(), work = [], releases = [() => resume.resolve()], restorers = [];
  cleanupAfterTest(t, async () => {
    try {
      for (const release of releases) release();
      await Promise.allSettled(work);
    } finally { for (const restore of restorers.reverse()) restore(); }
  }, 'close');
  return { resume, releases, restorers, track(promise) {
    work.push(promise); promise.catch(() => {}); return promise;
  } };
}

function cleanupScope(t) {
  const hooks = [];
  let closing;
  const close = () => closing ??= (async () => { for (const hook of hooks) await hook(); })();
  t.after(close);
  return { after: hook => hooks.push(hook), diagnostic: message => t.diagnostic(message), close };
}

// Hold the captured snapshot, but do not obstruct Windows replacement with a read handle.
async function pauseChoiceClose(close, pause, platform = process.platform) {
  if (platform === 'win32') await close();
  try { await pause(); }
  finally { if (platform !== 'win32') await close(); }
}

async function publicationOrReply(durable, stopping, box) {
  const first = await Promise.race([
    durable.then(() => ({ published: true })), stopping.then(reply => ({ reply })),
  ]);
  if (!first.published) {
    // A publication can throw after replacement: the generic reply alone cannot locate the failure.
    const status = await box.status();
    assert.fail(`Stop settled before publication barrier: ${JSON.stringify(first.reply)}; stored choice: ${status}`);
  }
}

for (const platform of ['win32', 'darwin']) test(`${platform}: stale snapshot barrier preserves the intended handle lifetime`, async t => {
  const outer = await temporaryDirectory(t, 'sek-usage-snapshot-'), path = join(outer, 'choice.json');
  await fs.writeFile(path, JSON.stringify({ status: 'confirmed' }));
  const file = await fs.open(path, constants.O_RDONLY), resume = Promise.withResolvers(), entered = Promise.withResolvers();
  let closing;
  cleanupAfterTest(t, async () => { resume.resolve(); await closing; await file.close(); }, 'close');
  const snapshot = await file.readFile('utf8');
  closing = pauseChoiceClose(file.close.bind(file), async () => { entered.resolve(); await resume.promise; }, platform);
  await entered.promise;
  if (platform === 'win32') await assert.rejects(file.stat(), { code: 'EBADF' });
  else assert.equal((await file.stat()).isFile(), true);
  // The result being delayed is the old snapshot, even after the stored bytes change.
  await fs.writeFile(path, JSON.stringify({ status: 'refused' }));
  resume.resolve(); await closing;
  assert.equal(JSON.parse(snapshot).status, 'confirmed');
  assert.equal(JSON.parse(await fs.readFile(path, 'utf8')).status, 'refused');
});

for (const afterPublication of [false, true]) test(`early stop failure ${afterPublication ? 'after' : 'before'} publication reports the stored choice`, async t => {
  const f = await slot(t, false), race = raceFixture(t), durable = Promise.withResolvers();
  const publish = f.box.write;
  race.restorers.push(() => { f.box.write = publish; });
  f.box.write = async status => {
    if (afterPublication) await publish.call(f.box, status);
    throw Object.assign(Error('Fabricated publication failure'), { code: 'EBUSY' });
  };
  const stopping = race.track(f.box.choose(true, f.action.args, f.peer));
  await assert.rejects(publicationOrReply(durable.promise, stopping, f.box), error => {
    assert.match(error.message, /USAGE_UNAVAILABLE/);
    assert.match(error.message, new RegExp(`stored choice: ${afterPublication ? 'refused' : 'confirmed'}`));
    return true;
  });
});

for (const waitingFor of ['entered', 'durable']) test(`early failure while waiting for ${waitingFor} settles work before fixture deletion`, async t => {
  // Run the real clean-up hooks explicitly so an intentional body failure need not fail this test.
  const scope = cleanupScope(t);
  const f = await slot(scope, false), race = raceFixture(scope), entered = Promise.withResolvers();
  const originalOpen = fs.open, publish = f.box.write;
  let settled = false;
  race.restorers.push(() => { f.box.write = publish; });
  intercept(scope, { open: original => async (path, flags, ...args) => {
    const file = await original(path, flags, ...args);
    if (segment(path) && flags & constants.O_APPEND) {
      const write = file.writeFile.bind(file);
      file.writeFile = async value => { await write(value); entered.resolve(); await race.resume.promise; };
    }
    return file;
  } });
  race.track(f.store.append(fresh()).finally(() => { settled = true; }));
  cleanupAfterTest(scope, async () => {
    assert.equal(settled, true);
    assert.equal(fs.open, originalOpen);
    assert.equal(f.box.write, publish);
  }, 'files');
  try {
    if (waitingFor === 'entered') {
      await assert.rejects(Promise.race([entered.promise, Promise.reject(Error('Fabricated early failure'))]), /Fabricated early failure/);
    } else {
      await entered.promise;
      f.box.write = async () => { throw Error('Fabricated early failure'); };
      const stopping = race.track(f.box.choose(true, f.action.args, f.peer));
      await assert.rejects(publicationOrReply(new Promise(() => {}), stopping, f.box), /USAGE_UNAVAILABLE/);
    }
  } finally { await scope.close(); }
  await assert.rejects(fs.access(f.state), { code: 'ENOENT' });
});

for (const existing of [false, true]) for (const failure of ['append-only', 'truncate', 'truncate-and-unlink']) {
  test(`refused append ${existing ? 'extends' : 'creates'} segment with ${failure} failure`, { timeout: testTime(15000) }, async t => {
    const f = await slot(t, existing), race = raceFixture(t), entered = Promise.withResolvers(), { resume } = race;
    let appendClosed = false, rollbackClosed = false, truncates = 0, unlinks = 0;
    const restore = intercept(t, {
      open: original => async (path, flags, ...args) => {
        const file = await original(path, flags, ...args);
        if (!segment(path)) return file;
        const append = Boolean(flags & constants.O_APPEND);
        const close = file.close.bind(file), truncate = file.truncate.bind(file), write = file.writeFile.bind(file);
        file.close = async () => {
          await close();
          if (append) appendClosed = true;
          else if (flags & constants.O_RDWR) rollbackClosed = true;
        };
        file.truncate = async size => {
          truncates++;
          assert.equal(append, false, 'Windows rollback needs write-data access, not the append handle');
          assert.equal(appendClosed, true);
          if (failure !== 'append-only') throw Error('Fabricated truncate failure');
          await truncate(size);
        };
        if (append) file.writeFile = async value => { await write(value); entered.resolve(); await resume.promise; };
        return file;
      },
      unlink: original => async path => {
        if (segment(path)) {
          unlinks++; assert.equal(appendClosed, true); assert.equal(rollbackClosed, true);
          if (failure === 'truncate-and-unlink') throw Error('Fabricated unlink failure');
        }
        return original(path);
      },
    });
    const append = race.track(f.store.append(fresh()));
    try {
      await Promise.race([entered.promise, append.then(result => assert.fail(`Append settled before write barrier: ${result}`))]);
      const obstructed = new UsageStore(f.directory, f.parent, async () => false, async () => {}, Date.now, usageLimits, busy);
      assert.deepEqual(await race.track(f.box.choose(true, f.action.args, obstructed)),
        { ok: false, code: 'USAGE_REMOVAL_UNCONFIRMED', words: usageLoggingStopIncomplete });
      assert.equal(JSON.parse(await fs.readFile(join(f.state, 'usage-log-choice.json'), 'utf8')).status, 'refused');
    } finally { resume.resolve(); }
    assert.equal(await append, 'unavailable');
    assert.equal(truncates, 1);
    assert.equal(unlinks, failure === 'append-only' ? 0 : 1);
    assert.equal((await rows(f.parent)).length, failure === 'truncate-and-unlink' ? (existing ? 2 : 1) : failure === 'append-only' && existing ? 1 : 0);
    if (failure === 'truncate-and-unlink') {
      assert.deepEqual(await f.box.choose(true, {}, f.peer),
        { ok: false, code: 'USAGE_REMOVAL_UNCONFIRMED', words: usageLoggingStopIncomplete });
      assert.equal(await f.box.status(), 'refused');
    }
    restore();
    assert.deepEqual(await f.box.choose(true, {}, f.peer), { ok: true, words: usageLoggingStopped });
    assert.deepEqual(await rows(f.parent), []);
    assert.equal(await f.store.append(fresh()), 'unavailable');
  });
}

for (const existing of [false, true]) for (const cause of ['local-write-error', 'box-write-error', 'unavailable-choice']) {
  test(`${cause} uses only best-effort truncation for ${existing ? 'existing' : 'new'} segment`, async t => {
    const f = await slot(t, existing);
    let wrote = false, truncates = 0, unlinks = 0;
    const store = cause === 'local-write-error' ? new UsageStore(f.directory, f.parent, async () => true) : f.store;
    // Use the same store's current segment for the existing case.
    if (cause === 'local-write-error' && existing) assert.equal(await store.append(fresh()), 'recorded');
    intercept(t, {
      open: original => async (path, flags, ...args) => {
        const file = await original(path, flags, ...args);
        if (!segment(path)) return file;
        const write = file.writeFile.bind(file);
        file.writeFile = async value => {
          await write(value); wrote = true;
          if (cause === 'local-write-error') throw Error('Fabricated write failure');
          if (cause === 'box-write-error') { await f.box.write('refused'); throw Error('Fabricated write failure'); }
          await fs.writeFile(join(f.state, 'usage-log-choice.json'), '{}', { mode: 0o600 });
        };
        file.truncate = async () => { truncates++; throw Error('Fabricated truncate failure'); };
        return file;
      },
      unlink: original => async path => { if (segment(path)) unlinks++; return original(path); },
    });
    assert.equal(await store.append(fresh()), 'unavailable');
    assert.equal(wrote, true); assert.equal(truncates, 1); assert.equal(unlinks, 0);
    assert.ok((await rows(f.parent)).length > 0);
  });
}

const pythonHelper = fileURLToPath(new URL('../dist/own-work-lock.py', import.meta.url));
const pythonLock = (path, { budgetMs = 1000 } = {}) => acquirePythonLock(pythonHelper, path, { deadline: Date.now() + budgetMs });
const backends = process.platform === 'win32' ? [['Node', acquireLock]] : [['default', acquireLock], ['Python', pythonLock]];

for (const [backend, lock] of backends) for (const existing of [false, true]) {
  for (const pauseAt of ['append-close', 'rollback-truncate', 'rollback-close']) test(`${backend}: ${pauseAt} settles before removal, ${existing ? 'existing' : 'new'} segment`, { timeout: testTime(15000) }, async t => {
    const f = await slot(t, existing, lock), race = raceFixture(t), entered = Promise.withResolvers(), { resume } = race;
    let paused = false, stoppingFinished = false, refused = false, truncated = false;
    const restore = intercept(t, {
      open: original => async (path, flags, ...args) => {
        const file = await original(path, flags, ...args);
        if (!segment(path)) return file;
        const append = Boolean(flags & constants.O_APPEND);
        const rollback = Boolean(flags & constants.O_RDWR);
        const write = file.writeFile.bind(file), truncate = file.truncate.bind(file), close = file.close.bind(file);
        file.writeFile = async value => {
          // Reproduce Windows verifyRegular's read-only identity close on POSIX too.
          if (pauseAt === 'rollback-close') await (await fs.open(path, constants.O_RDONLY)).close();
          await write(value); await f.box.write('refused'); refused = true;
        };
        const barrier = async point => {
          if (pauseAt === point && !paused) {
            assert.equal(refused, true, 'refusal must be published before segment cleanup');
            if (point === 'rollback-close') assert.equal(truncated, true, 'rollback must truncate before its close');
            paused = true; entered.resolve(); await resume.promise;
          }
        };
        file.truncate = async size => { await barrier('rollback-truncate'); await truncate(size); truncated = true; };
        file.close = async () => {
          try {
            if (append) await barrier('append-close');
            else if (rollback) await barrier('rollback-close');
          } finally { await close(); }
        };
        return file;
      },
    });
    const append = race.track(f.store.append(fresh()));
    await Promise.race([entered.promise, append.then(result => assert.fail(`Append settled before segment barrier: ${result}`))]);
    try {
      // A peer must not acquire while any segment I/O is paused, even after refusal.
      assert.equal(await f.peer.control(async () => assert.fail('Writer released its lock with pending I/O')), undefined);
      const stopping = race.track(f.box.choose(true, {}, f.store).then(reply => { stoppingFinished = true; return reply; }));
      assert.equal(stoppingFinished, false);
      resume.resolve();
      assert.equal(await append, 'unavailable');
      assert.deepEqual(await stopping, { ok: true, words: usageLoggingStopped });
    } finally { resume.resolve(); await append; restore(); }
    assert.deepEqual(await rows(f.parent), []);
  });

  for (const stopAt of ['before-first-check', 'after-append']) test(`${backend}: refusal ${stopAt}, ${existing ? 'existing' : 'new'} segment`, async t => {
    const f = await slot(t, existing, lock), race = raceFixture(t), entered = Promise.withResolvers(), { resume } = race;
    const permitted = f.store.permitted;
    race.restorers.push(() => { f.store.permitted = permitted; });
    if (stopAt === 'before-first-check') f.store.permitted = async () => { entered.resolve(); await resume.promise; return permitted(); };
    const append = race.track(f.store.append(fresh()));
    if (stopAt === 'before-first-check') await entered.promise;
    else assert.equal(await append, 'recorded');
    try {
      assert.deepEqual(await race.track(f.box.choose(true, f.action.args, f.peer)), { ok: true, words: usageLoggingStopped });
      assert.deepEqual(await rows(f.parent), []);
    } finally { resume.resolve(); }
    assert.equal(await append, stopAt === 'before-first-check' ? 'unavailable' : 'recorded');
    assert.deepEqual(await rows(f.parent), []);
  });

  for (const stopStore of ['same', 'peer', 'obstructed']) test(`${backend}: stale final choice close, ${stopStore} stop, ${existing ? 'existing' : 'new'} segment`, { timeout: testTime(15000) }, async t => {
    const f = await slot(t, existing, lock), race = raceFixture(t), entered = Promise.withResolvers(), { resume } = race, durable = Promise.withResolvers();
    let wrote = false, paused = false, stoppingFinished = false;
    const publish = f.box.write;
    race.restorers.push(() => { f.box.write = publish; });
    f.box.write = async status => { await publish.call(f.box, status); durable.resolve(); };
    const restore = intercept(t, {
      open: original => async (path, ...args) => {
        const file = await original(path, ...args);
        if (segment(path)) {
          const write = file.writeFile.bind(file);
          file.writeFile = async value => { await write(value); wrote = true; };
        } else if (String(path) === join(f.state, 'usage-log-choice.json')) {
          const read = file.readFile.bind(file), close = file.close.bind(file);
          let pause = false;
          file.readFile = async (...values) => {
            const bytes = await read(...values);
            if (wrote && !paused) { assert.equal(JSON.parse(bytes).status, 'confirmed'); paused = true; pause = true; }
            return bytes;
          };
          file.close = async () => {
            if (pause) await pauseChoiceClose(close, async () => { entered.resolve(); await resume.promise; });
            else await close();
          };
        }
        return file;
      },
    });
    const append = race.track(f.store.append(fresh()));
    await Promise.race([entered.promise, append.then(result => assert.fail(`Append settled before choice barrier: ${result}`))]);
    const remover = stopStore === 'same' ? f.store : f.peer;
    const stopping = race.track(f.box.choose(true, f.action.args, remover).then(reply => { stoppingFinished = true; return reply; }));
    try {
      await publicationOrReply(durable.promise, stopping, f.box);
      assert.equal(JSON.parse(await fs.readFile(join(f.state, 'usage-log-choice.json'), 'utf8')).status, 'refused');
      if (stopStore === 'obstructed') {
        assert.deepEqual(await stopping, { ok: false, code: 'USAGE_REMOVAL_UNCONFIRMED', words: usageLoggingStopIncomplete });
        assert.equal((await rows(f.parent)).length, existing ? 2 : 1);
      } else assert.equal(stoppingFinished, false, 'success must wait for the paused writer to settle');
    } finally { resume.resolve(); }
    assert.equal(await append, 'recorded', 'a stale return value does not establish retained rows');
    if (stopStore !== 'obstructed') assert.deepEqual(await stopping, { ok: true, words: usageLoggingStopped });
    else assert.deepEqual(await f.box.choose(true, {}, f.peer), { ok: true, words: usageLoggingStopped });
    restore();
    assert.deepEqual(await rows(f.parent), []);
    assert.equal(await f.store.append(fresh()), 'unavailable');
  });
}

function observeChild(t, child) {
  let errors = '', ended, failure;
  child.stderr.on('data', chunk => { errors = (errors + chunk).slice(0, 4096); });
  const messages = [], waiting = [];
  child.on('message', message => { const waiter = waiting.shift(); if (waiter) waiter.resolve(message); else messages.push(message); });
  child.on('error', error => { failure = error; });
  const closed = new Promise(resolve => child.once('close', code => {
    ended = failure ?? Error(`Writer exited before its next message (code ${code}, signal ${child.signalCode}): ${errors}`);
    for (const waiter of waiting.splice(0)) waiter.reject(ended);
    resolve(code);
  }));
  cleanupAfterTest(t, async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  }, 'close');
  const next = () => {
    if (messages.length) return Promise.resolve(messages.shift());
    if (ended) return Promise.reject(ended);
    const waiter = Promise.withResolvers(); waiting.push(waiter); return waiter.promise;
  };
  return { resume: () => {
    if (child.connected) child.send('resume', () => {});
  }, next, finish: async () => assert.equal(await closed, 0, errors) };
}

async function pausedWriter(t, f, existing, backend, exitAt = '') {
  const source = `
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    import { join } from 'node:path';
    import { randomUUID } from 'node:crypto';
    import { UsageStore, usageLimits } from ${JSON.stringify(new URL('../dist/usage-log.js', import.meta.url).href)};
    import { BoxUsage } from ${JSON.stringify(new URL('../dist/usage-box.js', import.meta.url).href)};
    import { acquireUsageLock as acquireLock } from ${JSON.stringify(new URL('../dist/usage-lock.js', import.meta.url).href)};
    import { acquireLock as acquirePythonLock } from ${JSON.stringify(new URL('../dist/python-lock.js', import.meta.url).href)};
    const [state, parent, directory, existing, backend, exitAt] = process.argv.slice(1);
    const pauseChoiceClose = ${pauseChoiceClose.toString()};
    const lock = backend === 'Python' ? (path, { budgetMs }) => acquirePythonLock(${JSON.stringify(pythonHelper)}, path, { deadline: Date.now() + budgetMs }) : acquireLock;
    const box = new BoxUsage(state, directory, async () => {});
    const store = new UsageStore(directory, parent, () => box.permitted(), async () => {}, Date.now, usageLimits, lock);
    const fresh = () => ({ at: new Date().toISOString(), kind: 'connection.open', session: randomUUID(), route: 'shell', client: 'unknown', serviceVersion: '0.0.0' });
    await store.maintain();
    if (exitAt === 'before-pause') process.exit(7);
    if (existing === 'true' && await store.append(fresh()) !== 'recorded') throw Error('Seed append failed');
    let wrote = false, paused = false;
    const resume = new Promise(resolve => process.once('message', resolve));
    const original = fs.open;
    fs.open = async (path, ...args) => {
      const file = await original(path, ...args);
      if (String(path).endsWith('.jsonl')) {
        const write = file.writeFile.bind(file);
        file.writeFile = async value => { await write(value); wrote = true; };
      } else if (String(path) === join(state, 'usage-log-choice.json')) {
        const read = file.readFile.bind(file), close = file.close.bind(file);
        let pause = false;
        file.readFile = async (...values) => {
          const bytes = await read(...values);
          if (wrote && !paused) {
            if (JSON.parse(bytes).status !== 'confirmed') throw Error('Expected confirmed snapshot');
            paused = true; pause = true;
          }
          return bytes;
        };
        file.close = async () => {
          if (pause) await pauseChoiceClose(close, async () => {
            process.send('paused'); await resume;
            if (exitAt === 'after-pause') process.exit(8);
          });
          else await close();
        };
      }
      return file;
    };
    syncBuiltinESMExports();
    try { process.send(await store.append(fresh())); }
    finally { fs.open = original; syncBuiltinESMExports(); process.disconnect(); }`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', source, f.state, f.parent, f.directory, String(existing), backend, exitAt],
    { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  const writer = observeChild(t, child);
  assert.equal(await writer.next(), 'paused');
  return writer;
}

for (const exitAt of ['before-pause', 'after-pause']) test(`writer exit ${exitAt} rejects IPC waits and permits fixture deletion`, { timeout: testTime(10000) }, async t => {
  const scope = cleanupScope(t);
  const f = await slot(scope, false);
  try {
    if (exitAt === 'before-pause') {
      await assert.rejects(pausedWriter(scope, f, false, 'default', exitAt), /Writer exited.*code 7/);
    } else {
      const writer = await pausedWriter(scope, f, false, 'default', exitAt);
      writer.resume();
      await assert.rejects(writer.next(), /Writer exited.*code 8/);
      await assert.rejects(writer.next(), /Writer exited.*code 8/);
      await assert.rejects(writer.finish(), { code: 'ERR_ASSERTION' });
    }
  } finally { await scope.close(); }
  await assert.rejects(fs.access(f.state), { code: 'ENOENT' });
});

for (const [backend, lock] of backends) for (const existing of [false, true]) for (const incomplete of [false, true]) {
  test(`${backend}: two processes, ${existing ? 'existing' : 'new'} segment, ${incomplete ? 'incomplete stop then startup retry' : 'successful stop'}`, { timeout: testTime(20000) }, async t => {
    const f = await slot(t, false, lock), race = raceFixture(t), durable = Promise.withResolvers();
    const writer = await pausedWriter(t, f, existing, backend);
    race.releases.push(writer.resume);
    const publish = f.box.write;
    race.restorers.push(() => { f.box.write = publish; });
    f.box.write = async status => { await publish.call(f.box, status); durable.resolve(); };
    let finished = false;
    const stopping = race.track(f.box.choose(true, f.action.args, f.peer).then(reply => { finished = true; return reply; }));
    try {
      await publicationOrReply(durable.promise, stopping, f.box);
      if (incomplete) assert.deepEqual(await stopping, { ok: false, code: 'USAGE_REMOVAL_UNCONFIRMED', words: usageLoggingStopIncomplete });
      else assert.equal(finished, false);
    } finally { writer.resume(); }
    assert.equal(await writer.next(), 'recorded');
    await writer.finish();
    if (incomplete) {
      assert.equal((await rows(f.parent)).length, existing ? 2 : 1);
      // The startup path uses a fresh box status and a fresh store's locked removal.
      const restarted = new BoxUsage(f.state, f.directory, async () => {});
      assert.equal(await restarted.status(), 'refused');
      const startup = new UsageStore(f.directory, f.parent, () => restarted.permitted(), async () => {}, Date.now, usageLimits, lock);
      await startup.remove();
    } else assert.deepEqual(await stopping, { ok: true, words: usageLoggingStopped });
    assert.deepEqual(await rows(f.parent), []);
    assert.equal(await f.store.append(fresh()), 'unavailable');
  });
}
