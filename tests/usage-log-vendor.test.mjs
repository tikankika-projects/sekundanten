import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = new URL('../', import.meta.url);
const copy = new URL('src/vendor/usage-log/', root);
const receivedTests = ['choices', 'export', 'folders', 'lifecycle', 'locks', 'notices', 'rows', 'settings', 'storage'];
const payload = ['DECLARATION.md', 'README.md', 'src/usage-log.ts', ...receivedTests.map(name => `test/${name}.test.mjs`)];
const run = promisify(execFile);

test('reception pins usage-log 0.0.11 and its source commit', async () => {
  const source = await readFile(new URL('SOURCE.md', copy), 'utf8');
  assert.match(source, /^Source commit: 937e669888599bb90d7a51a1bb552aa82e20acf4$/m);
  assert.match(source, /^Date copied: 2026-12-10$/m);
  assert.match(source, /^Declaration version copied: usage-log-0\.0\.11$/m);
  const declaration = await readFile(new URL('DECLARATION.md', copy), 'utf8');
  assert.match(declaration, /`usage-log-0\.0\.11`, dated 8 December 2026/);
});

async function files(directory, prefix = '') {
  const found = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = `${prefix}${entry.name}`;
    if (entry.isDirectory()) found.push(...await files(new URL(`${entry.name}/`, directory), `${path}/`));
    else {
      assert.ok(entry.isFile(), `Expected a regular payload or provenance file: ${path}`);
      found.push(path);
    }
  }
  return found;
}

test('the received payload matches its complete hash manifest and file list', async () => {
  assert.deepEqual((await files(copy)).sort(), [...payload, 'SOURCE.md', 'usage-log.sha256'].sort());
  const manifest = await readFile(new URL('usage-log.sha256', copy), 'utf8');
  const rows = manifest.trimEnd().split('\n').map(line => {
    const match = /^([a-f0-9]{64})  (.+)$/.exec(line);
    assert.ok(match, `Invalid SHA-256 manifest line: ${line}`);
    return { hash: match[1], path: match[2] };
  });
  assert.deepEqual(rows.map(row => row.path).sort(), [...payload].sort());
  for (const { hash, path } of rows) {
    const bytes = await readFile(new URL(path, copy));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hash, path);
  }
});

test('the compiled copy exports the family integration functions', async () => {
  const compiled = await import('../dist/vendor/usage-log/src/usage-log.js');
  for (const name of ['openUsageLog', 'familyTexts', 'checkUsageSettings', 'usageChoiceTool'])
    assert.equal(typeof compiled[name], 'function', name);
});

for (const name of receivedTests) {
  test(`received ${name} tests run unchanged against the TypeScript copy`, async t => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    try {
      const { stdout, stderr } = await run(process.execPath,
        ['--test', '--test-reporter=tap', fileURLToPath(new URL(`test/${name}.test.mjs`, copy))],
        { cwd: fileURLToPath(root), env, timeout: 120_000, maxBuffer: 4 * 1024 * 1024 });
      for (const line of stdout.split('\n').filter(line => /^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) /.test(line)))
        t.diagnostic(`${name}: ${line.slice(2)}`);
      if (stderr) t.diagnostic(stderr);
    } catch (error) {
      assert.fail(`${name}: ${error.message}\n${error.stdout ?? ''}${error.stderr ?? ''}`);
    }
  });
}
