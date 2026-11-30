// v0.0.8 checking model for file.write, material.add, their receipts and lookup.
// Pure functions over plain objects: no I/O, process, SDK, runner or authority decisions.
import {createHash} from 'node:crypto';
import {canonical as canonical006} from './v006.mjs';
import {declarationAtLeast} from './declaration-schema.mjs';
import {declaredActionEvidence} from './declared-actions.mjs';
import {validTextLanguage} from './person-texts.mjs';

const object = value => value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const has = (value, key) => object(value) && Object.hasOwn(value, key);
const nonBlank = value => typeof value === 'string' && value.trim().length > 0;
const opaque = value => nonBlank(value) && value === value.trim() && !/[\\\u0000-\u001f\u007f]/.test(value) && !/^(?:\/|~|[a-z]:[\\/]|[a-z][a-z0-9+.-]*:\/\/)/i.test(value);
// Request selectors are opaque: only type, presence and well-formed text precede admission.
// Reply selectors retain the existing path-free predicate above.
const requestRef = value => typeof value === 'string' && value.length > 0 && value.isWellFormed();
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value);
const token = value => typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value);
const media = value => typeof value === 'string' && value.length <= 255 && /^[a-z0-9!#$%&'+.^_`|~-]+\/[a-z0-9!#$%&'+.^_`|~-]+$/.test(value);
const name = value => typeof value === 'string' && value.isWellFormed() && value === value.normalize('NFC') &&
  Buffer.byteLength(value, 'utf8') >= 1 && Buffer.byteLength(value, 'utf8') <= 255 && !/[/\\\p{Cc}]/u.test(value) && !/^[._]/.test(value);
const verdict = reason => reason ? {valid: false, reason} : {valid: true, reason: 'matches v0.0.8'};
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const optional = (value, key, check) => !has(value, key) || check(value[key]);

// Shared syntax only: the file operations retain these existing predicates without changing v0.0.8.
export {object, has, opaque, requestRef, hex, uuid, token, name, optional, validReason, replyFields, time};

// G2 ignores unknown members; R4's explicit payload/path prohibitions still apply
// in diagnostics at every depth. Only the actual receipt has selector slots;
// R18 reply actions use the bounded declaration-member checks below.
const forbiddenReplyFields = ['path', 'paths', 'content', 'payload', 'source', 'note', 'buffer', 'buffers',
  'finding', 'findings', 'scannerFindings', 'semanticRequest', 'preimage', 'target', 'expectedRevision', 'changes'];
const forbiddenActionContent = ['request', 'content', 'payload', 'source', 'note', 'buffer', 'buffers',
  'finding', 'findings', 'scannerFindings', 'semanticRequest', 'preimage', 'nameText'];
const declarationString = value => typeof value === 'string';
const declarationMap = (value, check) => object(value) && Object.values(value).every(check);
const actionFields = value => replyFields(value, undefined, true);
function declarationText(value) {
  return declarationString(value) || object(value) && Object.keys(value).length > 0 &&
    Object.entries(value).every(([tag, text]) => declarationString(text) &&
      validTextLanguage({language: tag, personTexts: {}}).valid && actionFields({[tag]: text}));
}
const schemaMapMembers = new Set(['properties', '$defs', 'patternProperties', 'definitions', 'dependentSchemas']);
const schemaArrayMembers = new Set(['allOf', 'anyOf', 'oneOf', 'prefixItems']);
const schemaChildMembers = new Set(['additionalProperties', 'additionalItems', 'contains', 'propertyNames',
  'unevaluatedProperties', 'unevaluatedItems', 'not', 'if', 'then', 'else']);
function actionSchemaFields(value) {
  if (!object(value)) return typeof value === 'boolean';
  return Object.entries(value).every(([key, child]) => {
    if (!actionFields({[key]: null})) return false;
    if (schemaMapMembers.has(key)) return object(child) && Object.entries(child).every(([name, schema]) =>
      (['properties', '$defs'].includes(key) || actionFields({[name]: null})) && actionSchemaFields(schema));
    if (schemaArrayMembers.has(key)) return Array.isArray(child) && child.every(actionSchemaFields);
    if (key === 'items') return Array.isArray(child) ? child.every(actionSchemaFields) : actionSchemaFields(child);
    if (schemaChildMembers.has(key)) return actionSchemaFields(child);
    // Annotations and unknown keyword values are data, never schema maps.
    return actionFields(child);
  });
}
const actionDeclarationMembers = Object.freeze({
  name: declarationString, tool: declarationString, kind: declarationString,
  operationId: declarationString, operationIdField: declarationString, revisionArg: declarationString,
  label: declarationText,
  fieldLabels: value => declarationMap(value, declarationText),
  fieldValueLabels: value => declarationMap(value, labels => declarationMap(labels, declarationText)),
  singleLine: value => declarationMap(value, entry => entry === true),
  fileInput: value => object(value) && Object.entries(value).every(([key, entry]) =>
    ['content', 'encoding', 'name'].includes(key) && declarationString(entry)),
  aliases: value => Array.isArray(value) && value.every(declarationString),
  effectClass: value => ['recorded-read', 'change'].includes(value),
  inputSchema: value => object(value) && actionSchemaFields(value),
  args: value => object(value) && actionArgsFields(value)
});
function actionArgsFields(value) {
  if (Array.isArray(value)) return value.every(actionArgsFields);
  return !object(value) || Object.entries(value).every(([key, child]) =>
    !forbiddenActionContent.includes(key) && actionArgsFields(child));
}
function replyActions(actions) {
  return Array.isArray(actions) && actions.every(action => object(action) &&
    !['request', 'nameText'].some(key => has(action, key)) &&
    Object.entries(action).every(([key, child]) => Object.hasOwn(actionDeclarationMembers, key) ?
      actionDeclarationMembers[key](child) : actionFields({[key]: child})) &&
    // A copy gives supplied strings the same text shape for this R12 check.
    // No supplied value changes; full language/inventory/retention evidence
    // remains in the existing R12/R18 rows, including missing-evidence reporting.
    declaredActionEvidence(declarationString(action.label) ? {...action, label: {en: action.label}} : action,
      undefined, 'en').status !== 'malformed');
}
function replyFields(value, location, actionSubtree = false) {
  if (Array.isArray(value)) return value.every(item => replyFields(item, undefined, actionSubtree));
  if (!object(value)) return true;
  return Object.entries(value).every(([key, child]) => location === 'envelope' && key === 'actions' ? replyActions(child) :
    !forbiddenReplyFields.includes(key) &&
    (!actionSubtree || !['request', 'nameText'].includes(key)) &&
    (location === 'receipt' || !['name', 'ref'].includes(key)) &&
    replyFields(child, location === 'envelope' && key === 'receipt' ? 'receipt' : undefined, actionSubtree));
}

export const GATE_NOTICE = Object.freeze({
  sv: 'Grindvakten är inte igång. Filer genomsöks inte efter personuppgifter innan de läggs in.',
  en: 'The gatekeeper is not running. Files are not scanned for personal data before they are added.'
});
const unscanned = () => ({confirmed: true, scan: 'unscanned', notice: GATE_NOTICE});

const declared = (operation, family, prefix) => object(operation) && operation.name === family && nonBlank(operation.label) &&
  typeof operation.tool === 'string' && new RegExp(`^${prefix}_[a-z][a-z0-9_]*$`).test(operation.tool) &&
  optional(operation, 'args', object) && optional(operation, 'aliases', aliases => Array.isArray(aliases) && aliases.every(nonBlank));
const operations = value => Array.isArray(value?.operations) ? value.operations : [];
const named = (value, family) => operations(value).filter(operation => operation?.name === family);
const namingPolicy = value => optional(value, 'createNames', policy => ['exact', 'derived'].includes(policy));
const MAX_WRITE = 1048576;
const writeLimit = value => Number.isInteger(value) && value > 0 && value <= MAX_WRITE;
const linePolicy = value => ['as-sent', 'lf', 'preserve'].includes(value);
const writePolicy = value => namingPolicy(value) && optional(value, 'writeLimit', writeLimit) && optional(value, 'lineEndings', linePolicy);

// A1–A3: W means a scope declaring file.write, not a new capability field.
// Tool inventory and trusted configuration are separate consumer checks.
export function validWriteDeclaration(describe) {
  if (!object(describe) || !Array.isArray(describe.scopes) || !Array.isArray(describe.components) ||
      !describe.scopes.every(object) || !describe.components.every(object)) return verdict('describe');
  if (!writePolicy(describe)) return verdict('write policy');
  if (!Number.isInteger(describe.receiptRetention) || describe.receiptRetention < 7) return verdict('receiptRetention');
  if (['workspace', 'methodology'].some(kind => describe.scopes.filter(scope => scope.kind === kind).length > 1)) return verdict('scope kind');
  const workspaces = describe.scopes.filter(scope => scope.kind === 'workspace');
  if (workspaces.length !== 1 || workspaces[0].ref !== 'scope:workspace') return verdict('lookup');
  const lookups = describe.scopes.flatMap(scope => named(scope, 'lookup'));
  if (lookups.length !== 1 || named(workspaces[0], 'lookup').length !== 1 ||
      !declared(lookups[0], 'lookup', 'operation_lookup') || describe.components.some(component => named(component, 'lookup').length)) return verdict('lookup');
  if (describe.components.some(component => named(component, 'file.write').length)) return verdict('file.write');
  if (describe.scopes.some(scope => scope.available === false &&
      (!validReason(scope.reason) || operations(scope).length))) return verdict('available');
  const writable = describe.scopes.filter(scope => named(scope, 'file.write').length);
  if (!writable.length) return verdict('file.write');
  const withinWorkspace = scope => {
    const seen = new Set();
    while (scope && !seen.has(scope)) {
      if (scope === workspaces[0]) return true;
      seen.add(scope);
      scope = describe.scopes.find(parent => parent.ref === scope.parentRef);
    }
    return false;
  };
  for (const scope of writable) {
    const writes = named(scope, 'file.write');
    if (writes.length !== 1 || !declared(writes[0], 'file.write', 'file_write') ||
        scope.kind === 'methodology' && !withinWorkspace(scope)) return verdict('file.write');
    if (!writePolicy(scope)) return verdict('write policy');
  }
  return verdict();
}

// This checks declaration shape only. Inventory membership and trusted native names belong to the consumer.
export function validAddDeclaration(describe) {
  if (!object(describe) || !Array.isArray(describe.components) || !Array.isArray(describe.scopes)) return verdict('describe');
  if (!namingPolicy(describe)) return verdict('createNames');
  if (!Number.isInteger(describe.receiptRetention) || describe.receiptRetention < 7) return verdict('receiptRetention');
  if (!describe.components.every(object) || !describe.scopes.every(object)) return verdict('components or scopes');
  const workspaces = describe.scopes.filter(scope => scope.kind === 'workspace');
  if (workspaces.length !== 1) return verdict('lookup');
  const lookups = describe.scopes.flatMap(scope => named(scope, 'lookup'));
  if (lookups.length !== 1 || named(workspaces[0], 'lookup').length !== 1 ||
      !declared(lookups[0], 'lookup', 'operation_lookup') || describe.components.some(component => named(component, 'lookup').length)) return verdict('lookup');
  if (describe.scopes.some(scope => named(scope, 'material.add').length)) return verdict('material.add');
  const accepting = describe.components.filter(component => named(component, 'material.add').length || has(component, 'addTarget'));
  if (!accepting.length) return verdict('material.add');
  for (const component of accepting) {
    const adds = named(component, 'material.add');
    if (adds.length !== 1 || !declared(adds[0], 'material.add', 'material_add')) return verdict('material.add');
    if (!opaque(component.addTarget)) return verdict('addTarget');
    if (!optional(component, 'addLimit', limit => Number.isInteger(limit) && limit > 0)) return verdict('addLimit');
    if (!optional(component, 'accepts', accepts => Array.isArray(accepts) && accepts.every(media))) return verdict('accepts');
    if (!namingPolicy(component)) return verdict('createNames');
  }
  return verdict();
}

// RFC 4648: canonical padding and zero pad bits; Buffer's permissive decoder alone is insufficient.
const base64 = value => typeof value === 'string' && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value) &&
  Buffer.from(value, 'base64').toString('base64') === value;
