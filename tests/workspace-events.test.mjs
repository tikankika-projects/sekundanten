import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { logFixture } from './log-fixture.mjs';
import { rows, snapshot } from './helpers.mjs';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { eventLineSchema } from '../dist/workspace-logs.js';
const events = root => rows(join(root, '_system/logs/events.jsonl'));

for (const client of ['stdio', 'nova']) test(`${client}: setup, own-work and material mutators append closed event lines; retries and unchanged saves do not`, async t => {
  const f = await logFixture(t, { client }), made = await f.initialise();
  assert.equal(made.ok, true);
  assert.equal((await events(f.root)).length, 1);
  await f.call('init_workspace_sek', { location: f.root });
  const invalidId = 'Fabricated sentence supplied as an operation id';
  const invalidContext = await f.call('init_context_sek', { workspaceRef: made.workspace.ref, operationId: invalidId });
  assert.equal(invalidContext.code, 'INVALID_INPUT');
  assert.equal((await events(f.root)).length, 1);
  const context = { workspaceRef: made.workspace.ref, operationId: randomUUID() };
  const question = await f.call('init_context_sek', context);
  assert.equal((await events(f.root)).length, 1);
  assert.equal((await f.call('init_context_sek', { ...context, confirm: question.confirmation.token })).ok, true);
  await f.call('init_context_sek', context);
  const course = { workspaceRef: made.workspace.ref, name: 'Fabricated course', operationId: randomUUID() };
  const proposal = await f.call('init_course', course);
  assert.equal((await f.call('init_course', { ...course, confirm: proposal.confirmation.token })).ok, true);
  await f.call('init_course', course);
  const courseRows = await events(join(f.root, 'kurser/Fabricated course'));
  assert.equal(courseRows.length, 1); assert.equal(courseRows[0].route, 'init_course');
  // Punctuation distinguishes the authored title from the permitted file name.
  const create = { operationId: randomUUID(), title: 'Fabricated: title', text: 'Fabricated private body' };
  const saved = await f.call('own_work_create', create); await f.call('own_work_create', create);
  const request = { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
    changes: { properties: { set: { title: 'Fabricated changed title' } } } };
  const changed = await f.call('own_work_commit', request); assert.equal(changed.state, 'confirmed');
  await f.call('own_work_commit', request);
  assert.equal((await f.call('own_work_commit', { ...request, operationId: randomUUID(), expectedRevision: changed.receipt.resultingRevision })).state, 'no_change');
  await f.call('own_work_commit', { ...request, operationId: randomUUID() });
  const add = { operationId: randomUUID(), under: workspaceReadRef('Osorterat'), name: 'Fabricated.txt', mediaType: 'text/plain', content: Buffer.from('Fabricated private import').toString('base64') };
  assert.equal((await f.call('material_add_sek', add)).ok, true); await f.call('material_add_sek', add);
  const lines = await events(f.root);
  assert.deepEqual(lines.map(row => row.route), ['init_workspace_sek', 'init_context_sek', 'own_work_create', 'own_work_commit', 'material_add_sek']);
  for (const row of [...lines, ...courseRows]) {
    assert.equal(eventLineSchema.safeParse(row).success, true);
    assert.deepEqual(Object.keys(row).sort(), ['eventRef', 'kind', 'ref', 'revision', 'unitRef', 'at', 'route', 'caller', 'origin', 'actor', 'operationId', 'scan', 'confirmedBy', 'path'].sort());
    assert.deepEqual(row.caller, { route: 'client', client });
    assert.equal(row.actor, 'learner');
  }
  assert.equal(lines[2].eventRef, create.operationId);
  assert.equal(lines[3].eventRef, request.operationId);
  assert.equal(lines[4].scan, 'unscanned');
  assert.equal(lines[1].operationId, context.operationId);
  assert.match(lines[1].eventRef, /^[0-9a-f-]{36}$/);
  assert.equal(lines[1].confirmedBy, 'token');
  assert.equal(lines[0].confirmedBy, made.confirmedBy ?? null);
  await f.server.close();
  const text = JSON.stringify((await snapshot(f.root)).filter(([path]) => /(^|\/)_system(?:\/|$)/.test(path)).map(([path, bytes]) => [path, bytes === 'folder' || bytes === 'link' ? bytes : Buffer.from(bytes, 'base64').toString('utf8')]));
  assert.equal(text.includes(invalidId), false);
  const calls = await rows(join(f.root, '_system/logs/calls.jsonl'));
  for (const row of calls) {
    assert.deepEqual(Object.keys(row).sort(), ['at', 'callId', 'tool', 'caller', 'outcome', 'code', 'durationMs', 'resultBytes', 'methodologyVersion'].sort());
    assert.deepEqual(row.caller, { route: 'client', client });
  }
  for (const secret of [create.text, Buffer.from(create.text).toString('base64'), create.title, add.content, 'Fabricated private import', 'Fabricated changed title']) assert.equal(text.includes(secret), false);
});

