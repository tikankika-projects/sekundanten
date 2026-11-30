import {declarationAtLeast} from './declaration-schema.mjs';
import {validStandingLookup} from './amendment019.mjs';
import {validDeclaredAction} from './declared-actions.mjs';
/** Pure v0.0.11 syntax and binding checks. No I/O, storage or authority grant. */
import {object, has, opaque, requestRef, hex, uuid, token, name, optional, validReason, replyFields, time,
  canonical, requestDigest, REFUSAL_CODES as C8_CODES} from './v008.mjs';
export {canonical, requestDigest};
export const OPERATIONS = Object.freeze(['file.edit', 'file.move', 'file.delete']);
export const REFUSAL_CODES = Object.freeze([...C8_CODES, 'EDIT_MATCH_FAILED']);
const HISTORICAL_CODES = [...REFUSAL_CODES, 'DECLINED'];
const valid = () => ({valid: true});
const invalid = reason => ({valid: false, reason});
const input = field => ({valid: false, code: 'INVALID_INPUT', ...(field ? {field} : {})});
const text = value => typeof value === 'string' && value.isWellFormed();
const nullable = check => value => value === null || check(value);
const preRecord = ['INVALID_INPUT', 'PS_NOT_READY', 'OPERATION_MISMATCH', 'BUSY', 'OPERATION_EXPIRED'];

export function validRequest(operation, request, {lineEndings = 'as-sent'} = {}) {
  if (!OPERATIONS.includes(operation)) throw new TypeError('Unknown file operation');
  if (!['as-sent', 'lf', 'preserve'].includes(lineEndings)) throw new TypeError('Invalid lineEndings policy');
  if (!object(request) || !uuid(request.operationId)) return input('operationId');
  if (!requestRef(request.ref)) return input('ref');
  if (!hex(request.expectedRevision)) return input('expectedRevision');
  if (operation === 'file.edit') {
    if (!Array.isArray(request.edits) || !request.edits.length) return input('edits');
    for (const edit of request.edits) {
      if (!object(edit)) return input('edits');
      if (!text(edit.oldText) || !edit.oldText.length) return input('edits.oldText');
      if (!text(edit.newText)) return input('edits.newText');
      // A2 under lf: request validation precedes reservation,
      // even if a later edit removes CR.
      if (lineEndings === 'lf' && edit.newText.includes('\r')) return input('edits.newText');
    }
  }
  if (operation === 'file.move') {
    if (!requestRef(request.under)) return input('under');
    if (!name(request.name)) return input('name');
  }
  // The existing canonicaliser validates the entire JSON domain, including
  // ignored strings/keys, sparse arrays, non-finite numbers and non-JSON values.
  try {canonical(request);} catch {return input();}
  return valid();
}

const unknown = (value, known) => Object.fromEntries(Object.entries(value).filter(([key]) => !known.includes(key)));
export function semanticRequest(operation, request, options = {}) {
  if (!validRequest(operation, request, options).valid) throw new TypeError('Invalid file-operation request');
  const known = ['ref', 'operationId', 'expectedRevision'], changes = {operation};
  if (operation === 'file.edit') {
    known.push('edits'); changes.edits = request.edits.map(({oldText, newText}) => ({oldText, newText}));
  } else if (operation === 'file.move') {
    known.push('under', 'name'); Object.assign(changes, {under: request.under, name: request.name});
  }
  const extensions = unknown(request, known);
  if (operation === 'file.edit') {
    const nested = request.edits.map(edit => {const extra = unknown(edit, ['oldText', 'newText']); return Object.keys(extra).length ? extra : null;});
    if (nested.some(value => value !== null)) Object.defineProperty(extensions, 'edits', {value: nested, enumerable: true});
  }
  return {target: {ref: request.ref}, expectedRevision: request.expectedRevision, changes,
    ...(Object.keys(extensions).length ? {extensions} : {})};
}

