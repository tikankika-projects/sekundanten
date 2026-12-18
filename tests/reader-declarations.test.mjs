import { personLabelsEvidence } from './contract-processes/amendment024.mjs';
import { assertLabelledActions, expectedFieldLabels } from './field-labels.mjs';
import { shellObserver } from './shell-observer.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import Ajv from 'ajv';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadCatalogue } from '../dist/catalogue.js';
import { Diagnostics } from '../dist/diagnostics.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { Workspace } from '../dist/workspace.js';
import { ContextInit } from '../dist/init-context.js';
import { createServer } from '../dist/server.js';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { cleanupAfterTest, checkoutDiagnostics, fixture } from './helpers.mjs';

const call = async (client, name, args = {}) => (await client.callTool({ name, arguments: args })).structuredContent;
async function connect(t, mode = 'local', imports = true, readOnly = false) {
  const f = await fixture(), parent = await realpath(f.root);
  const init = await WorkspaceInit.configure(process.cwd(), parent, 'fixture', { stateDir: join(parent, 'state'), mode });
  if (!imports) delete init.config.layout.inbox;
  const catalogue = await loadCatalogue(f.path);
  const context = await ContextInit.configure(process.cwd(), init.config, catalogue.releaseIdentity);
  const check = await Workspace.configure(parent, init.config.layout, path => init.describe(path));
  const server = createServer(catalogue, new Diagnostics(await checkoutDiagnostics(t, 'reader-declarations')),
    { name: 'sekundanten', version: 'fixture', build: 'a'.repeat(64) }, { clientLabel: 'fixture-reader', workspace: { check, init, context } });
  const client = new Client({ name: 'fabricated-reader', version: '1' });
  const [left, right] = InMemoryTransport.createLinkedPair();
  await server.connect(right); await client.connect(left);
  cleanupAfterTest(t, () => client.close(), 'close');
  cleanupAfterTest(t, () => server.close(), 'close');
  cleanupAfterTest(t, () => rm(parent, { recursive: true, force: true }));
  const observer = await shellObserver(t, catalogue, new Diagnostics(await checkoutDiagnostics(t, 'reader-observer')),
    { name: 'sekundanten', version: 'fixture', build: 'a'.repeat(64) }, { check, init, context }, readOnly);
  const before = await observer.describe();
  const location = join(parent, 'study');
  let initialised;
  if (mode === 'local') {
    const asked = await call(client, 'init_workspace_sek', { location });
    initialised=await call(client, 'init_workspace_sek', { location, confirm: asked.confirmation.token });assert.equal(initialised.ok, true);
  }
  return { client, reader: observer.client, serverTransport: right, before, location, init, check, context, initialised, describe: observer.describe, after: await observer.describe() };
}
const scopeActions=scope=>[...(scope.actions??[]),...(scope.operations??[])];

test('course overview is a declared read with a strict titled course input', async t => {
  const f = await connect(t), tools = (await f.client.listTools()).tools;
  const tool = tools.find(tool => tool.name === 'course_overview');
  assert.ok(tool);
  assert.deepEqual(tool.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  for (const reply of [f.before, f.after, f.initialised]) {
    const operation = reply.scopes.flatMap(scope => scope.operations ?? []).find(operation => operation.tool === tool.name);
    assert.ok(operation); assert.equal(operation.kind, 'read');
    assert.deepEqual(operation.label, { sv: 'Visa kursens innehåll', en: 'Show what the course holds' });
    assert.deepEqual(operation.inputSchema, tool.inputSchema);
  }
  assert.deepEqual(tool.inputSchema.required, ['course']);
  assert.deepEqual(Object.keys(tool.inputSchema.properties), ['course']);
  assert.equal(tool.inputSchema.properties.course.title, 'Course folder');
  assert.equal(tool.inputSchema.properties.course.maxLength, 4096);
  assert.equal(tool.outputSchema.properties.ownFoldersTruncated.type, 'boolean');
  assert.equal(tool.outputSchema.properties.ownFolders.maxItems, 200);
  const valid = { course: 'kurser/Fabricated course' };
  assert.equal(new Ajv().validate(tool.inputSchema, valid), true);
  for (const request of [{}, { course: 7 }, { course: '' }, { course: 'x'.repeat(4097) }, { ...valid, folder: '' }]) {
    assert.equal(new Ajv().validate(tool.inputSchema, request), false);
    const refused = await call(f.client, tool.name, request);
    assert.equal(refused.code, 'INVALID_INPUT'); assert.equal(refused.effect, 'none');
  }
});

for(const mode of ['local','box'])for(const imports of [true,false])test(`standing lookup is declared exactly once on the workspace scope: ${mode}, imports ${imports}`,async t=>{
  const f=await connect(t,mode,imports);
  for(const [stage,reply,expected] of [['before',f.before,0],['describe',f.after,mode==='local'?1:0],...(f.initialised?[['init',f.initialised,1]]:[])]){
    const found=reply.scopes.flatMap(scope=>scopeActions(scope).filter(action=>action.tool==='operation_lookup_sek').map(action=>({scope:scope.ref,action})));
    assert.equal(found.length,expected,stage);
    for(const {scope,action} of found){
      assert.equal(scope,'scope:workspace');assert.equal(action.name,'lookup');assert.equal(action.kind,'read');
      for(const field of ['args','operationId','operationIdField'])assert.equal(Object.hasOwn(action,field),false,field);
      const tool=(await f.client.listTools()).tools.find(tool=>tool.name===action.tool);assert.deepEqual(action.inputSchema,tool.inputSchema);
    }
  }
});
function schemas(value, visit) {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (key === 'inputSchema') visit(child, value);
    else schemas(child, visit);
  }
}
function walk(schema, root = true) {
  assert.equal(schema.$schema, root ? 'http://json-schema.org/draft-07/schema#' : undefined);
  for (const key of ['$ref', 'allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else']) assert.equal(Object.hasOwn(schema, key), false, key);
  for (const property of Object.values(schema.properties ?? {})) {
    assert.equal(typeof property.title, 'string');
    assert.ok(property.title.trim());
    assert.doesNotMatch(property.title, / \/ /, 'Schema titles use the English fallback only');
    walk(property, false);
  }
  for (const [key, child] of Object.entries(schema)) {
    if (key === 'properties') continue;
    if (Array.isArray(child)) for (const item of child) { if (item && typeof item === 'object') walk(item, false); }
    else if (child && typeof child === 'object') walk(child, false);
  }
}

