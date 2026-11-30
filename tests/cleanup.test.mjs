import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanupAfterTest } from './helpers.mjs';

test('test clean-up closes every connection before removing files, regardless of registration order', async () => {
  const hooks = [], steps = [];
  const context = { after: hook => hooks.push(hook) };
  cleanupAfterTest(context, () => steps.push('first files'));
  cleanupAfterTest(context, async () => { await Promise.resolve(); steps.push('first close'); }, 'close');
  cleanupAfterTest(context, () => steps.push('second files'));
  cleanupAfterTest(context, () => steps.push('second close'), 'close');
  assert.equal(hooks.length, 1);
  await hooks[0]();
  assert.deepEqual(steps, ['first close', 'second close', 'first files', 'second files']);
});

test('test clean-up attempts every step and reports failures from both phases', async () => {
  const hooks = [], steps = [], diagnostics = [];
  const context = { after: hook => hooks.push(hook), diagnostic: message => diagnostics.push(message) };
  const closeError = new Error('Fabricated close failure'), removeError = Object.assign(new Error('Fabricated removal failure with a private path'), { code: 'EPERM' });
  cleanupAfterTest(context, () => { steps.push('failed removal'); throw removeError; });
  cleanupAfterTest(context, async () => { steps.push('failed close'); throw closeError; }, 'close');
  cleanupAfterTest(context, () => steps.push('remaining close'), 'close');
  cleanupAfterTest(context, () => steps.push('remaining removal'));
  await assert.rejects(hooks[0](), error => {
    assert.ok(error instanceof AggregateError);
    assert.equal(error.errors.length, 2);
    assert.equal(error.errors[0], closeError);
    assert.equal(error.errors[1].code, removeError.code);
    assert.equal(error.errors[1].message, 'Test fixture clean-up failed (EPERM).');
    return true;
  });
  assert.deepEqual(steps, ['failed close', 'remaining close', 'failed removal', 'remaining removal']);
  assert.deepEqual(diagnostics, ['Test fixture clean-up failed (EPERM).']);
});
