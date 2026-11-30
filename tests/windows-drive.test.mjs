import { cleanupAfterTest } from './helpers.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { openRegular, sameIdentity, supportedIdentity, supportedLocation, verifyRegular } from '../dist/platform.js';
import { driveUnsupported, saveOutcomeUnknown } from '../dist/person-texts.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { ContextInit } from '../dist/init-context.js';
import { CourseInit } from '../dist/init-course.js';
import { Workspace } from '../dist/workspace.js';
import { WorkspaceRead, workspaceReadRef } from '../dist/workspace-read.js';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { loadCatalogue } from '../dist/catalogue.js';
import { Diagnostics } from '../dist/diagnostics.js';
import { createServer } from '../dist/server.js';
import { checkoutDiagnostics, snapshot, temporaryDirectory } from './helpers.mjs';

const fs = createRequire(import.meta.url)('node:fs/promises');
async function zeroAt(path, action) {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform'), inspect = fs.lstat;
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
  fs.lstat = async (name, ...args) => {
    const stat = await inspect(name, ...args);
    return String(name) === path ? new Proxy(stat, { get: (target, key) => key === 'ino' ? (typeof stat.ino === 'bigint' ? 0n : 0) : Reflect.get(target, key) }) : stat;
  };
  syncBuiltinESMExports();
  try { return await action(); }
  finally { fs.lstat = inspect; syncBuiltinESMExports(); Object.defineProperty(process, 'platform', platform); }
}
function refusal(reply) {
  assert.equal(reply.ok, false, JSON.stringify(reply));
  assert.equal(reply.code, 'DRIVE_UNSUPPORTED');
  assert.equal(reply.message, driveUnsupported.sv);
}
test('zero identities never match, and the refusal has the exact family texts', async () => {
  for (const ino of [0, 0n]) {
    assert.equal(sameIdentity({ dev: 1, ino }, { dev: 1, ino }), false);
    assert.throws(() => supportedIdentity({ dev: 1, ino }), { code: 'DRIVE_UNSUPPORTED', message: driveUnsupported.sv });
  }
  assert.equal(driveUnsupported.sv, 'Den här typen av enhet stöds inte. Välj en mapp på datorns egen disk.');
  assert.equal(driveUnsupported.en, "This kind of drive is not supported. Choose a folder on the computer's own disk.");
});
test('unknown credential-file identity is refused before opening, and held identity is checked too', async () => {
  const identity = { dev: 1n, ino: 0n };
  await assert.rejects(openRegular('Fabricated credential', false, false, { platform: 'win32', inspect: async () => identity,
    opener: async () => assert.fail('An unknown credential identity must not be opened') }), { code: 'DRIVE_UNSUPPORTED' });
  await assert.rejects(verifyRegular('Fabricated credential', { stat: async () => identity }, async () => ({ dev: 1n, ino: 2n }), 'win32'), { code: 'DRIVE_UNSUPPORTED' });
});
test('a missing state location checks the volume of its nearest existing parent', async () => {
  const seen = [];
  await assert.rejects(supportedLocation('/Fabricated/new/state', 'win32', async path => {
    seen.push(path); if (path !== '/Fabricated') throw Object.assign(new Error('Fabricated missing directory'), { code: 'ENOENT' });
    return { dev: 1n, ino: 0n };
  }), { code: 'DRIVE_UNSUPPORTED' });
  assert.deepEqual(seen, ['/Fabricated/new/state', '/Fabricated/new', '/Fabricated']);
});
test('Windows setup refuses unknown workspace, state directory and remembered-root file identities', async t => {
  const parent = await temporaryDirectory(t, 'sek-drive-'), allowed = join(parent, 'allowed'), state = join(parent, 'state');
  await mkdir(allowed); await mkdir(state);
  const init = await WorkspaceInit.configure(process.cwd(), allowed, 'fixture', { stateDir: state });
  const root = join(allowed, 'Fabricated'); await mkdir(root);
  for (const path of [allowed, root, state]) await zeroAt(path, async () => {
    const before = await fs.readdir(root);
    refusal(await init.run({ location: root }, { askHost: async () => assert.fail('No question on an unsupported drive') }));
    assert.deepEqual(await fs.readdir(root), before);
  });
  await fs.writeFile(join(state, 'allowed-root'), allowed);
  const remembered = await WorkspaceInit.configure(process.cwd(), undefined, 'fixture', { stateDir: state });
  await zeroAt(join(state, 'allowed-root'), async () => {
    refusal(await remembered.run({ location: root }));
    refusal(await remembered.readPointer());
    refusal(await remembered.describe(root));
  });
});
test('Windows workspace checks, read replies, own-work and setup steps retain DRIVE_UNSUPPORTED', async t => {
  const parent = await temporaryDirectory(t, 'sek-drive-bound-'), allowed = join(parent, 'allowed'); await mkdir(allowed);
  const init = await WorkspaceInit.configure(process.cwd(), allowed, 'fixture', { stateDir: join(parent, 'state') });
  const root = join(allowed, 'Fabricated'), made = await init.run({ location: root }, { askHost: async () => 'accept' });
  assert.equal(made.ok, true);
  const workspace = await Workspace.configure(allowed, init.config.layout, path => init.describe(path));
  await workspace.bind(root, made.workspace.ref);
  const context = await ContextInit.configure(process.cwd(), init.config, 'fabricated-release');
  const course = await CourseInit.configure(process.cwd(), init.config);
  const reader = new WorkspaceRead('fabricated', async () => ({ path: root, ref: made.workspace.ref }));
  await zeroAt(root, async () => {
    await assert.rejects(Workspace.configure(root, init.config.layout, path => init.describe(path)), { code: 'DRIVE_UNSUPPORTED' });
    const checked = await workspace.check(); assert.equal(checked.code, 'DRIVE_UNSUPPORTED'); assert.equal(checked.message, driveUnsupported.sv);
    refusal(await reader.tree({}));
    refusal(await reader.read({ ref: workspaceReadRef('Fabricated.txt') }));
    await assert.rejects(OwnWorkStore.connectFolder(root, 'Eget material', made.workspace.ref), { code: 'DRIVE_UNSUPPORTED' });
    for (const runner of [context, course]) refusal(await runner.run(root,
      { workspaceRef: made.workspace.ref, operationId: 'b88f11d5-e84d-58e5-ae70-d4c1be78023b', ...(runner === course ? { name: 'Fabricated' } : {}) },
      async () => assert.fail('No question on an unsupported drive')));
  });
  await zeroAt(init.config.stateDir, async () => {
    const pointer = await init.readPointer(); refusal(pointer);
    workspace.setDriveUnsupported(!pointer.ok && pointer.code === 'DRIVE_UNSUPPORTED');
    assert.equal((await workspace.check()).code, 'DRIVE_UNSUPPORTED');
    await assert.rejects(workspace.readBinding(), { code: 'DRIVE_UNSUPPORTED' });
    workspace.setDriveUnsupported(false);
  });
});

