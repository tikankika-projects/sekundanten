// v0.0.7 checking model: the family read surface, tree.list and file.read.
// Pure functions over plain objects, like v006.mjs. No I/O, no process, no SDK.
import {createHash} from 'node:crypto';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonBlank = value => typeof value === 'string' && value.trim().length > 0;
// Opaque: a selector to pass back unchanged, never a path to open (as in v006.mjs).
const opaque = value => nonBlank(value) && value === value.trim() && !/[\\\u0000-\u001f]/.test(value) && !/^(?:\/|~|[a-z]:[\\/]|[a-z][a-z0-9+.-]*:\/\/)/i.test(value);
const has = (value, key) => object(value) && Object.hasOwn(value, key) && value[key] !== undefined;
const count = value => Number.isInteger(value) && value >= 0;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const hex = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const verdict = reason => reason ? {valid: false, reason} : {valid: true, reason: 'reply matches the shape'};

export const REFUSAL_CODES = ['NOT_FOUND', 'NOT_A_FILE', 'NOT_A_FOLDER', 'TOO_LARGE', 'BAD_CURSOR', 'BAD_RANGE', 'INVALID_INPUT'];
export const REFS = ['path-derived', 'registered'];
export const SCOPE_KINDS = ['workspace', 'methodology'];
export const READ_OPERATIONS = ['tree.list', 'file.read'];
export const LIMITS = {depth: {min: 1, max: 8, default: 1}, limit: {min: 1, max: 500, default: 200}};
// A whole read, and each ranged read, is at most 1 MiB (Part C).
export const MAX_READ = 1024 * 1024;

// Code-point order: the same in every runtime, unlike UTF-16 unit order or a locale's collation.
export function codePointCompare(a, b) {
  const left = Array.from(a, char => char.codePointAt(0)), right = Array.from(b, char => char.codePointAt(0));
  for (let index = 0; index < Math.min(left.length, right.length); index++) if (left[index] !== right[index]) return left[index] - right[index];
  return left.length - right.length;
}

// Text media types come as UTF-8 (Part C): text/*, JSON, XML, and the markdown and yaml types.
export function textMediaType(mediaType) {
  if (!nonBlank(mediaType)) return false;
  const type = mediaType.split(';')[0].trim().toLowerCase();
  return type.startsWith('text/') || ['application/json', 'application/xml'].includes(type) || /^application\/(?:x-)?(?:markdown|yaml)$/.test(type);
}

// Part A: refs, hashLimit, and the two operations as {name, label, args?} in the operations of each scope they serve
// (v0.0.6 Terms). Exactly one scope of kind workspace, any opaque ref; a scope of another kind is never rejected for its kind.
const declaredOperation = (operations, name) => Array.isArray(operations) && operations.some(operation => object(operation) &&
  operation.name === name && nonBlank(operation.label) && (operation.args === undefined || object(operation.args)));
const declaredScopes = describe => object(describe) && Array.isArray(describe.scopes) ? describe.scopes.filter(object) : [];
// The read scopes: the declared scopes whose operations declare tree.list.
export const readScopes = describe => declaredScopes(describe).filter(scope => declaredOperation(scope.operations, 'tree.list'));
export const workspaceScope = describe => declaredScopes(describe).find(scope => scope.kind === 'workspace');
export function validDeclaration(describe) {
  if (!object(describe)) return verdict('describe is not an object');
  if (!REFS.includes(describe.refs)) return verdict('refs is not path-derived or registered');
  if (has(describe, 'hashLimit') && !count(describe.hashLimit)) return verdict('hashLimit is not an integer number of bytes');
  const scopes = declaredScopes(describe);
  if (scopes.filter(scope => scope.kind === 'workspace').length !== 1) return verdict('not exactly one scope of kind workspace');
  // A service declares no scope it cannot serve: each workspace or methodology scope declares both operations.
  for (const scope of scopes.filter(item => SCOPE_KINDS.includes(item.kind))) {
    if (!opaque(scope.ref)) return verdict(`a ${scope.kind} scope ref is not opaque`);
    const missing = READ_OPERATIONS.find(name => !declaredOperation(scope.operations, name));
    if (missing) return verdict(`a ${scope.kind} scope does not declare ${missing} as {name, label, args?}`);
  }
  if (!readScopes(describe).every(scope => opaque(scope.ref))) return verdict('a read scope ref is not opaque');
  return {valid: true, reason: 'declaration matches Part A'};
}

