import { testTime } from './time.mjs';
import { cleanupAfterTest } from './helpers.mjs';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { WorkspaceInit } from '../dist/init-workspace.js';
import { Workspace } from '../dist/workspace.js';
import { OwnWorkStore } from '../dist/own-work-store.js';
import { WorkspaceRead, workspaceReadRef } from '../dist/workspace-read.js';
import { createServer } from '../dist/server.js';
import { driveUnsupported, usageExportTexts } from '../dist/person-texts.js';
import { chosenRootFixture, checkoutDiagnostics, credentialEnvironment, methodTools } from './helpers.mjs';

const fs = createRequire(import.meta.url)('node:fs/promises');
const identity = { name: 'fabricated', version: 'fabricated', build: 'a'.repeat(64) };
function refusal(reply) {
  assert.equal(reply.ok, false);
  assert.equal(reply.code, 'DRIVE_UNSUPPORTED');
  assert.equal(reply.message, driveUnsupported.sv);
}
const connections = new WeakMap();
async function fixture(t) {
  const opened = []; connections.set(t, opened);
  cleanupAfterTest(t, () => Promise.all(opened.map(connection => connection.close())), 'close');
  const parent = await chosenRootFixture(t, 'refusal'), root = join(parent, 'study');
  const init = await WorkspaceInit.configure(process.cwd(), parent, 'fabricated', { stateDir: join(parent, 'state') });
  const made = await init.run({ location: root }, { askHost: async () => 'accept' });
  assert.equal(made.ok, true);
  await fs.writeFile(join(root, 'Fabricated.txt'), 'Fabricated bytes.\n');
  return { parent, root, init, made };
}

test('an unsupported drive during binding after successful init returns no paths and effect unknown', async t => {
  const { parent, root, init } = await fixture(t);
  const check = await Workspace.configure(parent, init.config.layout, path => init.describe(path));
  const bind = check.bind.bind(check), inspect = fs.lstat;
  let injected = false;
  check.bind = async (...args) => {
    fs.lstat = async (name, ...options) => {
      const stat = await inspect(name, ...options);
      if (name !== root) return stat;
      injected = true;
      return new Proxy(stat, { get: (target, key) => key === 'ino' ? (typeof stat.ino === 'bigint' ? 0n : 0) : Reflect.get(target, key) });
    };
    syncBuiltinESMExports();
    try { return await bind(...args); }
    finally { fs.lstat = inspect; syncBuiltinESMExports(); }
  };
  const server = createServer({ experimental: false, releaseIdentity: 'a'.repeat(64), surfaces: {
    instructions: 'Fabricated workspace refusal.', discoverDescription: 'Discover fabricated methods.',
    prepareDescription: 'Prepare fabricated methods.',
  },
    discover: () => ({ release: 'fabricated', available: [] }) },
  { append: async () => 'recorded', describe: () => ({ location: 'technical diagnostics' }) }, identity,
  { workspace: { init, check } });
  connections.get(t).push(server);
  const result = await server._registeredTools.init_workspace_sek.handler({ location: root }, { signal: new AbortController().signal });
  assert.equal(injected, true);
  refusal(result.structuredContent);
  assert.equal(result.structuredContent.effect, 'unknown');
  assert.deepEqual(result.structuredContent.workspace, { ref: null });
  assert.equal(Object.hasOwn(result.structuredContent, 'allowedRoot'), false);
  assert.deepEqual(result.structuredContent.created, []);
  assert.deepEqual(result.structuredContent.scopes, []);
  const strings = value => typeof value === 'string' ? [value]
    : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
  for (const value of strings(result)) {
    assert.equal(value.includes(parent), false);
    assert.doesNotMatch(value, /(?:\/Users\/|\/home\/|\/private\/|[A-Za-z]:\\)/);
  }
});

test('binding propagates a returned describe refusal before reading workspace fields and retains it for reads', async t => {
  const { parent, root, init, made } = await fixture(t);
  let unavailable = true;
  const check = await Workspace.configure(parent, init.config.layout, path => unavailable ? Promise.resolve({
    ok: false, code: 'DRIVE_UNSUPPORTED', message: 'Fabricated stale wording',
    get workspace() { assert.fail('A refused description has no usable workspace'); },
  }) : init.describe(path));
  await assert.rejects(check.bind(root, made.workspace.ref), { code: 'DRIVE_UNSUPPORTED', message: driveUnsupported.sv });
  const reader = new WorkspaceRead('fabricated', () => check.readBinding());
  refusal(await reader.read({ ref: workspaceReadRef('Fabricated.txt') }));
  assert.equal((await check.check()).code, 'DRIVE_UNSUPPORTED');
  unavailable = false;
  await check.bind(root, made.workspace.ref);
  assert.equal((await reader.read({ ref: workspaceReadRef('Fabricated.txt') })).ok, true);
});

