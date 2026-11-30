import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import crypto, { randomUUID } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { stringify } from 'yaml';
import { OwnDocument, OwnWorkError, hashBytes, normaliseBlockText } from '../dist/own-work-document.js';
import { logFixture } from './log-fixture.mjs';

const uuid = n => '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0');
const metadata = { id: uuid(1), origin: 'unknown', actor: 'learner', operation: uuid(2),
  updated: '2026-11-05T00:00:00.000Z', created: '2026-11-05T00:00:00.000Z',
  metadata: 1, writer: 'sekundanten 0.0.11', normalisation: 'none' };
const declarations = runs => runs.map((text, index) => ({ id: uuid(index + 10), sha256: hashBytes(text), bytes: Buffer.byteLength(text),
  stated: 'learner', basis: 'fabricated_fixture', sources: [] }));
function document(runs, { content = runs.join('\n'), parts = declarations(runs), newline = '\n', heading = '# Fabricated heading' } = {}) {
  const front = stringify({ title: 'Fabricated heading', ps: metadata, parts }, { lineWidth: 0 }).replaceAll('\n', newline);
  return Buffer.from('---' + newline + front + '---' + newline + newline + heading + newline + newline + content);
}
const texts = ['Fabricated A åäö 🍂.\n', 'Fabricated B.\n', 'Fabricated C.\n', 'Fabricated D.\n'];

test('exact marker-free byte walks bind identical runs and preserve a hand-edited heading', () => {
  for (const newline of ['\n', '\r\n']) {
    const runs = [texts[0], texts[0], '# A second heading is text.\n'].map(text => text.replaceAll('\n', newline));
    const bytes = document(runs, { newline, content: runs.join(newline), heading: '# Fabricated hand-edited heading' });
    const parsed = new OwnDocument(bytes);
    assert.deepEqual(parsed.diagnostics, []);
    assert.deepEqual(parsed.blocks.map(block => block.text), runs);
    assert.ok(parsed.blocks.every(block => block.editable && block.stated === 'learner' && !block.diagnostics.length));
    assert.equal(parsed.revision, hashBytes(bytes)); assert.equal(parsed.bytes, bytes);
  }
});

test('part byte lengths are required non-negative safe integers, including zero', () => {
  for (const bytes of [undefined, null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '2']) {
    const parts = declarations([texts[0]]); parts[0].bytes = bytes;
    assert.throws(() => new OwnDocument(document([texts[0]], { parts })), { code: 'SERVICE_MAPPING_UNSUPPORTED' });
  }
  const empty = new OwnDocument(document(['']));
  assert.equal(empty.blocks[0].text, ''); assert.equal(empty.blocks[0].editable, true);
});

test('search keeps unique runs and untracked text while assigning one changed gap safely', () => {
  const runs = texts.slice(0, 3), changed = 'Fabricated changed B.\n';
  const content = 'Untracked opening.\n\n' + runs[0] + '\n\n' + changed + '\n' + runs[2] + '\nUntracked ending.\n';
  const parsed = new OwnDocument(document(runs, { content }));
  assert.deepEqual(parsed.blocks.map(block => block.text), [runs[0], changed, runs[2]]);
  assert.deepEqual(parsed.blocks.map(block => block.diagnostics), [[], ['content_changed'], []]);
  assert.deepEqual(parsed.blocks.map(block => block.stated), ['learner', 'unknown', 'learner']);
  const range = parsed.ranges.get(parsed.blocks[1].id), replacement = 'Explicit fabricated replacement.\n';
  const saved = new OwnDocument(parsed.mutate({ blocks: [{ id: parsed.blocks[1].id, text: replacement }] }, uuid(300)).bytes);
  assert.equal(saved.text.slice(saved.bodyOffset), parsed.text.slice(parsed.bodyOffset, range[0]) + replacement + parsed.text.slice(range[1]));
  assert.equal(saved.parts[1].bytes, Buffer.byteLength(replacement)); assert.equal(saved.parts[1].sha256, hashBytes(replacement));
});

test('duplicate paragraphs are not guessed, while the exact path permits identical runs', () => {
  const [a, b] = texts, duplicate = new OwnDocument(document([a, b], { content: a + '\n' + a + '\n' + b }));
  assert.equal(duplicate.blocks[0].text, a + '\n' + a);
  assert.deepEqual(duplicate.blocks[0].diagnostics, ['content_changed']); assert.equal(duplicate.blocks[0].stated, 'unknown');
  assert.deepEqual(duplicate.blocks[1].diagnostics, []);
  const ambiguous = new OwnDocument(document([a, a], { content: 'Untracked opening.\n\n' + a + '\n' + a }));
  assert.ok(ambiguous.blocks.every(block => !block.editable && block.diagnostics.includes('binding_ambiguous')));
});