test('a reader saves through the declared action, reads its issued ref and retains operation identity', async t => {
  const { client, before, after, location } = await connect(t);
  assert.equal(before.actions.some(action => action.name === 'own_work_create'), false);
  const action = after.actions.find(action => action.name === 'own_work_create');
  assert.ok(action);
  assert.equal(action.kind, 'operation'); assert.equal(action.tool, 'own_work_create');
  assert.deepEqual(action.label, { sv: 'Spara min text', en: 'Save my text' });
  for (const language of ['sv', 'en']) {
    assert.doesNotMatch(action.description[language], /operationId|NOT_FOUND|UNRESOLVED_OPERATION/);
    assert.match(action.description[language],language==='sv'?/valt att spara.*behåll texten.*kontrollera filen/s:/chosen to save.*keep the text.*check the file/s);
  }
  assert.equal(action.operationIdField,'operationId');
  const tools = (await client.listTools()).tools;
  const tool = tools.find(tool => tool.name === action.tool);
  assert.deepEqual(action.inputSchema, tool.inputSchema);
  assert.equal(action.operationIdField, 'operationId'); assert.equal(action.effectClass, 'change');
  assert.doesNotMatch(action.inputSchema.description,/NOT_FOUND|UNRESOLVED_OPERATION/);
  for(const code of ['NOT_FOUND','UNRESOLVED_OPERATION'])assert.ok(tool.description.includes(code),'Machine retry instructions remain in the tool description');
  const request = { operationId: randomUUID(), title: 'Fabricated reader text', text: 'Constructed text.\n' };
  assert.equal(new Ajv().validate(action.inputSchema, request), true);
  const saved = await call(client, action.tool, request);
  assert.equal(saved.receipt?.outcome, 'confirmed');
  assert.equal(saved.receipt.instance, saved.instance);
  assert.equal(saved.operationId, request.operationId);
  assert.equal(saved.ok, true); assert.equal(saved.state, 'confirmed'); assert.ok(saved.target); assert.match(saved.revision, /^[a-f0-9]{64}$/);
  assert.match(await readFile(join(location, saved.folder, saved.name), 'utf8'), /Constructed text/);
  assert.deepEqual(await call(client, action.tool, request), saved);
  // The family's interim declaration uses a read action until an id can be bound.
  assert.equal(after.actions.some(action => action.kind === 'lookup'), false);
  const lookup = scopeActions(after.scopes.find(scope => scope.ref === 'scope:workspace')).find(action => action.name === 'lookup');
  assert.ok(lookup.name);
  assert.deepEqual(Object.keys(lookup.inputSchema.properties), ['operationId']);
  const settled = await call(client, lookup.tool, { operationId: request.operationId });
  assert.deepEqual(settled.receipt, saved.receipt);
  assert.equal(settled.state, 'confirmed'); assert.equal(settled.operationId, request.operationId);
  assert.deepEqual(settled.target, saved.target); assert.equal(settled.revision, saved.revision);
  assert.equal(JSON.stringify(settled).includes(request.text.trim()), false);
  const own = after.components.find(component => component.kind === 'own');
  const listing = own.actions.find(action => action.name === 'tree.list');
  assert.equal(listing.args.under, own.links.find(link => link.rel === 'folder').ref);
  const listed = await call(client, listing.tool, listing.args);
  assert.equal(listed.ok, true);
  const entry = listed.entries.find(entry => entry.name === saved.name);
  assert.equal(saved.receipt.ref, entry.ref); assert.equal(saved.receipt.name, entry.name);
  assert.equal(entry.internal, false);
  const open = entry.actions.find(action => action.name === 'file.read');
  assert.deepEqual(open.args, { ref: entry.ref }); assert.equal(open.kind, 'read');
  assert.ok(open.label.sv); assert.ok(open.label.en);
  assert.match((await call(client, open.tool, open.args)).content, /Constructed text/);
  await rm(join(location, saved.folder, saved.name));
  assert.equal((await call(client, lookup.tool, { operationId: request.operationId })).code, 'NOT_FOUND');
  const deleted = await call(client, action.tool, request);
  assert.equal(deleted.code, 'NOT_FOUND'); assert.equal(deleted.effect, 'none');
  const fresh = await call(client, action.tool, { ...request, operationId: randomUUID() });
  assert.equal(fresh.state, 'confirmed'); assert.notDeepEqual(fresh.target, saved.target);
});

