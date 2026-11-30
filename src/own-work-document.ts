import { z } from 'zod';
import { createHash, randomUUID } from 'node:crypto';
import { isAlias, isMap, isSeq, parseDocument, stringify, visit } from 'yaml';

export const ownWorkProfile = 'sek-own-work/0.2-development';
export const documentLimit = 256 * 1024;
export const hashBytes = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
export class OwnWorkError extends Error {
  // Set on a refused save: whether a refused record was kept for this operation ID.
  recorded: boolean | undefined;
  blockingOperationId: string | undefined;
  constructor(readonly code: string, readonly effect: 'none' | 'unknown' = 'none') { super(code); }
}
export function refuse(code: string): never { throw new OwnWorkError(code); }
const reserved = new Set(['ps', 'parts', 'sek', 'type', 'author', 'date', 'note_format', 'note_id', 'edited_by', 'provenance']);
export const isUuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const mapping = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const writable = (value: unknown): boolean => value === null || typeof value === 'string' || typeof value === 'boolean' ||
  (typeof value === 'number' && Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value))) ||
  (Array.isArray(value) && value.length <= 100 && value.every(item => !Array.isArray(item) && !mapping(item) && writable(item)));
function projection(value: unknown): unknown {
  if (typeof value === 'number' && !Number.isFinite(value)) return { unsupportedScalar: String(value) };
  if (typeof value === 'bigint') return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : { unsupportedInteger: String(value) };
  if (value instanceof Map) return Object.fromEntries([...value].map(([key, item]) => [key, projection(item)]));
  if (Array.isArray(value)) return value.map(projection);
  return value;
}
/** Accept LF, or uniform CRLF for an existing CRLF document; retain its stored style. */
export function normaliseBlockText(text: string, newline = '\n') {
  refuseBodyFrontmatter(text);
  if (text.includes('\r')) {
    if (newline !== '\r\n' || /(?<!\r)\n|\r(?!\n)/.test(text)) refuse('INVALID_LINE_ENDINGS');
    text = text.replaceAll('\r\n', '\n');
  }
  if (text.includes('<!-- sek:block:')) refuse('INVALID_BLOCK_TEXT');
  return (text.endsWith('\n') ? text : text + '\n').replaceAll('\n', newline);
}
export const statedValues = ['learner', 'ai', 'source', 'mixed', 'unknown'] as const;
export const partStatementSchema = z.object({
  stated: z.enum(statedValues).optional(),
  sources: z.array(z.string().min(1).max(500).regex(/^[^\u0000-\u001f\u007f-\u009f]*$/)).max(20).optional(),
});
export type PartStatement = z.infer<typeof partStatementSchema>;
export const runInputSchema = z.strictObject({ text: z.string(), ...partStatementSchema.shape });
export type RunInput = z.infer<typeof runInputSchema>;
export interface RunContent extends PartStatement { text: string; moreParts?: RunInput[] | undefined }
const runContentSchema = z.object({ text: z.string(), moreParts: z.array(runInputSchema).min(1).max(99).optional(), ...partStatementSchema.shape });
function refuseBodyFrontmatter(text: string) {
  const opening = /^\uFEFF?(?:[ \t]*\r?\n)*---[ \t]*\r?\n/.exec(text);
  if (!opening) return;
  const following = text.slice(opening[0].length), closing = /^---[ \t]*(?:\r?\n|$)/m.exec(following);
  if (!closing) return;
  const yaml = parseDocument(following.slice(0, closing.index), { version: '1.2', schema: 'core', uniqueKeys: true, intAsBigInt: true, resolveKnownTags: false });
  if (!yaml.errors.length && isMap(yaml.contents) && yaml.contents.items.length) refuse('BODY_FRONTMATTER_REFUSED');
}
export function validateRunContent(value: unknown, title?: string): RunContent {
  const parsed = runContentSchema.safeParse(value);
  if (!parsed.success) refuse('INVALID_PART_STATEMENT');
  for (const part of [parsed.data, ...(parsed.data.moreParts ?? [])]) refuseBodyFrontmatter(part.text);
  const heading = '# ' + title + '\n';
  if (title !== undefined && parsed.data.text.startsWith(heading)) refuseBodyFrontmatter(parsed.data.text.slice(heading.length));
  if (parsed.data.moreParts && parsed.data.moreParts.reduce((sum, row) => sum + row.text.length + 1, parsed.data.text.length) > documentLimit) refuse('DOCUMENT_TOO_LARGE');
  return parsed.data;
}
export interface PartDeclaration { id: string; sha256: string; bytes: number; stated: string; basis: string; sources: unknown[] }
interface ServiceMetadata { id: string; origin: string; actor: string; operation: string; updated: string; created: string; metadata: number; writer: string; normalisation: string }
const metadataFields = ['id', 'origin', 'actor', 'operation', 'updated', 'created', 'metadata', 'writer', 'normalisation'];
const utcInstant = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
  !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;
