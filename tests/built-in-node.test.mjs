import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { NotesStore } from '../dist/notes-store.js';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { cleanupAfterTest, drainStdioStderr, fixture, temporaryDirectory, serviceEnvironment } from './helpers.mjs';
import { testTime } from './time.mjs';

for (const developer of [false, true])
test(`macOS stdio saves and maintains earlier logs with all child processes banned (developer=${developer})`,
  { skip: process.platform !== 'darwin', timeout: testTime(60_000) }, async t => {
    const f = await fixture(); cleanupAfterTest(t, () => rm(f.root, { recursive: true, force: true }));
    const outer = await temporaryDirectory(t, 'sek-built-in-node-'), state = join(outer, 'state'), logs = join(outer, 'logs');
    const root = join(f.root, 'Study'), init = await WorkspaceInit.configure(process.cwd(), f.root, 'fixture', { stateDir: state });
    const proposal = await init.run({ location: root });
    const setup = await init.run({ location: root, confirm: proposal.confirmation.token });
    assert.equal(setup.ok, true);
    const workspaceRef = setup.workspace.ref;
    const notes = new NotesStore({ root, workspaceRef, language: 'en',
      caller: { route: 'shell', client: 'fabricated-shell' }, verifyWorkspace: async () => {} });
    const requests = [];
    for (const word of ['done', 'drop']) requests.push(await notes.add({ workspaceRef, operationId: randomUUID(),
      text: `Fabricated request to ${word}.`, target: { kind: 'workspace', workspaceRef } }));

    // Leave a real prepared operation for the server to recover under its writer lock.
    let interrupt = false;
    const store = await OwnWorkStore.connectFolder(root, 'Eget material', workspaceRef,
      phase => { if (interrupt && phase === 'after_prepared') throw Error('Fabricated interruption'); });
    const earlier = await store.create({ operationId: randomUUID(), title: 'Fabricated recovery', text: 'Keep these bytes.' }, 'learner');
    const recoveryId = randomUUID(), recoveryPath = join(root, 'Eget material', earlier.name);
    const original = await readFile(recoveryPath);
    interrupt = true;
    await assert.rejects(store.commit({ target: earlier.target, operationId: recoveryId, expectedRevision: earlier.revision,
      changes: { properties: { set: { title: 'Fabricated unsaved change' } } } }, 'learner'), { code: 'IO_ERROR' });

    await mkdir(logs, { mode: 0o700 });
    const old = { at: new Date(Date.now() - 31 * 86400_000).toISOString(), kind: 'connection.open',
      session: randomUUID(), route: 'client', client: 'unknown', serviceVersion: '0.0.0' };
    const recent = { ...old, at: new Date().toISOString() };
    const legacy = join(logs, `usage-${randomUUID()}.jsonl`);
    await writeFile(legacy, [old, recent].map(row => JSON.stringify(row) + '\n').join(''), { mode: 0o600 });

    const preload = join(outer, 'ban-child-process.cjs');
    await writeFile(preload, `const assert = require('node:assert/strict');
const cp = require('node:child_process');
const refused = () => { throw Object.assign(new Error('Fabricated child-process ban'), { code: 'ERR_MCP_NODE_HOST_NOT_NODE' }); };
cp.ChildProcess.prototype.spawn = refused;
for (const name of ['spawn', 'spawnSync', 'fork', 'exec', 'execSync', 'execFile', 'execFileSync']) cp[name] = refused;
require('node:module').syncBuiltinESMExports();
assert.throws(() => cp.spawn(process.execPath, ['-e', '']), { code: 'ERR_MCP_NODE_HOST_NOT_NODE' });
`);
    const client = new Client({ name: 'fabricated-built-in-node', version: '1' });
    cleanupAfterTest(t, () => client.close(), 'close');
    const transport = new StdioClientTransport({ command: process.execPath, stderr: 'pipe',
      args: ['--require', preload, 'dist/index.js', '--bundle', f.path, '--workspace-parent', f.root,
        '--log-dir', logs, '--writer-lock', 'node-only', '--developer-mode', String(developer)],
      env: { ...await serviceEnvironment(t), SEKUNDANTEN_STATE_DIR: state } });
    const stderr = drainStdioStderr(transport);
    await client.connect(transport);
    const call = async (name, args = {}) => {
      const reply = await client.callTool({ name, arguments: args });
      if (name !== 'own_work_operation_recover') assert.notEqual(reply.isError, true, `${name}: ${JSON.stringify(reply)} ${stderr().text}`);
      assert.ok(reply.structuredContent, name);
      return reply.structuredContent;
    };
    const recovered = await call('own_work_operation_recover', { target: earlier.target, operationId: recoveryId });
    assert.equal(recovered.code, 'NOT_SAVED'); assert.equal(recovered.effect, 'none');
    assert.deepEqual(await readFile(recoveryPath), original);

    const saved = await call('own_work_create', { operationId: randomUUID(), title: 'Fabricated saved text', text: 'Fabricated original.' });
    assert.equal(saved.state, 'confirmed');
    const read = (await call('own_work_read', { target: saved.target })).document;
    const changed = await call('own_work_commit', { target: saved.target, operationId: randomUUID(), expectedRevision: read.revision,
      changes: { blocks: [{ id: read.blocks[0].id, text: 'Fabricated revised.\n' }] } });
    assert.equal(changed.state, 'confirmed');
    assert.equal((await call('own_work_read', { target: saved.target })).document.blocks[0].text, 'Fabricated revised.\n');
    const memo = { workspaceRef, operationId: randomUUID(), text: '  Fabricated memo\r\n' };
    assert.equal((await call('memo_add_sek', memo)).effect, 'confirmed');
    assert.equal((await notes.listMemos()).items[0].text, memo.text);
    for (const [index, name] of ['ai_request_done_sek', 'ai_request_drop_sek'].entries()) {
      const request = requests[index];
      assert.equal((await call(name, { workspaceRef, operationId: randomUUID(), ref: workspaceReadRef(request.path),
        expectedRevision: request.revision })).effect, 'confirmed');
    }
    assert.deepEqual((await notes.list()).items.map(item => item.state).sort(), ['done', 'dropped']);
    const imported = await call('material_add_sek', { operationId: randomUUID(), under: workspaceReadRef('Osorterat'),
      name: 'Fabricated import.txt', encoding: 'utf-8', content: 'Fabricated import.\r\n' });
    assert.equal(imported.receipt.outcome, 'confirmed');
    assert.equal(await readFile(join(root, 'Osorterat', imported.receipt.name), 'utf8'), 'Fabricated import.\r\n');
    assert.equal(await readFile(legacy, 'utf8'), JSON.stringify(recent) + '\n', 'Earlier-store maintenance acquired its native lock');
    if (developer) {
      const status = await call('usage_log_status_sek');
      assert.equal(status.enabled, true); assert.equal(status.writable, 'yes'); assert.ok(status.rows > 0);
      assert.equal((await call('usage_export_sek')).status, 'exported');
      const stopped = await call('usage_log_choice_sek', { action: 'stop_log' });
      assert.equal(stopped.status, 'continued'); assert.equal(stopped.persisted, true);
      assert.equal((await call('usage_log_choice_sek', { action: 'continue_with_log' })).status, 'resumed');
    }
    await client.close();
    const usage = join(logs, 'usage-log');
    const folders = await readdir(usage).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    assert.equal(folders.length > 0, developer);
    assert.equal(stderr().text.includes('Fabricated child-process ban'), false);
  });
