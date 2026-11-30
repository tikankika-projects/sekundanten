import { destinationMatches } from './filesystem-destination.mjs';
import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { basename, join, resolve } from 'node:path';
import { test } from 'node:test';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { driveUnsupported } from '../dist/person-texts.js';
import { directoryFlags, independentFile, nativePath, pathKey, replaceFile, synchroniseDirectory } from '../dist/platform.js';
import { discoverInterpreter } from '../dist/python-lock.js';

const require = createRequire(import.meta.url), fs = require('node:fs/promises'), processes = require('node:child_process');
async function patch(object, overrides, action) {
  const original = Object.fromEntries(Object.keys(overrides).map(key => [key, object[key]]));
  Object.assign(object, overrides); syncBuiltinESMExports();
  try { return await action(); } finally { Object.assign(object, original); syncBuiltinESMExports(); }
}
async function fixture(t) {
  const parent = await fs.realpath(await fs.mkdtemp(join(await fixtureTemporaryParent(), 'sek-review-')));
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const root = join(parent, 'study'), init = await WorkspaceInit.configure(process.cwd(), parent, 'fabricated', { stateDir: join(parent, 'state') });
  const made = await init.run({ location: root }, { askHost: async () => 'accept' });
  assert.equal(made.ok, true);
  const store = await OwnWorkStore.connectFolder(root, 'Eget material', made.workspace.ref);
  const request = { operationId: randomUUID(), title: 'Fabricated note', text: 'Fabricated text.\n' };
  const saved = await store.create(request, 'learner');
  return { parent, root, store, saved, request, document: join(root, 'Eget material', saved.name) };
}
const zero = stat => new Proxy(stat, { get: (target, key) => key === 'ino' ? (typeof stat.ino === 'bigint' ? 0n : 0) : Reflect.get(target, key) });
async function zeroAt(path, source, action) {
  const inspect = fs.lstat, opener = fs.open;
  await patch(fs, source === 'lstat' ? { lstat: async (name, ...args) => {
    const stat = await inspect(name, ...args); return String(name) === path ? zero(stat) : stat;
  } } : { open: async (name, ...args) => {
    const handle = await opener(name, ...args);
    if (String(name) === path) { const stat = handle.stat.bind(handle); handle.stat = async (...options) => zero(await stat(...options)); }
    return handle;
  } }, action);
}
const unsupported = { code: 'DRIVE_UNSUPPORTED', message: driveUnsupported.sv };
for (const source of ['lstat', 'fstat']) test(`POSIX remembered-root reader refuses an unsupported ${source} identity`, { skip: process.platform === 'win32' }, async t => {
  const parent = await fs.realpath(await fs.mkdtemp(join(await fixtureTemporaryParent(), 'sek-remembered-root-'))), stateDir = join(parent, 'state');
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  await fs.mkdir(stateDir);
  const path = join(stateDir, 'allowed-root');
  await fs.writeFile(path, parent);
  const init = await WorkspaceInit.configure(process.cwd(), undefined, 'fabricated', { stateDir });
  assert.equal(await init.allowedRoot(), parent);
  await zeroAt(path, source, async () => {
    await assert.rejects(init.allowedRoot(), unsupported);
    for (const reply of [await init.run(), await init.readPointer(), await init.describe()]) {
      assert.equal(reply.ok, false);
      assert.equal(reply.code, unsupported.code);
      assert.equal(reply.message, unsupported.message);
    }
  });
  assert.equal(await fs.readFile(path, 'utf8'), parent);
  assert.deepEqual(await fs.readdir(stateDir), ['allowed-root']);
});

for (const source of ['lstat', 'fstat']) test(`own-work catalogue preserves an unsupported ${source} identity in list and read`, async t => {
  const f = await fixture(t);
  await zeroAt(f.document, source, async () => {
    await assert.rejects(f.store.list(f.saved.target.workspaceId, 'learner'), unsupported);
    await assert.rejects(f.store.read(f.saved.target, 'learner'), unsupported);
  });
});

