import assert from 'node:assert/strict';
import { mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { initConfig } from '../dist/init-workspace.js';
import { initWorkspace } from '../vendor/init-basis/basis.mjs';
import { logFixture } from './log-fixture.mjs';
import Ajv2020 from 'ajv/dist/2020.js';
import { schemaRestricts } from './contract-processes/declared-actions.mjs';
import { nova } from './nova-reader-fixture.mjs';
import { snapshot } from './helpers.mjs';
import { boxShapeConfiguration } from '../dist/service-config.js';
import { WorkspaceRead } from '../dist/workspace-read.js';
import { notesRefusalTexts } from '../dist/notes-texts.js';
import { pagedReadEvidence } from './contract-processes/amendment021.mjs';

async function box(t, route = 'shell', boxShape = 'elements') {
  const f = await logFixture(t, { mode: 'box', route, boxShape });
  await mkdir(f.root);
  const made = await initWorkspace(await initConfig(process.cwd(), undefined, 'fixture', {
    mode: 'box', boxRoot: f.root, stateDir: f.init.config.stateDir,
  }));
  assert.equal(made.ok, true);
  await f.check.bind(f.root, made.workspace.ref);
  return f;
}

for (const route of ['shell', 'client']) test(`opt-in box elements have one exact bound read: ${route}`, async t => {
  const f = await box(t, route);
  await writeFile(join(f.root, 'Osorterat', 'Fabricated.txt'), 'Fabricated reading.\n');
  const description = await f.call('describe_workspace_sek');
  assert.equal(description.declareAmendment, '0.0.49');
  assert.equal(description.navigation.order, null);
  const elements = description.components.filter(component => component.folder && component.id !== 'context');
  assert.deepEqual(elements.map(element => element.id), ['courses', 'templates', 'portfolio', 'own', 'inbox']);
  const inventory = (await f.sdk.listTools()).tools;
  const tool = inventory.find(tool => tool.name === 'box_element_read_sek');
  assert.deepEqual(Object.keys(tool.inputSchema.properties), ['scopeRef', 'componentId', 'cursor']);
  assert.deepEqual(tool.inputSchema.required, ['scopeRef', 'componentId']);
  assert.equal(tool.inputSchema.additionalProperties, false);
  const validate = new Ajv2020().compile(tool.inputSchema);
  const offered = nova?.declaredActions(description, inventory);
  for (const element of elements) {
    assert.deepEqual(element.presentation, []);
    assert.equal(element.operations.length, 1);
    const read = element.operations[0];
    assert.equal(read.tool, 'box_element_read_sek');
    assert.equal(read.kind, 'read');
    assert.deepEqual(read.args, { scopeRef: 'scope:workspace', componentId: element.id });
    assert.deepEqual(Object.keys(read.inputSchema.properties), Object.keys(read.args));
    assert.deepEqual(read.inputSchema.required, Object.keys(read.args));
    assert.equal(read.inputSchema.additionalProperties, false);
    assert.equal(schemaRestricts(read.inputSchema, tool.inputSchema, description.declareAmendment), true);
    assert.equal(validate(read.args), true);
    if (nova) {
      assert.equal(nova.elementShape(description, read.args.scopeRef, element.id), 'new');
      assert.equal(nova.restricts(read.inputSchema, tool.inputSchema, description.declareAmendment), true);
      assert.ok(nova.componentBoundRead(description, offered, read.args, { navigation: true }));
    }
    const navigation = description.navigation.items.filter(item => item.scopeRef === read.args.scopeRef && item.componentId === read.args.componentId);
    assert.equal(navigation.length, 1);
    const reply = await f.call(read.tool, read.args);
    assert.equal(reply.ok, true);
    assert.equal(reply.scopeRef, read.args.scopeRef);
    assert.equal(reply.componentId, read.args.componentId);
    assert.equal(reply.format, 'json');
    assert.ok(Array.isArray(reply.content.entries));
    assert.equal(Object.hasOwn(reply.personView, 'initialView'), false);
    if (element.id === 'inbox') assert.equal(reply.content.entries[0].label, 'Fabricated.txt');
  }
  for (const request of [{}, { scopeRef: 'scope:workspace' }, { scopeRef: 7, componentId: 'own' },
    { scopeRef: 'scope:workspace', componentId: 'own', under: 'scope:workspace' }]) {
    assert.equal(validate(request), false);
    assert.equal((await f.sdk.callTool({ name: tool.name, arguments: request })).isError, true);
  }
  if (nova) t.diagnostic('NOVA read-only declaration helpers accept every exact bound element read; no client or bench launch.');
});

test('box shape is a strict trusted option and defaults to legacy', () => {
  assert.equal(boxShapeConfiguration(undefined, 'box'), 'legacy');
  assert.equal(boxShapeConfiguration(undefined, 'local'), 'legacy');
  assert.equal(boxShapeConfiguration('legacy', 'box'), 'legacy');
  assert.equal(boxShapeConfiguration('elements', 'box'), 'elements');
  for (const value of ['', 'unknown', 'ELEMENTS', 'false', 'legacy', 'elements']) {
    assert.throws(() => boxShapeConfiguration(value, 'local'), { code: 'INCOMPATIBLE_OPTIONS' });
    if (!['legacy', 'elements'].includes(value)) assert.throws(() => boxShapeConfiguration(value, 'box'), { code: 'INCOMPATIBLE_OPTIONS' });
  }
});

test('unknown, unissued and cross-scope pairs refuse without content or effects', async t => {
  const f = await box(t), before = await snapshot(f.root);
  const unissued = await f.call('box_element_read_sek', { scopeRef: 'scope:workspace', componentId: 'own' });
  assert.equal(unissued.code, 'NOT_FOUND');
  await f.call('describe_workspace_sek');
  for (const pair of [
    { scopeRef: 'scope:workspace', componentId: 'missing' },
    { scopeRef: 'scope:methods', componentId: 'own' },
    ...['methods', 'context', 'memos', 'ai-requests', 'service-course'].map(componentId => ({ scopeRef: 'scope:workspace', componentId })),
  ]) {
    const reply = await f.call('box_element_read_sek', pair);
    assert.equal(reply.ok, false);
    assert.equal(reply.effect, 'none');
    assert.equal(reply.code, 'NOT_FOUND');
    assert.equal(reply.scopeRef, pair.scopeRef);
    assert.equal(reply.componentId, pair.componentId);
    assert.equal(Object.hasOwn(reply, 'content'), false);
    assert.equal(Object.hasOwn(reply.personView, 'initialView'), false);
  }
  assert.deepEqual(await snapshot(f.root), before);
});

for (const defect of ['missing', 'renamed', 'replaced', ...(process.platform === 'win32' ? [] : ['linked'])])
  test(`issued pair refuses a ${defect} folder and refresh keeps its factual state`, async t => {
    const f = await box(t);
    const description = await f.call('describe_workspace_sek');
    const read = description.components.find(component => component.id === 'own').operations[0];
    const folder = join(f.root, 'Eget material'), moved = join(f.root, 'Fabricated moved');
    if (defect === 'missing') await rm(folder, { recursive: true });
    else {
      await rename(folder, moved);
      if (defect === 'replaced') await mkdir(folder);
      if (defect === 'linked') await symlink(moved, folder, 'dir');
    }
    const before = await snapshot(f.root);
    const refused = await f.call(read.tool, read.args);
    assert.equal(refused.code, 'NOT_FOUND');
    assert.equal(refused.effect, 'none');
    assert.equal(Object.hasOwn(refused, 'content'), false);
    const refreshed = await f.call('describe_workspace_sek');
    const element = refreshed.components.find(component => component.id === 'own');
    assert.equal(element.state, defect === 'replaced' ? 'present' : defect === 'linked' ? 'unknown' : 'missing');
    assert.ok(element.stateLabel.en);
    assert.deepEqual(await snapshot(f.root), before);
    assert.equal((await f.call(read.tool, read.args)).ok, defect === 'replaced');
  });

test('workspace unbinding and marker changes invalidate issued pairs', async t => {
  const f = await box(t), description = await f.call('describe_workspace_sek');
  const read = description.components.find(component => component.id === 'own').operations[0];
  const marker = join(f.root, '.sekundanten.json'), bytes = await readFile(marker);
  await writeFile(marker, Buffer.concat([bytes, Buffer.from('\n')]));
  assert.equal((await f.call(read.tool, read.args)).code, 'NOT_FOUND');
  await writeFile(marker, bytes);
  f.check.unbind();
  assert.equal((await f.call(read.tool, read.args)).code, 'NOT_FOUND');
});

test('rebinding never reuses a previous workspace offer before a fresh describe', async t => {
  const f = await box(t), description = await f.call('describe_workspace_sek');
  const read = description.components.find(component => component.id === 'own').operations[0];
  const another = join(f.allowed, 'another');
  await mkdir(another);
  const made = await initWorkspace(await initConfig(process.cwd(), undefined, 'fixture', {
    mode: 'box', boxRoot: another, stateDir: f.init.config.stateDir,
  }));
  assert.equal(made.ok, true);
  await f.check.bind(another, made.workspace.ref, true);
  assert.equal((await f.call(read.tool, read.args)).code, 'NOT_FOUND');
  await f.call('describe_workspace_sek');
  const reply = await f.call(read.tool, read.args);
  assert.equal(reply.ok, true);
  assert.equal(reply.workspace.ref, made.workspace.ref);
});

test('A to B to A during a native read never returns another workspace under the issued pair', async t => {
  const f = await box(t), description = await f.call('describe_workspace_sek');
  const read = description.components.find(component => component.id === 'inbox').operations[0];
  const a = { path: f.root, ref: description.workspace }, b = join(f.allowed, 'another');
  await writeFile(join(a.path, 'Osorterat', 'Fabricated A.txt'), 'Fabricated A.');
  await mkdir(b);
  const made = await initWorkspace(await initConfig(process.cwd(), undefined, 'fixture', {
    mode: 'box', boxRoot: b, stateDir: f.init.config.stateDir,
  }));
  assert.equal(made.ok, true);
  await writeFile(join(b, 'Osorterat', 'Fabricated B.txt'), 'Fabricated B.');
  const original = WorkspaceRead.prototype.tree;
  let intercepted = 0;
  let nativeWorkspace;
  WorkspaceRead.prototype.tree = async function (...args) {
    intercepted++;
    await f.check.bind(b, made.workspace.ref, true);
    try {
      const page = await original.apply(this, args);
      nativeWorkspace = page.workspace?.ref;
      return page;
    }
    finally { await f.check.bind(a.path, a.ref, true); }
  };
  let reply;
  try { reply = await f.call(read.tool, read.args); }
  finally { WorkspaceRead.prototype.tree = original; }
  assert.equal(intercepted, 1);
  assert.equal(nativeWorkspace, a.ref);
  assert.equal(f.check.boundPath, a.path);
  assert.equal(reply.ok, false);
  assert.equal(reply.effect, 'none');
  assert.equal(reply.code, 'NOT_FOUND');
  assert.equal(reply.scopeRef, read.args.scopeRef);
  assert.equal(reply.componentId, read.args.componentId);
  assert.equal(Object.hasOwn(reply, 'content'), false);
  assert.equal(JSON.stringify(reply).includes('Fabricated B'), false);
});

test('unbind and rebind of the same workspace invalidates an issued offer despite an unchanged marker', async t => {
  const f = await box(t), description = await f.call('describe_workspace_sek');
  const read = description.components.find(component => component.id === 'inbox').operations[0];
  const before = f.check.bindingRevision;
  f.check.unbind();
  await f.check.bind(f.root, description.workspace);
  assert.equal(f.check.bindingRevision, before);
  const reply = await f.call(read.tool, read.args);
  assert.equal(reply.code, 'NOT_FOUND');
  assert.equal(reply.effect, 'none');
  assert.equal(Object.hasOwn(reply, 'content'), false);
});

test('element collection keeps its pair and representation throughout paging, without method delivery', async t => {
  const f = await box(t), folder = join(f.root, 'Osorterat');
  for (let index = 0; index < 405; index++) await writeFile(join(folder, `Fabricated ${String(index).padStart(3, '0')}.txt`), 'Fabricated\r\n');
  await mkdir(join(folder, '_system'));
  await writeFile(join(folder, '_system', 'private.txt'), 'Fabricated internal.');
  const before = await snapshot(f.root), description = await f.call('describe_workspace_sek');
  const read = description.components.find(component => component.id === 'inbox').operations[0];
  let page = await f.call(read.tool, read.args);
  assert.equal(page.partial, true);
  assert.deepEqual(page.coverage, notesRefusalTexts.LIST_BYTE_LIMIT);
  assert.ok(page.nextCursor);
  const entries = [...page.content.entries];
  while (page.nextCursor) {
    const next = page.actions[0];
    assert.equal(next.tool, read.tool);
    assert.deepEqual(next.args, { ...read.args, cursor: page.nextCursor });
    const tool = (await f.sdk.listTools()).tools.find(tool => tool.name === read.tool);
    assert.equal(schemaRestricts(next.inputSchema, tool.inputSchema, description.declareAmendment), true);
    assert.equal(next.inputSchema.additionalProperties, false);
    assert.deepEqual(next.inputSchema.required, ['scopeRef', 'componentId', 'cursor']);
    assert.deepEqual(page.coverage, notesRefusalTexts.LIST_BYTE_LIMIT);
    assert.match(page.revision, /^[a-f0-9]{64}$/);
    const evidence = pagedReadEvidence({ description, tools: (await f.sdk.listTools()).tools,
      page, tool: read.tool, cursorProperty: 'cursor', last: false, act: true });
    assert.equal(evidence.fault, null);
    page = await f.call(next.tool, next.args);
    assert.equal(page.ok, true);
    assert.equal(page.scopeRef, read.args.scopeRef);
    assert.equal(page.componentId, read.args.componentId);
    assert.equal(page.format, 'json');
    assert.equal(Object.hasOwn(page.personView, 'initialView'), false);
    entries.push(...page.content.entries);
  }
  assert.equal(pagedReadEvidence({ description, tools: (await f.sdk.listTools()).tools,
    page, tool: read.tool, cursorProperty: 'cursor', last: true, act: false }).fault, null);
  assert.equal(entries.length, 405);
  assert.ok(entries.every(entry => !entry.path.includes('_system')));
  const action = entries[0].actions[0];
  assert.equal((await f.call(action.tool, action.args)).content, 'Fabricated\r\n');
  assert.deepEqual(await snapshot(f.root), before);
  assert.equal(Object.hasOwn(description, 'texts'), false);
});

test('element cursors survive an unchanged describe, reject another pair, and expire on rebind', async t => {
  const f = await box(t);
  for (let index = 0; index < 205; index++) await writeFile(join(f.root, 'Osorterat', `Fabricated ${index}.txt`), 'Fabricated.');
  const description = await f.call('describe_workspace_sek');
  const read = description.components.find(component => component.id === 'inbox').operations[0];
  const first = await f.call(read.tool, read.args), next = first.actions[0];
  assert.ok(next);
  await f.call('describe_workspace_sek');
  assert.equal((await f.call(next.tool, next.args)).ok, true);
  const other = await f.call(next.tool, { ...next.args, componentId: 'own' });
  assert.equal(other.code, 'BAD_CURSOR');
  assert.equal(other.effect, 'none');
  const corrupted = await f.call(next.tool, { ...next.args, cursor: 'not-a-cursor' });
  assert.equal(corrupted.code, 'BAD_CURSOR');
  assert.equal(Object.hasOwn(corrupted, 'content'), false);
  f.check.unbind();
  await f.check.bind(f.root, description.workspace);
  await f.call('describe_workspace_sek');
  const stale = await f.call(next.tool, next.args);
  assert.equal(stale.code, 'BAD_CURSOR');
  assert.equal(stale.scopeRef, read.args.scopeRef);
  assert.equal(stale.componentId, read.args.componentId);
  assert.equal(stale.effect, 'none');
  assert.equal((await f.call(read.tool, read.args)).ok, true);
});

for (const route of ['shell', 'client']) test(`legacy box keeps native schemas; elements alone add describe continuation: ${route}`, async t => {
  const current = await box(t, route), legacy = await box(t, route, 'legacy');
  const selected = (await current.sdk.listTools()).tools, original = (await legacy.sdk.listTools()).tools;
  assert.deepEqual(selected.filter(tool => !['box_element_read_sek', 'describe_workspace_sek'].includes(tool.name)),
    original.filter(tool => tool.name !== 'describe_workspace_sek'));
  const selectedDescribe = selected.find(tool => tool.name === 'describe_workspace_sek');
  const originalDescribe = original.find(tool => tool.name === 'describe_workspace_sek');
  assert.equal(selectedDescribe.inputSchema.properties.cursor.type, 'string');
  assert.deepEqual({ ...selectedDescribe, inputSchema: originalDescribe.inputSchema }, originalDescribe);
  assert.deepEqual(originalDescribe.inputSchema.properties, {});
  const description = await legacy.call('describe_workspace_sek');
  assert.equal(description.declareAmendment, '0.0.45');
  assert.ok(Array.isArray(description.navigation.order));
  for (const id of ['context', 'methods', 'memos', 'ai-requests', ...(route === 'shell' ? ['service-course'] : [])]) {
    assert.deepEqual((await current.call('describe_workspace_sek')).components.find(component => component.id === id),
      description.components.find(component => component.id === id));
  }
});
