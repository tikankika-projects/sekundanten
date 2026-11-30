import {declarationAtLeast} from './declaration-schema.mjs';
// Fabricated snapshot/display evidence for amendment 0.0.18. No live runner,
// filesystem writer, logging implementation or connector loader is supplied.
import {isDeepStrictEqual as equal} from 'node:util';
import {checkSchemaArtefact} from './declaration-schema.mjs';
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const modeValues = ['ordinary', 'developer', 'experimental'];
export const AMENDMENT018_ROWS = Object.freeze([
 ['M1', 'declare.service_mode'], ['M4', 'declare.effect_class'], ['M2', 'flows.read_only'], ['M9', 'declare.schema_artefact'], ['M10', 'declare.operation_id_field']
].map(([rule, element]) => Object.freeze({rule, element, level: 'required'})));
import {callLogObservationStatus, callLogMissingCode, validCallLogDeclaration} from './call-log.mjs';
export {validReadOnlyObservation} from './call-log.mjs';
// Check the string capacity and the allocated value; this is no general
// schema validator. The action's remaining schema requirements still apply.
export function validOperationIdField(action, allocatedId) {
 if (!Object.hasOwn(action,'operationIdField')) return true;
 const field = action.operationIdField, schema = action.inputSchema?.properties?.[field];
 if (!(action.kind === 'operation' && typeof field === 'string' && field.trim().length > 0 &&
  object(action.inputSchema?.properties) && Object.hasOwn(action.inputSchema.properties,field) &&
  !Object.hasOwn(action.args ?? {},field) && object(schema) && schema.type === 'string' && !Object.hasOwn(schema,'enum') && !Object.hasOwn(schema,'const'))) return false;
 const minimum = schema.minLength ?? 0, maximum = schema.maxLength ?? Infinity;
 if (!Number.isSafeInteger(minimum) || minimum < 0 ||
     Object.hasOwn(schema,'maxLength') && (!Number.isSafeInteger(maximum) || maximum < 1) || minimum > maximum) return false;
 if (allocatedId === undefined) return true;
 return typeof allocatedId === 'string' && allocatedId.length > 0 && allocatedId.isWellFormed() &&
  [...allocatedId].length >= minimum && [...allocatedId].length <= maximum;
}
// Harness observations identify the shown proposal and exact retained request;
// these are not service fields or evidence of a real person's choice.
export function matchesShownAct(i, action) {
 return object(i.act) && typeof i.shownRevision === 'string' &&
  i.act.actionName === action.name && i.act.revision === i.shownRevision;
}
export function matchesRetainedAct(i, action) {
 const retained = i.retainedAction;
 return matchesShownAct(i,action) && object(retained) && object(i.retained) &&
  object(i.binding) && [i.binding.service,i.binding.workspace].every(v => typeof v === 'string' && v.trim().length > 0) &&
  Object.hasOwn(i,'shownProposal') && i.shownProposal !== undefined && Object.hasOwn(retained,'proposal') &&
  // Explicit null observes an inapplicable proposal; absence is no evidence.
  (i.shownProposal === null || object(i.shownProposal)) &&
  equal(retained.action,action) && retained.revision === i.shownRevision &&
  equal(retained.person,i.person) && equal(retained.request,i.retained) &&
  equal(retained.binding,i.binding) && equal(retained.proposal,i.shownProposal);
}
export const AMENDMENT018_DEFINITIONS = {
 'declare.operation_id_field': {group:'amendment018', cases:['id-declared','id-absent','id-no-act','id-retry','id-new-act'], available:i => i.action !== undefined && i.person !== undefined, check(i,o,calls,check) {
  check(validOperationIdField(i.action, i.act ? (i.retry ? i.retained?.[i.action.operationIdField] : i.allocatedId) : undefined));
  const field = i.action.operationIdField;
  const fields = Object.keys(i.action.inputSchema.properties).filter(name => name !== field);
  const args = !i.act ? undefined : i.retry ? i.retained : {...i.person,...i.action.args,...(field ? {[field]:i.allocatedId} : {})};
  check(equal(o,{action:i.action,formFields:fields,args}));
  check(equal(calls,[...(i.act && field && !i.retry ? [{allocate:i.allocatedId}] : []),...(i.act ? [{tool:i.action.tool,args}] : [])]));
 }},
 'declare.service_mode': {group:'amendment018', cases:[...modeValues.flatMap(mode => ['local','box'].map(serving => `mode-${mode}-${serving}`)), 'mode-absent', 'mode-malformed'], available:i => i.trusted !== undefined && i.description !== undefined && i.outcome !== undefined && i.baseline !== undefined, check(i,o,calls,check) {
  const supplied = i.description.serviceMode;
  if (declarationAtLeast(i.description.declareAmendment,'0.0.18')) {
   check(modeValues.includes(supplied) && supplied === i.trusted.serviceMode);
  }
  check(equal(o.mode,modeValues.includes(supplied) ? supplied : undefined)); check(equal(o.servingMode,i.trusted.mode)); check(equal(o.recordedMode,i.description.recordedMode));
  check(equal(i.outcome,i.baseline)); check(equal(o.outcome,i.outcome)); check(calls.length === 0);
 }},
 'declare.effect_class': {group:'amendment018', cases:['effect-absent','effect-recorded-read','effect-change','effect-acted'], available:i => i.action !== undefined && i.wording !== undefined, check(i,o,calls,check) {
  check(i.action.kind === 'operation' && (!Object.hasOwn(i.action,'effectClass') || ['recorded-read','change'].includes(i.action.effectClass)));
  check(equal(o.action,i.action)); check(equal(o.wording,i.wording));
  check(equal(calls,i.act ? [{tool:i.action.tool,args:i.action.args}] : []));
 }},
 'flows.read_only': {group:'amendment018', cases:['log-initial','log-incremental','log-paged','log-rotation','log-failure','log-no-workspace','log-no-log'], available:i => i.observation !== undefined && i.canaries !== undefined, check(i,o,calls,check) {
  const modern=declarationAtLeast(i.description?.declareAmendment,'0.0.19'), declared=modern&&Object.hasOwn(i.description,'callLog');
  if(declared)check(validCallLogDeclaration(i.description.callLog,i.description.declareAmendment,i.description.language));
  const missingDirectories=declared&&['before','after'].some(side=>object(i.observation[side])&&!Object.hasOwn(i.observation[side],'directories'));
  if(missingDirectories)check.missing('CALL_LOG_DIRECTORY_SNAPSHOT_MISSING');
  else if(declared&&!Object.hasOwn(i.observation,'trustedCaller'))check.missing('CALL_LOG_CALLER_BINDING_MISSING');
  else {const status=callLogObservationStatus({...i.observation,canaries:i.canaries},declared?i.description.callLog:undefined,i.description?.declareAmendment,i.description?.language);if(status==='not testable')check.missing(callLogMissingCode(i.observation,declared?i.description.callLog:undefined));else check(status==='pass');}
  if(modern&&!declared)check(equal(i.observation.before,i.observation.after));
  check(equal(o,i.observation)); check(calls.length === 0);
 }},
 'declare.schema_artefact': {group:'amendment018', cases:['schema-artefact'], available:i => i.version !== undefined && i.schema !== undefined && i.fixtures !== undefined, async check(i,o,calls,check) {
  const result = await checkSchemaArtefact(i.version,{schema:i.schema,fixtures:i.fixtures});
  if (result.status === 'not testable') check.missing('SCHEMA_ARTEFACT_MISSING');
  else check(result.status === 'pass');
  check(equal(o,{schema:i.schema,fixtures:i.fixtures})); check(calls.length === 0);
 }}
};
