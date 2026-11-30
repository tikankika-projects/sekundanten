import assert from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { workspaceReadLimit, workspaceReadRef } from '../dist/workspace-read.js';
import { hash, snapshotWithoutCallLog } from './helpers.mjs';
import { logFixture } from './log-fixture.mjs';

// Fabricated one-pixel PNG; the large variant adds a valid uncompressed text chunk before IEND.
function pngChunk(name, data) {
  const type = Buffer.from(name), chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length); type.copy(chunk, 4); data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(Buffer.concat([type, data])), chunk.length - 4);
  return chunk;
}
const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'),
  pngChunk('IHDR', Buffer.from('00000001000000010804000000', 'hex')),
  pngChunk('IDAT', deflateSync(Buffer.from([0, 255, 255]))), pngChunk('IEND', Buffer.alloc(0))]);
function largePng() {
  const chunk = pngChunk('tEXt', Buffer.from('Fabricated\0' + 'x'.repeat(workspaceReadLimit)));
  return Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)]);
}

for (const [name, bytes, encoding] of [
  ['Fabricated.txt', Buffer.from('Fabricated hand-placed text.\r\n'), 'utf-8'],
  ['Fabricated.png', png, 'base64'],
  ['Large.png', largePng(), 'base64'],
]) test(`hand-placed Osorterat material lists and reads without an import: ${name}`, async t => {
  const f = await logFixture(t); assert.equal((await f.initialise()).ok, true);
  const path = join(f.root, 'Osorterat', name);
  await writeFile(path, bytes);
  const before = await snapshotWithoutCallLog(f.root);
  const tree = await f.call('workspace_tree_sek', { under: workspaceReadRef('Osorterat') });
  assert.equal(tree.ok, true); assert.equal(tree.entries.length, 1);
  const entry = tree.entries[0];
  assert.equal(entry.path, `Osorterat/${name}`); assert.equal(entry.size, bytes.length);
  assert.equal(entry.sha256, bytes.length <= workspaceReadLimit ? hash(bytes) : null); assert.equal(entry.scan, undefined);
  const whole = await f.call('file_read_sek', { ref: entry.ref });
  if (bytes.length <= workspaceReadLimit) {
    assert.equal(whole.ok, true); assert.equal(whole.encoding, encoding);
    assert.deepEqual(Buffer.from(whole.content, encoding === 'base64' ? 'base64' : 'utf8'), bytes);
    assert.equal(whole.sha256, hash(bytes)); assert.equal(whole.range, null);
  } else {
    assert.equal(whole.ok, false); assert.equal(whole.code, 'TOO_LARGE');
    assert.equal(whole.effect, 'none'); assert.equal(whole.size, bytes.length);
    const parts = [];
    for (let offset = 0; offset < bytes.length; offset += workspaceReadLimit) {
      const range = { offset, length: Math.min(workspaceReadLimit, bytes.length - offset) };
      const read = await f.call('file_read_sek', { ref: entry.ref, range });
      assert.equal(read.ok, true); assert.equal(read.encoding, encoding);
      assert.deepEqual(read.range, range); assert.equal(read.sha256, null);
      parts.push(Buffer.from(read.content, 'base64'));
    }
    assert.deepEqual(Buffer.concat(parts), bytes);
  }
  await f.server.close();
  assert.deepEqual(await readFile(path), bytes);
  assert.deepEqual(await snapshotWithoutCallLog(f.root), before, 'reads create no import record or change event');
});
