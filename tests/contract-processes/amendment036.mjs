// Bounded fabricated declaration/invocation evidence only. No live reader,
// calls, file access, view mutation or general refresh sequence is supplied.
import {isDeepStrictEqual as equal} from 'node:util';
import {componentReadBindingEvidence} from './amendment021.mjs';
import {fullyBoundReadEvidence,validDeclaredAction} from './declared-actions.mjs';
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const own=(value,key)=>object(value)&&Object.hasOwn(value,key);
const nonBlank=value=>typeof value==='string'&&value.trim().length>0&&value.isWellFormed();
const actions=container=>Array.isArray(container?.actions)?container.actions:[];
const sourceAllowed=reply=>object(reply)&&reply.ok!==false&&!['CONFLICT','UNKNOWN'].includes(reply.code)&&!['refused','conflict','unknown','CONFLICT','UNKNOWN'].includes(reply.outcome);
export function alsoReadEvidence(action,description,tools,shownReplies=[]) {
 const permittedCalls=[],missingCodes=new Set();let fault=false;
 const result=()=>({fault:fault?'service.also_read':null,missingCodes:[...missingCodes],permittedCalls});
 if(!own(action,'alsoRead'))return result();
 if(action.kind!=='operation'||!Array.isArray(action.alsoRead)){fault=true;return result();}
 if(action.alsoRead.length>4)fault=true;
 for(const entry of action.alsoRead.slice(0,4)) {
  let binding;
  if(object(entry)&&Object.keys(entry).length===2&&nonBlank(entry.scopeRef)&&nonBlank(entry.componentId)) {
   binding=componentReadBindingEvidence(description,entry,tools,{wholeSchema:true,automatic:true});
  }else if(object(entry)&&Object.keys(entry).length===2&&nonBlank(entry.tool)&&object(entry.args)) {
   const matches=shownReplies.filter(sourceAllowed).flatMap(actions).filter(read=>read?.kind==='read'&&read.tool===entry.tool&&equal(read.args??{},entry.args));
   if(matches.length!==1){fault=true;continue;}
   binding=fullyBoundReadEvidence(matches[0],description,tools,{automatic:true});
  }else {fault=true;continue;}
  if(binding.fault)fault=true;
  for(const code of binding.missingCodes)missingCodes.add(code);
  for(const call of binding.permittedCalls)if(!permittedCalls.some(other=>equal(call,other)))permittedCalls.push(call);
 }
 return result();
}
// The source reply, observed outcome and already-sent calls are trusted test
// driver observations, never new public fields. Each listed call is an upper
// bound a reader may omit; this function performs no invocation.
export function operationFollowUpEvidence(input) {
 const {action,description,tools,sourceReply,operationOutcome,fromRead,retry,alreadySent=[]}=input;
 const none={permittedCalls:[]};
 if(operationOutcome!=='confirmed'||fromRead===true||retry===true||action?.kind!=='operation')return none;
 const offered=sourceReply===undefined?(description.components??[]).flatMap(component=>component.operations??[]):sourceAllowed(sourceReply)?actions(sourceReply):[];
 if(!offered.some(candidate=>equal(candidate,action))||!validDeclaredAction(action,tools,description.language,description.declareAmendment))return none;
 const binding=alsoReadEvidence(action,description,tools,[...(sourceReply?[sourceReply]:[]),...(input.shownReplies??[])]);
 return {permittedCalls:binding.permittedCalls.filter(call=>!alreadySent.some(sent=>equal(call,sent)))};
}