const source = value => object(value) && ['own', 'excerpt'].includes(value.kind) && optional(value, 'note', note => typeof note === 'string' && note.isWellFormed());
const invalidInput = field => ({valid: false, code: 'INVALID_INPUT', ...(field ? {field} : {})});

// JCS cannot bind a lone surrogate, even in an ignored member's name or value.
// Unknown member names never become diagnostics.
function wellFormedStrings(value) {
  if (typeof value === 'string') return value.isWellFormed();
  if (Array.isArray(value)) return value.every(wellFormedStrings);
  if (object(value)) return Object.entries(value).every(([key, child]) => key.isWellFormed() && wellFormedStrings(child));
  return true;
}

// Part B: decode strictly before applying the text policy, without normalisation.
function writeBytes(request, lineEndings) {
  if (typeof request.content !== 'string' ||
      (request.encoding === 'base64' ? !base64(request.content) : !request.content.isWellFormed())) return null;
  const bytes = Buffer.from(request.content, request.encoding === 'base64' ? 'base64' : 'utf8');
  let text;
  try {text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);} catch {return null;}
  if (text.startsWith('\ufeff') || lineEndings === 'lf' && text.includes('\r')) return null;
  return bytes;
}

export function validWriteRequest(request, {lineEndings = 'as-sent'} = {}) {
  if (!linePolicy(lineEndings)) throw new TypeError('invalid lineEndings policy');
  if (!object(request) || !uuid(request.operationId)) return invalidInput('operationId');
  // Undefined is absence in the existing plain-object builders, as on JSON's wire.
  const creating = request.create !== undefined;
  if (creating && request.ref !== undefined || !creating && request.ref === undefined) return invalidInput('ref');
  if (creating) {
    if (!object(request.create)) return invalidInput('create');
    if (!requestRef(request.create.under)) return invalidInput('create.under');
    if (!name(request.create.name)) return invalidInput('create.name');
  } else if (!requestRef(request.ref)) return invalidInput('ref');
  if (creating ? request.expectedRevision !== null : !hex(request.expectedRevision)) return invalidInput('expectedRevision');
  if (!['utf-8', 'base64'].includes(request.encoding)) return invalidInput('encoding');
  if (writeBytes(request, lineEndings) === null) return invalidInput('content');
  if (!optional(request, 'mediaType', media)) return invalidInput('mediaType');
  if (!optional(request, 'bom', value => typeof value === 'boolean')) return invalidInput('bom');
  if (!wellFormedStrings(request)) return invalidInput();
  return {valid: true};
}
export function validAddRequest(request, evidence = {}) {
  if (!object(request) || !uuid(request.operationId)) return invalidInput('operationId');
  for (const [field, check] of [['under', requestRef], ['name', name], ['mediaType', media], ['content', base64]]) {
    if (field === 'mediaType' && !has(request, field) && declarationAtLeast(evidence.declareAmendment, '0.0.29')) continue;
    if (!check(request[field])) return invalidInput(field);
  }
  if (has(request, 'source') && !source(request.source)) return invalidInput('source');
  if (!wellFormedStrings(request)) return invalidInput();
  return {valid: true};
}

