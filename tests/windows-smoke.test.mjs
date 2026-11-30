import { testTime } from './time.mjs';
import { rows as readRows, diagnosticFile, methodReply, methodTools, cleanupAfterTest, drainStdioStderr } from './helpers.mjs';
import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { windowsWriterLaunch } from './windows-writer-fixture.mjs';

const call = async (client, name, args = {}) => {
  const reply = await client.callTool({ name, arguments: args });
  return methodTools.includes(name) ? methodReply(reply) : reply.structuredContent;
};
async function confirm(client, name, args) {
  const proposed = await call(client, name, args);
  return proposed.confirmation ? call(client, name, { ...args, confirm: proposed.confirmation.token }) : proposed;
}
test('Windows stdio setup, delivery, diagnostics, saved work, replay and competing writers', { skip: process.platform !== 'win32', timeout: testTime(180_000) }, async t => {
  const temporary = await realpath(await mkdtemp(join(await fixtureTemporaryParent(), 'sek-windows-smoke-')));
  const logs = join(temporary, 'diagnostics');
  cleanupAfterTest(t, () => rm(temporary, { recursive: true, force: true }));
  cleanupAfterTest(t, () => rm(logs, { recursive: true, force: true }));
  const home = join(temporary, 'home'), state = join(temporary, 'state'), parent = join(temporary, 'studies');
  for (const directory of [home, state, parent, logs]) await mkdir(directory, { recursive: true });

  async function connect() {
    const launch = await windowsWriterLaunch(temporary, { ...process.env, HOME: home, USERPROFILE: home, SEKUNDANTEN_STATE_DIR: state });
    const client = new Client({ name: 'windows-smoke', version: 'fixture' });
    const transport = new StdioClientTransport({ command: process.execPath, cwd: process.cwd(),
      args: [...launch.args, resolve('dist/index.js'), '--mode', 'local', '--workspace-parent', parent, '--bundle', resolve('method-manifest.json'), '--log-dir', logs],
      env: launch.env, stderr: 'pipe' });
    const stderr = drainStdioStderr(transport);
    cleanupAfterTest(t, async () => {
      if (stderr().bytes) t.diagnostic(JSON.stringify({ server: 'windows-smoke', stderr: stderr() }));
      await client.close();
      await launch.assertNoSpawn();
    }, 'close');
    await client.connect(transport);
    return client;
  }
  const first = await connect();
  const location = join(parent, 'Fabricated study');
  const initialised = await confirm(first, 'init_workspace_sek', { location }); assert.equal(initialised.ok, true, JSON.stringify(initialised));
  const workspaceRef = initialised.workspace.ref;
  const discovered = await call(first, 'support_discover'); assert.equal(discovered.ok, true);
  assert.equal((await confirm(first, 'init_context_sek', { workspaceRef, operationId: randomUUID() })).ok, true);
  assert.equal((await confirm(first, 'init_course', { workspaceRef, operationId: randomUUID(), name: 'Fabricated course' })).ok, true);
  const method = await call(first, 'method_read_sek', { id: 'foundation', releaseIdentity: discovered.releaseIdentity });
  assert.equal(method.ok, true); assert.equal(method.diagnostics.status, 'recorded'); assert.equal(method.folderLog, 'recorded');
  const diagnosticRows = await readRows(await diagnosticFile(logs));
  assert.ok(diagnosticRows.some(row => row.operation === 'method_read_sek'));
  const create = { operationId: randomUUID(), title: 'CON', text: 'Fabricated Windows text.\n' };
  const saved = await call(first, 'own_work_create', create); assert.equal(saved.state, 'confirmed'); assert.notEqual(saved.name.toUpperCase(), 'CON.MD');
  const document = (await call(first, 'own_work_read', { target: saved.target })).document;
  assert.equal(document.properties.title, create.title);
  const request = { target: saved.target, operationId: randomUUID(), expectedRevision: document.revision,
    changes: { blocks: [{ id: document.blocks[0].id, text: 'Fabricated edited text.\n' }] } };
  const edited = await call(first, 'own_work_commit', request); assert.equal(edited.state, 'confirmed');
  const replayed = await call(first, 'own_work_commit', request); assert.deepEqual(replayed.receipt, edited.receipt);
  const tree = await call(first, 'workspace_tree_sek', { under: workspaceReadRef('Eget material') }); assert.equal(tree.ok, true);
  const selected = tree.entries.find(entry => entry.name === saved.name); assert.ok(selected);
  assert.match((await call(first, 'file_read_sek', { ref: selected.ref })).content, /Fabricated edited text/);
  const second = await connect();
  assert.equal((await call(second, 'init_workspace_sek', { location })).ok, true);
  const common = { target: saved.target, expectedRevision: edited.receipt.resultingRevision };
  const writes = await Promise.all([first, second].map((client, index) => call(client, 'own_work_commit', { ...common, operationId: randomUUID(), changes: { properties: { set: { title: `Fabricated writer ${index}` } } } })));
  assert.deepEqual(writes.map(result => result.state).sort(), ['confirmed', 'conflict']);
  const source = join(location, 'portfolio', 'source.txt'); await writeFile(source, 'Fabricated linked text.\n');
  await link(source, join(location, 'portfolio', 'hard-linked.txt'));
  const outside = join(temporary, 'outside'); await mkdir(outside); await writeFile(join(outside, 'secret.txt'), 'Fabricated outside text.\n');
  await symlink(outside, join(location, 'portfolio', 'junction'), 'junction');
  const withheld = await call(first, 'workspace_tree_sek', { under: workspaceReadRef('portfolio'), depth: 2 });
  assert.equal(withheld.ok, true); assert.equal(withheld.entries.length, 0); assert.equal(withheld.withheld, 3);
  for (const path of ['portfolio/source.txt', 'portfolio/hard-linked.txt', 'portfolio/junction/secret.txt'])
    assert.equal((await call(first, 'file_read_sek', { ref: workspaceReadRef(path) })).code, 'NOT_FOUND');
});
