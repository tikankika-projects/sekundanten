import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, writeFile, symlink, link, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { NotesStore, notesBounds } from '../dist/notes-store.js';
import { publicationName } from '../dist/publication-temporary.js';
import { temporaryDirectory, hash, snapshot } from './helpers.mjs';

const workspaceRef = 'fabricated-workspace';
const caller = { route: 'shell', client: 'fabricated-reader' };
async function fixture(t, options = {}) {
  const root = await temporaryDirectory(t, 'sek-memos-');
  const store = new NotesStore({ root, workspaceRef, language: 'en', caller,
    verifyWorkspace: async () => {}, ...options });
  const memo = (extra = {}) => ({ workspaceRef, operationId: randomUUID(), text: '  Fabricated memo\r\n\n---\n😀  ', ...extra });
  return { root, store, memo };
}
const sidecarPath = (root, id) => join(root, '_system/notes/memos', id + '.json');

test('memo reads create nothing in a fresh or request-only workspace', async t => {
  const { root, store } = await fixture(t);
  for (const requests of [false, true]) {
    if (requests) await store.add({ workspaceRef, operationId: randomUUID(), text: 'Fabricated request', target: { kind: 'workspace', workspaceRef } });
    const before = await snapshot(root), result = await store.listMemos();
    assert.deepEqual(result, { items: [], coverage: { complete: true, inspected: 0, unreadable: 0, invalid: 0, oversized: 0, limited: false }, nextCursor: null });
    assert.deepEqual(await snapshot(root), before);
  }
});

test('memo saves exact UTF-8 bytes with private metadata and freezes both folder names', async t => {
  const { root, store, memo } = await fixture(t, { language: 'sv' });
  const args = memo({ text: '\uFEFF  Fabricated\r\n\n😀\r  ' }), saved = await store.addMemo(args);
  assert.equal(saved.status, 'confirmed');
  assert.match(saved.path, /^Memon\/\d{8}T\d{9}Z-[a-f0-9-]{36}\.txt$/);
  assert.deepEqual(await readFile(join(root, saved.path)), Buffer.from(args.text));
  const metadata = JSON.parse(await readFile(sidecarPath(root, args.operationId)));
  assert.deepEqual(Object.keys(metadata).sort(), ['createdAt', 'format', 'id', 'provenance', 'sha256']);
  assert.equal(metadata.format, 'sek-memo-1'); assert.equal(metadata.id, args.operationId);
  assert.equal(metadata.sha256, hash(args.text));
  assert.deepEqual(metadata.provenance, { tool: 'memo_add_sek', ...caller });
  assert.equal((await readdir(join(root, 'Memon'))).length, 1);
  assert.ok(!(await readFile(join(root, '_system/notes/operations', args.operationId + '.json'), 'utf8')).includes('Fabricated'));
  const english = new NotesStore({ root, workspaceRef, language: 'en', caller, verifyWorkspace: async () => {} });
  assert.ok((await english.addMemo(memo())).path.startsWith('Memon/'));
  assert.ok((await english.add({ workspaceRef, operationId: randomUUID(), text: 'Request', target: { kind: 'workspace', workspaceRef } })).path.startsWith('AI-uppdrag/'));
  assert.equal((await english.listMemos()).items.find(row => row.id === args.operationId).text, args.text);
});

test('an earlier config gains the memo folder on its first memo write without renaming requests', async t => {
  const { root, store, memo } = await fixture(t, { language: 'sv' });
  await mkdir(join(root, '_system/notes'), { recursive: true, mode: 0o700 });
  await writeFile(join(root, '_system/notes/config.json'), JSON.stringify({ format: 'sek-notes-config-1', requestsFolder: 'AI requests' }), { mode: 0o600 });
  const before = await snapshot(root); await store.listMemos(); assert.deepEqual(await snapshot(root), before);
  assert.ok((await store.addMemo(memo())).path.startsWith('Memon/'));
  const config = JSON.parse(await readFile(join(root, '_system/notes/config.json')));
  assert.equal(config.requestsFolder, 'AI requests'); assert.equal(config.memosFolder, 'Memon');
});

