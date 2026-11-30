import { chosenRootFixture, temporaryDirectory } from './helpers.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve, sep, win32 } from 'node:path';
import { test } from 'node:test';
import { initConfig, initReplySchema, stateDirectory, stateDirectoryVariable, WorkspaceInit } from '../dist/init-workspace.js';
import { workspaceContractVersion, workspaceExtension } from '../dist/workspace-contract.js';
import { workspaceOperations } from '../dist/shell-declarations.js';

async function fixture(t, preset = true) {
  const parent = await chosenRootFixture(t, 'init-nova');
  const allowed = join(parent, 'allowed'), stateDir = join(parent, 'state');
  await mkdir(allowed);
  const create = options => WorkspaceInit.configure(process.cwd(), preset ? allowed : undefined, 'fixture', { stateDir, ...options });
  return { parent, allowed, stateDir, create, init: await create(), location: join(allowed, 'Sekundanten'),
    pointerFile: join(stateDir, createHash('sha256').update(allowed).digest('hex')) };
}
async function confirmed(init, location) {
  const asked = await init.run({ location });
  assert.equal(asked.code, 'NEEDS_CONFIRMATION');
  return init.run({ location, confirm: asked.confirmation.token });
}

test('init reply validation preserves the same native read declarations as describe', async t => {
  const f = await fixture(t), reply = await confirmed(f.init, f.location);
  const scopes = reply.scopes.map(scope => ({ ...scope, operations: workspaceOperations(true) }));
  assert.deepEqual(initReplySchema.parse({ ...reply, scopes }).scopes, scopes);
  assert.equal(scopes[0].operations.find(operation => operation.name === 'file.read').tool, 'file_read_sek');
});

test('configuration names the state variable and confines authored sources to the service package', async t => {
  const previous = process.env[stateDirectoryVariable];
  t.after(() => {
    if (previous === undefined) delete process.env[stateDirectoryVariable];
    else process.env[stateDirectoryVariable] = previous;
  });
  const parent = process.platform === 'win32' ? await temporaryDirectory(t, 'sek-state-configuration-') : undefined;
  const override = parent ? win32.join(parent, 'fabricated-state-override') : '/fabricated-state-override';
  process.env[stateDirectoryVariable] = override;
  assert.equal(stateDirectory(), resolve(override));
  delete process.env[stateDirectoryVariable];
  assert.equal(stateDirectoryVariable, 'SEKUNDANTEN_STATE_DIR');
  assert.equal(stateDirectory(undefined), process.platform === 'win32'
    ? win32.join(process.env.USERPROFILE, '.local', 'state', 'sekundanten')
    : join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'sekundanten'));
  const config = await initConfig(process.cwd(), undefined, 'fixture', { stateDir: parent ? win32.join(parent, 'fixture-state') : '.dev-local/fixture-state' });
  assert.equal(config.rootName, 'Sekundanten');
  assert.equal(config.mode, 'local');
  assert.equal(config.extension, workspaceExtension);
  assert.equal(config.layout.files.length, 38);
  // All 36 method files, and the two starting templates of Min riktning from the package's own templates folder.
  for (const file of config.layout.files)
    assert.ok(file.source.startsWith(join(process.cwd(), file.path === 'mallar/kontext.md' || file.path === 'mallar/manifest.md' ? 'templates' : 'methodology') + sep));
});

test('basis 0.4.13 accepts the current extension without changing the init envelope', async t => {
  const f = await fixture(t), reply = await confirmed(f.init, f.location);
  assert.equal(reply.extension, workspaceExtension);
  assert.equal(reply.contractVersion, workspaceContractVersion);
});

test('basis 0.4.13 creates the missing state parent only after a confirmed workspace choice', async t => {
  const f = await fixture(t), stateDir = join(f.parent, 'state-parent', 'state');
  const init = await f.create({ stateDir });
  const asked = await init.run({ location: f.location });
  assert.equal(asked.code, 'NEEDS_CONFIRMATION');
  await assert.rejects(lstat(join(f.parent, 'state-parent')), { code: 'ENOENT' });
  const created = await init.run({ location: f.location, confirm: asked.confirmation.token });
  assert.equal(created.pointer, 'written');
  if (process.platform !== 'win32') for (const path of [join(f.parent, 'state-parent'), stateDir]) assert.equal((await lstat(path)).mode & 0o777, 0o700);
});

