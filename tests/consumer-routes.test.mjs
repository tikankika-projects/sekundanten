import { testTime } from './time.mjs';
import { assertLabelledActions } from './field-labels.mjs';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, link, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import Ajv from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import { initConfig } from '../dist/init-workspace.js';
import { initWorkspace } from '../vendor/init-basis/basis.mjs';
import { publicationName } from '../dist/publication-temporary.js';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { runDeclarationChecks } from './contract-processes/declarations.mjs';
import { validDeclaredAction, declaredActionEvidence } from './contract-processes/declared-actions.mjs';
import { checkSchemaArtefact, readSchemaArtefact } from './contract-processes/declaration-schema.mjs';
import { rows as readRows, methodReply, methodTools, snapshotWithoutCallLog } from './helpers.mjs';
import { setupTools, call, provision, connect, refusedLaunch } from './consumer-route-fixture.mjs';

for (const route of ['client', 'shell']) test(`real stdio box shape is opt-in and keeps the legacy inventory: ${route}`, async t => {
  const f = await provision(t);
  const { client: original } = await connect(t, f, ['--mode', 'box', '--route', route]);
  const { client: legacy } = await connect(t, f, ['--mode', 'box', '--route', route, '--box-shape', 'legacy']);
  const { client: elements } = await connect(t, f, ['--mode', 'box', '--route', route, '--box-shape', 'elements']);
  const inventory = (await original.listTools()).tools;
  assert.deepEqual((await legacy.listTools()).tools, inventory);
  const selected = (await elements.listTools()).tools;
  assert.deepEqual(selected.filter(tool => !['box_element_read_sek', 'describe_workspace_sek'].includes(tool.name)),
    inventory.filter(tool => tool.name !== 'describe_workspace_sek'));
  assert.deepEqual(Object.keys(selected.find(tool => tool.name === 'describe_workspace_sek').inputSchema.properties), ['cursor']);
  assert.deepEqual(inventory.find(tool => tool.name === 'describe_workspace_sek').inputSchema.properties, {});
  const before = await snapshotWithoutCallLog(f.location);
  for (const [client, amendment] of [[original, '0.0.45'], [legacy, '0.0.45'], [elements, '0.0.49']]) {
    const description = await call(client, 'describe_workspace_sek');
    assert.equal(description.declareAmendment, amendment);
    const inbox = description.components.find(component => component.id === 'inbox');
    if (client === elements) {
      assert.equal(description.navigation.order, null);
      const read = inbox.operations[0], reply = await call(client, read.tool, read.args);
      assert.equal(reply.ok, true);
      assert.equal(reply.scopeRef, read.args.scopeRef);
      assert.equal(reply.componentId, read.args.componentId);
    }
  }
  assert.deepEqual(await snapshotWithoutCallLog(f.location), before);
});

test('real stdio refuses box shape outside box mode and unknown profile values before MCP', async t => {
  const f = await provision(t, false);
  for (const extra of [
    ['--box-shape', 'legacy'], ['--box-shape', 'elements'],
    ['--read-only', 'true', '--box-shape', 'elements'],
    ['--experiment', 'reviewing-and-reworking-text', '--box-shape', 'elements'],
    ['--mode', 'box', '--box-shape', ''], ['--mode', 'box', '--box-shape', 'unknown'],
  ]) assert.match(await refusedLaunch(t, f, extra), /^INCOMPATIBLE_OPTIONS/);
});

// Reply snapshots come from the real stdio connection. The kit remains a
// consumer model: these checks exercise no renderer or resource loader.
async function declarationEvidence(t, description, document, partial, empty) {
  const artefact = await readSchemaArtefact('0.0.45');
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  const validate = ajv.compile(artefact.schema);
  validate(description);
  const errors = validate.errors ?? [];
  assert.deepEqual(errors.map(({ instancePath, keyword, params }) => ({ instancePath, keyword, params })),
    description.callLog ? ['maxBytes', 'retentionDays'].map(missingProperty => ({
      instancePath: '/callLog', keyword: 'required', params: { missingProperty },
    })) : []);
  t.diagnostic(`full describe schema: ${errors.length} errors, only agreed callLog bounds`);
  const hint = ajv.getSchema(artefact.schema.$id + '#/$defs/personView');
  for (const reply of [description, document, partial, empty]) assert.equal(hint(reply.personView), true);
  const generic = { firstSentence: null, view: 'generic', document: undefined };
  const rendered = document.personView.initialView === 'document'
    ? { firstSentence: null, view: 'document', document: { source: document.content, format: 'markdown', view: 'rendered' } } : generic;
  const ranged = { firstSentence: partial.rangeNotice.sv, view: 'document', document: { source: partial.content, format: 'text', view: 'source' } };
  const absent = structuredClone(description); delete absent.personView;
  const unknown = { ...description, personView: { unknown: true } };
  const inputs = new Map([
    ['view-alpha', [description, { ...generic, firstSentence: description.description.sv }]],
    ['view-beta', [document, rendered]],
    ['view-absent', [absent, generic]],
    ['view-unknown', [unknown, generic]],
    ['view-unsafe', [document, rendered]],
    ['view-partial', [partial, ranged]],
    ['view-absent-empty', [empty, generic]],
    ['view-attach-without-feed', [description, { ...generic, firstSentence: description.description.sv }]],
  ]);
  const report = await runDeclarationChecks({
    amendment018Service: { async open(channel) { return { calls: [], async close() {}, async read() {
      return channel === 'schema-artefact' ? { version: '0.0.45', ...artefact } : {};
    } }; } },
    amendment018: { async observe(i) { return { schema: i.schema, fixtures: i.fixtures }; } },
    amendment019Service: { async open(channel) { return { calls: [], async close() {}, async read() {
      const entry = inputs.get(channel);
      return entry ? { data: entry[0], expected: entry[1], description, collection: entry[0] } : {};
    } }; } },
    amendment019: { async observe(i) { return { data: i.data, ...i.expected, source: i.expected.document?.source,
      emptyText: i.collection.emptyText, executable: false, resources: [] }; } },
  });
  for (const element of ['declare.person_view', 'declare.schema_artefact']) {
    const row = report.rows.find(row => row.element === element);
    assert.equal(row.status, 'pass', JSON.stringify(row));
    t.diagnostic(`${element}: ${row.status}; ${row.evidence}`);
  }
  assert.equal(report.modelOnly, true);
  t.diagnostic(`declaration rows: ${JSON.stringify(report.rows.reduce((counts, row) => ({ ...counts, [row.status]: (counts[row.status] ?? 0) + 1 }), {}))}`);
}

