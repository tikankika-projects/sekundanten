import assert from 'node:assert/strict';
import { cp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { initWorkspace } from '../vendor/init-basis/basis.mjs';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { incompleteWorkspaceSetup, workspaceResumeQuestion } from '../dist/person-texts.js';
import { callLineSchema } from '../dist/workspace-logs.js';
import { hasSetupProposal } from '../dist/setup-proposal.js';
import { fixtureCredential } from '../tools/fixture-credential.mjs';
import { cleanupAfterTest, drainStdioStderr, fixture, methodTools, snapshot, temporaryDirectory } from './helpers.mjs';
import { testTime } from './time.mjs';

const reservation = '.init-workspace-reservation.json';
const version = JSON.parse(await readFile('dist/build.json', 'utf8')).version;

test('a PARTIAL set-up proposal requires a non-empty confirmation token', () => {
  for (const confirmation of [undefined, {}, { token: '' }])
    assert.equal(hasSetupProposal({ code: 'PARTIAL', proposal: {}, confirmation }), false);
  assert.equal(hasSetupProposal({ code: 'PARTIAL', confirmation: { token: ['fabricated', 'token'].join('-') } }), true);
});

async function callRows(root) {
  const bytes = await readFile(join(root, '_system/logs/calls.jsonl'), 'utf8')
    .catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
  return bytes.split('\n').slice(0, -1).map(line => callLineSchema.parse(JSON.parse(line)));
}

async function resumeFixture(t) {
  const bundle = await fixture();
  cleanupAfterTest(t, () => rm(bundle.root, { recursive: true, force: true }));
  const parent = await temporaryDirectory(t, 'resume-fiction-');
  const home = join(parent, 'home'), allowed = join(home, 'allowed'), state = join(parent, 'state');
  const packageRoot = join(parent, 'package'), diagnostics = join(parent, 'diagnostics');
  await mkdir(allowed, { recursive: true }); await mkdir(packageRoot);
  await mkdir(diagnostics, { mode: 0o700 });
  // Run unchanged compiled code; every installed source and delivered text is fabricated.
  await cp('dist', join(packageRoot, 'dist'), { recursive: true });
  for (const name of ['init-basis', 'ps-metadata-001'])
    await cp(join('vendor', name), join(packageRoot, 'vendor', name), { recursive: true });
  await symlink(resolve('node_modules'), join(packageRoot, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(join(packageRoot, 'package.json'), '{"type":"module"}\n');
  await cp(bundle.path, join(packageRoot, 'method-manifest.json'));
  const layout = JSON.parse(await readFile('workspace-layout.json', 'utf8'));
  layout.layout.files = layout.layout.files.filter(file => ['mallar/kontext.md', 'mallar/manifest.md'].includes(file.path));
  assert.equal(layout.layout.files.length, 2);
  for (const [index, file] of layout.layout.files.entries()) {
    file.source = `fixtures/template-${index}.md`;
    await mkdir(join(packageRoot, dirname(file.source)), { recursive: true });
    await writeFile(join(packageRoot, file.source), `# Fabricated template ${index}\n\nConstructed software fixture.\n`);
  }
  await writeFile(join(packageRoot, 'workspace-layout.json'), JSON.stringify(layout));
  await cp('context-declaration.json', join(packageRoot, 'context-declaration.json'));
  await writeFile(join(packageRoot, 'course-layout.json'), JSON.stringify({ layout: '2', folders: ['material'], reserved: [], earlier: [], copies: [], record: 'project_state.json' }));
  await writeFile(join(packageRoot, 'course-kinds.json'), JSON.stringify({ kinds: [{ id: 'material', name: 'Fabricated material', description: 'Constructed material.', folder: 'material' }] }));
  const init = await WorkspaceInit.configure(packageRoot, allowed, version, { stateDir: state });
  const anchor = join(allowed, 'completed-study'), root = join(allowed, 'interrupted-study');
  const proposal = await init.run({ location: anchor });
  assert.equal((await init.run({ location: anchor, confirm: proposal.confirmation.token })).ok, true);
  // A completed binding makes refusal logging observable without putting a service log in the partial folder.
  const expectedRows = new Map([[anchor, 0], [root, 0]]);
  const seed = async (stage = `file:${init.config.layout.files[0].path}`) => {
    const reply = await initWorkspace(init.config, { location: root }, {
      askHost: async () => 'accept',
      afterStep: step => { if (step === stage) throw Error('Fabricated interruption'); },
    });
    assert.equal(reply.code, 'PARTIAL'); assert.equal(reply.effect, 'unknown');
    assert.equal(reply.confirmation, undefined); return reply;
  };
  const connect = async ({ mode = 'local', hostAnswer } = {}) => {
    const questions = [];
    const client = new Client({ name: 'fabricated-resume-proof', version: '1' }, { capabilities: {
      ...(hostAnswer ? { elicitation: { form: {} } } : {}),
      experimental: { 'nova-ps-extension': { personLanguage: 'en' } },
    } });
    if (hostAnswer) client.setRequestHandler(ElicitRequestSchema, request => {
      questions.push(request.params.message); return hostAnswer();
    });
    let credential = {};
    if (mode === 'box') {
      const credentials = join(home, 'credentials'); await mkdir(credentials);
      credential = await fixtureCredential(credentials);
    }
    const transport = new StdioClientTransport({ command: process.execPath, cwd: process.cwd(), stderr: 'pipe',
      args: [join(packageRoot, 'dist/index.js'), '--bundle', bundle.path, '--workspace-parent', allowed,
        '--route', 'client', '--mode', mode, '--client-label', 'resume-proof', '--log-dir', diagnostics],
      env: { ...process.env, HOME: home, USERPROFILE: home, SEKUNDANTEN_STATE_DIR: state, ...credential } });
    cleanupAfterTest(t, () => client.close(), 'close');
    const stderr = drainStdioStderr(transport);
    try { await client.connect(transport); }
    catch (error) { throw Error(`Fabricated server failed to start: ${stderr().text}`, { cause: error }); }
    assert.ok(transport.pid);
    const call = async (tool, args = {}, logAt) => {
      const envelope = await client.callTool({ name: tool, arguments: args });
      const reply = envelope.structuredContent;
      assert.ok(reply, 'A real server reply supplies its structured result');
      assert.deepEqual(JSON.parse(envelope.content[0].text), reply);
      if (logAt) {
        const count = expectedRows.get(logAt) + 1, deadline = Date.now() + testTime(10000);
        expectedRows.set(logAt, count);
        while ((await callRows(logAt)).length < count) {
          assert.ok(Date.now() < deadline, 'The call-log row must drain'); await pause(10);
        }
        const row = (await callRows(logAt)).at(-1);
        assert.equal(row.tool, tool); assert.equal(row.outcome, envelope.isError ? 'error' : 'ok');
        assert.equal(row.code, reply.code ?? reply.metadataWarning ?? null);
        assert.deepEqual(row.caller, { route: 'client', client: 'resume-proof' });
        assert.equal(row.path, undefined); assert.ok(row.resultBytes > 0);
      }
      for (const [path, count] of expectedRows) {
        const rows = await callRows(path);
        assert.equal(rows.length, count, `Exactly the expected calls are logged at ${path}`);
        assert.equal(new Set(rows.map(row => row.callId)).size, rows.length);
      }
      return { ...reply, isError: envelope.isError ?? false };
    };
    return { client, call, questions };
  };
  return { parent, root, anchor, state, init, seed, connect };
}

for (const stage of ['folders', 'files']) test(`real stdio resumes an interrupted ${stage} prefix only after yes`, { timeout: testTime(60000) }, async t => {
  const f = await resumeFixture(t);
  const interrupted = await f.seed(stage === 'folders' ? 'folder:mallar' : undefined);
  const before = await snapshot(f.root), originalReservation = await readFile(join(f.root, reservation));
  const { call } = await f.connect();
  const offered = await call('init_workspace_sek', { location: f.root }, f.anchor);
  assert.equal(offered.code, 'PARTIAL'); assert.equal(offered.effect, 'none');
  assert.equal(offered.isError, false);
  assert.equal(offered.workspace.ref, interrupted.workspace.ref);
  assert.deepEqual(offered.personTexts, workspaceResumeQuestion);
  assert.equal(offered.message, workspaceResumeQuestion.en);
  assert.match(offered.confirmation.token, /^[A-Za-z0-9_-]{22}$/);
  assert.deepEqual(await snapshot(f.root), before);
  for (const confirm of [true, 'fabricated-invalid-token']) {
    const invalid = await call('init_workspace_sek', { location: f.root, confirm }, f.anchor);
    assert.equal(invalid.code, 'PARTIAL'); assert.equal(invalid.effect, 'none'); assert.equal(invalid.isError, true);
    assert.equal(invalid.confirmation, undefined); assert.deepEqual(invalid.created, []);
    assert.deepEqual(invalid.personTexts, incompleteWorkspaceSetup); assert.equal(invalid.message, incompleteWorkspaceSetup.en);
    assert.deepEqual(await snapshot(f.root), before);
  }
  const declined = await call('init_workspace_sek', { location: f.root, confirm: false }, f.anchor);
  assert.equal(declined.code, 'PARTIAL'); assert.equal(declined.effect, 'none');
  assert.equal(declined.isError, true);
  assert.deepEqual(declined.created, []); assert.equal(declined.confirmation, undefined);
  assert.deepEqual(declined.personTexts, incompleteWorkspaceSetup); assert.equal(declined.message, incompleteWorkspaceSetup.en);
  assert.deepEqual(await snapshot(f.root), before);
  const renewed = await call('init_workspace_sek', { location: f.root }, f.anchor);
  assert.equal(renewed.code, 'PARTIAL'); assert.equal(renewed.effect, 'none'); assert.equal(renewed.isError, false);
  assert.deepEqual(renewed.personTexts, workspaceResumeQuestion); assert.equal(renewed.message, workspaceResumeQuestion.en);
  assert.match(renewed.confirmation.token, /^[A-Za-z0-9_-]{22}$/);
  assert.notEqual(renewed.confirmation.token, offered.confirmation.token);
  assert.deepEqual(await snapshot(f.root), before);
  const stale = await call('init_workspace_sek', { location: f.root, confirm: offered.confirmation.token }, f.anchor);
  assert.equal(stale.code, 'PARTIAL'); assert.equal(stale.effect, 'none'); assert.equal(stale.isError, true);
  assert.equal(stale.confirmation, undefined); assert.deepEqual(stale.created, []);
  assert.deepEqual(stale.personTexts, incompleteWorkspaceSetup); assert.equal(stale.message, incompleteWorkspaceSetup.en);
  assert.deepEqual(await snapshot(f.root), before);
  const finished = await call('init_workspace_sek', { location: f.root, confirm: renewed.confirmation.token }, f.root);
  assert.equal(finished.ok, true); assert.equal(finished.alreadyInitialised, false); assert.equal(finished.confirmedBy, 'token');
  assert.equal(finished.workspace.ref, interrupted.workspace.ref); assert.equal(finished.pointer, 'written');
  const earlier = new Set(before.map(([path]) => path));
  for (const path of finished.created) assert.equal(earlier.has(path), false, 'Only missing entries are reported as created');
  for (const [path, bytes] of before) if (bytes !== 'folder')
    assert.deepEqual(await readFile(join(f.root, path)), Buffer.from(bytes, 'base64'), `Earlier bytes preserved: ${path}`);
  assert.deepEqual(await readFile(join(f.root, reservation)), originalReservation);
  const marker = JSON.parse(await readFile(join(f.root, '.sekundanten.json'), 'utf8'));
  assert.equal(marker.workspace, interrupted.workspace.ref); assert.equal(marker.createdAt, JSON.parse(originalReservation).createdAt);
  const completed = await snapshot(f.root);
  const again = await call('init_workspace_sek', { location: f.root }, f.root);
  assert.equal(again.ok, true); assert.equal(again.alreadyInitialised, true); assert.equal(again.confirmation, undefined);
  assert.deepEqual(again.created, []); assert.equal(again.pointer, 'kept');
  const withoutCalls = rows => rows.filter(([path]) => path !== '_system/logs/calls.jsonl');
  assert.deepEqual(withoutCalls(await snapshot(f.root)), withoutCalls(completed));
  assert.equal((await call('sekundanten_start', {}, f.root)).workspaceRef, interrupted.workspace.ref);
});

test('real stdio keeps the resume question after host decline and accepts only the fallback-token yes', { timeout: testTime(60000) }, async t => {
  const f = await resumeFixture(t); await f.seed();
  const before = await snapshot(f.root);
  const { call, questions } = await f.connect({ hostAnswer: () => ({ action: 'decline' }) });
  const offered = await call('init_workspace_sek', { location: f.root }, f.anchor);
  assert.deepEqual(questions, [`${workspaceResumeQuestion.en}: ${f.root}`]);
  assert.equal(offered.code, 'PARTIAL'); assert.equal(offered.effect, 'none');
  assert.equal(offered.isError, false);
  assert.deepEqual(offered.personTexts, workspaceResumeQuestion); assert.equal(offered.message, workspaceResumeQuestion.en);
  assert.match(offered.confirmation.token, /^[A-Za-z0-9_-]{22}$/);
  assert.deepEqual(await snapshot(f.root), before);
  const finished = await call('init_workspace_sek', { location: f.root, confirm: offered.confirmation.token }, f.root);
  assert.equal(finished.ok, true); assert.equal(finished.confirmedBy, 'token'); assert.equal(questions.length, 1);
});

for (const fault of ['extra file', 'truncated file']) test(`real stdio refuses an interrupted prefix: ${fault}`, { timeout: testTime(60000) }, async t => {
  const f = await resumeFixture(t); await f.seed();
  if (fault === 'extra file') await writeFile(join(f.root, 'foreign.txt'), 'Fabricated foreign material.\n');
  else await writeFile(join(f.root, f.init.config.layout.files[0].path), '# Fab');
  const before = await snapshot(f.root);
  const { call, questions } = await f.connect({ hostAnswer: () => ({ action: 'accept', content: { confirm: true } }) });
  for (const args of [{}, { confirm: true }]) {
    const reply = await call('init_workspace_sek', { location: f.root, ...args }, f.anchor);
    assert.equal(reply.code, 'PARTIAL'); assert.equal(reply.effect, 'none'); assert.deepEqual(reply.created, []);
    assert.equal(reply.isError, true);
    assert.equal(reply.confirmation, undefined); assert.deepEqual(reply.personTexts, incompleteWorkspaceSetup);
    assert.equal(reply.message, incompleteWorkspaceSetup.en); assert.deepEqual(questions, []);
    assert.deepEqual(await snapshot(f.root), before);
  }
});

test('box retains its partial judgement and real stdio exposes no resume operation or call-log writes', { timeout: testTime(60000) }, async t => {
  const f = await resumeFixture(t); await f.seed();
  const before = await snapshot(f.root);
  // Box has no MCP init tool. Check its unchanged basis PARTIAL directly on the identical interrupted prefix.
  const reply = await initWorkspace({ ...f.init.config, mode: 'box', boxRoot: f.root }, {});
  assert.equal(reply.code, 'PARTIAL'); assert.equal(reply.effect, 'none');
  assert.equal(reply.confirmation, undefined); assert.deepEqual(reply.created, []);
  assert.deepEqual(await snapshot(f.root), before);
  // Feed that real box judgement through SEK's reply adapter; box exposes no MCP init call.
  const basis = f.init.basis;
  try {
    f.init.basis = { ...basis, initWorkspace: async () => reply };
    const adapted = await f.init.run({ location: f.root });
    assert.equal(adapted.mode, 'box'); assert.equal(adapted.code, 'PARTIAL'); assert.equal(adapted.effect, 'none');
    assert.deepEqual(adapted.personTexts, incompleteWorkspaceSetup); assert.equal(adapted.message, incompleteWorkspaceSetup.sv);
    assert.equal(adapted.confirmation, undefined); assert.equal(hasSetupProposal(adapted), false);
    assert.deepEqual(await snapshot(f.root), before);
  } finally { f.init.basis = basis; }
  // Its real read-only surface follows the completed pointer and cannot choose the markerless partial folder.
  const { client, call, questions } = await f.connect({ mode: 'box', hostAnswer: () => ({ action: 'accept', content: { confirm: true } }) });
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(), ['describe_workspace_sek', 'file_read_sek', ...methodTools, 'workspace_file_sek', 'workspace_tree_sek', 'ai_request_done_sek', 'ai_request_drop_sek', 'memos_read_sek', 'ai_requests_read_sek', 'next_step_sek', 'operation_lookup_sek'].sort());
  assert.equal((await call('describe_workspace_sek')).readOnly, false);
  // A recorded workspace with a missing folder still reports the existing PARTIAL over real stdio.
  await rm(join(f.anchor, 'Osorterat'), { recursive: true });
  const damaged = await snapshot(f.anchor), partial = await call('describe_workspace_sek');
  assert.equal(partial.ok, false); assert.equal(partial.code, 'PARTIAL'); assert.equal(partial.readOnly, false);
  assert.equal(partial.isError, true);
  assert.equal(partial.confirmation, undefined); assert.deepEqual(questions, []);
  assert.deepEqual(await snapshot(f.anchor), damaged); assert.deepEqual(await snapshot(f.root), before);
});