test('conflicting order and several changed rows remain ambiguous without disabling healthy neighbours', () => {
  const parsed = new OwnDocument(document(texts, { content: texts[0] + '\nChanged B.\n\nChanged C.\n\n' + texts[3] }));
  assert.deepEqual(parsed.blocks.map(block => block.editable), [true, false, false, true]);
  assert.ok(parsed.blocks.slice(1, 3).every(block => block.stated === 'unknown' && block.diagnostics.includes('binding_ambiguous')));
  const reversed = new OwnDocument(document(texts.slice(0, 3), { content: texts[1] + '\n' + texts[0] + '\n' + texts[2] }));
  assert.deepEqual(reversed.blocks.map(block => block.editable), [false, false, true]);
  const missing = new OwnDocument(document(texts.slice(0, 3), { content: texts[0] + '\n' + texts[2] }));
  assert.deepEqual(missing.blocks[1].diagnostics, ['binding_missing']); assert.equal(missing.blocks[1].editable, false);
});

test('single hand-edited runs remain editable across CRLF conversion, without read repairs', () => {
  const original = document([texts[0]]), changed = Buffer.from(original.toString().replace('Fabricated A', 'Fabricated external A').replaceAll('\n', '\r\n'));
  const parsed = new OwnDocument(changed);
  assert.equal(parsed.blocks[0].editable, true); assert.deepEqual(parsed.blocks[0].diagnostics, ['content_changed']);
  assert.equal(parsed.blocks[0].stated, 'unknown'); assert.equal(parsed.revision, hashBytes(changed));
  const next = new OwnDocument(parsed.mutate({ blocks: [{ id: parsed.blocks[0].id, text: 'Chosen CRLF edit.\n' }] }, uuid(301)).bytes);
  assert.equal(next.blocks[0].text, 'Chosen CRLF edit.\r\n');
  assert.equal(next.parts[0].bytes, Buffer.byteLength(next.blocks[0].text));
  const loneReturn = new OwnDocument(document([texts[0]], { content: '\r' }));
  assert.equal(loneReturn.blocks[0].text, '\r'); assert.equal(loneReturn.blocks[0].editable, true);
});

test('duplicate ids and search budgets bind no rows and cannot stall a read', { timeout: testTime(10000) }, t => {
  const repeated = declarations(texts.slice(0, 2)); repeated[1].id = repeated[0].id;
  assert.ok(new OwnDocument(document(texts.slice(0, 2), { parts: repeated })).blocks.every(block => !block.editable));
  const many = Array.from({ length: 101 }, (_, index) => 'Constructed row ' + index + '.\n');
  const capped = new OwnDocument(document(many));
  assert.ok(capped.diagnostics.includes('block_binding_ambiguous')); assert.ok(capped.blocks.every(block => !block.editable));
  const parts = Array.from({ length: 100 }, (_, index) => ({ ...declarations(['Missing ' + index + '.\n'])[0], id: uuid(index + 100), bytes: 4095 }));
  const worst = document([], { parts, content: 'x\n\n'.repeat(50000) }), before = hashBytes(worst), started = performance.now();
  const original = crypto.createHash; let hashed = 0, parsed;
  crypto.createHash = (...args) => {
    const hash = original(...args), update = hash.update;
    hash.update = function (input, ...options) { hashed += Buffer.byteLength(input); return update.call(this, input, ...options); };
    return hash;
  };
  syncBuiltinESMExports();
  try { parsed = new OwnDocument(worst); }
  finally { crypto.createHash = original; syncBuiltinESMExports(); }
  const elapsed = performance.now() - started;
  t.diagnostic('worst-case search read: ' + elapsed.toFixed(1) + ' ms, ' + worst.length + ' bytes, 100 rows');
  assert.ok(elapsed < 5000); assert.ok(parsed.diagnostics.includes('block_binding_ambiguous'));
  assert.ok(hashed <= 16 * 1024 * 1024 + 2 * worst.length, 'search plus whole-file and exact-path hashes stay bounded');
  assert.ok(parsed.blocks.every(block => !block.editable)); assert.equal(hashBytes(worst), before);
});