test('pinned declaration schema artefacts pass their supplied positive and negative fixtures', async t => {
  for (const version of ['0.0.18', '0.0.19', '0.0.42', '0.0.45']) {
    const verdict = await checkSchemaArtefact(version);
    assert.equal(verdict.status, 'pass', JSON.stringify(verdict));
    t.diagnostic(`${version}: ${JSON.stringify(verdict)}`);
  }
});
// Captured at 12e91c5 before the box presentation change. Hash the exact JSON
// bytes of the local action declarations, excluding unrelated reply metadata.
for (const route of ['client', 'shell', 'reader']) for (const bound of [false, true])
  test(`local browsing declarations retain their original bytes: ${route}/${bound}`, async t => {
    const f = await provision(t, bound), { client } = await connect(t, f,
      ['--route', route === 'reader' ? 'shell' : route, ...(route === 'reader' ? ['--read-only', 'true'] : [])]);
    const reply = await call(client, route === 'client' ? 'init_workspace_sek' : 'describe_workspace_sek',
      route === 'client' ? { location: f.location } : {});
    const bytes = JSON.stringify({ actions: reply.actions,
      scopes: reply.scopes?.map(({ ref, actions, operations }) => ({ ref, actions, operations })),
      components: reply.components?.map(({ id, actions, operations, links }) => ({ id, actions, operations, links })) });
    const digest = createHash('sha256').update(bytes).digest('hex');
    const original = {
      'client/false': 'eb4f971b2fca4bbda6602328cd00d6d6dcdf905bdda794336efb9bdf850e439b',
      'client/true': 'a4fed8c2f35d33a0022c16a03c898851f8957243f45574c19ae279cbd42667e7',
      'shell/false': '9b2ff663c19dc34214aca47263451b2db2a4f9e37ded128973adc5e94aebda08',
      'shell/true': '8ec6f3bbbb6e7e704a27b05e1f71c0ce2098b870cec189d1366b13b15222a22e',
      'reader/false': 'd5e6c58f20683cd93b2157bed915d573c11c5a6f3dcc6f8d44d79fd54bb5be00',
      'reader/true': 'e3810ca17f817d3778bf5375bb605b75123a000b5705ba9b605ccbb44010f8f4',
    };
    assert.equal(digest, original[`${route}/${bound}`]);
    const tree = await call(client, 'workspace_tree_sek');
    for (const entry of tree.entries ?? []) assert.equal(Object.hasOwn(entry, 'label'), false);
  });

for (const route of ['client', 'shell']) for (const bound of [false, true])
  test(`box browsing starts with folders and issued references: ${route}/${bound}`, async t => {
    const f = await provision(t, bound), { client } = await connect(t, f, ['--route', route, '--mode', 'box']);
    const description = await call(client, 'describe_workspace_sek');
    const tools = (await client.listTools()).tools;
    const root = description.actions.find(action => action.name === 'tree.list');
    assert.deepEqual(root.args, { scope: 'scope:workspace' });
    assert.equal(description.actions.some(action => action.name === 'file.read'), false);
    const mapping = description.scopes.find(scope => scope.ref === 'scope:workspace').operations.find(operation => operation.name === 'file.read');
    assert.deepEqual(mapping, { name: 'file.read', tool: 'file_read_sek', aliases: ['workspace_file_sek'] });
    const artefact = await readSchemaArtefact('0.0.45');
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    ajv.compile(artefact.schema);
    assert.equal(ajv.getSchema(artefact.schema.$id + '#/$defs/mappedOperation')(mapping), true);
    for (const component of description.components.filter(component => component.folder)) {
      const opens = (component.actions ?? []).filter(action => action.tool === 'workspace_tree_sek');
      assert.equal(opens.length, bound ? 1 : 0, component.id);
      if (bound) {
        assert.deepEqual(opens[0].args, { scope: 'scope:workspace', under: component.links.find(link => link.rel === 'folder').ref,
          scopeRef: 'scope:workspace', componentId: component.id });
        assert.equal(validDeclaredAction(opens[0], tools, description.language), true);
        assert.equal((await call(client, opens[0].tool, opens[0].args)).ok, true);
      }
    }
    if (!bound) return;
    await mkdir(join(f.location, 'Osorterat', 'Constructed folder'));
    await writeFile(join(f.location, 'Osorterat', 'Constructed.txt'), 'Fabricated browsing content.');
    const listing = await call(client, root.tool, root.args);
    for (const entry of listing.entries) assert.equal(entry.label, entry.name);
    const inbox = listing.entries.find(entry => entry.name === 'Osorterat');
    let page = await call(client, inbox.actions[0].tool, { ...inbox.actions[0].args, limit: 1 });
    const entries = [];
    while (true) {
      for (const entry of page.entries) {
        assert.equal(entry.label, entry.name);
        assert.deepEqual(entry.actions[0].args, entry.kind === 'file' ? { ref: entry.ref } : { scope: 'scope:workspace', under: entry.ref });
        entries.push(entry);
      }
      if (!page.nextCursor) break;
      assert.equal(page.actions[0].args.cursor, page.nextCursor);
      assert.equal(page.actions[0].args.limit, 1);
      page = await call(client, page.actions[0].tool, page.actions[0].args);
    }
    assert.deepEqual(page.actions, []);
    assert.deepEqual(entries.map(entry => entry.name), ['Constructed folder', 'Constructed.txt']);
    const file = entries.find(entry => entry.name === 'Constructed.txt');
    const read = await call(client, file.actions[0].tool, file.actions[0].args);
    assert.equal(read.content, 'Fabricated browsing content.');
    if (route === 'shell') assert.deepEqual(read.personView.document.handOff, { action: 'ai-request.add', textInput: 'text' });
    assert.equal((await call(client, mapping.tool, {})).code, 'INVALID_INPUT');
    await rm(join(f.location, 'portfolio'), { recursive: true });
    const changed = await call(client, 'describe_workspace_sek');
    const missing = changed.components.find(component => component.folder === 'portfolio');
    assert.equal(missing.state, 'missing');
    assert.equal(missing.actions.some(action => action.tool === 'workspace_tree_sek'), false);
  });

for (const route of ['client', 'shell']) for (const mode of ['local', 'box']) for (const bound of [false, true]) {
  test(`all declared actions pass the shared predicate: ${route}/${mode}, bound ${bound}`, async t => {
    const f = await provision(t, bound), { client } = await connect(t, f, ['--route', route, '--mode', mode]);
    const description = await call(client, mode === 'local' && route === 'client' ? 'init_workspace_sek' : 'describe_workspace_sek',
      mode === 'local' && route === 'client' ? { location: f.location } : {});
    const tools = (await client.listTools()).tools;
    const owners = [description, ...description.scopes, ...(description.components ?? [])];
    const actions = owners.flatMap(owner => [...(owner.actions ?? []), ...(owner.operations ?? []).filter(operation => Object.hasOwn(operation, 'kind'))]);
    if (route === 'client' && mode === 'local' && !bound) {
      assert.equal(actions.length, 0);
      assert.equal(tools.some(tool => tool.name === 'describe_workspace_sek'), false);
      const row = (await runDeclarationChecks({})).rows.find(row => row.element === 'declare.operations');
      assert.equal(row.status, 'not testable');
      t.diagnostic('not testable: the unbound local client supplies no action declaration; no shared action-predicate claim.');
      return;
    }
    assert.ok(actions.length, 'The real declaration supplies actions');
    const invalid = actions.filter(action => !validDeclaredAction(action, tools, description.language))
      .map(action => ({ name: action.name, label: action.label, evidence: declaredActionEvidence(action, tools, description.language) }));
    assert.deepEqual(invalid, []);
  });
}

