// Bounded fabricated observations only; no live add, form or renderer.
import {isDeepStrictEqual as equal} from 'node:util';
import {validAddRequest, semanticAddRequest, requestDigest} from './v008.mjs';
import {textMediaType} from './v007.mjs';
import {declarationAtLeast} from './declaration-schema.mjs';
import {validPartBText} from './declared-actions.mjs';
import {readPersonText} from './person-texts.mjs';
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value,key) => object(value) && Object.hasOwn(value,key);
// Both add and settlement bind the same decoded bytes. Earlier declarations
// retain encoding as an ordinary extension; no supplied request is changed.
export function normaliseAddRequest(request, description) {
 if(!object(request))return null;
 let canonical=request;
 if(declarationAtLeast(description?.declareAmendment,'0.0.20')) {
  const encoding=own(request,'encoding')?request.encoding:'base64';
  if(!['utf-8','base64'].includes(encoding))return null;
  const {encoding:ignored,...rest}=request;
  canonical=rest;
  if(encoding==='utf-8') {
   const omittedType=!own(request,'mediaType')&&declarationAtLeast(description?.declareAmendment,'0.0.29');
   if(!omittedType&&!textMediaType(request.mediaType)||typeof request.content!=='string'||!request.content.isWellFormed())return null;
   canonical={...rest,content:Buffer.from(request.content,'utf8').toString('base64')};
  }
 }
 return validAddRequest(canonical,description).valid?canonical:null;
}
export function addEncodingEvidence(request, description) {
 const canonical=normaliseAddRequest(request,description);
 if(canonical===null)return {valid:false,code:'INVALID_INPUT'};
 return {valid:true,bytes:Buffer.from(canonical.content,'base64').toString('hex'),digest:requestDigest(semanticAddRequest(canonical,description))};
}
export function fieldLabelEvidence(action,description,values={}) {
 const fields={},faults=new Set(),properties=action.inputSchema?.properties??{};
 const labels=action.fieldLabels,lines=action.singleLine;
 const badLabels=own(action,'fieldLabels')&&!object(labels),badLines=own(action,'singleLine')&&!object(lines);
 if(badLabels)faults.add('service.fieldLabels');
 if(badLines)faults.add('service.singleLine');
 if(object(labels))for(const key of Object.keys(labels)) {
  if(declarationAtLeast(description?.declareAmendment,'0.0.25')&&key.startsWith('/'))continue;
  if(!own(properties,key))faults.add('service.fieldLabels');
 }
 const lineTargets=new Set(),nested=[];
 const pointerHints=declarationAtLeast(description?.declareAmendment,'0.0.29');
 const fieldIdentity=segments=>segments.length===1&&(!pointerHints||!segments[0].startsWith('/'))?segments[0]:
  '/'+segments.map(part=>part.replaceAll('~','~0').replaceAll('/','~1')).join('/');
 if(object(lines))for(const [key,value]of Object.entries(lines)) {
  const pointed=key.startsWith('/')&&pointerHints;
  let property=properties[key],segments=[key];
  if(pointed) {
   property=undefined;
   if(/^(?:\/(?:[^~/]|~[01])+)+$/.test(key)) {
    segments=key.slice(1).split('/').map(part=>part.replaceAll('~1','/').replaceAll('~0','~'));
    property=action.inputSchema;
    for(const segment of segments) {
     if(!object(property)||property.type!==undefined&&property.type!=='object'||
      ['$ref','$dynamicRef','$recursiveRef'].some(key=>own(property,key))||!own(property.properties,segment)){property=undefined;break;}
     property=property.properties[segment];
    }
   }
  }
  if((!pointed&&!own(properties,key))||property?.type!=='string'||
   pointed&&['$ref','$dynamicRef','$recursiveRef'].some(key=>own(property,key))||value!==true){faults.add('service.singleLine');continue;}
  const field=fieldIdentity(segments);
  lineTargets.add(field);
  if(segments.length>1)nested.push([field,property,segments]);
 }
 for(const [key,property,segments]of [...Object.entries(properties).map(([key,property])=>[fieldIdentity([key]),property,[key]]),...nested]) {
  let label=segments.length===1?segments[0]:key;
  if(object(property)&&['title','description'].some(k=>own(property,k)&&typeof property[k]!=='string'))faults.add('service.schemaAnnotation');
  if(object(labels)&&own(labels,key)) {
   const entry=labels[key];
   if(typeof entry==='string'&&entry.trim()||validPartBText(entry,description?.language)) {
    const selected=readPersonText({...description,personTexts:{field:entry}},['field'],description?.personLanguage);
    if(typeof selected==='string'&&selected.trim())label=selected;
    else faults.add('service.fieldLabels');
   } else faults.add('service.fieldLabels');
  }
  const singleLine=lineTargets.has(key);
  const supplied=segments.reduce((value,segment)=>own(value,segment)?value[segment]:undefined,values);
  Object.defineProperty(fields,key,{value:{label,singleLine,accepts:!(singleLine&&typeof supplied==='string'&&/[\r\n\u0085\u2028\u2029]/u.test(supplied))},enumerable:true});
 }
 return {fields,faults:[...faults].sort(),schema:structuredClone(action.inputSchema)};
}
export const PRESENTATION_VIEWS=Object.freeze(['list','cards','table','rows-by-date','steps','entries-with-form']);
export function presentationEvidence(component,read,supported=PRESENTATION_VIEWS,description={}) {
 const data=read??component;
 const hint=own(read,'presentationHint')?read.presentationHint:component?.presentationHint;
 const generic=(fault=null)=>({view:'generic',current:[],form:[],fault});
 if(hint===undefined)return generic();
 if(!object(hint))return generic('service.presentation');
 if(typeof hint.view!=='string')return generic('service.presentation');
 if(!PRESENTATION_VIEWS.includes(hint.view)||!supported.includes(hint.view))return generic();
 const table=object(data?.content)&&Array.isArray(data.content.columns)?data.content:null;
 const rows=data?.rows??table?.rows??data?.content?.rows??(Array.isArray(data?.content?.entries)?data.content.entries:undefined);
 // Validate syntax even if rows have not been supplied. No read is invented.
 for(const key of ['dateField','statusField','currentField'])if(own(hint,key)&&
  (typeof hint[key]!=='string'||!hint[key]||['rows','columns','label'].includes(hint[key])))return generic('service.presentation');
 if(hint.view==='rows-by-date'&&!own(hint,'dateField'))return generic('service.presentation');
 if(rows===undefined)return generic();
 if(!Array.isArray(rows))return generic('service.presentation');
 function field(row,key) {
  if(table) {
   const indexes=table.columns.flatMap((column,index)=>column===key?[index]:[]);
   return indexes.length===1&&Array.isArray(row)&&indexes[0]<row.length?{present:true,value:row[indexes[0]]}:{present:false};
  }
  return own(row,key)?{present:true,value:row[key]}:{present:false};
 }
 for(const key of ['dateField','statusField','currentField'])if(own(hint,key))for(const row of rows) {
  const selected=field(row,hint[key]);
  if(!selected.present||selected.value!==null&&typeof selected.value==='object'&&!(key==='statusField'&&validPartBText(selected.value,description?.language))||key==='currentField'&&typeof selected.value!=='boolean')return generic('service.presentation');
 }
 const current=own(hint,'currentField')?rows.flatMap((row,index)=>field(row,hint.currentField).value===true?[index]:[]):[];
 const actions=[...(data.actions??[]),...(data.operations??[]),...(read?component.actions??[]:[]),...(read?component.operations??[]:[])];
 const form=hint.view==='entries-with-form'?actions.filter(action=>
  ['material.add','file.write'].includes(action?.name)&&action.kind==='operation'&&
  action.args?.scopeRef===(data.scopeRef??component.scope?.ref)&&action.args?.componentId===(data.componentId??component.id)):[];
 return {view:hint.view,current,form:structuredClone(form),fault:null};
}
const addCases=['utf8','default','base64','binary-utf8','bad-base64','bad-surrogate','unknown-encoding','non-string','legacy','binary-base64','text-invalid-bytes'].map(c=>'add-'+c)
 .concat(['application/json','application/xml','application/markdown','application/x-yaml','text/markdown'].map(c=>'add-type-'+c));
