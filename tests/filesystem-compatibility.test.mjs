import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';
import { snapshot } from './helpers.mjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { OwnDocument } from '../dist/own-work-document.js';
import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { lstat, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import { test } from 'node:test';
import { directoryFlags, openRegular, sameIdentity, samePath, validStoredSegment } from '../dist/platform.js';
import { publishFile } from '../dist/publication.js';
import { workspaceReadAdmitted, WorkspaceRead, workspaceReadRef } from '../dist/workspace-read.js';
import { CourseInit } from '../dist/init-course.js';
import { coursePath } from '../dist/course-location.js';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { OwnWorkStore } from '../dist/own-work-store.js';

const fs = createRequire(import.meta.url)('node:fs/promises');
const failure = code => Object.assign(new Error('Fabricated failure'), { code });
async function fixture(t) {
  const root = await realpath(await mkdtemp(join(await fixtureTemporaryParent(), 'sek-review-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, path: join(root, 'Fabricated.txt') };
}
async function patch(overrides, action) {
  const previous = Object.fromEntries(Object.keys(overrides).map(key => [key, fs[key]]));
  Object.assign(fs, overrides); syncBuiltinESMExports();
  try { return await action(); }
  finally { Object.assign(fs, previous); syncBuiltinESMExports(); }
}
async function workspace(t) {
  const { root: parent } = await fixture(t), root = join(parent, 'study');
  const init = await WorkspaceInit.configure(process.cwd(), parent, 'fixture', { stateDir: join(parent, 'state') });
  const asked = await init.run({ location: root });
  const made = await init.run({ location: root, confirm: asked.confirmation.token });
  assert.equal(made.ok, true);
  return { root, init, ref: made.workspace.ref };
}

windowsTest('a creator arriving at the publication boundary keeps its bytes', async t => {
  const { path } = await fixture(t), originals = { link: fs.link, rename: fs.rename };
  await patch(Object.fromEntries(Object.entries(originals).map(([key, original]) => [key, async (from, to) => {
    if (to === path) await writeFile(to, 'Fabricated concurrent bytes\n');
    return original(from, to);
  }])), async () => {
    await assert.rejects(publishFile(path, Buffer.from('Fabricated proposed bytes\n')), { code: 'EEXIST' });
  });
  assert.equal(await readFile(path, 'utf8'), 'Fabricated concurrent bytes\n');
});

windowsTest('failure cleanup never inspects or removes the destination', async t => {
  const { root, path } = await fixture(t), inspect = fs.lstat; let failed = false;
  await patch({
    link: async (_from, to) => { await writeFile(to, ''); failed = true; throw failure('EIO'); },
    rename: async (_from, to) => { await writeFile(to, ''); failed = true; throw failure('EIO'); },
    lstat: async (name, ...args) => {
      const stat = await inspect(name, ...args);
      if (failed && name === path && stat.size === 0n) await writeFile(path, 'Fabricated concurrent edit\n');
      return stat;
    },
  }, async () => { await assert.rejects(publishFile(path, Buffer.from('Fabricated bytes\n')), { code: 'EIO' }); });
  assert.deepEqual(await readdir(root), ['Fabricated.txt']);
});

test('material output and directory opens retain the POSIX flags and held directory flush', { skip: process.platform === 'win32' }, async t => {
  const { root, ref } = await workspace(t), store = await OwnWorkStore.connectFolder(root, 'Eget material', ref);
  const original = fs.open, directory = join(root, 'Eget material'), directoryHandles = [];
  let outputs = 0;
  await patch({ open: async (name, flags, ...args) => {
    if ((dirname(name) === directory || process.platform === 'linux' && basename(name) === 'Fabricated.txt') && typeof flags === 'number' && (flags & constants.O_CREAT)) {
      outputs++;
      if (process.platform === 'linux') assert.equal(name, `/proc/self/fd/${directoryHandles.at(-1).fd}/Fabricated.txt`);
      assert.equal(flags, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
        (process.platform === 'darwin' ? 0x20000000 : constants.O_NOFOLLOW));
    }
    const handle = await original(name, flags, ...args);
    if (name === directory) {
      const entry = { syncs: 0, flags, fd: handle.fd }; directoryHandles.push(entry);
      const sync = handle.sync.bind(handle); handle.sync = async () => { entry.syncs++; await sync(); };
    }
    return handle;
  } }, async () => { await store.materialStorage().write('Eget material/Fabricated.txt', Buffer.from('Fabricated bytes\n')); });
  assert.equal(outputs, 1);
  assert.equal(directoryHandles[0].flags, constants.O_RDONLY | constants.O_DIRECTORY |
    (process.platform === 'darwin' ? 0x20000000 : constants.O_NOFOLLOW));
  assert.equal(directoryHandles[0].syncs, 1);
});

test('Linux publication checks the opened file before writing through a swapped ancestor', { skip: process.platform === 'win32' }, async t => {
  const { root, path } = await fixture(t), outside = root + '-outside', held = root + '-held';
  await fs.mkdir(outside);
  t.after(() => Promise.all([rm(outside, { recursive: true, force: true }), rm(held, { recursive: true, force: true })]));
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform'), originalOpen = fs.open, directories = new Map();
  let swapped = false;
  try {
    Object.defineProperty(process, 'platform', { ...descriptor, value: 'linux' });
    await patch({ open: async (name, flags, ...args) => {
      const relative = /^\/proc\/self\/fd\/(\d+)\/(.+)$/.exec(String(name));
      const parent = relative ? directories.get(Number(relative[1])) : undefined;
      if ((dirname(name) === root || parent === root) && flags & constants.O_EXCL && !swapped) {
        await fs.rename(root, held); await fs.symlink(outside, root); swapped = true;
      }
      const selected = parent && descriptor.value !== 'linux' ? join(parent === root && swapped ? held : parent, relative[2]) : name;
      const handle = await originalOpen(selected, flags, ...args);
      if (flags & constants.O_DIRECTORY) directories.set(handle.fd, String(name));
      return handle;
    } }, async () => {
      await assert.rejects(publishFile(path, Buffer.from('Fabricated private bytes\n'), { verify: async () => {
        if ((await lstat(root)).isSymbolicLink()) throw failure('WORKSPACE_BINDING_CHANGED');
      } }), { code: 'WORKSPACE_BINDING_CHANGED' });
    });
  } finally { Object.defineProperty(process, 'platform', descriptor); }
  assert.equal(swapped, true);
  assert.deepEqual(await readdir(outside), []);
  await assert.rejects(readFile(join(held, 'Fabricated.txt')), { code: 'ENOENT' }, 'A changed ancestor never gains a partial final file');
});

test('CourseInit retains the basis O_NOFOLLOW directory sync on POSIX', { skip: process.platform === 'win32' }, async t => {
  const { root, init, ref } = await workspace(t), courses = await CourseInit.configure(process.cwd(), init.config), original = fs.open;
  const target = join(root, 'kurser'); let syncs = 0, guards = 0;
  await patch({ open: async (name, flags, ...args) => {
    const handle = await original(name, flags, ...args);
    if (name === target) {
      if (flags & constants.O_DIRECTORY) { guards++; assert.equal(flags, directoryFlags()); }
      else {
        assert.equal(flags, constants.O_RDONLY | constants.O_NOFOLLOW);
        const sync = handle.sync.bind(handle); handle.sync = async () => { syncs++; return sync(); };
      }
    }
    return handle;
  } }, async () => {
    const reply = await courses.run(root, { workspaceRef: ref, operationId: '03ce9b73-3413-542e-9a01-5c6b19244e65', name: 'Fabricated' }, async () => 'accept');
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.equal(reply.metadataWarning, undefined);
    assert.ok(reply.created.includes('kurser/Fabricated/_system/ps-manifest.json'));
  });
  assert.ok(syncs > 0);
  assert.ok(guards > 0, 'Manifest publication separately holds ancestor directories');
});

test('POSIX canonical comparisons preserve case and Unicode spelling', () => {
  for (const platform of ['darwin', 'linux']) {
    assert.equal(samePath('/scope/Folder/note.md', '/scope/folder/note.md', platform), false);
    assert.equal(samePath('/scope/\u00e9.md', '/scope/e\u0301.md', platform), false);
    assert.equal(workspaceReadAdmitted('portfolio/DESKTOP.INI', platform), false);
  }
  assert.equal(samePath('C:\\scope\\Folder', 'c:\\scope\\folder', 'win32'), true);
  assert.equal(workspaceReadAdmitted('portfolio/DESKTOP.INI', 'win32'), false);
});

test('workspace admission uses the injected platform for OS metadata aliases', () => {
  for (const name of ['.DS_Store', '.ds_store', '.Ds_StOrE']) {
    for (const path of [name, `portfolio/${name}`]) {
      assert.equal(workspaceReadAdmitted(path, 'win32'), false, path);
      for (const platform of ['darwin', 'linux'])
        assert.equal(workspaceReadAdmitted(path, platform), name !== '.DS_Store', `${platform}: ${path}`);
    }
  }
});

test('Windows name rules affect existing entry admission only on Windows', () => {
  for (const name of ['CON.md', 'notes?.txt', 'a|b.txt', 'folder.']) {
    for (const platform of ['darwin', 'linux']) {
      assert.equal(validStoredSegment(name, platform), true, `${platform}: ${name}`);
      assert.equal(workspaceReadAdmitted(name, platform), true, `${platform}: ${name}`);
    }
    assert.equal(validStoredSegment(name, 'win32'), false);
    assert.equal(workspaceReadAdmitted(name, 'win32'), false);
  }
});

test('course creation refuses Windows names on every platform while existing POSIX paths stay admitted', async t => {
  const { root, ref, init } = await workspace(t), courses = await CourseInit.configure(process.cwd(), init.config);
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  try {
    for (const platform of ['darwin', 'linux', 'win32']) {
      Object.defineProperty(process, 'platform', { ...descriptor, value: platform });
      if (platform !== 'win32') for (const path of ['kurser/CON', 'kurser/Sagokurs.']) assert.equal(coursePath(path), true);
      for (const name of ['CON', 'Fabricated?', 'Fabricated.']) {
        const reply = await courses.run(root, { workspaceRef: ref, operationId: '03ce9b73-3413-542e-9a01-5c6b19244e65', name });
        assert.equal(reply.code, 'COURSE_NAME_INVALID');
      }
    }
  } finally { Object.defineProperty(process, 'platform', descriptor); }
});

test('course names over 255 UTF-8 bytes are refused before any absent or failing lookup', async t => {
  const { root, ref, init } = await workspace(t), courses = await CourseInit.configure(process.cwd(), init.config);
  const name = '😀'.repeat(64), target = join(root, 'kurser', name), inspect = fs.lstat;
  const before = await snapshot(root);
  for (const code of ['ENOENT', 'ENAMETOOLONG', 'EIO']) await t.test(code, async () => {
    let lookups = 0, questions = 0;
    await patch({ lstat: async (path, ...args) => {
      if (path === target) { lookups++; throw failure(code); }
      return inspect(path, ...args);
    } }, async () => {
      const reply = await courses.run(root, { workspaceRef: ref, operationId: '03ce9b73-3413-542e-9a01-5c6b19244e65', name },
        async () => { questions++; return 'accept'; });
      assert.equal(reply.code, 'COURSE_NAME_INVALID');
      assert.equal(reply.effect, 'none');
      assert.deepEqual(reply.created, []);
    });
    assert.equal(lookups, 0);
    assert.equal(questions, 0);
    assert.deepEqual(await snapshot(root), before);
  });
});

test('an ENAMETOOLONG lookup for a creatable course name fails before confirmation without writing', async t => {
  const { root, ref, init } = await workspace(t), courses = await CourseInit.configure(process.cwd(), init.config);
  const name = '😀'.repeat(63), target = join(root, 'kurser', name), inspect = fs.lstat;
  assert.equal(Buffer.byteLength(name, 'utf8'), 252);
  const before = await snapshot(root);
  let lookups = 0, questions = 0;
  await patch({ lstat: async (path, ...args) => {
    if (path === target) { lookups++; throw failure('ENAMETOOLONG'); }
    return inspect(path, ...args);
  } }, async () => {
    for (const askHost of [async () => { questions++; return 'accept'; }, undefined]) {
      const reply = await courses.run(root, { workspaceRef: ref, operationId: '03ce9b73-3413-542e-9a01-5c6b19244e65', name }, askHost);
      assert.equal(reply.code, 'UNKNOWN');
      assert.equal(reply.step, 'classify');
      assert.equal(reply.effect, 'none');
      assert.equal(reply.confirmation, undefined);
      assert.deepEqual(reply.created, []);
    }
  });
  assert.equal(lookups, 2);
  assert.equal(questions, 0);
  assert.deepEqual(await snapshot(root), before);
});

for (const withinLimit of [true, false]) windowsTest(`an existing Windows supplementary-character course at ${withinLimit ? 255 : 256} UTF-8 bytes is ${withinLimit ? 'recognised' : 'refused before lookup'} without writing`, async (t, prepared) => {
  const { root, ref, courses, name, stored, before } = prepared, target = join(root, 'kurser', name);
  // The lookup also reads the course record below the target, so the longest path checked is the record's.
  const logicalRecord = root + '\\kurser\\' + name + '\\_system\\kurs.json';
  if (logicalRecord.length > 260) {
    t.skip('The ambient canonical fixture parent makes the logical Windows course record path exceed 260 UTF-16 units.');
    return;
  }
  const originals = { lstat: fs.lstat, realpath: fs.realpath, open: fs.open };
  // A shorter backing folder models both Windows names on POSIX too.
  const backing = path => path === target || path.startsWith(target + sep) ? stored + path.slice(target.length) : path;
  let questions = 0, lookups = 0;
  await patch({
    lstat: (path, ...args) => { if (path === target) lookups++; return originals.lstat(backing(path), ...args); },
    realpath: async (path, ...args) => {
      const canonical = await originals.realpath(backing(path), ...args);
      return backing(path) === path ? canonical : path;
    },
    open: (path, ...args) => originals.open(backing(path), ...args),
  }, async () => {
    const reply = await courses.run(root, { workspaceRef: ref, operationId: '03ce9b73-3413-542e-9a01-5c6b19244e65', name },
      async () => { questions++; return 'accept'; });
    assert.equal(reply.ok, withinLimit, JSON.stringify(reply));
    if (withinLimit) assert.deepEqual(reply.course, { name, folder: `kurser/${name}`, state: 'existing' });
    else { assert.equal(reply.code, 'COURSE_NAME_INVALID'); assert.equal(reply.effect, 'none'); }
    assert.deepEqual(reply.created, []);
  });
  assert.equal(questions, 0);
  if (withinLimit) assert.ok(lookups > 0); else assert.equal(lookups, 0);
  assert.deepEqual(await snapshot(root), before);
}, async t => {
  const { root, ref, init } = await workspace(t), name = withinLimit ? '😀'.repeat(63) + '€' : '😀'.repeat(64), stored = join(root, 'kurser', 'Fabricated earlier course');
  await fs.mkdir(join(stored, '_system'), { recursive: true });
  await writeFile(join(stored, '_system/kurs.json'), JSON.stringify({ format: 'sek-course-1', name, workspace: ref }));
  return { root, ref, courses: await CourseInit.configure(process.cwd(), init.config), name, stored, before: await snapshot(root) };
});

for (const bytes of [Buffer.from('Fabricated complete bytes\n'), Buffer.alloc(0)]) {
  windowsTest(`publication readers exclude only the SEK temporary while nlink is two (${bytes.length} bytes)`, async t => {
    const { root, path } = await fixture(t), original = fs.link;
    const reader = new WorkspaceRead('fabricated-review', async () => ({ path: root, ref: 'workspace:fabricated-review' }));
    await patch({ link: async (from, to) => {
      assert.equal(dirname(from), root); assert.equal(to, path);
      assert.deepEqual(await readFile(from), bytes);
      await original(from, to); assert.equal((await lstat(path)).nlink, 2);
      const tree = await reader.tree({}); assert.equal(tree.ok, true); assert.deepEqual(tree.entries.map(entry => entry.name), ['Fabricated.txt']);
      const read = await reader.read({ ref: workspaceReadRef('Fabricated.txt') }); assert.equal(read.ok, true); assert.equal(read.content, bytes.toString());
      const handle = await openRegular(path); await handle.close();
    } }, async () => { await publishFile(path, bytes); });
    assert.deepEqual(await readdir(root), ['Fabricated.txt']); assert.equal((await lstat(path)).nlink, 1);
  });
}
for (const transition of ['before open', 'during read']) {
  windowsTest(`removing the publication temporary ${transition} refuses a changed ctime`, async t => {
    const { root, path } = await fixture(t), originalLink = fs.link, originalOpen = fs.open;
    const reader = new WorkspaceRead('fabricated-review', async () => ({ path: root, ref: 'workspace:fabricated-review' }));
    let temporary;
    await patch({ link: async (from, to) => {
      temporary = from; await originalLink(from, to);
      const read = await reader.read({ ref: workspaceReadRef('Fabricated.txt') }); assert.equal(read.ok, false);
    }, open: async (name, ...args) => {
      if (name === path && transition === 'before open') await fs.unlink(temporary);
      const handle = await originalOpen(name, ...args);
      if (name === path && transition === 'during read') {
        const read = handle.read.bind(handle); let removed = false;
        handle.read = async (...args) => { if (!removed) { removed = true; await fs.unlink(temporary); } return read(...args); };
      }
      return handle;
    } }, async () => { await publishFile(path, Buffer.from('Fabricated bytes\n')); });
  });
}

windowsTest('cleanup leaves a replacement temporary untouched', async t => {
  const { root, path } = await fixture(t); let replacement;
  await patch({ link: async from => {
    replacement = from;
    const identity = await lstat(from, { bigint: true });
    // Retain the original inode: Linux may reuse an unlinked inode immediately.
    await fs.rename(from, from + '-held'); await writeFile(from, 'Fabricated replacement bytes\n');
    assert.equal(sameIdentity(identity, await lstat(from, { bigint: true })), false);
    throw failure('EIO');
  } }, async () => { await assert.rejects(publishFile(path, Buffer.from('Fabricated bytes\n')), { code: 'EIO' }); });
  await fs.unlink(replacement + '-held');
  assert.deepEqual(await readdir(root), [basename(replacement)]);
  assert.equal(await readFile(replacement, 'utf8'), 'Fabricated replacement bytes\n');
});

test('simulated Windows without hard links refuses publication without rename fallback', async t => {
  const { root, path } = await fixture(t), descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  let renamed = 0;
  try {
    Object.defineProperty(process, 'platform', { ...descriptor, value: 'win32' });
    await patch({ link: async () => { throw failure('ENOTSUP'); }, rename: async () => { renamed++; } }, async () => {
      await assert.rejects(publishFile(path, Buffer.from('Fabricated bytes\n')), { code: 'WRITER_UNAVAILABLE' });
    });
  } finally { Object.defineProperty(process, 'platform', descriptor); }
  assert.equal(renamed, 0); assert.deepEqual(await readdir(root), []);
});

test('Windows cleanup retries recheck the temporary identity', async t => {
  const { root, path } = await fixture(t), originalUnlink = fs.unlink, descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  let replacement, removals = 0;
  try {
    Object.defineProperty(process, 'platform', { ...descriptor, value: 'win32' });
    await patch({ link: async () => { throw failure('EIO'); }, unlink: async name => {
      replacement = name; removals++;
      const identity = await lstat(name, { bigint: true });
      // A live original prevents inode reuse from concealing the replacement in this simulation.
      await fs.rename(name, name + '-held'); await writeFile(name, 'Fabricated replacement bytes\n');
      assert.equal(sameIdentity(identity, await lstat(name, { bigint: true })), false);
      throw failure('EBUSY');
    } }, async () => { await assert.rejects(publishFile(path, Buffer.from('Fabricated bytes\n')), { code: 'EIO' }); });
  } finally { Object.defineProperty(process, 'platform', descriptor); }
  await originalUnlink(replacement + '-held');
  assert.equal(removals, 1); assert.deepEqual(await readdir(root), [basename(replacement)]);
  assert.equal(await readFile(replacement, 'utf8'), 'Fabricated replacement bytes\n');
});

windowsTest('replay flushes an existing publication before confirming a prepared creation', async (t, { root, ref }) => {
  const store = await OwnWorkStore.connectFolder(root, 'Eget material', ref);
  await fs.mkdir(join(root, '_system/own-work/created'), { recursive: true });
  store.lock = async () => async () => {};
  const path = join(root, 'Eget material/Fabricated.md'), originalLink = fs.link, originalOpen = fs.open;
  const request = { operationId: randomUUID(), title: 'Fabricated', text: 'Fabricated bytes\n' };
  await patch({ link: async (from, to) => {
    await originalLink(from, to); if (to === path) throw failure('EIO');
  } }, async () => { await assert.rejects(store.create(request, 'learner'), { code: 'IO_ERROR', effect: 'unknown' }); });
  const bytes = await readFile(path);
  await patch({ open: async (name, ...args) => {
    const handle = await originalOpen(name, ...args);
    if (name === path) handle.sync = async () => { throw failure('EIO'); };
    return handle;
  } }, async () => { await assert.rejects(store.create(request, 'learner'), { code: 'IO_ERROR', effect: 'unknown' }); });
  const record = join(root, '_system/own-work/created', request.operationId + '.json');
  assert.equal(JSON.parse(await readFile(record, 'utf8')).state, 'prepared');
  const saved = await store.create(request, 'learner'); assert.equal(saved.state, 'confirmed');
  assert.deepEqual(await store.create(request, 'learner'), saved);
  assert.deepEqual(await readFile(path), bytes); assert.deepEqual(await readdir(dirname(path)), ['Fabricated.md']);
}, workspace);

windowsTest('a cleanup failure preserves the original publication error in the public result', async t => {
  const { path } = await fixture(t), primary = failure('EIO'), cleanup = failure('EBUSY');
  await patch({ link: async () => { throw primary; }, unlink: async () => { throw cleanup; } }, async () => {
    await assert.rejects(publishFile(path, Buffer.from('Fabricated bytes\n')), error => {
      assert.equal(error, primary); assert.equal(error.cleanupError, cleanup);
      assert.equal(Object.keys(error).includes('cleanupError'), false); return true;
    });
  });
});

for (const point of ['before link', 'after link']) {
  windowsTest(`process death ${point} leaves no empty destination and preserves reuse or complete bytes`, async t => {
    const { root, path } = await fixture(t), bytes = Buffer.from('Fabricated complete bytes\n');
    const script = `
      import { createRequire, syncBuiltinESMExports } from 'node:module';
      const fs = createRequire(import.meta.url)('node:fs/promises'), original = fs.link;
      fs.link = async (from, to) => {
        if (process.argv[2] === 'after link') await original(from, to);
        process.exit(23);
      };
      syncBuiltinESMExports();
      Object.defineProperty(process, 'platform', { value: 'win32' });
      const { publishFile } = await import(${JSON.stringify(pathToFileURL(join(process.cwd(), 'dist/publication.js')).href)});
      await publishFile(process.argv[1], Buffer.from('Fabricated complete bytes\\n'));
    `;
    await assert.rejects(promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, path, point]), { code: 23 });
    const reader = new WorkspaceRead('fabricated-crash', async () => ({ path: root, ref: 'workspace:fabricated-crash' }));
    if (point === 'before link') {
      await assert.rejects(lstat(path), { code: 'ENOENT' }); assert.deepEqual((await reader.tree({})).entries, []);
      await publishFile(path, bytes);
    } else {
      assert.deepEqual(await readFile(path), bytes);
      await assert.rejects(publishFile(path, Buffer.from('Fabricated conflicting bytes\n')), { code: 'EEXIST' });
    }
    const read = await reader.read({ ref: workspaceReadRef('Fabricated.txt') }); assert.equal(read.ok, true); assert.equal(read.content, bytes.toString());
    assert.deepEqual((await reader.tree({})).entries.map(entry => entry.name), ['Fabricated.txt']);
  });
}

for (const endings of ['CRLF', 'mixed']) {
  test(`saving an existing ${endings} document preserves its BOM and every untouched byte`, async t => {
    const { root, ref } = await workspace(t), store = await OwnWorkStore.connectFolder(root, 'Eget material', ref);
    const saved = await store.create({ operationId: randomUUID(), title: 'Fabricated', text: 'First fabricated line.\nSecond fabricated line.\n' }, 'learner');
    const path = join(root, 'Eget material', saved.name), original = await readFile(path, 'utf8'); let line = 0;
    const before = '\uFEFF' + original.replace(/\n/g, () => endings === 'CRLF' || line++ % 2 === 0 ? '\r\n' : '\n');
    await writeFile(path, before);
    const document = new OwnDocument(Buffer.from(before));
    const result = await store.commit({ target: saved.target, operationId: randomUUID(), expectedRevision: document.revision,
      changes: { properties: { set: { title: 'Changed fabricated title' } } } }, 'learner');
    assert.equal(result.state, 'confirmed');
    const after = await readFile(path, 'utf8');
    const untouched = text => text.replace(/^(title:|  operation:|  updated:)[^\r\n]*/gm, '$1 [changed]');
    assert.equal(untouched(after), untouched(before));
    assert.equal(after[0], '\uFEFF');
  });
}

test('material replacement synchronises its held POSIX directory handle', { skip: process.platform === 'win32' }, async t => {
  const { root, ref } = await workspace(t), store = await OwnWorkStore.connectFolder(root, 'Eget material', ref);
  const locator = '_system/own-work/material/' + randomUUID() + '.json', directory = join(root, '_system/own-work/material');
  await fs.mkdir(directory, { recursive: true }); await writeFile(join(root, locator), 'Fabricated previous bytes\n');
  const original = fs.open, handles = [];
  await patch({ open: async (name, ...args) => {
    const handle = await original(name, ...args);
    if (name === directory) {
      const entry = { syncs: 0 }; handles.push(entry); const sync = handle.sync.bind(handle);
      handle.sync = async () => { entry.syncs++; await sync(); };
    }
    return handle;
  } }, async () => { await store.materialStorage().write(locator, Buffer.from('Fabricated replacement bytes\n'), true); });
  assert.equal(handles.length, 1); assert.equal(handles[0].syncs, 1);
});

test('workspace listing preserves numeric Stats date rounding at fractional milliseconds', async t => {
  const { root, path } = await fixture(t); await writeFile(path, 'Fabricated bytes\n');
  await fs.utimes(path, 1_700_000_000.00075, 1_700_000_000.00075);
  const reader = new WorkspaceRead('fabricated-time', async () => ({ path: root, ref: 'workspace:fabricated-time' }));
  const entry = (await reader.tree({})).entries.find(entry => entry.name === 'Fabricated.txt');
  assert.equal(entry.modifiedAt, (await lstat(path)).mtime.toISOString());
});

function windowsTest(name, action, prepare) {
  test(name, async t => {
    // Prepare native filesystem configuration before injecting Windows publication policy.
    const prepared = await prepare?.(t);
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { ...descriptor, value: 'win32' });
    try { return await action(t, prepared); } finally { Object.defineProperty(process, 'platform', descriptor); }
  });
}
