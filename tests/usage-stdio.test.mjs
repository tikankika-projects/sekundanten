import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readdir, readFile, rm, mkdir, writeFile, lstat, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureCredential } from '../tools/fixture-credential.mjs';
import { setTimeout } from 'node:timers/promises';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fixture, temporaryDirectory, cleanupAfterTest } from './helpers.mjs';
import { UsageStore, usageRowSchema } from '../dist/usage-log.js';
import { acquireUsageLock } from '../dist/usage-lock.js';
import { usageLocalDisclosure, usageLocalReminder, usageStartNotice } from '../dist/person-texts.js';
import { testTime } from './time.mjs';

async function usageRows(parent) {
  const result = [];
  for (const entry of await readdir(parent, { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; })) {
    const path = join(parent, entry.name);
    if (entry.isDirectory()) result.push(...await usageRows(path));
    else if (/^usage-.*\.jsonl$/.test(entry.name)) result.push(...(await readFile(path, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; })).trim().split('\n').filter(Boolean).map(JSON.parse));
  }
  return result;
}
async function usageCallSettled(f, matches) {
  const deadline = Date.now() + testTime(15000);
  let recorded = false;
  do {
    recorded = (await f.rows()).some(row => row.kind === 'call' && matches(row));
    if (!recorded) await setTimeout(10);
  } while (!recorded && Date.now() < deadline);
  assert.ok(recorded, 'the call must reach the usage queue after earlier work');
  // A visible row precedes the append's permission recheck and lock release.
  const store = new UsageStore(f.logs, f.logs, async () => true);
  assert.equal(await store.control(async () => true), true);
}
async function configured(t, developer = true, supplied = true, limits, language, uncontended = false, clocked = false) {
  const f = await fixture(); cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const outer = await temporaryDirectory(t, 'sek-usage-live-'), state = join(outer, 'state'), local = join(outer, 'local-app-data');
  await mkdir(local, { mode: 0o700 });
  const logs = supplied ? join(outer, 'logs') : process.platform === 'win32' ? join(local, 'sekundanten', 'logs') : join(state, 'logs'), study = join(f.root, 'Study');
  const credential = await fixtureCredential(outer);
  // Native acquisition can miss 50 ms without another owner under load. These
  // isolated contract checks drain earlier work and acquire immediately. The
  // real-lock stdio test below requires delivery after contention and back-off;
  // the policy unit tests separately use a stub lock.
  const reminderImport = 'data:text/javascript,' + encodeURIComponent(`
    import { UsageStore } from ${JSON.stringify(new URL('../dist/usage-log.js', import.meta.url).href)};
    const original = UsageStore.prototype.reminderControl;
    UsageStore.prototype.reminderControl = async function(work) {
      await this.flush();
      const lock = this.lock;
      this.lock = async (path, options) => options.budgetMs === 50
        ? Object.assign(async () => {}, { verify: async () => {} }) : lock(path, options);
      try { return await original.call(this, work); } finally { this.lock = lock; }
    };
  `);
  const clockFile = join(outer, 'reminder-clock'); let clockOffset = 0;
  if (clocked) await writeFile(clockFile, '0', { mode: 0o600 });
  // Advance this store's clock for reminder retries; lock acquisition keeps
  // its real clock and 50 ms budget.
  const clockImport = 'data:text/javascript,' + encodeURIComponent(`
    import { UsageStore } from ${JSON.stringify(new URL('../dist/usage-log.js', import.meta.url).href)};
    import { readFileSync } from 'node:fs';
    const original = UsageStore.prototype.reminderControl;
    UsageStore.prototype.reminderControl = function(work) {
      this.now = () => Date.now() + Number(readFileSync(${JSON.stringify(clockFile)}, 'utf8'));
      return original.call(this, work);
    };
  `);
  const connect = async (options = {}) => {
    const client = new Client({ name: options.name ?? 'NOVA', version: '1' }, options.language
      ? { capabilities: { experimental: { 'nova-ps-extension': { personLanguage: options.language } } } } : undefined);
    cleanupAfterTest(t, () => client.close(), 'close');
    await client.connect(new StdioClientTransport({ command: process.execPath, stderr: 'pipe',
      args: [...(limits ? ['--import', 'data:text/javascript,' + encodeURIComponent(`import { usageLimits } from ${JSON.stringify(new URL('../dist/usage-log.js', import.meta.url).href)}; Object.assign(usageLimits, ${JSON.stringify(limits)});`)] : []), ...(uncontended ? ['--import', new URL(reminderImport).href] : []), ...(clocked ? ['--import', new URL(clockImport).href] : []), ...(options.preload ? ['--import', new URL(options.preload).href] : []), 'dist/index.js', '--bundle', f.path, '--workspace-parent', f.root, ...(supplied || options.route ? ['--log-dir', logs] : []), ...(developer === 'absent' ? [] : ['--developer-mode', String(developer)]), ...(options.route ? ['--route', options.route, '--client-label', 'fabricated-route'] : [])],
      env: { ...process.env, ...credential, SEKUNDANTEN_STATE_DIR: state, LOCALAPPDATA: local } }));
    const call = async (name, args = {}) => (await client.callTool({ name, arguments: args })).structuredContent;
    return { client, call };
  };
  const peer = await connect({ language });
  return { ...f, state, logs, study, connect, ...peer, rows: () => usageRows(logs),
    advanceReminder: async () => { assert.ok(clocked); clockOffset += 61000; await writeFile(clockFile, String(clockOffset)); } };
}

