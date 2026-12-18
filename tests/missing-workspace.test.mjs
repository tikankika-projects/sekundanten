import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { initWorkspace } from '../vendor/init-basis/basis.mjs';
import { cleanupAfterTest, credentialEnvironment, fixture, hash, methodReply, snapshot, temporaryDirectory } from './helpers.mjs';

async function prepared(t, studyName = 'Study', nested = false) {
  const root = await temporaryDirectory(t, 'sek-missing-');
  const parent = nested ? join(root, 'parent', 'Nested') : join(root, 'parent'), state = join(root, 'state');
  await mkdir(parent, { recursive: true });
  const study = join(parent, studyName), moved = join(parent, 'Moved');
  const init = await WorkspaceInit.configure(process.cwd(), parent, 'fixture', { stateDir: state });
  const proposal = await init.run({ location: study });
  assert.equal((await init.run({ location: study, confirm: proposal.confirmation.token })).pointer, 'written');
  return { root, parent, state, study, moved, init };
}

async function recoveryClient(t, p, hostAnswer) {
  const f = await fixture('sek-new-choice-bundle-', { production: true });
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const sdk = new Client({ name: 'fabricated-new-choice', version: '1' },
    hostAnswer ? { capabilities: { elicitation: { form: {} } } } : {});
  if (hostAnswer) sdk.setRequestHandler(ElicitRequestSchema, hostAnswer);
  cleanupAfterTest(t, () => sdk.close(), 'close');
  await sdk.connect(new StdioClientTransport({ command: process.execPath, stderr: 'pipe',
    args: ['dist/index.js', '--bundle', f.path, '--developer-mode', 'true'],
    env: { ...process.env, HOME: p.root, USERPROFILE: p.root, LOCALAPPDATA: join(p.root, 'local-data'), SEKUNDANTEN_STATE_DIR: p.state } }));
  return { sdk, init: async args => (await sdk.callTool({ name: 'init_workspace_sek', arguments: args })).structuredContent };
}

for (const selection of ['proposal', 'location', 'root', 'other-root']) test(`missing remembered folder: ${selection} sets up a new choice only after a token yes`, async t => {
  const p = await prepared(t, 'Sekundanten');
  // Match a source installation with a remembered root and no launch preset.
  await writeFile(join(p.state, 'allowed-root'), p.parent);
  await rename(p.study, p.moved);
  const otherRoot = join(p.root, 'new-parent');
  if (selection === 'other-root') await mkdir(otherRoot);
  const { sdk, init } = await recoveryClient(t, p);
  const observer = await WorkspaceInit.configure(process.cwd(), undefined, 'fixture', { stateDir: p.state });
  assert.equal(await observer.missingRecordedWorkspace(), true);
  const before = await snapshot(p.root), movedBefore = await snapshot(p.moved);
  let args = selection === 'other-root' ? { root: otherRoot } : selection === 'root' ? { root: p.parent }
    : selection === 'location' ? { location: join(p.parent, 'New') } : {};
  let question = await init(args);
  assert.ok(question.confirmation?.token, JSON.stringify(question));
  assert.deepEqual(await snapshot(p.root), before);
  assert.equal((await init({ ...args, confirm: false })).code, 'DECLINED');
  assert.deepEqual(await snapshot(p.root), before);
  question = await init(args);
  if (selection.endsWith('root')) {
    assert.equal((await init({ ...args, confirm: question.confirmation.token })).rootChosen, true);
    // Choosing only a root must not start logging or create a study folder.
    const rootChosen = await snapshot(p.root);
    assert.deepEqual(rootChosen.filter(([path]) => path !== 'state/allowed-root'), before.filter(([path]) => path !== 'state/allowed-root'));
    args = {};
    question = await init(args);
    assert.ok(question.proposal?.path);
    assert.deepEqual(await snapshot(p.root), rootChosen);
  }
  const beforeYes = await snapshot(p.root);
  const location = question.proposal?.path ?? args.location;
  assert.ok(location && location !== p.study);
  args = { location };
  assert.equal((await init({ ...args, confirm: true })).code, 'CONFIRMATION_TOKEN_REQUIRED');
  assert.deepEqual(await snapshot(p.root), beforeYes);
  const yes = await init({ ...args, confirm: question.confirmation.token });
  assert.equal(yes.ok, true, JSON.stringify(yes));
  assert.equal(yes.confirmedBy, 'token');
  assert.equal(yes.pointer, 'written');
  assert.ok(yes.created.includes('.sekundanten.json'));
  assert.equal((await readFile(join(location, '.sekundanten.json'), 'utf8')).length > 0, true);
  const start = (await sdk.callTool({ name: 'sekundanten_start', arguments: {} })).structuredContent;
  assert.equal(start.workspaceRef, yes.workspace.ref);
  await sdk.close();
  await assert.rejects(lstat(p.study), { code: 'ENOENT' });
  assert.deepEqual(await snapshot(p.moved), movedBefore);
  assert.equal((await observer.pointer()).location, location);
  assert.equal(await observer.missingRecordedWorkspace(), false);
});

