import { testTime } from './time.mjs';
import { requireNativePython } from './python-precondition.mjs';
import { destinationMatches } from './filesystem-destination.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { constants } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { Diagnostics, FolderLog, folderLogLimit } from '../dist/diagnostics.js';
import { loadCatalogue } from '../dist/catalogue.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { MaterialAdd } from '../dist/material-add.js';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { pinSelectedSource } from '../dist/selected-source.js';
import { WorkspaceRead, workspaceReadRef } from '../dist/workspace-read.js';
import { replaceFile, synchroniseDirectory } from '../dist/platform.js';
import { acquireLock as pythonLock } from '../dist/python-lock.js';
import { checkoutDiagnostics, fixture, serviceEnvironment, temporaryDirectory } from './helpers.mjs';
import { seedOwnWork } from '../tools/seed-own-work.mjs';

const require = createRequire(import.meta.url), fs = require('node:fs/promises'), children = require('node:child_process');
const failure = code => Object.assign(new Error('Fabricated I/O refusal'), { code });
async function patch(object, overrides, action) {
  const original = Object.fromEntries(Object.keys(overrides).map(key => [key, object[key]]));
  Object.assign(object, overrides); syncBuiltinESMExports();
  try { return await action(); } finally { Object.assign(object, original); syncBuiltinESMExports(); }
}
const directoryLink = (target, name) => fs.symlink(target, name, process.platform === 'win32' ? 'junction' : 'dir');
async function workspace(t) {
  const parent = await temporaryDirectory(t, 'sek-guards-'), root = join(parent, 'study'), stateDir = join(parent, 'state');
  const init = await WorkspaceInit.configure(process.cwd(), parent, 'fabricated', { stateDir });
  const made = await init.run({ location: root }, { askHost: async () => 'accept' });
  assert.equal(made.ok, true);
  return { parent, root, stateDir, init, made };
}
async function ownWork(t, fault) {
  const parent = await temporaryDirectory(t, 'sek-native-'), f = await seedOwnWork(parent);
  const store = await OwnWorkStore.connect(f.root, fault), target = { serviceId: 'sekundanten', workspaceId: f.workspaceId, objectId: f.masterId };
  const before = await store.read(target, 'learner');
  return { ...f, store, target, before, document: join(f.root, 'own-work/master.md'), request: {
    target, expectedRevision: before.revision, operationId: randomUUID(), changes: { properties: { set: { title: 'Fabricated changed title' } } },
  } };
}
const row = () => ({ timestamp: new Date().toISOString(), requestId: randomUUID(), instanceId: randomUUID(), operation: 'support_prepare',
  outcome: 'prepared', build: 'a'.repeat(64), releaseIdentity: 'b'.repeat(64), prepared: [] });
async function refusedLaunch(t, args, code = 'INVALID_EXPERIMENT') {
  await assert.rejects(promisify(children.execFile)(process.execPath, [resolve('dist/index.js'), ...args],
    { cwd: process.cwd(), env: await serviceEnvironment(t), timeout: testTime(15000), windowsHide: true }), error => {
    assert.equal(error.code, 1); assert.equal(error.stdout, ''); assert.match(error.stderr, new RegExp(code)); return true;
  });
}

test('native launch rejects empty and unknown experiment profiles', async t => {
  const logs = await checkoutDiagnostics(t, 'native-profile');
  for (const profile of ['', 'fabricated-unknown']) await refusedLaunch(t, ['--experiment', profile, '--log-dir', logs]);
});

test('native launch requires an explicit experiment before accepting selected-source options', async t => {
  const logs = await checkoutDiagnostics(t, 'native-source-options');
  for (const args of [['--source', join(logs, 'fabricated.md')], ['--source-origin', '']])
    await refusedLaunch(t, [...args, '--log-dir', logs], 'EXPERIMENT_REQUIRED');
});

test('native text-review launch rejects selected-source options and a supplied bundle', async t => {
  const logs = await checkoutDiagnostics(t, 'native-review-options');
  for (const args of [['--source', join(logs, 'fabricated.md')], ['--source-origin', ''], ['--bundle', 'method-manifest.json']])
    await refusedLaunch(t, ['--experiment', 'reviewing-and-reworking-text', '--log-dir', logs, ...args]);
});