for (const site of ['pointer describe', 'binding describe']) test(`pointer refresh retains a returned ${site} refusal through repeated reads and recovery`, async t => {
  const { parent, root, init } = await fixture(t), trigger = join(parent, 'unsupported');
  await fs.writeFile(trigger, 'Fabricated fault.\n');
  const preload = join(parent, 'inject.mjs');
  await fs.writeFile(preload, `
    import { access } from 'node:fs/promises';
    import { WorkspaceInit } from ${JSON.stringify(pathToFileURL(resolve('dist/init-workspace.js')).href)};
    const describe = WorkspaceInit.prototype.describe;
    WorkspaceInit.prototype.describe = async function (...args) {
      const binding = new Error().stack.includes('/dist/workspace.js:');
      if (${JSON.stringify(site)} === (binding ? 'binding describe' : 'pointer describe') &&
          await access(${JSON.stringify(trigger)}).then(() => true, () => false)) {
        return { ok: false, code: 'DRIVE_UNSUPPORTED', message: 'Fabricated stale wording',
          get workspace() { throw new Error('A refused description has no usable workspace'); } };
      }
      return describe.apply(this, args);
    };
  `);
  const sdk = new Client({ name: 'fabricated-refusal', version: 'fabricated' });
  connections.get(t).push(sdk);
  await sdk.connect(new StdioClientTransport({ command: process.execPath,
    args: ['--import', pathToFileURL(preload).href, resolve('dist/index.js'), '--bundle', resolve('method-manifest.json'),
      '--workspace-parent', parent, '--log-dir', await checkoutDiagnostics(t, 'refusal')],
    env: { ...process.env, SEKUNDANTEN_STATE_DIR: init.config.stateDir }, cwd: process.cwd(), stderr: 'pipe' }));
  for (let attempt = 0; attempt < 2; attempt++) {
    for (const name of ['workspace_tree_sek', 'file_read_sek', 'sekundanten_start']) {
      const result = await sdk.callTool({ name, arguments: name === 'file_read_sek' ? { ref: workspaceReadRef('Fabricated.txt') } : {} });
      refusal(result.structuredContent);
      assert.equal(JSON.stringify(result).includes(parent), false);
    }
  }
  await fs.unlink(trigger);
  const result = await sdk.callTool({ name: 'file_read_sek', arguments: { ref: workspaceReadRef('Fabricated.txt') } });
  assert.equal(result.structuredContent.ok, true, JSON.stringify(result));
  assert.equal(result.structuredContent.content, 'Fabricated bytes.\n');
  assert.equal(await fs.readFile(join(root, 'Fabricated.txt'), 'utf8'), 'Fabricated bytes.\n');
});