test('missing remembered folder: host cancellation writes nothing and a later host yes creates only the new folder', async t => {
  const p = await prepared(t);
  await writeFile(join(p.state, 'allowed-root'), p.parent);
  await rename(p.study, p.moved);
  let accept = false, questions = 0;
  const { sdk, init } = await recoveryClient(t, p, async () => {
    questions++;
    return accept ? { action: 'accept', content: { confirm: true } } : { action: 'cancel' };
  });
  const before = await snapshot(p.root), location = join(p.parent, 'New');
  const cancelled = await init({ location });
  assert.equal(cancelled.code, 'NEEDS_CONFIRMATION');
  assert.ok(cancelled.confirmation.token);
  assert.deepEqual(await snapshot(p.root), before);
  accept = true;
  const yes = await init({ location });
  assert.equal(yes.ok, true, JSON.stringify(yes));
  assert.equal(yes.confirmedBy, 'host');
  assert.equal(questions, 2);
  await sdk.close();
  await assert.rejects(lstat(p.study), { code: 'ENOENT' });
});

test('missing remembered folder: neither a new location nor a root request may recreate the missing target', async t => {
  const p = await prepared(t, 'Studiemapp Ö');
  await writeFile(join(p.state, 'allowed-root'), p.parent);
  await rename(p.study, p.moved);
  const { sdk, init } = await recoveryClient(t, p), before = await snapshot(p.root);
  for (const args of [{ location: p.study }, { root: p.study }, { location: join(p.study, 'New') },
    { location: p.study.normalize('NFD') },
    ...(['darwin', 'win32'].includes(process.platform) ? [{ location: join(p.parent, 'studiemapp ö') }] : [])]) {
    const reply = await init(args);
    assert.equal(reply.ok, false);
    assert.equal(reply.confirmation, undefined);
    assert.deepEqual(await snapshot(p.root), before);
  }
  await sdk.close();
  await assert.rejects(lstat(p.study), { code: 'ENOENT' });
});

test('missing remembered nested root: no request may recreate its earliest absent ancestor', async t => {
  const p = await prepared(t, 'Study', true);
  await writeFile(join(p.state, 'allowed-root'), p.parent);
  const ancestor = join(p.root, 'parent');
  await rename(ancestor, join(p.root, 'Moved-parent'));
  const { sdk, init } = await recoveryClient(t, p), before = await snapshot(p.root);
  for (const args of [{ root: ancestor }, { root: p.parent }, { location: join(ancestor, 'New') },
    { location: join(p.parent, 'New') }]) {
    const reply = await init(args);
    assert.equal(reply.ok, false);
    assert.equal(reply.confirmation, undefined, JSON.stringify(reply));
    assert.deepEqual(await snapshot(p.root), before);
  }
  await sdk.close();
  await assert.rejects(lstat(ancestor), { code: 'ENOENT' });
});

for (const state of ['empty', 'interrupted']) test(`missing remembered folder: existing ${state} replacement uses confirmed set-up`, async t => {
  const p = await prepared(t);
  await writeFile(join(p.state, 'allowed-root'), p.parent);
  const location = join(p.parent, 'Replacement');
  let interrupted;
  if (state === 'empty') await mkdir(location);
  else {
    const version = JSON.parse(await readFile('dist/build.json', 'utf8')).version;
    interrupted = await initWorkspace({ ...p.init.config, version }, { location }, {
      askHost: async () => 'accept',
      afterStep: step => { if (step === 'folder:mallar') throw Error('Fabricated interruption'); },
    });
    assert.equal(interrupted.code, 'PARTIAL');
  }
  await rename(p.study, p.moved);
  const { sdk, init } = await recoveryClient(t, p), before = await snapshot(p.root);
  const proposal = await init({ location });
  assert.ok(proposal.confirmation?.token, JSON.stringify(proposal));
  assert.equal(proposal.code, state === 'empty' ? 'NEEDS_CONFIRMATION' : 'PARTIAL');
  assert.deepEqual(await snapshot(p.root), before);
  const refused = await init({ location, confirm: true });
  assert.equal(refused.ok, false);
  assert.equal(refused.confirmation, undefined);
  assert.deepEqual(await snapshot(p.root), before);
  const yes = await init({ location, confirm: proposal.confirmation.token });
  assert.equal(yes.ok, true, JSON.stringify(yes));
  assert.equal(yes.confirmedBy, 'token');
  assert.equal(yes.pointer, 'written');
  assert.ok(yes.created.includes('.sekundanten.json'));
  if (interrupted) assert.equal(yes.workspace.ref, interrupted.workspace.ref);
  assert.equal((await p.init.pointer()).location, location);
  await sdk.close();
  await assert.rejects(lstat(p.study), { code: 'ENOENT' });
});