test('own-work generic conversions preserve unsupported-drive failures in commits, recovery and creation records', async t => {
  const f = await fixture(t), request = { target: f.saved.target, operationId: randomUUID(), expectedRevision: f.saved.revision,
    changes: { properties: { set: { title: 'Fabricated change' } } } };
  await zeroAt(f.document, 'fstat', () => assert.rejects(f.store.commit(request, 'learner'), unsupported));
  let prepared = false;
  f.store.fault = phase => { if (phase === 'after_prepared') prepared = true; };
  const opener = fs.open;
  await patch(fs, { open: async (name, ...args) => {
    const handle = await opener(name, ...args);
    if (name === f.document) {
      const stat = handle.stat.bind(handle);
      handle.stat = async (...options) => { const entry = await stat(...options); return prepared ? zero(entry) : entry; };
    }
    return handle;
  } }, () => assert.rejects(f.store.commit(request, 'learner'), unsupported));
  assert.equal(prepared, true); f.store.fault = undefined;
  // The failed publication left a prepared record; use a fresh operation for the confirmed-record checks.
  await fs.unlink(join(f.root, '_system/own-work/journal', `${request.operationId}.json`));
  request.operationId = randomUUID();
  let operation;
  f.store.fault = phase => { if (phase === 'after_prepared') operation = JSON.parse(require('node:fs').readFileSync(join(f.root, '_system/own-work/journal', request.operationId + '.json'), 'utf8')); };
  await f.store.commit(request, 'learner'); f.store.fault = undefined;
  const operationPath = join(f.root, '_system/own-work/journal', `${request.operationId}.json`);
  await zeroAt(operationPath, 'fstat', async () => {
    await assert.rejects(f.store.inspect(request.target, request.operationId, 'learner'), unsupported);
    await assert.rejects(f.store.recover(request.target, request.operationId, 'learner'), unsupported);
  });
  assert.equal(operation.state, 'prepared'); await fs.writeFile(operationPath, JSON.stringify(operation));
  // Refuse a drive that becomes unsupported only after target lookup, inside recovery's document-read catch.
  const target = f.store.target.bind(f.store);
  f.store.target = async (...args) => { const result = await target(...args); throw Object.assign(new Error(driveUnsupported.sv), { code: 'DRIVE_UNSUPPORTED' }); };
  try { await assert.rejects(f.store.recover(request.target, request.operationId, 'learner'), unsupported); }
  finally { f.store.target = target; }
  await zeroAt(join(f.root, '_system/own-work/created', `${f.request.operationId}.json`), 'fstat',
    () => assert.rejects(f.store.create(f.request, 'learner'), unsupported));
});

test('injected Windows path limits, keys and directory flags do not use the host platform', () => {
  const atLimit = 'C:\\' + 'a'.repeat(125) + '\\' + 'b'.repeat(131);
  assert.equal(atLimit.length, 260); assert.equal(nativePath(atLimit, 'win32'), atLimit);
  for (const [pathname, code] of [[atLimit + 'c', 'PATH_LIMIT'], ['C:\\' + 'a'.repeat(256), 'PATH_LIMIT'],
    ['\\\\?\\C:\\Fabricated', 'PATH_LIMIT'], ['\\\\host\\share\\Fabricated', 'UNC_UNSUPPORTED']]) {
    assert.throws(() => nativePath(pathname, 'win32'), { code });
    assert.throws(() => pathKey(pathname, 'win32'), { code });
  }
  assert.equal(pathKey('C:\\Study\\É', 'win32'), pathKey('c:/study/E\u0301', 'win32'));
  assert.equal(directoryFlags('win32') & 0x20000000, 0);
  assert.notEqual(directoryFlags('darwin') & 0x20000000, 0);
});

test('injected Windows publication link checks use Windows path components', async () => {
  const pathname = 'C:\\Study\\Fabricated.txt', name = '.pending-' + randomUUID() + '-' + Buffer.from('Fabricated.txt').toString('base64url');
  const identity = { dev: 1n, ino: 2n, nlink: 2n, isFile: () => true, isSymbolicLink: () => false };
  await patch(fs, { readdir: async folder => { assert.equal(folder, 'C:\\Study'); return [name]; } }, async () => {
    assert.equal(await independentFile(pathname, identity, async file => {
      assert.equal(file, 'C:\\Study\\' + name); return identity;
    }, 'win32'), true);
  });
});

