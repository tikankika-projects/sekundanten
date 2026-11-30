import { credentialEnvironment } from './helpers.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { methodReply, snapshot, temporaryDirectory } from './helpers.mjs';
import { setupStdio } from './setup-stdio-fixture.mjs';
import { olderStudyFolder, olderStudyFolderLoggingNotice, needsConfirmation } from '../dist/person-texts.js';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { inspectStudyFolder, studyFolderRecordLimit, studyFolderRecordBytes } from '../dist/older-study-folder.js';
import { logFixture } from './log-fixture.mjs';

const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

for (const kind of ['empty', 'current', 'damaged', 'future', 'oversized', 'hard link']) test(`retired-record inspection keeps ${kind} evidence distinct`, async t => {
  const root = await temporaryDirectory(t, 'sek-record-inspection-'), directory = join(root, '_system/own-work/created');
  await mkdir(directory, { recursive: true });
  const path = join(directory, randomUUID() + '.json');
  if (kind === 'hard link') {
    const outside = join(root, 'Fabricated.json');
    await writeFile(outside, '{"format":1}'); await link(outside, path);
  } else if (kind !== 'empty') await writeFile(path, kind === 'damaged' ? '{'
    : kind === 'oversized' ? ' '.repeat(studyFolderRecordBytes + 1) : JSON.stringify({ format: kind === 'current' ? 2 : 3 }));
  const before = await snapshot(root);
  assert.equal(await inspectStudyFolder(root), ['empty', 'current'].includes(kind) ? 'current' : 'unknown');
  assert.deepEqual(await snapshot(root), before);
});

test('retired-record inspection reads at most 32 files and stops at a decisive older record', async t => {
  const root = await temporaryDirectory(t, 'sek-record-cap-'), directory = join(root, '_system/own-work/created');
  await mkdir(directory, { recursive: true });
  for (let index = 0; index <= studyFolderRecordLimit; index++) await writeFile(join(directory, randomUUID() + '.json'), '{"format":2}');
  const fs = createRequire(import.meta.url)('node:fs/promises'), original = fs.open, opened = new Set();
  fs.open = async (path, ...args) => {
    if (dirname(String(path)) === directory) opened.add(String(path));
    return original(path, ...args);
  }; syncBuiltinESMExports();
  try {
    assert.equal(studyFolderRecordLimit, 32);
    assert.equal(await inspectStudyFolder(root), 'unknown');
    assert.equal(opened.size, 32);
    // Every possible first record is decisive, independently of filesystem enumeration order.
    for (const path of opened) await writeFile(path, '{"format":1}');
    opened.clear();
    assert.equal(await inspectStudyFolder(root, 'changed-binding'), 'older');
    assert.ok(opened.size <= 2);
  } finally { fs.open = original; syncBuiltinESMExports(); }
});

test('retired-record judgement is shared until one minute, stays older, and separates workspace bindings', async t => {
  const parent = await temporaryDirectory(t, 'sek-record-cache-'), root = join(parent, 'study'), directory = join(root, '_system/own-work/created');
  await mkdir(directory, { recursive: true });
  const path = join(directory, randomUUID() + '.json');
  await writeFile(path, '{"format":2}');
  const fs = createRequire(import.meta.url)('node:fs/promises'), original = fs.open, clock = Date.now;
  let opens = 0, now = clock();
  fs.open = async (name, ...args) => { if (String(name) === path) opens++; return original(name, ...args); };
  Date.now = () => now; syncBuiltinESMExports();
  try {
    assert.equal(await inspectStudyFolder(root, 'first'), 'current');
    const first = opens; assert.ok(first > 0);
    assert.equal(await inspectStudyFolder(root, 'first'), 'current'); assert.equal(opens, first);
    await writeFile(path, '{"format":1}');
    now += 59_000;
    assert.equal(await inspectStudyFolder(root, 'first'), 'current'); assert.equal(opens, first);
    now += 2_000;
    assert.equal(await inspectStudyFolder(root, 'first'), 'older'); assert.ok(opens > first);
    const older = opens;
    await writeFile(path, '{"format":2}'); now += 61_000;
    assert.equal(await inspectStudyFolder(root, 'first'), 'older'); assert.equal(opens, older);
    assert.equal(await inspectStudyFolder(root, 'second'), 'current'); assert.ok(opens > older);
    await rename(root, join(parent, 'previous'));
    await mkdir(directory, { recursive: true }); await writeFile(path, '{"format":1}');
    assert.equal(await inspectStudyFolder(root, 'second'), 'older');
  } finally { fs.open = original; Date.now = clock; syncBuiltinESMExports(); }
});

