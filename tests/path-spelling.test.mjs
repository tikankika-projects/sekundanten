import { keepsNfdName } from './helpers.mjs';
import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { initConfig, WorkspaceInit } from '../dist/init-workspace.js';

// A recording basis makes the adapter's arguments observable even on APFS, where NFC and NFD resolve alike.
async function fixture(t) {
  const packageRoot = await mkdtemp(join(await fixtureTemporaryParent(), 'sek-path-spelling-'));
  t.after(() => rm(packageRoot, { recursive: true, force: true }));
  await mkdir(join(packageRoot, 'vendor/init-basis/examples'), { recursive: true });
  await writeFile(join(packageRoot, 'workspace-layout.json'), JSON.stringify({
    service: 'sek', marker: '.sekundanten.json',
    layout: { folders: [], files: [], scopes: [], components: [] }, legacy: [],
  }));
  await writeFile(join(packageRoot, 'vendor/init-basis/examples/markers.json'), '[]');
  await writeFile(join(packageRoot, 'vendor/init-basis/basis.mjs'), `
    export const calls = [];
    export const descriptions = [];
    export let validatedRoot;
    export function validateConfig(config) { validatedRoot = config.allowedRoot; }
    export async function directory() {}
    export async function initWorkspace(config, request) {
      calls.push({ config, allowedRoot: config.allowedRoot, location: request.location });
      return { ok: true, workspace: { ref: null } };
    }
    export async function describeWorkspace(config, request) {
      const location = config.mode === 'box' ? config.boxRoot : request.location;
      descriptions.push({ allowedRoot: config.allowedRoot, location, mode: config.mode, request });
      return { ok: true, workspace: location ?? null, legacy: false, scopes: [], components: [] };
    }
  `);
  if (!await keepsNfdName(packageRoot)) { t.skip('filesystem distinguishes NFC and NFD spellings'); return; }
  const folder = join(packageRoot, 'ra\u0308kna');
  await mkdir(folder);
  const onDisk = await realpath(folder);
  assert.notEqual(onDisk, onDisk.normalize('NFC'), 'The fixture must expose a decomposed on-disk spelling.');
  return { packageRoot, onDisk, stateDir: join(packageRoot, 'state') };
}

test('the preset root keeps its on-disk spelling in the configuration and basis validation', async t => {
  const f = await fixture(t); if (!f) return;
  const config = await initConfig(f.packageRoot, f.onDisk, 'fixture', { stateDir: f.stateDir });
  assert.equal(config.allowedRoot, f.onDisk);
  const init = await WorkspaceInit.configure(f.packageRoot, f.onDisk, 'fixture', { stateDir: f.stateDir });
  assert.equal(init.config.allowedRoot, f.onDisk);
  assert.equal(await init.allowedRoot(), f.onDisk);
  const basis = await import(pathToFileURL(join(f.packageRoot, 'vendor/init-basis/basis.mjs')).href);
  assert.equal(basis.validatedRoot, f.onDisk);
});

for (const preset of [false, true]) {
  test(`writer and inspector use matching on-disk roots and locations, preset: ${preset}`, async t => {
    const f = await fixture(t); if (!f) return;
    const location = join(f.onDisk, 'arbetsa\u0308ta');
    await mkdir(location);
    await mkdir(f.stateDir);
    await writeFile(join(f.stateDir, 'allowed-root'), f.onDisk.normalize('NFC'));
    const init = await WorkspaceInit.configure(f.packageRoot, preset ? f.onDisk : undefined, 'fixture', { stateDir: f.stateDir });
    assert.equal(await init.allowedRoot(), f.onDisk);
    await init.run({ location: location.normalize('NFC') });
    await init.run({ location: join(f.onDisk.normalize('NFC'), 'New') });
    const basis = await import(pathToFileURL(join(f.packageRoot, 'vendor/init-basis/basis.mjs')).href);
    assert.equal(basis.calls[0].allowedRoot, f.onDisk);
    assert.equal(basis.calls[0].location, await realpath(location));
    assert.equal(basis.calls[1].allowedRoot, f.onDisk);
    assert.equal(basis.calls[1].location, join(f.onDisk, 'New'));
    assert.equal(basis.calls[0].config, basis.calls[1].config, 'Confirmation authority must remain the same object.');
    assert.equal((await init.describe(await realpath(location))).workspace, await realpath(location));
    assert.deepEqual(basis.descriptions.at(-1), { allowedRoot: f.onDisk, location: await realpath(location), mode: 'local', request: { location: await realpath(location) } });
    if (!preset) {
      const other = join(f.packageRoot, 'na\u0308sta');
      await mkdir(other);
      await writeFile(join(f.stateDir, 'allowed-root'), other.normalize('NFC'));
      await init.run({ location: join(other.normalize('NFC'), 'New') });
      assert.equal(basis.calls[2].allowedRoot, await realpath(other));
      assert.equal(basis.calls[2].location, join(await realpath(other), 'New'));
      assert.equal(basis.calls[0].config, basis.calls[2].config);
    }
  });
}

for (const mode of ['local', 'box']) {
  test(`describe passes the verified on-disk spelling to the basis in ${mode} mode`, async t => {
    const f = await fixture(t); if (!f) return;
    const init = await WorkspaceInit.configure(f.packageRoot, undefined, 'fixture', { mode, stateDir: f.stateDir });
    assert.equal((await init.describe(f.onDisk)).workspace, f.onDisk);
    const basis = await import(pathToFileURL(join(f.packageRoot, 'vendor/init-basis/basis.mjs')).href);
    assert.deepEqual(basis.descriptions.at(-1), { allowedRoot: undefined, location: f.onDisk, mode,
      request: mode === 'box' ? {} : { location: f.onDisk } });
    assert.equal((await init.describe()).workspace, null);
  });
}