function reasonValid(reason, code) {
  if (code === 'EDIT_MATCH_FAILED') return object(reason) && ['NO_MATCH', 'AMBIGUOUS_MATCH'].includes(reason.code) &&
    !has(reason, 'detail') && validReason(reason);
  if (!validReason(reason, code)) return false;
  return true;
}
const prohibited = ['under', 'oldText', 'newText', 'edits', 'matchCount', 'offset'];
function bounded(value) {
  if (Array.isArray(value)) return value.every(bounded);
  if (!object(value)) return typeof value !== 'string' || value.isWellFormed();
  return Object.entries(value).every(([key, child]) => key.isWellFormed() && !prohibited.includes(key) && bounded(child));
}
const RECEIPT = {operationId: uuid, requestDigest: hex, outcome: value => ['confirmed', 'conflict', 'refused', 'unknown'].includes(value),
  code: nullable(token), reason: nullable(object), currentRevision: nullable(hex), beforeRevision: nullable(hex), revision: nullable(hex),
  ref: nullable(opaque), name: nullable(name), at: time, actor: value => ['teacher', 'learner', 'system'].includes(value),
  instance: opaque, workspace: opaque, scan: value => [null, 'unscanned', 'manual', 'overridden'].includes(value)};
export function validReceipt(receipt) {
  if (!object(receipt) || !replyFields(receipt, 'receipt') || !bounded(receipt)) return invalid('receipt');
  for (const [field, check] of Object.entries(RECEIPT)) if (!has(receipt, field) || !check(receipt[field])) return invalid(field);
  if (receipt.outcome === 'confirmed') {
    if (receipt.code !== null || receipt.reason !== null || receipt.currentRevision !== null ||
        !hex(receipt.beforeRevision) || !hex(receipt.revision) || !opaque(receipt.ref) || !name(receipt.name)) return invalid('confirmed');
  } else {
    if (!HISTORICAL_CODES.includes(receipt.code) || [...preRecord, 'UNKNOWN'].includes(receipt.code)) return invalid('code');
    if (receipt.outcome === 'unknown') {
      if (receipt.code !== 'OPERATION_DRIFT' || receipt.revision !== null) return invalid('drift');
    } else {
      if (receipt.code === 'OPERATION_DRIFT' || receipt.revision !== receipt.beforeRevision ||
          (receipt.outcome === 'conflict') !== (receipt.code === 'CONFLICT')) return invalid('outcome');
    }
    if (receipt.outcome === 'conflict' ? !hex(receipt.currentRevision) : receipt.currentRevision !== null) return invalid('currentRevision');
    if (receipt.reason !== null && !reasonValid(receipt.reason, receipt.code)) return invalid('reason');
    if (['EDIT_MATCH_FAILED', 'UNSCANNABLE'].includes(receipt.code) && receipt.reason === null) return invalid('reason');
  }
  return valid();
}

