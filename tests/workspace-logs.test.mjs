import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, stat, symlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { temporaryDirectory } from './helpers.mjs';
import { appendLog, eventLineSchema, callLineSchema, workspaceLogLimit } from '../dist/workspace-logs.js';

const event = () => ({ eventRef: randomUUID(), kind: 'create', ref: randomUUID(), revision: 'a'.repeat(64), unitRef: null,
  at: new Date().toISOString(), route: 'own_work_create', origin: 'unknown', actor: 'learner', operationId: randomUUID(), scan: null, confirmedBy: null,
  path: 'Eget material/Fabricated note.md' });
test('direct lines alone require a null operation id and carry an unknown origin and file revision', () => {
  const row = { ...event(), kind: 'direct', operationId: null, origin: 'unknown', route: null };
  assert.equal(eventLineSchema.safeParse(row).success, true);
  for (const patch of [{ operationId: randomUUID() }, { origin: 'learner' }, { revision: null }])
    assert.equal(eventLineSchema.safeParse({ ...row, ...patch }).success, false);
  assert.equal(eventLineSchema.safeParse({ ...event(), operationId: null }).success, false);
  assert.equal(eventLineSchema.safeParse({ ...event(), kind: 'setup', revision: null, operationId: null }).success, true);
});
test('workspace line schemas are closed and refuse content and absolute paths', () => {
  const row = event();
  assert.equal(eventLineSchema.safeParse({ ...row, revision: null }).success, false);
  assert.equal(eventLineSchema.safeParse(row).success, true);
  for (const field of ['eventRef', 'operationId']) assert.equal(eventLineSchema.safeParse({ ...row, [field]: 'Fabricated sentence' }).success, false);
  assert.equal(eventLineSchema.safeParse({ ...row, confirmedBy: 'Fabricated person' }).success, false);
  for (const extra of ['text', 'reply', 'arguments', 'note']) assert.equal(eventLineSchema.safeParse({ ...row, [extra]: 'Fabricated secret' }).success, false);
  for (const path of ['/outside', '../outside', 'a/../outside', 'C:\\outside', 'C:outside']) assert.equal(eventLineSchema.safeParse({ ...row, path }).success, false);
  assert.equal(eventLineSchema.safeParse({ ...row, path: 'own/a:b.txt' }).success, true);
  const call = { at: row.at, callId: randomUUID(), tool: 'unknown_tool', outcome: 'error', code: 'INTERNAL_ERROR', durationMs: 1, resultBytes: 3, methodologyVersion: 'a'.repeat(64) };
  assert.equal(callLineSchema.safeParse(call).success, true);
  assert.equal(callLineSchema.safeParse({ ...call, reply: 'Fabricated secret' }).success, false);
});
test('caller has a closed route and client shape; older lines remain readable', () => {
  const legacyEvent = event();
  const legacyCall = { at: legacyEvent.at, callId: randomUUID(), tool: 'own_work_create', outcome: 'ok', code: null,
    durationMs: 0, resultBytes: 1, methodologyVersion: 'a'.repeat(64) };
  for (const [schema, legacy] of [[eventLineSchema, legacyEvent], [callLineSchema, legacyCall]]) {
    assert.equal(schema.safeParse(legacy).success, true);
    assert.equal(Object.hasOwn(schema.parse(legacy), 'caller'), false, 'do not invent attribution for older lines');
    assert.equal(schema.safeParse({ ...legacy, caller: { route: 'ai', client: 'stdio' } }).success, true);
    assert.equal(schema.safeParse({ ...legacy, caller: { route: 'ai', client: 'nova' } }).success, true);
    for (const route of ['teacher', 'ai', 'client', 'shell']) {
      const recorded = { ...legacy, caller: { route, client: 'stdio' } };
      assert.deepEqual(schema.parse(recorded).caller, recorded.caller, 'never relabel a historical caller');
    }
    for (const caller of ['Fabricated person', null, { route: 'learner', client: 'stdio' },
      { route: 'ai', client: 'Fabricated person' }, { route: 'ai', client: 'stdio', name: 'Fabricated person' }])
      assert.equal(schema.safeParse({ ...legacy, caller }).success, false);
  }
});
test('one append helper rotates one older segment and preserves delivery archives', async t => {
  const root = await temporaryDirectory(t, 'sek-log-');
  const directory = join(root, '_system/logs'); await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'events.jsonl'), 'x'.repeat(workspaceLogLimit));
  assert.equal(await appendLog({ path: root }, 'events.jsonl', event()), 'recorded');
  assert.equal((await stat(join(directory, 'events.1.jsonl'))).size, workspaceLogLimit);
  await writeFile(join(directory, 'events.jsonl'), 'y'.repeat(workspaceLogLimit));
  assert.equal(await appendLog({ path: root }, 'events.jsonl', event()), 'recorded');
  assert.equal((await readFile(join(directory, 'events.1.jsonl'), 'utf8'))[0], 'y');
  assert.deepEqual((await readdir(directory)).sort(), ['events.1.jsonl', 'events.jsonl']);
});
const call = () => ({ at: new Date().toISOString(), callId: randomUUID(), tool: 'file_read_sek', outcome: 'ok', code: null,
  durationMs: 0, resultBytes: 1, methodologyVersion: 'a'.repeat(64) });