for (const explicit of [false, true]) for (const older of [false, true])
  test(`box save-record age hint preserves its launch policy: explicit ${explicit}, older ${older}`, async t => {
    const f = await provision(t);
    const directory = join(f.location, '_system/own-work/material');
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, randomUUID() + '.json'), JSON.stringify({ format: older ? 1 : 2 }));
    const observed = join(f.parent, 'read-options.json'), preload = join(f.parent, 'read-options.mjs');
    await writeFile(preload, `
      import { Workspace } from ${JSON.stringify(pathToFileURL(resolve('dist/workspace.js')).href)};
      import { writeFile } from 'node:fs/promises';
      const configure = Workspace.configure;
      Workspace.configure = async function (...args) {
        await writeFile(${JSON.stringify(observed)}, JSON.stringify(args[3]));
        return configure.apply(this, args);
      };
    `);
    f.args.unshift('--import', pathToFileURL(preload).href);
    const { client } = await connect(t, f, ['--mode', 'box', ...(explicit ? ['--box-workspace', f.location] : [])]);
    const reply = await call(client, 'describe_workspace_sek');
    assert.equal(reply.personView.firstSentence, '/description');
    assert.equal(Object.hasOwn(reply.personTexts, 'olderStudyFolder'), older);
    assert.equal(reply.readOnly, false);
    assert.equal(JSON.parse(await readFile(observed, 'utf8')).readOnly, explicit);
  });

// Windows admits a complete publication pair to pointer reads; explicit box reads reject its extra link.
for (const explicit of [false, true])
  test(`box save-record inspection observes a publication pair: explicit ${explicit}`, { skip: process.platform !== 'win32' }, async t => {
    const f = await provision(t), directory = join(f.location, '_system/own-work/material');
    await mkdir(directory, { recursive: true });
    const name = randomUUID() + '.json', path = join(directory, name);
    await writeFile(path, JSON.stringify({ format: 1 }));
    await link(path, join(directory, publicationName(name, randomUUID())));
    const { client } = await connect(t, f, ['--mode', 'box', ...(explicit ? ['--box-workspace', f.location] : [])]);
    const reply = await call(client, 'describe_workspace_sek');
    assert.equal(reply.personView.firstSentence, '/description');
    assert.equal(Object.hasOwn(reply.personTexts, 'olderStudyFolder'), !explicit);
    assert.equal(reply.readOnly, false);
  });

for (const route of ['client', 'shell'])
  test(`explicit and pointer box launches read their selected folders on ${route}`, async t => {
    const f = await provision(t), box = join(f.parent, 'box');
    await mkdir(box);
    const config = await initConfig(process.cwd(), undefined, 'fixture', { mode: 'box', boxRoot: box, stateDir: f.state });
    const made = await initWorkspace(config);
    assert.equal(made.ok, true);
    assert.notEqual(made.workspace.ref, f.workspaceRef);
    const relative = 'Osorterat/fabricated.txt';
    await writeFile(join(box, relative), 'Fabricated explicit box content.');
    await writeFile(join(f.location, relative), 'Fabricated pointer box content.');
    const before = await Promise.all([box, f.location].map(snapshotWithoutCallLog));
    for (const explicit of [false, true]) {
      const { client } = await connect(t, f, ['--route', route, '--mode', 'box', ...(explicit ? ['--box-workspace', box] : [])]);
      const description = await call(client, 'describe_workspace_sek');
      assert.equal(description.workspace, explicit ? made.workspace.ref : f.workspaceRef);
      assert.equal(description.readOnly, false);
      const file = await call(client, 'file_read_sek', { ref: workspaceReadRef(relative) });
      assert.equal(file.content, explicit ? 'Fabricated explicit box content.' : 'Fabricated pointer box content.');
      await client.close();
    }
    assert.deepEqual(await Promise.all([box, f.location].map(snapshotWithoutCallLog)), before);
  });

for(const route of ['client','shell'])test(`box instructions name only tools it offers: ${route}`,async t=>{
  const f=await provision(t),{client}=await connect(t,f,['--route',route,'--mode','box']);
  const instructions=client.getInstructions(),tools=(await client.listTools()).tools.map(tool=>tool.name);
  assert.doesNotMatch(instructions,/sekundanten_start|init_workspace_sek|init_context_sek|init_course|own_work_|material_add_sek/);
  for(const name of ['describe_workspace_sek','workspace_tree_sek','file_read_sek',...methodTools]){assert.ok(tools.includes(name));assert.ok(instructions.includes(name));}
  assert.match(instructions,/delivery log/);assert.match(instructions,/administrator/);
});

for (const route of ['client', 'shell']) for (const explicit of [false, true])
  test(`box methods deliver and log only in the bound folder: ${route}, explicit ${explicit}`, async t => {
    const f = await provision(t), { client } = await connect(t, f,
      ['--mode', 'box', '--route', route, ...(explicit ? ['--box-workspace', f.location] : [])]);
    const description = await call(client, 'describe_workspace_sek');
    const theory = description.components.find(component => component.kind === 'methods');
    assert.equal(theory.label, 'Teori');
    assert.ok(theory.items.some(item => item.id === 'entry'));
    assert.equal(theory.operations[0].tool, 'method_read_sek');
    const workspaceTools = description.scopes.find(scope => scope.ref === 'scope:workspace').operations.map(action => action.tool);
    for (const tool of ['support_discover', 'support_prepare']) assert.ok(workspaceTools.includes(tool), tool);
    assert.deepEqual(description.scopes.find(scope => scope.ref === 'scope:methods').operations.map(action => action.tool).sort(),
      ['method_read_sek']);
    for (const tool of (await client.listTools()).tools.filter(tool => methodTools.includes(tool.name))) {
      assert.equal(tool.annotations.readOnlyHint, false, tool.name);
      assert.equal(tool.annotations.destructiveHint, false, tool.name);
    }
    await mkdir(join(f.location, '_system/logs'), { recursive: true });
    await writeFile(join(f.location, '_system/logs/retained.txt'), 'Fabricated retained log neighbour.');
    const before = await snapshotWithoutCallLog(f.location);
    for (const tool of methodTools) {
      const reply = methodReply(await client.callTool({ name: tool,
        arguments: tool === 'support_discover' ? {} : { id: 'entry', releaseIdentity: theory.releaseIdentity } }));
      assert.equal(reply.ok, true, tool);
      assert.equal(reply.folderLog, 'recorded', tool);
      const rows = await readRows(join(f.location, '_system/logs/delivery.jsonl'));
      assert.equal(rows.filter(row => row.requestId === reply.requestId).length, 1, tool);
      assert.deepEqual(rows.at(-1).texts, reply.texts.map(({ id, version, sha256 }) => ({ id, version, sha256 })));
    }
    const after = await snapshotWithoutCallLog(f.location);
    assert.deepEqual(after.filter(([path]) => path !== '_system/logs/delivery.jsonl'), before, 'Only the method delivery log changes');
    assert.equal((await readRows(join(f.location, '_system/logs/delivery.jsonl'))).length, 3);
  });