test('a reader settles a save with no reply through the workspace-declared family lookup and retained id alone', async t => {
  const { client, serverTransport, before, after, location } = await connect(t);
  assert.equal(before.capabilities.includes('lookup'), false);
  assert.equal(before.scopes[0].actions.some(action => action.name === 'lookup'), false);
  const lookup = scopeActions(after.scopes.find(scope => scope.ref === 'scope:workspace')).find(action => action.name === 'lookup');
  assert.ok(lookup); assert.equal(lookup.kind, 'read'); assert.equal(lookup.tool, 'operation_lookup_sek');
  assert.deepEqual(Object.keys(lookup.inputSchema.properties), ['operationId']);
  const tools = (await client.listTools()).tools;
  assert.equal(tools.some(tool => tool.name === 'own_work_create_lookup'), false);
  assert.deepEqual(lookup.inputSchema, tools.find(tool => tool.name === lookup.tool).inputSchema);
  const request = { operationId: randomUUID(), title: 'Fabricated lost reply', text: 'Constructed private text.\n' };
  const send = serverTransport.send.bind(serverTransport);
  let discarded;
  const dropped = new Promise(resolve => { discarded = resolve; });
  serverTransport.send = async message => {
    if (message.result?.structuredContent?.operationId === request.operationId) { discarded(); return; }
    return send(message);
  };
  const abort = new AbortController();
  let received = false;
  const pending = client.callTool({ name: 'own_work_create', arguments: request }, undefined, { signal: abort.signal })
    .then(() => { received = true; }, () => {});
  await dropped;
  abort.abort(); await pending;
  assert.equal(received, false, 'the save reply never reached the client');
  serverTransport.send = send;
  const retainedId = request.operationId;
  const args = { ...lookup.args, operationId: retainedId };
  assert.equal(new Ajv().validate(lookup.inputSchema, args), true);
  const record = join(location, '_system/own-work/created', retainedId + '.json');
  const bytes = await readFile(record);
  const settled = await call(client, lookup.tool, args);
  assert.equal(settled.ok, true); assert.equal(settled.state, 'confirmed'); assert.equal(settled.operationId, retainedId);
  assert.match(settled.revision, /^[a-f0-9]{64}$/); assert.ok(settled.target);
  assert.equal(JSON.stringify(settled).includes(request.text.trim()), false);
  await rm(join(location, 'Eget material/Fabricated lost reply.md'));
  const deleted = await call(client, lookup.tool, args);
  assert.equal(deleted.code, 'NOT_FOUND'); assert.equal(deleted.effect, 'none');
  assert.match(deleted.personTexts.sv, /Den sparningen går inte att hitta/);
  assert.match(deleted.personTexts.en, /That save cannot be found.*does not tell/);
  assert.deepEqual(await readFile(record), bytes, 'pure lookup leaves the record unchanged');
  const unseen = await call(client, lookup.tool, { operationId: randomUUID() });
  assert.equal(unseen.code, 'NOT_FOUND'); assert.equal(unseen.effect, 'none');
  const store = await OwnWorkStore.connectFolder(location, 'Eget material', after.workspace);
  const prepared = { ...request, operationId: randomUUID() };
  store.fault = phase => { if (phase === 'after_create_prepared') throw Error('Fabricated interrupted save'); };
  await assert.rejects(store.create(prepared, 'learner'), { effect: 'unknown' });
  const preparedPath = join(location, '_system/own-work/created', prepared.operationId + '.json');
  const preparedBytes = await readFile(preparedPath);
  const unsettled = await call(client, lookup.tool, { operationId: prepared.operationId });
  assert.equal(unsettled.ok, false); assert.equal(unsettled.code, 'UNKNOWN'); assert.equal(unsettled.effect, 'unknown');
  assert.deepEqual(await readFile(preparedPath), preparedBytes);
  assert.deepEqual(await readdir(join(location, 'Eget material')), []);
});

