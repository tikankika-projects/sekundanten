import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { WorkspaceInit, initReplySchema } from '../dist/init-workspace.js';
import { ContextInit, contextReplySchema } from '../dist/init-context.js';
import { describeWorkspace, upgradeWorkspace } from '../vendor/init-basis/basis.mjs';
import { temporaryDirectory } from './helpers.mjs';

async function fixture(t) {
  const parent = await temporaryDirectory(t, 'sek-basis-adapters-');
  const allowed = join(parent, 'allowed'); await mkdir(allowed);
  const init = await WorkspaceInit.configure(process.cwd(), allowed, 'fixture', { stateDir: join(parent, 'state') });
  const root = join(allowed, 'Fabricated');
  const made = await init.run({ location: root }, { askHost: async () => 'accept' });
  assert.equal(made.ok, true, JSON.stringify(made));
  return { init, root, made };
}

test('adapters retain serving mode and recorded provenance in setup and context replies', async t => {
  const { init, root, made } = await fixture(t);
  assert.equal(initReplySchema.parse(made).recordedMode, 'local');
  const described = await init.describe(root);
  assert.equal(described.recordedMode, 'local');
  const context = await ContextInit.configure(process.cwd(), init.config, 'fabricated-release');
  const reply = await context.run(root, { workspaceRef: made.workspace.ref, operationId: 'c09ebeff-cbc1-5182-abde-dc50b0ccd768' }, async () => 'accept');
  assert.equal(reply.ok, true);
  assert.equal(contextReplySchema.parse(reply).recordedMode, 'local');
  const box = await WorkspaceInit.configure(process.cwd(), undefined, 'fixture', { mode: 'box', boxRoot: root, stateDir: init.config.stateDir });
  const inspected = await box.describe(root);
  assert.equal(inspected.ok, true);
  assert.equal(inspected.mode, 'box');
  assert.equal(inspected.recordedMode, 'local');
  const boxContext = await ContextInit.configure(process.cwd(), box.config, 'fabricated-release');
  assert.equal((await boxContext.describe(root, 'nova')).completeness.state, 'draft');
});

test('K1 inbox upgrade asks nothing and preserves reservation and recorded provenance', async t => {
  const { init, root, made } = await fixture(t);
  const inbox = 'Fabricated inbox';
  const config = { ...init.config, layout: { ...init.config.layout, inbox, folders: [...init.config.layout.folders, inbox] } };
  const reservation = await readFile(join(root, '.init-workspace-reservation.json'));
  let questions = 0;
  const upgraded = await upgradeWorkspace(config, { location: root }, { askHost: async () => { questions++; return 'decline'; } });
  assert.equal(upgraded.ok, true, JSON.stringify(upgraded));
  assert.deepEqual(upgraded.created, [inbox]);
  assert.equal(upgraded.workspace.ref, made.workspace.ref);
  assert.equal(upgraded.recordedMode, 'local');
  assert.equal(questions, 0);
  assert.equal(Object.hasOwn(upgraded, 'confirmation'), false);
  assert.deepEqual(await readFile(join(root, '.init-workspace-reservation.json')), reservation);
  assert.equal((await describeWorkspace(config, { location: root })).ok, true);
  assert.equal((await upgradeWorkspace(config, { location: root })).alreadyUpgraded, true);
});


test('the 0.4.26 Node engine and every recorded payload retain their source bytes', async () => {
  const source = await readFile('vendor/init-basis/SOURCE.md', 'utf8');
  assert.match(source, /version 0\.4\.26/);
  assert.match(source, /bd75790ee348164d1b41e235ec652810696f2f90/);
  const payloads = [...source.matchAll(/^\| `([^`]+)` \| `([a-f0-9]{64})` \|$/gm)];
  assert.equal(payloads.length, 9);
  for (const [file, expected] of [
    ['basis.mjs', '9d3278bc0fd27efeb3b5a9d48bf7193ce42bebeca06fa6cefce43cb324bb9732'],
  ]) assert.equal(payloads.find(([, path]) => path === file)?.[2], expected);
  for (const [, path, expected] of payloads)
    assert.equal(createHash('sha256').update(await readFile(join('vendor/init-basis', path))).digest('hex'), expected, path);
});

test('the service-owned kit profile names the current client route', async () => {
  const profile = JSON.parse(await readFile('kit/sek.json', 'utf8'));
  assert.equal(profile.route, 'client');
});
