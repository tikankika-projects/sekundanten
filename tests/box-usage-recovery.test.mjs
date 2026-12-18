import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readdir, readFile, mkdir, writeFile, lstat, link } from 'node:fs/promises';
import { join } from 'node:path';
import { temporaryDirectory } from './helpers.mjs';
import { BoxUsageRecovery } from '../dist/box-usage-recovery.js';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openUsageLog } from '../dist/vendor/usage-log/src/usage-log.js';
import { boxUsageLogSettings } from '../dist/usage-log-settings.js';
import { publicationName, publicationTemporary } from '../dist/publication-temporary.js';
import { randomUUID } from 'node:crypto';

async function retainedRows(parent) {
  const values = [];
  for (const entry of await readdir(parent, { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; })) {
    const path = join(parent, entry.name);
    if (entry.isDirectory()) values.push(...await retainedRows(path));
    else if (/^usage-.*\.jsonl$/.test(entry.name)) values.push(...(await readFile(path, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse));
  }
  return values;
}

test('a crash after linking the removal request recovers its exact publication and removes retained rows', async t => {
  const root = await temporaryDirectory(t, 'box-publish-'), state = join(root, 'state'), parent = join(root, 'usage');
  await mkdir(state, { mode: 0o700 }); await mkdir(parent, { mode: 0o700 });
  const recovery = new BoxUsageRecovery(state, async () => {});
  const settings = boxUsageLogSettings({ version: '0.0.0', stateDirectory: state, logDirectory: parent,
    serviceMode: 'developer', check: async () => {}, permission: () => recovery.permission() });
  const seed = await openUsageLog(settings), session = seed.session('client', 'unknown');
  const facts = { tool: 'workspace_tree_sek', outcome: 'ok', code: 'OK', durationMs: 1, resultBytes: 1 };
  await session.admit(true); await session.settle(facts, [], true);
  await session.admit(true); await session.settle(facts, [], true);
  await session.close('closed'); await seed.shutdown(2000);
  assert.ok((await retainedRows(parent)).length > 0);
  const module = fileURLToPath(new URL('../dist/box-usage-recovery.js', import.meta.url));
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    import { basename } from 'node:path';
    const original = fs.link;
    fs.link = async (...args) => {
      await original(...args);
      if (basename(args[1]) === 'box-usage-removal.json') {
        setInterval(() => {}, 1000);
        process.send('linked'); await new Promise(() => {});
      }
    };
    syncBuiltinESMExports();
    const { BoxUsageRecovery } = await import(${JSON.stringify(module)});
    await new BoxUsageRecovery(process.argv[1], async () => {}).stop({ stopLog: async () => { process.exit(2); } });
  `, state], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  t.after(() => child.kill('SIGKILL'));
  await new Promise((resolve, reject) => { child.once('message', resolve); child.once('error', reject); child.once('exit', () => reject(Error('Fixture ended before linking request'))); });
  child.kill('SIGKILL');
  const signal = await new Promise(resolve => child.once('exit', (_code, signal) => resolve(signal)));
  assert.equal(signal, 'SIGKILL');
  const request = join(state, 'box-usage-removal.json');
  assert.equal((await lstat(request)).nlink, 2);
  assert.equal(await recovery.permission(), 'pending');
  assert.equal((await lstat(request)).nlink, 2, 'permission reads do not repair a publication');
  const resumed = await openUsageLog(settings);
  t.after(() => resumed.shutdown(2000));
  assert.equal(await recovery.beforeCall(resumed.session('client', 'unknown')), true, 'a later connection retries the real removal');
  assert.deepEqual(await retainedRows(parent), []);
  await assert.rejects(lstat(request), { code: 'ENOENT' });
  assert.ok(!(await readdir(state)).some(name => publicationTemporary(name, 'box-usage-removal.json')));
});

for (const name of ['unrelated-link', 'wrong-destination', 'wrong-content', 'shared-mode', 'extra-link']) test(`removal recovery refuses ${name} hard links`, async t => {
  if (name === 'shared-mode' && process.platform === 'win32') { t.skip('POSIX mode fixture; Windows uses the private allocation ACLs'); return; }
  const state = await temporaryDirectory(t, 'box-links-'), request = join(state, 'box-usage-removal.json');
  await writeFile(request, name === 'wrong-content' ? 'Other fabricated content\n' : '{"format":1,"action":"stop"}\n', { mode: name === 'shared-mode' ? 0o644 : 0o600 });
  const temporary = name === 'unrelated-link' ? 'unrelated' : publicationName(name === 'wrong-destination' ? 'another.json' : 'box-usage-removal.json', randomUUID());
  await link(request, join(state, temporary));
  if (name === 'extra-link') await link(request, join(state, 'unrelated'));
  let called = false;
  const recovery = new BoxUsageRecovery(state, async () => {});
  assert.equal(await recovery.beforeCall({ stopLog: async () => { called = true; return { status: 'continued', persisted: true, removed: true, blocks: [] }; } }), false);
  assert.equal(called, false); assert.equal((await lstat(request)).nlink, name === 'extra-link' ? 3 : 2);
});

test('a process crash retains the removal request and releases the recovery lock', async t => {
  const state = await temporaryDirectory(t, 'box-no-');
  const module = fileURLToPath(new URL('../dist/box-usage-recovery.js', import.meta.url));
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { BoxUsageRecovery } from ${JSON.stringify(module)};
    await new BoxUsageRecovery(process.argv[1], async () => {}).stop({ stopLog: async () => {
      process.send('retained'); await new Promise(() => {});
    } });
  `, state], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  t.after(() => child.kill('SIGKILL'));
  await new Promise((resolve, reject) => { child.once('message', resolve); child.once('error', reject); child.once('exit', () => reject(Error('Fixture ended before retaining request'))); });
  child.kill('SIGKILL'); await new Promise(resolve => child.once('exit', resolve));
  const recovery = new BoxUsageRecovery(state, async () => {});
  assert.equal(await recovery.permission(), 'pending');
  assert.equal(await recovery.beforeCall({ stopLog: async () => ({ status: 'continued', persisted: true, removed: true, blocks: [] }) }), true);
  assert.equal(await recovery.permission(), 'confirmed');
});

