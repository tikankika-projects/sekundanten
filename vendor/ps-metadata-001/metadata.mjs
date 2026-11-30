// ps-metadata-001 checking model: the block, the manifest and the workspace register.
// Pure functions over plain objects and bytes, like the v007.mjs model. No I/O, no process, no format parser.
import {createHash} from 'node:crypto';

export const VERSION = '0.1.0';
export const ORIGINS = ['teacher', 'learner', 'ai', 'system', 'source', 'mixed', 'unknown'];
export const ACTORS = ['teacher', 'learner', 'system'];
export const NORMALISATIONS = ['none', 'NFC'];
// The ten fields less revision, which is derived on read and never stored.
export const BLOCK_FIELDS = ['id', 'origin', 'actor', 'operation', 'updated', 'created', 'metadata', 'writer', 'normalisation'];
const COLUMNS = ['id', 'path', 'kind', 'revision', 'origin', 'actor', 'changed', 'unit', 'manifest'];
const MANIFEST_FIELDS = ['id', 'bundle', 'files', 'left'];

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonBlank = value => typeof value === 'string' && value.trim().length > 0;
// Opaque: a selector to pass back unchanged, never a path to open (as in v007.mjs).
const opaque = value => nonBlank(value) && value === value.trim() && !/[\\\u0000-\u001f]/.test(value) && !/^(?:\/|~|[a-z]:[\\/]|[a-z][a-z0-9+.-]*:\/\/)/i.test(value);
const has = (value, key) => object(value) && Object.hasOwn(value, key) && value[key] !== undefined;
const hex = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const unknownField = (value, known) => Object.keys(value).find(key => !known.includes(key));
const duplicate = values => values.find((value, index) => values.indexOf(value) !== index);
// ISO 8601 UTC with milliseconds and Z; a calendar date that exists.
const utcInstant = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
  !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;
// A path relative to its root: '/'-separated, NFC, no empty, '.' or '..' part (as in v007.mjs).
const relativePath = value => nonBlank(value) && value === value.normalize('NFC') && !/[\\\u0000-\u001f]/.test(value) &&
  !/^(?:~|[a-z]:)/i.test(value) && value.split('/').every(part => part && part !== '.' && part !== '..');
const verdict = reason => reason ? {valid: false, reason} : {valid: true, reason: 'matches metadata 001'};

// The name rule, by shape and never by a list of names. A service and a version: letters, digits, dots and
// dashes, with one space between them. Identity, operation and hash fields may be UUID- or hex-shaped.
const WRITER = /^[\p{L}\p{Nd}.-]+ [\p{L}\p{Nd}.-]+$/u;
const IDENTIFIER_KEYS = new Set(['id', 'operation', 'unit', 'manifest', 'left', 'revision', 'sourceSha256']);
const email = value => /@[^@\s]*\./.test(value);
const sessionShaped = value => /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(value) || /[0-9a-f]{32,}/i.test(value);
const rooted = value => /(?:^|\s)(?:\/|~|[a-z]:[\\/])/i.test(value);
export function nameFree(value) {
  const clean = (item, key) => typeof item === 'string'
    ? !email(item) && !rooted(item) && (IDENTIFIER_KEYS.has(key) || !sessionShaped(item)) && (key !== 'writer' || WRITER.test(item))
    : Array.isArray(item) ? item.every(nested => clean(nested, key))
    : !object(item) || Object.entries(item).every(([name, nested]) => clean(nested, name));
  return clean(value);
}

// Part B: the block under ps.
export function validBlock(block) {
  if (!object(block)) return verdict('the block is not an object');
  if (Object.hasOwn(block, 'revision')) return verdict('revision is stored in the block');
  const unknown = unknownField(block, BLOCK_FIELDS);
  if (unknown) return verdict(`an unknown field under ps: ${unknown}`);
  const missing = BLOCK_FIELDS.find(field => !has(block, field));
  if (missing) return verdict(`${missing} missing`);
  if (!opaque(block.id)) return verdict('id is not opaque and non-blank');
  if (!ORIGINS.includes(block.origin)) return verdict('origin is not one of the seven');
  if (!ACTORS.includes(block.actor)) return verdict('actor is not one of the three roles');
  if (!nonBlank(block.operation)) return verdict('operation is not a non-blank string');
  if (!utcInstant(block.updated)) return verdict('updated is not ISO 8601 UTC with milliseconds and Z');
  if (!utcInstant(block.created)) return verdict('created is not ISO 8601 UTC with milliseconds and Z');
  if (block.created > block.updated) return verdict('created is after updated');
  if (!Number.isInteger(block.metadata) || block.metadata < 1) return verdict('metadata is not a positive integer');
  if (!nonBlank(block.writer) || !WRITER.test(block.writer)) return verdict('writer does not name a service and a version');
  if (!NORMALISATIONS.includes(block.normalisation)) return verdict('normalisation is not none or NFC');
  if (!nameFree(block)) return verdict('a field holds a name, an e-mail address, a chat or session identifier, or a path');
  return verdict();
}

