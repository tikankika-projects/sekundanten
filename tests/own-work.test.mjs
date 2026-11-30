import { testTime } from './time.mjs';
import { pathToFileURL } from 'node:url';
import { cleanupAfterTest } from './helpers.mjs';
import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { chmod, mkdtemp, readFile, writeFile, readdir, rm, stat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { windowsWriterLaunch } from './windows-writer-fixture.mjs';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { seedOwnWork } from '../tools/seed-own-work.mjs';
import { hashBytes, OwnDocument } from '../dist/own-work-document.js';

async function workspace(t) {
  const parent = await mkdtemp(join(await fixtureTemporaryParent(), 'sek-native-'));
  cleanupAfterTest(t, () => rm(parent, { recursive: true, force: true }));
  return seedOwnWork(parent);
}
async function connect(t, fixture, actor = 'learner', phase = null) {
  const launch = await windowsWriterLaunch(dirname(fixture.root), { ...process.env, SEKUNDANTEN_STATE_DIR: join(fixture.root, 'test-state') });
  const transport = new StdioClientTransport({ command: process.execPath, args: [...launch.args, join(process.cwd(), 'dist/index.js'), '--workspace', fixture.root, '--own-work-actor', actor, '--log-dir', join(fixture.root, 'host-diagnostics'),
    ...(phase ? ['--own-work-test-fault', phase] : [])], stderr: 'pipe', env: launch.env });
  const client = new Client({ name: 'sek-native-test', version: '1.0.0' });
  // Drain before connecting so stderr cannot hold a child open; retain a bounded tail in native results.
  let stderr = '';
  transport.stderr.on('data', bytes => { stderr = (stderr + String(bytes)).slice(-4096); });
  t.after(() => { if (stderr) t.diagnostic('Child stderr (last 4096 characters):\n' + stderr); });
  cleanupAfterTest(t, async () => { await client.close(); await launch.assertNoSpawn(); }, 'close');
  await client.connect(transport);
  return {
    client, transport,
    async call(name, args = {}) {
      const response = await client.callTool({ name, arguments: args });
      return response.structuredContent ?? JSON.parse(response.content[0].text);
    },
    close: () => client.close(),
  };
}
const target = (fixture, objectId = fixture.masterId) => ({ serviceId: 'sekundanten', workspaceId: fixture.workspaceId, objectId });
const read = async (client, fixture) => (await client.call('own_work_read', { target: target(fixture) })).document;
const request = (fixture, revision, changes) => ({ target: target(fixture), operationId: randomUUID(), expectedRevision: revision, changes });
const lookup = (client, req, recover = false) => client.call(recover ? 'own_work_operation_recover' : 'own_work_operation_read', { target: req.target, operationId: req.operationId });
const masterFile = fixture => join(fixture.root, 'own-work/master.md');
function storedLineEndings(raw, newline) {
  let converted = raw;
  for (const block of new OwnDocument(Buffer.from(raw)).blocks) {
    const text = block.text.replaceAll('\n', newline);
    converted = converted.replace('sha256: ' + hashBytes(block.text) + '\n    bytes: ' + Buffer.byteLength(block.text),
      'sha256: ' + hashBytes(text) + '\n    bytes: ' + Buffer.byteLength(text));
  }
  return converted.replaceAll('\n', newline);
}
const journal = async fixture => (await readdir(join(fixture.root, '.journal'))).filter(name => name.endsWith('.json'));

// These exercise the built owning service over native MCP, not a replacement HTTP service.
test('native MCP selects existing own work and saves text/properties with receipt, readback and restart', async t => {
  const fixture = await workspace(t), client = await connect(t, fixture);
  const tools = await client.client.listTools();
  assert.equal(tools.tools.length, 7); assert.ok(!tools.tools.some(tool => tool.name.startsWith('support_')));
  for (const tool of tools.tools) {
    assert.deepEqual(tool.annotations, {
      readOnlyHint: !['own_work_commit', 'own_work_operation_recover'].includes(tool.name),
      destructiveHint: tool.name === 'own_work_commit', idempotentHint: true, openWorldHint: false,
    }, tool.name);
  }
  const description = await client.call('own_work_describe');
  assert.equal(description.workspaceId, fixture.workspaceId); assert.equal(description.methodAvailability, 'not_requested');
  const listed = await client.call('own_work_list', { workspaceId: fixture.workspaceId });
  assert.equal(listed.documents.length, 2); assert.equal(listed.documents.filter(item => item.editable).length, 1);
  const before = await read(client, fixture), snapshot = await readFile(join(fixture.root, 'own-work/snapshot.md'));
  const resultBefore = await client.call('own_work_result_read', { target: before.relatedResult });
  const req = request(fixture, before.revision, { blocks: [{ id: fixture.workBlock, text: 'A narrower synthetic conclusion — 🍂.\n' }], properties: { set: { question: 'How far do the observations reach?', checked: true } } });
  const saved = await client.call('own_work_commit', req);
  assert.equal(saved.state, 'confirmed'); assert.equal(saved.receipt.operationId, req.operationId);
  assert.deepEqual(saved.receipt.caller, { route: 'client', client: 'sek-native-test' });
  assert.equal(Object.hasOwn(saved.receipt, 'semanticRequest'), false);
  const bytes = await readFile(masterFile(fixture)), current = await read(client, fixture);
  assert.equal(current.revision, hashBytes(bytes)); assert.equal(current.revision, saved.receipt.resultingRevision);
  assert.equal(current.properties.question, req.changes.properties.set.question);
  assert.equal(current.blocks.find(block => block.id === fixture.workBlock).origin, 'unknown');
  assert.equal(current.blocks.find(block => block.id === fixture.sourceBlock).origin, 'source');
  assert.deepEqual(await readFile(join(fixture.root, 'own-work/snapshot.md')), snapshot);
  assert.deepEqual((await client.call('own_work_result_read', { target: before.relatedResult })).result, resultBefore.result);
  await client.close();
  const reopened = await connect(t, fixture);
  assert.equal((await read(reopened, fixture)).revision, current.revision);
  assert.deepEqual((await lookup(reopened, req)).receipt, saved.receipt);
  assert.equal((await journal(fixture)).length, 1);
});

test('metadata-only and older text-only requests preserve unrelated YAML, comments and source bindings', async t => {
  const fixture = await workspace(t), client = await connect(t, fixture);
  const before = await readFile(masterFile(fixture)), beforeDoc = new OwnDocument(before);
  const req = request(fixture, hashBytes(before), { properties: { set: { title: 'A different title', tags: ['leaves', '🍂'] }, unset: ['explicit_null'] } });
  assert.equal((await client.call('own_work_commit', req)).state, 'confirmed');
  const after = await readFile(masterFile(fixture)), afterDoc = new OwnDocument(after);
  assert.equal(afterDoc.text.slice(afterDoc.bodyOffset), beforeDoc.text.slice(beforeDoc.bodyOffset));
  assert.deepEqual(afterDoc.parts, beforeDoc.parts);
  assert.ok(after.includes(Buffer.from('# preserve comment'))); assert.ok(after.includes(Buffer.from('unknown_field:\n  nested: ["keep", "all"]')));
  const textOnly = request(fixture, hashBytes(after), { blocks: [{ id: fixture.workBlock, text: 'An explicit later text-only edit.\n' }] });
  assert.equal((await client.call('own_work_commit', textOnly)).state, 'confirmed');
  const readback = await read(client, fixture);
  assert.equal(readback.properties.title, 'A different title'); assert.deepEqual(readback.properties.tags, ['leaves', '🍂']);
  assert.equal(Object.hasOwn(readback.properties, 'explicit_null'), false);
});

test('own_work_commit replaces a block scalar containing a long internal run of blank lines', async t => {
  const fixture = await workspace(t);
  const original = await readFile(masterFile(fixture), 'utf8');
  const bytes = Buffer.from(original.replace('checked: false', 'padding: |\n' + '\n'.repeat(200_000) + '  tail\nchecked: false'));
  assert.ok(bytes.length < 256 * 1024);
  await writeFile(masterFile(fixture), bytes);
  const client = await connect(t, fixture);
  const req = request(fixture, hashBytes(bytes), { properties: { set: { padding: 'Replacement' } } });
  // A generous request deadline bounds a regression without asserting elapsed time.
  const response = await client.client.callTool({ name: 'own_work_commit', arguments: req }, undefined, { timeout: testTime(15_000) });
  assert.equal(response.structuredContent.state, 'confirmed');
  const after = new OwnDocument(await readFile(masterFile(fixture)));
  assert.equal(after.properties.padding, 'Replacement');
  assert.equal(after.metadata.operation, req.operationId);
  const before = new OwnDocument(bytes);
  assert.equal(after.text.slice(after.bodyOffset), before.text.slice(before.bodyOffset));
});

test('unsetting a flow-mapping property refuses without losing its neighbour', async t => {
  const fixture = await workspace(t);
  const original = new OwnDocument(await readFile(masterFile(fixture)));
  const bytes = Buffer.from('---\n{\n  title: "Keep title", retained: "Keep neighbour",\n  ps: ' + JSON.stringify(original.metadata) + ', parts: ' + JSON.stringify(original.parts) + '\n}\n---\n' + original.text.slice(original.bodyOffset));
  await writeFile(masterFile(fixture), bytes);
  const client = await connect(t, fixture);
  const req = request(fixture, hashBytes(bytes), { properties: { unset: ['title'] } });
  const response = await client.call('own_work_commit', req);
  assert.equal(response.code, 'AMBIGUOUS_PATCH');
  assert.equal(response.effect, 'none');
  assert.deepEqual(await readFile(masterFile(fixture)), bytes);
  assert.equal((await read(client, fixture)).properties.retained, 'Keep neighbour');
});

test('replacing a flow-mapping value preserves neighbouring properties and service metadata', async t => {
  const fixture = await workspace(t);
  const original = new OwnDocument(await readFile(masterFile(fixture)));
  const bytes = Buffer.from('---\n' + JSON.stringify({ title: 'Keep title', retained: 'Keep neighbour', ps: original.metadata, parts: original.parts }) + '\n---\n' + original.text.slice(original.bodyOffset));
  const before = new OwnDocument(bytes), operationId = randomUUID();
  const result = before.mutate({ properties: { set: { title: 'New title' } } }, operationId);
  const after = new OwnDocument(result.bytes);
  assert.deepEqual(after.properties, { title: 'New title', retained: 'Keep neighbour' });
  assert.deepEqual(after.metadata, { ...before.metadata, operation: operationId, updated: after.metadata.updated });
  assert.equal(after.text.slice(after.bodyOffset), before.text.slice(before.bodyOffset));
});

test('a synthetic own-work FIFO is refused without waiting for a writer', { skip: process.platform === 'win32' }, async t => {
  const fixture = await workspace(t), client = await connect(t, fixture);
  await unlink(masterFile(fixture));
  await promisify(execFile)('mkfifo', [masterFile(fixture)]);
  const response = await client.client.callTool({ name: 'own_work_read', arguments: { target: target(fixture) } }, undefined, { timeout: testTime(10_000) });
  assert.equal(response.structuredContent.ok, false);
  assert.equal(response.structuredContent.code, 'UNSUPPORTED_FILE');
  assert.equal(response.structuredContent.effect, 'none');
  assert.ok((await stat(masterFile(fixture))).isFIFO());
  assert.deepEqual(await journal(fixture), []);
});

test('stale writes retain external bytes and same-ID replay is historical', async t => {
  const fixture = await workspace(t), client = await connect(t, fixture), before = await read(client, fixture);
  const stale = request(fixture, before.revision, { properties: { set: { question: 'Local intention' } } });
  const external = (await readFile(masterFile(fixture))).toString().replace('checked: false', 'external: "Keep this"\nchecked: false');
  await writeFile(masterFile(fixture), external);
  const refused = await client.call('own_work_commit', stale);
  assert.equal(refused.state, 'conflict'); assert.equal(refused.effect, 'none');
  assert.equal((await readFile(masterFile(fixture))).toString(), external);
  const fresh = request(fixture, hashBytes(external), stale.changes), saved = await client.call('own_work_commit', fresh);
  assert.equal(saved.state, 'confirmed'); assert.equal((await read(client, fixture)).properties.external, 'Keep this');
  const later = (await readFile(masterFile(fixture))).toString().replace('checked: false', 'checked: true'); await writeFile(masterFile(fixture), later);
  assert.deepEqual((await client.call('own_work_commit', fresh)).receipt, saved.receipt);
  assert.equal((await readFile(masterFile(fixture))).toString(), later);
  const altered = structuredClone(fresh); altered.changes.properties.set.question = 'Changed payload';
  assert.equal((await client.call('own_work_commit', altered)).code, 'OPERATION_CONFLICT');
});

test('wrong target, observer, AI, snapshot and protected metadata refuse writes', async t => {
  const fixture = await workspace(t), learner = await connect(t, fixture), observer = await connect(t, fixture, 'observer'), ai = await connect(t, fixture, 'ai');
  const before = await read(learner, fixture), original = await readFile(masterFile(fixture));
  const req = request(fixture, before.revision, { properties: { set: { title: 'Forbidden' } } });
  assert.equal((await observer.call('own_work_commit', req)).code, 'FORBIDDEN');
  assert.deepEqual((await ai.call('own_work_read', { target: req.target })).document,
    (await observer.call('own_work_read', { target: req.target })).document);
  assert.deepEqual((await ai.call('own_work_list', { workspaceId: fixture.workspaceId })).documents,
    (await observer.call('own_work_list', { workspaceId: fixture.workspaceId })).documents);
  assert.deepEqual((await ai.call('own_work_result_read', { target: before.relatedResult })).result,
    (await learner.call('own_work_result_read', { target: before.relatedResult })).result);
  const capabilities = (await ai.call('own_work_describe')).capabilities;
  assert.equal(capabilities.read, true); assert.equal(capabilities.list, true); assert.equal(capabilities.operationRead, true);
  assert.equal(capabilities.commit, false);
  assert.equal((await ai.call('own_work_commit', req)).code, 'FORBIDDEN');
  assert.equal((await observer.call('own_work_read', { target: req.target })).document.editable, false);
  const snapshot = await learner.call('own_work_read', { target: target(fixture, fixture.snapshotId) });
  assert.equal(snapshot.document.properties.document_id, before.properties.document_id);
  assert.notEqual(snapshot.document.target.objectId, before.target.objectId);
  // A refusal before the id is looked up says nothing about the journal: no recorded field.
  const readOnly = await learner.call('own_work_commit', { ...req, target: snapshot.document.target });
  assert.equal(readOnly.code, 'READ_ONLY_RESOURCE'); assert.equal(readOnly.effect, 'none'); assert.equal(Object.hasOwn(readOnly, 'recorded'), false);
  const notFound = await learner.call('own_work_commit', { ...req, target: before.relatedResult });
  assert.equal(notFound.code, 'NOT_FOUND'); assert.equal(Object.hasOwn(notFound, 'recorded'), false);
  for (const field of ['serviceId', 'workspaceId', 'objectId']) {
    const wrong = structuredClone(req); wrong.target[field] = field === 'serviceId' ? 'other' : randomUUID();
    const answer = await learner.call('own_work_commit', wrong);
    assert.equal(answer.ok, false); assert.equal(answer.effect, 'none'); assert.equal(Object.hasOwn(answer, 'recorded'), false);
  }
  const reserved = request(fixture, before.revision, { properties: { set: { sek: 'forged' } } });
  assert.equal((await learner.call('own_work_commit', reserved)).code, 'RESERVED_PROPERTY');
  assert.deepEqual(await readFile(masterFile(fixture)), original);
  // Only the learner's refusal on a valid target is recorded; FORBIDDEN and invalid targets leave nothing.
  assert.deepEqual(await journal(fixture), [reserved.operationId + '.json']);
});

test('refused save after a lost reply leaves a minimal record that read and recover answer as refused', async t => {
  const fixture = await workspace(t), broken = await connect(t, fixture, 'learner', 'after_refusal_recorded'), before = await read(broken, fixture), original = await readFile(masterFile(fixture));
  const req = request(fixture, before.revision, { blocks: [{ id: fixture.workBlock, text: 'Fabricated\rcarriage return' }] });
  // The process stops after the refusal is on record and before any reply is sent.
  await assert.rejects(broken.call('own_work_commit', req)); await broken.close();
  const restarted = await connect(t, fixture);
  const stored = JSON.parse(await readFile(join(fixture.root, '.journal', req.operationId + '.json'), 'utf8'));
  assert.deepEqual(Object.keys(stored).sort(), ['actor', 'caller', 'code', 'effect', 'format', 'operationId', 'receiptDetails', 'requestDigest', 'state', 'target']);
  assert.deepEqual(stored.caller, { route: 'client', client: 'sek-native-test' });
  assert.equal(stored.state, 'refused'); assert.equal(stored.code, 'INVALID_LINE_ENDINGS');
  assert.ok(!JSON.stringify(stored).includes('carriage return'));
  for (const recover of [false, true]) {
    const answer = await lookup(restarted, req, recover);
    assert.equal(answer.ok, true); assert.equal(answer.state, 'refused'); assert.equal(answer.effect, 'none'); assert.equal(answer.code, 'INVALID_LINE_ENDINGS');
    assert.equal(answer.requestDigest, stored.requestDigest); assert.equal(answer.receipt.outcome, 'refused'); assert.equal(answer.receipt.code, 'INVALID_LINE_ENDINGS');
  }
  const replay = await restarted.call('own_work_commit', req);
  assert.equal(replay.code, 'INVALID_LINE_ENDINGS'); assert.equal(replay.effect, 'none'); assert.equal(replay.recorded, true);
  const corrected = structuredClone(req); corrected.changes.blocks[0].text = 'Now with a newline\n';
  assert.equal((await restarted.call('own_work_commit', corrected)).code, 'OPERATION_CONFLICT');
  assert.equal((await lookup(await connect(t, fixture, 'observer'), req)).code, 'NOT_FOUND');
  assert.deepEqual(await readFile(masterFile(fixture)), original);
  assert.equal((await journal(fixture)).length, 1);
  const fresh = request(fixture, before.revision, corrected.changes);
  assert.equal((await restarted.call('own_work_commit', fresh)).state, 'confirmed');
});

test('conflict records keep no unwritten bytes or resulting revision', async t => {
  const fixture = await workspace(t), client = await connect(t, fixture), before = await read(client, fixture);
  const stale = request(fixture, before.revision, { blocks: [{ id: fixture.workBlock, text: 'Words that were never written.\n' }] });
  await writeFile(masterFile(fixture), (await readFile(masterFile(fixture))).toString().replace('checked: false', 'checked: true'));
  const outcome = await client.call('own_work_commit', stale);
  assert.equal(outcome.state, 'conflict'); assert.equal(outcome.effect, 'none');
  for (const field of ['resultingRevision', 'afterBytes']) assert.equal(outcome[field], undefined);
  assert.equal(outcome.ok, false); assert.equal(outcome.code, 'CONFLICT');
  assert.equal(outcome.receipt.outcome, 'conflict'); assert.equal(outcome.receipt.resultingRevision, undefined);
  assert.equal(outcome.receipt.currentRevision, outcome.currentRevision);
  assert.equal(outcome.receipt.revision, outcome.receipt.beforeRevision);
  const stored = JSON.parse(await readFile(join(fixture.root, '.journal', stale.operationId + '.json'), 'utf8'));
  for (const field of ['afterBytes', 'beforeBytes', 'request', 'resultingRevision']) assert.equal(stored[field], undefined);
  assert.match(stored.proposedRevision, /^[a-f0-9]{64}$/); assert.match(stored.requestDigest, /^[a-f0-9]{64}$/);
  assert.equal(outcome.semanticRequest, undefined);
  const journalText = (await Promise.all((await journal(fixture)).map(name => readFile(join(fixture.root, '.journal', name), 'utf8')))).join('');
  assert.ok(!journalText.includes('never written')); assert.ok(!journalText.includes(Buffer.from('never written').toString('base64').slice(0, 12)));
  await client.close();
  const restarted = await connect(t, fixture);
  for (const recover of [false, true]) { const answer = await lookup(restarted, stale, recover); assert.equal(answer.state, 'conflict'); assert.equal(answer.code, 'CONFLICT'); assert.equal(answer.resultingRevision, undefined); assert.equal(answer.semanticRequest, undefined); }
  assert.equal((await restarted.call('own_work_commit', stale)).state, 'conflict');
  const altered = structuredClone(stale); altered.changes.blocks[0].text = 'Different words.\n';
  assert.equal((await restarted.call('own_work_commit', altered)).code, 'OPERATION_CONFLICT');
});

test('lost native stdio response after confirmed publication is resolved without duplication', async t => {
  const fixture = await workspace(t), broken = await connect(t, fixture, 'learner', 'after_confirmed');
  const before = await read(broken, fixture), req = request(fixture, before.revision, { properties: { set: { question: 'Committed before reply was lost' } } });
  await assert.rejects(broken.call('own_work_commit', req)); await broken.close();
  const restarted = await connect(t, fixture), bytes = await readFile(masterFile(fixture));
  const journalBefore = await readFile(join(fixture.root, '.journal', req.operationId + '.json'));
  const recovered = await lookup(restarted, req);
  assert.equal(recovered.state, 'confirmed'); assert.equal(recovered.receipt.resultingRevision, hashBytes(bytes));
  assert.deepEqual(await readFile(join(fixture.root, '.journal', req.operationId + '.json')), journalBefore);
  assert.deepEqual((await restarted.call('own_work_commit', req)).receipt, recovered.receipt);
  assert.equal((await journal(fixture)).length, 1); assert.deepEqual(await readFile(masterFile(fixture)), bytes);
});

for (const phase of ['after_prepared', 'after_published']) test(`process interruption ${phase}: pure lookup and explicit journal-only recovery`, async t => {
  const fixture = await workspace(t), crashing = await connect(t, fixture, 'learner', phase);
  const before = await readFile(masterFile(fixture));
  const req = request(fixture, hashBytes(before), { properties: { set: { question: 'A crash-window intention' } } });
  await assert.rejects(crashing.call('own_work_commit', req)); await crashing.close();
  const client = await connect(t, fixture), current = await readFile(masterFile(fixture)), inode = (await stat(masterFile(fixture))).ino;
  const pending = await readFile(join(fixture.root, '.journal', req.operationId + '.json'));
  assert.equal((await lookup(client, req)).state, 'unknown');
  assert.deepEqual(await readFile(join(fixture.root, '.journal', req.operationId + '.json')), pending);
  assert.equal((await client.call('own_work_commit', req)).state, 'unknown');
  const recovery = await lookup(client, req, true);
  assert.equal(recovery.state, phase === 'after_published' ? 'confirmed' : 'refused');
  assert.deepEqual(await readFile(masterFile(fixture)), current); assert.equal((await stat(masterFile(fixture))).ino, inode);
  if (phase === 'after_prepared') {
    assert.deepEqual(current, before);
    assert.equal(recovery.code, 'NOT_SAVED'); assert.equal(recovery.effect, 'none');
    assert.match(recovery.personTexts.en, /not saved/);
    assert.equal((await client.call('own_work_commit', req)).code, 'NOT_SAVED');
    assert.equal((await client.call('own_work_commit', { ...req, operationId: randomUUID() })).state, 'confirmed');
    await client.close();
    const restarted = await connect(t, fixture);
    assert.equal((await lookup(restarted, req)).code, 'NOT_SAVED');
    return;
  }
  assert.deepEqual(await readFile(masterFile(fixture)), current); assert.equal((await stat(masterFile(fixture))).ino, inode);
  if (phase === 'after_prepared') assert.deepEqual(current, before);
});

for (const externalCase of ['changed', 'deleted', 'restored-before']) test(`interrupted publication never repairs external ${externalCase} content`, async t => {
  const fixture = await workspace(t), crashing = await connect(t, fixture, 'learner', 'after_published');
  const before = await readFile(masterFile(fixture)), req = request(fixture, hashBytes(before), { properties: { set: { question: 'Original attempt' } } });
  await assert.rejects(crashing.call('own_work_commit', req)); await crashing.close();
  let external;
  if (externalCase === 'deleted') await unlink(masterFile(fixture));
  else { external = externalCase === 'restored-before' ? before : Buffer.from((await readFile(masterFile(fixture))).toString().replace('checked: false', 'checked: true')); await writeFile(masterFile(fixture), external); }
  const client = await connect(t, fixture);
  assert.equal((await lookup(client, req, true))[externalCase === 'deleted' ? 'code' : 'state'], externalCase === 'deleted' ? 'NOT_FOUND' : externalCase === 'restored-before' ? 'refused' : 'unknown');
  if (externalCase === 'deleted') await assert.rejects(readFile(masterFile(fixture)), { code: 'ENOENT' });
  else assert.deepEqual(await readFile(masterFile(fixture)), external);
});

test('two native processes serialise text and metadata against one revision', async t => {
  const fixture = await workspace(t), first = await connect(t, fixture), second = await connect(t, fixture);
  const before = await read(first, fixture);
  const requests = [request(fixture, before.revision, { blocks: [{ id: fixture.workBlock, text: 'One competing text.\n' }] }), request(fixture, before.revision, { properties: { set: { title: 'One competing property' } } })];
  const replies = await Promise.all([first.call('own_work_commit', requests[0]), second.call('own_work_commit', requests[1])]);
  assert.equal(replies.filter(reply => reply.state === 'confirmed').length, 1);
  assert.equal(replies.filter(reply => reply.state === 'conflict').length, 1);
});

test('only a hash-bound verified excerpt establishes source origin, including after an edit', async t => {
  const fixture = await workspace(t), client = await connect(t, fixture);
  const before = await read(client, fixture), source = before.blocks.find(block => block.id === fixture.sourceBlock);
  assert.equal(source.origin, 'source'); assert.equal(source.stated, 'source');
  assert.equal(source.sourceRelation, 'exact_excerpt');
  assert.equal(Object.hasOwn(source, 'recordedOrigin'), false);
  const forgedText = 'A fabricated causal claim unsupported by that source.\n';
  const raw = (await readFile(masterFile(fixture))).toString().replace(source.text, forgedText).replace(hashBytes(source.text), hashBytes(forgedText));
  await writeFile(masterFile(fixture), raw);
  const unverified = (await read(client, fixture)).blocks.find(block => block.id === fixture.sourceBlock);
  assert.equal(unverified.origin, 'unknown'); assert.equal(Object.hasOwn(unverified, 'recordedOrigin'), false);
  const req = request(fixture, hashBytes(raw), { blocks: [{ id: fixture.sourceBlock, text: 'An explicit paraphrase, no longer an exact quotation.\n' }] });
  assert.equal((await client.call('own_work_commit', req)).state, 'confirmed');
  const edited = (await read(client, fixture)).blocks.find(block => block.id === fixture.sourceBlock);
  assert.equal(edited.origin, 'unknown'); assert.equal(edited.basis, 'user_edit_unproven');
});

test('read, render equivalents and repeated pure lookup make no filesystem changes', async t => {
  const fixture = await workspace(t), client = await connect(t, fixture), before = await readFile(masterFile(fixture));
  for (let i = 0; i < 3; i++) {
    await client.call('own_work_describe'); await client.call('own_work_list', { workspaceId: fixture.workspaceId }); await read(client, fixture);
    assert.equal((await client.call('own_work_operation_read', { target: target(fixture), operationId: randomUUID() })).code, 'NOT_FOUND');
  }
  assert.deepEqual(await readFile(masterFile(fixture)), before); assert.deepEqual(await readdir(join(fixture.root, '.journal')), []);
});

for (const newline of ['\n', '\r\n']) for (const bom of ['', '\uFEFF']) test(`YAML preservation: ${JSON.stringify(newline)}, BOM ${!!bom}, normal lists/nested/null/comments`, async t => {
  const fixture = await workspace(t), client = await connect(t, fixture);
  const raw = (await readFile(masterFile(fixture))).toString().replace('explicit_null: null', 'implicit: # preserve this comment\nexplicit_null: null\ndescription: |\n  Keep this scalar.\n  Keep this line.');
  const before = Buffer.from(bom + raw.replaceAll('\n', newline)); await writeFile(masterFile(fixture), before);
  const doc = new OwnDocument(before);
  const req = request(fixture, doc.revision, { properties: { set: { implicit: 'now set', title: 'Unicode — 零 🍂', tags: ['new', '🍂'] } } });
  assert.equal((await client.call('own_work_commit', req)).state, 'confirmed');
  const after = await readFile(masterFile(fixture)), parsed = new OwnDocument(after);
  assert.equal(parsed.text.slice(parsed.bodyOffset), doc.text.slice(doc.bodyOffset));
  assert.deepEqual(parsed.properties.unknown_field, doc.properties.unknown_field);
  assert.deepEqual(parsed.parts, doc.parts);
  assert.ok(after.includes(Buffer.from('# preserve this comment'))); assert.ok(after.includes(Buffer.from('# preserve comment')));
  assert.equal(parsed.properties.updated, '2026-10-14'); assert.equal(parsed.properties.checked, false); assert.equal(parsed.properties.count, 0); assert.equal(parsed.properties.explicit_null, null);
  assert.equal(after.subarray(0, Buffer.byteLength(bom)).toString(), bom);
});

test('ambiguous YAML and forged checkpoint tokens cannot mutate the file', async t => {
  const fixture = await workspace(t), client = await connect(t, fixture), original = await readFile(masterFile(fixture));
  for (const insertion of ['title: duplicate\n', 'alias: &a [one]\ncopy: *a\n', 'broken: [unterminated\n']) {
    const bytes = Buffer.from(original.toString().replace('ps:\n', insertion + 'ps:\n')); await writeFile(masterFile(fixture), bytes);
    const req = request(fixture, hashBytes(bytes), { properties: { set: { question: 'Must refuse' } } });
    assert.equal((await client.call('own_work_commit', req)).ok, false); assert.deepEqual(await readFile(masterFile(fixture)), bytes);
  }
  await writeFile(masterFile(fixture), original);
  const bad = request(fixture, hashBytes(original), { properties: { set: { title: 'Must refuse' } } }); bad.expectedRevision = 7;
  const reply = await client.client.callTool({ name: 'own_work_commit', arguments: bad }); assert.equal(reply.isError, true);
  assert.deepEqual(await readFile(masterFile(fixture)), original);
});

test('no-op has a terminal historical outcome without a new content revision or origin change', async t => {
  const fixture = await workspace(t), client = await connect(t, fixture), before = await read(client, fixture), bytes = await readFile(masterFile(fixture));
  const req = request(fixture, before.revision, { properties: { set: { title: before.properties.title } } });
  const result = await client.call('own_work_commit', req);
  assert.equal(result.state, 'no_change'); assert.equal(result.effect, 'none');
  assert.deepEqual(await readFile(masterFile(fixture)), bytes);
  assert.equal((await lookup(client, req)).state, 'no_change');
  assert.equal((await client.call('own_work_commit', req)).state, 'no_change'); assert.equal((await journal(fixture)).length, 1);
});

test('corrupt journal material remains unknown and cannot authorise replay', async t => {
  const fixture = await workspace(t), client = await connect(t, fixture), before = await read(client, fixture);
  const req = request(fixture, before.revision, { properties: { set: { title: 'Saved once' } } });
  assert.equal((await client.call('own_work_commit', req)).state, 'confirmed');
  const path = join(fixture.root, '.journal', req.operationId + '.json');
  const record = JSON.parse(await readFile(path)); record.afterBytes = Buffer.from('Corrupt after bytes').toString('base64'); await writeFile(path, JSON.stringify(record));
  const bytes = await readFile(masterFile(fixture));
  assert.equal((await lookup(client, req)).effect, 'unknown');
  assert.equal((await client.call('own_work_commit', req)).code, 'UNREADABLE_OPERATION');
  assert.deepEqual(await readFile(masterFile(fixture)), bytes);
});

test('record quota refuses before publication, retains prior outcomes and does not prune', async t => {
  const fixture = await workspace(t), client = await connect(t, fixture), before = await read(client, fixture);
  const req = request(fixture, before.revision, { properties: { set: { title: before.properties.title } } });
  assert.equal((await client.call('own_work_commit', req)).state, 'no_change');
  const template = JSON.parse(await readFile(join(fixture.root, '.journal', req.operationId + '.json')));
  const { canonical } = await import('../dist/own-work-store.js');
  for (let i = 1; i < 1000; i++) {
    const copy = structuredClone(template); copy.operationId = randomUUID();
    await writeFile(join(fixture.root, '.journal', copy.operationId + '.json'), canonical(copy));
  }
  const bytes = await readFile(masterFile(fixture));
  const refused = await client.call('own_work_commit', request(fixture, before.revision, { properties: { set: { title: 'Over quota' } } }));
  assert.equal(refused.code, 'JOURNAL_CAPACITY'); assert.equal(refused.effect, 'none'); assert.equal(refused.recorded, false);
  assert.deepEqual(await readFile(masterFile(fixture)), bytes); assert.equal((await journal(fixture)).length, 1000);
  assert.equal((await lookup(client, req)).state, 'no_change');
});

test('byte quota refuses before publication with no automatic cleanup', async t => {
  const fixture = await workspace(t), client = await connect(t, fixture), before = await read(client, fixture), bytes = await readFile(masterFile(fixture));
  await writeFile(join(fixture.root, '.journal', 'capacity-fixture.bin'), Buffer.alloc(32 * 1024 * 1024));
  const req = request(fixture, before.revision, { properties: { set: { title: 'Over byte quota' } } });
  const refused = await client.call('own_work_commit', req);
  assert.equal(refused.code, 'JOURNAL_CAPACITY'); assert.equal(refused.effect, 'none'); assert.equal(refused.recorded, false);
  assert.deepEqual(await readFile(masterFile(fixture)), bytes); assert.equal((await journal(fixture)).length, 0);
  assert.equal((await stat(join(fixture.root, '.journal', 'capacity-fixture.bin'))).size, 32 * 1024 * 1024);
});

test('unsupported numeric/nested YAML is preserved without null or string-key coercion', async t => {
  const fixture = await workspace(t), client = await connect(t, fixture), initial = await readFile(masterFile(fixture));
  const bytes = Buffer.from(initial.toString().replace('ps:\n', 'not_finite: .nan\nlarge_integer: 99999999999999999999999\nps:\n'));
  await writeFile(masterFile(fixture), bytes);
  const before = await read(client, fixture);
  assert.notEqual(before.properties.not_finite, null); assert.equal(before.propertyEditable.not_finite, false); assert.equal(before.propertyEditable.large_integer, false);
  const saved = await client.call('own_work_commit', request(fixture, before.revision, { properties: { set: { question: 'A safe unrelated edit' } } }));
  assert.equal(saved.state, 'confirmed');
  assert.ok((await readFile(masterFile(fixture))).includes(Buffer.from('not_finite: .nan\nlarge_integer: 99999999999999999999999')));
  const nonString = Buffer.from(initial.toString().replace('ps:\n', 'nested_keys: {1: one, "1": other}\nps:\n')); await writeFile(masterFile(fixture), nonString);
  const refused = await client.call('own_work_commit', request(fixture, hashBytes(nonString), { properties: { set: { title: 'Must not collapse keys' } } }));
  assert.equal(refused.code, 'NON_STRING_KEY'); assert.deepEqual(await readFile(masterFile(fixture)), nonString);
});

// An explicit host log locator must not instantiate method-delivery diagnostics.
test('workspace mode accepts an explicit log directory without creating diagnostic records', async t => {
  const fixture = await workspace(t);
  const directory = join(fixture.root, 'absent-diagnostics');
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(process.cwd(), 'dist/index.js'), '--workspace', fixture.root, '--own-work-actor', 'observer', '--log-dir', directory], stderr: 'pipe', env: { ...process.env, SEKUNDANTEN_STATE_DIR: join(fixture.root, 'test-state') } });
  const client = new Client({ name: 'sek-native-log-boundary-test', version: '1.0.0' });
  cleanupAfterTest(t, () => client.close(), 'close');
  await client.connect(transport);
  const response = await client.callTool({ name: 'own_work_describe', arguments: {} });
  assert.equal(response.structuredContent.profile, 'sek-own-work/0.2-development');
  await assert.rejects(stat(directory), { code: 'ENOENT' });
});