// RFC 8785 for every JSON value, including ignored extension members: reuse
// v006's finite ECMAScript numbers, recursive arrays, escaping and UTF-16 ordering.
export const canonical = canonical006;
export const requestDigest = semantic => hash(Buffer.from(canonical(semantic), 'utf8'));

const unknown = (value, known) => Object.fromEntries(Object.entries(value).filter(([key]) => !known.includes(key)));
function extensions(request, known, nested = {}) {
  const collected = unknown(request, known);
  for (const [key, fields] of Object.entries(nested)) {
    if (!object(request[key])) continue;
    const extra = unknown(request[key], fields);
    if (Object.keys(extra).length) Object.defineProperty(collected, key, {value: extra, enumerable: true});
  }
  return Object.keys(collected).length ? {extensions: collected} : {};
}
export function semanticAddRequest(request, evidence = {}) {
  if (!validAddRequest(request, evidence).valid) throw new TypeError('invalid material.add request');
  return {target: {add: {under: request.under, name: request.name}}, expectedRevision: null,
    changes: {sha256: hash(Buffer.from(request.content, 'base64')), mediaType: request.mediaType ?? null,
      source: has(request, 'source') ? {kind: request.source.kind, note: request.source.note ?? null} : null},
    ...extensions(request, ['under', 'name', 'operationId', 'content', 'mediaType', 'source'], {source: ['kind', 'note']})};
}