export function validReply(reply, {operation, lookup = false, replay = false, instance, workspace, request} = {}) {
  if (!object(reply) || reply.contractVersion !== '0.0.11' || typeof reply.ok !== 'boolean' ||
      !replyFields(reply, 'envelope') || !bounded(reply)) return invalid('envelope');
  const early = reply.ok === false && reply.code === 'PS_NOT_READY';
  if (early ? !optional(reply, 'instance', opaque) || !optional(reply, 'workspace', opaque)
    : !opaque(reply.instance) || !opaque(reply.workspace)) return invalid('identity');
  if (instance !== undefined && reply.instance !== instance || workspace !== undefined && reply.workspace !== workspace) return invalid('binding');
  if (has(reply, 'receipt')) {
    const r = reply.receipt;
    if (!validReceipt(r).valid || r.workspace !== reply.workspace) return invalid('receipt');
    if (r.code === 'DECLINED' && operation !== 'file.delete') return invalid('historical operation');
    // A5 permits null when the admitted selector is unavailable to a refusal;
    // every non-null selector identifies the retained request's stable target.
    if (request && (r.operationId !== request.operationId || r.requestDigest !== requestDigest(semanticRequest(operation, request)) ||
        r.ref !== null && r.ref !== request.ref)) return invalid('request binding');
    if (!lookup && reply.ok === true && (r.outcome !== 'confirmed' || request && r.beforeRevision !== request.expectedRevision)) return invalid('confirmed binding');
    if (!lookup && reply.ok === true && ['file.move', 'file.delete'].includes(operation) && r.beforeRevision !== r.revision) return invalid('structural revision');
  }
  if (reply.ok) return !['code', 'effect', 'reason', 'currentRevision', 'blockingOperationId', 'confirmation', 'pendingState'].some(key => has(reply, key)) && has(reply, 'receipt') ? valid() : invalid('success');
  // Retained replay is trusted caller context, never a reply-supplied claim.
  const historicalDecline = operation === 'file.delete' && replay === true && request &&
    reply.code === 'DECLINED' && reply.receipt?.outcome === 'refused';
  if (!(REFUSAL_CODES.includes(reply.code) || historicalDecline) || reply.effect !== (['UNKNOWN', 'OPERATION_DRIFT'].includes(reply.code) ? 'unknown' : 'none')) return invalid('refusal');
  if (!optional(reply, 'reason', reason => reasonValid(reason, reply.code))) return invalid('reason');
  if (reply.code === 'UNSCANNABLE' && !has(reply, 'reason')) return invalid('reason');
  if (lookup) {
    if (!['UNKNOWN', 'NOT_FOUND', 'OPERATION_EXPIRED', 'INVALID_INPUT', 'PS_NOT_READY', 'UNAVAILABLE'].includes(reply.code) ||
        has(reply, 'receipt') || has(reply, 'currentRevision') || reply.code === 'UNAVAILABLE' && !has(reply, 'reason')) return invalid('lookup');
  } else {
    if (reply.code === 'CONFLICT' ? !hex(reply.currentRevision) || !reply.receipt || reply.currentRevision !== reply.receipt.currentRevision : has(reply, 'currentRevision')) return invalid('currentRevision');
    if (reply.receipt && (reply.receipt.code !== reply.code || reply.receipt.outcome === 'confirmed')) return invalid('receipt outcome');
    if ([...preRecord, 'UNKNOWN'].includes(reply.code) && has(reply, 'receipt')) return invalid('unsettled receipt');
    if (['CONFLICT', 'OPERATION_DRIFT', 'EDIT_MATCH_FAILED', 'NOT_WRITABLE', 'NOT_ADMITTED', 'NOT_A_FILE', 'NOT_A_FOLDER', 'TOO_LARGE', 'GATE_UNAVAILABLE', 'UNSCANNABLE', 'PUPIL_DATA'].includes(reply.code) && !has(reply, 'receipt')) return invalid('settled receipt');
  }
  if (!optional(reply, 'blockingOperationId', value => uuid(value) && reply.code === 'BUSY' && reply.reason?.code === 'UNRESOLVED_OPERATION')) return invalid('blockingOperationId');
  if (has(reply, 'confirmation')) return invalid('confirmation');
  if (has(reply, 'pendingState') && (operation !== 'file.delete' || reply.code !== 'UNKNOWN' ||
      reply.pendingState !== 'publication-uncertain')) return invalid('pendingState');
  if (lookup && operation === 'file.delete' && reply.code === 'UNKNOWN' && !has(reply, 'pendingState')) return invalid('pendingState');
  return valid();
}

/** A confirmed deletion describes preserved removal, never readable bytes.
 * The caller retains the original request and trusted session binding. */
export function deletionOutcome(reply, options = {}) {
  if (!options.request || !validReply(reply, {...options, operation: 'file.delete', lookup: false}).valid ||
      reply.ok !== true || reply.receipt.outcome !== 'confirmed') return {status: 'unknown'};
  const {ref, name, revision} = reply.receipt;
  return {status: 'removed', ref, name, revision};
}

