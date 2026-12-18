import assert from 'node:assert/strict';
import { test } from 'node:test';
import Ajv from 'ajv';
import { z } from 'zod';
import { actionForm, form } from '../dist/input-labels.js';
import { actionFieldLabel } from './contract-processes/amendment024.mjs';
import { inputPropertyEvidence } from './contract-processes/declaration-schema.mjs';

test('field labels use literal top-level keys and canonical escaped member pointers', () => {
  const schema = z.strictObject({ 'file/~': z.strictObject({ '/line~': z.string(), offset: z.number() }), '/literal~': z.string() });
  const file = { sv: 'Fil', en: 'File' }, line = { sv: 'Rad', en: 'Line' }, literal = { sv: 'Värde', en: 'Value' };
  const declared = actionForm(schema, { '/file~1~0': file, '/file~1~0/~1line~0': line, '/~1literal~0': literal });
  assert.deepEqual(declared.fieldLabels, {
    'file/~': file, '/file~1~0/~1line~0': line, '/file~1~0/offset': { sv: 'Start i byte', en: 'Byte offset' }, '/~1literal~0': literal,
  });
  assert.equal(declared.inputSchema.properties['file/~'].title, 'File');
  assert.equal(declared.inputSchema.properties['file/~'].properties['/line~'].title, 'Line');
  assert.equal(declared.inputSchema.properties['/literal~'].title, 'Value');
  for (const [path, expected] of [[['file/~'], file], [['file/~', '/line~'], line], [['/literal~'], literal]]) {
    assert.equal(inputPropertyEvidence(declared.inputSchema, path).status, 'pass');
    for (const language of ['sv', 'en']) assert.deepEqual(actionFieldLabel(declared, language, path), expected);
  }
  const validate = new Ajv().compile(declared.inputSchema);
  assert.equal(validate({ 'file/~': { '/line~': 'Fabricated', offset: 1 }, '/literal~': 'Example' }), true);
  assert.equal(validate({ 'file/~': { '/line~': 'Fabricated', offset: 'wrong type' }, '/literal~': 'Example' }), false);
});

test('canonical overrides apply only at their member path, including inside array items', () => {
  const schema = z.strictObject({ name: z.string(), source: z.strictObject({ name: z.string() }),
    changes: z.strictObject({ id: z.string(), blocks: z.array(z.strictObject({ id: z.string() })) }) });
  const file = { sv: 'Filnamn', en: 'File name' }, part = { sv: 'Textdelens id', en: 'Text part ID' };
  const labels = { '/name': file, '/changes/blocks/id': part };
  const declared = actionForm(schema, labels);
  assert.deepEqual(declared.fieldLabels.name, file);
  assert.deepEqual(declared.fieldLabels['/source/name'], { sv: 'Mappnamn', en: 'Folder name' });
  assert.deepEqual(declared.fieldLabels['/changes/id'], { sv: 'Metod', en: 'Method' });
  assert.equal(declared.inputSchema.properties.name.title, 'File name');
  assert.equal(declared.inputSchema.properties.source.properties.name.title, 'Folder name');
  assert.equal(declared.inputSchema.properties.changes.properties.id.title, 'Method');
  assert.equal(declared.inputSchema.properties.changes.properties.blocks.items.properties.id.title, 'Text part ID');
});

test('bare override keys do not relabel top-level or nested members', () => {
  const schema = z.strictObject({ name: z.string(), source: z.strictObject({ name: z.string() }) });
  const declared = form(schema, { name: { sv: 'Filnamn', en: 'File name' } });
  assert.equal(declared.properties.name.title, 'Folder name');
  assert.equal(declared.properties.source.properties.name.title, 'Folder name');
});
