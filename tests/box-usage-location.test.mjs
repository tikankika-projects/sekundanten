import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, chmod, rename, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { temporaryDirectory } from './helpers.mjs';
import { bindBoxUsageLocation, boxUsagePathLimits } from '../dist/box-usage-location.js';

async function fixture(t) {
  const root = await temporaryDirectory(t, 'b-');
  const [usage, state, workspace, diagnostics, packageRoot] = ['u','s','w','d','p'].map(name => join(root, name));
  for (const folder of [usage, state, workspace, diagnostics, packageRoot]) await mkdir(folder, { mode: 0o700 });
  const options = { usageDirectory: usage, stateDirectory: state, diagnostics, packageRoot,
    roots: async () => [workspace], temporaryRoots: [] };
  return { root, usage, state, workspace, diagnostics, packageRoot, options };
}
test('box location binds both identities and rechecks them at mutation boundaries', async t => {
  const f = await fixture(t), bound = await bindBoxUsageLocation(f.options);
  await bound.check(f.usage); await bound.check(f.state);
  await rename(f.usage, f.usage + '-old'); await mkdir(f.usage, { mode: 0o700 });
  await assert.rejects(bound.check(f.usage));
});
test('unknown roots and a lost state identity cannot authorise box logging', async t => {
  const f = await fixture(t), bound = await bindBoxUsageLocation(f.options);
  await rename(f.state, f.state + '-old'); await mkdir(f.state, { mode: 0o700 });
  await assert.rejects(bound.check(f.state));
  await assert.rejects(bindBoxUsageLocation({ ...f.options, roots: async () => undefined }));
});
test('box location refuses missing, relative, non-canonical, linked, shared and temporary allocations', async t => {
  const f = await fixture(t);
  for (const usageDirectory of ['relative', join(f.root, 'absent'), f.usage + '/', f.usage + '/../u'])
    await assert.rejects(bindBoxUsageLocation({ ...f.options, usageDirectory }), usageDirectory);
  const link = join(f.root, 'link'); await symlink(f.usage, link);
  await assert.rejects(bindBoxUsageLocation({ ...f.options, usageDirectory: link }));
  await chmod(f.usage, 0o755); await assert.rejects(bindBoxUsageLocation(f.options));
  await chmod(f.usage, 0o700);
  await assert.rejects(bindBoxUsageLocation({ ...f.options, temporaryRoots: [f.root] }));
});
test('temporary-root refusal recognises a canonical alias', async t => {
  const f = await fixture(t);
  const alias = join(f.root, 'temporary-alias');
  await symlink(f.root, alias, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(bindBoxUsageLocation({ ...f.options, temporaryRoots: [alias] }));
});
test('box usage cannot overlap any protected directory in either direction', async t => {
  const f = await fixture(t);
  for (const key of ['stateDirectory', 'diagnostics', 'packageRoot'])
    await assert.rejects(bindBoxUsageLocation({ ...f.options, [key]: f.usage }));
  await assert.rejects(bindBoxUsageLocation({ ...f.options, roots: async () => [f.usage] }));
  await assert.rejects(bindBoxUsageLocation({ ...f.options, roots: async () => [f.root] }));
});
test('Linux usage and state limits count UTF-8 bytes separately', () => {
  assert.doesNotThrow(() => boxUsagePathLimits('/' + 'a'.repeat(56), '/' + 's'.repeat(42), 'linux'));
  assert.throws(() => boxUsagePathLimits('/' + 'a'.repeat(57), '/s', 'linux'));
  assert.throws(() => boxUsagePathLimits('/u', '/' + 's'.repeat(43), 'linux'));
  assert.throws(() => boxUsagePathLimits('/' + 'é'.repeat(29), '/s', 'linux'));
  assert.doesNotThrow(() => boxUsagePathLimits('/' + 'a'.repeat(57), '/s', 'darwin'));
});