test('the family start notice keeps the exact Swedish and English wording', () => {
  assert.deepEqual(usageStartNotice, {
    en: 'Developer mode is on: Sekundanten keeps a usage log on this computer, with no content and no file names. Turn it off with the setting Developer mode.',
    sv: 'Utvecklarläget är på: Sekundanten för en användningslogg på den här datorn, utan innehåll och utan filnamn. Stäng av det med inställningen Utvecklarläge.',
  });
});

for (const developer of ['absent', false, true]) test(`real stdio logs only eligible developer connections (${developer})`, async t => {
  const f = await configured(t, developer);
  const start = await f.client.callTool({ name: 'sekundanten_start', arguments: {} });
  assert.equal(start.content.length, 1, 'no separate disclosure before the workspace choice');
  const asked = await f.call('init_workspace_sek', { location: f.study });
  assert.deepEqual(await f.rows(), []);
  const setup = await f.client.callTool({ name: 'init_workspace_sek', arguments: { location: f.study, confirm: asked.confirmation.token } });
  assert.equal(setup.structuredContent.ok, true);
  assert.equal(setup.content.filter(block => block.text === usageStartNotice.sv).length, developer === true ? 1 : 0);
  assert.equal(setup.structuredContent.loggingNotice.en.includes(usageLocalDisclosure.en), developer === true);
  const request = { operationId: randomUUID(), title: 'Fabricated private title', text: 'Fabricated private content.\n' };
  const saved = await f.call('own_work_create', request);
  assert.equal(saved.state, 'confirmed');
  await f.call('own_work_create', request);
  await f.client.close();
  const values = await f.rows();
  if (developer !== true) { assert.deepEqual(values, []); return; }
  for (const row of values) assert.equal(usageRowSchema.safeParse(row).success, true);
  assert.equal(values.filter(row => row.kind === 'edit' && row.documentKind === 'own-work').length, 1);
  assert.equal(values.filter(row => row.kind === 'connection.open').length, 1);
  assert.equal(values.at(-1).kind, 'connection.close'); assert.equal(values.at(-1).end, 'closed');
  assert.equal(values.at(-1).calls, 3);
  for (const secret of [f.root, f.bundle, f.path, f.state, f.study, f.logs, request.title, request.text, request.operationId, saved.name, saved.receipt?.ref].filter(Boolean))
    assert.ok(!JSON.stringify(values).includes(secret), secret);
  const peer = await f.connect(); await peer.client.close();
  const latest = (await f.rows()).filter(row => row.kind === 'connection.close');
  assert.equal(latest.length, 2); assert.ok(latest.some(row => row.calls === 0));
});

