import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';
import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { Diagnostics } from '../dist/diagnostics.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { WorkspaceRead, workspaceReadAdmitted, workspaceReadRef } from '../dist/workspace-read.js';

const fs = createRequire(import.meta.url)('node:fs/promises');
async function fixture(t) {
  const root = await fs.realpath(await fs.mkdtemp(join(await fixtureTemporaryParent(), 'sek-fix4-')));
  t.after(() => fs.rm(root, { recursive: true, force: true })); return root;
}
async function patch(overrides, action) {
  const original = Object.fromEntries(Object.keys(overrides).map(key => [key, fs[key]]));
  Object.assign(fs, overrides); syncBuiltinESMExports();
  try { return await action(); } finally { Object.assign(fs, original); syncBuiltinESMExports(); }
}

test('POSIX material paths admit ordinary leaves inside metadata-named folders', { skip: process.platform === 'win32' }, async t => {
  const parent = await fixture(t), root = join(parent, 'study');
  const init = await WorkspaceInit.configure(process.cwd(), parent, 'fabricated', { stateDir: join(parent, 'state') });
  const asked = await init.run({ location: root });
  const made = await init.run({ location: root, confirm: asked.confirmation.token }); assert.equal(made.ok, true);
  const store = await OwnWorkStore.connectFolder(root, 'Eget material', made.workspace.ref), storage = store.materialStorage();
  const directory = join(root, 'Eget material', '._backup'); await fs.mkdir(directory);
  assert.equal(await storage.path('Eget material/._backup/notes.md'), join(directory, 'notes.md'));
  await assert.rejects(storage.path('Eget material/._backup'), { code: 'UNSAFE_PATH' });
  await assert.rejects(storage.path('Eget material/._backup/Thumbs.db'), { code: 'UNSAFE_PATH' });
});

test('POSIX reads apply metadata omission only to the leaf and keep the folder itself unlisted', { skip: process.platform === 'win32' }, async t => {
  const root = await fixture(t), reader = new WorkspaceRead('fabricated', async () => ({ path: root, ref: 'workspace:fabricated' }));
  await fs.mkdir(join(root, 'own'));
  const names = ['._backup', '.DS_Store', 'Thumbs.db', 'desktop.ini', '~$backup'];
  for (const name of names) {
    const directory = join(root, 'own', name); await fs.mkdir(join(directory, 'ordinary'), { recursive: true });
    const path = `own/${name}/ordinary/notes.md`; await fs.writeFile(join(root, path), 'Fabricated bytes\n');
    assert.equal(workspaceReadAdmitted(path), true);
    const reply = await reader.read({ ref: workspaceReadRef(path) });
    assert.equal(reply.ok, true, JSON.stringify(reply)); assert.equal(reply.content, 'Fabricated bytes\n');
    const listed = await reader.tree({ under: workspaceReadRef(`own/${name}/ordinary`) });
    assert.equal(listed.ok, true); assert.deepEqual(listed.entries.map(entry => entry.name), ['notes.md']);
    assert.equal((await reader.read({ ref: workspaceReadRef(`own/${name}`) })).ok, false);
  }
  const listed = await reader.tree({ under: workspaceReadRef('own'), depth: 3 });
  assert.equal(listed.ok, true); assert.deepEqual(listed.entries, []); assert.equal(listed.withheld, 0);
});

function event() {
  return { timestamp: new Date().toISOString(), requestId: randomUUID(), instanceId: randomUUID(), operation: 'support_discover',
    outcome: 'prepared', build: 'a'.repeat(64), releaseIdentity: 'b'.repeat(64), prepared: [] };
}
for (const replaced of [false, true]) test(`Windows diagnostics stat failure closes its handle and ${replaced ? 'preserves a replacement' : 'removes its temporary'}`, async t => {
  const root = await fixture(t), opener = fs.open, log = new Diagnostics(root, 'win32'); let temporary, closed = false, failed = false;
  await patch({ open: async (name, ...args) => {
    const handle = await opener(name, ...args);
    if (basename(name).startsWith('.pending-') && (args[0] === 'wx' || typeof args[0] === 'number' && (args[0] & constants.O_CREAT))) {
      temporary = name; const close = handle.close.bind(handle);
      handle.stat = async () => {
        failed = true;
        if (replaced) { await fs.rename(name, name + '-original'); await fs.writeFile(name, 'Fabricated replacement\n'); }
        throw Object.assign(new Error('Fabricated stat failure'), { code: 'EIO' });
      };
      handle.close = async () => { await close(); closed = true; };
      handle.writeFile = async () => { assert.fail('A failed stat must prevent writing'); };
    }
    return handle;
  } }, async () => { assert.equal(await log.append(event()), 'unavailable'); });
  assert.ok(temporary); assert.equal(failed, true); assert.equal(closed, true);
  if (replaced) assert.equal(await fs.readFile(temporary, 'utf8'), 'Fabricated replacement\n');
  else await assert.rejects(fs.lstat(temporary), { code: 'ENOENT' });
  await assert.rejects(fs.lstat(log.path), { code: 'ENOENT' });
});
