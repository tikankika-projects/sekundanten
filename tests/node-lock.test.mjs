import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import filesystem, { chmod, lstat, mkdir, open, readFile, rename, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { acquireNodeLock, darwinLockFlags, initialiseNodeLock, lockContention, nodeLockCapability, probeNodeLock } from '../dist/node-lock.js';
import { acquireLock, configureWriterLock } from '../dist/writer-lock.js';
import { acquireLock as pythonLock, discoverInterpreter } from '../dist/python-lock.js';
import { Diagnostics } from '../dist/diagnostics.js';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { createOwnWorkServer } from '../dist/own-work-server.js';
import { seedOwnWork } from '../tools/seed-own-work.mjs';
import { cleanupAfterTest, serviceEnvironment, temporaryDirectory } from './helpers.mjs';

const native = { skip: process.platform !== 'darwin' };
const helper = resolve('dist/own-work-lock.py');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const io = code => Object.assign(new Error('Fabricated failure'), { code });
const finished = child => new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal })); });
const contenderSource = `const fs = require('node:fs'); try { const fd = fs.openSync(process.argv[1], Number(process.argv[2]), 0o600); fs.closeSync(fd); process.exitCode = 1; } catch (error) { process.stdout.write(error.code); process.exitCode = ['EAGAIN', 'EWOULDBLOCK'].includes(error.code) ? 0 : 2; }`;
async function refused(pathname) {
  const child = spawn(process.execPath, ['-e', contenderSource, pathname, String(darwinLockFlags())]);
  let output = ''; child.stdout.on('data', bytes => { output += bytes; });
  const result = await finished(child);
  assert.equal(result.code, 0, output); assert.match(output, /^(EAGAIN|EWOULDBLOCK)$/);
}

test('only the two Darwin would-block spellings are contention', () => {
  for (const code of ['EAGAIN', 'EWOULDBLOCK']) assert.ok(lockContention(io(code)));
  for (const code of ['EACCES', 'EPERM', 'EINVAL', 'ENOSYS', 'ENOTSUP', 'EIO', 'EBUSY']) assert.equal(lockContention(io(code)), false);
});

for (const platform of ['linux']) test(`${platform} selection leaves the Python helper in control`, async t => {
  const root = await temporaryDirectory(t, 'sek-lock-fallback-');
  await assert.rejects(acquireLock(helper, join(root, 'workspace.lock'), { platform, override: '',
    capability: () => { assert.fail('Other platforms must not probe Node locking'); } }), { code: 'WRITER_UNAVAILABLE' });
  await assert.rejects(lstat(join(root, 'workspace.lock')), { code: 'ENOENT' });
});

test('macOS capability self-check observes exclusion between separate opens', native, async () => {
  assert.equal(await initialiseNodeLock(), true);
  assert.equal(await probeNodeLock(constants.O_RDWR | constants.O_CREAT | constants.O_NONBLOCK), false, 'An ignored exclusive flag must disable the route');
});

for (const outcome of ['EAGAIN', 'EWOULDBLOCK', 'success', 'EACCES', 'EINVAL', 'EIO', 'unknown', 'first-open', 'verify', 'close', 'contention-close', 'contention-rm'])
test(`macOS probe checks the second open and cleans up after ${outcome}`, native, async () => {
  const original = filesystem.open, originalRm = filesystem.rm, handles = [];
  let pathname, attempts = 0;
  filesystem.open = async (name, flags, mode) => {
    pathname = String(name); attempts++;
    if (outcome === 'first-open' || attempts === 2 && outcome !== 'success' && outcome !== 'close')
      throw outcome === 'unknown' ? new Error('Fabricated unknown outcome') : io(outcome === 'first-open' || outcome.startsWith('contention-') ? 'EAGAIN' : outcome);
    // Let an ignored exclusive flag simulate an unexpectedly successful second open.
    const handle = await original(name, attempts === 2 ? constants.O_RDWR : flags, mode);
    handles.push(handle);
    if (outcome === 'verify') handle.stat = async () => { throw io('EIO'); };
    if (outcome === 'close' || outcome === 'contention-close') {
      const close = handle.close.bind(handle);
      handle.close = async () => { await close(); throw io('EIO'); };
    }
    return handle;
  };
  if (outcome === 'contention-rm') filesystem.rm = async (...args) => { await originalRm(...args); throw io('EIO'); };
  syncBuiltinESMExports();
  try {
    assert.equal(await probeNodeLock(), ['EAGAIN', 'EWOULDBLOCK'].includes(outcome));
    assert.equal(attempts, ['first-open', 'verify'].includes(outcome) ? 1 : 2);
    assert.ok(handles.every(handle => handle.fd === -1), 'Every opened descriptor is closed');
    await assert.rejects(lstat(resolve(pathname, '..')), { code: 'ENOENT' });
  } finally { filesystem.open = original; filesystem.rm = originalRm; syncBuiltinESMExports(); }
});

