import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, readFile, writeFile, readdir, rm, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { loadCatalogue } from '../dist/catalogue.js';
import { createServer } from '../dist/server.js';
import { registerNovaSurface } from '../dist/nova-surface.js';
import { Diagnostics } from '../dist/diagnostics.js';
import { Workspace } from '../dist/workspace.js';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { fixtureCredential } from '../tools/fixture-credential.mjs';
import { fixture, temporaryDirectory, cleanupAfterTest } from './helpers.mjs';

const fabricatedServiceVersion = '0.0.0';

async function rows(parent) {
  const values = [];
  for (const entry of await readdir(parent, { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; })) {
    const path = join(parent, entry.name);
    if (entry.isDirectory()) values.push(...await rows(path));
    else if (entry.name.startsWith('usage-') && entry.name.endsWith('.jsonl')) values.push(...(await readFile(path, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse));
  }
  return values;
}
async function provision(t, enabled = true) {
  const f = await fixture(undefined, { production: true }); cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const outer = await temporaryDirectory(t, 'sek-box-usage-'), state = join(outer, 'state'), parent = join(outer, 'logs');
  const init = await WorkspaceInit.configure(process.cwd(), f.root, fabricatedServiceVersion, { stateDir: state });
  const location = join(f.root, 'Study'), asked = await init.run({ location });
  assert.equal((await init.run({ location, confirm: asked.confirmation.token })).ok, true);
  await writeFile(join(state, 'allowed-root'), f.root, { mode: 0o600 });
  await mkdir(parent, { mode: 0o700 });
  if (enabled) await writeFile(join(state, 'usage-log-provision.json'), JSON.stringify({ format: 1, onePerson: true, logParent: parent }), { mode: 0o600 });
  const credential = await fixtureCredential(outer);
  const note = 'Fabricated box reading bytes.\r\n';
  await writeFile(join(location, 'Fabricated.txt'), note);
  const directories = [];
  const connect = async (route, connectionMode = 'bridged') => {
    const directory = join(parent, randomUUID()); directories.push(directory);
    const client = new Client({ name: 'NOVA', version: '1' });
    cleanupAfterTest(t, () => client.close(), 'close');
    await client.connect(new StdioClientTransport({ command: process.execPath, stderr: 'pipe',
      args: ['dist/index.js', '--bundle', f.path, '--mode', 'box', '--route', route, '--connection-mode', connectionMode,
        '--client-label', 'fabricated-box', '--developer-mode', 'true', '--log-dir', directory],
      env: { ...process.env, ...credential, SEKUNDANTEN_STATE_DIR: state } }));
    const call = (name, args = {}) => client.callTool({ name, arguments: args });
    return { client, call, directory };
  };
  return { ...f, outer, state, parent, location, note, directories, connect };
}

for (const provisioned of [true, false]) test(`box keeps usage logging and all usage choices unavailable (provisioned=${provisioned})`, async t => {
  const f = await provision(t, provisioned);
  for (const route of ['client', 'shell']) for (const connectionMode of ['local-stdio', 'bridged']) {
    const peer = await f.connect(route, connectionMode);
    assert.ok(!(await peer.client.listTools()).tools.some(tool => tool.name.startsWith('usage_')));
    const reply = await peer.call('describe_workspace_sek');
    assert.equal(reply.content.length, 1);
    assert.ok(!reply.structuredContent.actions.some(action => action.name.startsWith('usage.')));
    assert.equal(/usage[ -]log|användningslogg|usage[._]/i.exec(JSON.stringify(reply))?.[0], undefined);
    const tree = (await peer.call('workspace_tree_sek')).structuredContent;
    assert.equal(tree.ok, true);
    const read = (await peer.call('file_read_sek', { ref: workspaceReadRef('Fabricated.txt') })).structuredContent;
    assert.equal(read.content, f.note);
    const start = await peer.call('sekundanten_start');
    assert.equal(/usage[ -]log|användningslogg|usage[._]/i.exec(JSON.stringify(start))?.[0], undefined);
    await peer.client.close();
  }
  assert.deepEqual(await rows(f.parent), []);
  for (const name of ['usage-log-choice.json', 'usage-choice.json'])
    await assert.rejects(lstat(join(f.state, name)), { code: 'ENOENT' });
  for (const route of ['client', 'shell']) {
    const peer = await f.connect(route);
    await peer.call('describe_workspace_sek'); await peer.client.close();
  }
  assert.deepEqual(await rows(f.parent), []);
  assert.ok(!(await readdir(f.parent)).includes('usage-log'));
});


for (const route of ['client', 'shell']) test(`direct box registration removes unreachable usage controls and text (${route})`, async t => {
  const f = await provision(t);
  const init = await WorkspaceInit.configure(process.cwd(), f.root, fabricatedServiceVersion, { stateDir: f.state, mode: 'box' });
  const check = await Workspace.configure(f.root, init.config.layout, location => init.describe(location));
  const description = await init.describe(f.location);
  await check.bind(f.location, description.workspace, true);
  const workspace = { init, check };
  // Deliberately pass the former launch fields: callers cannot revive the retired box path.
  const launch = { clientLabel: 'fabricated-box', route, connectionMode: 'local-stdio', serviceMode: 'developer', workspace,
    boxUsage: { status: async () => 'pending', actions: async () => [{ name: 'usage.notice', tool: 'usage_notice_acknowledge_sek' }] },
    usage: { store: {} } };
  const identity = { name: 'sekundanten', version: fabricatedServiceVersion, build: 'a'.repeat(64) };
  const handlers = new Map();
  registerNovaSurface({ registerTool(name, definition, handler) { handlers.set(name, handler); } },
    identity, 'instance:fabricated', workspace, true, undefined, undefined, undefined, launch);
  assert.ok(![...handlers.keys()].some(name => name.startsWith('usage_')));
  const described = await handlers.get('describe_workspace_sek')({});
  assert.equal(/usage[ -]log|användningslogg|usage[._]/i.exec(JSON.stringify(described))?.[0], undefined);
  const ordinaryHandlers = new Map();
  registerNovaSurface({ registerTool(name, definition, handler) { ordinaryHandlers.set(name, handler); } },
    identity, 'instance:fabricated', workspace, true, undefined, undefined, undefined, { ...launch, serviceMode: 'ordinary' });
  const ordinary = await ordinaryHandlers.get('describe_workspace_sek')({});
  assert.deepEqual({ ...described.structuredContent, serviceMode: 'ordinary' }, ordinary.structuredContent);
  const catalogue = await loadCatalogue(f.path);
  const server = createServer(catalogue, new Diagnostics(join(f.outer, 'diagnostics')), identity, launch);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'NOVA', version: '1' });
  cleanupAfterTest(t, async () => { await client.close(); await server.close(); }, 'close');
  await server.connect(b); await client.connect(a);
  assert.ok(!(await client.listTools()).tools.some(tool => tool.name.startsWith('usage_')));
  for (const name of ['describe_workspace_sek', 'sekundanten_start']) {
    const reply = await client.callTool({ name, arguments: {} });
    assert.equal(/usage[ -]log|användningslogg|usage[._]/i.exec(JSON.stringify(reply))?.[0], undefined);
  }
});