// The envelope of v0.0.6 G1 to G3. A success names its workspace (G2) in describe's form, the opaque ref;
// {ref} without a path is accepted too. On a refusal the workspace is optional.
const workspaceNamed = value => opaque(value) || object(value) && opaque(value.ref) && !Object.hasOwn(value, 'path');
function envelope(reply) {
  if (!object(reply)) return 'reply is not an object';
  if (!nonBlank(reply.contractVersion)) return 'contractVersion missing';
  if (!opaque(reply.instance)) return 'instance missing or not opaque';
  if (reply.ok === true && !workspaceNamed(reply.workspace)) return 'workspace missing, or not an opaque ref';
  if (reply.ok === false && has(reply, 'workspace') && !workspaceNamed(reply.workspace)) return 'workspace not an opaque ref';
  return undefined;
}
// A path relative to the scope root: '/'-separated, NFC, no empty, '.' or '..' segment.
const relativePath = value => nonBlank(value) && value === value.normalize('NFC') && !/[\\\u0000-\u001f]/.test(value) &&
  !/^(?:~|[a-z]:)/i.test(value) && value.split('/').every(part => part && part !== '.' && part !== '..');
const utcTime = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value) && !Number.isNaN(Date.parse(value));
// Above a declared hashLimit sha256 is null in the tree and on a ranged read (Part A); a whole read may give
// the hash or null (Part C). At or below it, and with no hashLimit, the hash is required.
const above = (size, hashLimit) => count(hashLimit) && size > hashLimit;
const hashField = (value, size, hashLimit, {whole = false} = {}) => !above(size, hashLimit) ? hex(value)
  : whole ? value === null || hex(value) : value === null;

function entryReason(entry, {refs, hashLimit}) {
  if (!object(entry)) return 'an entry is not an object';
  if (!opaque(entry.ref)) return 'an entry ref is not opaque';
  if (!['file', 'folder'].includes(entry.kind)) return 'an entry kind is not file or folder';
  if (!relativePath(entry.path)) return 'an entry path is not relative, /-separated NFC';
  if (!nonBlank(entry.name) || entry.name !== entry.path.split('/').at(-1)) return 'an entry name is not its path\'s last segment';
  if (entry.kind === 'file') {
    if (!count(entry.size)) return 'a file without an integer size';
    if (!Object.hasOwn(entry, 'sha256') || !hashField(entry.sha256, entry.size, hashLimit)) return 'a file sha256 is not a hash at or below the hashLimit, or not null above it';
  } else if (Object.hasOwn(entry, 'size') || Object.hasOwn(entry, 'sha256')) return 'a folder carries size or sha256';
  if (!Object.hasOwn(entry, 'revision') || !(entry.revision === null || nonBlank(entry.revision))) return 'an entry revision is not a string or null';
  if (refs === 'path-derived' && entry.revision !== null) return 'an entry revision is not null under path-derived refs';
  if (!utcTime(entry.modifiedAt)) return 'an entry modifiedAt is not RFC 3339 UTC';
  return undefined;
}

// Part B: { ok: true, scope, under, entries, nextCursor, withheld } with the envelope.
export function validTreeReply(reply, {refs, hashLimit} = {}) {
  const outer = envelope(reply);
  if (outer) return verdict(outer);
  if (reply.ok !== true) return verdict('ok is not true');
  if (!opaque(reply.scope)) return verdict('scope missing or not opaque');
  if (!Object.hasOwn(reply, 'under') || !(reply.under === null || opaque(reply.under))) return verdict('under is not a ref or null');
  if (!Array.isArray(reply.entries)) return verdict('entries is not an array');
  if (!Object.hasOwn(reply, 'nextCursor') || !(reply.nextCursor === null || nonBlank(reply.nextCursor))) return verdict('nextCursor is not a string or null');
  if (!count(reply.withheld)) return verdict('withheld is not a non-negative integer');
  for (const entry of reply.entries) {
    const reason = entryReason(entry, {refs, hashLimit});
    if (reason) return verdict(reason);
  }
  return verdict();
}

// Ordering text belongs to the service and is never interpreted as a comparator.
// The traversal checks identity uniqueness here and page stability at its caller.
export const orderedEntries = entries => Array.isArray(entries) && entries.every(entry => object(entry) && nonBlank(entry.ref) && nonBlank(entry.path)) &&
  new Set(entries.map(entry => entry.ref)).size === entries.length && new Set(entries.map(entry => entry.path)).size === entries.length;

