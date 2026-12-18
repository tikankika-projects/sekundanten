import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readdir, readFile, rm, mkdir, writeFile, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureCredential } from '../tools/fixture-credential.mjs';
import { setTimeout } from 'node:timers/promises';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fixture, temporaryDirectory, cleanupAfterTest } from './helpers.mjs';
import { usageRowSchema } from '../dist/usage-log.js';
import { usageLocalDisclosure } from '../dist/person-texts.js';
import { familyTexts } from '../dist/vendor/usage-log/src/usage-log.js';
import { testTime } from './time.mjs';
import { NotesStore } from '../dist/notes-store.js';

const { start: usageStartNotice, reminder } = familyTexts('Sekundanten');

test('local notes calls retain their names and minute rounding, with one unknown-kind edit per publication', async t => {
  const f = await configured(t);
  const proposal = await f.call('init_workspace_sek', { location: f.study });
  const setup = await f.call('init_workspace_sek', { location: f.study, confirm: proposal.confirmation.token });
  const workspaceRef = setup.workspace.ref;
  const before = (await f.rows()).length;
  const store = new NotesStore({ root: f.study, workspaceRef, language: 'en',
    caller: { route: 'shell', client: 'fabricated-shell' }, verifyWorkspace: async () => {} });
  const request = await store.add({ workspaceRef, operationId: randomUUID(), text: 'Fabricated request words', target: { kind: 'workspace', workspaceRef } });
  const memo = { workspaceRef, operationId: randomUUID(), text: 'Fabricated private memo words' };
  const disposition = { workspaceRef, operationId: randomUUID(), ref: (await f.call('next_step_sek')).content[0].ref, expectedRevision: request.revision };
  assert.equal((await f.call('memo_add_sek', memo)).effect, 'confirmed');
  assert.equal((await f.call('memo_add_sek', memo)).effect, 'confirmed');
  assert.equal((await f.call('ai_request_done_sek', disposition)).effect, 'confirmed');
  assert.equal((await f.call('ai_request_done_sek', disposition)).effect, 'confirmed');
  await f.call('ai_requests_read_sek', { scopeRef: 'scope:workspace', componentId: 'ai-requests' });
  await f.call('memos_read_sek', { scopeRef: 'scope:workspace', componentId: 'memos' });
  await f.client.close();
  const values = (await f.rows()).slice(before);
  for (const name of ['memo_add_sek', 'ai_request_done_sek', 'next_step_sek', 'ai_requests_read_sek', 'memos_read_sek'])
    assert.ok(values.some(row => row.kind === 'call' && row.tool === name), name);
  const writes = values.filter(row => row.kind === 'call' && ['memo_add_sek', 'ai_request_done_sek'].includes(row.tool));
  assert.equal(writes.length, 4);
  assert.ok(writes.every(row => row.at.endsWith(':00.000Z') && row.code === 'SAVED'));
  assert.deepEqual(values.filter(row => row.kind === 'edit' && row.documentKind === 'unknown').map(row => row.act), ['added', 'changed']);
  for (const secret of [memo.text, memo.operationId, request.path, disposition.operationId, f.study]) assert.ok(!JSON.stringify(values).includes(secret));
  const calls = (await readFile(join(f.study, '_system/logs/calls.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  for (const name of ['memo_add_sek', 'ai_request_done_sek', 'next_step_sek', 'ai_requests_read_sek', 'memos_read_sek'])
    assert.ok(calls.some(row => row.tool === name), name);
});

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
  assert.ok((await f.rows()).some(row => row.kind === 'call' && matches(row)), 'the reply awaits its usage append');
}
async function configured(t, developer = true, supplied = true, language, clocked = false) {
  const f = await fixture(); cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const outer = await temporaryDirectory(t, 'sek-usage-live-'), state = join(outer, 'state'), local = join(outer, 'local-app-data');
  await mkdir(local, { mode: 0o700 });
  const logs = supplied ? join(outer, 'logs') : process.platform === 'win32' ? join(local, 'sekundanten', 'logs') : join(state, 'logs'), study = join(f.root, 'Study');
  const parent = supplied || process.platform !== 'win32' ? join(logs, 'usage-log') : join(local, 'sekundanten', 'usage-log');
  const credential = await fixtureCredential(outer);
  const clockFile = join(outer, 'reminder-clock'); let clockOffset = 0;
  if (clocked) await writeFile(clockFile, '0', { mode: 0o600 });
  const clockImport = 'data:text/javascript,' + encodeURIComponent(`
    import { readFileSync } from 'node:fs';
    const original = Date.now;
    Date.now = () => original() + Number(readFileSync(${JSON.stringify(clockFile)}, 'utf8'));
  `);
  const connect = async (options = {}) => {
    const client = new Client({ name: options.name ?? 'NOVA', version: '1' }, options.language
      ? { capabilities: { experimental: { 'nova-ps-extension': { personLanguage: options.language } } } } : undefined);
    cleanupAfterTest(t, () => client.close(), 'close');
    await client.connect(new StdioClientTransport({ command: process.execPath, stderr: 'pipe',
      args: [...(clocked ? ['--import', new URL(clockImport).href] : []), ...(options.preload ? ['--import', new URL(options.preload).href] : []), 'dist/index.js', '--bundle', f.path, '--workspace-parent', f.root, ...(supplied || options.route ? ['--log-dir', logs] : []), ...(developer === 'absent' ? [] : ['--developer-mode', String(developer)]), ...(options.route ? ['--route', options.route, '--client-label', 'fabricated-route'] : [])],
      env: { ...process.env, ...credential, SEKUNDANTEN_STATE_DIR: state, LOCALAPPDATA: local } }));
    const call = async (name, args = {}) => (await client.callTool({ name, arguments: args })).structuredContent;
    return { client, call };
  };
  const peer = await connect({ language });
  return { ...f, state, logs, parent, study, connect, ...peer, rows: () => usageRows(parent),
    dueReminder: () => writeFile(join(parent, '.usage-reminder.json'), JSON.stringify({ at: new Date(Date.now() - 8 * 86400_000).toISOString() }), { mode: 0o600 }),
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
  assert.equal(values.at(-1).calls, 5);
  for (const secret of [f.root, f.bundle, f.path, f.state, f.study, f.logs, request.title, request.text, request.operationId, saved.name, saved.receipt?.ref].filter(Boolean))
    assert.ok(!JSON.stringify(values).includes(secret), secret);
  const peer = await f.connect(); await peer.call('sekundanten_start'); await peer.client.close();
  const latest = (await f.rows()).filter(row => row.kind === 'connection.close');
  assert.equal(latest.length, 2); assert.ok(latest.some(row => row.calls === 1));
});

test('the first eligible reply has a start notice and silently starts the reminder interval', async t => {
  const f = await configured(t, true, false);
  const proposal = await f.client.callTool({ name: 'init_workspace_sek', arguments: { location: f.study } });
  assert.equal(proposal.content.length, 1);
  const first = await f.client.callTool({ name: 'init_workspace_sek', arguments: { location: f.study, confirm: proposal.structuredContent.confirmation.token } });
  assert.equal(first.structuredContent.ok, true); assert.equal(first.content.length, 2);
  assert.deepEqual(JSON.parse(first.content[0].text), first.structuredContent);
  assert.equal(first.content[1].text, usageStartNotice.sv);
  assert.ok(Number.isFinite(Date.parse(JSON.parse(await readFile(join(f.parent, '.usage-reminder.json'), 'utf8')).at)));
  assert.equal((await f.client.callTool({ name: 'sekundanten_start', arguments: {} })).content.length, 1);
});

test('real stdio delivers a due reminder after native lock contention and bounded back-off', async t => {
  const { usageLogSettings } = await import('../dist/usage-log-settings.js');
  const { createUsageLock } = await import('../dist/vendor/usage-log/src/usage-log.js');
  const f = await configured(t, true, true, undefined, true);
  const asked = await f.call('init_workspace_sek', { location: f.study });
  await f.call('init_workspace_sek', { location: f.study, confirm: asked.confirmation.token });
  await f.dueReminder();
  const lock = createUsageLock(usageLogSettings({ version: '0.0.0', stateDirectory: f.state, logDirectory: f.logs, developerMode: 'true', mode: 'local' }));
  // Refuse only the derived reminder publication; source writes keep their real I/O.
  const preload = 'data:text/javascript,' + encodeURIComponent(`
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    const rename = fs.rename;
    fs.rename = async (from, to) => {
      if (String(to).endsWith('.usage-reminder.json')) throw Object.assign(Error('Fabricated reminder publication failure'), { code: 'EIO' });
      return rename(from, to);
    };
    syncBuiltinESMExports();
  `);
  // Refused reminder publication must keep a successful call and leave the marker due.
  const failed = await f.connect({ preload });
  const first = await failed.client.callTool({ name: 'sekundanten_start', arguments: {} });
  assert.equal(first.structuredContent.ok, true);
  assert.equal(first.content.some(block => block.text === reminder.sv), false);
  await failed.client.close();
  // Actual lock contention is bounded: the call waits for release and then records once.
  const release = await lock.acquire();
  const waiting = f.client.callTool({ name: 'sekundanten_start', arguments: {} });
  await setTimeout(100); await release();
  let reply = await waiting;
  for (let attempt = 0; attempt < 20 && !reply.content.some(block => block.text === reminder.sv); attempt++) {
    await f.advanceReminder();
    reply = await f.client.callTool({ name: 'sekundanten_start', arguments: {} });
  }
  assert.equal(reply.content.at(-1).text, reminder.sv);
  assert.equal((await f.client.callTool({ name: 'sekundanten_start', arguments: {} })).content.length, 1);
});

for (const [supplied, language] of [[true, 'sv'], [false, 'en']]) test(`developer disclosure is separate on each client connection (${language}, supplied diagnostics: ${supplied})`, async t => {
  const f = await configured(t, true, supplied);
  const asked = await f.call('init_workspace_sek', { location: f.study });
  const setup = await f.client.callTool({ name: 'init_workspace_sek', arguments: { location: f.study, confirm: asked.confirmation.token } });
  assert.equal(setup.content.length, 2);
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
  assert.equal(described.content.length, 1, 'shell has no usage-log notice');
  assert.ok(!JSON.stringify(described.structuredContent).includes(usageLocalDisclosure.en));
});

test('weekly reminder is a separate text block and does not repeat after reconnect', async t => {
  const f = await configured(t);
  const asked = await f.call('init_workspace_sek', { location: f.study });
  const made = await f.client.callTool({ name: 'init_workspace_sek', arguments: { location: f.study, confirm: asked.confirmation.token } });
  assert.equal(made.structuredContent.ok, true);
  assert.equal(made.content[1].text, usageStartNotice.sv);
  assert.equal(made.content.length, 2);
  await f.dueReminder();
  const reminded = await f.client.callTool({ name: 'sekundanten_start', arguments: {} });
  assert.equal(reminded.content.length, 2);
  assert.equal(reminded.content.at(-1).text, reminder.sv);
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
  if (process.platform !== 'win32') assert.equal((await lstat(join(f.parent, '.usage-reminder.json'))).mode & 0o077, 0);
  await usageCallSettled(f, row => !previousSessions.has(row.session));
  await writeFile(join(f.parent, '.usage-reminder.json'), JSON.stringify({ at: new Date(Date.now() - 8 * 86400_000).toISOString() }), { mode: 0o600 });
  const due = await peer.client.callTool({ name: 'sekundanten_start', arguments: {} });
  assert.equal(due.content.length, 2);
  assert.equal(due.content[1].text, reminder.sv);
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

test('real stdio rotates family segments, expires old rows and refuses capacity without evicting current rows', { timeout: testTime(45000) }, async t => {
  const f = await configured(t), asked = await f.call('init_workspace_sek', { location: f.study });
  await f.call('init_workspace_sek', { location: f.study, confirm: asked.confirmation.token });
  const child = (await readdir(f.parent)).find(name => /^[a-f0-9-]{36}$/.test(name));
  const directory = join(f.parent, child), source = (await readdir(directory)).find(name => /^usage-.*\.jsonl$/.test(name));
  const baseline = await f.rows(), base = baseline.find(row => row.kind === 'connection.open');
  const line = JSON.stringify(base) + '\n';
  const original = await readFile(join(directory, source), 'utf8');
  const fill = line.repeat(Math.floor((512 * 1024 - Buffer.byteLength(original) - 1000) / Buffer.byteLength(line)));
  await writeFile(join(directory, source), original + fill, { mode: 0o600 });
  for (let i = 0; i < 12; i++) await f.call('sekundanten_start');
  assert.ok((await readdir(directory)).filter(name => /^usage-.*\.jsonl$/.test(name)).length >= 2);
  await f.client.close();
  const expired = join(f.parent, `usage-${randomUUID()}.jsonl`);
  await writeFile(expired, JSON.stringify({ ...base, at: new Date(Date.now() - 31 * 86400_000).toISOString() }) + '\n', { mode: 0o600 });
  const peer = await f.connect(); await peer.call('sekundanten_start');
  await assert.rejects(lstat(expired), { code: 'ENOENT' });
  const retained = [];
  for (let i = 0; i < 4; i++) {
    const path = join(f.parent, `usage-${randomUUID()}.jsonl`), bytes = line.repeat(Math.floor(512 * 1024 / Buffer.byteLength(line)));
    await writeFile(path, bytes, { mode: 0o600 }); retained.push({ path, bytes });
  }
  const reply = await peer.client.callTool({ name: 'sekundanten_start', arguments: {} });
  assert.equal(reply.structuredContent.ok, true);
  assert.equal(reply.content.at(-1).text, familyTexts('Sekundanten').stop.sv);
  assert.equal(JSON.parse((await peer.client.callTool({ name: 'sekundanten_start', arguments: {} })).content[0].text).code, 'USAGE_LOG_UNUSABLE');
  for (const { path, bytes } of retained) assert.equal(await readFile(path, 'utf8'), bytes, 'capacity must not evict acknowledged rows');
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
  const peer = await f.connect(); await peer.call('sekundanten_start'); await peer.client.close();
  const values = await f.rows(), oldClose = values.find(row => row.kind === 'connection.close' && row.session === opened.session);
  // Windows terminates the process for either signal without running a signal handler.
  if (signal === 'SIGKILL' || process.platform === 'win32') assert.equal(oldClose, undefined);
  else assert.equal(oldClose?.end, 'stopped');
  for (const row of values) for (const secret of [f.root, f.bundle, f.path, f.state, f.logs, f.study]) assert.ok(!JSON.stringify(row).includes(secret));
});

for (const language of ['sv', 'en']) test(`the ${language} fallback reminder names neither its shared log parent nor its process child`, async t => {
  const f = await configured(t, true, false, language);
  const asked = await f.call('init_workspace_sek', { location: f.study });
  const reply = await f.client.callTool({ name: 'init_workspace_sek', arguments: { location: f.study, confirm: asked.confirmation.token } });
  assert.equal(reply.structuredContent.ok, true);
  assert.equal(reply.content[1].text, usageStartNotice[language]);
  await f.dueReminder();
  const reminded = await f.client.callTool({ name: 'sekundanten_start', arguments: {} });
  assert.equal(reminded.content.length, 2);
  assert.deepEqual(JSON.parse(reminded.content[0].text), reminded.structuredContent);
  assert.equal(reminded.content.at(-1).text.includes(f.logs), false);
  assert.equal(reminded.content.at(-1).text, reminder[language]);
  // The marker precedes the reply; the separate Windows usage process folder
  // waits for queued appends. Observe the call before inspecting that folder.
  const marker = JSON.parse(await readFile(join(f.parent, '.usage-reminder.json'), 'utf8'));
  assert.ok(Number.isFinite(Date.parse(marker.at)));
  await usageCallSettled(f, row => row.tool === 'init_workspace_sek');
  const directories = (await readdir(f.parent)).filter(name => /^[a-f0-9-]{36}$/.test(name));
  assert.equal(directories.length, 1);
  assert.ok(!reminded.content.at(-1).text.includes(join(f.parent, directories[0])));
  await f.client.close();
  assert.ok((await f.rows()).some(row => row.kind === 'connection.open'));
});

test('developer fallback creates no logs, rows or reminder before choice and records after confirmation', async t => {
  const f = await configured(t, true, false);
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
  assert.equal(reminded.content.length, 2);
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
