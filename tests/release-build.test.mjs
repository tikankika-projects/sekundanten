import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { matchesGlob } from 'node:path';
import { test } from 'node:test';

const json = async name => JSON.parse(await readFile(new URL(`../${name}`, import.meta.url), 'utf8'));
const declaration = await json('release-build.json');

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
  assert.deepEqual(build.steps[1], ['npm', 'run', 'package', '--', '--output-dir', '{OUT}']);
  assert.equal(build.steps.length, 3);
  assert.deepEqual(build.steps[2], ['npm', 'run', 'package', '--', '--output-dir', '{OUT}', '--platform', 'win32']);
  assert.ok(Array.isArray(build.outputs) && build.outputs.length > 0);
  for (const pattern of build.outputs) assert.match(pattern, /^[A-Za-z0-9._*\-]+$/);
  assert.deepEqual(build.outputs, ['sekundanten-*.mcpb']);
  assert.ok(Number.isInteger(build.expect_count) && build.expect_count >= 1 && build.expect_count <= 16);
  assert.equal(build.expect_count, 2);
  assert.equal(build.expect_count, build.steps.length - 1);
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
  for (const name of inputs) {
    assert.ok(releases[0].allow.some(pattern => matchesGlob(name, pattern)), `Build input is not allowed: ${name}`);
    await readFile(new URL(`../${name}`, import.meta.url));
  }
});
