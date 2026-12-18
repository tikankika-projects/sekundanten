import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { mkdir, readFile, readdir, rm, writeFile, symlink, link, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { NotesStore } from '../dist/notes-store.js';
import { publicationName } from '../dist/publication-temporary.js';
import { temporaryDirectory, cleanupAfterTest, hash, snapshot } from './helpers.mjs';
import { testTime } from './time.mjs';

const workspaceRef = 'fabricated-workspace';
const caller = { route: 'shell', client: 'fabricated-reader' };
async function fixture(t, options = {}) {
  const root = await temporaryDirectory(t, 'sek-notes-');
  await writeFile(join(root, 'subject.txt'), 'Fabricated subject.');
  const store = new NotesStore({ root, workspaceRef, language: 'en', caller,
    verifyWorkspace: async () => {}, ...options });
  const request = (extra = {}) => ({ workspaceRef, operationId: randomUUID(),
    target: { kind: 'file', path: 'subject.txt', revision: hash('Fabricated subject.'), range: null },
    text: '  Fabricated request\r\n\n---\nstate: dropped\n😀  ', ...extra });
  return { root, store, request };
}

test('reads of a fresh workspace create nothing', async t => {
  const { root, store } = await fixture(t), before = await snapshot(root);
  assert.deepEqual((await store.list()).coverage, { complete: true, inspected: 0, unreadable: 0, invalid: 0, oversized: 0, limited: false });
  await assert.rejects(store.lookup(randomUUID()), { code: 'NOT_FOUND' });
  assert.deepEqual(await snapshot(root), before);
});

test('exact request words, frozen language, target and transport provenance; private records contain no words', async t => {
  const { root, store, request } = await fixture(t, { language: 'sv' });
  const args = request(), saved = await store.add(args);
  assert.equal(saved.status, 'confirmed');
  assert.match(saved.path, /^AI-uppdrag\/\d{8}T\d{9}Z-[a-f0-9-]{36}\.md$/);
  const bytes = await readFile(join(root, saved.path));
  assert.ok(bytes.subarray(bytes.indexOf('\n---\n') + 5).equals(Buffer.from(args.text)));
  const page = await store.list();
  assert.equal(page.items[0].text, args.text);
  assert.deepEqual(page.items[0].target, args.target);
  assert.deepEqual(page.items[0].provenance, { tool: 'ai_request_add_sek', ...caller });
  const record = await readFile(join(root, '_system/notes/operations', args.operationId + '.json'), 'utf8');
  assert.ok(!record.includes('Fabricated request'));
  const english = new NotesStore({ root, workspaceRef, language: 'en', caller, verifyWorkspace: async () => {} });
  const second = await english.add(request({ target: { kind: 'workspace', workspaceRef } }));
  assert.ok(second.path.startsWith('AI-uppdrag/'));
  assert.ok(!(await readdir(root)).includes('AI requests'));
  assert.equal(await readFile(join(root, 'subject.txt'), 'utf8'), 'Fabricated subject.');
});

test('replay precedes current target admission, conflicts on changed args and never recreates a deleted request', async t => {
  const { root, store, request } = await fixture(t);
  const args = request(), first = await store.add(args);
  await rm(join(root, 'subject.txt'));
  assert.deepEqual(await store.add(args), first);
  for (const change of [{ text: args.text + 'x' }, { target: { ...args.target, range: { offset: 0, length: 1 } } },
    { workspaceRef: 'different' }, { target: { ...args.target, path: 'other.txt' } },
    { target: { ...args.target, revision: '0'.repeat(64) } }])
    await assert.rejects(store.add({ ...args, ...change }), { code: 'OPERATION_CONFLICT' });
  await rm(join(root, first.path));
  assert.deepEqual(await store.add(args), first);
  assert.deepEqual(await store.lookup(args.operationId), first);
  assert.deepEqual(await readdir(join(root, 'AI requests')), []);
  const client = new NotesStore({ root, workspaceRef, language: 'en', caller: { route: 'client', client: 'fabricated-ai' }, verifyWorkspace: async () => {} });
  await assert.rejects(client.lookup(args.operationId), { code: 'NOT_FOUND' });
});

test('new target mismatch is retained as a refusal and identical retry stays refused after target restoration', async t => {
  const { root, store, request } = await fixture(t);
  const args = request(); await writeFile(join(root, 'subject.txt'), 'Changed.');
  const refused = await store.add(args);
  assert.equal(refused.code, 'REVISION_CONFLICT'); assert.equal(refused.effect, 'none');
  await writeFile(join(root, 'subject.txt'), 'Fabricated subject.');
  assert.deepEqual(await store.add(args), refused);
  assert.deepEqual(await store.lookup(args.operationId), refused);
});

for (const state of ['done', 'dropped']) test(`open → ${state} binds the request revision and preserves all words and target`, async t => {
  const { root, store, request } = await fixture(t);
  const args = request(), added = await store.add(args);
  const change = { workspaceRef, operationId: randomUUID(), ref: added.path, expectedRevision: added.revision, state };
  const closed = await store.change(change);
  assert.equal(closed.status, 'confirmed'); assert.notEqual(closed.revision, added.revision);
  assert.deepEqual(await store.change(change), closed);
  assert.equal((await store.list({ openOnly: true })).items.length, 0);
  const row = (await store.list()).items[0];
  assert.equal(row.state, state); assert.equal(row.text, args.text); assert.deepEqual(row.target, args.target);
  const denied = await store.change({ ...change, operationId: randomUUID(), state: state === 'done' ? 'dropped' : 'done', expectedRevision: closed.revision });
  assert.equal(denied.code, 'REQUEST_CLOSED');
  assert.equal(await readFile(join(root, 'subject.txt'), 'utf8'), 'Fabricated subject.');
});

test('concurrent dispositions produce exactly one confirmed transition', async t => {
  const { store, request } = await fixture(t), added = await store.add(request());
  const changes = ['done', 'dropped'].map(state => ({ workspaceRef, operationId: randomUUID(), ref: added.path, expectedRevision: added.revision, state }));
  const attempts = await Promise.allSettled(changes.map(args => store.change(args)));
  assert.ok(attempts.some(attempt => attempt.status === 'fulfilled'));
  // Settle contention after the competing transition, without changing its revision or operation ID.
  const outcomes = await Promise.all(attempts.map(async (attempt, index) => {
    if (attempt.status === 'fulfilled') return attempt.value;
    assert.equal(attempt.reason.code, 'WRITER_BUSY');
    return store.change(changes[index]);
  }));
  assert.equal(outcomes.filter(x => x.status === 'confirmed').length, 1);
  assert.equal(outcomes.filter(x => x.code === 'REVISION_CONFLICT').length, 1);
});

for (const phase of ['prepared', 'published']) test(`interrupted ${phase} create settles from evidence without a second publication`, async t => {
  let stop = true;
  const { root, store, request } = await fixture(t, { fault: point => { if (stop && point === phase) throw Error('Fabricated interruption'); } });
  const args = request(); await assert.rejects(store.add(args)); stop = false;
  const outcome = await store.lookup(args.operationId);
  assert.equal(outcome.status, phase === 'published' ? 'confirmed' : 'refused');
  assert.deepEqual(await store.add(args), outcome);
  assert.equal((await readdir(join(root, 'AI requests'))).length, phase === 'published' ? 1 : 0);
});

for (const type of ['add', 'change', 'memo']) test(`recovery waits for ${type} publication directory synchronisation`, {
  skip: process.platform === 'win32' && 'Windows may refuse directory handles even without the injected fault',
}, async t => {
  const { root, store, request } = await fixture(t);
  let args = request();
  if (type === 'change') {
    const added = await store.add(args);
    args = { workspaceRef, operationId: randomUUID(), ref: added.path, expectedRevision: added.revision, state: 'done' };
  } else if (type === 'memo') {
    args = { workspaceRef, operationId: args.operationId, text: 'Fabricated memo' };
  }
  const publish = () => type === 'memo' ? store.addMemo(args) : store[type](args);
  const parent = join(root, type === 'memo' ? '_system/notes/memos' : 'AI requests');
  const original = fs.open;
  let blocked = true, failedSyncs = 0, successfulSyncs = 0;
  fs.open = async (path, ...options) => {
    const handle = await original(path, ...options);
    if (path === parent) {
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        if (blocked) {
          failedSyncs++;
          throw Object.assign(new Error('Fabricated directory sync failure'), { code: 'EIO' });
        }
        await sync(); successfulSyncs++;
      };
    }
    return handle;
  };
  syncBuiltinESMExports();
  t.after(() => { fs.open = original; syncBuiltinESMExports(); });

  const initial = type === 'memo' ? await publish() : await assert.rejects(publish(), { effect: 'unknown' });
  assert.ok(failedSyncs > 0);
  const names = await readdir(parent);
  assert.equal(names.length, 1, 'publication removed its temporary before the sync failed');
  assert.ok(names[0].endsWith(type === 'memo' ? '.json' : '.md'));
  const path = join(parent, names[0]);
  const bytes = await readFile(path);
  const expectedCode = type === 'memo' ? 'MEMO_PARTIAL' : 'UNKNOWN';
  const lookup = await store.lookup(args.operationId);
  assert.equal(lookup.status, 'unknown');
  assert.equal(lookup.code, expectedCode);
  if (type === 'memo') assert.equal(initial.code, expectedCode);
  assert.deepEqual(await publish(), lookup);
  const record = JSON.parse(await readFile(join(root, '_system/notes/operations', args.operationId + '.json')));
  assert.equal(record.state, 'prepared');

  blocked = false;
  const saved = await store.lookup(args.operationId);
  assert.equal(saved.status, 'confirmed');
  assert.equal(saved.code, 'SAVED');
  assert.ok(successfulSyncs > 0, 'recovery synchronised the publication directory');
  assert.deepEqual(await publish(), saved);
  assert.deepEqual(await readdir(parent), names);
  assert.deepEqual(await readFile(path), bytes);
});

