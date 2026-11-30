// Bounded declaration evidence only. No wish is written and no call or id is
// allocated. The shared helpers are called only after module initialisation.
import {isDeepStrictEqual as equal} from 'node:util';
import {declarationAtLeast} from './declaration-schema.mjs';
import {revisionArgEvidence,declaredActionEvidence,validPartBText} from './declared-actions.mjs';
import {actionFieldLabel} from './amendment024.mjs';
import {suppliedField,fixedOperationArgsStatus} from './amendment019.mjs';
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const plainObject=value=>object(value)&&(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null);
const nonBlank=value=>typeof value==='string'&&value.trim().length>0;

function handOffTargetEvidence(action,target,revisionSegments) {
 if(!plainObject(action.args))return {fault:'service.hand_off_bound',missingCodes:[]};
 if(!nonBlank(target))return {fault:null,missingCodes:['HAND_OFF_TARGET_UNPROVEN']};
 const visited=new Set();let cut=false;
 const hasTarget=(value,path=[])=>{
  if(visited.has(value))return false;
  // Members of args are level 1. Compare level 128, never level 129.
  if(path.length>=128){if(Object.keys(value).length)cut=true;return false;}
  visited.add(value);
  return Object.keys(value).some(key=>{
   const position=[...path,key],child=value[key];
   return !equal(position,revisionSegments)&&(child===target||plainObject(child)&&hasTarget(child,position));
  });
 };
 if(!hasTarget(action.args))
  return cut?{fault:null,missingCodes:['HAND_OFF_TARGET_UNPROVEN']}:{fault:'service.hand_off_bound',missingCodes:[]};
 return {fault:null,missingCodes:[]};
}

function handOffEvidence(binding,offered,description,tools,checkAction) {
 const fault={fault:'service.hand_off_bound',missingCodes:[]};
 if(!plainObject(binding)||Object.keys(binding).some(key=>!['action','textInput'].includes(key))||
  !nonBlank(binding.action))return fault;
 const key=binding.textInput;
 if(!nonBlank(key)||key.startsWith('/'))return fault;
 const list=Array.isArray(offered)?offered:[];
 if(list.some(action=>!object(action)))return fault;
 const actions=list.filter(action=>action?.name===binding.action);
 if(actions.length!==1||actions[0].kind!=='operation'||new Set(list.map(action=>action?.name)).size!==list.length)return fault;
 const action=actions[0],missingCodes=new Set();
 const checked=checkAction?.(action);
 if(checked?.fault)return checked;
 for(const code of checked?.missingCodes??[])missingCodes.add(code);
 if(Object.hasOwn(action.args??{},key)||key===action.operationIdField||
  !validPartBText(actionFieldLabel(action,description.language,[key]),description.language))return fault;
 const evidence=declaredActionEvidence(action,tools,description.language,description.declareAmendment);
 if(evidence.status==='malformed')return fault;
 if(evidence.status==='missing')missingCodes.add(evidence.code);
 if(!object(action.inputSchema))return {fault:null,missingCodes:[...missingCodes]};
 const schema=action.inputSchema.properties?.[key];
 if(Array.isArray(schema?.type)&&schema.type.includes('string')||object(schema)&&Object.hasOwn(schema,'$ref'))missingCodes.add('HAND_OFF_INPUT_UNPROVEN');
 else if(schema?.type!=='string')return fault;
 const fixed=fixedOperationArgsStatus(action,[key]);
 if(fixed==='fail')return fault;
 if(fixed==='not testable')missingCodes.add('HAND_OFF_FIXED_ARGS_UNPROVEN');
 return {fault:null,missingCodes:[...missingCodes]};
}

export function documentHandOffEvidence(data,description,tools) {
 const valid={fault:null,missingCodes:[]},fault={fault:'service.hand_off_bound',missingCodes:[]};
 const document=data.personView?.document;
 if(!declarationAtLeast(description.declareAmendment,'0.0.45')||!Object.hasOwn(document??{},'handOff'))return valid;
 const binding=document.handOff;
 return handOffEvidence(binding,data.actions,description,tools,action=>{
  const entries=suppliedField(data,document.propertiesField);
  // At 0.0.45 or later the visit reports retirement first, so addAction and
  // entry editAction/removeAction sharing clauses are reached only by direct
  // callers. They stay for C45 section 1 point 4; document editAction stays live.
  if(document.editAction===binding.action||document.addAction?.action===binding.action||
   (Array.isArray(entries)?entries:[]).some(entry=>entry?.editAction===binding.action||entry?.removeAction===binding.action))return fault;
  const revision=revisionArgEvidence(action);
  if(revision.status!=='valid'||!Object.hasOwn(data,'revision')||!equal(revision.value,data.revision))return fault;
  return handOffTargetEvidence(action,data.ref,revision.segments);
 });
}

// Check every supplied scope, regardless of which one a reader has selected.
// Only the enclosing scope's actions bind; a scope supplies no revision.
export function scopeHandOffEvidence(description,tools) {
 const valid={fault:null,missingCodes:[]},fault={fault:'service.hand_off_bound',missingCodes:[]};
 if(!declarationAtLeast(description.declareAmendment,'0.0.45'))return valid;
 if(!Array.isArray(description.scopes))return fault;
 const missingCodes=new Set();
 for(const scope of description.scopes) {
  if(!object(scope))return fault;
  if(!Object.hasOwn(scope,'handOff'))continue;
  const evidence=handOffEvidence(scope.handOff,scope.actions,description,tools,action=>handOffTargetEvidence(action,scope.ref));
  if(evidence.fault)return evidence;
  for(const code of evidence.missingCodes)missingCodes.add(code);
 }
 return {fault:null,missingCodes:[...missingCodes]};
}

// Presence is a service fault from C45, irrespective of a retired member's
// value or binding. Supplied properties and ordinary actions stay unchanged.
export function propertyFormRetirementEvidence(data,description) {
 const valid={fault:null,missingCodes:[]},fault={fault:'service.property_form_retired',missingCodes:[]};
 if(!declarationAtLeast(description.declareAmendment,'0.0.45'))return valid;
 const document=data.personView?.document;
 if(Object.hasOwn(document??{},'addAction'))return fault;
 const entries=suppliedField(data,document?.propertiesField);
 if(Array.isArray(entries)&&entries.some(entry=>object(entry)&&
  ['editAction','editInput','removeAction'].some(key=>Object.hasOwn(entry,key))))return fault;
 return valid;
}
