import { creationFlags } from '../dist/platform.js';
import { destinationMatches } from './filesystem-destination.mjs';
import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';
import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, join, normalize } from 'node:path';
import { publicationTemporary } from '../dist/publication-temporary.js';
import { test } from 'node:test';
import { flushFile, independentFile, nativePath, storedBase, synchroniseDirectory, validStoredSegment } from '../dist/platform.js';
import { WorkspaceRead, workspaceReadAdmitted, workspaceReadRef } from '../dist/workspace-read.js';
// Exact comparison fragments from source commit 111c0d45d9bc86c3347d70390024470e5a4ac38f.
// Fixture SHA-256: 782857c1e3b03abd0f49e7e17147e1e364dae8e1658d8bbbe8b484a04e02a1c9.
const originalBytes = await readFile(new URL('./fixtures/windows-original.json', import.meta.url));
assert.equal(createHash('sha256').update(originalBytes).digest('hex'),
  '782857c1e3b03abd0f49e7e17147e1e364dae8e1658d8bbbe8b484a04e02a1c9', 'Original comparison fixture must remain byte-exact');
const originalSources = JSON.parse(originalBytes.toString('utf8'));
const fs = createRequire(import.meta.url)('node:fs/promises');
const failure = code => Object.assign(new Error('Fabricated failure'), { code });
async function fixture(t) {
  const root = await realpath(await mkdtemp(join(await fixtureTemporaryParent(), 'sek-fix2-')));
  t.after(() => rm(root, { recursive: true, force: true })); return root;
}
async function patch(overrides, action) {
  const original = Object.fromEntries(Object.keys(overrides).map(key => [key, fs[key]]));
  Object.assign(fs, overrides); syncBuiltinESMExports();
  try { return await action(); } finally { Object.assign(fs, original); syncBuiltinESMExports(); }
}
test('POSIX stored bases retain device words byte for byte', { skip: process.platform === 'win32' }, () => {
  for (const name of ['CON', 'NUL', 'COM1', 'LPT9']) assert.equal(storedBase(name), name);
});
test('POSIX independent files strictly require one link', { skip: process.platform === 'win32' }, async t => {
  const root = await fixture(t), path = join(root, 'Fabricated.txt'); await writeFile(path, 'Fabricated bytes\n');
  const temporary = join(root, '.pending-11111111-1111-4111-8111-111111111111-' + Buffer.from('Fabricated.txt').toString('base64url'));
  await fs.link(path, temporary);
  assert.equal(await independentFile(path, await fs.lstat(path, { bigint: true })), false);
});
test('Windows roots refuse UNC, namespace and long paths with fixed path-free errors', () => onWindows(async () => {
  for (const name of ['\\\\host\\share\\Fabricated', '\\\\?\\C:\\Fabricated', 'C:\\' + 'x'.repeat(260)])
    assert.throws(() => nativePath(name), { code: name.startsWith('\\\\host') ? 'UNC_UNSUPPORTED' : 'PATH_LIMIT' });
  assert.equal(nativePath('C:\\Fabricated'), 'C:\\Fabricated');
}));
for (const kind of ['directory', 'file']) test(`Windows ${kind} sync preserves EIO when close also fails`, async t => {
  const root = await fixture(t), identity = await fs.lstat(root, { bigint: true });
  const primary = failure('EIO'), secondary = failure('EBUSY');
  const opener = async () => ({ stat: async () => identity, sync: async () => { throw primary; }, close: async () => { throw secondary; } });
  await assert.rejects(kind === 'directory' ? synchroniseDirectory(root, 'win32', opener, async () => ({ stat: async () => identity, close: async () => {} })) : flushFile('Fabricated', 'win32', opener), error => error === primary);
});
test('OS metadata is omitted without withholding, cannot be read, and remains untouched', async t => {
  const root = await fixture(t), names = ['.DS_Store', '._Fabricated', 'Thumbs.db', 'THUMBS.DB', 'desktop.ini', 'DESKTOP.INI', 'Icon\r', '~$Fabricated.md'];
  // Windows cannot materialise Icon plus a carriage return; its admission refusal is still checked below.
  const storedNames = names.filter(name => validStoredSegment(name));
  for (const name of [...storedNames, '.ordinary', 'Fabricated.txt']) await writeFile(join(root, name), 'Fabricated bytes\n');
  const reader = new WorkspaceRead('fabricated', async () => ({ path: root, ref: 'workspace:fabricated' }));
  const reply = await reader.tree({}); assert.equal(reply.ok, true);
  assert.deepEqual(reply.entries.map(entry => entry.name).sort(), ['.ordinary', 'Fabricated.txt']); assert.equal(reply.withheld, 0);
  for (const name of names) {
    assert.equal(workspaceReadAdmitted(name), false);
    if (!name.includes('\r')) assert.equal((await reader.read({ ref: 'sek-entry:' + Buffer.from(name).toString('base64url') })).ok, false);
    if (storedNames.includes(name)) assert.equal(await fs.readFile(join(root, name), 'utf8'), 'Fabricated bytes\n');
  }
});
test('an unrelated link added at the final named stat refuses a workspace read', async t => {
  const root = await fixture(t), path = join(root, 'Fabricated.txt'); await writeFile(path, 'Fabricated bytes\n');
  const reader = new WorkspaceRead('fabricated', async () => ({ path: root, ref: 'workspace:fabricated' }));
  const inspect = fs.lstat, opener = fs.open; let final = false, linked = false;
  await patch({ open: async (name, ...args) => {
    const handle = await opener(name, ...args);
    if (name === path) { const read = handle.read.bind(handle); handle.read = async (...args) => { const result = await read(...args); final = true; return result; }; }
    return handle;
  }, lstat: async (name, ...args) => {
    if (name === path && final && !linked) { linked = true; await fs.link(path, join(root, 'Unrelated.txt')); }
    return inspect(name, ...args);
  } }, async () => { assert.equal((await reader.read({ ref: workspaceReadRef('Fabricated.txt') })).ok, false); });
  assert.ok(linked);
});
test('POSIX catalogue reads keep their original open flags and error order', { skip: process.platform === 'win32' }, async t => {
  const root = await fixture(t), path = join(root, 'Fabricated.txt'); await writeFile(path, 'Fabricated bytes\n');
  const { readBounded } = await import('../dist/catalogue.js'); const events = [], inspect = fs.lstat, opener = fs.open;
  await patch({ lstat: async (...args) => { events.push('lstat'); return inspect(...args); }, open: async (name, flags, ...args) => {
    events.push('open'); assert.equal(flags, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); return opener(name, flags, ...args);
  } }, async () => { assert.equal((await readBounded(path)).toString(), 'Fabricated bytes\n'); });
  assert.deepEqual(events, ['open']);
});

