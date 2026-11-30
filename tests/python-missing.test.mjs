import { workspaceReadRef } from '../dist/workspace-read.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { OwnWorkError } from '../dist/own-work-document.js';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { acquireLock, discoverInterpreter, PythonNotFoundError, PythonStartingSlowlyError } from '../dist/python-lock.js';
import { heldDirectoryUnavailable } from '../dist/platform.js';
import { heldFolderUnavailable, refusalTexts, pythonStartingSlowly } from '../dist/person-texts.js';
import { logFixture } from './log-fixture.mjs';

const missingTexts = {
  sv: 'Sparandet kräver Python 3 på den här datorn, och det hittades inte. Inget har sparats. Installera Python 3 från python.org och starta om Sekundanten, så går det att spara. Läsa och arbeta i chatten går bra under tiden.',
  en: 'Saving needs Python 3 on this computer, and it was not found. Nothing has been saved. Install Python 3 from python.org and restart Sekundanten to save. Reading and working in the chat still work meanwhile.',
};
const unavailableTexts = {
  sv: 'Inget har sparats och det går inte att spara just nu.',
  en: 'Nothing has been saved and saving is unavailable just now.',
};

async function routes(t) {
  const f = await logFixture(t);
  assert.equal((await f.initialise()).ok, true);
  const saved = await f.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated note', text: 'Fabricated original.\n' });
  assert.equal(saved.state, 'confirmed');
  const start = await f.call('sekundanten_start');
  const inbox = { addTarget: workspaceReadRef(f.init.config.layout.inbox) };
  const document = join(f.root, 'Eget material', saved.name), original = await readFile(document);
  const pending = { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
    changes: { properties: { set: { title: 'Fabricated pending recovery' } } } };
  const interrupted = await OwnWorkStore.connectFolder(f.root, 'Eget material', start.workspaceRef, phase => { if (phase === 'after_prepared') throw Error('Fabricated interruption'); });
  await assert.rejects(interrupted.commit(pending, 'learner'), { effect: 'unknown' });
  const requests = [
    ['own_work_create', { operationId: randomUUID(), title: 'Fabricated second note', text: 'Fabricated unsaved.\n' }],
    ['own_work_commit', { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
      changes: { properties: { set: { title: 'Fabricated changed title' } } } }],
    ['own_work_operation_recover', { target: saved.target, operationId: pending.operationId }],
    ['material_add_sek', { operationId: randomUUID(), under: inbox.addTarget, name: 'Fabricated.txt',
      content: Buffer.from('Fabricated import.\n').toString('base64'), mediaType: 'text/plain' }],
  ];
  return { ...f, requests, unseenRecovery: { target: saved.target, operationId: randomUUID() }, async unchanged() {
    assert.deepEqual(await readFile(document), original);
    assert.deepEqual(await readdir(join(f.root, 'Eget material')), [saved.name]);
    assert.deepEqual(await readdir(join(f.root, 'Osorterat')), []);
    assert.equal((await f.call('own_work_read', { target: saved.target })).ok, true);
  } };
}

for (const platform of ['linux', 'win32']) test(`legacy ${platform} Python helper keeps its fixed missing-interpreter text through every saving route`, async t => {
  const f = await routes(t);
  const override = platform === 'win32'
    ? 'C:\\Users\\fabricated\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe'
    : join(f.allowed, 'fabricated-missing-python');
  const previous = process.env.SEKUNDANTEN_PYTHON;
  process.env.SEKUNDANTEN_PYTHON = override;
  t.after(() => { if (previous === undefined) delete process.env.SEKUNDANTEN_PYTHON; else process.env.SEKUNDANTEN_PYTHON = previous; });
  // Keep the host filesystem native; only interpreter selection uses the simulated platform.
  t.mock.method(OwnWorkStore.prototype, 'lock', () => acquireLock(resolve('dist/own-work-lock.py'), join(f.root, 'unused.lock'), { platform,
    spawnProcess: () => { assert.fail('A missing executable or Store alias must not be launched'); } }));
  for (const [tool, args] of f.requests) {
    const reply = await f.call(tool, args);
    assert.equal(reply.ok, false, tool);
    assert.equal(tool === 'material_add_sek' ? reply.reason.code : reply.code, 'WRITER_UNAVAILABLE', tool);
    assert.equal(reply.effect, 'none', tool);
    assert.equal(reply.message, missingTexts.sv, tool);
    assert.deepEqual(reply.personTexts, missingTexts, tool);
    assert.equal(JSON.stringify(reply).includes(override), false, tool);
  }
  await f.unchanged();
});