for (const phase of ['before publication', 'before confirmation']) test(`POSIX commit refuses when writer ownership is lost ${phase}`, { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t), spawn = processes.spawn, rename = fs.rename, opener = fs.open;
  const request = { target: f.saved.target, operationId: randomUUID(), expectedRevision: f.saved.revision,
    changes: { properties: { set: { title: 'Fabricated change' } } } };
  const operationPath = join(f.root, '_system/own-work/journal', `${request.operationId}.json`);
  let helper, descriptor, killed = false;
  await patch(processes, { spawn: (...args) => {
    const child = spawn(...args); if (args[1].some(arg => String(arg).endsWith('own-work-lock.py'))) helper = child; return child;
  } }, () => patch(fs, { open: async (name, flags, ...args) => {
    const handle = await opener(name, flags, ...args);
    if (process.platform === 'darwin' && String(name).endsWith('/workspace.lock') && typeof flags === 'number' && (flags & 0x20)) descriptor = handle;
    return handle;
  }, rename: async (from, to) => {
    await rename(from, to);
    if (!killed && (phase === 'before publication' ? await destinationMatches(to, operationPath) : basename(from).startsWith('.replacement-'))) {
      if (process.platform === 'darwin') { assert.ok(descriptor); await descriptor.close(); }
      else { assert.ok(helper); const ended = once(helper, 'close'); helper.kill(); await ended; }
      killed = true;
    }
  } }, () => assert.rejects(f.store.commit(request, 'learner'), { code: 'WRITER_UNAVAILABLE', effect: 'unknown' })));
  assert.equal(killed, true);
  assert.equal(JSON.parse(await fs.readFile(operationPath, 'utf8')).state, 'prepared');
  assert.equal((await fs.readFile(f.document, 'utf8')).includes('Fabricated change'), phase === 'before confirmation');
});

for (const backend of process.platform === 'darwin' ? ['native', 'Python fallback'] : ['Python']) {
  for (const damage of ['owner death', 'lock replacement', 'marker replacement']) test(`${backend} confirmed commit stays confirmed after ${damage}`, { skip: process.platform === 'win32' }, async t => {
    const f = await fixture(t), opener = fs.open, spawn = processes.spawn, rename = fs.rename;
    const request = { target: f.saved.target, operationId: randomUUID(), expectedRevision: f.saved.revision,
      changes: { properties: { set: { title: 'Fabricated confirmed change' } } } };
    const journal = join(f.root, '_system/own-work/journal'), lock = join(journal, 'workspace.lock');
    const operationPath = join(journal, request.operationId + '.json');
    let descriptor, helper, damaged = false;
    await patch(processes, { spawn: (...args) => {
      const child = spawn(...args); if (args[1].some(arg => String(arg).endsWith('own-work-lock.py'))) helper = child; return child;
    } }, () => patch(fs, { open: async (name, flags, ...args) => {
      const native = process.platform === 'darwin' && name === lock && typeof flags === 'number' && (flags & 0x20);
      if (native && backend === 'Python fallback') throw Object.assign(new Error('Fabricated unsupported native flag'), { code: 'ENOTSUP' });
      const handle = await opener(name, flags, ...args); if (native) descriptor = handle; return handle;
    }, rename: async (from, to) => {
      await rename(from, to);
      if (!await destinationMatches(to, operationPath) || damaged || JSON.parse(await fs.readFile(to, 'utf8')).state !== 'confirmed') return;
      damaged = true;
      if (damage === 'owner death') {
        if (descriptor) await descriptor.close();
        else { assert.ok(helper); const ended = once(helper, 'close'); helper.kill('SIGKILL'); await ended; }
      } else {
        const pathname = damage === 'lock replacement' ? lock : join(f.root, '.sekundanten.json');
        await rename(pathname, pathname + '.original'); await fs.writeFile(pathname, 'Fabricated replacement after confirmation\n');
      }
    } }, async () => {
      const saved = await f.store.commit(request, 'learner'); assert.equal(saved.state, 'confirmed');
    }));
    assert.equal(damaged, true);
    assert.equal(JSON.parse(await fs.readFile(operationPath, 'utf8')).state, 'confirmed');
    assert.ok((await fs.readFile(f.document, 'utf8')).includes('Fabricated confirmed change'));
  });

  test(`${backend} release stays silent after ownership is lost`, { skip: process.platform === 'win32' }, async t => {
    const f = await fixture(t), opener = fs.open, spawn = processes.spawn;
    const lock = join(f.root, '_system/own-work/journal/workspace.lock'); let descriptor, helper;
    await patch(processes, { spawn: (...args) => {
      const child = spawn(...args); if (args[1].some(arg => String(arg).endsWith('own-work-lock.py'))) helper = child; return child;
    } }, () => patch(fs, { open: async (name, flags, ...args) => {
      const native = process.platform === 'darwin' && name === lock && typeof flags === 'number' && (flags & 0x20);
      if (native && backend === 'Python fallback') throw Object.assign(new Error('Fabricated unsupported native flag'), { code: 'ENOTSUP' });
      const handle = await opener(name, flags, ...args); if (native) descriptor = handle; return handle;
    } }, async () => {
      const release = await f.store.materialStorage().lock();
      if (descriptor) await descriptor.close();
      else { assert.ok(helper); const ended = once(helper, 'close'); helper.kill('SIGKILL'); await ended; }
      await assert.doesNotReject(release());
    }));
  });
}