test('saving without an inbox still declares and serves the family lookup', async t => {
  const { client, after } = await connect(t, 'local', false);
  const tools = (await client.listTools()).tools;
  assert.equal(tools.some(tool => tool.name === 'material_add_sek'), false);
  const scope = after.scopes.find(scope => scope.ref === 'scope:workspace');
  const lookup = scopeActions(scope).find(action => action.name === 'lookup');
  assert.ok(lookup); assert.ok(after.capabilities.includes('lookup'));
  const request = { operationId: randomUUID(), title: 'Fabricated legacy save', text: 'Constructed text.\n' };
  await call(client, 'own_work_create', request);
  assert.equal((await call(client, lookup.tool, { operationId: request.operationId })).state, 'confirmed');
  const unseen = await call(client, lookup.tool, { operationId: randomUUID() });
  assert.equal(unseen.code, 'NOT_FOUND'); assert.equal(unseen.effect, 'none');
});

for (const [name, title] of [['empty', ''], ['too long', 'x'.repeat(201)], ['wrong type', 17]]) {
  test(`${name} title returns a structured refusal through the declared save tool without writing`, async t => {
    const f = await connect(t);
    const action = f.after.actions.find(action => action.name === 'own_work_create');
    const request = { operationId: randomUUID(), title, text: 'Constructed text.' };
    assert.equal(new Ajv().validate(action.inputSchema, request), false);
    const own = f.after.components.find(component => component.kind === 'own');
    const files = () => readdir(join(f.location, own.folder), { recursive: true });
    const before = await files();
    const reply = await f.client.callTool({ name: action.tool, arguments: request });
    assert.equal(reply.isError, true);
    assert.deepEqual(JSON.parse(reply.content[0].text), reply.structuredContent);
    const refused = reply.structuredContent;
    assert.equal(refused.ok, false); assert.equal(refused.code, 'INVALID_INPUT'); assert.equal(refused.effect, 'none');
    assert.deepEqual(refused.personTexts, {
      sv: 'Rubriken måste vara text med 1 till 200 tecken.',
      en: 'The title must be text between 1 and 200 characters long.',
    });
    assert.equal(refused.message, refused.personTexts.sv);
    assert.deepEqual(await files(), before);
    await assert.rejects(readdir(join(f.location, '_system/own-work')), { code: 'ENOENT' });
  });
}

test('handler validation keeps the save tool bounds and strict fields unchanged', async t => {
  const f = await connect(t);
  const action = f.after.actions.find(action => action.name === 'own_work_create');
  const valid = { operationId: randomUUID(), title: 'Fabricated', text: 'Constructed text.' };
  for (const [request, code] of [
    [{ ...valid, operationId: 'not-a-uuid' }, 'INVALID_INPUT'], [{ ...valid, text: 17 }, 'INVALID_INPUT'],
    [{ ...valid, text: 'x'.repeat(262145) }, 'DOCUMENT_TOO_LARGE'], [{ ...valid, extra: true }, 'INVALID_INPUT'],
    [{ operationId: valid.operationId, title: valid.title }, 'INVALID_INPUT'],
  ]) {
    assert.equal(new Ajv().validate(action.inputSchema, request), false);
    const refused = await call(f.client, action.tool, request);
    assert.equal(refused.code, code); assert.equal(refused.effect, 'none');
  }
  for (const title of ['x', 'x'.repeat(200)]) {
    const request = { ...valid, operationId: randomUUID(), title };
    assert.equal(new Ajv().validate(action.inputSchema, request), true);
    assert.equal((await call(f.client, action.tool, request)).state, 'confirmed');
  }
  const refused = await call(f.client, action.tool, { ...valid, operationId: randomUUID(), title: ' ' });
  assert.equal(refused.code, 'INVALID_PROPERTY_VALUE'); assert.equal(refused.effect, 'none');
});

