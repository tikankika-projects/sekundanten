import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse, stringify } from 'yaml';
import { logFixture } from './log-fixture.mjs';
import { snapshotWithoutCallLog } from './helpers.mjs';
import { hashBytes } from '../dist/own-work-document.js';
import { validBlock, BLOCK_FIELDS } from '../vendor/ps-metadata-001/metadata.mjs';

const statedValues = ['learner', 'ai', 'source', 'mixed', 'unknown'];
const sources = ['---', ': ', '#', '"quoted" and \'quoted\'', '<!-- sek:block:', 'Fabricerad källa åäö 🍂', '../her own words, no lookup'];
const front = bytes => parse(bytes.toString().replace(/^---\r?\n/, '').split(/^---(?:\r?\n|$)/m)[0]);
const create = (extra = {}) => ({ operationId: randomUUID(), title: 'Fabricated statement', text: 'Constructed passage.\n', ...extra });

test('same-text statements bind to the hand edit while omitted statements keep the stored row untouched', async t => {
  const f = await logFixture(t); await f.initialise();
  for (const fields of [{ stated: 'learner' }, { sources: ['Constructed reference'] }, {}]) {
    const saved = await f.call('own_work_create', create({ stated: 'ai' }));
    const path = join(f.root, saved.folder, saved.name), original = await readFile(path, 'utf8');
    const edited = original.replace('Constructed passage.', 'Constructed hand edit.'); await writeFile(path, edited);
    const before = (await f.call('own_work_read', { target: saved.target })).document;
    const result = await f.call('own_work_commit', edit(saved, before.revision, { id: before.blocks[0].id, text: before.blocks[0].text, ...fields }));
    const bytes = await readFile(path), current = front(bytes), old = front(Buffer.from(edited));
    const read = (await f.call('own_work_read', { target: saved.target })).document;
    if (!Object.keys(fields).length) {
      assert.equal(result.state, 'no_change'); assert.deepEqual(bytes, Buffer.from(edited)); assert.deepEqual(current.parts, old.parts);
    } else {
      assert.equal(result.state, 'confirmed');
      assert.equal(current.parts[0].sha256, hashBytes(before.blocks[0].text)); assert.equal(current.parts[0].bytes, Buffer.byteLength(before.blocks[0].text));
      assert.equal(current.parts[0].stated, fields.stated ?? 'unknown');
      assert.equal(current.parts[0].basis, fields.stated ? 'own_work_commit' : 'user_edit_unproven');
      assert.equal(read.blocks[0].stated, fields.stated ?? 'unknown'); assert.deepEqual(read.blocks[0].diagnostics, []);
      await writeFile(path, bytes.toString().replace('Constructed hand edit.', 'Constructed passage.'));
      const restored = (await f.call('own_work_read', { target: saved.target })).document;
      assert.equal(restored.blocks[0].stated, 'unknown'); assert.deepEqual(restored.blocks[0].diagnostics, ['content_changed']);
    }
  }
});
const pathFor = (f, saved) => join(f.root, saved.folder, saved.name);
const read = async (f, saved) => (await f.call('own_work_read', { target: saved.target })).document;
const edit = (saved, revision, block) => ({ target: saved.target, operationId: randomUUID(), expectedRevision: revision, changes: { blocks: [block] } });

