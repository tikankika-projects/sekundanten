import { testTime } from './time.mjs';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { chmod, cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { callLineSchema, workspaceLogLimit } from '../dist/workspace-logs.js';
import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';
import { runSharedStateChecks } from './contract-processes/processes.mjs';
import { rows as readRows, fixture, hash, snapshot, snapshotWithoutCallLog } from './helpers.mjs';

// The process runner, including its limitations, is pinned rather than adapted.
const sourceCommit = '849d88719360e9f1a279b6199e01431d8d8c0648';
const kitRoot = resolve('tests/contract-processes');
const missingCases = ['pointer-during-init', 'init-race', 'upgrade-race'];

// A background append can leave the final line unfinished while polling.
function readCallRows(text) {
  const lines = text.split('\n'), rows = [];
  for (const [index, line] of lines.entries()) {
    if (index === lines.length - 1 && !line) continue;
    try { rows.push(JSON.parse(line)); }
    catch (error) { if (index !== lines.length - 1) throw error; }
  }
  return rows;
}

test('call-log polling accepts empty files and only an unfinished final line', () => {
  assert.deepEqual(readCallRows(''), []);
  assert.deepEqual(readCallRows('{"row":1}\n'), [{ row: 1 }]);
  assert.deepEqual(readCallRows('{"row":1}\n{"row":'), [{ row: 1 }]);
  assert.deepEqual(readCallRows('{"row":1}'), [{ row: 1 }]);
  assert.throws(() => readCallRows('{"row":\n{"row":2}\n'), SyntaxError);
  assert.throws(() => readCallRows('{"row":1}\n\n'), SyntaxError);
});

test('the real-process kit import closure matches its pinned source hashes', async () => {
  const source = await readFile(join(kitRoot, 'SOURCE.md'), 'utf8');
  assert.ok(source.includes(sourceCommit));
  const files = [...source.matchAll(/^\| `([^`]+\.mjs)` \| `([a-f0-9]{64})` \|$/gm)];
  assert.equal(files.length, 35);
  for (const [, name, digest] of files) assert.equal(hash(await readFile(join(kitRoot, name))), digest, name);
  const artefacts = [...source.matchAll(/^\| `([^`]+\.json)` \| `([a-f0-9]{64})` \|$/gm)];
  assert.equal(artefacts.length, 8);
  assert.deepEqual(artefacts.map(([, name]) => name).sort(), ['declaration-v0.0.18.schema.json', 'declaration-v0.0.19.schema.json', 'declaration-v0.0.42.schema.json', 'declaration-v0.0.45.schema.json',
    'test/fixtures/declaration-v0.0.18/cases.json', 'test/fixtures/declaration-v0.0.19/cases.json', 'test/fixtures/declaration-v0.0.42/cases.json', 'test/fixtures/declaration-v0.0.45/cases.json']);
  for (const [, name, digest] of artefacts) assert.equal(hash(await readFile(join(kitRoot, name))), digest, name);
});

async function permissions(path, writable) {
  const stat = await lstat(path);
  assert.equal(stat.isSymbolicLink(), false, 'The package copy contains no links');
  if (writable) await chmod(path, stat.isDirectory() ? 0o755 : 0o644);
  if (stat.isDirectory()) for (const name of await readdir(path)) await permissions(join(path, name), writable);
  if (!writable) await chmod(path, stat.isDirectory() ? 0o555 : 0o444);
}

async function installedFixture(t) {
  const parent = await realpath(await mkdtemp(join(await fixtureTemporaryParent(), 'sek-kit-processes-')));
  const packageRoot = join(parent, 'package'), cleanup = { safe: true };
  t.after(async () => {
    if (!cleanup.safe) { t.diagnostic('Unconfirmed child closure: retain the fabricated fixture for inspection'); return; }
    await permissions(packageRoot, true);
    await rm(parent, { recursive: true, force: true });
  });
  await mkdir(packageRoot);
  for (const path of ['dist', 'vendor/init-basis', 'node_modules']) await cp(resolve(path), join(packageRoot, path), {
    recursive: true, dereference: true, filter: path => !path.split(/[\\/]/).includes('.bin'),
  });
  for (const path of ['sekundanten.mjs', 'package.json', 'ps-launch.json', 'context-declaration.json'])
    await cp(resolve(path), join(packageRoot, path));
  const f = await fixture(undefined, { production: true });
  try { await cp(f.bundle, join(packageRoot, 'fixture-methods'), { recursive: true }); }
  finally { await rm(f.root, { recursive: true, force: true }); }
  // Fixture paths are package-relative; no authored methodology is copied.
  const manifest = JSON.parse(await readFile(join(packageRoot, 'fixture-methods/manifest.json'), 'utf8'));
  for (const text of manifest.texts) text.path = 'fixture-methods/' + text.path;
  await writeFile(join(packageRoot, 'method-manifest.json'), JSON.stringify(manifest));
  const layout = JSON.parse(await readFile('workspace-layout.json', 'utf8'));
  layout.layout.files = layout.layout.files.filter(file => ['mallar/kontext.md', 'mallar/manifest.md'].includes(file.path));
  for (const [index, file] of layout.layout.files.entries()) {
    file.source = `fixtures/template-${index}.md`;
    await mkdir(join(packageRoot, dirname(file.source)), { recursive: true });
    await writeFile(join(packageRoot, file.source), '# Fabricated template\n\nSoftware fixture only.\n');
  }
  await writeFile(join(packageRoot, 'workspace-layout.json'), JSON.stringify(layout));
  await writeFile(join(packageRoot, 'course-layout.json'), JSON.stringify({ layout: '2', folders: ['material'], reserved: [], earlier: [], copies: [], record: 'project_state.json' }));
  await writeFile(join(packageRoot, 'course-kinds.json'), JSON.stringify({ kinds: [{ id: 'material', name: 'Fabricated material', description: 'Constructed course material.', folder: 'material' }] }));
  const allowed = join(parent, 'allowed'), workspace = join(allowed, 'study'), stateDirectory = join(parent, 'state');
  await mkdir(allowed);
  const init = await WorkspaceInit.configure(packageRoot, allowed, 'fixture', { stateDir: stateDirectory });
  const proposal = await init.run({ location: workspace });
  const created = await init.run({ location: workspace, confirm: proposal.confirmation.token });
  assert.equal(created.ok, true);
  // Trusted fixture provisioning supplies the remembered root for unmodified local launches.
  await writeFile(join(stateDirectory, 'allowed-root'), allowed);
  const store = await OwnWorkStore.connectFolder(workspace, 'Eget material', created.workspace.ref);
  const documents = [];
  for (const title of ['Fabricated first note', 'Fabricated second note', 'Fabricated race note']) documents.push(await store.create({
    operationId: randomUUID(), title, text: 'Fabricated initial passage.\n',
  }, 'learner'));
  const pointer = join(stateDirectory, hash(allowed)), pointerBytes = await readFile(pointer);
  await rm(pointer);
  await assert.rejects(lstat(join(workspace, '_system/logs/calls.jsonl')), { code: 'ENOENT' });
  await permissions(packageRoot, false);
  const launch = JSON.parse(await readFile(join(packageRoot, 'ps-launch.json'), 'utf8'));
  const placement = launch.placements[process.platform === 'darwin' ? 'local-macos' : process.platform === 'win32' ? 'local-windows' : 'local'];
  const launches = ['fixture-first', 'fixture-second'].map(clientLabel => {
    const logDir = join(parent, clientLabel + '-diagnostics');
    const observed = join(parent, clientLabel + '-observed.jsonl');
    return { command: process.execPath, cwd: packageRoot, sdkRoot: resolve('node_modules/@modelcontextprotocol/sdk'), clientLabel, logDir,
      observed,
      args: ['--import', pathToFileURL(resolve('tests/process-observer.mjs')).href,
        ...placement.routes.client.args.map(value => value === '{clientLabel}' ? clientLabel : value === '{logDir}' ? logDir : value)],
      env: { ...process.env, SEKUNDANTEN_STATE_DIR: stateDirectory, SEK_PROCESS_WORKSPACE: workspace,
        SEK_PROCESS_PACKAGE: packageRoot, SEK_PROCESS_OBSERVED: observed,
        SEK_PROCESS_HOLD: join(parent, clientLabel + '-hold'), SEK_PROCESS_READY: join(parent, clientLabel + '-ready') },
    };
  });
  return { packageRoot, workspace, stateDirectory, documents, store, pointer, pointerBytes, cleanup, workspaceRef: created.workspace.ref, launches };
}

// The upstream runner's permission evidence is POSIX-only. Windows evidence is pending.
test('the family row runs SEK client launches and retains every applicable evidence gap', {
  timeout: testTime(180000), skip: process.platform === 'win32' ? 'The pinned process runner has no Windows permission evidence' : false,
}, async t => {
  const started = performance.now();
  const mark = phase => t.diagnostic(`Timing ${phase}: ${Math.round(performance.now() - started)} ms`);
  const f = await installedFixture(t), cases = [];
  mark('fixture');
  const selector = (call, ...path) => ({ call, path });
  const equal = (call, path, value) => ({ left: selector(call, ...path), operator: 'equal', right: { value } });
  const same = (a, ap, b, bp = ap) => ({ left: selector(a, ...ap), operator: 'equal', right: selector(b, ...bp) });
  const addCase = (name, assertions) => cases.push({ case: name, assertions });
  const create = { operationId: randomUUID(), title: 'Fabricated row creation', text: 'Fabricated row passage.\n' };
  const commits = f.documents.slice(0, 2).map((document, index) => ({ operationId: randomUUID(), target: document.target,
    expectedRevision: document.revision, changes: { properties: { set: { title: `Fabricated changed title ${index}` } } } }));
  f.cleanup.safe = false;
  const row = await runSharedStateChecks({ ...f, stateEnv: 'SEKUNDANTEN_STATE_DIR', workspaceBinding: { env: 'SEK_PROCESS_WORKSPACE' },
    features: { local: true, init: true, upgrade: true, mutation: true, logging: true },
    initTools: ['init_workspace_sek'], readTools: ['sekundanten_start', 'own_work_read'],
    driver: { async run(h) {
      mark('driver-start');
      // With no selected workspace, reads must not establish a workspace or log.
      const unboundState = await snapshot(f.stateDirectory), unboundWorkspace = await snapshot(f.workspace);
      const unbound = await Promise.all([0, 1].map(index => h.call(index, 'sekundanten_start', {})));
      const unboundTrees = await Promise.all([0, 1].map(index => h.call(index, 'workspace_tree_sek', { scope: 'scope:workspace' })));
      assert.deepEqual(await snapshot(f.stateDirectory), unboundState);
      assert.deepEqual(await snapshot(f.workspace), unboundWorkspace);
      // Trusted fixture provisioning restores the saved pointer; the connector
      // re-reads it through its ordinary declared calls, without a new launch arg.
      await writeFile(f.pointer, f.pointerBytes);
      const firstAppendState = await snapshotWithoutCallLog(f.workspace);
      const descriptions = await Promise.all([0, 1].map(index => h.call(index, 'sekundanten_start', {})));
      addCase('shared-state', descriptions.map(id => equal(id, ['workspaceRef'], f.workspaceRef)));
      const before = await snapshotWithoutCallLog(f.workspace);
      const reads = await Promise.all([0, 1].map(index => h.call(index, 'own_work_read', { target: f.documents[0].target })));
      addCase('reads', [...reads.map(id => equal(id, ['document', 'revision'], f.documents[0].revision)),
        ...unbound.map(id => equal(id, ['workspaceRef'], null)), ...unboundTrees.map(id => equal(id, ['ok'], false))]);
      const callFile = join(f.workspace, '_system/logs/calls.jsonl');
      let callRows = [];
      for (let attempt = 0; attempt < testTime(200); attempt++) {
        callRows = await readFile(callFile, 'utf8').then(text => readCallRows(text), error => {
          if (error.code === 'ENOENT') return []; throw error;
        });
        if (new Set(callRows.filter(row => row.tool === 'own_work_read').map(row => row.caller.client)).size === 2) break;
        await pause(10);
      }
      assert.ok(callRows.length >= 2, 'The first bound reads create the declared active call log');
      assert.ok(callRows.every(row => callLineSchema.safeParse(row).success), 'Only content-free declared fields');
      assert.deepEqual(await snapshotWithoutCallLog(f.workspace), firstAppendState, 'First append changes no non-log state');
      assert.deepEqual(await snapshotWithoutCallLog(f.workspace), before, 'Reads change only the exact call-log files');
      const made = await h.call(0, 'own_work_create', create);
      const replay = await h.call(1, 'own_work_create', create);
      const lookups = await Promise.all([0, 1].map(index => h.call(index, 'operation_lookup_sek', { operationId: create.operationId })));
      const caller = { route: 'client', client: f.launches[0].clientLabel };
      addCase('caller', [equal(made, ['state'], 'confirmed'), equal(made, ['receipt', 'caller'], caller), equal(replay, ['receipt', 'caller'], caller)]);
      addCase('lookup-replay', [equal(made, ['state'], 'confirmed'), same(made, ['receipt'], replay),
        ...lookups.flatMap(id => [equal(id, ['state'], 'confirmed'), same(id, ['receipt'], made)])]);
      // Both copies contend on the same pre-bound target with stale revisions.
      // No reply-derived target or revision is used to choose the next call.
      const stale = await Promise.all([0, 1].map(index => h.call(index, 'own_work_commit', {
        ...commits[0], operationId: randomUUID(), expectedRevision: '0'.repeat(64),
      })));
      const unchanged = await Promise.all([0, 1].map(index => h.call(index, 'own_work_read', { target: f.documents[0].target })));
      const raceRequests = [0, 1].map(index => ({ ...commits[0], operationId: randomUUID(),
        target: f.documents[2].target, expectedRevision: f.documents[2].revision,
        changes: { properties: { set: { title: `Fabricated winner ${index}` } } } }));
      const raceCalls = await Promise.all(raceRequests.map((request, index) => h.call(index, 'own_work_commit', request)));
      // Disk evidence identifies the winner without reading a reply through the driver.
      const records = await Promise.all(raceRequests.map(request => readFile(join(f.workspace,
        '_system/own-work/journal', request.operationId + '.json'), 'utf8').then(JSON.parse)));
      assert.equal(records.filter(record => record.state === 'confirmed').length, 1);
      assert.equal(records.filter(record => record.state === 'conflict').length, 1);
      const winner = records.findIndex(record => record.state === 'confirmed'), loser = 1 - winner;
      const raceReads = await Promise.all([0, 1].map(index => h.call(index, 'own_work_read', { target: f.documents[2].target })));
      addCase('same-target', [...stale.flatMap(id => [equal(id, ['state'], 'conflict'), equal(id, ['code'], 'CONFLICT'), equal(id, ['effect'], 'none')]),
        ...unchanged.map(id => equal(id, ['document', 'revision'], f.documents[0].revision)),
        equal(raceCalls[winner], ['state'], 'confirmed'), equal(raceCalls[loser], ['state'], 'conflict'),
        equal(raceCalls[loser], ['code'], 'CONFLICT'), equal(raceCalls[loser], ['effect'], 'none'),
        ...raceReads.flatMap(id => [same(id, ['document', 'revision'], raceCalls[winner], ['receipt', 'resultingRevision']),
          equal(id, ['document', 'properties', 'title'], raceRequests[winner].changes.properties.set.title)])]);
      const changed = await Promise.all(commits.map((request, index) => h.call(index, 'own_work_commit', request)));
      const readback = await Promise.all(commits.map((request, index) => h.call(index, 'own_work_read', { target: request.target })));
      addCase('different-targets', changed.flatMap((id, index) => [equal(id, ['state'], 'confirmed'),
        equal(id, ['receipt', 'caller'], { route: 'client', client: f.launches[index].clientLabel }),
        same(id, ['receipt', 'resultingRevision'], readback[index], ['document', 'revision']),
        equal(readback[index], ['document', 'properties', 'title'], commits[index].changes.properties.set.title)]));
      const oldRevision = await Promise.all(commits.map((request, index) => h.call(index, 'own_work_commit', { ...request, operationId: randomUUID() })));
      const afterRefusal = await Promise.all(commits.map((request, index) => h.call(index, 'own_work_read', { target: request.target })));
      addCase('stale-revision', oldRevision.flatMap((id, index) => [equal(id, ['code'], 'CONFLICT'), equal(id, ['effect'], 'none'),
        same(afterRefusal[index], ['document', 'revision'], changed[index], ['receipt', 'resultingRevision'])]));
      const mismatches = await Promise.all([0, 1].map(index => h.call(index, 'own_work_create', { ...create, text: 'Fabricated mismatched request.\n' })));
      addCase('digest-mismatch', mismatches.flatMap(id => [equal(id, ['code'], 'OPERATION_CONFLICT'), equal(id, ['effect'], 'none')]));
      await h.restart(1);
      const restarted = await h.call(1, 'own_work_create', create);
      const settled = await h.call(0, 'operation_lookup_sek', { operationId: create.operationId });
      addCase('caller-restart-replay', [equal(replay, ['receipt', 'caller'], caller), equal(restarted, ['receipt', 'caller'], caller),
        same(replay, ['receipt'], restarted), same(settled, ['receipt'], restarted)]);
      // Rotation needs no reply-derived arguments or declaration of aggregate bounds.
      // Fill the real active call log, then overlap reads in both copies.
      const logDirectory = join(f.workspace, '_system/logs');
      const observed = () => Promise.all(f.launches.map(launch => readFile(launch.observed, 'utf8').then(readCallRows)));
      // The existing observer records successful appends outside the log path.
      // A final describe line follows every earlier append in that copy's queue.
      const drain = async () => {
        const counts = (await observed()).map(rows => rows.filter(row => row.tool === 'sekundanten_start').length);
        await Promise.all([0, 1].map(index => h.call(index, 'sekundanten_start', {})));
        for (let attempt = 0; attempt < testTime(200); attempt++) {
          const rows = await observed();
          if (rows.every((entries, index) => entries.filter(row => row.tool === 'sekundanten_start').length === counts[index] + 1)) return rows.flat();
          await pause(10);
        }
        assert.fail('Both copies must drain their call-log queues');
      };
      const precedingIds = new Set((await drain()).map(row => row.callId));
      const seeded = [], seedIds = new Set();
      let bytes = 0;
      while (true) {
        const callId = randomUUID();
        const line = JSON.stringify({ at: new Date().toISOString(), callId, tool: 'workspace_tree_sek',
          outcome: 'ok', code: null, durationMs: 0, resultBytes: 0, methodologyVersion: 'a'.repeat(64) }) + '\n';
        if (bytes + Buffer.byteLength(line) > workspaceLogLimit) break;
        seeded.push(line); seedIds.add(callId); bytes += Buffer.byteLength(line);
      }
      await writeFile(callFile, seeded.join(''));
      const rotationCalls = [];
      for (let round = 0; round < 8; round++) rotationCalls.push(...await Promise.all([0, 1].map(index =>
        h.call(index, 'workspace_tree_sek', { scope: 'scope:workspace' }))));
      const written = [...seeded.map(JSON.parse), ...(await drain()).filter(row => !precedingIds.has(row.callId))];
      let active, archived, rotated = false;
      for (let attempt = 0; attempt < testTime(200); attempt++) {
        active = await readFile(callFile, 'utf8');
        archived = await readFile(join(logDirectory, 'calls.1.jsonl'), 'utf8').then(text => { rotated = true; return text; }).catch(error => {
          if (error.code === 'ENOENT') return ''; throw error;
        });
        const rows = [...readCallRows(active), ...readCallRows(archived)];
        if (rotated && active.endsWith('\n') && (!archived || archived.endsWith('\n')) &&
            !readCallRows(active).some(row => seedIds.has(row.callId)) &&
            f.launches.every(launch => rows.some(row => row.caller?.client === launch.clientLabel))) break;
        await pause(10);
      }
      assert.ok(rotated, 'Rotation must create the older segment');
      const retained = [active, archived].flatMap(text => {
        assert.ok(!text || text.endsWith('\n'), 'No partial JSON line');
        return text.split('\n').filter(Boolean).map(JSON.parse);
      });
      assert.ok(!readCallRows(active).some(row => seedIds.has(row.callId)), 'The seeded active segment rotated');
      assert.ok(retained.every(row => callLineSchema.safeParse(row).success));
      const retainedIds = new Set(retained.map(row => row.callId));
      assert.equal(retainedIds.size, retained.length);
      const lostBytes = written.filter(row => !retainedIds.has(row.callId))
        .reduce((sum, row) => sum + Buffer.byteLength(JSON.stringify(row) + '\n'), 0);
      assert.ok(lostBytes <= workspaceLogLimit, `Rotation lost ${lostBytes} bytes, bound is 1 MiB`);
      t.diagnostic(`Rotation loss ${lostBytes} bytes, including successful new appends`);
      for (const launch of f.launches) assert.ok(retained.some(row => row.caller?.client === launch.clientLabel));
      addCase('concurrent-log-rotation', rotationCalls.map(id => equal(id, ['ok'], true)));
      // Pre-bound recovery is possible without reading a reply. Hold the actual
      // workspace writer lock in the trusted fixture, dispatch both contenders,
      // kill the first pending child, then let the second finish the same ID.
      const pendingRequest = { operationId: randomUUID(), title: 'Fabricated interrupted creation', text: 'Fabricated interrupted passage.\n' };
      mark('pending-lock-start');
      const release = await f.store.lock();
      mark('pending-lock-held');
      let interrupted, survivor;
      try {
        let completed = 0;
        interrupted = h.call(0, 'own_work_create', pendingRequest).then(id => { completed++; return id; });
        survivor = h.call(1, 'own_work_create', pendingRequest).then(id => { completed++; return id; });
        await pause(150);
        assert.equal(completed, 0, 'Neither child publishes through the actual held lock');
        h.kill(0);
        await interrupted;
      } finally { await release(); }
      mark('pending-released');
      const lost = await interrupted, recovered = await survivor;
      mark('pending-recovered');
      const recoveryLookup = await h.call(1, 'operation_lookup_sek', { operationId: pendingRequest.operationId });
      addCase('killed-pending', [
        { left: { call: lost, source: 'observation', path: ['transportLost'] }, operator: 'equal', right: { value: true } },
        equal(recovered, ['state'], 'confirmed'), equal(recoveryLookup, ['state'], 'confirmed'), same(recovered, ['receipt'], recoveryLookup),
      ]);
      assert.equal((await readdir(join(f.workspace, 'Eget material'))).filter(name => name === 'Fabricated interrupted creation.md').length, 1);
      const interruptedEvents = await readRows(join(f.workspace, '_system/logs/events.jsonl'));
      assert.equal(interruptedEvents.filter(event => event.operationId === pendingRequest.operationId).length, 1);
      mark('driver-end');
      return cases;
    } },
  });
  mark('runner-end');
  f.cleanup.safe = row.status !== 'fail' && row.lifecycle.every(child => child.exit.observedChildClose);
  t.diagnostic(`processes.shared_state: ${row.status}; ${row.evidence}`);
  // A witnessed failure must fail the test; missing scenarios never become passes.
  assert.notEqual(row.status, 'fail', JSON.stringify(row));
  assert.equal(row.status, 'not testable');
  assert.deepEqual(row.missing, missingCases);
  assert.equal(new Set(row.observations.map(call => call.pid)).size, 3, 'Two children and one real restart');
  assert.equal(row.lifecycle.length, 3);
  assert.ok(row.lifecycle.every(child => child.exit.observedChildClose));
  assert.ok(row.observations.every(call => !Object.hasOwn(call, 'reply')));
  const events = await readRows(join(f.workspace, '_system/logs/events.jsonl'));
  for (const operationId of [create.operationId, ...commits.map(request => request.operationId)])
    assert.equal(events.filter(event => event.operationId === operationId).length, 1, 'Exactly one event per confirmed operation');
  const createdEvent = events.find(event => event.operationId === create.operationId);
  assert.deepEqual(createdEvent.caller, { route: 'client', client: f.launches[0].clientLabel });
  assert.equal((await readdir(join(f.workspace, 'Eget material'))).length, 5, 'Replay and digest mismatch publish no duplicate');
  for (const name of ['shared-state', 'caller', 'reads', 'same-target', 'different-targets', 'stale-revision', 'lookup-replay', 'digest-mismatch', 'caller-restart-replay', 'killed-pending', 'concurrent-log-rotation'])
    t.diagnostic(`${name}: pass`);
  for (const name of missingCases) t.diagnostic(`${name}: not testable`);
});
