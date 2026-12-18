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
import { validDeclaredAction } from './contract-processes/declared-actions.mjs';
import { serviceIntroduction } from '../dist/shell-declarations.js';

const texts = familyTexts('Sekundanten');
async function configured(t, developer = true, language = 'en', choose = true) {
  const f = await fixture();
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const outer = await temporaryDirectory(t, 'sek-family-'), state = join(outer, 'state'), logs = join(outer, 'logs');
  const credential = await fixtureCredential(outer);
  const connect = async (route = 'client', language = 'en', bridge = false, logging = developer, preload) => {
    const client = new Client({ name: 'NOVA', version: '1' }, {
      capabilities: { experimental: { 'nova-ps-extension': { personLanguage: language } } },
    });
    cleanupAfterTest(t, () => client.close(), 'close');
    await client.connect(new StdioClientTransport({ command: process.execPath, stderr: 'pipe',
      args: [...(preload ? ['--import', new URL(preload).href] : []), 'dist/index.js', '--bundle', f.path, '--workspace-parent', f.root,
        ...(logging === 'absent' ? [] : ['--developer-mode', String(logging)]),
        '--log-dir', logs, ...(route === 'shell' ? ['--route', route, '--client-label', 'fabricated-shell'] : []),
        ...(bridge ? ['--connection-mode', 'bridged'] : [])],
      env: { ...process.env, ...credential, SEKUNDANTEN_STATE_DIR: state } }));
    return { client, call: (name, args = {}) => client.callTool({ name, arguments: args }) };
  };
  const peer = await connect('client', language);
  const location = join(f.root, 'Study');
  let setup;
  if (choose) {
    const asked = (await peer.call('init_workspace_sek', { location })).structuredContent;
    setup = await peer.call('init_workspace_sek', { location, confirm: asked.confirmation.token });
    assert.equal(setup.structuredContent.ok, true);
  }
  return { ...f, ...peer, connect, outer, logs, state, location, setup, parent: join(logs, 'usage-log') };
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
  assert.equal(choice.annotations.idempotentHint, false);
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

for (const language of ['sv', 'en']) test(`local bridged client logs with its first eligible notice in ${language}`, async t => {
  const f = await configured(t, false, language);
  await f.client.close();
  assert.deepEqual(await rows(f.parent), []);
  const peer = await f.connect('client', language, true, true);
  const first = await peer.call('sekundanten_start');
  assert.equal(first.structuredContent.ok, true);
  assert.equal(first.content[1]?.text, texts.start[language]);
  assert.deepEqual(JSON.parse(first.content[0].text), first.structuredContent);
  const names = (await peer.client.listTools()).tools.map(tool => tool.name);
  assert.ok(names.includes('usage_log_choice_sek'));
  assert.deepEqual((await peer.client.listTools()).tools.find(tool => tool.name === 'usage_log_choice_sek').annotations,
    { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
  for (const name of ['usage_export_sek', 'usage_log_status_sek', 'init_workspace_sek', 'init_context_sek']) assert.ok(!names.includes(name), name);
  const tree = await peer.call('workspace_tree_sek');
  assert.equal(tree.structuredContent.ok, true); assert.equal(tree.content.length, 1);
  await peer.client.close();
  const logged = await rows(f.parent);
  assert.equal(logged.filter(row => row.kind === 'connection.open').length, 1);
  assert.deepEqual(logged.filter(row => row.kind === 'call').map(row => row.tool), ['sekundanten_start', 'workspace_tree_sek']);
  assert.ok(logged.every(row => row.route === 'client' && row.client === 'nova'));
  assert.equal(logged.find(row => row.kind === 'connection.close').calls, 2);
});

test('local bridged client keeps recovery and persisted logging choices reachable without export', async t => {
  const f = await configured(t, false);
  await f.client.close();
  const peer = await f.connect('client', 'en', true, true);
  await peer.call('sekundanten_start');
  const names = (await peer.client.listTools()).tools.map(tool => tool.name);
  assert.ok(names.includes('usage_log_choice_sek'), 'the bridge offers the logging choice');
  assert.ok(!names.includes('usage_export_sek'));
  const broken = join(f.parent, `usage-${randomUUID()}.jsonl`);
  await writeFile(broken, 'Fabricated invalid complete row\n', { mode: 0o600 });
  const completed = await peer.call('workspace_tree_sek');
  assert.equal(completed.structuredContent.ok, true);
  assert.equal(completed.content.at(-1).text, texts.stop.en, 'a completed read remains available after logging fails');
  const blocked = await peer.call('workspace_tree_sek');
  assert.equal(blocked.isError, true);
  assert.deepEqual(JSON.parse(blocked.content[0].text), { ok: false, code: 'USAGE_LOG_UNUSABLE', message: texts.stop.en,
    personTexts: texts.stop, action: { tool: 'usage_log_choice_sek', action: 'continue_without_log' } });
  assert.equal((await peer.call('usage_log_choice_sek', { action: 'continue_without_log' })).structuredContent.persisted, true);
  const off = await peer.call('workspace_tree_sek');
  assert.equal(off.structuredContent.ok, true);
  assert.deepEqual(JSON.parse(off.content.at(-1).text), { personTexts: texts.offByChoice,
    message: texts.offByChoice.en, action: { tool: 'usage_log_choice_sek', action: 'continue_with_log' } });
  await rm(broken);
  assert.equal((await peer.call('usage_log_choice_sek', { action: 'continue_with_log' })).structuredContent.status, 'resumed');
  const before = (await rows(f.parent)).length;
  await peer.call('workspace_tree_sek');
  assert.ok((await rows(f.parent)).length > before);
  assert.equal((await peer.call('usage_log_choice_sek', { action: 'stop_log' })).structuredContent.persisted, true);
  const stopped = await rows(f.parent);
  await peer.call('workspace_tree_sek'); await peer.client.close();
  const later = await f.connect('client', 'en', true, true);
  const stillOff = await later.call('workspace_tree_sek');
  assert.equal(JSON.parse(stillOff.content.at(-1).text).message, texts.offByChoice.en);
  assert.deepEqual(await rows(f.parent), stopped, 'the stored off choice survives a bridge reconnect');
  assert.equal((await later.call('usage_log_choice_sek', { action: 'continue_with_log' })).structuredContent.status, 'resumed');
  await later.call('workspace_tree_sek'); await later.client.close();
  const logged = await rows(f.parent);
  assert.ok(logged.length > stopped.length);
  assert.ok(!logged.some(row => row.kind === 'call' && row.tool.startsWith('usage_')));
  assert.ok(logged.every(row => row.route === 'client'));
});

test('local bridged client waits for the recorded first workspace choice', async t => {
  const f = await configured(t, false, 'en', false);
  const early = await f.connect('client', 'en', true, true);
  const before = await early.call('sekundanten_start');
  assert.equal(before.content.length, 1);
  await early.client.close();
  assert.deepEqual(await rows(f.parent), [], 'an unready bridge has no connection or call rows, including at close');
  const peer = await f.connect('client', 'en', true, true);
  await peer.call('sekundanten_start');
  const asked = (await f.call('init_workspace_sek', { location: f.location })).structuredContent;
  const chosen = await f.call('init_workspace_sek', { location: f.location, confirm: asked.confirmation.token });
  assert.equal(chosen.structuredContent.ok, true);
  assert.deepEqual(await rows(f.parent), [], 'the ordinary setup connection writes no usage rows');
  const first = await peer.call('sekundanten_start');
  assert.equal(first.content[1]?.text, texts.start.en);
  await peer.client.close();
  const logged = await rows(f.parent);
  assert.equal(logged.filter(row => row.kind === 'connection.open').length, 1);
  assert.deepEqual(logged.filter(row => row.kind === 'call').map(row => row.tool), ['sekundanten_start']);
});

for (const logging of [false, 'absent']) test(`local bridged client stays unlogged with developer mode ${logging}`, async t => {
  const f = await configured(t);
  await f.client.close();
  const before = await rows(f.parent), peer = await f.connect('client', 'en', true, logging);
  const names = (await peer.client.listTools()).tools.map(tool => tool.name);
  for (const name of ['usage_log_choice_sek', 'usage_export_sek', 'usage_log_status_sek']) assert.ok(!names.includes(name));
  const first = await peer.call('sekundanten_start');
  assert.equal(first.content.length, 1);
  const broken = join(f.parent, `usage-${randomUUID()}.jsonl`);
  await writeFile(broken, 'Fabricated invalid complete row\n', { mode: 0o600 });
  assert.deepEqual(await peer.call('sekundanten_start'), first);
  await peer.client.close(); await rm(broken);
  assert.deepEqual(await rows(f.parent), before);
});

function loggingActions(reply, tools, language = 'en') {
  const actions = reply.actions?.filter(action => action.tool === 'usage_log_choice_sek') ?? [];
  assert.deepEqual(actions.map(action => action.args.action).sort(), ['continue_with_log', 'continue_without_log', 'stop_log']);
  for (const action of actions) {
    assert.equal(validDeclaredAction(action, tools, language, '0.0.45'), true, action.name);
    assert.deepEqual(Object.keys(action.args), ['action']);
    assert.deepEqual(action.inputSchema.required, ['action']);
    assert.deepEqual(action.inputSchema.properties.action.enum, [action.args.action]);
  }
  return Object.fromEntries(actions.map(action => [action.args.action, action]));
}

for (const language of ['sv', 'en']) for (const bridge of [false, true]) test(`local shell keeps its standing notice only in summary (${language}, bridged=${bridge})`, async t => {
  const f = await configured(t, false, language); await f.client.close();
  const peer = await f.connect('shell', language, bridge, true);
  const reply = await peer.call('describe_workspace_sek'), description = reply.structuredContent;
  assert.equal(description.summary[language], `${serviceIntroduction.summary[language]} ${texts.start[language]}`);
  assert.equal(description.declareAmendment, '0.0.45');
  assert.equal(reply.content.length, 1, 'the shell has no client first-reply notice');
  for (const key of ['description', 'dataLocationText', 'authenticationText', 'serviceName', 'message'])
    assert.ok(!JSON.stringify(description[key] ?? '').includes(texts.start[language]), key);
  const tools = (await peer.client.listTools()).tools;
  loggingActions(description, tools, language);
  assert.ok(!JSON.stringify(tools).includes(texts.start[language]));
  assert.ok(!peer.client.getInstructions().includes(texts.start[language]));
  assert.ok(!tools.some(tool => ['usage_export_sek', 'usage_log_status_sek'].includes(tool.name)));
  const start = await peer.call('sekundanten_start');
  assert.doesNotMatch(JSON.stringify(start.structuredContent.loggingNotice), /usage log|användningslogg/);
  await peer.call('workspace_tree_sek'); await peer.client.close();
  const logged = await rows(f.parent);
  assert.ok(logged.every(row => row.route === 'shell' && row.client === 'nova'));
  assert.deepEqual(logged.filter(row => row.kind === 'call').map(row => row.tool), ['describe_workspace_sek', 'sekundanten_start', 'workspace_tree_sek']);
  assert.equal(logged.find(row => row.kind === 'connection.close').calls, 3);
});

for (const bridge of [false, true]) test(`local shell declares working logging controls even on its first failed reply (bridged=${bridge})`, async t => {
  const f = await configured(t, false); await f.client.close();
  await mkdir(f.parent, { mode: 0o700 });
  const broken = join(f.parent, `usage-${randomUUID()}.jsonl`);
  await writeFile(broken, 'Fabricated invalid complete row\n', { mode: 0o600 });
  const peer = await f.connect('shell', 'en', bridge, true), tools = (await peer.client.listTools()).tools;
  assert.deepEqual(tools.find(tool => tool.name === 'usage_log_choice_sek').annotations,
    { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
  let blocked = await peer.call('describe_workspace_sek');
  assert.equal(blocked.isError, true, 'the unusable shell log stops the call');
  const stopped = JSON.parse(blocked.content[0].text);
  assert.equal(stopped.message, texts.stop.en);
  const actions = loggingActions(stopped, tools);
  const invoke = action => peer.call(action.tool, action.args);
  assert.equal((await invoke(actions.continue_without_log)).structuredContent.persisted, true);
  let description = (await peer.call('describe_workspace_sek')).structuredContent;
  assert.deepEqual(description.summary, serviceIntroduction.summary, 'an off choice removes the standing log claim');
  loggingActions(description, tools);
  await rm(broken);
  assert.equal((await invoke(actions.continue_with_log)).structuredContent.status, 'resumed');
  description = (await peer.call('describe_workspace_sek')).structuredContent;
  assert.ok(description.summary.en.includes(texts.start.en));
  await writeFile(broken, 'Fabricated invalid complete row\n', { mode: 0o600 });
  const completed = await peer.call('workspace_tree_sek');
  assert.equal(completed.structuredContent.ok, true);
  assert.equal(completed.content.at(-1).text, texts.stop.en);
  blocked = await peer.call('workspace_tree_sek');
  const failedActions = loggingActions(JSON.parse(blocked.content[0].text), tools);
  assert.equal((await invoke(failedActions.stop_log)).structuredContent.persisted, true, 'stop bypasses a stopped logging admission');
  description = (await peer.call('describe_workspace_sek')).structuredContent;
  assert.deepEqual(description.summary, serviceIntroduction.summary);
  await rm(broken);
  const before = await rows(f.parent);
  await peer.client.close();
  const later = await f.connect('shell', 'en', bridge, true);
  description = (await later.call('describe_workspace_sek')).structuredContent;
  assert.deepEqual(description.summary, serviceIntroduction.summary);
  assert.deepEqual(await rows(f.parent), before, 'off survives a shell reconnect');
  const restart = loggingActions(description, (await later.client.listTools()).tools).continue_with_log;
  assert.equal((await later.call(restart.tool, restart.args)).structuredContent.status, 'resumed');
  await later.call('workspace_tree_sek'); await later.client.close();
  assert.ok((await rows(f.parent)).length > before.length);
});

test('local shell waits for the recorded first workspace choice before logging or claiming a log', async t => {
  const f = await configured(t, false, 'en', false);
  const peer = await f.connect('shell', 'en', false, true);
  const first = await peer.call('describe_workspace_sek');
  assert.deepEqual(first.structuredContent.summary, serviceIntroduction.summary);
  assert.deepEqual(await rows(f.parent), []);
  const asked = (await f.call('init_workspace_sek', { location: f.location })).structuredContent;
  assert.equal((await f.call('init_workspace_sek', { location: f.location, confirm: asked.confirmation.token })).structuredContent.ok, true);
  const eligible = await peer.call('describe_workspace_sek');
  assert.ok(eligible.structuredContent.summary.en.includes(texts.start.en));
  await peer.client.close();
  assert.deepEqual((await rows(f.parent)).filter(row => row.kind === 'call').map(row => row.tool), ['describe_workspace_sek']);
});

test('local shell delivers the family reminder as separate reply text', async t => {
  const f = await configured(t, false); await f.client.close();
  const clock = join(f.outer, 'clock'); await writeFile(clock, '0', { mode: 0o600 });
  const preload = 'data:text/javascript,' + encodeURIComponent(`import { readFileSync } from 'node:fs'; const original = Date.now; Date.now = () => original() + Number(readFileSync(${JSON.stringify(clock)}, 'utf8'));`);
  const peer = await f.connect('shell', 'en', false, true, preload);
  const first = await peer.call('describe_workspace_sek');
  assert.equal(first.structuredContent.ok, true);
  assert.ok((await rows(f.parent)).length > 0, 'the shell records its first eligible call');
  assert.equal(first.content.length, 1);
  await writeFile(clock, String(8 * 86400_000));
  let due = await peer.call('workspace_tree_sek');
  assert.equal(due.structuredContent.ok, true);
  // Contention can skip a reminder or its initial marker. Advance beyond both
  // the retry back-off and reminder interval on up to three further attempts.
  for (let retry = 0; retry < 3 && !due.content.some(block => block.text === texts.reminder.en); retry++) {
    await writeFile(clock, String((retry + 2) * 8 * 86400_000));
    due = await peer.call('workspace_tree_sek');
    assert.equal(due.structuredContent.ok, true);
  }
  assert.equal(due.content.at(-1).text, texts.reminder.en);
});

for (const bridge of [false, true]) for (const logging of [false, 'absent']) test(`local shell is unlogged with developer mode ${logging} (bridged=${bridge})`, async t => {
  const route = 'shell';
  const f = await configured(t);
  await f.client.close();
  const before = await rows(f.parent);
  const peer = await f.connect(route, 'en', bridge, logging);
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
