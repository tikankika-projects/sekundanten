// Bounded fabricated reader observations only; no live calls or storage.
import {isDeepStrictEqual as equal} from 'node:util';
import {validDeclaredAction,validPartBText,declaredActionEvidence,fullyBoundReadEvidence} from './declared-actions.mjs';
import {declarationAtLeast} from './declaration-schema.mjs';
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const own=(value,key)=>object(value)&&Object.hasOwn(value,key);
const nonBlank=value=>typeof value==='string'&&value.trim().length>0;
const actions=value=>[...(Array.isArray(value?.actions)?value.actions:[]),...(Array.isArray(value?.operations)?value.operations:[])].filter(object);
const containersValid=description=>['scopes','components'].every(key=>!own(description,key)||Array.isArray(description[key])&&description[key].every(object));
const containers=description=>['scopes','components'].flatMap(key=>Array.isArray(description[key])?description[key].filter(object):[]);
const pairOf=item=>({scopeRef:item.scopeRef,componentId:item.componentId});
function componentAt(description,item) {
 if(!containersValid(description))return null;
 if(!nonBlank(item?.scopeRef)||!nonBlank(item?.componentId))return null;
 if(!Array.isArray(description.scopes)||description.scopes.filter(scope=>scope?.ref===item.scopeRef).length!==1)return null;
 const found=(Array.isArray(description.components)?description.components:[]).filter(component=>component.id===item.componentId&&component.scope?.ref===item.scopeRef);
 return found.length===1?found[0]:null;
}
const fixedRequired=action=>object(action?.args)&&Array.isArray(action.inputSchema?.required??[])&&
 (action.inputSchema?.required??[]).every(key=>own(action.args,key));
