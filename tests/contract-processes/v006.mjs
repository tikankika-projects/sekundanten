// v0.0.6 checking model: pure functions over plain objects. No I/O, no process,
// no SDK. Dependency-free on purpose: kit.mjs imports ELEMENTS_006 from here.
import {createHash} from 'node:crypto';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonBlank = value => typeof value === 'string' && value.trim().length > 0;
// Opaque: a selector to pass back unchanged, never a path to open.
const opaque = value => nonBlank(value) && value === value.trim() && !/[\\\u0000-\u001f]/.test(value) && !/^(?:\/|~|[a-z]:[\\/]|[a-z][a-z0-9+.-]*:\/\/)/i.test(value);
const has = (value, key) => object(value) && Object.hasOwn(value, key) && value[key] !== undefined;

export const ELEMENTS_006 = ['identity.first', 'identity.session', 'identity.restart', 'validity.shape', 'validity.workspace',
  'receipt.digest', 'receipt.revision', 'receipt.replay', 'receipt.lookup', 'receipt.canonical', 'receipt.echo',
  'profile.off', 'profile.empty', 'profile.unknown-kind', 'profile.ref', 'profile.operation'].map(element => [element, 'required']);

// JCS (RFC 8785): sorted keys by UTF-16 code units, no whitespace, ECMAScript numbers.
const ESCAPES = {'\b': '\\b', '\t': '\\t', '\n': '\\n', '\f': '\\f', '\r': '\\r', '"': '\\"', '\\': '\\\\'};
function quote(value) {
  let out = '"';
  for (let index = 0; index < value.length; index++) {
    const char = value[index], unit = value.charCodeAt(index);
    if (Object.hasOwn(ESCAPES, char)) out += ESCAPES[char];
    else if (unit < 0x20) out += `\\u${unit.toString(16).padStart(4, '0')}`;
    else if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new TypeError('JCS refuses a lone surrogate');
      out += char + value[++index];
    } else if (unit >= 0xdc00 && unit <= 0xdfff) throw new TypeError('JCS refuses a lone surrogate');
    else out += char;
  }
  return `${out}"`;
}
export function canonical(value) {
  if (value === null) return 'null';
  if (value === true || value === false) return String(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('JCS refuses NaN and Infinity');
    return Object.is(value, -0) ? '0' : String(value);
  }
  if (typeof value === 'string') return quote(value);
  if (Array.isArray(value)) return `[${Array.from(value, canonical).join(',')}]`;
  if (typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    return `{${Object.keys(value).sort().map(key => `${quote(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  throw new TypeError(`JCS refuses a ${typeof value} value`);
}
// The v0.0.6 digest excludes the actor; adapters.mjs keeps the v0.0.4 form.
export const requestDigest = semanticRequest => createHash('sha256').update(canonical(semanticRequest), 'utf8').digest('hex');

// G1: the first reply carrying instance sets it; a restart is a new session.
const notReady = reply => object(reply) && reply.ok === false && reply.code === 'PS_NOT_READY' && reply.effect === 'none';
export function session() {
  let current;
  const retired = new Set();
  return {
    get instance() {return current;},
    observe(reply) {
      if (!object(reply)) return {valid: false, reason: 'reply is not an object'};
      if (!has(reply, 'instance')) {
        if (current === undefined && notReady(reply)) return {valid: true, reason: 'PS_NOT_READY before identity'};
        return {valid: false, reason: current === undefined ? 'instance absent' : 'instance absent after identity was set'};
      }
      if (!opaque(reply.instance)) return {valid: false, reason: 'instance is not opaque'};
      if (current === undefined) {
        if (retired.has(reply.instance)) return {valid: false, reason: 'instance of an earlier process'};
        current = reply.instance;
        return {valid: true, reason: 'instance set'};
      }
      return reply.instance === current ? {valid: true, reason: 'same instance'} : {valid: false, reason: 'instance changed'};
    },
    reset() {
      if (current !== undefined) retired.add(current);
      current = undefined;
    },
  };
}
// An invalid reply is unknown: nothing shown, no retry under a new id; identity failure awaits an explicit caller action.
export const consumerOutcome = verdict => verdict.valid ? {outcome: 'observed'} : {outcome: 'unknown', show: null, retryUnderNewId: false};

// G2: the reply-shape table of CONTRACT-v0.0.6.md, as data.
const TYPES = {
  string: nonBlank, boolean: value => typeof value === 'boolean', array: Array.isArray, object,
  open: value => value !== undefined, jcs: value => value === 'jcs',
};
const field = (type, source, values) => ({type: values ? 'enum' : type, source, values, test: values ? value => values.includes(value) : TYPES[type]});
const ENVELOPE = {contractVersion: field('string', 'v0.0.4'), ok: field('boolean', 'INIT-SPEC v0.3; v0.0.6 G2'), instance: field('string', 'v0.0.6 G1')};
const REFUSAL = {code: field('string', 'v0.0.4'), effect: field('string', 'v0.0.4; v0.0.6 G2')};
const NOT_READY = {PS_NOT_READY: 'v0.0.6'};
const RECEIPT = {receipt: field('object', 'v0.0.4; v0.0.6 G3')};
const WRITE_CODES = {OPERATION_MISMATCH: 'v0.0.6', ...NOT_READY};
const shape = (success, workspace, codes, extra = {}) => ({envelope: ENVELOPE, refusal: REFUSAL, success, workspace, codes, ...extra});
export const SHAPES = {
  describe: shape({
    service: field('string', 'v0.0.4'), version: field('string', 'v0.0.4'), actor: field('string', 'v0.0.4'), purpose: field('string', 'v0.0.4'),
    objectKinds: field('array', 'v0.0.4'), extension: field('string', 'v0.0.4'), capabilities: field('array', 'v0.0.4'),
    scopes: field('array', 'v0.0.4'), components: field('array', 'v0.0.4'), canonicalisation: field('jcs', 'v0.0.6 G3'),
  }, 'ref', {DISCOVERY_BOUND: 'v0.0.5', ...NOT_READY}, {profileIn: 'scopes'}),
  list: shape({objects: field('array', 'v0.0.4'), entries: field('array', 'v0.0.4')}, 'open', NOT_READY, {profileIn: 'entries'}),
  read: shape({ref: field('open', 'v0.0.4'), content: field('open', 'v0.0.4'), revision: field('open', 'v0.0.4')}, 'open', NOT_READY),
  componentRead: shape({
    componentId: field('string', 'v0.0.4'), scopeRef: field('string', 'v0.0.4'), format: field('string', 'v0.0.4'),
    content: field('open', 'v0.0.4'), revision: field('string', 'v0.0.4'),
  }, 'open', NOT_READY),
  init: shape({
    service: field('enum', 'INIT-SPEC v0.3', ['as', 'ts', 'sek']), version: field('open', 'INIT-SPEC v0.3'), extension: field('string', 'INIT-SPEC v0.3'),
    mode: field('enum', 'INIT-SPEC v0.3', ['local', 'box']), created: field('array', 'INIT-SPEC v0.3'),
    alreadyInitialised: field('boolean', 'INIT-SPEC v0.3'), legacy: field('boolean', 'INIT-SPEC v0.3'), scopes: field('array', 'INIT-SPEC v0.3'),
  }, 'object', {PARTIAL: 'INIT-SPEC v0.3', UNKNOWN: 'INIT-SPEC v0.3', ...NOT_READY}, {always: true, step: ['PARTIAL', 'UNKNOWN']}),
  write: shape(RECEIPT, 'open', WRITE_CODES),
  lookup: shape(RECEIPT, 'open', {NOT_FOUND: 'v0.0.6', ...NOT_READY}),
  'discovery.point': shape({ref: field('string', 'v0.0.5'), unitState: field('string', 'v0.0.5')}, 'open',
    {OUTSIDE_WORKSPACE: 'v0.0.5', NOT_A_UNIT: 'v0.0.5', UNAVAILABLE: 'v0.0.5', ...NOT_READY}),
  // Adoption and archive marking are service writes with the v0.0.4 commit semantics (v0.0.5 U3, U4).
  adopt: shape(RECEIPT, 'open', WRITE_CODES),
  archive: shape(RECEIPT, 'open', WRITE_CODES),
  unarchive: shape(RECEIPT, 'open', WRITE_CODES),
};

// describe names the workspace by its opaque ref, init by {ref, path?}; elsewhere the form is open.
const workspaceRef = (value, form) => form === 'ref' ? (typeof value === 'string' ? value : undefined)
  : form === 'object' ? (object(value) ? value.ref : undefined)
  : typeof value === 'string' ? value : object(value) ? value.ref : undefined;
const sameWorkspace = (value, form, asked) => {
  const ref = workspaceRef(value, form);
  return opaque(ref) && (asked === undefined || ref === asked);
};
const missingField = (reply, fields) => Object.entries(fields).find(([name, rule]) => !has(reply, name) || !rule.test(reply[name]));

export function validReply(operation, reply, {workspace, session: current} = {}) {
  const rules = Object.hasOwn(SHAPES, operation) ? SHAPES[operation] : undefined;
  if (!rules) return {valid: false, reason: `no reply shape for ${operation}`};
  if (!object(reply)) return {valid: false, reason: 'reply is not an object'};
  if (current) {
    const identity = current.observe(reply);
    if (!identity.valid) return identity;
  }
  if (!has(reply, 'instance')) return notReady(reply) && has(reply, 'contractVersion') ? {valid: true, reason: 'PS_NOT_READY before identity'} : {valid: false, reason: 'instance absent'};
  const envelope = missingField(reply, rules.envelope);
  if (envelope) return {valid: false, reason: `${envelope[0]} missing or not ${envelope[1].type}`};
  if (!opaque(reply.instance)) return {valid: false, reason: 'instance is not opaque'};
  if (reply.ok === true) {
    if (has(reply, 'code')) return {valid: false, reason: 'ok: true beside a code'};
    const missing = missingField(reply, rules.success);
    if (missing) return {valid: false, reason: `${missing[0]} missing or not ${missing[1].type}`};
    if (!has(reply, 'workspace')) return {valid: false, reason: 'workspace missing'};
    if (!sameWorkspace(reply.workspace, rules.workspace, workspace)) return {valid: false, reason: 'workspace is not the one asked'};
    if (rules.profileIn && !reply[rules.profileIn].every(value => !object(value) || !has(value, 'profile') || profileRef(value))) return {valid: false, reason: 'profile without an opaque ref'};
    return {valid: true, reason: 'reply matches the shape'};
  }
  const refusal = missingField(reply, rules.refusal);
  if (refusal) return {valid: false, reason: `refusal ${refusal[0]} missing or not ${refusal[1].type}`};
  if (rules.always && reply.code !== 'PS_NOT_READY') {
    const missing = missingField(reply, rules.success);
    if (missing) return {valid: false, reason: `${missing[0]} missing or not ${missing[1].type}`};
    if (rules.step.includes(reply.code) && !has(reply, 'step')) return {valid: false, reason: `${reply.code} without a step`};
  }
  if (has(reply, 'workspace') && workspaceRef(reply.workspace, rules.workspace) !== null && !sameWorkspace(reply.workspace, rules.workspace, workspace)) return {valid: false, reason: 'refusal about another workspace'};
  return Object.hasOwn(rules.codes, reply.code) ? {valid: true, reason: `refusal ${reply.code}`} : {valid: true, reason: `refusal with an unknown code ${reply.code}, rendered neutrally`, neutral: true};
}

// G3: the receipt binds the request, its digest and the resulting revision.
// The receipt's instance is the one that produced it and survives a restart; the session binds through the envelope (session.observe).
export const OUTCOMES = ['confirmed', 'conflict', 'refused', 'unknown'];
const digestOf = value => {try {return requestDigest(value);} catch {return undefined;}};
export function validReceipt006(receipt, semanticRequest, {operationId = semanticRequest?.operationId, workspace, actor} = {}) {
  if (!object(receipt)) return {valid: false, reason: 'receipt is not an object', echo: 'absent'};
  const reasons = [];
  if (!nonBlank(operationId) || receipt.operationId !== operationId) reasons.push('operationId differs');
  if (receipt.requestDigest !== digestOf(semanticRequest)) reasons.push('requestDigest is not the digest of the request sent');
  if (!OUTCOMES.includes(receipt.outcome)) reasons.push('outcome outside the four');
  if (!nonBlank(receipt.beforeRevision) || !nonBlank(receipt.revision)) reasons.push('revisions missing');
  else if (receipt.outcome !== 'confirmed' && receipt.revision !== receipt.beforeRevision) reasons.push('revision moved without confirmed');
  if (!has(receipt, 'at')) reasons.push('at missing');
  if (!nonBlank(receipt.actor) || actor !== undefined && receipt.actor !== actor) reasons.push('actor missing or differs');
  if (!opaque(receipt.instance)) reasons.push('instance missing or not opaque');
  if (!has(receipt, 'workspace') || !sameWorkspace(receipt.workspace, 'open', workspace)) reasons.push('workspace missing or differs');
  let echo = 'absent';
  if (has(receipt, 'semanticRequest')) {
    echo = digestOf(receipt.semanticRequest) === receipt.requestDigest ? 'agrees' : 'disagrees';
    if (echo === 'disagrees') reasons.push('echoed semanticRequest disagrees with the digest; the digest decides');
  }
  const binding = reasons.filter(reason => !reason.startsWith('echoed'));
  return {valid: binding.length === 0, reason: reasons.join('; ') || 'receipt bound to the request', echo};
}
export const replayVerdict = (previousReceipt, newRequest) => previousReceipt?.requestDigest === digestOf(newRequest) ? 'replay' : 'mismatch';

// P1–P3: predicates over fabricated declarations; the consumer renders through presentation.mjs.
const mentions = (value, id) => typeof value === 'string' ? value === id || value.split('/').includes(id)
  : Array.isArray(value) ? value.some(item => mentions(item, id))
  : object(value) && Object.entries(value).some(([key, item]) => key === id || mentions(item, id));
// scopeDeclaration: {ref, components}; known: the service's expected profile, {active: [id], off: [id]}.
// A unit profile is presentation only: it governs the declared components, never which files are listed.
function activeOnly({ref, components = []}, {active = [], off = []}) {
  const declared = components.filter(component => component.scope?.ref === ref);
  return declared.every(component => active.includes(component.id)) &&
    !off.some(id => declared.some(component => mentions(component, id)));
}
function profileRef(scopeDeclaration) {
  return object(scopeDeclaration) && object(scopeDeclaration.profile) && opaque(scopeDeclaration.profile.ref);
}
// component: the declaration with the items the kit observed for it.
const emptyActive = component => object(component) && nonBlank(component.state) && Array.isArray(component.items) && component.items.length === 0 &&
  Array.isArray(component.operations) && component.operations.some(nonBlank);
const unknownKindRenders = component => object(component) && nonBlank(component.label);
// The service names its profile-change operation, as it supplies its expected classification (v0.0.5).
// A declared operation is {name, label, args?}; a bare string entry is a name without a label.
const profileOperationDeclared = (scope, name) => object(scope) && nonBlank(name) && Array.isArray(scope.operations) &&
  scope.operations.some(operation => object(operation) && operation.name === name && nonBlank(operation.label));
export const profileChecks = {activeOnly, profileRef, emptyActive, unknownKindRenders, profileOperationDeclared};
