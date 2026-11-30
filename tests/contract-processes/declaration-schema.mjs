// Structural artefact checks only. Behaviour, authority and schema relationships
// require separate observations; no schema data is executed as service code.
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {isDeepStrictEqual as equal} from 'node:util';
import {requireSdk} from './lib/sdk.mjs';
export const DECLARATION_VERSIONS = Object.freeze(['0.0.18','0.0.19','0.0.20','0.0.21','0.0.22','0.0.23','0.0.24','0.0.25','0.0.26','0.0.27','0.0.28','0.0.29','0.0.30','0.0.31','0.0.32','0.0.33','0.0.34','0.0.35','0.0.36','0.0.37','0.0.38','0.0.39','0.0.40','0.0.41','0.0.42','0.0.43','0.0.44','0.0.45','0.0.46','0.0.47']);
const versions = new Set(DECLARATION_VERSIONS);
// A later marker retains earlier pinned duties; this grants no support for
// that later schema or display version. Reader support remains exact.
export function declarationAtLeast(marker, minimum) {
 const floor=DECLARATION_VERSIONS.indexOf(minimum);
 if(floor<0||typeof marker!=='string'||marker.length>64||!/^0\.0\.(?:0|[1-9][0-9]*)$/.test(marker))return false;
 const rank=BigInt(marker.slice(4));
 const inherited=DECLARATION_VERSIONS.findLastIndex(version=>BigInt(version.slice(4))<=rank);
 return inherited>=floor;
}
const artefacts = new Map();
async function load(version) {
  if (!artefacts.has(version)) artefacts.set(version, Promise.all([
    readFile(new URL(`./declaration-v${version}.schema.json`, import.meta.url), 'utf8'),
    readFile(new URL(`./test/fixtures/declaration-v${version}/cases.json`, import.meta.url), 'utf8')
  ]).then(([schema, fixtures]) => ({schema: JSON.parse(schema), fixtures: JSON.parse(fixtures)})));
  return artefacts.get(version);
}
export async function readSchemaArtefact(version) {
  if (!versions.has(version)) return null;
  try {return structuredClone(await load(version));} catch {return null;}
}
function materialise(entry, cases) {
  if (!entry.base) return entry.value;
  const value = structuredClone(cases.find(c => c.id === entry.base)?.value);
  for (const patch of entry.patches) {
    let parent = value;
    for (const key of patch.path.slice(0, -1)) parent = parent[key];
    const key = patch.path.at(-1);
    if (patch.remove) delete parent[key];
    else parent[key] = structuredClone(patch.value);
  }
  return value;
}
const loadAjv = () => createRequire(join(requireSdk(), 'package.json'))('ajv/dist/2020.js').default;
const parentKeywords=new Set(['type','properties','required','additionalProperties','$schema','$defs','title','description','default','examples']);
const fixedArgsKeywords=new Set([...parentKeywords,'enum','const','minimum','maximum','minLength','maxLength','minItems','maxItems','items','anyOf','allOf','pattern','format']);
function knownFixedArgsSchema(schema) {
 if(typeof schema==='boolean')return true;
 if(schema===null||typeof schema!=='object'||Array.isArray(schema)||Object.keys(schema).some(key=>!fixedArgsKeywords.has(key)))return false;
 if(Object.hasOwn(schema,'$schema')&&schema.$schema!=='https://json-schema.org/draft/2020-12/schema')return false;
 for(const key of ['properties','$defs'])if(Object.hasOwn(schema,key)&&
  (schema[key]===null||typeof schema[key]!=='object'||Array.isArray(schema[key])||!Object.values(schema[key]).every(knownFixedArgsSchema)))return false;
 for(const key of ['allOf','anyOf'])if(Object.hasOwn(schema,key)&&
  (!Array.isArray(schema[key])||!schema[key].every(knownFixedArgsSchema)))return false;
 for(const key of ['items','additionalProperties'])if(Object.hasOwn(schema,key)&&!knownFixedArgsSchema(schema[key]))return false;
 return true;
}
// Validate the complete fixed request, including allOf/anyOf and nested inputs.
// Unsupported schema positions never supply a pass; values remain untouched.
export function fixedArgsStatus(schema,args) {
 return knownFixedArgsSchema(schema)?propertyValueStatus(schema,[],args):'not testable';
}
export function inputPropertyEvidence(schema,segments) {
 let unsupported=false;
 for(const segment of segments) {
  const types=Array.isArray(schema?.type)?schema.type:[schema?.type];
  if(schema===null||typeof schema!=='object'||Array.isArray(schema)||schema.type!==undefined&&!types.includes('object')||
   schema.properties===null||typeof schema.properties!=='object'||Array.isArray(schema.properties)||!Object.hasOwn(schema.properties,segment))return {status:'fail'};
  if(Object.keys(schema).some(key=>!parentKeywords.has(key)))unsupported=true;
  schema=schema.properties[segment];
 }
 return unsupported?{status:'not testable'}:{status:'pass',schema};
}
// Validate the leaf only after every ancestor is within the named parent
// keyword set. Other ancestor constraints give no proof. No coercion, defaults,
// removal or remote loading; the full schema supplies reference definitions.
export function propertyValueStatus(schema, segments, value) {
 const property=inputPropertyEvidence(schema,segments);
 if(property.status!=='pass')return property.status;
 if(schema.$async===true)return 'not testable';
 try {
  const require=createRequire(join(requireSdk(),'package.json'));
  const Ajv=require(schema.$schema==='http://json-schema.org/draft-07/schema#'?'ajv':'ajv/dist/2020.js').default;
  const ajv=new Ajv({strictSchema:true,strictTypes:false,strictTuples:false,strictRequired:false});
  ajv.removeKeyword('nullable');
  const key='urn:ps:fabricated-property-input';
  ajv.addSchema(schema,key);
  const path=segments.map(segment=>'/properties/'+segment.replaceAll('~','~0').replaceAll('/','~1')).join('');
  const validate=ajv.getSchema(key+'#'+path);
  if(!validate||validate.$async)return 'not testable';
  return validate(value)?'pass':'fail';
 } catch {return 'not testable';}
}
const unavailable = error => ['MODULE_NOT_FOUND','ERR_MODULE_NOT_FOUND','PS_SDK_REQUIRED','PS_CONFIG_REQUIRED','ENOENT'].includes(error?.code);
// The third argument is a trusted test seam for independent dependency/compiler
// fault cases. It is never taken from service declarations or tool replies.
export async function checkSchemaArtefact(version, supplied, harness = {}) {
  if (!versions.has(version)) return {status: 'not testable'};
  let expected;
  try {expected = await (harness.read ?? load)(version);}
  catch (error) {return {status: unavailable(error) ? 'not testable' : 'fail', code:'SCHEMA_ARTEFACT_READ'};}
  const evidence = supplied ?? expected;
  if (!evidence?.schema || !Array.isArray(evidence.fixtures?.cases) || evidence.fixtures.cases.length === 0) return {status: 'not testable'};
  if (!equal(evidence, expected)) return {status: 'fail',code:'SCHEMA_ARTEFACT_MISMATCH'};
  let Ajv;
  try {Ajv = await (harness.loadAjv ?? loadAjv)();}
  catch (error) {return {status: unavailable(error) ? 'not testable' : 'fail', code:'SCHEMA_CHECKER_LOAD'};}
  try {
    const ajv = new Ajv({strict: false, allErrors: true}), validator = ajv.compile(expected.schema);
    let positive = 0, negative = 0;
    for (const entry of expected.fixtures.cases) {
      const validate = entry.schemaPath ? ajv.getSchema(expected.schema.$id + entry.schemaPath) : validator;
      if (!validate || validate(materialise(entry, expected.fixtures.cases)) !== entry.valid) return {status: 'fail',code:'SCHEMA_FIXTURE_DISAGREEMENT'};
      entry.valid ? positive++ : negative++;
    }
    return positive && negative ? {status: 'pass', positive, negative} : {status: 'fail',code:'SCHEMA_FIXTURE_COVERAGE'};
  } catch {return {status: 'fail',code:'SCHEMA_ARTEFACT_DEFECT'};}
}
