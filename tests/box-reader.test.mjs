import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { join } from 'node:path';
import { initConfig } from '../dist/init-workspace.js';
import { initWorkspace } from '../vendor/init-basis/basis.mjs';
import { NotesStore } from '../dist/notes-store.js';
import { boxStorage } from '../dist/notes-texts.js';
import { logFixture } from './log-fixture.mjs';
import { nova, retainedNovaReader } from './nova-reader-fixture.mjs';

async function box(t, route = 'shell') {
  const f = await logFixture(t, { mode: 'box', route });
  await mkdir(f.root);
  const made = await initWorkspace(await initConfig(process.cwd(), undefined, 'fixture', {
    mode: 'box', boxRoot: f.root, stateDir: f.init.config.stateDir,
  }));
  assert.equal(made.ok, true);
  await f.check.bind(f.root, made.workspace.ref);
  return { ...f, workspaceRef: made.workspace.ref };
}

function fixedRead(action, inventory, description) {
  assert.equal(action.kind, 'read');
  assert.equal(action.inputSchema.additionalProperties, false);
  assert.deepEqual(Object.keys(action.inputSchema.properties).sort(), Object.keys(action.args).sort(), action.name);
  assert.ok(action.inputSchema.required.every(key => Object.hasOwn(action.args, key)));
  assert.equal(JSON.stringify(action.inputSchema).includes('"const"'), false);
  if (nova) {
    const tool = inventory.find(tool => tool.name === action.tool);
    assert.equal(nova.restricts(action.inputSchema, tool.inputSchema, description.declareAmendment), true, action.name);
  }
}

for (const route of ['shell', 'client']) test(`box read declarations have only fixed inputs and preserve paging: ${route}`, async t => {
  const f = await box(t, route);
  await writeFile(join(f.root, 'Fabricated reading.txt'), 'Fabricated reading.\n');
  const description = await f.call('describe_workspace_sek'), inventory = (await f.sdk.listTools()).tools;
  t.diagnostic(nova ? 'NOVA own declaredActions executed read-only' : 'NOVA checkout absent; schema and paging assertions only');
  const root = description.actions.find(action => action.name === 'tree.list');
  fixedRead(root, inventory, description);
  for (const component of description.components) for (const action of [...component.actions ?? [], ...component.operations ?? []]) {
    if (['workspace_tree_sek', 'memos_read_sek', 'ai_requests_read_sek', 'service_course_read_sek'].includes(action.tool))
      fixedRead(action, inventory, description);
  }
  for (const action of description.scopes.flatMap(scope => scope.operations ?? []))
    if (action.tool === 'workspace_tree_sek') fixedRead(action, inventory, description);
  let page = await f.call(root.tool, { ...root.args, limit: 1 });
  assert.ok(page.nextCursor);
  let folders = 0, files = 0;
  while (true) {
    const diagnostics = [];
    const offered = nova?.declaredActions({ ...page, language: description.language, personLanguage: description.personLanguage },
      inventory, entry => diagnostics.push(entry), { returned: true, marker: description.declareAmendment });
    assert.deepEqual(diagnostics, []);
    for (const entry of page.entries) {
      const action = entry.actions[0];
      fixedRead(action, inventory, description);
      if (offered) {
        assert.ok(offered.some(item => item.action === action), entry.name);
        assert.equal(nova.completeFixedArgs(action), true, entry.name);
      }
      if (entry.kind === 'folder') folders++;
      else {
        files++;
        assert.deepEqual(action.args, { ref: entry.ref });
        const document = await f.call(action.tool, action.args);
        assert.equal(document.ok, true);
        assert.equal(document.content, 'Fabricated reading.\n');
        retainedNovaReader(description)?.check(document);
        assert.ok(inventory.find(tool => tool.name === action.tool).inputSchema.properties.range);
        const range = await f.call(action.tool, { ...action.args, range: { offset: 0, length: 3 } });
        assert.equal(range.ok, true);
        assert.equal(range.content, 'Fab');
      }
    }
    if (!page.nextCursor) break;
    const next = page.actions[0];
    fixedRead(next, inventory, description);
    assert.equal(next.args.cursor, page.nextCursor);
    assert.equal(next.args.limit, 1);
    page = await f.call(next.tool, next.args);
    assert.equal(page.ok, true);
  }
  assert.ok(folders >= 6);
  assert.equal(files, 1);
  const store = new NotesStore({ root: f.root, workspaceRef: f.workspaceRef, language: 'sv',
    caller: { route: 'shell', client: 'fabricated-shell' }, verifyWorkspace: async () => {} });
  for (const text of ['Fabricated first', 'Fabricated second']) {
    await store.addMemo({ workspaceRef: f.workspaceRef, operationId: randomUUID(), text });
    await store.add({ workspaceRef: f.workspaceRef, operationId: randomUUID(), text,
      target: { kind: 'workspace', workspaceRef: f.workspaceRef } });
  }
  for (const componentId of ['memos', 'ai-requests']) {
    const tool = componentId === 'memos' ? 'memos_read_sek' : 'ai_requests_read_sek';
    const first = await f.call(tool, { scopeRef: 'scope:workspace', componentId, limit: 1 });
    assert.equal(first.ok, true);
    for (const action of first.actions.filter(action => action.kind === 'read')) fixedRead(action, inventory, description);
    const next = first.actions.find(action => action.name.endsWith('.continue'));
    assert.equal(next.args.cursor, first.nextCursor);
    const second = await f.call(next.tool, next.args);
    assert.equal(second.ok, true);
    assert.equal(second.nextCursor, null);
    assert.notEqual(first.content[0].ref, second.content[0].ref);
    for (const action of second.actions.filter(action => action.kind === 'read')) fixedRead(action, inventory, description);
    if (nova) {
      const diagnostics = [];
      // NOVA's server supplies the retained description's languages when
      // admitting returned actions (declaration-reader.mjs:340).
      nova.declaredActions({ ...first, language: description.language, personLanguage: description.personLanguage },
        inventory, entry => diagnostics.push(entry), { returned: true, marker: description.declareAmendment });
      assert.deepEqual(diagnostics, []);
    }
  }
  const course = description.components.find(component => component.id === 'service-course');
  if (course) {
    const action = course.actions[0], listing = await f.call(action.tool, action.args);
    if (nova) {
      const diagnostics = [];
      const offered = nova.declaredActions({ ...listing, language: description.language, personLanguage: description.personLanguage },
        inventory, entry => diagnostics.push(entry), { returned: true, marker: description.declareAmendment });
      assert.deepEqual(diagnostics, []);
      assert.ok(offered.length >= 3, 'Every lesson must be reachable in the complete returned catalogue');
      assert.equal(nova.rowListReply({ status: 'observed', reply: listing }), true);
      assert.deepEqual(offered.map(entry => entry.action), listing.content.entries.flatMap(row => row.actions));
      for (const entry of offered) {
        fixedRead(entry.action, inventory, description);
        assert.equal(nova.completeFixedArgs(entry.action), true);
        const lesson = await f.call(entry.action.tool, entry.action.args);
        assert.equal(retainedNovaReader(description).check(lesson), lesson);
        assert.equal(lesson.ok, true);
        assert.equal(lesson.itemRef, entry.action.args.itemRef);
      }
    }
    for (const row of listing.content.entries) fixedRead(row.actions[0], inventory, description);
  }
});

