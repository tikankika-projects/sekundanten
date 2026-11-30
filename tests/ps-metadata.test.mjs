import { workspaceReadRef } from '../dist/workspace-read.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse, stringify } from 'yaml';
import { logFixture } from './log-fixture.mjs';
import { validBlock, BLOCK_FIELDS } from '../vendor/ps-metadata-001/metadata.mjs';

import { hashBytes } from '../dist/own-work-document.js';

const frontmatter = bytes => parse(bytes.toString().split('---')[1]);
test('vendored metadata checker retains its pinned bytes and provenance', async () => {
  const bytes = await readFile(new URL('../vendor/ps-metadata-001/metadata.mjs', import.meta.url));
  assert.equal(hashBytes(bytes), 'c23de60624f612005167ee1d4ed93266c16e4c471102bac9b802ade47893862b');
  const source = await readFile(new URL('../vendor/ps-metadata-001/SOURCE.md', import.meta.url), 'utf8');
  assert.match(source, /7b91821c435063fd92846520bde3f6f7236e6fa5/);
  assert.match(source, /Never edit the payload in place/);
});

test('real save tools write a valid ps block and keep identity and creation time through an edit', async t => {
  const f = await logFixture(t); await f.initialise();
  const request = { operationId: randomUUID(), title: 'Fabricated heading', text: 'Constructed e\u0301 text.\n' };
  const saved = await f.call('own_work_create', request);
  assert.equal(saved.state, 'confirmed');
  const path = join(f.root, saved.folder, saved.name), original = await readFile(path), before = frontmatter(original);
  assert.equal(validBlock(before.ps).valid, true, JSON.stringify(validBlock(before.ps)));
  assert.deepEqual(Object.keys(before.ps).sort(), [...BLOCK_FIELDS].sort());
  assert.equal(Object.hasOwn(before, 'sek'), false);
  const read = (await f.call('own_work_read', { target: saved.target })).document;
  assert.equal(read.blocks[0].text, request.text);
  assert.equal(Object.hasOwn(read.blocks[0], 'recordedOrigin'), false);
  assert.match(read.body, /^\n# Fabricated heading\n/);
  assert.equal(Object.hasOwn(read.properties, 'ps'), false);
  assert.equal(Object.hasOwn(read.properties, 'parts'), false);
  const edit = { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
    changes: { blocks: [{ id: read.blocks[0].id, text: 'Constructed edited text.\n' }] } };
  const changed = await f.call('own_work_commit', edit);
  assert.equal(changed.state, 'confirmed');
  const current = await readFile(path), after = frontmatter(current);
  assert.equal(validBlock(after.ps).valid, true, JSON.stringify(validBlock(after.ps)));
  assert.equal(after.ps.id, before.ps.id); assert.equal(after.ps.created, before.ps.created);
  assert.equal(after.ps.operation, edit.operationId); assert.notEqual(after.ps.updated, before.ps.updated);
  assert.notEqual(changed.receipt.resultingRevision, saved.revision);
  assert.equal(after.parts[0].stated, 'unknown'); assert.equal(after.parts[0].basis, 'user_edit_unproven');
  const unchanged = await f.call('own_work_commit', { ...edit, operationId: randomUUID(), expectedRevision: changed.receipt.resultingRevision });
  assert.equal(unchanged.state, 'no_change'); assert.deepEqual(await readFile(path), current);
});

test('headings are added once outside the hashed part and title edits leave them intact', async t => {
  const f = await logFixture(t); await f.initialise();
  for (const text of ['Constructed passage.\n', '# Fabricated title\nConstructed passage.\n']) {
    const saved = await f.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated title', text });
    const path = join(f.root, saved.folder, saved.name), bytes = await readFile(path), front = frontmatter(bytes);
    const read = (await f.call('own_work_read', { target: saved.target })).document;
    assert.equal(bytes.toString().split('# Fabricated title\n').length, 2);
    assert.equal(read.blocks[0].text, 'Constructed passage.\n');
    assert.equal(front.parts[0].sha256, hashBytes(read.blocks[0].text));
    assert.equal(front.ps.normalisation, 'none');
    const edited = await f.call('own_work_commit', { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
      changes: { properties: { set: { title: 'Fabricated changed property' } } } });
    assert.equal(edited.state, 'confirmed'); assert.match((await readFile(path)).toString(), /\n# Fabricated title\n/);
  }
});

test('ps, parts and sek cannot be set or unset and never appear as editable properties', async t => {
  const f = await logFixture(t); await f.initialise();
  const saved = await f.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated reserved fields', text: 'Constructed text.\n' });
  const path = join(f.root, saved.folder, saved.name), bytes = await readFile(path);
  for (const key of ['ps', 'parts', 'sek']) for (const properties of [{ set: { [key]: 'Fabricated value' } }, { unset: [key] }]) {
    const reply = await f.call('own_work_commit', { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision, changes: { properties } });
    assert.equal(reply.code, 'RESERVED_PROPERTY'); assert.deepEqual(await readFile(path), bytes);
  }
  const read = (await f.call('own_work_read', { target: saved.target })).document;
  for (const key of ['ps', 'parts', 'sek']) { assert.equal(Object.hasOwn(read.properties, key), false); assert.equal(Object.hasOwn(read.propertyEditable, key), false); }
});

test('stored origin statements never become effective origin, with matching or changed hashes', async t => {
  const f = await logFixture(t); await f.initialise();
  const saved = await f.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated origin', text: 'Constructed text.\n' });
  const path = join(f.root, saved.folder, saved.name), bytes = await readFile(path);
  for (const changed of [false, true]) {
    let text = bytes.toString().replace('stated: unknown', 'stated: ai').replace('origin: unknown', 'origin: ai');
    if (changed) text = text.replace('Constructed text.', 'Constructed hand edit.');
    await writeFile(path, text);
    const read = (await f.call('own_work_read', { target: saved.target })).document;
    assert.equal(read.blocks[0].origin, 'unknown'); assert.equal(Object.hasOwn(read.blocks[0], 'recordedOrigin'), false);
    assert.deepEqual(read.blocks[0].diagnostics, changed ? ['content_changed'] : []);
  }
});

const oldDocument = (id, operation, text = 'Constructed older text.\n') => Buffer.from(`---\ntitle: Fabricated older file\nsek: ${JSON.stringify({ format: 1, document_id: id, last_operation_id: operation,
  blocks: [{ id: randomUUID(), content_sha256: hashBytes(text), origin: 'unknown', basis: 'own_work_create', source_refs: [] }] })}\n---\n${text}`);

test('older format reads only and damaged ps stays refused, with both untouched rather than lost', async t => {
  const f = await logFixture(t), made = await f.initialise();
  const saved = await f.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated protected file', text: 'Constructed text.\n' });
  const path = join(f.root, saved.folder, saved.name);
  for (const bytes of [oldDocument(saved.target.objectId, saved.operationId), Buffer.from('---\n"ps": [broken\n'), Buffer.from('---\nparts: [broken\n')]) {
    await writeFile(path, bytes);
    const listed = await f.call('own_work_list', { workspaceId: made.workspace.ref });
    const row = listed.documents.find(row => row.name === saved.name);
    const isOlder = bytes.includes(Buffer.from('sek:'));
    assert.equal(row.editable, false); assert.equal(Object.hasOwn(row, 'target'), isOlder);
    for (const [name, args] of [['own_work_read', { target: saved.target }], ['own_work_commit', { target: saved.target, operationId: randomUUID(), expectedRevision: hashBytes(bytes), changes: { properties: { set: { title: 'Fabricated replacement' } } } }]]) {
      const reply = await f.call(name, args);
      assert.equal(reply.ok, isOlder && name === 'own_work_read'); assert.notEqual(reply.code, 'NOT_FOUND');
      if (isOlder) { assert.match(reply.personTexts.en, /older version/); assert.match(reply.personTexts.sv, /äldre version/); }
      assert.deepEqual(await readFile(path), bytes);
    }
  }
});

test('imports carrying either managed form are refused with the actual protected key', async t => {
  const f = await logFixture(t); await f.initialise();
  const inbox = { addTarget: workspaceReadRef(f.init.config.layout.inbox) };
  for (const key of ['ps', 'parts', 'sek']) for (const content of [`---\n${key}: {}\n---\nConstructed text.\n`, `---\n{"${key}": {}}\n---\nConstructed text.\n`, `---\n'${key}': [broken\n`]) {
    const reply = await f.call('material_add_sek', { operationId: randomUUID(), under: inbox.addTarget, name: 'Fabricated import.md', mediaType: 'text/markdown', content: Buffer.from(content).toString('base64') });
    assert.equal(reply.code, 'NOT_WRITABLE'); assert.deepEqual(reply.reason, { code: 'PROTECTED_KEY', detail: { key } });
  }
});

test('unconfirmed older creation and commit records cannot settle or lose their saved text', async t => {
  const f = await logFixture(t); await f.initialise();
  const request = { operationId: randomUUID(), title: 'Fabricated interrupted older file', text: 'Constructed text.\n' };
  const saved = await f.call('own_work_create', request), path = join(f.root, saved.folder, saved.name);
  const recordPath = join(f.root, '_system/own-work/created', request.operationId + '.json');
  const old = oldDocument(saved.target.objectId, request.operationId);
  const record = JSON.parse(await readFile(recordPath)); record.state = 'prepared'; record.receiptPending = true; record.revision = hashBytes(old);
  await writeFile(path, old); await writeFile(recordPath, JSON.stringify(record)); const history = await readFile(recordPath);
  const replay = await f.call('own_work_create', request); assert.equal(replay.ok, false); assert.notEqual(replay.code, 'NOT_FOUND');
  const lookup = await f.call('operation_lookup_sek', { operationId: request.operationId }); assert.notEqual(lookup.code, 'NOT_FOUND');
  assert.deepEqual(await readFile(path), old); assert.deepEqual(await readFile(recordPath), history);
  // Fabricate the equivalent pre-existing prepared edit record, using a real tool's retained caller and digest.
  const second = await f.call('own_work_create', { ...request, operationId: randomUUID(), title: 'Fabricated older edit' });
  const edit = { target: second.target, operationId: randomUUID(), expectedRevision: second.revision, changes: { properties: { set: { title: 'Fabricated updated title' } } } };
  assert.equal((await f.call('own_work_commit', edit)).state, 'confirmed');
  const secondPath = join(f.root, second.folder, second.name), oldEdit = oldDocument(second.target.objectId, edit.operationId);
  const journalPath = join(f.root, '_system/own-work/journal', edit.operationId + '.json'), journal = JSON.parse(await readFile(journalPath));
  journal.state = 'prepared'; journal.resultingRevision = hashBytes(oldEdit); journal.beforeRevision = hashBytes('Constructed older before bytes.');
  await writeFile(secondPath, oldEdit); await writeFile(journalPath, JSON.stringify(journal)); const pending = await readFile(journalPath);
  const recovered = await f.call('own_work_operation_recover', { target: second.target, operationId: edit.operationId });
  assert.notEqual(recovered.state, 'confirmed'); assert.notEqual(recovered.code, 'NOT_FOUND');
  assert.deepEqual(await readFile(secondPath), oldEdit); assert.deepEqual(await readFile(journalPath), pending);
});

for (const front of ['parts: 3', 'ps: påminnelse', 'parts: [wheel, piston]', 'ps: reminder\nbroken: [', 'parts: 3\nbroken: [']) test(`ordinary frontmatter is not service damage: ${front}`, async t => {
  const f = await logFixture(t), made = await f.initialise();
  const bytes = Buffer.from(`---\n${front}\n---\nConstructed ordinary note.\n`);
  const path = join(f.root, 'Eget material/Fabricated ordinary.md');
  await writeFile(path, bytes);
  const listed = await f.call('own_work_list', { workspaceId: made.workspace.ref });
  assert.deepEqual(listed.documents, []);
  assert.equal(Object.hasOwn(listed, 'personTexts'), false);
  const missing = await f.call('own_work_read', { target: { serviceId: 'sekundanten', workspaceId: made.workspace.ref.slice('workspace:'.length), objectId: randomUUID() } });
  assert.equal(missing.code, 'NOT_FOUND');
  assert.deepEqual(await readFile(path), bytes);
});

test('an earlier clock saves the edit with the same clamped time in bytes and journal', async t => {
  const f = await logFixture(t); await f.initialise();
  const saved = await f.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated clock', text: 'Constructed original.\n' });
  const path = join(f.root, saved.folder, saved.name), before = frontmatter(await readFile(path));
  const edit = { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
    changes: { properties: { set: { title: 'Fabricated clock edit' } } } };
  const earlier = new Date(Date.parse(before.ps.created) - 86400000).toISOString();
  const RealDate = Date;
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [earlier])); }
    static now() { return RealDate.parse(earlier); }
  };
  let changed;
  try { changed = await f.call('own_work_commit', edit); }
  finally { globalThis.Date = RealDate; }
  assert.equal(changed.state, 'confirmed', JSON.stringify(changed));
  const bytes = await readFile(path), after = frontmatter(bytes);
  assert.equal(after.ps.updated, before.ps.created);
  assert.equal(after.ps.created, before.ps.created);
  assert.equal(after.ps.operation, edit.operationId);
  assert.equal(after.title, 'Fabricated clock edit');
  const record = JSON.parse(await readFile(join(f.root, '_system/own-work/journal', edit.operationId + '.json')));
  assert.equal(record.receiptDetails.at, after.ps.updated);
  assert.equal(record.resultingRevision, hashBytes(bytes));
  assert.equal(changed.receipt.at, after.ps.updated);
  const recovered = await f.call('own_work_operation_recover', { target: saved.target, operationId: edit.operationId });
  assert.deepEqual(recovered.receipt, changed.receipt);
  assert.deepEqual(await readFile(path), bytes);
});

