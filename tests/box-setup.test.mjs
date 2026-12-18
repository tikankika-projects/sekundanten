import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cp, link, lstat, mkdir, mkdtemp, readFile, readdir, rm, rmdir, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fixtureCredential } from '../tools/fixture-credential.mjs';
import { initConfig, WorkspaceInit } from '../dist/init-workspace.js';
import { cleanupAfterTest, serviceEnvironment, snapshot, temporaryDirectory } from './helpers.mjs';
import { testTime } from './time.mjs';

// Children validate and synchronise the full layout, and may recover it or add the practice course.
const setupChildTimeout = testTime(30000);

const run = (args, env, nodeArgs = []) => {
  const result = spawnSync(process.execPath, [...nodeArgs, resolve('dist/box-setup.js'), ...args], {
    cwd: process.cwd(), env, encoding: 'utf8', timeout: setupChildTimeout,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.stderr, '');
  const reply = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(reply), ['ok', 'code', 'exit_code']);
  assert.equal(result.status, reply.exit_code);
  return reply;
};

// Stop the real basis after publication of a chosen installation step, without its catch/cleanup.
async function interruptedSetup(workspace, env, step = 'reserved', mode = 'box') {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { initConfig } from './dist/init-workspace.js';
    import { initWorkspace } from './vendor/init-basis/basis.mjs';
    const { readFile } = await import('node:fs/promises');
    const { version } = JSON.parse(await readFile('dist/build.json', 'utf8'));
    const config = await initConfig(process.cwd(), undefined, version, { mode: 'box', boxRoot: process.argv[1] });
    await initWorkspace(config, {}, { afterStep(step) { if (step === process.argv[2]) process.exit(73); } });
  `, workspace, step], { env, encoding: 'utf8', timeout: setupChildTimeout });
  assert.equal(result.status, 73, result.stderr);
  if (mode === 'local') {
    const path = join(workspace, '.init-workspace-reservation.json');
    const record = JSON.parse(await readFile(path, 'utf8'));
    record.mode = 'local';
    await writeFile(path, JSON.stringify(record) + '\n');
  }
}

for (const variant of ['reservation', 'layout', 'foreign', 'changed', 'linked', 'local-reservation', 'hard-linked', 'nested', 'other-version', 'noise',
  'nested-office', 'nested-appledouble', 'nested-desktop', 'root-office'])
  test(`box set-up recovers only its proved interrupted layout: ${variant}`, async t => {
    const root = await temporaryDirectory(t, 'sek-box-interrupted-'), workspace = join(root, 'workspace');
    await mkdir(workspace);
    const env = { ...await serviceEnvironment(t), SEKUNDANTEN_STATE_DIR: join(root, 'state') };
    const layout = JSON.parse(await readFile('workspace-layout.json', 'utf8')).layout;
    const file = layout.files[0];
    await interruptedSetup(workspace, env, ['layout', 'changed', 'linked', 'hard-linked', 'nested', 'noise',
      'nested-office', 'nested-appledouble', 'nested-desktop', 'root-office'].includes(variant) ? `file:${file.path}` : 'reserved',
      variant === 'local-reservation' ? 'local' : 'box');
    if (variant === 'foreign') await writeFile(join(workspace, 'Fabricated learner draft.md'), 'Fabricated learner text.\n');
    if (variant === 'changed') await writeFile(join(workspace, file.path), 'Fabricated changed template.\n');
    if (variant === 'linked') await symlink(root, join(workspace, layout.folders[0], 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    if (variant === 'hard-linked') await link(join(workspace, file.path), join(root, 'outside-copy'));
    if (variant === 'nested') await mkdir(join(workspace, layout.folders[0], 'undeclared'));
    if (variant === 'other-version') {
      const path = join(workspace, '.init-workspace-reservation.json');
      const record = JSON.parse(await readFile(path, 'utf8')); record.version = 'fabricated-other-version';
      await writeFile(path, JSON.stringify(record) + '\n');
    }
    if (variant === 'noise') for (const name of ['.DS_Store', 'Thumbs.db']) {
      await writeFile(join(workspace, name), 'Fabricated OS noise.');
      await writeFile(join(workspace, layout.folders[0], name), 'Fabricated nested OS noise.');
    }
    const noiseName = { 'nested-office': '~$x.docx', 'nested-appledouble': '._x.docx', 'nested-desktop': 'desktop.ini', 'root-office': '~$x.docx' }[variant];
    if (noiseName) await writeFile(join(workspace, ...(variant === 'root-office' ? [] : [layout.folders[0]]), noiseName), 'Fabricated content to preserve.');
    const before = await snapshot(workspace);
    if (['reservation', 'layout', 'noise', 'root-office'].includes(variant)) {
      assert.equal(run(['--workspace', workspace, '--json'], env).code, 'WORKSPACE_INITIALISED');
      if (variant === 'noise') for (const name of ['.DS_Store', 'Thumbs.db']) {
        assert.equal(await readFile(join(workspace, name), 'utf8'), 'Fabricated OS noise.');
        await assert.rejects(readFile(join(workspace, layout.folders[0], name)), { code: 'ENOENT' });
      }
      if (variant === 'root-office') assert.equal(await readFile(join(workspace, noiseName), 'utf8'), 'Fabricated content to preserve.');
      for (const installed of layout.files) assert.deepEqual(await readFile(join(workspace, installed.path)), await readFile(installed.source));
    } else {
      assert.deepEqual(run(['--workspace', workspace, '--json'], env), { ok: false, code: 'WORKSPACE_REFUSED', exit_code: 2 });
      assert.deepEqual(await snapshot(workspace), before);
    }
  });

test('Windows box recovery refuses noise with an unknown handle identity before removal', { skip: process.platform !== 'win32' }, async t => {
  const root = await temporaryDirectory(t, 'sek-box-noise-handle-'), workspace = join(root, 'workspace');
  await mkdir(workspace);
  const env = await serviceEnvironment(t);
  const layout = JSON.parse(await readFile('workspace-layout.json', 'utf8')).layout;
  await interruptedSetup(workspace, env, `file:${layout.files[0].path}`);
  const noise = join(workspace, layout.folders[0], '.DS_Store');
  await writeFile(noise, 'Fabricated OS noise.');
  const before = await snapshot(workspace), preload = join(root, 'noise-handle.mjs');
  await writeFile(preload, `
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    const open = fs.open;
    fs.open = async (...args) => {
      const handle = await open(...args);
      if (args[0] === ${JSON.stringify(noise)}) {
        const stat = handle.stat.bind(handle);
        handle.stat = async (...options) => Object.assign(await stat(...options), { ino: 0n });
      }
      return handle;
    };
    syncBuiltinESMExports();
  `);
  assert.deepEqual(run(['--workspace', workspace], env, ['--import', pathToFileURL(preload).href]),
    { ok: false, code: 'WORKSPACE_REFUSED', exit_code: 2 });
  assert.deepEqual(await snapshot(workspace), before);
});

test('box set-up installs the local layout and one practice course once and binds both declared routes with separate state', async t => {
  const root = await temporaryDirectory(t, 'sek-box-setup-'), workspace = join(root, 'workspace');
  await mkdir(workspace);
  const state = join(root, 'teacher-state');
  const env = { ...await serviceEnvironment(t), SEKUNDANTEN_STATE_DIR: state };
  assert.deepEqual(run(['--workspace', workspace, '--json'], env), { ok: true, code: 'WORKSPACE_INITIALISED', exit_code: 0 });
  const layout = JSON.parse(await readFile('workspace-layout.json', 'utf8')).layout;
  for (const folder of layout.folders) assert.equal((await stat(join(workspace, folder))).isDirectory(), true);
  for (const file of layout.files) assert.deepEqual(await readFile(join(workspace, file.path)), await readFile(file.source));
  assert.deepEqual(await readdir(join(workspace, 'kurser')), ['Övningskurs (påhittad)']);
  const marker = JSON.parse(await readFile(join(workspace, '.sekundanten.json'), 'utf8'));
  assert.equal(marker.mode, 'box');
  const before = await snapshot(root);
  const markerTime = (await stat(join(workspace, '.sekundanten.json'))).mtimeMs;
  assert.deepEqual(run(['--workspace', workspace, '--json'], env), { ok: true, code: 'WORKSPACE_ALREADY_INITIALISED', exit_code: 0 });
  assert.deepEqual(await snapshot(root), before);
  assert.equal((await stat(join(workspace, '.sekundanten.json'))).mtimeMs, markerTime);
  const launch = JSON.parse(await readFile('ps-launch.json', 'utf8'));
  const credential = await fixtureCredential(root);
  const allocation = await mkdtemp(join(homedir(), '.bs-'));
  cleanupAfterTest(t, () => rm(allocation, { recursive: true, force: true }));
  for (const route of ['client', 'shell']) {
    const client = new Client({ name: 'fabricated-box', version: '1' });
    cleanupAfterTest(t, () => client.close(), 'close');
    const usage = join(allocation, `${route}-u`), routeState = join(allocation, `${route}-s`);
    await mkdir(usage, { mode: 0o700 }); await mkdir(routeState, { mode: 0o700 });
    const args = launch.placements.box.routes[route].args.map(value => ({
      '{workspace}': workspace, '{logDir}': join(root, 'logs'), '{clientLabel}': 'fabricated-box',
      '{serviceMode}': 'ordinary', '{usageLogDir}': usage,
    })[value] ?? value);
    await client.connect(new StdioClientTransport({ command: process.execPath, args, cwd: process.cwd(), stderr: 'pipe',
      env: { ...env, ...credential, SEKUNDANTEN_STATE_DIR: routeState } }));
    const description = (await client.callTool({ name: launch.describeTool, arguments: {} })).structuredContent;
    assert.equal(description.workspace, marker.workspace);
    assert.equal(description.readOnly, false);
    assert.equal(description.declareAmendment, '0.0.45');
    await client.close();
  }
});

for (const variant of ['relative', 'missing', 'linked', 'foreign', 'extra', 'duplicate', 'no-workspace', 'equals', 'option-value'])
  test(`box set-up refuses ${variant} without changes or private output`, async t => {
    const root = await temporaryDirectory(t, 'sek-box-setup-refusal-'), workspace = join(root, 'workspace');
    await mkdir(workspace);
    let path = workspace;
    if (variant === 'relative') path = 'relative-folder';
    if (variant === 'missing') path = join(root, 'missing');
    if (variant === 'linked') {
      path = join(root, 'linked');
      await symlink(workspace, path, process.platform === 'win32' ? 'junction' : 'dir');
    }
    if (variant === 'foreign') await writeFile(join(workspace, 'fabricated.txt'), 'Fabricated content.');
    const args = variant === 'no-workspace' ? ['--json'] : variant === 'option-value' ? ['--workspace', '--json'] : variant === 'equals' ? [`--workspace=${workspace}`, '--json']
      : ['--workspace', path, '--json', ...(variant === 'extra' ? ['--extra'] : variant === 'duplicate' ? ['--json'] : [])];
    const env = { ...await serviceEnvironment(t), SEKUNDANTEN_STATE_DIR: join(root, 'state') };
    const before = await snapshot(root);
    const usage = ['extra', 'duplicate', 'no-workspace', 'equals', 'option-value'].includes(variant);
    assert.deepEqual(run(args, env), { ok: false, code: usage ? 'USAGE' : 'WORKSPACE_REFUSED', exit_code: usage ? 3 : 2 });
    assert.deepEqual(await snapshot(root), before);
  });

async function localStudyFolder(t) {
  const root = await temporaryDirectory(t, 'sek-box-local-'), workspace = join(root, 'workspace');
  await mkdir(workspace);
  const env = { ...await serviceEnvironment(t), SEKUNDANTEN_STATE_DIR: join(root, 'state') };
  const { version } = JSON.parse(await readFile('dist/build.json', 'utf8'));
  const init = await WorkspaceInit.configure(process.cwd(), root, version, { stateDir: env.SEKUNDANTEN_STATE_DIR });
  const proposal = await init.run({ location: workspace });
  const made = await init.run({ location: workspace, confirm: proposal.confirmation.token });
  assert.equal(made.ok, true);
  return { root, workspace, env, ref: made.workspace.ref };
}

test('box set-up adopts a local study folder with a course and saved texts without changing any bytes or records', async t => {
  const { root, workspace, env, ref } = await localStudyFolder(t);
  const logs = await temporaryDirectory(t, 'sek-box-adopt-logs-');
  const client = new Client({ name: 'fabricated-box-seed', version: '1' });
  cleanupAfterTest(t, () => client.close(), 'close');
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [resolve('dist/index.js'),
    '--bundle', resolve('method-manifest.json'), '--workspace-parent', root, '--log-dir', logs], env, stderr: 'pipe' }));
  const call = async (name, args) => (await client.callTool({ name, arguments: args })).structuredContent;
  const request = { workspaceRef: ref, name: 'Imaginary Pattern Garden', operationId: randomUUID() };
  const proposal = await call('init_course', request);
  assert.ok(proposal.confirmation, JSON.stringify(proposal));
  const made = await call('init_course', { ...request, confirm: proposal.confirmation.token });
  assert.equal(made.ok, true, JSON.stringify(made));
  for (const folder of ['notes', 'texts', 'saved']) {
    const saved = await call('own_work_create', { course: made.course.folder, folder,
      title: 'Fabricated pattern', text: 'An invented pattern for a software test.\n', operationId: randomUUID() });
    assert.equal(saved.state, 'confirmed', JSON.stringify(saved));
  }
  await client.close();
  assert.ok((await readdir(join(workspace, '_system/own-work/created'))).length >= 3);
  const course = JSON.parse(await readFile(join(workspace, made.course.folder, '_system/kurs.json'), 'utf8'));
  assert.equal(course.workspace, ref);
  const before = await snapshot(root);
  const identities = async () => Promise.all(['', ...await readdir(workspace, { recursive: true })].sort().map(async path => {
    const info = await lstat(join(workspace, path), { bigint: true });
    return [path, info.dev, info.ino, info.mode, info.nlink, info.mtimeNs, info.ctimeNs];
  }));
  const originalIdentities = await identities();
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.deepEqual(run(['--workspace', workspace, '--json'], env), { ok: true, code: 'WORKSPACE_ALREADY_INITIALISED', exit_code: 0 });
    assert.deepEqual(await snapshot(root), before);
    assert.deepEqual(await identities(), originalIdentities);
  }
  // Even an interrupted-looking adopted folder must never enter destructive box recovery.
  await unlink(join(workspace, '.sekundanten.json'));
  const interrupted = await snapshot(root);
  assert.deepEqual(run(['--workspace', workspace], env), { ok: false, code: 'WORKSPACE_REFUSED', exit_code: 2 });
  assert.deepEqual(await snapshot(root), interrupted);
});

test('box adoption accepts local save history beyond the bounded inspection without changes', async t => {
  const { root, workspace, env } = await localStudyFolder(t);
  const records = join(workspace, '_system/own-work/created');
  await mkdir(records, { recursive: true });
  for (let index = 0; index < 33; index++) await writeFile(join(records, randomUUID() + '.json'), '{"format":2}');
  const before = await snapshot(root);
  assert.deepEqual(run(['--workspace', workspace], env), { ok: true, code: 'WORKSPACE_ALREADY_INITIALISED', exit_code: 0 });
  assert.deepEqual(await snapshot(root), before);
});

for (const variant of ['invalid', 'partial', 'foreign', 'legacy-marker', 'older-save-record', 'missing-reservation', 'foreign-reservation', 'mode-mismatch'])
  test(`box adoption refuses local study folders without changes: ${variant}`, async t => {
    const { root, workspace, env } = await localStudyFolder(t);
    const markerPath = join(workspace, '.sekundanten.json'), reservationPath = join(workspace, '.init-workspace-reservation.json');
    const marker = JSON.parse(await readFile(markerPath, 'utf8'));
    if (variant === 'invalid') await writeFile(markerPath, 'Fabricated invalid marker.');
    if (variant === 'partial') await rmdir(join(workspace, 'Osorterat'));
    if (variant === 'foreign') await writeFile(markerPath, JSON.stringify({ ...marker, service: 'fabricated-other' }));
    if (variant === 'legacy-marker') {
      await unlink(reservationPath);
      await writeFile(markerPath, JSON.stringify({ format: 'sek-workspace-1', workspaceId: 'fabricated', setupId: 'fabricated',
        language: 'en', created: '2026-01-01', libraryIdentity: 'fabricated', installedInventorySha256: 'fabricated' }));
    }
    if (variant === 'older-save-record') {
      const records = join(workspace, '_system/own-work/created');
      await mkdir(records, { recursive: true });
      await writeFile(join(records, randomUUID() + '.json'), '{"format":1}');
    }
    if (variant === 'missing-reservation') await unlink(reservationPath);
    if (variant === 'foreign-reservation' || variant === 'mode-mismatch') {
      const reservation = JSON.parse(await readFile(reservationPath, 'utf8'));
      if (variant === 'foreign-reservation') reservation.workspace = `workspace:${randomUUID()}`;
      else reservation.mode = 'box';
      await writeFile(reservationPath, JSON.stringify(reservation) + '\n');
    }
    const before = await snapshot(root);
    assert.deepEqual(run(['--workspace', workspace], env), { ok: false, code: 'WORKSPACE_REFUSED', exit_code: 2 });
    assert.deepEqual(await snapshot(root), before);
  });

test('box set-up keeps its fixed envelope without --json too', async t => {
  const root = await temporaryDirectory(t, 'sek-box-setup-plain-');
  const env = await serviceEnvironment(t);
  assert.equal(run(['--workspace', root], env).code, 'WORKSPACE_INITIALISED');
});

test('an explicit box root recovers from a transient unsupported-drive refresh after binding', async t => {
  const root = await temporaryDirectory(t, 'sek-box-drive-'), workspace = join(root, 'workspace');
  await mkdir(workspace);
  const env = { ...await serviceEnvironment(t), SEKUNDANTEN_STATE_DIR: join(root, 'state'), ...await fixtureCredential(root) };
  assert.equal(run(['--workspace', workspace], env).ok, true);
  const preload = join(root, 'transient-drive.mjs');
  await writeFile(preload, `
    import { Workspace } from ${JSON.stringify(pathToFileURL(resolve('dist/workspace.js')).href)};
    const refresh = Workspace.prototype.refreshAmendment;
    let calls = 0;
    Workspace.prototype.refreshAmendment = async function (...args) {
      if (++calls === 2) throw Object.assign(new Error('Fabricated transient drive refusal'), { code: 'DRIVE_UNSUPPORTED' });
      return refresh.apply(this, args);
    };
  `);
  const client = new Client({ name: 'fabricated-box', version: '1' });
  cleanupAfterTest(t, () => client.close(), 'close');
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['--import', pathToFileURL(preload).href, resolve('dist/index.js'),
    '--bundle', resolve('method-manifest.json'), '--mode', 'box', '--box-workspace', workspace,
    '--client-label', 'fabricated-box', '--log-dir', join(root, 'logs')], env, stderr: 'pipe' }));
  const refused = (await client.callTool({ name: 'describe_workspace_sek', arguments: {} })).structuredContent;
  assert.equal(refused.code, 'DRIVE_UNSUPPORTED');
  const recovered = (await client.callTool({ name: 'describe_workspace_sek', arguments: {} })).structuredContent;
  assert.equal(recovered.code, undefined);
  assert.equal(recovered.workspace, JSON.parse(await readFile(join(workspace, '.sekundanten.json'), 'utf8')).workspace);
});

test('an incomplete installation returns SETUP_FAILED without exposing an exception or changing the workspace', async t => {
  const root = await temporaryDirectory(t, 'sek-box-setup-installation-');
  const installation = join(root, 'installation'), workspace = join(root, 'workspace');
  await mkdir(installation); await mkdir(workspace);
  await cp('dist', join(installation, 'dist'), { recursive: true });
  await writeFile(join(installation, 'package.json'), JSON.stringify({ type: 'module', version: 'fixture' }));
  await symlink(resolve('node_modules'), join(installation, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const before = await snapshot(workspace);
  const result = spawnSync(process.execPath, [join(installation, 'dist/box-setup.js'), '--workspace', workspace, '--json'], {
    env: await serviceEnvironment(t), encoding: 'utf8', timeout: setupChildTimeout,
  });
  assert.equal(result.status, 3);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), { ok: false, code: 'SETUP_FAILED', exit_code: 3 });
  assert.deepEqual(await snapshot(workspace), before);
});

test('box set-up records the runtime build version when package metadata differs', async t => {
  const root = await temporaryDirectory(t, 'sek-box-build-version-'), installation = join(root, 'installation'), workspace = join(root, 'workspace');
  await mkdir(installation); await mkdir(workspace);
  await cp('dist', join(installation, 'dist'), { recursive: true });
  await cp('vendor', join(installation, 'vendor'), { recursive: true });
  await cp('workspace-layout.json', join(installation, 'workspace-layout.json'));
  const layout = JSON.parse(await readFile('workspace-layout.json', 'utf8')).layout;
  for (const file of layout.files) {
    const destination = join(installation, file.source);
    await mkdir(dirname(destination), { recursive: true });
    await cp(file.source, destination);
  }
  await writeFile(join(installation, 'package.json'), JSON.stringify({ type: 'module', version: 'fabricated-package-version' }));
  await symlink(resolve('node_modules'), join(installation, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const result = spawnSync(process.execPath, [join(installation, 'dist/box-setup.js'), '--workspace', workspace], {
    env: await serviceEnvironment(t), encoding: 'utf8', timeout: setupChildTimeout,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const marker = JSON.parse(await readFile(join(workspace, '.sekundanten.json'), 'utf8'));
  assert.equal(marker.version, JSON.parse(await readFile('dist/build.json', 'utf8')).version);
});

test('box set-up refuses a FIFO in an interrupted layout without opening or removing it', { skip: process.platform === 'win32' }, async t => {
  const root = await temporaryDirectory(t, 'sek-box-fifo-'), workspace = join(root, 'workspace');
  await mkdir(workspace);
  const env = await serviceEnvironment(t);
  const layout = JSON.parse(await readFile('workspace-layout.json', 'utf8')).layout;
  await interruptedSetup(workspace, env, `file:${layout.files[0].path}`);
  const fifo = join(workspace, layout.files[0].path);
  await unlink(fifo);
  assert.equal(spawnSync('mkfifo', [fifo]).status, 0);
  const reservation = await readFile(join(workspace, '.init-workspace-reservation.json'));
  assert.deepEqual(run(['--workspace', workspace], env), { ok: false, code: 'WORKSPACE_REFUSED', exit_code: 2 });
  assert.equal((await lstat(fifo)).isFIFO(), true);
  assert.deepEqual(await readFile(join(workspace, '.init-workspace-reservation.json')), reservation);
});

for (const variant of ['marker', 'unlink-failure', 'sync-failure'])
  test(`box recovery keeps its reservation and reports SETUP_FAILED after removal starts: ${variant}`, async t => {
    const root = await temporaryDirectory(t, 'sek-box-removal-'), workspace = join(root, 'workspace');
    await mkdir(workspace);
    const env = await serviceEnvironment(t);
    const layout = JSON.parse(await readFile('workspace-layout.json', 'utf8')).layout;
    await interruptedSetup(workspace, env, `file:${layout.files.at(-1).path}`);
    const reservation = await readFile(join(workspace, '.init-workspace-reservation.json'));
    const preload = join(root, 'recovery-fault.mjs');
    await writeFile(preload, `
      import fs from 'node:fs/promises';
      import { syncBuiltinESMExports } from 'node:module';
      import { dirname } from 'node:path';
      const unlink = fs.unlink, open = fs.open;
      let removed = false;
      fs.unlink = async path => {
        if (${JSON.stringify(variant)} === 'unlink-failure' && removed) throw new Error('Fabricated deletion failure');
        await unlink(path); removed = true;
        if (${JSON.stringify(variant)} === 'marker') await fs.writeFile(${JSON.stringify(join(workspace, '.sekundanten.json'))}, 'Fabricated concurrent marker.');
      };
      fs.open = async (...args) => {
        const handle = await open(...args);
        if (${JSON.stringify(variant)} === 'sync-failure' && removed && String(args[0]) === dirname(${JSON.stringify(join(workspace, layout.files[0].path))}))
          handle.sync = async () => { throw new Error('Fabricated sync failure'); };
        return handle;
      };
      syncBuiltinESMExports();
    `);
    assert.deepEqual(run(['--workspace', workspace], env, ['--import', pathToFileURL(preload).href]),
      { ok: false, code: 'SETUP_FAILED', exit_code: 3 });
    assert.deepEqual(await readFile(join(workspace, '.init-workspace-reservation.json')), reservation);
    if (variant === 'marker') assert.equal(await readFile(join(workspace, '.sekundanten.json'), 'utf8'), 'Fabricated concurrent marker.');
  });
