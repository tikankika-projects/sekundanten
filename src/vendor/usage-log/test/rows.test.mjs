import assert from 'node:assert/strict';
import test from 'node:test';
import { createUsageRows, familyTexts, UsageLogError, validateUsageRow } from '../src/usage-log.ts';

const at = '2026-01-15T12:34:56.789Z';
const settings = {
  serviceName: 'Fabricated Service', serviceVersion: '2.0.0-preview+fabricated',
  enabled: true, explicit: true, toolSuffix: 'xx', usageFolderName: 'fabricated-service',
  tools: ['inspect', 'revise'], writingTools: ['revise'], documentKinds: ['draft'],
  clients: ['fabricated-client'], outcomes: ['ok', 'error'], codes: ['OK', 'FAILED'],
  fallbackCode: 'FAILED', stateDirectory: '/srv/fabricated/state', sharing: 'process-safe',
  texts: familyTexts('Fabricated Service'), now: () => Date.parse(at),
};
const facts = { tool: 'inspect', outcome: 'ok', code: 'OK', durationMs: 1.5, resultBytes: 42 };
const edit = { act: 'changed', documentKind: 'draft' };
const baseFields = ['at', 'kind', 'session', 'route', 'client', 'serviceVersion'];
const rows = () => createUsageRows(settings, 'client', 'fabricated-client');
const allRows = () => {
  const session = rows();
  return [session.open(), session.close('closed', 0), session.call(facts), session.edit(edit)];
};
const refuses = row => assert.throws(() => validateUsageRow(settings, row), error => {
  assert.ok(error instanceof UsageLogError);
  assert.equal(error.code, 'USAGE_ROW_INVALID');
  assert.equal(error.message, 'USAGE_ROW_INVALID');
  return true;
});

test('R1: each row kind has exactly its fields and validates', () => {
  const extras = [[], ['end', 'calls'], ['tool', 'outcome', 'code', 'durationMs', 'resultBytes'], ['act', 'documentKind']];
  for (const [index, row] of allRows().entries()) {
    assert.deepEqual(Object.keys(row).sort(), [...baseFields, ...extras[index]].sort());
    assert.equal(validateUsageRow(settings, row), row);
  }
});

test('R2: an extra field is refused for each kind', () => {
  for (const row of allRows()) refuses({ ...row, content: 'fabricated forbidden text' });
});

test('R3: every missing field is refused for each kind', () => {
  for (const row of allRows()) {
    for (const field of Object.keys(row)) {
      const incomplete = { ...row };
      delete incomplete[field];
      refuses(incomplete);
    }
  }
});

test('R4: timestamps require milliseconds and a real UTC date', () => {
  for (const value of ['2026-01-15T12:34:56Z', '2026-02-30T12:34:56.789Z',
    '2026-01-15T12:34:56.789+00:00', 'fabricated', 123]) refuses({ ...rows().open(), at: value });
});

test('R5: edit rows are minute-rounded and seconds are refused', () => {
  assert.equal(rows().edit(edit).at, '2026-01-15T12:34:00.000Z');
  refuses({ ...rows().edit(edit), at });
});

test('R6: writing calls are minute-rounded, reading calls keep seconds', () => {
  const writing = rows().call({ ...facts, tool: 'revise' });
  assert.equal(writing.at, '2026-01-15T12:34:00.000Z');
  refuses({ ...writing, at });
  assert.equal(rows().call(facts).at, at);
});

test('R7: an unlisted tool becomes unknown_tool and raw unlisted tools are refused', () => {
  assert.equal(rows().call({ ...facts, tool: 'unlisted' }).tool, 'unknown_tool');
  refuses({ ...rows().call(facts), tool: 'unlisted' });
});

test('R8: an unlisted code becomes the configured fallbackCode', () => {
  assert.equal(rows().call({ ...facts, code: 'unlisted' }).code, 'FAILED');
  refuses({ ...rows().call(facts), code: 'UNKNOWN' });
});

test('R9: an unlisted document kind becomes unknown', () => {
  assert.equal(rows().edit({ ...edit, documentKind: 'unlisted' }).documentKind, 'unknown');
  refuses({ ...rows().edit(edit), documentKind: 'unlisted' });
});

test('R10: an unlisted client becomes unknown', () => {
  const row = createUsageRows(settings, 'shell', 'unlisted').open();
  assert.equal(row.client, 'unknown');
  assert.equal(row.route, 'shell');
  refuses({ ...row, client: 'unlisted' });
});

test('R11: a session that is not a UUID is refused', () => {
  refuses({ ...rows().open(), session: 'fabricated-not-a-uuid' });
  const row = rows().open();
  refuses({ ...row, session: row.session + '\n' });
});

test('R13: two session row builders have distinct UUIDs', () => {
  const first = rows(), second = rows();
  assert.notEqual(first.id, second.id);
  assert.equal(first.open().session, first.id);
  assert.equal(first.call(facts).session, first.id);
  assert.match(first.id, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
});

test('A7: any call carrying an edit fact is minute-rounded', () => {
  assert.equal(rows().call(facts, [edit]).at, '2026-01-15T12:34:00.000Z');
  assert.equal(rows().call({ ...facts, tool: 'unlisted' }, [edit]).at, '2026-01-15T12:34:00.000Z');
});

test('row builders project exactly the allowed fields from supplied facts', () => {
  const session = rows();
  assert.deepEqual(session.call({ ...facts, content: 'fabricated' }), session.call(facts));
  assert.deepEqual(session.edit({ ...edit, content: 'fabricated' }), session.edit(edit));
});

test('row values refuse bad kinds, closed-list words, counters and routes', () => {
  const session = rows();
  for (const row of [null, [], {}, { ...session.open(), kind: 'unlisted' },
    { ...session.open(), route: 'unlisted' }, { ...session.open(), serviceVersion: 'bad version' },
    { ...session.close('closed', 0), end: 'unlisted' }, { ...session.close('closed', 0), calls: -1 },
    { ...session.close('closed', 0), calls: 0.5 }, { ...session.edit(edit), act: 'unlisted' },
    { ...session.call(facts), outcome: 'unlisted' }, { ...session.call(facts), durationMs: NaN },
    { ...session.call(facts), durationMs: -1 }, { ...session.call(facts), resultBytes: 0.5 },
    { ...session.call(facts), resultBytes: Infinity }]) refuses(row);
});
