import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { initConfig } from '../dist/init-workspace.js';
import { initWorkspace } from '../vendor/init-basis/basis.mjs';
import { logFixture } from './log-fixture.mjs';
import { retainedNovaReader } from './nova-reader-fixture.mjs';

test('service-course replies retain the current box identity before binding and after a folder change', async t => {
  const f = await logFixture(t, { mode: 'box', route: 'shell' });
  for (const root of [null, f.root, join(f.allowed, 'another-study')]) {
    if (root) {
      await mkdir(root);
      const made = await initWorkspace(await initConfig(process.cwd(), undefined, 'fixture', {
        mode: 'box', boxRoot: root, stateDir: f.init.config.stateDir,
      }));
      assert.equal(made.ok, true);
      await f.check.bind(root, made.workspace.ref);
    }
    const description = await f.call('describe_workspace_sek');
    const reader = retainedNovaReader(description);
    t.diagnostic(reader ? 'NOVA own DeclarationReader.check executed read-only' : 'NOVA checkout absent; envelope assertions only');
    const check = reply => {
      reader?.check(reply);
      assert.equal(reply.instance, description.instance);
      assert.deepEqual(reply.workspace, description.workspace === null ? null : { ref: description.workspace });
      return reply;
    };
    const action = description.components.find(component => component.id === 'service-course').actions[0];
    const listing = check(await f.call(action.tool, action.args));
    assert.equal(listing.ok, true);
    for (const row of listing.content.entries) {
      const read = row.actions[0], lesson = check(await f.call(read.tool, read.args));
      assert.equal(lesson.ok, true);
      assert.equal(lesson.itemRef, row.ref);
    }
    const missing = check(await f.call(action.tool, { ...action.args, itemRef: 'lesson:absent' }));
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'SERVICE_COURSE_NOT_FOUND');
    if (root) {
      const tree = check(await f.call('workspace_tree_sek'));
      assert.equal(tree.ok, true);
      const folder = tree.entries.find(entry => entry.kind === 'folder').actions[0];
      assert.equal(check(await f.call(folder.tool, folder.args)).ok, true);
    }
  }
});