test('native content launch refuses incomplete selections and a missing source', async t => {
  const logs = await checkoutDiagnostics(t, 'native-content-options'), source = join(logs, 'fabricated.md');
  await fs.writeFile(source, 'Fabricated selected text.\n');
  const options = ['--experiment', 'making-content-intelligible', '--log-dir', logs];
  for (const args of [[], ['--source', source], ['--source-origin', 'Fabricated'], ['--source', source, '--source-origin', '']])
    await refusedLaunch(t, [...options, ...args]);
  await refusedLaunch(t, [...options, '--source', join(logs, 'missing.md'), '--source-origin', 'Fabricated'], 'SOURCE_MISSING');
});

test('native experiment launch confines workspace authority and refuses a junction diagnostics ancestor', async t => {
  const logs = await checkoutDiagnostics(t, 'native-launch-authority'), profile = 'reviewing-and-reworking-text';
  await refusedLaunch(t, ['--workspace-parent', logs, '--log-dir', logs]);
  await refusedLaunch(t, ['--experiment', 'making-content-intelligible', '--workspace-parent', logs, '--log-dir', logs]);
  await refusedLaunch(t, ['--experiment', profile, '--workspace-parent', '', '--log-dir', logs], 'INCOMPATIBLE_OPTIONS');
  await refusedLaunch(t, ['--experiment', profile, '--log-dir', process.cwd()], 'DIAGNOSTICS_LOCATION_INVALID');
  const alias = join(logs, 'alias'); await directoryLink(logs, alias);
  await refusedLaunch(t, ['--experiment', profile, '--log-dir', join(alias, 'new-log')], 'DIAGNOSTICS_LOCATION_INVALID');
  assert.equal((await fs.readdir(logs)).includes('new-log'), false);
});

// Junctions and hard links need no Windows Developer Mode or administrator token.
test('native selected-source guards reject malformed bytes, excess size, formats and a linked ancestor', async t => {
  const root = await temporaryDirectory(t, 'sek-source-guards-'), source = join(root, 'source.md');
  for (const bytes of [Buffer.from([0xff]), Buffer.alloc(1024 * 1024 + 1)]) {
    await fs.writeFile(source, bytes);
    await assert.rejects(pinSelectedSource(source, 'Fabricated source'), { code: 'SOURCE_INVALID' });
  }
  await fs.writeFile(source, 'Fabricated source.\n');
  await assert.rejects(pinSelectedSource(join(root, 'source.pdf'), 'Fabricated source'), { code: 'SOURCE_INVALID' });
  const alias = join(root, 'alias'); await directoryLink(root, alias);
  await assert.rejects(pinSelectedSource(join(alias, 'source.md'), 'Fabricated source'), { code: 'SOURCE_INVALID' });
  assert.equal(await fs.readFile(source, 'utf8'), 'Fabricated source.\n');
});

test('native catalogue guard rejects a directory link to byte-matching text outside the bundle', async t => {
  const f = await fixture(); t.after(() => fs.rm(f.root, { recursive: true, force: true }));
  const outside = join(f.root, 'outside'); await fs.mkdir(outside);
  const bytes = await fs.readFile(join(f.bundle, 'part.md')); await fs.writeFile(join(outside, 'part.md'), bytes);
  await directoryLink(outside, join(f.bundle, 'alias'));
  f.manifest.texts.find(text => text.id === 'part').path = 'alias/part.md'; await f.save();
  await assert.rejects(loadCatalogue(f.path), { code: 'UNSAFE_PATH' });
  assert.deepEqual(await fs.readFile(join(outside, 'part.md')), bytes);
});