test('component listing controls offer bilingual folder opening and only reference present bound folders', async t => {
  const f = await connect(t);
  for (const component of f.before.components.filter(component => component.folder))
    assert.equal(component.actions?.some(action => action.name === 'tree.list'), false);
  for (const component of f.after.components.filter(component => component.folder)) {
    const action = component.actions.find(action => action.name === 'tree.list');
    assert.ok(action, component.id);
    assert.deepEqual(action.label, { sv: 'Öppna mapp', en: 'Open folder' });
    assert.equal((await call(f.client, action.tool, action.args)).ok, true, component.id);
  }
  const own = f.after.components.find(component => component.kind === 'own');
  await rm(join(f.location, own.folder), { recursive: true });
  const described = await f.describe();
  const missing = described.components.find(component => component.id === own.id);
  assert.equal(missing.state, 'missing');
  assert.equal(missing.actions.some(action => action.name === 'tree.list'), false);
  for (const component of described.components.filter(component => component.folder && component.id !== own.id)) {
    const action = component.actions.find(action => action.name === 'tree.list');
    assert.ok(action, component.id);
    assert.equal((await call(f.client, action.tool, action.args)).ok, true, component.id);
  }
});

// C18:28 and :83 permit exact whole-native schemas outside the closed subset.
// Explicit exceptions only: a newly offered tool still needs the bounded-form review.
const nativeFormExceptions = new Map([
  ['init_workspace_sek', 'Native confirm is a boolean-or-string union.'],
  ['upgrade_workspace_sek', 'Native confirmation admission is loose; the operation validates it.'],
  ['init_context_sek', 'Native context admission is loose; the context runner validates it.'],
  ['init_course', 'Native course admission is loose; the course runner validates it.'],
  ['material_add_sek', 'Native import admission is loose; material-add validates exact bytes and fields.'],
  ['own_work_list', 'Native workspace reference input is transformed.'],
  ['own_work_read', 'Native target is a nested service/workspace/object reference.'],
  ['own_work_commit', 'Native target and block/property changes use nested objects, arrays and a property map.'],
  ['own_work_operation_read', 'Native historical lookup uses the target/id schema.'],
  ['own_work_operation_recover', 'Native recovery shares the target/id schema with historical reads.'],
]);
function validateDeclaredForm(action, tools) {
  assert.deepEqual(action.inputSchema, tools.find(tool => tool.name === action.tool)?.inputSchema, action.tool);
  new Ajv().compile(action.inputSchema);
  if (!nativeFormExceptions.has(action.tool)) walk(action.inputSchema);
}
test('bounded forms refuse oneOf enum alternatives', () => {
  walk({ enum: ['a'] }, false);
  for (const schema of [{ oneOf: [{ const: 'fabricated' }] },
    { enum: ['a'], oneOf: [{ const: 'a', title: 'Val / Value' }] },
    { enum: ['a'], oneOf: [{ const: 'b', title: 'Val / Value' }] },
    { enum: ['a'], oneOf: [{ const: 'a', title: 'Value', type: 'string' }] }]) assert.throws(() => walk(schema, false));
});

test('an unlisted tool is refused by the bounded-form test even with an equal native schema', () => {
  const inputSchema = { type: 'object', properties: { value: { type: 'string' } } };
  assert.throws(() => validateDeclaredForm({ tool: 'fabricated_unlisted_native', inputSchema },
    [{ name: 'fabricated_unlisted_native', inputSchema }]));
});

test('all declared forms match the native inventory and forms outside the explicit exception list pass bounded checks', async t => {
  const f = await connect(t);
  await writeFile(join(f.location, 'Eget material/Fabricated.txt'), 'Constructed text.');
  const listing = await call(f.client, 'workspace_tree_sek', { depth: 2 });
  const tools = (await f.client.listTools()).tools;
  const matchesInventory = value => {
    if (!value || typeof value !== 'object') return;
    if (value.tool && value.inputSchema) assert.deepEqual(value.inputSchema, tools.find(tool => tool.name === value.tool)?.inputSchema, value.tool);
    for (const child of Object.values(value)) matchesInventory(child);
  };
  for (const reply of [f.before, f.after, listing, await f.context.describe(f.location, 'claude')]) {
    matchesInventory(reply);
    let count = 0;
    schemas(reply, (_schema, action) => { count++; validateDeclaredForm(action, tools); });
    assert.ok(count > 0);
  }
  const contextReply = await call(f.client, 'init_context_sek', { workspaceRef: f.after.workspace, operationId: '60131f52-8f88-5146-a305-a5d3de811d02' });
  assert.equal(contextReply.code, 'NEEDS_CONFIRMATION');
  const confirmed = await call(f.client, 'init_context_sek', { workspaceRef: f.after.workspace, operationId: '60131f52-8f88-5146-a305-a5d3de811d02', confirm: contextReply.confirmation.token });
  matchesInventory(confirmed);
  let count = 0;
  schemas(confirmed, (_schema, action) => { count++; validateDeclaredForm(action, tools); });
  assert.ok(count > 0);
});