test('first settled recovery appends the operation event and later recovery is silent', async t => {
  const f = await logFixture(t), made = await f.initialise();
  const store = await OwnWorkStore.connectFolder(f.root, 'Eget material', made.workspace.ref);
  const saved = await store.create({ operationId: randomUUID(), title: 'Recovery fixture', text: 'Fabricated recovery body' }, 'learner');
  const operationId = randomUUID();
  const failing = await OwnWorkStore.connectFolder(f.root, 'Eget material', made.workspace.ref, phase => { if (phase === 'after_published') throw Error('Fabricated interruption'); });
  await assert.rejects(failing.commit({ target: saved.target, operationId, expectedRevision: saved.revision, changes: { properties: { set: { title: 'Changed fixture' } } } }, 'learner'));
  assert.equal((await events(f.root)).length, 2);
  assert.equal((await store.recover(saved.target, operationId, 'learner')).state, 'confirmed');
  await store.recover(saved.target, operationId, 'learner');
  const lines = await events(f.root);
  assert.equal(lines.length, 3); assert.equal(lines[2].eventRef, operationId); assert.equal(lines[2].kind, 'write');
});

test('a failed event append never fails a published change', async t => {
  const f = await logFixture(t), made = await f.initialise();
  const store = await OwnWorkStore.connectFolder(f.root, 'Eget material', made.workspace.ref);
  await writeFile(join(f.root, '_system/logs/events.jsonl'), 'keep');
  // A directory as the destination refuses append without affecting the document write.
  await mkdir(join(f.root, '_system/logs/events.1.jsonl'));
  await writeFile(join(f.root, '_system/logs/events.jsonl'), 'x'.repeat(1048576));
  const saved = await store.create({ operationId: randomUUID(), title: 'Kept fixture', text: 'Fabricated kept body' }, 'learner');
  assert.equal(saved.state, 'confirmed');
  assert.ok((await readFile(join(f.root, 'Eget material', saved.name), 'utf8')).includes('Fabricated kept body'));
});