test('a no is retained before stopping and retried before later work', async t => {
  const state = await temporaryDirectory(t, 'box-no-');
  let removed = false, calls = 0;
  const session = { stopLog: async () => {
    calls++;
    assert.ok((await readdir(state)).includes('box-usage-removal.json'));
    return { status: 'continued', persisted: true, removed, blocks: [] };
  } };
  const recovery = new BoxUsageRecovery(state, async () => {});
  assert.equal((await recovery.stop(session)).removed, false);
  assert.equal(await recovery.beforeCall(session), false);
  removed = true;
  assert.equal(await recovery.beforeCall(session), true);
  assert.equal(calls, 3);
  assert.ok(!(await readdir(state)).includes('box-usage-removal.json'));
});
test('failure to retain a no is reported and leaves this instance off', async t => {
  const state = await temporaryDirectory(t, 'box-no-');
  await mkdir(join(state, 'box-usage-removal.json'));
  let stopped = 0;
  const recovery = new BoxUsageRecovery(state, async () => {});
  const result = await recovery.stop({ stopLog: async () => { stopped++; return { status: 'continued', persisted: false, removed: false, blocks: [] }; } });
  assert.equal(result.requested, false); assert.equal(stopped, 1);
  assert.equal(await recovery.permission(), 'pending');
});
test('concurrent retries and a newer no serialise without clearing an uncompleted request', async t => {
  const state = await temporaryDirectory(t, 'box-no-');
  const a = new BoxUsageRecovery(state, async () => {}), b = new BoxUsageRecovery(state, async () => {});
  const entered = Promise.withResolvers(), held = Promise.withResolvers();
  const first = a.stop({ stopLog: async () => { entered.resolve(); await held.promise; return { status: 'continued', persisted: true, removed: true, blocks: [] }; } });
  await entered.promise;
  const second = b.stop({ stopLog: async () => ({ status: 'continued', persisted: true, removed: false, blocks: [] }) });
  held.resolve(); await first; await second;
  assert.equal(await a.permission(), 'pending');
  assert.deepEqual(JSON.parse(await readFile(join(state, 'box-usage-removal.json'), 'utf8')), { format: 1, action: 'stop' });
});
test('ordinary-mode recovery attempts explicit removal without asking or expiring rows', async t => {
  const state = await temporaryDirectory(t, 'box-no-');
  await writeFile(join(state, 'box-usage-removal.json'), '{"format":1,"action":"stop"}\n', { mode: 0o600 });
  const recovery = new BoxUsageRecovery(state, async () => {});
  let calls = 0;
  assert.equal(await recovery.beforeCall({ stopLog: async () => { calls++; return { status: 'already', removed: true, blocks: [] }; } }), false);
  assert.equal(calls, 1, 'an unconfirmed off choice cannot clear the request');
  assert.equal(await recovery.permission(), 'pending');
});
