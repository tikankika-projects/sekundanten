import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileOpenAction, readActions } from '../dist/shell-declarations.js';
import { assertLabelledActions } from './field-labels.mjs';

const native = readActions.find(action => action.tool === 'file_read_sek');
const tools = [{ name: native.tool, inputSchema: native.inputSchema }];
const fixed = fileOpenAction('file:fabricated', true);

for (const mode of [undefined, 'local']) test(`field-label checks reject narrowed local read schemas: ${mode}`, () => {
  assert.throws(() => assertLabelledActions({ mode, actions: [fixed] }, tools), /file_read_sek/);
});

test('field-label checks reject narrowed box operation schemas', () => {
  assert.throws(() => assertLabelledActions({ mode: 'box', actions: [{ ...fixed, kind: 'operation' }] }, tools), /file_read_sek/);
});

test('field-label checks reject narrowed schemas for other box read tools', () => {
  const tool = 'other_read_sek';
  assert.throws(() => assertLabelledActions({ mode: 'box', actions: [{ ...fixed, tool }] },
    [{ ...tools[0], name: tool }]), /other_read_sek/);
});

test('field-label checks admit fixed box file reads and retain native schema equality elsewhere', () => {
  assert.equal(assertLabelledActions({ mode: 'box', actions: [fixed] }, tools), 1);
  for (const mode of ['local', 'box'])
    assert.equal(assertLabelledActions({ mode, actions: [fileOpenAction('file:fabricated')] }, tools), 1);
});