test('native pointer and remembered-root guards reject malformed bytes, hard links and directories without writes', async t => {
  const f = await workspace(t), pointer = join(f.stateDir, (await fs.readdir(f.stateDir))[0]);
  const original = await fs.readFile(pointer);
  for (const bytes of [Buffer.from([0xff]), Buffer.from('../outside'), Buffer.from('missing')]) {
    await fs.writeFile(pointer, bytes);
    assert.equal((await f.init.pointer()).ok, false); assert.deepEqual(await fs.readFile(pointer), bytes);
  }
  await fs.rm(pointer); await fs.mkdir(pointer);
  assert.equal((await f.init.pointer()).ok, false); await fs.rm(pointer, { recursive: true });
  await fs.writeFile(pointer, original); await fs.link(pointer, pointer + '-extra');
  assert.equal((await f.init.pointer()).ok, false);
  await fs.rm(pointer + '-extra'); assert.equal((await f.init.pointer()).ok, true);
  const unbound = await WorkspaceInit.configure(process.cwd(), undefined, 'fabricated', { stateDir: f.stateDir });
  const remembered = join(f.stateDir, 'allowed-root');
  for (const bytes of [Buffer.from([0xff]), Buffer.from('relative'), Buffer.from(f.parent + '\n'), Buffer.alloc(4097, 'x')]) {
    await fs.writeFile(remembered, bytes);
    assert.equal(await unbound.allowedRoot(), undefined); assert.deepEqual(await fs.readFile(remembered), bytes);
  }
  await fs.rm(remembered); await fs.mkdir(remembered);
  assert.equal(await unbound.allowedRoot(), undefined); await fs.rm(remembered, { recursive: true });
  await fs.writeFile(remembered, f.parent); await fs.link(remembered, remembered + '-extra');
  if (process.platform === 'win32') assert.equal(await unbound.allowedRoot(), undefined);
  await fs.rm(remembered + '-extra'); assert.equal(await unbound.allowedRoot(), f.parent);
});

test('native diagnostics preserve corrupt logs and hard-linked data and reject a linked directory', async t => {
  const root = await temporaryDirectory(t, 'sek-log-guards-'), log = new Diagnostics(root), path = log.path;
  await fs.writeFile(path, 'Fabricated corrupt log.\n');
  assert.equal(await log.append(row()), 'unavailable'); assert.equal(await fs.readFile(path, 'utf8'), 'Fabricated corrupt log.\n');
  await fs.rm(path); const source = join(root, 'source'); await fs.writeFile(source, 'Fabricated unchanged.\n'); await fs.link(source, path);
  assert.equal(await log.append(row()), 'unavailable'); assert.equal(await fs.readFile(source, 'utf8'), 'Fabricated unchanged.\n');
  const alias = join(root, 'alias'); await directoryLink(root, alias);
  assert.equal(await new Diagnostics(alias).append(row()), 'unavailable');
});

test('native folder-log rotation keeps the full file and refuses hard links and a linked log directory', async t => {
  const f = await workspace(t), directory = join(f.root, '_system/logs'); await fs.mkdir(directory, { recursive: true });
  const path = join(directory, 'delivery.jsonl'), log = new FolderLog(), event = { timestamp: new Date().toISOString(), requestId: randomUUID(),
    operation: 'support_prepare', releaseIdentity: 'a'.repeat(64), texts: [{ id: 'fabricated', version: '1.0.0', sha256: 'b'.repeat(64) }] };
  const size = folderLogLimit - Buffer.byteLength(JSON.stringify(event) + '\n') + 1;
  await fs.writeFile(path, Buffer.alloc(size, 'x')); assert.equal(await log.append({ path: f.root, identity: await fs.lstat(f.root, { bigint: true }) }, event), 'recorded');
  const rotated = (await fs.readdir(directory)).filter(name => name !== 'delivery.jsonl'); assert.equal(rotated.length, 1);
  assert.equal((await fs.stat(join(directory, rotated[0]))).size, size); assert.deepEqual(JSON.parse(await fs.readFile(path)), event);
  await fs.link(path, path + '-extra'); const before = await fs.readFile(path);
  assert.equal(await log.append({ path: f.root, identity: await fs.lstat(f.root, { bigint: true }) }, event), 'unavailable'); assert.deepEqual(await fs.readFile(path), before);
  await fs.rm(path + '-extra'); await fs.rename(directory, directory + '-held'); await directoryLink(directory + '-held', directory);
  assert.equal(await log.append({ path: f.root, identity: await fs.lstat(f.root, { bigint: true }) }, event), 'unavailable');
});