for (const route of ['client', 'shell']) test(`box methods log a selected course without changing learner files: ${route}`, async t => {
  const f = await provision(t), local = await connect(t, f);
  const request = { workspaceRef: f.workspaceRef, name: 'Fabricated box course', operationId: randomUUID() };
  const proposal = await call(local.client, 'init_course', request);
  const made = await call(local.client, 'init_course', { ...request, confirm: proposal.confirmation.token });
  assert.equal(made.ok, true);
  const course = made.course.folder;
  await local.client.close();
  const { client } = await connect(t, f, ['--mode', 'box', '--route', route]);
  const theory = (await call(client, 'describe_workspace_sek')).components.find(component => component.kind === 'methods');
  await mkdir(join(f.location, '_system/logs'), { recursive: true });
  await writeFile(join(f.location, '_system/logs/retained.txt'), 'Fabricated retained log neighbour.');
  const before = await snapshotWithoutCallLog(f.location);
  for (const tool of methodTools) {
    const reply = methodReply(await client.callTool({ name: tool,
      arguments: tool === 'support_discover' ? {} : { id: 'entry', releaseIdentity: theory.releaseIdentity, course } }));
    assert.equal(reply.ok, true, tool);
    if (tool !== 'support_discover') assert.deepEqual(reply.deliveryCourse, { course, tied: true });
    assert.equal(reply.folderLog, 'recorded');
  }
  const after = await snapshotWithoutCallLog(f.location);
  assert.deepEqual(after.filter(([path]) => !['_system/logs/delivery.jsonl', `${course}/_system/logs/delivery.jsonl`].includes(path)), before);
  assert.equal((await readRows(join(f.location, course, '_system/logs/delivery.jsonl'))).length, 2);
  assert.equal((await readRows(join(f.location, '_system/logs/delivery.jsonl'))).length, 1);
});

for (const route of ['client', 'shell']) test(`unbound box methods refuse without creating a study folder: ${route}`, async t => {
  const f = await provision(t, false), { client } = await connect(t, f, ['--mode', 'box', '--route', route]);
  const theory = (await call(client, 'describe_workspace_sek')).components.find(component => component.kind === 'methods');
  for (const tool of methodTools) {
    const reply = methodReply(await client.callTool({ name: tool,
      arguments: tool === 'support_discover' ? {} : { id: 'entry', releaseIdentity: theory.releaseIdentity } }));
    assert.equal(reply.ok, false);
    assert.equal(reply.code, 'NOT_INITIALISED');
    assert.equal(reply.effect, 'none');
    assert.equal(Object.hasOwn(reply, 'texts'), false);
    assert.equal(Object.hasOwn(reply, 'folderLog'), false);
    assert.match(reply.instructions, /administrator/);
  }
  assert.deepEqual(await readdir(f.allowed), []);
});

test('box method delivery reports log-directory permission refusal', { skip: process.platform === 'win32' }, async t => {
  const f = await provision(t), { client } = await connect(t, f, ['--mode', 'box', '--route', 'shell']);
  const theory = (await call(client, 'describe_workspace_sek')).components.find(component => component.kind === 'methods');
  const logs = join(f.location, '_system/logs');
  await mkdir(logs, { recursive: true });
  const before = await snapshotWithoutCallLog(f.location);
  await chmod(logs, 0o500);
  try {
    const reply = methodReply(await client.callTool({ name: 'method_read_sek',
      arguments: { id: 'entry', releaseIdentity: theory.releaseIdentity } }));
    assert.equal(reply.ok, true);
    assert.ok(reply.texts.length > 0);
    assert.equal(reply.folderLog, 'unavailable');
    assert.deepEqual(await snapshotWithoutCallLog(f.location), before);
  } finally { await chmod(logs, 0o700); }
});

for (const mode of ['local', 'box']) for (const tool of methodTools)
  test(`${mode} ${tool} reports an unavailable delivery log and preserves the method`, async t => {
    const f = await provision(t), { client } = await connect(t, f, ['--mode', mode, '--route', 'shell']);
    const theory = (await call(client, 'describe_workspace_sek')).components.find(component => component.kind === 'methods');
    // A directory at the log filename refuses writes on every supported platform.
    await mkdir(join(f.location, '_system/logs/delivery.jsonl'), { recursive: true });
    const before = await snapshotWithoutCallLog(f.location);
    const reply = methodReply(await client.callTool({ name: tool,
      arguments: tool === 'support_discover' ? {} : { id: 'entry', releaseIdentity: theory.releaseIdentity } }));
    assert.equal(reply.ok, true);
    assert.ok(reply.texts.length > 0);
    assert.equal(reply.folderLog, 'unavailable');
    assert.deepEqual(await snapshotWithoutCallLog(f.location), before);
  });

test('lookup label describes checking a save in both languages', async t => {
  const f = await provision(t), { client } = await connect(t, f, ['--route', 'shell']);
  const description = await call(client, 'describe_workspace_sek');
  const scope = description.scopes.find(scope => scope.ref === 'scope:workspace');
  const label = { sv: 'Kontrollera en sparning eller ändring', en: 'Check a save or edit' };
  assert.deepEqual(scope.operations.find(operation => operation.name === 'lookup').label, label);
  assert.equal([...(scope.actions??[]),...(scope.operations??[])].filter(action=>action.tool==='operation_lookup_sek').length,1);
  assert.equal(scope.actions.some(action => action.name === 'lookup'),false);
});

test('shell refusals supply plain Swedish and English without changing files', async t => {
  const f = await provision(t), { client } = await connect(t, f, ['--route', 'shell']);
  const before = await snapshotWithoutCallLog(f.location);
  const description = await call(client, 'describe_workspace_sek');
  const needs = description.personTexts.codes.NEEDS_CONFIRMATION;
  assert.deepEqual(needs, { sv: 'Du har inte bekräftat det här steget ännu. Inget har ändrats.',
    en: 'You have not confirmed this step yet. Nothing has changed.' });
  const replies = [
    await call(client, 'file_read_sek', { ref: 1 }),
    await call(client, 'file_read_sek', { ref: 'invalid' }),
    await call(client, 'material_add_sek', {}),
    methodReply(await client.callTool({ name: 'method_read_sek', arguments: { id: 'entry', releaseIdentity: 'old' } })),
  ];
  for (const reply of replies) {
    assert.equal(reply.ok, false);
    assert.equal(reply.effect, 'none');
    assert.equal(reply.personView.firstSentence, '/personTexts');
    assert.equal(reply.message, reply.personTexts.sv);
    for (const language of ['sv', 'en']) assert.ok(reply.personTexts[language]?.trim());
  }
  assert.equal(replies[0].personTexts.en, 'The request could not be read. Nothing has changed.');
  assert.equal(replies[3].personTexts.en, 'The release in the request does not match the one running. Nothing was done. Fetch the method support again.');
  assert.deepEqual(await snapshotWithoutCallLog(f.location), before);
});

