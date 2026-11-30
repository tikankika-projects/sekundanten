import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { logFixture } from './log-fixture.mjs';
import { snapshotWithoutCallLog } from './helpers.mjs';
import { normaliseBlockText, hashBytes } from '../dist/own-work-document.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { registerOwnWorkTools } from '../dist/own-work-server.js';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { inspectStudyFolder } from '../dist/older-study-folder.js';
import { damagedOwnWork } from '../dist/person-texts.js';

const fixture = JSON.parse(await readFile(new URL('./fixtures/older-saved-texts.json', import.meta.url), 'utf8'));
const oldId = text => parse(text.split('---')[1]).sek.document_id;
const variants = [
  { ...fixture.single, body: '\nConstructed original passage.\n' },
  { ...fixture.multiple, body: '\n# Own work\n\nConstructed first passage: åäö 🍂.\n\nConstructed second passage.\n' },
  { ...fixture.crlf, body: '\n# Own work\n\nConstructed first passage: åäö 🍂.\n\nConstructed second passage.\n' },
  { ...fixture.multiple, name: 'Fabricated outside hand edit.md', bytes: fixture.multiple.bytes.replace('# Own work\n', '# Own work\n\nConstructed outside the old blocks.\n'), body: '\n# Own work\n\nConstructed outside the old blocks.\n\nConstructed first passage: åäö 🍂.\n\nConstructed second passage.\n' },
];
for (const row of variants) test(`older real-code fixture lists, reads and saves anew without any change to the old file: ${row.name}`, async t => {
  const f = await logFixture(t), made = await f.initialise(), path = join(f.root, 'Eget material', row.name);
  await writeFile(path, row.bytes);
  assert.equal(await inspectStudyFolder(f.root, 'before-new-save'), 'current');
  const before = await snapshotWithoutCallLog(f.root), metadata = await stat(path, { bigint: true });
  const listed = await f.call('own_work_list', { workspaceId: made.workspace.ref });
  const older = listed.documents.find(item => item.name === row.name);
  assert.equal(older.format, 'older'); assert.equal(older.editable, false);
  assert.equal(older.target.objectId, oldId(row.bytes)); assert.equal(older.revision ?? null, null);
  assert.match(listed.personTexts.en, /saved in an older version.*read it.*new text/);
  const reply = await f.call('own_work_read', { target: older.target });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  const document = reply.document;
  assert.equal(document.format, 'older'); assert.equal(document.editable, false); assert.equal(document.revision, null);
  assert.equal(document.origin, 'unknown'); assert.equal(document.stated, 'unknown'); assert.deepEqual(document.blocks, []);
  assert.equal(document.body, row.body); assert.doesNotMatch(JSON.stringify(document), /sek:block:|content_sha256|source_refs|last_operation_id/);
  assert.equal(Object.hasOwn(document.properties, 'sek'), false); assert.equal(Object.values(document.propertyEditable).every(value => value === false), true);
  assert.ok(reply.personTexts?.sv); assert.ok(reply.personTexts?.en);
  assert.doesNotThrow(() => normaliseBlockText(document.body));
  const operationId = randomUUID();
  const refused = await f.call('own_work_commit', { target: older.target, operationId, expectedRevision: hashBytes(row.bytes), changes: { properties: { set: { title: 'Constructed replacement' } } } });
  assert.equal(refused.code, 'OLD_DOCUMENT_FORMAT');
  assert.equal((await f.call('own_work_operation_recover', { target: older.target, operationId })).code, 'OLD_DOCUMENT_FORMAT');
  assert.deepEqual(await snapshotWithoutCallLog(f.root), before);
  assert.equal((await stat(path, { bigint: true })).mtimeNs, metadata.mtimeNs);
  const saved = await f.call('own_work_create', { operationId: randomUUID(), title: row.name.slice(0, -3), text: document.body });
  assert.equal(saved.state, 'confirmed', JSON.stringify(saved)); assert.notEqual(saved.name, row.name); assert.notEqual(saved.target.objectId, older.target.objectId);
  const record = JSON.parse(await readFile(join(f.root, '_system/own-work/created', saved.operationId + '.json')));
  assert.equal(record.format, 2);
  assert.equal(await inspectStudyFolder(f.root, 'after-new-save'), 'current');
  const current = (await f.call('own_work_read', { target: saved.target })).document;
  assert.equal(current.editable, true); assert.equal(current.blocks[0].text, document.body);
  const register = JSON.parse(await readFile(join(f.root, '_system/ps-register.json'), 'utf8'));
  assert.equal(register.some(row => row.id === older.target.objectId), false, 'The read-only older file has no register row');
  assert.deepEqual(await readFile(path), Buffer.from(row.bytes)); assert.equal((await stat(path, { bigint: true })).mtimeNs, metadata.mtimeNs);
});

