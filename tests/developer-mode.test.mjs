import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { temporaryDirectory } from './helpers.mjs';
import { serviceConfiguration, boxUsageConfiguration } from '../dist/service-config.js';

test('box usage mode and directory are an explicit pair independent of local defaults', () => {
  assert.equal(boxUsageConfiguration({ mode: 'box' }), undefined);
  for (const serviceMode of ['ordinary', 'developer'])
    assert.deepEqual(boxUsageConfiguration({ mode: 'box', serviceMode, usageDirectory: '/fabricated/private' }),
      { serviceMode, usageDirectory: '/fabricated/private' });
  for (const options of [
    { mode: 'local', serviceMode: 'developer', usageDirectory: '/fabricated/private' },
    { mode: 'box', serviceMode: 'developer' }, { mode: 'box', usageDirectory: '/fabricated/private' },
    { mode: 'box', serviceMode: '' , usageDirectory: '/fabricated/private' },
    { mode: 'box', serviceMode: 'experimental', usageDirectory: '/fabricated/private' },
    { mode: 'box', serviceMode: 'ordinary', usageDirectory: '' },
    { mode: 'box', serviceMode: 'ordinary', usageDirectory: '/fabricated/private', developerMode: 'false' },
  ]) assert.throws(() => boxUsageConfiguration(options), { code: 'INCOMPATIBLE_OPTIONS' });
});

for (const option of ['--service-mode', '--usage-log-dir']) test(`duplicate ${option} is refused before serving`, () => {
  const result = spawnSync(process.execPath, ['dist/index.js', '--mode', 'box', option, 'ordinary', option, 'developer'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /INCOMPATIBLE_OPTIONS/);
});

test('adopted box logging refuses an absent state allocation before creating state', async t => {
  const outer = await temporaryDirectory(t, 'box-state-'), state = join(outer, 'absent');
  const result = spawnSync(process.execPath, ['dist/index.js', '--mode', 'box', '--service-mode', 'ordinary',
    '--usage-log-dir', join(outer, 'usage'), '--client-label', 'fabricated-state'], { encoding: 'utf8', env: { ...process.env, SEKUNDANTEN_STATE_DIR: state } });
  assert.equal(result.status, 1); assert.match(result.stderr, /INCOMPATIBLE_OPTIONS/);
  await assert.rejects(lstat(state), { code: 'ENOENT' });
});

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

test('Reader refuses developer mode before credential, bundle or state work', async t => {
  const outer = await temporaryDirectory(t, 'sek-reader-mode-'), state = join(outer, 'absent-state');
  const result = spawnSync(process.execPath, ['dist/index.js', '--route', 'shell', '--client-label', 'fabricated-reader',
    '--read-only', 'true', '--developer-mode', 'true', '--bundle', join(outer, 'missing-bundle.json')],
  { encoding: 'utf8', env: { ...process.env, SEKUNDANTEN_STATE_DIR: state, SEKUNDANTEN_SHELL_CREDENTIAL_FILE: '' } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^INCOMPATIBLE_OPTIONS\b/);
  await assert.rejects(lstat(state), { code: 'ENOENT' });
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
