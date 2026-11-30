import assert from 'node:assert/strict';
import { test } from 'node:test';
import { testTime } from './time.mjs';

test('time allowances default to one and scale by finite factors from one to ten', () => {
  assert.equal(testTime(250), 250 * Number(process.env.SEK_TEST_TIME_FACTOR ?? 1));
  for (const factor of ['1', '3', '1.5', '10']) assert.equal(testTime(250, factor), 250 * Number(factor));
  assert.equal(testTime(1, '1.1'), 2, 'Round fractional milliseconds up to a usable allowance');
  for (const factor of ['', ' ', '0', '0.9', '10.1', 'NaN', 'Infinity', 'three'])
    assert.throws(() => testTime(250, factor), /SEK_TEST_TIME_FACTOR must be a finite number from 1 to 10/);
});