test('optional statements and hostile source words round-trip through real creation and reads', async t => {
  const f = await logFixture(t); await f.initialise();
  for (const stated of [undefined, null, ...statedValues]) {
    const request = create(stated === undefined ? {} : stated === null ? { sources } : { stated, sources });
    const saved = await f.call('own_work_create', request);
    assert.equal(saved.state, 'confirmed', JSON.stringify(saved));
    const bytes = await readFile(pathFor(f, saved)), metadata = front(bytes), document = await read(f, saved);
    assert.equal(validBlock(metadata.ps).valid, true);
    assert.deepEqual(Object.keys(metadata.ps).sort(), [...BLOCK_FIELDS].sort());
    assert.equal(metadata.ps.origin, 'unknown');
    assert.equal(metadata.parts[0].stated, stated ?? 'unknown');
    assert.equal(metadata.parts[0].basis, 'own_work_create');
    assert.deepEqual(metadata.parts[0].sources, stated === undefined ? [] : sources);
    assert.equal(document.blocks[0].stated, stated ?? 'unknown');
    assert.equal(document.blocks[0].origin, 'unknown');
    assert.equal(document.blocks[0].sourceRelation, stated === undefined ? 'none' : 'historical_or_unverified');
    assert.deepEqual(document.blocks[0].sourceRefs, metadata.parts[0].sources);
    assert.deepEqual((await f.call('own_work_create', request)).receipt, saved.receipt);
    assert.deepEqual(await readFile(pathFor(f, saved)), bytes);
  }
});

test('block changes preserve sources, reset omitted statements and save metadata-only changes', async t => {
  const f = await logFixture(t); await f.initialise();
  const saved = await f.call('own_work_create', create({ stated: 'ai', sources }));
  assert.equal(saved.state, 'confirmed', JSON.stringify(saved));
  const path = pathFor(f, saved);
  let bytes = await readFile(path), metadata = front(bytes), document = await read(f, saved);
  const id = document.blocks[0].id;
  const properties = await f.call('own_work_commit', { target: saved.target, operationId: randomUUID(), expectedRevision: document.revision,
    changes: { properties: { set: { title: 'Fabricated property edit' } } } });
  assert.equal(properties.state, 'confirmed'); assert.deepEqual(front(await readFile(path)).parts, metadata.parts);
  document = await read(f, saved);
  for (const supplied of [{}, { stated: 'ai', sources }]) {
    bytes = await readFile(path);
    const unchanged = await f.call('own_work_commit', edit(saved, document.revision, { id, text: document.blocks[0].text, ...supplied }));
    assert.equal(unchanged.state, 'no_change'); assert.deepEqual(await readFile(path), bytes);
  }
  for (const change of [{ stated: 'learner' }, { sources: sources.slice().reverse() }]) {
    bytes = await readFile(path); metadata = front(bytes); document = await read(f, saved);
    const request = edit(saved, document.revision, { id, text: document.blocks[0].text, ...change });
    const changed = await f.call('own_work_commit', request);
    assert.equal(changed.state, 'confirmed');
    const current = await readFile(path), after = front(current);
    assert.notEqual(hashBytes(current), hashBytes(bytes));
    assert.equal(after.parts[0].sha256, metadata.parts[0].sha256);
    assert.equal(after.ps.operation, request.operationId); assert.notEqual(after.ps.updated, metadata.ps.updated);
    assert.equal(after.ps.created, metadata.ps.created);
    assert.equal(after.parts[0].stated, change.stated ?? metadata.parts[0].stated);
    assert.deepEqual(after.parts[0].sources, change.sources ?? metadata.parts[0].sources);
    assert.equal(validBlock(after.ps).valid, true);
    assert.deepEqual((await f.call('own_work_commit', request)).receipt, changed.receipt);
    assert.deepEqual((await f.call('own_work_operation_recover', { target: saved.target, operationId: request.operationId })).receipt, changed.receipt);
    assert.deepEqual(await readFile(path), current);
  }
  document = await read(f, saved); metadata = front(await readFile(path));
  const unstated = await f.call('own_work_commit', edit(saved, document.revision, { id, text: 'Constructed changed passage.\n' }));
  assert.equal(unstated.state, 'confirmed');
  let after = front(await readFile(path));
  assert.equal(after.parts[0].stated, 'unknown'); assert.equal(after.parts[0].basis, 'user_edit_unproven');
  assert.deepEqual(after.parts[0].sources, metadata.parts[0].sources);
  document = await read(f, saved);
  const stated = await f.call('own_work_commit', edit(saved, document.revision, { id, text: 'Constructed attributed passage.\n', stated: 'source', sources }));
  assert.equal(stated.state, 'confirmed');
  after = front(await readFile(path));
  assert.equal(after.parts[0].stated, 'source'); assert.equal(after.parts[0].basis, 'own_work_commit');
  assert.deepEqual(after.parts[0].sources, sources); assert.equal(after.ps.origin, 'unknown');
  document = await read(f, saved);
  assert.equal(document.blocks[0].stated, 'source'); assert.equal(document.blocks[0].origin, 'unknown');
  assert.equal(document.blocks[0].sourceRelation, 'historical_or_unverified');
  const cleared = await f.call('own_work_commit', edit(saved, document.revision, { id, text: document.blocks[0].text, sources: [] }));
  assert.equal(cleared.state, 'confirmed'); assert.deepEqual(front(await readFile(path)).parts[0].sources, []);
});