test('saving declarations disappear when the checked own folder is missing', async t => {
  const f = await connect(t);
  const own = f.after.components.find(component => component.kind === 'own');
  await rm(join(f.location, own.folder), { recursive: true });
  const described = await f.describe();
  assert.equal(described.actions.some(action => action.name === 'own_work_create'), false);
  assert.equal(described.components.some(component => component.actions?.some(action => action.name === 'own_work_create')), false);
});

test('box declarations offer no save action', async t => {
  const f = await connect(t, 'box');
  assert.equal(f.after.actions.some(action => action.name === 'own_work_create'), false);
  assert.equal((await f.client.listTools()).tools.some(tool => tool.name === 'own_work_create'), false);
});

// The baseline is the declarations served by 7316dcb, before this change.
function originalDeclarations(reply) {
  const strip = value => {
    if (Array.isArray(value)) return value.map(strip);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => !['title', '$schema', 'description'].includes(key)).map(([key, child]) => [key, strip(child)]));
  };
  const components = reply.components.map(component => ({ ...component, ...(component.actions ? { actions: component.actions.filter(action => action.name !== 'tree.list') } : {}) }));
  for (const component of components) if (component.actions?.length === 0) delete component.actions;
  return strip({ components, actions: reply.actions.filter(action => action.name !== 'own_work_create'),
    operations: reply.scopes.map(scope => ({ ref: scope.ref, operations: scope.operations })) });
}
test('served declarations retain the original actions and scope operations apart from declared additions and schema corrections', async t => {
  const f = await connect(t);
  const actual = originalDeclarations(f.after);
  const path = new URL('./fixtures/reader-declarations-009.json', import.meta.url);
  const baseline = JSON.parse(await readFile(path, 'utf8'));
  // Keep the historical fixture intact; spell out the reviewed contract corrections.
  const tools = (await f.client.listTools()).tools;
  assert.equal(tools.some(tool => tool.name === 'init_course'), false, 'This fixture supplies no course runner');
  baseline.operations[0].operations = baseline.operations[0].operations.filter(operation => !['init_workspace_sek', 'upgrade_workspace_sek', 'init_context_sek', 'init_course'].includes(operation.name));
  const createIndex = baseline.operations[0].operations.findIndex(operation => operation.name === 'own_work_create');
  baseline.operations[0].operations.splice(createIndex + 1, 0, {
    name: 'course_folder_create', tool: 'course_folder_create',
    label: { sv: 'Skapa en mapp i kursen', en: 'Create a folder in the course' },
  });
  const listIndex = baseline.operations[0].operations.findIndex(operation => operation.name === 'own_work_list');
  baseline.operations[0].operations.splice(listIndex + 1, 0, {
    name: 'course_overview', tool: 'course_overview', label: { sv: 'Visa kursens innehåll', en: 'Show what the course holds' },
  });
  const reads = new Set(['tree.list', 'file.read', 'lookup', 'sekundanten_start', 'own_work_describe', 'own_work_list', 'course_overview', 'own_work_read', 'own_work_operation_read']);
  const reviewedLabels = {'Lägg till material': 'Add material', 'Läs': 'Read', 'Välj eller anslut en mapp': 'Choose or connect a folder', 'Lägg till Osorterat': 'Add Unsorted', 'Visa mappar och filer': 'Show folders and files', 'Läs en fil': 'Read a file', 'Börja med Sekundanten': 'Start with Sekundanten', 'Hämta metodstöd': 'Get method support', 'Vad kan jag göra?': 'What can I do?', 'Min riktning': 'My direction', 'Skapa en kurs': 'Create a course', 'Visa mitt material': 'Show my material', 'Lista mitt material': 'List my material', 'Läs mitt material': 'Read my material', 'Spara en ny text': 'Save a new text', 'Spara mina ändringar': 'Save my changes', 'Kontrollera en sparning': 'Check a save', 'Slutför en sparning': 'Complete a save'};
  const complete = operation => ({ ...operation, label: typeof operation.label === 'string'
    ? { sv: operation.label, en: reviewedLabels[operation.label] } : operation.label, tool: operation.tool ?? operation.name,
    kind: reads.has(operation.name) ? 'read' : 'operation',
    inputSchema: tools.find(tool => tool.name === (operation.tool ?? operation.name)).inputSchema,
    ...(operation.name === 'material.add' ? { fieldValueLabels: { encoding: { base64: { sv: 'Base64', en: 'Base64' }, 'utf-8': { sv: 'UTF-8-text', en: 'UTF-8 text' } }, '/source/kind': { own: { sv: 'Mitt eget material', en: 'My own material' }, excerpt: { sv: 'Utdrag ur en källa', en: 'Excerpt from a source' } } } } : {}),
    ...(operation.name === 'own_work_create' ? { fieldValueLabels: { stated: {
      learner: { sv: 'Jag', en: 'Me' }, ai: { sv: 'AI', en: 'AI' }, source: { sv: 'En källa', en: 'A source' },
      mixed: { sv: 'Blandat', en: 'Mixed' }, unknown: { sv: 'Osäkert', en: 'Unsure' },
    } } } : {}) });
  baseline.actions.push({ ...complete({ name: 'course_folder_create',
    label: { sv: 'Skapa en mapp i kursen', en: 'Create a folder in the course' } }), operationIdField: 'operationId', effectClass: 'change' });
  for (const scope of baseline.operations) scope.operations = scope.operations.map(operation => complete({ ...operation,
    ...(operation.name === 'lookup' ? { label: { sv: 'Kontrollera en sparning eller ändring', en: 'Check a save or edit' } } : {}) }));
  baseline.components.find(component => component.kind === 'inbox').operations = baseline.components.find(component => component.kind === 'inbox').operations.map(complete);
  const context = baseline.components.find(component => component.kind === 'context');
  context.guide = []; context.actions = []; context.operations = [];
  const clientContext = await f.context.describe(f.location, 'claude');
  assert.ok(clientContext.component.actions.some(action => action.tool === 'support_prepare'));
  for (const name of ['init_workspace_sek', 'upgrade_workspace_sek', 'init_context_sek'])
    assert.ok(f.initialised.scopes[0].operations.some(operation => operation.name === name));
  Object.assign(baseline.components.find(component => component.kind === 'methods'), {
    operations: [complete({ name: 'method.read', label: 'Läs', tool: 'method_read_sek' })],
    state: 'available', stateLabel: { sv: 'Metodstödet är tillgängligt', en: 'Method support is available' },
    presentation: ['list'], listing: { order: null },
  });
  // Optional course logging is a declared schema addition; keep all original required fields and actions.
  let methodSchemas = 0;
  schemas(baseline, schema => {
    if (!schema.properties?.id || !schema.properties?.releaseIdentity) return;
    assert.deepEqual(schema.required, ['id', 'releaseIdentity']);
    schema.properties.course = { type: 'string', maxLength: 4096 }; methodSchemas++;
  });
  assert.ok(methodSchemas >= 3, 'Check the action and scope method forms');
  // Course folder kinds add one optional string to both the action and scope operation.
  const folderForms = [actual.actions.find(action => action.name === 'course_folder_create'),
    ...actual.operations.flatMap(scope => scope.operations).filter(operation => operation.name === 'course_folder_create')];
  assert.equal(folderForms.length, 2);
  for (const { inputSchema } of folderForms) {
    assert.deepEqual(inputSchema.properties.kind, { type: 'string', maxLength: 64 });
    assert.deepEqual(inputSchema.required, ['course', 'name', 'operationId']);
  }
  // Add only the reviewed language maps, after the historical schema corrections above.
  schemas(baseline, (schema, action) => { action.fieldLabels = expectedFieldLabels(schema, action.tool ?? action.name); });
  assert.deepEqual(actual, originalDeclarations({ ...baseline, scopes: baseline.operations }));
});