for(const [route,mode,readOnly] of [['client','local',false],['shell','local',false],['client','box',false],['shell','box',false],['shell','local',true]])test(`every offered ${route}/${mode}${readOnly ? '/read-only' : ''} tool contains a raw state-folder failure without paths and recovers in the same session`,{timeout: testTime(60_000)},async t=>{
  const {parent,root,init,made}=await fixture(t),trigger=join(parent,'state-fault'),hits=join(parent,'state-fault-hits'),preload=join(parent,'raw-state-fault.mjs');
  const sentinel=join(parent,'fabricated-private-path');
  await fs.writeFile(preload,`import fs from 'node:fs/promises';import {syncBuiltinESMExports} from 'node:module';
const inspect=fs.lstat;fs.lstat=async(name,...args)=>{if(String(name)===${JSON.stringify(init.config.stateDir)}&&await fs.access(${JSON.stringify(trigger)}).then(()=>true,()=>false)){await fs.appendFile(${JSON.stringify(hits)},'hit\\n');throw Object.assign(new Error('EACCES: fabricated lstat '+${JSON.stringify(sentinel)}),{code:'EACCES',path:${JSON.stringify(sentinel)},syscall:'lstat'});}return inspect(name,...args);};syncBuiltinESMExports();`);
  const sdk=new Client({name:'fabricated-raw-failure',version:'1'});connections.get(t).push(sdk);
  const transport=new StdioClientTransport({command:process.execPath,args:['--import',pathToFileURL(preload).href,resolve('dist/index.js'),'--bundle',resolve('method-manifest.json'),'--workspace-parent',parent,'--route',route,'--mode',mode,...(readOnly?['--read-only','true']:[]),'--client-label','fabricated-reader','--log-dir',await checkoutDiagnostics(t,'raw-failure')],env:{...process.env,...await credentialEnvironment(t),SEKUNDANTEN_STATE_DIR:init.config.stateDir},cwd:process.cwd(),stderr:'pipe'});
  let stderr='';transport.stderr.on('data',chunk=>{stderr+=chunk;});try{await sdk.connect(transport);}catch(error){throw new Error('Fabricated connection failed: '+stderr,{cause:error});}
  const call=async(name,args={})=>{const reply=await sdk.callTool({name,arguments:args});return reply.structuredContent??JSON.parse(reply.content[0].text);};
  const names=(await sdk.listTools()).tools.map(tool=>tool.name).sort();
  const discovered=names.includes('support_discover')?await call('support_discover'):{available:[{id:'foundation'}],releaseIdentity:'not-offered'};
  const store=await OwnWorkStore.connectFolder(root,'Eget material',made.workspace.ref);
  const saved=await store.create({operationId:randomUUID(),title:'Fabricated preserved text',text:'Fabricated original text.\n'},'learner');assert.equal(saved.state,'confirmed');
  const document=await store.read(saved.target,'learner'),before=await fs.readFile(join(root,'Eget material',saved.name));
  const requests={...(mode==='box'&&route==='shell'?{service_course_read_sek:{scopeRef:'scope:workspace',componentId:'service-course'}}:{}),sekundanten_start:{},usage_export_sek:{},usage_log_status_sek:{},support_discover:{},support_prepare:{id:discovered.available[0].id,releaseIdentity:discovered.releaseIdentity},method_read_sek:{id:discovered.available[0].id,releaseIdentity:discovered.releaseIdentity},
    init_workspace_sek:{location:root},describe_workspace_sek:{},upgrade_workspace_sek:{},init_context_sek:{workspaceRef:made.workspace.ref},init_course:{workspaceRef:made.workspace.ref,operationId:randomUUID(),name:'Fabricated course'},
    course_folder_create:{course:'kurser/Fabricated course',name:'Fabricated folder',operationId:randomUUID()},course_overview:{course:'kurser/Fabricated course'},
    material_add_sek:{under:workspaceReadRef('Osorterat'),operationId:randomUUID(),name:'Fabricated.txt',mediaType:'text/plain',content:Buffer.from('Fabricated bytes.\n').toString('base64')},operation_lookup_sek:{operationId:saved.operationId},workspace_tree_sek:{},file_read_sek:{ref:workspaceReadRef('Fabricated.txt')},workspace_file_sek:{ref:workspaceReadRef('Fabricated.txt')},
    own_work_describe:{},own_work_list:{workspaceId:made.workspace.ref},own_work_read:{target:saved.target},own_work_create:{operationId:randomUUID(),title:'Fabricated refused text',text:'Fabricated retained draft.\n'},own_work_commit:{target:saved.target,operationId:randomUUID(),expectedRevision:document.revision,changes:{blocks:[{id:document.blocks[0].id,text:'Fabricated retained edit.\n'}]}},own_work_operation_read:{target:saved.target,operationId:randomUUID()},own_work_operation_recover:{target:saved.target,operationId:randomUUID()}};
  const notesOffered=!readOnly&&(mode==='box'||route==='client');
  const notes=notesOffered?{
    ...(mode==='box'&&route==='shell'?{
    ai_request_add_sek:{workspaceRef:made.workspace.ref,ref:workspaceReadRef('Fabricated.txt'),expectedRevision:'a'.repeat(64),range:null,text:'Fabricated request',operationId:randomUUID()},
    ai_request_add_workspace_sek:{workspaceRef:made.workspace.ref,scope:'scope:workspace',text:'Fabricated request',operationId:randomUUID()},
    }:{}),
    ...(route==='shell'||mode==='local'?{
    memo_add_sek:{workspaceRef:made.workspace.ref,text:'Fabricated memo',operationId:randomUUID()},
    }:{}),
    ai_request_drop_sek:{workspaceRef:made.workspace.ref,ref:workspaceReadRef('Fabricated.txt'),expectedRevision:'a'.repeat(64),operationId:randomUUID()},
    ...(route==='client'?{
      ai_request_done_sek:{workspaceRef:made.workspace.ref,ref:workspaceReadRef('Fabricated.txt'),expectedRevision:'a'.repeat(64),operationId:randomUUID()},next_step_sek:{},
    }:{}),
    ai_requests_read_sek:{scopeRef:'scope:workspace',componentId:'ai-requests'},memos_read_sek:{scopeRef:'scope:workspace',componentId:'memos'},
  }:{};
  Object.assign(requests,notes);
  const expected=mode==='box'?[...methodTools,'describe_workspace_sek','workspace_tree_sek','file_read_sek','workspace_file_sek',...Object.keys(notes),'operation_lookup_sek',...(route==='shell'?['service_course_read_sek']:[])]:Object.keys(requests).filter(name=>route==='client'?name!=='describe_workspace_sek':!['init_workspace_sek','upgrade_workspace_sek','init_context_sek','init_course','usage_export_sek','usage_log_status_sek'].includes(name));
  assert.deepEqual(names,expected.filter(name=>!readOnly||!['own_work_create','course_folder_create','own_work_commit','own_work_operation_recover','material_add_sek'].includes(name)).sort(),'Every offered tool needs a valid fault request');
  await fs.writeFile(trigger,'Fabricated armed fault.\n');
  for(const name of names){
    const raw=['usage_export_sek','usage_log_status_sek'].includes(name)?await sdk.callTool({name,arguments:requests[name]}):undefined;
    const reply=raw?.structuredContent??await call(name,requests[name]),serialised=JSON.stringify(raw??reply);
    if(name==='usage_log_status_sek'){
      assert.notEqual(raw.isError,true);
      assert.deepEqual(reply,{enabled:false,choice:'none',writable:'unknown',oldestDay:null,newestDay:null,rows:0});
      assert.deepEqual(JSON.parse(raw.content[0].text),reply);
      assert.equal(typeof raw.content[1].text,'string');
    }else if(raw){
      assert.equal(raw.isError,true);
      assert.deepEqual(reply,{status:'failed',file:'usage-export.jsonl',entries:0});
      assert.deepEqual(JSON.parse(raw.content[0].text),reply);
      assert.equal(raw.content[1].text,usageExportTexts.failed.sv);
    }else{
      assert.equal(reply.ok,false,`${name}: ${serialised}`);assert.equal(typeof reply.code,'string',name);
      assert.ok(reply.personTexts?.sv,name);assert.ok(reply.personTexts?.en,name);
    }
    assert.equal(serialised.includes(parent),false,name);assert.equal(serialised.includes(sentinel),false,name);assert.doesNotMatch(serialised,/EACCES|syscall|Error:|at async /,name);
    if(['support_discover','support_prepare','method_read_sek','sekundanten_start','describe_workspace_sek'].includes(name))assert.equal(reply.effect,'none',name);
  }
  assert.ok((await fs.readFile(hits,'utf8')).split('\n').filter(Boolean).length>=names.length);
  await fs.unlink(trigger);assert.equal((await call(mode==='local'&&route==='client'?'sekundanten_start':'describe_workspace_sek')).ok,true);
  if(names.includes('usage_export_sek'))assert.deepEqual(await call('usage_export_sek'),{status:'empty',file:'usage-export.jsonl',entries:0});
  if(names.includes('usage_log_status_sek'))assert.deepEqual(await call('usage_log_status_sek'),{enabled:false,choice:'none',writable:'unknown',oldestDay:null,newestDay:null,rows:0});
  assert.equal((await call('file_read_sek',{ref:workspaceReadRef('Fabricated.txt')})).content,'Fabricated bytes.\n');
  assert.equal((await store.read(saved.target,'learner')).revision,saved.revision);
  assert.deepEqual(await fs.readFile(join(root,'Eget material',saved.name)),before);
  assert.equal(stderr.includes(sentinel),false);assert.equal(stderr.includes(parent),false);
});
