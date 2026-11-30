import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import Ajv2020 from 'ajv/dist/2020.js';
import { posix, win32, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { fixtureCredential } from '../tools/fixture-credential.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { rows as readRows, diagnosticFile, cleanupAfterTest, methodReply, checkoutDiagnostics, fixture, serviceEnvironment, temporaryDirectory } from './helpers.mjs';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));

test('version 2 launch data declares placements, route credentials, runtimes and diagnostics', async () => {
  const launch = JSON.parse(await readFile(join(packageRoot, 'ps-launch.json'), 'utf8'));
  const schemaBytes = await readFile(join(packageRoot, 'kit/ps-launch-v2.schema.json'));
  const source = await readFile(join(packageRoot, 'kit/ps-launch-v2.SOURCE.md'), 'utf8');
  const pinnedHash = /^SHA-256: `([a-f0-9]{64})`\./m.exec(source)?.[1];
  assert.ok(pinnedHash, 'The copied launch schema declares its provenance hash');
  assert.equal(createHash('sha256').update(schemaBytes).digest('hex'), pinnedHash, 'Launch schema bytes match the pinned source');
  const validate = new Ajv2020({ strict: false }).compile(JSON.parse(schemaBytes));
  assert.equal(validate(launch), true, JSON.stringify(validate.errors));
  assert.equal(launch.schemaVersion, 2);
  assert.equal(launch.service, 'sek');
  assert.equal(launch.describeTool, 'describe_workspace_sek');
  assert.equal(launch.stateDirectory, 'sekundanten');
  assert.equal(launch.stateEnv, 'SEKUNDANTEN_STATE_DIR');
  assert.deepEqual(launch.diagnostics, { argument: '{logDir}', sharing: 'per-process' });
  assert.deepEqual(Object.keys(launch.placements), ['local-macos', 'local-windows', 'local', 'box', 'local-macos-developer', 'local-windows-developer', 'local-developer', 'box-developer']);
  for (const [name, placement] of Object.entries(launch.placements)) {
    const base = name.replace(/-developer$/, '');
    assert.equal(placement.mode, base === 'box' ? 'box' : 'local');
    assert.deepEqual(placement.runtimes, [{ program: 'node', version: '24' }, ...(base === 'local' ? [{ program: 'python', version: '3' }] : [])]);
    assert.equal(placement.program, 'node');
    assert.ok(placement.runtimes.some(runtime => runtime.program === 'node' && runtime.version === '24'));
    assert.deepEqual(Object.keys(placement.routes), ['client', 'shell']);
    for (const [routeName, route] of Object.entries(placement.routes)) {
      assert.deepEqual(route.args, ['sekundanten.mjs', '--mode', placement.mode, '--route', routeName,
        '--connection-mode', base === 'box' ? 'bridged' : 'local-stdio', '--bundle', 'method-manifest.json',
        '--client-label', '{clientLabel}', '--log-dir', '{logDir}', ...(['local-macos', 'local-windows'].includes(base) ? ['--writer-lock', 'node-only'] : []), '--developer-mode', name.endsWith('-developer') ? 'true' : 'false']);
      assert.deepEqual(route.credential, placement.mode === 'local' && routeName === 'client' ? { mode: 'none' }
        : { mode: 'file', env: 'SEKUNDANTEN_SHELL_CREDENTIAL_FILE', minBytes: 32 });
      assert.ok(!route.args.includes('{workspace}'), 'box follows its provisioned pointer; local init chooses the location');
      for (const value of route.args) {
        assert.ok(!posix.isAbsolute(value) && !win32.isAbsolute(value));
        if (placement.mode === 'local') assert.doesNotMatch(value, /[/\\]|^\.{1,2}$/);
      }
    }
  }
  for (const change of [value => { value.schemaVersion = 1; }, value => { delete value.describeTool; },
    value => { delete value.diagnostics; }, value => { value.placements.local.routes.shell.credential = { mode: 'none' }; },
    value => { value.placements.box.routes.client.credential = { mode: 'none' }; },
    value => { value.placements.local.routes.client.args[0] = 'dist/index.js'; },
    value => { value.placements.local.routes.client.args.push('--workspace', '{workspace}'); }]) {
    const invalid = structuredClone(launch); change(invalid); assert.equal(validate(invalid), false);
  }
});

test('the package-root entry resolves its reviewed bundle independently of the working folder', async t => {
  const f = await fixture();
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  await writeFile(join(f.bundle, 'method-manifest.json'), await readFile(f.path));
  const manifest = await readFile(join(packageRoot, 'method-manifest.json'));
  const logs = await temporaryDirectory(t, 'sek-launch-logs-');
  const client = new Client({ name: 'fabricated-working-folder-proof', version: '1' });
  cleanupAfterTest(t, () => client.close(), 'close');
  await client.connect(new StdioClientTransport({ command: process.execPath,
    args: [join(packageRoot, 'sekundanten.mjs'), '--mode', 'local', '--route', 'client', '--bundle', 'method-manifest.json', '--log-dir', logs],
    cwd: f.bundle, env: await serviceEnvironment(t), stderr: 'pipe' }));
  const discovery = methodReply(await client.callTool({ name: 'support_discover', arguments: {} }));
  assert.equal(discovery.ok, false); assert.equal(discovery.code, "NOT_INITIALISED");
  assert.equal((await client.callTool({ name: "sekundanten_start", arguments: {} })).structuredContent.release, JSON.parse(manifest).release);
  assert.equal(discovery.releaseIdentity, createHash('sha256').update(manifest).digest('hex'));
  assert.equal((await readdir(f.bundle)).includes('.dev-local'), false);
  assert.ok((await readFile(await diagnosticFile(logs), 'utf8')).includes('support_discover'));
  await client.close();
});

for (const placementName of ['local-macos', 'local-windows', 'local', 'box']) for (const routeName of ['client', 'shell']) {
  test(`declared launch reaches its route startup tools on ${placementName}/${routeName}`, async t => {
    const launch = JSON.parse(await readFile(join(packageRoot, 'ps-launch.json'), 'utf8'));
    const route = launch.placements[placementName].routes[routeName];
    const root = await temporaryDirectory(t, 'sek-declared-launch-'), logs = join(root, 'logs');
    const credential = (await fixtureCredential(root)).SEKUNDANTEN_SHELL_CREDENTIAL_FILE;
    const args = route.args.map(value => value === '{clientLabel}' ? 'fixture-launch' : value === '{logDir}' ? logs : value);
    args[0] = join(packageRoot, args[0]);
    const env = { ...await serviceEnvironment(t), SEKUNDANTEN_STATE_DIR: join(root, 'state'), SEKUNDANTEN_SHELL_CREDENTIAL_FILE: credential };
    const client = new Client({ name: 'fabricated-launch', version: '1' });
    cleanupAfterTest(t, () => client.close(), 'close');
    await client.connect(new StdioClientTransport({ command: process.execPath, args, env, cwd: root, stderr: 'pipe' }));
    const manifest = JSON.parse(await readFile(join(packageRoot, 'method-manifest.json'), 'utf8'));
    const box = placementName === 'box';
    const notice = 'Det här är en testversion av Sekundanten. Den kan ändras och innehålla fel.' +
      (box || routeName === 'shell' ? '' : ' Om AI:n inte har hela filen oförändrad lägger du den själv i Osorterat.');
    const availability = box ? ' This connection is read-only; set-up, upgrade, context and course actions are unavailable.'
      : routeName === 'shell' ? ' Set-up, upgrade, context and course actions are unavailable on this connection.' : '';
    const sharedInstructions = ' Mention the test-version notice returned by ' + (box || routeName === 'shell' ? 'describe_workspace_sek' : 'sekundanten_start') + ' once at the start, in their announced language' +
      (box ? '.' : ', and state the version reported by sekundanten_start.') + availability;
    if (box) {
      assert.match(client.getInstructions(), /^This is a read-only study-folder connection\./);
      assert.equal(client.getInstructions().endsWith(sharedInstructions), true);
      assert.doesNotMatch(client.getInstructions(), /support_discover|support_prepare|method_read_sek/);
    } else assert.equal(client.getInstructions(), manifest.surfaces.instructions.replace(
      'method_read_sek returns exactly one requested text and related ids for separate reads',
      'method_read_sek returns one requested method text, or the declared method closure for a component declaration without declaration bodies, and related ids for separate reads') + sharedInstructions);
    const tools = (await client.listTools()).tools;
    if (!box && routeName === 'client') {
      assert.equal(tools.some(tool => tool.name === launch.describeTool), false);
      assert.equal((await client.callTool({ name: launch.describeTool, arguments: {} })).isError, true);
      const start = (await client.callTool({ name: 'sekundanten_start', arguments: {} })).structuredContent;
      assert.equal(start.notice, notice); assert.equal(start.workspaceRef, null);
      assert.equal(start.tools.init_workspace_sek, 'available');
      await client.close(); return;
    }
    assert.ok(tools.some(tool => tool.name === launch.describeTool));
    const description = (await client.callTool({ name: launch.describeTool, arguments: {} })).structuredContent;
    assert.equal(description.route, routeName);
    if (placementName !== 'box') assert.equal((await client.callTool({ name: 'sekundanten_start', arguments: {} })).structuredContent.notice, notice);
    assert.equal(description.mode, launch.placements[placementName].mode);
    if (placementName === 'box') {
      assert.ok(tools.every(tool => tool.annotations.readOnlyHint));
      assert.match(description.authenticationText.en, /has not verified who you are/);
      assert.match(description.authenticationText.en, /no special role/);
    }
    await client.close();
  });
}

test('box client launch refuses without its declared file credential before MCP', async t => {
  const { spawnSync } = await import('node:child_process');
  const env = await serviceEnvironment(t); delete env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE;
  const result = spawnSync(process.execPath, ['sekundanten.mjs', '--mode', 'box', '--route', 'client', '--client-label', 'fixture-box',
    '--bundle', 'method-manifest.json', '--log-dir', await temporaryDirectory(t, 'sek-box-logs-')], { env, encoding: 'utf8', timeout: testTime(5000), input: '' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /SHELL_CREDENTIAL_INVALID/);
  assert.equal(result.stdout, '');
});

for (const option of ['bundle', 'log-dir', 'source', 'workspace-parent', 'workspace']) test(`an empty --${option} is refused before path resolution`, async t => {
  const { spawnSync } = await import('node:child_process');
  const env = await serviceEnvironment(t);
  const logs = await checkoutDiagnostics(t, 'empty-option');
  const args = ['dist/index.js', '--log-dir', logs, `--${option}`, ''];
  if (option === 'log-dir') args.splice(1, 2);
  const result = spawnSync(process.execPath, args, { encoding: 'utf8', env, timeout: testTime(5000), input: '' });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(result.stderr, 'INCOMPATIBLE_OPTIONS\n');
  assert.equal(result.stdout, '');
});

test('malformed and empty launch client labels use the existing option refusal', async t => {
  const { spawnSync } = await import('node:child_process');
  const env = await serviceEnvironment(t);
  const logs = await checkoutDiagnostics(t, 'client-option');
  for (const client of ['', '9first', 'NOVA', 'with space', 'a'.repeat(65)]) {
    const result = spawnSync(process.execPath, ['dist/index.js', '--log-dir', logs, '--client-label', client],
      { encoding: 'utf8', env, timeout: testTime(5000), input: '' });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'INCOMPATIBLE_OPTIONS\n');
  }
});

test('two real copies retain all 80 refused method calls in one supplied diagnostics directory', async t => {
  const logs = await temporaryDirectory(t, 'sek-two-copy-diagnostics-');
  const clients = await Promise.all([0, 1].map(async index => {
    const client = new Client({ name: `fixture-copy-${index}`, version: '1' });
    cleanupAfterTest(t, () => client.close(), 'close');
    await client.connect(new StdioClientTransport({ command: process.execPath,
      args: ['sekundanten.mjs', '--bundle', 'method-manifest.json', '--log-dir', logs],
      env: await serviceEnvironment(t), stderr: 'pipe' }));
    return client;
  }));
  const replies = await Promise.all(clients.map(async client => {
    const statuses = [];
    for (let index = 0; index < 40; index++) statuses.push(methodReply(await client.callTool({ name: 'support_discover', arguments: {} })).diagnostics.status);
    return statuses;
  }));
  assert.deepEqual(replies.flat(), Array(80).fill('recorded'));
  const copies = (await readdir(logs, { withFileTypes: true })).filter(entry => entry.name.endsWith('.jsonl'));
  assert.equal(copies.length, 2);
  const instances = [];
  for (const copy of copies) {
    assert.ok(copy.isFile());
    assert.match(copy.name, /^delivery-[a-f0-9-]{36}\.jsonl$/);
    const rows = await readRows(join(logs, copy.name));
    assert.equal(rows.length, 40);
    assert.ok(rows.every(row => row.outcome === "NOT_INITIALISED" && row.prepared.length === 0));
    assert.equal(new Set(rows.map(row => row.instanceId)).size, 1);
    assert.equal(new Set(rows.map(row => row.requestId)).size, 40);
    instances.push(rows[0].instanceId);
  }
  assert.equal(new Set(instances).size, 2);
  await Promise.all(clients.map(client => client.close()));
});

test('an unknown writer-lock selection refuses before MCP', async t => {
  const { spawnSync } = await import('node:child_process');
  const result = spawnSync(process.execPath, ['sekundanten.mjs', '--bundle', 'method-manifest.json', '--writer-lock', 'python-only'],
    { env: await serviceEnvironment(t), encoding: 'utf8', timeout: testTime(5000), input: '' });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'INCOMPATIBLE_OPTIONS\n');
});