// withheld is the whole listing's count: 0 on every page before the last, the count on the last.
export function withheldOnLastPageOnly(pages) {
  if (!Array.isArray(pages) || pages.length === 0) return false;
  return pages.every((page, index) => object(page) && count(page.withheld) && (index === pages.length - 1
    ? page.nextCursor === null
    : nonBlank(page.nextCursor) && page.withheld === 0));
}

// A file URL is a path when what follows the scheme is a letter or digit in any script, a slash, a backslash or % before whitespace or <, or a bare path or drive after file:.
// One pass: each scheme match is judged from its own position with sticky expressions, and each bracket is read once.
const IPV6_HOST = /^[0-9a-f.]*:[0-9a-f:.]*(?:%.*)?$/i;
const FILE_SCHEME = /(?<![a-z0-9.-])f[\t\n\r]*i[\t\n\r]*l[\t\n\r]*e[\t\n\r]*:/gi;
const CONTROLS = /[\t\n\r]*/y;
const SLASHES = /\/[\t\n\r]*\/[\t\n\r]*/y;
const BRACKET = /\[([^[\]\s<]*)\]/y;
const HOST_OR_PATH = /(?:[^\s<]|\t)*?[\p{L}\p{N}\/\\%]/uy;
const BARE_PATH = /[a-z]\||[\/\\][\t\n\r]*[^\s<]/iy;
const at = (pattern, value, index) => {pattern.lastIndex = index; return pattern.exec(value);};
function fileUrl(value) {
  for (const match of value.matchAll(FILE_SCHEME)) {
    let index = match.index + match[0].length;
    index += at(CONTROLS, value, index)[0].length;
    const slashes = at(SLASHES, value, index);
    if (!slashes) {
      if (at(BARE_PATH, value, index)) return true;
      continue;
    }
    index += slashes[0].length;
    const bracket = at(BRACKET, value, index);
    if (bracket && !IPV6_HOST.test(bracket[1])) continue;
    if (at(HOST_OR_PATH, value, index)) return true;
  }
  return false;
}

