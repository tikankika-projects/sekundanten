import { testTime } from './time.mjs';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { retryBusyWriter, temporaryDirectory, writerReplyDiagnostic, writerRetryForTest } from './helpers.mjs';
import { windowsWriterLaunch } from './windows-writer-fixture.mjs';

test('writer retry preserves the same request and counts only explicit no-effect busy refusals', async () => {
  const request = { operationId: 'fabricated', text: 'Fabricated private body.' }, busy = { ok: false, code: 'WRITER_BUSY', effect: 'none' };
  const saved = { ok: true, state: 'confirmed' }, seen = [], refusals = [];
  const result = await retryBusyWriter(async value => { seen.push(value); return seen.length < 3 ? busy : saved; }, request,
    { wait: async () => {}, onBusy: reply => refusals.push(reply) });
  assert.equal(result, saved); assert.equal(seen.length, 3);
  assert.ok(seen.every(value => value === request));
  assert.deepEqual(refusals, [{ code: 'WRITER_BUSY', effect: 'none' }, { code: 'WRITER_BUSY', effect: 'none' }]);
});

test('writer retry preserves the request for material contention with a WRITER_BUSY reason', async () => {
  const request = { operationId: 'fabricated-material', content: 'Fabricated exact bytes' }, seen = [], refusals = [];
  const busy = { ok: false, code: 'BUSY', effect: 'none', reason: { code: 'WRITER_BUSY', message: 'Fabricated private prose' } }, saved = { ok: true };
  assert.equal(await retryBusyWriter(value => { seen.push(value); return seen.length < 3 ? busy : saved; }, request,
    { wait: async () => {}, onBusy: reply => refusals.push(reply) }), saved);
  assert.equal(seen.length, 3); assert.ok(seen.every(value => value === request));
  assert.deepEqual(refusals, [1, 2].map(() => ({ code: 'BUSY', reason: { code: 'WRITER_BUSY' }, effect: 'none' })));
});

for (const [reason, effect] of [[{ code: 'UNRESOLVED_OPERATION' }, 'none'], [{ code: 'OTHER' }, 'none'], [undefined, 'none'], [{ code: 'WRITER_BUSY' }, 'unknown']])
  test(`writer retry returns material BUSY with reason ${reason?.code ?? 'absent'} and effect ${effect} unchanged`, async () => {
    const reply = { ok: false, code: 'BUSY', effect, ...(reason ? { reason } : {}) }; let calls = 0;
    assert.equal(await retryBusyWriter(() => { calls++; return reply; }, {}, { wait: async () => {} }), reply);
    assert.equal(calls, 1);
  });

for (const [code, effect] of [['WRITER_BUSY', 'unknown'], ['UNKNOWN', 'unknown'], ['WRITER_UNAVAILABLE', 'none']])
  test(`writer retry returns ${code} with effect ${effect} unchanged`, async () => {
    const reply = { ok: false, code, effect }; let calls = 0;
    assert.equal(await retryBusyWriter(async () => { calls++; return reply; }, {}, { wait: async () => {} }), reply);
    assert.equal(calls, 1);
  });

test('writer retry stops at its total bound and includes the last refusal in its error', async () => {
  let clock = 0, calls = 0;
  const replies = [{ code: 'WRITER_BUSY', effect: 'none', attempt: 1 }, { code: 'WRITER_BUSY', effect: 'none', attempt: 2 }];
  await assert.rejects(retryBusyWriter(async () => { clock += 30_000; return replies[calls++]; }, {},
    { limitMs: 60_000, now: () => clock, wait: async () => {} }), error => {
    assert.equal(error.lastReply, replies[1]); assert.ok(error.message.includes(JSON.stringify(replies[1]))); return true;
  });
  assert.equal(calls, 2); assert.equal(clock, 60_000);
});

test('writer retry also bounds an in-flight call and keeps the last busy reply', async () => {
  let calls = 0;
  const busy = { code: 'WRITER_BUSY', effect: 'none' };
  await assert.rejects(retryBusyWriter(() => ++calls === 1 ? busy : new Promise(() => {}), {},
    { limitMs: 20, wait: async () => {} }), error => { assert.equal(error.lastReply, busy); return true; });
  assert.equal(calls, 2);
});