test('publication interruption exposes an unknown effect until the retained operation is checked', async t => {
  const { store, request } = await fixture(t, { fault: point => { if (point === 'published') throw Error('Fabricated I/O interruption'); } });
  await assert.rejects(store.add(request()), { effect: 'unknown' });
});

test('ambiguous prepared publication stays unknown, with no overwrite or recreation', async t => {
  const { root, store, request } = await fixture(t, { fault: point => { if (point === 'prepared') throw Error('Fabricated interruption'); } });
  const args = request(); await assert.rejects(store.add(args));
  const record = JSON.parse(await readFile(join(root, '_system/notes/operations', args.operationId + '.json')));
  await writeFile(join(root, record.destination), 'Unrelated fabricated bytes.');
  const before = await snapshot(root), result = await store.lookup(args.operationId);
  assert.equal(result.status, 'unknown'); assert.equal(result.effect, 'unknown');
  assert.deepEqual(await snapshot(root), before);
});

test('listing filters open before limit, pages oldest first and rejects stale continuations', async t => {
  const { store, request } = await fixture(t);
  const a = await store.add(request()), b = await store.add(request()), c = await store.add(request());
  await store.change({ workspaceRef, operationId: randomUUID(), ref: a.path, expectedRevision: a.revision, state: 'done' });
  const page = await store.list({ openOnly: true, limit: 1 });
  assert.equal(page.items.length, 1); assert.ok(page.nextCursor);
  const next = await store.list({ openOnly: true, limit: 1, cursor: page.nextCursor });
  assert.equal(next.items.length, 1); assert.notEqual(next.items[0].id, page.items[0].id);
  assert.deepEqual(new Set([page.items[0].path, next.items[0].path]), new Set([b.path, c.path]));
  await store.add(request());
  await assert.rejects(store.list({ openOnly: true, limit: 1, cursor: page.nextCursor }), { code: 'LIST_CHANGED' });
});

