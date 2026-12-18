import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, readdir, lstat, rename } from 'node:fs/promises';
import { join, basename } from 'node:path';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { UsageStore, usageRowSchema } from '../dist/usage-log.js';
import { acquireUsageLock } from '../dist/usage-lock.js';
import { temporaryDirectory } from './helpers.mjs';
import { fixture, cleanupAfterTest } from './helpers.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fixtureCredential } from '../tools/fixture-credential.mjs';
import { testTime } from './time.mjs';
import { createUsageLock, validateUsageRow } from '../dist/vendor/usage-log/src/usage-log.js';
import { usageLogSettings } from '../dist/usage-log-settings.js';
import { usageExportTexts } from '../dist/person-texts.js';

const now = Date.parse('2026-11-26T12:34:56.789Z');
const row = (at = now) => ({ at: new Date(at).toISOString(), kind: 'connection.open', session: randomUUID(),
  route: 'client', client: 'unknown', serviceVersion: '0.0.0' });
const serialise = value => JSON.stringify(value) + '\n';
const result = (status, entries) => ({ status, file: 'usage-export.jsonl', entries });
const storeAt = parent => new UsageStore(parent, parent, async () => {}, () => now);
async function segment(parent, content) {
  const path = join(parent, `usage-${randomUUID()}.jsonl`);
  await writeFile(path, content, { mode: 0o600 }); return path;
}