test('writer retry emits one summary containing only busy codes, reason codes, effects and counts', async () => {
  let after, calls = 0;
  const diagnostics = [], retry = writerRetryForTest({ after: action => { after = action; }, diagnostic: value => diagnostics.push(value) });
  const saved = { ok: true }, refusals = [{ code: 'WRITER_BUSY', effect: 'none', text: 'Fabricated private refusal.' },
    { code: 'BUSY', effect: 'none', reason: { code: 'WRITER_BUSY', message: 'Fabricated private reason.' } }];
  assert.equal(await retry(() => refusals[calls++] ?? saved, { text: 'Fabricated submitted body.' }), saved);
  assert.deepEqual(diagnostics, []); after();
  const { slowestCallMilliseconds, longestRetryMilliseconds, ...summary } = JSON.parse(diagnostics[0]);
  assert.ok(Number.isFinite(slowestCallMilliseconds) && slowestCallMilliseconds >= 0);
  assert.ok(Number.isFinite(longestRetryMilliseconds) && longestRetryMilliseconds >= slowestCallMilliseconds);
  assert.deepEqual(summary, { busyRefusals: 2, codesAndEffects: [
    { code: 'WRITER_BUSY', reasonCode: null, effect: 'none', count: 1 },
    { code: 'BUSY', reasonCode: 'WRITER_BUSY', effect: 'none', count: 1 }], inFlightCalls: 0, inFlightRetries: 0 });
  assert.equal(diagnostics.length, 1); assert.ok(!diagnostics[0].includes('Fabricated'));
});

test('writer timings separate the slowest client call from the first-attempt-to-final-reply elapsed time', async () => {
  let clock = 0, after, calls = 0; const diagnostics = [];
  const retry = writerRetryForTest({ after: action => { after = action; }, diagnostic: value => diagnostics.push(value) },
    { now: () => clock, wait: async ms => { clock += ms; } });
  await retry(async () => { clock += ++calls === 1 ? 40 : 20; return calls === 1 ? { code: 'WRITER_BUSY', effect: 'none' } : { ok: true }; }, {});
  after(); const summary = JSON.parse(diagnostics[0]);
  assert.equal(summary.slowestCallMilliseconds, 40); assert.equal(summary.longestRetryMilliseconds, 85);
  assert.equal(summary.inFlightCalls, 0); assert.equal(summary.inFlightRetries, 0); assert.equal(summary.busyRefusals, 1);
});

test('writer timings identify elapsed measurements for a call still in flight at the diagnostic', async () => {
  let clock = 10, after; const diagnostics = [], gate = Promise.withResolvers();
  const retry = writerRetryForTest({ after: action => { after = action; }, diagnostic: value => diagnostics.push(value) }, { now: () => clock });
  const pending = retry(() => gate.promise, {});
  try {
    await new Promise(setImmediate); clock += 125; after(); const summary = JSON.parse(diagnostics[0]);
    assert.equal(summary.slowestCallMilliseconds, 125); assert.equal(summary.longestRetryMilliseconds, 125);
    assert.equal(summary.inFlightCalls, 1); assert.equal(summary.inFlightRetries, 1);
  } finally { gate.resolve({ ok: true }); await pending; }
});

test('writer failure diagnostics retain refusal evidence and omit text bodies', () => {
  const reply = { ok: false, code: 'UNKNOWN', effect: 'unknown', message: 'Fabricated prose',
    document: { blocks: [{ text: 'Fabricated body' }], properties: { title: 'Fabricated title' } }, content: 'Fabricated bytes' };
  const diagnostic = writerReplyDiagnostic(reply);
  assert.deepEqual(JSON.parse(diagnostic), { ok: false, code: 'UNKNOWN', effect: 'unknown', message: '[omitted]',
    document: { blocks: '[omitted]', properties: '[omitted]' }, content: '[omitted]' });
  assert.ok(!diagnostic.includes('Fabricated'));
});

