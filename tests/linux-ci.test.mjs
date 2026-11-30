import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parse } from 'yaml';

test('Linux job checks the full suite with pinned actions and read-only permissions', async () => {
  const workflow = parse(await readFile('.github/workflows/linux.yml', 'utf8'));
  const windows = parse(await readFile('.github/workflows/windows.yml', 'utf8'));
  assert.deepEqual(workflow.on.push.branches, ['main']);
  assert.deepEqual(workflow.on.pull_request.branches, ['main']);
  assert.equal(Object.hasOwn(workflow.on, 'workflow_dispatch'), Object.hasOwn(windows.on, 'workflow_dispatch'));
  assert.deepEqual(Object.keys(workflow.on).sort(), Object.keys(windows.on).sort());
  assert.deepEqual(workflow.on.workflow_dispatch.inputs.tests, windows.on.workflow_dispatch.inputs.tests);
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.ok(!JSON.stringify(workflow).includes('secrets.'));
  assert.equal(Object.keys(workflow.jobs).length, 1);
  const job = workflow.jobs.linux;
  assert.equal(job['runs-on'], 'ubuntu-latest');
  assert.equal(job['timeout-minutes'], 20);
  assert.ok(!job.permissions || JSON.stringify(job.permissions) === JSON.stringify(workflow.permissions));
  for (const step of job.steps.filter(step => step.uses)) assert.match(step.uses, /@[a-f0-9]{40}$/);
  assert.ok(job.steps.some(step => step.uses?.startsWith('actions/checkout@') && step.with?.['persist-credentials'] === false));
  assert.ok(job.steps.some(step => step.uses?.startsWith('actions/setup-node@') &&
    step.with?.['node-version'] === '24.x' && step.with.cache === 'npm'));
  assert.deepEqual(job.steps.filter(step => step.run).slice(0, 2).map(step => step.run), ['npm ci --ignore-scripts', 'npm run build']);
  const selected = job.steps.find(step => step.env?.SEK_TEST_FILES);
  assert.ok(selected);
  assert.equal(selected.shell, 'bash');
  assert.equal(selected.env.SEK_TEST_FILES, '${{ inputs.tests }}');
  assert.ok(selected.run.includes('npm run check'));
  assert.ok(selected.run.includes('^tests/[A-Za-z0-9][A-Za-z0-9._-]*\\.test\\.mjs$'));
  assert.ok(selected.run.includes('-f "$file"'));
  assert.ok(selected.run.includes('exit 1'));
  assert.ok(selected.run.includes('node --test --test-timeout=120000 "${testFiles[@]}"'));
});