test('an uncontended reminder is required in the first eligible reply without retries', async t => {
  const f = await configured(t, true, false, undefined, undefined, true);
  const proposal = await f.client.callTool({ name: 'init_workspace_sek', arguments: { location: f.study } });
  assert.equal(proposal.content.length, 1);
  const first = await f.client.callTool({ name: 'init_workspace_sek', arguments: { location: f.study, confirm: proposal.structuredContent.confirmation.token } });
  assert.equal(first.structuredContent.ok, true); assert.equal(first.content.length, 3);
  assert.deepEqual(JSON.parse(first.content[0].text), first.structuredContent);
  assert.equal(first.content[1].text, usageStartNotice.sv);
  assert.equal(first.content[2].text, usageLocalReminder().sv);
  assert.equal((await f.client.callTool({ name: 'sekundanten_start', arguments: {} })).content.length, 1);
});

test('real stdio delivers a reminder through the native lock after contention and bounded back-off retries', async t => {
  const f = await configured(t, true, true, undefined, undefined, false, true);
  const proposal = await f.call('init_workspace_sek', { location: f.study });
  await mkdir(f.logs, { recursive: true, mode: 0o700 });
  const release = await acquireUsageLock(join(f.logs, '.usage.lock'));
  let reply;
  try {
    reply = await f.client.callTool({ name: 'init_workspace_sek', arguments: { location: f.study, confirm: proposal.confirmation.token } });
    assert.equal(reply.structuredContent.ok, true);
    assert.equal(reply.content.some(block => block.text === usageLocalReminder().sv), false, 'the held real lock prevents reminder delivery');
  } finally { await release(); }
  for (let attempt = 0; attempt < 20; attempt++) {
    await f.advanceReminder();
    await setTimeout(100);
    reply = await f.client.callTool({ name: 'sekundanten_start', arguments: {} });
    if (reply.content.some(block => block.text === usageLocalReminder().sv)) break;
  }
  assert.equal(reply.content.at(-1).text, usageLocalReminder().sv, 'a reminder must be delivered through the real lock after back-off');
  assert.equal((await f.client.callTool({ name: 'sekundanten_start', arguments: {} })).content.length, 1);
});

for (const [supplied, language] of [[true, 'sv'], [false, 'en']]) test(`developer disclosure is separate on each client connection (${language}, supplied diagnostics: ${supplied})`, async t => {
  const f = await configured(t, true, supplied, undefined, undefined, true);
  const asked = await f.call('init_workspace_sek', { location: f.study });
  const setup = await f.client.callTool({ name: 'init_workspace_sek', arguments: { location: f.study, confirm: asked.confirmation.token } });
  assert.equal(setup.content.length, 3);
  assert.equal(setup.content[2].text, usageLocalReminder().sv);
  await f.client.close();
  const peer = await f.connect({ language });
  for (const text of Object.values(usageStartNotice)) assert.ok(!peer.client.getInstructions().includes(text));
  const first = await peer.client.callTool({ name: 'support_discover', arguments: {} });
  assert.equal(first.content[1].text, usageStartNotice[language]);
  assert.ok(JSON.parse(first.content[0].text).releaseIdentity);
  assert.equal(first.structuredContent, undefined, 'method results keep their single JSON payload');
  const again = await peer.client.callTool({ name: 'sekundanten_start', arguments: {} });
  assert.equal(again.content.length, 1, 'the disclosure is once per connection');
  const shell = await f.connect({ route: 'shell' });
  const described = await shell.client.callTool({ name: 'describe_workspace_sek', arguments: {} });
  assert.equal(described.content.length, 1, 'shell uses its standing notice');
  assert.ok(JSON.stringify(described.structuredContent).includes(usageLocalDisclosure.en));
});

