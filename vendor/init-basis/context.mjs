/** The context runner: the common part of init_context_<service> (INIT-SPEC v0.3.3, point 12). It sits beside basis.mjs and imports it.
 * It writes only the person's declared documents, from templates step 1 installed, and never the marker or the reservation. */
import {join, dirname, isAbsolute, resolve} from 'node:path';
import {RESERVATION, object, text, digest, safePath, opaque, pathFree, sameToken, newToken, stat, demand, ancestors, validateConfig,
  absolute, checkWindowsNames, failureDetail, messageFor, languageContext, languageBinding, questionFor, validateTextEntry, entryKey, directory, linked, noLinks, still, syncDirectory, exclusive, regular, readRecord, validRecord, knownRef} from './basis.mjs';

const REQUEST = new Set(['workspaceRef','operationId','confirm']);
/** Confirmation tokens this process issued: one per real root, bound to the workspace ref and the declaration's digest, single use, never stored on disk. */
const tokens = new Map();
/** A safe relative path with no hidden part. */
const relativePath = p => safePath(p) && p.split('/').every(s => !s.startsWith('.'));
/** Sorted keys, no whitespace: the declaration a token is bound to. */
const canonical = v => Array.isArray(v) ? '['+v.map(canonical).join(',')+']'
  : object(v) ? '{'+Object.keys(v).sort().map(k => JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}' : JSON.stringify(v);
const pad = n => String(n).padStart(2,'0');
const today = () => {const d=new Date(); return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;};
/** Substitute {{date}} as YYYY-MM-DD and write generated documents with LF; installed template bytes stay unchanged. */
const fill = bytes => Buffer.from(bytes.toString('latin1').replaceAll('{{date}}',today()).replaceAll('\r\n','\n').replaceAll('\r','\n'),'latin1');

