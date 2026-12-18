import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, matchesGlob, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { temporaryDirectory } from './helpers.mjs';

const json = async name => JSON.parse(await readFile(new URL(`../${name}`, import.meta.url), 'utf8'));
const declaration = await json('release-build.json');
const { version } = await json('package.json');

test('build identity covers nested compiled files with portable paths and code-unit ordering', async t => {
  const root = await temporaryDirectory(t, 'sek-build-identity-');
  const inputs = [
    'package.json', 'sekundanten.mjs', 'ps-launch.json', 'package-lock.json',
    'method-manifest.json', 'experiment-manifest.json', 'reviewing-text-experiment-manifest.json',
    'workspace-init-experiment-manifest.json', 'workspace-layout.json', 'context-declaration.json',
    'course-layout.json', 'course-kinds.json', 'templates/kontext.md', 'templates/manifest.md',
    'vendor/init-basis/basis.mjs', 'vendor/init-basis/context.mjs', 'vendor/init-basis/examples/markers.json',
    'vendor/ps-metadata-001/metadata.mjs', 'method-library-inventory.json', 'tools/verify-method-library.mjs',
    'methodology/components/reviewing-and-reworking-text.md', 'tools/build-id.mjs',
    ...['manifest.json', ...Object.entries((await json('assets/practice-course/manifest.json')).courses)
      .flatMap(([language, course]) => course.files.map(path => `${language}/${path}`))]
      .sort().map(path => `assets/practice-course/${path}`),
  ];
  for (const name of inputs) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await copyFile(new URL(`../${name}`, import.meta.url), join(root, name));
  }
  await mkdir(join(root, 'src'));
  await writeFile(join(root, 'src/own-work-lock.py'), '# Fabricated lock helper\n');
  // Upper-case and lower-case names distinguish code-unit sorting from locale sorting.
  const compiled = ['build-identity.js', 'own-work-lock-helper.js', 'Z.js', 'a.js', 'vendor/nested/Z.py', 'vendor/nested/a.js', 'vendor/folder.js/inside.js',
    'vendor/tests/fabricated.js', 'vendor/ci/fabricated.py', 'own-work-lock.py'].sort();
  for (const name of compiled.filter(name => name !== 'own-work-lock.py')) {
    await mkdir(dirname(join(root, 'dist', name)), { recursive: true });
    await writeFile(join(root, 'dist', name), `// Fabricated ${name}\n`);
  }
  for (const name of ['build-identity.js', 'own-work-lock-helper.js'])
    await copyFile(new URL(`../dist/${name}`, import.meta.url), join(root, 'dist', name));
  await symlink(resolve('node_modules'), join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const run = promisify(execFile);
  async function identity() {
    await run(process.execPath, ['tools/build-id.mjs'], { cwd: root });
    return JSON.parse(await readFile(join(root, 'dist/build.json'), 'utf8')).build;
  }
  const before = await identity();
  await writeFile(join(root, 'assets/practice-course/.DS_Store'), 'Fabricated operating-system noise.');
  assert.equal(await identity(), before, 'Undeclared practice files do not change the build identity');
  const practicePath = join(root, 'assets/practice-course/en/notes/Start here.md'), practiceBytes = await readFile(practicePath);
  await writeFile(practicePath, 'Fabricated changed practice content.\n');
  assert.notEqual(await identity(), before, 'Pinned practice content participates in the build identity');
  await writeFile(practicePath, practiceBytes);
  assert.equal(await identity(), before);
  for (const name of ['vendor/nested/a.js', 'vendor/nested/Z.py', 'vendor/tests/fabricated.js', 'vendor/ci/fabricated.py']) {
    const path = join(root, 'dist', name), original = await readFile(path);
    await writeFile(path, 'Fabricated changed compiled bytes\n');
    assert.notEqual(await identity(), before, name);
    await writeFile(path, original);
    assert.equal(await identity(), before);
  }
  await writeFile(join(root, 'dist/vendor/nested/ignored.json'), '{}\n');
  assert.equal(await identity(), before, 'Non-code outputs do not change the digest');
  const expected = createHash('sha256');
  for (const name of [...inputs, ...compiled.map(name => `dist/${name}`)])
    expected.update(name + '\0').update(await readFile(join(root, name))).update('\0');
  assert.equal(before, expected.digest('hex'));
});