for (const externalCase of ['changed', 'deleted', 'restored-before']) test(`confirmed history survives stopped-writer external ${externalCase} content without republishing`, async t => {
  const fixture = await workspace(t), client = await connect(t, fixture);
  const before = await readFile(masterFile(fixture));
  const req = request(fixture, hashBytes(before), { properties: { set: { question: 'Historical confirmed intention' } } });
  const saved = await client.call('own_work_commit', req);
  assert.equal(saved.state, 'confirmed');
  await client.close();
  let external;
  if (externalCase === 'deleted') await unlink(masterFile(fixture));
  else {
    external = externalCase === 'restored-before' ? before : Buffer.from((await readFile(masterFile(fixture))).toString().replace('checked: false', 'checked: true'));
    await writeFile(masterFile(fixture), external);
  }
  const journalPath = join(fixture.root, '.journal', req.operationId + '.json');
  const journalBefore = await readFile(journalPath);
  const reopened = await connect(t, fixture);
  if (externalCase === 'deleted') {
    for (const answer of [await lookup(reopened, req), await lookup(reopened, req, true), await reopened.call('own_work_commit', req)]) {
      assert.equal(answer.code, 'NOT_FOUND'); assert.equal(answer.effect, 'none');
      assert.match(answer.message, /Den sparningen går inte att hitta/);
      assert.match(answer.personTexts.en, /That save cannot be found.*does not tell/);
    }
    assert.deepEqual(JSON.parse(await readFile(journalPath)), { format: 2, state: 'deleted', operationId: req.operationId });
  } else {
    assert.deepEqual((await lookup(reopened, req)).receipt, saved.receipt);
    assert.deepEqual((await lookup(reopened, req, true)).receipt, saved.receipt);
    assert.deepEqual((await reopened.call('own_work_commit', req)).receipt, saved.receipt);
    assert.deepEqual(await readFile(journalPath), journalBefore);
  }
  const current = await reopened.call('own_work_read', { target: req.target });
  if (externalCase === 'deleted') {
    assert.equal(current.ok, false);
    await assert.rejects(readFile(masterFile(fixture)), { code: 'ENOENT' });
  } else {
    assert.equal(current.document.revision, hashBytes(external));
    assert.notEqual(current.document.revision, saved.receipt.resultingRevision);
    assert.deepEqual(await readFile(masterFile(fixture)), external);
  }
  const observer = await connect(t, fixture, 'observer');
  assert.equal((await lookup(observer, req)).code, 'NOT_FOUND');
  assert.equal((await lookup(reopened, { ...req, target: target(fixture, fixture.snapshotId) })).code, externalCase === 'deleted' ? 'NOT_FOUND' : 'OPERATION_CONFLICT');
});