// Part D: digest sent decoded bytes, before BOM storage or service metadata changes.
export function semanticWriteRequest(request, options = {}) {
  if (!validWriteRequest(request, options).valid) throw new TypeError('invalid file.write request');
  const creating = request.create !== undefined;
  const bytes = writeBytes(request, options.lineEndings ?? 'as-sent');
  return {target: creating ? {create: {under: request.create.under, name: request.create.name}} : {ref: request.ref},
    expectedRevision: request.expectedRevision, changes: {sha256: hash(bytes), mediaType: request.mediaType ?? null, bom: request.bom ?? null},
    ...extensions(request, ['ref', 'create', 'operationId', 'expectedRevision', 'content', 'encoding', 'mediaType', 'bom'], {create: ['under', 'name']})};
}

// The caller supplies the gate's validated observations, not scanner text.
// gate must be observed: only an explicit 'absent' accepts unscanned; a missing observation fails closed.
// verdict is 'valid' only after a decided gate reply; timeouts, errors and undecided replies are not valid.
export function classifyAdd({inputValid, gate, verdict: gateVerdict, accepted, readable, finding,
  trustedActor, workspaceOwner, route, directAct, override = false} = {}) {
  const refuse = code => ({confirmed: false, code});
  if (inputValid !== true) return refuse('INVALID_INPUT');
  if (gate !== 'absent' && (gate !== 'active' || gateVerdict !== 'valid' ||
      typeof readable !== 'boolean' || typeof finding !== 'boolean')) return refuse('GATE_UNAVAILABLE');
  if (accepted !== true) return refuse('UNSUPPORTED_FORMAT');
  if (gate === 'absent') return unscanned();
  // Trusted test-driver observations of the service-established actor and
  // validated direct act; these are never tool arguments or route-name grants.
  const ownerOverride = workspaceOwner === true && ['teacher','learner'].includes(trustedActor) && override === true &&
    object(directAct) && directAct.route === route && directAct.binding === true && directAct.lifetime === true && directAct.evidence === true &&
    (directAct.route === 'shell' && directAct.kind === 'form' ||
     directAct.route === 'client' && directAct.kind === 'host-question' && directAct.elicitation === true && directAct.connectionMode === 'local-stdio');
  if (!readable) return ownerOverride ? {confirmed: true, scan: 'unscanned'} : refuse('UNSCANNABLE');
  if (finding) return ownerOverride ? {confirmed: true, scan: 'overridden'} : refuse('PUPIL_DATA');
  return {confirmed: true, scan: null};
}

