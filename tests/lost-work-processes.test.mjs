import { testTime } from './time.mjs';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {cp,link,mkdir,readFile,readdir,rm,stat,symlink,writeFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {cleanupAfterTest,fixture,hash} from './helpers.mjs';
import {parse} from 'yaml';
import {validBlock} from '../vendor/ps-metadata-001/metadata.mjs';
import {OwnDocument} from '../dist/own-work-document.js';
import {workspaceReadRef} from '../dist/workspace-read.js';

const materialPath = /[\\/]Eget material[\\/]/;
const temporaryPath = /[\\/]\.p-/;

async function peers(t){
  const f=await fixture(undefined,{production:true});cleanupAfterTest(t,()=>rm(f.root,{recursive:true,force:true}));
  const packageRoot=join(f.root,'package'),allowed=join(f.root,'allowed'),location=join(allowed,'study');await mkdir(packageRoot);await mkdir(allowed);
  for(const directory of ['dist','vendor/init-basis'])await cp(resolve(directory),join(packageRoot,directory),{recursive:true});
  await symlink(resolve('node_modules'),join(packageRoot,'node_modules'),process.platform==='win32'?'junction':'dir');await writeFile(join(packageRoot,'package.json'),'{"type":"module"}');
  const layout=JSON.parse(await readFile('workspace-layout.json','utf8'));layout.layout.files=layout.layout.files.filter(file=>['mallar/kontext.md','mallar/manifest.md'].includes(file.path));
  for(const [index,file] of layout.layout.files.entries()){file.source=`fixtures/${index}.md`;await mkdir(join(packageRoot,dirname(file.source)),{recursive:true});await writeFile(join(packageRoot,file.source),'# Fabricated template\n');}
  await writeFile(join(packageRoot,'workspace-layout.json'),JSON.stringify(layout));await cp('context-declaration.json',join(packageRoot,'context-declaration.json'));
  await cp('method-manifest.json',join(packageRoot,'method-manifest.json'));
  await writeFile(join(packageRoot,'course-layout.json'),JSON.stringify({layout:'2',folders:['material'],reserved:[],earlier:[],copies:[],record:'project_state.json'}));
  await writeFile(join(packageRoot, 'course-kinds.json'), JSON.stringify({ kinds: [{ id: 'material', name: 'Fabricated material', description: 'Constructed course material.', folder: 'material' }] }));
  const observer=join(f.root,'observer.mjs');await writeFile(observer,`import {readFileSync,writeFileSync} from 'node:fs';import fs from 'node:fs/promises';import {syncBuiltinESMExports} from 'node:module';
const materialPath=${materialPath},temporaryPath=${temporaryPath};
// Change only observed marker spellings; actual filesystem calls retain their native paths.
const markerPath=value=>process.env.SEK_TEST_OBSERVER_BACKSLASH==='1'?String(value).replaceAll('/',String.fromCharCode(92)):String(value);
const mode=()=>fs.readFile(process.env.SEK_HOLD,'utf8').catch(()=> '');
const {OwnWorkStore}=await import(new URL('./package/dist/own-work-store.js',import.meta.url));
const connect=OwnWorkStore.connectFolder;OwnWorkStore.connectFolder=async function(...args){const store=await connect.apply(this,args),fault=store.fault;store.fault=phase=>{fault?.(phase);let selected;try{selected=readFileSync(process.env.SEK_HOLD,'utf8');}catch{}if(selected==='phase-'+phase){writeFileSync(process.env.SEK_READY,phase);Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);}};return store;};
const hold=async(value)=>{await fs.writeFile(process.env.SEK_READY,value);await new Promise(()=>{});};
const rename=fs.rename;fs.rename=async(from,to,...rest)=>{if(String(from).includes('.replacement-')&&await mode()==='replace')await hold('replace');return rename(from,to,...rest);};
const open=fs.open;fs.open=async(path,...args)=>{const handle=await open(path,...args);if(String(path).includes('Eget material')||String(path).startsWith('/proc/self/fd/')){const actual=markerPath(await fs.realpath(path).catch(()=> ''));if(materialPath.test(actual)){const write=handle.writeFile.bind(handle);handle.writeFile=async(bytes,...rest)=>{const action=await mode();if(['create-write','create-fail'].includes(action)){await write(Buffer.from(bytes).subarray(0,32));await handle.sync();if(action==='create-fail')throw Object.assign(new Error('Fabricated write failure'),{code:'EIO'});await hold(action);}return write(bytes,...rest);};}}return handle;};
const unlink=fs.unlink;fs.unlink=async(path,...args)=>{if(await mode()==='read-cleanup-fail'&&temporaryPath.test(markerPath(path))&&materialPath.test(markerPath(await fs.realpath(path))))throw Object.assign(new Error('Fabricated cleanup refusal'),{code:'EACCES'});return unlink(path,...args);};
const link=fs.link;fs.link=async(from,to,...args)=>{const action=await mode();if(action.startsWith('link-all-')||action.startsWith('link-text-')&&materialPath.test(markerPath(await fs.realpath(from))))throw Object.assign(new Error('Fabricated unsupported hard link'),{code:action.split('-').at(-1)});const result=await link(from,to,...args);if(String(to).includes('Eget material')||String(to).startsWith('/proc/self/fd/')){const actual=markerPath(await fs.realpath(to).catch(()=> ''));if(materialPath.test(actual)&&action==='create-link')await hold('create-link');}return result;};syncBuiltinESMExports();`);
  const values=[];
  for(let index=0;index<2;index++){
    const client=new Client({name:'fabricated-lost-work-proof',version:'1'}),hold=join(f.root,`hold-${index}`),ready=join(f.root,`ready-${index}`);
    cleanupAfterTest(t,()=>client.close(),'close');
    const transport=new StdioClientTransport({command:process.execPath,args:['--import',pathToFileURL(observer).href,join(packageRoot,'dist/index.js'),'--bundle',f.path,'--workspace-parent',allowed,'--log-dir',join(f.root,'diagnostics')],env:{...process.env,SEKUNDANTEN_STATE_DIR:join(f.root,'state'),SEK_HOLD:hold,SEK_READY:ready},stderr:'pipe'});
    await client.connect(transport);values.push({client,transport,hold,ready,call:async(name,args={})=>{
      // Exercise every existing publication boundary with several runs and splits.
      if(name==='own_work_create'&&args.moreParts===undefined)args={...args,moreParts:[{text:'Fabricated AI companion.\n',stated:'ai'}]};
      if(name==='own_work_commit'&&args.changes?.blocks)args={...args,changes:{...args.changes,blocks:args.changes.blocks.map(row=>
        row.moreParts?row:{...row,moreParts:[{text:'Fabricated split companion.\n',stated:'ai'}]})}};
      return (await client.callTool({name,arguments:args})).structuredContent;
    }});
  }
  const asked=await values[0].call('init_workspace_sek',{location});assert.equal((await values[0].call('init_workspace_sek',{location,confirm:asked.confirmation.token})).ok,true);
  return {...f,location,values};
}
async function until(read){const end=Date.now()+testTime(10000);while(!await read()){assert.ok(Date.now()<end,'Actual publication boundary was not reached');await pause(10);}}

test('a real killed replacement never blocks a fresh current-revision save in an already-warm peer',{timeout: testTime(60_000)},async t=>{
  const f=await peers(t),[victim,survivor]=f.values;
  const saved=await victim.call('own_work_create',{operationId:randomUUID(),title:'Fabricated killed commit',text:'Original retained text.\n'});assert.equal(saved.state,'confirmed');
  assert.equal((await survivor.call('own_work_create',{operationId:randomUUID(),title:'Warm surviving store',text:'Fabricated unrelated text.'})).state,'confirmed');
  const path=join(f.location,'Eget material',saved.name);
  await writeFile(path,(await readFile(path,'utf8')).replace('Original retained text.','Hand-edited retained text.'));
  const currentReply=await survivor.call('own_work_read',{target:saved.target});assert.equal(currentReply.ok,true);const current=currentReply.document;
  const before=await readFile(path);
  const request={target:saved.target,operationId:randomUUID(),expectedRevision:current.revision,changes:{blocks:[{id:current.blocks[0].id,text:'Abandoned unpublished text.\n'}]}};
  await writeFile(victim.hold,'replace');const interrupted=victim.call('own_work_commit',request).catch(()=>undefined);
  await until(()=>stat(victim.ready).then(()=>true,()=>false));
  const names=await readdir(dirname(path));assert.equal(names.filter(name=>name.startsWith('.replacement-')).length,1);assert.deepEqual(await readFile(path),before);
  const fresh={...request,operationId:randomUUID(),changes:{blocks:[{id:current.blocks[0].id,text:'Fresh explicitly chosen text.\n'}]}};
  const waiting=survivor.call('own_work_commit',fresh);assert.equal(await Promise.race([waiting.then(()=> 'replied'),pause(150,'blocked')]),'blocked');
  assert.deepEqual(await readdir(dirname(path)),names,'A live writer keeps its temporary while holding the actual lock');
  process.kill(victim.transport.pid,'SIGKILL');await interrupted;await victim.client.close();
  const completed=await waiting;assert.equal(completed.state,'confirmed',JSON.stringify(completed));
  const read=(await survivor.call('own_work_read',{target:saved.target})).document;assert.equal(read.blocks[0].text,'Fresh explicitly chosen text.\n');assert.equal(hash(await readFile(path)),read.revision);
  assert.equal((await readdir(dirname(path))).some(name=>name.startsWith('.replacement-')),false);
  const old=await survivor.call('own_work_operation_read',{target:saved.target,operationId:request.operationId});assert.equal(old.code,'NOT_SAVED');assert.equal(old.effect,'none');
  assert.deepEqual((await survivor.call('own_work_commit',fresh)).receipt,completed.receipt);
});

test('a drive refusing exclusive hard links gives plain bilingual advice without publishing or leaving a temporary',{timeout: testTime(60_000)},async t=>{
  const f=await peers(t),[writer]=f.values,folder=join(f.location,'Eget material');
  for(const boundary of ['all','text'])for(const code of ['ENOTSUP','EOPNOTSUPP','ENOSYS','EPERM','EINVAL','EXDEV']){
    await writeFile(writer.hold,`link-${boundary}-${code}`);
    const reply=await writer.call('own_work_create',{operationId:randomUUID(),title:'Fabricated unsupported publication',text:'Fabricated retained draft.\n'});
    assert.equal(reply.ok,false);assert.equal(reply.code,'WRITER_UNAVAILABLE',JSON.stringify(reply));
    assert.equal(reply.effect,'none','Refused hard-link publication proves no final file was saved');
    assert.match(reply.personTexts.sv,/enhet.*stöder inte.*hela filer.*annan mapp/s);
    assert.match(reply.personTexts.en,/drive.*does not support.*complete files.*another folder/s);
    assert.match(reply.personTexts.sv,/inte sparats.*Behåll texten/s);assert.match(reply.personTexts.en,/not been saved.*Keep the text/s);
    assert.deepEqual(await readdir(folder),[]);
    for(const directory of ['created','journal'])assert.equal((await readdir(join(f.location,'_system/own-work',directory))).some(name=>name.startsWith('.')),false);
  }
});

test('a failed creation write never exposes a partial final file',{timeout: testTime(60_000)},async t=>{
  const f=await peers(t),[writer]=f.values,folder=join(f.location,'Eget material');
  await writeFile(writer.hold,'create-fail');
  const reply=await writer.call('own_work_create',{operationId:randomUUID(),title:'Failed complete publication',text:'Fabricated complete text.\n'.repeat(100)});
  assert.equal(reply.ok,false);assert.equal(reply.code,'IO_ERROR');
  assert.deepEqual(await readdir(folder),[],'Neither a partial final file nor an owned temporary survives a failed write');
});

test('a real kill during creation leaves no partial visible file and never republishes its temporary',{timeout: testTime(60_000)},async t=>{
  const f=await peers(t),[victim,survivor]=f.values,folder=join(f.location,'Eget material');
  const request={operationId:randomUUID(),title:'Killed unpublished creation',text:'Fabricated complete text.\n'.repeat(100)};
  await writeFile(victim.hold,'create-write');const interrupted=victim.call('own_work_create',request).catch(()=>undefined);
  await until(()=>stat(victim.ready).then(()=>true,()=>false));
  assert.equal((await readdir(folder)).filter(name=>!name.startsWith('.')).length,0,'An in-progress create has no visible final name');
  process.kill(victim.transport.pid,'SIGKILL');await interrupted;await victim.client.close();
  const replay=await survivor.call('own_work_create',request);assert.equal(replay.code,'NOT_FOUND');
  assert.deepEqual(await readdir(folder),[],'The next lock sweeps the abandoned temporary without publishing it');
  const saved=await survivor.call('own_work_create',{...request,operationId:randomUUID()});assert.equal(saved.state,'confirmed');
  assert.equal((await survivor.call('own_work_read',{target:saved.target})).document.blocks[0].text,request.text);
});

test('a real kill after the exclusive creation link preserves complete bytes and replay cleans only its proven pair',{timeout: testTime(60_000)},async t=>{
  const f=await peers(t),[victim,survivor]=f.values,folder=join(f.location,'Eget material');
  const unrelated=join(folder,'unrelated.txt'),alias=join(folder,'.replacement-'+randomUUID());
  await writeFile(unrelated,'Fabricated unrelated hard link.\n');await link(unrelated,alias);
  const request={operationId:randomUUID(),title:'Killed complete publication',text:'Fabricated complete text.\n'.repeat(100)};
  await writeFile(victim.hold,'create-link');const interrupted=victim.call('own_work_create',request).catch(()=>undefined);
  await until(()=>stat(victim.ready).then(()=>true,()=>false));
  const name=(await readdir(folder)).find(name=>name.endsWith('.md')),path=join(folder,name),before=await readFile(path);
  assert.ok(before.toString().includes(request.text));assert.equal((await stat(path)).nlink,2);
  process.kill(victim.transport.pid,'SIGKILL');await interrupted;await victim.client.close();
  const replay=await survivor.call('own_work_create',request);assert.equal(replay.state,'confirmed',JSON.stringify(replay));
  assert.equal(replay.revision,hash(before));assert.deepEqual(await readFile(path),before);assert.equal((await stat(path)).nlink,1);
  assert.equal((await readdir(folder)).some(name=>name.startsWith('.p-')),false);
  assert.equal((await stat(unrelated)).nlink,2);assert.equal((await stat(alias)).nlink,2,'An arbitrary hard link is never admitted as a publication pair');
  assert.deepEqual((await survivor.call('own_work_create',request)).receipt,replay.receipt);
});

for(const first of ['own_work_list','own_work_read','workspace_tree_sek','file_read_sek','workspace_file_sek'])test(`the first ${first} after a real killed creation makes its complete file visible without settling history`,{timeout: testTime(60_000)},async t=>{
  const f=await peers(t),[victim,survivor]=f.values,folder=join(f.location,'Eget material');
  const marker=JSON.parse(await readFile(join(f.location,'.sekundanten.json'),'utf8'));
  await survivor.call('own_work_list',{workspaceId:marker.workspace});
  await survivor.call('workspace_tree_sek',{under:workspaceReadRef('Eget material')});
  await assert.rejects(stat(join(f.location,'_system/own-work')),{code:'ENOENT'},'Clean reads create no save-journal structure');
  const request={operationId:randomUUID(),title:'Killed file before first read',text:'Fabricated complete readable text.\n'};
  await writeFile(victim.hold,'create-link');const interrupted=victim.call('own_work_create',request).catch(()=>undefined);
  await until(()=>stat(victim.ready).then(()=>true,()=>false));
  const recordPath=join(f.location,'_system/own-work/created',request.operationId+'.json'),recordBytes=await readFile(recordPath),record=JSON.parse(recordBytes);
  const name=(await readdir(folder)).find(name=>name.endsWith('.md')),path=join(folder,name),bytes=await readFile(path);assert.equal((await stat(path)).nlink,2);
  const ref=workspaceReadRef('Eget material/'+name);
  const args=first==='own_work_list'?{workspaceId:marker.workspace}:first==='own_work_read'?{target:record.target}:first==='workspace_tree_sek'?{under:workspaceReadRef('Eget material')}:{ref};
  const waiting=first==='own_work_list'?survivor.call(first,args):undefined;
  if(waiting){
    assert.equal(await Promise.race([waiting.then(()=> 'replied'),pause(150,'blocked')]),'blocked','A live writer keeps its publication pair under the actual writer lock');
    assert.equal((await stat(path)).nlink,2);
  }
  process.kill(victim.transport.pid,'SIGKILL');await interrupted;await victim.client.close();
  if(first==='file_read_sek'){
    await writeFile(survivor.hold,'read-cleanup-fail');
    const unavailable=await survivor.call(first,args);assert.equal(unavailable.code,'READ_UNAVAILABLE');assert.equal(unavailable.effect,'none');
    assert.deepEqual(await readFile(path),bytes);assert.equal((await stat(path)).nlink,2);assert.deepEqual(await readFile(recordPath),recordBytes);
    await writeFile(survivor.hold,'');
  }
  const reply=await (waiting??survivor.call(first,args));assert.equal(reply.ok,true,JSON.stringify(reply));
  if(first==='own_work_list')assert.ok(reply.documents.some(row=>row.name===name&&row.target.objectId===record.target.objectId));
  else if(first==='own_work_read'){assert.equal(reply.document.blocks[0].text,request.text);assert.equal(reply.document.revision,hash(bytes));}
  else if(first==='workspace_tree_sek')assert.ok(reply.entries.some(row=>row.name===name));
  else assert.equal(reply.content,bytes.toString());
  assert.deepEqual(await readFile(path),bytes);assert.equal((await stat(path)).nlink,1);assert.equal((await readdir(folder)).some(name=>name.startsWith('.p-')),false);
  assert.deepEqual(await readFile(recordPath),recordBytes,'A first read neither confirms nor rewrites prepared history');
});


for(const kind of ['create','commit'])for(const stage of ['prepared','published','confirmed'])for(const handEdit of kind==='commit'?[false,true]:[false])test(`real SIGKILL at ${kind} ${stage} preserves timestamped statements and sources and settles without replaying text`+(handEdit?' after a hand edit':''),{timeout: testTime(60_000)},async t=>{
  const f=await peers(t),[victim,survivor]=f.values,phase=kind==='create'?'after_create_'+stage:'after_'+stage;
  const initial=kind==='commit'?await victim.call('own_work_create',{operationId:randomUUID(),title:'Fabricated phase commit',text:'Constructed original text.\n'}):undefined;
  if(initial&&handEdit){
    const path=join(f.location,'Eget material',initial.name);
    await writeFile(path,(await readFile(path,'utf8')).replace('Constructed original text.','Hand-edited original text.'));
  }
  const read=initial?(await victim.call('own_work_read',{target:initial.target})).document:undefined;
  const request=kind==='create'?{operationId:randomUUID(),title:'Fabricated phase creation',text:'Constructed new text.\n'}:{target:initial.target,operationId:randomUUID(),expectedRevision:read.revision,changes:{blocks:[{id:read.blocks[0].id,text:'Constructed changed text.\n'}]}};
  const declaration={stated:'mixed',sources:['Fabricated source: åäö 🍂','<!-- sek:block:']};
  Object.assign(kind==='create'?request:request.changes.blocks[0],declaration);
  const tool=kind==='create'?'own_work_create':'own_work_commit',folder=join(f.location,'Eget material');
  const before=initial?await readFile(join(folder,initial.name)):undefined;
  await writeFile(victim.hold,'phase-'+phase);
  const interrupted=victim.call(tool,request).catch(()=>undefined);await until(()=>stat(victim.ready).then(()=>true,()=>false));
  const recordPath=join(f.location,'_system/own-work',kind==='create'?'created':'journal',request.operationId+'.json');
  const record=JSON.parse(await readFile(recordPath));
  const files=(await readdir(folder)).filter(name=>name.endsWith('.md')),path=files.length?join(folder,files[0]):undefined;
  const bytes=path?await readFile(path):undefined;
  if(kind==='create'&&stage==='prepared')assert.equal(path,undefined);
  else if(stage!=='prepared'){
    assert.equal(hash(bytes),kind==='create'?record.revision:record.resultingRevision);
    const front=parse(bytes.toString().split('---')[1]),metadata=front.ps;
    assert.equal(front.parts.length,kind==='create'?2:3);
    const bound=new OwnDocument(bytes);assert.ok(bound.blocks.every((row,index)=>!row.diagnostics.length&&hash(row.text)===front.parts[index].sha256&&Buffer.byteLength(row.text)===front.parts[index].bytes));
    assert.equal(front.parts[0].stated,declaration.stated);assert.deepEqual(front.parts[0].sources,declaration.sources);
    assert.equal(metadata.operation,request.operationId);assert.equal(metadata.updated,kind==='create'?record.at:record.receiptDetails.at);
    assert.equal(validBlock(metadata).valid,true);
    if(initial){const original=parse(before.toString().split('---')[1]).ps;assert.equal(metadata.id,original.id);assert.equal(metadata.created,original.created);}
  }
  process.kill(victim.transport.pid,'SIGKILL');await interrupted;await victim.client.close();
  if(kind==='create'){
    const replay=await survivor.call(tool,request);
    if(stage==='prepared'){assert.equal(replay.code,'NOT_FOUND');assert.deepEqual(await readdir(folder),[]);}
    else{assert.equal(replay.state,'confirmed');assert.equal(replay.revision,hash(bytes));assert.deepEqual(await readFile(path),bytes);assert.deepEqual((await survivor.call(tool,request)).receipt,replay.receipt);}
  }else{
    const recovered=await survivor.call('own_work_operation_recover',{target:request.target,operationId:request.operationId});
    if(stage==='prepared'){assert.equal(recovered.code,'NOT_SAVED');assert.deepEqual(await readFile(path),before);}
    else{assert.equal(recovered.state,'confirmed');assert.equal(recovered.receipt.resultingRevision,hash(bytes));assert.deepEqual(await readFile(path),bytes);assert.deepEqual((await survivor.call(tool,request)).receipt,recovered.receipt);}
  }
  assert.equal((await readdir(folder)).some(name=>name.startsWith('.p-')||name.startsWith('.replacement-')),false);
});