test('the release build declaration follows the asset contract', () => {
  assert.deepEqual(Object.keys(declaration), ['build']);
  const build = declaration.build;
  assert.deepEqual(Object.keys(build).sort(), ['expect_count', 'network', 'node', 'outputs', 'platforms', 'steps']);
  assert.match(build.node, /^>=\d+\.\d+\.\d+$/);
  assert.equal(build.node, '>=24.11.0');
  assert.equal(build.network, true);
  assert.ok(Array.isArray(build.steps) && build.steps.length > 0);
  for (const step of build.steps) {
    assert.ok(Array.isArray(step) && step.length > 0);
    for (const arg of step) assert.equal(typeof arg, 'string');
  }
  assert.deepEqual(build.steps[0], ['npm', 'ci', '--ignore-scripts']);
  assert.deepEqual(build.steps[1], ['npm', 'run', 'package', '--', '--chatgpt', '--output-dir', '{OUT}']);
  assert.equal(build.steps.length, 3);
  assert.deepEqual(build.steps[2], ['npm', 'run', 'package', '--', '--output-dir', '{OUT}', '--platform', 'win32']);
  assert.ok(Array.isArray(build.outputs) && build.outputs.length > 0);
  for (const pattern of build.outputs) assert.match(pattern, /^[A-Za-z0-9._*\-]+$/);
  assert.deepEqual(build.outputs, [`sekundanten-${version}-*.mcpb`, `sekundanten-${version}-chatgpt-test.zip`, `sekundanten-${version}-chatgpt-developer-test.zip`]);
  assert.ok(Number.isInteger(build.expect_count) && build.expect_count >= 1 && build.expect_count <= 16);
  assert.equal(build.expect_count, 4);
  assert.ok(Array.isArray(build.platforms) && build.platforms.includes('darwin'));
  for (const platform of build.platforms) assert.ok(['darwin', 'linux', 'win32'].includes(platform));
});

test('the release allow list keeps the declaration and its source inputs', async t => {
  const releases = [];
  for (const name of await readdir(new URL('../', import.meta.url))) {
    if (!name.endsWith('-release.json')) continue;
    const value = await json(name);
    if (value.schemaVersion === 1 && Array.isArray(value.allow)) releases.push(value);
  }
  assert.ok(releases.length <= 1, 'Expected at most one release allow list');
  if (!releases.length) {
    t.diagnostic('The public candidate omits the private release allow list; declaration and packaging checks still run.');
    return;
  }
  const manifest = await json('method-manifest.json'), layout = await json('workspace-layout.json');
  const inputs = new Set([
    'release-build.json', 'tests/release-build.test.mjs', 'tests/package.test.mjs', 'scripts/package.mjs', 'scripts/npm-cli.mjs',
    'scripts/chatgpt-plugin.mjs', 'tools/check-chatgpt.mjs', 'tests/chatgpt-plugin.test.mjs',
    'package.json', 'package-lock.json', 'tsconfig.json', 'sekundanten.mjs', 'ps-launch.json', 'LICENSE', 'README.md',
    'method-manifest.json', 'experiment-manifest.json', 'reviewing-text-experiment-manifest.json',
    'workspace-init-experiment-manifest.json', 'workspace-layout.json', 'context-declaration.json',
    'course-layout.json', 'course-kinds.json', 'method-library-inventory.json',
    'tools/build-id.mjs', 'tools/verify-method-library.mjs', 'templates/kontext.md', 'templates/manifest.md',
    'vendor/init-basis/basis.mjs', 'vendor/init-basis/context.mjs', 'vendor/init-basis/examples/markers.json',
    'vendor/ps-metadata-001/metadata.mjs', 'vendor/public-metadata/checker.mjs',
    'vendor/public-metadata/public-metadata.schema.json',
    ...manifest.texts.map(text => text.path), ...layout.layout.files.map(file => file.source),
  ]);
  for (const name of await readdir(new URL('../src/', import.meta.url), { recursive: true })) {
    if (/\.(?:ts|py)$/.test(name)) inputs.add(`src/${name.replaceAll('\\', '/')}`);
  }
  for (const name of await readdir(new URL('../assets/practice-course/', import.meta.url), { recursive: true })) {
    if (/\.(?:json|md)$/.test(name)) inputs.add(`assets/practice-course/${name.replaceAll('\\', '/')}`);
  }
  for (const name of inputs) {
    assert.ok(releases[0].allow.some(pattern => matchesGlob(name, pattern)), `Build input is not allowed: ${name}`);
    await readFile(new URL(`../${name}`, import.meta.url));
  }
});