test('native workspace reads and publication guards refuse junction ancestors including the bound root', async t => {
  const f = await workspace(t), outside = join(f.parent, 'outside'); await fs.mkdir(outside); await fs.writeFile(join(outside, 'secret.txt'), 'Fabricated private.\n');
  const alias = join(f.root, 'portfolio/alias'); await directoryLink(outside, alias);
  const reader = new WorkspaceRead('fabricated', async () => ({ path: f.root, ref: f.made.workspace.ref }));
  assert.equal((await reader.read({ ref: workspaceReadRef('portfolio/alias/secret.txt') })).code, 'NOT_FOUND');
  const tree = await reader.tree({ under: workspaceReadRef('portfolio'), depth: 2 }); assert.equal(tree.ok, true); assert.deepEqual(tree.entries, []);
  let touched = false;
  await assert.rejects(replaceFile(join(alias, 'secret.txt'), join(f.root, 'target.txt'), 'win32', async () => { touched = true; }));
  await assert.rejects(synchroniseDirectory(alias, 'win32', async () => { touched = true; })); assert.equal(touched, false);
  const rootAlias = join(f.parent, 'study-alias'); await directoryLink(f.root, rootAlias);
  const linked = new WorkspaceRead('fabricated', async () => ({ path: rootAlias, ref: f.made.workspace.ref }));
  assert.equal((await reader.read({ ref: workspaceReadRef('mallar/kontext.md') })).ok, true);
  assert.equal((await linked.read({ ref: workspaceReadRef('mallar/kontext.md') })).code, 'NOT_FOUND');
  assert.equal(await fs.readFile(join(outside, 'secret.txt'), 'utf8'), 'Fabricated private.\n');
});

test('native Python lock execution is isolated in a neutral directory and rejects hard-linked locks', async t => {
  if (!await requireNativePython(t)) return;
  const root = await temporaryDirectory(t, 'sek-python-guards-'), lock = join(root, 'writer.lock'), calls = [], spawn = children.spawn;
  await patch(children, { spawn: (...args) => { calls.push(args); return spawn(...args); } }, async () => {
    const release = await pythonLock(resolve('dist/own-work-lock.py'), lock);
    try { await release.verify(); }
    finally { await release(); }
  });
  assert.ok(calls.length >= 2);
  for (const [, args, options] of calls) { assert.ok(args.includes('-I')); assert.ok(args.includes('-S')); assert.notEqual(options.cwd, root); assert.notEqual(options.cwd, process.cwd()); assert.ok(options.cwd); }
  const bytes = await fs.readFile(lock); await fs.link(lock, lock + '-extra');
  await assert.rejects(pythonLock(resolve('dist/own-work-lock.py'), lock), { code: 'WRITER_UNAVAILABLE' }); assert.deepEqual(await fs.readFile(lock), bytes);
});

// Faults replace POSIX chmod assumptions; the same receipt semantics run on NTFS.
test('native pre-attempt I/O refusal is recorded and oversized replay preserves the operation conflict', async t => {
  const f = await ownWork(t), open = fs.open, before = await fs.readFile(f.document);
  await patch(fs, { open: async (name, ...args) => { if (name === f.document) throw failure('EIO'); return open(name, ...args); } },
    () => assert.rejects(f.store.commit(f.request, 'learner'), { code: 'IO_ERROR', effect: 'none', recorded: true }));
  assert.equal((await f.store.inspect(f.target, f.request.operationId, 'learner')).state, 'refused');
  const changed = structuredClone(f.request); changed.changes.blocks = [{ id: f.workBlock, text: 'x'.repeat(524000) + '\n' }];
  await assert.rejects(f.store.commit(changed, 'learner'), { code: 'OPERATION_CONFLICT' }); assert.deepEqual(await fs.readFile(f.document), before);
});

test('native post-prepared I/O failure settles without publication and permits another save', async t => {
  const f = await ownWork(t), open = fs.open, before = await fs.readFile(f.document); let interrupted = false;
  await patch(fs, { open: async (name, flags, ...args) => {
    if (await destinationMatches(name, f.document, () => true) && typeof flags === 'number' && (flags & constants.O_EXCL)) {
      interrupted = true; throw failure('EIO');
    }
    return open(name, flags, ...args);
  } }, () => assert.rejects(f.store.commit(f.request, 'learner'), error => error.code === 'NOT_SAVED' && error.effect === 'none' && error.recorded === true));
  assert.equal(interrupted, true); assert.deepEqual(await fs.readFile(f.document), before);
  assert.equal(JSON.parse(await fs.readFile(join(f.root, '.journal', f.request.operationId + '.json'))).state, 'refused');
  const recovered = await f.store.recover(f.target, f.request.operationId, 'learner');
  assert.equal(recovered.state, 'refused'); assert.equal(recovered.code, 'NOT_SAVED'); assert.equal(recovered.effect, 'none');
  assert.deepEqual(await fs.readFile(f.document), before);
  await assert.rejects(f.store.commit(f.request, 'learner'), { code: 'NOT_SAVED', effect: 'none', recorded: true });
  assert.deepEqual(await fs.readFile(f.document), before);
  assert.equal((await f.store.commit({ ...f.request, operationId: randomUUID() }, 'learner')).state, 'confirmed');
});

