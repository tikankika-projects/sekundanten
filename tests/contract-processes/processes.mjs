// Executable evidence path: real owned MCP children, never in-process models.
// A trusted service test driver maps its declared tools and checks native
// semantics through assertions bound to the actual recorded calls below.
import {mkdtemp,realpath,readdir,lstat,readFile,rm} from 'node:fs/promises';
import {join,isAbsolute,relative,sep} from 'node:path';
import {tmpdir} from 'node:os';
import {isDeepStrictEqual as equal} from 'node:util';
import {Session,hash} from './session.mjs';
import {decode} from './kit.mjs';
export const PROCESS_ROWS=Object.freeze([['processes.shared_state','required']]);
const required=features=>[
 'shared-state','caller','reads',
 ...(features.local&&features.init?['pointer-during-init']:[]),
 ...(features.init?['init-race']:[]),...(features.upgrade?['upgrade-race']:[]),
 ...(features.mutation?['same-target','different-targets','stale-revision','lookup-replay','digest-mismatch','killed-pending','caller-restart-replay']:[]),
 ...(features.logging?['concurrent-log-rotation']:[])
];
const within=(child,parent)=>{const r=relative(parent,child);return r!=='..'&&!r.startsWith('..'+sep)&&!isAbsolute(r);};
async function packageSnapshot(root) {
 const files=[];
 async function walk(path){
  const stat=await lstat(path);
  if(stat.isSymbolicLink()||stat.mode&0o222)throw new Error('PACKAGE_NOT_READ_ONLY');
  if(stat.isDirectory())for(const name of (await readdir(path)).sort())await walk(join(path,name));
  else if(stat.isFile())files.push([relative(root,path),hash(await readFile(path))]);
  else throw new Error('PACKAGE_ENTRY_UNSUPPORTED');
 }
 await walk(root);return files;
}
const field=(data,path)=>{
 if(!Array.isArray(path)||path.length===0)return {present:false};
 for(const key of path){if(data===null||typeof data!=='object'||!Object.hasOwn(data,key))return {present:false};data=data[key];}
 return {present:true,value:data};
};
export function hasConcurrentCalls(calls) {
 const bounded=calls.filter(c=>Number.isSafeInteger(c.pid)&&Number.isSafeInteger(c.started)&&Number.isSafeInteger(c.finished)&&c.started<c.finished);
 return bounded.some((a,n)=>bounded.slice(n+1).some(b=>a.pid!==b.pid&&a.started<b.finished&&b.started<a.finished));
}
const workspaceMatches=(launch,workspace,binding)=>{
 if(!binding||typeof binding!=='object'||Array.isArray(binding)||Object.keys(binding).length!==1)return false;
 if(typeof binding.env==='string'&&binding.env.length>0)return launch.env?.[binding.env]===workspace;
 if(typeof binding.argument==='string'&&binding.argument.length>0&&Array.isArray(launch.args)){
  const n=launch.args.indexOf(binding.argument);
  return n>=0&&launch.args.lastIndexOf(binding.argument)===n&&launch.args[n+1]===workspace;
 }
 return false;
};
const contended=new Set(['pointer-during-init','init-race','upgrade-race','same-target','different-targets','concurrent-log-rotation']);
export async function runSharedStateChecks(options) {
 const row={element:'processes.shared_state',level:'required',status:'not testable',evidence:'No executable real-process evidence path.',missing:[],observations:[],lifecycle:[]};
 if(!options||typeof options.driver?.run!=='function'||!Array.isArray(options.launches)||options.launches.length<2||
  !options.features||!['local','init','upgrade','mutation','logging'].every(k=>typeof options.features[k]==='boolean'))return row;
 const sessions=[],temporary=[],kills=[],restarts=[],observations=[];let before,failed=false,cleanupUnsafe=false;
 const missing=new Set(required(options.features));
 try{
  const {packageRoot,workspace,stateDirectory,stateEnv}=options;
  if(![packageRoot,workspace,stateDirectory].every(isAbsolute)||!stateEnv)throw new Error('PROCESS_CONFIGURATION_INVALID');
  for(const path of [packageRoot,workspace,stateDirectory])if(await realpath(path)!==path)throw new Error('PROCESS_CANONICAL_ROOT_REQUIRED');
  if(within(stateDirectory,packageRoot)||within(workspace,packageRoot))throw new Error('PROCESS_ROOTS_OVERLAP');
  before=await packageSnapshot(packageRoot);
  if(new Set(options.launches.map(l=>l.clientLabel)).size!==options.launches.length)throw new Error('PROCESS_CLIENTS_NOT_DISTINCT');
  if(options.logSharing!=='process-safe'&&new Set(options.launches.map(l=>l.logDir)).size!==options.launches.length)throw new Error('PROCESS_LOG_COLLISION');
  const provision=(launch,temp)=>{
   const value={...launch,env:{...launch.env,TMPDIR:temp,TMP:temp,TEMP:temp}};
   if(!workspaceMatches(value,workspace,options.workspaceBinding)||value.env[stateEnv]!==stateDirectory)throw new Error('PROCESS_BINDING_INVALID');
   return value;
  };
  for(const launch of options.launches){
   if(!workspaceMatches(launch,workspace,options.workspaceBinding)||launch.cwd!==packageRoot||launch.env?.[stateEnv]!==stateDirectory||!isAbsolute(launch.logDir??'')||within(launch.logDir,packageRoot)||within(launch.logDir,workspace)||
    !/^[a-z][a-z0-9-]{0,63}$/.test(launch.clientLabel??''))throw new Error('PROCESS_BINDING_INVALID');
   const temp=await mkdtemp(join(await realpath(tmpdir()),'ps-process-temp-'));temporary.push(temp);
   const session=await Session.connect(provision(launch,temp),{});sessions.push(session);
  }
  const pids=sessions.map(s=>s.processId);
  if(new Set(pids).size!==sessions.length||pids.some(pid=>!Number.isSafeInteger(pid)||pid===process.pid))throw new Error('PROCESS_IDS_NOT_DISTINCT');
  const pending=new Map();let order=0;
  const harness={pids:[...pids],async call(index,tool,args){
   const s=sessions[index];if(!s?.inventory.some(t=>t.name===tool))throw new Error('PROCESS_TOOL_UNDECLARED');
   const id=observations.length+1,entry={id,index,pid:s.processId,started:++order,tool};observations.push(entry);
   pending.set(index,(pending.get(index)??0)+1);
   try{entry.reply=decode(await s.call(tool,args));return id;}
   catch{entry.transportLost=true;return id;}
   finally{entry.finished=++order;pending.set(index,pending.get(index)-1);}
  },kill(index){
   if(!pending.get(index))throw new Error('PROCESS_KILL_NOT_PENDING');
   const s=sessions[index];if(!s)throw new Error('PROCESS_INDEX_INVALID');kills.push({pid:s.processId,at:++order});s.killOwned();
  },async restart(index){
   const s=sessions[index];if(!s)throw new Error('PROCESS_INDEX_INVALID');row.lifecycle.push(await s.close());
   const launch=options.launches[index],temp=temporary[index];
   sessions[index]=await Session.connect(provision(launch,temp),{});
   restarts.push({index,before:s.processId,after:sessions[index].processId,at:++order});
  }};
  const cases=await options.driver.run(harness);
  if(!Array.isArray(cases))throw new Error('PROCESS_CASES_INVALID');
  const seen=new Set();
  for(const entry of cases){
   if(!missing.has(entry.case)||seen.has(entry.case)||!Array.isArray(entry.assertions)||entry.assertions.length===0){failed=true;continue;}
   seen.add(entry.case);let valid=true;const participants=new Set(),referenced=new Set();
   const value=selector=>{
    if(selector&&Object.hasOwn(selector,'value'))return {present:true,value:selector.value};
    const observation=observations.find(o=>o.id===selector?.call);if(!observation)return {present:false};
    participants.add(observation.index);referenced.add(observation);
    if(selector.source==='observation')return Array.isArray(selector.path)&&selector.path.length===1&&['pid','index','started','finished','transportLost'].includes(selector.path[0])?field(observation,selector.path):{present:false};
    return selector.source===undefined||selector.source==='reply'?field(observation.reply,selector.path):{present:false};
   };
   for(const a of entry.assertions){const left=value(a.left),right=value(a.right);valid&&=left.present&&right.present&&
    (a.operator==='equal'?equal(left.value,right.value):a.operator==='different'?!equal(left.value,right.value):false);}
   // Cross-copy claims must refer to observations made through both children.
   if(participants.size<2)valid=false;
   if(contended.has(entry.case)&&!hasConcurrentCalls([...referenced]))valid=false;
   if(entry.case==='pointer-during-init'){
    if(options.initTools===undefined||options.readTools===undefined){if(!valid)failed=true;continue;}
    const names=v=>Array.isArray(v)&&v.length>0&&v.every(t=>typeof t==='string'&&t.length>0);
    const mapped=names(options.initTools)&&names(options.readTools)&&!options.initTools.some(t=>options.readTools.includes(t));
    valid&&=mapped&&[...referenced].some(a=>options.initTools.includes(a.tool)&&[...referenced].some(b=>options.readTools.includes(b.tool)&&hasConcurrentCalls([a,b])));
   }
   if(entry.case==='killed-pending'&&!kills.some(k=>[...referenced].some(o=>o.pid===k.pid&&o.transportLost===true&&o.started<k.at&&k.at<o.finished)))valid=false;
   if(entry.case==='caller-restart-replay'&&!restarts.some(r=>r.before!==r.after&&[...referenced].some(o=>o.index===r.index&&o.pid===r.before&&o.finished<r.at)&&[...referenced].some(o=>o.index===r.index&&o.pid===r.after&&o.started>r.at)))valid=false;
   if(valid)missing.delete(entry.case);else failed=true;
  }
  if(!equal(before,await packageSnapshot(packageRoot)))failed=true;
 }catch(error){failed=true;cleanupUnsafe ||= error.retainWorkspace===true;}
 finally{
  for(const s of sessions)try{row.lifecycle.push(await s.close());}catch{failed=true;cleanupUnsafe=true;}
  if(row.lifecycle.some(l=>l?.exit?.observedChildClose!==true)){failed=true;cleanupUnsafe=true;}
  if(!cleanupUnsafe&&row.lifecycle.every(l=>l.exit?.observedChildClose===true))for(const temp of temporary)await rm(temp,{recursive:true,force:true});
 }
 // Replies and assertion inputs are transient: no form, summary or arguments
 // cross the evidence boundary, on success or after any failure.
 row.observations=observations.map(({id,index,pid,started,finished,tool,transportLost})=>({id,index,pid,started,finished,tool,...(transportLost?{transportLost:true}:{})}));
 row.missing=[...missing];row.status=failed?'fail':missing.size?'not testable':'pass';
 row.evidence=failed?'Real-process evidence failed; bounded diagnostics only.':`${row.observations.length} actual calls across owned OS processes; ${missing.size} applicable scenarios lack evidence. Service-specific assertion mappings remain the trusted test driver's responsibility.`;
 return row;
}
