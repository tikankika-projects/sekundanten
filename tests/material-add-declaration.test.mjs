import { expectedActionForm } from './field-labels.mjs';
import { shellObserver } from './shell-observer.mjs';
import { cleanupAfterTest } from './helpers.mjs';
import { z } from 'zod';
import { materialAddToolInput } from '../dist/tool-inputs.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadCatalogue } from '../dist/catalogue.js';
import { Diagnostics } from '../dist/diagnostics.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { Workspace } from '../dist/workspace.js';
import { createServer } from '../dist/server.js';
import { accepts, addLimit } from '../dist/material-add.js';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { checkoutDiagnostics, fixture } from './helpers.mjs';

const call = async (sdk, name, args = {}) => (await sdk.callTool({ name, arguments: args })).structuredContent;
const addFields = ['addTarget', 'accepts', 'addLimit', 'createNames', 'addedFiles'];

async function connect(t, beforeSetup = async () => {}) {
  const f = await fixture();
  cleanupAfterTest(t, () => server.close(), 'close'); cleanupAfterTest(t, () => sdk.close(), 'close'); cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const parent = await realpath(f.root);
  const init = await WorkspaceInit.configure(process.cwd(), parent, 'fixture', { stateDir: join(parent, 'state') });
  const check = await Workspace.configure(parent, init.config.layout, path => init.describe(path));
  const catalogue = await loadCatalogue(f.path);
  const server = createServer(catalogue, new Diagnostics(await checkoutDiagnostics(t, 'add-declaration')),
    { name: 'sekundanten', version: 'fixture', build: 'a'.repeat(64) }, { workspace: { check, init } });
  const sdk = new Client({ name: 'fabricated-add-declaration', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await sdk.connect(clientTransport);
  await beforeSetup(sdk);

  const observer = await shellObserver(t, catalogue, new Diagnostics(await checkoutDiagnostics(t, 'add-observer')),
    { name: 'sekundanten', version: 'fixture', build: 'a'.repeat(64) }, { check, init });
  const before = await observer.describe();
  const location = join(parent, 'study');
  const asked = await call(sdk, 'init_workspace_sek', { location });
  const created = await call(sdk, 'init_workspace_sek', { location, confirm: asked.confirmation.token });
  assert.equal(created.ok, true);
  return { sdk, descriptions: [before, await observer.describe()] };
}

test('family lookup preserves import validation precedence, workspace and reason', async t => {
  const malformed = [{ operationId: 'bad' }, {}, { operationId: 17 }, { operationId: randomUUID(), extra: true }];
  const { sdk, descriptions } = await connect(t, async sdk => {
    for (const args of malformed) {
      const reply = await call(sdk, 'operation_lookup_sek', args);
      assert.equal(reply.code, 'PS_NOT_READY'); assert.equal(reply.effect, 'none');
      assert.deepEqual(reply.reason, { code: 'PS_NOT_READY' });
      assert.equal(Object.hasOwn(reply, 'workspace'), false);
    }
  });
  for (const args of malformed) {
    const reply = await call(sdk, 'operation_lookup_sek', args);
    assert.equal(reply.code, 'INVALID_INPUT'); assert.equal(reply.effect, 'none');
    assert.equal(reply.workspace, descriptions[1].workspace);
    assert.deepEqual(reply.reason, { code: 'INVALID_INPUT' });
    assert.ok(reply.message);
  }
});

test('shell declaration supplies cleanup adoption and discovers add and lookup before and after client set-up', async t => {
  const { descriptions } = await connect(t);
  for (const describe of descriptions) {
    assert.equal(describe.cleanupAmendment, '0.0.14');
    for (const field of ['runProfile', 'manualGateAmendment', 'manualLevelAmendment', 'consumerRunProfile'])
      assert.equal(Object.hasOwn(describe, field), false, field);
    assert.equal(Object.hasOwn(describe.importedFileMarking, 'runProfile'), false);
  }
  const [before, after] = descriptions;
  assert.equal(before.capabilities.includes('lookup'), false);
  assert.equal(before.scopes[0].operations.some(operation => operation.name === 'lookup'), false);
  assert.deepEqual(before.scopes[0].actions, []);
  assert.ok(after.capabilities.includes('lookup'));
  assert.ok(after.scopes[0].operations.some(operation => operation.name === 'lookup'));
  assert.equal(after.scopes[0].operations.find(action => action.name === 'lookup').kind, 'read');
  assert.deepEqual(after.scopes[0].actions,[]);
  assert.equal(before.capabilities.includes('material.add'), false);
  const unboundOwn = before.components.find(component => component.kind === 'own');
  assert.equal(unboundOwn.operations?.some(operation => operation.name === 'material.add') ?? false, false);
  for (const field of addFields) assert.equal(Object.hasOwn(unboundOwn, field), false, field);
  assert.ok(after.capabilities.includes('material.add'));
  const own = after.components.find(component => component.kind === 'inbox');
  assert.deepEqual(own.operations, [{ name: 'material.add', kind: 'operation', label: { sv: 'Lägg till material', en: 'Add material' }, tool: 'material_add_sek', fieldValueLabels: { encoding: { base64: { sv: 'Base64', en: 'Base64' }, 'utf-8': { sv: 'UTF-8-text', en: 'UTF-8 text' } }, '/source/kind': { own: { sv: 'Mitt eget material', en: 'My own material' }, excerpt: { sv: 'Utdrag ur en källa', en: 'Excerpt from a source' } } }, ...expectedActionForm(z.toJSONSchema(materialAddToolInput, { target: 'draft-7', io: 'input' }), 'material_add_sek') }]);
  assert.equal(own.addTarget, workspaceReadRef('Osorterat'));
  assert.deepEqual(own.accepts, accepts);
  assert.equal(own.addLimit, addLimit);
  assert.equal(own.createNames, 'derived');
  assert.deepEqual(own.addedFiles, { reader: 'file_read_sek', nativeOwnWork: false, origin: 'unknown' });
  for (const field of addFields) assert.ok(Object.hasOwn(own, field), field);
});

test('an absent gate accepts unchanged bytes with the declared notice, receipts, replay and read markings', async t => {
  const { sdk, descriptions } = await connect(t);
  const tools = (await sdk.listTools()).tools;
  const add = tools.find(tool => tool.name === 'material_add_sek');
  assert.deepEqual(add.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  assert.ok(tools.some(tool => tool.name === 'operation_lookup_sek'));
  assert.ok(descriptions[1].capabilities.includes('lookup'));
  assert.ok(descriptions[1].scopes[0].operations.some(operation => operation.name === 'lookup'));
  const content = 'Fabricated import.\r\n';
  const request = { operationId: randomUUID(), under: workspaceReadRef('Osorterat'),
    name: 'Fabricated.txt', mediaType: 'text/plain', content: Buffer.from(content).toString('base64') };
  const saved = await call(sdk, 'material_add_sek', request);
  assert.equal(saved.ok, true);
  assert.equal(saved.receipt.scan, 'unscanned');
  assert.equal(descriptions[1].language, 'sv');
  assert.equal(saved.message, descriptions[1].personTexts.gateNotRunning[descriptions[1].language]);
  assert.equal(typeof saved.message, 'string');
  assert.equal(Object.hasOwn(saved, 'personTexts'), false);
  assert.deepEqual((await call(sdk, 'material_add_sek', request)).receipt, saved.receipt);
  assert.deepEqual((await call(sdk, 'operation_lookup_sek', { operationId: request.operationId })).receipt, saved.receipt);
  const read = await call(sdk, 'file_read_sek', { ref: saved.receipt.ref });
  assert.equal(read.content, content);
  assert.equal(read.scan, 'unscanned');
  assert.equal(Object.hasOwn(read, 'runProfile'), false);
  const listed = (await call(sdk, 'workspace_tree_sek', { under: workspaceReadRef('Osorterat') })).entries;
  assert.equal(listed.length, 2);
  const imported = listed.find(entry => entry.ref === saved.receipt.ref);
  const sidecar = listed.find(entry => entry.name === saved.receipt.name + '.ps.json');
  assert.equal(imported.scan, 'unscanned'); assert.equal(sidecar.scan, undefined);
  assert.equal(Object.hasOwn(imported, 'runProfile'), false);
});

test('write descriptions stop unresolved retries and require a fresh decision after absence', async t => {
  const { sdk } = await connect(t), tools = (await sdk.listTools()).tools;
  for (const name of ['own_work_create', 'own_work_commit', 'own_work_operation_recover']) {
    const description = tools.find(tool => tool.name === name).description;
    assert.match(description, /After UNRESOLVED_OPERATION, stop repeating and show personTexts in their language/);
    assert.doesNotMatch(description, /fixed question/);
    assert.match(description, /After NOT_FOUND, save again only on their fresh decision, with a new operationId/);
  }
  const description = tools.find(tool => tool.name === 'material_add_sek').description;
  assert.match(description, /UNRESOLVED_OPERATION: sluta upprepa och fråga personen/);
  assert.match(description, /fasta frågan i personTexts på personens språk/);
  assert.match(description, /application\/octet-stream med ett nytt operationId/);
  assert.match(description, /Never retype or re-encode a file yourself/);
  assert.match(description, /exact bytes from the client.*ask the person to put the file in Osorterat/);
  assert.match(description, /BUSY.*personTexts.*sju dagar/);
  assert.match(description, /Efter NOT_FOUND: spara igen bara efter ett nytt beslut och med ett nytt operationId/);
});

test('Word files retain their suffix and bytes through the existing opaque import route', async t => {
  const { sdk } = await connect(t);
  const description = (await sdk.listTools()).tools.find(tool => tool.name === 'material_add_sek').description;
  assert.match(description, /Word-filer \(\.docx\).*application\/octet-stream/);
  assert.match(description, /Word files \(\.docx\).*application\/octet-stream/);
  assert.match(description, /cannot read their contents/);
  const bytes = Buffer.from('Fabricated opaque Word-file bytes.');
  const request = { operationId: randomUUID(), under: workspaceReadRef('Osorterat'), name: 'Fabricated.docx',
    mediaType: 'application/octet-stream', content: bytes.toString('base64') };
  const saved = await call(sdk, 'material_add_sek', request);
  assert.equal(saved.ok, true, JSON.stringify(saved)); assert.equal(saved.receipt.name, request.name);
  const read = await call(sdk, 'file_read_sek', { ref: saved.receipt.ref });
  assert.equal(read.encoding, 'base64'); assert.deepEqual(Buffer.from(read.content, 'base64'), bytes);
  const unsupported = await call(sdk, 'material_add_sek', { ...request, operationId: randomUUID(),
    mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  assert.equal(unsupported.code, 'UNSUPPORTED_FORMAT');
});

for (const route of ['client', 'shell']) test(`native ${route} add preserves UTF-8 input and permits an omitted mediaType`, async t => {
  const { logFixture } = await import('./log-fixture.mjs');
  const f = await logFixture(t, { route });
  const asked = await f.init.run({ location: f.root });
  const made = await f.init.run({ location: f.root, confirm: asked.confirmation.token });
  assert.equal(made.ok, true); await f.check.bind(f.root, made.workspace.ref);
  const tool = (await f.sdk.listTools()).tools.find(tool => tool.name === 'material_add_sek');
  assert.deepEqual(tool.inputSchema.properties.encoding.enum, ['base64', 'utf-8']);
  assert.equal(tool.inputSchema.required.includes('encoding'), false);
  assert.equal(tool.inputSchema.required.includes('mediaType'), false);
  const req = { operationId: randomUUID(), under: workspaceReadRef('Osorterat'), name: 'Constructed.txt',
    mediaType: 'text/plain', encoding: 'utf-8', content: '  Fabricated å\r\nLast line  ' };
  const saved = await f.call(tool.name, req); assert.equal(saved.receipt?.outcome, 'confirmed');
  const read = await f.call('file_read_sek', { ref: saved.receipt.ref });
  assert.equal(read.content, req.content);
  assert.deepEqual((await f.call(tool.name, { ...req, encoding: 'base64', content: Buffer.from(req.content).toString('base64') })).receipt, saved.receipt);
  const omitted = { ...req, operationId: randomUUID(), name: 'Derived.txt' }; delete omitted.mediaType;
  const derived = await f.call(tool.name, omitted); assert.equal(derived.receipt?.outcome, 'confirmed');
  assert.equal((await f.call('file_read_sek', { ref: derived.receipt.ref })).content, req.content);
  assert.equal((await f.call(tool.name, { ...omitted, mediaType: 'text/plain' })).code, 'OPERATION_MISMATCH');
  const refused = await f.call(tool.name, { ...omitted, operationId: randomUUID(), name: 'Unclear.unknown' });
  assert.equal(refused.code, 'INVALID_INPUT'); assert.deepEqual(refused.reason.detail, { fields: ['mediaType'] });
});