for (const route of ['shell', 'client']) test(`box description supplies the unchanged storage notice once: ${route}`, async t => {
  const f = await box(t, route), description = await f.call('describe_workspace_sek');
  assert.deepEqual(description.dataLocationText, boxStorage);
  assert.equal(Object.hasOwn(description, 'message'), false);
});

test('NOVA binds all three box top-bar reads without person inputs', { skip: !nova && 'NOVA checkout absent' }, async t => {
  const f = await box(t), description = await f.call('describe_workspace_sek');
  const inventory = (await f.sdk.listTools()).tools;
  const offered = nova.declaredActions(description, inventory);
  // NOVA declaration-enhancements.mjs:17–33 accepts 2020-12 for whole
  // fixed requests; componentBoundRead:64–84 and scopeTopBar:86–96 bind it.
  const topBar = nova.scopeTopBar(description, offered, 'scope:workspace');
  assert.deepEqual(topBar.map(item => item.componentId), ['service-course', 'memos', 'ai-requests']);
  for (const item of topBar) {
    const action = item.entry.action;
    fixedRead(action, inventory, description);
    assert.equal(action.inputSchema.$schema, 'https://json-schema.org/draft/2020-12/schema');
    assert.equal(nova.completeFixedArgs(action), true);
    const reply = await f.call(action.tool, action.args);
    assert.equal(reply.ok, true);
  }
});

for (const route of ['shell', 'client']) test(`NOVA can enter the box on Kurser: ${route}`, { skip: !nova && 'NOVA checkout absent' }, async t => {
  const f = await box(t, route), description = await f.call('describe_workspace_sek');
  const inventory = (await f.sdk.listTools()).tools, offered = nova.declaredActions(description, inventory);
  // NOVA declaration-reader.mjs:520–530 selects ordered navigation, checks
  // top-level placement and calls componentBoundRead with navigation: true.
  const ordered = nova.navigation(description, { orderedOnly: true });
  const courses = description.navigation.items.find(item => item.componentId === 'courses');
  assert.deepEqual(description.navigation.order, [courses.id,
    ...description.navigation.items.filter(item => item !== courses).map(item => item.id)]);
  assert.equal(ordered[0].componentId, 'courses');
  assert.equal(nova.navigationLevels(description).top.some(entry => entry.item === ordered[0]), true);
  assert.equal(nova.elementShape(description, ordered[0].scopeRef, ordered[0].componentId), 'old');
  for (const item of ordered.filter(item => description.components.find(component => component.id === item.componentId)?.folder)) {
    const read = nova.componentBoundRead(description, offered, item, { navigation: true });
    assert.ok(read, item.componentId);
    assert.equal(nova.confirmState(read.action, description), 'absent');
    fixedRead(read.action, inventory, description);
    assert.equal(nova.completeFixedArgs(read.action), true);
    const reply = await f.call(read.action.tool, read.action.args);
    assert.equal(reply.ok, true);
    assert.equal(reply.under, read.action.args.under);
    assert.equal(reply.workspace.ref, description.workspace);
    if (item.componentId === 'templates') {
      const first = await f.call(read.action.tool, { ...read.action.args, limit: 1 });
      assert.ok(first.nextCursor);
      const next = first.actions[0];
      fixedRead(next, inventory, description);
      assert.equal(next.args.scopeRef, item.scopeRef);
      assert.equal(next.args.componentId, item.componentId);
      assert.equal(next.args.cursor, first.nextCursor);
      assert.equal((await f.call(next.tool, next.args)).ok, true);
    }
  }
  // Native reads keep their strict validation after routing metadata is removed.
  const action = nova.componentBoundRead(description, offered, ordered[0], { navigation: true }).action;
  assert.equal((await f.call(action.tool, { ...action.args, depth: 0 })).code, 'INVALID_INPUT');
  assert.equal((await f.call(action.tool, { ...action.args, extra: true })).code, 'INVALID_INPUT');
});