const journalLimit = 32 * 1024 * 1024;
const journalPath = (fixture, id) => join(fixture.root, '.journal', id + '.json');
async function journalBytes(fixture) { let used = 0; for (const name of await readdir(join(fixture.root, '.journal'))) used += (await stat(join(fixture.root, '.journal', name))).size; return used; }
async function prepared(t, fixture, text = 'Interrupted before publication.\n', phase = 'after_prepared') {
  const broken = await connect(t, fixture, 'learner', phase), before = await read(broken, fixture);
  const req = request(fixture, before.revision, { blocks: [{ id: fixture.workBlock, text }] });
  await assert.rejects(broken.call('own_work_commit', req)); await broken.close();
  return req;
}

test('oversized and pre-attempt I/O refusals are recorded; an oversized retry on a refused ID is an operation conflict', { skip: process.platform === 'win32' }, async t => {
  const fixture = await workspace(t), client = await connect(t, fixture), before = await read(client, fixture), original = await readFile(masterFile(fixture));
  const big = 'x'.repeat(262000) + '\n';
  const oversized = request(fixture, before.revision, { blocks: [{ id: fixture.workBlock, text: big }, { id: fixture.workBlock, text: big }] });
  const refused = await client.call('own_work_commit', oversized);
  assert.equal(refused.code, 'REQUEST_TOO_LARGE'); assert.equal(refused.effect, 'none'); assert.equal(refused.recorded, true);
  assert.equal((await lookup(client, oversized)).state, 'refused');
  const small = structuredClone(oversized); small.changes.blocks = [{ id: fixture.workBlock, text: 'Small.\n' }];
  assert.equal((await client.call('own_work_commit', small)).code, 'OPERATION_CONFLICT');
  const invalid = request(fixture, before.revision, { blocks: [{ id: fixture.workBlock, text: 'Fabricated\rcarriage return' }] });
  assert.equal((await client.call('own_work_commit', invalid)).code, 'INVALID_LINE_ENDINGS');
  const oversizedRetry = structuredClone(invalid); oversizedRetry.changes.blocks = oversized.changes.blocks;
  assert.equal((await client.call('own_work_commit', oversizedRetry)).code, 'OPERATION_CONFLICT');
  await chmod(masterFile(fixture), 0o000); t.after(() => chmod(masterFile(fixture), 0o600).catch(() => undefined));
  const unreadable = request(fixture, before.revision, { properties: { set: { title: 'Cannot read' } } });
  const io = await client.call('own_work_commit', unreadable);
  assert.equal(io.code, 'IO_ERROR'); assert.equal(io.effect, 'none'); assert.equal(io.recorded, true);
  await chmod(masterFile(fixture), 0o600);
  const answer = await lookup(client, unreadable);
  assert.equal(answer.state, 'refused'); assert.equal(answer.code, 'IO_ERROR');
  assert.deepEqual(await readFile(masterFile(fixture)), original);
  assert.equal((await journal(fixture)).length, 3);
});