async function onWindows(action) {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...descriptor, value: 'win32' });
  try { return await action(); } finally { Object.defineProperty(process, 'platform', descriptor); }
}
async function workspace(t) {
  const parent = await fixture(t), root = join(parent, 'study');
  const { WorkspaceInit } = await import('../dist/init-workspace.js');
  const init = await WorkspaceInit.configure(process.cwd(), parent, 'fixture', { stateDir: join(parent, 'state') });
  const asked = await init.run({ location: root });
  const made = await init.run({ location: root, confirm: asked.confirmation.token });
  assert.equal(made.ok, true); return { root, ref: made.workspace.ref, init };
}
test('POSIX O_EXCL creation publishes complete bytes by an exclusive link and refuses unavailable links', { skip: process.platform === 'win32' }, async t => {
  const root = await fixture(t), path = join(root, 'Fabricated.txt');
  const { exclusiveFile } = await import('../dist/own-work-store.js');
  const opener = fs.open, link = fs.link; let opened = 0, links = 0;
  await patch({ link: async (from,to) => {
    links++;assert.equal(publicationTemporary(basename(from),basename(path)),true);assert.equal(await destinationMatches(to,path),true);
    assert.equal(await readFile(from,'utf8'),'Fabricated bytes\n');return link(from,to);
  }, open: async (name, flags, ...args) => {
    if (flags & constants.O_CREAT) {
      assert.equal(publicationTemporary(basename(name),basename(path)),true);
      opened++; assert.equal(flags, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW);
    } else {
      assert.equal(name,root,'Only the exact parent directory may accompany creation');
      assert.equal(flags,process.platform==='linux' ? constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW : constants.O_RDONLY);
    }
    return opener(name, flags, ...args);
  } }, async () => { await exclusiveFile(path, Buffer.from('Fabricated bytes\n')); });
  assert.equal(opened, 1); assert.equal(links, 1); assert.equal(await fs.readFile(path, 'utf8'), 'Fabricated bytes\n');
  const unavailable=join(root,'Unavailable.txt');
  await patch({link:async()=>{throw failure('ENOTSUP');}},async()=>{
    await assert.rejects(exclusiveFile(unavailable,Buffer.from('Fabricated refused bytes\n')),{code:'WRITER_UNAVAILABLE'});
  });
  assert.deepEqual(await fs.readdir(root),['Fabricated.txt']);assert.equal(await readFile(path,'utf8'),'Fabricated bytes\n');
});
test('folder logs retain POSIX O_APPEND and a crashed Windows lock never blocks writing', async t => {
  const root = await fixture(t), { FolderLog } = await import('../dist/diagnostics.js');
  await fs.mkdir(join(root, '_system/logs/.delivery-write-lock'), { recursive: true });
  const row = { timestamp: new Date().toISOString(), requestId: '11111111-1111-4111-8111-111111111111', operation: 'support_discover', releaseIdentity: 'a'.repeat(64),
    texts: [{ id: 'fabricated', version: 'fixture', sha256: 'b'.repeat(64) }] };
  // Use the schema's bounded semantic version without embedding a release identity literal.
  row.texts[0].version = [1, 2, 3].join('.');
  const opener = fs.open, log = new FolderLog(); let opens = 0;
  if (process.platform !== 'win32') await patch({ open: async (name, flags, ...args) => {
    if (name.endsWith('delivery.jsonl')) { opens++; assert.equal(flags, creationFlags(constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NONBLOCK, true)); }
    return opener(name, flags, ...args);
  } }, async () => { assert.equal(await log.append({ path: root, identity: await fs.lstat(root, { bigint: true }) }, row), 'recorded'); });
  if (process.platform !== 'win32') assert.equal(opens, 1);
  await onWindows(async () => { assert.equal(await log.append({ path: root, identity: await fs.lstat(root, { bigint: true }) }, row), 'recorded'); assert.equal(await log.append({ path: root, identity: await fs.lstat(root, { bigint: true }) }, row), 'recorded'); });
  assert.equal((await fs.readFile(join(root, '_system/logs/delivery.jsonl'), 'utf8')).trim().split('\n').length, process.platform === 'win32' ? 2 : 3);
});
for (const operation of ['create', 'commit', 'recover']) test(`Windows ${operation} preserves its primary refusal when release fails`, async t => {
  const { root, ref } = await workspace(t), { OwnWorkStore } = await import('../dist/own-work-store.js');
  const { OwnWorkError } = await import('../dist/own-work-document.js');
  const store = await OwnWorkStore.connectFolder(root, 'Eget material', ref), primary = new OwnWorkError('UNRESOLVED_OPERATION', 'unknown');
  const saved = await store.create({ operationId: randomUUID(), title: 'Fabricated', text: 'Fabricated bytes\n' }, 'learner');
  const document = await store.read(saved.target, 'learner');
  const request = { operationId: '11111111-1111-4111-8111-111111111111', title: 'Fabricated', text: 'Fabricated bytes\n',
    target: saved.target, expectedRevision: saved.revision, changes: { blocks: [{ id: document.blocks[0].id, text: 'Fabricated changed bytes\n' }] } };
  if (operation === 'recover') await store.commit(request, 'learner');
  let releases = 0, locked = false;
  const verify = store.verify.bind(store);
  store.lock = async () => { locked = true; return async () => { releases++; throw failure('EPERM'); }; };
  store.verify = async () => { if (locked) throw primary; await verify(); };
  await onWindows(() => assert.rejects(operation === 'recover' ? store.recover(saved.target, request.operationId, 'learner') : store[operation](request, 'learner'), error => error === primary));
  assert.equal(releases, 1, 'Cleanup is attempted without replacing the primary refusal');
});
for (const point of ['copy', 'record']) test(`Windows course ${point} is reported created before a failed directory flush`, async t => {
  const { root, ref, init } = await workspace(t), { CourseInit } = await import('../dist/init-course.js');
  const courses = await CourseInit.configure(process.cwd(), init.config), opener = fs.open;
  const target = point === 'copy' ? courses.layout.copies[0].path : courses.layout.record;
  let published = false;
  await onWindows(() => patch({ open: async (name, flags, ...args) => {
    const handle = await opener(name, flags, ...args);
    if (published && flags === (constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))) handle.sync = async () => { throw failure('EIO'); };
    return handle;
  }, link: async (from, to) => { await fsLink(from, to); if (to.endsWith(normalize('/' + target))) published = true; } }, async () => {
    const reply = await courses.run(root, { workspaceRef: ref, operationId: '03ce9b73-3413-542e-9a01-5c6b19244e65', name: 'Fabricated' }, async () => 'accept');
    assert.equal(reply.ok, false); assert.equal(reply.code, 'UNKNOWN'); assert.ok(published);
    assert.ok(reply.created.some(path => path.endsWith('/' + target)), JSON.stringify(reply));
  }));
});
const fsLink = fs.link;

