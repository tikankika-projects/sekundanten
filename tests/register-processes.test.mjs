import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { registerTimeLimit } from '../dist/register-rebuild.js';
import { cleanupAfterTest, checkoutDiagnostics, temporaryDirectory, rows } from './helpers.mjs';
import { setTimeout as pause } from 'node:timers/promises';

async function fixture(t, phase) {
  const parent = await temporaryDirectory(t, 'sek-register-kill-'), root = join(parent, 'study'), stateDir = join(parent, 'state');
  const init = await WorkspaceInit.configure(process.cwd(), parent, 'fixture', { stateDir });
  assert.equal((await init.run({ location: root }, { askHost: async () => 'accept' })).ok, true);
  const logs = await checkoutDiagnostics(t, 'register-kill'), preload = join(parent, 'interrupt-register.mjs'), timing = join(parent, 'register-timing.jsonl');
  await writeFile(preload, `import fs from 'node:fs/promises'; import {appendFileSync} from 'node:fs'; import {basename,dirname} from 'node:path'; import threads,{isMainThread} from 'node:worker_threads'; import {syncBuiltinESMExports} from 'node:module';
const {publicationTemporary}=await import(${JSON.stringify(new URL('../dist/publication-temporary.js', import.meta.url).href)});
const selected=process.env.SEK_REGISTER_PHASE;
if(isMainThread&&selected==='timeout'){
const Worker=threads.Worker;threads.Worker=class extends Worker{constructor(file,...args){const started=performance.now();super(file,...args);
if(String(file).endsWith('/register-worker.js')){const terminate=this.terminate.bind(this);this.terminate=(...args)=>{
appendFileSync(${JSON.stringify(timing)},JSON.stringify({elapsed:performance.now()-started})+'\\n');return terminate(...args);};}}};syncBuiltinESMExports();}
if(!isMainThread){
const registerTemporary=async path=>publicationTemporary(basename(String(path)),'ps-register.json')||/^\\.pending-[0-9a-f-]{36}$/.test(basename(String(path)))&&basename(await fs.realpath(dirname(String(path))))==='_system';
const open=fs.open;fs.open=async(path,...args)=>{const temporary=await registerTemporary(path);if(temporary&&selected==='before')process.kill(process.pid,'SIGKILL');
if(temporary&&selected==='swap'){const directory=await fs.realpath(dirname(String(path)));await fs.rename(directory,directory+'-held');await fs.symlink(dirname(directory)+'/outside-register',directory,'dir');}
const handle=await open(path,...args);if(temporary&&['during','timeout'].includes(selected)){
handle.writeFile=async bytes=>{await handle.write(Buffer.from(bytes).subarray(0,10));await handle.sync();if(selected==='during')process.kill(process.pid,'SIGKILL');else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);await new Promise(()=>{});};}return handle;};
const rename=fs.rename;fs.rename=async(from,to,...args)=>{const result=await rename(from,to,...args);if(basename(String(to))==='ps-register.json'&&selected==='after')process.kill(process.pid,'SIGKILL');return result;};syncBuiltinESMExports();}
else if(selected==='commit-published'){
const {OwnWorkStore}=await import(${JSON.stringify(new URL('../dist/own-work-store.js', import.meta.url).href)});
const connect=OwnWorkStore.connectFolder;OwnWorkStore.connectFolder=async function(...args){const store=await connect.apply(this,args);store.fault=phase=>{if(phase==='after_published')process.kill(process.pid,'SIGKILL');};return store;};}
`);
  async function connect(observed = false) {
    const sdk = new Client({ name: 'fabricated-register-process', version: '1' }); cleanupAfterTest(t, () => sdk.close(), 'close');
    const transport = new StdioClientTransport({ command: process.execPath,
      args: [...observed ? ['--import', pathToFileURL(preload).href] : [], resolve('dist/index.js'), '--bundle', resolve('method-manifest.json'), '--workspace-parent', parent, '--log-dir', logs],
      env: { ...process.env, SEKUNDANTEN_STATE_DIR: stateDir, SEK_REGISTER_PHASE: observed ? phase : '' }, stderr: 'pipe' });
    transport.stderr.on('data', () => {}); await sdk.connect(transport);
    return { sdk, call: async (name, args = {}) => (await sdk.callTool({ name, arguments: args })).structuredContent };
  }
  const baseline = await connect();
  assert.equal((await baseline.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated baseline', text: 'Constructed baseline text.\n' })).state, 'confirmed');
  const before = await readFile(join(root, '_system/ps-register.json'));
  return { root, connect, before, baseline, timing };
}

for (const phase of ['before', 'during', 'after']) test(`actual SIGKILL ${phase} register publication never loses the already-confirmed text`, { timeout: testTime(60000) }, async t => {
  const f = await fixture(t, phase), victim = await f.connect(true);
  const baseline = join(f.root, 'Eget material/Fabricated baseline.md');
  await writeFile(baseline, (await readFile(baseline, 'utf8')).replace('Constructed baseline text.', 'Constructed observed hand edit.'));
  const request = { operationId: randomUUID(), title: 'Fabricated retained save', text: 'Constructed irrevocably saved text.\n' };
  await assert.rejects(victim.call('own_work_create', request)); await victim.sdk.close();
  const file = join(f.root, 'Eget material/Fabricated retained save.md'), bytes = await readFile(file);
  assert.ok(bytes.toString().includes(request.text));
  const record = JSON.parse(await readFile(join(f.root, '_system/own-work/created', request.operationId + '.json'))); assert.equal(record.state, 'confirmed');
  const observed = await readFile(join(f.root, '_system/ps-register.json'));
  assert.equal((await rows(join(f.root, '_system/logs/events.jsonl'))).filter(row => row.kind === 'direct').length, 1, 'The direct observation is flushed before register publication');
  if (phase !== 'after') assert.deepEqual(observed, f.before); else assert.ok(JSON.parse(observed).some(row => row.path.endsWith('/Fabricated retained save.md')));
  const survivor = await f.connect(), replay = await survivor.call('own_work_create', request); assert.equal(replay.state, 'confirmed');
  assert.deepEqual(await readFile(file), bytes);
  assert.equal((await survivor.call('own_work_create', { ...request, operationId: randomUUID(), title: 'Fabricated repair trigger' })).state, 'confirmed');
  const repaired = JSON.parse(await readFile(join(f.root, '_system/ps-register.json')));
  assert.ok(repaired.some(row => row.path.endsWith('/Fabricated retained save.md'))); assert.ok(repaired.some(row => row.path.endsWith('/Fabricated repair trigger.md')));
  assert.equal((await rows(join(f.root, '_system/logs/events.jsonl'))).filter(row => row.kind === 'direct').length, phase === 'after' ? 1 : 2,
    'A kill after the direct line but before publication can duplicate that observation on repair');
});

test('a stalled rebuild is terminated at its bound without changing the confirmed reply or publishing later', { timeout: testTime(60000) }, async t => {
  const f = await fixture(t, 'timeout'), writer = await f.connect(true), started = performance.now();
  const saved = await writer.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated bounded save', text: 'Constructed complete saved text.\n' });
  const elapsed = performance.now() - started; assert.equal(saved.state, 'confirmed');
  const timings = await rows(f.timing); assert.equal(timings.length, 1);
  assert.ok(timings[0].elapsed < registerTimeLimit + 1500, `Register termination took ${timings[0].elapsed} ms`);
  t.diagnostic(`Register termination: ${timings[0].elapsed.toFixed(1)} ms; complete save and reply: ${elapsed.toFixed(1)} ms`);
  assert.deepEqual(await readFile(join(f.root, '_system/ps-register.json')), f.before);
  assert.ok((await writer.call('own_work_read', { target: saved.target })).document.body.includes('Constructed complete saved text.'));
  const afterRead = await readFile(join(f.root, '_system/ps-register.json')); assert.deepEqual(afterRead, f.before);
  const deadline = Date.now() + testTime(5000);
  while (!(await rows(join(f.root, '_system/logs/calls.jsonl'), { completeLinesOnly: true })).some(row => row.code === 'REGISTER_TIMEOUT' && row.outcome === 'ok')) {
    assert.ok(Date.now() < deadline); await pause(10);
  }
  assert.equal((await f.baseline.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated timeout repair', text: 'Constructed later save.\n' })).state, 'confirmed');
  assert.ok(JSON.parse(await readFile(join(f.root, '_system/ps-register.json'))).some(row => row.path.endsWith('/Fabricated bounded save.md')));
});


test('a directory link swapped at register temporary creation never overwrites an outside register', { skip: process.platform === 'win32', timeout: testTime(60000) }, async t => {
  const f = await fixture(t, 'swap'), outside = join(f.root, 'outside-register');
  await mkdir(outside); const sentinel = Buffer.from('Constructed outside register, never replace.');
  await writeFile(join(outside, 'ps-register.json'), sentinel);
  const writer = await f.connect(true);
  const saved = await writer.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated safe publication', text: 'Constructed saved text.\n' });
  assert.equal(saved.state, 'confirmed');
  assert.deepEqual(await readFile(join(outside, 'ps-register.json')), sentinel);
  assert.deepEqual(JSON.parse(await readFile(join(f.root, '_system-held/ps-register.json'))), JSON.parse(f.before));
});


test('explicit recovery clears a direct row after a killed published commit; operation reads stay read-only', { timeout: testTime(60000) }, async t => {
  const f = await fixture(t, 'commit-published'), baselinePath = 'Eget material/Fabricated baseline.md';
  const initial = (await f.baseline.call('own_work_list', { workspaceId: JSON.parse(await readFile(join(f.root, '.sekundanten.json'))).workspace })).documents.find(row => row.name === 'Fabricated baseline.md');
  await writeFile(join(f.root, baselinePath), (await readFile(join(f.root, baselinePath), 'utf8')).replace('Constructed baseline text.', 'Constructed hand edit.'));
  await f.baseline.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated direct observation', text: 'Constructed trigger.\n' });
  const registerPath = join(f.root, '_system/ps-register.json'), before = await readFile(registerPath);
  assert.equal(JSON.parse(before).find(row => row.path === baselinePath).changed.operation, 'direct');
  const document = (await f.baseline.call('own_work_read', { target: initial.target })).document;
  const request = { target: initial.target, operationId: randomUUID(), expectedRevision: document.revision,
    changes: { blocks: [{ id: document.blocks[0].id, text: 'Constructed recovered change.\n' }] } };
  const victim = await f.connect(true); await assert.rejects(victim.call('own_work_commit', request)); await victim.sdk.close();
  const journal = join(f.root, '_system/own-work/journal', request.operationId + '.json'), prepared = await readFile(journal), bytes = await readFile(join(f.root, baselinePath));
  const history = await f.baseline.call('own_work_operation_read', { target: initial.target, operationId: request.operationId });
  assert.equal(history.state, 'unknown'); assert.equal(JSON.parse(prepared).state, 'prepared'); assert.deepEqual(await readFile(journal), prepared); assert.deepEqual(await readFile(registerPath), before);
  const recovered = await f.baseline.call('own_work_operation_recover', { target: initial.target, operationId: request.operationId });
  assert.equal(recovered.state, 'confirmed'); assert.deepEqual(await readFile(join(f.root, baselinePath)), bytes);
  const repaired = await readFile(registerPath); assert.equal(JSON.parse(repaired).find(row => row.path === baselinePath).changed.operation, request.operationId);
  await f.baseline.call('own_work_operation_recover', { target: initial.target, operationId: request.operationId });
  assert.deepEqual(await readFile(registerPath), repaired, 'Historical recovery does not rebuild');
  await f.baseline.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated later save', text: 'Constructed later save.\n' });
  assert.equal(JSON.parse(await readFile(registerPath)).find(row => row.path === baselinePath).changed.operation, request.operationId);
});
