import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fixtureCredential } from '../tools/fixture-credential.mjs';
import { cleanupAfterTest, serviceEnvironment, temporaryDirectory } from './helpers.mjs';
import { testTime } from './time.mjs';

test('a clean tsc-only source build sets up and serves both box routes with the normal identity', async t => {
  const root = await temporaryDirectory(t, 'sek-tsc-build-'), installation = join(root, 'installation'), workspace = join(root, 'workspace');
  await mkdir(installation); await mkdir(workspace);
  // Borrow the installed dependencies; no generated output or build hooks enter this copy.
  for (const name of ['src', 'tools', 'vendor', 'templates', 'methodology', 'assets', 'package.json', 'package-lock.json',
    'tsconfig.json', 'sekundanten.mjs', 'ps-launch.json', 'method-manifest.json', 'experiment-manifest.json',
    'reviewing-text-experiment-manifest.json', 'workspace-init-experiment-manifest.json', 'workspace-layout.json',
    'context-declaration.json', 'course-layout.json', 'course-kinds.json', 'method-library-inventory.json'])
    await cp(name, join(installation, name), { recursive: true });
  await symlink(resolve('node_modules'), join(installation, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const env = { ...await serviceEnvironment(t), ...await fixtureCredential(root), SEKUNDANTEN_STATE_DIR: join(root, 'state') };
  const run = (args, timeout = testTime(30_000)) => spawnSync(process.execPath, args, { cwd: installation, env, encoding: 'utf8', timeout });
  // A full compile competes with the suite's other files on slower runners.
  const compiled = run(['node_modules/typescript/bin/tsc'], testTime(120_000));
  assert.equal(compiled.status, 0, compiled.stderr + compiled.stdout);
  await assert.rejects(readFile(join(installation, 'dist/build.json')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(installation, 'dist/own-work-lock.py')), { code: 'ENOENT' });
  const cached = run(['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import { resolve } from 'node:path';
    const readdir = fs.readdirSync;
    let calculations = 0;
    fs.readdirSync = function (path, ...args) {
      if (path === resolve('dist')) calculations++;
      return readdir.call(this, path, ...args);
    };
    syncBuiltinESMExports();
    const { buildIdentity } = await import('./dist/build-identity.js');
    const { metadataBlock } = await import('./dist/ps-metadata.js');
    const started = buildIdentity();
    for (let index = 0; index < 3; index++) {
      assert.equal(metadataBlock('system', 'system', 'fabricated', '2026-01-01T00:00:00Z').writer,
        'sekundanten ' + started.version);
      assert.strictEqual(buildIdentity(), started);
    }
    assert.equal(calculations, 1);
  `]);
  assert.equal(cached.status, 0, cached.stderr + cached.stdout);
  const setup = run(['dist/box-setup.js', '--workspace', workspace, '--json']);
  assert.equal(setup.status, 0, setup.stdout + setup.stderr);
  assert.equal(JSON.parse(setup.stdout).code, 'WORKSPACE_INITIALISED');
  const identityModule = await import(pathToFileURL(join(installation, 'dist/build-identity.js')).href);
  const { ownWorkLockHelperPath } = await import(pathToFileURL(join(installation, 'dist/own-work-lock-helper.js')).href);
  const fallback = await identityModule.buildIdentity();
  assert.equal(ownWorkLockHelperPath(), join(installation, 'src/own-work-lock.py'));
  const launch = JSON.parse(await readFile(join(installation, 'ps-launch.json'), 'utf8'));
  const allocation = await mkdtemp(join(homedir(), '.bt-'));
  cleanupAfterTest(t, () => rm(allocation, { recursive: true, force: true }));
  for (const route of ['client', 'shell']) {
    const client = new Client({ name: 'fabricated-tsc-box', version: '1' });
    cleanupAfterTest(t, () => client.close(), 'close');
    const usage = join(allocation, `${route}-u`), routeState = join(allocation, `${route}-s`);
    await mkdir(usage, { mode: 0o700 }); await mkdir(routeState, { mode: 0o700 });
    const args = launch.placements.box.routes[route].args.map(value => ({
      '{workspace}': workspace, '{logDir}': join(root, 'logs'), '{clientLabel}': 'fabricated-tsc-box',
      '{serviceMode}': 'ordinary', '{usageLogDir}': usage,
    })[value] ?? value);
    await client.connect(new StdioClientTransport({ command: process.execPath, args, cwd: installation, stderr: 'pipe',
      env: { ...env, SEKUNDANTEN_STATE_DIR: routeState } }));
    const description = (await client.callTool({ name: launch.describeTool, arguments: {} })).structuredContent;
    assert.equal(description.readOnly, false);
    assert.equal(description.workspace, JSON.parse(await readFile(join(workspace, '.sekundanten.json'), 'utf8')).workspace);
    assert.equal(description.version, fallback.version);
    assert.equal(client.getServerVersion().name, fallback.name);
    assert.equal(client.getServerVersion().version, fallback.version);
    t.diagnostic(`${route} describe: ${JSON.stringify(description)}`);
    await client.close();
  }
  const built = run(['tools/build-id.mjs']);
  assert.equal(built.status, 0, built.stderr);
  assert.deepEqual(JSON.parse(await readFile(join(installation, 'dist/build.json'), 'utf8')), fallback);
  assert.deepEqual(await identityModule.buildIdentity(), fallback);
  await writeFile(join(installation, 'src/own-work-lock.py'), '# Fabricated changed source helper\n');
  assert.equal(ownWorkLockHelperPath(), join(installation, 'dist/own-work-lock.py'));
  assert.deepEqual(identityModule.calculateBuildIdentity(), fallback);
  await rm(join(installation, 'src/own-work-lock.py'));
  assert.equal(ownWorkLockHelperPath(), join(installation, 'dist/own-work-lock.py'));
  assert.deepEqual(identityModule.calculateBuildIdentity(), fallback);
  await cp(join(installation, 'dist/own-work-lock.py'), join(installation, 'src/own-work-lock.py'));
  // The writer's version is resolved lazily from the same build facts.
  const metadata = await import(pathToFileURL(join(installation, 'dist/ps-metadata.js')).href);
  assert.equal(metadata.metadataBlock('system', 'system', 'fabricated', '2026-01-01T00:00:00Z').writer, `sekundanten ${fallback.version}`);
  await writeFile(join(installation, 'dist/build.json'), '{corrupt');
  const resolveIdentity = () => run(['--input-type=module', '-e', "import { buildIdentity } from './dist/build-identity.js'; buildIdentity();"]);
  assert.notEqual(resolveIdentity().status, 0);
  assert.equal(run(['dist/box-setup.js', '--workspace', workspace, '--json']).status, 3);
  for (const invalid of [null, [], { ...fallback, unexpected: true }, { ...fallback, name: 'fabricated-service' },
    { ...fallback, version: 1 }, { ...fallback, build: 'invalid' }, { name: fallback.name, version: fallback.version }]) {
    await writeFile(join(installation, 'dist/build.json'), JSON.stringify(invalid));
    assert.notEqual(resolveIdentity().status, 0, JSON.stringify(invalid));
  }
  await rm(join(installation, 'dist/build.json'));
  const optionalModule = join(installation, 'dist/selected-source.js'), optionalBytes = await readFile(optionalModule);
  await rm(optionalModule);
  assert.match(resolveIdentity().stderr, /Error: Incomplete source build: selected-source\.js/);
  await writeFile(optionalModule, optionalBytes);
  await rm(join(installation, 'src/own-work-lock.py'));
  assert.match(resolveIdentity().stderr, /Error: Incomplete source build: own-work-lock\.py/);
  await cp(join(installation, 'dist/own-work-lock.py'), join(installation, 'src/own-work-lock.py'));
  await rm(join(installation, 'templates/manifest.md'));
  assert.match(resolveIdentity().stderr, /manifest\.md/);
  assert.equal(run(['dist/box-setup.js', '--workspace', workspace, '--json']).status, 3);
});
