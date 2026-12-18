import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { logFixture } from './log-fixture.mjs';
import { initConfig } from '../dist/init-workspace.js';
import { initWorkspace } from '../vendor/init-basis/basis.mjs';
import { NotesStore } from '../dist/notes-store.js';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { propertyFormRetirementEvidence } from './contract-processes/amendment045.mjs';

const older = JSON.parse(await readFile(new URL('./fixtures/older-saved-texts.json', import.meta.url), 'utf8')).single;
const pointer = (data, path) => path?.split('/').slice(1).reduce((value, key) => value?.[key.replaceAll('~1', '/').replaceAll('~0', '~')], data);

// Inspect supplied document hints wherever nested in a real reply. A generic
// client reply still goes through the predicate; it need not invent a hint.
function retirement(data, description) {
  let documents = 0;
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    assert.deepEqual(propertyFormRetirementEvidence(node, description), { fault: null, missingCodes: [] });
    const document = node.personView?.document;
    if (document) {
      documents++;
      assert.equal(Object.hasOwn(document, 'addAction'), false);
      const entries = pointer(node, document.propertiesField);
      for (const entry of Array.isArray(entries) ? entries : [])
        for (const key of ['editAction', 'editInput', 'removeAction']) assert.equal(Object.hasOwn(entry, key), false, key);
    }
    for (const value of Object.values(node)) visit(value);
  }
  visit(data);
  return documents;
}

for (const mode of ['local', 'box']) for (const route of ['client', 'shell']) {
  test(`C45 retirement across document and property replies: ${mode}/${route}`, async t => {
    const f = await logFixture(t, { mode, route });
    let made;
    if (mode === 'box') {
      await mkdir(f.root);
      made = await initWorkspace(await initConfig(process.cwd(), undefined, 'fixture', {
        mode, boxRoot: f.root, stateDir: f.init.config.stateDir,
      }));
      assert.equal(made.ok, true);
      await f.check.bind(f.root, made.workspace.ref);
    } else {
      const proposal = await f.init.run({ location: f.root });
      made = await f.init.run({ location: f.root, confirm: proposal.confirmation.token });
      assert.equal(made.ok, true);
      await f.check.bind(f.root, made.workspace.ref);
    }
    // The local client's describe is deliberately unavailable; C45 retirement
    // applies to its actual read replies under the same service declaration.
    const description = route === 'client' && mode === 'local' ? await f.describe() : await f.call('describe_workspace_sek');
    assert.equal(description.declareAmendment, '0.0.45');
    const inventory = new Set((await f.sdk.listTools()).tools.map(tool => tool.name));
    const replies = [description];
    const files = [['plain.txt', '  Fabricated\r\nwords '], ['document.md', '# Fabricated\n'],
      ['empty.txt', ''], ['inert.html', '<script>fabricated()</script>'], ['binary.bin', Buffer.from([0, 255, 1])]];
    let properties;
    for (const [name, bytes] of files) {
      await writeFile(join(f.root, name), bytes);
      for (const tool of ['file_read_sek', 'workspace_file_sek']) {
        const reply = await f.call(tool, { ref: workspaceReadRef(name) });
        assert.equal(reply.ok, true);
        replies.push(reply);
        if (name === 'binary.bin') properties = reply;
      }
    }
    replies.push(await f.call('file_read_sek', { ref: workspaceReadRef('plain.txt'), range: { offset: 2, length: 5 } }),
      await f.call('file_read_sek', { ref: workspaceReadRef('mallar/foundation.md') }),
      await f.call('workspace_tree_sek', {}));

    // The native current and older reads have separate presentation paths.
    if (inventory.has('own_work_read')) {
      const saved = await f.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated native', text: 'Fabricated native words' });
      assert.equal(saved.state, 'confirmed');
      await writeFile(join(f.root, 'Eget material', older.name), older.bytes);
      replies.push(saved, await f.call('own_work_read', { target: saved.target }), await f.call('own_work_read', {
        target: { serviceId: 'sekundanten', workspaceId: made.workspace.ref.slice(10), objectId: parse(older.bytes.split('---')[1]).sek.document_id },
      }));
      for (const reply of replies.slice(-2)) assert.equal(reply.ok, true);
    }
    if (inventory.has('ai_requests_read_sek')) {
      const store = new NotesStore({ root: f.root, workspaceRef: made.workspace.ref, language: 'en',
        caller: { route: 'shell', client: 'fabricated-retirement' }, verifyWorkspace: async () => {} });
      const saved = await store.add({ workspaceRef: made.workspace.ref, operationId: randomUUID(),
        text: 'Fabricated request words', target: { kind: 'workspace', workspaceRef: made.workspace.ref } });
      const memo = await store.addMemo({ workspaceRef: made.workspace.ref, operationId: randomUUID(), text: 'Fabricated memo words' });
      assert.equal(saved.effect, 'confirmed'); assert.equal(memo.effect, 'confirmed');
      const page = await f.call('ai_requests_read_sek', { scopeRef: 'scope:workspace', componentId: 'ai-requests' });
      assert.equal(page.ok, true);
      replies.push(page, await f.call('memos_read_sek', { scopeRef: 'scope:workspace', componentId: 'memos' }),
        await f.call('file_read_sek', { ref: workspaceReadRef(saved.path) }),
        await f.call('file_read_sek', { ref: workspaceReadRef(memo.path) }));
      if (inventory.has('next_step_sek')) replies.push(await f.call('next_step_sek'));
      const state = await f.call('ai_request_drop_sek', { workspaceRef: made.workspace.ref,
        ref: workspaceReadRef(saved.path), expectedRevision: saved.revision, operationId: randomUUID() });
      assert.equal(state.effect, 'confirmed'); replies.push(state);
    }
    const documents = replies.reduce((count, reply) => count + retirement(reply, description), 0);
    assert.equal(documents > 0, route === 'shell');
    t.diagnostic(`${replies.length} actual replies; ${documents} document views; no retired property controls`);

    // Each retired member independently faults even when its value is null.
    // This proves the guard checks presence, including properties-only views.
    if (route === 'shell') {
      for (const key of ['editAction', 'editInput', 'removeAction', 'addAction']) {
        const changed = structuredClone(properties);
        if (key === 'addAction') changed.personView.document[key] = null;
        else changed.properties[0][key] = null;
        assert.equal(propertyFormRetirementEvidence(changed, description).fault, 'service.property_form_retired', key);
      }
    }
  });
}
