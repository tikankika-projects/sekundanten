import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { stringify } from 'yaml';
import * as own from '../dist/own-work-document.js';
import { ownWorkCreateAction } from '../dist/shell-declarations.js';
import { validBlock, BLOCK_FIELDS } from '../vendor/ps-metadata-001/metadata.mjs';
import { logFixture } from './log-fixture.mjs';
import { snapshotWithoutCallLog } from './helpers.mjs';

const parts = [
  { text: '# Fabricated split\nLearner passage.\n', stated: 'learner', sources: ['Fabricated learner note'] },
  { text: 'AI passage, first paragraph.\n\nAI passage, second paragraph.\n', stated: 'ai', sources: ['Retained old source'] },
  { text: 'Source passage.\n', stated: 'source', sources: ['---', ': ', '#', '"quote"', '<!-- sek:block:', 'Källa åäö 🍂'] },
];
const content = rows => ({ ...rows[0], ...(rows.length > 1 ? { moreParts: rows.slice(1) } : {}) });
const create = fields => ({ operationId: randomUUID(), title: 'Fabricated split', ...fields });

test('splitting patches first-row values without losing their inline collection comments', async t => {
  const f = await logFixture(t); await f.initialise();
  const saved = await f.call('own_work_create', create({ text: 'Constructed original.\n' }));
  const path = join(f.root, saved.folder, saved.name);
  const original = (await readFile(path, 'utf8')).replace('sources: []', 'sources: [] # Keep the fabricated source comment');
  await writeFile(path, original);
  const document = (await f.call('own_work_read', { target: saved.target })).document;
  const result = await f.call('own_work_commit', { target: saved.target, operationId: randomUUID(), expectedRevision: document.revision,
    changes: { blocks: [{ id: document.blocks[0].id, text: 'Constructed first replacement.\n', sources: ['Constructed new reference'],
      moreParts: [{ text: 'Constructed following replacement.\n' }] }] } });
  assert.equal(result.state, 'confirmed', JSON.stringify(result));
  const after = await readFile(path, 'utf8');
  assert.match(after, /sources: \["Constructed new reference"\] # Keep the fabricated source comment\n/);
  assert.equal(after.split('Keep the fabricated source comment').length, 2);
  const read = (await f.call('own_work_read', { target: saved.target })).document;
  assert.deepEqual(read.blocks.map(row => row.text), ['Constructed first replacement.\n', 'Constructed following replacement.\n']);
});
const file = (f, saved) => join(f.root, saved.folder, saved.name);
const read = async (f, saved) => (await f.call('own_work_read', { target: saved.target })).document;
const split = (saved, current, index, rows) => ({ target: saved.target, operationId: randomUUID(), expectedRevision: current.revision,
  changes: { blocks: [{ id: current.blocks[index].id, ...content(rows) }] } });

test('creation stores several runs while keeping whole-writer paragraphs in one run', async t => {
  const f = await logFixture(t); await f.initialise();
  const request = create(content(parts)), saved = await f.call('own_work_create', request);
  assert.equal(saved.state, 'confirmed', JSON.stringify(saved));
  const bytes = await readFile(file(f, saved)), document = new own.OwnDocument(bytes), current = await read(f, saved);
  const expected = parts.map((row, index) => index ? row.text : 'Learner passage.\n');
  assert.deepEqual(current.blocks.map(block => block.text), expected);
  assert.deepEqual(current.blocks.map(block => block.stated), ['learner', 'ai', 'source']);
  assert.ok(current.blocks.every(block => block.origin === 'unknown' && block.editable));
  assert.ok(document.blocks.every(block => !block.diagnostics.length));
  assert.deepEqual(current.blocks[2].diagnostics, ['source_binding_unverified']);
  assert.equal(current.blocks.length, 3); assert.equal(current.body, '\n# Fabricated split\n\n' + expected.join('\n'));
  assert.equal(bytes.toString().split('# Fabricated split\n').length, 2);
  assert.match(document.front, /^parts:\n  - id:/m); assert.doesNotMatch(document.front, /^parts:\s*\[/m);
  assert.equal(validBlock(document.metadata).valid, true); assert.deepEqual(Object.keys(document.metadata).sort(), [...BLOCK_FIELDS].sort());
  for (const [index, row] of document.parts.entries()) {
    assert.equal(row.bytes, Buffer.byteLength(expected[index])); assert.equal(row.sha256, own.hashBytes(expected[index]));
    assert.equal(row.basis, 'own_work_create'); assert.deepEqual(row.sources, parts[index].sources);
  }
  assert.deepEqual((await f.call('own_work_create', request)).receipt, saved.receipt);
  assert.deepEqual(await readFile(file(f, saved)), bytes);
  assert.equal((await f.call('own_work_create', { ...request, text: 'Different retry.\n' })).code, 'OPERATION_CONFLICT');
});

test('splitting preserves first identity, old first-row sources, block layout and every other body byte', async t => {
  const f = await logFixture(t); await f.initialise();
  const saved = await f.call('own_work_create', create(content(parts))); assert.equal(saved.state, 'confirmed', JSON.stringify(saved));
  const path = file(f, saved), canonical = new own.OwnDocument(await readFile(path));
  const decoratedFront = canonical.text.slice(0, canonical.bodyOffset)
    .replace('sha256: ' + canonical.parts[0].sha256, 'sha256: ' + canonical.parts[0].sha256 + ' # Keep neighbour spelling')
    .replace('stated: source', 'stated: "source" # Keep neighbour style')
    .replace('  - id: ' + canonical.parts[1].id, '  # Keep boundary comment\n  - id: ' + canonical.parts[1].id)
    .replace('id: ' + canonical.parts[1].id + '\n', 'id: ' + canonical.parts[1].id + '\n    retained: 9007199254740993 # Keep selected metadata\n')
    .replace('- Retained old source', '- Retained old source # Keep selected source note');
  const bytes = Buffer.from(decoratedFront +
    canonical.text.slice(canonical.bodyOffset).replace('# Fabricated split\n\n', '# Fabricated split\n\nUntracked opening.\n\n') + '\nUntracked ending.\n');
  await writeFile(path, bytes);
  const before = new own.OwnDocument(bytes), current = await read(f, saved), range = before.ranges.get(current.blocks[1].id);
  const rows = [{ text: 'First chosen passage.\n', stated: 'learner' }, { text: 'Second chosen passage.\n', stated: 'ai' }, { text: 'Third chosen passage.\n' }];
  const request = split(saved, current, 1, rows), committed = await f.call('own_work_commit', request);
  assert.equal(committed.state, 'confirmed', JSON.stringify(committed));
  const afterBytes = await readFile(path), after = new own.OwnDocument(afterBytes), reply = await read(f, saved);
  assert.equal(after.text.slice(after.bodyOffset), before.text.slice(before.bodyOffset, range[0]) + rows.map(row => row.text).join('\n') + before.text.slice(range[1]));
  assert.equal(after.parts[1].id, before.parts[1].id); assert.equal(new Set(after.parts.map(row => row.id)).size, 5);
  assert.deepEqual(after.parts[0], before.parts[0]); assert.deepEqual(after.parts[4], before.parts[2]);
  assert.ok(after.front.includes('sha256: ' + canonical.parts[0].sha256 + ' # Keep neighbour spelling'));
  assert.ok(after.front.includes('stated: "source" # Keep neighbour style'));
  assert.ok(after.front.includes('retained: 9007199254740993 # Keep selected metadata'));
  assert.ok(after.front.includes('Retained old source # Keep selected source note'));
  assert.equal(after.front.split('Keep boundary comment').length, 2);
  assert.deepEqual(after.parts.slice(1, 4).map(row => row.sources), [before.parts[1].sources, [], []]);
  assert.deepEqual(after.parts.slice(1, 4).map(row => row.basis), ['own_work_commit', 'own_work_commit', 'user_edit_unproven']);
  assert.deepEqual(reply.blocks.slice(1, 4).map(row => row.stated), ['learner', 'ai', 'unknown']);
  assert.ok(reply.blocks.slice(0, 4).every(row => !row.diagnostics.length));
  assert.deepEqual(reply.blocks[4], current.blocks[2]); assert.equal(after.metadata.origin, 'unknown');
  assert.equal(after.metadata.id, before.metadata.id); assert.equal(after.metadata.created, before.metadata.created);
  assert.equal(after.metadata.operation, request.operationId); assert.equal(validBlock(after.metadata).valid, true);
  assert.match(after.front, /^  - id:.*\n    sha256:.*\n    bytes:/m); assert.doesNotMatch(after.front, /^parts:\s*\[|^\s*-\s*\{/m);
  assert.deepEqual((await f.call('own_work_commit', request)).receipt, committed.receipt);
  assert.deepEqual((await f.call('own_work_operation_recover', { target: saved.target, operationId: request.operationId })).receipt, committed.receipt);
  assert.deepEqual(await readFile(path), afterBytes);
  const retry = structuredClone(request); retry.changes.blocks[0].moreParts[0].text = 'Different retry.\n';
  assert.equal((await f.call('own_work_commit', retry)).code, 'OPERATION_CONFLICT'); assert.deepEqual(await readFile(path), afterBytes);
});

for (const kind of ['create', 'commit']) test(kind + ' rejects invalid following-run rows before a write', async t => {
  const f = await logFixture(t); await f.initialise();
  const saved = await f.call('own_work_create', create({ text: 'Original retained text.\n' })), current = await read(f, saved);
  const before = await snapshotWithoutCallLog(f.root), row = { text: 'Fabricated part.\n' };
  for (const fields of [{ moreParts: [] }, { moreParts: Array(100).fill(row) }, { moreParts: [{}] },
    { moreParts: [{ ...row, id: randomUUID() }] }, { moreParts: [{ ...row, stated: 'teacher' }] }, { moreParts: [{ ...row, sources: [''] }] }]) {
    const request = kind === 'create' ? create({ text: 'Required first text.\n', ...fields }) : { target: saved.target, operationId: randomUUID(), expectedRevision: current.revision,
      changes: { blocks: [{ id: current.blocks[0].id, text: current.blocks[0].text, ...fields }] } };
    const reply = await f.call('own_work_' + kind, request);
    assert.equal(reply?.code, 'INVALID_PART_STATEMENT', JSON.stringify(reply)); assert.equal(reply.effect, 'none');
    assert.ok(reply.personTexts?.sv); assert.ok(reply.personTexts?.en); assert.deepEqual(await snapshotWithoutCallLog(f.root), before);
  }
});

test('combined text and total row limits refuse plainly without losing a document', async t => {
  const f = await logFixture(t); await f.initialise();
  const large = [{ text: 'a'.repeat(150000) }, { text: 'b'.repeat(150000) }];
  const refused = await f.call('own_work_create', create(content(large)));
  assert.equal(refused.code, 'DOCUMENT_TOO_LARGE'); assert.equal(refused.effect, 'none'); assert.ok(refused.personTexts?.en);
  assert.deepEqual(await readdir(join(f.root, 'Eget material')), []);
  const saved = await f.call('own_work_create', create(content(Array.from({ length: 100 }, (_, index) => ({ text: 'Fabricated ' + index + '.\n' })))));
  assert.equal(saved.state, 'confirmed', JSON.stringify(saved));
  const bytes = await readFile(file(f, saved)), current = await read(f, saved);
  const overflow = await f.call('own_work_commit', split(saved, current, 0, [{ text: 'First.\n' }, { text: 'Second.\n' }]));
  assert.equal(overflow.code, 'INVALID_PART_STATEMENT'); assert.deepEqual(await readFile(file(f, saved)), bytes);
  const small = await f.call('own_work_create', create({ text: 'Retained small document.\n' })), smallCurrent = await read(f, small), smallBytes = await readFile(file(f, small));
  const tooLarge = await f.call('own_work_commit', split(small, smallCurrent, 0, large));
  assert.equal(tooLarge.code, 'DOCUMENT_TOO_LARGE'); assert.deepEqual(await readFile(file(f, small)), smallBytes);
});

test('a hand-edited flow list cannot be split or silently reformatted', async t => {
  const f = await logFixture(t); await f.initialise();
  const saved = await f.call('own_work_create', create({ text: 'Retained plain passage.\n' })), original = new own.OwnDocument(await readFile(file(f, saved)));
  const bytes = Buffer.from('---\n' + stringify({ title: 'Fabricated split', ps: original.metadata }) +
    'parts: ' + JSON.stringify(original.parts) + '\n---\n' + original.text.slice(original.bodyOffset));
  await writeFile(file(f, saved), bytes);
  const current = await read(f, saved), reply = await f.call('own_work_commit', split(saved, current, 0, [{ text: 'First.\n' }, { text: 'Second.\n' }]));
  assert.equal(reply.code, 'AMBIGUOUS_PATCH'); assert.deepEqual(await readFile(file(f, saved)), bytes);
});

test('a split retains the existing block-list indentation', async t => {
  const f = await logFixture(t); await f.initialise();
  const saved = await f.call('own_work_create', create({ text: 'Retained passage.\n' })), original = new own.OwnDocument(await readFile(file(f, saved)));
  const rows = stringify(original.parts).split('\n').slice(0, -1).map(line => '    ' + line).join('\n') + '\n';
  const bytes = Buffer.from('---\n' + stringify({ title: 'Fabricated split', ps: original.metadata }) + 'parts:\n' + rows + '---\n' + original.text.slice(original.bodyOffset));
  await writeFile(file(f, saved), bytes);
  const current = await read(f, saved), reply = await f.call('own_work_commit', split(saved, current, 0, [{ text: 'First.\n' }, { text: 'Second.\n' }]));
  assert.equal(reply.state, 'confirmed');
  const after = new own.OwnDocument(await readFile(file(f, saved)));
  assert.match(after.front, /^parts:\n    - id:.*\n      sha256:/m);
  assert.deepEqual(after.blocks.map(row => row.text), ['First.\n', 'Second.\n']);
});

test('shell and AI tool forms stay identical and retain every previously required field', async t => {
  const f = await logFixture(t); await f.initialise();
  const tools = (await f.sdk.listTools()).tools, scope = (await f.describe()).scopes.find(scope => scope.ref === 'scope:workspace');
  for (const name of ['own_work_create', 'own_work_commit']) {
    const tool = tools.find(tool => tool.name === name), operation = scope.operations.find(operation => operation.tool === name);
    assert.deepEqual(operation.inputSchema, tool.inputSchema);
    assert.deepEqual(tool.inputSchema.required, name === 'own_work_create' ? ['operationId', 'title', 'text'] : ['target', 'operationId', 'expectedRevision', 'changes']);
    if (name === 'own_work_create') assert.deepEqual(ownWorkCreateAction.inputSchema, tool.inputSchema);
    else assert.deepEqual(tool.inputSchema.properties.target.required, ['serviceId', 'workspaceId', 'objectId']);
    const row = name === 'own_work_create' ? tool.inputSchema : tool.inputSchema.properties.changes.properties.blocks.items;
    if (name === 'own_work_commit') assert.deepEqual(row.required, ['id', 'text']);
    assert.ok(row.required.includes('text')); assert.equal(Object.hasOwn(row.properties, 'parts'), false);
    assert.equal(row.properties.moreParts.minItems, 1); assert.equal(row.properties.moreParts.maxItems, 99);
    assert.equal(row.properties.text.title, 'Min text / My text');
    assert.equal(row.properties.moreParts.items.properties.text.title, 'Min text / My text');
    assert.ok(!row.required.includes('moreParts'));
    assert.match(tool.description, /different writers.*moreParts/); assert.match(tool.description, /olika.*moreParts/);
    assert.match(tool.description, /unknown.*extra question/);
  }
});

test('fixed-seed creation, splits and hand edits preserve run and byte invariants in 2048 cases', { timeout: testTime(120000) }, t => {
  const seed = 0x5e143b20; let state = seed, serial = 100, edits = 0;
  const random = limit => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return (state >>> 0) % limit; };
  const id = () => '00000000-0000-4000-8000-' + (serial++).toString(16).padStart(12, '0');
  const trusted = { id: id(), actor: 'learner', at: '2026-11-05T00:00:00.000Z', writer: 'sekundanten 0.0.11' };
  for (let index = 0; index < 2048; index++) {
    const rows = Array.from({ length: 1 + random(20) }, (_, row) => ({ text: 'Fabricated ' + index + '/' + row + ' åäö 🍂.\n\nA second paragraph ' + row + '.\n', stated: ['learner', 'ai', 'unknown'][random(3)] }));
    const created = own.createOwnDocument({ operationId: id(), title: 'Fabricated fuzz split', ...content(rows) }, trusted, id);
    const at = random(created.blocks.length), replacement = Array.from({ length: 2 + random(3) }, (_, row) => ({ text: 'Split ' + index + '/' + row + ' 🍂.\n', stated: row % 2 ? 'ai' : 'learner' }));
    let parsed = new own.OwnDocument(created.mutate({ blocks: [{ id: created.blocks[at].id, ...content(replacement) }] }, id(), trusted.at, 'learner', trusted.writer, id).bytes);
    assert.ok(parsed.blocks.every(block => block.editable && !block.diagnostics.length), 'exact post-split binding in case ' + index);
    const paragraphs = parsed.blocks.map(block => block.text).join('\n').slice(0, -1).split('\n\n'); let crlf = false;
    for (let operation = 0; operation < 1 + random(4); operation++) {
      const location = random(Math.max(1, paragraphs.length));
      switch (random(6)) {
        case 0: if (paragraphs.length) paragraphs[location] += ' Changed.'; break;
        case 1: paragraphs.splice(location, 0, 'Added ' + index + '/' + operation + '.'); break;
        case 2: paragraphs.splice(location, 1); break;
        case 3: if (paragraphs.length > 1) { const other = random(paragraphs.length); [paragraphs[location], paragraphs[other]] = [paragraphs[other], paragraphs[location]]; } break;
        case 4: if (paragraphs.length) paragraphs.splice(location, 0, paragraphs[location]); break;
        case 5: crlf = true; break;
      }
    }
    const prefix = parsed.text.slice(0, parsed.bodyOffset) + '\n# Fabricated fuzz split\n\n';
    let bytes = Buffer.from(prefix + (paragraphs.length ? paragraphs.join('\n\n') + '\n' : ''));
    if (crlf) bytes = Buffer.from(bytes.toString().replaceAll('\n', '\r\n'));
    const before = own.hashBytes(bytes); parsed = new own.OwnDocument(bytes);
    assert.equal(own.hashBytes(bytes), before);
    for (const [row, block] of parsed.blocks.entries()) {
      if (!block.diagnostics.length) { assert.equal(own.hashBytes(block.text), parsed.parts[row].sha256); assert.equal(Buffer.byteLength(block.text), parsed.parts[row].bytes); }
      if (own.hashBytes(block.text) !== parsed.parts[row].sha256) assert.equal(block.stated, 'unknown');
    }
    const editable = parsed.blocks.filter(block => block.editable); if (!editable.length) continue;
    const selected = editable[random(editable.length)], range = parsed.ranges.get(selected.id);
    const newRows = [{ text: 'Chosen fuzz ' + index + '/first.\n' }, { text: 'Chosen fuzz ' + index + '/second.\n', stated: 'ai' }];
    const chosen = random(2) ? { id: selected.id, ...content(newRows) } : { id: selected.id, text: newRows[0].text };
    const replacementText = chosen.moreParts ? newRows.map(row => own.normaliseBlockText(row.text, parsed.newline)).join(parsed.newline) : own.normaliseBlockText(chosen.text, parsed.newline);
    const body = parsed.text.slice(parsed.bodyOffset, range[0]) + replacementText + parsed.text.slice(range[1]);
    const after = new own.OwnDocument(parsed.mutate({ blocks: [chosen] }, id(), trusted.at, 'learner', trusted.writer, id).bytes);
    assert.equal(after.text.slice(after.bodyOffset), body, 'unselected bytes in case ' + index); assert.equal(own.hashBytes(bytes), before); edits++;
  }
  t.diagnostic('split fuzz seed 0x' + seed.toString(16) + '; 2048 cases; ' + edits + ' post-edit commits');
  assert.ok(edits > 500);
});