for (const name of ['calls.jsonl', 'events.jsonl', 'delivery.jsonl']) {
  const row = () => name === 'calls.jsonl' ? call() : name === 'events.jsonl' ? event() : { fabricated: true };
  for (const existingFolders of [false, true]) test(`refused admission creates no log or folders: ${name}, existing=${existingFolders}`, async t => {
    const root = await temporaryDirectory(t, 'sek-log-refused-'), directory = join(root, '_system/logs');
    if (existingFolders) await mkdir(directory, { recursive: true });
    assert.equal(await appendLog({ path: root }, name, row(), { beforeWrite: async () => { throw Error('Fabricated refusal'); } }), 'unavailable');
    assert.deepEqual(await readdir(existingFolders ? directory : root), []);
  });
  test(`refused admission preserves both segments at the rotation threshold: ${name}`, async t => {
    const root = await temporaryDirectory(t, 'sek-log-refused-rotation-'), directory = join(root, '_system/logs');
    await mkdir(directory, { recursive: true });
    const active = Buffer.alloc(workspaceLogLimit, 'a'), retained = Buffer.from('Fabricated retained segment\n');
    const archive = name.replace('.jsonl', '.1.jsonl');
    await writeFile(join(directory, name), active); await writeFile(join(directory, archive), retained);
    assert.equal(await appendLog({ path: root }, name, row(), { beforeWrite: async () => { throw Error('Fabricated refusal'); } }), 'unavailable');
    assert.ok((await readFile(join(directory, name))).equals(active), 'the active segment stays byte-identical');
    assert.ok((await readFile(join(directory, archive))).equals(retained), 'the retained segment stays byte-identical');
    assert.deepEqual((await readdir(directory)).sort(), [archive, name].sort());
  });
}
for (const rotate of [false, true]) test(`admission lost during segment inspection prevents ${rotate ? 'rotation' : 'O_CREAT'}`, async t => {
  const { createRequire, syncBuiltinESMExports } = await import('node:module');
  const fs = createRequire(import.meta.url)('node:fs/promises');
  const root = await temporaryDirectory(t, 'sek-log-late-refusal-'), directory = join(root, '_system/logs');
  await mkdir(directory, { recursive: true });
  const active = Buffer.alloc(workspaceLogLimit, 'a'), retained = Buffer.from('Fabricated retained segment\n');
  if (rotate) {
    await writeFile(join(directory, 'calls.jsonl'), active);
    await writeFile(join(directory, 'calls.1.jsonl'), retained);
  }
  const inspect = fs.lstat; let admitted = true;
  fs.lstat = async (path, ...args) => {
    try { return await inspect(path, ...args); }
    finally { if (basename(String(path)) === 'calls.jsonl') admitted = false; }
  };
  syncBuiltinESMExports();
  try {
    assert.equal(await appendLog({ path: root }, 'calls.jsonl', call(), { beforeWrite: async () => {
      if (!admitted) throw Error('Fabricated lost admission');
    } }), 'unavailable');
  } finally { fs.lstat = inspect; syncBuiltinESMExports(); }
  assert.equal(admitted, false, 'the evidence changed after directory admission');
  assert.deepEqual((await readdir(directory)).sort(), rotate ? ['calls.1.jsonl', 'calls.jsonl'] : []);
  if (rotate) {
    assert.ok((await readFile(join(directory, 'calls.jsonl'))).equals(active));
    assert.ok((await readFile(join(directory, 'calls.1.jsonl'))).equals(retained));
  }
});
for (const platform of [process.platform, ...(process.platform === 'darwin' ? ['win32'] : [])]) test(`append refuses a swapped held folder, linked log and stale destination without writing elsewhere: ${platform}`, async t => {
  const root = await temporaryDirectory(t, 'sek-log-swap-');
  const elsewhere = await temporaryDirectory(t, 'sek-log-other-');
  await mkdir(join(root, '_system/logs'), { recursive: true });
  const identity = await stat(root, { bigint: true });
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  let attempted = false, held = false, blocked = false, linked = false;
  Object.defineProperty(process, 'platform', { ...descriptor, value: platform });
  try { assert.equal(await appendLog({ path: root, identity }, 'events.jsonl', event(), { beforeWrite: async () => {
    if (attempted || !await stat(join(root, '_system/logs/events.jsonl')).catch(() => undefined)) return;
    attempted = true;
    try { await rename(join(root, '_system/logs'), join(root, '_system/held')); held = true; }
    catch (error) {
      if (process.platform === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) blocked = true;
      throw error;
    }
    await symlink(elsewhere, join(root, '_system/logs'), platform === 'win32' ? 'junction' : 'dir'); linked = true;
  } }), 'unavailable'); }
  finally { Object.defineProperty(process, 'platform', descriptor); }
  assert.deepEqual(await readdir(elsewhere), []);
  assert.equal(attempted, true); assert.equal(held || blocked, true);
  if (held) assert.equal(linked, true, 'a successful rename must install the redirected folder');
  const retained = join(root, held ? '_system/held' : '_system/logs');
  assert.deepEqual(await readdir(retained), ['events.jsonl']);
  assert.equal((await stat(join(retained, 'events.jsonl'))).size, 0);
  assert.equal(await appendLog({ path: elsewhere, identity }, 'events.jsonl', event()), 'unavailable');
  assert.deepEqual(await readdir(elsewhere), []);
});

