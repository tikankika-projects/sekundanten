// Bounded supplied-service label checks only; no reader or invocation model.
import {declarationAtLeast} from './declaration-schema.mjs';
import {validPartBText,validDeclaredAction,validActionConfirm,validPersonLabel as label} from './declared-actions.mjs';
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const text=value=>typeof value==='string'&&value.trim().length>0&&value.isWellFormed();
const isMapping=operation=>object(operation)&&!Object.hasOwn(operation,'kind');
const nativeDeletionValues=Object.freeze(['permanent','recoverable']);
const valueKey=value=>typeof value==='string'?value:JSON.stringify(value);
function actionLabels(action,language,booleanDuty=false) {
 for(const [key,property]of Object.entries(action.inputSchema.properties??{})) {
  if(Object.hasOwn(action.args??{},key)||key===action.operationIdField)continue;
  if(!validPartBText(action.fieldLabels?.[key],language)&&!text(property.title))return false;
  const keys=Array.isArray(property.enum)?property.enum.map(valueKey):
   booleanDuty&&property.type==='boolean'&&!Object.hasOwn(property,'enum')?['true','false']:null;
  if(keys) {
   const map=action.fieldValueLabels?.[key];
   if(!object(map)||Object.keys(map).some(value=>!keys.includes(value))||!keys.every(value=>Object.hasOwn(map,value)&&label(map[value],language)))return false;
  }
 }
 return true;
}
// C25 selection shared with bound property inputs. Callers supply a declared
// property path; an invalid literal label leaves the canonical pointer eligible.
export function actionFieldLabel(action,language,segments) {
 const key=segments.at(-1),literal=segments.length===1&&!key.startsWith('/');
 const pointer='/'+segments.map(segment=>segment.replaceAll('~','~0').replaceAll('/','~1')).join('/');
 return literal&&validPartBText(action.fieldLabels?.[key],language)?action.fieldLabels[key]:action.fieldLabels?.[pointer];
}
// Reuse the 0.0.24 label and enum predicates at each declared property.
// Canonical encoding means invalid or unresolved pointer keys never match.
function nestedActionLabels(action,language,booleanDuty=false,schema=action.inputSchema,path=[]) {
 for(const [key,property]of Object.entries(schema.properties??{})) {
  if(path.length===0&&(Object.hasOwn(action.args??{},key)||key===action.operationIdField))continue;
  const segments=[...path,key],pointer='/'+segments.map(segment=>segment.replaceAll('~','~0').replaceAll('/','~1')).join('/');
  const literal=path.length===0&&!key.startsWith('/');
  const fieldLabel=actionFieldLabel(action,language,segments);
  const valueLabels=literal&&Object.hasOwn(action.fieldValueLabels??{},key)?action.fieldValueLabels[key]:action.fieldValueLabels?.[pointer];
  if(!actionLabels({inputSchema:{properties:{[pointer]:property}},fieldLabels:{[pointer]:fieldLabel},fieldValueLabels:{[pointer]:valueLabels}},language,booleanDuty))return false;
  const type=property.type;
  const admitsObject=type===undefined||type==='object'||Array.isArray(type)&&type.includes('object');
  if(admitsObject&&object(property.properties)&&!nestedActionLabels(action,language,booleanDuty,property,segments))return false;
 }
 return true;
}
export function personLabelsEvidence(i) {
 const language=i.description.language,booleanDuty=declarationAtLeast(i.description.declareAmendment,'0.0.38');
 const labels=declarationAtLeast(i.description.declareAmendment,'0.0.25')?nestedActionLabels:actionLabels;
 const deleteTools=new Set(),folderDeleteTools=new Set();
 function mappings(node) {
  if(!object(node))return;
  if(Array.isArray(node.operations))for(const operation of node.operations)
   if(isMapping(operation)&&['file.delete','folder.delete'].includes(operation.name)&&text(operation.tool)) {
    const tools=operation.name==='file.delete'?deleteTools:folderDeleteTools;
    tools.add(operation.tool);
    if(Array.isArray(operation.aliases))for(const alias of operation.aliases)if(text(alias))tools.add(alias);
   }
  for(const children of [node.scopes,node.components])if(Array.isArray(children))children.forEach(mappings);
 }
 mappings(i.description);
 const markedDeletionDuty=declarationAtLeast(i.description.declareAmendment,'0.0.41');
 const folderDeletionDuty=declarationAtLeast(i.description.declareAmendment,'0.0.43');
 const confirmDuty=declarationAtLeast(i.description.declareAmendment,'0.0.39');
 const validConfirm=action=>validActionConfirm(action.confirm,language,i.description.declareAmendment);
 function valid(node) {
  if(!object(node))return true;
  for(const actions of [node.actions,node.operations])if(Array.isArray(actions))for(const action of actions) {
   if(markedDeletionDuty&&object(action)&&Object.hasOwn(action,'deletes')) {
    if(action.kind!=='operation')return false;
    if(!nativeDeletionValues.includes(action.deletes))return false;
    if(!validConfirm(action))return false;
    if(deleteTools.has(action.tool))return false;
    if(folderDeletionDuty&&folderDeleteTools.has(action.tool))return false;
   }
   if(action?.kind==='operation'&&(folderDeletionDuty&&folderDeleteTools.has(action.tool)||confirmDuty&&deleteTools.has(action.tool))&&!validConfirm(action))return false;
   if(validDeclaredAction(action,i.tools,language,i.description.declareAmendment)&&!labels(action,language,booleanDuty))return false;
  }
  if(Object.hasOwn(node.presentationHint??{},'fields')) {
   const fields=node.presentationHint.fields;
   if(!Array.isArray(fields)||!fields.every(field=>object(field)&&label(field.label,language)))return false;
  }
  return [node.currentActivity,node.nextOccasion].every(valid)&&[node.scopes,node.components,node.content?.entries].every(children=>!Array.isArray(children)||children.every(valid));
 }
 return {fault:valid(i.description)&&valid(i.reading)?null:'service.person_labels'};
}
export const AMENDMENT024_ROWS=Object.freeze([Object.freeze({rule:'L4',element:'declare.person_labels',level:'required'})]);
export const AMENDMENT024_DEFINITIONS={
 'declare.person_labels':{group:'amendment024',cases:['labels'],available:i=>object(i.description)&&declarationAtLeast(i.description.declareAmendment,'0.0.24')&&object(i.reading)&&Array.isArray(i.tools),check(i,o,calls,check){
  check(personLabelsEvidence(i).fault===null);check(o.fault===null);check(calls.length===0);
 }}
};
