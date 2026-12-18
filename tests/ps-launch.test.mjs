import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import Ajv2020 from 'ajv/dist/2020.js';
import { posix, win32, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { fixtureCredential } from '../tools/fixture-credential.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { rows as readRows, diagnosticFile, cleanupAfterTest, methodReply, methodTools, checkoutDiagnostics, chosenRootFixture, fixture, serviceEnvironment, temporaryDirectory } from './helpers.mjs';
import { boxDescriptionAddition, boxStorage } from '../dist/notes-texts.js';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));

test('version 2 launch data declares placements, route credentials, runtimes and diagnostics', async t => {
  const launch = JSON.parse(await readFile(join(packageRoot, 'ps-launch.json'), 'utf8'));
  const schemaBytes = await readFile(join(packageRoot, 'kit/ps-launch-v2.schema.json'));
  const source = await readFile(join(packageRoot, 'kit/ps-launch-v2.SOURCE.md'), 'utf8');
  const pinnedHash = /^SHA-256: `([a-f0-9]{64})`\./m.exec(source)?.[1];
  assert.ok(pinnedHash, 'The copied launch schema declares its provenance hash');
  assert.equal(createHash('sha256').update(schemaBytes).digest('hex'), pinnedHash, 'Launch schema bytes match the pinned source');
  const validate = new Ajv2020({ strict: false }).compile(JSON.parse(schemaBytes));
  await t.test('shipped routes satisfy the reviewed launch schema', () => {
    assert.equal(validate(launch), true, JSON.stringify(validate.errors));
  });
  assert.equal(launch.schemaVersion, 2);
  assert.equal(launch.service, 'sek');
  assert.equal(launch.describeTool, 'describe_workspace_sek');
  assert.equal(launch.stateDirectory, 'sekundanten');
  assert.equal(launch.stateEnv, 'SEKUNDANTEN_STATE_DIR');
  assert.deepEqual(launch.diagnostics, { argument: '{logDir}', sharing: 'per-process' });
  assert.deepEqual(Object.keys(launch.placements), ['local-macos', 'local-windows', 'local', 'box', 'local-macos-developer', 'local-windows-developer', 'local-developer', 'box-developer', 'local-reader']);
  for (const [name, placement] of Object.entries(launch.placements).filter(([name]) => name !== 'local-reader')) {
    const base = name.replace(/-developer$/, '');
    assert.equal(placement.mode, base === 'box' ? 'box' : 'local');
    assert.deepEqual(placement.runtimes, [{ program: 'node', version: '24' }, ...(base === 'local' ? [{ program: 'python', version: '3' }] : [])]);
    assert.equal(placement.program, 'node');
    assert.ok(placement.runtimes.some(runtime => runtime.program === 'node' && runtime.version === '24'));
    assert.deepEqual(Object.keys(placement.routes), ['client', 'shell']);
    for (const [routeName, route] of Object.entries(placement.routes)) {
      assert.deepEqual(route.args, ['sekundanten.mjs', '--mode', placement.mode, '--route', routeName,
        '--connection-mode', base === 'box' ? 'bridged' : 'local-stdio', '--bundle', 'method-manifest.json',
        '--client-label', '{clientLabel}', '--log-dir', '{logDir}', ...(base === 'box' ? ['--box-workspace', '{workspace}'] : []), ...(['local-macos', 'local-windows'].includes(base) ? ['--writer-lock', 'node-only'] : []),
        '--developer-mode', name.endsWith('-developer') ? 'true' : 'false']);
      assert.deepEqual(route.credential, placement.mode === 'local' && routeName === 'client' ? { mode: 'none' }
        : { mode: 'file', env: 'SEKUNDANTEN_SHELL_CREDENTIAL_FILE', minBytes: 32 });
      assert.equal(route.args.includes('{workspace}'), base === 'box', 'only box routes take the supplied workspace');
      for (const value of route.args) {
        assert.ok(!posix.isAbsolute(value) && !win32.isAbsolute(value));
        if (placement.mode === 'local') assert.doesNotMatch(value, /[/\\]|^\.{1,2}$/);
      }
    }
  }
  const reader = launch.placements['local-reader'];
  assert.equal(reader.mode, 'local');
  assert.equal(reader.program, 'node');
  assert.deepEqual(reader.runtimes, launch.placements.local.runtimes);
  assert.deepEqual(Object.keys(reader.routes), ['client', 'shell']);
  assert.deepEqual(reader.routes.client, launch.placements.local.routes.client);
  assert.deepEqual(reader.routes.shell, {
    args: ['sekundanten.mjs', '--mode', 'local', '--route', 'shell', '--connection-mode', 'local-stdio',
      '--bundle', 'method-manifest.json', '--client-label', '{clientLabel}', '--log-dir', '{logDir}',
      '--read-only', 'true', '--developer-mode', 'false'],
    credential: { mode: 'file', env: 'SEKUNDANTEN_SHELL_CREDENTIAL_FILE', minBytes: 32 },
  });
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

for (const placementName of ['local-macos', 'local-windows', 'local', 'box', 'box-developer', 'local-reader']) for (const routeName of ['client', 'shell']) {
  test(`declared launch reaches its route startup tools on ${placementName}/${routeName}`, async t => {
    const launch = JSON.parse(await readFile(join(packageRoot, 'ps-launch.json'), 'utf8'));
    const route = launch.placements[placementName].routes[routeName];
    const box = launch.placements[placementName].mode === 'box';
    const root = await temporaryDirectory(t, 'sek-declared-launch-');
    const logs = join(root, 'logs');
    const credential = (await fixtureCredential(root)).SEKUNDANTEN_SHELL_CREDENTIAL_FILE;
    const workspace = join(root, 'box-workspace');
    if (box) {
      await mkdir(workspace);
      const prepared = spawnSync(process.execPath, ['dist/box-setup.js', '--workspace', workspace, '--json'], { encoding: 'utf8' });
      assert.equal(prepared.status, 0, prepared.stdout + prepared.stderr);
    }
    const args = route.args.map(value => value === '{clientLabel}' ? 'fixture-launch' : value === '{logDir}' ? logs : value === '{workspace}' ? workspace : value);
    args[0] = join(packageRoot, args[0]);
    const env = { ...await serviceEnvironment(t), SEKUNDANTEN_STATE_DIR: join(root, 'state'), SEKUNDANTEN_SHELL_CREDENTIAL_FILE: credential };
    if (placementName === 'local-reader' && routeName === 'shell') {
      const setupArgs = launch.placements['local-reader'].routes.client.args.map(value => value === '{clientLabel}' ? 'fabricated-reader-setup' : value === '{logDir}' ? logs : value);
      setupArgs[0] = join(packageRoot, setupArgs[0]);
      const parent = await chosenRootFixture(t, 'reader-usage');
      const setup = new Client({ name: 'fabricated-reader-setup', version: '1' });
      cleanupAfterTest(t, () => setup.close(), 'close');
      await setup.connect(new StdioClientTransport({ command: process.execPath, args: setupArgs, env, cwd: root, stderr: 'pipe' }));
      const rootProposal = (await setup.callTool({ name: 'init_workspace_sek', arguments: { root: parent } })).structuredContent;
      const chosen = await setup.callTool({ name: 'init_workspace_sek', arguments: { root: parent, confirm: rootProposal.confirmation.token } });
      assert.equal(chosen.structuredContent.rootChosen, true);
      const location = join(parent, 'Study');
      const proposal = (await setup.callTool({ name: 'init_workspace_sek', arguments: { location } })).structuredContent;
      const created = await setup.callTool({ name: 'init_workspace_sek', arguments: { location, confirm: proposal.confirmation.token } });
      assert.equal(created.structuredContent.ok, true);
      await setup.close();
    }
    const client = new Client({ name: 'fabricated-launch', version: '1' });
    cleanupAfterTest(t, () => client.close(), 'close');
    await client.connect(new StdioClientTransport({ command: process.execPath, args, env, cwd: root, stderr: 'pipe' }));
    const manifest = JSON.parse(await readFile(join(packageRoot, 'method-manifest.json'), 'utf8'));
    const notice = 'Det här är en testversion av Sekundanten. Den kan ändras och innehålla fel.' +
      (box || routeName === 'shell' ? '' : ' Om AI:n inte har hela filen oförändrad lägger du den själv i Osorterat.');
    const availability = box ? ` ${routeName === 'shell' ? boxDescriptionAddition.en + ' ' : ''}${boxStorage.en} Set-up, upgrade, context, ordinary study-file editing and course creation are unavailable.`
      : routeName === 'shell' ? ' Set-up, upgrade, context and course actions are unavailable on this connection.' : '';
    const sharedInstructions = ' Mention the test-version notice returned by ' + (box || routeName === 'shell' ? 'describe_workspace_sek' : 'sekundanten_start') + ' once at the start, in their announced language' +
      (box ? '.' : ', and state the version reported by sekundanten_start.') + availability;
    if (box) {
      assert.match(client.getInstructions(), /study folder.*method support.*delivery log/);
      assert.equal(client.getInstructions().endsWith(sharedInstructions), true);
      for (const name of methodTools) assert.ok(client.getInstructions().includes(name), name);
    } else if (placementName === 'local-reader' && routeName === 'shell') {
      const offered = new Set((await client.listTools()).tools.map(tool => tool.name));
      const instructions = client.getInstructions();
      for (const name of instructions.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [])
        assert.ok(offered.has(name), `Instructions name unavailable tool ${name}`);
      assert.match(instructions, /Saving happens in the AI client\./);
      assert.doesNotMatch(instructions, /Save her own text|set-up|upgrade|context|course actions|Each step writes/);
      assert.match(instructions, /Discover method support with support_discover/);
      assert.match(instructions, /declared method closure for a component declaration without declaration bodies/);
      assert.match(instructions, /never retype or re-encode a file/);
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
    if (!box) assert.equal((await client.callTool({ name: 'sekundanten_start', arguments: {} })).structuredContent.notice, notice);
    assert.equal(description.mode, launch.placements[placementName].mode);
    assert.equal(description.readOnly, placementName === 'local-reader');
    if (placementName === 'local-reader') assert.match(description.workspace, /^workspace:/);
    if (box) {
      assert.equal(description.declareAmendment, '0.0.45');
      assert.equal(description.serviceMode, placementName.endsWith('-developer') ? 'developer' : 'ordinary');
      assert.ok(!tools.some(tool => tool.name.startsWith('usage_')));
      assert.ok(!description.actions.some(action => action.name.startsWith('usage.')));
      for (const tool of tools) assert.equal(tool.annotations.readOnlyHint, ![...methodTools, 'ai_request_add_sek', 'ai_request_add_workspace_sek', 'memo_add_sek', 'ai_request_done_sek', 'ai_request_drop_sek', 'operation_lookup_sek'].includes(tool.name), tool.name);
      assert.match(description.authenticationText.en, /has not verified who you are/);
      assert.match(description.authenticationText.en, /no special role/);
    }
    await client.close();
    if (box || placementName === 'local-reader') {
      const entries = await readdir(root, { recursive: true });
      assert.ok(!entries.some(path => path.split(/[\\/]/).includes('usage-log')), 'Shipped box and Reader routes create no usage-log folder');
      assert.ok(!entries.some(path => /(?:^|[\\/])usage-.*\.jsonl$/.test(path)), 'Shipped box and Reader routes create no usage rows');
    }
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
