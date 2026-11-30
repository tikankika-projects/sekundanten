import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { logFixture } from './log-fixture.mjs';

test('set-up wording orders workspace then context requiring a workspace without forcing context', async t => {
  const manifest = JSON.parse(await readFile('method-manifest.json', 'utf8'));
  assert.match(manifest.surfaces.instructions, /^At the start, when no workspace is connected, the first step is init_workspace_sek\./);
  assert.match(manifest.surfaces.instructions, /next step is init_context_sek; she may decline it/);
  const f = await logFixture(t);
  const start = await f.call('sekundanten_start');
  assert.match(start.instructions, /first step is init_workspace_sek/);
  assert.match(start.instructions, /next step is init_context_sek; the person may decline it/);
  assert.equal((await f.call('method_read_sek', { id: 'part', releaseIdentity: start.releaseIdentity })).code, 'NOT_INITIALISED');
  const made = await f.initialise(); assert.equal(made.ok, true);
  assert.match(made.instructions, /next step is init_context_sek; the person may decline it/);
  const bound = await f.call('sekundanten_start');
  assert.match(bound.instructions, /next step is init_context_sek; the person may decline it/);
  const request = { workspaceRef: made.workspace.ref, operationId: randomUUID() };
  const proposed = await f.call('init_context_sek', request);
  assert.equal(proposed.code, 'NEEDS_CONFIRMATION');
  assert.deepEqual(proposed.created, []); // She may leave the proposal unanswered; methods still work.
  assert.equal((await f.call('method_read_sek', { id: 'part', releaseIdentity: start.releaseIdentity })).ok, true);
});

test('start and Min riktning descriptions state the current limits and retain the guide', async t => {
  const f = await logFixture(t);
  const tools = (await f.sdk.listTools()).tools;
  for (const name of ['sekundanten_start', 'init_context_sek']) {
    const description = tools.find(tool => tool.name === name).description;
    assert.match(description, /no repetition schedule or dedicated practice-attempt tool/);
    assert.match(description, /Min riktning remains a draft/);
    assert.match(description, /cannot save later changes into its two starting documents/);
  }
  const context = tools.find(tool => tool.name === 'init_context_sek').description;
  assert.deepEqual([context.includes('the first draft of their manifest,'), /\bmanifesto\b/i.test(context)], [true, false]);
  assert.match(context, /setting-direction guide/);
  assert.match(context, /no approval is recorded/);
  assert.match(context, /chosen text can still be saved elsewhere/);
});