// B, C and D: bounded observations supplied by the caller, never findings or content.
// assembledSize includes metadata and a stored BOM. It is not the submitted length.
// This orders the write gate and eligibility checks only; target resolution,
// admission, revision conflicts and durable operation state remain service checks.
// protectedDocument means a service-owned internal document; pupil data never selects it.
export function classifyWrite({inputValid, assembledSize, writeLimit: limit = MAX_WRITE, gated = true,
  gate, verdict: gateVerdict, readable, finding,
  wholeRead = true, editable = true, protectedKey = null, fileTooLarge = false,
  supported = true, protectedDocument = false} = {}) {
  const refuse = code => ({confirmed: false, code});
  const notWritable = (code, detail) => ({...refuse('NOT_WRITABLE'), reason: {code, ...(detail ? {detail} : {})}});
  if (inputValid !== true || !Number.isSafeInteger(assembledSize) || assembledSize < 0 || !writeLimit(limit)) return refuse('INVALID_INPUT');
  if (assembledSize > limit) return refuse('TOO_LARGE');
  if (typeof gated !== 'boolean') return refuse('GATE_UNAVAILABLE');
  const active = gated && gate !== 'absent';
  if (active && (gate !== 'active' || gateVerdict !== 'valid' ||
      typeof readable !== 'boolean' || typeof finding !== 'boolean')) return refuse('GATE_UNAVAILABLE');
  if (wholeRead !== true) return notWritable('FULL_READ_REQUIRED');
  if (editable !== true) return notWritable('NOT_EDITABLE');
  if (protectedKey !== null) return notWritable('PROTECTED_KEY', {key: keyToken(protectedKey) ? protectedKey : 'protected'});
  if (fileTooLarge) return notWritable('FILE_TOO_LARGE');
  if (supported !== true) return notWritable('UNSUPPORTED_FORMAT');
  if (protectedDocument) return notWritable('PROTECTED_DOCUMENT');
  if (!gated) return {confirmed: true, scan: null};
  if (!active) return unscanned();
  if (gated && !readable) return refuse('UNSCANNABLE');
  if (gated && finding) return refuse('PUPIL_DATA');
  return {confirmed: true, scan: null};
}

