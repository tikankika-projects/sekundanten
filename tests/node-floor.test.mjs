import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { temporaryDirectory } from './helpers.mjs';

test('the package and lockfile declare the LTS floor and the CI helper prints it', async () => {
  const manifest = JSON.parse(await readFile('package.json', 'utf8'));
  const lock = JSON.parse(await readFile('package-lock.json', 'utf8'));
  assert.equal(manifest.engines.node, '>=24.11');
  assert.equal(lock.packages[''].engines.node, manifest.engines.node);
  const result = spawnSync(process.execPath, ['tools/node-floor.mjs'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '24.11.0\n');
  assert.equal(result.stderr, '');
});

for (const floor of ['24', '24.11', '24.11.3']) {
  test(`the CI helper prints the exact floor for ${floor}`, async t => {
    const root = await temporaryDirectory(t, 'sek-node-floor-');
    await mkdir(join(root, 'tools'));
    await copyFile('tools/node-floor.mjs', join(root, 'tools/node-floor.mjs'));
    await writeFile(join(root, 'package.json'), JSON.stringify({ engines: { node: '>=' + floor } }));
    const result = spawnSync(process.execPath, [join(root, 'tools/node-floor.mjs')], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, floor.split('.').concat(Array(3 - floor.split('.').length).fill('0')).join('.') + '\n');
    assert.equal(result.stderr, '');
  });
}

test('the CI helper refuses a range without a single inclusive floor', async t => {
  const root = await temporaryDirectory(t, 'sek-node-floor-');
  await mkdir(join(root, 'tools'));
  await copyFile('tools/node-floor.mjs', join(root, 'tools/node-floor.mjs'));
  await writeFile(join(root, 'package.json'), JSON.stringify({ engines: { node: '^24.11' } }));
  const result = spawnSync(process.execPath, [join(root, 'tools/node-floor.mjs')], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /single inclusive Node floor/);
});