/** The declaration is data: the common component, its documents and an optional guide. Invalid is a thrown configuration error. */
export function validateDeclaration(d, c) {
  demand(object(d) && pathFree(d) && object(d.component) && Array.isArray(d.documents));
  const k=d.component, folders=new Set(c.layout.folders);
  demand(k.id === 'context' && k.kind === 'context' && text(k.label) && folders.has(k.folder));
  const ids=new Set(), paths=new Set();
  for (const doc of d.documents) {
    demand(object(doc) && opaque(doc.id) && !ids.has(doc.id) && text(doc.label) && text(doc.kind) && typeof doc.required === 'boolean' && typeof doc.approvalRequired === 'boolean' && (doc.ref === undefined || (opaque(doc.ref) && pathFree(doc.ref))));
    checkWindowsNames(doc.path);checkWindowsNames(doc.template);
    // A document lies under the component's folder, and every folder on its way is one the layout declares.
    demand(relativePath(doc.path) && doc.path.startsWith(k.folder+'/') && ancestors(doc.path).every(a => folders.has(a)) && !paths.has(doc.path));
    demand(relativePath(doc.template));
    ids.add(doc.id); paths.add(doc.path);
  }
  demand(new Set([...paths].map(entryKey)).size === paths.size);
  demand(object(d.creationPolicy) && ['missing-required','missing-any'].includes(d.creationPolicy.trigger) && d.creationPolicy.include === 'all-missing');
  demand(object(d.approvalPolicy) && ['pending','unknown'].includes(d.approvalPolicy.missing) && ['pending','unknown'].includes(d.approvalPolicy.nonBoolean) && d.approvalPolicy.error === 'unknown');
  demand(object(d.presencePolicy) && ['missing','unknown'].includes(d.presencePolicy.unreadableInDescribe));
  // A document is never written at or under a template path.
  demand(d.documents.every(doc => ![...paths].some(p => entryKey(p) === entryKey(doc.template) || entryKey(p).startsWith(entryKey(doc.template)+'/'))) && ![RESERVATION,...c.markers.map(m => m.path)].some(p => [...paths].some(path=>entryKey(path)===entryKey(p))));
  const wording=v => {try {validateTextEntry(v);return true;}catch {return false;}};
  if(d.guide !== undefined) demand(Array.isArray(d.guide) && d.guide.every(g=>object(g) && Object.keys(g).every(k=>['text','actionName'].includes(k)) && wording(g.text) && (g.actionName === undefined || opaque(g.actionName))));
  if(d.actions !== undefined) demand(Array.isArray(d.actions) && d.actions.every(a=>object(a) && opaque(a.name) && ['read','lookup','replay','operation'].includes(a.kind) && wording(a.label) && text(a.tool) && object(a.inputSchema) && (a.args === undefined || object(a.args)) && (!['lookup','replay'].includes(a.kind) || opaque(a.operationId))));
  return d;
}
function configured(c, d) {
  try {
    validateConfig(c); validateDeclaration(d,c); demand(pathFree(c.questionText) && pathFree(c.questionSchema) && pathFree(c.questionBindings));
    demand(c.instance === undefined || (opaque(c.instance) && pathFree(c.instance)));
  } catch(error) {if(error?.code==='PATH_LIMIT') throw error;throw new Error('Invalid configuration');}
}
function declarationFor(c,d) {
  if(d != null && c.context != null) demand(canonical(d) === canonical(c.context));
  return d ?? c.context;
}
const descriptive = d => Object.fromEntries(['guide','actions'].filter(k=>d[k] !== undefined).map(k=>[k,d[k]]));
/** The basis's judgement of completion: the marker, its consistent reservation, an admitted recorded mode and every recorded folder. Anything else is not initialised. */
async function installed(root, c, provenance) {
  try {
    demand(absolute(root));
    await directory(root);
    const record=validRecord(await readRecord(join(root,c.marker)),c,true);
    if(provenance) provenance.recordedMode=record.mode;
    const reservation=validRecord(await readRecord(join(root,RESERVATION)),c,false);
    demand(reservation.workspace === record.workspace && reservation.mode === record.mode);
    demand(!(c.mode === 'local' && record.mode === 'box'));
    for (const p of record.layout.folders) await directory(join(root,p));
    return record;
  } catch {return null;}
}
async function known(root, c, provenance) {try {demand(absolute(root)); return await knownRef(root,c,provenance);} catch {return null;}}
/** A destination is a real path under the root: every folder on its way a real folder, no link followed. True when a regular file is there; anything else throws. */
async function present(root, doc, guards) {
  for (const a of ancestors(doc.path)) guards?.push(await directory(join(root,a)));
  const s=await stat(join(root,doc.path));
  if (!s) return false;
  await noLinks(join(root,doc.path));
  demand(s.isFile() && !linked(s));
  return true;
}
/** The template of each document to be created must be a file the marker records as installed and a regular file on disk. The marker is provenance,
 * not a hash check: the service may have updated the template under its own rule since (INIT-SPEC points 8 and 10). Templates are only read. */