test('native refusal records distinguish absent publication from unconfirmed persistence', async t => {
  const f = await ownWork(t), rename = fs.rename; f.request.changes = { blocks: [{ id: f.workBlock, text: 'Fabricated\rcarriage return' }] };
  const path = join(f.root, '.journal', f.request.operationId + '.json');
  await patch(fs, { rename: async (from, to) => { if (await destinationMatches(to, path)) throw failure('EIO'); return rename(from, to); } },
    () => assert.rejects(f.store.commit(f.request, 'learner'), { code: 'INVALID_LINE_ENDINGS', recorded: false }));
  await assert.rejects(fs.lstat(path), { code: 'ENOENT' });
  const uncertain = await OwnWorkStore.connect(f.root, phase => { if (phase === 'after_refusal_renamed') throw failure('EIO'); });
  await assert.rejects(uncertain.commit(f.request, 'learner'), error => error.code === 'INVALID_LINE_ENDINGS' && error.recorded === undefined);
  assert.equal(JSON.parse(await fs.readFile(path)).state, 'refused');
  assert.equal((await f.store.inspect(f.target, f.request.operationId, 'learner')).state, 'refused');
  await assert.rejects(f.store.commit(f.request, 'learner'), { code: 'INVALID_LINE_ENDINGS', recorded: true });
});

// Windows has no Python helper; Node lock loss is covered in windows-node-lock.test.mjs and windows-writer.test.mjs.
for (const stage of ['before publication', 'before confirmation', 'after confirmation']) test(`native Python ownership loss ${stage} retains the correct save outcome`, { skip: process.platform === 'win32' }, async t => {
  const f = await ownWork(t), spawn = children.spawn, open = fs.open, rename = fs.rename; let helper, killed = false;
  const path = join(f.root, '.journal', f.request.operationId + '.json');
  const action = () => patch(children, { spawn: (...args) => { const child = spawn(...args); if (args[1].some(arg => String(arg).endsWith('own-work-lock.py'))) helper = child; return child; } },
    () => patch(fs, {
      open: async (name, flags, ...args) => {
        if (process.platform === 'darwin' && String(name).endsWith('/workspace.lock') && typeof flags === 'number' && (flags & 0x20)) throw failure('ENOTSUP');
        return open(name, flags, ...args);
      },
      rename: async (from, to) => {
        await rename(from, to);
        const selected = stage === 'before publication' ? await destinationMatches(to, path) : stage === 'before confirmation' ? basename(from).startsWith('.replacement-')
          : await destinationMatches(to, path) && JSON.parse(await fs.readFile(to)).state === 'confirmed';
        if (!killed && selected) { assert.ok(helper); const ended = once(helper, 'close'); helper.kill(); await ended; killed = true; }
      },
    }, async () => {
      if (stage === 'after confirmation') assert.equal((await f.store.commit(f.request, 'learner')).state, 'confirmed');
      else await assert.rejects(f.store.commit(f.request, 'learner'), { code: 'WRITER_UNAVAILABLE', effect: 'unknown' });
    }));
  await action(); assert.equal(killed, true);
  assert.equal(JSON.parse(await fs.readFile(path)).state, stage === 'after confirmation' ? 'confirmed' : 'prepared');
  assert.equal((await fs.readFile(f.document, 'utf8')).includes('Fabricated changed title'), stage !== 'before publication');
});