for (const source of ['pointer refresh', 'bound root', 'bound marker']) test(`MCP handlers retain an unsupported-drive refusal from ${source}`, async t => {
  const parent = await temporaryDirectory(t, 'sek-drive-handlers-'), allowed = join(parent, 'allowed');
  await mkdir(allowed);
  const init = await WorkspaceInit.configure(process.cwd(), allowed, 'fixture', { stateDir: join(parent, 'state') });
  const root = join(allowed, 'Fabricated'), made = await init.run({ location: root }, { askHost: async () => 'accept' });
  assert.equal(made.ok, true);
  const check = await zeroAt(join(parent, 'Unused'), async () => {
    const check = await Workspace.configure(allowed, init.config.layout, path => init.describe(path));
    await check.bind(root, made.workspace.ref);
    assert.equal((await check.check()).binding, 'bound');
    return check;
  });
  const context = await ContextInit.configure(process.cwd(), init.config, 'fabricated-release');
  const courses = await CourseInit.configure(process.cwd(), init.config);
  let refreshed = 0;
  const refresh = source === 'pointer refresh' ? async () => {
    const pointer = await init.readPointer();
    refusal(pointer);
    check.setDriveUnsupported(pointer.code === 'DRIVE_UNSUPPORTED');
    check.unbind();
    refreshed++;
  } : undefined;
  const diagnosticsPath = await checkoutDiagnostics(t, 'drive-handlers');
  const server = createServer(await loadCatalogue('method-manifest.json'), new Diagnostics(diagnosticsPath),
    { name: 'sekundanten', version: 'fixture', build: 'a'.repeat(64) }, { workspace: { check, init, context, courses, refresh } });
  const sdk = new Client({ name: 'fabricated-drive-handlers', version: 'fixture' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport); await sdk.connect(clientTransport);
  cleanupAfterTest(t, () => server.close(), 'close');
  cleanupAfterTest(t, () => sdk.close(), 'close');
  const operationId = randomUUID(), target = { serviceId: 'sekundanten', workspaceId: made.workspace.ref, objectId: randomUUID() };
  const calls = [
    ['init_context_sek', { workspaceRef: made.workspace.ref, operationId }],
    ['init_course', { workspaceRef: made.workspace.ref, operationId, name: 'Fabricated' }],
    ['own_work_describe', {}], ['own_work_list', { workspaceId: made.workspace.ref }], ['own_work_read', { target }],
    ['own_work_create', { operationId, title: 'Fabricated', text: 'Fabricated content.' }],
    ['own_work_commit', { target, operationId, expectedRevision: 'a'.repeat(64), changes: { properties: { set: { title: 'Fabricated' } } } }],
    ['own_work_operation_read', { target, operationId }], ['own_work_operation_recover', { target, operationId }],
    ['material_add_sek', { operationId, under: workspaceReadRef('Eget material'), name: 'Fabricated.txt', mediaType: 'text/plain',
      content: Buffer.from('Fabricated import.').toString('base64') }],
    ['operation_lookup_sek', { operationId }],
  ];
  const creations = await OwnWorkStore.connectFolder(root, 'Eget material', made.workspace.ref);
  await creations.create({ operationId, title: 'Saved note', text: 'Fabricated saved text.' }, 'learner');
  const before = await snapshot(root);
  await zeroAt(source === 'bound marker' ? join(root, '.sekundanten.json') : root, async () => {
    await supportedLocation(allowed); await supportedLocation(init.config.stateDir);
    for (const [name, args] of calls) await t.test(name, async () => {
      const reply = await sdk.callTool({ name, arguments: args });
      assert.equal(reply.isError, true);
      if (name === 'operation_lookup_sek') {
        assert.equal(reply.structuredContent.code, 'UNKNOWN');
        assert.equal(reply.structuredContent.effect, 'unknown');
        assert.equal(reply.structuredContent.reason.code, 'DRIVE_UNSUPPORTED');
        assert.deepEqual(reply.structuredContent.personTexts, saveOutcomeUnknown);
        assert.deepEqual(reply.structuredContent.actions[0].args, { operationId });
      } else {
        refusal(reply.structuredContent);
        assert.equal(reply.structuredContent.effect, 'none');
      }
      assert.equal(JSON.stringify(reply.structuredContent).includes(parent), false);
    });
    await server.close();
  });
  // Historical lookup checks import ownership and creation evidence after the initial import refusal.
  if (source === 'pointer refresh') assert.equal(refreshed, calls.length + 2);
  await server.close();
  assert.deepEqual(await snapshot(root), before);
});