async function templates(root, record, documents) {
  const recorded=new Set(record.layout.files.map(f => f.path)), sources=new Map();
  try {
    for (const doc of documents) {
      demand(recorded.has(doc.template));
      for (const a of ancestors(doc.template)) await directory(join(root,a));
      sources.set(doc.id,await regular(join(root,doc.template)));
    }
  } catch {return null;}
  return sources;
}
/** Approval observations come only from the service callback for declared, present documents. */
async function approval(d, approved, has) {
  const observations=new Map(), pending=new Set();
  for(const doc of d.documents) if(doc.approvalRequired) {
    let value=null;
    if(has.has(doc.id)) {
      if(!approved) {if(d.approvalPolicy.missing === 'pending') pending.add(doc.id);}
      else try {const v=await approved(doc.id);if(typeof v === 'boolean') value=v;else if(d.approvalPolicy.nonBoolean === 'pending') pending.add(doc.id);} catch {value=null;}
    }
    observations.set(doc.id,value);
  }
  return {observations,pending};
}
function completeness(d,has,{observations,pending},unknown=false) {
  const missing=[];
  // Document and approval requirements retain their separate declaration order.
  for(const doc of d.documents) if(doc.required && !has.has(doc.id)) missing.push('document:'+doc.id);
  for(const doc of d.documents) if(doc.approvalRequired && observations.get(doc.id) !== true) missing.push('approved:'+doc.id);
  const unobserved=d.documents.some(doc=>doc.approvalRequired && has.has(doc.id) && observations.get(doc.id) === null && !pending.has(doc.id));
  return {state:unknown || unobserved ? 'unknown' : !d.documents.length || missing.some(m=>m.startsWith('document:')) ? 'not_started' : missing.length ? 'draft' : 'complete',missing};
}
async function judge(c,root,d,approved) {
  const has=new Set(); let unknown=false;
  const valid=await installed(root,c);
  if(valid) for(const doc of d.documents) {try {if(await present(root,doc)) has.add(doc.id);} catch {if(d.presencePolicy.unreadableInDescribe === 'unknown') unknown=true;}}
  const observations=await approval(d,approved,has);
  return {has,observations:observations.observations,completeness:completeness(d,has,observations,unknown || (!valid && !d.documents.some(doc=>doc.required && !has.has(doc.id))))};
}

export async function describeContext(config, root, declaration, {approved, route} = {}) {
  const d=declarationFor(config,declaration);
  if(d == null) return {ok:false,code:'CONTEXT_DECLARATION_REQUIRED',...messageFor(config,'CONTEXT_DECLARATION_REQUIRED'),effect:'none',completeness:{state:'unknown',missing:[]}};
  configured(config,d);
  const {has,observations,completeness:judged}=await judge(config,root,d,approved);
  return {completeness:judged, component:{...d.component,
    documents:d.documents.map(doc => ({id:doc.id,label:doc.label,kind:doc.kind,...(doc.ref !== undefined?{ref:doc.ref}:{}),required:doc.required,approvalRequired:doc.approvalRequired,present:has.has(doc.id),approved:observations.get(doc.id) ?? null})),...descriptive(d)}};
}