export interface Changes { blocks?: ({ id: string } & RunContent)[] | undefined; properties?: { set?: Record<string, unknown> | undefined; unset?: string[] | undefined } | undefined }
interface Patch { start: number; end: number; text: string }
export interface ReadBlock { id: string; text: string; origin: string; stated: string; basis: string; sourceRefs: unknown[]; diagnostics: string[]; editable: boolean }

/** Native frontmatter recognition, shared with unchanged-byte import admission. */
export function ownWorkFrontmatter(text: string) {
  const opening = /^\uFEFF?---(\r?\n)/.exec(text);
  if (!opening) refuse('FRONTMATTER_MISSING');
  const newline = opening[1]!;
  const frontOffset = opening[0].length;
  const closing = /^---(?:\r?\n|$)/m.exec(text.slice(frontOffset));
  if (!closing) refuse('FRONTMATTER_UNCLOSED');
  const frontEnd = frontOffset + closing.index;
  const bodyOffset = frontEnd + closing[0].length;
  const front = text.slice(frontOffset, frontEnd);
  const yaml = parseDocument(front, { version: '1.2', schema: 'core', keepSourceTokens: true, uniqueKeys: true, intAsBigInt: true, resolveKnownTags: false });
  return { newline, frontOffset, frontEnd, bodyOffset, front, yaml };
}