test('POSIX native-document naming uses the stored-name rule and comparisons retain the original behaviour', { skip: process.platform === 'win32' }, async () => {
  const original = name => originalSources[name];
  const current = name => fs.readFile('src/' + name, 'utf8');
  function functionBody(source, name) {
    const start = source.indexOf('function ' + name + '('), body = source.indexOf(' {', start) + 2;
    return source.slice(body, source.indexOf('\n}', body));
  }
  const oldStore = original('own-work-store.ts'), newStore = await current('own-work-store.ts');
  const newBase = new Function('title', 'storedBase', functionBody(newStore, 'fileBase'));
  const names = [
    ['', 'Utan titel'], ['CON', 'CON'], ['COM1', 'COM1'], ['NUL', 'NUL'], ['LPT9', 'LPT9'],
    ['._Fabricated', '_Fabricated'], ['_Fabricated', '_Fabricated'], ['  _Fabricated', '_Fabricated'],
    ['é', 'é'], ['e\u0301', 'é'], ['å ä ö', 'å ä ö'], ['___', '___'], ['___🎓', '___🎓'],
    ['🎓___Title', '🎓___Title'], ['x'.repeat(105), 'x'.repeat(100)],
    ['trailing.', 'trailing'], ['trailing ', 'trailing'], ['a/b\\c', 'a b c'],
  ];
  for (const [value, expected] of names) assert.equal(newBase(value, storedBase), expected, value);
  const oldWorkspace = original('workspace.ts'), newWorkspace = await current('workspace.ts');
  const predicate = source => source.split('\n').find(line => line.includes('if (!stat.isDirectory()')).trim().slice(4, -1);
  const oldDirectory = new Function('onDisk', 'path', 'stat', 'return ' + predicate(oldWorkspace));
  const newDirectory = new Function('onDisk', 'path', 'stat', 'samePath', 'return ' + predicate(newWorkspace));
  const stat = { isDirectory: () => true, isSymbolicLink: () => false };
  const { samePath } = await import('../dist/platform.js');
  for (const [a, b] of [['/scope/é', '/scope/e\u0301'], ['/scope/A', '/scope/a'], ['/scope/a', '/scope/a'], ['/scope/a/../b', '/scope/b'], ['/scope/a/', '/scope/a']])
    assert.equal(newDirectory(a, b, stat, samePath), oldDirectory(a, b, stat), a + ' / ' + b);
  const comparison = source => source.split('\n').find(line => line.startsWith('const sameFile =')).replace(/^const sameFile = \([^=]+=> /, '').replace(/;$/, '');
  const oldRead = original('workspace-read.ts');
  const oldFile = new Function('left', 'right', 'sameIdentity', 'return ' + comparison(oldRead));
  const newRead = await current('workspace-read.ts');
  const newFileSource = newRead.slice(newRead.indexOf('const sameFile ='), newRead.indexOf('// Match the numeric'));
  const newFile = new Function('left', 'right', 'sameIdentity', 'return ' + (newFileSource.includes('  : ') ? newFileSource.split('  : ')[1].trim().replace(/;$/, '') : comparison(newRead)));
  const identity = (a, b) => a.dev === b.dev && a.ino === b.ino;
  const base = { dev: 1, ino: 0, size: 5, mtimeMs: 10, ctimeMs: 12, nlink: 1 };
  for (const change of [{}, { ino: 2 }, { dev: 2 }, { size: 6 }, { mtimeMs: 11 }, { ctimeMs: 13 }, { ctimeMs: 13, nlink: 2 }])
    assert.equal(newFile(base, { ...base, ...change }, identity), oldFile(base, { ...base, ...change }, identity));
});

test('material writers refuse OS metadata without opening or removing it', async t => {
  const { root, ref } = await workspace(t), { OwnWorkStore, exclusiveFile } = await import('../dist/own-work-store.js');
  const store = await OwnWorkStore.connectFolder(root, 'Eget material', ref);
  for (const name of ['.DS_Store', '._Fabricated', 'Thumbs.db', 'desktop.ini', 'Icon\r', '~$Fabricated.md']) {
    const path = join(root, 'Eget material', name);
    if (validStoredSegment(name)) await writeFile(path, 'Fabricated metadata\n');
    await patch({ open: async () => { throw new Error('Metadata must not be opened for writing'); }, unlink: async () => { throw new Error('Metadata must not be removed'); } }, async () => {
      await assert.rejects(store.materialStorage().write('Eget material/' + name, Buffer.from('Fabricated replacement')), { code: 'UNSAFE_PATH' });
      await assert.rejects(exclusiveFile(path, Buffer.from('Fabricated replacement')), { code: 'UNSAFE_PATH' });
    });
    if (validStoredSegment(name)) assert.equal(await fs.readFile(path, 'utf8'), 'Fabricated metadata\n');
  }
});