test('delivery logging accepts a captured destination and never follows a replacement root', async t => {
  const { FolderLog } = await import('../dist/diagnostics.js');
  const root = await temporaryDirectory(t, 'sek-delivery-held-');
  const identity = await stat(root, { bigint: true });
  const row = { timestamp: new Date().toISOString(), requestId: randomUUID(), operation: 'support_discover', releaseIdentity: 'a'.repeat(64), texts: [{ id: 'fixture', version: '1', sha256: 'b'.repeat(64) }] };
  const log = new FolderLog();
  assert.equal(await log.append({ path: root, identity }, row), 'recorded');
  const moved = root + '-moved';
  await rename(root, moved); await mkdir(root);
  t.after(async () => { const { rm } = await import('node:fs/promises'); await rm(moved, { recursive: true, force: true }); });
  assert.equal(await log.append({ path: root, identity }, row), 'unavailable');
  assert.deepEqual(await readdir(root), []);
});

test('linked log files refuse silently and Linux never falls back when held paths are unavailable', async t => {
  const { link } = await import('node:fs/promises');
  const root = await temporaryDirectory(t, 'sek-log-links-'), other = await temporaryDirectory(t, 'sek-log-link-other-');
  await mkdir(join(root, '_system/logs'), { recursive: true });
  const outside = join(other, 'keep.jsonl'); await writeFile(outside, 'keep\n');
  await link(outside, join(root, '_system/logs/events.jsonl'));
  assert.equal(await appendLog({ path: root }, 'events.jsonl', event()), 'unavailable');
  assert.equal(await readFile(outside, 'utf8'), 'keep\n');
  if (process.platform === 'darwin') {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
      assert.equal(await appendLog({ path: other }, 'events.jsonl', event()), 'unavailable');
    } finally { Object.defineProperty(process, 'platform', platform); }
    assert.deepEqual(await readdir(other), ['keep.jsonl']);
  }
});