for (const name of ['Constructed\u202e.md', ...(process.platform === 'win32' ? [] : ['Constructed\n.md'])]) {
  test(`saved sentences after a hand rename use safe prose: ${JSON.stringify(name)}`, async t => {
    const f = await provision(t), { client } = await connect(t, f, ['--route', 'shell']);
    const request = { operationId: randomUUID(), title: 'Constructed rename', text: 'Constructed text.' };
    const saved = await call(client, 'own_work_create', request);
    await rename(join(f.location, saved.folder, saved.name), join(f.location, saved.folder, name));
    const replay = await call(client, 'own_work_create', request);
    assert.equal(replay.state, 'confirmed');
    assert.deepEqual(replay.savedText, { sv: 'Sparat.', en: 'Saved.' });
    assert.equal(replay.name, name);
    assert.equal(replay.message, 'Sparat.');
    const current = await call(client, 'own_work_read', { target: saved.target });
    const edit = { target: saved.target, operationId: randomUUID(), expectedRevision: current.document.revision,
      changes: { properties: { set: { title: 'Constructed edit' } } } };
    const committed = await call(client, 'own_work_commit', edit);
    assert.equal(committed.state, 'confirmed');
    assert.deepEqual(committed.savedText, { sv: 'Sparat.', en: 'Saved.' });
    assert.deepEqual((await call(client, 'own_work_commit', edit)).savedText, committed.savedText);
    const checked = await call(client, 'operation_lookup_sek', { operationId: edit.operationId });
    assert.equal(checked.ok, true); assert.deepEqual(checked.receipt, committed.receipt);
  });
}

test('client read replies do not duplicate text for a document view', async t => {
  const f = await provision(t), { client } = await connect(t, f, ['--route', 'client']);
  const saved = await call(client, 'own_work_create', { operationId: randomUUID(), title: 'Constructed size', text: 'Constructed line.\n'.repeat(1024) });
  const copies = [];
  for (const [tool, args] of [
    ['file_read_sek', { ref: saved.receipt.ref }],
    ['workspace_file_sek', { ref: saved.receipt.ref }],
    ['own_work_read', { target: saved.target }],
  ]) {
    const reply = await client.callTool({ name: tool, arguments: args });
    const data = reply.structuredContent;
    t.diagnostic(`${tool}: reply ${Buffer.byteLength(JSON.stringify(reply))} bytes; data ${Buffer.byteLength(JSON.stringify(data))} bytes`);
    copies.push(Object.hasOwn(tool === 'own_work_read' ? data.document : data, 'body'), Object.hasOwn(data.personView ?? {}, 'document'));
  }
  assert.deepEqual(copies, [false, false, false, false, true, false]);
});

for (const route of ['client', 'shell']) for (const mode of ['local', 'box']) for (const bound of [false, true]) {
  test(`real describe pinned 0.0.45 schema ${mode}/${route}/${bound ? 'bound' : 'unbound'}`, async t => {
    const f = await provision(t, bound), { client } = await connect(t, f, ['--route', route, '--mode', mode]);
    if (mode === 'local' && route === 'client') {
      assert.equal((await client.listTools()).tools.some(tool => tool.name === 'describe_workspace_sek'), false);
      assert.equal((await client.callTool({ name: 'describe_workspace_sek', arguments: {} })).isError, true);
      t.diagnostic('Client describe schema evidence is unavailable: the tool is absent on this route.');
      return;
    }
    const description = await call(client, 'describe_workspace_sek');
    assert.equal(description.declareAmendment, '0.0.45');
    const artefact = await readSchemaArtefact('0.0.45');
    const validate = new Ajv2020({ strict: false, allErrors: true }).compile(artefact.schema);
    validate(description);
    const errors = validate.errors ?? [];
    t.diagnostic(`schema errors: ${errors.length}`);
    assert.deepEqual(errors.map(({ instancePath, keyword, params }) => ({ instancePath, keyword, params })),
      description.callLog ? ['maxBytes', 'retentionDays'].map(missingProperty => ({
        instancePath: '/callLog', keyword: 'required', params: { missingProperty },
      })) : []);
    // The pinned schema must reject a declaration carrying the earlier marker.
    assert.equal(validate({ ...description, declareAmendment: '0.0.19' }), false);
    assert.ok(validate.errors.some(error => error.instancePath === '/declareAmendment'));
    const tools = new Set((await client.listTools()).tools.map(tool => tool.name));
    for (const container of [...description.scopes, ...description.components])
      for (const operation of container.operations ?? []) assert.ok(tools.has(operation.tool), operation.tool);
  });
}