const fieldCases=['valid','regional','absent','bad-label','missing-language','unknown-label-field','bad-label-map','newline','carriage-return','unicode-line','bad-singleline','non-string-singleline','unknown-singleline','format-multiline'].map(c=>'fields-'+c);
const statusCases=['entries','table'].flatMap(encoding=>['part-b','object','array','missing-language'].map(name=>'presentation-status-'+encoding+'-'+name));
const presentationCases=[...PRESENTATION_VIEWS,'current','read-wins','read-inherits','bad-pointer','collection-pointer','label-pointer','collection-value','missing-date','non-boolean-current','missing-field','read-invalid','absent','unknown','unsupported','no-rows','entries-not-array','name-inert','form-absent','form-foreign','table-encoding'].map(c=>'presentation-'+c).concat(statusCases);
export const AMENDMENT020_ROWS=Object.freeze([
 ['T1','add.text_encoding'],['T2','declare.field_labels'],['T3','declare.presentation']
].map(([rule,element])=>Object.freeze({rule,element,level:'required'})));
export const AMENDMENT020_DEFINITIONS={
 'add.text_encoding':{group:'amendment020',cases:addCases,available:i=>object(i.description)&&object(i.request),check(i,o,calls,check){
  check(equal(o,addEncodingEvidence(i.request,i.description)));check(calls.length===0);
 }},
 'declare.field_labels':{group:'amendment020',cases:fieldCases,available:i=>object(i.description)&&object(i.action)&&object(i.values),check(i,o,calls,check){
  check(equal(o,fieldLabelEvidence(i.action,i.description,i.values)));check(calls.length===0);
 }},
 'declare.presentation':{group:'amendment020',cases:presentationCases,available:i=>object(i.component)&&Array.isArray(i.supported),check(i,o,calls,check){
  check(equal(o,{...presentationEvidence(i.component,i.read,i.supported,i.description),component:i.component,read:i.read}));check(calls.length===0);
 }}
};