for (const route of ['client', 'shell']) for (const live of [false, true]) {
  test(`C43 ${route}: ${live ? 'live removal' : 'missing at start'} keeps choice and writes nothing`, async t => {
    const p = await prepared(t), f = await fixture('sek-missing-bundle-', { production: true });
    cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
    const logs = join(p.root, 'logs');
    await mkdir(logs, { mode: 0o700 });
    // A stranded old diagnostic must not be pruned during this state.
    const { utimes } = await import('node:fs/promises');
    const env = route === 'shell' ? await credentialEnvironment(t) : {};
    let before;
    if (!live) {
      await rename(p.study, p.moved);
      await writeFile(join(logs, 'delivery.jsonl'), 'fabricated old diagnostic');
      await utimes(join(logs, 'delivery.jsonl'), new Date(0), new Date(0));
      before = await snapshot(p.root);
    }
    const sdk = new Client({ name: 'fabricated-missing', version: '1' });
    cleanupAfterTest(t, () => sdk.close(), 'close');
    await sdk.connect(new StdioClientTransport({ command: process.execPath, stderr: 'pipe',
      args: ['dist/index.js', '--bundle', f.path, '--workspace-parent', p.parent, '--log-dir', logs,
        '--route', route, '--client-label', 'fabricated-missing', '--developer-mode', 'true'],
      env: { ...process.env, ...env, SEKUNDANTEN_STATE_DIR: p.state } }));
    if (live) {
      // Wait until startup housekeeping has finished before removing the bound folder.
      await sdk.callTool({ name: 'sekundanten_start', arguments: {} });
      await rename(p.study, p.moved);
      await writeFile(join(logs, 'delivery.jsonl'), 'fabricated old diagnostic');
      await utimes(join(logs, 'delivery.jsonl'), new Date(0), new Date(0));
      before = await snapshot(p.root);
    }
    const start = (await sdk.callTool({ name: 'sekundanten_start', arguments: {} })).structuredContent;
    assert.equal(start.ok, true);
    assert.ok(start.say.some(line => line.includes('Din valda studiemapp kan inte hittas')));
    assert.match(start.instructions, /reconnect/i);
    assert.match(start.instructions, /new study folder/i);
    assert.equal(start.tools.init_workspace_sek, route === 'client' ? 'available' : 'unavailable');
    for (const name of ['support_discover', 'support_prepare', 'method_read_sek'])
      assert.equal(start.tools[name], 'after-folder');
    if (route === 'client') {
      assert.match(start.instructions, /init_workspace_sek/);
      assert.ok(start.folder.message.includes(p.study));
    } else assert.equal(JSON.stringify(start).includes(p.study), false);
    const tools = (await sdk.listTools()).tools;
    for (const { name } of tools) {
      if (['sekundanten_start', 'init_workspace_sek', 'usage_log_status_sek', 'usage_log_choice_sek'].includes(name)) continue;
      const response = await sdk.callTool({ name, arguments: {} });
      const data = response.structuredContent ?? methodReply(response);
      assert.equal(data.ok, false, name);
      assert.equal(data.code, 'NOT_INITIALISED', name);
      assert.match(data.personTexts.en, /chosen study folder cannot be found/, name);
      assert.equal(JSON.stringify(data).includes(p.study), route === 'client', name);
    }
    if (route === 'client') {
      const init = (await sdk.callTool({ name: 'init_workspace_sek', arguments: {} })).structuredContent;
      assert.equal(init.code, 'NEEDS_CONFIRMATION');
      assert.ok(init.proposal.path);
      assert.notEqual(init.proposal.path, p.study);
      assert.ok(init.confirmation.token);
    }
    await sdk.close();
    assert.deepEqual((await snapshot(p.root)).filter(([path, bytes]) => before.find(row => row[0] === path)?.[1] !== bytes).map(([path]) => path), []);
    assert.deepEqual(before.map(([path]) => path), (await snapshot(p.root)).map(([path]) => path));
  });
}

test('background logging observes transient absence without choosing a recovery state', async t => {
  const p = await prepared(t);
  await rename(p.study, p.moved);
  assert.equal(await p.init.missingRecordedWorkspace(false), true);
  assert.equal(await p.init.observedWorkspaceRoots(), undefined);
  await rename(p.moved, p.study);
  assert.equal(await p.init.missingRecordedWorkspace(), false);
  assert.deepEqual(await p.init.observedWorkspaceRoots(), [p.parent, p.study]);
});