// Simulate Windows path metadata and directory-open refusals; native Windows remains required.
for (const refusal of [null, 'EPERM', 'EISDIR', 'EACCES', 'EIO']) test(`Windows log guards keep path and handle identities separate: ${refusal}`, { skip: process.platform === 'win32' }, async t => {
  const { createRequire, syncBuiltinESMExports } = await import('node:module');
  const fs = createRequire(import.meta.url)('node:fs/promises');
  const root = await temporaryDirectory(t, 'sek-log-windows-');
  const original = { lstat: fs.lstat, open: fs.open };
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  const shifted = stat => new Proxy(stat, { get: (target, key) => key === 'dev' ? stat.dev + 9007199254740993n : Reflect.get(target, key) });
  const identity = shifted(await original.lstat(root, { bigint: true }));
  fs.lstat = async (...args) => shifted(await original.lstat(...args));
  fs.open = async (path, ...args) => {
    if (refusal && (await original.lstat(path).catch(() => undefined))?.isDirectory())
      throw Object.assign(Error('Fabricated directory refusal'), { code: refusal });
    return original.open(path, ...args);
  };
  Object.defineProperty(process, 'platform', { ...descriptor, value: 'win32' }); syncBuiltinESMExports();
  try { assert.equal(await appendLog({ path: root, identity }, 'events.jsonl', event()), refusal === 'EIO' ? 'unavailable' : 'recorded'); }
  finally { Object.assign(fs, original); syncBuiltinESMExports(); Object.defineProperty(process, 'platform', descriptor); }
  if (refusal !== 'EIO') assert.equal((await readFile(join(root, '_system/logs/events.jsonl'), 'utf8')).trim().split('\n').length, 1);
});

for (const platform of [process.platform, ...(process.platform === 'darwin' ? ['win32'] : [])]) test(`rotation refuses an active segment replaced after its first inspection: ${platform}`, async t => {
  const { createRequire, syncBuiltinESMExports } = await import('node:module');
  const fs = createRequire(import.meta.url)('node:fs/promises');
  const root = await temporaryDirectory(t, 'sek-log-rotation-swap-');
  const directory = join(root, '_system/logs'), active = join(directory, 'events.jsonl');
  await mkdir(directory, { recursive: true }); await writeFile(active, 'x'.repeat(workspaceLogLimit));
  const inspect = fs.lstat; let swapped = false;
  fs.lstat = async (path, ...args) => {
    if (!swapped && basename(String(path)) === 'events.1.jsonl') {
      swapped = true; await rename(active, active + '.held'); await writeFile(active, 'Fabricated substituted segment');
    }
    return inspect(path, ...args);
  };
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...descriptor, value: platform }); syncBuiltinESMExports();
  try { assert.equal(await appendLog({ path: root }, 'events.jsonl', event()), 'unavailable'); }
  finally { fs.lstat = inspect; syncBuiltinESMExports(); Object.defineProperty(process, 'platform', descriptor); }
  assert.equal(swapped, true); assert.equal(await readFile(active, 'utf8'), 'Fabricated substituted segment');
  await assert.rejects(readFile(join(directory, 'events.1.jsonl')), { code: 'ENOENT' });
});

test('call paths refuse format controls and lone surrogates', () => {
  const row = { at: new Date().toISOString(), callId: randomUUID(), tool: 'file_read_sek', outcome: 'ok', code: null, durationMs: 0, resultBytes: 1, methodologyVersion: 'a'.repeat(64) };
  for (const path of ['own/a\u202Eb.md', 'own/\u200B.md', 'own/a\ud800.md'])
    assert.equal(callLineSchema.safeParse({ ...row, path }).success, false);
  assert.equal(callLineSchema.safeParse({ ...row, path: 'own/🎓.md' }).success, true);
});

for (const control of ['\u200d', '\u00ad']) test(`event paths and course destinations retain format control ${control.codePointAt(0).toString(16)}`, async t => {
  const root = await temporaryDirectory(t, 'sek-log-format-'), under = `kurser/Fabricated${control}course`;
  const row = { ...event(), path: `${under}/Fabricated${control}note.md` };
  assert.equal(await appendLog({ path: root, under }, 'events.jsonl', row), 'recorded');
  assert.deepEqual(JSON.parse(await readFile(join(root, under, '_system/logs/events.jsonl'), 'utf8')), row);
});
