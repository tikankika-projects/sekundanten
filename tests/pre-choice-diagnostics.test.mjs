import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lstat, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fixture, temporaryDirectory, cleanupAfterTest, methodReply, diagnosticFile } from './helpers.mjs';

test('fallback diagnostics wait for a choice and stop when its recorded folder is missing (C43)', async t => {
  const f = await fixture();
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const state = join(await temporaryDirectory(t, 'sek-choice-state-'), 'state');
  const logs = join(state, 'logs'), study = join(f.root, 'Study');
  async function connect() {
    const client = new Client({ name: 'fabricated-choice', version: '1' });
    cleanupAfterTest(t, () => client.close(), 'close');
    await client.connect(new StdioClientTransport({ command: process.execPath, stderr: 'pipe',
      args: ['dist/index.js', '--bundle', f.path, '--workspace-parent', f.root],
      env: { ...process.env, SEKUNDANTEN_STATE_DIR: state } }));
    return client;
  }
  let client = await connect();
  const call = async (name, args = {}) => (await client.callTool({ name, arguments: args })).structuredContent;
  const before = methodReply(await client.callTool({ name: 'support_discover', arguments: {} }));
  assert.equal(before.diagnostics.status, 'unavailable');
  await assert.rejects(lstat(logs), { code: 'ENOENT' });
  await call('init_workspace_sek', { location: study });
  await call('init_workspace_sek', { location: study, confirm: false });
  await assert.rejects(lstat(logs), { code: 'ENOENT' });
  const asked = await call('init_workspace_sek', { location: study });
  assert.equal((await call('init_workspace_sek', { location: study, confirm: asked.confirmation.token })).pointer, 'written');
  assert.ok(await diagnosticFile(logs));
  await client.close(); client = await connect();
  assert.equal(methodReply(await client.callTool({ name: 'support_discover', arguments: {} })).diagnostics.status, 'recorded');
  await client.close(); await rm(study, { recursive: true }); client = await connect();
  const missingReply = await client.callTool({ name: 'support_discover', arguments: {} });
  assert.equal(missingReply.isError, true);
  const missing = JSON.parse(missingReply.content[0].text);
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'NOT_INITIALISED');
  assert.match(missing.personTexts.en, /chosen study folder cannot be found/);
});

test('a retained pointer still proves choice when its allowed root has gone', async t => {
  const { WorkspaceInit } = await import('../dist/init-workspace.js');
  const { mkdir } = await import('node:fs/promises');
  const outer = await temporaryDirectory(t, 'sek-choice-retained-');
  const parent = join(outer, 'parent'), study = join(parent, 'Study'), state = join(outer, 'state');
  await mkdir(parent);
  const init = await WorkspaceInit.configure(process.cwd(), parent, 'fixture', { stateDir: state });
  const asked = await init.run({ location: study });
  assert.equal((await init.run({ location: study, confirm: asked.confirmation.token })).pointer, 'written');
  await rm(parent, { recursive: true });
  assert.equal(await init.hasRecordedWorkspaceChoice(), true);
});
