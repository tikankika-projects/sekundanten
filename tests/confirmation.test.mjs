import assert from 'node:assert/strict';
import { test } from 'node:test';
import { McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { Confirmation, withHostConfirmationFallback } from '../dist/confirmation.js';

test('confirmation passes bounded SDK options and the tool abort signal without a checkbox default', async () => {
  const controller = new AbortController();
  const confirmation = new Confirmation(controller.signal);
  let supplied;
  const ask = confirmation.asker(async (params, options) => {
    supplied = { params, options };
    return { action: 'accept', content: { confirm: true } };
  });
  assert.equal(await ask('Fabricated question', 'Yes'), 'accept');
  assert.deepEqual(supplied.options, { signal: controller.signal, timeout: 300000, maxTotalTimeout: 300000, resetTimeoutOnProgress: false });
  assert.deepEqual(supplied.params.requestedSchema, { type: 'object', properties: { confirm: { type: 'boolean', title: 'Yes' } }, required: ['confirm'] });
  for (const response of [{ action: 'accept', content: { confirm: false } }, { action: 'decline' }, { action: 'cancel' }]) {
    assert.equal(await confirmation.asker(async () => response)('Question', 'Yes'), 'cancel');
  }
});

test('every unanswered host outcome uses the token path without converting it to decline', async () => {
  const fixtureValue = 'fabricated-token';
  for (const error of [new Error('Fabricated host failure'), new McpError(ErrorCode.RequestTimeout, 'Request timed out')]) {
    const confirmation = new Confirmation(new AbortController().signal);
    const ask = confirmation.asker(async () => { throw error; });
    let runs = 0;
    const reply = await withHostConfirmationFallback(async host => {
      runs++;
      if (host) return { ok: false, code: await host('Question', 'Yes') };
      return { ok: false, code: 'NEEDS_CONFIRMATION', confirmation: { token: fixtureValue } };
    }, ask);
    assert.equal(runs, 2); assert.equal(reply.code, 'NEEDS_CONFIRMATION');
    assert.equal(reply.confirmation.token, fixtureValue);
  }
});

test('aborted confirmation cannot accept a late true even from a host that ignores cancellation', async () => {
  const controller = new AbortController(), confirmation = new Confirmation(controller.signal);
  let accept;
  const pending = confirmation.asker(async () => new Promise(resolve => { accept = resolve; }))('Question', 'Yes');
  controller.abort(); accept({ action: 'accept', content: { confirm: true } });
  assert.equal(await pending, 'cancel');
});