test('real tools save marker-free text and preserve every other body byte on a selected-run edit', async t => {
  const f = await logFixture(t); await f.initialise();
  const create = { operationId: randomUUID(), title: 'Fabricated runs', text: 'Constructed original.\n', stated: 'learner' };
  const saved = await f.call('own_work_create', create), path = join(f.root, saved.folder, saved.name);
  const initial = await readFile(path), source = new OwnDocument(initial);
  assert.doesNotMatch(initial.toString(), /<!-- sek:block:/);
  assert.equal(source.parts[0].bytes, Buffer.byteLength(create.text));
  const runs = texts.slice(0, 3), header = stringify({ title: 'Fabricated runs', ps: source.metadata, parts: declarations(runs) }, { lineWidth: 0 });
  const bytes = Buffer.from('---\n' + header + '---\n\n# Changed heading\n\n' + runs.join('\n'));
  await writeFile(path, bytes);
  const read = (await f.call('own_work_read', { target: saved.target })).document;
  assert.deepEqual(read.blocks.map(block => block.text), runs); assert.deepEqual(await readFile(path), bytes);
  const replacement = 'Chosen middle passage.\n', request = { target: saved.target, operationId: randomUUID(), expectedRevision: read.revision,
    changes: { blocks: [{ id: read.blocks[1].id, text: replacement }] } };
  const committed = await f.call('own_work_commit', request); assert.equal(committed.state, 'confirmed');
  const after = await readFile(path), current = new OwnDocument(after);
  assert.equal(current.text.slice(current.bodyOffset), '\n# Changed heading\n\n' + runs[0] + '\n' + replacement + '\n' + runs[2]);
  assert.deepEqual(current.parts[0], declarations(runs)[0]);
  assert.deepEqual((await f.call('own_work_commit', request)).receipt, committed.receipt);
  assert.deepEqual(await readFile(path), after);
  const stale = await f.call('own_work_commit', { ...request, operationId: randomUUID() });
  assert.equal(stale.code, 'CONFLICT'); assert.deepEqual(await readFile(path), after);
  const external = Buffer.from(after.toString().replace(replacement, 'Externally changed middle passage.\n'));
  await writeFile(path, external);
  const intervening = await f.call('own_work_commit', { ...request, operationId: randomUUID(), expectedRevision: current.revision });
  assert.equal(intervening.code, 'CONFLICT'); assert.deepEqual(await readFile(path), external);
});

test('fixed-seed fabricated run edits preserve bindings and selected byte ranges in 2048 cases', { timeout: testTime(60000) }, t => {
  const seed = 0x5e1403f1; let state = seed, edits = 0, refusals = 0;
  const random = limit => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return (state >>> 0) % limit; };
  for (let index = 0; index < 2048; index++) {
    const runs = Array.from({ length: 1 + random(20) }, (_, row) =>
      Array.from({ length: 1 + random(3) }, (_, paragraph) => 'Fabricated ' + index + '/' + row + '/' + paragraph + ' åäö 🍂.').join('\n\n') + '\n');
    const paragraphs = runs.join('\n').slice(0, -1).split('\n\n'); let crlf = false;
    for (let operation = 0; operation < 1 + random(4); operation++) {
      const at = random(Math.max(1, paragraphs.length));
      switch (random(6)) {
        case 0: if (paragraphs.length) paragraphs[at] += ' Changed ' + operation + '.'; break;
        case 1: paragraphs.splice(at, 0, 'Added fabricated ' + index + '/' + operation + '.'); break;
        case 2: paragraphs.splice(at, 1); break;
        case 3: if (paragraphs.length > 1) { const other = random(paragraphs.length); [paragraphs[at], paragraphs[other]] = [paragraphs[other], paragraphs[at]]; } break;
        case 4: if (paragraphs.length) paragraphs.splice(at, 0, paragraphs[at]); break;
        case 5: crlf = true; break;
      }
    }
    let bytes = document(runs, { content: paragraphs.length ? paragraphs.join('\n\n') + '\n' : '' });
    if (crlf) bytes = Buffer.from(bytes.toString().replaceAll('\n', '\r\n'));
    const before = hashBytes(bytes); let parsed;
    try { parsed = new OwnDocument(bytes); }
    catch (error) { assert.ok(error instanceof OwnWorkError && /^[A-Z_]+$/.test(error.code)); refusals++; continue; }
    assert.equal(hashBytes(bytes), before);
    for (const [row, block] of parsed.blocks.entries()) {
      if (!block.diagnostics.length) {
        assert.equal(hashBytes(block.text), parsed.parts[row].sha256, 'bound hash in case ' + index);
        assert.equal(Buffer.byteLength(block.text), parsed.parts[row].bytes);
      }
      if (hashBytes(block.text) !== parsed.parts[row].sha256) assert.equal(block.stated, 'unknown');
    }
    const editable = parsed.blocks.filter(block => block.editable);
    if (!editable.length) continue;
    const selected = editable[random(editable.length)], range = parsed.ranges.get(selected.id), replacement = 'Explicit fuzz edit ' + index + ' 🍂.\n';
    const body = parsed.text.slice(parsed.bodyOffset, range[0]) + normaliseBlockText(replacement, parsed.newline) + parsed.text.slice(range[1]);
    const mutation = parsed.mutate({ blocks: [{ id: selected.id, text: replacement }] }, uuid(500 + index));
    const after = new OwnDocument(mutation.bytes);
    assert.equal(after.text.slice(after.bodyOffset), body, 'unselected body bytes in case ' + index);
    assert.equal(hashBytes(bytes), before); edits++;
  }
  t.diagnostic('fuzz seed 0x' + seed.toString(16) + '; 2048 cases; ' + edits + ' selected-range commits');
  assert.equal(refusals, 0); assert.ok(edits > 500);
});