test('C43 recovery recognises marker/reservation and writes only the pointer after a fresh yes', async t => {
  const p = await prepared(t);
  await rename(p.study, p.moved);
  // Ordinary init restores this optional manifest: recovery must bypass that code.
  await rm(join(p.moved, '_system/ps-manifest.json'));
  const before = await snapshot(p.root), workspaceBefore = await snapshot(p.moved);
  assert.ok((await p.init.run()).confirmation.token);
  assert.equal((await p.init.run({ location: join(p.parent, 'New') })).code, 'NEEDS_CONFIRMATION');
  await assert.rejects(readFile(join(p.parent, 'New', '.sekundanten.json')), { code: 'ENOENT' });
  assert.equal((await p.init.run({ location: p.moved, confirm: false })).code, 'DECLINED');
  assert.equal((await p.init.run({ location: p.moved, confirm: true })).code, 'CONFIRMATION_TOKEN_REQUIRED');
  assert.deepEqual(await snapshot(p.root), before);
  const question = await p.init.run({ location: p.moved });
  assert.equal(question.code, 'NEEDS_CONFIRMATION');
  assert.match(question.personTexts.en, /Sekundanten will remember this location\. No files in the folder will change\./);
  assert.deepEqual(await snapshot(p.root), before);
  const yes = await p.init.run({ location: p.moved, confirm: question.confirmation.token });
  assert.equal(yes.ok, true);
  assert.equal(yes.pointer, 'written');
  assert.deepEqual(yes.created, []);
  assert.deepEqual(await snapshot(p.moved), workspaceBefore);
  const after = await snapshot(p.root);
  const differences = after.filter(([path, bytes]) => before.find(row => row[0] === path)?.[1] !== bytes);
  assert.equal(differences.length, 1);
  assert.match(differences[0][0], /^state\/[a-f0-9]{64}$/);
  assert.equal(Buffer.from(differences[0][1], 'base64').toString(), 'Moved');
});

test('C43 recovery refuses an outside root, foreign folder and mismatched reservation without writing', async t => {
  const p = await prepared(t);
  await rename(p.study, p.moved);
  const foreign = join(p.parent, 'Foreign'); await mkdir(foreign);
  const before = await snapshot(p.root);
  assert.equal((await p.init.run({ location: p.root })).code, 'LOCATION_INVALID');
  assert.equal((await p.init.run({ location: foreign })).ok, false);
  assert.deepEqual(await snapshot(p.root), before);
  const reservation = join(p.moved, '.init-workspace-reservation.json');
  const record = JSON.parse(await readFile(reservation, 'utf8'));
  record.workspace = 'fabricated-other-workspace';
  await writeFile(reservation, JSON.stringify(record));
  const invalid = await snapshot(p.root);
  assert.equal((await p.init.run({ location: p.moved })).ok, false);
  assert.deepEqual(await snapshot(p.root), invalid);
});

test('C43 recovery cancellation and a changed marker invalidate a yes without writes', async t => {
  const p = await prepared(t);
  await rename(p.study, p.moved);
  const before = await snapshot(p.root);
  for (const answer of [async () => 'cancel', async () => { throw new Error('Fabricated timeout'); }]) {
    const proposal = await p.init.run({ location: p.moved }, { askHost: answer });
    assert.equal(proposal.code, 'NEEDS_CONFIRMATION');
    assert.equal(typeof proposal.confirmation.token, 'string');
    assert.deepEqual(await snapshot(p.root), before);
  }
  const proposal = await p.init.run({ location: p.moved });
  const marker = join(p.moved, '.sekundanten.json');
  const bytes = await readFile(marker);
  await writeFile(marker, Buffer.concat([bytes, Buffer.from('\n')]));
  const changed = await snapshot(p.root);
  assert.equal((await p.init.run({ location: p.moved, confirm: proposal.confirmation.token })).code, 'CONFIRMATION_INVALID');
  assert.deepEqual(await snapshot(p.root), changed);
});

test('C43 SDK recovery writes only the pointer, including with developer mode and supplied diagnostics', async t => {
  const p = await prepared(t), f = await fixture('sek-repoint-bundle-', { production: true });
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  await rename(p.study, p.moved);
  await rm(join(p.moved, '_system/ps-manifest.json'));
  const sdk = new Client({ name: 'fabricated-repoint', version: '1' });
  cleanupAfterTest(t, () => sdk.close(), 'close');
  await sdk.connect(new StdioClientTransport({ command: process.execPath, stderr: 'pipe',
    args: ['dist/index.js', '--bundle', f.path, '--workspace-parent', p.parent, '--log-dir', join(p.root, 'logs'), '--developer-mode', 'true'],
    env: { ...process.env, SEKUNDANTEN_STATE_DIR: p.state } }));
  const question = (await sdk.callTool({ name: 'init_workspace_sek', arguments: { location: p.moved } })).structuredContent;
  const before = await snapshot(p.root);
  const yes = (await sdk.callTool({ name: 'init_workspace_sek', arguments: { location: p.moved, confirm: question.confirmation.token } })).structuredContent;
  assert.equal(yes.pointer, 'written');
  // Wait for call logging and usage shutdown before inspecting every persisted byte.
  await sdk.close();
  const changes = (await snapshot(p.root)).filter(([path, bytes]) => before.find(row => row[0] === path)?.[1] !== bytes).map(([path]) => path);
  assert.equal(changes.length, 1, JSON.stringify(changes));
  assert.match(changes[0], /^state\/[a-f0-9]{64}$/);
});

