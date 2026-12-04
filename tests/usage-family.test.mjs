import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { familyTexts } from '../dist/vendor/usage-log/src/usage-log.js';
import { fixture, temporaryDirectory, cleanupAfterTest } from './helpers.mjs';
import { fixtureCredential } from '../tools/fixture-credential.mjs';

const texts = familyTexts('Sekundanten');
async function configured(t, developer = true, language = 'en') {
  const f = await fixture();
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const outer = await temporaryDirectory(t, 'sek-family-'), state = join(outer, 'state'), logs = join(outer, 'logs');
  const credential = await fixtureCredential(outer);
  const connect = async (route = 'client', language = 'en', bridge = false) => {
    const client = new Client({ name: 'NOVA', version: '1' }, {
      capabilities: { experimental: { 'nova-ps-extension': { personLanguage: language } } },
    });
    cleanupAfterTest(t, () => client.close(), 'close');
    await client.connect(new StdioClientTransport({ command: process.execPath, stderr: 'pipe',
      args: ['dist/index.js', '--bundle', f.path, '--workspace-parent', f.root, '--developer-mode', String(developer),
        '--log-dir', logs, ...(route === 'shell' ? ['--route', route, '--client-label', 'fabricated-shell'] : []),
        ...(bridge ? ['--connection-mode', 'bridged'] : [])],
      env: { ...process.env, ...credential, SEKUNDANTEN_STATE_DIR: state } }));
    return { client, call: (name, args = {}) => client.callTool({ name, arguments: args }) };
  };
  const peer = await connect('client', language);
  const location = join(f.root, 'Study'), asked = (await peer.call('init_workspace_sek', { location })).structuredContent;
  const setup = await peer.call('init_workspace_sek', { location, confirm: asked.confirmation.token });
  assert.equal(setup.structuredContent.ok, true);
  return { ...f, ...peer, connect, logs, state, setup, parent: join(logs, 'usage-log') };
}
async function rows(parent) {
  const values = [];
  for (const entry of await readdir(parent, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return []; throw error;
  })) {
    const path = join(parent, entry.name);
    if (entry.isDirectory()) values.push(...await rows(path));
    else if (/^usage-[a-f0-9-]{36}\.jsonl$/.test(entry.name))
      values.push(...(await readFile(path, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse));
  }
  return values;
}

