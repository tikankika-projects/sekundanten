// Information only: observations never select a backend or establish Windows support.
import { constants, existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { copyFile, lstat, mkdtemp, open, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { fork, spawn, spawnSync } from 'node:child_process';
import { release, tmpdir } from 'node:os';
import { join, parse, posix, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const script = fileURLToPath(import.meta.url);
const role = process.argv[2];
const dryRun = process.argv.includes('--dry-run-darwin');
if (dryRun ? process.platform !== 'darwin' : process.platform !== 'win32') {
  throw new Error('Requires native Windows, or --dry-run-darwin on Darwin only.');
}
const flags = constants.O_RDWR | constants.O_CREAT |
  // Node does not expose O_EXLOCK on every Darwin runtime; 0x20 is the SDK value.
  (dryRun ? (constants.O_EXLOCK ?? 0x20) | constants.O_NONBLOCK : 0x10000000);
const busyCode = dryRun ? 'EAGAIN' : 'EBUSY';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const fault = code => Object.assign(new Error(code), { code });
// Never emit error messages, command output or full paths: they can contain host details.
const failure = error => ({ ok: false, code: error.code ?? 'UNKNOWN', errno: error.errno ?? null });
const capture = async action => {
  try { return { ok: true, code: null, errno: null, ...await action() }; }
  catch (error) { return failure(error); }
};
const identity = value => ({ dev: String(value.dev), ino: String(value.ino), size: String(value.size), nlink: String(value.nlink) });
const equal = (a, b) => a.ok && b.ok ? { dev: a.dev === b.dev, ino: a.ino === b.ino, pair: a.dev === b.dev && a.ino === b.ino } : null;
const children = new Map();
function track(child) {
  const done = new Promise(resolve => {
    child.once('error', error => resolve(failure(error)));
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  children.set(child, done);
  if (child.pid) process.send?.({ child: child.pid, alive: true });
  done.then(() => {
    children.delete(child);
    if (child.pid) process.send?.({ child: child.pid, alive: false });
  });
  return done;
}
async function stop(child) {
  const done = children.get(child);
  if (!done) return;
  child.kill('SIGKILL');
  await done;
}
async function cleanChildren() {
  await Promise.all([...children.keys()].map(stop));
}
function worker() {
  const child = fork(script, ['--worker', ...(dryRun ? ['--dry-run-darwin'] : [])], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  track(child);
  let sequence = 0;
  const request = (action, args = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const finish = (error, result) => {
      clearTimeout(timer); child.off('message', onMessage); child.off('close', onClose); child.off('error', onError);
      if (error) reject(error); else resolve(result);
    };
    const onMessage = message => { if (message.id === id) finish(null, message.result); };
    const onClose = () => finish(fault('CHILD_EXIT'));
    const onError = error => finish(error);
    const timer = setTimeout(() => finish(fault('CHILD_TIMEOUT')), 16000);
    child.on('message', onMessage); child.once('close', onClose); child.once('error', onError);
    child.send({ id, action, ...args }, error => { if (error) finish(error); });
  });
  return { child, request };
}
async function tryOpen(pathname, mode = flags) {
  return capture(async () => {
    const handle = await open(pathname, mode, 0o600);
    try { return { identity: identity(await handle.stat({ bigint: true })) }; }
    finally { await handle.close(); }
  });
}
async function inspect(pathname, handle, heldIdentity) {
  const namedLstat = await capture(async () => identity(await lstat(pathname, { bigint: true })));
  const namedStat = await capture(async () => identity(await stat(pathname, { bigint: true })));
  const canonical = await capture(async () => ({ equalsOriginal: await realpath(pathname) === pathname }));
  const heldStat = handle ? await capture(async () => identity(await handle.stat({ bigint: true }))) : heldIdentity;
  return {
    lstat: namedLstat, stat: namedStat, realpath: canonical, handleStat: heldStat,
    lstatVsHandle: equal(namedLstat, heldStat), statVsHandle: equal(namedStat, heldStat),
    lstatVsStat: equal(namedLstat, namedStat),
    dataReadOpen: await tryOpen(pathname, constants.O_RDONLY),
    secondExclusiveOpen: await tryOpen(pathname),
    expectedContentionCode: busyCode,
    handleStatSource: handle ? 'this-process-handle' : 'live-holder-ipc-snapshot',
  };
}
async function acquire(pathname, deadline, codes) {
  const started = performance.now();
  while (performance.now() < deadline) {
    try { return { handle: await open(pathname, flags, 0o600), waitedMs: performance.now() - started }; }
    catch (error) {
      codes[error.code ?? 'UNKNOWN'] = (codes[error.code ?? 'UNKNOWN'] ?? 0) + 1;
      if (error.code !== busyCode) throw error;
      await delay(3);
    }
  }
  throw fault('ACQUIRE_TIMEOUT');
}
async function counter(pathname, end) {
  const counterPath = join(parse(pathname).dir, 'fabricated-counter.json');
  const marker = join(parse(pathname).dir, 'overlap.marker');
  const codes = {}, failures = [];
  let completed = 0, overlaps = 0, longestWaitMs = 0;
  for (let round = 0; round < 50; round++) {
    let handle, ownsMarker = false;
    try {
      const waitStarted = performance.now();
      let acquired;
      try { acquired = await acquire(pathname, Math.min(end, waitStarted + 2000), codes); }
      finally { longestWaitMs = Math.max(longestWaitMs, performance.now() - waitStarted); }
      handle = acquired.handle;
      codes.OK = (codes.OK ?? 0) + 1;
      try { writeFileSync(marker, 'fabricated', { flag: 'wx' }); ownsMarker = true; }
      catch (error) { if (error.code === 'EEXIST') overlaps++; else throw error; }
      const value = JSON.parse(readFileSync(counterPath, 'utf8')).count;
      await delay(2); // Force overlap opportunities, rather than relying on a lucky schedule.
      writeFileSync(counterPath, JSON.stringify({ count: value + 1 }));
      completed++;
    } catch (error) { failures.push({ round, ...failure(error) }); }
    finally {
      if (ownsMarker) unlinkSync(marker);
      if (handle) await handle.close();
    }
    if (performance.now() >= end) break;
  }
  return { completed, overlaps, longestWaitMs, codes, failures };
}

async function serveWorker() {
  let held;
  process.on('message', async message => {
    const result = await capture(async () => {
      switch (message.action) {
        case 'hold': {
          if (held) throw fault('ALREADY_HELD');
          held = await open(message.path, message.reader ? constants.O_RDONLY : flags, 0o600);
          return { identity: { ok: true, ...identity(await held.stat({ bigint: true })) } };
        }
        case 'release': await held?.close(); held = undefined; return {};
        case 'attempt': return await tryOpen(message.path);
        case 'inspect': return await inspect(message.path, held, message.heldIdentity);
        case 'counter': return await counter(message.path, performance.now() + 14000);
        case 'ready': return {};
        default: throw fault('UNKNOWN_ACTION');
      }
    });
    process.send?.({ id: message.id, result });
  });
  process.on('disconnect', () => { void held?.close().finally(() => process.exit()); if (!held) process.exit(); });
}

async function legacy(pathname, root) {
  if (dryRun) return { skipped: true, reason: 'Legacy Windows byte locks are win32-only.' };
  const { discoverInterpreter } = await import('../dist/python-lock.js');
  const interpreter = await discoverInterpreter(Date.now() + 5000, {
    spawnProcess: (...args) => { const child = spawn(...args); track(child); return child; },
  });
  const baselinePath = resolve('dist/own-work-lock.py');
  const baseline = readFileSync(baselinePath, 'utf8');
  async function python(source) {
    const child = spawn(interpreter, source ? ['-I', '-S', '-c', source, pathname, '0.15'] : ['-I', '-S', baselinePath, pathname, '0.15'], { cwd: root, stdio: ['pipe', 'pipe', 'ignore'] });
    const done = track(child);
    child.stdin.on('error', () => {});
    let readyText = '';
    const ready = new Promise(resolve => {
      child.stdout.on('data', bytes => { readyText = (readyText + bytes).slice(0, 1000); if (/opened|locked/.test(readyText)) resolve(true); });
      done.then(() => resolve(false));
    });
    return { child, ready, done };
  }
  const results = {};
  let handle;
  try {
    handle = await open(pathname, flags, 0o600);
    const contender = await python();
    results.pythonAgainstNode = await contender.done;
  } finally { await handle?.close(); }
  const old = await python();
  results.pythonHolderReady = await old.ready;
  results.nodeAgainstPython = await tryOpen(pathname);
  old.child.stdin.end(); results.pythonRelease = await old.done;
  const barrier = baseline.replace('descriptor = os.open(path, flags, 0o600)', 'descriptor = os.open(path, flags, 0o600)\n        print("opened", flush=True)\n        sys.stdin.buffer.read(1)');
  if (barrier === baseline) throw fault('BASELINE_BARRIER_MISSING');
  const paused = await python(barrier);
  results.beforeByteLockReady = await paused.ready;
  results.nodeAgainstPreByteLock = await tryOpen(pathname);
  paused.child.stdin.end('x'); results.barrierRelease = await paused.done;
  return results;
}

async function runCase(name, root, rawFixture) {
  if (name === 'temp-path-forms') {
    // Copy only platform.ts's comparison rule; never import the product backend.
    const paths = dryRun ? posix : win32;
    const pathKey = value => {
      const normal = paths.resolve(value);
      return dryRun ? normal : normal.normalize('NFC').toLowerCase();
    };
    async function forms(value) {
      const result = { inspected: false, containsTilde: value?.includes('~') ?? false, equalsRealpathExactly: false, equalUnderPathKey: false };
      try {
        const canonical = await realpath(value);
        return { ...result, inspected: true, equalsRealpathExactly: value === canonical, equalUnderPathKey: pathKey(value) === pathKey(canonical) };
      } catch { return result; } // A diagnostic observation must never fail the run.
    }
    return { tmpdir: await forms(tmpdir()), fabricatedFolder: await forms(rawFixture) };
  }
  const pathname = join(root, 'workspace.lock');
  await writeFile(pathname, '');
  switch (name) {
    case 'child-holder-parent-contender': {
      const peer = worker();
      const holder = await peer.request('hold', { path: pathname });
      return { holder, contender: await tryOpen(pathname), expectedContentionCode: busyCode };
    }
    case 'parent-holder-child-contender': {
      const peer = worker();
      const handle = await open(pathname, flags, 0o600);
      try { return { holder: { ok: true }, contender: await peer.request('attempt', { path: pathname }), expectedContentionCode: busyCode }; }
      finally { await handle.close(); }
    }
    case 'close-then-reacquire': {
      const peer = worker();
      const holder = await peer.request('hold', { path: pathname });
      const duringHold = await tryOpen(pathname);
      const released = await peer.request('release');
      return { holder, duringHold, released, afterClose: await tryOpen(pathname) };
    }
    case 'metadata-during-hold': {
      const peer = worker();
      const holder = await peer.request('hold', { path: pathname });
      if (!holder.ok) return { holder, skipped: true, reason: 'Holder could not open the fabricated file.' };
      return { holderProcess: await peer.request('inspect', { path: pathname }), separateProcess: await inspect(pathname, undefined, holder.identity) };
    }
    case 'rename-unlink-copy-under-hold': {
      const results = {};
      // Separate fixtures: Darwin permits rename/unlink, which must not affect the next observation.
      for (const action of ['rename', 'unlink', 'copyFile']) {
        const source = join(root, `${action}.lock`), destination = join(root, `${action}.copy`);
        const handle = await open(source, flags, 0o600);
        try {
          results[action] = await capture(async () => {
            if (action === 'rename') await rename(source, destination);
            if (action === 'unlink') await unlink(source);
            if (action === 'copyFile') await copyFile(source, destination);
            return {};
          });
        } finally { await handle.close(); }
      }
      return results;
    }
    case 'creation-and-byte-preservation': {
      const results = [];
      for (const bytes of [null, '', 'x']) {
        await rm(pathname, { force: true });
        if (bytes !== null) await writeFile(pathname, bytes);
        const before = bytes === null ? null : identity(await stat(pathname, { bigint: true }));
        const handle = await open(pathname, flags, 0o600);
        let held;
        try { held = identity(await handle.stat({ bigint: true })); }
        finally { await handle.close(); }
        const after = identity(await stat(pathname, { bigint: true }));
        results.push({ initial: bytes === null ? 'absent' : `${bytes.length}-byte`, before, held, after, heldVsAfter: equal({ ok: true, ...held }, { ok: true, ...after }), bytesUnchanged: readFileSync(pathname, 'utf8') === (bytes ?? ''), identityUnchanged: before === null ? null : equal({ ok: true, ...before }, { ok: true, ...after }) });
      }
      return { files: results };
    }
    case 'forced-kill-20': {
      const rounds = [], failures = [];
      let maximumMs = 0;
      for (let round = 0; round < 20; round++) {
        const peer = worker();
        try {
          const holder = await peer.request('hold', { path: pathname });
          if (!holder.ok) throw Object.assign(fault(holder.code), { errno: holder.errno });
          const done = children.get(peer.child);
          peer.child.kill('SIGKILL'); const exit = await done;
          const start = performance.now(), codes = {};
          const acquired = await acquire(pathname, start + 1000, codes);
          const elapsedMs = performance.now() - start;
          await acquired.handle.close(); maximumMs = Math.max(maximumMs, elapsedMs);
          rounds.push({ round, exit, elapsedMs, codes, ok: true });
        } catch (error) { failures.push({ round, ...failure(error) }); }
        finally { await stop(peer.child); }
      }
      return { requested: 20, completed: rounds.length, maximumMs, failures, rounds };
    }
    case 'four-process-counter': {
      writeFileSync(join(root, 'fabricated-counter.json'), '{"count":0}');
      const peers = Array.from({ length: 4 }, worker);
      await Promise.all(peers.map(peer => peer.request('ready')));
      const results = await Promise.all(peers.map(peer => peer.request('counter', { path: pathname })));
      const codes = {};
      for (const result of results) for (const [code, count] of Object.entries(result.codes ?? {})) codes[code] = (codes[code] ?? 0) + count;
      return { processes: 4, roundsEach: 50, expectedCount: 200, finalCount: JSON.parse(readFileSync(join(root, 'fabricated-counter.json'), 'utf8')).count, overlaps: results.reduce((sum, row) => sum + (row.overlaps ?? 0), 0), codes, longestWaitMs: Math.max(...results.map(row => row.longestWaitMs ?? 0)), workers: results };
    }
    case 'reader-then-release': {
      if (dryRun) return { skipped: true, reason: 'Darwin flock does not model Windows data-open sharing.' };
      const peer = worker();
      const reader = await peer.request('hold', { path: pathname, reader: true });
      if (!reader.ok) return { reader };
      const duringReader = await tryOpen(pathname);
      const start = performance.now(), codes = {};
      // Start retrying while the reader is still live, then explicitly release it.
      const pending = acquire(pathname, start + 2000, codes).then(value => ({ value }), error => ({ error }));
      await delay(100); const released = await peer.request('release');
      const releasedAt = performance.now();
      const settled = await pending;
      if (settled.error) return { reader, duringReader, released, codes, acquisition: failure(settled.error) };
      const acquired = settled.value;
      try { return { reader, duringReader, released, codes, acquisitionMs: performance.now() - start, afterReleaseMs: performance.now() - releasedAt }; }
      finally { await acquired.handle.close(); }
    }
    case 'permission-denial': {
      if (dryRun) return { skipped: true, reason: 'icacls is win32-only.' };
      // A well-known SID avoids account lookup and never names a person.
      const sid = '*S-1-1-0';
      async function icacls(args) {
        const child = spawn('icacls.exe', [pathname, ...args], { stdio: 'ignore', windowsHide: true });
        return await track(child);
      }
      let denied;
      try {
        denied = await icacls(['/deny', `${sid}:(R,W)`]);
        if (denied.code !== 0) return { icacls: denied, skipped: true, reason: 'icacls did not apply the fabricated-file deny rule.' };
        return { icacls: denied, deniedOpen: await tryOpen(pathname) };
      } finally {
        // Remove the explicit deny even when the observation fails; parent cleanup also removes the fixture.
        const restored = await icacls(['/remove:d', sid]);
        process.send?.({ note: { permissionRestoration: restored } });
      }
    }
    case 'legacy-python-orders': return await legacy(pathname, root);
    default: throw fault('UNKNOWN_CASE');
  }
}

async function rowProcess() {
  const [name, root, rawFixture] = process.argv.slice(3, 6);
  let result;
  try { result = await capture(() => runCase(name, root, rawFixture)); }
  finally { await cleanChildren(); }
  process.send?.({ result }, () => process.disconnect());
}

async function main() {
  const started = performance.now(), roots = [], descendants = new Set();
  let tempRoot, rawTempFixture;
  let timedOut = false, rows = 0, rowFailures = 0, cleanupFailed = false;
  const unconfirmed = new Set();
  const report = (name, result) => {
    rows++;
    if (result.ok === false || result.timedOut || result.processFailed) rowFailures++;
    process.stdout.write(JSON.stringify({ case: name, platform: process.platform, osRelease: release(), node: process.version, uv: process.versions.uv, dryRunDarwin: dryRun, acceptance: false, ...result }) + '\n');
  };
  // An outer process keeps even a synchronous filesystem operation inside a killable row.
  function unconfirmedPids(pids) {
    for (const pid of pids) {
      try { process.kill(pid, 0); }
      catch (error) { if (error.code === 'ESRCH') continue; }
      cleanupFailed = true; process.exitCode = 1;
      if (!unconfirmed.has(pid)) {
        unconfirmed.add(pid);
        report('cleanup-unconfirmed', { ok: false, code: 'IDENTITY_UNCONFIRMED', pid, detail: 'identity unconfirmed; not signalled' });
      }
    }
  }
  function killRow(child) {
    if (!child.pid) return;
    if (child.exitCode !== null || child.signalCode !== null || !children.has(child)) {
      unconfirmedPids([child.pid]); return;
    }
    if (process.platform === 'win32') {
      // Kill the tree before its parent, including a just-spawned worker whose IPC is still queued.
      spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 2000, windowsHide: true });
      child.kill('SIGKILL');
    } else {
      // Each detached row owns this group only while its original root is live.
      try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') child.kill('SIGKILL'); }
    }
  }
  const watchdog = setTimeout(() => {
    timedOut = true;
    for (const child of children.keys()) killRow(child);
    unconfirmedPids(descendants);
  }, 155000);
  const hardStop = setTimeout(() => {
    for (const child of children.keys()) killRow(child);
    report('cleanup-timeout', { ok: false, code: 'TOTAL_TIMEOUT', cleanupComplete: false });
    process.exit(1);
  }, 170000);
  async function row(name, root, budgetMs = 18000, rawFixture) {
    if (timedOut) throw fault('TOTAL_TIMEOUT');
    const start = performance.now();
    const pathForms = name === 'temp-path-forms';
    const child = fork(script, ['--row', name, root, ...(pathForms ? [rawFixture ?? ''] : []), ...(dryRun ? ['--dry-run-darwin'] : [])], {
      detached: process.platform !== 'win32', stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: { ...process.env, ...(dryRun || pathForms ? {} : { TMP: tempRoot, TEMP: tempRoot }) },
    });
    const done = track(child), owned = new Set(), notes = [];
    let result, expired = false;
    child.on('message', message => {
      if (message.child) {
        if (message.alive) { descendants.add(message.child); owned.add(message.child); }
        else { descendants.delete(message.child); owned.delete(message.child); }
      }
      if (message.result) result = message.result;
      if (message.note) notes.push(message.note);
    });
    const timer = setTimeout(() => {
      expired = true;
      killRow(child);
      unconfirmedPids(owned);
    }, Math.min(budgetMs, Math.max(1, 150000 - (performance.now() - started))));
    let exit;
    try { exit = await done; }
    finally {
      clearTimeout(timer);
      unconfirmedPids(owned);
      for (const pid of owned) descendants.delete(pid);
    }
    const location = pathForms ? {} : {
      volume: parse(root).root, tempVolume: parse(tempRoot).root,
      location: await capture(async () => ({ lockVolume: parse(await realpath(join(root, 'workspace.lock'))).root, fixtureDev: String((await stat(root, { bigint: true })).dev) })),
    };
    report(name, { ...result, ...(result ? {} : { ok: false, code: expired ? 'ROW_TIMEOUT' : 'ROW_EXIT' }), timedOut: expired, processFailed: exit.code !== 0, exit, notes, elapsedMs: performance.now() - start, budgetMs, ...location });
  }
  try {
    const temp = process.platform === 'win32' && parse(tmpdir()).root.toUpperCase() !== 'C:\\' ? 'C:\\Windows\\Temp' : tmpdir();
    const root = await realpath(await mkdtemp(join(temp, 'sek-windows-lock-probe-'))); roots.push(root);
    tempRoot = root;
    if (!dryRun && parse(root).root.toUpperCase() !== 'C:\\') throw fault('C_TEMP_REQUIRED');
    try { rawTempFixture = await mkdtemp(join(tmpdir(), 'sek-windows-lock-path-forms-')); roots.push(rawTempFixture); }
    catch { /* The row reports inspected:false if the fabricated folder cannot be made. */ }
    await row('temp-path-forms', root, 18000, rawTempFixture);
    for (const name of ['child-holder-parent-contender', 'parent-holder-child-contender', 'close-then-reacquire', 'metadata-during-hold', 'rename-unlink-copy-under-hold', 'creation-and-byte-preservation', 'forced-kill-20', 'four-process-counter', 'reader-then-release', 'permission-denial', 'legacy-python-orders']) await row(name, root, name === 'forced-kill-20' ? 45000 : 18000);
    if (!dryRun && existsSync('D:\\')) {
      const second = await realpath(await mkdtemp('D:\\sek-windows-lock-probe-')); roots.push(second);
      for (const name of ['child-holder-parent-contender', 'parent-holder-child-contender', 'close-then-reacquire', 'metadata-during-hold', 'rename-unlink-copy-under-hold', 'four-process-counter']) await row(name, second);
    } else report('second-volume', { skipped: true, reason: dryRun ? 'D: volume observations are win32-only.' : 'D: does not exist.' });
  } catch (error) { report('probe-error', failure(error)); process.exitCode = 1; }
  finally {
    for (const child of children.keys()) killRow(child);
    await cleanChildren();
    unconfirmedPids(descendants);
    const cleanup = [];
    for (const root of roots) cleanup.push(await capture(async () => {
      // A row deadline can interrupt its own finally; restore the fabricated file's ACL here too.
      let aclRestoration;
      if (!dryRun && root !== rawTempFixture) {
        const result = spawnSync('icacls.exe', [join(root, 'workspace.lock'), '/remove:d', '*S-1-1-0'], { stdio: 'ignore', timeout: 2000, windowsHide: true });
        aclRestoration = { code: result.status, signal: result.signal, ...(result.error ? failure(result.error) : {}) };
      }
      await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      return { removed: !existsSync(root), volume: parse(root).root, aclRestoration };
    }));
    clearTimeout(watchdog);
    clearTimeout(hardStop);
    report('summary', { elapsedMs: performance.now() - started, totalBudgetMs: 155000, cleanupDeadlineMs: 170000, rowCount: rows, rowFailures, timedOut, liveChildren: children.size, trackedDescendants: descendants.size, identityUnconfirmed: unconfirmed.size, cleanupComplete: !cleanupFailed, cleanup, unproven: ['native Windows behaviour in a Darwin dry run', 'production transactions', 'Windows 11 and filter drivers', 'sleep/resume', 'cloud/network storage', 'power-loss durability', 'client readiness'] });
  }
}
if (role === '--worker') await serveWorker();
else if (role === '--row') await rowProcess();
else await main();