export const REFUSAL_CODES = ['INVALID_INPUT', 'CONFLICT', 'NOT_FOUND', 'NOT_A_FILE', 'NOT_A_FOLDER', 'NOT_WRITABLE', 'NOT_ADMITTED',
  'UNAVAILABLE', 'TOO_LARGE', 'GATE_UNAVAILABLE', 'UNSUPPORTED_FORMAT', 'UNSCANNABLE', 'PUPIL_DATA', 'BUSY', 'OPERATION_MISMATCH',
  'OPERATION_EXPIRED', 'OPERATION_DRIFT', 'UNKNOWN', 'PS_NOT_READY'];
const familyReasons = [...REFUSAL_CODES, 'PROTECTED_KEY', 'FULL_READ_REQUIRED', 'FILE_TOO_LARGE', 'PROTECTED_DOCUMENT', 'NOT_EDITABLE',
  'UNRESOLVED_OPERATION', 'JOURNAL_CAPACITY', 'WORKSPACE_BINDING_CHANGED', 'OPERATION_RECORD_FULL'];
const keyToken = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(value);
// Refused-call schema evidence comes from the trusted driver, never the reply.
export function inputFieldsStatus(fields, inputSchema) {
 if (!Array.isArray(fields) || fields.length < 1 || fields.length > 16 ||
     !fields.every(field => typeof field === 'string' && field.isWellFormed() && Array.from(field).length >= 1 && Array.from(field).length <= 128 &&
      !/[\s\p{Cc}]/u.test(field) && (!field.startsWith('/') || !/~(?:[^01]|$)/.test(field) && field.slice(1).split('/').every(Boolean)))) return 'fail';
 if (inputSchema === undefined) return 'not testable';
 const resolves = field => {
  const segments = field.startsWith('/') ? field.slice(1).split('/').map(part => part.replaceAll('~1','/').replaceAll('~0','~')) : [field];
  let node = inputSchema;
  for (const segment of segments) {
   if (!object(node) || !(node.type === undefined || node.type === 'object' || Array.isArray(node.type) && node.type.includes('object')) ||
       !object(node.properties) || !Object.hasOwn(node.properties,segment)) return false;
   node = node.properties[segment];
  }
  return true;
 };
 return fields.every(resolves) ? 'pass' : 'fail';
}
export const validInputFields = (fields, inputSchema) => inputFieldsStatus(fields,inputSchema) === 'pass';
function reasonStatus(reason, code, inputSchema) {
 if (!object(reason) || !replyFields(reason) || !token(reason.code)) return 'fail';
 if (has(reason, 'message') && (typeof reason.message !== 'string' || !reason.message.isWellFormed() || Array.from(reason.message).length > 200)) return 'fail';
 if (code === 'UNAVAILABLE' && !familyReasons.includes(reason.code) && !has(reason, 'message')) return 'fail';
 let fieldsStatus = 'pass';
 if (has(reason, 'detail')) {
  const detail = reason.detail;
  if (!object(detail) || !optional(detail, 'key', keyToken) ||
      !optional(detail, 'mediaType', media) || !optional(detail, 'readableTypes', types => Array.isArray(types) && types.every(media))) return 'fail';
  if (has(detail,'fields')) {
   if (code !== 'INVALID_INPUT') return 'fail';
   fieldsStatus = inputFieldsStatus(detail.fields,inputSchema);
  }
 }
 if (reason.code === 'PROTECTED_KEY' && !keyToken(reason.detail?.key)) return 'fail';
 if ([code, reason.code].includes('UNSCANNABLE') && (!media(reason.detail?.mediaType) || !Array.isArray(reason.detail?.readableTypes))) return 'fail';
 return fieldsStatus;
}
function validReason(reason, code, inputSchema) {return reasonStatus(reason,code,inputSchema) === 'pass';}

// Native eligibility codes require a sentence; family codes may also carry fixed service text.
const validEditReason = reason => validReason(reason) && (familyReasons.includes(reason.code) || has(reason, 'message'));

// v0.0.7 Part C: base64 represents stored bytes, not mutation input. UTF-8
// replies strip and report a leading BOM, which is restored for byte binding.
function readBytes(reply) {
  if (reply.encoding === 'base64') return base64(reply.content) ? Buffer.from(reply.content, 'base64') : null;
  if (!reply.content.isWellFormed() || reply.content.startsWith('\ufeff')) return null;
  const bytes = Buffer.from(reply.content, 'utf8');
  return reply.bom === true ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes]) : bytes;
}

