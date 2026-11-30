import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { logFixture } from './log-fixture.mjs';
import { rows } from './helpers.mjs';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { eventLineSchema, changeLine } from '../dist/workspace-logs.js';

const shapedId = '12345678-1234-1234-1234-123456789012';
const eventRows = root => rows(join(root, '_system/logs/events.jsonl'));
const imported = extra => ({ operationId: randomUUID(), under: workspaceReadRef('Osorterat'), name: 'Fixture.txt', mediaType: 'text/plain', content: Buffer.from('Fabricated text.').toString('base64'), ...extra });

for (const operationId of [shapedId, randomUUID()]) test(`accepted UUID class remains readable and writes event lines: ${operationId}`, async t => {
  const f = await logFixture(t); await f.initialise();
  const request = imported({ operationId });
  const saved = await f.call('material_add_sek', request); assert.equal(saved.ok, true);
  assert.equal((await f.call('workspace_tree_sek', { under: request.under })).ok, true);
  assert.equal((await f.call('file_read_sek', { ref: saved.receipt.ref })).content, 'Fabricated text.');
  assert.equal((await f.call('material_add_sek', imported())).ok, true);
  assert.equal((await f.call('own_work_create', { operationId, title: 'Fixture', text: 'Fabricated own text.' })).state, 'confirmed');
  for (const route of ['material_add_sek', 'own_work_create']) {
    const lines = (await eventRows(f.root)).filter(row => row.route === route && row.operationId === operationId);
    assert.equal(lines.length, 1); assert.equal(lines[0].eventRef, operationId);
  }
  const context = { workspaceRef: saved.receipt.workspace, operationId };
  const question = await f.call('init_context_sek', context);
  assert.equal((await f.call('init_context_sek', { ...context, confirm: question.confirmation.token })).ok, true);
  assert.equal((await eventRows(f.root)).find(row => row.route === 'init_context_sek').operationId, operationId);
  const course = { ...context, name: 'Fixture course' };
  const proposal = await f.call('init_course', course);
  assert.equal((await f.call('init_course', { ...course, confirm: proposal.confirmation.token })).ok, true);
  assert.equal((await eventRows(join(f.root, 'kurser/Fixture course')))[0].operationId, operationId);
});

for (const [name, mediaType] of [['notes.md', 'text/plain'], ['x.txt', 'text/markdown'], ['Anteckning', 'text/plain']]) test(`imported text reads as text: ${name} / ${mediaType}`, async t => {
  const f = await logFixture(t); await f.initialise();
  const saved = await f.call('material_add_sek', imported({ name, mediaType }));
  const read = await f.call('file_read_sek', { ref: saved.receipt.ref });
  assert.equal(read.encoding, 'utf-8'); assert.equal(read.content, 'Fabricated text.'); assert.equal(read.inert, undefined);
});

test('unresolved creation gives the fixed question and no new save', async t => {
  const f = await logFixture(t), made = await f.initialise();
  const request = { operationId: randomUUID(), title: 'Fixture', text: 'Fabricated own text.' };
  const store = await OwnWorkStore.connectFolder(f.root, 'Eget material', made.workspace.ref, phase => { if (phase === 'after_create_prepared') throw Error('Fabricated interruption'); });
  await assert.rejects(store.create(request, 'learner'));
  const record = JSON.parse(await readFile(join(f.root, '_system/own-work/created', request.operationId + '.json')));
  await writeFile(join(f.root, 'Eget material', record.name), 'Fabricated conflicting text.');
  const reply = await f.call('own_work_create', request);
  assert.equal(reply.code, 'UNRESOLVED_OPERATION');
  assert.match(reply.personTexts.en, /changed|taken/); assert.match(reply.personTexts.en, /Nothing more has been saved/);
  assert.match(reply.personTexts.sv, /nytt namn/);
});

test('event identities all use the accepted hex UUID shape', () => {
  const row = changeLine({ eventRef: shapedId, ref: shapedId, unitRef: shapedId, operationId: shapedId, kind: 'create', revision: 'a'.repeat(64), path: 'Fixture.md', route: 'own_work_create' });
  assert.equal(eventLineSchema.safeParse(row).success, true);
});

test('accepted UUID setup operations retain their IDs alongside generated event identities', async t => {
  const f = await logFixture(t), made = await f.initialise();
  const request = { workspaceRef: made.workspace.ref, operationId: '7a98961a-d6e8-516c-9b0c-78c03d36124d' };
  const context = await f.call('init_context_sek', request);
  assert.equal((await f.call('init_context_sek', { ...request, confirm: context.confirmation.token })).ok, true);
  const courseRequest = { ...request, name: 'Fixture course' };
  const course = await f.call('init_course', courseRequest);
  assert.equal((await f.call('init_course', { ...courseRequest, confirm: course.confirmation.token })).ok, true);
  for (const [root, route] of [[f.root, 'init_context_sek'], [join(f.root, 'kurser/Fixture course'), 'init_course']]) {
    const lines = (await eventRows(root)).filter(row => row.route === route);
    assert.equal(lines.length, 1); assert.equal(lines[0].operationId, request.operationId);
    assert.match(lines[0].eventRef, /^[0-9a-f-]{36}$/);
  }
});