for (const phase of ['journal', 'publication']) for (const timing of ['before open', 'after open'])
  test(`native material ${phase} ancestor replacement ${timing} cannot redirect submitted bytes`, async t => {
    const f = await workspace(t), store = await OwnWorkStore.connectFolder(f.root, 'Eget material', f.made.workspace.ref);
    const reads = new WorkspaceRead('fabricated', async () => ({ path: f.root, ref: f.made.workspace.ref }));
    const add = new MaterialAdd({ instance: 'fabricated', workspace: f.made.workspace.ref, under: workspaceReadRef('Eget material'), reads, store: async () => store });
    const outside = join(f.parent, 'outside'); await fs.mkdir(outside);
    const directory = join(f.root, phase === 'journal' ? '_system/own-work/material' : 'Eget material'), opener = fs.open;
    const existing = join(f.root, 'Eget material/Existing.txt'), retained = 'Fabricated existing material.\n';
    await fs.writeFile(existing, retained);
    let swapped = false, renameRefused;
    const swap = async () => {
      try { await fs.rename(directory, directory + '-held'); }
      catch (error) {
        if (process.platform !== 'win32' || timing !== 'after open' || !['EPERM', 'EBUSY', 'ENOTEMPTY'].includes(error.code)) throw error;
        renameRefused = error.code; return;
      }
      await directoryLink(outside, directory); swapped = true;
    };
    const req = { operationId: randomUUID(), under: workspaceReadRef('Eget material'), name: 'Fabricated.txt', mediaType: 'text/plain',
      content: Buffer.from('Fabricated submitted material must stay inside.\n').toString('base64') };
    let reply;
    await patch(fs, { open: async (name, flags, ...args) => {
      const selected = !swapped && !renameRefused && await destinationMatches(name, join(directory, req.name), () => true) &&
        typeof flags === 'number' && (flags & constants.O_EXCL);
      if (selected && timing === 'before open') await swap();
      const handle = await opener(name, flags, ...args);
      if (selected && timing === 'after open') await swap();
      return handle;
    } }, async () => { reply = await add.add(req); });
    if (renameRefused) {
      assert.equal(process.platform, 'win32'); assert.equal(timing, 'after open'); assert.equal(swapped, false);
      assert.ok(reply.ok === true || (reply.ok === false && typeof reply.code === 'string'));
      assert.deepEqual(await fs.readdir(outside), []);
      if (reply.ok) assert.equal(await fs.readFile(join(f.root, 'Eget material', reply.receipt.name), 'utf8'), Buffer.from(req.content, 'base64').toString());
      t.diagnostic(`The operating system refused the ancestor rename with ${renameRefused}`);
    } else {
      assert.equal(swapped, true); assert.equal(reply.ok, false);
      for (const name of await fs.readdir(outside)) assert.equal((await fs.stat(join(outside, name))).size, 0, 'Redirected files must contain no submitted bytes');
      if (process.platform === 'linux') {
        // The descriptor follows the moved folder; verification refuses before writing bytes.
        assert.deepEqual(await fs.readdir(outside), []);
        assert.equal(reply.code, phase === 'journal' ? 'UNAVAILABLE' : 'UNKNOWN');
        assert.equal(reply.effect, phase === 'journal' ? 'none' : 'unknown');
        const held = directory + '-held', names = await fs.readdir(held);
        const created = names.filter(name => name !== 'Existing.txt');
        assert.equal(created.length, 1);
        if (phase === 'journal') assert.ok(created[0].startsWith(req.operationId + '.json.pending-'));
        else assert.equal(created[0], req.name);
        assert.equal((await fs.stat(join(held, created[0]))).size, 0);
        if (phase === 'publication') {
          const record = JSON.parse(await fs.readFile(join(f.root, '_system/own-work/material', req.operationId + '.json')));
          assert.equal(record.receipt, null, 'The earlier pending record must retain the uncertain outcome');
        }
      }
      if (phase === 'journal') assert.deepEqual(await fs.readdir(join(f.root, 'Eget material')), ['Existing.txt']);
    }
    assert.equal(await fs.readFile(swapped && phase === 'publication' ? join(directory + '-held', 'Existing.txt') : existing, 'utf8'), retained);
  });


test('a full commit journal refuses without opening existing records and still replays known ids', async t => {
  const f = await ownWork(t);
  const first = { ...f.request, operationId: randomUUID(), changes: { properties: { set: { title: f.before.properties.title } } } };
  assert.equal((await f.store.commit(first, 'learner')).state, 'no_change');
  const { canonical } = await import('../dist/own-work-store.js');
  const directory = join(f.root, '.journal');
  const template = JSON.parse(await fs.readFile(join(directory, first.operationId + '.json')));
  for (let i = 1; i < 1000; i++) {
    const copy = structuredClone(template); copy.operationId = randomUUID();
    await fs.writeFile(join(directory, copy.operationId + '.json'), canonical(copy));
  }
  const before = await fs.readFile(f.document), opener = fs.open;
  const existing = new Set(await fs.readdir(directory)); let recordOpens = 0;
  const started = performance.now();
  await patch(fs, { open: async (name, ...args) => {
    if (dirname(name) === directory && existing.has(basename(name)) && name.endsWith('.json')) recordOpens++;
    return opener(name, ...args);
  } }, async () => {
    await assert.rejects(f.store.commit(f.request, 'learner'), error => {
      assert.equal(error.code, 'JOURNAL_CAPACITY'); assert.equal(error.effect, 'none'); assert.equal(error.recorded, false); return true;
    });
  });
  t.diagnostic(`full journal refusal: ${(performance.now() - started).toFixed(1)} ms; existing record opens: ${recordOpens}`);
  assert.equal(recordOpens, 0);
  assert.deepEqual(await fs.readFile(f.document), before);
  assert.equal((await fs.readdir(directory)).filter(name => name.endsWith('.json')).length, 1000);
  assert.equal((await f.store.commit(first, 'learner')).state, 'no_change');
});