test('hand edits and ambiguous bindings report unknown stated values without rewriting bytes', async t => {
  const f = await logFixture(t); await f.initialise();
  const saved = await f.call('own_work_create', create({ stated: 'learner', sources }));
  assert.equal(saved.state, 'confirmed', JSON.stringify(saved));
  const path = pathFor(f, saved), original = await readFile(path, 'utf8');
  const duplicated = front(Buffer.from(original)); duplicated.parts.push(structuredClone(duplicated.parts[0]));
  for (const changed of [
    original.replace('Constructed passage.', 'Constructed hand edit.'),
    '---\n' + stringify(duplicated, { lineWidth: 0 }) + '---\n' + original.slice(original.indexOf('\n---\n') + 5),
  ]) {
    await writeFile(path, changed);
    const document = await read(f, saved);
    assert.equal(document.blocks[0].stated, 'unknown');
    assert.equal(document.blocks[0].origin, 'unknown');
    assert.deepEqual(await readFile(path), Buffer.from(changed));
  }
});

for (const kind of ['create', 'commit']) test(kind + ' validates statements and source notes before writing, with bilingual advice', async t => {
  const f = await logFixture(t); await f.initialise();
  const saved = await f.call('own_work_create', create()), document = await read(f, saved);
  const before = await snapshotWithoutCallLog(f.root);
  const invalid = [{ stated: 'teacher' }, { stated: null }, { sources: 'Fabricated source' }, { sources: [42] },
    { sources: Array(21).fill('Fabricated') }, { sources: [''] }, { sources: ['x'.repeat(501)] },
    { sources: ['---\n---'] }, { sources: ['---\n'] }, { sources: ['Fabricated\r'] }, { sources: ['Fabricated\twords'] }, { sources: ['Fabricated\u0000words'] },
    { sources: ['Fabricated\u007fwords'] }, { sources: ['Fabricated\u0085words'] }];
  for (const fields of invalid) {
    const reply = await f.call('own_work_' + kind, kind === 'create' ? create(fields) :
      edit(saved, document.revision, { id: document.blocks[0].id, text: document.blocks[0].text, ...fields }));
    assert.equal(reply?.ok, false, JSON.stringify(reply)); assert.equal(reply.effect, 'none');
    assert.ok(reply.personTexts?.sv); assert.ok(reply.personTexts?.en);
    assert.match(reply.personTexts.en, /source|authorship/i); assert.match(reply.personTexts.sv, /källa|källor|skrivit/i);
    assert.match(reply.personTexts.en, /ask the AI to try saving it again/);
    assert.match(reply.personTexts.sv, /be AI:n försöka spara den igen/);
    for (const text of Object.values(reply.personTexts)) assert.doesNotMatch(text, /\b(?:99|20|500)\b/);
    assert.deepEqual(await snapshotWithoutCallLog(f.root), before);
  }
});

