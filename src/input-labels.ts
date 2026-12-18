import { z } from 'zod';

export type PersonLabel = { sv: string; en: string };
export type FieldLabels = Record<string, PersonLabel>;

/** Authored person wording; schemas use the English wording as their string title. */
export const inputLabels: FieldLabels = {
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
export const ownWorkInputLabels = { '/changes/blocks/id': { sv: 'Textdelens id', en: 'Text part ID' } };
export const materialInputLabels = { '/name': { sv: 'Filnamn', en: 'File name' }, '/source/kind': { sv: 'Typ av ursprung', en: 'Kind of source' } };
export const statedValueLabels = {
  learner: { sv: 'Jag', en: 'Me' }, ai: { sv: 'AI', en: 'AI' }, source: { sv: 'En källa', en: 'A source' },
  mixed: { sv: 'Blandat', en: 'Mixed' }, unknown: { sv: 'Osäkert', en: 'Unsure' },
};
export const encodingValueLabels = { base64: { sv: 'Base64', en: 'Base64' }, 'utf-8': { sv: 'UTF-8-text', en: 'UTF-8 text' } };
export const sourceValueLabels = { own: { sv: 'Mitt eget material', en: 'My own material' }, excerpt: { sv: 'Utdrag ur en källa', en: 'Excerpt from a source' } };
type ValueLabels = Record<string, PersonLabel>;
export const toolValueLabels: Record<string, Record<string, ValueLabels>> = {
  own_work_create: { stated: statedValueLabels },
  material_add_sek: { encoding: encodingValueLabels, '/source/kind': sourceValueLabels },
};

/** Overrides describe the field's meaning in its tool, independently of other tools. */
export const toolInputLabels: Record<string, FieldLabels> = {
  material_add_sek: materialInputLabels,
  own_work_commit: ownWorkInputLabels,
};

function memberPointer(path: string[]) {
  return '/' + path.map(key => key.replaceAll('~', '~0').replaceAll('/', '~1')).join('/');
}
function fieldKey(path: string[]) {
  return path.length === 1 && !path[0]!.startsWith('/') ? path[0]! : memberPointer(path);
}
function fieldLabel(key: string, path: string[], labels: FieldLabels) {
  const label = labels[memberPointer(path)] ?? inputLabels[key];
  if (!label) throw new Error(`Missing input label: ${fieldKey(path)}`);
  return label;
}

/** Preserve validation; supply English titles, including within array item objects. */
export function form(schema: z.ZodType, labels: FieldLabels = {}) {
  const declared = z.toJSONSchema(schema, { target: 'draft-7', io: 'input' });
  function visit(node: unknown, path: string[] = []) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(child => visit(child, path)); return; }
    const object = node as Record<string, unknown>;
    for (const [key, property] of Object.entries(object.properties ?? {})) {
      const child = property as Record<string, unknown>, segments = [...path, key];
      child.title = fieldLabel(key, segments, labels).en;
      visit(child, segments);
    }
    for (const key of ['items', 'additionalProperties', 'anyOf', 'oneOf', 'allOf']) visit(object[key], path);
  }
  visit(declared);
  return declared;
}
export function titled<T extends z.ZodType>(schema: T, labels?: FieldLabels): T { return schema.meta(form(schema, labels)); }

/** Kit field pointers address named object members; they do not address array items. */
export function actionForm(schema: z.ZodType, labels: FieldLabels = {}) {
  const inputSchema = form(schema, labels), entries: [string, PersonLabel][] = [];
  function visit(node: Record<string, unknown>, path: string[] = []) {
    for (const [key, property] of Object.entries(node.properties ?? {})) {
      const segments = [...path, key];
      entries.push([fieldKey(segments), fieldLabel(key, segments, labels)]);
      visit(property as Record<string, unknown>, segments);
    }
  }
  visit(inputSchema);
  return { inputSchema, fieldLabels: Object.fromEntries(entries) };
}

/** A read with complete fixed arguments needs no person input controls. */
export function fixedReadForm(schema: z.ZodType, args: Record<string, unknown>, labels: FieldLabels = {}) {
  const declared = actionForm(schema, labels);
  const properties = Object.fromEntries(Object.entries(declared.inputSchema.properties ?? {}).filter(([key]) => Object.hasOwn(args, key)));
  return { inputSchema: { ...declared.inputSchema, properties, required: Object.keys(properties), additionalProperties: false },
    fieldLabels: Object.fromEntries(Object.entries(declared.fieldLabels).filter(([key]) => Object.hasOwn(args, key))) };
}