test('an older header claiming authorship or sources cannot supply read evidence', async t => {
  const f = await logFixture(t), made = await f.initialise();
  const bytes = fixture.multiple.bytes.replaceAll('origin: "unknown"', 'origin: ai').replaceAll('basis: "user_edit_unproven"', 'basis: claimed_proof');
  await writeFile(join(f.root, 'Eget material', fixture.multiple.name), bytes);
  const target = { serviceId: 'sekundanten', workspaceId: made.workspace.ref.slice(10), objectId: oldId(bytes) };
  const read = await f.call('own_work_read', { target });
  assert.equal(read.ok, true); assert.equal(read.document.origin, 'unknown'); assert.equal(read.document.stated, 'unknown');
  assert.deepEqual(read.document.blocks, []); assert.doesNotMatch(JSON.stringify(read.document), /claimed_proof|source_refs|recordedOrigin/);
});

test('saving an older text anew uses the course and folder she chooses', async t => {
  const f = await logFixture(t), made = await f.initialise(), path = join(f.root, 'Eget material', fixture.single.name);
  await writeFile(path, fixture.single.bytes); const before = await stat(path, { bigint: true });
  const document = (await f.call('own_work_read', { target: { serviceId: 'sekundanten', workspaceId: made.workspace.ref.slice(10), objectId: oldId(fixture.single.bytes) } })).document;
  const request = { workspaceRef: made.workspace.ref, operationId: randomUUID(), name: 'Fabricated chosen course' };
  const question = await f.call('init_course', request), course = await f.call('init_course', { ...request, confirm: question.confirmation.token });
  assert.equal(course.ok, true);
  const location = { course: course.course.folder, folder: 'notes' };
  const saved = await f.call('own_work_create', { ...location, operationId: randomUUID(), title: 'Fabricated new course copy', text: document.body });
  assert.equal(saved.state, 'confirmed'); assert.equal(saved.folder, location.course + '/' + location.folder);
  assert.equal((await f.call('own_work_read', { ...location, target: saved.target })).document.blocks[0].text, document.body);
  assert.deepEqual(await readFile(path), Buffer.from(fixture.single.bytes)); assert.equal((await stat(path, { bigint: true })).mtimeNs, before.mtimeNs);
});

for (const kind of ['older', 'current']) test(`an older identity duplicated by another ${kind} file selects neither copy`, async t => {
  const f = await logFixture(t), made = await f.initialise(), bytes = fixture.single.bytes, id = oldId(bytes);
  const path = join(f.root, 'Eget material', fixture.single.name); await writeFile(path, bytes);
  let other;
  if (kind !== 'current') other = bytes;
  else {
    const saved = await f.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated current duplicate', text: 'Constructed current text.\n' });
    const created = join(f.root, saved.folder, saved.name); other = (await readFile(created, 'utf8')).replace(saved.target.objectId, id);
    await writeFile(created, other);
  }
  if (kind !== 'current') await writeFile(join(f.root, 'Eget material/Copy.md'), other);
  const before = await snapshotWithoutCallLog(f.root), target = { serviceId: 'sekundanten', workspaceId: made.workspace.ref.slice(10), objectId: id };
  const listed = await f.call('own_work_list', { workspaceId: made.workspace.ref });
  for (const document of listed.documents) { assert.equal(document.editable, false); assert.equal(Object.hasOwn(document, 'target'), false); }
  assert.equal((await f.call('own_work_read', { target })).code, 'DUPLICATE_IDENTITY');
  assert.deepEqual(await snapshotWithoutCallLog(f.root), before);
});

test('a damaged older copy cannot hide a readable older file with the same claimed id', async t => {
  const f = await logFixture(t), made = await f.initialise(), bytes = fixture.single.bytes;
  await writeFile(join(f.root, 'Eget material', fixture.single.name), bytes);
  await writeFile(join(f.root, 'Eget material/Fabricated damaged older copy.md'), bytes.replace('format: 1', 'format: 99'));
  const listed = await f.call('own_work_list', { workspaceId: made.workspace.ref });
  const good = listed.documents.find(row => row.name === fixture.single.name);
  assert.equal(good.target.objectId, oldId(bytes));
  assert.equal((await f.call('own_work_read', { target: good.target })).ok, true);
  const damaged = listed.documents.find(row => row.name === 'Fabricated damaged older copy.md');
  assert.equal(damaged.editable, false); assert.equal(Object.hasOwn(damaged, 'target'), false);
});