test('descriptions and person texts state import and refusal facts plainly', async t => {
  const f = await connect(t);
  const tool = (await f.client.listTools()).tools.find(tool => tool.name === 'material_add_sek');
  assert.match(tool.description, /1 MiB/); assert.match(tool.description, /exakta byte.*strikt base64/);
  for (const code of ['CONFIRMATION_TIMEOUT', 'CONFIRMATION_CANCELLED']) {
    assert.equal(typeof f.after.personTexts.codes[code].sv, 'string');
    assert.equal(typeof f.after.personTexts.codes[code].en, 'string');
  }
  const refused = await call(f.client, 'workspace_tree_sek', { scope: 'workspace' });
  assert.equal(refused.ok, false);assert.equal(refused.code,'NOT_FOUND');assert.equal(refused.effect,'none');
  assert.match(refused.personTexts.sv,/AI:n.*anslutna studiemapp/);assert.match(refused.personTexts.en,/AI.*connected study folder/);
  assert.doesNotMatch(refused.message,/scope:workspace/);
  const missing = await call(f.client, 'own_work_operation_read', { target: { serviceId: 'sekundanten', workspaceId: f.after.workspace.slice(10), objectId: randomUUID() }, operationId: randomUUID() });
  assert.equal(missing.code, 'NOT_FOUND'); assert.equal(missing.message, missing.personTexts.sv); assert.ok(missing.personTexts.en);
});