for (const fault of ['directory', 'unreadable', 'publication']) test(`an unusable export copy cannot stop source expiry (${fault})`, async t => {
  const parent = await temporaryDirectory(t, 'sek-export-expiry-fault-'), copy = join(parent, 'usage-export.jsonl');
  const expired = row(now - 31 * 86400_000), fresh = row(now - 86400_000);
  await segment(parent, serialise(expired) + serialise(fresh));
  const store = new UsageStore(parent, parent, undefined, () => now);
  if (fault === 'directory') await mkdir(copy, { mode: 0o700 });
  else {
    await writeFile(copy, (fault === 'publication' ? serialise(expired) : '') + serialise(fresh), { mode: 0o600 });
    if (fault === 'unreadable') {
      const read = store.read.bind(store);
      store.read = (path, maximum) => path === copy ? Promise.reject(Object.assign(Error('Fabricated export read failure'), { code: 'EIO' })) : read(path, maximum);
    } else {
      const rename = fs.rename;
      cleanupAfterTest(t, () => { fs.rename = rename; syncBuiltinESMExports(); }, 'close');
      fs.rename = (from, to) => basename(String(to)) === 'usage-export.jsonl'
        ? Promise.reject(Object.assign(Error('Fabricated export publication failure'), { code: 'EIO' })) : rename(from, to);
      syncBuiltinESMExports();
    }
  }
  await store.maintain();
  const rows = [];
  for (const name of await readdir(parent)) if (/^usage-[a-f0-9-]{36}\.jsonl$/.test(name))
    rows.push(...(await readFile(join(parent, name), 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse));
  assert.deepEqual(new Set(rows.map(value => value.session)), new Set([fresh.session]));
  assert.ok(rows.every(value => usageRowSchema.safeParse(value).success));
  if (fault === 'directory') assert.equal((await lstat(copy)).isDirectory(), true);
  else assert.equal(await readFile(copy, 'utf8'), (fault === 'publication' ? serialise(expired) : '') + serialise(fresh));
});

test('export-expiry containment refuses a changed root on POSIX and a held Windows root cannot be swapped', async t => {
  const outer = await temporaryDirectory(t, 'sek-export-expiry-root-'), parent = join(outer, 'logs'), displaced = join(outer, 'displaced');
  await mkdir(parent, { mode: 0o700 });
  const path = await segment(parent, serialise(row())), copy = join(parent, 'usage-export.jsonl');
  await writeFile(copy, serialise(row()), { mode: 0o600 });
  const store = new UsageStore(parent, parent, undefined, () => now), read = store.read.bind(store);
  let attempted = false, swapError;
  store.read = async (path, maximum) => {
    if (path === copy) {
      attempted = true;
      try { await rename(parent, displaced); }
      catch (error) { swapError = error; throw error; }
      await mkdir(parent, { mode: 0o700 });
      throw Object.assign(Error('Fabricated export read failure'), { code: 'EIO' });
    }
    return read(path, maximum);
  };
  const maintenance = store.maintain();
  if (process.platform === 'win32') await maintenance;
  else await assert.rejects(maintenance);
  assert.equal(attempted, true, 'the export read must reach the swap attempt');
  if (process.platform === 'win32') {
    // The native lock prevents the rename; export failure is contained and the
    // unchanged source root remains eligible for expiry.
    assert.ok(['EPERM', 'EACCES', 'EBUSY'].includes(swapError?.code));
    await assert.rejects(lstat(displaced), { code: 'ENOENT' });
    assert.ok((await lstat(path)).isFile());
    assert.ok((await lstat(copy)).isFile());
    const rows = [];
    for (const name of await readdir(parent)) if (/^usage-[a-f0-9-]{36}\.jsonl$/.test(name))
      rows.push(...(await readFile(join(parent, name), 'utf8')).trim().split('\n').map(JSON.parse));
    assert.equal(rows.length, 1);
    return;
  }
  assert.equal(swapError, undefined);
  assert.ok((await lstat(join(displaced, basename(path)))).isFile());
  assert.deepEqual(await readdir(parent), []);
});

test('a usage root swapped before lock acquisition refuses expiry on every platform', async t => {
  const outer = await temporaryDirectory(t, 'sek-export-root-before-lock-'), parent = join(outer, 'logs'), displaced = join(outer, 'earlier');
  await mkdir(parent, { mode: 0o700 });
  const bytes = serialise(row()), source = await segment(parent, bytes);
  const store = new UsageStore(parent, parent, undefined, () => now, async (path, options) => {
    // No open lock handle exists yet, so this substitution can occur on Windows too.
    await rename(parent, displaced); await mkdir(parent, { mode: 0o700 });
    return acquireUsageLock(path, options);
  });
  await assert.rejects(store.maintain());
  assert.equal(await readFile(join(displaced, basename(source)), 'utf8'), bytes);
  assert.deepEqual(await readdir(parent), ['.usage.lock']);
});

test('expiry and refusal cleanup include export rows and only recognised export temporaries', async t => {
  const parent = await temporaryDirectory(t, 'sek-export-expiry-'), path = join(parent, 'usage-export.jsonl');
  const fresh = serialise(row()), old = serialise(row(now - 31 * 86400_000));
  await writeFile(path, old + fresh, { mode: 0o600 });
  const pending = join(parent, `.pending-${randomUUID()}-${Buffer.from('usage-export.jsonl').toString('base64url')}`), unrelated = join(parent, '.pending-unrecognised-export');
  await writeFile(pending, 'Fabricated interrupted snapshot', { mode: 0o600 });
  await writeFile(unrelated, 'Fabricated unrelated file', { mode: 0o600 });
  const store = storeAt(parent);
  await store.maintain();
  assert.equal(await readFile(path, 'utf8'), fresh);
  await assert.rejects(lstat(pending), { code: 'ENOENT' });
  assert.equal(await readFile(unrelated, 'utf8'), 'Fabricated unrelated file');
  await new UsageStore(parent, parent, async () => {}, () => now + 31 * 86400_000).maintain();
  await assert.rejects(lstat(path), { code: 'ENOENT' });
  await writeFile(path, fresh, { mode: 0o600 });
  await store.remove();
  await assert.rejects(lstat(path), { code: 'ENOENT' });
  assert.equal(await readFile(unrelated, 'utf8'), 'Fabricated unrelated file');
});

async function stdio(t, options = {}) {
  const f = await fixture();
  cleanupAfterTest(t, async () => { const { rm } = await import('node:fs/promises'); await rm(f.root, { recursive: true, force: true }); });
  const outer = await temporaryDirectory(t, 'sek-export-stdio-'), state = join(outer, 'state');
  const local = join(outer, 'local-app-data'); await mkdir(local, { mode: 0o700 });
  const logs = options.fallback ? process.platform === 'win32' ? join(local, 'sekundanten', 'logs') : join(state, 'logs') : join(outer, 'logs');
  const developer = options.developer ?? false;
  const parent = options.fallback && process.platform === 'win32'
    ? join(local, 'sekundanten', 'usage-log') : join(logs, 'usage-log');
  if (options.rows) {
    await mkdir(parent, { recursive: true, mode: 0o700 });
    await writeFile(join(parent, '.usage-log-store'), '{"format":1}', { mode: 0o600 });
    await segment(parent, options.rows);
  }
  if (options.legacyRows) {
    await mkdir(logs, { recursive: true, mode: 0o700 });
    await segment(logs, options.legacyRows);
  }
  const source = join(outer, 'source.md'); await writeFile(source, 'Fabricated source material.\n');
  const args = options.profile ? ['--experiment', options.profile,
    ...(options.profile === 'making-content-intelligible' ? ['--source', source, '--source-origin', 'Fabricated source'] : [])]
    : ['--bundle', f.path, ...(options.mode === 'box' ? [] : ['--workspace-parent', f.root])];
  const client = new Client({ name: 'fabricated-export', version: '1' }, options.language
    ? { capabilities: { experimental: { 'nova-ps-extension': { personLanguage: options.language } } } } : undefined);
  cleanupAfterTest(t, () => client.close(), 'close');
  await client.connect(new StdioClientTransport({ command: process.execPath, stderr: 'pipe', args: ['dist/index.js', ...args,
    '--developer-mode', String(developer), ...(options.fallback ? [] : ['--log-dir', logs]),
    ...(options.route ? ['--route', options.route, '--client-label', 'fabricated-export'] : []),
    ...(options.bridge ? ['--connection-mode', 'bridged'] : []), ...(options.mode ? ['--mode', options.mode, '--client-label', 'fabricated-export'] : [])],
  env: { ...process.env, ...await fixtureCredential(outer), SEKUNDANTEN_STATE_DIR: state, LOCALAPPDATA: local } }));
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  return { ...f, outer, state, logs, parent, client, call };
}

async function familyRows(parent) {
  const values = [];
  for (const entry of await readdir(parent, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return []; throw error;
  })) {
    const path = join(parent, entry.name);
    if (entry.isDirectory()) values.push(...await familyRows(path));
    else if (/^usage-[a-f0-9-]{36}\.jsonl$/.test(entry.name))
      values.push(...(await readFile(path, 'utf8')).split('\n').filter(Boolean).map(JSON.parse));
  }
  return values;
}