test('basis 0.4.13 refuses the home itself and allows a root strictly inside it', async t => {
  const f = await fixture(t, false);
  const refused = await f.init.run({ root: homedir() });
  assert.equal(refused.code, 'ROOT_INVALID');
  assert.equal(refused.effect, 'none');
  assert.equal((await f.init.run({ root: f.allowed })).code, 'NEEDS_CONFIRMATION');
  await assert.rejects(lstat(f.stateDir), { code: 'ENOENT' });
});

test('root and workspace each need their own session-bound token and are remembered separately', async t => {
  const f = await fixture(t, false);
  const rootRequired = initReplySchema.parse(await f.init.run());
  assert.equal(rootRequired.code, 'ROOT_REQUIRED');
  assert.equal(rootRequired.allowedRoot, null);
  assert.equal(rootRequired.effect, 'none');
  assert.equal(rootRequired.proposal.root, join(homedir(), 'Sekundanten'));
  await assert.rejects(lstat(f.stateDir), { code: 'ENOENT' });
  const askRoot = await f.init.run({ root: f.allowed });
  assert.equal(askRoot.code, 'NEEDS_CONFIRMATION');
  assert.equal((await f.init.run({ root: f.allowed, confirm: true })).code, 'CONFIRMATION_TOKEN_REQUIRED');
  const chosen = await f.init.run({ root: f.allowed, confirm: askRoot.confirmation.token });
  assert.equal(chosen.rootChosen, true);
  assert.equal(chosen.confirmedBy, 'token');
  assert.deepEqual(chosen.created, []);
  assert.equal(await readFile(join(f.stateDir, 'allowed-root'), 'utf8'), f.allowed);
  assert.equal(await f.init.allowedRoot(), f.allowed);
  const proposed = await f.init.run();
  assert.equal(proposed.code, 'LOCATION_REQUIRED');
  assert.equal(proposed.proposal.path, f.location);
  const created = initReplySchema.parse(await f.init.run({ location: f.location, confirm: proposed.confirmation.token }));
  assert.equal(created.ok, true);
  assert.equal(created.confirmedBy, 'token');
  assert.equal(created.pointer, 'written');
  assert.equal(await readFile(f.pointerFile, 'utf8'), 'Sekundanten');
  const reopened = await f.create();
  assert.equal(await reopened.allowedRoot(), f.allowed);
  assert.deepEqual(await reopened.pointer(), { ok: true, relative: 'Sekundanten', location: f.location, allowedRoot: f.allowed });
});

test('a bare boolean and another session token create nothing; the issuing session can confirm', async t => {
  const f = await fixture(t);
  const asked = await f.init.run({ location: f.location });
  for (const confirm of [true, 'invalid-token']) {
    const refused = await f.init.run({ location: f.location, confirm });
    assert.equal(refused.code, confirm === true ? 'CONFIRMATION_TOKEN_REQUIRED' : 'CONFIRMATION_INVALID');
    assert.equal(refused.effect, 'none');
  }
  const other = await f.create();
  assert.equal((await other.run({ location: f.location, confirm: asked.confirmation.token })).code, 'CONFIRMATION_INVALID');
  await assert.rejects(lstat(f.location), { code: 'ENOENT' });
  const created = await f.init.run({ location: f.location, confirm: asked.confirmation.token });
  assert.equal(created.ok, true);
  assert.equal(created.confirmedBy, 'token');
  const marker = JSON.parse(await readFile(join(f.location, '.sekundanten.json'), 'utf8'));
  for (const file of f.init.config.layout.files) {
    const bytes = await readFile(file.source);
    assert.deepEqual(await readFile(join(f.location, file.path)), bytes);
    assert.equal(marker.layout.files.find(entry => entry.path === file.path).sha256, createHash('sha256').update(bytes).digest('hex'));
  }
});

test('a missing pointer on an existing workspace is repaired only on its own explicit yes', async t => {
  const f = await fixture(t);
  assert.equal((await confirmed(f.init, f.location)).pointer, 'written');
  await rm(f.pointerFile);
  const repeated = await f.init.run({ location: f.location });
  assert.equal(repeated.ok, true);
  assert.equal(repeated.alreadyInitialised, true);
  assert.equal(repeated.pointer, 'not-written');
  assert.match(repeated.confirmation.token, /^[A-Za-z0-9_-]{22}$/);
  await assert.rejects(lstat(f.pointerFile), { code: 'ENOENT' });
  const repaired = await f.init.run({ location: f.location, confirm: repeated.confirmation.token });
  assert.equal(repaired.pointer, 'written');
  assert.deepEqual(repaired.created, []);
  assert.equal(Object.hasOwn(repaired, 'confirmedBy'), false);
  assert.equal((await f.init.run({ location: f.location })).pointer, 'kept');
});

