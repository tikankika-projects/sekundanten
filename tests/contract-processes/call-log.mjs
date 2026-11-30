// Bounded snapshot evidence, not a filesystem writer or live logging proof.
import {isDeepStrictEqual as equal} from 'node:util';
import {declarationAtLeast} from './declaration-schema.mjs';
import {validTextShape} from './person-texts.mjs';
import {canaryForms, containsCanary} from './file-ops-folder.mjs';
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const caller=(v,historical=false)=>object(v)&&equal(Object.keys(v).sort(),['client','route'])&&
 (historical?['client','shell','ai','teacher']:['client','shell']).includes(v.route)&&typeof v.client==='string'&&/^[a-z][a-z0-9-]{0,63}$/.test(v.client);
// Closed fabricated-evidence metadata vocabulary, not a compulsory service log format.
const logFields = new Set(['time','actor','caller','tool','step','path','note_id','outcome','code','duration','resultSize','duration_ms','result_bytes']);
const scalar = v => v === null || typeof v === 'string' || typeof v === 'boolean' || typeof v === 'number' && Number.isFinite(v);
const windowsSegment = segment => !/[\u0000-\u001f\u007f:<>"|]/.test(segment) && !/[. ]$/.test(segment) &&
 !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(segment);
const exactFile = (path, marker) => typeof path === 'string' && path.length > 0 && !/[\\*?\[\]{}]/.test(path) && !path.startsWith('/') && !/^[A-Za-z]:/.test(path) && path.split('/').every(p => p && p !== '.' && p !== '..' && (!declarationAtLeast(marker,'0.0.40') || windowsSegment(p)));
const distinctPaths = (paths, marker) => Array.isArray(paths) && paths.every(path => exactFile(path,marker)) && new Set(paths).size === paths.length;
const parents = path => path.split('/').slice(0,-1).map((_,n,parts) => parts.slice(0,n+1).join('/'));
function validBase(v, marker) {
 return v.base === 'workspace' || (v.base === 'state' && declarationAtLeast(marker,'0.0.39') &&
  v.files.every(file => typeof file === 'string' && file.startsWith('logs/')));
}
export function validCallLogDeclaration(v, marker, language = 'en') {
 const extended = declarationAtLeast(marker, '0.0.26');
 const required = ['base','files','maxBytes','retentionDays'];
 const allowed = extended ? [...required,'segmentBytes','retention'] : required;
 return object(v) && required.every(key => Object.hasOwn(v,key)) && Object.keys(v).every(key => allowed.includes(key)) &&
  distinctPaths(v.files,marker) && validBase(v,marker) && v.files.length > 0 && v.files.length <= (declarationAtLeast(marker,'0.0.28')?1024:128) &&
  !v.files.some(file => v.files.some(other => other.startsWith(file+'/'))) &&
  Number.isSafeInteger(v.maxBytes) && v.maxBytes > 0 &&
  (extended && v.retentionDays === null || Number.isSafeInteger(v.retentionDays) && v.retentionDays > 0) &&
  (!Object.hasOwn(v,'segmentBytes') || Number.isSafeInteger(v.segmentBytes) && v.segmentBytes > 0 && v.segmentBytes <= v.maxBytes) &&
  (!Object.hasOwn(v,'retention') || typeof v.retention === 'string' || object(v.retention) && Object.values(v.retention).every(value => typeof value === 'string') && validTextShape({language,personTexts:{retention:v.retention}}).valid);
}
export const callLogMissingCode = (observation, declaration) => declaration?.base === 'state' && !Object.hasOwn(observation,'state') ?
 'CALL_LOG_STATE_SNAPSHOT_MISSING' : 'CALL_LOG_ROTATION_MAPPING_MISSING';
export function validReadOnlyObservation(i,declaration,marker,language) {return readOnlyObservation(i,declaration,marker,language)===true;}
export function callLogObservationStatus(i,declaration,marker,language) {
 const result=readOnlyObservation(i,declaration,marker,language);
 return result===true?'pass':result==='not testable'?'not testable':'fail';
}
function readOnlyObservation(i, declaration, marker, language) {
 const modern = declaration !== undefined;
 if (modern && (!validCallLogDeclaration(declaration,marker,language) || !equal(i?.allowList,declaration.files) || i?.maxBytes !== declaration.maxBytes || i?.retentionDays !== declaration.retentionDays)) return false;
 // State evidence is a separate exact file/directory snapshot. Keep the
 // entire workspace equal before reusing the established append checks.
 if (declaration?.base === 'state') {
  if (!object(i) || !object(i.before) || !object(i.after) || !equal(i.before,i.after) ||
      !object(i.before.files) || !distinctPaths(i.before.directories) || typeof i.before.logExists !== 'boolean') return false;
  if (!Object.hasOwn(i,'state')) return 'not testable';
  if (!object(i.state) || !equal(Object.keys(i.state).sort(),['after','before']) ||
      ['before','after'].some(side => !object(i.state[side]) || !equal(Object.keys(i.state[side]).sort(),['directories','files']) ||
        !object(i.state[side].files) || !distinctPaths(i.state[side].directories))) return false;
  const snapshot = side => ({...i[side],...i.state[side],logExists:declaration.files.some(name => Object.hasOwn(i.state[side].files,name))});
  return readOnlyObservation({...i,before:snapshot('before'),after:snapshot('after')},{...declaration,base:'workspace'},marker,language);
 }
 if (!object(i) || !object(i.before) || !object(i.after) || !distinctPaths(i.allowList) ||
     !object(i.before.files) || !object(i.after.files) || !Array.isArray(i.canaries) || i.canaries.length === 0 || !i.canaries.every(v => typeof v === 'string' && v.length > 0) ||
     !Number.isSafeInteger(i.maxBytes) || i.maxBytes <= 0 || i.waitedForLog !== false || !equal(i.reply, i.expectedReply)) return false;
 if (['before','after'].some(side => ['workspaceExists','logExists','material','metadata','events','approval','revision','receipt'].some(key => !Object.hasOwn(i[side],key))) || !Object.hasOwn(i,'reply') || !Object.hasOwn(i,'expectedReply')) return false;
 const last = i.allowList.length - 1, active = i.allowList[last];
 for (const side of [i.before, i.after]) {
  const exists = modern ? i.allowList.some(name => Object.hasOwn(side.files,name)) : Object.hasOwn(side.files,active);
  if (typeof side.workspaceExists !== 'boolean' || typeof side.logExists !== 'boolean' || side.logExists !== exists || side.logExists && !side.workspaceExists) return false;
 }
 const {files:beforeFiles,...beforeState} = i.before, {files:afterFiles,...afterState} = i.after;
 if (modern) {
  if (!distinctPaths(i.before.directories) || !distinctPaths(i.after.directories)) return false;
  const allowed = new Set(i.allowList.flatMap(parents));
  if (i.before.directories.some(name => !i.after.directories.includes(name)) ||
      i.after.directories.some(name => !i.before.directories.includes(name) && !allowed.has(name)) ||
      i.after.directories.some(name => Object.hasOwn(afterFiles,name)) ||
      i.after.directories.some(name => !parents(name).every(parent => i.after.directories.includes(parent))) ||
      i.allowList.some(name => Object.hasOwn(afterFiles,name) && !parents(name).every(parent => i.after.directories.includes(parent)))) return false;
  delete beforeState.directories; delete afterState.directories;
  delete beforeState.logExists; delete afterState.logExists;
 }
 if (!equal(beforeState, afterState)) return false;
 // Without v0.0.19's actual declaration the old no-establishment rule stays.
 // Even an adopting read can never establish a workspace.
 if (beforeState.workspaceExists !== true || !modern && beforeState.logExists !== true) return equal(i.before,i.after);
 const names = new Set([...Object.keys(beforeFiles),...Object.keys(afterFiles)]);
 for (const name of names) if (!i.allowList.includes(name) &&
  (Object.hasOwn(beforeFiles,name) !== Object.hasOwn(afterFiles,name) || !equal(beforeFiles[name],afterFiles[name]))) return false;
 const prefix = (before,after) => Array.isArray(before) && Array.isArray(after) && before.length <= after.length && before.every((entry,n) => equal(entry,after[n]));
 const appends = files => files.every((name,n) => {
  if (!modern) return n === files.length-1 ? prefix(beforeFiles[name],afterFiles[name]) : equal(beforeFiles[name],afterFiles[name]);
  if (!Object.hasOwn(beforeFiles,name)) return !Object.hasOwn(afterFiles,name) || Array.isArray(afterFiles[name]) && afterFiles[name].length > 0;
  return prefix(beforeFiles[name],afterFiles[name]);
 });
 if(modern&&i.allowList.some(name=>Object.hasOwn(beforeFiles,name)&&!Object.hasOwn(afterFiles,name)))return false;
 // Segment order is explicit trusted driver evidence, never inferred from the
 // declaration's independent file paths or imposed as a service storage format.
 const groups=modern&&i.rotationGroups!==undefined?i.rotationGroups:[i.allowList];
 if(!Array.isArray(groups)||groups.length===0||!groups.every(g=>distinctPaths(g)&&g.length>0)||
  !equal(groups.flat().sort(),[...i.allowList].sort()))return false;
 const results=groups.map(files=>{
  const active=files.at(-1),append=appends(files);
  const rotation=files.length>1&&Array.isArray(beforeFiles[active])&&Array.isArray(afterFiles[active])&&afterFiles[active].length>0&&files.slice(0,-1).every((name,n)=>equal(afterFiles[name],beforeFiles[files[n+1]]));
  return {files,append,rotation};
 });
 const missingRotation=modern&&i.rotationGroups===undefined&&i.allowList.length>1&&!appends(i.allowList);
 if(!missingRotation&&results.some(r=>!r.append&&!r.rotation))return false;
 if(modern&&!missingRotation) {
  const newEntries=results.flatMap(r=>r.append?r.files.flatMap(name=>(afterFiles[name]??[]).slice(beforeFiles[name]?.length??0)):afterFiles[r.files.at(-1)]);
  if(newEntries.length&&(!caller(i.trustedCaller)||newEntries.some(entry=>!equal(entry?.caller,i.trustedCaller))))return false;
 }
 for (const files of [beforeFiles,afterFiles]) {
  let bytes=0;
  for (const name of i.allowList) {
   if (!Object.hasOwn(files,name)) continue;
   const entries=files[name];
   if (!Array.isArray(entries)) return false;
   for (const entry of entries) {
    if (!object(entry) || !Object.keys(entry).length || !Object.keys(entry).every(k => logFields.has(k)) ||
        !Object.entries(entry).every(([key,v]) => key === 'caller' ? caller(v,true) : scalar(v))) return false;
    if (containsCanary(entry,i.canaries.flatMap(canaryForms))) return false;
    bytes+=Buffer.byteLength(JSON.stringify(entry)+'\n');
   }
  }
  if (bytes > i.maxBytes) return false;
 }
 return missingRotation?'not testable':true;
}