for (const route of ['client', 'shell']) test(`C44 ${route}: diagnostic and call-log writes require a freshly validated reservation`, async t => {
  const p = await prepared(t), f = await fixture('sek-roots-bundle-', { production: true });
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const logs = join(p.root, 'logs'), reservation = join(p.study, '.init-workspace-reservation.json');
  const env = route === 'shell' ? await credentialEnvironment(t) : {};
  async function connect() {
    const sdk = new Client({ name: 'fabricated-roots', version: '1' });
    cleanupAfterTest(t, () => sdk.close(), 'close');
    await sdk.connect(new StdioClientTransport({ command: process.execPath, stderr: 'pipe',
      args: ['dist/index.js', '--bundle', f.path, '--workspace-parent', p.parent, '--log-dir', logs, '--route', route, '--client-label', 'fabricated-roots'],
      env: { ...process.env, ...env, SEKUNDANTEN_STATE_DIR: p.state } }));
    return sdk;
  }
  let sdk = await connect();
  await sdk.callTool({ name: 'sekundanten_start', arguments: {} });
  const bytes = await readFile(reservation);
  await rm(reservation);
  let before = await snapshot(p.root);
  const noRoots = methodReply(await sdk.callTool({ name: 'support_discover', arguments: {} }));
  assert.equal(noRoots.diagnostics.status, 'unavailable');
  await sdk.close();
  assert.deepEqual((await snapshot(p.root)).filter(([path, bytes]) => before.find(row => row[0] === path)?.[1] !== bytes).map(([path]) => path), []);
  // Starting with an invalid reservation still answers; it does not prune or log.
  before = await snapshot(p.root);
  sdk = await connect();
  await sdk.callTool({ name: 'sekundanten_start', arguments: {} });
  await sdk.close();
  assert.deepEqual((await snapshot(p.root)).filter(([path, bytes]) => before.find(row => row[0] === path)?.[1] !== bytes).map(([path]) => path), []);
  await writeFile(reservation, bytes);
  sdk = await connect();
  assert.equal(methodReply(await sdk.callTool({ name: 'support_discover', arguments: {} })).diagnostics.status, 'recorded');
  await sdk.close();
});

test('C44 root observation is absent without a recorded choice or a valid marker/reservation pair', async t => {
  const p = await prepared(t);
  assert.deepEqual(await p.init.observedWorkspaceRoots(), [p.parent, p.study]);
  const absent = await WorkspaceInit.configure(process.cwd(), p.parent, 'fixture', { stateDir: join(p.root, 'absent-state') });
  assert.equal(await absent.observedWorkspaceRoots(), undefined);
  const marker = join(p.study, '.sekundanten.json'), reservation = join(p.study, '.init-workspace-reservation.json');
  for (const path of [marker, reservation]) {
    const bytes = await readFile(path), record = JSON.parse(bytes);
    record.workspace = 'fabricated-mismatch';
    await writeFile(path, JSON.stringify(record));
    const before = await snapshot(p.root);
    assert.equal(await p.init.observedWorkspaceRoots(), undefined);
    assert.deepEqual(await snapshot(p.root), before);
    await writeFile(path, bytes);
  }
  assert.equal(await p.init.observedWorkspaceRoots({ path: p.study, ref: 'fabricated-stale-reference' }), undefined);
});

test('C44 call logging loses root evidence after admission and before its first mutation without creating logs', async t => {
  const p = await prepared(t), f = await fixture('sek-log-admission-', { production: true });
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  await rm(join(p.study, '_system/logs'), { recursive: true, force: true });
  const reservation = join(p.study, '.init-workspace-reservation.json');
  const fingerprint = rows => rows.map(([path, bytes]) => [path, hash(bytes)]);
  const before = fingerprint((await snapshot(p.study)).filter(([path]) => path !== '.init-workspace-reservation.json'));
  const preload = join(p.root, 'invalidate-call-roots.mjs');
  await writeFile(preload, `
    import { WorkspaceInit } from ${JSON.stringify(pathToFileURL(join(process.cwd(), 'dist/init-workspace.js')).href)};
    import { rm } from 'node:fs/promises';
    const observe = WorkspaceInit.prototype.observedWorkspaceRoots;
    let invalidated = false;
    WorkspaceInit.prototype.observedWorkspaceRoots = async function(expected) {
      const roots = await observe.call(this, expected);
      if (expected && roots && !invalidated) {
        invalidated = true;
        await rm(${JSON.stringify(reservation)});
      }
      return roots;
    };
  `);
  const sdk = new Client({ name: 'fabricated-log-admission', version: '1' });
  cleanupAfterTest(t, () => sdk.close(), 'close');
  await sdk.connect(new StdioClientTransport({ command: process.execPath, stderr: 'pipe',
    args: ['--import', pathToFileURL(preload).href, 'dist/index.js', '--bundle', f.path, '--workspace-parent', p.parent],
    env: { ...process.env, SEKUNDANTEN_STATE_DIR: p.state } }));
  await sdk.callTool({ name: 'workspace_tree_sek', arguments: {} });
  await sdk.close();
  await assert.rejects(readFile(reservation), { code: 'ENOENT' });
  assert.deepEqual(fingerprint(await snapshot(p.study)), before);
});

