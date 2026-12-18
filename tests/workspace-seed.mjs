import assert from 'node:assert/strict';
import { cpSync } from 'node:fs';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { after } from 'node:test';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';

let seed, seedParent;
after(async () => {
  if (seedParent) await rm(seedParent, { recursive: true, force: true });
});

async function workspaceSeed() {
  seedParent = await realpath(await mkdtemp(join(await fixtureTemporaryParent(), 'sek-workspace-seed-')));
  const root = join(seedParent, 'study');
  const init = await WorkspaceInit.configure(process.cwd(), seedParent, 'fixture', { stateDir: join(seedParent, 'state') });
  const asked = await init.run({ location: root });
  const created = await init.run({ location: root, confirm: asked.confirmation.token });
  assert.equal(created.ok, true, JSON.stringify(created));
  return { root, ref: created.workspace.ref };
}

/** Each case receives independent files; the worker's seed is never exposed or changed. */
export async function seededWorkspace(root, allowed, state) {
  const template = await (seed ??= workspaceSeed());
  // Native recursive copies avoid scheduling a promise for every installed file.
  // Copy only the study folder: every case establishes its own pointer and state.
  cpSync(template.root, root, { recursive: true });
  const init = await WorkspaceInit.configure(process.cwd(), allowed, 'fixture', { stateDir: state });
  const created = await init.run({ location: root }, { askHost: async () => 'accept' });
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.equal(created.workspace.ref, template.ref);
  assert.equal(created.pointer, 'written');
  return { created };
}