export async function initContext(config, root, declaration, request, {askHost, approved, route, afterStep} = {}) {
  const c=config, d=declarationFor(config,declaration), created=[], existing=[], provenance={};
  let description={};
  let record=null, ref=null, writing=false, judged;
  const entry=doc => ({id:doc.id, label:doc.label, kind:doc.kind,...(doc.ref !== undefined?{ref:doc.ref}:{})}), order=(a, b) => d.documents.indexOf(a)-d.documents.indexOf(b);
  const reply=(ok, code, extra={}) => ({ok, service:c.service, version:record?.version ?? c.version, extension:record?.extension ?? c.extension, contractVersion:'0.0.4',
    ...(c.instance !== undefined ? {instance:c.instance} : {}), mode:c.mode,...languageContext(c), ...provenance, workspace:{ref}, created:created.map(entry), existing:existing.map(entry), completeness:judged,
    ...description, ...(code ? {code,...messageFor(c,code)} : {}),
    // A refusal wrote nothing; only a failure after the first write began leaves the effect unknown.
    ...(ok ? {} : {effect:writing ? 'unknown' : 'none'}), ...extra});
  // A refusal before the documents are classified carries the read-only judgement describeContext would give.
  const refuse=async (code, extra) => {judged=(await judge(c,root,d,approved)).completeness; return reply(false,code,extra);};
  if(d == null) {ref=await known(root,c,provenance);judged={state:'unknown',missing:[]};return reply(false,'CONTEXT_DECLARATION_REQUIRED');}
  try {configured(c,d);} catch(error) {if(error?.code!=='PATH_LIMIT') throw error;return refuse('UNKNOWN',failureDetail(error,c));}
  description=descriptive(d);
  if (!(object(request) && Object.keys(request).every(k => REQUEST.has(k)) && typeof request.workspaceRef === 'string' && typeof request.operationId === 'string')) {
    ref=await known(root,c,provenance); return refuse('INVALID_INPUT');
  }
  record=await installed(root,c,provenance);
  if (!record) {ref=await known(root,c,provenance); return refuse('NOT_INITIALISED');}
  ref=record.workspace;
  if (request.workspaceRef !== ref) return refuse('WORKSPACE_MISMATCH');
  // Every destination is checked before the first write; a destination that leaves the root, or is not a regular file, is unknown.
  const missing=[], guards=[];
  for (const doc of d.documents) {
    try {if (await present(root,doc,guards)) existing.push(doc); else missing.push(doc);}
    catch(error) {return refuse('UNKNOWN',{step:doc.id,...failureDetail(error,c)});}
  }
  const has=new Set(existing.map(doc => doc.id));
  judged=completeness(d,has,await approval(d,approved,has));
  // A repeat preserves everything and asks for no yes.
  if (!d.documents.some(doc => !has.has(doc.id) && (d.creationPolicy.trigger === 'missing-any' || doc.required))) return reply(true);
  const sources=await templates(root,record,missing);
  if (!sources) return reply(false,'TEMPLATE_MISSING');
  // The person's explicit yes, enforced here as the basis does it for step 1: a token this process issued, else the host's answer. A bare true never creates.
  let confirmedBy;
  const bound=digest(Buffer.from(canonical([d,languageBinding(c)]),'utf8'));
  const question=questionFor(c,{workspaceRef:ref,documents:missing.map(doc=>({id:doc.id,label:doc.label,...(doc.ref !== undefined?{ref:doc.ref}:{})}))},c.questionText);
  if(question.selectedText === undefined) return reply(false,'UNKNOWN',{step:'confirmation'});
  if (request.confirm === true) return reply(false,'CONFIRMATION_TOKEN_REQUIRED');
  if (typeof request.confirm === 'string') {
    const issued=tokens.get(root);
    if (!issued || issued.ref !== ref || issued.declaration !== bound || !sameToken(issued.token,request.confirm)) return reply(false,'CONFIRMATION_INVALID');
    tokens.delete(root); confirmedBy='token';
  } else if (askHost) {
    let answer;
    try {answer=await askHost(question);} catch {return reply(false,'UNKNOWN',{step:'confirmation'});}
    if(bound !== digest(Buffer.from(canonical([d,languageBinding(c)]),'utf8'))) return reply(false,'CONFIRMATION_INVALID');
    if (answer !== 'accept') return reply(false,'DECLINED');
    confirmedBy='host';
  } else {
    const token=newToken(); tokens.set(root,{token,ref,declaration:bound});
    return reply(false,'NEEDS_CONFIRMATION',{confirmation:{token}});
  }
  // Only missing documents are created, exclusively and in the declaration's order; nothing is recorded in the marker.
  // step names the document in flight, then completeness once the last write is done.
  let step=missing[0].id;
  try {
    await afterStep?.('confirmed');
    for (const [i,doc] of missing.entries()) {
      step=doc.id;
      const target=join(root,doc.path);
      await still(guards); writing=true;
      try {await exclusive(target,fill(sources.get(doc.id))); created.push(doc);}
      catch (error) {
        // A doubled call's winner keeps its file: a regular file that appeared since classification is existing.
        if (error.code !== 'EEXIST' || !await present(root,doc)) throw error;
        existing.push(doc); existing.sort(order);
      }
      await syncDirectory(dirname(target));
      step=missing[i+1]?.id ?? 'completeness';
      if (created.includes(doc)) await afterStep?.('document:'+doc.id);
    }
  } catch {
    // After a write began, what the person holds is not established: the judgement is unknown, with what is not known to exist.
    if (writing) judged={state:'unknown', missing:completeness(d,new Set([...existing,...created].map(doc => doc.id)),{observations:new Map(),pending:new Set()}).missing};
    return reply(false,'UNKNOWN',{step});
  }
  const now=new Set([...existing,...created].map(doc => doc.id));
  judged=completeness(d,now,await approval(d,approved,now));
  return reply(true,undefined,created.length ? {confirmedBy} : {});
}