for (const supplied of [false, true]) test(`C44 start continues when reservation disappears between diagnostic observations: supplied=${supplied}`, async t => {
  const p = await prepared(t), f = await fixture('sek-start-observation-', { production: true });
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const reservation = join(p.study, '.init-workspace-reservation.json'), preload = join(p.root, 'invalidate-start-roots.mjs');
  const logs = supplied ? join(p.root, 'diagnostics') : join(p.state, 'logs');
  await writeFile(preload, `
    import { WorkspaceInit } from ${JSON.stringify(pathToFileURL(join(process.cwd(), 'dist/init-workspace.js')).href)};
    import { rm } from 'node:fs/promises';
    const observe = WorkspaceInit.prototype.observedWorkspaceRoots;
    let invalidated = false;
    WorkspaceInit.prototype.observedWorkspaceRoots = async function(...args) {
      const roots = await observe.apply(this, args);
      if (roots && !invalidated) {
        invalidated = true;
        await rm(${JSON.stringify(reservation)});
      }
      return roots;
    };
  `);
  const sdk = new Client({ name: 'fabricated-start-observation', version: '1' });
  cleanupAfterTest(t, () => sdk.close(), 'close');
  await sdk.connect(new StdioClientTransport({ command: process.execPath, stderr: 'pipe',
    args: ['--import', pathToFileURL(preload).href, 'dist/index.js', '--bundle', f.path, '--workspace-parent', p.parent,
      ...(supplied ? ['--log-dir', logs] : [])],
    env: { ...process.env, SEKUNDANTEN_STATE_DIR: p.state } }));
  assert.ok((await sdk.listTools()).tools.length > 0);
  const reply = methodReply(await sdk.callTool({ name: 'support_discover', arguments: {} }));
  assert.equal(reply.diagnostics.status, 'unavailable');
  await sdk.close();
  await assert.rejects(readFile(reservation), { code: 'ENOENT' });
  const { lstat } = await import('node:fs/promises');
  await assert.rejects(lstat(logs), { code: 'ENOENT' });
});

test('C44 a running shell observes the freshly validated pointer after local-client recovery', async t => {
  const p = await prepared(t), f = await fixture('sek-recovered-routes-', { production: true });
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  await rename(p.study, p.moved);
  const environment = await credentialEnvironment(t);
  async function connect(route) {
    const sdk = new Client({ name: 'fabricated-recovered', version: '1' });
    cleanupAfterTest(t, () => sdk.close(), 'close');
    await sdk.connect(new StdioClientTransport({ command: process.execPath, stderr: 'pipe',
      args: ['dist/index.js', '--bundle', f.path, '--workspace-parent', p.parent, '--log-dir', join(p.root, `${route}-logs`),
        '--route', route, '--client-label', 'fabricated-recovered'],
      env: { ...process.env, ...environment, SEKUNDANTEN_STATE_DIR: p.state } }));
    return sdk;
  }
  const shell = await connect('shell'), client = await connect('client');
  assert.equal(methodReply(await shell.callTool({ name: 'support_discover', arguments: {} })).code, 'NOT_INITIALISED');
  const question = (await client.callTool({ name: 'init_workspace_sek', arguments: { location: p.moved } })).structuredContent;
  const yes = (await client.callTool({ name: 'init_workspace_sek', arguments: { location: p.moved, confirm: question.confirmation.token } })).structuredContent;
  assert.equal(yes.pointer, 'written');
  assert.equal(methodReply(await shell.callTool({ name: 'support_discover', arguments: {} })).diagnostics.status, 'recorded');
  assert.equal(methodReply(await client.callTool({ name: 'support_discover', arguments: {} })).diagnostics.status, 'recorded');
  await shell.close(); await client.close();
  const calls = await readFile(join(p.moved, '_system/logs/calls.jsonl'), 'utf8');
  assert.ok(calls.split('\n').filter(Boolean).map(JSON.parse).some(row => row.tool === 'support_discover'));
  await assert.rejects(readFile(join(p.study, '.sekundanten.json')), { code: 'ENOENT' });
  const restarted = await connect('client');
  assert.equal(methodReply(await restarted.callTool({ name: 'support_discover', arguments: {} })).diagnostics.status, 'recorded');
});

test('C43 recovery reports an uncertain pointer write when synchronisation loses drive support', async t => {
  const { DeliveryError } = await import('../dist/errors.js');
  const p = await prepared(t);
  await rename(p.study, p.moved);
  const proposal = await p.init.run({ location: p.moved }), before = await snapshot(p.root);
  p.init.basis = { ...p.init.basis, syncDirectory: async () => { throw new DeliveryError('DRIVE_UNSUPPORTED', 'Fabricated sync refusal'); } };
  const result = await p.init.run({ location: p.moved, confirm: proposal.confirmation.token });
  assert.equal(result.code, 'DRIVE_UNSUPPORTED');
  assert.equal(result.effect, 'unknown');
  assert.equal(p.init.isRepointReply(result), true);
  const changes = (await snapshot(p.root)).filter(([path, bytes]) => before.find(row => row[0] === path)?.[1] !== bytes).map(([path]) => path);
  assert.equal(changes.length, 1);
  assert.match(changes[0], /^state\/[a-f0-9]{64}$/);
});