test('native launch refuses an empty diagnostics option before resolving it', async t => {
  await refusedLaunch(t, ['--log-dir', ''], 'INCOMPATIBLE_OPTIONS');
});

test('native stale commit remains a conflict after an earlier preparation and hand divergence', async t => {
  const f = await ownWork(t, phase => { if (phase === 'after_prepared') throw Error('Fabricated interruption'); });
  await assert.rejects(f.store.commit(f.request, 'learner'), { code: 'IO_ERROR', effect: 'unknown' });
  f.store.fault = undefined;
  const external = Buffer.from((await fs.readFile(f.document, 'utf8')).replace('checked: false', 'checked: true'));
  await fs.writeFile(f.document, external);
  const fresh = { ...f.request, operationId: randomUUID() };
  const conflict = await f.store.commit(fresh, 'learner'); assert.equal(conflict.state, 'conflict'); assert.equal(conflict.code, 'CONFLICT');
  const observed = await f.store.inspect(f.target, fresh.operationId, 'learner');
  assert.equal(observed.state, 'conflict'); assert.equal(observed.code, 'CONFLICT');
  assert.equal(observed.blockingOperationId, undefined);
  assert.equal((await fs.readdir(join(f.root, '.journal'))).filter(name => name.endsWith('.json')).length, 2);
  assert.deepEqual(await fs.readFile(f.document), external);
});

test('Windows replacement recheck answers CONFLICT and preserves a hand edit', async t => {
  const { replaceOwnWorkFile } = await import('../dist/own-work-store.js');
  assert.equal(typeof replaceOwnWorkFile, 'function');
  const root = await temporaryDirectory(t, 'sek-win-recheck-'), destination = join(root, 'file.md'), temporary = join(root, '.replacement-fixture');
  await fs.writeFile(destination, 'Original\n'); await fs.writeFile(temporary, 'Proposed\n');
  const { hashBytes } = await import('../dist/own-work-document.js');
  let checked = false;
  await assert.rejects(replaceOwnWorkFile(temporary, destination, hashBytes('Original\n'), async () => {
    checked = true; await fs.writeFile(destination, 'Hand edited\n');
  }, 'win32'), { code: 'CONFLICT', effect: 'none', currentRevision: hashBytes('Hand edited\n') });
  assert.equal(checked, true); assert.equal(await fs.readFile(destination, 'utf8'), 'Hand edited\n');
  assert.equal(await fs.readFile(temporary, 'utf8'), 'Proposed\n');
});

test('the complete Windows commit path returns its recorded conflict after cleaning the replacement', async t => {
  const f = await ownWork(t), identities = f.store.identities.bind(f.store); let checks = 0;
  f.store.publicationPlatform = 'win32';
  const original = await fs.readFile(f.document), external = Buffer.from(original.toString().replace('checked: false', 'checked: true'));
  f.store.identities = async () => { await identities(); if (++checks === 3) await fs.writeFile(f.document, external); };
  const answer = await f.store.commit(f.request, 'learner');
  const { hashBytes } = await import('../dist/own-work-document.js');
  assert.equal(checks, 3); assert.equal(answer.state, 'conflict'); assert.equal(answer.code, 'CONFLICT'); assert.equal(answer.effect, 'none');
  assert.equal(answer.receipt.code, 'CONFLICT'); assert.equal(answer.receipt.currentRevision, hashBytes(external));
  assert.deepEqual((await f.store.inspect(f.target, f.request.operationId, 'learner')).receipt, answer.receipt);
  assert.deepEqual(await fs.readFile(f.document), external);
  assert.equal((await fs.readdir(dirname(f.document))).some(name => name.startsWith('.replacement-')), false);
});
