import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { lstat, link, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { FolderLog, folderLogLimit } from '../dist/diagnostics.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { OwnWorkStore } from '../dist/own-work-store.js';

async function temporary(t) {
  const root = await realpath(await mkdtemp(join(await fixtureTemporaryParent(), 'sek-file-safety-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
const row = () => ({ timestamp: new Date().toISOString(), requestId: randomUUID(), operation: 'support_discover',
  releaseIdentity: 'a'.repeat(64), texts: [{ id: 'fabricated', version: 'fixture', sha256: 'b'.repeat(64) }] });

for (const size of [4, folderLogLimit]) test(`folder delivery refuses a hard link with ${size} bytes without changing its target`, async t => {
  const root = await temporary(t), logs = join(root, '_system/logs'), outside = join(root, 'outside');
  await mkdir(logs, { recursive: true });
  const original = Buffer.alloc(size, 'x');
  await writeFile(outside, original);
  await link(outside, join(logs, 'delivery.jsonl'));
  assert.equal(await new FolderLog().append({ path: root, identity: await lstat(root, { bigint: true }) }, row()), 'unavailable');
  assert.deepEqual(await readFile(outside), original);
  assert.equal((await stat(outside)).nlink, 2);
});

test('folder delivery checks the opened descriptor when a hard link replaces the checked name', async t => {
  const root = await temporary(t), logs = join(root, '_system/logs'), outside = join(root, 'outside');
  await mkdir(logs, { recursive: true });
  const path = join(logs, 'delivery.jsonl');
  await writeFile(path, ''); await writeFile(outside, 'Fabricated outside bytes');
  const promises = createRequire(import.meta.url)('node:fs/promises'), originalOpen = promises.open;
  let swaps = 0;
  promises.open = async (name, ...args) => {
    // Linux opens through the held directory in procfs; other platforms use the named path.
    if (!swaps && basename(String(name)) === 'delivery.jsonl' && await realpath(dirname(String(name))) === logs) {
      await rm(path); await link(outside, path); swaps++;
    }
    return originalOpen(name, ...args);
  };
  syncBuiltinESMExports();
  try {
    const result = await new FolderLog().append({ path: root, identity: await lstat(root, { bigint: true }) }, row());
    assert.equal(swaps, 1, 'The hard link must replace the checked name before open');
    assert.equal(result, 'unavailable');
    assert.equal(await readFile(outside, 'utf8'), 'Fabricated outside bytes');
  } finally { promises.open = originalOpen; syncBuiltinESMExports(); }
});

test('own-work listing and reading withhold a document hard-linked from another folder', async t => {
  const parent = await temporary(t), root = join(parent, 'study');
  const init = await WorkspaceInit.configure(process.cwd(), parent, 'fixture', { stateDir: join(parent, 'state') });
  const asked = await init.run({ location: root });
  const made = await init.run({ location: root, confirm: asked.confirmation.token });
  assert.equal(made.ok, true);
  const store = await OwnWorkStore.connectFolder(root, 'Eget material', made.workspace.ref);
  const created = await store.create({ operationId: randomUUID(), title: 'Fabricated note', text: 'Constructed text.\n' }, 'learner');
  const before = await store.list(created.target.workspaceId, 'learner');
  assert.equal(before.documents.length, 1);
  await link(join(root, 'Eget material/Fabricated note.md'), join(parent, 'other-workspace.md'));
  assert.deepEqual((await store.list(created.target.workspaceId, 'learner')).documents, []);
  await assert.rejects(store.read(created.target, 'learner'), { code: 'NOT_FOUND' });
});