test('an unknown history hint neither refuses a valid save nor admits one past an identity refusal', async t => {
  const f = await logFixture(t); await f.initialise();
  const fs = createRequire(import.meta.url)('node:fs/promises'), original = fs.lstat;
  let refuseIdentity = false, hints = 0;
  fs.lstat = async (path, ...args) => {
    const stat = await original(path, ...args);
    const hint = String(path) === f.root && new Error().stack.includes('/dist/older-study-folder.js:');
    if (hint) hints++;
    return String(path) === f.root && (hint || refuseIdentity) ? new Proxy(stat, {
      get: (target, key) => key === 'ino' ? typeof stat.ino === 'bigint' ? 0n : 0 : Reflect.get(target, key),
    }) : stat;
  }; syncBuiltinESMExports();
  try {
    const described = await f.call('own_work_describe');
    assert.equal(described.capabilities.create, true); assert.ok(hints > 0);
    const request = { operationId: randomUUID(), title: 'Fabricated permitted save', text: 'Constructed text.\n' };
    assert.equal((await f.call('own_work_create', request)).state, 'confirmed');
    refuseIdentity = true;
    const refused = await f.call('own_work_create', { ...request, operationId: randomUUID(), title: 'Fabricated refused save' });
    assert.equal(refused.code, 'DRIVE_UNSUPPORTED'); assert.equal(refused.effect, 'none');
    await assert.rejects(stat(join(f.root, 'Eget material/Fabricated refused save.md')), { code: 'ENOENT' });
  } finally { fs.lstat = original; syncBuiltinESMExports(); }
});

