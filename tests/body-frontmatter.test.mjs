import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { logFixture } from './log-fixture.mjs';
import { snapshotWithoutCallLog } from './helpers.mjs';

const frontmatter = '---\ncourse: Fabricated course\nset: Fabricated set\nchanged: 2026-01-01\n---';
const create = extra => ({ operationId: randomUUID(), title: 'Fabricated summary', text: 'Fabricated passage.', ...extra });

for (const tool of ['own_work_create', 'own_work_commit']) test(`${tool} refuses leading front matter in every supplied part before writing`, async t => {
  const f = await logFixture(t); await f.initialise();
  const saved = await f.call('own_work_create', create());
  const document = (await f.call('own_work_read', { target: saved.target })).document;
  const before = await snapshotWithoutCallLog(f.root);
  for (const text of [frontmatter, '\n \t\n' + frontmatter + '\nFabricated body.', frontmatter.replaceAll('\n', '\r\n')]) {
    for (const content of [{ text }, { text: 'Fabricated first part.', moreParts: [{ text }] }]) {
      const request = tool === 'own_work_create' ? create(content) : {
        target: saved.target, operationId: randomUUID(), expectedRevision: document.revision,
        changes: { blocks: [{ id: document.blocks[0].id, ...content }], properties: { set: { title: 'Refused property change' } } },
      };
      const reply = await f.call(tool, request);
      assert.equal(reply.code, 'BODY_FRONTMATTER_REFUSED', JSON.stringify(reply));
      assert.equal(reply.ok, false); assert.equal(reply.effect, 'none');
      assert.match(reply.personTexts.sv, /vanliga rader/);
      assert.match(reply.personTexts.en, /ordinary lines/);
      for (const text of Object.values(reply.personTexts)) assert.doesNotMatch(text, /YAML|metadatafält|front matter/);
      assert.deepEqual(await snapshotWithoutCallLog(f.root), before);
    }
  }
});

test('ordinary metadata lines, later thematic breaks and unclosed delimiters retain their text on create and commit', async t => {
  const f = await logFixture(t); await f.initialise();
  for (const text of ['course: Fabricated course\nchanged: 2026-01-01', 'Fabricated opening.\n\n' + frontmatter, '---\nFabricated unclosed passage.',
    '---\n\nA fabricated paragraph.\n\n---\n\nAnother paragraph.',
    '---\nIntro.\n\n## Part two\n---\nMore.',
    '---\n- A fabricated list item\n---', '---\n{}\n---', '---\n# A fabricated heading\n---']) {
    const saved = await f.call('own_work_create', create({ text }));
    assert.equal(saved.state, 'confirmed', JSON.stringify(saved));
    const document = (await f.call('own_work_read', { target: saved.target })).document;
    assert.equal(document.blocks[0].text, text + '\n');
    const changed = text + '\nFabricated addition.';
    const reply = await f.call('own_work_commit', { target: saved.target, operationId: randomUUID(), expectedRevision: document.revision,
      changes: { blocks: [{ id: document.blocks[0].id, text: changed }] } });
    assert.equal(reply.state, 'confirmed', JSON.stringify(reply));
    assert.equal((await f.call('own_work_read', { target: saved.target })).document.blocks[0].text, changed + '\n');
  }
});

test('a repeated title cannot conceal front matter when creation removes that title', async t => {
  const f = await logFixture(t); await f.initialise();
  const before = await snapshotWithoutCallLog(f.root);
  const reply = await f.call('own_work_create', create({ text: '# Fabricated summary\n\n' + frontmatter }));
  assert.equal(reply.code, 'BODY_FRONTMATTER_REFUSED');
  assert.deepEqual(await snapshotWithoutCallLog(f.root), before);
});

test('an existing saved body with front matter stays readable and permits a property-only edit', async t => {
  const f = await logFixture(t); await f.initialise();
  const saved = await f.call('own_work_create', create());
  const path = join(f.root, saved.folder, saved.name);
  const old = (await readFile(path, 'utf8')).replace('Fabricated passage.\n', frontmatter + '\n');
  await writeFile(path, old);
  const document = (await f.call('own_work_read', { target: saved.target })).document;
  assert.equal(document.blocks[0].text, frontmatter + '\n');
  const reply = await f.call('own_work_commit', { target: saved.target, operationId: randomUUID(), expectedRevision: document.revision,
    changes: { properties: { set: { title: 'Fabricated older summary' } } } });
  assert.equal(reply.state, 'confirmed', JSON.stringify(reply));
  assert.ok((await readFile(path, 'utf8')).endsWith(frontmatter + '\n'));
});
