import assert from 'node:assert/strict';
import { Dir } from 'node:fs';
import { mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { test } from 'node:test';
import { initConfig } from '../dist/init-workspace.js';
import { initWorkspace } from '../vendor/init-basis/basis.mjs';
import { logFixture } from './log-fixture.mjs';
import { snapshot } from './helpers.mjs';
import { nova } from './nova-reader-fixture.mjs';
import { validPartBText, schemaRestricts } from './contract-processes/declared-actions.mjs';
import { pagedReadEvidence } from './contract-processes/amendment021.mjs';
import { notesRefusalTexts } from '../dist/notes-texts.js';
import { workspaceFolderEmpty } from '../dist/person-texts.js';
import { BoxElements } from '../dist/box-elements.js';
import { WorkspaceRead } from '../dist/workspace-read.js';
import Ajv2020 from 'ajv/dist/2020.js';

async function box(t, route = 'shell') {
  const f = await logFixture(t, { mode: 'box', route, boxShape: 'elements' });
  await mkdir(f.root);
  const made = await initWorkspace(await initConfig(process.cwd(), undefined, 'fixture', {
    mode: 'box', boxRoot: f.root, stateDir: f.init.config.stateDir,
  }));
  assert.equal(made.ok, true);
  await f.check.bind(f.root, made.workspace.ref);
  await rm(join(f.root, 'kurser'), { recursive: true });
  await mkdir(join(f.root, 'kurser'));
  return f;
}
const courses = description => description.scopes.filter(scope => scope.kind === 'course');
const element = (description, scopeRef, id) => description.components.find(component => component.scope?.ref === scopeRef && component.id === id);
const open = (f, component) => f.call(component.operations[0].tool, component.operations[0].args);
// Optional current-schema proof without vendoring or changing the inherited contract kit.
const currentSchema = readFile(join(homedir(), 'AIED_EdTech_projects/practice-support/contracts/nova-ps-extension/kit/declaration-v0.0.49.schema.json'), 'utf8')
  .then(source => new Ajv2020({ strict: false }).compile(JSON.parse(source)))
  .catch(error => { if (error.code !== 'ENOENT') throw error; });
async function validateDescription(t, description) {
  const validate = await currentSchema;
  if (validate) assert.equal(validate(description), true, JSON.stringify(validate.errors));
  else t.diagnostic('Local amendment 0.0.49 schema absent; exact-pair and structural assertions still run.');
}

for (const route of ['shell', 'client']) test(`course scopes have independent exact reads and factual parts: ${route}`, async t => {
  const f = await box(t, route);
  for (const [name, folder] of [['Fabricated current', 'saved'], ['Fabricated earlier', 'sparat']]) {
    await mkdir(join(f.root, 'kurser', name, folder), { recursive: true });
    await writeFile(join(f.root, 'kurser', name, folder, 'Fabricated.txt'), name);
    await mkdir(join(f.root, 'kurser', name, '_system'));
    await writeFile(join(f.root, 'kurser', name, '_system', 'private.txt'), 'Fabricated internal.');
  }
  const before = await snapshot(f.root), description = await f.call('describe_workspace_sek');
  assert.equal(courses(description).length, 2);
  await validateDescription(t, description);
  const tools = (await f.sdk.listTools()).tools;
  for (const scope of courses(description)) {
    assert.match(scope.ref, /^scope:course:[0-9a-f-]{36}$/);
    assert.equal(scope.ref.includes(scope.label), false);
    assert.equal(scope.parentRef, 'scope:workspace');
    const course = element(description, scope.ref, 'course'), files = element(description, scope.ref, 'files');
    assert.deepEqual(course.parts, ['files']);
    assert.equal(course.partsOrder, 'service');
    assert.equal(course.label, scope.label);
    assert.ok(course.fieldMeanings.find(field => field.key === 'folder').label);
    assert.equal(element(description, scope.ref, 'methods'), undefined);
    for (const part of [course, files]) {
      assert.deepEqual(part.presentation, []);
      assert.equal(part.operations.length, 1);
      const read = part.operations[0], pair = { scopeRef: scope.ref, componentId: part.id };
      assert.deepEqual(read.args, pair);
      assert.equal(read.tool, 'box_element_read_sek');
      assert.equal(schemaRestricts(read.inputSchema, tools.find(tool => tool.name === read.tool).inputSchema, '0.0.49'), true);
      assert.equal(description.navigation.items.filter(item => item.scopeRef === pair.scopeRef && item.componentId === pair.componentId).length, 1);
      if (nova) assert.equal(nova.elementShape(description, pair.scopeRef, pair.componentId), 'new');
      const reply = await open(f, part);
      assert.equal(reply.ok, true, JSON.stringify(reply));
      assert.equal(reply.scopeRef, pair.scopeRef);
      assert.equal(reply.componentId, pair.componentId);
      assert.equal(reply.format, 'json');
      assert.equal(Object.hasOwn(reply.personView, 'initialView'), false);
      assert.equal(JSON.stringify(reply.content).includes('_system'), false);
    }
    assert.equal((await open(f, course)).state, 'present');
    assert.equal((await open(f, files)).content.entries.length, 1);
  }
  const rows = (await open(f, element(description, 'scope:workspace', 'courses'))).content.entries;
  assert.equal(rows.length, 2);
  for (const row of rows) {
    const scope = courses(description).find(scope => scope.ref === row.ref);
    assert.equal(row.label, scope.label);
    assert.deepEqual(row.actions, element(description, scope.ref, 'course').operations);
  }
  const refreshed = await f.call('describe_workspace_sek');
  assert.deepEqual(courses(refreshed), courses(description));
  assert.deepEqual(await snapshot(f.root), before);
});

test('element coverage is direct Part B text and only a fully observed empty folder says empty', async t => {
  const f = await box(t);
  const description = await f.call('describe_workspace_sek'), inbox = element(description, 'scope:workspace', 'inbox');
  const empty = await open(f, inbox);
  assert.deepEqual(empty.emptyText, workspaceFolderEmpty);
  assert.equal(validPartBText(empty.emptyText, description.language), true);
  assert.equal(Object.hasOwn(empty, 'coverage'), false);
  for (let i = 0; i < 205; i++) await writeFile(join(f.root, 'Osorterat', `Fabricated ${i}.txt`), 'Fabricated.');
  const partial = await open(f, inbox);
  assert.equal(partial.partial, true);
  assert.deepEqual(partial.coverage, notesRefusalTexts.LIST_BYTE_LIMIT);
  assert.equal(validPartBText(partial.coverage, description.language), true);
  assert.equal(Object.hasOwn(partial.coverage, 'text'), false);
  assert.equal(Object.hasOwn(partial, 'emptyText'), false);
  assert.equal(pagedReadEvidence({ description, tools: (await f.sdk.listTools()).tools, page: partial,
    tool: 'box_element_read_sek', cursorProperty: 'cursor', last: false, act: false }).fault, null);
  const last = await f.call(partial.actions[0].tool, partial.actions[0].args);
  assert.equal(Object.hasOwn(last, 'emptyText'), false);
});

test('an empty courses collection makes no empty-folder claim when the folder contains ordinary files', async t => {
  const f = await box(t);
  await writeFile(join(f.root, 'kurser', 'Fabricated.txt'), 'Fabricated.');
  const description = await f.call('describe_workspace_sek');
  const reply = await open(f, element(description, 'scope:workspace', 'courses'));
  assert.equal(reply.ok, true);
  assert.deepEqual(reply.content.entries, []);
  assert.equal(Object.hasOwn(reply, 'emptyText'), false);
});

for (const defect of ['missing', 'renamed', 'replaced', ...(process.platform === 'win32' ? [] : ['linked'])])
  test(`course pair refuses a ${defect} directory`, async t => {
    const f = await box(t), path = join(f.root, 'kurser', 'Fabricated course');
    await mkdir(path);
    const description = await f.call('describe_workspace_sek'), scope = courses(description)[0];
    const read = element(description, scope.ref, 'files').operations[0];
    if (defect === 'missing') await rm(path, { recursive: true });
    else {
      await rename(path, path + ' moved');
      if (defect === 'replaced') await mkdir(path);
      if (defect === 'linked') await symlink(path + ' moved', path, 'dir');
    }
    const before = await snapshot(f.root), reply = await f.call(read.tool, read.args);
    assert.equal(reply.code, 'NOT_FOUND');
    assert.equal(reply.effect, 'none');
    assert.equal(Object.hasOwn(reply, 'content'), false);
    const refreshed = await f.call('describe_workspace_sek');
    assert.equal(courses(refreshed).some(course => course.ref === scope.ref), false);
    assert.equal((await f.call(read.tool, read.args)).code, 'NOT_FOUND');
    assert.deepEqual(await snapshot(f.root), before);
  });

test('course files continue only in their exact scope, survive unchanged refresh and expire on rebind', async t => {
  const f = await box(t);
  for (const name of ['Fabricated A', 'Fabricated B']) await mkdir(join(f.root, 'kurser', name));
  for (let i = 0; i < 205; i++) await writeFile(join(f.root, 'kurser', 'Fabricated A', `Fabricated ${i}.txt`), 'Fabricated.');
  const description = await f.call('describe_workspace_sek'), [a, b] = courses(description).sort((a, b) => a.label.localeCompare(b.label));
  const files = element(description, a.ref, 'files'), first = await open(f, files), next = first.actions[0];
  assert.ok(next);
  assert.equal((await f.call(next.tool, { ...next.args, scopeRef: b.ref })).code, 'BAD_CURSOR');
  assert.equal((await f.call(next.tool, { ...next.args, componentId: 'course' })).code, 'BAD_CURSOR');
  await f.call('describe_workspace_sek');
  assert.equal((await f.call(next.tool, next.args)).ok, true);
  const marker = join(f.root, '.sekundanten.json'), bytes = await readFile(marker);
  await writeFile(marker, Buffer.concat([bytes, Buffer.from('\n')]));
  assert.equal((await open(f, files)).code, 'NOT_FOUND');
  await writeFile(marker, bytes);
  f.check.unbind(); await f.check.bind(f.root, description.workspace);
  assert.equal((await open(f, files)).code, 'NOT_FOUND');
  const refreshed = await f.call('describe_workspace_sek');
  assert.equal(courses(refreshed).some(scope => scope.ref === a.ref), false);
});

test('course discovery pages bound scopes, inspected entries and declaration bytes', async t => {
  const f = await box(t);
  for (let i = 0; i < 105; i++) await mkdir(join(f.root, 'kurser', `Fabricated ${String(i).padStart(3, '0')}`));
  const before = await snapshot(f.root), pages = [], seen = new Set();
  let page = await f.call('describe_workspace_sek');
  assert.equal(page.catalogue.complete, false);
  while (true) {
    pages.push(page);
    await validateDescription(t, page);
    assert.ok(courses(page).length <= 100);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 128 * 1024);
    for (const scope of courses(page)) { assert.equal(seen.has(scope.ref), false); seen.add(scope.ref); }
    if (page.catalogue.complete) break;
    assert.ok(page.catalogue.nextCursor);
    const args = { cursor: page.catalogue.nextCursor };
    page = await f.call('describe_workspace_sek', args);
    assert.equal(page.ok, true, JSON.stringify(page));
    assert.deepEqual(await f.call('describe_workspace_sek', args), page);
  }
  assert.equal(seen.size, 105);
  assert.equal(page.catalogue.nextCursor, null);
  const description = { ...pages[0], scopes: pages.flatMap(page => page.scopes),
    components: pages.flatMap(page => page.components), navigation: { items: pages.flatMap(page => page.navigation.items), order: null } };
  let listing = await open(f, element(description, 'scope:workspace', 'courses'));
  const rows = [];
  do {
    rows.push(...listing.content.entries);
    for (const row of listing.content.entries) assert.ok(element(description, row.ref, 'course'));
    if (!listing.actions.length) break;
    const next = listing.actions[0];
    assert.equal(next.tool, 'box_element_read_sek');
    assert.deepEqual({ ...next.args, cursor: undefined }, { scopeRef: 'scope:workspace', componentId: 'courses', cursor: undefined });
    listing = await f.call(next.tool, next.args);
    assert.equal(listing.ok, true);
  } while (true);
  assert.equal(rows.length, 105);
  assert.deepEqual(await snapshot(f.root), before);
  const staleCursor = pages[0].catalogue.nextCursor;
  await f.call('describe_workspace_sek');
  assert.equal((await f.call('describe_workspace_sek', { cursor: staleCursor })).code, 'BAD_CURSOR');
});