// Part B: the sidecar manifest of an installed copy.
export function validManifest(manifest) {
  if (!object(manifest)) return verdict('the manifest is not an object');
  const unknown = unknownField(manifest, MANIFEST_FIELDS);
  if (unknown) return verdict(`an unknown top-level field: ${unknown}`);
  const {bundle, files, left} = manifest;
  // The copy's own manifest id, one per copy: two copies of one bundle share the bundle's id.
  if (!opaque(manifest.id)) return verdict('the manifest id is not opaque and non-blank');
  if (!object(bundle)) return verdict('bundle is not an object');
  if (!opaque(bundle.id)) return verdict('bundle id is not opaque and non-blank');
  if (manifest.id === bundle.id) return verdict('the manifest id is the bundle\'s id');
  if (!nonBlank(bundle.version)) return verdict('bundle version missing');
  if (!hex(bundle.sourceSha256)) return verdict('sourceSha256 is not lower-case hex of 64');
  if (!Array.isArray(files) || !files.every(object)) return verdict('files is not an array of {id, path}');
  if (!files.every(file => opaque(file.id))) return verdict('a file id is not opaque and non-blank');
  if (!files.every(file => relativePath(file.path))) return verdict('a file path is not relative, /-separated NFC');
  if (duplicate(files.map(file => file.id)) !== undefined) return verdict('a file id appears twice');
  if (duplicate(files.map(file => file.path)) !== undefined) return verdict('a file path appears twice');
  if (has(manifest, 'left')) {
    const ids = files.map(file => file.id);
    if (!Array.isArray(left) || !left.every(id => ids.includes(id))) return verdict('left is not an array of the manifest\'s file ids');
    if (duplicate(left) !== undefined) return verdict('a file left the bundle twice');
  }
  if (!nameFree(manifest)) return verdict('a field holds a name, an e-mail address, a chat or session identifier, or a path');
  return verdict();
}

// Part C: the workspace register, an array of rows. manifests: the manifests the caller supplies, keyed by
// each manifest's own id, which a row names; objectKinds: the kinds whose revision is an object revision, as the service declares.
const idOrNull = value => value === null || opaque(value);
function rowReason(row, {manifests, objectKinds}) {
  if (!object(row)) return 'a row is not an object';
  const unknown = unknownField(row, COLUMNS);
  if (unknown) return `an unknown column: ${unknown}`;
  const missing = COLUMNS.find(column => !has(row, column));
  if (missing) return `${missing} missing`;
  if (!opaque(row.id)) return 'an id is not opaque and non-blank';
  if (!relativePath(row.path)) return 'a path is not relative to the workspace root, /-separated NFC';
  if (!nonBlank(row.kind)) return 'a kind is blank';
  if (objectKinds.includes(row.kind) ? !nonBlank(row.revision) : !hex(row.revision)) {
    return objectKinds.includes(row.kind) ? 'an object revision is not an opaque string' : 'a file revision is not lower-case hex of 64';
  }
  if (!ORIGINS.includes(row.origin)) return 'an origin is not one of the seven';
  if (!ACTORS.includes(row.actor)) return 'an actor is not one of the three roles';
  if (!object(row.changed) || unknownField(row.changed, ['at', 'operation'])) return 'changed is not {at, operation}';
  if (!utcInstant(row.changed.at)) return 'changed.at is not ISO 8601 UTC with milliseconds and Z';
  if (!nonBlank(row.changed.operation)) return 'changed.operation is not an operation id or direct';
  // A direct edit leaves origin unknown until a tool next writes the file.
  if (row.changed.operation === 'direct' && row.origin !== 'unknown') return 'a direct change with an origin other than unknown';
  if (!idOrNull(row.unit)) return 'a unit is not an id or null';
  if (!idOrNull(row.manifest)) return 'a manifest is not an id or null';
  if (row.manifest !== null) {
    if (!Object.hasOwn(manifests, row.manifest)) return `an unknown manifest: ${row.manifest}`;
    const manifest = validManifest(manifests[row.manifest]);
    if (!manifest.valid) return `manifest ${row.manifest}: ${manifest.reason}`;
    if (manifests[row.manifest].id !== row.manifest) return `manifest ${row.manifest} is supplied under another id than its own`;
  }
  return undefined;
}
export function validRegister(register, {manifests = {}, objectKinds = []} = {}) {
  if (!Array.isArray(register)) return verdict('the register is not an array');
  for (const row of register) {
    const reason = rowReason(row, {manifests, objectKinds});
    if (reason) return verdict(reason);
  }
  if (duplicate(register.map(row => row.id)) !== undefined) return verdict('an id appears twice');
  if (duplicate(register.map(row => row.path)) !== undefined) return verdict('a path appears twice');
  if (!nameFree(register)) return verdict('a field holds a name, an e-mail address, a chat or session identifier, or a path');
  return verdict();
}

// Part D: the bytes exactly as given, byte-order mark and line endings included; never a decoded string.
export function fileRevision(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('a file revision is taken over bytes, never a decoded string');
  return createHash('sha256').update(bytes).digest('hex');
}

// The register against the files. files: keyed by the row's path, each bytes or {bytes, block}, the block as the
// caller read it from the file or its sidecar. A row of an object kind has no single file and is not compared.
export function registerConsistent(register, files, {objectKinds = []} = {}) {
  const stale = [], missing = [], blocks = [];
  for (const row of Array.isArray(register) ? register.filter(object) : []) {
    if (objectKinds.includes(row.kind)) continue;
    const file = object(files) && Object.hasOwn(files, row.path) ? files[row.path] : undefined;
    const bytes = file instanceof Uint8Array ? file : object(file) && file.bytes instanceof Uint8Array ? file.bytes : undefined;
    if (!bytes) { missing.push(row.id); continue; }
    if (fileRevision(bytes) !== row.revision) stale.push(row.id);
    const block = file instanceof Uint8Array ? undefined : file.block;
    // An installed copy carries no block; every other file carries one that agrees with its row.
    if (row.manifest !== null ? block !== undefined
      : !validBlock(block).valid || block.id !== row.id || block.origin !== row.origin || block.actor !== row.actor) blocks.push(row.id);
  }
  const reason = [[stale, 'revision differs'], [missing, 'bytes missing'], [blocks, 'block does not agree']]
    .filter(([ids]) => ids.length).map(([ids, what]) => `${what}: ${ids.join(', ')}`).join('; ');
  return {valid: !reason, reason: reason || 'the register agrees with the files', stale, missing, blocks};
}