test('only a supplied host hook asks, and an app decline offers a token without writing', async t => {
  const f = await fixture(t);
  const asked = await f.init.run({ location: f.location });
  assert.equal(asked.code, 'NEEDS_CONFIRMATION');
  const questions = [];
  const declined = await f.init.run({ location: f.location }, { askHost: async question => { questions.push(question); return 'decline'; } });
  assert.equal(declined.code, 'NEEDS_CONFIRMATION');
  assert.equal(typeof declined.confirmation?.token, 'string');
  assert.equal(declined.effect, 'none');
  await assert.rejects(lstat(f.location), { code: 'ENOENT' });
  const accepted = await f.init.run({ location: f.location }, { askHost: async question => { questions.push(question); return 'accept'; } });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.confirmedBy, 'host');
  const question = { path: f.location, personLanguage: null, language: 'sv',
    questionText: f.init.config.personTexts.questions.location,
    selectedText: f.init.config.personTexts.questions.location.sv };
  assert.deepEqual(questions, [question, question]);
});

test('pointer reads re-open state and distinguish missing, invalid and missing targets without writing', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t);
  const refusal = code => ({ ok: false, code, personLanguage: null, language: 'sv', message: f.init.config.personTexts.codes[code].sv });
  assert.deepEqual(await f.init.pointer(), refusal('POINTER_MISSING'));
  await mkdir(f.stateDir);
  await writeFile(f.pointerFile, '../outside');
  assert.deepEqual(await f.init.pointer(), refusal('POINTER_INVALID'));
  await writeFile(f.pointerFile, 'missing');
  assert.deepEqual(await f.init.pointer(), refusal('POINTER_TARGET_MISSING'));
  await rm(f.pointerFile);
  await symlink(join(f.parent, 'absent'), f.pointerFile);
  assert.deepEqual(await f.init.pointer(), refusal('POINTER_INVALID'));
  await rm(f.pointerFile);
  assert.equal((await confirmed(f.init, f.location)).ok, true);
  assert.equal((await f.init.pointer()).location, f.location);
});

test('remembered-root reads reject malformed bytes, links and non-files', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t, false), path = join(f.stateDir, 'allowed-root');
  await mkdir(f.stateDir);
  for (const value of [Buffer.from([0xff]), 'relative', f.allowed + '\n', 'x'.repeat(4097)]) {
    await writeFile(path, value);
    assert.equal(await f.init.allowedRoot(), undefined);
    assert.deepEqual(await readFile(path), Buffer.from(value));
  }
  await rm(path);
  await symlink(f.allowed, path);
  assert.equal(await f.init.allowedRoot(), undefined);
  await rm(path);
  await mkdir(path);
  assert.equal(await f.init.allowedRoot(), undefined);
  await rm(path, { recursive: true });
  await writeFile(path, f.allowed);
  assert.equal(await f.init.allowedRoot(), f.allowed);
});

test('box mode inspects the local pointer but refuses every init without a token or writes', async t => {
  const f = await fixture(t);
  const created = await confirmed(f.init, f.location);
  const box = await f.create({ mode: 'box' });
  const before = await readFile(join(f.location, '.sekundanten.json'));
  assert.equal((await box.pointer()).location, f.location);
  const described = await box.describe(f.location);
  assert.equal(described.ok, true);
  assert.equal(described.mode, 'box');
  assert.equal(described.workspace, created.workspace.ref);
  for (const request of [{}, { location: f.location }, { confirm: true }, { confirm: 'fabricated-token' }]) {
    const refused = await box.run(request, { askHost: async () => { assert.fail('box mode must never ask'); } });
    assert.equal(refused.code, 'READ_ONLY');
    assert.equal(refused.contractVersion, workspaceContractVersion);
    assert.equal(refused.effect, 'none');
    assert.equal(refused.workspace.ref, created.workspace.ref);
    assert.equal(Object.hasOwn(refused, 'confirmation'), false);
    assert.equal(JSON.stringify(refused).includes(f.parent), false);
  }
  assert.deepEqual(await readFile(join(f.location, '.sekundanten.json')), before);
  assert.deepEqual((await readdir(f.stateDir)).sort(), [f.pointerFile.split(/[\\/]/).at(-1)]);
});