test('foreign files remain ordinary, bad request records are counted and oversized words are never truncated', async t => {
  const { root, store, request } = await fixture(t), saved = await store.add(request());
  const folder = join(root, 'AI requests');
  await writeFile(join(folder, 'ordinary.md'), '---\nformat: sek-ai-request-1\n---\nNot a request.');
  const badName = saved.path.replace(/[a-f0-9-]{36}\.md$/, randomUUID() + '.md');
  await writeFile(join(root, badName), 'broken');
  const hugeName = saved.path.replace(/[a-f0-9-]{36}\.md$/, randomUUID() + '.md');
  await writeFile(join(root, hugeName), Buffer.alloc(65537));
  const page = await store.list();
  assert.equal(page.items.length, 1); assert.equal(page.coverage.invalid, 1);
  assert.equal(page.coverage.oversized, 1); assert.equal(page.coverage.complete, false);
});

test('list call caps bytes and candidates explicitly', async t => {
  const { root, store, request } = await fixture(t);
  for (let i = 0; i < 10; i++) await store.add(request({ text: '界'.repeat(20000) }));
  let page = await store.list();
  assert.equal(page.coverage.limited, true); assert.equal(page.coverage.complete, false);
  assert.equal(page.nextCursor, null); assert.ok(page.items.length > 0 && page.items.length < 10);
  for (const item of page.items) assert.equal(item.text, '界'.repeat(20000));
  await Promise.all(Array.from({ length: 1001 }, (_, i) => writeFile(join(root, 'AI requests', `foreign-${i}.txt`), 'x')));
  page = await store.list(); assert.equal(page.coverage.limited, true); assert.ok(page.coverage.inspected <= 1000);
});