test('weekly reminder is a separate text block and does not repeat after reconnect', async t => {
  const f = await configured(t, true, true, undefined, undefined, true);
  const asked = await f.call('init_workspace_sek', { location: f.study });
  const made = await f.client.callTool({ name: 'init_workspace_sek', arguments: { location: f.study, confirm: asked.confirmation.token } });
  assert.equal(made.structuredContent.ok, true);
  assert.equal(made.content[1].text, usageStartNotice.sv);
  const reminded = made;
  assert.equal(reminded.content.length, 3);
  assert.equal(reminded.content.at(-1).text, usageLocalReminder().sv);
  assert.equal(reminded.content.at(-1).text.includes(f.logs), false);
  assert.match(reminded.content.at(-1).text, /export av användningsloggen/);
  assert.deepEqual(JSON.parse(made.content[0].text), made.structuredContent);
  assert.deepEqual(JSON.parse(reminded.content[0].text), reminded.structuredContent);
  const again = await f.client.callTool({ name: 'sekundanten_start', arguments: {} });
  assert.equal(again.content.length, 1);
  await f.client.close();
  const previousSessions = new Set((await f.rows()).map(row => row.session));
  const peer = await f.connect();
  const restarted = await peer.client.callTool({ name: 'sekundanten_start', arguments: {} });
  assert.equal(restarted.content.length, 2);
  assert.equal(restarted.content[1].text, usageStartNotice.sv);
  if (process.platform !== 'win32') assert.equal((await lstat(join(f.logs, '.usage-reminder.json'))).mode & 0o077, 0);
  await usageCallSettled(f, row => !previousSessions.has(row.session));
  await writeFile(join(f.logs, '.usage-reminder.json'), JSON.stringify({ at: new Date(Date.now() - 8 * 86400_000).toISOString() }), { mode: 0o600 });
  const due = await peer.client.callTool({ name: 'sekundanten_start', arguments: {} });
  assert.equal(due.content.length, 2);
  assert.equal(due.content[1].text, usageLocalReminder().sv);
  await peer.client.close();
  assert.ok((await f.rows()).filter(row => row.kind === 'call').every(row => row.tool !== 'sekundanten_start' || row.resultBytes > 0));
});

for (const value of ['', 'TRUE', '0', '${user_config.developer_mode}']) test(`real launch rejects invalid developer value ${value}`, () => {
  const result = spawnSync(process.execPath, ['dist/index.js', '--developer-mode', value], { encoding: 'utf8' });
  assert.equal(result.status, 1); assert.match(result.stderr, /^INVALID_DEVELOPER_MODE:/);
});

test('real publications use fixed kinds, minute rounding and no private values', async t => {
  const f = await configured(t);
  const asked = await f.call('init_workspace_sek', { location: f.study });
  const made = await f.call('init_workspace_sek', { location: f.study, confirm: asked.confirmation.token });
  const privateValues = [f.root, f.bundle, f.path, f.state, f.logs, f.study, made.workspace.ref];
  const contextRequest = { workspaceRef: made.workspace.ref, operationId: randomUUID() };
  const context = await f.call('init_context_sek', contextRequest);
  const createdContext = await f.call('init_context_sek', { ...contextRequest, confirm: context.confirmation.token });
  assert.equal(createdContext.ok, true);
  const courseRequest = { workspaceRef: made.workspace.ref, operationId: randomUUID(), name: 'Fabricated private course' };
  const course = await f.call('init_course', courseRequest);
  assert.equal((await f.call('init_course', { ...courseRequest, confirm: course.confirmation.token })).ok, true);
  const request = { operationId: randomUUID(), title: 'Fabricated private document', text: 'Fabricated private body.\n' };
  const saved = await f.call('own_work_create', request);
  assert.equal(saved.state, 'confirmed');
  const change = { operationId: randomUUID(), target: saved.target, expectedRevision: saved.revision,
    changes: { properties: { set: { subject: 'Fabricated private property' } } } };
  const changed = await f.call('own_work_commit', change);
  assert.equal(changed.state, 'confirmed');
  assert.equal((await f.call('own_work_commit', { ...change, operationId: randomUUID(), expectedRevision: changed.receipt.revision })).state, 'no_change');
  await f.call('own_work_operation_recover', { target: saved.target, operationId: change.operationId });
  const shell = await f.connect({ route: 'shell' });
  const description = await shell.call('describe_workspace_sek');
  const under = description.components.find(component => component.kind === 'inbox').addTarget;
  const imported = { operationId: randomUUID(), under, name: 'Fabricated source.txt', mediaType: 'text/plain', content: Buffer.from('Fabricated source bytes.').toString('base64') };
  const added = await f.call('material_add_sek', imported);
  assert.equal(added.ok, true);
  await f.call('material_add_sek', imported);
  await f.client.close(); await shell.client.close();
  const values = await f.rows(), edits = values.filter(row => row.kind === 'edit');
  for (const kind of ['template', 'method', 'riktning-kontext', 'manifest', 'own-work', 'material']) assert.ok(edits.some(row => row.documentKind === kind), kind);
  assert.equal(edits.filter(row => row.documentKind === 'own-work' && row.act === 'added').length, 1);
  assert.equal(edits.filter(row => row.documentKind === 'own-work' && row.act === 'changed').length, 1);
  assert.equal(edits.filter(row => row.documentKind === 'material').length, 1);
  for (const row of values) {
    assert.equal(usageRowSchema.safeParse(row).success, true);
    if (row.kind === 'edit' || row.kind === 'call' && ['own_work_create', 'own_work_commit', 'material_add_sek', 'init_context_sek', 'init_course', 'init_workspace_sek'].includes(row.tool))
      assert.ok(row.at.endsWith(':00.000Z'));
  }
  privateValues.push(courseRequest.name, request.title, request.text, change.changes.properties.set.subject, imported.name, imported.content,
    contextRequest.operationId, courseRequest.operationId, request.operationId, change.operationId, imported.operationId, saved.name, saved.receipt.ref, under, added.receipt.ref,
    ...Object.values(saved.target));
  for (const row of values) for (const secret of privateValues.filter(Boolean)) assert.ok(!JSON.stringify(row).includes(secret), secret);
});

