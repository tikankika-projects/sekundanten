import {callerBinding} from './caller.mjs';
export {callerBinding} from './caller.mjs';
// Bounded fabricated evidence. No renderer, client choice, live logs or service
// process is certified by these observations; processes.mjs owns real launches.
import {isDeepStrictEqual as equal} from 'node:util';
import {declarationAtLeast,propertyValueStatus,inputPropertyEvidence,fixedArgsStatus} from './declaration-schema.mjs';
import {validPartBText,validDeclaredAction,declaredActionEvidence,revisionArgEvidence} from './declared-actions.mjs';
import {validReply} from './v011.mjs';
import {validLookupReply,semanticWriteRequest,semanticAddRequest,requestDigest} from './v008.mjs';
import {validAddLookupReply} from './amendment029.mjs';
import {actionFieldLabel} from './amendment024.mjs';
import {documentHandOffEvidence,propertyFormRetirementEvidence} from './amendment045.mjs';
import {normaliseAddRequest} from './amendment020.mjs';
import {callLogObservationStatus,callLogMissingCode,validCallLogDeclaration} from './call-log.mjs';
export {validCallLogDeclaration} from './call-log.mjs';
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const nonBlank=v=>typeof v==='string'&&v.trim().length>0;
const pointer=/^(?:\/(?:[^~/]|~[01])*)+$/;
export function suppliedField(data,path) {
 if(typeof path!=='string'||path.length>256||!pointer.test(path))return undefined;
 let value=data;
 for(const encoded of path.slice(1).split('/')) {
  const key=encoded.replaceAll('~1','/').replaceAll('~0','~');
  if(!object(value)&&!Array.isArray(value)||!Object.hasOwn(value,key))return undefined;
  value=value[key];
 }
 return value;
}
const text=v=>typeof v==='string'||object(v)&&Object.keys(v).length>0&&Object.values(v).every(v=>typeof v==='string');
export function personViewEvidence(data,description) {
 const hint=data.personView;
 const known=new Set(['textFields','firstSentence','initialView','document']);
 const fields=hint?.textFields??[];
 const technical=new Set(['complete','nextCursor','ref','revision','scopeRef','componentId']);
 const recognised=object(hint)&&Object.keys(hint).every(k=>known.has(k))&&Array.isArray(fields)&&fields.length<=64&&new Set(fields).size===fields.length&&
  fields.every(p=>typeof p==='string'&&pointer.test(p)&&!p.slice(1).split('/').some(segment=>technical.has(segment.replaceAll('~1','/').replaceAll('~0','~')))&&text(suppliedField(data,p)))&&
  (!hint.firstSentence||fields.includes(hint.firstSentence))&&['generic','document',undefined].includes(hint.initialView);
 let firstSentence=null,view='generic',document;
 if(recognised) {
  const entry=suppliedField(data,hint.firstSentence);
  if(typeof entry==='string')firstSentence=entry;
  else if(object(entry))for(const language of [description.personLanguage,description.language]) {
   const key=typeof language==='string'?Object.keys(entry).find(k=>k.toLowerCase()===language.toLowerCase()):undefined;
   if(key!==undefined){firstSentence=entry[key];break;}
  }
  const d=hint.document,source=suppliedField(data,d?.field);
  if(object(d)&&Object.keys(d).every(k=>['field','format','view','titleField','propertiesField','bodyField','editAction','editInput','editFrom','links','addAction','handOff'].includes(k))&&['titleField','propertiesField','bodyField'].every(k=>!Object.hasOwn(d,k)||suppliedField(data,d[k])!==undefined)&&['editAction','editInput'].every(k=>!Object.hasOwn(d,k)||typeof d[k]==='string')&&(!Object.hasOwn(d,'editFrom')||['field','bodyField'].includes(d.editFrom))&&['markdown','text','table'].includes(d.format)&&d.format===data.format&&['rendered','source'].includes(d.view)&&source!==undefined) {
   document={source,format:d.format,view:d.view};
   if(hint.initialView==='document')view='document';
  } else if(object(d)&&binaryDocumentEvidence(data,description).fault===null&&binaryPropertiesForm(data)) {
   document={properties:suppliedField(data,d.propertiesField)};
   if(Object.hasOwn(d,'titleField'))document.title=suppliedField(data,d.titleField);
   if(hint.initialView==='document')view='document';
  }
 }
 return {firstSentence,view,document};
}
// Sufficient display-form checks only: never coerce, repair or validate input.
function dateForm(value) {
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
 const [year,month,day]=value.split('-').map(Number);
 const february=year%4===0&&(year%100!==0||year%400===0)?29:28;
 return month>=1&&month<=12&&day>=1&&day<=[31,february,31,30,31,30,31,31,30,31,30,31][month-1];
}
export function documentPropertyTypeEvidence(data,description) {
 const notes=new Set();
 if(!declarationAtLeast(description.declareAmendment,'0.0.25'))return {notes:[]};
 const entries=suppliedField(data,data.personView?.document?.propertiesField);
 if(!Array.isArray(entries))return {notes:[]};
 for(const entry of entries) {
  if(!object(entry)||!Object.hasOwn(entry,'type'))continue;
  const value=entry.value;
  const fits={
   text:()=>typeof value==='string'||validPartBText(value,description.language),
   list:()=>Array.isArray(value),number:()=>Number.isFinite(value),checkbox:()=>typeof value==='boolean',
   date:()=>dateForm(value),
   // Leap-second forms stay generic: this bounded check has no leap table.
   'date-time':()=>typeof value==='string'&&dateForm(value.slice(0,10))&&/^[0-9]{4}-[0-9]{2}-[0-9]{2}[Tt](?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](?:\.[0-9]+)?(?:[Zz]|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])$/.test(value),
   tags:()=>Array.isArray(value)&&value.every(item=>typeof item==='string')
  };
  if(typeof entry.type!=='string'||!Object.hasOwn(fits,entry.type))notes.add('unknown document property type ignored');
  else if(!fits[entry.type]())notes.add('document property type mismatch ignored');
 }
 return {notes:[...notes]};
}
export function documentPropertyEditEvidence(data,description,tools) {
 if(declarationAtLeast(description.declareAmendment,'0.0.45'))return propertyFormRetirementEvidence(data,description);
 const missingCodes=new Set();
 if(!declarationAtLeast(description.declareAmendment,'0.0.27'))return {fault:null,missingCodes:[]};
 const entries=suppliedField(data,data.personView?.document?.propertiesField);
 if(!Array.isArray(entries))return {fault:null,missingCodes:[]};
 for(const entry of entries) {
  if(!object(entry)||!['editAction','editInput'].some(key=>Object.hasOwn(entry,key)))continue;
  const actions=Array.isArray(data.actions)?data.actions.filter(action=>action?.name===entry.editAction):[];
  if(typeof entry.editAction!=='string'||actions.length!==1||actions[0].kind!=='operation')return {fault:'service.property_edit_bound'};
  const action=actions[0],revision=revisionArgEvidence(action);
  if(revision.status==='valid'&&(Object.hasOwn(data,'revision')?!equal(revision.value,data.revision):
   declarationAtLeast(description.declareAmendment,'0.0.30')))return {fault:'service.property_edit_bound'};
  const evidence=declaredActionEvidence(action,tools,description.language,description.declareAmendment);
  if(evidence.status==='malformed')return {fault:'service.property_edit_bound'};
  if(evidence.status==='missing'){missingCodes.add(evidence.code);continue;}
  const key=entry.editInput;
  if(typeof key!=='string'||!key.length||key.startsWith('/')&&(!pointer.test(key)||key.slice(1).split('/').some(segment=>!segment.length)))return {fault:'service.property_edit_bound'};
  const segments=key.startsWith('/')?key.slice(1).split('/').map(segment=>segment.replaceAll('~1','/').replaceAll('~0','~')):[key];
  const property=inputPropertyEvidence(action.inputSchema,segments);
  if(property.status==='fail')return {fault:'service.property_edit_bound'};
  if(property.status==='not testable'){missingCodes.add('PROPERTY_EDIT_VALUE_UNPROVEN');continue;}
  if(Object.hasOwn(action.args??{},segments[0])||segments[0]===action.operationIdField||!Object.hasOwn(entry,'value'))return {fault:'service.property_edit_bound'};
  const status=propertyValueStatus(action.inputSchema,segments,entry.value);
  if(status==='fail')return {fault:'service.property_edit_bound'};
  if(status==='not testable')missingCodes.add('PROPERTY_EDIT_VALUE_UNPROVEN');
 }
 return {fault:null,missingCodes:[...missingCodes]};
}
// Project only required membership for the allocator/person inputs. All fixed
// values, optional named inputs, nested schemas and compositions stay checked.
export function fixedOperationArgsStatus(action,personInputs=[]) {
 const exempt=new Set([action.operationIdField,...personInputs]);
 const fixedSchema=structuredClone(action.inputSchema);
 let unbound=false;
 function project(schema) {
  if(!object(schema))return;
  for(const key of Object.keys(schema.properties??{}))if(!exempt.has(key)&&!Object.hasOwn(action.args??{},key))unbound=true;
  if(Array.isArray(schema.required))schema.required=schema.required.filter(key=>!exempt.has(key));
  for(const key of ['allOf','anyOf'])if(Array.isArray(schema[key]))schema[key].forEach(project);
 }
 project(fixedSchema);
 return unbound?'fail':fixedArgsStatus(fixedSchema,action.args??{});
}
export function documentPropertyAddEvidence(data,description,tools) {
 if(declarationAtLeast(description.declareAmendment,'0.0.45'))return propertyFormRetirementEvidence(data,description);
 const valid={fault:null,missingCodes:[]},fault={fault:'service.property_add_bound',missingCodes:[]};
 const document=data.personView?.document;
 if(!declarationAtLeast(description.declareAmendment,'0.0.34')||!Object.hasOwn(document??{},'addAction'))return valid;
 const binding=document.addAction;
 if(!object(binding)||Object.keys(binding).some(key=>!['action','nameInput','valueInput'].includes(key))||!nonBlank(binding.action))return fault;
 const inputs=[binding.nameInput,binding.valueInput];
 if(inputs.some(key=>!nonBlank(key)||key.startsWith('/'))||new Set(inputs).size!==2)return fault;
 const actions=Array.isArray(data.actions)?data.actions.filter(action=>action?.name===binding.action):[];
 if(actions.length!==1||actions[0].kind!=='operation')return fault;
 const entries=suppliedField(data,document.propertiesField);
 if(!Array.isArray(entries)||entries.some(entry=>entry?.removeAction===binding.action))return fault;
 const action=actions[0],revision=revisionArgEvidence(action),missingCodes=new Set();
 if(revision.status!=='valid'||!Object.hasOwn(data,'revision')||!equal(revision.value,data.revision))return fault;
 for(const key of inputs)if(Object.hasOwn(action.args??{},key)||key===action.operationIdField||!validPartBText(actionFieldLabel(action,description.language,[key]),description.language))return fault;
 const evidence=declaredActionEvidence(action,tools,description.language,description.declareAmendment);
 if(evidence.status==='malformed')return fault;
 if(evidence.status==='missing')missingCodes.add(evidence.code);
 if(!object(action.inputSchema))return {fault:null,missingCodes:[...missingCodes]};
 for(const key of inputs) {
  const schema=action.inputSchema.properties?.[key];
  if(Array.isArray(schema?.type)&&schema.type.includes('string')||object(schema)&&Object.hasOwn(schema,'$ref'))missingCodes.add('PROPERTY_ADD_INPUT_UNPROVEN');
  else if(schema?.type!=='string')return fault;
 }
 const fixed=fixedOperationArgsStatus(action,inputs);
 if(fixed==='fail')return fault;
 if(fixed==='not testable')missingCodes.add('PROPERTY_ADD_FIXED_ARGS_UNPROVEN');
 return {fault:null,missingCodes:[...missingCodes]};
}
const binaryPropertiesForm=data=>nonBlank(data.format)&&!['markdown','text','table'].includes(data.format)&&object(data.personView?.document)&&Object.hasOwn(data.personView.document,'propertiesField');
// Supplied labelled positions only. Content is never read or decoded here.
export function binaryDocumentEvidence(data,description) {
 const valid={fault:null,missingCodes:[]},fault={fault:'service.binary_document',missingCodes:[]};
 const document=data.personView?.document;
 if(!object(document)||!nonBlank(data.format)||['markdown','text','table'].includes(data.format))return valid;
 if(Object.keys(document).some(key=>!['propertiesField','titleField','handOff'].includes(key)))return fault;
 const entries=suppliedField(data,document.propertiesField);
 if(!Array.isArray(entries))return fault;
 const suppliedText=value=>typeof value==='string'||validPartBText(value,description.language);
 if(Object.hasOwn(document,'titleField')&&!suppliedText(suppliedField(data,document.titleField)))return fault;
 for(const entry of entries) {
  if(!object(entry)||!suppliedText(entry.label)||!Object.hasOwn(entry,'value'))return fault;
  if(!Object.hasOwn(entry,'type')&&!suppliedText(entry.value))return fault;
 }
 if(documentPropertyTypeEvidence(data,{...description,declareAmendment:'0.0.34'}).notes.includes('document property type mismatch ignored'))return fault;
 return valid;
}
export function documentPropertyRemoveEvidence(data,description,tools) {
 if(declarationAtLeast(description.declareAmendment,'0.0.45'))return propertyFormRetirementEvidence(data,description);
 const valid={fault:null,missingCodes:[]},fault={fault:'service.property_remove_bound',missingCodes:[]};
 if(!declarationAtLeast(description.declareAmendment,'0.0.31'))return valid;
 const entries=suppliedField(data,data.personView?.document?.propertiesField);
 if(!Array.isArray(entries))return valid;
 const used=new Set(),missingCodes=new Set();
 for(const entry of entries) {
  if(!object(entry)||!Object.hasOwn(entry,'removeAction'))continue;
  const name=entry.removeAction,actions=Array.isArray(data.actions)?data.actions.filter(action=>action?.name===name):[];
  if(!nonBlank(name)||used.has(name)||actions.length!==1||actions[0].kind!=='operation')return fault;
  used.add(name);
  const action=actions[0],revision=revisionArgEvidence(action);
  if(revision.status!=='valid'||!Object.hasOwn(data,'revision')||!equal(revision.value,data.revision))return fault;
  const evidence=declaredActionEvidence(action,tools,description.language,description.declareAmendment);
  if(evidence.status==='malformed')return fault;
  if(evidence.status==='missing')missingCodes.add(evidence.code);
  if(!object(action.inputSchema))continue;
  const fixed=fixedOperationArgsStatus(action);
  if(fixed==='fail')return fault;
  if(fixed==='not testable')missingCodes.add('PROPERTY_REMOVE_FIXED_ARGS_UNPROVEN');
 }
 return {fault:null,missingCodes:[...missingCodes]};
}
// Offsets count Unicode code points in the exact supplied body, never UTF-16
// code units or rendered text. This validates data and never follows a link.
export function documentLinksEvidence(data,description,tools) {
 const valid={fault:null,missingCodes:[]},fault={fault:'service.document_links',missingCodes:[]};
 const document=data.personView?.document;
 if(!declarationAtLeast(description.declareAmendment,'0.0.28')||!Object.hasOwn(document??{},'links'))return valid;
 if(!Array.isArray(document.links))return fault;
 const whole=data.truncated!==true&&data.partial!==true&&data.complete!==false&&(data.range===undefined||data.range===null);
 const body=suppliedField(data,document.bodyField),missingCodes=new Set();
 if(whole&&typeof body!=='string')return fault;
 if(!whole)missingCodes.add('DOCUMENT_LINK_BODY_INCOMPLETE');
 const length=typeof body==='string'?[...body].length:0;
 let previousEnd=-Infinity;
 for(const link of document.links) {
  if(!object(link)||Object.keys(link).some(key=>!['start','end','action'].includes(key))||
   !Number.isInteger(link.start)||!Number.isInteger(link.end)||link.start<0||link.start>=link.end||
   link.start<previousEnd||whole&&link.end>length)return fault;
  previousEnd=link.end;
  const actions=Array.isArray(data.actions)?data.actions.filter(action=>action?.name===link.action):[];
  if(typeof link.action!=='string'||actions.length!==1||actions[0].kind!=='read')return fault;
  const action=actions[0];
  const fixed=fixedArgsStatus(action.inputSchema,action.args??{});
  if(fixed==='fail')return fault;
  if(fixed==='not testable')missingCodes.add('READ_FIXED_ARGS_UNPROVEN');
  const evidence=declaredActionEvidence(action,tools,description.language,description.declareAmendment);
  if(evidence.status==='malformed')return fault;
  if(evidence.status==='missing')missingCodes.add(evidence.code);
 }
 return {fault:null,missingCodes:[...missingCodes]};
}
// Same-reply declarations only: these checks send no reads and draw no labels.
export function entryPresentationEvidence(data,description,tools) {
 if(!declarationAtLeast(description.declareAmendment,'0.0.28'))return {fault:null,missingCodes:[]};
 const missingCodes=new Set();
 let entryResults=0;
 function visit(node) {
  if(!object(node))return null;
  if(declarationAtLeast(description.declareAmendment,'0.0.45')) {
   const retirement=propertyFormRetirementEvidence(node,description);
   if(retirement.fault)return retirement.fault;
   const handOff=documentHandOffEvidence(node,description,tools);
   if(handOff.fault)return handOff.fault;
   for(const code of handOff.missingCodes)missingCodes.add(code);
  } else {
   const addition=documentPropertyAddEvidence(node,description,tools);
   if(addition.fault)return addition.fault;
   for(const code of addition.missingCodes)missingCodes.add(code);
  }
  if(declarationAtLeast(description.declareAmendment,'0.0.34')) {
   const binary=binaryDocumentEvidence(node,description);
   if(binary.fault)return binary.fault;
  }
  if(!declarationAtLeast(description.declareAmendment,'0.0.45')) {
   const removal=documentPropertyRemoveEvidence(node,description,tools);
   if(removal.fault)return removal.fault;
   for(const code of removal.missingCodes)missingCodes.add(code);
  }
  const links=documentLinksEvidence(node,description,tools);
  if(links.fault)return links.fault;
  for(const code of links.missingCodes)missingCodes.add(code);
  const properties=suppliedField(node,node.personView?.document?.propertiesField);
  for(const entry of Array.isArray(properties)?properties:[]) {
   if(!object(entry)||!Object.hasOwn(entry,'valueLabels'))continue;
   const labels=entry.valueLabels;
   if(!object(labels)||!Object.values(labels).every(value=>typeof value==='string'||validPartBText(value,description.language)))return 'service.property_value_labels';
  }
  if(Object.hasOwn(node,'openOnEntry')) {
   if(++entryResults>1)return 'service.open_on_entry';
   const content=node.content,table=object(content)&&Array.isArray(content.columns)?content:null;
   let rows=node.rows??table?.rows??content?.rows??content?.entries;
   if(table&&Array.isArray(rows))rows=rows.map(row=>Object.fromEntries(table.columns.flatMap((key,n)=>table.columns.indexOf(key)===table.columns.lastIndexOf(key)&&Array.isArray(row)&&n<row.length?[[key,row[n]]]:[])));
   const matches=Array.isArray(rows)?rows.filter(row=>object(row)&&row.ref===node.openOnEntry):[];
   if(typeof node.openOnEntry!=='string'||node.openOnEntry.length===0||matches.length!==1)return 'service.open_on_entry';
   const reads=Array.isArray(matches[0].actions)?matches[0].actions.filter(action=>action?.kind==='read'):[];
   if(reads.length!==1)return 'service.open_on_entry';
   const action=reads[0];
   const fixed=fixedArgsStatus(action.inputSchema,action.args??{});
   if(fixed==='fail')return 'service.open_on_entry';
   if(fixed==='not testable')missingCodes.add('READ_FIXED_ARGS_UNPROVEN');
   const evidence=declaredActionEvidence(action,tools,description.language,description.declareAmendment);
   if(evidence.status==='malformed')return 'service.open_on_entry';
   if(evidence.status==='missing')missingCodes.add(evidence.code);
  }
  for(const child of Array.isArray(node.components)?node.components:[]) {
   const fault=visit(child);if(fault)return fault;
  }
  return null;
 }
 return {fault:visit(data),missingCodes:[...missingCodes]};
}
// Protocol positions only; an ordinary diagnostic key named state is not a
// declaration of attempt state. Unknown held-attempt text supplies no proof.
function technicalPathStatus(data,segments) {
 const blocked=[],unproven=[],revisionKeys=['revision','expectedRevision','currentRevision','baseRevision','beforeRevision'];
 const covers=path=>path.length<=segments.length&&path.every((key,index)=>segments[index]===key);
 function visit(node,path=[],receipt=false,stateKeys=[]) {
  if(!object(node))return;
  if(node.ok===false||receipt&&node.outcome==='refused'){blocked.push(path);return;}
  const held=Object.hasOwn(node,'pendingState')||['pending','refused','unknown'].includes(node.state)||node.code==='UNKNOWN'||node.effect==='unknown';
  if(held)unproven.push(path);
  const operation=[node.actions,node.operations].some(actions=>Array.isArray(actions)&&actions.some(action=>action?.kind==='operation'));
  const fixed=['state','stateLabel','pendingState','pendingLabel','outcome','recovery','recoveryActions','nextActions',...stateKeys,
   ...(held?['message','reason','code','actions','operations']:[]),...(held||receipt||operation?revisionKeys:[])];
  for(const key of fixed)if(Object.hasOwn(node,key))blocked.push([...path,key]);
  for(const key of ['actions','operations'])if(Array.isArray(node[key]))node[key].forEach((action,index)=>{
   const at=[...path,key,String(index)];
   if(['lookup','replay'].includes(action?.kind))blocked.push(at);
   else {
    const revision=revisionArgEvidence(action);
    if(revision.status==='valid')blocked.push([...at,'args',...revision.segments]);
    else if(object(action?.args))blocked.push([...at,'args']);
   }
  });
  for(const key of ['components','scopes'])if(Array.isArray(node[key]))node[key].forEach((child,index)=>visit(child,[...path,key,String(index)]));
  for(const key of ['currentActivity','nextOccasion'])visit(node[key],[...path,key]);
  visit(node.receipt,[...path,'receipt'],true);
  const hint=node.presentationHint,states=[hint?.statusField,hint?.currentField].filter(key=>typeof key==='string');
  if(Array.isArray(hint?.fields))hint.fields.forEach((field,index)=>{if(states.includes(field?.key))blocked.push([...path,'presentationHint','fields',String(index)]);});
  for(const [rows,at]of [[node.entries,[...path,'entries']],[node.rows,[...path,'rows']],[node.content?.entries,[...path,'content','entries']],[node.content?.rows,[...path,'content','rows']]]) {
   if(!Array.isArray(rows))continue;
   rows.forEach((row,index)=>{
    const rowPath=[...at,String(index)],columns=node.content?.columns??node.columns;
    if(Array.isArray(row)&&Array.isArray(columns))columns.forEach((key,n)=>{if(states.includes(key))blocked.push([...rowPath,String(n)]);});
    else visit(row,rowPath,false,states);
   });
  }
 }
 visit(data);
 return blocked.some(path=>covers(path)||segments.length<=path.length&&segments.every((key,index)=>path[index]===key))?'fail':unproven.some(covers)?'not testable':'pass';
}
export function technicalFieldsEvidence(data,description) {
 const missingCodes=new Set(),fault={fault:'service.technical_fields',missingCodes:[]};
 if(!declarationAtLeast(description.declareAmendment,'0.0.27')||!object(data))return {fault:null,missingCodes:[]};
 if(Object.hasOwn(data,'technicalFields')) {
  if(!Array.isArray(data.technicalFields))return fault;
  for(const path of data.technicalFields) {
   if(typeof path!=='string'||path.length>256||!pointer.test(path))return fault;
   const segments=path.slice(1).split('/').map(segment=>segment.replaceAll('~1','/').replaceAll('~0','~'));
   const status=technicalPathStatus(data,segments),value=suppliedField(data,path);
   if(status==='fail')return fault;
   if(status==='not testable')missingCodes.add('TECHNICAL_ATTEMPT_CONTEXT_UNPROVEN');
   if(typeof value==='string')continue;
   if(!object(value)||Object.keys(value).length===0||!Object.values(value).every(value=>typeof value==='string'))return fault;
   if(description.language===undefined){missingCodes.add('TECHNICAL_TEXT_LANGUAGE_MISSING');continue;}
   if(!validPartBText(value,description.language))return fault;
  }
 }
 for(const child of Array.isArray(data.components)?data.components:[]) {
  const result=technicalFieldsEvidence(child,description);
  if(result.fault)return fault;
  for(const code of result.missingCodes)missingCodes.add(code);
 }
 return {fault:null,missingCodes:[...missingCodes]};
}
export function validStandingLookup(action,tools,language,marker) {
 return validDeclaredAction(action,tools,language,marker)&&action.name==='lookup'&&action.kind==='read'&&
  !Object.hasOwn(action,'operationId')&&!Object.hasOwn(action,'operationIdField')&&!Object.hasOwn(action.args??{},'operationId')&&
  action.inputSchema.properties?.operationId?.type==='string'&&action.inputSchema.required?.includes('operationId')&&
  tools.find(t=>t.name===action.tool)?.inputSchema?.properties?.operationId?.type==='string'&&
  tools.find(t=>t.name===action.tool)?.inputSchema?.required?.includes('operationId');
}
export function validLookupObservation(i) {
 if(!validStandingLookup(i.standing,i.tools,'en',i.description?.declareAmendment))return false;
 const expected=i.kind==='bound'?{operationId:i.retainedId}:i.personRequest;
 return equal(i.actualRequest,expected)&&(!i.bound||i.bound.kind==='lookup'&&i.bound.operationId===i.retainedId)&&
  i.allocated===false&&i.response?.ok===false&&i.response.code===(Object.hasOwn(expected,'operationId')?'NOT_FOUND':'INVALID_INPUT');
}
export function readerVersionEvidence(trusted,description,manifest) {
 if(!Array.isArray(trusted?.declarations)||!Array.isArray(trusted?.displays)||![...trusted.declarations,...trusted.displays,...(trusted.legacyDeclarations??[])].every(v=>typeof v==='string'&&/^0\.0\.\d+$/.test(v)))return null;
 const marker=description.declareAmendment;
 const declaration=marker===undefined||(trusted.legacyDeclarations??[]).includes(marker)?'legacy':trusted.declarations.includes(marker)?'supported':'unsupported';
 return {declaration,version:marker,display:trusted.displays.includes(manifest?.declarationVersion)?'supported':'generic'};
}
// settled/freshRead/shownRevision are named test-driver observations. A real
// adapter supplies the identified validated receipt/read, never public booleans.
export function settlementEvidence(i) {
 const s=i.settled;
 if(!object(s)||!nonBlank(s.observationId)||!object(i.binding)||!object(i.retained)||!s.reply?.receipt)return false;
 try{
  if(s.service!==i.binding.service||s.workspace!==i.binding.workspace||s.target!==(i.binding.target??i.retained.ref??i.retained.under))return false;
  if(s.reply.contractVersion==='0.0.8'&&['file.write','material.add'].includes(i.operation)) {
   const normalised=i.operation==='material.add'?normaliseAddRequest(i.retained,i.description):i.retained;
   if(normalised===null)return false;
   const semantic=i.operation==='file.write'?semanticWriteRequest(i.retained):semanticAddRequest(normalised,i.description);
   const valid=i.operation==='material.add'?validAddLookupReply(s.reply,i.description,i.retained):validLookupReply(s.reply);
   return valid.valid&&s.reply.workspace===i.binding.workspace&&
    s.reply.receipt.operationId===i.retained.operationId&&s.reply.receipt.requestDigest===requestDigest(semantic)&&
    (i.operation!=='file.write'||s.reply.receipt.ref===null||s.reply.receipt.ref===i.retained.ref);
  }
  return validReply(s.reply,{lookup:true,operation:i.operation,workspace:i.binding.workspace,instance:s.reply.instance,request:i.retained}).valid;
 }
 catch{return false;}
}
export function freshReadEvidence(i) {
 const r=i.freshRead;
 return object(r)&&nonBlank(r.observationId)&&nonBlank(r.tool)&&object(r.args)&&object(r.reply)&&
  r.service===i.binding?.service&&r.workspace===i.binding?.workspace&&r.target===i.retained?.ref&&
  r.args.ref===r.target&&equal(r.args,{...i.readAction?.args})&&r.reply.ref===r.target&&r.reply.revision===i.shownRevision&&nonBlank(i.shownRevision)&&
  i.tools?.some(t=>t.name===r.tool)&&i.readAction?.kind==='read'&&i.readAction.tool===r.tool&&validDeclaredAction(i.readAction,i.tools,'en',i.description?.declareAmendment);
}
const caller=v=>object(v)&&equal(Object.keys(v).sort(),['client','route'])&&['client','shell'].includes(v.route)&&/^[a-z][a-z0-9-]{0,63}$/.test(v.client);
export const AMENDMENT019_ROWS=Object.freeze([
 ['N6','declare.person_view'],['N3','declare.caller'],['N10','declare.call_log'],['N4','declare.standing_lookup'],['N10','reader.declaration_versions'],['N5','declare.settlement']
].map(([rule,element])=>Object.freeze({rule,element,level:'required'})));
export const AMENDMENT019_DEFINITIONS={
 'declare.person_view':{group:'amendment019',cases:['view-alpha','view-beta','view-absent','view-unknown','view-unsafe','view-partial','view-absent-empty','view-attach-without-feed'],available:i=>i.data!==undefined&&i.description!==undefined,check(i,o,calls,check){
  const evidence=personViewEvidence(i.data,i.description);
  for(const note of documentPropertyTypeEvidence(i.data,i.description).notes)check.note(note);
  const edits=documentPropertyEditEvidence(i.data,i.description,i.tools);
  check(edits.fault===null);for(const code of edits.missingCodes??[])check.missing(code);
  const entry=entryPresentationEvidence(i.data,i.description,i.tools);
  check(entry.fault===null);for(const code of entry.missingCodes)check.missing(code);
  const technical=technicalFieldsEvidence(i.data,i.description);
  check(technical.fault===null);for(const code of technical.missingCodes)check.missing(code);
  check(equal(o.data,i.data));check(equal(o.firstSentence,evidence.firstSentence));check(o.view===evidence.view);
  check(equal(o.source,evidence.document?.source));check(equal(o.document,evidence.document));
  check(equal(o.emptyText,i.collection.emptyText));check(o.executable===false&&equal(o.resources,[])&&!Object.hasOwn(o,'title'));check(calls.length===0);
 }},
 'declare.caller':{group:'amendment019',cases:['caller-family-local','caller-family-box','caller-native-local','caller-native-box','caller-historical','caller-legacy-route','caller-label-absent','caller-label-normalise','caller-label-fallback','caller-label-supplied'],available:i=>i.trusted!==undefined&&i.receipt!==undefined&&i.event!==undefined&&i.lookup!==undefined&&i.replay!==undefined&&i.historical!==undefined&&i.historicalExpected!==undefined,check(i,o,calls,check){
  check(caller(i.trusted));if(i.labelProvisioning!==undefined)check(equal(i.trusted,callerBinding(i.labelProvisioning)));for(const record of [i.receipt,i.event,i.lookup,i.replay])check(equal(record.caller,i.trusted));
  check(equal(o.historical,i.historicalExpected));check(equal(o,{receipt:i.receipt,event:i.event,lookup:i.lookup,replay:i.replay,historical:i.historicalExpected}));check(calls.length===0);
 }},
 'declare.call_log':{group:'amendment019',cases:['call-log-declared','call-log-first-append','call-log-first-failure','call-log-no-workspace','call-log-multiple'],available:i=>i.description!==undefined&&i.observation!==undefined,check(i,o,calls,check){
  if(!Object.hasOwn(i.description,'callLog'))check.missing('CALL_LOG_DECLARATION_MISSING');
  else{const log=i.description.callLog;check(validCallLogDeclaration(log,i.description.declareAmendment,i.description.language));check(equal(i.observation.allowList,log.files)&&i.observation.maxBytes===log.maxBytes&&i.observation.retentionDays===log.retentionDays);if(['before','after'].some(side=>object(i.observation[side])&&!Object.hasOwn(i.observation[side],'directories')))check.missing('CALL_LOG_DIRECTORY_SNAPSHOT_MISSING');else if(!Object.hasOwn(i.observation,'trustedCaller'))check.missing('CALL_LOG_CALLER_BINDING_MISSING');else {const status=callLogObservationStatus(i.observation,log,i.description.declareAmendment,i.description.language);if(status==='not testable')check.missing(callLogMissingCode(i.observation,log));else check(status==='pass');}}
  check(equal(o,i.observation));check(calls.length===0);
 }},
 'declare.standing_lookup':{group:'amendment019',cases:['lookup-unknown-id','lookup-no-id','lookup-mismatched-bound-id','lookup-guessed-id'],available:i=>i.standing!==undefined&&i.tools!==undefined&&i.actualRequest!==undefined,check(i,o,calls,check){
  check(validLookupObservation(i));check(equal(o,{request:i.actualRequest,response:i.response}));check(calls.length===0);
 }},
 'reader.declaration_versions':{group:'amendment019',cases:['reader-supported','reader-legacy','reader-absent','reader-unknown','reader-unsupported-display'],available:i=>i.trusted!==undefined&&i.description!==undefined,check(i,o,calls,check){
  const expected=readerVersionEvidence(i.trusted,i.description,i.manifest);if(!expected)check.missing('READER_SUPPORTED_VERSIONS_MISSING');else check(equal(o,{...expected,data:i.description,actions:i.actions}));check(calls.length===0);
 }},
 'declare.settlement':{group:'amendment019',cases:['settlement-confirmed','settlement-drift','settlement-pending','settlement-stale-read'],available:i=>i.binding!==undefined&&i.retained!==undefined&&i.shownRevision!==undefined,check(i,o,calls,check){
  check(o.settled===settlementEvidence(i));check(o.freshRead===freshReadEvidence(i));check(equal(o.retained,i.retained));check(calls.length===0);
 }}
};
export function placementEvidence(i) {
 const args=i.action?.args,p=i.provenance;
 if(p?.declared!==true||!nonBlank(args?.scopeRef)||!nonBlank(args?.componentId)||
  p.scopeRef!==undefined&&p.scopeRef!==args.scopeRef||p.componentId!==undefined&&p.componentId!==args.componentId)return {position:'generic'};
 const scopes=i.scopes?.filter(s=>s.ref===args.scopeRef),components=i.components?.filter(c=>c.scope?.ref===args.scopeRef&&c.id===args.componentId);
 return scopes?.length===1&&components?.length===1?{position:'component',scopeRef:args.scopeRef,componentId:args.componentId}:{position:'generic'};
}
