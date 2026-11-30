import assert from 'node:assert/strict';
import { test } from 'node:test';
import { logFixture } from './log-fixture.mjs';
import { loggedToolUse } from '../dist/person-texts.js';

test('setup, start and describe explain tool use and times, file names and no written content', async t => {
  const f = await logFixture(t); const setup = await f.initialise();
  const start = await f.call('sekundanten_start');
  const describe = await f.describe();
  assert.equal(start.loggingNotice.sv.split('. ')[0], 'I studiemappens _system/logs loggar Sekundanten vilka verktyg som används och när');
  assert.equal(start.loggingNotice.en.split('. ')[0], 'In the study folder’s _system/logs, Sekundanten logs which tools are used and when');
  for (const texts of [setup.loggingNotice, start.loggingNotice, describe.dataLocationText]) {
    assert.ok(texts.sv.includes(loggedToolUse.sv)); assert.ok(texts.en.includes(loggedToolUse.en));
    assert.match(texts.sv, /filnamn/); assert.match(texts.en, /file names/);
    assert.match(texts.sv, /aldrig.*(?:det du skriver|text)/);
    assert.match(texts.en, /never.*(?:what you write|text)/);
    assert.doesNotMatch(texts.sv, /Allt du gör/); assert.doesNotMatch(texts.en, /Everything you do/);
  }
  for (const text of Object.values(start.loggingNotice)) assert.equal(text.split('. ').length, 4);
  for (const text of Object.values(describe.dataLocationText)) assert.ok(text.length <= 1400);
});