// Prerequisites are reviewed evidence supplied by the caller, not new describe fields.
export function validPhase(evidence) {
  return object(evidence) && evidence.metadata001 === true && evidence.sharedHistory === true &&
    evidence.durableSnapshots === true ? valid() : invalid('file-operation prerequisites');
}
const MUTATIONS = ['file.write', ...OPERATIONS];
const named = (scope, family) => Array.isArray(scope?.operations) ? scope.operations.filter(op => op?.name === family) : [];
export function validWriteScopes(describe) {
  if (!object(describe) || !Array.isArray(describe.scopes) || !describe.scopes.every(object) ||
      !Array.isArray(describe.writeScopes)) return invalid('writeScopes');
  const refs = describe.scopes.map(scope => scope.ref);
  if (!refs.every(requestRef) || new Set(refs).size !== refs.length || !describe.writeScopes.every(requestRef) ||
      new Set(describe.writeScopes).size !== describe.writeScopes.length) return invalid('scope refs');
  const within = scope => {
    const seen = new Set();
    while (scope && !seen.has(scope.ref)) {
      if (scope.ref === 'scope:workspace' && scope.kind === 'workspace') return true;
      seen.add(scope.ref); scope = describe.scopes.find(parent => parent.ref === scope.parentRef);
    }
    return false;
  };
  for (const ref of describe.writeScopes) {
    const scope = describe.scopes.find(scope => scope.ref === ref);
    if (!scope || scope.available === false || !within(scope)) return invalid('scope authority');
  }
  for (const scope of describe.scopes) {
    if (scope.available === false && (!validReason(scope.reason) || scope.operations?.length)) return invalid('unavailable');
    if (!describe.writeScopes.includes(scope.ref) && MUTATIONS.some(family => named(scope, family).length)) return invalid('undeclared authority');
  }
  return valid();
}
export function validOperations(describe, inventory, trusted) {
  if (!validWriteScopes(describe).valid || !Array.isArray(inventory?.tools) || !object(trusted)) return invalid('discovery');
  if (declarationAtLeast(describe.declareAmendment,'0.0.19')) {
    const workspace=describe.scopes.filter(scope=>scope.ref==='scope:workspace'&&scope.kind==='workspace');
    const lookups=describe.scopes.flatMap(scope=>named(scope,'lookup'));
    if(workspace.length!==1||lookups.length!==1||named(workspace[0],'lookup').length!==1||!validStandingLookup(lookups[0],inventory.tools,describe.language,describe.declareAmendment))return invalid('lookup');
    if(describe.components?.some(component=>['lookup',...MUTATIONS].some(family=>named(component,family).length)))return invalid('component mutation');
    for(const scope of describe.scopes)for(const op of scope.operations??[]) {
      if(typeof op==='string'||!validDeclaredAction(op,inventory.tools,describe.language,describe.declareAmendment))return invalid('action declaration');
      if(MUTATIONS.includes(op.name)&&!describe.writeScopes.includes(scope.ref))return invalid('undeclared authority');
      if(['lookup',...MUTATIONS].includes(op.name)&&(!trusted[op.name]?.includes(op.tool)||
        (op.aliases??[]).some(alias=>!trusted[op.name]?.includes(alias)||!inventory.tools.some(t=>t.name===alias))))return invalid('untrusted family tool');
    }
    for(const scope of describe.scopes)for(const family of MUTATIONS)if(named(scope,family).length>1)return invalid('operation declaration');
    return valid();
  }
  const tools = new Set(inventory.tools.map(tool => tool?.name));
  const check = (op, family) => object(op) && op.name === family && text(op.label) && op.label.trim().length > 0 &&
    typeof op.tool === 'string' && new RegExp(`^${family === 'lookup' ? 'operation_lookup' : family.replace('.', '_')}_[a-z][a-z0-9_]*$`).test(op.tool) &&
    tools.has(op.tool) && trusted[family]?.includes(op.tool) &&
    optional(op, 'aliases', aliases => Array.isArray(aliases) && aliases.every(alias => text(alias) && tools.has(alias) && trusted[family]?.includes(alias))) &&
    optional(op, 'args', args => object(args) && !['ref', 'operationId', 'expectedRevision', 'edits', 'under', 'name', 'content', 'encoding', 'create'].some(key => has(args, key)));
  const workspace = describe.scopes.filter(scope => scope.ref === 'scope:workspace' && scope.kind === 'workspace');
  const lookups = describe.scopes.flatMap(scope => named(scope, 'lookup'));
  if (workspace.length !== 1 || lookups.length !== 1 || named(workspace[0], 'lookup').length !== 1 || !check(lookups[0], 'lookup')) return invalid('lookup');
  if (describe.components?.some(component => ['lookup', ...MUTATIONS].some(family => named(component, family).length))) return invalid('component mutation');
  for (const ref of describe.writeScopes) for (const family of MUTATIONS) {
    const entries = named(describe.scopes.find(scope => scope.ref === ref), family);
    if (entries.length > 1 || entries.length === 1 && !check(entries[0], family)) return invalid('operation declaration');
  }
  return valid();
}
export function actionOffers(describe, controllingScope, observation) {
  const allowed = validWriteScopes(describe).valid && describe.writeScopes.includes(controllingScope) && hex(observation?.revision);
  const scope = Array.isArray(describe?.scopes) ? describe.scopes.find(value => value.ref === controllingScope) : undefined;
  const offered = flag => (flag === 'editable' ? ['file.write', 'file.edit'] : [flag === 'movable' ? 'file.move' : 'file.delete'])
    .some(family => named(scope, family).length === 1);
  return Object.fromEntries(['editable', 'movable', 'deletable'].map(flag => [flag, Boolean(allowed && offered(flag) && observation[flag] === true &&
    (flag !== 'editable' || observation.range === null))]));
}
export function validActionRevisions(read, entry, expectedRevision) {
  if (!hex(expectedRevision) || read?.ok !== true || read.ref !== entry?.ref) return invalid('read');
  for (const value of [read, entry]) {
    if (!['editable', 'movable', 'deletable'].every(flag => typeof value[flag] === 'boolean')) return invalid('flags');
    if ((value.editable || value.movable || value.deletable) && value.revision !== expectedRevision) return invalid('revision');
    if (value.sha256 !== null && value.sha256 !== undefined && value.sha256 !== expectedRevision) return invalid('sha256');
  }
  if (read.range !== null && (read.editable !== false || read.editReason?.code !== 'FULL_READ_REQUIRED')) return invalid('range');
  return valid();
}

