import { workspaceReadRef } from '../dist/workspace-read.js';
import { testTime } from './time.mjs';
import { pathToFileURL } from 'node:url';
import { cleanupAfterTest, writerReplyDiagnostic as replyJSON, writerRetryForTest } from './helpers.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { callLineSchema, eventLineSchema, workspaceLogLimit } from '../dist/workspace-logs.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { checkoutDiagnostics, fixture, hash, parseRows, snapshot, temporaryDirectory } from './helpers.mjs';

async function until(read, message) {
  const deadline = Date.now() + testTime(10000);
  while (true) {
    const result = await read();
    if (result) return result;
    assert.ok(Date.now() < deadline, message);
    await pause(10);
  }
}
const jsonLines = bytes => bytes.toString().trim().split('\n').filter(Boolean).map(JSON.parse);
const waitingJsonLines = bytes => parseRows(bytes, { completeLinesOnly: true });
const contents = path => readFile(path).catch(error => { if (error.code === 'ENOENT') return Buffer.alloc(0); throw error; });
const withoutRuntime = ({ instance, runtimeId, ...reply }) => reply;

test('four real stdio servers race set-up and upgrades, read an in-flight pointer, share saves and rotate logs; killed holders release ownership', { timeout: testTime(300000) }, async t => {
  const started = performance.now(), retry = writerRetryForTest(t);
  const peers = [];
  // The shared hook attempts every close before removing fixtures.
  cleanupAfterTest(t, () => Promise.all(peers.map(peer => peer.client.close())), 'close');
  // This runs wherever the suite runs, without a platform skip. Linux and Windows
  // exercise their selected backend; native Windows behaviour awaits its run.
  const f = await fixture();
  cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
  const parent = await temporaryDirectory(t, 'process-fixture-');
  const home = join(parent, 'home'), allowed = join(home, 'allowed');
  const state = join(parent, 'state'), packageRoot = join(parent, 'package');
  await mkdir(allowed, { recursive: true }); await mkdir(packageRoot);
  // Copy the built server unchanged. Only installed layout sources are fabricated;
  // no authored methodology is read or delivered by this fixture.
  await cp(resolve('dist'), join(packageRoot, 'dist'), { recursive: true });
  await cp(resolve('vendor/init-basis'), join(packageRoot, 'vendor/init-basis'), { recursive: true });
  await symlink(resolve('node_modules'), join(packageRoot, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(join(packageRoot, 'package.json'), '{"type":"module"}');
  const layout = JSON.parse(await readFile('workspace-layout.json', 'utf8'));
  layout.layout.files = layout.layout.files.filter(file => ['mallar/kontext.md', 'mallar/manifest.md'].includes(file.path));
  for (const [index, file] of layout.layout.files.entries()) {
    file.source = `fixtures/template-${index}.md`;
    await mkdir(join(packageRoot, dirname(file.source)), { recursive: true });
    await writeFile(join(packageRoot, file.source), '# Fabricated template\n\nSoftware fixture only.\n');
  }
  await writeFile(join(packageRoot, 'workspace-layout.json'), JSON.stringify(layout));
  await cp('context-declaration.json', join(packageRoot, 'context-declaration.json'));
  await writeFile(join(packageRoot, 'course-layout.json'), JSON.stringify({ layout: '2', folders: ['material'], reserved: [], earlier: [], copies: [], record: 'project_state.json' }));
  await writeFile(join(packageRoot, 'course-kinds.json'), JSON.stringify({ kinds: [{ id: 'material', name: 'Fabricated material', description: 'Constructed course material.', folder: 'material' }] }));
  const diagnostics = await checkoutDiagnostics(t, 'processes');
  for (let index = 0; index < 4; index++) {
    const label = index % 2 ? 'nova' : 'stdio';
    const client = new Client({ name: 'fabricated-process-proof', version: '1' });
    const observed = join(parent, `observed-${index}.jsonl`);
    const hold = join(parent, `hold-${index}`), ready = join(parent, `ready-${index}`);
    const transport = new StdioClientTransport({ command: process.execPath, cwd: process.cwd(), stderr: 'pipe',
      args: ['--import', pathToFileURL(resolve('tests/process-observer.mjs')).href, join(packageRoot, 'dist/index.js'), '--bundle', f.path,
        '--workspace-parent', allowed, '--log-dir', diagnostics, '--client-label', label],
      env: { ...process.env, HOME: home, USERPROFILE: home, SEKUNDANTEN_STATE_DIR: state,
        SEK_PROCESS_PACKAGE: packageRoot, SEK_PROCESS_SETUP_ROOT: join(allowed, 'second-study'), SEK_PROCESS_OBSERVED: observed, SEK_PROCESS_HOLD: hold, SEK_PROCESS_READY: ready } });
    const peer = { client, transport, observed, hold, ready, label, calls: 0 };
    peers.push(peer);
    let stderr = '';
    transport.stderr.on('data', bytes => { stderr += bytes; });
    try { await client.connect(transport); }
    catch (error) { throw new Error(`Server start failed: ${stderr}`, { cause: error }); }
    assert.ok(transport.pid);
    peer.call = async (name, args = {}) => {
      peer.calls++;
      const reply = await client.callTool({ name, arguments: args,
        _meta: { caller: { route: 'teacher', client: label === 'nova' ? 'stdio' : 'nova' } } }, undefined, { timeout: testTime(60000) });
      assert.ok(reply.structuredContent, `structured reply for ${name}: ${replyJSON(reply)}`);
      return reply.structuredContent;
    };
    peer.write = (name, request) => retry(args => peer.call(name, args), request);
  }
  assert.equal(new Set(peers.map(peer => peer.transport.pid)).size, 4);
  const root = join(allowed, 'study');
  const tools = await peers[0].client.listTools();
  const unbound = withoutRuntime(await peers[0].call('sekundanten_start'));
  assert.equal(unbound.workspaceRef, null, replyJSON(unbound));
  for (const peer of peers) {
    assert.deepEqual(await peer.client.listTools(), tools, 'client label changes no tool or declaration');
    assert.equal(peer.client.getInstructions(), peers[0].client.getInstructions());
    const described = await peer.call('sekundanten_start');
    assert.deepEqual(withoutRuntime(described), unbound, 'client label changes no start field: ' + replyJSON(described));
  }

  const proposals = await Promise.all(peers.map(peer => peer.call('init_workspace_sek', { location: root })));
  for (const reply of proposals) assert.equal(reply.code, 'NEEDS_CONFIRMATION', replyJSON(reply));
  const setups = await Promise.all(peers.map((peer, index) => peer.call('init_workspace_sek', { location: root, confirm: proposals[index].confirmation.token })));
  const created = setups.filter(reply => reply.ok && !reply.alreadyInitialised);
  assert.equal(created.length, 1, replyJSON(setups));
  const workspace = created[0].workspace.ref;
  for (const reply of setups) {
    if (reply.ok) assert.equal(reply.workspace.ref, workspace, replyJSON(reply));
    else {
      // A competing inspection can observe set-up in progress. It must make no
      // completion claim; the following read proves the final shared workspace.
      assert.ok(['BUSY', 'PARTIAL', 'UNKNOWN'].includes(reply.code), replyJSON(reply));
      t.diagnostic(`Set-up loser: ${reply.code}, step ${reply.step ?? 'absent'}, reference ${reply.workspace.ref === null ? 'absent' : 'present'}, effect ${reply.effect}`);
      // vendor/init-basis/basis.mjs:866 derives effect from writing; its read-only inspection
      // can return UNKNOWN with none, while a failed writer reports unknown.
      if (reply.code === 'UNKNOWN' && reply.step === 'inspection') assert.ok(['none', 'unknown'].includes(reply.effect), replyJSON(reply));
      else assert.equal(reply.effect, reply.code === 'UNKNOWN' ? 'unknown' : 'none', replyJSON(reply));
      assert.deepEqual(reply.created, [], replyJSON(reply));
      // Read-only inspection can name the validated reservation or marker at
      // any evidenced stage, without claiming to have completed that stage.
      const referenceSteps = ['reserved', 'folders', ...layout.layout.files.map((_, index) => `files:${index + 1}`), 'installed'];
      if (reply.code === 'PARTIAL' && referenceSteps.includes(reply.step)) assert.equal(reply.workspace.ref, workspace, replyJSON(reply));
      else assert.equal(reply.workspace.ref, null, replyJSON(reply));
    }
  }
  assert.deepEqual(await readdir(allowed), ['study']);
  assert.equal(JSON.parse(await readFile(join(root, '.sekundanten.json'), 'utf8')).workspace, workspace);
  for (const [index, peer] of peers.entries()) {
    for (let read = 0; read < 2; read++) {
      const reply = await peer.call('sekundanten_start');
      assert.equal(reply.workspaceRef, workspace, replyJSON(reply));
    }
    // The first post-race call may bind an unbound loser; no call log existed
    // when that call began. The second starts bound in every process.
    const expected = setups[index].ok ? 2 : 1;
    await until(async () => waitingJsonLines(await contents(peer.observed)).filter(row => row.tool === 'sekundanten_start').length === expected,
      'post-race call logs must drain');
    peer.calls = 0;
  }
  const observed = async (parse = jsonLines) => (await Promise.all(peers.map(async peer => parse(await contents(peer.observed))))).flat();
  const ordinaryCalls = rows => rows.filter(row => row.callId && row.tool !== 'init_workspace_sek');
  const baselineCalls = ordinaryCalls(await observed()).length;

  const create = { operationId: randomUUID(), title: 'Fabricated shared note', text: 'Fabricated shared body.\n' };
  const saves = await Promise.all(peers.map(peer => peer.write('own_work_create', create)));
  for (const saved of saves) { assert.equal(saved.state, 'confirmed', replyJSON(saved)); assert.deepEqual(withoutRuntime(saved), withoutRuntime(saves[0]), replyJSON(saves)); }
  const saved = saves[0];
  assert.deepEqual(await readdir(join(root, 'Eget material')), [saved.name], replyJSON(saved));
  assert.equal(hash(await readFile(join(root, 'Eget material', saved.name))), saved.revision, replyJSON(saved));
  for (const peer of peers) {
    const read = await peer.call('own_work_read', { target: saved.target });
    assert.equal(read.ok, true, replyJSON(read));
    assert.equal(read.document.revision, saved.revision, replyJSON(read));
  }

  // A real save completes in another process after lookup snapshots the names.
  // It must not invalidate a settled record that was already in that snapshot.
  await writeFile(peers[0].hold, 'scan');
  const settledLookup = peers[0].call('operation_lookup_sek', { operationId: create.operationId });
  await until(() => contents(peers[0].ready).then(bytes => bytes.toString() === 'scan'), 'lookup must snapshot the directory before the other save');
  const unrelated = await peers[1].write('own_work_create', { ...create, operationId: randomUUID(), title: 'Fabricated concurrent note' });
  assert.equal(unrelated.state, 'confirmed', replyJSON(unrelated));
  await rm(peers[0].hold); await rm(peers[0].ready);
  const settled = await settledLookup;
  assert.equal(settled.ok, true, replyJSON(settled));
  assert.equal(settled.state, 'confirmed', replyJSON(settled)); assert.equal(settled.revision, saved.revision, replyJSON(settled));
  await rm(join(root, 'Eget material', unrelated.name));

  const commits = peers.map((_, index) => ({ target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision,
    changes: { properties: { set: { title: `Fabricated competing title ${index}` } } } }));
  const outcomes = await Promise.all(peers.map((peer, index) => peer.write('own_work_commit', commits[index])));
  assert.equal(outcomes.filter(reply => reply.state === 'confirmed').length, 1, replyJSON(outcomes));
  assert.equal(outcomes.filter(reply => reply.state === 'conflict' && reply.code === 'CONFLICT' && reply.effect === 'none').length, 3, replyJSON(outcomes));
  const winner = outcomes.findIndex(reply => reply.state === 'confirmed');
  const revision = outcomes[winner].receipt.resultingRevision;
  assert.equal(hash(await readFile(join(root, 'Eget material', saved.name))), revision, replyJSON(outcomes));
  for (const peer of peers) {
    const read = await peer.call('own_work_read', { target: saved.target });
    assert.equal(read.ok, true, replyJSON(read));
    assert.equal(read.document.revision, revision, replyJSON(read));
    assert.equal(read.document.properties.title, commits[winner].changes.properties.set.title, replyJSON(read));
  }
  const commit = { ...commits[0], operationId: randomUUID(), expectedRevision: revision,
    changes: { properties: { set: { title: 'Fabricated replayed title' } } } };
  const repeats = await Promise.all(peers.map(peer => peer.write('own_work_commit', commit)));
  for (const reply of repeats) { assert.equal(reply.state, 'confirmed', replyJSON(reply)); assert.deepEqual(withoutRuntime(reply), withoutRuntime(repeats[0]), replyJSON(repeats)); }

  const describe = await peers[0].call('sekundanten_start');
  assert.equal(describe.ok, true, replyJSON(describe));
  const under = workspaceReadRef('Osorterat');
  const add = { operationId: randomUUID(), under, name: 'Fabricated shared import.txt', mediaType: 'text/plain', content: Buffer.from('Fabricated import.\n').toString('base64') };
  const imports = await Promise.all(peers.map(peer => peer.write('material_add_sek', add)));
  for (const reply of imports) { assert.equal(reply.ok, true, replyJSON(reply)); assert.deepEqual(reply.receipt, imports[0].receipt, replyJSON(imports)); }
  assert.deepEqual((await readdir(join(root, 'Osorterat'))).sort(), ['Fabricated shared import.txt', 'Fabricated shared import.txt.ps.json']);
  assert.equal(imports[0].receipt.sidecar, 'saved');
  assert.deepEqual((await readdir(join(root, 'Osorterat'))).filter(name => !name.endsWith('.ps.json')), ['Fabricated shared import.txt']);
  for (const peer of peers) {
    const read = await peer.call('file_read_sek', { ref: imports[0].receipt.ref });
    assert.equal(read.ok, true, replyJSON(read)); assert.equal(hash(Buffer.from(read.content, read.encoding)), imports[0].receipt.revision, replyJSON(read));
  }

  // Different ids and equal names must also share the lock across both writers.
  const mixed = await Promise.all(peers.map((peer, index) => index % 2
    ? peer.write('material_add_sek', { ...add, operationId: randomUUID() })
    : peer.write('own_work_create', { ...create, operationId: randomUUID(), text: `Fabricated distinct body ${index}.\n` })));
  for (const reply of mixed) assert.equal(reply.ok, true, replyJSON(reply));
  assert.equal(mixed.filter(reply => reply.state === 'confirmed' || reply.ok).length, 4, replyJSON(mixed));
  assert.equal((await readdir(join(root, 'Eget material'))).length, 3);
  assert.equal((await readdir(join(root, 'Osorterat'))).filter(name => !name.endsWith('.ps.json')).length, 3);
  const importedNames = [imports[0], ...mixed.filter((_, index) => index % 2)].map(reply => reply.receipt.name);
  assert.deepEqual((await readdir(join(root, 'Osorterat'))).sort(), importedNames.flatMap(name => [name, name + '.ps.json']).sort());
  for (const [index, reply] of mixed.entries()) {
    const path = index % 2 ? join(root, 'Osorterat', reply.receipt.name) : join(root, 'Eget material', reply.name);
    assert.equal(hash(await readFile(path)), index % 2 ? reply.receipt.revision : reply.revision, replyJSON(reply));
  }

  // Wait for background calls, then compare actual successful append bytes with
  // both retained segments. The observation is outside the service's log path.
  const callCount = () => baselineCalls + peers.reduce((sum, peer) => sum + peer.calls, 0);
  await until(async () => ordinaryCalls(await observed(waitingJsonLines)).length === callCount(), 'call logs must drain before rotation');
  const logs = join(root, '_system/logs');
  const seeded = [];
  const seedRow = { at: new Date().toISOString(), callId: randomUUID(), tool: 'workspace_tree_sek', outcome: 'ok', code: null,
    durationMs: 0, resultBytes: 0, methodologyVersion: 'a'.repeat(64) };
  let size = 0;
  while (true) {
    const line = JSON.stringify({ ...seedRow, callId: randomUUID() }) + '\n';
    if (size + Buffer.byteLength(line) > workspaceLogLimit) break;
    seeded.push(line); size += Buffer.byteLength(line);
  }
  // Preserve the existing lines too, so loss accounting covers the whole run.
  const before = await contents(join(logs, 'calls.jsonl'));
  await writeFile(join(logs, 'calls.1.jsonl'), before);
  await writeFile(join(logs, 'calls.jsonl'), seeded.join(''));
  await Promise.all(peers.map(async peer => {
    for (let index = 0; index < 12; index++) {
      const reply = await peer.call('workspace_tree_sek', { scope: 'scope:workspace' });
      assert.equal(reply.ok, true, replyJSON(reply));
    }
  }));
  for (const peer of peers) {
    const count = waitingJsonLines(await contents(peer.observed)).filter(row => row.tool === 'sekundanten_start').length;
    const described = await peer.call('sekundanten_start');
    assert.equal(described.workspaceRef, workspace, replyJSON(described));
    await until(async () => waitingJsonLines(await contents(peer.observed)).filter(row => row.tool === 'sekundanten_start').length === count + 1,
      'a final non-rotating call must drain the process queue');
  }
  // The older segment is normally replaced at rotation. Measure additional
  // racing loss from the seeded active segment and new successful appends.
  const normallyExpired = new Set(jsonLines(before).map(row => row.callId));
  const allWritten = [...(await observed()).filter(row => !normallyExpired.has(row.callId)), ...seeded.map(line => JSON.parse(line))];
  const retained = [];
  for (const name of ['events.jsonl', 'events.1.jsonl', 'calls.jsonl', 'calls.1.jsonl']) {
    const bytes = await contents(join(logs, name));
    assert.ok(!bytes.length || bytes.at(-1) === 10, 'no partial JSON line');
    const rows = jsonLines(bytes);
    for (const row of rows) assert.equal((name.startsWith('events') ? eventLineSchema : callLineSchema).safeParse(row).success, true);
    retained.push(...rows);
  }
  const key = row => row.callId ?? row.eventRef;
  for (const peer of peers) {
    const written = jsonLines(await contents(peer.observed));
    assert.ok(written.some(row => row.callId), 'each copy writes call lines');
    assert.ok(written.some(row => row.eventRef), 'each copy writes event lines');
    for (const row of written) assert.deepEqual(row.caller, { route: 'client', client: peer.label });
  }
  const kept = new Set(retained.map(key));
  assert.ok((await stat(join(logs, 'calls.1.jsonl'))).isFile(), 'rotation must create the older segment');
  const seededIds = new Set(seeded.map(line => JSON.parse(line).callId));
  assert.ok(jsonLines(await contents(join(logs, 'calls.jsonl'))).every(row => !seededIds.has(row.callId)),
    'the active segment must have rotated before checking its loss bound');
  assert.equal(kept.size, retained.length, 'no doubled log line');
  const lost = allWritten.filter(row => !kept.has(key(row)));
  const lostBytes = lost.reduce((sum, row) => sum + Buffer.byteLength(JSON.stringify(row) + '\n'), 0);
  assert.ok(lostBytes <= workspaceLogLimit, `rotation lost ${lostBytes} bytes, bound is 1 MiB`);
  for (const operationId of [create.operationId, commits[winner].operationId, commit.operationId, add.operationId])
    assert.equal(retained.filter(row => row.eventRef === operationId).length, 1);

  // A pointer selected by one process replaces all four processes' cached stores.
  const second = join(allowed, 'second-study');
  const proposal = await peers[1].call('init_workspace_sek', { location: second });
  const pointerPath = join(state, hash(allowed)), oldPointer = await readFile(pointerPath);
  await writeFile(peers[1].hold, 'setup');
  const settingUp = peers[1].call('init_workspace_sek', { location: second, confirm: proposal.confirmation.token });
  await until(() => contents(peers[1].ready).then(bytes => bytes.toString() === 'setup'),
    'Set-up must be in flight after reservation and before completion');
  assert.ok(await stat(join(second, '.init-workspace-reservation.json')));
  await assert.rejects(stat(join(second, '.sekundanten.json')), { code: 'ENOENT' });
  const duringSetup = await Promise.all([peers[0], peers[2], peers[3]].map(peer => peer.call('sekundanten_start')));
  for (const reply of duringSetup) assert.equal(reply.workspaceRef, workspace, 'Readers retain the completed old selection during set-up: ' + replyJSON(reply));
  assert.deepEqual(await readFile(pointerPath), oldPointer, 'An unfinished workspace is never published through the pointer');
  await rm(peers[1].hold); await rm(peers[1].ready);
  const changed = await settingUp;
  assert.equal(changed.ok, true, replyJSON(changed)); assert.equal(changed.pointer, 'written', replyJSON(changed));
  const secondSaves = [];
  for (const peer of peers) {
    // The list is the first call after the pointer change, before start can
    // refresh the binding. Every subsequent write must use the new store too.
    const list = await peer.call('own_work_list', { workspaceId: changed.workspace.ref });
    assert.equal(list.ok, true, replyJSON(list));
    assert.equal(list.documents.length, (await readdir(join(second, 'Eget material'))).length, replyJSON(list));
    const described = await peer.call('sekundanten_start');
    assert.equal(described.workspaceRef, changed.workspace.ref, replyJSON(described));
    const reply = await peer.write('own_work_create', { ...create, operationId: randomUUID() });
    assert.equal(reply.state, 'confirmed', replyJSON(reply));
    secondSaves.push(reply);
    assert.equal(hash(await readFile(join(second, 'Eget material', reply.name))), reply.revision, replyJSON(reply));
  }
  assert.equal((await readdir(join(second, 'Eget material'))).length, 4);
  assert.equal((await readdir(join(root, 'Eget material'))).length, 3);

  // Hold the real writer lock immediately after acquisition, before publication,
  // then kill that server. Python's helper must see pipe EOF on Linux.
  const holder = peers[0];
  await writeFile(holder.hold, 'hold');
  const abandoned = { ...create, operationId: randomUUID(), title: 'Fabricated abandoned note' };
  const interrupted = holder.write('own_work_create', abandoned).catch(() => undefined);
  await until(() => stat(holder.ready).then(() => true, () => false), 'server must hold its actual lock before being killed');
  const waitingRequest = { ...create, operationId: randomUUID(), title: 'Fabricated waiting note' };
  const waiting = peers[1].write('own_work_create', waitingRequest);
  const waitingCommitRequest = { ...commit, operationId: randomUUID(), target: secondSaves[2].target, expectedRevision: secondSaves[2].revision };
  const waitingImportRequest = { ...add, operationId: randomUUID() };
  const waitingCommit = peers[2].write('own_work_commit', waitingCommitRequest);
  const waitingImport = peers[3].write('material_add_sek', waitingImportRequest);
  assert.equal(await Promise.race([Promise.race([waiting, waitingCommit, waitingImport]).then(() => 'replied'), pause(150, 'blocked')]), 'blocked');
  assert.equal((await readdir(join(second, 'Eget material'))).length, 4, 'a contender must not publish through a held lock');
  assert.deepEqual(await readdir(join(second, 'Osorterat')), [], 'an import must not publish through a held lock');
  assert.equal(hash(await readFile(join(second, 'Eget material', secondSaves[2].name))), secondSaves[2].revision,
    'a commit must not publish through a held lock');
  process.kill(holder.transport.pid, 'SIGKILL');
  await interrupted;
  await holder.client.close();
  const resumed = await waiting;
  assert.equal(resumed.state, 'confirmed', replyJSON(resumed));
  assert.equal(hash(await readFile(join(second, 'Eget material', resumed.name))), resumed.revision, replyJSON(resumed));
  const resumedCommit = await waitingCommit, resumedImport = await waitingImport;
  assert.equal(resumedCommit.state, 'confirmed', replyJSON(resumedCommit)); assert.equal(resumedImport.ok, true, replyJSON(resumedImport));
  const repeatedCommit = await peers[2].write('own_work_commit', waitingCommitRequest);
  assert.equal(repeatedCommit.ok, true, replyJSON(repeatedCommit));
  assert.deepEqual(repeatedCommit.receipt, resumedCommit.receipt, replyJSON(repeatedCommit));
  const repeatedImport = await peers[3].write('material_add_sek', waitingImportRequest);
  assert.equal(repeatedImport.ok, true, replyJSON(repeatedImport));
  assert.deepEqual(repeatedImport.receipt, resumedImport.receipt, replyJSON(repeatedImport));
  for (const peer of peers.slice(1)) {
    const reply = await peer.write('own_work_create', { ...create, operationId: randomUUID(), title: 'Fabricated after crash' });
    assert.equal(reply.state, 'confirmed', replyJSON(reply));
    assert.equal(hash(await readFile(join(second, 'Eget material', reply.name))), reply.revision, replyJSON(reply));
  }
  assert.equal((await readdir(join(second, 'Eget material'))).length, 8);
  assert.equal((await readdir(join(second, 'Eget material'))).some(name => name.includes('abandoned')), false);

  // Kill a different writer after its durable prepared record, before publication.
  const preparedHolder = peers[2], preparedRequest = { ...create, operationId: randomUUID(), title: 'Fabricated prepared crash' };
  await writeFile(preparedHolder.hold, 'prepared');
  const preparedCall = preparedHolder.write('own_work_create', preparedRequest).catch(() => undefined);
  await until(() => contents(preparedHolder.ready).then(bytes => bytes.toString() === 'prepared'), 'server must stop after the prepared record is written');
  const preparedPath = join(second, '_system/own-work/created', preparedRequest.operationId + '.json');
  const preparedBytes = await readFile(preparedPath), preparedRecord = JSON.parse(preparedBytes);
  assert.equal(preparedRecord.state, 'prepared');
  const preparedName = join(second, 'Eget material', preparedRecord.name);
  await assert.rejects(stat(preparedName), { code: 'ENOENT' });
  const preparedLookup = await peers[1].call('operation_lookup_sek', { operationId: preparedRequest.operationId });
  assert.equal(preparedLookup.effect, 'unknown', replyJSON(preparedLookup));
  const afterPreparedRequest = { ...create, operationId: randomUUID(), title: 'Fabricated waiting after prepare' };
  const afterPrepared = peers[3].write('own_work_create', afterPreparedRequest);
  assert.equal(await Promise.race([afterPrepared.then(() => 'replied'), pause(150, 'blocked')]), 'blocked');
  process.kill(preparedHolder.transport.pid, 'SIGKILL');
  await preparedCall; await preparedHolder.client.close();
  const completedAfterPrepared = await afterPrepared;
  assert.equal(completedAfterPrepared.state, 'confirmed', replyJSON(completedAfterPrepared));
  for (const peer of [peers[1], peers[3]]) {
    const pending = await peer.call('operation_lookup_sek', { operationId: preparedRequest.operationId });
    assert.equal(pending.code, 'UNKNOWN', replyJSON(pending)); assert.equal(pending.effect, 'unknown', replyJSON(pending));
    const continued = await peer.write('own_work_create', { ...create, operationId: randomUUID(), title: 'Fabricated continuing after prepare' });
    assert.equal(continued.state, 'confirmed', replyJSON(continued));
  }
  assert.deepEqual(await readFile(preparedPath), preparedBytes, 'pure lookup and unrelated saves preserve prepared evidence');
  const replayed = await peers[1].write('own_work_create', preparedRequest);
  assert.equal(replayed.code, 'NOT_FOUND', replyJSON(replayed)); assert.equal(replayed.effect, 'none', replyJSON(replayed));
  assert.deepEqual(JSON.parse(await readFile(preparedPath)), { format: 2, state: 'deleted', operationId: preparedRequest.operationId });
  await assert.rejects(stat(preparedName), { code: 'ENOENT' });
  for (const peer of [peers[1], peers[3]]) {
    const replay = await peer.write('own_work_create', preparedRequest);
    assert.equal(replay.code, 'NOT_FOUND', replyJSON(replay)); assert.equal(replay.effect, 'none', replyJSON(replay));
  }
  assert.equal((await readdir(join(second, 'Eget material'))).length, 11, 'no replay republishes the killed creation');
  // Provision an intact pre-inbox workspace, then race two surviving real
  // servers with independently issued, valid session confirmation tokens.
  const upgradeRoot = join(allowed, 'upgrade-study');
  const oldInit = await WorkspaceInit.configure(packageRoot, allowed, 'fixture', { stateDir: state });
  oldInit.config.layout.folders = oldInit.config.layout.folders.filter(folder => folder !== 'Osorterat');
  delete oldInit.config.layout.inbox;
  const oldProposal = await oldInit.run({ location: upgradeRoot });
  const oldWorkspace = await oldInit.run({ location: upgradeRoot, confirm: oldProposal.confirmation.token });
  assert.equal(oldWorkspace.ok, true, replyJSON(oldWorkspace));
  await writeFile(join(upgradeRoot, 'Eget material', 'Fabricated preserved.txt'), 'Fabricated preserved bytes.\r\n');
  const racers = [peers[1], peers[3]];
  for (const peer of racers) {
    const reply = await peer.call('sekundanten_start');
    assert.equal(reply.workspaceRef, oldWorkspace.workspace.ref, replyJSON(reply));
  }
  const upgradeProposals = await Promise.all(racers.map(peer => peer.call('upgrade_workspace_sek')));
  for (const reply of upgradeProposals) assert.equal(reply.code, 'NEEDS_CONFIRMATION', replyJSON(reply));
  const beforeUpgrade = await snapshot(upgradeRoot), upgradePointer = await readFile(pointerPath);
  const markerPath = join(upgradeRoot, '.sekundanten.json');
  const oldMarker = JSON.parse(await readFile(markerPath, 'utf8'));
  for (const peer of racers) await writeFile(peer.hold, 'upgrade');
  const upgrading = racers.map((peer, index) => peer.call('upgrade_workspace_sek', { confirm: upgradeProposals[index].confirmation.token }));
  await Promise.all(racers.map(peer => until(() => contents(peer.ready).then(bytes => bytes.toString() === 'upgrade'),
    'Both upgrades must reach the real inbox create before either proceeds')));
  await assert.rejects(stat(join(upgradeRoot, 'Osorterat')), { code: 'ENOENT' });
  await Promise.all(racers.map(peer => rm(peer.hold)));
  const upgraded = await Promise.all(upgrading);
  assert.equal(upgraded.filter(reply => reply.ok && !reply.alreadyUpgraded).length, 1, replyJSON(upgraded));
  for (const reply of upgraded) {
    if (reply.ok) assert.deepEqual(reply.created, ['Osorterat'], replyJSON(reply));
    else {
      assert.equal(reply.code, 'PARTIAL', replyJSON(reply)); assert.equal(reply.effect, 'unknown', replyJSON(reply));
      assert.deepEqual(reply.created, [], replyJSON(reply)); assert.equal(reply.alreadyUpgraded, false, replyJSON(reply));
    }
  }
  const newMarker = JSON.parse(await readFile(markerPath, 'utf8'));
  assert.deepEqual(newMarker, { ...oldMarker, layout: { ...oldMarker.layout, folders: [...oldMarker.layout.folders, 'Osorterat'] } });
  assert.deepEqual(await readdir(join(upgradeRoot, 'Osorterat')), []);
  const upgradeLogs = new Set(['_system', '_system/logs', ...['calls', 'calls.1', 'events', 'events.1'].map(name => `_system/logs/${name}.jsonl`)]);
  const preserved = entries => entries.filter(([path]) => path !== '.sekundanten.json' && path !== 'Osorterat' && !upgradeLogs.has(path));
  assert.deepEqual(preserved(await snapshot(upgradeRoot)), preserved(beforeUpgrade), 'Upgrade changes no existing content or reservation');
  assert.deepEqual(await readFile(pointerPath), upgradePointer, 'Upgrade never changes the pointer');
  for (const peer of racers) {
    const reply = await peer.call('upgrade_workspace_sek');
    assert.equal(reply.ok, true, replyJSON(reply)); assert.equal(reply.alreadyUpgraded, true, replyJSON(reply)); assert.deepEqual(reply.created, [], replyJSON(reply));
    await rm(peer.ready);
  }
  await Promise.all(peers.map(peer => peer.client.close()));
  t.diagnostic('pointer-during-init: pass (old selection during reserved set-up, new selection after completion); upgrade-race: pass (one amendment, existing content and pointer preserved)');
  t.diagnostic(`Native ${process.platform}; four server processes; ${Math.round(performance.now() - started)} ms; rotation loss ${lostBytes} bytes${process.platform === 'linux' ? '; Python lock' : ''}`);
});