test('macOS owns the unchanged regular file and a second Node process is refused immediately', native, async t => {
  const root = await temporaryDirectory(t, 'sek-node-lock-'), pathname = join(root, 'workspace.lock');
  await writeFile(pathname, 'Fabricated persistent byte\n'); const before = await lstat(pathname);
  const release = await acquireLock(helper, pathname, { override: '' });
  try {
    await release.verify(); await refused(pathname);
    assert.equal((await lstat(pathname)).ino, before.ino);
    assert.equal(await readFile(pathname, 'utf8'), 'Fabricated persistent byte\n');
  } finally { await release(); }
  await assert.rejects(release.verify(), { code: 'WRITER_UNAVAILABLE' });
  const again = await acquireNodeLock(pathname, Date.now() + 1000); await again();
});

test('macOS uses Python when its capability check fails or is inconclusive', native, async t => {
  const root = await temporaryDirectory(t, 'sek-node-fallback-');
  for (const capability of [async () => false, async () => { throw io('EIO'); }]) {
    await assert.rejects(acquireLock(helper, join(root, 'workspace.lock'), { override: '', capability }), { code: 'WRITER_UNAVAILABLE' });
    const release = await acquireLock(helper, join(root, 'workspace.lock'), { capability }); await release.verify(); await release();
  }
});

test('macOS Node and the exact existing Python helper exclude each other and a waiting old opener progresses', native, async t => {
  const root = await temporaryDirectory(t, 'sek-mixed-lock-'), pathname = join(root, 'workspace.lock');
  const first = await pythonLock(helper, pathname);
  try { await refused(pathname); await assert.rejects(acquireNodeLock(pathname, Date.now() + 80), { code: 'WRITER_BUSY', effect: 'none' }); }
  finally { await first(); }
  const held = await acquireNodeLock(pathname, Date.now() + 1000);
  const started = performance.now(), waiting = pythonLock(helper, pathname);
  let acquired = false; waiting.then(() => { acquired = true; });
  await delay(150);
  // A timer can round down; hold the lock for the full monotonic interval before checking exclusion.
  while (performance.now() - started < 150) await delay(1);
  assert.equal(acquired, false);
  await held(); const legacy = await waiting; assert.ok(performance.now() - started >= 150); await legacy.verify(); await legacy();
});

