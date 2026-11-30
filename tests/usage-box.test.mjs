import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, readFile, writeFile, readdir, rm, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { usageRowSchema } from '../dist/usage-log.js';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { BoxUsage } from '../dist/usage-box.js';
import { UsageSession, UsageStore } from '../dist/usage-log.js';
import { usageStartNotice } from '../dist/person-texts.js';
import { fixtureCredential } from '../tools/fixture-credential.mjs';
import { fixture, temporaryDirectory, cleanupAfterTest } from './helpers.mjs';

const fabricatedServiceVersion = '0.0.0';

async function rows(parent) {
  const values = [];
  for (const entry of await readdir(parent, { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; })) {
    const path = join(parent, entry.name);
    if (entry.isDirectory()) values.push(...await rows(path));
    else if (entry.name.startsWith('usage-') && entry.name.endsWith('.jsonl')) values.push(...(await readFile(path, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse));
  }
  return values;
}
async function provision(t, enabled = true) {
  const f = await fixture(); cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const outer = await temporaryDirectory(t, 'sek-box-usage-'), state = join(outer, 'state'), parent = join(outer, 'logs');
  const init = await WorkspaceInit.configure(process.cwd(), f.root, fabricatedServiceVersion, { stateDir: state });
  const location = join(f.root, 'Study'), asked = await init.run({ location });
  assert.equal((await init.run({ location, confirm: asked.confirmation.token })).ok, true);
  await writeFile(join(state, 'allowed-root'), f.root, { mode: 0o600 });
  await mkdir(parent, { mode: 0o700 });
  if (enabled) await writeFile(join(state, 'usage-log-provision.json'), JSON.stringify({ format: 1, onePerson: true, logParent: parent }), { mode: 0o600 });
  const credential = await fixtureCredential(outer);
  const directories = [];
  const connect = async route => {
    const directory = join(parent, randomUUID()); directories.push(directory);
    const client = new Client({ name: 'NOVA', version: '1' });
    cleanupAfterTest(t, () => client.close(), 'close');
    await client.connect(new StdioClientTransport({ command: process.execPath, stderr: 'pipe',
      args: ['dist/index.js', '--bundle', f.path, '--mode', 'box', '--route', route, '--connection-mode', 'bridged',
        '--client-label', 'fabricated-box', '--developer-mode', 'true', '--log-dir', directory],
      env: { ...process.env, ...credential, SEKUNDANTEN_STATE_DIR: state } }));
    const call = (name, args = {}) => client.callTool({ name, arguments: args });
    return { client, call, directory };
  };
  return { ...f, outer, state, parent, location, directories, connect };
}

test('box requires the shell notice, stops/removes across routes and restarts, and preserves diagnostics', async t => {
  const f = await provision(t), ai = await f.connect('client'), shell = await f.connect('shell');
  assert.ok(!(await ai.client.listTools()).tools.some(tool => tool.name.startsWith('usage_')));
  for (const text of Object.values(usageStartNotice)) assert.ok(!JSON.stringify(await ai.call('describe_workspace_sek')).includes(text));
  const description = (await shell.call('describe_workspace_sek')).structuredContent;
  assert.match(description.summary.en, /administrator can read/);
  const acknowledgement = description.actions.find(action => action.name === 'usage.notice');
  assert.ok(acknowledgement);
  assert.deepEqual(acknowledgement.inputSchema, (await shell.client.listTools()).tools.find(tool => tool.name === acknowledgement.tool).inputSchema);
  assert.deepEqual(await rows(f.parent), []);
  const invalid = await shell.call(acknowledgement.tool, { token: randomUUID() });
  assert.equal(invalid.structuredContent.code, 'USAGE_CHOICE_EXPIRED');
  assert.deepEqual(await rows(f.parent), []);
  assert.equal((await shell.call(acknowledgement.tool, acknowledgement.args)).structuredContent.ok, true);
  for (const text of Object.values(usageStartNotice)) assert.ok(!JSON.stringify(await ai.call('describe_workspace_sek')).includes(text));
  const current = (await shell.call('describe_workspace_sek')).structuredContent;
  const stop = current.actions.find(action => action.name === 'usage.stop');
  assert.ok(stop); assert.ok(!(current.actions.some(action => action.name === 'usage.notice')));
  let written = [];
  for (let attempt = 0; attempt < 200; attempt++) {
    written = await rows(f.parent);
    if (written.some(row => row.kind === 'call' && row.route === 'client')) break;
    await setTimeout(10);
  }
  assert.ok(written.some(row => row.kind === 'call' && row.route === 'client'));
  for (const row of written) {
    assert.equal(usageRowSchema.safeParse(row).success, true);
    for (const secret of [f.root, f.bundle, f.path, f.outer, f.state, f.parent, f.location, ...f.directories, description.workspace,
      acknowledgement.args.token, stop.args.token].filter(Boolean)) assert.ok(!JSON.stringify(row).includes(secret), secret);
  }
  const other = join(f.outer, 'other-person'); await mkdir(other, { mode: 0o700 });
  const otherFile = join(other, `usage-${randomUUID()}.jsonl`), otherBytes = JSON.stringify(written[0]) + '\n';
  await writeFile(otherFile, otherBytes, { mode: 0o600 });
  const diagnostics = join(shell.directory, `delivery-${randomUUID()}.jsonl`);
  await writeFile(diagnostics, 'Fabricated diagnostics', { mode: 0o600 });
  const refused = await shell.call(stop.tool, stop.args);
  assert.equal(refused.structuredContent.ok, true); assert.equal(refused.content.length, 1);
  assert.match(refused.structuredContent.message, /stoppats|stopped/);
  assert.deepEqual(await rows(f.parent), []);
  assert.equal(await readFile(diagnostics, 'utf8'), 'Fabricated diagnostics');
  assert.equal(await readFile(otherFile, 'utf8'), otherBytes);
  for (const peer of [ai, shell]) {
    const after = await peer.call('describe_workspace_sek');
    assert.equal(after.content.length, 1);
    assert.ok(!after.structuredContent.actions.some(action => action.name.startsWith('usage.')));
    assert.doesNotMatch(after.structuredContent.summary.en, /Developer mode/);
    await peer.client.close();
  }
  assert.deepEqual(await rows(f.parent), []);
  for (const route of ['shell', 'client']) {
    const peer = await f.connect(route), reply = await peer.call('describe_workspace_sek');
    assert.equal(reply.content.length, 1);
    assert.ok(!reply.structuredContent.actions.some(action => action.name.startsWith('usage.')));
    await peer.client.close();
  }
  assert.deepEqual(await rows(f.parent), []);
  assert.equal(JSON.parse(await readFile(join(f.state, 'usage-log-choice.json'), 'utf8')).status, 'refused');
});

test('an unprovisioned box exposes no usage action and writes no person entries', async t => {
  const f = await provision(t, false), peer = await f.connect('shell');
  const reply = await peer.call('describe_workspace_sek');
  assert.ok(!reply.structuredContent.actions.some(action => action.name.startsWith('usage.')));
  assert.equal((await peer.call('usage_notice_acknowledge_sek', { token: randomUUID() })).structuredContent.code, 'USAGE_UNAVAILABLE');
  await peer.client.close(); assert.deepEqual(await rows(f.parent), []);
  await assert.rejects(lstat(join(f.state, 'usage-log-choice.json')), { code: 'ENOENT' });
});

test('a durable no drops queued writes and cannot be reversed by another acknowledgement', async t => {
  const f = await provision(t), directory = join(f.parent, randomUUID());
  const box = new BoxUsage(f.state, directory, async () => {});
  const store = new UsageStore(directory, f.parent, () => box.permitted());
  const session = new UsageSession(store, 'shell', 'NOVA', fabricatedServiceVersion);
  const first = (await box.actions()).find(action => action.name === 'usage.notice');
  assert.equal((await box.choose(false, first.args, store)).ok, true);
  await session.open();
  const queued = Array.from({ length: 30 }, () => session.call('own_work_read', 'ok', 'OK', 1, 1));
  const stop = (await box.actions()).find(action => action.name === 'usage.stop');
  assert.equal((await box.choose(true, stop.args, store)).ok, true);
  await Promise.all(queued);
  assert.deepEqual(await rows(f.parent), []);
  assert.equal((await box.choose(false, first.args, store)).code, 'USAGE_LOG_STOPPED');
  assert.deepEqual(await box.actions(), []);
});

for (const stopFirst of [false, true]) test(`refusal wins at acknowledgement publication (stop first=${stopFirst})`, async t => {
  const f = await provision(t), directory = join(f.parent, randomUUID());
  const acknowledgement = new BoxUsage(f.state, directory, async () => {}), refusal = new BoxUsage(f.state, directory, async () => {});
  const store = new UsageStore(directory, f.parent, () => acknowledgement.permitted());
  const yes = (await acknowledgement.actions()).find(action => action.name === 'usage.notice');
  const no = (await refusal.actions()).find(action => action.name === 'usage.stop');
  const entered = Promise.withResolvers(), resume = Promise.withResolvers(), refused = Promise.withResolvers();
  const write = acknowledgement.write.bind(acknowledgement);
  acknowledgement.write = async status => {
    assert.equal(status, 'confirmed');
    // choose() has completed its final pending-state read and is about to publish exclusively.
    if (!stopFirst) await write(status);
    entered.resolve(); await resume.promise;
    if (stopFirst) await write(status);
  };
  const refuse = refusal.write.bind(refusal);
  refusal.write = async status => { await refuse(status); refused.resolve(); };
  const pending = acknowledgement.choose(false, yes.args, store);
  await entered.promise;
  const stopping = refusal.choose(true, no.args, store);
  await refused.promise;
  assert.equal(await refusal.status(), 'refused');
  resume.resolve();
  const [ack, stop] = await Promise.all([pending, stopping]);
  assert.equal(ack.ok, !stopFirst); assert.equal(stop.ok, true);
  assert.equal(await acknowledgement.status(), 'refused'); assert.deepEqual(await rows(f.parent), []);
});

test('a held usage lock cannot prevent durable refusal and the next choice retries removal', async t => {
  const f = await provision(t), directory = join(f.parent, randomUUID());
  const box = new BoxUsage(f.state, directory, async () => {}), store = new UsageStore(directory, f.parent, () => box.permitted());
  const yes = (await box.actions()).find(action => action.name === 'usage.notice');
  await box.choose(false, yes.args, store);
  await new UsageSession(store, 'shell', 'NOVA', fabricatedServiceVersion).open();
  const no = (await box.actions()).find(action => action.name === 'usage.stop');
  const { promise: entered, resolve: reportEntered } = Promise.withResolvers();
  const { promise: resume, resolve: release } = Promise.withResolvers();
  const held = store.control(async () => { reportEntered(); await resume; });
  await entered;
  try {
    const result = await box.choose(true, no.args, store);
    assert.equal(await box.status(), 'refused');
    assert.equal(result.code, 'USAGE_REMOVAL_UNCONFIRMED');
    assert.match(result.words.en, /stopped.*next/is);
    assert.equal(await store.canRecord(), false);
  } finally { release(); await held; }
  assert.equal((await box.choose(false, yes.args, store)).code, 'USAGE_LOG_STOPPED');
  assert.deepEqual(await rows(f.parent), []);
});

test('stop removes recognised pending files and hard links without touching their targets', async t => {
  const { link } = await import('node:fs/promises');
  const f = await provision(t), directory = join(f.parent, randomUUID());
  const box = new BoxUsage(f.state, directory, async () => {}), store = new UsageStore(directory, f.parent, () => box.permitted());
  const yes = (await box.actions()).find(action => action.name === 'usage.notice');
  await box.choose(false, yes.args, store); await mkdir(directory, { mode: 0o700 });
  const pending = join(directory, `.usage-pending-${randomUUID()}`), target = join(f.outer, 'fabricated-target');
  await writeFile(pending, 'Fabricated pending row', { mode: 0o600 });
  await writeFile(target, 'Fabricated untouched target', { mode: 0o600 });
  await link(target, join(directory, `usage-${randomUUID()}.jsonl`));
  const no = (await box.actions()).find(action => action.name === 'usage.stop');
  assert.equal((await box.choose(true, no.args, store)).ok, true);
  assert.deepEqual(await readdir(directory), []);
  assert.equal(await readFile(target, 'utf8'), 'Fabricated untouched target');
});

test('stop removes a symbolic-link segment without touching its target', async t => {
  const { symlink } = await import('node:fs/promises');
  const f = await provision(t), directory = join(f.parent, randomUUID());
  const box = new BoxUsage(f.state, directory, async () => {}), store = new UsageStore(directory, f.parent, () => box.permitted());
  const yes = (await box.actions()).find(action => action.name === 'usage.notice');
  await box.choose(false, yes.args, store); await mkdir(directory, { mode: 0o700 });
  const target = join(f.outer, 'fabricated-target');
  await writeFile(target, 'Fabricated untouched target', { mode: 0o600 });
  try { await symlink(target, join(directory, `usage-${randomUUID()}.jsonl`)); }
  catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    t.skip('Windows file symlink privilege is unavailable (EPERM); enable Developer Mode or the required privilege');
    return;
  }
  const no = (await box.actions()).find(action => action.name === 'usage.stop');
  assert.equal((await box.choose(true, no.args, store)).ok, true);
  assert.deepEqual(await readdir(directory), []);
  assert.equal(await readFile(target, 'utf8'), 'Fabricated untouched target');
});