test('invalid Unicode, length, paths, workspace and oversized targets are refused before publication', async t => {
  const { root, store, request } = await fixture(t);
  for (const change of [{ text: '' }, { text: '\ud800' }, { text: 'x'.repeat(20001) },
    { target: { ...request().target, path: '../escape' } }, { target: { ...request().target, path: '_system/private' } }])
    await assert.rejects(store.add(request(change)));
  assert.equal((await store.add(request({ workspaceRef: 'other' }))).code, 'WORKSPACE_BINDING_CHANGED');
  await writeFile(join(root, 'subject.txt'), Buffer.alloc(16 * 1024 * 1024 + 1));
  assert.equal((await store.add(request())).code, 'REVISION_UNAVAILABLE');
  assert.equal((await store.list()).items.length, 0);
});

for (const kind of ['symlink', 'hardlink']) test(`${kind} targets and destinations are not adopted`, async t => {
  const { root, store, request } = await fixture(t);
  const path = join(root, 'subject.txt');
  if (kind === 'symlink') { await rm(path); await symlink('absent', path); }
  else await link(path, join(root, 'other.txt'));
  assert.equal((await store.add(request())).status, 'refused');
  await rm(path); await writeFile(path, 'Fabricated subject.');
  await mkdir(join(root, 'elsewhere'));
  await rm(join(root, 'AI requests'), { recursive: true, force: true });
  await symlink(join(root, 'elsewhere'), join(root, 'AI requests'));
  await assert.rejects(store.add(request()));
  await assert.rejects(store.list());
  assert.deepEqual(await readdir(join(root, 'elsewhere')), []);
});

test('unsafe private permissions and changed workspace admission refuse writes', { skip: process.platform === 'win32' }, async t => {
  let valid = true;
  const { root, store, request } = await fixture(t, { verifyWorkspace: async () => { if (!valid) throw Object.assign(Error(), { code: 'WORKSPACE_BINDING_CHANGED' }); } });
  await store.add(request());
  valid = false; await assert.rejects(store.add(request()), { code: 'WORKSPACE_BINDING_CHANGED' });
  valid = true; await chmod(join(root, '_system/notes'), 0o755);
  await assert.rejects(store.add(request()));
});