test('memo input rejects empty, ill-formed, overlong and extra person fields; UTF-16 boundary survives', async t => {
  const { root, store, memo } = await fixture(t);
  for (const extra of [{ text: '' }, { text: '\uD800' }, { text: '😀'.repeat(4000) + 'x' }, { title: 'Unwanted' }, { sources: [] }])
    await assert.rejects(store.addMemo(memo(extra)));
  assert.ok(!(await readdir(root)).includes('Memos'));
  const args = memo({ text: '😀'.repeat(4000) }), saved = await store.addMemo(args);
  assert.deepEqual(await readFile(join(root, saved.path)), Buffer.from(args.text));
});

test('memo replay shares operation identity, preserves outcomes after deletion and refuses another route', async t => {
  const { root, store, memo } = await fixture(t), args = memo(), first = await store.addMemo(args);
  for (const extra of [{ text: args.text + 'x' }, { workspaceRef: 'different' }])
    await assert.rejects(store.addMemo({ ...args, ...extra }), { code: 'OPERATION_CONFLICT' });
  await assert.rejects(store.add({ ...args, target: { kind: 'workspace', workspaceRef } }), { code: 'OPERATION_CONFLICT' });
  await rm(join(root, 'Memos'), { recursive: true }); await rm(sidecarPath(root, args.operationId));
  const before = await snapshot(root);
  assert.deepEqual(await store.addMemo(args), first); assert.deepEqual(await store.lookup(args.operationId), first);
  assert.deepEqual(await snapshot(root), before);
  const client = new NotesStore({ root, workspaceRef, language: 'en', caller: { route: 'client', client: 'fabricated-ai' }, verifyWorkspace: async () => {} });
  await assert.rejects(client.lookup(args.operationId), { code: 'NOT_FOUND' });
});

test('memo and request writes use one operation journal and concurrent memo retries publish once', async t => {
  const { root, store, memo } = await fixture(t), args = memo();
  const attempts = await Promise.allSettled([store.addMemo(args), store.addMemo(args)]);
  assert.ok(attempts.some(attempt => attempt.status === 'fulfilled'));
  // A loaded writer may outlast the production lock budget. Retry only after both calls settle.
  const [a, b] = await Promise.all(attempts.map(async attempt => {
    if (attempt.status === 'fulfilled') return attempt.value;
    assert.equal(attempt.reason.code, 'WRITER_BUSY');
    return store.addMemo(args);
  }));
  assert.equal(a.status, 'confirmed'); assert.deepEqual(a, b);
  assert.equal((await readdir(join(root, 'Memos'))).length, 1);
  const request = { ...memo(), target: { kind: 'workspace', workspaceRef } };
  await store.add(request);
  await assert.rejects(store.addMemo({ workspaceRef, operationId: request.operationId, text: request.text }), { code: 'OPERATION_CONFLICT' });
  await Promise.all(Array.from({ length: 998 }, () => writeFile(join(root, '_system/notes/operations', randomUUID() + '.json'), '{}', { mode: 0o600 })));
  await assert.rejects(store.addMemo(memo()), { code: 'JOURNAL_CAPACITY' });
  assert.deepEqual(await store.addMemo(args), a);
});

test('a damaged private sidecar after body publication returns a partial outcome without adopting it', async t => {
  const { root, store, memo } = await fixture(t, { fault: point => {
    if (point === 'published') throw Error('Fabricated interruption');
  } });
  const args = memo(), partial = await store.addMemo(args);
  await writeFile(sidecarPath(root, args.operationId), '{broken', { mode: 0o600 });
  const before = await snapshot(root);
  assert.equal((await store.lookup(args.operationId)).code, 'MEMO_PARTIAL');
  assert.deepEqual(await store.addMemo(args), partial);
  assert.deepEqual(await snapshot(root), before);
});

test('a failed final record publication keeps the explicit partial outcome until lookup can confirm it', { skip: process.platform === 'win32' }, async t => {
  let record;
  const { root, store, memo } = await fixture(t, { fault: point => {
    if (point === 'memo-sidecar') chmodSync(record, 0o644);
  } });
  const args = memo(); record = join(root, '_system/notes/operations', args.operationId + '.json');
  const result = await store.addMemo(args);
  assert.equal(result.code, 'MEMO_PARTIAL'); assert.equal(result.effect, 'unknown');
  assert.deepEqual(await readFile(join(root, result.path)), Buffer.from(args.text));
  await chmod(record, 0o600);
  assert.equal((await store.lookup(args.operationId)).status, 'confirmed');
});

