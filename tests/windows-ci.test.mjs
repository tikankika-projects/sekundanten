import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join, posix, resolve } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { rows as readRows, temporaryDirectory } from './helpers.mjs';

async function payloadFiles(path) {
  if (!(await stat(path)).isDirectory()) return [path];
  return (await Promise.all((await readdir(path)).map(name => payloadFiles(posix.join(path, name))))).flat();
}

async function codeFiles(directory) {
  return (await Promise.all((await readdir(directory, { withFileTypes: true })).map(entry => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? codeFiles(path) : /\.(?:[cm]?js|ts|ps1)$/.test(entry.name) ? [path] : [];
  }))).flat();
}

test('spawned PowerShell scripts use module-independent ACL operations', async () => {
  const forbidden = [];
  for (const directory of ['src', 'tools', 'tests']) for (const file of await codeFiles(directory)) {
    const lines = (await readFile(file, 'utf8')).split('\n');
    lines.forEach((line, index) => {
      if (/\b(?:Get|Set)-Acl\b/i.test(line)) forbidden.push(`${file}:${index + 1}`);
    });
  }
  assert.deepEqual(forbidden, [], 'Code must use the .NET file ACL API without module autoloading');
});

test('Node preload flags use file URL expressions', async () => {
  const forbidden = [];
  const unsafe = line => /--(?:import|experimental-loader)\b/.test(line) &&
    (!/(?:pathToFileURL\s*\(|new\s+URL\s*\()/.test(line) || !/\.href\b/.test(line) || /\.href\s*[.\[(]/.test(line));
  const mutations = [
    '`--import=${p}`', 'NODE_OPTIONS:`--import ${p}`', "'--import '+p", "['--import', pathToFileURL(p).href.slice(8)]",
    "['--experimental-loader', p]",
  ];
  for (const mutation of mutations) assert.equal(unsafe(mutation), true, mutation);
  for (const safe of ["['--import', pathToFileURL(p).href]", "['--experimental-loader', new URL('./loader.mjs', import.meta.url).href]"])
    assert.equal(unsafe(safe), false, safe);
  const self = join('tests', 'windows-ci.test.mjs');
  const ownLines = (await readFile(self, 'utf8')).split('\n');
  const first = ownLines.findIndex(line => line.startsWith("test('Node preload flags use file URL expressions'"));
  const last = ownLines.findIndex((line, index) => index > first && line.startsWith('const repositoryPath'));
  assert.ok(first >= 0 && last > first, 'The static check has a bounded self-exclusion');
  const files = ['package.json', ...(await readdir('.github/workflows')).filter(name => name.endsWith('.yml')).map(name => join('.github/workflows', name)),
    ...(await Promise.all(['src', 'tools', 'tests'].map(codeFiles))).flat()];
  for (const file of files) {
    const lines = (await readFile(file, 'utf8')).split('\n');
    lines.forEach((line, index) => {
      if (file === self && index >= first && index < last) return;
      if (unsafe(line)) forbidden.push(`${file}:${index + 1}`);
    });
  }
  assert.deepEqual(forbidden, [], 'Node preload and loader flags must retain complete file URLs, including environment options');
});

const repositoryPath = path => path.replaceAll('\\', '/');
function payloadRules(attributes, file) {
  file = repositoryPath(file);
  return attributes.split(/\r?\n/).filter(line => !line.startsWith('#') && line.trim()).filter(line => {
    const pattern = line.split(' ')[0];
    return posix.matchesGlob(pattern.includes('/') ? file : posix.basename(file), pattern);
  });
}

test('payload attributes match repository and Windows paths with either checkout line ending', () => {
  for (const ending of ['\n', '\r\n']) for (const file of ['methodology/becoming/becoming.md', 'methodology\\becoming\\becoming.md']) {
    const attributes = ['* text=auto', 'methodology/** -text', ''].join(ending);
    assert.ok(payloadRules(attributes, file).some(line => / -text$/.test(line)));
  }
});

test('Windows job covers main, the declared Node floor, the full suite and the minimum runtime', async () => {
  const workflow = parse(await readFile('.github/workflows/windows.yml', 'utf8'));
  assert.deepEqual(workflow.on.pull_request.branches, ['main']);
  assert.deepEqual(workflow.on.push.branches, ['main']);
  assert.ok(Object.hasOwn(workflow.on, 'workflow_dispatch'));
  assert.deepEqual(workflow.on.workflow_dispatch.inputs.node,
    { description: 'Node matrix entry', type: 'choice', required: false, default: 'both', options: ['both', 'floor', '24.x'] });
  assert.deepEqual(workflow.on.workflow_dispatch.inputs.tests,
    { description: 'Space-separated test files; empty runs the full suite', type: 'string', required: false, default: '' });
  for (const [name, job] of Object.entries(workflow.jobs)) {
    assert.equal(job['runs-on'], 'windows-latest');
    assert.equal(job['timeout-minutes'], name === 'windows' ? 120 : 40);
    assert.match(job.name, /^Windows Server \/ /);
    assert.ok(job.steps.some(step => step.uses?.startsWith('actions/checkout@') && step.with?.['persist-credentials'] === false));
    assert.ok(job.steps.some(step => step.uses?.startsWith('actions/setup-node@') && step.with.cache === 'npm'));
    for (const step of job.steps.filter(step => step.uses)) assert.match(step.uses, /@[a-f0-9]{40}$/);
    assert.ok(job.steps.some(step => step.run?.includes('tools/node-floor.mjs')));
    assert.ok(job.steps.some(step => step.run === 'npm ci --ignore-scripts'));
    const lineEndings = job.steps.find(step => step.run?.includes('git ls-files --eol --'));
    assert.ok(lineEndings);
    const checked = lineEndings.run.match(/git ls-files --eol -- (.+)/)[1].split(' ');
    const attributes = await readFile('.gitattributes', 'utf8');
    for (const line of attributes.split(/\r?\n/).filter(line => / -text$/.test(line)))
      assert.ok(checked.includes(line.split(' ')[0].replace('/**', '')), 'Missing byte-preserved payload');
    const files = new Set((await Promise.all(checked.map(payloadFiles))).flat().map(repositoryPath));
    for (const file of ['LICENSE', 'vendor/init-basis/NOTICE', '.gitattributes', '.gitignore', '.pii-allowlist']) {
      assert.ok(checked.includes(file), `Missing LF checkout input: ${file}`);
      assert.ok(files.has(file), `Missing LF file: ${file}`);
      assert.ok(attributes.split(/\r?\n/).includes(`${file} text eol=lf`), `Missing explicit LF rule: ${file}`);
    }
    for (const file of files) {
      const matching = payloadRules(attributes, file);
      assert.ok(matching.some(line => /(?: -text| eol=lf)$/.test(line)), `Unprotected line endings: ${file}`);
    }
    const declarations = ['method-manifest.json', 'experiment-manifest.json', 'reviewing-text-experiment-manifest.json',
      'workspace-init-experiment-manifest.json', 'examples/delivery-fixture/manifest.json'];
    for (const declaration of declarations) {
      assert.ok(files.has(declaration), `Missing hashed declaration: ${declaration}`);
      const manifest = JSON.parse(await readFile(declaration, 'utf8'));
      for (const text of manifest.texts)
        assert.ok(files.has(posix.join(posix.dirname(declaration), text.path)), `Missing hashed text: ${text.path}`);
    }
    const layout = JSON.parse(await readFile('workspace-layout.json', 'utf8'));
    for (const file of layout.layout.files) assert.ok(files.has(file.source), `Missing template source: ${file.source}`);
    const source = await readFile('vendor/init-basis/SOURCE.md', 'utf8');
    const payloads = [...source.matchAll(/^\| `([^`]+)` \| `[a-f0-9]{64}` \|$/gm)];
    assert.equal(payloads.length, 9);
    for (const [, path] of payloads) assert.ok(files.has(`vendor/init-basis/${path}`), `Missing basis payload: ${path}`);
  }
  const full = workflow.jobs.windows;
  assert.equal(full.name, 'Windows Server / Node ${{ matrix.node }} / part ${{ matrix.part }}');
  assert.equal(full.strategy.matrix.part, "${{ fromJSON(github.event_name == 'workflow_dispatch' && inputs.tests != '' && '[1]' || '[1,2,3]') }}");
  assert.equal(full.steps.find(step => step.uses?.startsWith('actions/upload-artifact@')).with.name,
    'windows-node-${{ matrix.node }}-part-${{ matrix.part }}');
  const selection = '${{ fromJSON(inputs.node == \'floor\' && \'["floor"]\' || inputs.node == \'24.x\' && \'["24.x"]\' || \'["floor","24.x"]\') }}';
  assert.equal(full.strategy.matrix.node, '${{ fromJSON(github.event_name == \'workflow_dispatch\' && (inputs.node == \'floor\' && \'["floor"]\' || inputs.node == \'24.x\' && \'["24.x"]\' || \'["floor","24.x"]\') || \'["24.x"]\') }}');
  assert.equal(Object.hasOwn(workflow.on.workflow_dispatch.inputs, 'runner'), false);
  assert.equal(workflow.jobs['windows-node-lock-probe'].if, "github.event_name == 'workflow_dispatch' && inputs.tests == ''");
  assert.equal(workflow.jobs['windows-node-lock-probe'].strategy.matrix.node, selection);
  assert.ok(full.steps.some(step => step.run === 'npx tsc --noEmit'));
  const runTests = full.steps.find(step => step.run?.includes('npm test --'));
  assert.equal(runTests.shell, 'pwsh');
  assert.equal(runTests.env.SEK_TEST_TIME_FACTOR, '3');
  assert.equal(runTests.env.SEK_REQUIRE_PYTHON, '1');
  assert.equal(full.steps.find(step => step.run === 'npm run test:basis').env.SEK_REQUIRE_PYTHON, '1');
  for (const job of Object.values(workflow.jobs)) {
    assert.equal(job.env?.SEK_TEST_TIME_FACTOR, undefined);
    for (const step of job.steps) if (step.env?.SEK_TEST_TIME_FACTOR !== undefined) {
      assert.ok(step === runTests || step.run === 'npm run test:basis');
      assert.equal(step.env.SEK_TEST_TIME_FACTOR, '3');
    }
  }
  assert.equal(runTests.env.SEK_TEST_FILES, '${{ inputs.tests }}');
  assert.equal(runTests.env.SEK_TEST_RESULTS_FILE, 'windows-tests.jsonl');
  assert.equal(runTests.run.match(/--test-reporter=\.\/tools\/test-results\.mjs --test-reporter-destination=stdout/g)?.length, 2);
  assert.ok(!runTests.run.includes('--test-reporter-destination=windows-tests.jsonl'));
  assert.ok(runTests.run.includes('$env:SEK_TEST_SHARD = \"${{ matrix.part }}/3\"'));
  assert.ok(!runTests.run.replace('$env:SEK_TEST_SHARD = "${{ matrix.part }}/3"', '').includes('${{'));
  assert.ok(runTests.run.includes('$files = [string]$env:SEK_TEST_FILES') && !/\$env:SEK_TEST_FILES\s+-(?:eq|ne)\s+''/.test(runTests.run));
  assert.ok(runTests.run.includes("if ($files -eq '') {"));
  assert.ok(runTests.run.includes("if ($files -ne '' -and [string]::IsNullOrWhiteSpace($files)) {\n  throw 'Choose existing test files below tests.'\n}"));
  assert.match(runTests.run, /node --test --test-timeout=120000 .*@testFiles/);
  assert.match(runTests.run, /npm test -- --test-timeout=120000 /);
  assert.match(runTests.run, /Test-Path -LiteralPath \$file -PathType Leaf/);
  assert.match(runTests.run, /if \(\$LASTEXITCODE -ne 0\) \{ exit \$LASTEXITCODE \}/);
  const filePattern = new RegExp(runTests.run.match(/-notmatch '([^']+)'/)[1]);
  for (const file of (await readdir('tests')).filter(name => name.endsWith('.test.mjs')))
    assert.ok(filePattern.test('tests/' + file));
  for (const file of ['--test-skip-pattern=.*', 'tests/../probe.test.mjs', 'tests/probe.test.mjs;exit', 'tools/probe.mjs', '$(Get-Content secret)'])
    assert.equal(filePattern.test(file), false);
  assert.ok(full.steps.some(step => step.uses?.startsWith('actions/upload-artifact@') && step.if === 'always()'));
  assert.ok(full.steps.some(step => step.run === 'npm run test:basis'));
  assert.equal(full.steps.find(step => step.run === 'npm run test:basis').if,
    "matrix.part == 1 && (github.event_name != 'workflow_dispatch' || inputs.tests == '')");
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.ok(!JSON.stringify(workflow).includes('secrets.'));
  const files = await readFile('tools/run-tests.mjs', 'utf8');
  assert.match(files, /readdir\('tests'\)/);
  assert.match(files, /endsWith\('\.test\.mjs'\)/);
  assert.ok(workflow.jobs['minimum-runtime-smoke'].steps.some(step => step.run === 'node tools/stdio-smoke.mjs'));
});

test('native JSON reporter preserves a failing exit and lists every nested and top-level skip', async t => {
  const root = await temporaryDirectory(t, 'sek-ci-results-'), probe = join(root, 'probe.mjs');
  await writeFile(probe, `import { test } from 'node:test';
test('Fabricated group', async t => {
  await t.test('Fabricated skipped child', { skip: 'Fabricated reason' }, () => {});
  await t.test('Fabricated passing child', () => {});
});
test('Fabricated skipped top', { skip: true }, () => {});
test('Fabricated failure', () => { throw new Error('Fabricated refusal'); });
process.stderr.write('Fabricated child stderr\\n');
`);
  const results = join(root, 'results.jsonl'), summary = join(root, 'summary.md');
  const env = { ...process.env, SEK_TEST_RESULTS_FILE: results }; delete env.NODE_TEST_CONTEXT; delete env.SEK_TEST_FILE;
  const reported = spawnSync(process.execPath, ['--test', '--test-reporter=' + pathToFileURL(resolve('tools/test-results.mjs')).href,
    '--test-reporter-destination=stdout', probe], { encoding: 'utf8', env });
  assert.equal(reported.status, 1, reported.stderr);
  const events = await readRows(results);
  assert.ok(events.some(event => event.type === 'test:stderr' && event.data.message.includes('Fabricated child stderr')));
  const summarised = spawnSync(process.execPath, ['tools/summarise-tests.mjs', results, summary],
    { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: join(root, 'github-summary.md') } });
  assert.equal(summarised.status, 0, summarised.stdout + summarised.stderr);
  const text = await readFile(summary, 'utf8');
  assert.match(text, /failed: 1; skipped: 2/);
  for (const name of ['Fabricated skipped child', 'Fabricated skipped top', 'Fabricated reason']) assert.ok(text.includes(name));
  assert.equal(await readFile(join(root, 'github-summary.md'), 'utf8'), text);
  const absent = spawnSync(process.execPath, ['tools/summarise-tests.mjs', join(root, 'absent'), summary],
    { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: join(root, 'missing-github-summary.md') } });
  assert.equal(absent.status, 1);
  assert.match(await readFile(summary, 'utf8'), /Test results are incomplete/);
});
