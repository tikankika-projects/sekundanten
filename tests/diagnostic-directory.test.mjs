import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { lstat, mkdir, readFile, readdir, symlink, utimes, writeFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { validateDiagnosticDirectory } from '../dist/diagnostic-directory.js';
import { Diagnostics } from '../dist/diagnostics.js';
import { diagnosticFile, cleanupAfterTest, methodReply, serviceEnvironment, temporaryDirectory } from './helpers.mjs';

for (const name of ['package', 'allowed', 'workspace']) test(`diagnostics refuse the ${name} and its descendants before writing`, async t => {
  const root = await temporaryDirectory(t, 'sek-diagnostic-boundary-');
  const packageRoot = join(root, 'package'), allowed = join(root, 'allowed'), workspace = join(root, 'workspace');
  const protectedRoot = { package: packageRoot, allowed, workspace }[name];
  for (const directory of [protectedRoot, join(protectedRoot, 'logs')])
    await assert.rejects(validateDiagnosticDirectory(directory, packageRoot, [allowed, workspace]), { code: 'DIAGNOSTICS_LOCATION_INVALID' });
  assert.deepEqual(await readdir(root), []);
  await validateDiagnosticDirectory(join(root, name + '-sibling'), packageRoot, [allowed, workspace]);
});
test('canonical aliases cannot redirect diagnostics into a protected root', async t => {
  const root = await temporaryDirectory(t, 'sek-diagnostic-alias-'), packageRoot = join(root, 'package');
  await mkdir(packageRoot);
  await symlink(packageRoot, join(root, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(validateDiagnosticDirectory(join(root, 'alias', 'logs'), packageRoot, []), { code: 'DIAGNOSTICS_LOCATION_INVALID' });
  assert.deepEqual(await readdir(packageRoot), []);
});
test('a newly known root makes diagnostics unavailable without altering a reply or writing a log', async t => {
  const root = await temporaryDirectory(t, 'sek-diagnostic-later-root-'), packageRoot = join(root, 'package'), directory = join(root, 'allowed', 'logs');
  let roots = [];
  const log = new Diagnostics(directory, process.platform, () => validateDiagnosticDirectory(directory, packageRoot, roots));
  roots = [join(root, 'allowed')];
  const row = { timestamp: new Date().toISOString(), requestId: randomUUID(), instanceId: randomUUID(), operation: 'support_discover',
    outcome: 'prepared', build: 'a'.repeat(64), releaseIdentity: 'b'.repeat(64), prepared: [] };
  assert.equal(await log.append(row), 'unavailable');
  assert.deepEqual(await readdir(root), []);
});
for (const supplied of [false, true]) test(`own local client diagnostics use ${supplied ? 'the supplied directory unchanged' : 'logs under the resolved state'}`, async t => {
  const root = await temporaryDirectory(t, 'sek-diagnostic-fallback-'), state = join(root, 'state');
  const directory = supplied ? join(root, 'chosen-logs') : join(state, 'logs');
  const expiredName = randomUUID(), expired = join(directory, expiredName);
  await mkdir(expired, { recursive: true, mode: 0o700 });
  await writeFile(join(expired, 'delivery.jsonl'), 'Fabricated expired diagnostics');
  const old = new Date(Date.now() - 8 * 86400_000);
  await utimes(join(expired, 'delivery.jsonl'), old, old);
  const expiredFiles = [join(directory, `delivery-${randomUUID()}.jsonl`), join(directory, 'delivery.jsonl')];
  for (const path of expiredFiles) {
    await writeFile(path, 'Fabricated expired diagnostics'); await utimes(path, old, old);
  }
  const client = new Client({ name: 'fixture-diagnostics', version: '1' });
  cleanupAfterTest(t, () => client.close(), 'close');
  await client.connect(new StdioClientTransport({ command: process.execPath,
    args: ['sekundanten.mjs', '--bundle', 'method-manifest.json', ...(supplied ? ['--log-dir', directory] : [])],
    env: { ...await serviceEnvironment(t), SEKUNDANTEN_STATE_DIR: state }, stderr: 'pipe' }));
  const reply = methodReply(await client.callTool({ name: 'support_discover', arguments: {} }));
  assert.equal(reply.ok, false); assert.equal(reply.code, "NOT_INITIALISED");
  assert.equal(reply.diagnostics.status, supplied ? 'recorded' : 'unavailable');
  if (!supplied) {
    for (const path of expiredFiles) assert.equal(await readFile(path, 'utf8'), 'Fabricated expired diagnostics');
    assert.equal(await readFile(join(expired, 'delivery.jsonl'), 'utf8'), 'Fabricated expired diagnostics');
    await client.close(); return;
  }
  for (const path of expiredFiles) {
    for (let attempt = 0; attempt < testTime(200) && await lstat(path).catch(() => false); attempt++) await setTimeout(10);
    await assert.rejects(lstat(path), { code: 'ENOENT' });
  }
  assert.equal(await readFile(join(expired, 'delivery.jsonl'), 'utf8'), 'Fabricated expired diagnostics');
  const path = await diagnosticFile(directory);
  assert.ok((await readFile(path, 'utf8')).includes('support_discover'));
  // Orderly shutdown gives startup maintenance up to one second to finish.
  await client.close();
  const entries = await readdir(directory);
  assert.deepEqual(entries.filter(name => name !== '.usage.lock').sort(),
    [expiredName, path.split(/[\\/]/).at(-1)].sort());
});

test('a root confirmed after startup disables only overlapping diagnostics with an explicit unavailable status', async t => {
  const { chosenRootFixture } = await import('./helpers.mjs');
  const root = await chosenRootFixture(t, 'later-diagnostic-root'), state = join(root, 'state');
  const client = new Client({ name: 'fixture-later-root', version: '1' });
  cleanupAfterTest(t, () => client.close(), 'close');
  await client.connect(new StdioClientTransport({ command: process.execPath,
    args: ['sekundanten.mjs', '--bundle', 'method-manifest.json'],
    env: { ...process.env, SEKUNDANTEN_STATE_DIR: state }, stderr: 'pipe' }));
  const before = methodReply(await client.callTool({ name: 'support_discover', arguments: {} }));
  assert.equal(before.diagnostics.status, 'unavailable');
  const asked = (await client.callTool({ name: 'init_workspace_sek', arguments: { root } })).structuredContent;
  const confirmed = (await client.callTool({ name: 'init_workspace_sek', arguments: { root, confirm: asked.confirmation.token } })).structuredContent;
  assert.equal(confirmed.rootChosen, true);
  await assert.rejects(lstat(join(state, 'logs')), { code: 'ENOENT' });
  const location = join(root, 'Study');
  const proposed = (await client.callTool({ name: 'init_workspace_sek', arguments: { location } })).structuredContent;
  assert.equal((await client.callTool({ name: 'init_workspace_sek', arguments: { location, confirm: proposed.confirmation.token } })).structuredContent.ok, true);
  const after = methodReply(await client.callTool({ name: 'support_discover', arguments: {} }));
  assert.equal(after.ok, true);
  assert.deepEqual(after.texts, (await (await import("../dist/catalogue.js")).loadCatalogue("method-manifest.json")).discover().texts);
  assert.equal(after.diagnostics.status, 'unavailable');
  await assert.rejects(lstat(join(state, 'logs')), { code: 'ENOENT' });
  await client.close();
});

for (const route of ['shell', 'bridged-client', 'box-client']) test(`${route} requires a supplied diagnostics directory`, async t => {
  const { spawnSync } = await import('node:child_process');
  const { credentialEnvironment } = await import('./helpers.mjs');
  const env = { ...await serviceEnvironment(t), ...await credentialEnvironment(t) };
  const result = spawnSync(process.execPath, ['sekundanten.mjs', '--bundle', 'method-manifest.json', '--client-label', 'fixture-diagnostics',
    ...(route === 'shell' ? ['--route', 'shell'] : route === 'box-client' ? ['--mode', 'box'] : ['--connection-mode', 'bridged'])],
    { env, encoding: 'utf8', timeout: testTime(5000), input: '' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /DIAGNOSTICS_REQUIRED/);
  assert.equal(result.stdout, '');
});

test('an old installation-local log argument explains the own-client upgrade in both languages', async t => {
  const root = await temporaryDirectory(t, 'sek-diagnostic-upgrade-'), packageRoot = join(root, 'package');
  await assert.rejects(validateDiagnosticDirectory(join(packageRoot, '.dev-local', 'diagnostics'), packageRoot, []), error => {
    assert.equal(error.code, 'DIAGNOSTICS_LOCATION_INVALID');
    assert.match(error.message, /[Tt]a bort --log-dir och sökvägen/);
    assert.match(error.message, /[Rr]emove --log-dir and the following folder path/);
    assert.match(error.message, /logs.*state folder/);
    assert.match(error.message, /Shell, bridge and box/);
    return true;
  });
  assert.deepEqual(await readdir(root), []);
});

test('empty visible roots remain an explicitly declared contract gap', async t => {
  const { serviceIntroduction } = await import('../dist/shell-declarations.js');
  const readme = await readFile(new URL('../README.md',import.meta.url),'utf8');
  assert.match(readme, /Complete checks need an explicit, non-empty list of absolute visible folder paths/);
  assert.match(readme, /still accepts an empty list and checks only its known roots/);
  for (const language of ['sv', 'en']) assert.doesNotMatch(serviceIntroduction.dataLocationText[language], /CONTRACT-v/);
  const root = await temporaryDirectory(t, 'sek-empty-roots-gap-');
  await validateDiagnosticDirectory(join(root, 'logs'), join(root, 'package'), []);
});

test('fallback pruning removes expired UUID folders on first use after a recorded workspace choice', async t => {
  const root = await temporaryDirectory(t, 'sek-diagnostic-recorded-choice-'), state = join(root, 'state');
  const allowed = await temporaryDirectory(t, 'sek-diagnostic-study-parent-'), location = join(allowed, 'Study');
  const directory = join(state, 'logs'), expired = join(directory, randomUUID());
  await mkdir(expired, { recursive: true, mode: 0o700 });
  const file = join(expired, 'delivery.jsonl'), old = new Date(Date.now() - 8 * 86400_000);
  await writeFile(file, 'Fabricated expired diagnostics', { mode: 0o600 }); await utimes(file, old, old);
  const client = new Client({ name: 'fixture-diagnostics-after-choice', version: '1' });
  cleanupAfterTest(t, () => client.close(), 'close');
  await client.connect(new StdioClientTransport({ command: process.execPath,
    args: ['sekundanten.mjs', '--bundle', 'method-manifest.json', '--workspace-parent', allowed],
    env: { ...await serviceEnvironment(t), SEKUNDANTEN_STATE_DIR: state }, stderr: 'pipe' }));
  await client.callTool({ name: 'support_discover', arguments: {} });
  assert.equal(await readFile(file, 'utf8'), 'Fabricated expired diagnostics');
  const asked = (await client.callTool({ name: 'init_workspace_sek', arguments: { location } })).structuredContent;
  const confirmed = (await client.callTool({ name: 'init_workspace_sek', arguments: { location, confirm: asked.confirmation.token } })).structuredContent;
  assert.equal(confirmed.ok, true);
  const reply = methodReply(await client.callTool({ name: 'support_discover', arguments: {} }));
  assert.equal(reply.diagnostics.status, 'recorded');
  for (let attempt = 0; attempt < testTime(200) && await lstat(expired).catch(() => false); attempt++) await setTimeout(10);
  await assert.rejects(lstat(expired), { code: 'ENOENT' });
  assert.ok((await readFile(await diagnosticFile(directory), 'utf8')).includes('support_discover'));
  await client.close();
});