for (const route of ['client', 'shell']) {
  test(`real stdio ${route}: supplied person views preserve source, receipts and technical fields`, async t => {
    const f = await provision(t), { client } = await connect(t, f, ['--route', route]);
    const described = route === 'shell' ? await call(client, 'describe_workspace_sek') : undefined;
    if (described) {
      assert.deepEqual(described.personView, { textFields: ['/description'], firstSentence: '/description', initialView: 'generic' });
      assert.equal(described.description.sv, 'Sekundanten ger metodstöd för ditt lärande och kan spara dina egna texter.');
      assert.ok(described.components.some(component => component.folder === 'Eget material'));
    } else assert.equal((await client.listTools()).tools.some(tool => tool.name === 'describe_workspace_sek'), false);
    const request = { operationId: randomUUID(), title: 'Fabricated view', text: '# Constructed text\n\n<script>inert</script>\n![Inert](https://invalid.example/image)\n' };
    const saved = await call(client, 'own_work_create', request);
    assert.deepEqual(saved.savedText, { sv: `Sparat: ${saved.name}.`, en: `Saved: ${saved.name}.` });
    assert.deepEqual(saved.personView, { textFields: ['/savedText'], firstSentence: '/savedText', initialView: 'generic' });
    assert.equal(saved.receipt.operationId, request.operationId);
    assert.deepEqual(await call(client, 'own_work_create', request), saved);
    const raw = await readFile(join(f.location, saved.folder, saved.name), 'utf8');
    let document, partial;
    for (const tool of ['file_read_sek', 'workspace_file_sek']) {
      const read = await call(client, tool, { ref: saved.receipt.ref });
      assert.equal(read.content, raw);
      assert.equal(read.revision, read.sha256);
      assert.match(read.revision, /^[a-f0-9]{64}$/);
      if (route === 'shell') {
        assert.equal(read.format, 'markdown');
        assert.equal(read.body, '\n# ' + request.title + '\n\n' + request.text);
        assert.doesNotMatch(read.body, /<!-- sek:block:/);
        assert.match(read.body, /<script>inert<\/script>/);
        assert.deepEqual(read.personView, { textFields: [], initialView: 'document', document: { field: '/content', bodyField: '/body', format: 'markdown', view: 'rendered' } });
      } else {
        assert.equal(Object.hasOwn(read, 'body'), false);
        assert.equal(Object.hasOwn(read.personView, 'document'), false);
      }
      document = read;
      partial = await call(client, tool, { ref: saved.receipt.ref, range: { offset: 0, length: 3 } });
      assert.equal(partial.revision, read.revision);
      assert.deepEqual(partial.range, { offset: 0, length: 3 });
      if (route === 'shell') {
        assert.deepEqual(partial.personView.document, { field: '/content', format: 'text', view: 'source' });
        assert.equal(partial.personView.firstSentence, '/rangeNotice');
        assert.match(partial.rangeNotice.en, /Only part of the file is shown/);
      } else assert.equal(partial.personView.initialView, 'generic');
    }
    const native = await call(client, 'own_work_read', { target: saved.target });
    if (route === 'shell') assert.equal(native.document.content, raw);
    if (route === 'shell') {
      assert.deepEqual(native.personView.document, { field: '/document/content', bodyField: '/document/body', format: 'markdown', view: 'rendered' });
      assert.equal(native.document.body, '\n# ' + request.title + '\n\n' + request.text);
    }
    else {
      assert.equal(native.document.body, raw.slice(raw.indexOf('\n---\n') + 5));
      assert.equal(Object.hasOwn(native.document, 'content'), false);
      assert.equal(Object.hasOwn(native, 'personView'), false);
      assert.equal(Object.hasOwn(native, 'format'), false);
    }
    if (route === 'shell') assert.equal(native.format, 'markdown');
    const settled = await call(client, 'operation_lookup_sek', { operationId: request.operationId });
    assert.deepEqual(settled.receipt, saved.receipt);
    const edit = { target: saved.target, operationId: randomUUID(), expectedRevision: native.document.revision,
      changes: { properties: { set: { title: 'Constructed revision', note: 'Constructed property' } } } };
    const committed = await call(client, 'own_work_commit', edit);
    assert.equal(committed.state, 'confirmed');
    const after = await call(client, 'own_work_read', { target: saved.target });
    assert.equal(after.document.properties.note, 'Constructed property');
    if (route === 'shell') {
      assert.match(after.document.content, /Constructed property/);
      assert.doesNotMatch(after.document.body, /Constructed property|<!-- sek:block:/);
    }
    assert.deepEqual(committed.savedText, saved.savedText);
    assert.deepEqual(committed.personView, saved.personView);
    assert.deepEqual(await call(client, 'own_work_commit', edit), committed);
    assert.deepEqual((await call(client, 'own_work_operation_read', { target: saved.target, operationId: edit.operationId })).receipt, committed.receipt);
    const refused = await call(client, 'file_read_sek', { ref: 'invalid' });
    assert.equal(refused.personView.firstSentence, '/personTexts');
    assert.equal(typeof refused.message, 'string');
    const notFile = await call(client, 'file_read_sek', { ref: 'scope:workspace' });
    assert.equal(notFile.code, 'NOT_A_FILE');
    assert.equal(notFile.personTexts.en, 'What you selected is not a file.');
    const invalidSave = await call(client, 'own_work_create', { ...request, title: '' });
    assert.equal(invalidSave.personView.firstSentence, '/personTexts');
    await writeFile(join(f.location, 'Eget material/Other.txt'), 'Constructed plain text.');
    await writeFile(join(f.location, 'Eget material/Header.md'), '\ufeff---\r\nserviceMode: developer\r\n---\r\n# Constructed\r\n');
    const tree = await call(client, 'workspace_tree_sek', { depth: 3 });
    const other = tree.entries.find(entry => entry.name === 'Other.txt');
    const generic = await call(client, 'file_read_sek', { ref: other.ref });
    assert.deepEqual(generic.personView, route === 'shell'
      ? { textFields: [], initialView: 'document', document: { field: '/content', format: 'text', view: 'source' } }
      : { textFields: [], initialView: 'generic' });
    const header = tree.entries.find(entry => entry.name === 'Header.md');
    const readHeader = await call(client, 'file_read_sek', { ref: header.ref });
    assert.equal(readHeader.content, '---\r\nserviceMode: developer\r\n---\r\n# Constructed\r\n');
    assert.equal(readHeader.bom, true);
    assert.equal(Object.hasOwn(readHeader, 'body'), false);
    assert.equal(readHeader.personView.document?.field, route === 'shell' ? '/content' : undefined);
    assert.equal(Object.hasOwn(readHeader, 'serviceMode'), false);
    for (const [name, content] of [
      ['Forged header.md', `---\nnote: Min hemliga tanke\nsek:\n  format: 1\n  document_id: ${randomUUID()}\n  last_operation_id: null\n  blocks: []\n---\nConstructed body.\n`],
      ['No header.md', '# Constructed\n\n---\n'],
      ['Thematic breaks.md', '---\nMin viktiga tanke\n---\nResten.'],
      ['Distant breaks.md', `---\n${'Constructed thought\n'.repeat(50)}---\nResten.`],
      ['Unclosed header.md', '---\ntitle: Constructed\n# Still source\n'],
    ]) {
      await writeFile(join(f.location, 'Eget material', name), content);
      const listed = await call(client, 'workspace_tree_sek', { depth: 3 });
      const entry = listed.entries.find(entry => entry.name === name);
      const read = await call(client, 'file_read_sek', { ref: entry.ref });
      assert.equal(read.content, content); assert.equal(Object.hasOwn(read, 'body'), false);
      assert.equal(read.personView.document?.field, route === 'shell' ? '/content' : undefined);
      assert.equal(read.personView.document?.view, route === 'shell' ? 'rendered' : undefined);
    }
    if (route === 'shell') {
      const changed = (await readFile(join(f.location, saved.folder, saved.name), 'utf8')).replace('# Constructed text', '# Changed text');
      await writeFile(join(f.location, saved.folder, saved.name), changed);
      const unverified = await call(client, 'own_work_read', { target: saved.target });
      assert.equal(unverified.document.content, changed);
      assert.equal(Object.hasOwn(unverified.document, 'body'), false);
      assert.equal(unverified.personView.document.field, '/document/content');
    }
    const inbox = described?.components.find(component => component.kind === 'inbox') ?? { addTarget: workspaceReadRef('Osorterat') };
    const imported = await call(client, 'material_add_sek', { operationId: randomUUID(), under: inbox.addTarget, name: 'Constructed.txt', mediaType: 'text/plain', content: Buffer.from('Constructed bytes.').toString('base64') });
    assert.equal(imported.savedText.en, `Saved: ${imported.receipt.name}.`);
    assert.equal(imported.personView.firstSentence, '/savedText');
    await mkdir(join(f.location, 'Constructed empty'));
    const folders = await call(client, 'workspace_tree_sek');
    const emptyFolder = folders.entries.find(entry => entry.name === 'Constructed empty');
    const empty = await call(client, 'workspace_tree_sek', { under: emptyFolder.ref });
    if (route === 'shell') await declarationEvidence(t, described, document, partial, empty);
  });
  test(`real stdio ${route}: unbound view supplies its exact sentence and truthful setup actions`, async t => {
    const f = await provision(t, false), { client, questions } = await connect(t, f, ['--route', route]);
    if (route === 'shell') {
      const reply = await call(client, 'describe_workspace_sek');
      assert.deepEqual(reply.personTexts.workspaceNotSetUp, { sv: 'Din studiemapp har inte satts upp ännu. Sätt upp den i din AI-app.', en: 'Your study folder is not set up yet. Set it up in your AI app.' });
      assert.deepEqual(reply.personView, { textFields: ['/personTexts/workspaceNotSetUp'], firstSentence: '/personTexts/workspaceNotSetUp', initialView: 'generic' });
      assert.equal(reply.workspace, null);
    } else {
      const start = await call(client, 'sekundanten_start');
      assert.equal(start.workspaceRef, null); assert.equal(start.folder.binding, 'unbound');
      assert.equal(start.tools.init_workspace_sek, 'available');
      t.diagnostic('No describe person-view declaration is available on the local client route.');
    }
    const tools = (await client.listTools()).tools.map(tool => tool.name);
    assert.equal(tools.includes('init_workspace_sek'), route === 'client');
    assert.equal(questions(), 0);
  });
}