test('course discovery limits work even amongst ordinary files and refuses foreign describe cursors', async t => {
  const f = await box(t);
  for (let i = 0; i < 2005; i++) await writeFile(join(f.root, 'kurser', `Fabricated ${i}.txt`), 'Fabricated.');
  const original = Dir.prototype.read;
  let inspected = 0;
  Dir.prototype.read = async function (...args) { inspected++; return original.apply(this, args); };
  let first;
  try { first = await f.call('describe_workspace_sek'); }
  finally { Dir.prototype.read = original; }
  assert.ok(inspected > 0 && inspected <= 2000, String(inspected));
  assert.equal(first.catalogue.complete, false);
  const other = await box(t);
  const foreign = await other.call('describe_workspace_sek', { cursor: first.catalogue.nextCursor });
  assert.equal(foreign.code, 'BAD_CURSOR');
  assert.equal(foreign.declareAmendment, '0.0.49');
  assert.equal(foreign.serviceMode, 'ordinary');
  assert.equal(foreign.contractVersion, '0.0.4');
  const last = await f.call('describe_workspace_sek', { cursor: first.catalogue.nextCursor });
  assert.equal(last.catalogue.complete, true);
  assert.equal(courses(last).length, 0);
});

test('discovery resolves the configured courses role and issues no folder-name identifier', async t => {
  const f = await box(t), folder = 'Fabricated collection';
  await mkdir(join(f.root, folder, 'Fabricated course'), { recursive: true });
  await mkdir(join(f.root, 'kurser', 'Fabricated decoy'));
  const binding = { path: f.root, ref: 'workspace:fabricated', revision: 'fabricated', generation: 1 };
  const adapter = new BoxElements(new WorkspaceRead('fabricated', async () => binding, { readOnly: true }), async () => binding, () => 1);
  t.after(() => adapter.close());
  const components = await adapter.declare([{ id: 'fabricated-units', kind: 'courses', label: folder, folder }]);
  const description = await adapter.describe({ ok: true, workspace: binding.ref, scopes: [{ ref: 'scope:workspace', kind: 'workspace' }], components,
    navigation: { items: [], order: null } });
  assert.deepEqual(courses(description).map(scope => scope.label), ['Fabricated course']);
  const listing = await adapter.read(components[0].operations[0].args);
  assert.equal(listing.ok, true);
  assert.equal(listing.content.entries[0].ref, courses(description)[0].ref);
});

