// Shared bounded action/schema predicates, without row registration or I/O.
import {validTextShape} from './person-texts.mjs';
import {validOperationIdField} from './amendment018.mjs';
import {isDeepStrictEqual as equal} from 'node:util';
import {declarationAtLeast,propertyValueStatus,inputPropertyEvidence,fixedArgsStatus} from './declaration-schema.mjs';
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
// A plain object has the prototype Object.prototype or null.
export const plainObject = value => object(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
export const ACTION_POINTER_PATTERN = /^(?:\/(?:[^~/]|~[01])+)+$/;
export const decodeActionPointer = pointer => pointer.slice(1).split('/').map(segment => segment.replaceAll('~1', '/').replaceAll('~0', '~'));
export const validPartBText = (entry, language) => object(entry) && Object.values(entry).every(value => typeof value === 'string') && validTextShape({language, personTexts: {entry}}).valid;
const nonBlank = value => typeof value === 'string' && value.trim().length > 0 && value.isWellFormed();
export const validPersonLabel = (value, language) => nonBlank(value) || validPartBText(value,language);
const visibleConfirmText = value => value.replace(/[\p{White_Space}\p{Cf}]/gu,'').length > 0;
export const validActionConfirm = (value, language, marker) => object(value) &&
  Object.keys(value).length === 3 && ['question','yes','no'].every(key => Object.hasOwn(value,key) &&
    validPersonLabel(value[key],language) && (!declarationAtLeast(marker,'0.0.40') ||
      (typeof value[key] === 'string' ? [value[key]] : Object.values(value[key])).every(visibleConfirmText)));

// R12 bounded paired preflight: excluded removed properties need no walk;
// items restrict recursively; pattern and typed format preserve base strings;
// unchanged reference-free anyOf stays within R12. From 0.0.27, false excludes
// the base extra subtree, while new named properties still prove against it.
export const R12_SCHEMA_KEYWORDS = Object.freeze(['type', 'properties', 'required', 'additionalProperties', 'enum', 'minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems', 'items', 'anyOf', 'pattern', 'format', '$schema']);
const annotations = new Set(['title', 'description', 'default', 'examples']);
const referenceKeys = new Set(['$ref', '$dynamicRef', '$recursiveRef', '$id', '$anchor', '$dynamicAnchor', '$defs']);
const referenceFree = value => Array.isArray(value) ? value.every(referenceFree) : !object(value) || Object.entries(value).every(([key, child]) => !referenceKeys.has(key) && referenceFree(child));
const dialects = new Set(['http://json-schema.org/draft-07/schema#', 'https://json-schema.org/draft/2020-12/schema']);
const types = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);
const lowerBounds = ['minimum', 'minLength', 'minItems'];
const upperBounds = ['maximum', 'maxLength', 'maxItems'];
// Only judge recognised forms in the stated draft-07/2020-12 dialect. With
// no selector, use their common forms; an unjudged dialect proves no fault.
// This is a bounded malformed-form check, not a schema evaluator.
const modernKeywords = new Set(['$defs', 'dependentSchemas', 'prefixItems', 'unevaluatedProperties', 'unevaluatedItems', 'minContains', 'maxContains']);
function validPattern(value) {
  if (typeof value !== 'string') return false;
  // The named dialects do not require the Unicode flag. Compiling in either
  // ECMAScript mode means that a pattern is not certainly malformed.
  try {new RegExp(value, 'u');} catch {
    try {new RegExp(value);} catch {return false;}
  }
  return true;
}
function malformedSchema(schema, inheritedDialect) {
  if (typeof schema === 'boolean') return false;
  if (!object(schema)) return true;
  const dialect = schema.$schema ?? inheritedDialect;
  if (Object.hasOwn(schema, '$schema') && typeof schema.$schema !== 'string') return true;
  if (dialect !== undefined && !dialects.has(dialect)) return false;
  const modern = dialect === 'https://json-schema.org/draft/2020-12/schema';
  const malformedChild = child => malformedSchema(child, dialect);
  for (const [key, value] of Object.entries(schema)) {
    if (modernKeywords.has(key) && !modern || key === 'additionalItems' && dialect !== 'http://json-schema.org/draft-07/schema#') continue;
    if (key === 'type' && !(types.has(value) || Array.isArray(value) && value.length > 0 && value.every(v => types.has(v)) && new Set(value).size === value.length)) return true;
    if (['$schema', '$id', '$ref', 'title', 'description', 'format'].includes(key) && typeof value !== 'string') return true;
    if (['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'].includes(key) && (!object(value) || Object.values(value).some(malformedChild))) return true;
    if (['additionalProperties', 'additionalItems', 'contains', 'propertyNames', 'unevaluatedProperties', 'unevaluatedItems', 'not', 'if', 'then', 'else'].includes(key) && malformedChild(value)) return true;
    if (key === 'items' && (Array.isArray(value) ? modern || value.some(malformedChild) : malformedChild(value))) return true;
    if (['allOf', 'anyOf', 'oneOf', 'prefixItems'].includes(key) && (!Array.isArray(value) || value.length === 0 || value.some(malformedChild))) return true;
    if (key === 'required' && (!Array.isArray(value) || !value.every(v => typeof v === 'string') || new Set(value).size !== value.length)) return true;
    // Non-empty, unique enum values are recommendations, not validity rules.
    if (key === 'enum' && !Array.isArray(value)) return true;
    if (['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'].includes(key) && (!Number.isFinite(value) || key === 'multipleOf' && value <= 0)) return true;
    if (['minLength', 'maxLength', 'minItems', 'maxItems', 'minProperties', 'maxProperties', 'minContains', 'maxContains'].includes(key) && (!Number.isInteger(value) || value < 0)) return true;
    if (key === 'uniqueItems' && typeof value !== 'boolean' || key === 'examples' && !Array.isArray(value)) return true;
    if (key === 'pattern' && !validPattern(value)) return true;
  }
  return false;
}
function closedStructural(schema, peer, baseSide = false, closeExtras = false) {
  if (!object(schema)) return false;
  for (const [key, value] of Object.entries(schema)) {
    if (annotations.has(key)) continue; // Annotation values are data.
    if (!R12_SCHEMA_KEYWORDS.includes(key)) return false;
    if (key === '$schema' && !dialects.has(value)) return false;
    if (key === 'type' && !types.has(value)) return false;
    if (key === 'pattern' && !validPattern(value)) return false;
    if (key === 'format' && (schema.type !== 'string' || typeof value !== 'string')) return false;
    if (key === 'properties') {
      if (!object(value)) return false;
      for (const [name, child] of Object.entries(value)) {
        const matched = Object.hasOwn(peer?.properties ?? {}, name);
        if (baseSide && !matched && peer?.additionalProperties === false) continue;
        const other = matched ? peer.properties[name] : object(peer?.additionalProperties) ? peer.additionalProperties : undefined;
        if (!closedStructural(child, other, baseSide, closeExtras)) return false;
        if (closeExtras && !baseSide && !matched && object(other) && !closedStructural(other, child, true, closeExtras)) return false;
      }
    }
    if (key === 'items' && !closedStructural(value, peer?.items, baseSide, closeExtras)) return false;
    if (key === 'anyOf' && (!Array.isArray(value) || value.length === 0 || !referenceFree(value) || !equal(value, peer?.anyOf) || value.some((branch, index) => !closedStructural(branch, peer?.anyOf?.[index], baseSide, closeExtras)))) return false;
    if (key === 'additionalProperties' && typeof value !== 'boolean') {
      if (!object(value)) return false;
      if (!(closeExtras && baseSide && peer?.additionalProperties === false) && !closedStructural(value, peer?.additionalProperties, baseSide, closeExtras)) return false;
    }
    if (key === 'required' && (!Array.isArray(value) || !value.every(v => typeof v === 'string') || new Set(value).size !== value.length)) return false;
    if (key === 'enum' && (!Array.isArray(value) || value.length === 0)) return false;
    if (['minimum', 'maximum'].includes(key) && !Number.isFinite(value)) return false;
    if (['minLength', 'maxLength', 'minItems', 'maxItems'].includes(key) && (!Number.isInteger(value) || value < 0)) return false;
  }
  return true;
}
function restrictsClosed(candidate, base) {
  if (['pattern', 'format'].some(key => Object.hasOwn(base, key) && candidate[key] !== base[key])) return false;
  if ((Object.hasOwn(candidate, 'anyOf') || Object.hasOwn(base, 'anyOf')) && !equal(candidate.anyOf, base.anyOf)) return false;
  if (base.items !== undefined && (!object(candidate.items) || !restrictsClosed(candidate.items, base.items))) return false;
  if (base.type !== undefined && candidate.type !== base.type) return false;
  if ((base.required ?? []).some(key => !candidate.required?.includes(key))) return false;
  if (base.enum && (!candidate.enum || !candidate.enum.every(value => base.enum.some(permitted => equal(value, permitted))))) return false;
  if (lowerBounds.some(key => base[key] !== undefined && !(Number.isFinite(candidate[key]) && candidate[key] >= base[key]))) return false;
  if (upperBounds.some(key => base[key] !== undefined && !(Number.isFinite(candidate[key]) && candidate[key] <= base[key]))) return false;
  const candidateExtra = candidate.additionalProperties, baseExtra = base.additionalProperties;
  if (baseExtra === false && candidateExtra !== false) return false;
  if (object(baseExtra) && candidateExtra !== false && (!object(candidateExtra) || !restrictsClosed(candidateExtra, baseExtra))) return false;
  for (const [name, schema] of Object.entries(base.properties ?? {})) {
    if (!Object.hasOwn(candidate.properties ?? {}, name)) {if (candidateExtra !== false) return false;}
    else if (!restrictsClosed(candidate.properties[name], schema)) return false;
  }
  for (const [name, schema] of Object.entries(candidate.properties ?? {})) {
    if (Object.hasOwn(base.properties ?? {}, name)) continue;
    if (baseExtra === false || object(baseExtra) && !restrictsClosed(schema, baseExtra)) return false;
  }
  return true;
}
export function schemaRestricts(candidate, base, marker) {
  if (equal(candidate, base)) return true;
  const closeExtras = declarationAtLeast(marker, '0.0.27');
  return closedStructural(candidate, base, false, closeExtras) && closedStructural(base, candidate, true, closeExtras) && restrictsClosed(candidate, base);
}
export function declaredActionEvidence(action, tools, language, marker) {
  if (!object(action) || tools !== undefined && !Array.isArray(tools)) return {status: 'malformed'};
  if (!nonBlank(action.name) || !['read', 'lookup', 'replay', 'operation'].includes(action.kind) || !nonBlank(action.tool)) return {status: 'malformed'};
  if (['label', 'inputSchema'].some(key => !Object.hasOwn(action, key))) return {status: 'missing', code: 'ACTION_DECLARATION_MISSING'};
  if (!validPartBText(action.label, language) || !object(action.inputSchema) || malformedSchema(action.inputSchema)) return {status: 'malformed'};
  if (Object.hasOwn(action, 'effectClass') && (action.kind !== 'operation' || !['recorded-read', 'change'].includes(action.effectClass))) return {status: 'malformed'};
  if (!validOperationIdField(action)) return {status: 'malformed'};
  if (['lookup', 'replay'].includes(action.kind) && !nonBlank(action.operationId)) return {status: 'malformed'};
  if (['request', 'content', 'finding', 'nameText'].some(key => Object.hasOwn(action, key)) ||
    Object.hasOwn(action, 'aliases') && !(Array.isArray(action.aliases) && action.aliases.every(alias => nonBlank(alias) && (tools === undefined || tools.some(tool => tool.name === alias)))) ||
    Object.hasOwn(action, 'args') && !(object(action.args) && !['request', 'content', 'finding'].some(key => Object.hasOwn(action.args, key)))) return {status: 'malformed'};
  if (tools === undefined) return {status: 'missing', code: 'TOOL_INVENTORY_MISSING'};
  const tool = tools.find(tool => tool.name === action.tool);
  if (!tool) return {status: 'malformed'};
  if (!Object.hasOwn(tool, 'inputSchema')) return {status: 'missing', code: 'TOOL_SCHEMA_MISSING'};
  if (!object(tool.inputSchema) || malformedSchema(tool.inputSchema)) return {status: 'malformed'};
  if (!schemaRestricts(action.inputSchema, tool.inputSchema, marker)) return {status: 'missing', code: 'SCHEMA_RELATIONSHIP_UNPROVEN'};
  return {status: 'valid'};
}
export const validDeclaredAction = (action, tools, language, marker) => declaredActionEvidence(action, tools, language, marker).status === 'valid';
// C32/C28 whole fixed-request conditions, shared by bounded read models.
// Missing proof grants no invocation; a known binding fault stays a fault.
export function fullyBoundReadEvidence(action,description,tools,{automatic=false}={}) {
 const invalid={fault:'service.read_binding',missingCodes:[],permittedCalls:[]},missingCodes=new Set();
 if(!object(action)||action.kind!=='read')return invalid;
 const required=action.inputSchema?.required??[];
 if(!Array.isArray(required)||required.some(key=>!Object.hasOwn(action.args??{},key)))return invalid;
 const evidence=declaredActionEvidence(action,tools,description.language,description.declareAmendment);
 if(evidence.status==='malformed')return invalid;
 if(evidence.status==='missing')missingCodes.add(evidence.code);
 if(object(action.inputSchema)) {
  const fixed=fixedArgsStatus(action.inputSchema,action.args??{});
  if(fixed==='fail')return invalid;
  if(fixed==='not testable')missingCodes.add('READ_FIXED_ARGS_UNPROVEN');
 }
 if(automatic&&Object.hasOwn(action,'confirm'))return {fault:null,missingCodes:[...missingCodes],permittedCalls:[]};
 return {fault:null,missingCodes:[...missingCodes],permittedCalls:missingCodes.size?[]:[{tool:action.tool,args:structuredClone(action.args??{})}]};
}
// Fixed data bindings, not an input-schema or revision-value proof.
export function revisionArgEvidence(action) {
 const invalid={status:'invalid'};
 if(!object(action)||!Object.hasOwn(action,'revisionArg'))return {status:'absent'};
 const key=action.revisionArg;
 if(typeof key!=='string'||!key.length||key.startsWith('/')&&!ACTION_POINTER_PATTERN.test(key))return invalid;
 const segments=key.startsWith('/')?decodeActionPointer(key):[key];
 let value=action.args;
 for(const segment of segments) {
  if(!object(value)||!Object.hasOwn(value,segment))return invalid;
  value=value[segment];
 }
 return value===undefined?invalid:{status:'valid',segments,value};
}
// A file control fills declared inputs only. This checks bindings, never files,
// byte encoding, size limits or a person's submission. C36 adds bounded NFC
// admission evidence; it never claims that every possible name is admitted.
export function fileInputEvidence(action,description) {
 const valid={fault:null,missingCodes:[]},fault={fault:'service.file_input',missingCodes:[]};
 if(!declarationAtLeast(description?.declareAmendment,'0.0.27')||!object(action)||!Object.hasOwn(action,'fileInput'))return valid;
 // An own args member is a plain object; a fixed input is one of its own keys.
 const args=Object.hasOwn(action,'args')?action.args:{};
 if(!plainObject(args))return fault;
 const binding=action.fileInput;
 if(!object(binding)||!Object.hasOwn(binding,'content')||!Object.hasOwn(binding,'encoding')||Object.keys(binding).some(key=>!['content','encoding','name'].includes(key)))return fault;
 if(!object(action.inputSchema))return {fault:null,missingCodes:['ACTION_DECLARATION_MISSING']};
 const targets=[],missingCodes=new Set();
 for(const [member,key]of Object.entries(binding)) {
  if(typeof key!=='string'||!key.length||key.startsWith('/')&&(!ACTION_POINTER_PATTERN.test(key)))return fault;
  const segments=key.startsWith('/')?decodeActionPointer(key):[key];
  if(targets.some(path=>path.every((segment,index)=>segments[index]===segment)||segments.every((segment,index)=>path[index]===segment))||Object.hasOwn(args,segments[0])||segments[0]===action.operationIdField)return fault;
  targets.push(segments);
  const property=inputPropertyEvidence(action.inputSchema,segments);
  if(property.status==='fail')return fault;
  if(property.status==='not testable'){missingCodes.add('FILE_INPUT_SCHEMA_UNPROVEN');continue;}
  const schema=property.schema;
  if(member!=='encoding') {
   if(Array.isArray(schema?.type)&&schema.type.includes('string')||object(schema)&&Object.hasOwn(schema,'$ref')){missingCodes.add('FILE_INPUT_STRING_UNPROVEN');continue;}
   if(schema?.type!=='string')return fault;
   if(member==='name'&&declarationAtLeast(description.declareAmendment,'0.0.36')) {
    const status=nfcNameAdmission(action.inputSchema,segments,schema);
    if(status==='fail')return fault;
    if(status==='not testable')missingCodes.add('FILE_INPUT_NFC_UNPROVEN');
   }
  }
  else {
   if(schema?.const!=='base64'&&(!Array.isArray(schema?.enum)||!schema.enum.includes('base64')))return fault;
   const status=propertyValueStatus(action.inputSchema,segments,'base64');
   if(status==='fail')return fault;
   if(status==='not testable')missingCodes.add('FILE_INPUT_ENCODING_UNPROVEN');
  }
 }
 return {fault:null,missingCodes:[...missingCodes]};
}
function nfcNameAdmission(inputSchema,segments,schema) {
 const finite=Object.hasOwn(schema,'const')||Array.isArray(schema.enum);
 const candidates=Object.hasOwn(schema,'const')?[schema.const]:Array.isArray(schema.enum)?schema.enum:['','a','Fabricated.txt','å-ä-ö.txt'];
 let unproven=false;
 for(const value of candidates) {
  if(typeof value!=='string'||!value.isWellFormed()||value!==value.normalize('NFC'))continue;
  const status=propertyValueStatus(inputSchema,segments,value);
  if(status==='pass')return 'pass';
  if(status==='not testable')unproven=true;
 }
 return finite&&!unproven?'fail':'not testable';
}
// A fabricated chosen-name observation only: no file access, byte conversion,
// editing, submission or replay. This C36 reader rule applies to every service;
// the displayed value is the filled value.
export function chosenFileNameEvidence(action,description,platformName) {
 const key=action?.fileInput?.name;
 if(key===undefined)return {status:'absent'};
 if(typeof key!=='string'||!key.length||typeof platformName!=='string'||!platformName.isWellFormed())return {status:'fail'};
 const segments=key.startsWith('/')?key.slice(1).split('/').map(segment=>segment.replaceAll('~1','/').replaceAll('~0','~')):[key];
 const value=platformName.normalize('NFC');
 return {value,status:propertyValueStatus(action.inputSchema,segments,value)};
}
export function evidencedActions(actions, tools, language, check, marker) {
  return actions.filter(action => {
    const evidence = declaredActionEvidence(action, tools, language, marker);
    if (evidence.status === 'missing') check.missing(evidence.code);
    else check(evidence.status === 'valid');
    return evidence.status === 'valid';
  });
}
