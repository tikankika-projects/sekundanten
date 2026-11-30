import assert from 'node:assert/strict';
import { homedir, tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { stateDirectory } from '../dist/init-workspace.js';
import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';

test('fixture parents use the host platform even during filesystem simulations', async () => {
  const host = process.platform;
  const expected = await fixtureTemporaryParent();
  assert.equal(host === 'win32' && !process.env.SEK_TEST_FIXTURE_DIR ? dirname(expected) : expected,
    host === 'win32' ? stateDirectory(process.env.SEK_TEST_FIXTURE_DIR || resolve(homedir(), '.sek-test-fixtures'), host) : tmpdir());
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  try {
    Object.defineProperty(process, 'platform', { value: host === 'win32' ? 'linux' : 'win32' });
    assert.equal(await fixtureTemporaryParent(), expected);
  } finally {
    Object.defineProperty(process, 'platform', descriptor);
  }
});

// Isolate module loading so Windows admission can be exercised without a native Windows host.
for (const redirected of [false, true]) test(`fixture helper loads its validator lazily and refuses redirected ancestors: ${redirected}`, async t => {
  const { temporaryDirectory } = await import('./helpers.mjs');
  const { mkdir, readFile, symlink, writeFile, lstat } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const root = await temporaryDirectory(t, 'sek-fixture-validator-');
  await mkdir(join(root, 'tools')); await mkdir(join(root, 'dist')); await mkdir(join(root, 'target'));
  await writeFile(join(root, 'tools/fixture-directory.mjs'), await readFile('tools/fixture-directory.mjs'));
  const parent = join(root, redirected ? 'redirect' : 'ordinary', 'fixtures');
  if (redirected) await symlink(join(root, 'target'), join(root, 'redirect'), process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(join(root, 'dist/init-workspace.js'), `throw new Error('Validator loaded eagerly');`);
  const url = pathToFileURL(join(root, 'tools/fixture-directory.mjs')).href;
  const execute = promisify(execFile), env = { ...process.env }; delete env.SEK_TEST_FIXTURE_DIR;
  delete env.SEK_TEST_NPM_LOCALAPPDATA;
  env.LOCALAPPDATA = join(root, 'original-local-app-data');
  const run = (command, args, options = {}) => execute(command, args, { env, ...options });
  // Import without calling: no validator should load on any host.
  await run(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(url)});`]);
  await writeFile(join(root, 'dist/init-workspace.js'), `export const stateDirectory = value => process.env.SEK_TEST_FIXTURE_DIR ? value : ${JSON.stringify(parent)}; export const validateStateDirectory = async () => {};`);
  const code = `Object.defineProperty(process, 'platform', {value:'win32'}); const {fixtureTemporaryParent} = await import(${JSON.stringify(url)}); await fixtureTemporaryParent();`;
  if (redirected) {
    await assert.rejects(run(process.execPath, ['--input-type=module', '-e', code]), /Fixture ancestor must be an ordinary directory/);
    await assert.rejects(lstat(join(root, 'target', 'fixtures')), { code: 'ENOENT' });
  } else {
    for (const exitCode of [0, 7]) {
      const script = code + ` const path = await fixtureTemporaryParent(); if (process.env.LOCALAPPDATA !== path + ${JSON.stringify(process.platform === 'win32' ? '\\local-app-data' : '/local-app-data')}) throw Error('Usage state must stay in the private fixture'); if (process.env.SEK_TEST_NPM_LOCALAPPDATA !== ${JSON.stringify(env.LOCALAPPDATA)}) throw Error('Preserve the original npm location before isolating usage'); await (await import('node:fs/promises')).writeFile(path + '/Fabricated.txt', 'Fabricated abandoned fixture'); process.exitCode = ${exitCode};`;
      if (exitCode) await assert.rejects(run(process.execPath, ['--input-type=module', '-e', script]), error => error.code === exitCode);
      else await run(process.execPath, ['--input-type=module', '-e', script]);
      await assert.rejects(lstat(parent), { code: 'ENOENT' });
    }
    const supplied = join(root, 'supervised');
    await run(process.execPath, ['--input-type=module', '-e', code], { env: { ...env, SEK_TEST_FIXTURE_DIR: supplied } });
    assert.equal((await lstat(supplied)).isDirectory(), true, 'Only the supervisor removes its supplied directory');
    const inherited = code + ` if (process.env.SEK_TEST_NPM_LOCALAPPDATA !== 'Fabricated inherited npm location') throw Error('Keep the supervisor npm location across child isolation');`;
    await run(process.execPath, ['--input-type=module', '-e', inherited], {
      env: { ...env, SEK_TEST_FIXTURE_DIR: supplied, SEK_TEST_NPM_LOCALAPPDATA: 'Fabricated inherited npm location' },
    });
  }
});