test('generic writer refusal gives a fixed sentence without claiming Python is missing', async t => {
  const f = await routes(t);
  t.mock.method(OwnWorkStore.prototype, 'lock', async () => { throw new OwnWorkError('WRITER_UNAVAILABLE'); });
  for (const [tool, args] of f.requests) {
    const reply = await f.call(tool, args);
    assert.equal(reply.effect, 'none', tool);
    assert.equal(reply.message, unavailableTexts.sv, tool);
    assert.deepEqual(reply.personTexts, unavailableTexts, tool);
  }
  await f.unchanged();
});

test('slow-start advice survives every saving route without changing her files', async t => {
  const f = await routes(t);
  t.mock.method(OwnWorkStore.prototype, 'lock', async () => { throw new PythonStartingSlowlyError(); });
  for (const [tool, args] of f.requests) {
    const reply = await f.call(tool, args);
    assert.equal(reply.ok, false, tool); assert.equal(reply.effect, 'none', tool);
    assert.equal(tool === 'material_add_sek' ? reply.reason.code : reply.code, 'WRITER_UNAVAILABLE', tool);
    assert.deepEqual(reply.personTexts, pythonStartingSlowly, tool);
    assert.doesNotMatch(reply.personTexts.en, /not found|Install Python/);
  }
  await f.unchanged();
});

test('held-directory refusals give bilingual folder advice while unknown effects and copied-message refusals retain their outcomes', async t => {
  const f = await routes(t);
  for (const cause of ['held', 'unknown', 'copied-message']) {
    const held = cause === 'held';
    const error = new OwnWorkError('WRITER_UNAVAILABLE', cause === 'unknown' ? 'unknown' : 'none');
    if (held) error.message = heldDirectoryUnavailable;
    if (cause === 'copied-message') error.message = missingTexts.sv;
    const stub = t.mock.method(OwnWorkStore.prototype, 'lock', async () => { throw error; });
    for (const [tool, args] of f.requests) {
      const reply = await f.call(tool, args);
      assert.equal(reply.code, tool === 'material_add_sek' ? 'UNAVAILABLE' : 'WRITER_UNAVAILABLE', tool);
      const expected = held ? heldFolderUnavailable : refusalTexts[reply.code];
      assert.deepEqual(reply.personTexts, expected, tool);
      assert.equal(reply.message, expected.sv, tool);
      assert.equal(typeof reply.personTexts.sv, 'string', tool); assert.equal(typeof reply.personTexts.en, 'string', tool);
      assert.notDeepEqual(reply.personTexts, missingTexts, tool);
      assert.doesNotMatch(reply.personTexts.en, /Python 3.*not found/, tool);
      if (tool === 'material_add_sek') assert.deepEqual(reply.reason, held
        ? { code: 'WRITER_UNAVAILABLE', message: heldFolderUnavailable.sv } : { code: 'WORKSPACE_BINDING_CHANGED' });
      else {
        assert.equal(reply.effect, error.effect, tool);
        if (held) assert.equal(reply.message, heldFolderUnavailable.sv, tool);
        else { assert.equal(typeof reply.message, 'string', tool); assert.notEqual(reply.message, missingTexts.sv, tool); }
      }
      if(held){assert.deepEqual(reply.personTexts,heldFolderUnavailable,tool);assert.doesNotMatch(JSON.stringify(reply),/procfs/,tool);}
    }
    stub.mock.restore();
  }
});

test('interpreter exhaustion has a distinct internal error and fixed bilingual text', async () => {
  await assert.rejects(discoverInterpreter(Date.now() + 1000, { override: '' }), error => {
    assert.ok(error instanceof PythonNotFoundError);
    assert.equal(error.code, 'WRITER_UNAVAILABLE');
    assert.equal(error.effect, 'none');
    assert.equal(error.message, missingTexts.sv);
    assert.deepEqual(error.personTexts, missingTexts);
    return true;
  });
});


test('unseen recovery refuses before reaching a missing writer', async t => {
  const f = await routes(t);
  t.mock.method(OwnWorkStore.prototype, 'lock', () => assert.fail('An unseen id must not enter the writer'));
  const reply = await f.call('own_work_operation_recover', f.unseenRecovery);
  assert.equal(reply.code, 'NOT_FOUND'); assert.equal(reply.effect, 'none');
  assert.match(reply.personTexts.en, /That save cannot be found/);
  await f.unchanged();
});
