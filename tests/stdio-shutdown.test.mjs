import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { rows as readRows, cleanupAfterTest, checkoutDiagnostics, temporaryDirectory } from './helpers.mjs';

// The 2000 ms call-log flush deadline in src/call-logging.ts is private, so
// retain its value here and scale both test allowances for scheduling delays.
const shutdownDeadline = 2000;
const elapsedCeiling = testTime(shutdownDeadline + 800);
const exitTimeout = testTime(shutdownDeadline + 1000);

for (const mode of ['idle', 'elicitation', 'hung-log']) test(`real stdin EOF exits promptly: ${mode}`, { timeout: testTime(10000) }, async t => {
  const pending = mode !== 'idle', hung = mode === 'hung-log';
  const parent = await temporaryDirectory(t, 'sek-eof-'), allowed = join(parent, 'allowed'), state = join(parent, 'state');
  await mkdir(allowed);
  const root = join(allowed, 'study');
  const init = await WorkspaceInit.configure(process.cwd(), allowed, 'fixture', { stateDir: state });
  const proposal = await init.run({ location: root });
  const made = await init.run({ location: root, confirm: proposal.confirmation.token });
  assert.equal(made.ok, true);
  const logs = await checkoutDiagnostics(t, 'shutdown');
  const args = [resolve('dist/index.js'), '--bundle', resolve('method-manifest.json'),
    '--workspace-parent', allowed, '--log-dir', logs];
  const preload = join(parent, 'hung-log.mjs'), hungMarker = join(parent, 'hung-sink-started');
  if (hung) await writeFile(preload, `
    import fs from 'node:fs';
    import { basename } from 'node:path';
    import { syncBuiltinESMExports } from 'node:module';
    const original = fs.promises.open;
    fs.promises.open = (path, ...args) => {
      if (basename(String(path)) === 'calls.jsonl') {
        fs.writeFileSync(${JSON.stringify(hungMarker)}, 'started');
        // Model a hung share with active work that retains the process.
        setInterval(() => {}, 100);
        return new Promise(() => {});
      }
      return original(path, ...args);
    };
    syncBuiltinESMExports();
  `);
  const launch = hung ? ['--import', pathToFileURL(preload).href, ...args] : args;
  const child = spawn(process.execPath, launch, { cwd: process.cwd(),
    env: { ...process.env, SEKUNDANTEN_STATE_DIR: state }, stdio: ['pipe', 'pipe', 'pipe'] });
  const closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  cleanupAfterTest(t, async () => { if (child.exitCode === null && child.signalCode === null) { child.kill(); await closed; } }, 'close');
  let buffer = '', stderr = '', received;
  const messages = [];
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n')) !== -1) {
      messages.push(JSON.parse(buffer.slice(0, end))); buffer = buffer.slice(end + 1);
    }
    received?.();
  });
  const waitFor = predicate => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Expected protocol message missing; stderr: ' + stderr)), testTime(4000));
    received = () => { if (messages.some(predicate)) { clearTimeout(timer); resolve(); } };
    received();
  });
  const send = message => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: { elicitation: { form: {} } }, clientInfo: { name: 'fabricated', version: '1' } } });
  await waitFor(message => message.id === 1);
  send({ method: 'notifications/initialized' });
  if (pending) {
    send({ id: 2, method: 'tools/call', params: { name: 'init_context_sek', arguments: { workspaceRef: made.workspace.ref, operationId: '9d96a197-4f79-557d-8512-6516610f3776' } } });
    await waitFor(message => message.method === 'elicitation/create');
  }
  const started = performance.now();
  child.stdin.end();
  let timer;
  const result = await Promise.race([closed, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('EOF did not stop the server')), exitTimeout); })]).finally(() => clearTimeout(timer));
  assert.deepEqual(result, { code: 0, signal: null });
  assert.ok(performance.now() - started < elapsedCeiling);
  assert.equal(stderr, '');
  if (hung) assert.equal(await readFile(hungMarker, 'utf8'), 'started', 'the hanging sink must actually run');
  if (pending && !hung) {
    const rows = await readRows(join(root, '_system/logs/calls.jsonl'));
    assert.equal(rows.filter(row => row.tool === 'init_context_sek').length, 1);
  }
});
