import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { destinationMatches } from './filesystem-destination.mjs';
import { temporaryDirectory } from './helpers.mjs';

test('fault destinations require both the selected leaf and the expected parent', async t => {
  const root = await temporaryDirectory(t, 'sek-destination-'), other = join(root, 'other'), destination = join(root, 'Fabricated.txt');
  await mkdir(other);
  assert.equal(await destinationMatches(destination, destination), true);
  assert.equal(await destinationMatches(join(other, 'Fabricated.txt'), destination), false);
  assert.equal(await destinationMatches(join(root, 'Different.txt'), destination), false);
  if (process.platform !== 'linux') return;
  const parent = await open(root, constants.O_RDONLY | constants.O_DIRECTORY), unrelated = await open(other, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    assert.equal(await destinationMatches(`/proc/self/fd/${parent.fd}/Fabricated.txt`, destination), true);
    assert.equal(await destinationMatches(`/proc/self/fd/${unrelated.fd}/Fabricated.txt`, destination), false);
    assert.equal(await destinationMatches(`/proc/self/fd/${parent.fd}/Different.txt`, destination), false);
  } finally { await parent.close(); await unrelated.close(); }
});
