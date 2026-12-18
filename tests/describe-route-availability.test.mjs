import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { logFixture } from './log-fixture.mjs';
import { serviceIntroduction, boxIntroduction } from '../dist/shell-declarations.js';
import { boxStorage } from '../dist/notes-texts.js';

for (const connectionMode of ['local-stdio', 'bridged']) {
  test(`local client describe is neither inventoried nor callable, before and after binding: ${connectionMode}`, async t => {
    const f = await logFixture(t, { connectionMode });
    let handlerCalls = 0;
    const describe = f.context.describe.bind(f.context);
    f.context.describe = (...args) => { handlerCalls++; return describe(...args); };
    const refused = async () => {
      assert.equal((await f.sdk.listTools()).tools.some(tool => tool.name === 'describe_workspace_sek'), false);
      const response = await f.sdk.callTool({ name: 'describe_workspace_sek', arguments: {} });
      assert.equal(response.isError, true);
      assert.equal(handlerCalls, 0, 'The describe handler never ran');
    };
    await refused();
    const asked = await f.init.run({ location: f.root });
    const made = await f.init.run({ location: f.root, confirm: asked.confirmation.token });
    assert.equal(made.ok, true);
    await f.check.bind(f.root, made.workspace.ref);
    await refused();
  });
}

for (const [mode, route] of [['local', 'shell'], ['box', 'client'], ['box', 'shell']]) {
  test(`describe retains its declaration on ${mode}/${route}`, async t => {
    const f = await logFixture(t, { mode, route });
    assert.equal((await f.sdk.listTools()).tools.some(tool => tool.name === 'describe_workspace_sek'), true);
    const reply = await f.call('describe_workspace_sek');
    assert.equal(reply.ok, true); assert.equal(reply.workspace, null);
    assert.equal(reply.mode, mode); assert.equal(reply.route, route);
    const notes = mode === 'box';
    assert.equal(reply.readOnly, false);
    assert.deepEqual(reply.dataLocationText, notes ? boxStorage : (mode === 'box' ? boxIntroduction : serviceIntroduction).dataLocationText);
    assert.equal(reply.declareAmendment, '0.0.45');
    assert.ok(reply.components.some(component => component.kind === 'inbox'));
    const described = await f.sdk.callTool({ name: 'describe_workspace_sek', arguments: {} });
    const text = described.content.find(part => part.type === 'text').text;
    const inbox = JSON.parse(text).components.find(component => component.kind === 'inbox');
    assert.deepEqual(Object.keys(inbox).slice(0, 4), ['id', 'label', 'kind', 'folder']);
    assert.match(f.sdk.getInstructions(), /notice returned by describe_workspace_sek/);
  });
}

for (const [mode, route] of [['local', 'shell'], ['box', 'client'], ['box', 'shell']]) {
  for (const thrown of [false, true]) test(`failed describe retains C45: ${mode}/${route}, thrown ${thrown}`, async t => {
    const f = await logFixture(t, { mode, route });
    f.check.check = async () => {
      if (thrown) throw Object.assign(new Error('Fabricated unsupported drive'), { code: 'DRIVE_UNSUPPORTED' });
      return { binding: 'unbound', code: 'DRIVE_UNSUPPORTED' };
    };
    const reply = await f.call('describe_workspace_sek');
    assert.equal(reply.ok, false);
    assert.equal(reply.code, 'DRIVE_UNSUPPORTED');
    assert.equal(reply.declareAmendment, '0.0.45');
  });
}

test('read-only Reader describe keeps methods and lookup without add or saving declarations', async t => {
  const f = await logFixture(t, { route: 'shell', readOnly: true });
  const asked = await f.init.run({ location: f.root });
  const made = await f.init.run({ location: f.root, confirm: asked.confirmation.token });
  assert.equal(made.ok, true); await f.check.bind(f.root, made.workspace.ref);
  const reply = await f.call('describe_workspace_sek');
  assert.equal(reply.readOnly, true);
  assert.equal(reply.capabilities.includes('lookup'), true);
  assert.equal(reply.capabilities.includes('material.add'), false);
  assert.equal(reply.receiptRetention, undefined);
  assert.ok(reply.components.some(component => component.label === 'Teori'));
  assert.ok(reply.scopes.flatMap(scope => scope.operations).some(action => action.tool === 'operation_lookup_sek'));
  assert.deepEqual(reply.actions.map(action => action.tool), ['workspace_tree_sek', 'file_read_sek', 'method_read_sek']);
});

test('0.0.42 schema and fabricated fixtures retain their pinned source bytes', async () => {
  const source = await readFile(new URL('./contract-processes/SOURCE.md', import.meta.url), 'utf8');
  assert.ok(source.includes('a1febbb9b647cd5eb02c76f5c09866902e84eb3b'));
  for (const name of ['declaration-v0.0.42.schema.json', 'test/fixtures/declaration-v0.0.42/cases.json']) {
    const bytes = await readFile(new URL('./contract-processes/' + name, import.meta.url));
    const digest = createHash('sha256').update(bytes).digest('hex');
    assert.ok(source.includes('`' + name + '` | `' + digest + '`'), name);
  }
});

test('0.0.45 schema and fabricated fixtures retain their pinned source bytes', async () => {
  const source = await readFile(new URL('./contract-processes/SOURCE.md', import.meta.url), 'utf8');
  assert.ok(source.includes('50a2ba77a071efcc93564f8bbbbf79535ebd1114'));
  for (const name of ['declaration-v0.0.45.schema.json', 'test/fixtures/declaration-v0.0.45/cases.json']) {
    const bytes = await readFile(new URL('./contract-processes/' + name, import.meta.url));
    const digest = createHash('sha256').update(bytes).digest('hex');
    assert.ok(source.includes('`' + name + '` | `' + digest + '`'), name);
  }
});