for (const name of ['DESKTOP.INI', 'THUMBS.DB', '.ds_store', '._metadata', '~$document']) test(`injected Windows replacement refuses OS metadata ${name}`, async t => {
  const f = await fixture(t), source = join(f.parent, name), destination = join(f.parent, 'destination.txt');
  await fs.writeFile(source, 'Fabricated source');
  await assert.rejects(replaceFile(source, destination, 'win32', async () => assert.fail('Metadata must not be published')), { code: 'UNSAFE_FILE' });
});

test('injected Windows replacement and directory sync inspect every ancestor and its identity', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t), real = join(f.parent, 'real'), alias = join(f.parent, 'alias');
  await fs.mkdir(real); await fs.symlink(real, alias, 'dir');
  await fs.writeFile(join(real, 'source.txt'), 'Fabricated source');
  await assert.rejects(replaceFile(join(alias, 'source.txt'), join(f.parent, 'target.txt'), 'win32', async () => assert.fail('A linked ancestor must refuse')));
  await assert.rejects(synchroniseDirectory(alias, 'win32', async () => assert.fail('A linked directory must refuse')));
  await zeroAt(f.parent, 'lstat', async () => {
    await assert.rejects(replaceFile(join(real, 'source.txt'), join(real, 'target.txt'), 'win32'), unsupported);
    await assert.rejects(synchroniseDirectory(real, 'win32'), unsupported);
  });
});

for (const damage of ['replacement', 'hard link', 'directory', 'held hard link']) test(`POSIX lock refuses a ${damage} introduced during flock`, { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t), lock = join(f.parent, 'workspace.lock'), helper = resolve('dist/own-work-lock.py');
  await fs.writeFile(lock, '');
  const interpreter = await discoverInterpreter(Date.now() + 2000);
  const script = `import os, sys, fcntl, runpy
path, helper, damage = sys.argv[1:]
original = fcntl.flock
def replaced(fd, flags):
    original(fd, flags)
    if damage == 'held hard link':
        os.link(path, path + '.alias')
    else:
        os.rename(path, path + '.held')
        if damage == 'directory': os.mkdir(path)
        else:
            with open(path, 'w') as entry: entry.write('Fabricated replacement')
            if damage == 'hard link': os.link(path, path + '.alias')
fcntl.flock = replaced
sys.argv = [helper, path, '1']
runpy.run_path(helper, run_name='__main__')
`;
  const child = processes.spawn(interpreter, ['-I', '-S', '-c', script, lock, helper, damage], { cwd: f.parent, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = ''; child.stdout.on('data', bytes => { output += bytes; }); child.stderr.resume(); child.stdin.end();
  const [code] = await once(child, 'close'); assert.notEqual(code, 0); assert.equal(output, '');
});

test('workspace drive documentation names the identity limitation once', async () => {
  const documentation = await fs.readFile(resolve('docs/WORKSPACE.md'), 'utf8');
  assert.equal(documentation.split('Some network or virtual file systems report no file identity and are refused with `DRIVE_UNSUPPORTED`.').length - 1, 1);
});