for (const phase of ['prepared', 'published']) test(`interrupted ${phase} disposition is settled before a later disposition`, async t => {
  let stopping = false;
  const { root, store, request } = await fixture(t, { fault: point => { if (stopping && point === phase) throw Error('Fabricated interruption'); } });
  const saved = await store.add(request());
  const old = { workspaceRef, operationId: randomUUID(), ref: saved.path, expectedRevision: saved.revision, state: 'done' };
  stopping = true; await assert.rejects(store.change(old)); stopping = false;
  const live = (await store.list()).items[0];
  if (phase === 'published') {
    assert.equal(live.state, 'done');
    assert.equal((await store.lookup(old.operationId)).status, 'confirmed');
  } else {
    const later = await store.change({ ...old, operationId: randomUUID() });
    assert.equal(later.status, 'confirmed');
    // The identical later bytes must not retroactively certify the earlier act.
    const earlier = await store.lookup(old.operationId);
    assert.equal(earlier.status, 'refused'); assert.equal(earlier.code, 'NOT_SAVED');
  }
  assert.ok((await readFile(join(root, saved.path))).length > 0);
});

test('a process restart retains the frozen destination and canonical replay ignores object key order', async t => {
  const { root, store, request } = await fixture(t), args = request();
  const saved = await store.add(args);
  const restarted = new NotesStore({ root, workspaceRef, language: 'sv', caller: { ...caller, client: 'another-reader' }, verifyWorkspace: async () => {} });
  assert.deepEqual(await restarted.add({ text: args.text, target: { range: null, revision: args.target.revision, path: args.target.path, kind: 'file' }, operationId: args.operationId, workspaceRef }), saved);
});

test('candidate-shaped symlinks are unreadable and list calls preserve the full workspace snapshot', async t => {
  const { root, store, request } = await fixture(t), saved = await store.add(request());
  await symlink('../subject.txt', join(root, saved.path.replace(/[a-f0-9-]{36}\.md$/, randomUUID() + '.md')));
  const before = await snapshot(root), result = await store.list();
  assert.equal(result.coverage.unreadable, 1); assert.equal(result.coverage.complete, false);
  assert.deepEqual(await snapshot(root), before);
});

test('journal capacity refuses new operations but retains replay', async t => {
  const { root, store, request } = await fixture(t), args = request(), saved = await store.add(args);
  await Promise.all(Array.from({ length: 999 }, () => writeFile(join(root, '_system/notes/operations', randomUUID() + '.json'), '{}', { mode: 0o600 })));
  await assert.rejects(store.add(request()), { code: 'JOURNAL_CAPACITY' });
  assert.deepEqual(await store.add(args), saved);
});

test('replay survives the removal of both the target parent and visible request folder', async t => {
  const { root, store, request } = await fixture(t);
  await mkdir(join(root, 'course'));
  await writeFile(join(root, 'course/subject.txt'), 'Fabricated subject.');
  const args = request({ target: { ...request().target, path: 'course/subject.txt' } }), saved = await store.add(args);
  await rm(join(root, 'course'), { recursive: true });
  await rm(join(root, 'AI requests'), { recursive: true });
  assert.deepEqual(await store.add(args), saved);
  assert.deepEqual((await store.list()).items, []);
});

test('a proved crash-left publication pair is tidied only while settling its own operation', async t => {
  let stopping = false;
  const { root, store, request } = await fixture(t, { fault: point => { if (stopping && point === 'published') throw Error('Fabricated interruption'); } });
  const args = request(); stopping = true; await assert.rejects(store.add(args));
  const record = JSON.parse(await readFile(join(root, '_system/notes/operations', args.operationId + '.json')));
  const name = record.destination.split('/').at(-1);
  const temporary = join(root, 'AI requests', publicationName(name, randomUUID()));
  await link(join(root, record.destination), temporary);
  const before = await snapshot(root), listed = await store.list();
  assert.equal(listed.coverage.unreadable, 1); assert.deepEqual(await snapshot(root), before);
  assert.equal((await store.lookup(args.operationId)).status, 'confirmed');
  await assert.rejects(readFile(temporary), { code: 'ENOENT' });
  assert.equal((await store.list()).items.length, 1);
});