test('statement and sources both participate in creation and commit retry digests', async t => {
  const f = await logFixture(t); await f.initialise();
  const request = create({ stated: 'ai', sources }), saved = await f.call('own_work_create', request);
  assert.equal(saved.state, 'confirmed', JSON.stringify(saved));
  for (const fields of [{ stated: 'learner' }, { sources: ['Fabricated other source'] }])
    assert.equal((await f.call('own_work_create', { ...request, ...fields })).code, 'OPERATION_CONFLICT');
  const document = await read(f, saved), req = edit(saved, document.revision, { id: document.blocks[0].id, text: 'Constructed edit.\n', stated: 'mixed', sources });
  const committed = await f.call('own_work_commit', req); assert.equal(committed.state, 'confirmed');
  const bytes = await readFile(pathFor(f, saved));
  for (const fields of [{ stated: 'learner' }, { sources: ['Fabricated other source'] }]) {
    const retry = { ...req, changes: { blocks: [{ ...req.changes.blocks[0], ...fields }] } };
    assert.equal((await f.call('own_work_commit', retry)).code, 'OPERATION_CONFLICT');
    assert.deepEqual(await readFile(pathFor(f, saved)), bytes);
  }
});

test('frontmatter counts towards the document limit on creation and commit without losing text', async t => {
  const f = await logFixture(t); await f.initialise();
  const large = { text: 'x'.repeat(255000), stated: 'mixed', sources: Array(20).fill('s'.repeat(500)) };
  const refused = await f.call('own_work_create', create(large));
  assert.equal(refused.code, 'DOCUMENT_TOO_LARGE'); assert.equal(refused.effect, 'none');
  assert.ok(refused.personTexts?.sv); assert.ok(refused.personTexts?.en);
  assert.deepEqual(await readdir(join(f.root, 'Eget material')), []);
  assert.deepEqual(await readdir(join(f.root, '_system/own-work/created')), []);
  const saved = await f.call('own_work_create', create()), bytes = await readFile(pathFor(f, saved)), document = await read(f, saved);
  const commit = await f.call('own_work_commit', edit(saved, saved.revision, { id: document.blocks[0].id, ...large }));
  assert.equal(commit.code, 'DOCUMENT_TOO_LARGE'); assert.equal(commit.effect, 'none');
  assert.ok(commit.personTexts?.sv); assert.ok(commit.personTexts?.en);
  assert.deepEqual(await readFile(pathFor(f, saved)), bytes);
});

test('tool and shell forms pin optional statement fields, bounds, English field descriptions and bilingual tool descriptions', async t => {
  const f = await logFixture(t); await f.initialise();
  const tools = (await f.sdk.listTools()).tools, declaration = await f.describe();
  const operations = declaration.scopes.flatMap(scope => scope.operations ?? []);
  for (const name of ['own_work_create', 'own_work_commit']) {
    const tool = tools.find(tool => tool.name === name), operation = operations.find(operation => operation.tool === name);
    assert.deepEqual(operation.inputSchema, tool.inputSchema);
    const form = name === 'own_work_create' ? tool.inputSchema : tool.inputSchema.properties.changes.properties.blocks.items;
    assert.deepEqual(form.properties.stated.enum, statedValues);
    assert.equal(form.properties.sources.maxItems, 20);
    assert.equal(form.properties.sources.items.minLength, 1); assert.equal(form.properties.sources.items.maxLength, 500);
    assert.ok(!form.required?.includes('stated')); assert.ok(!form.required?.includes('sources'));
    assert.match(form.properties.stated.description, /AI.*conversation/);
    assert.doesNotMatch(form.properties.stated.description, / \/ /);
    assert.match(tool.description, /not proof/); assert.match(tool.description, /inte.*bevis/);
    assert.match(tool.description, /stated must be learner, ai, source, mixed or unknown/);
    assert.match(tool.description, /at most 99.*at most 20.*1 to 500/);
    assert.match(form.properties.stated.description, /unknown/);
  }
});