export class OwnDocument {
  readonly text: string;
  readonly revision: string;
  readonly newline: string;
  readonly frontOffset: number;
  readonly frontEnd: number;
  readonly bodyOffset: number;
  readonly front: string;
  readonly yaml;
  readonly metadata: ServiceMetadata;
  readonly parts: PartDeclaration[];
  readonly properties: Record<string, unknown>;
  readonly propertyEditable: Record<string, boolean>;
  readonly ranges = new Map<string, [number, number]>();
  readonly blocks: ReadBlock[] = [];
  readonly diagnostics: string[] = [];
  private readonly fields;
  constructor(readonly bytes: Buffer) {
    if (bytes.length > documentLimit) refuse('DOCUMENT_TOO_LARGE');
    try { this.text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { refuse('INVALID_UTF8'); }
    this.revision = hashBytes(bytes);
    const frontmatter = ownWorkFrontmatter(this.text);
    this.newline = frontmatter.newline;
    this.frontOffset = frontmatter.frontOffset;
    this.frontEnd = frontmatter.frontEnd;
    this.bodyOffset = frontmatter.bodyOffset;
    this.front = frontmatter.front;
    this.yaml = frontmatter.yaml;
    if (this.yaml.errors.length) refuse(this.yaml.errors.some(error => error.code === 'DUPLICATE_KEY') ? 'DUPLICATE_KEY' : 'MALFORMED_YAML');
    if (this.yaml.warnings.length || !isMap(this.yaml.contents)) refuse('UNSUPPORTED_YAML');
    visit(this.yaml, (_, node) => {
      if (isAlias(node)) refuse('ALIAS_REFUSED');
      if (isMap(node) && node.items.some(pair => !pair.key || typeof (pair.key as { value?: unknown }).value !== 'string')) refuse('NON_STRING_KEY');
    });
    this.fields = new Map(this.yaml.contents.items.map(pair => [String((pair.key as { value: string }).value), pair]));
    const values = projection(this.yaml.toJS({ mapAsMap: true, maxAliasCount: 0 })) as Record<string, unknown>;
    if (Object.hasOwn(values, 'sek')) refuse('OLD_DOCUMENT_FORMAT');
    const metadata = values.ps, parts = values.parts;
    if (!mapping(metadata) || Object.keys(metadata).length !== metadataFields.length || metadataFields.some(field => !Object.hasOwn(metadata, field)) ||
      metadata.metadata !== 1 || !isUuid(metadata.id) || !isUuid(metadata.operation) ||
      !['teacher', 'learner', 'ai', 'system', 'source', 'mixed', 'unknown'].includes(String(metadata.origin)) ||
      !['teacher', 'learner', 'system'].includes(String(metadata.actor)) || !utcInstant(metadata.created) || !utcInstant(metadata.updated) || metadata.created > metadata.updated ||
      typeof metadata.writer !== 'string' || !/^[a-zA-Z0-9.-]+ [a-zA-Z0-9.-]+$/.test(metadata.writer) ||
      !['none', 'NFC'].includes(String(metadata.normalisation)) || !Array.isArray(parts)) refuse('SERVICE_MAPPING_UNSUPPORTED');
    for (const part of parts) {
      if (!mapping(part) || !isUuid(part.id) || typeof part.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(part.sha256) || !Number.isSafeInteger(part.bytes) || Number(part.bytes) < 0 || typeof part.stated !== 'string' || typeof part.basis !== 'string' || !Array.isArray(part.sources)) refuse('SERVICE_MAPPING_UNSUPPORTED');
    }
    this.metadata = metadata as unknown as ServiceMetadata;
    this.parts = parts as PartDeclaration[];
    this.properties = Object.fromEntries(Object.entries(values).filter(([key]) => !['ps', 'parts', 'sek'].includes(key)));
    this.propertyEditable = Object.fromEntries(Object.entries(this.properties).map(([key, value]) => [key, writable(value) && !reserved.has(key.trim().toLowerCase())]));
    this.readBindings();
  }
  validateIdentity(objectId: string) { if (this.metadata.id !== objectId) refuse('IDENTITY_CHANGED'); }
  private readBindings() {
    type Range = [number, number];
    const heading = /^(?:\r?\n)*# [^\r\n]*(?:\r?\n|$)(?:\r?\n)?/.exec(this.text.slice(this.bodyOffset));
    const start = this.bodyOffset + (heading?.[0].length ?? 0);
    const content = this.bytes.subarray(Buffer.byteLength(this.text.slice(0, start)));
    const ranges: (Range | undefined)[] = this.parts.map(() => undefined);
    const reasons: (string | null)[] = this.parts.map(() => null);
    let ambiguous = new Set(this.parts.map(part => part.id)).size !== this.parts.length || this.parts.length > 100;
    if (!ambiguous) {
      let position = 0, exact = true;
      for (const [index, part] of this.parts.entries()) {
        if (part.bytes > content.length - position || hashBytes(content.subarray(position, position + part.bytes)) !== part.sha256) { exact = false; break; }
        ranges[index] = [position, position + part.bytes]; position += part.bytes;
        if (index < this.parts.length - 1) {
          if (part.bytes && content[position - 1] !== 10) { exact = false; break; }
          const separator = content[position] === 13 && content[position + 1] === 10 ? 2 : content[position] === 10 ? 1 : 0;
          if (!separator) { exact = false; break; }
          position += separator;
        }
      }
      exact &&= position === content.length;
      if (!exact) {
        ranges.fill(undefined);
        const starts = [0];
        for (let line = 0, offset = 0; offset < content.length; offset++) if (content[offset] === 10) {
          if (offset === line || offset === line + 1 && content[line] === 13) starts.push(offset + 1);
          line = offset + 1;
        }
        // Scan each length once; retain only wanted hashes, and at most two matches.
        const wanted = new Map<number, Set<string>>();
        for (const part of this.parts) {
          if (!wanted.has(part.bytes)) wanted.set(part.bytes, new Set());
          wanted.get(part.bytes)!.add(part.sha256);
        }
        const matches = new Map<number, Map<string, Range[]>>();
        let hashed = 0;
        search: for (const [length, hashes] of wanted) {
          const found = new Map<string, Range[]>(); matches.set(length, found);
          let repeated = 0;
          for (const offset of starts) {
            const end = offset + length;
            if (end > content.length) break;
            if (end !== content.length && (end === 0 || content[end - 1] !== 10)) continue;
            if (hashed + length > 16 * 1024 * 1024) { ambiguous = true; break search; }
            hashed += length;
            const digest = hashBytes(content.subarray(offset, end));
            if (!hashes.has(digest)) continue;
            const candidates = found.get(digest) ?? [];
            if (candidates.length < 2) {
              candidates.push([offset, end]); found.set(digest, candidates);
              if (candidates.length === 2) repeated++;
            }
            if (repeated === hashes.size) break;
          }
        }
        if (!ambiguous) {
          for (const [index, part] of this.parts.entries()) {
            const candidates = matches.get(part.bytes)?.get(part.sha256);
            if (candidates?.length === 1) ranges[index] = candidates[0];
          }
          const conflicts = new Set<number>();
          for (let left = 0; left < ranges.length; left++) for (let right = left + 1; right < ranges.length; right++) {
            const a = ranges[left], b = ranges[right];
            if (a && b && (a[0] === b[0] || a[1] > b[0])) { conflicts.add(left); conflicts.add(right); }
          }
          for (const index of conflicts) ranges[index] = undefined;
          // Located anchors bound the gaps. Strip only complete outer empty lines,
          // leaving the last non-empty line's own line ending inside the changed run.
          const trim = (from: number, to: number): Range => {
            let first = -1, last = to, line = from;
            for (let offset = from; offset <= to; offset++) if (offset === to || content[offset] === 10) {
              const end = offset < to ? offset + 1 : offset;
              const textEnd = offset < to && offset > line && content[offset - 1] === 13 ? offset - 1 : offset;
              if (textEnd > line) { if (first < 0) first = line; last = end; }
              line = end;
            }
            return first < 0 ? [to, to] : [first, last];
          };
          const anchors = ranges.flatMap((range, index) => range ? [{ index, range }] : []);
          anchors.push({ index: this.parts.length, range: [content.length, content.length] });
          let previousRow = -1, previousEnd = 0;
          for (const { index, range } of anchors) {
            const gap = trim(previousEnd, range[0]), missing = index - previousRow - 1;
            for (let row = previousRow + 1; row < index; row++) {
              if (gap[0] === gap[1]) reasons[row] = 'binding_missing';
              else if (missing === 1) { ranges[row] = gap; reasons[row] = 'content_changed'; }
              else { reasons[row] = 'binding_ambiguous'; }
            }
            previousRow = index; previousEnd = range[1];
          }
        }
      }
    }
    if (ambiguous) { ranges.fill(undefined); reasons.fill('binding_ambiguous'); }
    if (ambiguous || reasons.includes('binding_ambiguous')) this.diagnostics.push('block_binding_ambiguous');
    for (const [index, part] of this.parts.entries()) {
      const range = ranges[index], reason = reasons[index] ?? (range ? null : 'binding_missing');
      const text = range ? content.subarray(...range).toString('utf8') : '';
      if (range) this.ranges.set(part.id, [start + content.subarray(0, range[0]).toString('utf8').length, start + content.subarray(0, range[1]).toString('utf8').length]);
      this.blocks.push({ id: part.id, text, origin: 'unknown', stated: reason ? 'unknown' : part.stated,
        basis: part.basis, sourceRefs: part.sources, diagnostics: reason ? [reason] : [], editable: !!range });
    }
  }
  private node(path: (string | number)[]) {
    let current: unknown = this.yaml.contents;
    for (const key of path) {
      if (isMap(current)) current = current.items.find(pair => (pair.key as { value?: unknown })?.value === key)?.value;
      else if (isSeq(current) && typeof key === 'number') current = current.items[key];
      else refuse('MAPPING_UNAVAILABLE');
    }
    if (!current || typeof current !== 'object' || !('range' in current) || !Array.isArray(current.range)) refuse('MAPPING_UNAVAILABLE');
    return current as { range: [number, number, number] };
  }
  private valuePatch(node: { range: [number, number, number] }, value: unknown): Patch {
    const [start, end] = node.range;
    const old = this.front.slice(start, end);
    let suffixStart = old.length;
    // Scan backwards once: an internal run of blank lines must never backtrack.
    while (suffixStart > 0 && old[suffixStart - 1] === '\n') {
      suffixStart--;
      if (old[suffixStart - 1] === '\r') suffixStart--;
    }
    const suffix = old.slice(suffixStart);
    const prefix = start === end && this.front[start - 1] === ':' ? ' ' : '';
    const commentSpace = start === end && this.front[start] === '#' ? ' ' : '';
    return { start: this.frontOffset + start, end: this.frontOffset + end, text: prefix + JSON.stringify(value) + (start === end ? commentSpace : suffix) };
  }
  private partsPatch(index: number, rows: PartDeclaration[]): Patch[] {
    const sequence = this.yaml.get('parts', true);
    if (!isSeq(sequence) || sequence.flow || sequence.items.some(row => !isMap(row) || row.flow)) refuse('AMBIGUOUS_PATCH');
    const row = sequence.items[index];
    if (!isMap(row) || !row.range) refuse('AMBIGUOUS_PATCH');
    const start = this.front.lastIndexOf('\n', row.range[0] - 1) + 1;
    const prefix = this.front.slice(start, row.range[0]);
    if (!/^( *)- $/.test(prefix)) refuse('AMBIGUOUS_PATCH');
    const indent = prefix.slice(0, -2);
    const patches: Patch[] = [], previous = this.parts[index]!;
    for (const key of ['id', 'sha256', 'bytes', 'stated', 'basis', 'sources'] as const)
      if (JSON.stringify(previous[key]) !== JSON.stringify(rows[0]![key])) patches.push(this.valuePatch(this.node(['parts', index, key]), rows[0]![key]));
    const text = stringify(rows.slice(1), { lineWidth: 0 }).split('\n').slice(0, -1).map(line => indent + line).join(this.newline) + this.newline;
    const end = this.frontOffset + row.range[2];
    patches.push({ start: end, end, text: (this.front[row.range[2] - 1] === '\n' ? '' : this.newline) + text });
    return patches;
  }
  mutate(changes: Changes, operationId: string, updated: string = new Date().toISOString(), actor = 'learner', writer = this.metadata.writer, newPartId = randomUUID): { bytes: Buffer; changed: boolean } {
    const patches: Patch[] = [];
    const expected: { id: string; text: string }[] = [];
    const additions: string[] = [];
    let intended = false;
    if (changes.properties) {
      const sets = changes.properties.set ?? {};
      const unsets = changes.properties.unset ?? [];
      if (new Set(unsets).size !== unsets.length || unsets.some(key => Object.hasOwn(sets, key))) refuse('INVALID_PROPERTIES');
      if (new Set([...Object.keys(this.properties), ...Object.keys(sets)].filter(key => !unsets.includes(key))).size > 50) refuse('PROPERTY_LIMIT');
      for (const key of [...Object.keys(sets), ...unsets]) {
        if (!key || key.length > 128 || /[\p{Cc}:]/u.test(key)) refuse('INVALID_PROPERTY_KEY');
        if (reserved.has(key.trim().toLowerCase())) refuse('RESERVED_PROPERTY');
        intended = true;
        const pair = this.fields.get(key);
        if (Object.hasOwn(sets, key)) {
          const value = sets[key];
          if (!writable(value) || (key === 'tags' && (!Array.isArray(value) || value.some(item => typeof item !== 'string')))) refuse('INVALID_PROPERTY_VALUE');
          if (pair && !this.propertyEditable[key]) refuse('PROPERTY_UNSUPPORTED');
          if (pair && JSON.stringify(this.properties[key]) === JSON.stringify(value)) continue;
          if (pair) patches.push(this.valuePatch(this.node([key]), value));
          else additions.push(JSON.stringify(key) + ': ' + JSON.stringify(value) + this.newline);
        } else if (pair) {
          // Whole-line removal cannot safely remove a flow pair's commas or neighbours.
          if (isMap(this.yaml.contents) && this.yaml.contents.flow) refuse('AMBIGUOUS_PATCH');
          const keyNode = pair.key as { range: [number, number, number] };
          const keyStart = this.frontOffset + keyNode.range[0];
          const start = this.text.lastIndexOf('\n', keyStart - 1) + 1;
          const node = pair.value as { range?: [number, number, number] } | null;
          let end = this.frontOffset + (node?.range ?? keyNode.range)[2];
          if (this.text[end - 1] !== '\n') {
            const next = this.text.indexOf('\n', end);
            end = next < 0 || next >= this.frontEnd ? this.frontEnd : next + 1;
          }
          if (end < start || end > this.frontEnd) refuse('AMBIGUOUS_PATCH');
          patches.push({ start, end, text: '' });
        }
      }
    }
    if (changes.blocks) {
      if (!changes.blocks.length) refuse('INVALID_BLOCK');
      for (const edit of changes.blocks) validateRunContent(edit);
      if (this.parts.length + changes.blocks.reduce((sum, edit) => sum + (edit.moreParts?.length ?? 0), 0) > 100) refuse('INVALID_PART_STATEMENT');
      const seen = new Set<string>();
      for (const edit of changes.blocks) {
        const block = this.blocks.find(item => item.id === edit.id);
        const range = this.ranges.get(edit.id);
        if (!block?.editable || !range || seen.has(edit.id)) refuse('INVALID_BLOCK');
        seen.add(edit.id); intended = true;
        const index = this.parts.findIndex(item => item.id === edit.id), part = this.parts[index]!;
        if (edit.moreParts) {
          const content = validateRunContent(edit);
          const inputs = [{ text: content.text, stated: content.stated, sources: content.sources }, ...content.moreParts!];
          const texts = inputs.map(row => normaliseBlockText(row.text, this.newline));
          const rows = inputs.map((row, offset): PartDeclaration => ({ id: offset ? newPartId() : part.id,
            sha256: hashBytes(texts[offset]!), bytes: Buffer.byteLength(texts[offset]!), stated: row.stated ?? 'unknown',
            basis: row.stated === undefined ? 'user_edit_unproven' : 'own_work_commit', sources: row.sources ?? (offset ? [] : part.sources) }));
          expected.push(...rows.map((row, offset) => ({ id: row.id, text: texts[offset]! })));
          patches.push({ start: range[0], end: range[1], text: texts.join(this.newline) });
          patches.push(...this.partsPatch(index, rows));
          continue;
        }
        const text = normaliseBlockText(edit.text, this.newline);
        expected.push({ id: edit.id, text });
        const statementGiven = edit.stated !== undefined || edit.sources !== undefined;
        const textChanged = block.text !== text || statementGiven && (part.sha256 !== hashBytes(text) || part.bytes !== Buffer.byteLength(text));
        const stated = edit.stated ?? (textChanged ? 'unknown' : part.stated);
        const sources = edit.sources ?? part.sources;
        if (!textChanged && stated === part.stated && JSON.stringify(sources) === JSON.stringify(part.sources)) continue;
        if (textChanged) {
          patches.push({ start: range[0], end: range[1], text });
          patches.push(this.valuePatch(this.node(['parts', index, 'sha256']), hashBytes(text)));
          patches.push(this.valuePatch(this.node(['parts', index, 'bytes']), Buffer.byteLength(text)));
        }
        const basis = textChanged ? edit.stated === undefined ? 'user_edit_unproven' : 'own_work_commit'
          : edit.stated === undefined ? part.basis : 'own_work_commit';
        for (const [field, value] of [['stated', stated], ['basis', basis], ['sources', sources]] as const)
          if (JSON.stringify(part[field]) !== JSON.stringify(value)) patches.push(this.valuePatch(this.node(['parts', index, field]), value));
      }
    }
    if (!intended) refuse('EMPTY_CHANGE');
    if (additions.length) patches.push({ start: this.frontEnd, end: this.frontEnd, text: additions.join('') });
    if (!patches.length) return { bytes: this.bytes, changed: false };
    for (const [field, value] of [['operation', operationId], ['updated', updated], ['actor', actor], ['writer', writer], ['origin', 'unknown'], ['normalisation', 'none']] as const)
      if (this.metadata[field] !== value) patches.push(this.valuePatch(this.node(['ps', field]), value));
    patches.sort((a, b) => a.start - b.start);
    let previousEnd = 0;
    for (const patch of patches) { if (patch.start < previousEnd || patch.start > patch.end) refuse('AMBIGUOUS_PATCH'); previousEnd = patch.end; }
    let bytes: Buffer = this.bytes;
    for (const patch of [...patches].reverse()) {
      const start = Buffer.byteLength(this.text.slice(0, patch.start));
      const end = Buffer.byteLength(this.text.slice(0, patch.end));
      bytes = Buffer.concat([bytes.subarray(0, start), Buffer.from(patch.text), bytes.subarray(end)]);
    }
    const checked = new OwnDocument(bytes);
    checked.validateIdentity(this.metadata.id);
    for (const [key, value] of Object.entries(changes.properties?.set ?? {})) if (JSON.stringify(checked.properties[key]) !== JSON.stringify(value)) refuse('PATCH_VALIDATION_FAILED');
    for (const key of changes.properties?.unset ?? []) if (Object.hasOwn(checked.properties, key)) refuse('PATCH_VALIDATION_FAILED');
    for (const edit of expected) if (checked.blocks.find(block => block.id === edit.id)?.text !== edit.text) refuse('PATCH_VALIDATION_FAILED');
    return { bytes, changed: true };
  }
}

/** Construct once before journalling; recovery never calls this function. */
export function createOwnDocument(request: RunContent & { title: string; operationId: string }, trusted: { id: string; actor: string; at: string; writer: string }, newPartId = randomUUID) {
  const content = validateRunContent(request, request.title);
  if (!request.title.trim() || /\p{Cc}/u.test(request.title)) refuse('INVALID_PROPERTY_VALUE');
  const inputs = [{ text: content.text, stated: content.stated, sources: content.sources }, ...(content.moreParts ?? [])];
  const heading = '# ' + request.title + '\n';
  const texts = inputs.map(row => normaliseBlockText(row.text));
  if (texts[0]!.startsWith(heading)) texts[0] = normaliseBlockText(texts[0]!.slice(heading.length));
  const parts = inputs.map((row, index) => ({ id: newPartId(), sha256: hashBytes(texts[index]!), bytes: Buffer.byteLength(texts[index]!),
    stated: row.stated ?? 'unknown', basis: 'own_work_create', sources: row.sources ?? [] }));
  const front = stringify({ title: request.title, ps: { id: trusted.id, origin: 'unknown', actor: trusted.actor, operation: request.operationId,
    updated: trusted.at, created: trusted.at, metadata: 1, writer: trusted.writer, normalisation: 'none' }, parts }, { lineWidth: 0 });
  const document = new OwnDocument(Buffer.from('---\n' + front + '---\n\n' + heading + '\n' + texts.join('\n')));
  document.validateIdentity(trusted.id);
  if (document.diagnostics.length || document.blocks.length !== texts.length || document.blocks.some((row, index) => row.text !== texts[index])) refuse('PATCH_VALIDATION_FAILED');
  return document;
}