test('real stdio rotates one active store and prunes exactly the oldest segments', { timeout: testTime(45000) }, async t => {
  // Only this child process receives smaller storage limits; production code is unchanged.
  const limits = { segmentBytes: 800, parentBytes: 50000, maxAgeDays: 30 };
  const f = await configured(t, true, true, limits), asked = await f.call('init_workspace_sek', { location: f.study });
  await f.call('init_workspace_sek', { location: f.study, confirm: asked.confirmation.token });
  await f.client.close();
  const baseline = await f.rows(), namesBefore = new Set(await readdir(f.logs));
  const peer = await f.connect();
  for (let i = 0; i < 12; i++) await peer.call('sekundanten_start');
  await peer.client.close();
  const rotated = (await readdir(f.logs)).filter(name => name.startsWith('usage-') && !namesBefore.has(name));
  assert.ok(rotated.length >= 4, 'one live store must cross the small segment cap several times');
  const values = await f.rows(), earlierSessions = new Set(baseline.map(row => row.session));
  const connection = values.filter(row => !earlierSessions.has(row.session));
  assert.equal(new Set(connection.map(row => row.session)).size, 1);
  assert.equal(connection.filter(row => row.kind === 'connection.open').length, 1);
  assert.equal(connection.filter(row => row.kind === 'call' && row.tool === 'sekundanten_start').length, 12);
  assert.equal(connection.filter(row => row.kind === 'connection.close' && row.calls === 12).length, 1);
  assert.equal(connection.length, 14);
  assert.deepEqual(values.filter(row => earlierSessions.has(row.session)), baseline);

  const base = baseline.find(row => row.kind === 'connection.open');
  const oldDirectory = join(f.logs, randomUUID()); await mkdir(oldDirectory, { mode: 0o700 });
  const expired = join(oldDirectory, `usage-${randomUUID()}.jsonl`);
  await writeFile(expired, JSON.stringify({ ...base, at: new Date(Date.now() - 31 * 86400_000).toISOString() }) + '\n', { mode: 0o600 });
  const seeded = [], now = Date.now();
  for (let i = 0; i < 100; i++) {
    const directory = join(f.logs, randomUUID()); await mkdir(directory, { mode: 0o700 });
    const row = { ...base, at: new Date(now - 86400_000).toISOString(), session: randomUUID() };
    const line = JSON.stringify(row) + '\n', segment = line.repeat(Math.floor(limits.segmentBytes / Buffer.byteLength(line)));
    const path = join(directory, `usage-${randomUUID()}.jsonl`);
    await writeFile(path, segment, { mode: 0o600 });
    await utimes(path, new Date(now - 100000 + i * 1000), new Date(now - 100000 + i * 1000));
    seeded.push({ path, row, bytes: Buffer.byteLength(segment), count: segment.trim().split('\n').length });
  }
  // Replies do not await best-effort usage maintenance. A slow scan must finish
  // before this test disconnects: EOF drains are bounded and Windows kills on SIGTERM.
  const preload = 'data:text/javascript,' + encodeURIComponent(`
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    const readdir = fs.readdir; let delayed = false;
    fs.readdir = async (...args) => {
      const entries = await readdir(...args);
      if (!delayed && args[1]?.withFileTypes && entries.filter(entry => entry.isDirectory()).length >= 100) {
        delayed = true; await new Promise(resolve => setTimeout(resolve, 3500));
      }
      return entries;
    };
    syncBuiltinESMExports();
  `);
  const restarted = await f.connect({ preload }); await restarted.call('sekundanten_start');
  const previousSessions = new Set(values.map(row => row.session));
  await usageCallSettled(f, row => !previousSessions.has(row.session));
  await restarted.client.close();
  await assert.rejects(lstat(expired), { code: 'ENOENT' });
  let total = 0, retained = [];
  async function check(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await check(path);
      else if (entry.name.startsWith('usage-') && entry.name.endsWith('.jsonl')) {
        const size = (await lstat(path)).size; assert.ok(size <= limits.segmentBytes); total += size;
        const rows = (await readFile(path, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
        retained.push(...rows);
        for (const row of rows) {
          assert.ok(Date.parse(row.at) >= Date.now() - 30 * 86400_000);
          assert.equal(usageRowSchema.safeParse(row).success, true);
          for (const secret of [f.root, f.bundle, f.path, f.state, f.study, f.logs]) assert.ok(!JSON.stringify(row).includes(secret));
        }
      }
    }
  }
  await check(f.logs); assert.ok(total <= limits.parentBytes);
  const seededSessions = new Set(seeded.map(item => item.row.session));
  const freshRows = retained.filter(row => !seededSessions.has(row.session));
  const freshBytes = freshRows.reduce((sum, row) => sum + Buffer.byteLength(JSON.stringify(row) + '\n'), 0);
  const survivors = Math.floor((limits.parentBytes - freshBytes) / seeded[0].bytes);
  assert.ok(survivors > 0 && survivors < seeded.length);
  const expected = seeded.slice(-survivors).flatMap(item => Array(item.count).fill(item.row));
  const ordered = rows => rows.map(row => JSON.stringify(row)).sort();
  assert.deepEqual(ordered(retained.filter(row => seededSessions.has(row.session))), ordered(expected));
  assert.deepEqual(ordered(freshRows.filter(row => values.some(value => value.session === row.session))), ordered(values));
  assert.equal(freshRows.length, values.length + 3, 'restart retains its open, call and close too');
});

for (const signal of ['SIGTERM', 'SIGKILL']) test(`real connection ending handles ${signal} without inventing history`, async t => {
  const f = await configured(t), asked = await f.call('init_workspace_sek', { location: f.study });
  await f.call('init_workspace_sek', { location: f.study, confirm: asked.confirmation.token });
  let opened;
  for (let attempt = 0; attempt < 200; attempt++) {
    opened = (await f.rows()).find(row => row.kind === 'connection.open');
    if (opened) break;
    await setTimeout(10);
  }
  assert.ok(opened);
  // Finish the setup's queued document entries before testing only the signal ending.
  await f.call('sekundanten_start');
  await usageCallSettled(f, row => row.session === opened.session && row.tool === 'sekundanten_start');
  const closed = new Promise(resolve => { f.client.onclose = resolve; });
  const pid = f.client.transport.pid; assert.ok(Number.isInteger(pid));
  process.kill(pid, signal); await closed;
  const peer = await f.connect(); await peer.client.close();
  const values = await f.rows(), oldClose = values.find(row => row.kind === 'connection.close' && row.session === opened.session);
  // Windows terminates the process for either signal without running a signal handler.
  if (signal === 'SIGKILL' || process.platform === 'win32') assert.equal(oldClose, undefined);
  else assert.equal(oldClose?.end, 'stopped');
  for (const row of values) for (const secret of [f.root, f.bundle, f.path, f.state, f.logs, f.study]) assert.ok(!JSON.stringify(row).includes(secret));
});

for (const language of ['sv', 'en']) test(`the ${language} fallback reminder names neither its shared log parent nor its process child`, async t => {
  const f = await configured(t, true, false, undefined, language, true);
  const asked = await f.call('init_workspace_sek', { location: f.study });
  const reply = await f.client.callTool({ name: 'init_workspace_sek', arguments: { location: f.study, confirm: asked.confirmation.token } });
  assert.equal(reply.structuredContent.ok, true);
  assert.equal(reply.content[1].text, usageStartNotice[language]);
  const reminded = reply;
  assert.equal(reminded.content.length, 3);
  assert.deepEqual(JSON.parse(reminded.content[0].text), reminded.structuredContent);
  assert.equal(reminded.content.at(-1).text.includes(f.logs), false);
  assert.equal(reminded.content.at(-1).text, usageLocalReminder()[language]);
  // The marker precedes the reply; the separate Windows usage process folder
  // waits for queued appends. Observe the call before inspecting that folder.
  const marker = JSON.parse(await readFile(join(f.logs, '.usage-reminder.json'), 'utf8'));
  assert.ok(Number.isFinite(Date.parse(marker.at)));
  await usageCallSettled(f, row => row.tool === 'init_workspace_sek');
  const directories = (await readdir(f.logs)).filter(name => /^[a-f0-9-]{36}$/.test(name));
  assert.equal(directories.length, 1);
  assert.ok(!reminded.content.at(-1).text.includes(join(f.logs, directories[0])));
  await f.client.close();
  assert.ok((await f.rows()).some(row => row.kind === 'connection.open'));
});

test('developer fallback creates no logs, rows or reminder before choice and records after confirmation', async t => {
  const f = await configured(t, true, false, undefined, undefined, true);
  const call = (name, args = {}) => f.client.callTool({ name, arguments: args });
  for (const name of ['sekundanten_start', 'support_discover']) {
    const reply = await call(name);
    assert.equal(reply.content.length, 1);
    await assert.rejects(lstat(f.logs), { code: 'ENOENT' });
    assert.deepEqual(await f.rows(), []);
  }
  const proposal = await call('init_workspace_sek', { location: f.study });
  assert.equal(proposal.content.length, 1);
  const declined = await call('init_workspace_sek', { location: f.study, confirm: false });
  assert.equal(declined.structuredContent.code, 'DECLINED'); assert.equal(declined.content.length, 1);
  await assert.rejects(lstat(f.logs), { code: 'ENOENT' }); assert.deepEqual(await f.rows(), []);
  const asked = await call('init_workspace_sek', { location: f.study });
  assert.equal(asked.content.length, 1);
  const confirmed = await call('init_workspace_sek', { location: f.study, confirm: asked.structuredContent.confirmation.token });
  assert.equal(confirmed.structuredContent.ok, true);
  assert.equal(confirmed.content[1].text, usageStartNotice.sv);
  const reminded = confirmed;
  assert.equal(reminded.content.length, 3);
  assert.deepEqual(JSON.parse(reminded.content[0].text), reminded.structuredContent);
  await f.client.close();
  const values = await f.rows();
  assert.ok(values.some(row => row.kind === 'connection.open'));
  assert.ok(values.some(row => row.kind === 'call' && row.tool === 'init_workspace_sek'));
  for (const row of values) {
    assert.equal(usageRowSchema.safeParse(row).success, true);
    for (const secret of [f.root, f.bundle, f.path, f.state, f.study, f.logs, asked.structuredContent.confirmation.token, confirmed.structuredContent.workspace.ref])
      assert.ok(!JSON.stringify(row).includes(secret), secret);
  }
});
