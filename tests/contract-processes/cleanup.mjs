// Pure checking model for the cleanup amendment. Fabricated observations only;
// these predicates do not certify a service, supply credentials or choose a route.
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.trim().length > 0;
const verdict = reason => reason ? {valid: false, reason} : {valid: true, reason: 'matches the cleanup amendment'};
export const CLEANUP_ELEMENTS = Object.freeze(['tools.annotations', 'gate.absent_accepts', 'gate.active_fails_closed',
  'gate.unscannable_teacher', 'override.teacher_only', 'view.everything',
  'withheld.internal_only', 'profile.per_operation', 'cleanup.adoption']);
// Read-only operations, the shared unit reads included. Staging an upload part is neither
// read-only nor destructive: it replaces nothing. file.write is destructive unless replaces is false.
const readOnly = new Set(['describe', 'tree.list', 'file.read', 'lookup', 'changes', 'flows.list', 'unit.members', 'unit.log']);
const nonDestructive = new Set(['material.add', 'material.upload']);
const destructive = operation => !readOnly.has(operation.name) && !nonDestructive.has(operation.name) &&
  !(operation.name === 'file.write' && operation.replaces === false);

// No all-or-nothing operation set. Each declared operation must still name an
// inventoried tool; this never authorises an undeclared fallback writer.
export function validOperationProfile(operations, tools) {
  if (!Array.isArray(operations) || !operations.length || !Array.isArray(tools) ||
      tools.some(tool => !object(tool) || !text(tool.name))) return verdict('operation inventory');
  const names = new Set(tools.map(tool => tool.name));
  if (names.size !== tools.length || operations.some(operation => !object(operation) ||
      !text(operation.name) || !text(operation.tool) || !names.has(operation.tool))) return verdict('declared operation tool');
  return verdict();
}

// Aggregate every behaviour served by each native tool. A shared add/edit tool
// is destructive; read-only and idempotent hints hold only for every behaviour.
export function validToolAnnotations(operations, tools) {
  if (!validOperationProfile(operations, tools).valid) return verdict('operation inventory');
  for (const tool of tools) {
    const behaviours = operations.filter(operation => operation.tool === tool.name);
    if (!behaviours.length || !object(tool.annotations)) return verdict('tool annotations');
    const expected = {
      readOnlyHint: behaviours.every(operation => readOnly.has(operation.name)),
      destructiveHint: behaviours.some(destructive),
      idempotentHint: behaviours.every(operation => readOnly.has(operation.name) || operation.operationIdBound === true),
      openWorldHint: false
    };
    if (Object.entries(expected).some(([hint, value]) => tool.annotations[hint] !== value)) return verdict('tool hint');
  }
  return verdict();
}

// The service supplies internal-file classification, never a name-pattern rule.
// View preferences and the authenticated route do not change file admission.
// Classification is service evidence, checked before its admission filter.
export const validInternalClassification = files => Array.isArray(files) && files.every(file => object(file) && typeof file.internal === 'boolean')
  ? verdict() : verdict('explicit internal classification');
export function filterServiceFiles(files) {
  if (!validInternalClassification(files).valid) throw new TypeError('Missing or malformed internal classification');
  return files.filter(file => file.internal === false);
}
// Public observations are shown unchanged, including absent or malformed flags.
export const visibleFiles = files => [...files];
export function readModelFile(files, ref) {
  const file = filterServiceFiles(files).find(file => file.ref === ref);
  return file ? {ok: true, content: file.content} : {ok: false, code: 'NOT_FOUND'};
}
export function validCleanupAdoption(description) {
  return object(description) && description.cleanupAmendment === '0.0.14' &&
    !['manualGateAmendment', 'manualLevelAmendment', 'consumerRunProfile'].some(field => Object.hasOwn(description, field))
    ? verdict() : verdict('cleanup adoption');
}