test('the shell reader renders only older visible text and declares saving anew on her request in both languages', async t => {
  const f = await logFixture(t), made = await f.initialise();
  await writeFile(join(f.root, 'Eget material', fixture.single.name), fixture.single.bytes);
  const store = await OwnWorkStore.connectFolder(f.root, 'Eget material', made.workspace.ref);
  const identity = { name: 'fabricated-older-reader', version: '1', build: 'a'.repeat(64) }, server = new McpServer(identity);
  registerOwnWorkTools(server, identity, async () => store, 'learner', 'folder', randomUUID(), 'shell');
  const client = new Client({ name: 'fabricated', version: '1' }), [left, right] = InMemoryTransport.createLinkedPair();
  t.after(async () => { await client.close(); await server.close(); });
  await server.connect(right); await client.connect(left);
  const description = (await client.listTools()).tools.find(tool => tool.name === 'own_work_read').description;
  assert.match(description, /äldre text.*endast när personen ber/); assert.match(description, /older text.*only when the person asks/);
  const before = await snapshotWithoutCallLog(f.root);
  const reply = (await client.callTool({ name: 'own_work_read', arguments: { target: { serviceId: 'sekundanten', workspaceId: made.workspace.ref.slice(10), objectId: oldId(fixture.single.bytes) } } })).structuredContent;
  assert.equal(reply.ok, true); assert.equal(reply.format, 'markdown'); assert.equal(reply.document.body, variants[0].body);
  assert.equal(reply.document.content, variants[0].body); assert.equal(reply.personView.document.field, '/document/body');
  assert.ok(reply.personTexts.sv); assert.ok(reply.personTexts.en);
  assert.deepEqual(await snapshotWithoutCallLog(f.root), before);
});

for (const damage of ['malformed mapping', 'alias']) test(`an unreadable older file remains damaged and untouched: ${damage}`, async t => {
  const f = await logFixture(t), made = await f.initialise();
  const bytes = damage === 'malformed mapping' ? fixture.single.bytes.replace('format: 1', 'format: 99') : fixture.single.bytes.replace('title:', 'alias: &a [*a]\ntitle:');
  await writeFile(join(f.root, 'Eget material/Fabricated damaged older.md'), bytes);
  const before = await snapshotWithoutCallLog(f.root), listed = await f.call('own_work_list', { workspaceId: made.workspace.ref });
  assert.equal(Object.hasOwn(listed.documents[0], 'target'), false); assert.equal(listed.documents[0].editable, false);
  assert.deepEqual(listed.personTexts, damagedOwnWork);
  assert.doesNotMatch(listed.personTexts.en, /You can read it/);
  const refused = await f.call('own_work_read', { target: { serviceId: 'sekundanten', workspaceId: made.workspace.ref.slice(10), objectId: oldId(fixture.single.bytes) } });
  assert.equal(refused.ok, false); assert.equal(refused.code, 'UNREADABLE_DOCUMENT');
  assert.deepEqual(refused.personTexts, damagedOwnWork);
  assert.deepEqual(await snapshotWithoutCallLog(f.root), before);
});