test('course discovery rejects a replaced parent during its bounded read and closes its stream', async t => {
  const f = await box(t);
  await mkdir(join(f.root, 'kurser', 'Fabricated course'));
  const original = WorkspaceRead.prototype.folderStream;
  let closed = false;
  WorkspaceRead.prototype.folderStream = async function (...args) {
    const stream = await original.apply(this, args);
    let replaced = false;
    return { close: async () => { closed = true; await stream.close(); }, next: async () => {
      const observed = await stream.next();
      if (!replaced) {
        replaced = true;
        await rename(join(f.root, 'kurser'), join(f.root, 'Fabricated moved'));
        await mkdir(join(f.root, 'kurser'));
      }
      return observed;
    } };
  };
  let description;
  try { description = await f.call('describe_workspace_sek'); }
  finally { WorkspaceRead.prototype.folderStream = original; }
  assert.equal(description.ok, false);
  assert.equal(description.effect, 'none');
  assert.equal(description.declareAmendment, '0.0.49');
  assert.equal(description.serviceMode, 'ordinary');
  assert.equal(description.contractVersion, '0.0.4');
  assert.equal(description.code, 'NOT_FOUND');
  assert.deepEqual(courses(description), []);
  assert.equal(closed, true);
});

test('course files remain pinned through a workspace A to B to A during the native read', async t => {
  const f = await box(t);
  await mkdir(join(f.root, 'kurser', 'Fabricated course'));
  await writeFile(join(f.root, 'kurser', 'Fabricated course', 'Fabricated A.txt'), 'Fabricated A.');
  const description = await f.call('describe_workspace_sek'), scope = courses(description)[0];
  const files = element(description, scope.ref, 'files'), another = join(f.allowed, 'another');
  await mkdir(another);
  const made = await initWorkspace(await initConfig(process.cwd(), undefined, 'fixture', {
    mode: 'box', boxRoot: another, stateDir: f.init.config.stateDir,
  }));
  assert.equal(made.ok, true);
  await mkdir(join(another, 'kurser', 'Fabricated course'));
  await writeFile(join(another, 'kurser', 'Fabricated course', 'Fabricated B.txt'), 'Fabricated B.');
  const original = WorkspaceRead.prototype.tree;
  WorkspaceRead.prototype.tree = async function (...args) {
    await f.check.bind(another, made.workspace.ref, true);
    try { return await original.apply(this, args); }
    finally { await f.check.bind(f.root, description.workspace, true); }
  };
  let reply;
  try { reply = await open(f, files); }
  finally { WorkspaceRead.prototype.tree = original; }
  assert.equal(reply.code, 'NOT_FOUND');
  assert.equal(Object.hasOwn(reply, 'content'), false);
  assert.equal(JSON.stringify(reply).includes('Fabricated B'), false);
});