test('mixed older and damaged files describe only the target format and warn about both', async t => {
  const f = await logFixture(t), made = await f.initialise();
  const older = await f.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated older neighbour', text: 'Constructed old text.\n' });
  const damaged = await f.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated damaged neighbour', text: 'Constructed current text.\n' });
  const oldPath = join(f.root, older.folder, older.name), newPath = join(f.root, damaged.folder, damaged.name);
  const oldBytes = oldDocument(older.target.objectId, older.operationId);
  const damagedBytes = Buffer.from((await readFile(newPath, 'utf8')).replace('metadata: 1', 'metadata: 999'));
  await writeFile(oldPath, oldBytes); await writeFile(newPath, damagedBytes);
  const read = await f.call('own_work_read', { target: damaged.target });
  assert.equal(read.code, 'UNREADABLE_DOCUMENT'); assert.equal(read.effect, 'none');
  assert.equal((await f.call('own_work_read', { target: older.target })).document.format, 'older');
  assert.equal((await f.call('own_work_read', { target: { ...damaged.target, objectId: randomUUID() } })).code, 'UNREADABLE_DOCUMENT');
  const listed = await f.call('own_work_list', { workspaceId: made.workspace.ref });
  const { olderOwnWork, damagedOwnWork } = await import('../dist/person-texts.js');
  for (const language of ['sv', 'en']) {
    assert.ok(listed.personTexts[language].includes(olderOwnWork[language]));
    assert.ok(listed.personTexts[language].includes(damagedOwnWork[language]));
  }
  assert.deepEqual(await readFile(oldPath), oldBytes); assert.deepEqual(await readFile(newPath), damagedBytes);
});