for (const phase of ['confirmed', 'after_prepared', 'after_published']) test(`a damaged duplicate cannot block a good file or its ${phase} operation`, async t => {
  const f = await logFixture(t), made = await f.initialise();
  const saved = await f.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated reachable file', text: 'Constructed original text.\n' });
  const path = join(f.root, saved.folder, saved.name), request = { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
    changes: { properties: { set: { title: 'Fabricated edited title' } } } };
  const original = OwnWorkStore.prototype.commit;
  let first;
  OwnWorkStore.prototype.commit = async function(input, ...args) {
    const fault = this.fault;
    if (input.operationId === request.operationId && phase !== 'confirmed') this.fault = point => { if (point === phase) throw Error('Fabricated interrupted commit'); };
    try { return await original.call(this, input, ...args); } finally { this.fault = fault; }
  };
  try { first = await f.call('own_work_commit', request); } finally { OwnWorkStore.prototype.commit = original; }
  assert.equal(phase === 'confirmed' ? first.state : first.effect, phase === 'confirmed' ? 'confirmed' : 'unknown');
  const good = await readFile(path), damaged = good.toString().replace('metadata: 1', 'metadata: 99'), copy = join(f.root, saved.folder, 'Fabricated damaged copy.md');
  assert.notEqual(damaged, good.toString()); await writeFile(copy, damaged);
  const read = await f.call('own_work_read', { target: saved.target });
  const replay = await f.call('own_work_commit', request);
  const recovered = await f.call('own_work_operation_recover', { target: saved.target, operationId: request.operationId });
  t.diagnostic(JSON.stringify({ phase, read: read.ok, replay: replay.state ?? replay.code, recovery: recovered.state ?? recovered.code, recoveryCode: recovered.code ?? null }));
  assert.equal(read.ok, true, JSON.stringify(read));
  assert.equal(replay.state, phase === 'confirmed' ? 'confirmed' : 'unknown', JSON.stringify(replay));
  assert.equal(recovered.state, phase === 'after_prepared' ? 'refused' : 'confirmed', JSON.stringify(recovered));
  if (phase === 'after_prepared') assert.equal(recovered.code, 'NOT_SAVED');
  if (phase === 'confirmed') { assert.deepEqual(replay.receipt, first.receipt); assert.deepEqual(recovered.receipt, first.receipt); }
  const listed = await f.call('own_work_list', { workspaceId: made.workspace.ref });
  assert.equal(listed.documents.find(row => row.name === saved.name).editable, true);
  const damagedRow = listed.documents.find(row => row.name === 'Fabricated damaged copy.md');
  assert.equal(damagedRow.editable, false); assert.equal(Object.hasOwn(damagedRow, 'target'), false);
  assert.deepEqual(await readFile(path), good); assert.equal(await readFile(copy, 'utf8'), damaged);
});

for (const placement of ['fenced lines', 'inline', 'unrecognised token']) test(`older reading preserves unrelated marker-shaped ${placement} and an ordinary fresh save refuses them plainly`, async t => {
  const f = await logFixture(t), made = await f.initialise(), unrelated = randomUUID();
  const known = parse(fixture.single.bytes.split('---')[1]).sek.blocks[0].id;
  const example = placement === 'fenced lines'
    ? `\n\`\`\`html\n<!-- sek:block:${unrelated}:start -->\nConstructed marker example.\n<!-- sek:block:${unrelated}:end -->\n\`\`\`\n`
    : placement === 'inline' ? `Constructed inline <!-- sek:block:${unrelated}:start --> example.\n` : `<!-- sek:block:${known}:broken -->\n`;
  const bytes = fixture.single.bytes.replace('Constructed original passage.\n', 'Constructed original passage.\n' + example);
  const path = join(f.root, 'Eget material', fixture.single.name); await writeFile(path, bytes);
  const before = await stat(path, { bigint: true }), target = { serviceId: 'sekundanten', workspaceId: made.workspace.ref.slice(10), objectId: oldId(bytes) };
  const reply = await f.call('own_work_read', { target });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  assert.equal(reply.document.body, bytes.slice(bytes.indexOf('\n---\n') + 5), 'The changed block and every authored marker line remain in the read text');
  for (const delimiter of ['start', 'end']) assert.equal(reply.document.body.includes(`<!-- sek:block:${known}:${delimiter} -->`), true, 'The mismatching block hash preserves its delimiters too');
  const saved = await f.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated retained marker example', text: reply.document.body });
  assert.equal(saved.ok, false); assert.equal(saved.code, 'INVALID_BLOCK_TEXT');
  assert.ok(saved.personTexts?.sv); assert.ok(saved.personTexts?.en); assert.equal(saved.receipt, undefined);
  assert.deepEqual(await readFile(path), Buffer.from(bytes)); assert.equal((await stat(path, { bigint: true })).mtimeNs, before.mtimeNs);
  assert.deepEqual((await f.call('own_work_list', { workspaceId: made.workspace.ref })).documents.map(row => row.name), [fixture.single.name]);
});