// Part E: no absolute path and no name outside the listed entries anywhere, nested values included.
// names: the names the caller knows exist; those not among the listed entries must not appear.
export const absolutePath = value => /^\s*\//.test(value) ||
  /(?:^|[\s"'`(=:])(?:~\/|\\\\)/i.test(value) ||
  /(?<![a-z0-9])[a-z]:[\\/]/i.test(value) ||
  /[\s"'`(=:[\u201c\u201d\u2018\u2019\u00ab\u00bb\u201e]\/[^\/\s]+\//u.test(value) ||
  /(["'`])\/(?:(?!\1)[^\/\n])*?(?:(?!\1)[^\s\/])\1?\//.test(value) ||
  /[\u201c\u201d\u2018\u2019\u00ab\u00bb\u201e]\/[^\/\n"'`\u201c\u201d\u2018\u2019\u00ab\u00bb\u201e]*?[^\s\/"'`\u201c\u201d\u2018\u2019\u00ab\u00bb\u201e][\u201c\u201d\u2018\u2019\u00ab\u00bb\u201e]?\//u.test(value) ||
  fileUrl(value);
export function pathFree(value, {listed = [], names = []} = {}) {
  const allowed = new Set(listed.map(entry => entry?.name));
  const forbidden = names.filter(name => !allowed.has(name));
  const clean = item => typeof item === 'string' ? !absolutePath(item) && !forbidden.some(name => item.includes(name))
    : Array.isArray(item) ? item.every(clean)
    : !object(item) || Object.entries(item).every(([key, nested]) => !forbidden.includes(key) && clean(nested));
  return clean(value);
}

// The bytes a read reply carries, with a removed byte-order mark put back.
export function readBytes(reply) {
  const bytes = reply.encoding === 'base64' ? Buffer.from(reply.content, 'base64') : Buffer.from(reply.content, 'utf8');
  return reply.bom === true ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes]) : bytes;
}
const validUtf8 = bytes => {try {new TextDecoder('utf-8', {fatal: true}).decode(bytes); return true;} catch {return false;}};

// Part C: { ok: true, ref, path, revision, sha256, size, mediaType, encoding, content, range, bom? }.
export function validReadReply(reply, {ref, refs, hashLimit} = {}) {
  const outer = envelope(reply);
  if (outer) return verdict(outer);
  if (reply.ok !== true) return verdict('ok is not true');
  if (!opaque(reply.ref) || ref !== undefined && reply.ref !== ref) return verdict('ref is not the one asked');
  if (!relativePath(reply.path)) return verdict('path is not relative, /-separated NFC');
  if (!Object.hasOwn(reply, 'revision') || !(reply.revision === null || nonBlank(reply.revision))) return verdict('revision is not a string or null');
  if (refs === 'path-derived' && reply.revision !== null) return verdict('revision is not null under path-derived refs');
  if (!count(reply.size)) return verdict('size is not an integer');
  if (!nonBlank(reply.mediaType)) return verdict('mediaType missing');
  if (!['utf-8', 'base64'].includes(reply.encoding)) return verdict('encoding is not utf-8 or base64');
  if (typeof reply.content !== 'string') return verdict('content is not a string');
  if (!Object.hasOwn(reply, 'range')) return verdict('range missing');
  if (reply.range !== null && !(object(reply.range) && count(reply.range.offset) && count(reply.range.length))) return verdict('range is not {offset, length} or null');
  if (!Object.hasOwn(reply, 'sha256') || !hashField(reply.sha256, reply.size, hashLimit, {whole: reply.range === null})) return verdict('sha256 is not a hash at or below the hashLimit, or not null on a ranged read above it');
  if (reply.range === null ? reply.size > MAX_READ : reply.range.length > MAX_READ) return verdict('a read above 1 MiB');
  if (has(reply, 'bom') && (typeof reply.bom !== 'boolean' || reply.encoding === 'base64' && reply.bom)) return verdict('bom is not a boolean or is true on a base64 reply');
  const text = textMediaType(reply.mediaType);
  if (reply.encoding === 'utf-8') {
    if (!text) return verdict('a media type that is not text comes as utf-8');
    if (reply.content.startsWith('﻿')) return verdict('a leading byte-order mark is not removed');
  } else if (text && validUtf8(Buffer.from(reply.content, 'base64'))) return verdict('valid UTF-8 text comes as base64');
  if (reply.encoding === 'base64' && Buffer.from(reply.content, 'base64').toString('base64') !== reply.content) return verdict('content is not base64');
  if (readBytes(reply).length !== (reply.range === null ? reply.size : reply.range.length)) return verdict('content length is not the size or the range');
  return verdict();
}

// Part D: { ok: false, code, message, effect: "none" } with the envelope and no path or name.
const pathOrName = value => Array.isArray(value) ? value.some(pathOrName)
  : object(value) && Object.entries(value).some(([key, item]) => key === 'path' || key === 'name' || pathOrName(item));
const strings = value => typeof value === 'string' ? [value] : Array.isArray(value) ? value.flatMap(strings) : object(value) ? Object.values(value).flatMap(strings) : [];
export function validRefusal(reply, {sent} = {}) {
  const outer = envelope(reply);
  if (outer) return verdict(outer);
  if (reply.ok !== false) return verdict('ok is not false');
  if (!REFUSAL_CODES.includes(reply.code)) return verdict(`code ${String(reply.code)} is not in the list`);
  if (!nonBlank(reply.message)) return verdict('message missing');
  if (reply.effect !== 'none') return verdict('effect is not none');
  if (pathOrName(reply)) return verdict('a refusal carries a path or a name');
  if (!pathFree(reply)) return verdict('a refusal carries an absolute path');
  if (reply.code === 'TOO_LARGE' && !count(reply.size)) return verdict('TOO_LARGE without size');
  if (reply.code === 'INVALID_INPUT' && strings(sent).some(value => nonBlank(value) && reply.message.includes(value))) return verdict('INVALID_INPUT names a value the caller sent');
  return {valid: true, reason: `refusal ${reply.code}`};
}

// A listed entry and its read agree: null only above a declared hashLimit, and there required in the tree and on a
// ranged read; every non-null hash equals the read's own hash and, on a whole read, the hash of the bytes read.
export function hashConsistent(entry, reply, {hashLimit} = {}) {
  if (!object(entry) || !object(reply) || !count(entry.size)) return false;
  const whole = reply.range === null;
  if (!hashField(entry.sha256, entry.size, hashLimit) || !hashField(reply.sha256, entry.size, hashLimit, {whole})) return false;
  if (entry.sha256 !== null && reply.sha256 !== entry.sha256) return false;
  return reply.sha256 === null || !whole || sha256(readBytes(reply)) === reply.sha256;
}