// A3 and Terms: general read-envelope/path validation is separate. Bind the
// eligibility observation to the listed file and prove an editable revision from
// whole stored bytes even when hashLimit suppressed sha256 or refs are path-derived.
export function validEditableRead(reply, entry) {
  if (!object(reply) || reply.ok !== true || !object(entry) || entry.kind !== 'file' ||
      !requestRef(reply.ref) || reply.ref !== entry.ref) return verdict('read or entry');
  const whole = reply.range === null;
  if (!whole && !(object(reply.range) && Number.isSafeInteger(reply.range.offset) && reply.range.offset >= 0 &&
      Number.isSafeInteger(reply.range.length) && reply.range.length >= 0)) return verdict('range');
  if (typeof reply.editable !== 'boolean') return verdict('editable');
  if (!reply.editable) {
    if (!validEditReason(reply.editReason) || !whole && reply.editReason.code !== 'FULL_READ_REQUIRED') return verdict('editReason');
    return verdict();
  }
  if (!whole || reply.editReason !== null) return verdict('range or editReason');
  if (!hex(reply.revision)) return verdict('revision');
  if (!['utf-8', 'base64'].includes(reply.encoding) || typeof reply.content !== 'string' ||
      !optional(reply, 'bom', value => typeof value === 'boolean' && (reply.encoding === 'utf-8' || value === false))) return verdict('content');
  const stored = readBytes(reply);
  if (stored === null) return verdict('content');
  if (reply.size !== stored.length || !optional(entry, 'size', size => size === stored.length)) return verdict('size');
  const revision = hash(stored);
  if (reply.revision !== revision || ![null, revision].includes(entry.revision)) return verdict('revision');
  if (![null, revision].includes(reply.sha256) || !optional(entry, 'sha256', sha256 => [null, revision].includes(sha256))) return verdict('sha256');
  return verdict();
}

export function mayOfferEdit(reply, entry) {
  return validEditableRead(reply, entry).valid && reply.editable === true;
}
const time = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
export {time as validTimestamp};
const nullable = check => value => value === null || check(value);
const RECEIPT_FIELDS = {operationId: uuid, requestDigest: hex, outcome: value => ['confirmed', 'conflict', 'refused', 'unknown'].includes(value),
  code: nullable(token), reason: nullable(value => validReason(value)), currentRevision: nullable(hex), beforeRevision: nullable(hex), revision: nullable(hex),
  ref: nullable(opaque), name: nullable(name), at: time, actor: nonBlank, instance: opaque, workspace: opaque, scan: value => value === null || ['unscanned', 'overridden'].includes(value)};
export function validReceipt(receipt) {
  if (!object(receipt) || !replyFields(receipt, 'receipt')) return verdict('receipt');
  for (const [field, check] of Object.entries(RECEIPT_FIELDS)) if (!has(receipt, field) || !check(receipt[field])) return verdict(field);
  if (receipt.outcome === 'confirmed') {
    if (receipt.code !== null || receipt.reason !== null || receipt.currentRevision !== null || !hex(receipt.revision) ||
        receipt.beforeRevision === null && (!opaque(receipt.ref) || !name(receipt.name))) return verdict('confirmed');
  } else {
    if (!REFUSAL_CODES.includes(receipt.code)) return verdict('code');
    if (receipt.outcome === 'unknown') {
      if (receipt.code !== 'OPERATION_DRIFT' || receipt.revision !== null) return verdict('drift');
    } else {
      if (['UNKNOWN', 'OPERATION_DRIFT', 'INVALID_INPUT', 'PS_NOT_READY', 'OPERATION_MISMATCH', 'BUSY', 'OPERATION_EXPIRED'].includes(receipt.code) ||
          receipt.revision !== receipt.beforeRevision) return verdict('non-confirmed revision or code');
      if ((receipt.outcome === 'conflict') !== (receipt.code === 'CONFLICT')) return verdict('conflict');
    }
    if (receipt.outcome === 'conflict' ? !hex(receipt.currentRevision) : receipt.currentRevision !== null) return verdict('currentRevision');
    if (receipt.reason !== null && !validReason(receipt.reason, receipt.code)) return verdict('reason');
    if (receipt.code === 'UNSCANNABLE' && receipt.reason === null) return verdict('reason');
  }
  return verdict();
}

