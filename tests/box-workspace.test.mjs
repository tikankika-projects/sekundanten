import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { initConfig, WorkspaceInit } from '../dist/init-workspace.js';
import { initWorkspace } from '../vendor/init-basis/basis.mjs';
import { fixtureCredential } from '../tools/fixture-credential.mjs';
import { cleanupAfterTest, fixture, methodReply, methodTools, rows, serviceEnvironment, snapshotWithoutCallLog, temporaryDirectory } from './helpers.mjs';
import { testTime } from './time.mjs';

for (const route of ['client', 'shell']) test(`explicit box workspace ignores a different saved pointer on ${route}`, async t => {
  const root = await temporaryDirectory(t, 'sek-box-binding-');
  const box = join(root, 'box'), state = join(root, 'state');
  await mkdir(box);
  const config = await initConfig(process.cwd(), undefined, 'fixture', { mode: 'box', boxRoot: box, stateDir: state });
  const made = await initWorkspace(config);
  assert.equal(made.ok, true);
  const local = await WorkspaceInit.configure(process.cwd(), root, 'fixture', { stateDir: state });
  const location = join(root, 'other');
  const proposal = await local.run({ location });
  const other = await local.run({ location, confirm: proposal.confirmation.token });
  assert.equal(other.ok, true);
  await writeFile(join(box, 'Osorterat', 'fabricated.txt'), 'Fabricated box content.');
  const f = await fixture(undefined, { production: true });
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const env = { ...await serviceEnvironment(t), ...await fixtureCredential(root), SEKUNDANTEN_STATE_DIR: state };
  const client = new Client({ name: 'fabricated-box', version: '1' });
  cleanupAfterTest(t, () => client.close(), 'close');
  await client.connect(new StdioClientTransport({ command: process.execPath, cwd: process.cwd(), env, stderr: 'pipe',
    args: [resolve('dist/index.js'), '--mode', 'box', '--route', route, '--client-label', 'fabricated-box',
      '--bundle', f.path, '--box-workspace', box, '--log-dir', join(root, 'logs')] }));
  const describe = async () => (await client.callTool({ name: 'describe_workspace_sek', arguments: {} })).structuredContent;
  const description = await describe();
  assert.equal(description.workspace, made.workspace.ref);
  assert.notEqual(description.workspace, other.workspace.ref);
  assert.equal(description.readOnly, false);
  for (const tool of (await client.listTools()).tools)
    assert.equal(tool.annotations.readOnlyHint, ![...methodTools, 'ai_request_add_sek', 'ai_request_add_workspace_sek', 'memo_add_sek', 'ai_request_done_sek', 'ai_request_drop_sek', 'operation_lookup_sek'].includes(tool.name), tool.name);
  // Corrupting the saved pointer after connection cannot affect an explicit box binding.
  await writeFile(join(state, createHash('sha256').update(root.normalize('NFC')).digest('hex')), 'missing');
  assert.equal((await describe()).workspace, made.workspace.ref);
  const before = await snapshotWithoutCallLog(location);
  const theory = description.components.find(component => component.kind === 'methods');
  const delivered = methodReply(await client.callTool({ name: 'method_read_sek',
    arguments: { id: 'entry', releaseIdentity: theory.releaseIdentity } }));
  assert.equal(delivered.ok, true);
  assert.equal(delivered.folderLog, 'recorded');
  const log = await rows(join(box, '_system/logs/delivery.jsonl'));
  assert.equal(log.length, 1);
  assert.equal(log[0].requestId, delivered.requestId);
  assert.equal(log[0].use, 'shown');
  assert.deepEqual(await snapshotWithoutCallLog(location), before, 'The saved-pointer workspace stays unchanged');
  assert.equal(await readFile(join(box, 'Osorterat', 'fabricated.txt'), 'utf8'), 'Fabricated box content.');
});

for (const variant of ['local', 'relative', 'missing', 'linked']) test(`explicit box workspace refuses ${variant}`, async t => {
  const root = await temporaryDirectory(t, 'sek-box-invalid-');
  const box = join(root, 'box'); await mkdir(box);
  let workspace = box;
  if (variant === 'relative') workspace = 'box';
  if (variant === 'missing') workspace = join(root, 'missing');
  if (variant === 'linked') {
    workspace = join(root, 'linked');
    await symlink(box, workspace, process.platform === 'win32' ? 'junction' : 'dir');
  }
  const result = spawnSync(process.execPath, [resolve('dist/index.js'), '--mode', variant === 'local' ? 'local' : 'box',
    '--client-label', 'fabricated-box', '--bundle', 'method-manifest.json', '--box-workspace', workspace,
    '--log-dir', join(root, 'logs')], {
    env: { ...await serviceEnvironment(t), ...await fixtureCredential(root), SEKUNDANTEN_STATE_DIR: join(root, 'state') },
    encoding: 'utf8', input: '', timeout: testTime(5000),
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, variant === 'local' ? /INCOMPATIBLE_OPTIONS/ : /WORKSPACE_INVALID/);
  assert.equal(result.stdout, '');
});
