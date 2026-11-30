import assert from 'node:assert/strict';
import { appendFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseRows, rows, temporaryDirectory } from './helpers.mjs';

test('waiting text and byte rows ignore only an unterminated final segment', () => {
  for (const input of [text => text, text => Buffer.from(text)]) {
    for (const tail of ['{"row":', '{"row":2}']) {
      const text = '{"row":1}\n' + tail;
      assert.deepEqual(parseRows(input(text), { completeLinesOnly: true }), [{ row: 1 }]);
    }
    assert.throws(() => parseRows(input('{"row":1}\n{"row":')), SyntaxError);
    assert.deepEqual(parseRows(input('{"row":1}\n{"row":2}\n'), { completeLinesOnly: true }), [{ row: 1 }, { row: 2 }]);
    assert.deepEqual(parseRows(input('{"row":1}\n{"row":2}')), [{ row: 1 }, { row: 2 }]);
    for (const text of ['', '{"row":', '{"row":1}']) assert.deepEqual(parseRows(input(text), { completeLinesOnly: true }), []);
    for (const text of ['{"row":1}\n{"row":\n', '{"row":1}\n{"row":\n{"row":', '\n{"row":']) {
      assert.throws(() => parseRows(input(text), { completeLinesOnly: true }), SyntaxError);
    }
  }
});

test('waiting rows ignore an unfinished last line until its newline arrives', async t => {
  const path = join(await temporaryDirectory(t, 'sek-rows-'), 'fabricated.jsonl');
  await writeFile(path, '{"row":1}\n{"row":');
  assert.deepEqual(await rows(path, { completeLinesOnly: true }), [{ row: 1 }]);
  await assert.rejects(rows(path), SyntaxError);
  await appendFile(path, '2}');
  assert.deepEqual(await rows(path, { completeLinesOnly: true }), [{ row: 1 }]);
  await appendFile(path, '\n');
  assert.deepEqual(await rows(path, { completeLinesOnly: true }), [{ row: 1 }, { row: 2 }]);
  assert.deepEqual(await rows(path), [{ row: 1 }, { row: 2 }]);
});

test('waiting rows return no rows before the first newline', async t => {
  const path = join(await temporaryDirectory(t, 'sek-rows-'), 'fabricated.jsonl');
  for (const text of ['', '{"row":', '{"row":1}']) {
    await writeFile(path, text);
    assert.deepEqual(await rows(path, { completeLinesOnly: true }), []);
  }
});

test('waiting rows still reject a malformed complete line', async t => {
  const path = join(await temporaryDirectory(t, 'sek-rows-'), 'fabricated.jsonl');
  for (const text of ['{"row":1}\n{"row":\n', '{"row":1}\n{"row":\n{"row":']) {
    await writeFile(path, text);
    await assert.rejects(rows(path, { completeLinesOnly: true }), SyntaxError);
  }
});