function validEnvelope(reply) {
  return object(reply) && replyFields(reply, 'envelope') && reply.contractVersion === '0.0.8' &&
    (reply.code === 'PS_NOT_READY' && reply.ok === false ? optional(reply, 'instance', opaque) && optional(reply, 'workspace', opaque)
      : opaque(reply.instance) && opaque(reply.workspace));
}
export function validRefusal(reply, {inputSchema} = {}) {
  if (!validEnvelope(reply) || reply.ok !== false || !REFUSAL_CODES.includes(reply.code)) return verdict('refusal');
  const effect = ['UNKNOWN', 'OPERATION_DRIFT'].includes(reply.code) ? 'unknown' : 'none';
  if (reply.effect !== effect) return verdict('effect');
  const reasonEvidence = has(reply,'reason') ? reasonStatus(reply.reason,reply.code,inputSchema) : 'pass';
  if (reasonEvidence === 'fail') return verdict('reason');
  if (reply.code === 'UNSCANNABLE' && !has(reply, 'reason')) return verdict('reason');
  if (reply.code === 'CONFLICT' ? !hex(reply.currentRevision) : has(reply, 'currentRevision')) return verdict('currentRevision');
  if (!optional(reply, 'blockingOperationId', value => uuid(value) && reply.code === 'BUSY' && reply.reason?.code === 'UNRESOLVED_OPERATION')) return verdict('blockingOperationId');
  if (has(reply, 'receipt')) {
    const receipt = reply.receipt;
    if (!validReceipt(receipt).valid || receipt.workspace !== reply.workspace || receipt.code !== reply.code || receipt.outcome === 'confirmed') return verdict('receipt');
    if (reply.code === 'CONFLICT' && reply.currentRevision !== receipt.currentRevision) return verdict('currentRevision');
  }
  if (['CONFLICT', 'OPERATION_DRIFT'].includes(reply.code) && !has(reply, 'receipt')) return verdict('receipt');
  if (reply.code === 'UNKNOWN' && has(reply, 'receipt')) return verdict('receipt');
  if (reasonEvidence === 'not testable') return {...verdict('input schema evidence missing'),status:'not testable'};
  return verdict();
}
export function validLookupReply(reply, evidence) {
  if (!validEnvelope(reply)) return verdict('envelope');
  if (has(reply, 'currentRevision')) return verdict('currentRevision');
  if (reply.ok === true) return !['code', 'effect', 'reason', 'blockingOperationId'].some(key => has(reply, key)) &&
    validReceipt(reply.receipt).valid && reply.receipt.workspace === reply.workspace ? verdict() : verdict('settled lookup');
  const refusal = validRefusal(reply,evidence);
  if (!['UNKNOWN', 'NOT_FOUND', 'OPERATION_EXPIRED', 'INVALID_INPUT', 'PS_NOT_READY', 'UNAVAILABLE'].includes(reply.code) ||
      has(reply, 'receipt') || reply.code === 'UNAVAILABLE' && !has(reply, 'reason')) return verdict('unsettled lookup');
  return refusal.status === 'not testable' ? refusal : refusal.valid ? verdict() : verdict('unsettled lookup');
}

// Sentinels are submitted strings. Only values at a receipt's own name/ref slots are permitted selectors;
// copying those selectors elsewhere is still an echo. Object keys are checked as well as values.
export function echoes(reply, sentinels) {
  const strings = [];
  const standalone = object(reply) && has(reply, 'operationId') && has(reply, 'requestDigest') && has(reply, 'outcome');
  const walk = (value, isReceipt = false, root = false) => {
    if (typeof value === 'string') strings.push(value);
    else if (Array.isArray(value)) value.forEach(item => walk(item));
    else if (object(value)) for (const [key, child] of Object.entries(value)) {
      strings.push(key);
      if (!(isReceipt && ['name', 'ref'].includes(key) && typeof child === 'string')) walk(child, root && key === 'receipt');
    }
  };
  walk(reply, standalone, !standalone);
  return sentinels.filter(sentinel => typeof sentinel === 'string' && sentinel.length > 0 && strings.some(value => value.includes(sentinel)));
}