for (const route of ['client', 'shell']) for (const mode of ['local', 'box']) {
  test(`real stdio ${mode}/${route}: declared folder opening, continuation and scoped empty text`, async t => {
    const f = await provision(t), folder = join(f.location, 'Fabricated browsing');
    await mkdir(join(folder, 'Empty'), { recursive: true });
    await mkdir(join(folder, 'Withheld'));
    await mkdir(join(folder, 'Withheld', '.journal'));
    await writeFile(join(folder, 'Withheld', '.journal', 'fabricated.json'), '{}');
    for (const name of ['a.txt', 'b.txt', 'c.txt']) await writeFile(join(folder, name), `Fabricated ${name}.\n`);
    const { client } = await connect(t, f, ['--route', route, '--mode', mode]);
    const tools = (await client.listTools()).tools, ajv = new Ajv();
    const baseNotice = 'Det här är en testversion av Sekundanten. Den kan ändras och innehålla fel.';
    const fileNotice = 'Om AI:n inte har hela filen oförändrad lägger du den själv i Osorterat.';
    const notice = mode === 'box' || route === 'shell' ? baseNotice : `${baseNotice} ${fileNotice}`;
    const hasDescribe = mode === 'box' || route === 'shell';
    const described = await call(client, hasDescribe ? 'describe_workspace_sek' : 'sekundanten_start');
    assert.equal(mode === 'box' ? described.notice.sv : described.notice, notice);
    if (hasDescribe) {
      assert.equal(described.serviceMode, 'ordinary');
      assert.equal(described.declareAmendment, '0.0.45');
      assertLabelledActions(described, tools, { mode });
    } else assert.equal(tools.some(tool => tool.name === 'describe_workspace_sek'), false);
    assert.ok(client.getInstructions().includes(`test-version notice returned by ${hasDescribe ? 'describe_workspace_sek' : 'sekundanten_start'} once at the start, in their announced language`));
    assert.equal(client.getInstructions().includes(fileNotice), false);
    if (mode === 'local') assert.match(tools.find(tool => tool.name === 'material_add_sek').description,
      /Never retype or re-encode a file yourself/);
    const before = await snapshotWithoutCallLog(f.location);
    const invoke = async action => {
      assertLabelledActions({ actions: [action] }, tools, { mode });
      assert.equal(action.kind, 'read');
      for (const language of ['sv', 'en']) assert.ok(action.label[language]?.trim());
      if (mode === 'local') assert.deepEqual(action.inputSchema, tools.find(tool => tool.name === action.tool)?.inputSchema);
      assert.equal(validDeclaredAction(action, tools, 'sv', described.declareAmendment), true);
      assert.equal(action.inputSchema.$schema, mode === 'box' && ['workspace_tree_sek', 'file_read_sek'].includes(action.tool)
        ? 'https://json-schema.org/draft/2020-12/schema' : 'http://json-schema.org/draft-07/schema#');
      const checkSchema = schema => {
        for (const key of ['$ref', 'allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else']) assert.equal(Object.hasOwn(schema, key), false);
        for (const child of Object.values(schema.properties ?? {})) checkSchema(child);
      };
      checkSchema(action.inputSchema);
      const validator = action.inputSchema.$schema === 'https://json-schema.org/draft/2020-12/schema' ? new Ajv2020() : ajv;
      assert.equal(validator.compile(action.inputSchema)(action.args), true);
      return call(client, action.tool, action.args);
    };
    const root = await call(client, 'workspace_tree_sek');
    assert.equal(root.ok, true, JSON.stringify(root));
    assertLabelledActions(root, tools, { mode });
    for (const entry of root.entries) {
      assert.equal(entry.actions.length, 1);
      const action = entry.actions[0];
      if (entry.kind === 'folder') {
        assert.equal(action.tool, 'workspace_tree_sek');
        assert.deepEqual(action.args, { scope: 'scope:workspace', under: entry.ref });
      } else assert.deepEqual(action.args, { ref: entry.ref });
    }
    const selected = root.entries.find(entry => entry.name === 'Fabricated browsing');
    const rootPage = await call(client, 'workspace_tree_sek', { limit: 1 });
    assertLabelledActions(rootPage, tools, { mode });
    assert.deepEqual(rootPage.actions[0].args, { limit: 1, cursor: rootPage.nextCursor });
    assert.equal((await invoke(rootPage.actions[0])).ok, true);
    const opened = await invoke(selected.actions[0]);
    assert.equal(opened.ok, true); assert.equal(opened.under, selected.ref);
    assert.deepEqual(opened.entries.map(entry => entry.name), ['Empty', 'Withheld', 'a.txt', 'b.txt', 'c.txt']);
    assert.equal(Object.hasOwn(opened, 'emptyText'), false);
    for (const entry of opened.entries) {
      const read = await invoke(entry.actions[0]);
      assert.equal(read.ok, true);
      if (entry.name === 'Empty') {
        assert.deepEqual(read.entries, []); assert.equal(read.nextCursor, null); assert.equal(read.withheld, 0);
        assert.deepEqual(read.emptyText, { sv: 'Mappen är tom.', en: 'This folder is empty.' });
      } else if (entry.name === 'Withheld') {
        assert.deepEqual(read.entries, []); assert.equal(read.withheld, 1);
        assert.equal(Object.hasOwn(read, 'emptyText'), false);
      } else assert.match(read.content, /Fabricated/);
    }
    const args = { scope: 'scope:workspace', under: selected.ref, depth: 2, limit: 2 };
    let page = await call(client, 'workspace_tree_sek', args);
    const paths = [];
    for (let count = 0; ; count++) {
      assert.ok(count < 10); assert.equal(page.ok, true);
      paths.push(...page.entries.map(entry => entry.path));
      assert.equal(Object.hasOwn(page, 'emptyText'), false);
      assert.equal(page.entries.some(entry => Object.hasOwn(entry, 'emptyText')), false);
      if (!page.nextCursor) { assert.deepEqual(page.actions, []); break; }
      assert.equal(page.actions.length, 1);
      assert.equal(page.actions[0].tool, 'workspace_tree_sek');
      assert.deepEqual(page.actions[0].args, { ...args, cursor: page.nextCursor });
      page = await invoke(page.actions[0]);
    }
    assert.equal(page.withheld, 1);
    assert.deepEqual(paths, opened.entries.map(entry => entry.path));
    const empty = opened.entries.find(entry => entry.name === 'Empty');
    await rm(join(folder, 'Empty'), { recursive: true });
    const missing = await invoke(empty.actions[0]);
    assert.equal(missing.ok, false); assert.equal(missing.code, 'NOT_FOUND');
    assert.equal(Object.hasOwn(missing, 'emptyText'), false);
    // Restore the fabricated directory before comparing material state.
    await mkdir(join(folder, 'Empty'));
    if (mode === 'box') {
      assert.deepEqual(tools.map(tool => tool.name), [...methodTools,
        ...(route === 'shell' ? ['service_course_read_sek', 'ai_request_add_sek', 'ai_request_add_workspace_sek', 'memo_add_sek', 'ai_request_drop_sek', 'memos_read_sek', 'ai_requests_read_sek']
          : ['ai_request_done_sek', 'ai_request_drop_sek', 'memos_read_sek', 'ai_requests_read_sek', 'next_step_sek']),
        'describe_workspace_sek', 'operation_lookup_sek', 'workspace_tree_sek', 'file_read_sek', 'workspace_file_sek']);
      assert.deepEqual(await snapshotWithoutCallLog(f.location), before);
    }
  });
}