const invocation=action=>({tool:action.tool,args:structuredClone(action.args??{})});
export function componentReadBindingEvidence(description,item,tools,{wholeSchema=false,automatic=false}={}) {
 const component=componentAt(description,item),target=component?pairOf(item):null;
 const invalid={target,permittedCalls:[],fault:true,missingCodes:[]};
 if(!component)return invalid;
 const reads=actions(component).filter(action=>action.kind==='read'&&
  action.args?.scopeRef===target.scopeRef&&action.args?.componentId===target.componentId&&!own(action.args,'itemRef'));
 if(reads.length!==1)return invalid;
 const action=reads[0];
 if(!fixedRequired(action))return invalid;
 if(wholeSchema) {
  const evidence=fullyBoundReadEvidence(action,description,tools,{automatic});
  return {target,permittedCalls:evidence.permittedCalls,fault:evidence.fault!==null,missingCodes:evidence.missingCodes};
 }
 const evidence=declaredActionEvidence(action,tools,description.language,description.declareAmendment);
 if(evidence.status==='malformed')return invalid;
 if(evidence.status==='missing')return {target,permittedCalls:[],fault:false,missingCodes:[evidence.code]};
 return {target,permittedCalls:[invocation(action)],fault:false,missingCodes:[]};
}
export function navigationReadEvidence(description,item,tools) {
 const {target,permittedCalls}=componentReadBindingEvidence(description,item,tools);
 // This is an upper bound: a reader may instead only select.
 return {target,permittedCalls};
}
// Fabricated display/binding evidence, not a reader or an invocation. Validate
// every supplied scope; only the current scope contributes eligible entries.
export function topBarEvidence(description,tools,currentScopeRef) {
 const entries=[],missingCodes=new Set();let fault=false;
 if(!Array.isArray(description.scopes))return {entries,fault:'service.top_bar',missingCodes:[]};
 for(const scope of description.scopes) {
  if(!own(scope,'topBar'))continue;
  if(!Array.isArray(scope.topBar)){fault=true;continue;}
  if(scope.topBar.length>4)fault=true;
  for(const entry of scope.topBar.slice(0,4)) {
   if(!object(entry)||Object.keys(entry).some(key=>!['scopeRef','componentId','label'].includes(key))||
    !validPartBText(entry.label,description.language)||entry.scopeRef!==scope.ref) {fault=true;continue;}
   const binding=componentReadBindingEvidence(description,entry,tools);
   if(binding.fault)fault=true;
   for(const code of binding.missingCodes)missingCodes.add(code);
   if(currentScopeRef===scope.ref&&binding.permittedCalls.length===1)entries.push({entry:structuredClone(entry),call:binding.permittedCalls[0]});
  }
 }
 return {entries,fault:fault?'service.top_bar':null,missingCodes:[...missingCodes]};
}
export function pagedReadEvidence(input) {
 const {description,tools,page,tool,cursorProperty,last,act}=input;
 const reply=structuredClone(page),cursorInContent=own(page.content,cursorProperty);
 const candidates=actions(page).filter(action=>own(action.args,cursorProperty));
 const supplied=tools.find(entry=>entry.name===tool);
 let valid=last===true&&!cursorInContent&&candidates.length===0;
 let offered=[];
 if(last===false&&candidates.length===1) {
  const action=candidates[0],cursor=action.args[cursorProperty];
  valid=nonBlank(cursorProperty)&&nonBlank(cursor)&&action.kind==='read'&&action.tool===tool&&
   validDeclaredAction(action,tools,description.language,description.declareAmendment)&&fixedRequired(action)&&
   action.args.scopeRef===page.scopeRef&&action.args.componentId===page.componentId&&
   own(action.args,'itemRef')===own(page,'itemRef')&&(!own(page,'itemRef')||action.args.itemRef===page.itemRef)&&
   (!cursorInContent||equal(page.content[cursorProperty],cursor))&&
   object(supplied?.inputSchema?.properties?.[cursorProperty])&&!(supplied.inputSchema.required??[]).includes(cursorProperty)&&
   page.partial===true&&validPartBText(page.coverage,description.language)&&nonBlank(page.revision);
  if(valid)offered=[structuredClone(action)];
 }
 return {reply,offered,fault:valid?null:'service.paged_read',calls:act===true&&offered.length?[invocation(offered[0])]:[]};
}
export function placeEvidence(description,entry,tools,act=false,describeArgs={},refresh) {
 let item=null,unresolved=false,missingId=false;
 if(own(entry,'navigationId')&&!nonBlank(entry.navigationId))unresolved=true;
 else if(own(entry,'navigationId')) {
  const declaredItems=description.navigation?.items;
  const held=!own(description,'navigation')||(object(description.navigation)&&Array.isArray(declaredItems));
  const items=own(describeArgs,'scopeRef')||!held?[]:(declaredItems??[]).filter(item=>item?.id===entry.navigationId);
  missingId=!own(describeArgs,'scopeRef')&&held&&items.length===0;
  if(items.length===1)item=items[0];else unresolved=true;
 }else if(own(entry,'scopeRef')||own(entry,'componentId'))item=pairOf(entry);
 const scopeOnly=containersValid(description)&&item&&!own(item,'componentId')&&own(entry,'navigationId')&&Array.isArray(description.scopes)&&description.scopes.filter(scope=>scope?.ref===item.scopeRef).length===1;
 const selected=item?componentAt(description,item):null;
 if(item&&!selected&&!scopeOnly)unresolved=true;
 const target=unresolved||!item?null:own(entry,'navigationId')?{navigationId:entry.navigationId}:pairOf(item);
 const declared=Array.isArray(entry.actions)?entry.actions:[];
 const valid=action=>action?.kind==='read'&&validDeclaredAction(action,tools,description.language,description.declareAmendment);
 const fault=own(entry,'actions')&&(!Array.isArray(entry.actions)||declared.some(action=>!valid(action)))?'service.place':null;
 const offered=declared.filter(valid);
 const permittedCalls=act===true&&item&&!unresolved?navigationReadEvidence(description,item,tools).permittedCalls:[];
 if(act===true&&missingId&&nonBlank(refresh?.describeTool)) {
  const fresh=rowRefreshEvidence(entry,describeArgs,refresh);
  return {entry:structuredClone(entry),target:fresh.target,offered:[],fault,permittedCalls:fresh.permittedCalls};
 }
 return {entry:structuredClone(entry),target,offered:structuredClone(offered),fault,permittedCalls};
}
function describeActions(description,tools,describeArgs) {
 return [description,...containers(description)].flatMap(actions)
  .concat([description.currentActivity,description.nextOccasion].filter(object)
   .flatMap(entry=>placeEvidence(description,entry,tools,false,describeArgs).offered));
}
function uniqueActions(declarations) {return declarations.filter((action,index)=>declarations.findIndex(other=>equal(action,other))===index);}
// Pages, request args and retained declaration provenance below are test-driver
// observations. They add no public reply fields or catalogue completeness claim.
function continuationPages(firstCursor,pages) {
 const accepted=[],seen=new Set();let cursor=firstCursor;
 for(const page of pages??[]) {
  if(!nonBlank(cursor)||page.cursor!==cursor||seen.has(cursor))break;
  seen.add(cursor);
  accepted.push(page);cursor=page.nextCursor;
 }
 return {accepted,remaining:cursor};
}
// The actual describe inventory entry alone advertises the continuation input.
export function advertisedDescribeCursor(tools,tool) {
 const schema=Array.isArray(tools)?tools.find(entry=>entry?.name===tool)?.inputSchema:undefined;
 return object(schema?.properties?.cursor)&&schema.properties.cursor.type==='string'&&
  (!own(schema,'required')||Array.isArray(schema.required)&&!schema.required.includes('cursor'));
}
function describeContinuation(first,pages,tool,tools) {
 const accepted=[],requested=[],seen=new Set();let held=first,cursor=held?.catalogue?.nextCursor;
 if(!advertisedDescribeCursor(tools,tool))return {accepted,requested,remaining:cursor};
 for(const page of pages??[]) {
  if(held?.catalogue?.complete!==false||!nonBlank(cursor)||page?.cursor!==cursor||seen.has(cursor))break;
  seen.add(cursor);requested.push(cursor);
  if(!object(page.description?.catalogue)||page.description.ok===false)break;
  accepted.push(page);held=page.description;cursor=held.catalogue.nextCursor;
 }
 return {accepted,requested,remaining:cursor};
}
const malformedRefreshObservation=(refresh,inventory)=>!Array.isArray(refresh.newTools)||inventory.accepted.some(page=>!Array.isArray(page.tools));
function refreshCalls(tool,args,describe,inventory) {
 return [{tool,args:structuredClone(args)},{tool:'tools/list',args:{}},
  ...describe.requested.map(cursor=>({tool,args:{...structuredClone(args),cursor}})),
  ...inventory.accepted.map(page=>({tool:'tools/list',args:{cursor:page.cursor}}))];
}
// One person-caused row refresh, with the same cursor traversal as C21.
// Trusted fresh observations supply the catalogue and inventory; nothing runs.
const refusedRowRefresh=permittedCalls=>({target:null,calls:permittedCalls,permittedCalls});
function rowRefreshEvidence(entry,describeArgs,refresh) {
 const inventory=continuationPages(refresh.inventoryNextCursor,refresh.inventoryPages);
 if(!object(refresh.newDescription)||malformedRefreshObservation(refresh,inventory)) {
  const permittedCalls=refreshCalls(refresh.describeTool,describeArgs,{requested:[]},inventory);
  return refusedRowRefresh(permittedCalls);
 }
 const tools=[...refresh.newTools,...inventory.accepted.flatMap(page=>page.tools)];
 const describe=describeContinuation(refresh.newDescription,refresh.describePages,refresh.describeTool,tools);
 const permittedCalls=refreshCalls(refresh.describeTool,describeArgs,describe,inventory);
 const descriptions=[refresh.newDescription,...describe.accepted.map(page=>page.description).filter(object)];
 if(!descriptions.every(containersValid))return refusedRowRefresh(permittedCalls);
 if(descriptions.some(d=>own(d,'navigation')&&(!object(d.navigation)||!Array.isArray(d.navigation.items))))return refusedRowRefresh(permittedCalls);
 const first=refresh.newDescription;
 const fresh={...first,scopes:descriptions.flatMap(d=>d.scopes??[]),components:descriptions.flatMap(d=>d.components??[]),
  navigation:{...first.navigation,items:descriptions.flatMap(d=>d.navigation?.items??[])}};
 const resolved=placeEvidence(fresh,entry,tools,true,describeArgs);
 return {target:resolved.target,calls:permittedCalls,permittedCalls:[...permittedCalls,...resolved.permittedCalls]};
}
export function refreshEvidence(input) {
 const refreshed=input.act===true;
 const description=refreshed?input.newDescription:input.description;
 const inventory=refreshed?continuationPages(input.inventoryNextCursor,input.inventoryPages):{accepted:[]};
 let tools=input.tools;
 if(refreshed) {
  if(malformedRefreshObservation(input,inventory))tools=[];
  else tools=[...input.newTools,...inventory.accepted.flatMap(page=>page.tools)];
 }
 const describe=refreshed?describeContinuation(description,input.describePages,input.describeTool,tools):{accepted:[]};
 const descriptions=[description,...describe.accepted.map(page=>page.description)];
 // Only actual declaration containers count; action-shaped content stays inert.
 const offered=uniqueActions(descriptions.flatMap(d=>describeActions(d,tools,input.describeArgs))
  .filter(action=>['read','operation'].includes(action.kind)&&validDeclaredAction(action,tools,description.language,description.declareAmendment)));
 // Earlier rows judge which recovery actions exist. Refresh only carries the
 // test driver's before-refresh offering through the refreshed R12 checks.
 const recovery=object(input.unresolved)?(input.heldRecovery??[])
  .filter(action=>validDeclaredAction(action,tools,description.language,description.declareAmendment)):[];
 const complete=refreshed&&descriptions.at(-1).catalogue?.complete===true&&describe.remaining===null;
 const covered=value=>{
  if(!refreshed||!descriptions.every(containersValid))return false;
  const source=value.declaration;
  if(complete&&(!own(input.describeArgs,'scopeRef')||source?.scopeRef===input.describeArgs.scopeRef))return true;
  if(!object(source))return false;
  if(own(source,'componentId'))return descriptions.some(d=>Array.isArray(d.components)&&d.components.some(c=>c?.id===source.componentId&&c?.scope?.ref===source.scopeRef));
  if(own(source,'scopeRef'))return descriptions.some(d=>Array.isArray(d.scopes)&&d.scopes.some(scope=>scope?.ref===source.scopeRef));
  return false;
 };
 const retained=value=>({value:structuredClone(value),locked:value!==null&&value!==undefined&&
  ![...offered,...recovery].some(action=>equal(action,value.action))&&(covered(value)||value.locked===true)});
 const calls=refreshed?refreshCalls(input.describeTool,input.describeArgs??{},describe,inventory):[];
 return {description:structuredClone(description),tools:structuredClone(tools),observations:structuredClone(input.observations),
  offered:structuredClone(offered),recovery:structuredClone(recovery),draft:retained(input.draft),unresolved:retained(input.unresolved),calls};
}
const navigationCases=['select-only','person-read-beside','item-read-beside','item-read-only','one-read','optional-absent','fixed-required','no-component','unknown-pair','duplicate-scope','duplicate-component','same-id-other-scope','no-read','two-reads','operation','lookup','replay','wrong-binding','unbound-required','missing-tool','missing-label','operations-container'];
const pagingCases=['two-next-actions','non-read-action','next-action','person-act','bare-cursor','missing-label','wrong-tool','wrong-pair','wrong-cursor','not-partial','missing-coverage','required-cursor','action-only-cursor','item-binding','last'];
const placeCases=['entry-select-only','entry-no-read','pair-click','pair-select-only','filtered-navigation','navigation','entry-click','unknown-id','scope-navigation-only','pair-fallback','unknown-pair','id-wins','unknown-id-no-fallback','deeper-read','invalid-operation','invalid-lookup','invalid-replay','well-formed-lookup','well-formed-replay','unknown-id-deeper-read','unknown-pair-deeper-read','text-only','duplicate-id','scope-only'];
const refreshCases=['deeper-currentActivity','deeper-nextOccasion',
 ...['currentActivity','nextOccasion'].flatMap(position=>['missing-label','missing-tool','schema-relationship','non-read'].map(fault=>'invalid-'+position+'-'+fault)),
 ...['describe','scope','component'].flatMap(container=>['missing-label','missing-tool','schema-relationship'].map(fault=>'invalid-'+container+'-'+fault)),
 'unobserved-scope','unobserved-page','observed-component-locks','observed-scope-locks','previous-lock-stays',
 'cursor-continuation','cursor-coverage','wrong-describe-cursor','wrong-inventory-cursor',
 ...['carried','tool-gone','none-added','no-attempt','not-observed','missing-label','schema-changed','language-changed'].map(fault=>'recovery-'+fault),
 'person-act','retained-action','reply','code','missing-component','timer','follow-setting'];
