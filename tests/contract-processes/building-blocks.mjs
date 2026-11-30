// Supplied fabricated declarations and replies only. No rendering or invocation.
import {declarationAtLeast} from './declaration-schema.mjs';
import {validPartBText,declaredActionEvidence} from './declared-actions.mjs';
import {suppliedField} from './amendment019.mjs';
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
// Only declared component positions, never arbitrary nested service content.
function nodes(i) {
 const result=[];
 function visit(node){if(!object(node))return;result.push(node);for(const child of node.components??[])visit(child);}
 visit(i.description);visit(i.reading);return result;
}
function rows(node) {
 const content=node.content,table=object(content)&&Array.isArray(content.columns)?content:null;
 const supplied=node.rows??table?.rows??content?.rows??content?.entries;
 if(!Array.isArray(supplied))return [];
 if(table)return supplied.map(row=>Object.fromEntries(table.columns.flatMap((key,n)=>table.columns.indexOf(key)===table.columns.lastIndexOf(key)&&Array.isArray(row)&&n<row.length?[[key,row[n]]]:[])));
 return supplied;
}
const cell=(value,language)=>!Array.isArray(value)&&(!object(value)||validPartBText(value,language));
export function rowFieldsEvidence(i) {
 let missing=false;
 for(const node of nodes(i)) {
  const hint=node.presentationHint;
  const pointers=declarationAtLeast(i.description.declareAmendment,'0.0.25')&&['cards','list'].includes(hint?.view)
   ?['changedField','nextField'].filter(key=>Object.hasOwn(hint,key)).map(key=>({key:hint[key]})):[];
  if(!Object.hasOwn(hint??{},'fields')&&!pointers.length)continue;
  const fields=Object.hasOwn(hint??{},'fields')?hint.fields:[],entries=rows(node);
  if(!Array.isArray(fields))return {fault:'service.row_fields_resolve'};
  for(const field of [...fields,...pointers]) {
   if(!object(field)||typeof field.key!=='string'||field.key==='label')return {fault:'service.row_fields_resolve'};
   if(!entries.length){missing=true;continue;}
   const supplied=entries.filter(row=>object(row)&&Object.hasOwn(row,field.key));
   if(!supplied.length||!supplied.every(row=>cell(row[field.key],i.description.language)))return {fault:'service.row_fields_resolve'};
  }
 }
 return {fault:null,missing};
}
export function dateLayoutEvidence(i) {
 const notes=[];
 for(const node of nodes(i)) {
  const hint=node.presentationHint;
  if(!Object.hasOwn(hint??{},'dateLayout'))continue;
  if(hint.view!=='rows-by-date'){notes.push('dateLayout outside rows-by-date ignored');continue;}
  if(!['grid','list'].includes(hint.dateLayout))notes.push('unknown dateLayout ignored');
 }
 return {fault:null,notes};
}
export function documentEditEvidence(i) {
 const missingCodes=new Set();
 for(const node of nodes(i)) {
  const document=node.personView?.document;
  if(!Object.hasOwn(document??{},'editAction'))continue;
  const action=Array.isArray(node.actions)?node.actions.find(action=>action?.name===document.editAction&&action.kind==='operation'):undefined;
  if(!action)return {fault:'service.document_edit_bound'};
  const evidence=declaredActionEvidence(action,i.tools,i.description.language,i.description.declareAmendment);
  if(evidence.status==='missing'){missingCodes.add(evidence.code);continue;}
  if(evidence.status!=='valid')return {fault:'service.document_edit_bound'};
  const key=document.editInput,from=Object.hasOwn(document,'editFrom')?document.editFrom:'field';
  if(typeof key!=='string'||!Object.hasOwn(action.inputSchema.properties??{},key)||Object.hasOwn(action.args??{},key)||key===action.operationIdField||!['field','bodyField'].includes(from)||typeof suppliedField(node,document[from])!=='string')return {fault:'service.document_edit_bound'};
  const type=action.inputSchema.properties[key]?.type;
  const types=Array.isArray(type)?type:[type];
  if(types.length===1&&types[0]==='string')continue;
  if(type!==undefined&&!types.includes('string'))return {fault:'service.document_edit_bound'};
  missingCodes.add('EDIT_INPUT_TEXT_UNPROVEN');
 }
 return {fault:null,missingCodes:[...missingCodes]};
}
export function stepsCurrentEvidence(i) {
 let missing=false;
 for(const node of nodes(i)) {
  const hint=node.presentationHint;
  if(hint?.view!=='steps')continue;
  const entries=rows(node);
  if(!entries.length){missing=true;continue;}
  for(const field of ['statusField','currentField']) {
   if(!Object.hasOwn(hint,field))continue;
   const key=hint[field];
   if(typeof key!=='string'||key==='label'||!entries.every(row=>object(row)&&Object.hasOwn(row,key)&&(field==='currentField'?typeof row[key]==='boolean':cell(row[key],i.description.language))))return {fault:'service.steps_current'};
  }
 }
 return {fault:null,missing};
}
export const BUILDING_BLOCK_ROWS=Object.freeze([
 ['B1','declare.row_fields_resolve'],['B2','declare.date_layout'],['B3','declare.document_edit_bound'],['B4','declare.steps_current']
].map(([rule,element])=>Object.freeze({rule,element,level:'required'})));
const limit="fabricated declarations only; no reader, browser or person's act";
function definition(evidence,citation,minimum='0.0.24') {return {group:'buildingBlocks',cases:['supplied'],limits:[citation+'; '+limit],available:i=>object(i.description)&&declarationAtLeast(i.description.declareAmendment,minimum)&&object(i.reading)&&Array.isArray(i.tools),check(i,o,calls,check){
 const result=evidence(i);check(result.fault===null);for(const note of result.notes??[])check.note(note);for(const code of result.missingCodes??[])check.missing(code);if(result.missing)check.missing('SUPPLIED_ROWS_UNAVAILABLE');check(o.fault===null);check(calls.length===0);
}};}
export const BUILDING_BLOCK_DEFINITIONS={
 'declare.row_fields_resolve':definition(rowFieldsEvidence,'CONTRACT-v0.0.24.md section 1, lines 16–18; CONTRACT-v0.0.25.md section 4: changedField/nextField only for 0.0.25 or later, cards/list, same-row scalar values with per-row absence'),
 'declare.date_layout':definition(dateLayoutEvidence,'CONTRACT-v0.0.24.md section 7, line 50 (unknown-value exception to C20:45); notes only; no dateLayout service fault'),
 'declare.document_edit_bound':definition(documentEditEvidence,'CONTRACT-v0.0.24.md section 9, lines 60–64; C18 section 3, line 41: missing action/schema evidence or unproven schema relationship/text property is not testable'),
 'declare.steps_current':definition(stepsCurrentEvidence,'CONTRACT-v0.0.20.md section 3, lines 37–43; no uniqueness claim for true marks','0.0.20')
};