/** Bounded consumer result: retained request and trusted session are required.
 * A found receipt describes its outcome, never an inferred successful save. */
export function mutationOutcome(reply, options = {}) {
  const retainedId = options.request?.operationId ?? options.retainedOperationId;
  // Labels owe the service's actual declared language, not a caller preference.
  const declarations = Array.isArray(options.actions) ? options.actions.filter(action => validDeclaredAction(action, options.tools, options.description?.language, options.description?.declareAmendment) &&
    (!['lookup', 'replay'].includes(action.kind) || action.operationId === retainedId) && (action.kind !== 'replay' || options.request)) : [];
  const unknown = {status: 'unknown', actions: declarations.filter(action => action.kind === 'lookup')};
  if (!options.request || !options.instance || !options.workspace) return unknown;
  try {
    if (!validReply(reply, options).valid) return unknown;
    if (options.lookup && reply.receipt?.outcome === 'confirmed' && !validReply(reply, {...options, lookup: false}).valid) return unknown;
  } catch {return unknown;}
  if (reply.receipt) {
    const status = reply.receipt.outcome === 'unknown' ? 'drift' : reply.receipt.outcome;
    return {status, actions: status === 'drift' ? declarations.filter(action => action.kind !== 'replay') : declarations};
  }
  return {status: 'unknown', actions: declarations};
}