test('a refusal at a full journal says it was not recorded and lookup reports no known save', async t => {
  const fixture = await workspace(t), client = await connect(t, fixture), before = await read(client, fixture);
  await writeFile(join(fixture.root, '.journal', 'capacity-fixture.bin'), Buffer.alloc(journalLimit));
  const req = request(fixture, before.revision, { blocks: [{ id: fixture.workBlock, text: 'Fabricated\rcarriage return' }] });
  const refused = await client.call('own_work_commit', req);
  assert.equal(refused.code, 'INVALID_LINE_ENDINGS'); assert.equal(refused.effect, 'none'); assert.equal(refused.recorded, false);
  assert.equal((await lookup(client, req)).code, 'NOT_FOUND'); assert.equal((await journal(fixture)).length, 0);
  const forbidden = await (await connect(t, fixture, 'observer')).call('own_work_commit', req);
  assert.equal(forbidden.code, 'FORBIDDEN'); assert.equal(forbidden.recorded, undefined);
});

test('compact pending confirmation shrinks the record and still enforces the byte bound', async t => {
  const fixture = await workspace(t), pending = await prepared(t, fixture, 'Published, receipt pending.\n', 'after_published');
  const { canonical } = await import('../dist/own-work-store.js');
  const record = JSON.parse(await readFile(journalPath(fixture, pending.operationId), 'utf8'));
  const { preparedAt, observedRevision, ...scalars } = record;
  assert.ok(preparedAt); assert.equal(observedRevision, record.beforeRevision);
  const confirmed = { ...scalars, state: 'confirmed' };
  assert.ok(Buffer.byteLength(canonical(confirmed)) < Buffer.byteLength(canonical(record)));
  const filler = join(fixture.root, '.journal', 'capacity-fixture.bin');
  await writeFile(filler, Buffer.alloc(journalLimit - Buffer.byteLength(canonical(confirmed)) + 1));
  const client = await connect(t, fixture);
  const full = await lookup(client, pending, true);
  assert.equal(full.code, 'JOURNAL_CAPACITY'); assert.equal(full.effect, 'unknown');
  assert.equal(JSON.parse(await readFile(journalPath(fixture, pending.operationId), 'utf8')).state, 'prepared');
  await unlink(filler);
  assert.equal((await lookup(client, pending, true)).state, 'confirmed');
});