for (const roundTrip of [false, true]) test(`a workspace switch during describe issues no other workspace's pairs: round trip ${roundTrip}`, async t => {
  const f = await box(t), another = join(f.allowed, 'another');
  await mkdir(join(f.root, 'kurser', 'Fabricated A course'));
  const first = await f.call('describe_workspace_sek');
  await mkdir(another);
  const made = await initWorkspace(await initConfig(process.cwd(), undefined, 'fixture', {
    mode: 'box', boxRoot: another, stateDir: f.init.config.stateDir,
  }));
  assert.equal(made.ok, true);
  await mkdir(join(another, 'kurser', 'Fabricated B course'));
  const original = f.init.inspectLayout;
  f.init.inspectLayout = async function (...args) {
    await f.check.bind(another, made.workspace.ref, true);
    if (roundTrip) await f.check.bind(f.root, first.workspace, true);
    return original.apply(this, args);
  };
  let description;
  try { description = await f.call('describe_workspace_sek'); }
  finally { f.init.inspectLayout = original; }
  assert.equal(description.ok, false);
  assert.equal(description.effect, 'none');
  assert.deepEqual(courses(description), []);
  const old = element(first, 'scope:workspace', 'courses');
  assert.equal((await open(f, old)).code, 'NOT_FOUND');
  assert.equal(JSON.stringify(description).includes('Fabricated B course'), false);
  const refreshed = await f.call('describe_workspace_sek');
  assert.equal(refreshed.workspace, roundTrip ? first.workspace : made.workspace.ref);
  assert.equal(courses(refreshed).some(scope => scope.label === (roundTrip ? 'Fabricated A course' : 'Fabricated B course')), true);
});

