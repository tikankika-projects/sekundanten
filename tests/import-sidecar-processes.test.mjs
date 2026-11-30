import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { canonical } from '../dist/own-work-store.js';
import { validBlock } from '../vendor/ps-metadata-001/metadata.mjs';
import { checkoutDiagnostics, cleanupAfterTest, temporaryDirectory } from './helpers.mjs';

for (const binary of [false, true]) for (const phase of ['prepared', 'file_write', 'file_published', 'sidecar_write', 'published', 'confirmed']) {
  // POSIX creates these two final files directly; Windows publishes from an exclusive temporary instead.
  test(`actual SIGKILL at import ${phase} retains chosen sidecar metadata (${binary ? 'binary' : 'text'})`, {
    timeout: testTime(60000), skip: process.platform === 'win32' && ['file_write', 'sidecar_write'].includes(phase),
  }, async t => {
    const parent = await temporaryDirectory(t, 'sek-sidecar-kill-'), root = join(parent, 'study'), stateDir = join(parent, 'state');
    const init = await WorkspaceInit.configure(process.cwd(), parent, 'fixture', { stateDir });
    assert.equal((await init.run({ location: root }, { askHost: async () => 'accept' })).ok, true);
    const preload = join(parent, 'interrupt.mjs'), logs = await checkoutDiagnostics(t, 'sidecar-kill');
    await writeFile(preload, `import fs from 'node:fs/promises'; import {syncBuiltinESMExports} from 'node:module';
const {MaterialAdd}=await import(${JSON.stringify(new URL('../dist/material-add.js', import.meta.url).href)});
const add=MaterialAdd.prototype.add; MaterialAdd.prototype.add=function(...args){this.options.fault=phase=>{if(phase===process.env.SEK_IMPORT_PHASE)process.kill(process.pid,'SIGKILL');};return add.apply(this,args);};
const open=fs.open; fs.open=async(path,...args)=>{const handle=await open(path,...args); const actual=await fs.realpath(path).catch(()=> '');
if(actual.endsWith('/Osorterat/Fabricated.txt')&&process.env.SEK_IMPORT_PHASE==='file_write'||actual.endsWith('/Osorterat/Fabricated.txt.ps.json')&&process.env.SEK_IMPORT_PHASE==='sidecar_write'){
handle.writeFile=async bytes=>{await handle.write(Buffer.from(bytes).subarray(0,10));await handle.sync();process.kill(process.pid,'SIGKILL');await new Promise(()=>{});};}return handle;};syncBuiltinESMExports();`);
    async function connect(kill = false) {
      const sdk = new Client({ name: 'fabricated-sidecar-process', version: '1' }); cleanupAfterTest(t, () => sdk.close(), 'close');
      const transport = new StdioClientTransport({ command: process.execPath,
        args: [...kill ? ['--import', pathToFileURL(preload).href] : [], resolve('dist/index.js'), '--bundle', resolve('method-manifest.json'), '--workspace-parent', parent, '--log-dir', logs],
        env: { ...process.env, SEKUNDANTEN_STATE_DIR: stateDir, SEK_IMPORT_PHASE: kill ? phase : '' }, stderr: 'pipe' });
      transport.stderr.on('data', () => {}); await sdk.connect(transport);
      return { sdk, call: async (name, args) => (await sdk.callTool({ name, arguments: args })).structuredContent };
    }
    const bytes = binary ? Buffer.from([0, 255, 13, 10, 128, ...Buffer.from('Constructed binary payload.')]) : Buffer.from('---\nname: Fabricated Person\n---\nConstructed exact import.\r\n');
    const req = { operationId: randomUUID(), under: workspaceReadRef('Osorterat'), name: 'Fabricated.txt',
      content: bytes.toString('base64'), mediaType: binary ? 'application/octet-stream' : 'text/plain' };
    const victim = await connect(true);
    await assert.rejects(victim.call('material_add_sek', req)); await victim.sdk.close();
    const recordPath = join(root, '_system/own-work/material', req.operationId + '.json'), retained = await readFile(recordPath), record = JSON.parse(retained);
    const chosen = Buffer.from(canonical(record.plan.sidecar) + '\n');
    assert.equal(validBlock(record.plan.sidecar.ps).valid, true); assert.equal(record.plan.sidecar.ps.operation, req.operationId);
    const file = join(root, 'Osorterat', record.plan.name), sidecar = file + '.ps.json';
    const survivor = await connect();
    const lookup = await survivor.call('operation_lookup_sek', { operationId: req.operationId });
    assert.equal(lookup.receipt?.outcome ?? lookup.code, phase === 'confirmed' ? 'confirmed' : 'UNKNOWN');
    assert.deepEqual(await readFile(recordPath), retained, 'Lookup remains read-only');
    await assert.rejects(readFile(join(root, '_system/ps-register.json')), { code: 'ENOENT' }, 'Lookup never rebuilds an index');
    const replay = await survivor.call('material_add_sek', req);
    if (phase === 'prepared') {
      assert.equal(replay.code, 'NOT_FOUND'); assert.deepEqual(await readdir(join(root, 'Osorterat')), []);
    } else if (phase === 'file_write') {
      assert.equal(replay.code, 'OPERATION_DRIFT'); assert.deepEqual(await readFile(file), bytes.subarray(0, 10));
      await assert.rejects(readFile(sidecar), { code: 'ENOENT' });
    } else {
      assert.equal(replay.ok, true, JSON.stringify(replay)); assert.equal(replay.receipt.outcome, 'confirmed');
      assert.equal(replay.receipt.at, record.plan.sidecar.ps.created); assert.deepEqual(await readFile(file), bytes);
      assert.deepEqual(JSON.parse(await readFile(recordPath)).plan.sidecar, record.plan.sidecar);
      assert.deepEqual(await readFile(sidecar), phase === 'sidecar_write' ? chosen.subarray(0, 10) : chosen);
      assert.equal(replay.receipt.sidecar, phase === 'sidecar_write' ? 'unavailable' : 'saved');
      if (['file_published', 'published'].includes(phase)) {
        const rows = JSON.parse(await readFile(join(root, '_system/ps-register.json')));
        assert.equal(rows.find(row => row.path === 'Osorterat/' + record.plan.name).changed.operation, req.operationId, 'A retry that settles the import rebuilds its row');
      }
      assert.deepEqual((await survivor.call('material_add_sek', req)).receipt, replay.receipt);
      assert.deepEqual((await survivor.call('operation_lookup_sek', { operationId: req.operationId })).receipt, replay.receipt);
    }
  });
}