test('a store never logs into a replacement root and a setup event retains its original workspace', async t => {
  const f = await logFixture(t);
  const fs = await import('node:fs'), { syncBuiltinESMExports } = await import('node:module');
  const opener = fs.promises.open, handles = new Set();
  fs.promises.open = async (path, ...args) => {
    const handle = await opener(path, ...args);
    if (String(path) === f.root || String(path).startsWith(f.root + (process.platform === 'win32' ? '\\' : '/'))) {
      handles.add(handle);
      const close = handle.close.bind(handle);
      handle.close = async () => { try { return await close(); } finally { handles.delete(handle); } };
    }
    return handle;
  };
  syncBuiltinESMExports();
  t.after(() => { fs.promises.open = opener; syncBuiltinESMExports(); });
  const first = await f.initialise();
  const other = join(f.allowed, 'other');
  const proposed = await f.init.run({ location: other });
  const second = await f.init.run({ location: other, confirm: proposed.confirmation.token });
  const original = f.context.run.bind(f.context);
  f.context.run = async (...args) => { const reply = await original(...args); if (reply.ok) await f.check.bind(other, second.workspace.ref, true); return reply; };
  const req = { workspaceRef: first.workspace.ref, operationId: randomUUID() };
  const question = await f.call('init_context_sek', req);
  assert.equal((await f.call('init_context_sek', { ...req, confirm: question.confirmation.token })).ok, true);
  assert.equal((await events(f.root)).length, 2);
  await assert.rejects(readFile(join(other, '_system/logs/events.jsonl')), { code: 'ENOENT' });
  const store = await OwnWorkStore.connectFolder(f.root, 'Eget material', first.workspace.ref);
  // Calls return before their background log. Wait for all three lines and their cleanup,
  // with the service still connected, before testing a rename between operations.
  const deadline = Date.now() + testTime(4000);
  while ((await rows(join(f.root, '_system/logs/calls.jsonl'), { completeLinesOnly: true })).length < 3 || handles.size) {
    assert.ok(Date.now() < deadline, 'background logging must release every workspace handle');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal((await rows(join(f.root, '_system/logs/calls.jsonl'))).length, 3);
  assert.equal(handles.size, 0);
  const { rename, rm } = await import('node:fs/promises');
  const moved = join(f.allowed, 'moved'); await rename(f.root, moved); await mkdir(f.root);
  await store.logChange({ eventRef: randomUUID(), operationId: randomUUID(), kind: 'write', ref: randomUUID(), revision: 'a'.repeat(64), route: 'own_work_commit', path: join(f.root, 'Eget material/Fabricated.md') });
  assert.deepEqual(await import('node:fs/promises').then(fs => fs.readdir(f.root)), []);
  await rm(f.root, { recursive: true }); await rename(moved, f.root);
});

for (const failure of ['not-written', 'failed-bind']) test(`workspace setup never logs to the previous binding after ${failure}`, async t => {
  const f = await logFixture(t); await f.initialise();
  const before = await events(f.root), other = join(f.allowed, 'other');
  const run = f.init.run.bind(f.init);
  f.init.run = async (...args) => {
    const reply = await run(...args);
    return reply.ok && failure === 'not-written' ? { ...reply, pointer: 'not-written' } : reply;
  };
  if (failure === 'failed-bind') f.check.bind = async () => {};
  const proposal = await f.call('init_workspace_sek', { location: other });
  const reply = await f.call('init_workspace_sek', { location: other, confirm: proposal.confirmation.token });
  assert.equal(reply.ok, true);
  assert.notEqual(reply.workspace.ref, f.check.logDestination().ref);
  await f.server.close();
  assert.deepEqual(await events(f.root), before);
  const calls = await rows(join(f.root, '_system/logs/calls.jsonl'));
  assert.equal(calls.filter(row => row.tool === 'init_workspace_sek' && row.outcome === 'ok' && row.code === null).length, 1);
  await assert.rejects(readFile(join(other, '_system/logs/events.jsonl')), { code: 'ENOENT' });
});

test('material publication interruption leaves text-free system evidence and emits an event only on settlement', async t => {
  const { MaterialAdd } = await import('../dist/material-add.js');
  const { WorkspaceRead } = await import('../dist/workspace-read.js');
  const f = await logFixture(t), made = await f.initialise();
  const store = await OwnWorkStore.connectFolder(f.root, 'Eget material', made.workspace.ref);
  const inbox = await OwnWorkStore.connectFolder(f.root, 'Osorterat', made.workspace.ref);
  const options = { instance: 'fabricated', workspace: made.workspace.ref, store: async () => inbox,
    reads: new WorkspaceRead('fabricated', async () => ({ path: f.root, ref: made.workspace.ref })), under: workspaceReadRef('Osorterat') };
  const body = 'Fabricated publication secret that must stay in the saved file';
  const req = { operationId: randomUUID(), under: options.under, name: 'Publication.txt', mediaType: 'text/plain', content: Buffer.from(body).toString('base64') };
  const interrupted = new MaterialAdd({ ...options, fault: phase => { if (phase === 'published') throw Error('Fabricated interruption'); } });
  assert.equal((await interrupted.add(req)).code, 'UNKNOWN');
  assert.equal((await events(f.root)).length, 1);
  const settled = await new MaterialAdd(options).add(req); assert.equal(settled.ok, true);
  const lines = await events(f.root); assert.equal(lines.length, 2); assert.equal(lines[1].eventRef, req.operationId);
  await new MaterialAdd(options).add(req); assert.equal((await events(f.root)).length, 2);
  await f.server.close();
  for (const [path, bytes] of await snapshot(join(f.root, '_system'))) {
    if (bytes === 'folder' || bytes === 'link') continue;
    const text = Buffer.from(bytes, 'base64').toString('utf8');
    for (const secret of [body, req.content]) assert.equal(text.includes(secret), false, path);
  }
});

test('production event lines synchronise their file and call lines do not', async t => {
  const { createRequire, syncBuiltinESMExports } = await import('node:module');
  const fs = createRequire(import.meta.url)('node:fs/promises');
  const f = await logFixture(t), open = fs.open;
  const synced = { 'events.jsonl': 0, 'calls.jsonl': 0 };
  fs.open = async (path, ...args) => {
    const handle = await open(path, ...args), name = String(path).split(/[\\/]/).at(-1);
    if (Object.hasOwn(synced, name)) {
      const sync = handle.sync.bind(handle);
      handle.sync = async () => { synced[name]++; await sync(); };
    }
    return handle;
  };
  syncBuiltinESMExports();
  try {
    await f.initialise();
    await f.call('own_work_create', { operationId: randomUUID(), title: 'Sync fixture', text: 'Fabricated sync bytes.' });
    await f.server.close();
  } finally { fs.open = open; syncBuiltinESMExports(); }
  assert.deepEqual(synced, { 'events.jsonl': 2, 'calls.jsonl': 0 });
  assert.equal((await rows(join(f.root, '_system/logs/calls.jsonl'))).length, 2);
});

test('workspace log destinations retain bigint identities before any number conversion', async t => {
  const { createRequire, syncBuiltinESMExports } = await import('node:module');
  const { Workspace } = await import('../dist/workspace.js');
  const fs = createRequire(import.meta.url)('node:fs/promises');
  const f = await logFixture(t), made = await f.initialise(), inspect = fs.lstat;
  const real = await inspect(f.root, { bigint: true }), exactInode = real.ino + 9007199254740993n;
  fs.lstat = async (path, ...args) => {
    const stat = await inspect(path, ...args);
    return String(path) === f.root ? new Proxy(stat, { get: (target, key) => key === 'ino'
      ? (typeof stat.ino === 'bigint' ? exactInode : Number(exactInode)) : Reflect.get(target, key) }) : stat;
  };
  syncBuiltinESMExports();
  try {
    const check = await Workspace.configure(f.allowed, f.init.config.layout, path => f.init.describe(path));
    await check.bind(f.root, made.workspace.ref);
    assert.equal(check.logDestination().identity.ino, exactInode);
    assert.equal((await check.check()).binding, 'bound');
  } finally { fs.lstat = inspect; syncBuiltinESMExports(); }
});

for (const control of ['\u200d', '\u00ad']) test(`commit keeps its event after a file gains format control ${control.codePointAt(0).toString(16)}`, async t => {
  const { rename } = await import('node:fs/promises');
  const f = await logFixture(t); await f.initialise();
  const saved = await f.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated', text: 'Fabricated body' });
  const path = `Eget material/Fabricated${control}.md`;
  await rename(join(f.root, 'Eget material', saved.name), join(f.root, path));
  const operationId = randomUUID();
  const result = await f.call('own_work_commit', { target: saved.target, operationId, expectedRevision: saved.revision,
    changes: { properties: { set: { title: 'Fabricated change' } } } });
  assert.equal(result.state, 'confirmed');
  const row = (await events(f.root)).find(row => row.operationId === operationId);
  assert.equal(row?.path, path);
});
