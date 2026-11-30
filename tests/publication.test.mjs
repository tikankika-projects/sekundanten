import { testTime } from './time.mjs';
import { requireNativePython } from './python-precondition.mjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { discoverInterpreter } from '../dist/python-lock.js';
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { nativePath, openFile, replaceFile, unlinkFile } from '../dist/platform.js';
import { publishFile } from '../dist/publication.js';
import { publicationName, publicationTemporary, temporaryName } from '../dist/publication-temporary.js';
import { WorkspaceRead, workspaceReadRef, workspaceReadAdmitted } from '../dist/workspace-read.js';

const failure = code => Object.assign(new Error('Fabricated contention'), { code });
const immediate = async () => {};
async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sek-publication-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const reader = new WorkspaceRead('publication-fixture', async () => ({ path: root, ref: 'workspace:publication-fixture' }));
  return { root, reader, path: join(root, 'Fabricated.txt') };
}
windowsTest('Windows long and UNC paths are refused before a filesystem operation', async () => {
  let opened = 0;
  for (const path of ['C:\\' + 'fabricated\\'.repeat(30), '\\\\host\\share\\Fabricated']) {
    const code = path.startsWith('C:') ? 'PATH_LIMIT' : 'UNC_UNSUPPORTED';
    assert.throws(() => nativePath(path), { code });
    await assert.rejects(openFile(path, 0, undefined, 'win32', async () => { opened++; return {}; }), { code });
  }
  assert.equal(opened, 0); assert.equal(nativePath('/fabricated/file', 'linux'), '/fabricated/file');
});
for (const operation of ['open', 'rename', 'unlink']) for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
  windowsTest(`Windows ${operation} retries ${code} with its finite bound`, async t => {
    const { root, path } = await fixture(t), source = join(root, 'source.txt');
    if (operation === 'rename') await writeFile(source, 'Fabricated source\n');
    let attempts = 0;
    const run = action => operation === 'open' ? openFile('C:\\fabricated', 0, undefined, 'win32', action, immediate)
      : operation === 'rename' ? replaceFile(source, path, 'win32', action, immediate)
      : unlinkFile('C:\\fabricated', 'win32', action, immediate);
    await run(async () => { if (++attempts < 3) throw failure(code); return {}; }); assert.equal(attempts, 3);
    attempts = 0;
    await assert.rejects(run(async () => { attempts++; throw failure(code); }), { code: operation === 'rename' ? 'FILE_OPEN' : code }); assert.equal(attempts, operation === 'rename' ? 4 : 5);
    attempts = 0;
    await assert.rejects(run(async () => { attempts++; throw failure('EIO'); }), { code: 'EIO' }); assert.equal(attempts, 1);
  });
}
windowsTest('same-folder publication exposes complete bytes and cleans its temporary', async t => {
  const { root, reader, path } = await fixture(t), bytes = Buffer.from('Fabricated complete bytes\n');
  await publishFile(path, bytes);
  assert.deepEqual(await readdir(root), ['Fabricated.txt']); assert.deepEqual(await readFile(path), bytes);
  assert.equal((await reader.read({ ref: workspaceReadRef('Fabricated.txt') })).content, bytes.toString());
});
test('bounded publication names identify only their own destination and retain older matching names', () => {
  const token = randomUUID(), destination = 'A'.repeat(100) + '.md';
  const name = publicationName(destination, token);
  assert.equal(name.length, 48);
  assert.equal(temporaryName(name), true);
  const caseAlias = '.P-' + name.slice(3);
  assert.equal(temporaryName(caseAlias), true);
  assert.equal(workspaceReadAdmitted(caseAlias, 'win32'), false);
  assert.equal(publicationTemporary(caseAlias, destination), true);
  assert.equal(publicationTemporary(`.pending-${token}-sha256-${createHash('sha256').update(destination).digest('base64url')}`, destination), true);
  assert.notEqual(name, publicationName(destination, randomUUID()));
  assert.equal(publicationTemporary(name, destination), true);
  assert.equal(publicationTemporary(name, destination + ' 2'), false);
  assert.equal(publicationTemporary(name.replace('.p-', '.p-extra-'), destination), false);
  assert.equal(publicationTemporary(`.pending-${token}-extra-${Buffer.from(destination).toString('base64url')}`, destination), false);
  assert.equal(publicationTemporary(`.pending-${token}-${Buffer.from(destination).toString('base64url')}`, destination), true);
});
windowsTest('a 100-character filename publishes below the Windows path limit without an oversized temporary', async t => {
  const { root } = await fixture(t);
  const directory = join(root, 'f'.repeat(Math.max(1, 145 - root.length)));
  await mkdir(directory);
  const name = 'A'.repeat(100) + '.md', path = join(directory, name);
  assert.ok(path.length <= 260);
  await publishFile(path, Buffer.from('Fabricated complete bytes\n'));
  assert.deepEqual(await readdir(directory), [name]);
  assert.equal(await readFile(path, 'utf8'), 'Fabricated complete bytes\n');
});