for (const shape of ['repeat inside', 'repeat outside', 'unpaired start', 'unpaired end', 'end before start', 'nested', 'crossing', 'one broken id']) test(`older delimiters retain every ambiguous line: ${shape}`, async t => {
  const f = await logFixture(t), made = await f.initialise(), multi = ['nested', 'crossing', 'one broken id'].includes(shape);
  const source = multi ? fixture.multiple.bytes : fixture.single.bytes, header = source.slice(0, source.indexOf('\n---\n') + 5);
  const ids = parse(header.split('---')[1]).sek.blocks.map(row => row.id), marker = (id, kind) => `<!-- sek:block:${id}:${kind} -->\n`;
  const start = marker(ids[0], 'start'), end = marker(ids[0], 'end'), secondStart = marker(ids[1], 'start'), secondEnd = marker(ids[1], 'end');
  const example = '```html\n' + start + 'Constructed example.\n' + end + '```\n';
  const bodies = {
    'repeat inside': '\n' + start + 'Constructed original.\n' + example + end,
    'repeat outside': '\n' + start + 'Constructed original.\n' + end + example,
    'unpaired start': '\n' + start + 'Constructed original.\n',
    'unpaired end': '\nConstructed original.\n' + end,
    'end before start': '\n' + end + 'Constructed original.\n' + start,
    nested: '\n' + start + 'Constructed first.\n' + secondStart + 'Constructed second passage.\n' + secondEnd + end,
    crossing: '\n' + start + 'Constructed first.\n' + secondStart + 'Constructed second passage.\n' + end + secondEnd,
    'one broken id': '\n' + start + 'Constructed first.\n\n' + secondStart + 'Constructed second passage.\n' + secondEnd,
  };
  const body = bodies[shape], bytes = header + body, path = join(f.root, 'Eget material/Fabricated ambiguous delimiters.md');
  await writeFile(path, bytes); const before = await stat(path, { bigint: true });
  const read = await f.call('own_work_read', { target: { serviceId: 'sekundanten', workspaceId: made.workspace.ref.slice(10), objectId: oldId(bytes) } });
  assert.equal(read.ok, true, JSON.stringify(read));
  const expected = shape === 'one broken id' ? '\n' + start + 'Constructed first.\n\nConstructed second passage.\n' : body;
  assert.equal(read.document.body, expected, 'Ambiguous delimiters remain; an independent single pair is still omitted');
  const saved = await f.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated ambiguity copy', text: read.document.body });
  assert.equal(saved.ok, false); assert.equal(saved.code, 'INVALID_BLOCK_TEXT'); assert.ok(saved.personTexts?.sv); assert.ok(saved.personTexts?.en);
  assert.deepEqual(await readFile(path), Buffer.from(bytes)); assert.equal((await stat(path, { bigint: true })).mtimeNs, before.mtimeNs);
});

for (const kind of ['sole authored pair', 'inside hand edit']) test(`older stored-byte hash protects ${kind} without losing any line`, async t => {
  const f = await logFixture(t), made = await f.initialise(), source = fixture.single.bytes, header = source.slice(0, source.indexOf('\n---\n') + 5);
  const id = parse(header.split('---')[1]).sek.blocks[0].id, start = `<!-- sek:block:${id}:start -->\n`, end = `<!-- sek:block:${id}:end -->\n`;
  const body = kind === 'sole authored pair' ? '\nConstructed original passage.\n\n```html\n' + start + 'Constructed authored example.\n' + end + '```\n'
    : '\n' + start + 'Constructed hand-edited passage.\n' + end;
  const path = join(f.root, 'Eget material/Fabricated hash-protected older.md'), bytes = header + body;
  await writeFile(path, bytes); const before = await stat(path, { bigint: true });
  const read = await f.call('own_work_read', { target: { serviceId: 'sekundanten', workspaceId: made.workspace.ref.slice(10), objectId: oldId(bytes) } });
  assert.equal(read.ok, true);
  const saved = await f.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated unchanged marker body', text: read.document.body });
  assert.equal(read.document.body, body, 'A mismatching old hash cannot erase even one delimiter line');
  assert.equal(saved.ok, false); assert.equal(saved.code, 'INVALID_BLOCK_TEXT');
  assert.match(saved.personTexts.en, /Nothing has been saved\. Send the text itself without the markers/);
  assert.match(saved.personTexts.sv, /Inget har sparats\. Skicka själva texten utan markeringarna/);
  if (kind === 'inside hand edit') {
    const cleaned = '\nConstructed hand-edited passage.\n';
    const anew = await f.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated hand edit saved anew', text: cleaned });
    assert.equal(anew.state, 'confirmed');
    assert.equal((await f.call('own_work_read', { target: anew.target })).document.blocks[0].text, cleaned);
  }
  assert.deepEqual(await readFile(path), Buffer.from(bytes)); assert.equal((await stat(path, { bigint: true })).mtimeNs, before.mtimeNs);
});
