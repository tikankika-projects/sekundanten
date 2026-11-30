import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { serviceConfiguration } from '../dist/service-config.js';

for (const [value, mode] of [[undefined, 'ordinary'], ['false', 'ordinary'], ['true', 'developer']]) {
  test(`developer setting ${String(value)} selects ${mode}`, () => {
    assert.deepEqual(serviceConfiguration(value), { serviceMode: mode });
  });
}
for (const value of ['', 'TRUE', '0', '${user_config.developer_mode}', 'ordinary']) {
  test(`developer setting refuses ${value}`, () => assert.throws(() => serviceConfiguration(value), { code: 'INVALID_DEVELOPER_MODE' }));
}

test('developer mode refuses an experiment before loading its inputs', () => {
  const result = spawnSync(process.execPath, ['dist/index.js', '--developer-mode', 'true', '--experiment', 'reviewing-and-reworking-text'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^DEVELOPER_MODE_EXPERIMENT:/);
});

for (const serviceMode of ['ordinary', 'developer']) test(`shell declaration reports configured ${serviceMode}`, async t => {
  const { fixture, cleanupAfterTest, checkoutDiagnostics } = await import('./helpers.mjs');
  const { loadCatalogue } = await import('../dist/catalogue.js');
  const { WorkspaceInit } = await import('../dist/init-workspace.js');
  const { Workspace } = await import('../dist/workspace.js');
  const { Diagnostics } = await import('../dist/diagnostics.js');
  const { createServer } = await import('../dist/server.js');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const { rm } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const f = await fixture();
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const init = await WorkspaceInit.configure(process.cwd(), undefined, 'fixture', { stateDir: join(f.root, 'state') });
  const check = await Workspace.configure(undefined, init.config.layout, path => init.describe(path));
  const server = createServer(await loadCatalogue(f.path), new Diagnostics(await checkoutDiagnostics(t, 'mode')),
    { name: 'sekundanten', version: 'fixture', build: 'a'.repeat(64) },
    { serviceMode, route: 'shell', clientLabel: 'fixture-mode', workspace: { init, check } });
  const client = new Client({ name: 'fabricated-mode', version: '1' });
  cleanupAfterTest(t, () => client.close(), 'close');
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport); await client.connect(clientTransport);
  assert.equal((await client.callTool({ name: 'describe_workspace_sek', arguments: {} })).structuredContent.serviceMode, serviceMode);
});