test('older-format guidance offers an AI save in both languages through shell declarations', async t => {
  const f = await logFixture(t); await f.initialise();
  const description = await f.describe();
  const texts = description.personTexts.codes.OLD_DOCUMENT_FORMAT;
  assert.ok(texts?.sv); assert.ok(texts?.en);
  assert.doesNotMatch(texts.sv, /spar-id/); assert.doesNotMatch(texts.en, /save ID/);
  assert.match(texts.sv, /be AI:n.*spara.*ny text/); assert.match(texts.en, /ask the AI.*save.*new text/);
});

for (const kind of ['create', 'commit']) for (const key of ['ps', 'parts']) for (const gap of ['\n', '# Fabricated comment\n'])
  test('unclosed ' + key + ' after ' + JSON.stringify(gap) + ' protects the ' + kind + ' history', async t => {
    const f = await logFixture(t); await f.initialise();
    const create = { operationId: randomUUID(), title: 'Fabricated interrupted header', text: 'Constructed retained passage.\n' };
    const saved = await f.call('own_work_create', create), path = join(f.root, saved.folder, saved.name);
    const request = kind === 'create' ? create : { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
      changes: { properties: { set: { title: 'Fabricated changed property' } } } };
    if (kind === 'commit') assert.equal((await f.call('own_work_commit', request)).state, 'confirmed');
    const original = await readFile(path, 'utf8'), metadata = frontmatter(Buffer.from(original));
    // Isolate each service-shaped key; the other is an ordinary scalar property.
    metadata[key === 'ps' ? 'parts' : 'ps'] = key === 'ps' ? 3 : 'påminnelse';
    const header = stringify(metadata, { lineWidth: 0 }).replace(key + ':\n', key + ':\n' + gap);
    const bytes = Buffer.from('---\n' + header + original.slice(original.indexOf('\n---\n') + 5));
    await writeFile(path, bytes);
    const recordPath = join(f.root, '_system/own-work', kind === 'create' ? 'created' : 'journal', request.operationId + '.json');
    const record = await readFile(recordPath);
    const retry = await f.call('own_work_' + kind, request);
    assert.equal(retry.code, 'UNREADABLE_DOCUMENT');
    assert.deepEqual(await readFile(recordPath), record);
    assert.deepEqual(await readFile(path), bytes);
  });
