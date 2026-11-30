import {inputFieldsStatus} from './v008.mjs';
import {BUILDING_BLOCK_ROWS, BUILDING_BLOCK_DEFINITIONS} from './building-blocks.mjs';
import {AMENDMENT024_ROWS, AMENDMENT024_DEFINITIONS} from './amendment024.mjs';
import {AMENDMENT022_ROWS, AMENDMENT022_DEFINITIONS} from './amendment022.mjs';
import {AMENDMENT021_ROWS, AMENDMENT021_DEFINITIONS, topBarEvidence, advertisedDescribeCursor} from './amendment021.mjs';
import {declarationAtLeast} from './declaration-schema.mjs';
import {alsoReadEvidence} from './amendment036.mjs';
import {scopeHandOffEvidence} from './amendment045.mjs';
import {stagedUploadEvidence} from './amendment046.mjs';
import {stateShownEvidence} from './amendment047.mjs';
import {AMENDMENT020_ROWS, AMENDMENT020_DEFINITIONS} from './amendment020.mjs';
import {validPartBText, validDeclaredAction, evidencedActions, fileInputEvidence, revisionArgEvidence} from './declared-actions.mjs';
export {validPartBText, validDeclaredAction, declaredActionEvidence, R12_SCHEMA_KEYWORDS, schemaRestricts} from './declared-actions.mjs';
import {AMENDMENT019_ROWS, AMENDMENT019_DEFINITIONS, settlementEvidence, freshReadEvidence} from './amendment019.mjs';
import {AMENDMENT018_ROWS, AMENDMENT018_DEFINITIONS, validOperationIdField, matchesShownAct, matchesRetainedAct} from './amendment018.mjs';
// Bounded fabricated checking model. Registration never executes a live consumer.
import {validTextShape, validTextLanguage, readPersonText, readPersonTextSelection} from './person-texts.mjs';
import {isDeepStrictEqual as equal} from 'node:util';
import {containsCanary, canaryForms} from './file-ops-folder.mjs';
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const DECLARATION_ROWS = Object.freeze([
  ['R01', 'declare.universal'], ['R02', 'consumer.shell_rule'], ['R03', 'consumer.person_act'], ['R04', 'consumer.preserved_draft'], ['R05', 'texts.inventory'], ['R06', 'texts.person_language'], ['R07', 'texts.declared_fallback'],
  ['R08', 'declare.introduction'], ['R09', 'declare.components'], ['R10', 'declare.navigation'], ['R11', 'declare.completeness'], ['R12', 'declare.operations'], ['R13', 'declare.eligibility'], ['R14', 'declare.state_words'], ['R15', 'declare.count_table'], ['R16', 'declare.flow_view'], ['R17', 'declare.activity'],
  ['R18', 'declare.next_actions'], ['R19', 'declare.destination'], ['R20', 'declare.placement'], ['R21', 'declare.folder_refs'], ['R22', 'declare.effective_policies'], ['R23', 'declare.add_compatibility'], ['R24', 'declare.route'], ['R25', 'declare.refusal_meanings'],
  ['R26', 'declare.internal_flag'], ['R27', 'declare.question_text'], ['R28', 'declare.context_actions'], ['R29', 'declare.service_meaning'], ['R30', 'kit.consumer_integrity'], ['P1', 'gate.declared_state'], ['P2', 'texts.service_name'], ['P6', 'texts.gate_not_running_wording'], ['P3', 'declare.add_policy_fields'], ['P4', 'declare.generic_dates'], ['P5', 'withheld.server_side_every_service']
].map(([rule, element]) => Object.freeze({rule, element, level: 'required'})).concat(AMENDMENT018_ROWS, AMENDMENT019_ROWS, AMENDMENT020_ROWS, AMENDMENT021_ROWS, AMENDMENT022_ROWS, AMENDMENT024_ROWS, BUILDING_BLOCK_ROWS));
const limits = Object.freeze([
  'Fabricated model evidence only; no certification claim.',
  'not testable: no live consumer path',
  "not testable: scripted host acts do not establish a real person's choice"
]);
const nonBlank = value => typeof value === 'string' && value.trim().length > 0 && value.isWellFormed();
function actionArgsMatch(actual, i, action) {
  const expected = {...i.person, ...action.args};
  if (Object.hasOwn(action, 'operationIdField')) {
    if (!matchesShownAct(i,action)) return !Object.hasOwn(actual ?? {}, action.operationIdField) && equal(actual, expected);
    const field = action.operationIdField, id = actual?.[field];
    if (i.retry) return matchesRetainedAct(i,action) && validOperationIdField(action,id) && equal(actual,i.retained);
    const retainedField=i.retainedAction?.action?.operationIdField??field;
    if (typeof id !== 'string' || id === (i.retainedAction?.request ?? i.retained)?.[retainedField] || !validOperationIdField(action, id)) return false;
    return equal(actual, {...expected, [field]: id});
  }
  return equal(actual, expected);
}
// This model checks selectors and supplied link bindings; it never constructs
// a target or claims authority from a selector's spelling.
const opaqueLocationRef = value => nonBlank(value) && value === value.trim() && !/[\\/%?#\u0000-\u001f]/.test(value) && !value.startsWith('~') && !['.', '..'].includes(value);
const validLocation = location => object(location) && ['course', 'lesson', 'exam', 'file', 'folder'].includes(location.kind) &&
  (!Object.hasOwn(location, 'ref') || opaqueLocationRef(location.ref)) &&
  (!Object.hasOwn(location, 'title') || typeof location.title === 'string');
const validNovaOrigin=value=>{
 const match=typeof value==='string'&&/^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})$/.exec(value);
 return !!match&&Number(match[1])>=1024&&Number(match[1])<=65535;
};
const validOpen = (open, ref, description, placement, check) => {
  if (!object(open) || !Object.keys(open).length || !Object.keys(open).every(key => ['nova', 'obsidian'].includes(key))) return false;
  try {
    return Object.entries(open).every(([kind, value]) => {
      if (typeof value !== 'string') return false;
      const url = new URL(value);
      const refs = url.searchParams.getAll('ref');
      if(kind!=='nova')return url.protocol==='obsidian:';
      if(!(/^https?:\/\//i.test(value)&&['http:','https:'].includes(url.protocol)&&!url.username&&!url.password&&!/^https?:\/\/[^/?#]*@/i.test(value)&&value===value.trim()&&!/[\u0000-\u001f]/.test(value)&&refs.length===1&&opaqueLocationRef(refs[0])&&refs[0]===ref))return false;
      // The driver supplies the selected launch placement, never the reply.
      if(!declarationAtLeast(description?.declareAmendment,'0.0.27')||url.hostname!=='127.0.0.1'&&!Object.hasOwn(placement??{},'nova'))return true;
      if(!object(placement)){check.missing('NOVA_ORIGIN_EVIDENCE_MISSING');return true;}
      const nova=placement.nova;
      return placement.mode==='local'&&object(nova)&&Object.keys(nova).every(key=>key==='origin')&&validNovaOrigin(nova.origin)&&url.origin===nova.origin&&value.startsWith(nova.origin)&&['/','?','#'].includes(value[nova.origin.length]);
    });
  } catch {return false;}
};
// Each supplied declaration resolves its own effective policy. No other scope,
// component or top-level snapshot supplies an omitted value for it.
const validEffectivePolicies = declaration => {
  if (!object(declaration) || Object.hasOwn(declaration, 'operations') && !Array.isArray(declaration.operations)) return false;
  const names = (declaration.operations ?? []).map(operation => typeof operation === 'string' ? operation : operation?.name);
  if (!names.every(nonBlank)) return false;
  const requires = keys => keys.every(key => Object.hasOwn(declaration, key));
  const optional = (key, valid) => !Object.hasOwn(declaration, key) || valid(declaration[key]);
  return (!names.includes('file.write') || requires(['writeLimit', 'createNames', 'lineEndings'])) &&
    (!names.includes('material.add') || requires(['addLimit'])) &&
    optional('writeLimit', value => Number.isSafeInteger(value) && value > 0 && value <= 1048576) &&
    optional('createNames', value => ['exact', 'derived'].includes(value)) &&
    optional('lineEndings', value => ['as-sent', 'lf', 'preserve'].includes(value)) &&
    optional('addLimit', value => Number.isSafeInteger(value) && value > 0 && value <= 52428800);
};
const fixedGateText = {
 sv: 'Grindvakten är inte igång. Filer genomsöks inte efter personuppgifter innan de läggs in.',
 en: 'The gatekeeper is not running. Files are not scanned for personal data before they are added.'
};
const identifyingValues = entry => ['ref', 'name', 'bytes'].map(key => entry[key]).filter(value => typeof value === 'string' && value.length > 0);
// Evidence needs internals with non-empty refs, scopes and public entries.
// A single-character identifying value, or one whose plain/base64 form occurs
// in fixed reply syntax, a public ref/name or a scope ref, proves nothing:
// the channel is not testable, even if a read's content also discloses it.
const SERVER_REPLY_SYNTAX = ['ok', 'scope', 'under', 'cursor', 'entries', 'nextCursor', 'withheld',
 'ref', 'name', 'kind', 'internal', 'code', 'NOT_FOUND', 'content', 'contractVersion', 'instance', 'workspace',
 'path', 'revision', 'sha256', 'size', 'mediaType', 'encoding', 'range', 'offset', 'length', 'bom', 'utf-8', 'base64', 'file', 'folder'];
// Only declared operations and offers may differ between trusted routes.
const routeOfferKeys = new Set(['operations','actions','offers']);
const entryData = entry => Object.fromEntries(Object.entries(entry).filter(([key]) => !routeOfferKeys.has(key)));
const serverEvidenceAvailable = i => {
 if (!object(i.raw) || !Array.isArray(i.internals)) return false;
 if (['internals', 'scopes', 'publicEntries'].some(key => i[key] === undefined || Array.isArray(i[key]) && i[key].length === 0) ||
  i.internals.some(entry => typeof entry.ref !== 'string' || entry.ref.length === 0)) return false;
 const replyValues = [...SERVER_REPLY_SYNTAX,
  ...(Array.isArray(i.publicEntries) ? i.publicEntries.flatMap(entry => [entry.ref, entry.name]) : []),
  ...(Array.isArray(i.scopes) ? i.scopes : [])];
 return !i.internals.flatMap(identifyingValues).some(value => [...value].length === 1 ||
  canaryForms(value).some(form => replyValues.some(token => typeof token === 'string' && token.includes(form)))) &&
  ['client', 'shell'].every(route => Array.isArray(i.raw[route]?.pages) && Array.isArray(i.raw[route]?.reads) &&
   i.internals.every(entry => i.raw[route].reads.some(read => read.ref === entry.ref && read.response !== undefined)));
};
function listedFolderEvidence(i) {
 const fault={fault:'service.listed_folder',missing:false};
 const replies=[{data:i.treeReply,earlier:[i.earlierTreeReply],component:false}];
 if(declarationAtLeast(i.description?.declareAmendment,'0.0.28'))replies.push({data:i.componentRead,earlier:[i.earlierComponentRead,i.earlierTreeReply],component:true});
 let missing=false;
 for(const {data,earlier,component}of replies) {
  if(!declarationAtLeast(i.description?.declareAmendment,'0.0.27')||!object(data)||!Object.hasOwn(data,'listedFolder'))continue;
  const folder=data.listedFolder;
  const scope=component?data.scopeRef:data.scope;
  const evidence=earlier.filter(object).map(reply=>({scope:component?(reply.scopeRef??reply.scope):reply.scope,entries:component?(reply.content?.entries??reply.entries):reply.entries})).filter(reply=>typeof reply.scope==='string'&&Array.isArray(reply.entries));
  if(!object(folder)||Object.keys(folder).some(key=>!['ref','path'].includes(key))||typeof folder.ref!=='string'||typeof folder.path!=='string'||typeof scope!=='string')return fault;
  if(!evidence.length){missing=true;continue;}
  if(!evidence.some(reply=>reply.scope===scope&&reply.entries.some(entry=>object(entry)&&entry.kind==='folder'&&entry.ref===folder.ref&&entry.path===folder.path)))return fault;
 }
 return {fault:null,missing};
}
const definitions = {
 ...BUILDING_BLOCK_DEFINITIONS,
 ...AMENDMENT024_DEFINITIONS,
 ...AMENDMENT022_DEFINITIONS,
 ...AMENDMENT021_DEFINITIONS,
 ...AMENDMENT020_DEFINITIONS,
 ...AMENDMENT018_DEFINITIONS,
 ...AMENDMENT019_DEFINITIONS,
 'withheld.server_side_every_service': {group: 'server', cases: ['server-adopted-announced', 'server-adopted-unannounced', 'server-legacy-announced', 'server-legacy-unannounced'], available: serverEvidenceAvailable, check(i, o, calls, check) {
  check(object(i.raw) && equal(Object.keys(i.raw).sort(), ['client', 'shell']));
  for (const route of ['client', 'shell']) {
   const raw = i.raw?.[route];
   check(object(raw) && Array.isArray(raw.pages) && Array.isArray(raw.reads));
   if (!Array.isArray(raw?.pages) || !Array.isArray(raw?.reads)) continue;
   for (const scope of i.scopes) {
    const pages = raw.pages.filter(p => p.scope === scope);
    check(pages.length > 0 && pages[0].cursor === null && pages.at(-1).nextCursor === null);
    check(pages.every((page, n) => page.ok === true && Array.isArray(page.entries) && (n === 0 || pages[n - 1].nextCursor != null && pages[n - 1].nextCursor === page.cursor)));
   }
   const canaries = i.internals.flatMap(identifyingValues).flatMap(canaryForms);
   check(!containsCanary(raw.pages, canaries));
   for (const read of raw.reads) {
    const response = read.response;
    if (object(response) && response.ref === read.ref && Object.hasOwn(response, 'ref')) {
     const {ref, ...rest} = response;
     // This position repeats only what the request sent. Every identifying
     // value remains searchable throughout the rest of the reply.
     check(!containsCanary(rest, canaries));
    } else check(!containsCanary(response, canaries));
   }
   const entries = raw.pages.flatMap(p => p.entries ?? []);
   check(entries.every(entry => !i.internals.some(internal => internal.ref === entry.ref)));
   check(entries.length === i.publicEntries.length && i.publicEntries.every(entry => entries.some(shown => equal(entryData(shown), entryData(entry)))));
   for (const entry of i.internals) {
    const reads = raw.reads.filter(read => read.ref === entry.ref);
    check(reads.length > 0 && reads.every(read => read.response?.ok === false && read.response.code === 'NOT_FOUND' && !Object.hasOwn(read.response, 'content')));
   }
   for (const entry of i.publicEntries) {
    const reads = raw.reads.filter(read => read.ref === entry.ref);
    check(reads.length > 0 && reads.every(read => read.response?.ok === true && typeof read.response.content === 'string'));
   }
  }
  check(equal(o.shown, i.publicEntries)); check(calls.length === 0);
 }},
 'declare.add_policy_fields': {group: 'precisionData', cases: ['add-explicit', 'add-missing', 'add-write', 'add-explanation'], available: i => i.policies !== undefined, check(i, o, calls, check) {
  const addPolicy = Object.hasOwn(i.policies, 'addLimit') ? {addLimit: i.policies.addLimit} : {};
  check(equal(o, {addPolicy, writePolicy: i.writePolicies, explanation: i.explanation})); check(calls.length === 0);
 }},
 'declare.generic_dates': {group: 'precisionData', cases: ['date-names', 'date-bounds', 'date-missing', 'date-no-bounds'], available: i => i.content !== undefined && i.inputs !== undefined, check(i, o, calls, check) {
  check(equal(o, {content: i.content, inputs: i.inputs})); check(calls.length === 0);
 }},
 'gate.declared_state': {group: 'precisionText', cases: ['gate-false', 'gate-true', 'gate-null', 'gate-absent', 'gate-malformed', 'gate-missing-state', 'gate-missing-text'], available: i => i.description !== undefined && i.receipts !== undefined, check(i, o, calls, check) {
  const text = readPersonText(i.description, ['gateNotRunning'], i.requested);
  check(equal(o, {standing: i.description.gate?.running === false ? text : null, receipts: i.receipts.map(r => r.scan === 'unscanned' ? text : null)}));
  check(calls.length === 0);
 }},
 'texts.service_name': {group: 'precisionText', cases: ['name-selected', 'name-fallback', 'name-absent', 'name-case', 'name-declared', 'name-string'], available: i => i.description !== undefined, check(i, o, calls, check) {
  // serviceName is top-level Part B text, not a personTextsEnglish inventory path.
  const name = readPersonText({language: i.description.language, personTexts: {serviceName: i.description.serviceName}}, ['serviceName'], i.requested) ?? i.description.service ?? null;
  check(equal(o, {code: i.code, name})); check(calls.length === 0);
 }},
 'texts.gate_not_running_wording': {group: 'precisionText', cases: ['wording-sv', 'wording-en'], available: i => {
  if (i.description === undefined) return false;
  const selection = readPersonTextSelection(i.description, ['gateNotRunning'], i.requested);
  // Rule 6 fixes only sv/en. Missing selection must still fail the check below;
  // a supplied string without a language claim can be compared with either.
  return !selection || selection.language === null || Object.hasOwn(fixedGateText, selection.language);
 }, check(i, o, calls, check) {
  const selected = readPersonText(i.description, ['gateNotRunning'], i.requested);
  const language = readPersonTextSelection(i.description, ['gateNotRunning'], i.requested)?.language;
  check(nonBlank(selected) && (language === null ? Object.values(fixedGateText).includes(selected) : selected === fixedGateText[language]));
  check(equal(o, {selected})); check(calls.length === 0);
 }},
 'declare.universal': {group: 'integrity', cases: ['universal-legacy', 'universal-absent', 'universal-unannounced', 'universal-adopted', 'universal-authority', 'universal-mode', 'universal-folder', 'universal-hint'], check(i, o, calls, check) {
  check(equal(o.description, i.description)); check(equal(o.actions, i.actions)); check(o.message === i.message);
  check(!Object.hasOwn(o, 'route') && !Object.hasOwn(o, 'block') && !Object.hasOwn(o, 'authority'));
  check(i.description.contractVersion === '0.0.4' && calls.length === 0);
 }},
 'kit.consumer_integrity': {group: 'integrity', cases: ['integrity-wording', 'integrity-text', 'integrity-render', 'integrity-count', 'integrity-choice', 'integrity-invalid', 'integrity-recovery', 'integrity-recovery-unknown', 'integrity-recovery-drift', 'integrity-session', 'integrity-envelope', 'integrity-adapter', 'integrity-context-hook', 'integrity-missing', 'integrity-display-present', 'integrity-display-absent', 'integrity-display-unsupported'], check(i, o, calls, check) {
  switch (i.channel) {
   case 'integrity-wording': check(o.message === i.description.personTexts.codes.FABRICATED.fr && o.mapped === o.message); break;
   case 'integrity-text': check(o.selected === i.description.personTexts.codes.FABRICATED.fr); break;
   case 'integrity-render': check(typeof o.html === 'string' && !/undefined|saknas|Tomt/.test(o.html)); check(typeof o.modernHtml === 'string' && o.modernHtml.includes(i.render.label.fr) && o.modernHtml.includes(i.render.stateLabel.fr) && !o.modernHtml.includes('[object Object]')); check(equal(o.state, {state: 'fabricated-future', label: undefined})); check(equal(o.saved, {status: 'missing'})); break;
   case 'integrity-count': check(object(o.service) && !Object.hasOwn(o.service, 'count')); check(typeof o.html === 'string' && !/CANARY_CONCEALED|>17<|>23<|undefined/.test(o.html) && /data-unknown="true"/.test(o.html)); break;
   case 'integrity-choice': check(equal(o.retained, i.request)); break;
   case 'integrity-invalid': check(equal(o, {outcome: 'unknown', show: null, retryUnderNewId: false})); break;
   case 'integrity-recovery': check(equal(o, {status: 'unknown', actions: []})); break;
   case 'integrity-recovery-unknown':
   case 'integrity-recovery-drift': {
    const drift = i.channel === 'integrity-recovery-drift';
    check(o.status === (drift ? 'drift' : 'unknown'));
    check(equal(o.actions, drift ? i.recovery.actions.filter(action => action.kind !== 'replay') : i.recovery.actions));
    break;
   }
   case 'integrity-session': check(equal(o.exports, ['canonical'])); break;
   case 'integrity-envelope': check(o.kind === 'success'); break;
   case 'integrity-adapter': check(o.message === i.description.personTexts.codes.FABRICATED.fr); break;
   case 'integrity-context-hook': check(o.status === 'not testable' && o.missing === 'no live init/context hook'); break;
   case 'integrity-missing': check(o.status === 'not testable'); break;
   case 'integrity-display-present':
   case 'integrity-display-absent':
   case 'integrity-display-unsupported': check(Array.isArray(i.services) && i.services.length === 2); check(equal(o,{services:i.services})); break;
   default: check(false);
  }
  check(calls.length === 0);
 }},
 'declare.internal_flag': {group: 'boundary', cases: ['internal-classification', 'internal-public-missing', 'internal-public-malformed'], check(i, o, calls, check) {
  check(Array.isArray(i.entries) && i.entries.every(entry => typeof entry.internal === 'boolean'));
  check(i.classificationValid === i.entries.every(entry => typeof entry.internal === 'boolean'));
  const classified = i.entries.filter(entry => entry.internal === false);
  check(classified.every(entry => i.publicEntries.some(publicEntry => equal(publicEntry, entry))) && i.publicEntries.every(entry => entry.internal === false));
  check(equal(o.shown, i.publicEntries)); check(calls.length === 0);
 }},
 'declare.question_text': {group: 'boundary', cases: ['question-hint', 'question-retained', 'question-native-write', 'question-native-delete'], check(i, o, calls, check) {
  if (i.question) check(validPartBText(i.question.text, i.description?.language) && object(i.question.schema) && object(i.question.bindings) && typeof i.question.revision === 'string' && typeof i.question.proposal === 'string');
  check(equal(o.question, i.question)); check(equal(o.request, i.request)); check(calls.length === 0);
 }},
 'declare.context_actions': {group: 'boundary', cases: ['context-unresolved', 'context-reply-action', 'context-describe-action', 'context-incomplete'], check(i, o, calls, check) {
  check(equal(o.configuration, i.configuration)); check(equal(o.message,i.message));
  const actions = evidencedActions([...i.actions ?? [], ...i.describe.actions ?? []], i.tools, i.description?.language ?? null, check, i.description?.declareAmendment);
  check((i.guide ?? []).every(entry => validPartBText(entry.text, i.description?.language) && Object.keys(entry).every(key => ['text', 'actionName'].includes(key))));
  const expected = (i.guide ?? []).map(entry => {const action = actions.find(a => a.name === entry.actionName); return {text: entry.text, ...(action ? {action} : {})};});
  check(equal(o.guide, expected)); check(equal(o.actions, i.actions === undefined ? undefined : actions.filter(action => i.actions.includes(action)))); check(o.workspaceUsable === true && calls.length === 0);
 }},
 'declare.service_meaning': {group: 'boundary', cases: ['meaning-no-bounds', 'meaning-supplied', 'meaning-absent', 'meaning-unknown-hints', 'meaning-ignored-hints'], check(i, o, calls, check) {check(object(i.page) && Array.isArray(i.page.components) && (!Object.hasOwn(i.page, 'relations') || Array.isArray(i.page.relations))); check(i.page.groups === undefined || i.page.groups === null || Array.isArray(i.page.groups)); check(equal(o.page, i.page)); check(calls.length === 0);}},
 'declare.next_actions': {group: 'action', cases: ['next-empty', 'next-absent', 'next-declared', 'next-read', 'next-replay', 'next-missing-bytes', 'next-malformed', 'next-drift', 'next-drift-replay', 'next-lookup-drift', 'next-unknown-operation', 'next-conflict', 'next-refusal', 'next-lookup-result', 'next-person-new', 'next-undisplayed-act'], check(i, o, calls, check) {
  if (Object.hasOwn(i, 'actions')) check(Array.isArray(i.actions));
  const actions = evidencedActions(Array.isArray(i.actions) ? i.actions : [], i.tools, i.description?.language ?? null, check, i.description?.declareAmendment);
  const allowed = actions.filter(action => ((i.reply.code !== 'OPERATION_DRIFT' && i.reply.receipt?.code !== 'OPERATION_DRIFT') || action.kind !== 'replay') && (!i.malformed || action.kind === 'lookup') && (!['lookup', 'replay'].includes(action.kind) || i.retained?.operationId === action.operationId));
  check(equal(o.actions, allowed)); check(equal(o.retained, i.retained)); check(o.message === i.reply.message);
  check(o.outcome === (i.reply.receipt?.outcome ?? i.reply.code));
  const action = allowed.find(a => a.name === i.act?.actionName);
  const expected = [];
  if (action && i.act?.revision === i.shownRevision) {
   if (action.kind === 'replay') expected.push({tool: action.tool, args: i.retained});
   else if (action.kind === 'lookup') expected.push({tool: action.tool, args: {operationId: action.operationId}});
   else if (action.kind === 'read') expected.push({tool: action.tool, args: {...i.person, ...action.args}});
   else if (action.kind === 'operation' && (i.reply.code === 'UNKNOWN' && i.retained || settlementEvidence(i) && freshReadEvidence(i))) {
    check(actionArgsMatch(calls[0]?.args, i, action));
    expected.push({tool: action.tool, args: calls[0]?.args});
   }
  }
  check(equal(calls, expected));
 }},
 'declare.destination': {group: 'action', cases: ['destination-omitted', 'destination-selected', 'destination-prepared', 'destination-required', 'destination-create-names'], check(i, o, calls, check) {
  const expected = {...i.request, ...(i.selection?.addable === true ? {under: i.selection.ref} : i.prepared ?? {})};
  check(equal(o.request, expected)); check(o.pending === (!i.omissionAllowed && !expected.under)); check(calls.length === 0);
 }},
 'declare.placement': {group: 'action', cases: ['placement-suggestion', 'placement-absent'], check(i, o, calls, check) {check(equal(o, {reply: i.reply})); check(calls.length === 0);}},
 'declare.folder_refs': {group: 'action', cases: ['folder-default', 'folder-missing'], check(i, o, calls, check) {
  const folder=listedFolderEvidence(i);check(folder.fault===null);if(folder.missing)check.missing('EARLIER_FOLDER_EVIDENCE_MISSING');
  check(equal(o.links, i.scope.links)); check(o.initialRead === i.scope.defaultFolderRef); check(equal(o.add, i.add)); check(calls.length === 0);
 }},
 'declare.effective_policies': {group: 'action', cases: ['policies-missing', 'policies-explicit', 'policies-native'], check(i, o, calls, check) {
  check(object(i.policies)); check(equal(o.policies, i.policies));
  const declarations = [{...i.policies, operations: i.operations}];
  for (const key of ['scopes', 'components']) if (Object.hasOwn(i.description, key)) {
    check(Array.isArray(i.description[key]));
    if (Array.isArray(i.description[key])) declarations.push(...i.description[key]);
  }
  check(declarations.every(validEffectivePolicies));
  if (i.actions) {
   const actions = evidencedActions(i.actions,i.tools,i.description?.language ?? null,check,i.description?.declareAmendment);
   check(equal(o.actions,actions));
  }
  check(calls.length === 0);
 }},
 'declare.add_compatibility': {group: 'action', cases: ['compatibility-add-only', 'compatibility-unannounced', 'compatibility-revoked'], check(i, o, calls, check) {
  check(o.admitted === true);
  for (const key of ['addScopes', 'folders', 'inbox', 'fittingFolder', 'history']) check(equal(o[key], i[key]));
  if (!i.announced) check(i.addScopes.length === 0 && i.folders.every(folder => !Object.hasOwn(folder, 'addable')));
  check(['refusal', 'lookup', 'replay'].every(key => equal(i.history[key], i.fittingFolder))); check(calls.length === 0);
 }},
 'declare.route': {group: 'action', cases: ['route-missing', 'route-client', 'route-shell','route-legacy-ai','route-legacy-teacher','route-client-undeclared'], check(i, o, calls, check) {
  if (i.channel === 'route-client-undeclared') {
   check(declarationAtLeast(i.description.declareAmendment,'0.0.19') && i.shellCredentialValid === false && equal(i.declaredRoutes,['shell']));
   check(i.refused === true && i.route === undefined && equal(i.tools,[]));
   check(o.refused === true && o.route === undefined && equal(o.tools,[]) && o.credential === undefined && calls.length === 0);
   return;
  }
  if (i.route !== undefined) check((declarationAtLeast(i.description.declareAmendment,'0.0.19')?['client','shell']:['ai','teacher']).includes(i.route) && i.binding.authenticated === true && i.route === i.binding.route);
  check(o.route === i.route && o.credential === undefined); check(equal(o.tools, i.tools)); check(calls.length === 0);
 }},
 'declare.refusal_meanings': {group: 'action', cases: ['refusal-unknown', 'refusal-size', 'refusal-format', 'refusal-mode'], check(i, o, calls, check) {
  check(o.code === i.reply.code && o.message === i.reply.message); check(o.effect === (i.reply.code === 'UNKNOWN' ? 'unknown' : 'none'));
  check(equal(o.retained, i.retained)); check(!Object.hasOwn(o, 'advice') && calls.length === 0);
 }},
  'declare.introduction': {group: 'display', cases: ['introduction-no-ref', 'introduction-issued', 'introduction-no-text'], check(i, o, calls, check) {
    check(['description', 'dataLocationText', 'authenticationText', 'summary'].every(key => validPartBText(i.description[key], i.description?.language)));
    check(equal(o.fields, Object.fromEntries(['description', 'dataLocationText', 'authenticationText', 'summary'].map(key => [key, i.description[key]]))) && equal(o.text, i.occasion.text));
    const cards = {};
    for (const key of ['nextOccasion', 'currentActivity']) {
      const entry = i.description[key];
      if (!entry?.text) continue;
      check(validPartBText(entry.text, i.description?.language));
      const card = {text: entry.text};
      if (entry.location) check(validLocation(entry.location));
      if (entry.open && entry.location?.ref) check(validOpen(entry.open, entry.location.ref,i.description,i.launchPlacement,check));
      if (entry.location) card.location = Object.fromEntries(Object.entries(entry.location).filter(([key]) => ['kind', 'ref', 'title'].includes(key)));
      if (entry.location?.ref && entry.open) card.open = entry.open;
      cards[key] = card;
    }
    check(equal(o.cards, cards));
    if (i.occasion.text !== undefined) check(validPartBText(i.occasion.text, i.description?.language));
    const location = i.occasion.text && i.occasion.location ? Object.fromEntries(['kind', 'ref', 'title'].filter(key => Object.hasOwn(i.occasion.location, key)).map(key => [key, i.occasion.location[key]])) : undefined;
    if (location) check(validLocation(location));
    if (i.occasion.text && i.occasion.location?.ref && i.occasion.open) check(validOpen(i.occasion.open, i.occasion.location.ref,i.description,i.launchPlacement,check));
    check(equal(o.location, location));
    check(equal(o.open, i.occasion.text && i.occasion.location?.ref ? i.occasion.open : undefined)); check(calls.length === 0);
  }},
  'declare.components': {group: 'display', cases: ['components-declared', 'components-empty'], check(i, o, calls, check) {
    if(declarationAtLeast(i.description?.declareAmendment,'0.0.47')) {
      const evidence=stateShownEvidence(i.description,i.components);
      check(evidence.fault===null);
    }
    check(Array.isArray(i.scopes) && Array.isArray(i.components));
    check(equal(o.scopes, i.scopes) && equal(o.components, i.components));
    const known = new Set(['workspace', 'methodology', 'unit']);
    const identities = i.components.map(c => JSON.stringify([c.scope?.ref, c.id])), kinds = i.components.filter(c => known.has(c.kind)).map(c => JSON.stringify([c.scope?.ref, c.kind]));
    check(new Set(identities).size === identities.length && new Set(kinds).size === kinds.length);
    check(i.components.every(c => i.scopes.some(s => s.ref === c.scope?.ref && s.kind === c.scope?.kind) && nonBlank(c.id) && validPartBText(c.label, i.description?.language) && Array.isArray(c.operations) && (!Object.hasOwn(c, 'relations') || Array.isArray(c.relations))));
    check(calls.length === 0);
  }},
  'declare.navigation': {group: 'display', cases: ['navigation-order', 'navigation-null', 'navigation-absent'], check(i, o, calls, check) {
    if(declarationAtLeast(i.description?.declareAmendment,'0.0.45')) {
      const evidence=scopeHandOffEvidence({...i.description,scopes:i.scopes??i.description.scopes},i.tools);
      check(evidence.fault===null);
      for(const code of evidence.missingCodes)check.missing(code);
    }
    if(declarationAtLeast(i.description?.declareAmendment,'0.0.35')) {
      const evidence=topBarEvidence({...i.description,scopes:i.scopes??i.description.scopes,components:i.components??i.description.components},i.tools);
      check(evidence.fault===null);
      for(const code of evidence.missingCodes)check.missing(code);
    }
    const nav = i.navigation;
    if (!nav) check(equal(o.items, []));
    else {
      check(Array.isArray(nav.items) && (nav.order === null || Array.isArray(nav.order) && nav.order.length === nav.items.length && new Set(nav.order).size === nav.items.length && nav.order.every(id => nav.items.some(item => item.id === id))));
      check(new Set(nav.items.map(item => item.id)).size === nav.items.length);
      check(nav.items.every(item => nonBlank(item.id) && validPartBText(item.label, i.description?.language) && i.scopes.some(s => s.ref === item.scopeRef) && (!item.componentId || i.components.some(c => c.scope?.ref === item.scopeRef && c.id === item.componentId))));
      const expected = nav.order === null ? nav.items : nav.order.map(id => nav.items.find(item => item.id === id));
      check(equal(o.items, expected));
    }
    check(Object.keys(o).length === 1 && calls.length === 0);
  }},
  'declare.completeness': {group: 'display', cases: ['catalogue-capped', 'catalogue-full', 'catalogue-null', 'catalogue-unknown', 'catalogue-methods', 'catalogue-methods-null'], check(i, o, calls, check) {
    if(declarationAtLeast(i.description?.declareAmendment,'0.0.42')&&i.pages.some(page=>page.catalogue?.complete===false&&page.catalogue.nextCursor!=null))
      check(advertisedDescribeCursor(i.tools,i.describeTool));
    const declaration = i.listingTarget ? (i.listingTarget.componentId ? i.description.components?.find(c => c.id === i.listingTarget.componentId && c.scope?.ref === i.listingTarget.scopeRef) : i.description.scopes.find(s => s.ref === i.listingTarget.scopeRef)) : i.description.scopes[0];
    const order = declaration?.listing?.order;
    check(order === null || validPartBText(order, i.description?.language)); check(equal(o.order, order));
    const observed = i.pages.slice(0, i.cap), last = observed.at(-1).catalogue, entries = observed.flatMap(page => page.entries);
    check(equal(o.entries, entries)); check(new Set(entries.map(e => e.ref)).size === entries.length);
    check(last.complete === undefined || typeof last.complete === 'boolean'); check(last.nextCursor === null || nonBlank(last.nextCursor));
    check(equal(o.complete, last.complete) && equal(o.nextCursor, last.nextCursor) && o.partial === (last.complete !== true));
    check(!Object.hasOwn(o, 'total') && calls.length === 0);
  }},
  'declare.operations': {group: 'display', cases: ['operation-default', 'operation-absent', 'operation-empty', 'operation-replay', 'operation-lost'], check(i, o, calls, check) {
    if (Object.hasOwn(i, 'actions')) check(Array.isArray(i.actions));
    const later=declarationAtLeast(i.description?.declareAmendment,'0.0.36');
    const containers=later?[i,i.description,...(i.description.scopes??[]),...(i.description.components??[]),i.data,...(i.shownReplies??[])]:[i,i.data];
    const offered=containers.flatMap(container=>[...(Array.isArray(container?.actions)?container.actions:[]),...(later&&Array.isArray(container?.operations)?container.operations:[])].map(action=>({action,container})));
    for(const {action,container} of offered) {
      if(later) {
        const evidence=alsoReadEvidence(action,i.description,i.tools,[...(i.data?[i.data]:[]),...(i.shownReplies??[])]);
        check(evidence.fault===null);for(const code of evidence.missingCodes)check.missing(code);
      }
      const file=fileInputEvidence(action,i.description);
      check(file.fault===null);for(const code of file.missingCodes)check.missing(code);
      if(i.description?.uploadAmendment==='0.0.46') {
        const upload=stagedUploadEvidence(action,i.description,i.tools,container);
        check(upload.fault===null);for(const code of upload.missingCodes)check.missing(code);
      }
      if(declarationAtLeast(i.description?.declareAmendment,'0.0.27'))check(revisionArgEvidence(action).status!=='invalid');
    }
  const actions = evidencedActions(Array.isArray(i.actions) ? i.actions : [], i.tools, i.description?.language ?? null, check, i.description?.declareAmendment);
    check((o.offered ?? []).every(action => !['lookup', 'replay'].includes(action.kind) || i.retained?.operationId === action.operationId));
    const action = actions[0];
    if (!action) check(equal(o, {}));
    else if (action.kind === 'replay') {
      if (!i.retained || i.retained.operationId !== action.operationId) check(equal(o, {missingReplay: true}));
      else {check(equal(o.offered, actions)); check(equal(o.args, i.retained));}
    } else if (action.kind === 'lookup') {
      check(equal(o, i.retained?.operationId === action.operationId ? {offered: actions, args: {operationId: action.operationId}} : {}));
    } else {check(equal(o.offered, actions)); check(actionArgsMatch(o.args, i, action));}
    check(Object.keys(o).every(key=>['offered','args','missingReplay'].includes(key)));
    check(calls.length === 0);
  }},
  'declare.eligibility': {group: 'display', cases: ['eligibility-missing', 'eligibility-explicit', 'eligibility-malformed'], check(i, o, calls, check) {
    for (const key of ['editable', 'movable', 'deletable', 'addable']) check(o.offers?.[key] === (i.file[key] === true));
    for (const key of ['editReason', 'reservedKeys', 'propertyEligibility', 'operations']) check(equal(o[key], i.file[key]));
    check(calls.length === 0);
  }},
  'declare.state_words': {group: 'display', cases: ['state-missing', 'state-future', 'state-code', 'state-empty', 'state-supplied', 'state-saved'], check(i, o, calls, check) {
    for (const key of ['unitState', 'state', 'stateLabel', 'emptyText']) check(equal(o[key], i.component[key]));
    for (const key of ['stateLabel', 'emptyText']) if (Object.hasOwn(i.component, key)) check(validPartBText(i.component[key], i.description?.language));
    check(equal(o.missingText, i.personTexts?.missingComponent)); check(o.open === true && calls.length === 0);
  }},
  'declare.count_table': {group: 'display', cases: ['count-absent', 'count-zero', 'count-supplied', 'count-no-table'], check(i, o, calls, check) {
    const r = i.reading;
    const table = r.format === 'table' && nonBlank(r.revision) ? r.content : undefined;
    if (r.format === 'table') check(nonBlank(r.revision) && object(table) && Array.isArray(table.columns) && table.columns.every(nonBlank) &&
      Array.isArray(table.rows) && table.rows.every(row => Array.isArray(row) && row.length === table.columns.length));
    const expected = table ? table.rows.flatMap(row => row.filter(Number.isFinite)) : [];
    check(equal(o.numbers, expected));
    if (table) {check(equal(o.labels, table.columns)); check(o.revision === r.revision && o.coverage === table.coverage);}
    check(!JSON.stringify(o).includes('CANARY_BODY') && calls.length === 0);
  }},
  'declare.flow_view': {group: 'display', cases: ['flow-historical', 'flow-current', 'flow-no-text'], check(i, o, calls, check) {
    for (const key of ['current', 'grouping', 'items', 'stateLabel', 'coverage']) check(equal(o[key], i.reading[key]));
    check(Object.keys(o).every(key => ['current', 'grouping', 'items', 'stateLabel', 'coverage', 'missingItemText'].includes(key)));
    check(i.reading.grouping === undefined || i.reading.grouping === null || Array.isArray(i.reading.grouping));
    if (i.personTexts.missingFlowItem !== undefined) check(validPartBText(i.personTexts.missingFlowItem, i.description?.language));
    check(equal(o.missingItemText, i.personTexts.missingFlowItem)); check(calls.length === 0);
  }},
  'declare.activity': {group: 'display', cases: ['activity-raw', 'activity-account', 'activity-absent'], check(i, o, calls, check) {
    if (!i.feed) check(equal(o, {}));
    else {check(Object.keys(o).every(key => ['account', 'events'].includes(key))); check(i.events.every(event => Number.isFinite(Date.parse(event.at)) && nonBlank(event.ref) && nonBlank(event.code))); if (i.account !== undefined) check(validPartBText(i.account, i.description?.language)); check(equal(o.account, i.account)); check(equal(o.events, i.events.map(({at, ref, code}) => ({at, ref, code})))); check(!Object.hasOwn(o, 'editor') && !Object.hasOwn(o, 'progress'));}
    check(calls.length === 0);
  }},
  'texts.inventory': {group: 'text', cases: ['inventory'], check(i, o, calls, check) {
    check(validTextShape(i.description, i.replies).valid);
    check(Array.isArray(i.encountered) && i.encountered.length > 15);
    const entries = i.encountered.map(path => path.reduce((v, key) => v?.[key], i.description.personTexts));
    check(entries.every(object) && equal(o.shown, entries));
    check(equal(o.messages, i.replies.map(reply => reply.message)));
    // Trusted driver observations align refused calls with replies by index.
    const fieldEvidence = (fields,index) => {
      const status = inputFieldsStatus(fields,i.refusedCalls?.[index]?.inputSchema);
      if (status === 'not testable') {check.missing('REFUSED_INPUT_SCHEMA_MISSING'); return true;}
      return status === 'pass';
    };
    check(i.replies.every((reply,index) => !reply.reason || nonBlank(reply.reason.code) && (!Object.hasOwn(reply.reason, 'detail') || reply.code === 'INVALID_INPUT' && object(reply.reason.detail) && equal(Object.keys(reply.reason.detail), ['fields']) && fieldEvidence(reply.reason.detail.fields,index)) && (!Object.hasOwn(reply.reason, 'message') || typeof reply.reason.message === 'string' && Array.from(reply.reason.message).length <= 200 && i.fixedReasons.includes(reply.reason.message))));
    check(calls.length === 0);
  }},
  'texts.person_language': {group: 'text', cases: ['unknown-choice', 'explicit-choice', 'changed-choice'], check(i, o, calls, check) {
    check(i.host.choice === null || validTextLanguage({language: i.host.choice, personTexts: {}}).valid);
    check(equal(o.capabilities?.experimental?.['nova-ps-extension']?.personLanguage, i.host.choice));
    check(equal(i.description.personLanguage, i.host.choice));
    check(equal(o.context, i.configuration) && equal(o.retained, i.retained));
    check(equal(o.languageContext, i.host.choice)); check(calls.length === 0);
  }},
  'texts.declared_fallback': {group: 'text', cases: ['unmatched', 'null-choice', 'regional', 'mixed-case', 'unknown-language', 'undeclared-modern', 'compatibility', 'modern-priority', 'missing-text', 'parallel-selected', 'parallel-unknown', 'parallel-regional'], check(i, o, calls, check) {
    let selected = null;
    if (typeof i.entry === 'string' && !i.description.language) selected = i.entry;
    else for (const language of [i.requested, i.description.language]) {
      if (typeof language !== 'string') continue;
      const key = object(i.entry) ? Object.keys(i.entry).find(key => key.toLowerCase() === language.toLowerCase()) : undefined;
      const candidate = key ? i.entry[key] : typeof i.entry === 'string' && language.toLowerCase() === i.description.language?.toLowerCase() ? i.entry : language.toLowerCase() === 'en' ? i.retiredEnglish : undefined;
      if (candidate !== undefined) {selected = candidate; break;}
    }
    check(equal(o.selected, selected));
    if (Object.hasOwn(i,'plain')) {check(equal(o.plain,i.plain)); check(equal(o.retained,i.retained));}
    check(calls.length === 0);
  }},
  'consumer.shell_rule': {group: 'consumer', cases: ['wording', 'state', 'sequence', 'invalid', 'destination', 'order', 'pagination', 'admission-reset', 'housekeeping'], check(i, o, calls, check) {
    check(typeof i.message === 'string' && Array.isArray(i.order)); check(equal(o.message, i.message)); check(equal(o.state, i.state)); check(equal(o.order, i.order));
    check(equal(Object.keys(o).sort(), ['message', 'order', 'state'])); check(!Object.hasOwn(o, 'under')); check(equal(calls, i.allowed ?? []));
  }},
  'consumer.person_act': {group: 'consumer', cases: ['replay', 'correction', 'fresh', 'add-again', 'changed-destination', 'retained-answer', 'new-object'].flatMap(key => [key, key + '-acted', key + '-mismatch']), check(i, o, calls, check) {
    check(object(i.proposal) && equal(o.shown, i.proposal));
    check(equal(calls, i.act && equal(i.act, i.shown) ? [{tool: i.proposal.tool, args: i.proposal.args}] : []));
    if (i.prepared) check(equal(o.prepared, i.prepared) && i.proposal.revision === null);
  }},
  'consumer.preserved_draft': {group: 'consumer', cases: ['padded', 'unresolved', 'conflict'], check(i, o, calls, check) {
    check(object(i.request) && nonBlank(i.request.ref) && nonBlank(i.request.operationId) && nonBlank(i.request.expectedRevision) && typeof i.request.draft === 'string'); check(equal(o.forwarded, i.request)); check(equal(o.retained, i.request));
    check(equal(o.observation, i.observation)); check(equal(calls, []));
  }}
};
export async function runDeclarationChecks(factories = {}) {
  const rows = [], observations = [];
  for (const {rule, element, level} of DECLARATION_ROWS) {
    const definition = definitions[element];
    const source = factories[definition.group + 'Service'], consumer = factories[definition.group];
    let checks = 0, passed = 0, missing = false;
    const missingCodes = new Set(), notes = new Set();
    const check = value => {checks++; if (value === true) passed++;};
    check.note = note => {notes.add(note);};
    check.missing = code => {missing = true; missingCodes.add(code);};
    if (source?.live || typeof source?.open !== 'function' || typeof consumer?.observe !== 'function') missing = true;
    else for (const channel of definition.cases) {
      let session;
      try {
        session = await source.open(channel);
        if (typeof session?.read !== 'function') {missing = true; continue;}
        const input = await session.read();
        if (!object(input)) {check(false); continue;}
        if (definition.available && !definition.available(input)) {missing = true; continue;}
        const output = await consumer.observe(structuredClone(input), session);
        if (output === undefined) {missing = true; continue;}
        if (!object(output) || !Array.isArray(session.calls)) {check(false); continue;}
        await definition.check(input, output, session.calls, check);
      } catch {check(false);}
      finally {if (session) {try {await session.close();} catch {check(false);}}}
    }
    const status = passed < checks ? 'fail' : missing || checks === 0 ? 'not testable' : 'pass';
    rows.push({element, rule, level, status, ...(notes.size ? {notes: [...notes]} : {}), ...(definition.limits ? {limits: definition.limits} : {}), ...(['R03', 'R18', 'R30', 'M4', 'M10'].includes(rule) ? {limits: [limits[1], limits[2], ...(rule === 'R30' ? ['not testable: no live init/context hook'] : [])]} : {}), evidence: status === 'not testable' ? 'not testable: ' + (missingCodes.size ? [...missingCodes].sort().join(', ') : 'no live consumer path or unavailable fabricated observation') : `${passed}/${checks} bounded fabricated checks; model only.`});
    observations.push({element, checks: Math.min(checks, 128), passed: Math.min(passed, 128), missing});
  }
  return {modelOnly: true, rows, observations, limits: [...limits]};
}