test('malformed refused and conflict records are unreadable, never trusted', async t => {
  const fixture = await workspace(t), client = await connect(t, fixture), before = await read(client, fixture);
  const req = request(fixture, before.revision, { blocks: [{ id: fixture.workBlock, text: 'Fabricated\rcarriage return' }] });
  assert.equal((await client.call('own_work_commit', req)).code, 'INVALID_LINE_ENDINGS');
  const refusal = JSON.parse(await readFile(journalPath(fixture, req.operationId), 'utf8'));
  const stale = request(fixture, before.revision, { properties: { set: { title: 'Stale' } } });
  await writeFile(masterFile(fixture), (await readFile(masterFile(fixture))).toString().replace('checked: false', 'checked: true'));
  assert.equal((await client.call('own_work_commit', stale)).state, 'conflict');
  const conflict = JSON.parse(await readFile(journalPath(fixture, stale.operationId), 'utf8'));
  const forged = [
    [req, { ...refusal, actor: 'observer' }], [req, { ...refusal, code: 'FORBIDDEN' }], [req, { ...refusal, extra: true }],
    [req, { ...refusal, target: { ...refusal.target, extra: 'x' } }], [req, { ...refusal, target: { ...refusal.target, serviceId: 'other' } }], [req, { ...refusal, effect: 'unknown' }],
    [req, { ...refusal, code: 'BANANA' }], [req, { ...refusal, code: 'JOURNAL_CAPACITY' }],
    [stale, { ...conflict, semanticRequest: stale }], [stale, { ...conflict, receipt: {} }], [stale, { ...conflict, afterBytes: '' }], [stale, { ...conflict, actor: 'ai' }],
  ];
  for (const [operation, record] of forged) {
    await writeFile(journalPath(fixture, operation.operationId), JSON.stringify(record));
    for (const recover of [false, true]) { const answer = await lookup(client, operation, recover); assert.equal(answer.code, 'UNREADABLE_OPERATION'); assert.equal(answer.effect, 'unknown'); }
  }
});

