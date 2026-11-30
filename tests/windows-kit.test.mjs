import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';
import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { mkdir, mkdtemp, realpath, rm, writeFile, lstat, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { nativePath, replaceFile, reservedName, synchroniseDirectory, validStoredSegment } from '../dist/platform.js';
import { CourseInit } from '../dist/init-course.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { COMMON_PERSON_TEXTS, checkWindowsPath, failureDetail, initWorkspace, windowsName } from '../vendor/init-basis/basis.mjs';

const fs = createRequire(import.meta.url)('node:fs/promises');
const failure = code => Object.assign(new Error('Fabricated failure'), { code });
async function onWindows(action) {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...descriptor, value: 'win32' });
  try { return await action(); } finally { Object.defineProperty(process, 'platform', descriptor); }
}
async function fixture(t) {
  const root = await realpath(await mkdtemp(join(await fixtureTemporaryParent(), 'sek-kit-')));
  t.after(() => rm(root, { recursive: true, force: true })); return root;
}
async function patch(overrides, action) {
  const original = Object.fromEntries(Object.keys(overrides).map(key => [key, fs[key]]));
  Object.assign(fs, overrides); syncBuiltinESMExports();
  try { return await action(); } finally { Object.assign(fs, original); syncBuiltinESMExports(); }
}

test('Windows replacement uses three guarded retries and the basis FILE_OPEN refusal', async t => {
  const root = await fixture(t), source = join(root, 'source.txt'), target = join(root, 'target.txt');
  await writeFile(source, 'Fabricated source\n'); await writeFile(target, 'Fabricated target\n');
  await onWindows(async () => {
    let attempts = 0, guards = 0; const pauses = [];
    await assert.rejects(replaceFile(source, target, 'win32', async () => { attempts++; throw failure('EBUSY'); },
      async ms => { pauses.push(ms); }, async () => { guards++; }),
    { code: 'FILE_OPEN', message: failureDetail({ code: 'FILE_OPEN' }, { language: 'en', personLanguage: null, personTexts: COMMON_PERSON_TEXTS }).message });
    assert.equal(attempts, 4); assert.equal(guards, 4); assert.deepEqual(pauses, [10, 20, 40]);
    for (const changed of [source, target]) {
      attempts = 0;
      await assert.rejects(replaceFile(source, target, 'win32', async () => { attempts++; throw failure('EPERM'); }, async () => {
        await rename(changed, changed + '.saved');
        if (changed === source) await writeFile(source, 'Fabricated replacement\n');
        else await mkdir(target);
      }));
      assert.equal(attempts, 1);
      await rm(changed, { recursive: true }); await rename(changed + '.saved', changed);
    }
    let valid = true;
    await assert.rejects(replaceFile(source, target, 'win32', async () => { throw failure('EACCES'); },
      async () => { valid = false; }, async () => { if (!valid) throw failure('GUARD_CHANGED'); }), { code: 'GUARD_CHANGED' });
  });
});

test('Windows device names with spaces before extensions follow windowsName', () => {
  for (const name of ['CON .txt', 'nul   .md', 'COM¹ .txt', 'lpt9  .md']) {
    assert.equal(windowsName(name), false); assert.equal(reservedName(name), true); assert.equal(validStoredSegment(name, 'win32'), false);
  }
  for (const name of ['CON file.txt', 'ordinary name.md']) assert.equal(validStoredSegment(name, 'win32'), windowsName(name));
});

test('Windows path refusals and init replies retain the basis codes, texts and inclusive limit', async t => {
  const root = await fixture(t);
  const init = await WorkspaceInit.configure(process.cwd(), root, 'fixture', { stateDir: join(root, 'state') });
  const atLimit = 'C:\\' + 'x'.repeat(125) + '\\' + 'y'.repeat(131);
  assert.equal(atLimit.length, 260);
  await onWindows(async () => {
    assert.doesNotThrow(() => nativePath(atLimit));
    for (const [pathname, code] of [[atLimit + 'y', 'PATH_LIMIT'], ['C:\\' + 'x'.repeat(256), 'PATH_LIMIT'],
      ['\\\\?\\C:\\Fabricated', 'PATH_LIMIT'], ['\\\\host\\share\\Fabricated', 'UNC_UNSUPPORTED']]) {
      let basisError; try { checkWindowsPath(pathname); } catch (error) { basisError = error; }
      assert.equal(basisError.code, code);
      assert.throws(() => nativePath(pathname), { code, message: basisError.message });
      const expected = await initWorkspace(init.config, { location: pathname });
      const reply = await init.run({ location: pathname });
      assert.equal(reply.ok, false); assert.equal(reply.code, expected.code); assert.equal(reply.message, expected.message); assert.equal(reply.message, failureDetail({ code }, init.config).message);
    }
  });
});