test('local developer choices recover a failed log without replaying saved work', async t => {
  const f = await configured(t);
  const tools = (await f.client.listTools()).tools;
  const choice = tools.find(tool => tool.name === 'usage_log_choice_sek');
  assert.ok(choice);
  assert.deepEqual(choice.inputSchema.properties.action.enum, ['continue_without_log', 'continue_with_log', 'stop_log']);
  assert.equal(choice.annotations.readOnlyHint, false);
  assert.equal(choice.annotations.destructiveHint, false);
  assert.equal(choice.annotations.openWorldHint, false);
  assert.ok(f.setup.content.some(block => block.text === texts.start.en));
  const before = await rows(f.parent);
  const broken = join(f.parent, `usage-${randomUUID()}.jsonl`);
  await writeFile(broken, 'Fabricated invalid complete row\n', { mode: 0o600 });
  const request = { operationId: randomUUID(), title: 'Fabricated saved work', text: 'Fabricated body.\n' };
  const saved = await f.call('own_work_create', request);
  assert.equal(saved.structuredContent.state, 'confirmed', 'a settle failure preserves the handler result');
  assert.equal(saved.content.at(-1).text, texts.stop.en);
  const blocked = await f.call('own_work_create', { ...request, operationId: randomUUID() });
  assert.equal(blocked.isError, true);
  assert.equal(blocked.structuredContent, undefined);
  assert.equal((await f.call('usage_log_status_sek')).structuredContent.writable, 'no', 'status bypasses a stopped admission');
  assert.deepEqual((await f.call('usage_export_sek')).structuredContent, { status: 'failed', file: 'usage-export.jsonl', entries: 0 }, 'export bypasses a stopped admission');
  const stop = JSON.parse(blocked.content[0].text);
  assert.deepEqual(stop, { ok: false, code: 'USAGE_LOG_UNUSABLE', message: texts.stop.en,
    personTexts: texts.stop, action: { tool: 'usage_log_choice_sek', action: 'continue_without_log' } });
  assert.equal((await f.call('usage_log_choice_sek', { action: 'continue_without_log' })).structuredContent.status, 'continued');
  const replay = await f.call('own_work_create', request);
  assert.equal(replay.structuredContent.state, 'confirmed');
  assert.equal(replay.content.at(-1).text, JSON.stringify({ personTexts: texts.offByChoice,
    message: texts.offByChoice.en, action: { tool: 'usage_log_choice_sek', action: 'continue_with_log' } }));
  assert.equal((await f.call('own_work_list', { workspaceId: saved.structuredContent.target.workspaceId })).structuredContent.documents.length, 1, 'admission did not run the blocked save');
  assert.equal((await readFile(join(f.state, 'usage-choice.json'), 'utf8')).includes('"choice":"off"'), true);
  await rm(broken);
  assert.equal((await f.call('usage_log_choice_sek', { action: 'continue_with_log' })).structuredContent.status, 'resumed');
  await f.call('sekundanten_start');
  const logged = await rows(f.parent);
  assert.ok(logged.length > before.length);
  assert.ok(logged.some(row => row.kind === 'call' && row.tool === 'sekundanten_start'), 'resuming must record the next ordinary call');
  assert.ok(!logged.some(row => row.kind === 'call' && row.tool.startsWith('usage_')));
  assert.equal((await f.call('usage_log_choice_sek', { action: 'stop_log' })).structuredContent.status, 'continued');
  const stopped = await rows(f.parent);
  const status = (await f.call('usage_log_status_sek')).structuredContent;
  assert.equal(status.choice, 'off'); assert.equal(status.rows, stopped.length);
  const exported = (await f.call('usage_export_sek')).structuredContent;
  assert.equal(exported.status, 'exported'); assert.equal(exported.entries, stopped.length, 'export remains available while off by choice');
  await f.call('sekundanten_start');
  await f.client.close();
  assert.deepEqual(await rows(f.parent), stopped);
});

for (const [route, bridge] of [['shell', false], ['client', true], ['shell', true]]) test(`${route} (bridged: ${bridge}) has no usage notices, rows or stop even with an unusable log`, async t => {
  const f = await configured(t);
  await f.client.close();
  const before = await rows(f.parent);
  const peer = await f.connect(route, 'en', bridge);
  for (const name of ['usage_log_choice_sek', 'usage_export_sek', 'usage_log_status_sek']) {
    assert.ok(!(await peer.client.listTools()).tools.some(tool => tool.name === name));
    assert.equal((await peer.call(name)).isError, true);
  }
  const tool = route === 'shell' ? 'describe_workspace_sek' : 'sekundanten_start';
  const first = await peer.call(tool);
  assert.equal(first.structuredContent.ok, true);
  assert.equal(first.content.length, 1);
  const start = (await peer.call('sekundanten_start')).structuredContent;
  for (const reply of [first.structuredContent, start]) {
    assert.doesNotMatch(JSON.stringify({ summary: reply.summary, loggingNotice: reply.loggingNotice, say: reply.say }), /usage log|usage entry|användningslogg/);
  }
  assert.deepEqual(await rows(f.parent), before);
  const broken = join(f.parent, `usage-${randomUUID()}.jsonl`);
  await writeFile(broken, 'Fabricated invalid complete row\n', { mode: 0o600 });
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await peer.call(tool);
    assert.equal(reply.structuredContent.ok, true);
    assert.deepEqual(reply, first, 'logging failure leaves the reply unchanged');
  }
  await peer.client.close();
  await rm(broken);
  assert.deepEqual(await rows(f.parent), before, 'no connection or call rows on an excluded route');
});

test('ordinary mode offers export and status without a choice tool or family store', async t => {
  const f = await configured(t, false);
  const names = (await f.client.listTools()).tools.map(tool => tool.name);
  assert.ok(!names.includes('usage_log_choice_sek'));
  assert.ok(names.includes('usage_export_sek'));
  assert.ok(names.includes('usage_log_status_sek'));
  assert.equal((await f.call('usage_log_status_sek')).structuredContent.enabled, false);
  assert.equal((await f.call('usage_export_sek')).structuredContent.status, 'empty');
  assert.equal(f.setup.content.length, 1);
  assert.deepEqual(await rows(f.parent), []);
  assert.ok(!(await readdir(f.logs)).includes('usage-log'));
});