test('Windows hold diagnostics label an SDK operation and emit durations without paths', async t => {
  const root = await temporaryDirectory(t, 'sek-hold-diagnostic-'), stub = join(root, 'open-model.mjs'), main = join(root, 'model.mjs');
  await writeFile(stub, `import fs from 'node:fs/promises'; import { syncBuiltinESMExports } from 'node:module';
    fs.open = async () => ({ close: async () => { await new Promise(resolve => setTimeout(resolve, 5)); } });
    syncBuiltinESMExports();`);
  await writeFile(main, `
    import fs from 'node:fs/promises';
    import { Client } from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/client/index.js'))};
    import { McpServer } from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/server/mcp.js'))};
    import { InMemoryTransport } from ${JSON.stringify(import.meta.resolve('@modelcontextprotocol/sdk/inMemory.js'))};
    const server = new McpServer({name:'fabricated',version:'1'}), client = new Client({name:'fabricated',version:'1'});
    server.registerTool('own_work_create', {inputSchema:{}}, async () => {
      const handle = await fs.open('Fabricated.lock', 0x10000000); await handle.close(); return {content:[]};
    });
    const [a,b] = InMemoryTransport.createLinkedPair(); await server.connect(b); await client.connect(a);
    await client.callTool({name:'own_work_create',arguments:{}}); await client.close(); await server.close();
  `);
  const launch = await windowsWriterLaunch(root, process.env, { platform: 'win32' });
  const env = { ...launch.env }; delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(stub).href, ...launch.args, main], { env, encoding: 'utf8', timeout: testTime(5000) });
  assert.equal(result.error, undefined); assert.equal(result.status, 0, result.stdout + result.stderr);
  const diagnostics = [], after = [], reporter = { after: action => after.push(action), diagnostic: message => diagnostics.push(message) };
  const rows = await launch.reportHolds(reporter);
  assert.equal(rows.length, 1); assert.equal(rows[0].operation, 'own_work_create');
  assert.ok(Number.isFinite(rows[0].holdMilliseconds) && rows[0].holdMilliseconds > 0);
  assert.deepEqual(Object.keys(rows[0]).sort(), ['holdMilliseconds', 'operation']);
  assert.equal(diagnostics.length, 1); assert.ok(!diagnostics[0].includes(root));
  assert.deepEqual(await launch.reportHolds(reporter), []);
  assert.equal(diagnostics.length, 1); assert.equal(after.length, 1); after[0]();
  assert.deepEqual(JSON.parse(diagnostics[1]), { lockOpenErrors: { EBUSY: 0, EPERM: 0, EACCES: 0 } });
  await launch.assertNoSpawn();
});


test('Windows failed lock-open counts combine servers once per test without paths or non-lock failures', async t => {
  const root = await temporaryDirectory(t, 'sek-open-error-diagnostic-'), stub = join(root, 'errors-model.mjs'), main = join(root, 'model.mjs');
  await writeFile(stub, `import fs from 'node:fs/promises'; import { syncBuiltinESMExports } from 'node:module';
    fs.open = async path => { throw Object.assign(Error('Fabricated private path: ' + path), { code: path }); };
    syncBuiltinESMExports();`);
  await writeFile(main, `import fs from 'node:fs/promises';
    for (const code of ['EBUSY', 'EBUSY', 'EPERM', 'EACCES', 'EIO']) {
      try { await fs.open(code, 0x10000000); } catch {}
    }
    try { await fs.open('EIO', 0); } catch {}
  `);
  const after = [], diagnostics = [], reporter = { after: action => after.push(action), diagnostic: value => diagnostics.push(value) };
  for (let server = 0; server < 2; server++) {
    const launch = await windowsWriterLaunch(root, process.env, { platform: 'win32' });
    const env = { ...launch.env }; delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, ['--import', pathToFileURL(stub).href, ...launch.args, main], { env, encoding: 'utf8', timeout: testTime(5000) });
    assert.equal(result.error, undefined); assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.deepEqual(await launch.reportHolds(reporter), []);
    assert.deepEqual(await launch.reportHolds(reporter), []);
    await launch.assertNoSpawn();
  }
  assert.equal(after.length, 1); assert.deepEqual(diagnostics, []); after[0]();
  assert.deepEqual(diagnostics.map(JSON.parse), [{ lockOpenErrors: { EBUSY: 4, EPERM: 2, EACCES: 2, EIO: 2 } }]);
  assert.equal(diagnostics[0].includes(root), false); assert.equal(diagnostics[0].includes('Fabricated'), false);
});
