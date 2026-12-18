import assert from 'node:assert/strict';
import { fieldLabelEvidence } from './contract-processes/amendment020.mjs';
import { inputPropertyEvidence } from './contract-processes/declaration-schema.mjs';
import { schemaRestricts } from './contract-processes/declared-actions.mjs';

// Approved wording, independent of the production label constructors.
const words = {
  scopeRef: { sv: 'Studiemappens referens', en: 'Study folder reference' },
  componentId: { sv: 'Kursens referens', en: 'Course reference' },
  itemRef: { sv: 'Kursavsnitt', en: 'Course section' },
  scope: { sv: 'Omfattning', en: 'Scope' }, under: { sv: 'Mapp', en: 'Folder' }, depth: { sv: 'Mappdjup', en: 'Folder depth' },
  cursor: { sv: 'Fortsättning', en: 'Continuation' }, limit: { sv: 'Antal poster', en: 'Entry limit' }, ref: { sv: 'Filreferens', en: 'File reference' },
  range: { sv: 'Del av filen', en: 'File range' }, offset: { sv: 'Start i byte', en: 'Byte offset' }, length: { sv: 'Antal byte', en: 'Byte length' },
  id: { sv: 'Metod', en: 'Method' }, releaseIdentity: { sv: 'Metodutgåva', en: 'Method release' },
  operationId: { sv: 'Sparningens id', en: 'Save operation ID' }, title: { sv: 'Rubrik', en: 'Title' }, text: { sv: 'Min text', en: 'My text' },
  course: { sv: 'Kursmapp', en: 'Course folder' }, folder: { sv: 'Mapp i kursen', en: 'Folder inside the course' },
  kind: { sv: 'Mapptyp', en: 'Folder kind' }, name: { sv: 'Mappnamn', en: 'Folder name' },
  stated: { sv: 'Uppgivet författarskap', en: 'Stated authorship' }, sources: { sv: 'Källor', en: 'Sources' }, moreParts: { sv: 'Efterföljande textdelar', en: 'Following text parts' },
  root: { sv: 'Överordnad mapp', en: 'Parent folder' }, location: { sv: 'Studiemapp', en: 'Study folder' }, confirm: { sv: 'Bekräftelse', en: 'Confirmation' },
  workspaceRef: { sv: 'Studiemappens referens', en: 'Study folder reference' }, workspaceId: { sv: 'Studiemappens id', en: 'Study folder ID' },
  target: { sv: 'Sparad text', en: 'Saved text' }, serviceId: { sv: 'Tjänstens id', en: 'Service ID' }, objectId: { sv: 'Textens id', en: 'Text ID' },
  expectedRevision: { sv: 'Senast läst version', en: 'Revision last read' }, changes: { sv: 'Ändringar', en: 'Changes' }, blocks: { sv: 'Textdelar', en: 'Text parts' },
  properties: { sv: 'Textegenskaper', en: 'Text properties' }, set: { sv: 'Egenskaper att ange', en: 'Properties to set' }, unset: { sv: 'Egenskaper att ta bort', en: 'Properties to remove' },
  content: { sv: 'Filinnehåll', en: 'File content' }, mediaType: { sv: 'Filtyp', en: 'File type' }, source: { sv: 'Filens ursprung', en: 'File source' },
  encoding: { sv: 'Kodning', en: 'Encoding' }, note: { sv: 'Anteckning', en: 'Note' },
};
function expectedWord(tool, key, path) {
  const member = pointer(path);
  if (['ai_request_add_sek', 'ai_request_add_workspace_sek'].includes(tool) && member === '/text')
    return { sv: 'Vad vill du ha hjälp med i AI-klienten?', en: 'What would you like help with in the AI client?' };
  if (tool === 'memo_add_sek' && member === '/text') return { sv: 'Min anteckning', en: 'My note' };
  if (['ai_requests_read_sek', 'memos_read_sek', 'workspace_tree_sek'].includes(tool)) {
    if (key === 'scopeRef') return words.scope;
    if (key === 'componentId') return { sv: 'Del', en: 'Part' };
  }
  if (tool === 'material_add_sek' && member === '/name') return { sv: 'Filnamn', en: 'File name' };
  if (tool === 'material_add_sek' && member === '/source/kind') return { sv: 'Typ av ursprung', en: 'Kind of source' };
  if (tool === 'own_work_commit' && member === '/changes/blocks/id') return { sv: 'Textdelens id', en: 'Text part ID' };
  assert.ok(words[key], `Approved label for ${tool}: ${key}`);
  return words[key];
}
const pointer = path => '/' + path.map(key => key.replaceAll('~', '~0').replaceAll('/', '~1')).join('/');
export function expectedFieldLabels(schema, tool) {
  const labels = {};
  // Kit field paths address named object members, not members inside array items.
  function visit(node, path = []) {
    for (const [key, property] of Object.entries(node.properties ?? {})) {
      const segments = [...path, key], field = !path.length && !key.startsWith('/') ? key : pointer(segments);
      labels[field] = expectedWord(tool, key, segments);
      assert.equal(inputPropertyEvidence(schema, segments).status, 'pass', field);
      visit(property, segments);
    }
  }
  visit(schema);
  return labels;
}
export function expectedActionForm(inputSchema, tool) {
  return { inputSchema, fieldLabels: expectedFieldLabels(inputSchema, tool) };
}
export function assertLabelledActions(reply, tools, { mode = reply.mode } = {}) {
  const native = new Map(tools.map(tool => [tool.name, tool]));
  let count = 0;
  function singleLanguage(node, tool, path = []) {
    if (!node || typeof node !== 'object') return;
    assert.equal(Object.hasOwn(node, 'oneOf'), false);
    if (Object.hasOwn(node, 'title')) {
      assert.equal(typeof node.title, 'string'); assert.ok(node.title.trim()); assert.doesNotMatch(node.title, / \/ /);
    }
    if (Object.hasOwn(node, 'description')) {
      assert.equal(typeof node.description, 'string'); assert.ok(node.description.trim()); assert.doesNotMatch(node.description, / \/ /);
    }
    for (const [key, property] of Object.entries(node.properties ?? {})) {
      const segments = [...path, key];
      assert.equal(property.title, expectedWord(tool, key, segments).en, `${tool}: ${pointer(segments)}`);
      singleLanguage(property, tool, segments);
    }
    for (const key of ['items', 'additionalProperties', 'anyOf', 'allOf']) {
      const child = node[key];
      if (Array.isArray(child)) child.forEach(value => singleLanguage(value, tool, path));
      else singleLanguage(child, tool, path);
    }
  }
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (node.tool && node.inputSchema) {
      count++;
      assert.ok(native.has(node.tool), node.tool);
      const fixedBoxRead = mode === 'box' && node.kind === 'read'
        && (['workspace_tree_sek', 'memos_read_sek', 'ai_requests_read_sek', 'service_course_read_sek'].includes(node.tool)
          || node.tool === 'file_read_sek' && node.args?.ref !== undefined);
      if (fixedBoxRead)
        assert.equal(schemaRestricts(node.inputSchema, native.get(node.tool).inputSchema, reply.declareAmendment ?? '0.0.45'), true, node.tool);
      else assert.deepEqual(node.inputSchema, native.get(node.tool).inputSchema, node.tool);
      assert.deepEqual(node.fieldLabels, expectedFieldLabels(node.inputSchema, node.tool), node.tool);
      singleLanguage(node.inputSchema, node.tool);
      for (const labels of [Object.values(node.fieldLabels), ...Object.values(node.fieldValueLabels ?? {}).map(Object.values)])
        for (const label of labels) for (const language of ['sv', 'en']) {
          assert.equal(typeof label[language], 'string'); assert.ok(label[language].trim()); assert.doesNotMatch(label[language], / \/ /);
        }
      for (const language of ['sv', 'en']) {
        const evidence = fieldLabelEvidence(node, { declareAmendment: '0.0.42', language, personLanguage: language });
        assert.deepEqual(evidence.faults, [], node.tool);
        for (const [key, field] of Object.entries(evidence.fields)) assert.equal(field.label, node.fieldLabels[key][language]);
      }
    }
    for (const value of Object.values(node)) visit(value);
  }
  visit(reply);
  assert.ok(count > 0, 'At least one offered action is checked');
  return count;
}
