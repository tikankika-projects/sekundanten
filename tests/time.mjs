/** Scale test-only wall-clock allowances; production limits and simulated clocks stay authored. */
export function testTime(milliseconds, factor = process.env.SEK_TEST_TIME_FACTOR) {
  const multiplier = factor === undefined ? 1 : Number(factor);
  if (String(factor).trim() === '' || !Number.isFinite(multiplier) || multiplier < 1 || multiplier > 10)
    throw new Error('SEK_TEST_TIME_FACTOR must be a finite number from 1 to 10.');
  return Math.ceil(milliseconds * multiplier);
}