test('legacy conflict records with a request never return it', async t => {
  const fixture = await workspace(t), pending = await prepared(t, fixture, 'Legacy words never written.\n');
  const path = journalPath(fixture, pending.operationId), legacy = JSON.parse(await readFile(path, 'utf8'));
  delete legacy.format; legacy.state = 'conflict'; legacy.request = pending; await writeFile(path, JSON.stringify(legacy));
  const client = await connect(t, fixture);
  for (const answer of [await lookup(client, pending), await lookup(client, pending, true), await client.call('own_work_commit', pending)]) {
    assert.equal(answer.code, 'UNREADABLE_OPERATION'); assert.equal(answer.effect, 'unknown'); assert.equal(answer.semanticRequest, undefined);
    assert.ok(!JSON.stringify(answer).includes('Legacy words'));
  }
});

test('concurrent same-ID refusals leave one record and one answer', async t => {
  const fixture = await workspace(t), first = await connect(t, fixture), second = await connect(t, fixture), before = await read(first, fixture);
  const req = request(fixture, before.revision, { blocks: [{ id: fixture.workBlock, text: 'Fabricated\rcarriage return' }] });
  const answers = await Promise.all([first.call('own_work_commit', req), second.call('own_work_commit', req)]);
  for (const answer of answers) { assert.equal(answer.code, 'INVALID_LINE_ENDINGS'); assert.equal(answer.recorded, true); }
  assert.deepEqual(await journal(fixture), [req.operationId + '.json']);
  assert.equal((await lookup(first, req)).state, 'refused');
});

test('a deeply nested request is refused before its digest on an unknown id and is a conflict on a known one', async t => {
  const fixture = await workspace(t), client = await connect(t, fixture), before = await read(client, fixture), original = await readFile(masterFile(fixture));
  let deep = 'bottom'; for (let level = 0; level < 4000; level += 1) deep = { deep };
  const req = request(fixture, before.revision, { properties: { set: { deep } } });
  const refused = await client.call('own_work_commit', req);
  assert.equal(refused.code, 'REQUEST_TOO_LARGE'); assert.equal(refused.effect, 'none'); assert.equal(refused.recorded, false);
  for (const recover of [false, true]) { const absent = await lookup(client, req, recover); assert.equal(absent.code, 'NOT_FOUND'); assert.equal(absent.effect, 'none'); }
  assert.deepEqual(await readFile(masterFile(fixture)), original);
  assert.equal((await journal(fixture)).length, 0);
  const conflict = request(fixture, before.revision, { blocks: [{ id: fixture.workBlock, text: 'Fabricated\rcarriage return' }] });
  assert.equal((await client.call('own_work_commit', conflict)).recorded, true);
  const reused = structuredClone(conflict); reused.changes = { properties: { set: { title: 'Other' } } };
  const answer = await client.call('own_work_commit', reused);
  // A conflict on a known id leaves that record in place, so the reply carries no recorded field.
  assert.equal(answer.code, 'OPERATION_CONFLICT'); assert.equal(answer.effect, 'none'); assert.equal(Object.hasOwn(answer, 'recorded'), false);
  // A known id is answered from its record before the depth guard: a deep different request on it is a conflict, and the record stays.
  const deepRetry = structuredClone(conflict); deepRetry.changes = { properties: { set: { deep } } };
  const retried = await client.call('own_work_commit', deepRetry);
  assert.equal(retried.code, 'OPERATION_CONFLICT'); assert.equal(retried.effect, 'none'); assert.equal(Object.hasOwn(retried, 'recorded'), false);
  assert.equal((await lookup(client, conflict)).code, 'INVALID_LINE_ENDINGS'); assert.equal((await journal(fixture)).length, 1);
  const saved = request(fixture, before.revision, { properties: { set: { title: 'Saved' } } });
  assert.equal((await client.call('own_work_commit', saved)).state, 'confirmed');
  const deepOnConfirmed = structuredClone(saved); deepOnConfirmed.changes = { properties: { set: { deep } } };
  const onConfirmed = await client.call('own_work_commit', deepOnConfirmed);
  assert.equal(onConfirmed.code, 'OPERATION_CONFLICT'); assert.equal(Object.hasOwn(onConfirmed, 'recorded'), false);
  assert.equal((await lookup(client, saved)).state, 'confirmed');
});

test('lookups of refused records carry no recorded field', async t => {
  const fixture = await workspace(t), client = await connect(t, fixture), before = await read(client, fixture);
  const req = request(fixture, before.revision, { blocks: [{ id: fixture.workBlock, text: 'Fabricated\rcarriage return' }] });
  assert.equal((await client.call('own_work_commit', req)).recorded, true);
  for (const recover of [false, true]) { const answer = await lookup(client, req, recover); assert.equal(answer.state, 'refused'); assert.equal(Object.hasOwn(answer, 'recorded'), false); }
});

// Each parser refusal of a provisioned document is a recordable document refusal, in the master or in the snapshot.
const damaged = [
  ['INVALID_UTF8', 'master', bytes => Buffer.concat([bytes, Buffer.from([0xff, 0xfe])])],
  ['DUPLICATE_KEY', 'master', bytes => Buffer.from(bytes.toString().replace('ps:\n', 'title: duplicate\nps:\n'))],
  ['MALFORMED_YAML', 'master', bytes => Buffer.from(bytes.toString().replace('ps:\n', 'broken: [unterminated\nps:\n'))],
  ['INVALID_UTF8', 'snapshot', bytes => Buffer.concat([bytes, Buffer.from([0xff])])],
];
for (const [code, file, damage] of damaged) test(`${code} in the ${file} leaves a refused record that read, recover and replay answer, bound to its id`, async t => {
  const fixture = await workspace(t), client = await connect(t, fixture), master = await readFile(masterFile(fixture));
  const path = file === 'master' ? masterFile(fixture) : join(fixture.root, 'own-work/snapshot.md'), original = await readFile(path), broken = damage(original);
  await writeFile(path, broken);
  const req = request(fixture, file === 'master' ? hashBytes(broken) : hashBytes(master), { properties: { set: { question: 'Against a damaged document' } } });
  const refused = await client.call('own_work_commit', req);
  assert.equal(refused.code, code); assert.equal(refused.effect, 'none'); assert.equal(refused.recorded, true);
  assert.deepEqual(await readFile(path), broken);
  const stored = JSON.parse(await readFile(journalPath(fixture, req.operationId), 'utf8'));
  assert.equal(stored.state, 'refused'); assert.equal(stored.code, code); assert.ok(!JSON.stringify(stored).includes('damaged document'));
  for (const recover of [false, true]) { const answer = await lookup(client, req, recover); assert.equal(answer.state, 'refused'); assert.equal(answer.effect, 'none'); assert.equal(answer.code, code); }
  // After repair the id stays bound to its refusal: the same request replays it, a different one conflicts, a fresh id saves.
  await writeFile(path, original);
  const replay = await client.call('own_work_commit', req);
  assert.equal(replay.code, code); assert.equal(replay.effect, 'none'); assert.equal(replay.recorded, true);
  const altered = structuredClone(req); altered.changes = { properties: { set: { question: 'A different request' } } };
  const conflict = await client.call('own_work_commit', altered);
  assert.equal(conflict.code, 'OPERATION_CONFLICT'); assert.equal(Object.hasOwn(conflict, 'recorded'), false);
  assert.equal((await client.call('own_work_commit', request(fixture, hashBytes(master), req.changes))).state, 'confirmed');
  assert.equal((await journal(fixture)).length, 2);
});