test('a private memo sidecar publication pair is not tidied by another route or by listing', async t => {
  const { root, store, memo } = await fixture(t), args = memo(), saved = await store.addMemo(args);
  const recordPath = join(root, '_system/notes/operations', args.operationId + '.json');
  const record = JSON.parse(await readFile(recordPath));
  await writeFile(recordPath, JSON.stringify({ ...record, state: 'prepared' }));
  const temporary = join(root, '_system/notes/memos', publicationName(args.operationId + '.json', randomUUID()));
  await link(sidecarPath(root, args.operationId), temporary);
  const before = await snapshot(root);
  assert.equal((await store.listMemos()).coverage.unreadable, 1);
  const client = new NotesStore({ root, workspaceRef, language: 'en', caller: { route: 'client', client: 'fabricated-ai' }, verifyWorkspace: async () => {} });
  await assert.rejects(client.lookup(args.operationId), { code: 'NOT_FOUND' });
  assert.deepEqual(await snapshot(root), before);
  assert.deepEqual(await store.lookup(args.operationId), saved);
  await assert.rejects(readFile(temporary), { code: 'ENOENT' });
  const settled = await snapshot(root);
  assert.deepEqual(await store.lookup(args.operationId), saved);
  assert.deepEqual(await snapshot(root), settled, 'repeated lookup preserves the settled outcome and files');
});

for (const phase of ['prepared', 'published', 'memo-sidecar']) test(`memo interruption at ${phase} settles only complete matching evidence`, async t => {
  const { root, store, memo } = await fixture(t, { fault: point => { if (point === phase) throw Error('Fabricated interruption'); } });
  const args = memo();
  if (phase === 'published') {
    const partial = await store.addMemo(args);
    assert.equal(partial.code, 'MEMO_PARTIAL'); assert.equal(partial.effect, 'unknown');
    assert.deepEqual(await readFile(join(root, partial.path)), Buffer.from(args.text));
  } else if (phase === 'prepared') await assert.rejects(store.addMemo(args), { effect: 'unknown' });
  else assert.equal((await store.addMemo(args)).status, 'confirmed');
  const before = await snapshot(root), result = await store.lookup(args.operationId);
  assert.equal(result.status, phase === 'prepared' ? 'refused' : phase === 'published' ? 'unknown' : 'confirmed');
  assert.equal(result.code, phase === 'published' ? 'MEMO_PARTIAL' : phase === 'prepared' ? 'NOT_SAVED' : 'SAVED');
  assert.deepEqual(await store.addMemo(args), result);
  if (phase === 'published') assert.deepEqual(await snapshot(root), before);
});

test('sidecar-only and mismatched body recovery stay unknown without creating or replacing text', async t => {
  const { root, store, memo } = await fixture(t, { fault: point => { if (point === 'prepared') throw Error('Fabricated interruption'); } });
  const args = memo(); await assert.rejects(store.addMemo(args));
  const record = JSON.parse(await readFile(join(root, '_system/notes/operations', args.operationId + '.json')));
  await writeFile(sidecarPath(root, args.operationId), '{}', { mode: 0o600 });
  let before = await snapshot(root); assert.equal((await store.lookup(args.operationId)).effect, 'unknown');
  assert.deepEqual(await snapshot(root), before);
  await writeFile(join(root, record.destination), 'Unrelated fabricated bytes');
  before = await snapshot(root); assert.equal((await store.lookup(args.operationId)).effect, 'unknown');
  assert.deepEqual(await snapshot(root), before);
});

test('memo listing pages newest first, ignores foreign text, counts damaged metadata and detects changed cursors', async t => {
  let tick = 0;
  const { root, store, memo } = await fixture(t, { now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)) });
  const ids = [];
  for (let i = 0; i < 3; i++) { const args = memo(); ids.push(args.operationId); await store.addMemo(args); }
  const foreign = `20260101T000000000Z-${randomUUID()}.txt`;
  await writeFile(join(root, 'Memos', foreign), 'Foreign plain text');
  let before = await snapshot(root), page = await store.listMemos({ limit: 1 });
  assert.equal(page.items[0].id, ids[2]); assert.equal(page.coverage.complete, true);
  assert.equal((await store.listMemos({ limit: 1, cursor: page.nextCursor })).items[0].id, ids[1]);
  assert.deepEqual(await snapshot(root), before);
  await writeFile(sidecarPath(root, ids[0]), '{broken');
  await assert.rejects(store.listMemos({ limit: 1, cursor: page.nextCursor }), { code: 'LIST_CHANGED' });
  page = await store.listMemos(); assert.equal(page.coverage.invalid, 1); assert.equal(page.coverage.complete, false);
  const latest = page.items[0]; await writeFile(join(root, latest.path), 'Changed fabricated memo');
  assert.equal((await store.listMemos()).coverage.invalid, 2);
});

