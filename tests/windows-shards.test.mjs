import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { temporaryDirectory } from './helpers.mjs';
import { testTime } from './time.mjs';
import { test } from 'node:test';
import { selectShard } from '../tools/run-tests.mjs';

const split = (files, timings) => [1, 2, 3].map(part => selectShard(files, `${part}/3`, timings));
const timings = { 'tests/a.test.mjs': 10, 'tests/b.test.mjs': 9, 'tests/c.test.mjs': 8,
  'tests/d.test.mjs': 7, 'tests/e.test.mjs': 6, 'tests/f.test.mjs': 5 };
const files = Object.keys(timings);

test('measured parts use longest-first assignment and partition every file once', () => {
  const parts = split(files, timings);
  assert.deepEqual(parts, [[files[0], files[5]], [files[1], files[4]], [files[2], files[3]]]);
  assert.deepEqual(parts.flat().sort(), files);
  assert.equal(new Set(parts.flat()).size, files.length);
});

test('assignment is deterministic across input and table ordering, with path ties', () => {
  const equal = Object.fromEntries(files.map(file => [file, 1]));
  assert.deepEqual(split([...files].reverse(), Object.fromEntries(Object.entries(timings).reverse())), split(files, timings));
  assert.deepEqual(split([...files].reverse(), equal), [[files[0], files[3]], [files[1], files[4]], [files[2], files[5]]]);
});

test('unknown files use the table median, including the average middle pair', () => {
  const known = { 'tests/a.test.mjs': 10, 'tests/b.test.mjs': 2 };
  const selected = [...Object.keys(known), 'tests/c.test.mjs', 'tests/d.test.mjs'];
  assert.deepEqual([1, 2].map(part => selectShard(selected, `${part}/2`, known)),
    [[selected[0], selected[1]], [selected[2], selected[3]]]);
  // A lower median (2) or a zero weight would instead put b and both unknowns in part 2.
});

test('Windows path separators resolve the same timing keys', () => {
  assert.deepEqual(split(files.map(file => file.replaceAll('/', '\\')), timings)
    .map(part => part.map(file => file.replaceAll('\\', '/'))), split(files, timings));
});

test('an absent table keeps index assignment and a single selected file keeps its old part', () => {
  assert.deepEqual(split(files), [[files[0], files[3]], [files[1], files[4]], [files[2], files[5]]]);
  assert.deepEqual(split([files[0]], timings), [[files[0]], [], []]);
});

test('the measured Windows table balances three parts within ten per cent', async () => {
  const measured = JSON.parse(await readFile('tests/windows-timings.json', 'utf8'));
  const parts = split(Object.keys(measured), measured);
  const loads = parts.map(part => part.reduce((sum, file) => sum + measured[file], 0));
  assert.deepEqual(parts.flat().sort(), Object.keys(measured).sort());
  assert.equal(new Set(parts.flat()).size, Object.keys(measured).length);
  assert.ok(Math.max(...loads) / Math.min(...loads) <= 1.1, JSON.stringify(loads));
});


test('the runner reads measured timings from its checkout before selecting a part', async t => {
  const root = await temporaryDirectory(t, 'sek-measured-parts-'), marker = join(root, 'ran');
  await mkdir(join(root, 'tests'));
  const measured = Object.fromEntries(Object.entries(timings).slice(0, 3));
  await writeFile(join(root, 'tests/windows-timings.json'), JSON.stringify(measured));
  for (const file of Object.keys(measured)) await writeFile(join(root, file),
    `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(marker)}, ${JSON.stringify(file + '\n')});`);
  const driver = join(root, 'driver.mjs');
  await writeFile(driver, `import { runTests } from ${JSON.stringify(pathToFileURL(resolve('tools/run-tests.mjs')).href)};
    // This fabricated checkout exercises primary selection without the macOS fault pass.
    Object.defineProperty(process, 'platform', { value: 'linux' });
    await runTests(['--test-concurrency=1']);`);
  const env = { ...process.env, SEK_TEST_SHARD: '1/2' };
  delete env.NODE_TEST_CONTEXT; delete env.SEK_TEST_FILE; delete env.SEK_TEST_RESULTS_FILE;
  const result = spawnSync(process.execPath, [driver], { cwd: root, env, encoding: 'utf8', timeout: testTime(10000) });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual((await readFile(marker, 'utf8')).trim().split('\n'), [files[0]]);
});

for (const seconds of [0, -1, null, '10']) test(`invalid measured seconds refuse (${seconds})`, () => {
  assert.throws(() => selectShard(files, '1/3', { [files[0]]: seconds }), /positive finite seconds/);
});