test('an occupied generated destination is refused without adoption or overwrite', async t => {
  const now = () => new Date('2026-01-01T00:00:00.000Z');
  const { root, store, request } = await fixture(t, { now });
  const args = request(); await mkdir(join(root, 'AI requests'));
  const destination = join(root, 'AI requests', `20260101T000000000Z-${args.operationId}.md`);
  await writeFile(destination, 'Foreign fabricated bytes.');
  const outcome = await store.add(args);
  assert.equal(outcome.code, 'DESTINATION_OCCUPIED'); assert.equal(outcome.effect, 'none');
  assert.equal(await readFile(destination, 'utf8'), 'Foreign fabricated bytes.');
});

test('independent processes replay one operation without duplicate publication', { timeout: testTime(30000) }, async t => {
  const { root, request } = await fixture(t), args = request();
  const run = async () => {
    const child = fork(new URL('./notes-store-fixture.mjs', import.meta.url), { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    const exited = once(child, 'exit');
    cleanupAfterTest(t, async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await exited; }, 'close');
    const reply = once(child, 'message'); child.send({ root, request: args });
    const [result] = await reply; await exited;
    return result;
  };
  const attempts = await Promise.all([run(), run()]);
  assert.ok(attempts.some(attempt => attempt.outcome?.status === 'confirmed'));
  const [a, b] = await Promise.all(attempts.map(async attempt => {
    // Both original processes have exited before a busy attempt is replayed in a fresh process.
    const result = attempt.error === 'WRITER_BUSY' ? await run() : attempt;
    assert.equal(result.error, undefined);
    return result.outcome;
  }));
  assert.equal(a.status, 'confirmed'); assert.deepEqual(a, b);
  assert.equal((await readdir(join(root, 'AI requests'))).length, 1);
});

test('the text bound counts UTF-16 units and preserves boundary emoji', async t => {
  const { store, request } = await fixture(t);
  await store.add(request({ text: '😀'.repeat(10000) }));
  await assert.rejects(store.add(request({ text: '😀'.repeat(10001) })));
  assert.equal((await store.list()).items[0].text, '😀'.repeat(10000));
});

test('a damaged retained operation is explicitly unknown and is never replaced by replay', async t => {
  const { root, store, request } = await fixture(t), args = request();
  await store.add(args);
  const record = join(root, '_system/notes/operations', args.operationId + '.json');
  await writeFile(record, '{broken');
  const before = await snapshot(root);
  await assert.rejects(store.lookup(args.operationId), { code: 'UNKNOWN', effect: 'unknown' });
  await assert.rejects(store.add(args), { code: 'UNKNOWN', effect: 'unknown' });
  assert.deepEqual(await snapshot(root), before);
});

test('a complete private operation publication pair can recover without duplicating a request', async t => {
  const { root, store, request } = await fixture(t), args = request(), saved = await store.add(args);
  const recordName = args.operationId + '.json', directory = join(root, '_system/notes/operations');
  const temporary = join(directory, publicationName(recordName, randomUUID()));
  await link(join(directory, recordName), temporary);
  const otherRoute = new NotesStore({ root, workspaceRef, language: 'en', caller: { route: 'client', client: 'fabricated-ai' }, verifyWorkspace: async () => {} });
  const before = await snapshot(root);
  await assert.rejects(otherRoute.lookup(args.operationId), { code: 'NOT_FOUND' });
  assert.deepEqual(await snapshot(root), before);
  assert.deepEqual(await store.lookup(args.operationId), saved);
  await assert.rejects(readFile(temporary), { code: 'ENOENT' });
  assert.equal((await readdir(join(root, 'AI requests'))).length, 1);
});