test('read-only Reader declares only offered tools, with Teori and standing lookup retained', async t => {
  const f = await connect(t, 'local', true, true);
  const tools = new Map((await f.reader.listTools()).tools.map(tool => [tool.name, tool]));
  for (const description of [f.before, f.after]) {
    assert.equal(description.readOnly, true);
    for (const owner of [description, ...description.scopes, ...description.components]) {
      for (const action of [...owner.actions ?? [], ...owner.operations ?? []]) {
        assert.ok(tools.has(action.tool), action.tool);
        assert.deepEqual(action.inputSchema, tools.get(action.tool).inputSchema, action.tool);
      }
    }
    const theory = description.components.find(component => component.label === 'Teori');
    assert.equal(theory.operations[0].tool, 'method_read_sek');
  }
  const lookups = f.after.scopes.flatMap(scope => scope.operations).filter(action => action.tool === 'operation_lookup_sek');
  assert.equal(lookups.length, 1);
  assert.equal(lookups[0].kind, 'read');
});

for (const readOnly of [false, true]) test(`offered actions carry person labels for every object input and enum: readOnly ${readOnly}`, async t => {
  const f = await connect(t, 'local', true, readOnly);
  const tools = (await f.reader.listTools()).tools;
  for (const description of [f.before, f.after]) {
    assertLabelledActions(description, tools);
    for (const language of ['sv', 'en']) {
      const selected = { ...description, language, personLanguage: language };
      assert.equal(personLabelsEvidence({ description: selected, reading: selected, tools }).fault, null);
    }
  }
  assertLabelledActions(f.initialised, (await f.client.listTools()).tools);
  const actions = f.after.scopes.flatMap(scope => scope.operations ?? []);
  for (const name of ['own_work_list', 'own_work_read', 'own_work_operation_read']) {
    const action = actions.find(action => action.tool === name);
    assert.ok(action, name);
    for (const property of Object.values(action.inputSchema.properties)) assert.ok(property.title, name);
  }
  if (!readOnly) {
    const action = actions.find(action => action.tool === 'own_work_create');
    assert.deepEqual(Object.keys(action.fieldValueLabels.stated), ['learner', 'ai', 'source', 'mixed', 'unknown']);
    const request = { operationId: randomUUID(), title: 'Constructed label check', text: 'Fabricated text.', stated: 'source' };
    const saved = await call(f.client, action.tool, request);
    assert.equal(saved.state, 'confirmed');
    const read = await call(f.client, 'own_work_read', { target: saved.target });
    assert.equal(read.document.blocks[0].stated, 'source', 'Labels never replace authored values');
  }
});

test('authorship enums inside array items stay plain enums without array pointers', async t => {
  const f = await connect(t), tools = (await f.client.listTools()).tools;
  const create = tools.find(tool => tool.name === 'own_work_create').inputSchema;
  const commit = tools.find(tool => tool.name === 'own_work_commit').inputSchema;
  const expected = ['learner', 'ai', 'source', 'mixed', 'unknown'];
  for (const property of [create.properties.moreParts.items.properties.stated,
    commit.properties.changes.properties.blocks.items.properties.stated,
    commit.properties.changes.properties.blocks.items.properties.moreParts.items.properties.stated]) {
    assert.deepEqual(property.enum, expected);
    assert.equal(Object.hasOwn(property, 'oneOf'), false);
    assert.equal(property.title, 'Stated authorship');
    const validate = new Ajv().compile(property);
    for (const value of expected) assert.equal(validate(value), true);
    assert.equal(validate('fabricated-unsupported-value'), false);
  }
  for (const action of f.after.scopes.flatMap(scope => scope.operations ?? []))
    for (const key of Object.keys(action.fieldValueLabels ?? {})) assert.doesNotMatch(key, /moreParts|blocks/);
});

test('box offered actions carry person labels too', async t => {
  const f = await connect(t, 'box');
  const tools = (await f.reader.listTools()).tools;
  for (const description of [f.before, f.after]) {
    assertLabelledActions(description, tools);
    for (const language of ['sv', 'en']) {
      const selected = { ...description, language, personLanguage: language };
      assert.equal(personLabelsEvidence({ description: selected, reading: selected, tools }).fault, null);
    }
    const actions = description.scopes.flatMap(scope => scope.operations ?? []);
    for (const tool of ['workspace_tree_sek', 'file_read_sek', 'support_discover', 'support_prepare', 'method_read_sek'])
      assert.ok(actions.some(action => action.tool === tool), tool);
  }
});

test('context reply output validation preserves per-language action fields', async t => {
  const f = await connect(t), tools = (await f.client.listTools()).tools;
  const reply = await call(f.client, 'init_context_sek', {
    workspaceRef: f.initialised.workspace.ref, operationId: randomUUID(), confirm: false,
  });
  assert.ok(reply.actions.some(action => action.tool === 'support_prepare'));
  assertLabelledActions(reply, tools);
});