for (const developer of [true, false]) test(`real client exports only family rows, before setup and with developer mode ${developer}`, { timeout: testTime(30000) }, async t => {
  const f = await stdio(t, { developer, fallback: true });
  const tools = (await f.client.listTools()).tools;
  const tool = tools.find(tool => tool.name === 'usage_export_sek');
  assert.ok(tool); assert.equal(tool.inputSchema.additionalProperties, false);
  assert.deepEqual(tool.annotations, { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false });
  assert.match(tool.description, /replacing any earlier export/);
  assert.deepEqual(Object.keys(tool.outputSchema.properties).sort(), ['entries', 'file', 'status']);
  const statusTool = tools.find(tool => tool.name === 'usage_log_status_sek');
  assert.ok(statusTool); assert.equal(statusTool.inputSchema.additionalProperties, false);
  assert.deepEqual(statusTool.annotations, { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true });
  assert.deepEqual(Object.keys(statusTool.outputSchema.properties).sort(), ['choice', 'enabled', 'newestDay', 'oldestDay', 'rows', 'writable']);
  const empty = await f.call('usage_export_sek');
  assert.deepEqual(empty.structuredContent, result('empty', 0));
  assert.deepEqual(JSON.parse(empty.content[0].text), empty.structuredContent);
  assert.equal(empty.content[1].text, usageExportTexts.empty.sv);
  const status = await f.call('usage_log_status_sek');
  assert.deepEqual(status.structuredContent, { enabled: developer, choice: 'none', writable: 'unknown', oldestDay: null, newestDay: null, rows: 0 });
  assert.deepEqual(JSON.parse(status.content[0].text), status.structuredContent);
  await assert.rejects(lstat(f.logs), { code: 'ENOENT' });
  await assert.rejects(lstat(f.parent), { code: 'ENOENT' });
  const location = join(f.root, 'Study');
  const asked = (await f.call('init_workspace_sek', { location })).structuredContent;
  assert.equal((await f.call('init_workspace_sek', { location, confirm: asked.confirmation.token })).structuredContent.ok, true);
  await mkdir(f.logs, { recursive: true, mode: 0o700 });
  const legacy = row(Date.now());
  const legacyPath = await segment(f.logs, serialise(legacy));
  await f.call('sekundanten_start');
  const before = await familyRows(f.parent);
  const exported = await f.call('usage_export_sek');
  assert.equal(exported.structuredContent.status, developer ? 'exported' : 'empty');
  assert.equal(exported.content[1].text, usageExportTexts[developer ? 'exported' : 'empty'].sv);
  assert.deepEqual(Object.keys(exported.structuredContent).sort(), ['entries', 'file', 'status']);
  const current = await f.call('usage_log_status_sek');
  assert.deepEqual(current.structuredContent, { enabled: developer, choice: 'none', writable: developer ? 'yes' : 'unknown',
    oldestDay: developer ? before.map(value => value.at.slice(0, 10)).sort()[0] : null,
    newestDay: developer ? before.map(value => value.at.slice(0, 10)).sort().at(-1) : null, rows: before.length });
  assert.deepEqual(await familyRows(f.parent), before, 'export and status add no family rows');
  for (const secret of [f.root, f.logs, f.state, location]) {
    assert.equal(JSON.stringify(exported).includes(secret), false);
    assert.equal(JSON.stringify(current).includes(secret), false);
  }
  assert.equal(await readFile(legacyPath, 'utf8'), serialise(legacy), 'export leaves earlier rows unchanged');
  await assert.rejects(lstat(join(f.logs, 'usage-export.jsonl')), { code: 'ENOENT' });
  if (developer) {
    const values = (await readFile(join(f.parent, 'usage-export.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(values.length, exported.structuredContent.entries);
    for (const value of values) validateUsageRow(usageLogSettings({ version: '0.0.0', stateDirectory: f.state, developerMode: 'true', mode: 'local' }), value);
    assert.ok(values.some(value => value.kind === 'call' && value.tool === 'sekundanten_start'));
    assert.ok(values.every(value => value.session !== legacy.session), 'earlier rows are excluded');
    assert.ok(values.every(value => value.kind !== 'call' || !['usage_export_sek', 'usage_log_status_sek'].includes(value.tool)));
    await f.client.close();
    assert.equal((await familyRows(f.parent)).find(value => value.kind === 'connection.close').calls, 3, 'controls do not increase the session call count');
  } else {
    assert.equal(exported.structuredContent.entries, 0);
    await assert.rejects(lstat(f.parent), { code: 'ENOENT' });
  }
});

test('an ordinary connection can export retained family rows before a workspace choice', async t => {
  const kept = serialise(row(Date.now()));
  const f = await stdio(t, { developer: false, rows: kept });
  assert.deepEqual((await f.call('usage_export_sek')).structuredContent, result('exported', 1));
  assert.equal(await readFile(join(f.parent, 'usage-export.jsonl'), 'utf8'), kept);
  const status = await f.call('usage_log_status_sek');
  const day = JSON.parse(kept).at.slice(0, 10);
  assert.deepEqual(status.structuredContent, { enabled: false, choice: 'none', writable: 'unknown', oldestDay: day, newestDay: day, rows: 1 });
  assert.equal(await readFile(join(f.parent, 'usage-export.jsonl'), 'utf8'), kept);
});

for (const language of ['sv', 'en']) test(`export status wording follows the announced ${language} language without a path`, async t => {
  const f = await stdio(t, { language, rows: serialise(row(Date.now())) });
  const reply = await f.call('usage_export_sek');
  const status = await f.call('usage_log_status_sek');
  assert.deepEqual(JSON.parse(status.content[0].text), status.structuredContent);
  assert.match(status.content[1].text, language === 'en' ? /Usage log/ : /Användningslogg/);
  assert.match(status.content[1].text, language === 'en' ? /Can write: unknown\. No choice to stop logging is known to this connection\./ : /Kan skrivas: okänt\. Den här anslutningen känner inte till något val att stänga av loggningen\./);
  assert.equal(reply.content[1].text, usageExportTexts.exported[language]);
  for (const path of [f.logs, f.state, f.root]) assert.equal(JSON.stringify(reply).includes(path), false);
  assert.deepEqual(reply.structuredContent, result('exported', 1));
});

for (const language of ['sv', 'en']) test(`an unreadable logging choice reports off without naming an actor in ${language}`, async t => {
  const f = await stdio(t, { language });
  await mkdir(join(f.state, 'usage-choice.json'), { recursive: true, mode: 0o700 });
  const status = await f.call('usage_log_status_sek');
  assert.equal(status.structuredContent.choice, 'off');
  assert.match(status.content[1].text, language === 'en'
    ? /Logging is off\. An unreadable logging choice is also shown as off\./
    : /Loggningen är avstängd\. Ett loggningsval som inte kan läsas visas också som avstängt\./);
  assert.doesNotMatch(status.content[1].text, /by you|av dig/);
});

for (const options of [{ route: 'shell' }, { bridge: true }, { mode: 'box' },
  { profile: 'making-content-intelligible' }, { profile: 'reviewing-and-reworking-text' }])
  test(`unavailable usage controls are neither listed nor callable on launch ${JSON.stringify(options)}`, async t => {
    const f = await stdio(t, options);
    for (const name of ['usage_export_sek', 'usage_log_status_sek', ...options.bridge || options.route === 'shell' ? [] : ['usage_log_choice_sek']]) {
      assert.equal((await f.client.listTools()).tools.some(tool => tool.name === name), false);
      assert.equal((await f.call(name)).isError, true);
    }
    await assert.rejects(lstat(join(f.parent, 'usage-export.jsonl')), { code: 'ENOENT' });
  });

test('export refuses extra arguments before changing an existing export', async t => {
  const f = await stdio(t, { rows: serialise(row(Date.now())) });
  const path = join(f.parent, 'usage-export.jsonl'), previous = serialise(row(Date.now()));
  await writeFile(path, previous, { mode: 0o600 });
  for (const arguments_ of [{ destination: 'fabricated-elsewhere' }, { recipient: 'fabricated-recipient' }, { text: 'Fabricated private content' }])
    assert.equal((await f.call('usage_export_sek', arguments_)).isError, true);
  assert.equal(await readFile(path, 'utf8'), previous);
  assert.equal((await f.call('usage_log_status_sek', { destination: 'fabricated-elsewhere' })).isError, true);
});

test('the real tool reports a busy export with exactly three fields and fixed path-free wording', { timeout: testTime(15000) }, async t => {
  const f = await stdio(t, { rows: serialise(row(Date.now())) });
  const previous = join(f.parent, 'usage-export.jsonl'), previousBytes = serialise(row(Date.now()));
  await writeFile(previous, previousBytes, { mode: 0o600 });
  const release = await createUsageLock(usageLogSettings({ version: '0.0.0', stateDirectory: f.state,
    logDirectory: f.logs, developerMode: 'false', mode: 'local' })).acquire();
  try {
    const reply = await f.call('usage_export_sek');
    assert.deepEqual(reply.structuredContent, result('failed', 0));
    assert.equal(reply.isError, true);
    assert.equal(reply.content[1].text, usageExportTexts.failed.sv);
    assert.equal(JSON.stringify(reply).includes(f.logs), false);
    assert.equal(await readFile(previous, 'utf8'), previousBytes);
  } finally { await release(); }
});