async function storedUsageRows(root) {
  return (await snapshot(root)).filter(([path]) => /(?:^|\/)usage-[a-f0-9-]{36}\.jsonl$/.test(path))
    .flatMap(([, bytes]) => Buffer.from(bytes, 'base64').toString('utf8').trim().split('\n').filter(Boolean).map(JSON.parse));
}

for (const state of ['unchosen', 'missing at start', 'live removal']) test(
  `local usage status and stop remain available with the study folder ${state}, without logging rows`, async t => {
    const p = await prepared(t);
    if (state === 'unchosen') await rm(p.state, { recursive: true });
    else {
      await writeFile(join(p.state, 'allowed-root'), p.parent);
      const seeded = await recoveryClient(t, p);
      await seeded.sdk.callTool({ name: 'sekundanten_start', arguments: {} });
      await seeded.sdk.close();
      assert.ok((await storedUsageRows(p.root)).length > 0);
    }
    if (state === 'missing at start') await rename(p.study, p.moved);
    const { sdk } = await recoveryClient(t, p);
    if (state === 'live removal') {
      await sdk.callTool({ name: 'sekundanten_start', arguments: {} });
      await rename(p.study, p.moved);
    }
    const before = await snapshot(p.root), rows = await storedUsageRows(p.root);
    const status = await sdk.callTool({ name: 'usage_log_status_sek', arguments: {} });
    assert.notEqual(status.isError, true, JSON.stringify(status));
    assert.equal(status.structuredContent.enabled, true);
    assert.equal(status.structuredContent.rows, rows.length);
    assert.deepEqual(await snapshot(p.root), before, 'Status must not initialise or change storage');
    await sdk.close();
    assert.deepEqual(await snapshot(p.root), before, 'Closing a missing or unchosen folder must add no rows');
    const next = await recoveryClient(t, p);
    const stopped = await next.sdk.callTool({ name: 'usage_log_choice_sek', arguments: { action: 'stop_log' } });
    assert.notEqual(stopped.isError, true, JSON.stringify(stopped));
    assert.equal(stopped.structuredContent.status, 'continued');
    assert.equal(stopped.structuredContent.persisted, true);
    assert.equal(JSON.parse(await readFile(join(p.state, 'usage-choice.json'), 'utf8')).choice, 'off');
    assert.equal((await next.sdk.callTool({ name: 'usage_log_status_sek', arguments: {} })).structuredContent.choice, 'off');
    await next.sdk.callTool({ name: 'usage_log_choice_sek', arguments: { action: 'continue_with_log' } });
    await next.sdk.callTool({ name: 'sekundanten_start', arguments: {} });
    await next.sdk.close();
    assert.deepEqual(await storedUsageRows(p.root), rows, 'Controls, resume attempts, ordinary calls and shutdown must add no usage rows');
    if (state !== 'unchosen') await assert.rejects(lstat(p.study), { code: 'ENOENT' });
  });

test('local missing-folder replies identify the chosen path and distinguish location and confirmation refusals', async t => {
  const p = await prepared(t);
  await writeFile(join(p.state, 'allowed-root'), p.parent);
  await rename(p.study, p.moved);
  const { sdk, init } = await recoveryClient(t, p), before = await snapshot(p.root);
  const start = (await sdk.callTool({ name: 'sekundanten_start', arguments: {} })).structuredContent;
  assert.ok(start.folder.message.includes(p.study));
  assert.ok(start.say.some(line => line.includes(p.study)));
  const missing = methodReply(await sdk.callTool({ name: 'support_discover', arguments: {} }));
  assert.equal(missing.code, 'NOT_INITIALISED');
  assert.ok(missing.personTexts.en.includes(p.study));
  const invalid = await init({ location: p.root });
  assert.equal(invalid.code, 'LOCATION_INVALID');
  assert.match(invalid.personTexts.en, /cannot be used as a study folder/);
  assert.doesNotMatch(invalid.personTexts.en, /cannot be found/);
  const proposal = await init({ location: p.moved });
  assert.ok(proposal.confirmation.token);
  const bare = await init({ location: p.moved, confirm: true });
  const stale = await init({ location: p.moved, confirm: 'fabricated-invalid-token' });
  assert.equal(bare.code, 'CONFIRMATION_TOKEN_REQUIRED');
  assert.equal(stale.code, 'CONFIRMATION_INVALID');
  assert.match(bare.personTexts.en, /explicit yes/i);
  assert.match(stale.personTexts.en, /confirmation.*invalid/i);
  assert.equal(new Set([missing, invalid, bare, stale].map(reply => reply.personTexts.en)).size, 4);
  await sdk.close();
  assert.deepEqual(await snapshot(p.root), before, 'Paths in replies must never be written to logs');
});