for (const language of ['sv', 'en']) test(`logging choices explain every outcome in ${language}`, async t => {
  const f = await configured(t, true, language);
  const say = async (action, status, wording, persisted) => {
    const reply = await f.call('usage_log_choice_sek', { action });
    assert.deepEqual(reply.structuredContent, { status, ...(persisted === undefined ? {} : { persisted }) });
    assert.equal(reply.content[1]?.text, wording[language]);
    assert.deepEqual(JSON.parse(reply.content[0].text), reply.structuredContent);
    return reply;
  };
  const continued = { sv: 'Du kan fortsätta utan användningsloggen.', en: 'You can continue without the usage log.' };
  await say('continue_without_log', 'not-asked', {
    sv: 'Det går inte att göra det här valet nu, så användningsloggen har inte ändrats.',
    en: 'This choice is not available now, so usage logging has not changed.',
  });
  await say('continue_with_log', 'already', { sv: 'Användningsloggen är redan på.', en: 'Usage logging is already on.' });
  await say('stop_log', 'continued', continued, true);
  await say('continue_without_log', 'already', { sv: 'Användningsloggen är redan avstängd.', en: 'Usage logging is already off.' });
  const broken = join(f.parent, `usage-${randomUUID()}.jsonl`);
  await writeFile(broken, 'Fabricated invalid complete row\n', { mode: 0o600 });
  const stopped = await say('continue_with_log', 'stopped', {
    sv: 'Användningsloggen kunde inte slås på.', en: 'The usage log could not be turned on.',
  });
  assert.equal(stopped.content.at(-1).text, texts.stop[language]);
  await say('continue_without_log', 'continued', continued, true);
  await rm(broken);
  await say('continue_with_log', 'resumed', { sv: 'Användningsloggen är på igen.', en: 'Usage logging is on again.' });
  await mkdir(join(f.state, 'usage-choice.json'), { mode: 0o700 });
  await say('stop_log', 'continued', {
    sv: 'Du kan fortsätta utan användningsloggen i den här anslutningen, men valet kunde inte sparas. Användningsloggen kan slås på igen efter en omstart.',
    en: 'You can continue without the usage log in this connection, but the choice could not be saved. Usage logging may start again after a restart.',
  }, false);
});

test('legacy startup expiry still runs without appending new rows to the old store', async t => {
  const f = await configured(t);
  await f.client.close();
  const base = { kind: 'connection.open', session: randomUUID(), route: 'client', client: 'unknown', serviceVersion: '0.0.0' };
  const fresh = join(f.logs, `usage-${randomUUID()}.jsonl`), old = join(f.logs, `usage-${randomUUID()}.jsonl`);
  const kept = JSON.stringify({ ...base, at: new Date().toISOString() }) + '\n';
  await writeFile(fresh, kept, { mode: 0o600 });
  await writeFile(old, JSON.stringify({ ...base, at: new Date(Date.now() - 31 * 86400_000).toISOString() }) + '\n', { mode: 0o600 });
  const peer = await f.connect(); await peer.call('sekundanten_start');
  const exported = await peer.call('usage_export_sek');
  const values = (await readFile(join(f.parent, 'usage-export.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(values.length, exported.structuredContent.entries);
  assert.ok(values.every(value => value.session !== base.session), 'legacy rows are not exported after startup expiry');
  await peer.client.close();
  assert.equal(await readFile(fresh, 'utf8'), kept);
  await assert.rejects(readFile(old), { code: 'ENOENT' });
  const legacy = [];
  for (const entry of await readdir(f.logs, { withFileTypes: true })) {
    if (entry.isFile() && /^usage-[a-f0-9-]{36}\.jsonl$/.test(entry.name)) legacy.push(entry.name);
    if (entry.isDirectory() && /^[a-f0-9-]{36}$/.test(entry.name))
      assert.deepEqual((await readdir(join(f.logs, entry.name))).filter(name => /^usage-.*\.jsonl$/.test(name)), []);
  }
  assert.deepEqual(legacy, [fresh.slice(f.logs.length + 1)]);
});