for (const route of ['client', 'shell']) for (const connectionMode of ['local-stdio', 'bridged']) {
  test(`real stdio ${route}/${connectionMode}: inventory, declarations, reads, saves and caller`, { timeout: testTime(process.platform === 'win32' ? 180_000 : 60_000) }, async t => {
    const f = await provision(t), interactive = route === 'client' && connectionMode === 'local-stdio';
    // Even a consumer claiming elicitation cannot enable it on shell or bridged routes.
    const { client, questions } = await connect(t, f, ['--route', route, '--connection-mode', connectionMode, '--client-label', 'nova'], { elicitation: { form: {} } });
    const described = route === 'shell' ? await call(client, 'describe_workspace_sek') : undefined;
    if (described) {
      assert.equal(described.route, route); assert.equal(described.connectionMode, connectionMode);
      assert.equal(Object.hasOwn(described, 'gateOverride'), false); assert.deepEqual(described.gate, { running: false });
      assert.match(described.authenticationText.en, /has not verified who you are/);
      assert.match(described.authenticationText.en, /no special role/);
    }
    const tools = (await client.listTools()).tools.map(tool => tool.name);
    assert.equal(tools.includes('describe_workspace_sek'), route === 'shell');
    for (const name of setupTools) assert.equal(tools.includes(name), interactive, name);
    if (described) for (const name of setupTools) assert.equal(JSON.stringify(described).includes(name), false, name);
    const operationId = randomUUID();
    const saved = await call(client, 'own_work_create', { operationId, title: 'Fabricated route text', text: 'Constructed route content.\n' });
    assert.equal(saved.state, 'confirmed');
    assert.equal((await call(client, 'operation_lookup_sek', { operationId })).state, 'confirmed');
    const tree = await call(client, 'workspace_tree_sek', { scope: 'scope:workspace', depth: 3 });
    const entry = tree.entries.find(entry => entry.name === saved.name); assert.ok(entry);
    assert.match((await call(client, 'file_read_sek', { ref: entry.ref })).content, /Constructed route content/);
    const inbox = described?.components.find(component => component.kind === 'inbox') ?? { addTarget: workspaceReadRef('Osorterat') };
    assert.equal(tools.includes('material_add_sek'), true);
    const bytes = Buffer.from('Fabricated exact bytes.\n');
    const added = await call(client, 'material_add_sek', { operationId: randomUUID(), under: inbox.addTarget,
      name: 'fabricated.txt', mediaType: 'text/plain', content: bytes.toString('base64') });
    assert.equal(added.receipt?.outcome, 'confirmed');
    assert.equal(added.receipt.scan, 'unscanned');
    assert.deepEqual(await readFile(join(f.location, 'Osorterat', added.receipt.name)), bytes);
    if (interactive) {
      await call(client, 'init_context_sek', { workspaceRef: f.workspaceRef, operationId: '72967461-a21e-5caa-a0c5-df9830389647' });
      assert.equal(questions(), 1);
    } else {
      const refused = await client.callTool({ name: 'init_context_sek', arguments: { workspaceRef: f.workspaceRef, operationId: '72967461-a21e-5caa-a0c5-df9830389647', confirm: true } });
      assert.equal(refused.isError, true); assert.equal(questions(), 0);
    }
    await client.close();
    const rows = await readRows(join(f.location, '_system/logs/events.jsonl'));
    assert.deepEqual(rows.find(row => row.operationId === operationId).caller, { route, client: 'nova' });
    const calls = await readRows(join(f.location, '_system/logs/calls.jsonl'));
    assert.ok(calls.some(row => row.tool === 'own_work_create'));
    assert.ok(calls.every(row => row.caller.route === route && row.caller.client === 'nova'));
  });
}

test('default client route cannot be promoted by clientInfo, a label or request fields', async t => {
  const f = await provision(t), { client } = await connect(t, f, ['--client-label', 'nova']);
  const operationId = randomUUID();
  const saved = await call(client, 'own_work_create', { operationId, title: 'Fabricated route binding', text: 'Constructed route evidence.\n' });
  assert.equal(saved.receipt.caller.route, 'client');
  assert.equal((await client.listTools()).tools.some(tool => tool.name === 'describe_workspace_sek'), false);
  const reply = await client.callTool({ name: 'describe_workspace_sek', arguments: { route: 'shell', connectionMode: 'local-stdio' } });
  assert.equal(reply.isError, true);
  assert.equal((await call(client, 'operation_lookup_sek', { operationId })).receipt.caller.route, 'client');
});

for (const route of ['client', 'shell']) for (const connectionMode of ['local-stdio', 'bridged']) {
  test(`real stdio box bounds folder, method and notes tools, plus the course on shell, on ${route}/${connectionMode}`, async t => {
    const f = await provision(t), { client } = await connect(t, f, ['--mode', 'box', '--route', route, '--connection-mode', connectionMode]);
    const reply = await call(client, 'describe_workspace_sek');
    assert.equal(reply.route, route); assert.equal(reply.connectionMode, connectionMode); assert.equal(reply.readOnly, false);
    assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(),
      ['describe_workspace_sek', 'file_read_sek', ...methodTools, 'workspace_file_sek', 'workspace_tree_sek',
        'ai_request_drop_sek', 'ai_requests_read_sek', 'memos_read_sek', 'operation_lookup_sek',
        ...(route === 'shell' ? ['service_course_read_sek', 'ai_request_add_sek', 'ai_request_add_workspace_sek', 'memo_add_sek'] : ['ai_request_done_sek', 'next_step_sek'])].sort());
    assert.equal((await call(client, 'workspace_tree_sek', { scope: 'scope:workspace' })).ok, true);
  });
}

test('shell without a configured folder says so and offers no setup action', async t => {
  const f = await provision(t, false), { client } = await connect(t, f, ['--route', 'shell']);
  const reply = await call(client, 'describe_workspace_sek');
  assert.equal(reply.workspace, null);
  assert.equal(reply.message, 'Din studiemapp har inte satts upp ännu. Sätt upp den i din AI-app.');
  assert.equal(reply.personTexts.workspaceNotSetUp.en, 'Your study folder is not set up yet. Set it up in your AI app.');
  for (const tool of setupTools) assert.equal(JSON.stringify(reply).includes(tool), false);
});