windowsTest('a short title publishes in a 207-character folder without an oversized temporary', async t => {
  const { root } = await fixture(t);
  const directory = join(root, 'f'.repeat(207 - root.length - 1));
  await mkdir(directory);
  assert.equal(directory.length, 207);
  const path = join(directory, 'Note.md');
  await publishFile(path, Buffer.from('Fabricated deep-folder bytes\n'));
  assert.deepEqual(await readdir(directory), ['Note.md']);
  assert.equal(await readFile(path, 'utf8'), 'Fabricated deep-folder bytes\n');
});

windowsTest('publication guard failures clean only the unpublished temporary', async t => {
  const { root, path } = await fixture(t); let verified = 0;
  await assert.rejects(publishFile(path, Buffer.from('Fabricated\n'), { verify: async () => {
    if (++verified === 4) { await writeFile(path, 'Fabricated concurrent edit\n'); throw failure('EIO'); }
  } }), { code: 'EIO' });
  assert.deepEqual(await readdir(root), ['Fabricated.txt']); assert.equal(await readFile(path, 'utf8'), 'Fabricated concurrent edit\n');
});
windowsTest('concurrent exclusive creators never overwrite one another or retain temporary files', async t => {
  const { root, path } = await fixture(t);
  const outcomes = await Promise.allSettled(['First fabricated text\n', 'Second fabricated text\n'].map(text => publishFile(path, Buffer.from(text))));
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.find(item => item.status === 'rejected').reason.code, 'EEXIST');
  assert.deepEqual(await readdir(root), ['Fabricated.txt']); assert.match(await readFile(path, 'utf8'), /^(First|Second) fabricated text\n$/);
});
test('native exclusive publication preserves complete bytes when a later directory sync fails', async t => {
  const { root, path } = await fixture(t), bytes = Buffer.from('Fabricated complete publication.\n');
  await assert.rejects(publishFile(path, bytes, { synchronise: async () => { throw failure('EIO'); } }), { code: 'EIO' });
  assert.deepEqual(await readdir(root), ['Fabricated.txt']);assert.deepEqual(await readFile(path),bytes);
  await assert.rejects(publishFile(path,Buffer.from('Fabricated competing text.\n')), {code:'EEXIST'});
  assert.deepEqual(await readdir(root), ['Fabricated.txt']);assert.deepEqual(await readFile(path),bytes);
});
test('native concurrent exclusive creators preserve exactly one complete winner', async t => {
  const {root,path}=await fixture(t),texts=['Fabricated first creator.\n','Fabricated second creator.\n'];
  const outcomes=await Promise.allSettled(texts.map(text=>publishFile(path,Buffer.from(text))));
  assert.equal(outcomes.filter(value=>value.status==='fulfilled').length,1);
  assert.equal(outcomes.find(value=>value.status==='rejected').reason.code,'EEXIST');
  assert.ok(texts.includes(await readFile(path,'utf8')));assert.deepEqual(await readdir(root),['Fabricated.txt']);
});
windowsTest('a simulated cloud conflict copy remains an ordinary readable file', async t => {
  const { root, reader, path } = await fixture(t), copy = join(root, 'Fabricated (conflicted copy).txt');
  await writeFile(path, 'Fabricated older bytes\n');
  await publishFile(path, Buffer.from('Fabricated newer bytes\n'), { replace: true, move: async (from, to) => {
    await writeFile(copy, await readFile(to)); await rename(from, to);
  } });
  assert.equal((await reader.tree({})).entries.length, 2);
  assert.equal((await reader.read({ ref: workspaceReadRef(basename(copy)) })).content, 'Fabricated older bytes\n');
});

test('the Python Windows adapter retries open contention and locks exactly byte zero', async t => {
  if (!await requireNativePython(t)) return;
  const { path } = await fixture(t), helper = join(process.cwd(), 'dist/own-work-lock.py');
  const interpreter = await discoverInterpreter(Date.now() + 2000);
  const script = `
import errno, io, json, os, runpy, sys, types
original_name, original_open, original_stdout = os.name, os.open, sys.stdout
attempts, locks = [], []
def opening(*args):
    attempts.append(1)
    if len(attempts) < 3:
        raise PermissionError(errno.EACCES, "Fabricated scanner contention")
    return original_open(*args)
def locking(fd, mode, count):
    locks.append([mode, count, os.lseek(fd, 0, os.SEEK_CUR)])
sys.modules["msvcrt"] = types.SimpleNamespace(LK_NBLCK=1, LK_UNLCK=2, locking=locking)
os.name, os.open = "nt", opening
output = io.BytesIO()
sys.stdout, sys.stdin = types.SimpleNamespace(buffer=output), types.SimpleNamespace(buffer=io.BytesIO())
sys.argv = [sys.argv[1], sys.argv[2], "1"]
try:
    runpy.run_path(sys.argv[0], run_name="__main__")
finally:
    os.name, os.open, sys.stdout = original_name, original_open, original_stdout
print(json.dumps({"attempts": len(attempts), "locks": locks, "output": output.getvalue().decode()}))
`;
  const { stdout } = await promisify(execFile)(interpreter, ['-c', script, helper, path], { timeout: testTime(3000) });
  assert.deepEqual(JSON.parse(stdout), { attempts: 3, locks: [[1, 1, 0], [2, 1, 0]], output: 'locked\n' });
});

function windowsTest(name, action) {
  test(name, async t => {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { ...descriptor, value: 'win32' });
    try { return await action(t); } finally { Object.defineProperty(process, 'platform', descriptor); }
  });
}