test('memo lists count oversized and unsafe files, and share the candidate and byte bounds', async t => {
  const { root, store, memo } = await fixture(t), saved = [];
  for (let i = 0; i < 25; i++) saved.push(await store.addMemo(memo({ text: 'x'.repeat(8000) })));
  await writeFile(join(root, saved[0].path), 'x'.repeat(notesBounds.noteBytes + 1));
  await rm(join(root, saved[1].path)); await symlink(join(root, saved[2].path), join(root, saved[1].path));
  let page = await store.listMemos();
  assert.equal(page.coverage.oversized, 1); assert.equal(page.coverage.unreadable, 1);
  for (let i = 0; i < 25; i++) await store.addMemo(memo({ text: '😀'.repeat(4000) }));
  page = await store.listMemos(); assert.equal(page.coverage.limited, true); assert.equal(page.nextCursor, null);
  await Promise.all(Array.from({ length: 1001 }, (_, i) => writeFile(join(root, 'Memos', `foreign-${i}.txt`), '')));
  page = await store.listMemos(); assert.equal(page.coverage.limited, true); assert.ok(page.coverage.inspected <= notesBounds.candidates);
});

test('memo destinations and private sidecars refuse collisions, links, unsafe permissions and workspace switches', async t => {
  let valid = true;
  const { root, store, memo } = await fixture(t, { now: () => new Date('2026-01-01T00:00:00.000Z'),
    verifyWorkspace: async () => { if (!valid) throw Object.assign(Error(), { code: 'WORKSPACE_BINDING_CHANGED' }); } });
  const args = memo(); await mkdir(join(root, 'Memos'));
  const path = join(root, 'Memos', `20260101T000000000Z-${args.operationId}.txt`);
  await writeFile(path, 'Foreign');
  assert.equal((await store.addMemo(args)).code, 'DESTINATION_OCCUPIED'); assert.equal(await readFile(path, 'utf8'), 'Foreign');
  const collision = memo(); await writeFile(sidecarPath(root, collision.operationId), '{}', { mode: 0o600 });
  assert.equal((await store.addMemo(collision)).code, 'DESTINATION_OCCUPIED');
  const saved = await store.addMemo(memo());
  await link(sidecarPath(root, saved.operationId), sidecarPath(root, randomUUID()));
  assert.equal((await store.listMemos()).coverage.unreadable, 1);
  valid = false; await assert.rejects(store.addMemo(memo()), { code: 'WORKSPACE_BINDING_CHANGED' }); valid = true;
  if (process.platform !== 'win32') {
    await chmod(join(root, '_system/notes/memos'), 0o755);
    await assert.rejects(store.addMemo(memo()));
    await assert.rejects(store.listMemos());
    await chmod(join(root, '_system/notes/memos'), 0o700);
  }
  await rm(join(root, 'Memos'), { recursive: true }); await mkdir(join(root, 'elsewhere'));
  await symlink(join(root, 'elsewhere'), join(root, 'Memos'));
  await assert.rejects(store.addMemo(memo())); await assert.rejects(store.listMemos());
  assert.deepEqual(await readdir(join(root, 'elsewhere')), []);
});

test('memo publication pairs are read-only during listing and recovered only by lookup', async t => {
  const { root, store, memo } = await fixture(t, { fault: point => { if (point === 'published') throw Error('Fabricated interruption'); } });
  const args = memo(), partial = await store.addMemo(args), name = partial.path.split('/').at(-1);
  const temporary = join(root, 'Memos', publicationName(name, randomUUID()));
  await link(join(root, partial.path), temporary);
  const before = await snapshot(root);
  assert.equal((await store.listMemos()).coverage.unreadable, 1); assert.deepEqual(await snapshot(root), before);
  assert.equal((await store.lookup(args.operationId)).code, 'MEMO_PARTIAL');
  await assert.rejects(readFile(temporary), { code: 'ENOENT' });
});