test('a failed edit in a read-only folder settles without overwriting and permits a fresh save after restart', { skip: process.platform === 'win32' }, async t => {
  const fixture = await workspace(t), client = await connect(t, fixture), before = await read(client, fixture), original = await readFile(masterFile(fixture));
  const directory = join(fixture.root, 'own-work');
  const req = request(fixture, before.revision, { blocks: [{ id: fixture.workBlock, text: 'Staged nowhere.\n' }] });
  await chmod(directory, 0o500);
  try {
    const failed = await client.call('own_work_commit', req);
    assert.equal(failed.ok, false); assert.equal(failed.code, 'NOT_SAVED'); assert.equal(failed.effect, 'none'); assert.equal(failed.recorded, true);
    assert.match(failed.personTexts.sv, /inte sparats/); assert.match(failed.personTexts.en, /not saved/);
    assert.equal(JSON.parse(await readFile(journalPath(fixture, req.operationId), 'utf8')).state, 'refused');
    assert.deepEqual(await readFile(masterFile(fixture)), original);
  } finally { await chmod(directory, 0o700); }
  await client.close();
  const restarted = await connect(t, fixture);
  for (const recover of [false, true]) {
    const settled = await lookup(restarted, req, recover);
    assert.equal(settled.state, 'refused'); assert.equal(settled.code, 'NOT_SAVED'); assert.equal(settled.effect, 'none');
  }
  const replay = await restarted.call('own_work_commit', req);
  assert.equal(replay.code, 'NOT_SAVED'); assert.equal(replay.effect, 'none'); assert.equal(replay.recorded, true);
  assert.deepEqual(await readFile(masterFile(fixture)), original);
  assert.equal((await restarted.call('own_work_commit', { ...req, operationId: randomUUID() })).state, 'confirmed');
  assert.equal((await read(restarted, fixture)).blocks.find(block => block.id === fixture.workBlock).text, req.changes.blocks[0].text);
});

test('a refusal record that fails before its rename is proven absent; one that fails after it has unconfirmed persistence', { skip: process.platform === 'win32' }, async t => {
  const fixture = await workspace(t), client = await connect(t, fixture), before = await read(client, fixture), original = await readFile(masterFile(fixture));
  const req = request(fixture, before.revision, { blocks: [{ id: fixture.workBlock, text: 'Fabricated\rcarriage return' }] });
  // A no-op save establishes the lock file, so the journal directory can then be made read-only for the writer.
  assert.equal((await client.call('own_work_commit', request(fixture, before.revision, { properties: { set: { title: before.properties.title } } }))).state, 'no_change');
  const directory = join(fixture.root, '.journal');
  await chmod(directory, 0o500);
  try {
    const unwritten = await client.call('own_work_commit', req);
    assert.equal(unwritten.code, 'INVALID_LINE_ENDINGS'); assert.equal(unwritten.effect, 'none'); assert.equal(unwritten.recorded, false);
  } finally { await chmod(directory, 0o700); }
  assert.equal((await journal(fixture)).length, 1); assert.equal((await lookup(client, req)).code, 'NOT_FOUND');
  const written = await client.call('own_work_commit', req);
  assert.equal(written.code, 'INVALID_LINE_ENDINGS'); assert.equal(written.recorded, true);
  // The directory synchronisation fails after the record is renamed into the journal: the record is readable, its persistence is not confirmed.
  const unsynchronised = await connect(t, fixture, 'learner', 'after_refusal_renamed');
  const other = request(fixture, before.revision, { blocks: [{ id: fixture.workBlock, text: 'Another\rcarriage return' }] });
  const unconfirmed = await unsynchronised.call('own_work_commit', other);
  assert.equal(unconfirmed.code, 'INVALID_LINE_ENDINGS'); assert.equal(unconfirmed.effect, 'none'); assert.equal(Object.hasOwn(unconfirmed, 'recorded'), false);
  assert.equal(JSON.parse(await readFile(journalPath(fixture, other.operationId), 'utf8')).state, 'refused');
  for (const recover of [false, true]) { const answer = await lookup(client, other, recover); assert.equal(answer.state, 'refused'); assert.equal(answer.code, 'INVALID_LINE_ENDINGS'); }
  const replay = await unsynchronised.call('own_work_commit', other);
  assert.equal(replay.code, 'INVALID_LINE_ENDINGS'); assert.equal(replay.recorded, true);
  const changed = structuredClone(other); changed.changes = { properties: { set: { title: 'Changed' } } };
  const conflict = await unsynchronised.call('own_work_commit', changed);
  assert.equal(conflict.code, 'OPERATION_CONFLICT'); assert.equal(Object.hasOwn(conflict, 'recorded'), false);
  assert.deepEqual(await readFile(masterFile(fixture)), original); assert.equal((await journal(fixture)).length, 3);
});

test('every own-work workspace input accepts the workspace reference with identical behaviour', async t => {
  const fixture = await workspace(t), client = await connect(t, fixture);
  const bare = target(fixture), ref = { ...bare, workspaceId: 'workspace:' + bare.workspaceId };
  assert.deepEqual(await client.call('own_work_list', { workspaceId: ref.workspaceId }), await client.call('own_work_list', { workspaceId: bare.workspaceId }));
  assert.deepEqual(await client.call('own_work_read', { target: ref }), await client.call('own_work_read', { target: bare }));
  const doc = await read(client, fixture);
  assert.deepEqual(await client.call('own_work_result_read', { target: { ...doc.relatedResult, workspaceId: ref.workspaceId } }), await client.call('own_work_result_read', { target: doc.relatedResult }));
  const req = request(fixture, doc.revision, { properties: { set: { title: 'Reference form' } } });
  const saved = await client.call('own_work_commit', { ...req, target: ref });
  assert.equal(saved.state, 'confirmed');
  assert.deepEqual(saved, await client.call('own_work_commit', req));
  for (const name of ['own_work_operation_read', 'own_work_operation_recover'])
    assert.deepEqual(await client.call(name, { target: ref, operationId: req.operationId }), await client.call(name, { target: bare, operationId: req.operationId }));
});

test('own-work malformed identifiers name the field and expected form', async t => {
  const fixture = await workspace(t), client = await connect(t, fixture), doc = await read(client, fixture);
  const req = request(fixture, doc.revision, { properties: { set: { title: 'Unchanged' } } });
  for (const [name, args, field, expected] of [
    ['own_work_list', { workspaceId: 'workspace:wrong' }, 'workspaceId', /UUID.*workspace:/],
    ['own_work_read', { target: { ...req.target, objectId: 'wrong' } }, 'objectId', /UUID/],
    ['own_work_commit', { ...req, operationId: 'readable-operation' }, 'operationId', /UUID/],
    ['own_work_commit', { ...req, expectedRevision: 'wrong' }, 'expectedRevision', /64.*hexadecimal/],
    ['own_work_operation_read', { target: req.target, operationId: 'wrong' }, 'operationId', /UUID/],
    ['own_work_operation_recover', { target: req.target, operationId: 'wrong' }, 'operationId', /UUID/],
  ]) {
    const reply = await client.client.callTool({ name, arguments: args });
    assert.equal(reply.isError, true);
    const text = reply.content.map(item => item.text ?? '').join('\n');
    assert.ok(text.includes(field), text);
    assert.match(text, expected);
  }
  const tools = (await client.client.listTools()).tools;
  for (const tool of tools.filter(tool => tool.inputSchema.properties.operationId))
    assert.match(tool.description, /UUID.*caller generates.*one per new operation/);
});

for (const newline of ['\n', '\r\n']) test(`block text normalisation preserves document line endings and unedited text: ${JSON.stringify(newline)}`, async t => {
  const fixture = await workspace(t), original = storedLineEndings(await readFile(masterFile(fixture), 'utf8'), newline);
  const before = new OwnDocument(Buffer.from(original));
  const changed = before.mutate({ blocks: [{ id: fixture.workBlock, text: 'First line\nSecond line' }] }, randomUUID());
  const after = new OwnDocument(changed.bytes);
  assert.equal(after.newline, newline);
  const edited = after.blocks.find(block => block.id === fixture.workBlock);
  assert.equal(edited.text, `First line${newline}Second line${newline}`); assert.deepEqual(edited.diagnostics, []);
  assert.deepEqual(after.blocks.find(block => block.id === fixture.sourceBlock), before.blocks.find(block => block.id === fixture.sourceBlock));
  assert.deepEqual(after.properties, before.properties);
  assert.ok(after.text.includes('# preserve comment' + newline));
});