test('macOS releases the kernel lock after a Node holder is killed with SIGKILL', native, async t => {
  const root = await temporaryDirectory(t, 'sek-killed-lock-'), pathname = join(root, 'workspace.lock');
  const module = pathToFileURL(resolve('dist/writer-lock.js')).href;
  const source = `import { acquireLock } from ${JSON.stringify(module)}; await acquireLock(process.argv[1], process.argv[2]); process.stdout.write('held'); setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', source, helper, pathname]);
  const done = finished(child); cleanupAfterTest(t, async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await done; }, 'close');
  await new Promise((resolve, reject) => { child.stdout.once('data', () => resolve()); child.once('error', reject); child.once('exit', () => reject(new Error('Holder ended before ready'))); });
  await refused(pathname); child.kill('SIGKILL'); assert.equal((await done).signal, 'SIGKILL');
  const next = await pythonLock(helper, pathname); await next.verify(); await next();
});

test('macOS Node can acquire after an exact baseline Python holder is killed with SIGKILL', native, async t => {
  const root = await temporaryDirectory(t, 'sek-killed-python-'), pathname = join(root, 'workspace.lock');
  const interpreter = await discoverInterpreter(Date.now() + 2000);
  const child = spawn(interpreter, ['-I', '-S', helper, pathname, '1'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const done = finished(child); cleanupAfterTest(t, async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await done; }, 'close');
  await new Promise((resolve, reject) => { child.stdout.once('data', bytes => { assert.match(String(bytes), /^locked\r?\n$/); resolve(); }); child.once('error', reject); child.once('exit', () => reject(new Error('Holder ended before ready'))); });
  await refused(pathname); child.kill('SIGKILL'); assert.equal((await done).signal, 'SIGKILL');
  const next = await acquireLock(helper, pathname, { override: '' }); await next.verify(); await next();
});

test('macOS retries contention and makes progress when the holder releases inside the deadline', native, async t => {
  const root = await temporaryDirectory(t, 'sek-retry-lock-'), pathname = join(root, 'workspace.lock');
  const first = await acquireNodeLock(pathname, Date.now() + 1000);
  const waiting = acquireNodeLock(pathname, Date.now() + 1000);
  await delay(80); await first(); const second = await waiting; await second.verify(); await second();
});

test('macOS bounded contention does no work and eventual late acquisition closes its descriptor', native, async t => {
  const root = await temporaryDirectory(t, 'sek-late-lock-'), pathname = join(root, 'workspace.lock');
  const started = Promise.withResolvers(), complete = Promise.withResolvers(); let handle;
  const pending = acquireNodeLock(pathname, Date.now() + 80, { opener: async (...args) => {
    started.resolve(); await complete.promise; handle = await open(...args); return handle;
  } });
  const rejected = assert.rejects(pending, { code: 'WRITER_BUSY', effect: 'none' });
  await started.promise; await rejected; complete.resolve();
  for (let index = 0; index < 100 && (!handle || handle.fd !== -1); index++) await delay(10);
  assert.equal(handle.fd, -1);
  const again = await acquireNodeLock(pathname, Date.now() + 1000); await again();
});

test('macOS rejects an acquisition exactly at its logical deadline and recognises both retry aliases', native, async t => {
  const root = await temporaryDirectory(t, 'sek-lock-boundary-'), pathname = join(root, 'workspace.lock');
  let clock = 0, calls = 0;
  await assert.rejects(acquireNodeLock(pathname, 40, { now: () => clock,
    pause: async ms => { clock += ms; }, opener: async () => { calls++; throw io(calls === 1 ? 'EWOULDBLOCK' : 'EAGAIN'); } }), { code: 'WRITER_BUSY' });
  assert.equal(calls, 2); assert.equal(clock, 40);
  await assert.rejects(lstat(pathname), { code: 'ENOENT' });
  await assert.rejects(acquireNodeLock(pathname, 0, { now: () => 0, opener: async () => assert.fail('Expired acquisition must not open') }), { code: 'WRITER_BUSY' });
});

test('macOS held writer keeps the exact public busy payload, bytes and operation evidence', native, async t => {
  const parent = await temporaryDirectory(t, 'sek-native-'), fixture = await seedOwnWork(parent);
  const store = await OwnWorkStore.connect(fixture.root), identity = { name: 'sekundanten', version: 'fixture', build: 'a'.repeat(64) };
  const server = createOwnWorkServer(identity, store, 'learner'), client = new Client({ name: 'fabricated-lock-proof', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport); await client.connect(clientTransport); cleanupAfterTest(t, () => client.close(), 'close');
  const target = { serviceId: 'sekundanten', workspaceId: fixture.workspaceId, objectId: fixture.masterId };
  const before = await store.read(target, 'learner'), bytes = await readFile(join(fixture.root, 'own-work/master.md'));
  const operationId = randomUUID(), release = await acquireLock(helper, join(fixture.root, '.journal/workspace.lock'));
  let reply;
  try {
    const started = Date.now();
    reply = await client.callTool({ name: 'own_work_commit', arguments: { target, operationId, expectedRevision: before.revision, changes: { properties: { set: { title: 'Fabricated blocked save' } } } } });
    assert.ok(Date.now() - started >= 4900);
  } finally { await release(); }
  assert.equal(reply.isError, true);
  const personTexts = {
    sv: 'Studiemappen är upptagen just nu av en annan sparning. Den här begäran har inte sparat något. Vänta en stund och försök igen.',
    en: 'The study folder is busy just now with another save. This request has saved nothing. Wait a moment and try again.',
  };
  assert.deepEqual(reply.structuredContent, { ok: false, code: 'WRITER_BUSY', effect: 'none', profile: 'sek-own-work/0.2-development', server: identity, runtimeId: store.runtimeId,
    message: personTexts.sv, personTexts, personView: { textFields: ['/personTexts'], firstSentence: '/personTexts', initialView: 'generic' } });
  assert.deepEqual(JSON.parse(reply.content[0].text), reply.structuredContent);
  assert.deepEqual(await readFile(join(fixture.root, 'own-work/master.md')), bytes);
  await assert.rejects(lstat(join(fixture.root, '.journal', operationId + '.json')), { code: 'ENOENT' });
});

test('macOS keeps permission, unsupported flags and unknown open failures distinct from contention', native, async t => {
  const root = await temporaryDirectory(t, 'sek-lock-errors-');
  for (const code of ['EACCES', 'EPERM', 'EINVAL', 'ENOSYS', 'ENOTSUP', 'EIO']) {
    let calls = 0;
    await assert.rejects(acquireNodeLock(join(root, 'workspace.lock'), Date.now() + 1000,
      { opener: async () => { calls++; throw io(code); } }), { code });
    assert.equal(calls, 1);
  }
});

test('macOS permission refusal keeps the Python-stage unavailable outcome rather than busy', native, async t => {
  const root = await temporaryDirectory(t, 'sek-denied-lock-'), pathname = join(root, 'workspace.lock');
  await writeFile(pathname, 'Fabricated unchanged bytes\n'); await chmod(pathname, 0);
  try { await assert.rejects(acquireLock(helper, pathname), { code: 'WRITER_UNAVAILABLE', effect: 'none' }); }
  finally { await chmod(pathname, 0o600); }
  assert.equal(await readFile(pathname, 'utf8'), 'Fabricated unchanged bytes\n');
});

test('macOS zero lock identity preserves the drive-unsupported mapping before and during ownership', native, async t => {
  const root = await temporaryDirectory(t, 'sek-zero-lock-'), pathname = join(root, 'workspace.lock');
  let held, zero = true;
  const opener = async (...args) => {
    held = await open(...args); const stat = held.stat.bind(held);
    held.stat = async (...args) => { const value = await stat(...args); return zero ? new Proxy(value, { get: (target, key) => key === 'ino' ? 0n : Reflect.get(target, key) }) : value; };
    return held;
  };
  await assert.rejects(acquireNodeLock(pathname, Date.now() + 1000, { opener }), { code: 'DRIVE_UNSUPPORTED' });
  assert.equal(held.fd, -1); zero = false;
  const release = await acquireNodeLock(pathname, Date.now() + 1000, { opener }); zero = true;
  try { await assert.rejects(release.verify(), { code: 'DRIVE_UNSUPPORTED', effect: 'unknown' }); }
  finally { await release(); }
});

test('macOS detects a replaced lock path and release cannot revive after descriptor reuse', native, async t => {
  const root = await temporaryDirectory(t, 'sek-lock-identity-'), pathname = join(root, 'workspace.lock');
  const release = await acquireNodeLock(pathname, Date.now() + 1000);
  await rename(pathname, pathname + '-original'); await writeFile(pathname, 'Fabricated replacement\n');
  await assert.rejects(release.verify(), { code: 'WRITER_UNAVAILABLE', effect: 'unknown' });
  await release(); const other = await open(pathname, constants.O_RDWR);
  try { await assert.rejects(release.verify(), { code: 'WRITER_UNAVAILABLE' }); await release(); await other.stat(); }
  finally { await other.close(); }
});

test('macOS private diagnostics ignore an abandoned directory lock without Python', native, async t => {
  const root = await temporaryDirectory(t, 'sek-diagnostic-lock-');
  const row = { timestamp: new Date().toISOString(), requestId: '11111111-1111-4111-8111-111111111111', instanceId: '22222222-2222-4222-8222-222222222222',
    operation: 'support_discover', outcome: 'prepared', build: 'a'.repeat(64), releaseIdentity: 'b'.repeat(64), prepared: [] };
  const diagnostics = new Diagnostics(root); await mkdir(join(root, '.write-lock'));
  assert.equal(await diagnostics.append(row), 'recorded');
  assert.deepEqual(JSON.parse(await readFile(diagnostics.path, 'utf8')), row);
});

test('an inconclusive Node-lock probe is retried while a successful capability check is cached', async () => {
  let calls = 0;
  const first = Promise.withResolvers();
  const capability = nodeLockCapability(async () => { calls++; return calls === 1 ? first.promise : true; });
  const a = capability(), b = capability();
  first.resolve(false);
  assert.deepEqual(await Promise.all([a, b]), [false, false]); assert.equal(calls, 1);
  assert.equal(await capability(), true); assert.equal(calls, 2);
  assert.equal(await capability(), true); assert.equal(calls, 2);
  let attempts = 0;
  const failing = nodeLockCapability(async () => { attempts++; throw io('EIO'); });
  assert.equal(await failing(), false); assert.equal(await failing(), false); assert.equal(attempts, 2);
});

test('non-Windows Node-only placement refuses an inconclusive lock check without starting Python', { skip: process.platform === 'win32' }, async t => {
  const root = await temporaryDirectory(t, 'sek-node-only-'), pathname = join(root, 'workspace.lock');
  configureWriterLock('node-only');
  try {
    for (const capability of [async () => false, async () => { throw io('EIO'); }]) {
      await assert.rejects(acquireLock(helper, pathname, { capability,
        spawnProcess: () => { assert.fail('Node-only placement must never start Python'); } }), { code: 'WRITER_UNAVAILABLE' });
      await assert.rejects(lstat(pathname), { code: 'ENOENT' });
    }
  } finally { configureWriterLock('auto'); }
});

for (const failed of ['probe.lock', 'workspace.lock']) test(`Node-only launch refuses a failed ${failed} open without Python`, native, async t => {
  const parent = await temporaryDirectory(t, 'sek-native-node-only-launch-'), fixture = await seedOwnWork(parent);
  const preload = join(parent, 'failed-open.mjs'), pythonStarted = join(parent, 'python-started');
  await writeFile(preload, `import { createRequire, syncBuiltinESMExports } from 'node:module';
const require = createRequire(import.meta.url), fs = require('node:fs/promises'), cp = require('node:child_process');
const open = fs.open, spawn = cp.spawn;
fs.open = async (name, ...args) => { if (String(name).endsWith(${JSON.stringify('/' + failed)})) throw Object.assign(new Error('Fabricated lock failure'), { code: 'EACCES' }); return open(name, ...args); };
cp.spawn = (command, ...args) => { if (command !== process.execPath) { require('node:fs').writeFileSync(${JSON.stringify(pythonStarted)}, 'attempted'); throw new Error('Unexpected Python'); } return spawn(command, ...args); };
syncBuiltinESMExports();`);
  const client = new Client({ name: 'fixture-node-only', version: '1' });
  cleanupAfterTest(t, () => client.close(), 'close');
  await client.connect(new StdioClientTransport({ command: process.execPath,
    args: ['--import', pathToFileURL(preload).href, 'dist/index.js', '--workspace', fixture.root, '--own-work-actor', 'learner', '--writer-lock', 'node-only'],
    env: await serviceEnvironment(t), stderr: 'pipe' }));
  const target = { serviceId: 'sekundanten', workspaceId: fixture.workspaceId, objectId: fixture.masterId };
  const before = (await client.callTool({ name: 'own_work_read', arguments: { target } })).structuredContent;
  assert.equal(before.ok, true);
  const reply = (await client.callTool({ name: 'own_work_commit', arguments: { target, operationId: randomUUID(),
    expectedRevision: before.document.revision, changes: { properties: { set: { title: 'Fabricated refused save' } } } } })).structuredContent;
  assert.equal(reply.code, 'WRITER_UNAVAILABLE');
  assert.equal(reply.effect, 'none');
  await assert.rejects(lstat(pythonStarted), { code: 'ENOENT' });
  assert.equal((await client.callTool({ name: 'own_work_read', arguments: { target } })).structuredContent.document.revision, before.document.revision);
  await client.close();
});

for (const budgetMs of [undefined, 50, 1000]) test(`writer-lock forwards its ${budgetMs ?? 'default'} ms Node acquisition window`, async t => {
  const root = await temporaryDirectory(t, 'sek-lock-budget-');
  const directory = await lstat(root, { bigint: true });
  let clock = 0, attempts = 0;
  await assert.rejects(acquireLock(helper, join(root, 'budget.lock'), {
    platform: 'win32', now: () => clock, ...(budgetMs === undefined ? {} : { budgetMs }),
    node: { component: async () => directory, inspect: async () => { throw io('ENOENT'); },
      opener: async () => { attempts++; throw io('EBUSY'); }, pause: async ms => { clock += ms; } },
  }), { code: 'WRITER_BUSY' });
  assert.equal(clock, budgetMs ?? 5000); assert.ok(attempts > 0);
});