export const AMENDMENT021_ROWS=Object.freeze([
 ['U1','consumer.navigation_read'],['U2','declare.paged_read'],['U3','declare.place'],['U4','consumer.refresh']
].map(([rule,element])=>Object.freeze({rule,element,level:'required'})));
// Compare two ordered traversals without imposing an order between them.
function orderedRefreshCalls(calls,required,describeTool) {
 if(!Array.isArray(calls))return false;
 const describe=required.filter(call=>call.tool===describeTool),inventory=required.filter(call=>call.tool==='tools/list');
 if(describe.length+inventory.length!==required.length)return false;
 let d=0,t=0;
 for(const call of calls) {
  if(d<describe.length&&equal(call,describe[d]))d++;
  else if(t<inventory.length&&equal(call,inventory[t]))t++;
  else return false;
 }
 return d===describe.length&&t===inventory.length;
}
function definition(prefix,cases,available,evidence,adopted=false) {return {group:'amendment021',cases:cases.map(name=>prefix+'-'+name),
 available:i=>object(i.description)&&(!adopted||declarationAtLeast(i.description.declareAmendment,'0.0.21'))&&Array.isArray(i.tools)&&available(i),
 check(i,o,calls,check){const {calls:required,permittedCalls,...output}=evidence(i);
  const observed=prefix==='refresh'?{...o,offered:o.offered?.filter(action=>!['lookup','replay'].includes(action.kind))}:o;
  check(equal(observed,output));
  const refreshOnly=prefix==='place'&&i.refresh&&permittedCalls?.length>=2&&permittedCalls[0].tool===i.refresh.describeTool?
   rowRefreshEvidence(i.entry,i.describeArgs??{},i.refresh).calls:null;
  if(refreshOnly!==null) {
   check(equal(calls,[])||orderedRefreshCalls(calls,refreshOnly,i.refresh.describeTool)||
    orderedRefreshCalls(calls.slice(0,refreshOnly.length),refreshOnly,i.refresh.describeTool)&&equal(calls.slice(refreshOnly.length),permittedCalls.slice(refreshOnly.length)));
  }else check(permittedCalls?equal(calls,[])||equal(calls,permittedCalls):
   prefix==='refresh'?orderedRefreshCalls(calls,required,i.describeTool):equal(calls,required));}
};}
export const AMENDMENT021_DEFINITIONS={
 'consumer.navigation_read':definition('navigation',navigationCases,i=>object(i.item),i=>navigationReadEvidence(i.description,i.item,i.tools)),
 'declare.paged_read':definition('paging',pagingCases,i=>object(i.page),pagedReadEvidence,true),
 'declare.place':definition('place',placeCases,i=>object(i.entry),i=>placeEvidence(i.description,i.entry,i.tools,i.act,i.describeArgs,i.refresh),true),
 'consumer.refresh':definition('refresh',refreshCases,i=>object(i.newDescription)&&Array.isArray(i.newTools)&&Array.isArray(i.observations),refreshEvidence)
};
