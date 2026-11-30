import { workspaceReadRef } from '../dist/workspace-read.js';
import { testTime } from './time.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { constants, existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readFile, realpath, rm, writeFile, readdir } from 'node:fs/promises';
import { join, parse, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { cleanupAfterTest, drainStdioStderr, fixture, hash, methodReply, writerReplyDiagnostic as replyJSON, writerRetryForTest } from './helpers.mjs';
import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';
import { windowsWriterLaunch } from './windows-writer-fixture.mjs';

const flags = constants.O_RDWR | constants.O_CREAT | 0x10000000;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const importNames = async root => (await readdir(join(root, 'Osorterat'))).filter(name => !name.endsWith('.ps.json'));
async function until(action, message, limit = 5000) {
  const end = Date.now() + testTime(limit);
  while (!await action()) { assert.ok(Date.now() < end, message); await delay(10); }
}
const absent = pid => { try { process.kill(pid, 0); return false; } catch (error) { if (error.code === 'ESRCH') return true; throw error; } };
async function study(t, volume) {
  const base = await realpath(await mkdtemp(volume === 'D' ? 'D:\\sek-native-w-' : join(await fixtureTemporaryParent(), 'sek-native-w-')));
  cleanupAfterTest(t, () => rm(base, { recursive: true, force: true }));
  const home = join(base, 'home'), allowed = join(home, 'allowed'), state = join(home, 'settings', 'state'), logs = join(base, 'logs');
  for (const folder of [allowed, join(home, 'settings'), logs]) await mkdir(folder, { recursive: true });
  const bundle = await fixture(); cleanupAfterTest(t, () => rm(bundle.root, { recursive: true, force: true }));
  const root = join(allowed, 'study'), peers = [];
  assert.equal(parse(root).root.toUpperCase(), volume + ':\\');
  async function connect(extra = [], policy = 'auto') {
    const launch = await windowsWriterLaunch(base, { ...process.env, HOME: home, USERPROFILE: home, SEKUNDANTEN_STATE_DIR: state, NODE_OPTIONS: '' });
    const transport = new StdioClientTransport({ command: process.execPath,
      args: [...launch.args, ...extra, resolve('dist/index.js'), '--bundle', bundle.path, '--workspace-parent', allowed, '--log-dir', logs, '--writer-lock', policy], env: launch.env, stderr: 'pipe' });
    const stderr = drainStdioStderr(transport), client = new Client({ name: 'fabricated-windows-writer', version: '1' });
    const close = async () => { if (stderr().bytes) t.diagnostic(JSON.stringify(stderr())); await client.close(); await launch.reportHolds(t); await launch.assertNoSpawn(); };
    cleanupAfterTest(t, close, 'close');
    await client.connect(transport);
    const call = async (name, args = {}) => {
      try {
        const reply = await client.callTool({ name, arguments: args });
        return reply.structuredContent ?? methodReply(reply);
      } finally { await launch.reportHolds(t); }
    };
    const proposed = await call('init_workspace_sek', { location: root });
    const initialised = proposed.confirmation ? await call('init_workspace_sek', { location: root, confirm: proposed.confirmation.token }) : proposed;
    assert.equal(initialised.ok, true, replyJSON(initialised));
    const peer = { client, transport, call, close }; peers.push(peer); return peer;
  }
  const first = await connect();
  return { base, root, first, connect, lock: join(root, '_system/own-work/journal/workspace.lock'), close: async () => { for (const peer of peers.reverse()) await peer.close(); } };
}
async function holder(t, pathname) {
  const source = `const fs=require('node:fs'); const fd=fs.openSync(process.argv[1],Number(process.argv[2]),0o600); process.stdout.write('held'); process.stdin.resume();process.stdin.on('end',()=>{fs.closeSync(fd);process.exit(0);});`;
  const child = spawn(process.execPath, ['-e', source, pathname, String(flags)], { stdio: ['pipe', 'pipe', 'pipe'] });
  const ended = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal })); });
  let ready = false; child.stdout.on('data', () => { ready = true; }); child.stderr.resume();
  cleanupAfterTest(t, async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await ended; }, 'close');
  await until(() => ready, 'Outside holder must acquire before the contender starts');
  return { child, ended, release: async () => { child.stdin.end(); assert.equal((await ended).code, 0); } };
}
for (const volume of ['C', 'D']) {
  const native = { skip: process.platform !== 'win32' || volume === 'D' && !existsSync('D:\\'), timeout: testTime(120_000) };
  test(`Windows ${volume}: outside holder forces busy without Python and earlier zero/one-byte locks stay unchanged`, native, async t => {
    const retry = writerRetryForTest(t);
    for (const bytes of ['', 'x']) {
      const f = await study(t, volume);
      await mkdir(join(f.root, '_system/own-work/journal'), { recursive: true });
      await writeFile(f.lock, bytes); const identity = await lstat(f.lock, { bigint: true });
      const saved = await f.first.call('own_work_create', { operationId: randomUUID(), title: 'Fabricated original', text: 'Fabricated unchanged body.\n' });
      assert.equal(saved.state, 'confirmed', replyJSON(saved));
      const path = join(f.root, saved.folder, saved.name), original = await readFile(path), outside = await holder(t, f.lock);
      const request = { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision, changes: { properties: { set: { title: 'Fabricated later title' } } } };
      const started = performance.now(), refused = await f.first.call('own_work_commit', request);
      assert.ok(performance.now() - started < 10_000, replyJSON(refused));
      retry.record(refused);
      assert.equal(refused.code, 'WRITER_BUSY', replyJSON(refused)); assert.equal(refused.effect, 'none', replyJSON(refused)); assert.deepEqual(await readFile(path), original);
      await outside.release();
      const changed = await retry(args => f.first.call('own_work_commit', args), request); assert.equal(changed.state, 'confirmed', replyJSON(changed));
      assert.equal(hash(await readFile(path)), changed.receipt.resultingRevision, replyJSON(changed));
      assert.equal(await readFile(f.lock, 'utf8'), bytes); assert.equal((await lstat(f.lock, { bigint: true })).ino, identity.ino);
      await f.close();
    }
  });
  test(`Windows ${volume}: four Python-free stdio writers retain every create, edit and import in three rounds`, { ...native, timeout: testTime(600_000) }, async t => {
    const retry = writerRetryForTest(t), write = (peer, name, request) => retry(args => peer.call(name, args), request);
    const f = await study(t, volume), peers = [f.first, ...await Promise.all([f.connect([], 'node-only'), f.connect(), f.connect()])];
    const description = await f.first.call('sekundanten_start');
    assert.equal(description.ok, true, replyJSON(description));
    const under = workspaceReadRef('Osorterat');
    for (let round = 0; round < 3; round++) {
      const beforeCreates = await readdir(join(f.root, 'Eget material'));
      const creates = await Promise.all(peers.map((peer, index) => write(peer, 'own_work_create', { operationId: randomUUID(), title: `Fabricated ${round}-${index}`, text: `Fabricated body ${round}-${index}.\n` })));
      assert.equal((await readdir(join(f.root, 'Eget material'))).length, beforeCreates.length + peers.length, replyJSON(creates));
      assert.equal(new Set(creates.map(reply => reply.name)).size, peers.length, replyJSON(creates));
      for (const [index, saved] of creates.entries()) {
        assert.equal(saved.state, 'confirmed', replyJSON(saved));
        const bytes = await readFile(join(f.root, saved.folder, saved.name));
        assert.equal(hash(bytes), saved.revision, replyJSON(saved));
        assert.ok(bytes.includes(Buffer.from(`Fabricated body ${round}-${index}.\n`)), replyJSON(saved));
        const read = await peers[index].call('own_work_read', { target: saved.target });
        assert.equal(read.ok, true, replyJSON(read));
        assert.equal(read.document.blocks[0].text, `Fabricated body ${round}-${index}.\n`, replyJSON(read));
      }
      const original = creates[0], changes = peers.map((peer, index) => write(peer, 'own_work_commit', { target: original.target, operationId: randomUUID(), expectedRevision: original.revision,
        changes: { properties: { set: { title: `Fabricated winner ${round}-${index}` } } } }));
      const edits = await Promise.all(changes); assert.equal(edits.filter(item => item.state === 'confirmed').length, 1, replyJSON(edits)); assert.equal(edits.filter(item => item.state === 'conflict').length, 3, replyJSON(edits));
      for (const edit of edits.filter(item => item.state === 'conflict')) {
        assert.equal(edit.code, 'CONFLICT', replyJSON(edit)); assert.equal(edit.effect, 'none', replyJSON(edit));
      }
      assert.equal(hash(await readFile(join(f.root, original.folder, original.name))), edits.find(item => item.state === 'confirmed').receipt.resultingRevision, replyJSON(edits));
      const beforeImports = await importNames(f.root);
      const imports = await Promise.all(peers.map((peer, index) => write(peer, 'material_add_sek', { operationId: randomUUID(), under, name: `Fabricated ${round}.txt`, mediaType: 'text/plain', content: Buffer.from(`Fabricated import ${round}-${index}.\n`).toString('base64') })));
      for (const reply of imports) assert.equal(reply.ok, true, replyJSON(reply));
      assert.equal(new Set(imports.map(item => item.receipt.name)).size, 4, replyJSON(imports));
      assert.equal((await importNames(f.root)).length, beforeImports.length + peers.length, replyJSON(imports));
      for (const [index, added] of imports.entries()) {
        assert.ok(existsSync(join(f.root, 'Osorterat', added.receipt.name + '.ps.json')), replyJSON(added));
        assert.equal(added.ok, true, replyJSON(added)); const bytes = await readFile(join(f.root, 'Osorterat', added.receipt.name));
        assert.equal(bytes.toString(), `Fabricated import ${round}-${index}.\n`, replyJSON(added)); assert.equal(hash(bytes), added.receipt.revision, replyJSON(added));
      }
      const repeated = { operationId: randomUUID(), under, name: `Fabricated shared ${round}.txt`, mediaType: 'text/plain', content: Buffer.from('Fabricated idempotent import.\n').toString('base64') };
      const beforeReplays = await importNames(f.root);
      const replays = await Promise.all(peers.map(peer => write(peer, 'material_add_sek', repeated)));
      for (const reply of replays) { assert.equal(reply.ok, true, replyJSON(reply)); assert.deepEqual(reply.receipt, replays[0].receipt, replyJSON(replays)); }
      assert.equal((await importNames(f.root)).length, beforeReplays.length + 1, replyJSON(replays));
      assert.equal(await readFile(join(f.root, 'Osorterat', replays[0].receipt.name), 'utf8'), 'Fabricated idempotent import.\n', replyJSON(replays));
    }
    await f.close();
  });
  test(`Windows ${volume}: one Python-free stdio server retains four parallel imports`, native, async t => {
    const f = await study(t, volume);
    const description = await f.first.call('sekundanten_start');
    assert.equal(description.ok, true, replyJSON(description));
    const under = workspaceReadRef('Osorterat');
    const requests = Array.from({ length: 4 }, (_, index) => ({ operationId: randomUUID(), under, name: `Fabricated parallel ${index}.txt`,
      mediaType: 'text/plain', content: Buffer.from(`Fabricated parallel body ${index}.\n`).toString('base64') }));
    const before = await importNames(f.root);
    const replies = await Promise.all(requests.map(request => f.first.call('material_add_sek', request)));
    const busy = replies.filter(reply => reply.code === 'WRITER_BUSY' || reply.code === 'BUSY');
    t.diagnostic(JSON.stringify({ firstAttempts: replies.length, busyRefusals: busy.length, codes: replies.map(reply => reply.code ?? null) }));
    assert.equal(busy.length, 0, replyJSON(replies));
    for (const reply of replies) assert.equal(reply.ok, true, replyJSON(reply));
    assert.equal(new Set(replies.map(reply => reply.receipt.name)).size, 4, replyJSON(replies));
    assert.equal((await importNames(f.root)).length, before.length + requests.length, replyJSON(replies));
    for (const [index, reply] of replies.entries()) {
      assert.ok(existsSync(join(f.root, 'Osorterat', reply.receipt.name + '.ps.json')), replyJSON(reply));
      const expected = Buffer.from(requests[index].content, 'base64'), bytes = await readFile(join(f.root, 'Osorterat', reply.receipt.name));
      assert.deepEqual(bytes, expected, replyJSON(reply)); assert.equal(hash(bytes), reply.receipt.revision, replyJSON(reply));
      const read = await f.first.call('file_read_sek', { ref: reply.receipt.ref });
      assert.equal(read.ok, true, replyJSON(read));
      assert.deepEqual(Buffer.from(read.content, read.encoding), expected, replyJSON(read));
    }
    await f.close();
  });
  test(`Windows ${volume}: killing a holder during publication releases the Node lock and recovers exactly once`, native, async t => {
    const retry = writerRetryForTest(t);
    const f = await study(t, volume), ready = join(f.base, 'published'), barrier = join(f.base, 'publication-barrier.mjs');
    await writeFile(barrier, `
      import { OwnWorkStore } from ${JSON.stringify(pathToFileURL(resolve('dist/own-work-store.js')).href)};
      import { writeFileSync } from 'node:fs';
      const connect = OwnWorkStore.connectFolder;
      OwnWorkStore.connectFolder = async function(...args) {
        const store = await connect.apply(this,args), previous = store.fault;
        store.fault = phase => { previous?.(phase); if (phase === 'after_create_published') {
          writeFileSync(${JSON.stringify(ready)}, 'published'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);
        }}; return store;
      };
    `);
    const crashing = await f.connect(['--import', pathToFileURL(barrier).href]), request = { operationId: randomUUID(), title: 'Fabricated interrupted create', text: 'Fabricated interrupted bytes.\n' };
    const pending = crashing.call('own_work_create', request).then(result => ({ result }), error => ({ error }));
    await until(async () => await readFile(ready, 'utf8').catch(() => '') === 'published', 'The real writer must reach publication under its lock');
    let unexpected;
    try {
      await assert.rejects(async () => { unexpected = await open(f.lock, flags); }, { code: 'EBUSY' });
    } finally { await unexpected?.close(); }
    const pid = crashing.transport.pid; process.kill(pid, 'SIGKILL');
    await until(() => absent(pid), 'Killed writer exit must be confirmed before recovery');
    const interrupted = await pending;
    assert.ok(interrupted.error, replyJSON(interrupted.result));
    const recovered = await retry(args => f.first.call('own_work_create', args), request); assert.equal(recovered.state, 'confirmed', replyJSON(recovered));
    const again = await retry(args => f.first.call('own_work_create', args), request);
    assert.equal(again.ok, true, replyJSON(again)); assert.deepEqual(again.receipt, recovered.receipt, replyJSON(again));
    assert.equal(hash(await readFile(join(f.root, recovered.folder, recovered.name))), recovered.revision, replyJSON(recovered));
    assert.deepEqual(await readdir(join(f.root, recovered.folder)), [recovered.name]);
    const lock = await open(f.lock, flags); await lock.close();
    await f.close();
  });
}