test('Windows directory sync tolerates only basis refusals and rechecks directory identity', async t => {
  const root = await fixture(t);
  // Handle metadata deliberately differs from Windows path device metadata.
  const pathIdentity = await lstat(root, { bigint: true });
  const identity = new Proxy(pathIdentity, { get: (target, key) => key === 'dev' ? 42n : Reflect.get(target, key) });
  const identityOpener = async () => ({ stat: async () => identity, close: async () => {} });
  const init = await WorkspaceInit.configure(process.cwd(), root, 'fixture', { stateDir: join(root, 'state') });
  const location = join(root, 'workspace'), proposal = await init.run({ location });
  const made = await init.run({ location, confirm: proposal.confirmation.token });
  assert.equal(made.ok, true);
  const courses = await CourseInit.configure(process.cwd(), init.config), originalBasis = courses.basis;
  let synchronised = 0;
  courses.basis = { ...originalBasis, syncDirectory: async pathname => { synchronised++; await originalBasis.syncDirectory(pathname); } };
  await onWindows(async () => {
    const madeCourse = await courses.run(location, { workspaceRef: made.workspace.ref, name: 'Fabricated', operationId: '03ce9b73-3413-542e-9a01-5c6b19244e65' }, async () => 'accept');
    assert.equal(madeCourse.ok, true); assert.ok(synchronised > 0);
    for (const code of ['EPERM', 'EISDIR', 'EACCES', 'EINVAL', 'ENOTSUP', 'EIO']) {
      for (const point of ['open', 'sync']) {
        let closed = 0;
        const opener = async () => {
          if (point === 'open') throw failure(code);
          return { stat: async () => identity, sync: async () => { throw failure(code); }, close: async () => { closed++; } };
        };
        const action = synchroniseDirectory(root, 'win32', opener, identityOpener);
        if (['EPERM', 'EISDIR', 'EACCES'].includes(code)) await action;
        else await assert.rejects(action, { code });
        assert.equal(closed, point === 'open' ? 0 : 1);
      }
    }
    for (const point of ['open', 'stat', 'sync']) {
      let changed = false, closed = 0;
      const inspect = fs.lstat;
      await patch({ lstat: async (pathname, ...args) => {
        const value = await inspect(pathname, ...args);
        return changed && pathname === root ? new Proxy(value, { get: (target, key) => key === 'ino' ? value.ino + (typeof value.ino === 'bigint' ? 1n : 1) : Reflect.get(target, key) }) : value;
      } }, async () => {
        await assert.rejects(synchroniseDirectory(root, 'win32', async (_pathname, flags) => {
          assert.ok((flags & constants.O_RDONLY) === constants.O_RDONLY);
          if (point === 'open') { changed = true; throw failure('EPERM'); }
          return { stat: async () => { if (point === 'stat') return new Proxy(identity, { get: (target, key) => key === 'isDirectory' ? () => false : Reflect.get(target, key) }); return identity; },
            sync: async () => { changed = true; throw failure('EACCES'); }, close: async () => { closed++; } };
        }, identityOpener));
      });
      assert.equal(closed, point === 'open' ? 0 : 1);
    }
    for (const point of ['stat', 'close']) {
      await assert.rejects(synchroniseDirectory(root, 'win32', async () => ({
        stat: async () => { if (point === 'stat') throw failure('EPERM'); return identity; },
        sync: async () => {}, close: async () => { if (point === 'close') throw failure('EACCES'); },
      }), identityOpener), { code: point === 'stat' ? 'EPERM' : 'EACCES' });
    }
  });
});