test('a missing local shell study folder still admits a persisted logging stop without usage rows', async t => {
  const p = await prepared(t), f = await fixture('sek-missing-shell-control-', { production: true });
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  await rename(p.study, p.moved);
  const logs = join(p.root, 'logs');
  await mkdir(logs, { mode: 0o700 });
  const environment = await credentialEnvironment(t);
  const sdk = new Client({ name: 'fabricated-shell-control', version: '1' });
  cleanupAfterTest(t, () => sdk.close(), 'close');
  await sdk.connect(new StdioClientTransport({ command: process.execPath, stderr: 'pipe',
    args: ['dist/index.js', '--bundle', f.path, '--workspace-parent', p.parent, '--log-dir', logs,
      '--route', 'shell', '--client-label', 'fabricated-shell-control', '--developer-mode', 'true'],
    env: { ...process.env, ...environment, SEKUNDANTEN_STATE_DIR: p.state } }));
  const response = await sdk.callTool({ name: 'usage_log_choice_sek', arguments: { action: 'stop_log' } });
  assert.notEqual(response.isError, true, JSON.stringify(response));
  assert.equal(response.structuredContent.persisted, true);
  assert.equal(JSON.parse(await readFile(join(p.state, 'usage-choice.json'), 'utf8')).choice, 'off');
  await sdk.close();
  assert.deepEqual(await storedUsageRows(p.root), []);
  await assert.rejects(lstat(p.study), { code: 'ENOENT' });
});

test('a previously logging client cannot resume usage rows after its study folder disappears', async t => {
  const p = await prepared(t);
  await writeFile(join(p.state, 'allowed-root'), p.parent);
  const { sdk } = await recoveryClient(t, p);
  await sdk.callTool({ name: 'sekundanten_start', arguments: {} });
  await rename(p.study, p.moved);
  const rows = await storedUsageRows(p.root);
  assert.ok(rows.length > 0);
  const stop = await sdk.callTool({ name: 'usage_log_choice_sek', arguments: { action: 'stop_log' } });
  assert.equal(stop.structuredContent.persisted, true);
  const resume = await sdk.callTool({ name: 'usage_log_choice_sek', arguments: { action: 'continue_with_log' } });
  assert.notEqual(resume.structuredContent.status, 'resumed');
  assert.equal((await sdk.callTool({ name: 'usage_log_status_sek', arguments: {} })).structuredContent.choice, 'off');
  await sdk.close();
  assert.deepEqual(await storedUsageRows(p.root), rows);
});

test('usage stop cannot recreate a missing remembered root through a supplied diagnostics folder', async t => {
  const p = await prepared(t, 'Study', true);
  await writeFile(join(p.state, 'allowed-root'), p.parent);
  const ancestor = join(p.root, 'parent');
  await rename(ancestor, join(p.root, 'Moved-parent'));
  const f = await fixture('sek-missing-root-control-', { production: true });
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const sdk = new Client({ name: 'fabricated-missing-root-control', version: '1' });
  cleanupAfterTest(t, () => sdk.close(), 'close');
  await sdk.connect(new StdioClientTransport({ command: process.execPath, stderr: 'pipe',
    args: ['dist/index.js', '--bundle', f.path, '--developer-mode', 'true', '--log-dir', join(p.parent, 'diagnostics')],
    env: { ...process.env, HOME: p.root, USERPROFILE: p.root, SEKUNDANTEN_STATE_DIR: p.state } }));
  const before = await snapshot(p.root);
  const stop = await sdk.callTool({ name: 'usage_log_choice_sek', arguments: { action: 'stop_log' } });
  assert.notEqual(stop.isError, true);
  assert.equal(stop.structuredContent.persisted, false);
  await sdk.close();
  await assert.rejects(lstat(ancestor), { code: 'ENOENT' });
  assert.deepEqual(await snapshot(p.root), before);
});

test('usage stop cannot recreate the missing ancestor through sibling diagnostics outside the remembered root', async t => {
  const p = await prepared(t, 'Study', true);
  await writeFile(join(p.state, 'allowed-root'), p.parent);
  const ancestor = join(p.root, 'parent');
  await rename(ancestor, join(p.root, 'Moved-parent'));
  const f = await fixture('sek-missing-ancestor-control-', { production: true });
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const sdk = new Client({ name: 'fabricated-missing-ancestor-control', version: '1' });
  cleanupAfterTest(t, () => sdk.close(), 'close');
  await sdk.connect(new StdioClientTransport({ command: process.execPath, stderr: 'pipe',
    args: ['dist/index.js', '--bundle', f.path, '--developer-mode', 'true', '--log-dir', join(ancestor, 'diagnostics')],
    env: { ...process.env, HOME: p.root, USERPROFILE: p.root, SEKUNDANTEN_STATE_DIR: p.state } }));
  const before = await snapshot(p.root);
  await sdk.callTool({ name: 'usage_log_choice_sek', arguments: { action: 'stop_log' } });
  await assert.rejects(lstat(ancestor), { code: 'ENOENT' });
  await sdk.close();
  await assert.rejects(lstat(ancestor), { code: 'ENOENT' });
  assert.deepEqual(await snapshot(p.root), before);
});