for (const phase of ['after_prepared', 'after_published']) test(`fresh commit settles an interrupted ${phase} operation itself`, async t => {
  const fixture = await workspace(t), pending = await prepared(t, fixture, 'Earlier crash text.\n', phase);
  const client = await connect(t, fixture), before = await read(client, fixture);
  const fresh = request(fixture, before.revision, { blocks: [{ id: fixture.workBlock, text: 'Fresh chosen text.\n' }] });
  assert.equal((await client.call('own_work_commit', fresh)).state, 'confirmed');
  const earlier = await lookup(client, pending);
  assert.equal(earlier.state, phase === 'after_prepared' ? 'refused' : 'confirmed');
  if (phase === 'after_prepared') assert.equal(earlier.code, 'NOT_SAVED');
  assert.equal((await read(client, fixture)).blocks.find(block => block.id === fixture.workBlock).text, 'Fresh chosen text.\n');
});

test('a fresh current-revision edit closes uncertain history and preserves hand-edited properties', async t => {
  const fixture = await workspace(t), pending = await prepared(t, fixture);
  const external = Buffer.from((await readFile(masterFile(fixture), 'utf8')).replace('checked: false', 'checked: true'));
  await writeFile(masterFile(fixture), external);
  const client = await connect(t, fixture), before = await read(client, fixture);
  const fresh = request(fixture, before.revision, { blocks: [{ id: fixture.workBlock, text: 'Keep this chosen text in the document.\n' }] });
  assert.equal((await client.call('own_work_commit', fresh)).state, 'confirmed');
  for (const recover of [false, true]) {
    assert.equal((await lookup(client, fresh, recover)).state, 'confirmed');
    const old = await lookup(client, pending, recover);
    assert.equal(old.state, 'unknown'); assert.equal(old.effect, 'unknown'); assert.equal(old.receipt, undefined);
  }
  const current = await read(client, fixture);
  assert.equal(current.properties.checked, true); assert.match(current.body, /Keep this chosen text in the document/);
  assert.equal((await journal(fixture)).length, 2);
});

test('closing input during a large prepared commit permits a fresh save after restart', { timeout: testTime(20000) }, async t => {
  const fixture = await workspace(t), original = await readFile(masterFile(fixture));
  const req = request(fixture, hashBytes(original), { blocks: [{ id: fixture.workBlock, text: 'x'.repeat(180000) + '\n' }] });
  const preload = join(fixture.root, 'close-at-prepared.mjs');
  await writeFile(preload, `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const rename = fs.promises.rename;
    fs.promises.rename = async (from, to) => {
      const result = await rename(from, to);
      if (String(to).endsWith(${JSON.stringify(req.operationId + '.json')})) {
        process.stderr.write('PREPARED\\n');
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      return result;
    };
    syncBuiltinESMExports();
  `);
  const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, join(process.cwd(), 'dist/index.js'), '--workspace', fixture.root,
    '--own-work-actor', 'learner', '--log-dir', join(fixture.root, 'close-diagnostics')],
    { env: { ...process.env, SEKUNDANTEN_STATE_DIR: join(fixture.root, 'close-state') } });
  const closed = new Promise(resolve => child.once('close', resolve));
  cleanupAfterTest(t, async () => { if (child.exitCode === null) { child.kill(); await closed; } }, 'close');
  let buffer = '', stderr = '';
  const messages = [], waiting = [];
  const changed = () => { for (const check of waiting) check(); };
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n')) !== -1) { messages.push(JSON.parse(buffer.slice(0, end))); buffer = buffer.slice(end + 1); }
    changed();
  });
  child.stderr.on('data', chunk => { stderr += chunk; changed(); });
  const until = predicate => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Process observation missing: ' + stderr)), testTime(8000));
    const check = () => { if (predicate()) { clearTimeout(timer); resolve(); } }; waiting.push(check); check();
  });
  const send = value => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'close-save-test', version: '1' } } });
  await until(() => messages.some(message => message.id === 1));
  send({ method: 'notifications/initialized' });
  send({ id: 2, method: 'tools/call', params: { name: 'own_work_commit', arguments: req } });
  await until(() => stderr.includes('PREPARED'));
  child.stdin.end(); await closed;
  const record = JSON.parse(await readFile(journalPath(fixture, req.operationId), 'utf8'));
  assert.ok(['prepared', 'confirmed'].includes(record.state));
  const client = await connect(t, fixture), current = await read(client, fixture);
  const fresh = request(fixture, current.revision, { blocks: [{ id: fixture.workBlock, text: 'Fresh decision after closing.\n' }] });
  assert.equal((await client.call('own_work_commit', fresh)).state, 'confirmed');
  const previous = await lookup(client, req);
  assert.ok(['confirmed', 'refused'].includes(previous.state));
  if (previous.state === 'refused') assert.equal(previous.code, 'NOT_SAVED');
  assert.equal((await read(client, fixture)).blocks.find(block => block.id === fixture.workBlock).text, 'Fresh decision after closing.\n');
});

test('a CRLF block returned by read can be saved verbatim and edited without changing other blocks', async t => {
  const fixture = await workspace(t);
  const bytes = Buffer.from(storedLineEndings(await readFile(masterFile(fixture), 'utf8'), '\r\n'));
  await writeFile(masterFile(fixture), bytes);
  const client = await connect(t, fixture), before = await read(client, fixture);
  const work = before.blocks.find(block => block.id === fixture.workBlock);
  assert.ok(work.text.includes('\r\n')); assert.ok(before.blocks.length > 1);
  const unchanged = await client.call('own_work_commit', request(fixture, before.revision, { blocks: [{ id: fixture.workBlock, text: work.text }] }));
  assert.equal(unchanged.state, 'no_change'); assert.deepEqual(await readFile(masterFile(fixture)), bytes);
  const edited = work.text + 'A new CRLF line.\r\n';
  const answer = await client.call('own_work_commit', request(fixture, before.revision, { blocks: [{ id: fixture.workBlock, text: edited }] }));
  assert.equal(answer.state, 'confirmed');
  const after = await read(client, fixture);
  assert.equal(after.blocks.find(block => block.id === fixture.workBlock).text, edited);
  for (const block of before.blocks.filter(block => block.id !== fixture.workBlock))
    assert.deepEqual(after.blocks.find(item => item.id === block.id), block);
  const current = await readFile(masterFile(fixture));
  const mixed = await client.call('own_work_commit', request(fixture, after.revision,
    { blocks: [{ id: fixture.workBlock, text: 'First\r\nSecond\n' }] }));
  assert.equal(mixed.code, 'INVALID_LINE_ENDINGS'); assert.ok(mixed.personTexts.sv); assert.ok(mixed.personTexts.en);
  assert.deepEqual(await readFile(masterFile(fixture)), current);
});

test('unseen native save lookups and recovery refuse without creating a writer lock', async t => {
  const fixture = await workspace(t), client = await connect(t, fixture);
  assert.deepEqual(await readdir(join(fixture.root, '.journal')), []);
  const description = (await client.client.listTools()).tools.find(tool => tool.name === 'own_work_operation_read').description;
  assert.match(description, /never-seen.*NOT_FOUND.*prepared.*unknown/);
  const args = { target: target(fixture), operationId: randomUUID() };
  const read = await client.call('own_work_operation_read', args), recover = await client.call('own_work_operation_recover', args);
  for (const reply of [read, recover]) {
    assert.equal(reply.code, 'NOT_FOUND'); assert.equal(reply.effect, 'none'); assert.equal(reply.ok, false);
    assert.match(reply.personTexts.en, /That save cannot be found.*does not tell/);
  }
  assert.deepEqual(read, recover); assert.equal(JSON.stringify(read), JSON.stringify(recover));
  assert.deepEqual(await readdir(join(fixture.root, '.journal')), []);
});

test('another actor and an unseen history have identical native read refusals', async t => {
  const fixture = await workspace(t), writer = await connect(t, fixture), before = await read(writer, fixture);
  const req = request(fixture, before.revision, { properties: { set: { title: 'An actor-owned save' } } });
  assert.equal((await writer.call('own_work_commit', req)).state, 'confirmed');
  const observer = await connect(t, fixture, 'observer');
  for (const recover of [false, true]) {
    const foreign = await lookup(observer, req, recover), unseen = await lookup(observer, { ...req, operationId: randomUUID() }, recover);
    assert.equal(foreign.code, 'NOT_FOUND'); assert.equal(foreign.effect, 'none');
    assert.deepEqual(unseen, foreign); assert.equal(JSON.stringify(unseen), JSON.stringify(foreign)); assert.equal(foreign.receipt, undefined);
  }
});

test('string source notes replace seeded references without becoming verified source evidence', async t => {
  const fixture = await workspace(t), client = await connect(t, fixture);
  const before = await read(client, fixture), source = before.blocks.find(block => block.id === fixture.sourceBlock);
  assert.equal(source.origin, 'source');
  const sources = ['Fabricated learner source note: åäö 🍂'];
  const req = request(fixture, before.revision, { blocks: [{ id: source.id, text: source.text, sources }] });
  assert.equal((await client.call('own_work_commit', req)).state, 'confirmed');
  const after = (await read(client, fixture)).blocks.find(block => block.id === source.id);
  assert.equal(after.origin, 'unknown'); assert.equal(after.stated, 'source');
  assert.equal(after.sourceRelation, 'historical_or_unverified'); assert.deepEqual(after.sourceRefs, sources);
});