test('describe sizes are measured for ordinary and maximum-length course labels', async t => {
  for (const maximum of [false, true]) {
    const f = await box(t);
    let added = 0;
    for (const count of [0, 1, 10, 100]) {
      for (; added < count; added++) {
        const label = maximum ? '😀'.repeat(60) + String(added).padStart(4, '0') : `Fabricated ${String(added).padStart(3, '0')}`;
        await mkdir(join(f.root, 'kurser', label));
      }
      const sizes = [], scopes = [];
      const started = performance.now();
      let page = await f.call('describe_workspace_sek');
      do {
        sizes.push(Buffer.byteLength(JSON.stringify(page)));
        scopes.push(...courses(page));
        assert.ok(sizes.at(-1) <= 128 * 1024);
        for (const scope of courses(page)) assert.equal((await open(f, element(page, scope.ref, 'files'))).ok, true);
        if (page.catalogue.complete) break;
        page = await f.call('describe_workspace_sek', { cursor: page.catalogue.nextCursor });
        assert.equal(page.ok, true, JSON.stringify(page));
      } while (true);
      assert.equal(scopes.length, count);
      t.diagnostic(JSON.stringify({ labels: maximum ? 'maximum' : 'ordinary', courses: count,
        pageBytes: sizes, totalBytes: sizes.reduce((a, b) => a + b, 0), elapsedMs: Math.round(performance.now() - started) }));
    }
  }
});