for (const language of ['sv', 'en']) for (const kind of ['creation', 'refusal', 'conflict', 'material']) {
  test(`real stdio names retired ${kind} records and proposes a fresh sibling in ${language}`, async t => {
    const f = await setupStdio(t), made = await f.initialise();
    const operationId = randomUUID();
    const saved = await f.call('own_work_create', { operationId, title: 'Fabricated retained work', text: 'Constructed retained text.\n' });
    const importId = randomUUID();
    if (kind === 'material') assert.equal((await f.call('material_add_sek', { operationId: importId,
      under: workspaceReadRef('Osorterat'), name: 'Fabricated.txt', mediaType: 'text/plain', content: Buffer.from('Fabricated import.').toString('base64') })).ok, true);
    await f.client.close();
    const creation = join(f.root, '_system/own-work/created', operationId + '.json');
    if (kind === 'creation') {
      const current = JSON.parse(await readFile(creation));
      const old = Object.fromEntries(['state', 'operationId', 'actor', 'requestDigest', 'target', 'name', 'revision'].map(key => [key, current[key]]));
      old.bytes = (await readFile(join(f.root, saved.folder, saved.name))).toString('base64');
      await writeFile(creation, JSON.stringify(old));
    } else if (kind === 'material') {
      const path = join(f.root, '_system/own-work/material', importId + '.json');
      const { caller, ...old } = JSON.parse(await readFile(path));
      await writeFile(path, JSON.stringify({ ...old, format: 1 }));
    } else {
      const id = randomUUID(), common = { state: kind === 'refusal' ? 'refused' : 'conflict', operationId: id,
        target: saved.target, actor: 'learner', requestDigest: 'a'.repeat(64) };
      await writeFile(join(f.root, '_system/own-work/journal', id + '.json'), JSON.stringify(kind === 'refusal'
        ? { ...common, code: 'INVALID_BLOCK_TEXT', effect: 'none' }
        : { ...common, beforeRevision: saved.revision, proposedRevision: 'b'.repeat(64) }));
    }
    await mkdir(join(f.parent, 'study 2'));
    const before = await snapshot(f.root), peer = await f.connect(language);
    const observer = await f.connect(language, { route: 'shell', env: await credentialEnvironment(t) });
    const describe = await observer.call('describe_workspace_sek');
    assert.deepEqual(describe.personTexts.olderStudyFolder, olderStudyFolder);
    for (const language of ['sv', 'en']) assert.ok(describe.dataLocationText[language].includes(olderStudyFolderLoggingNotice[language]));
    assert.doesNotMatch(describe.dataLocationText.sv, /alla anrop loggas i studiemappens/);
    assert.doesNotMatch(describe.dataLocationText.en, /all calls are logged in the study folder/);
    assert.equal(describe.personView.firstSentence, '/personTexts/olderStudyFolder');
    assert.equal(describe.actions.some(action => action.tool === 'own_work_create'), false);
    const start = await peer.call('sekundanten_start');
    assert.equal(peer.client.getServerVersion().version, version);
    assert.equal(start.say[1], `Version ${version}.`);
    assert.ok(start.say.includes(olderStudyFolder[language]));
    assert.doesNotMatch(start.instructions, /setup is complete/);
    assert.equal(start.tools.init_workspace_sek, 'available'); assert.equal(start.tools.own_work, 'unavailable');
    const own = await peer.call('own_work_describe');
    assert.deepEqual(own.personTexts, olderStudyFolder);
    assert.equal(own.message, olderStudyFolder[language]);
    assert.equal(own.capabilities.create, false); assert.equal(own.capabilities.commit, false); assert.equal(own.capabilities.read, true);
    assert.equal(methodReply(await peer.client.callTool({ name: 'support_discover', arguments: {} })).ok, true);
    assert.deepEqual(await snapshot(f.root), before, 'warnings and method delivery must not append into the old folder');
    const old = await peer.call('init_workspace_sek', { location: f.root });
    assert.equal(old.ok, false); assert.deepEqual(old.personTexts, olderStudyFolder);
    const proposal = await peer.call('init_workspace_sek');
    for (const language of ['sv', 'en']) {
      assert.ok(proposal.personTexts[language].startsWith(olderStudyFolder[language]));
      assert.ok(proposal.personTexts[language].endsWith(needsConfirmation[language]));
    }
    assert.equal(proposal.message, proposal.personTexts[language]);
    assert.equal(proposal.proposal.path, join(f.parent, 'study 3'));
    assert.equal(dirname(proposal.proposal.path), dirname(f.root));
    assert.ok(proposal.confirmation.token);
    await assert.rejects(stat(proposal.proposal.path), { code: 'ENOENT' });
    assert.equal((await peer.call('init_workspace_sek', { location: proposal.proposal.path, confirm: true })).ok, false);
    assert.equal((await peer.call('init_workspace_sek', { location: proposal.proposal.path, confirm: false })).ok, false);
    const next = language === 'sv' ? proposal.proposal.path : join(f.parent, 'Chosen study');
    const asked = await peer.call('init_workspace_sek', { location: next });
    const fresh = await peer.call('init_workspace_sek', { location: next, confirm: asked.confirmation.token });
    assert.equal(fresh.ok, true); assert.notEqual(fresh.workspace.ref, made.workspace.ref);
    await peer.client.close();
    assert.deepEqual(await snapshot(f.root), before, 'even confirming another folder must preserve every old byte');
  });
}

for (const language of ['sv', 'en']) test(`an explicit completed older target outside the current parent is explained without changes in ${language}`, async t => {
  const f = await setupStdio(t); await f.initialise();
  const id = randomUUID(), saved = await f.call('own_work_create', { operationId: id, title: 'Fabricated old work', text: 'Constructed old text.\n' });
  await f.client.close();
  const path = join(f.root, '_system/own-work/created', id + '.json');
  const current = JSON.parse(await readFile(path));
  const old = Object.fromEntries(['state', 'operationId', 'actor', 'requestDigest', 'target', 'name', 'revision'].map(key => [key, current[key]]));
  old.bytes = (await readFile(join(f.root, saved.folder, saved.name))).toString('base64');
  await writeFile(path, JSON.stringify(old));
  const permitted = join(f.parent, 'other-parent'); await mkdir(permitted);
  const before = await snapshot(f.root), state = await snapshot(f.state);
  const peer = await f.connect(language, { workspaceParent: permitted });
  const reply = await peer.call('init_workspace_sek', { location: f.root });
  assert.equal(reply.ok, false); assert.equal(reply.code, 'UNREADABLE_OPERATION');
  assert.deepEqual(reply.personTexts, olderStudyFolder); assert.equal(reply.message, olderStudyFolder[language]);
  assert.deepEqual(await snapshot(f.root), before); assert.deepEqual(await snapshot(f.state), state);
  assert.equal((await stat(permitted)).isDirectory(), true);
});
