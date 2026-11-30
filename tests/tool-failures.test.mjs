import { cleanupAfterTest } from './helpers.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import { installToolFailureBoundary } from '../dist/tool-failures.js';
import { OwnWorkError } from '../dist/own-work-document.js';
import { DeliveryError } from '../dist/errors.js';
import { randomUUID } from 'node:crypto';
import { writerCallAlive } from '../dist/writer-calls.js';
import { operationLookup } from '../dist/operation-lookup.js';

function containedTools() {
  const callbacks = new Map(), server = { registerTool(name, _config, callback) { callbacks.set(name, callback); } };
  installToolFailureBoundary(server);
  return { register(name, callback) { server.registerTool(name, { annotations: { readOnlyHint: false } }, callback); return callbacks.get(name); } };
}

for (const name of ['own_work_create', 'own_work_commit', 'own_work_operation_recover', 'material_add_sek', 'course_folder_create'])
  test(`the shared callback boundary tracks ${name} before storage and until settlement`, async () => {
    const tools = containedTools(), operationId = randomUUID(), gate = Promise.withResolvers();
    const callback = tools.register(name, async () => { assert.equal(writerCallAlive(operationId), true); return gate.promise; });
    const pending = callback({ operationId });
    assert.equal(writerCallAlive(operationId), true);
    let inspected = 0;
    const forbidden = async () => { inspected++; throw Error('A live writer must not inspect either journal'); };
    const reply = await operationLookup({ operationId }, 'fabricated', forbidden, { lookup: forbidden, ownsOperation: forbidden });
    assert.equal(reply.code, 'UNKNOWN'); assert.equal(reply.effect, 'unknown');
    assert.equal(reply.actions[0].args.operationId, operationId); assert.equal(inspected, 0);
    gate.resolve({ content: [] }); await pending;
    assert.equal(writerCallAlive(operationId), false);
  });

test('the writer record clears when its callback throws', async () => {
  const tools = containedTools(), operationId = randomUUID();
  const callback = tools.register('own_work_commit', async () => {
    assert.equal(writerCallAlive(operationId), true); throw new OwnWorkError('IO_ERROR', 'unknown');
  });
  const reply = await callback({ operationId });
  assert.equal(reply.structuredContent.code, 'IO_ERROR'); assert.equal(writerCallAlive(operationId), false);
});

test('concurrent callbacks with the same id stay live until both handlers settle', async () => {
  const tools = containedTools(), operationId = randomUUID(), gates = [Promise.withResolvers(), Promise.withResolvers()]; let count = 0;
  const callback = tools.register('own_work_create', async () => gates[count++].promise);
  const first = callback({ operationId }), second = callback({ operationId });
  gates[0].resolve({ content: [] }); await first; assert.equal(writerCallAlive(operationId), true);
  gates[1].reject(new OwnWorkError('IO_ERROR', 'unknown')); await second;
  assert.equal(writerCallAlive(operationId), false);
});

test('malformed ids are never recorded as live writer calls', async () => {
  const tools = containedTools();
  const callback = tools.register('material_add_sek', async request => {
    assert.equal(writerCallAlive(request.operationId), false); return { content: [] };
  });
  for (const operationId of [undefined, null, 42, 'fabricated-invalid', 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA']) await callback({ operationId });
});

test('read callbacks do not make their queried operation id live', async () => {
  const tools = containedTools(), operationId = randomUUID();
  const callback = tools.register('operation_lookup_sek', async () => {
    assert.equal(writerCallAlive(operationId), false); return { content: [] };
  });
  await callback({ operationId }); assert.equal(writerCallAlive(operationId), false);
});

test('lookup cannot report absence when a writer enters during journal inspection', async () => {
  const tools = containedTools(), operationId = randomUUID(), entered = Promise.withResolvers(), inspection = Promise.withResolvers(), writer = Promise.withResolvers();
  const lookup = operationLookup({ operationId }, 'fabricated', async () => ({
    describe: async () => ({ workspaceId: randomUUID() }),
    inspectSavedOperation: async () => { entered.resolve(); return inspection.promise; },
  }));
  await entered.promise;
  const callback = tools.register('own_work_create', async () => writer.promise), pending = callback({ operationId });
  try {
    inspection.resolve(null);
    const reply = await lookup;
    assert.equal(reply.code, 'UNKNOWN'); assert.equal(reply.effect, 'unknown');
  } finally { writer.resolve({ content: [] }); await pending; }
  assert.equal(writerCallAlive(operationId), false);
});

test('the shared boundary contains unknown failures, preserves domain effects and leaves formed replies intact',async t=>{
  const root=await mkdtemp(join(tmpdir(),'sek-failure-boundary-')),path=join(root,'Fabricated.txt');
  cleanupAfterTest(t,()=>rm(root,{recursive:true,force:true}));
  const server=new McpServer({name:'fabricated-failure-boundary',version:'1'}),client=new Client({name:'fabricated',version:'1'});
  cleanupAfterTest(t,()=>client.close(),'close');cleanupAfterTest(t,()=>server.close(),'close');
  installToolFailureBoundary(server,()=> 'en');
  const forged=Object.assign(new Error(`EACCES: lstat ${path}`),{code:'EACCES',path,personTexts:{sv:path,en:path}});
  const formed={isError:true,structuredContent:{ok:false,code:'UNKNOWN',effect:'unknown',receipt:{fabricated:'retained'}},content:[{type:'text',text:'Fabricated already formed domain reply'}]};
  for(const [name,readOnlyHint,run] of [
    ['read_failure',true,()=>{throw forged;}],
    ['schema_read_failure',true,()=>{throw forged;}],
    ['write_failure',false,async()=>{await writeFile(path,'Fabricated completed write.\n');throw forged;}],
    ['support_prepare',false,()=>{throw forged;}],
    ['domain_none',false,()=>{throw new OwnWorkError('CONFLICT');}],
    ['domain_unknown',true,()=>{throw new OwnWorkError('UNREADABLE_OPERATION','unknown');}],
    ['delivery_failure',true,()=>{throw new DeliveryError('DRIVE_UNSUPPORTED',path);}],
    ['formed',false,()=>formed],
  ])server.registerTool(name,{inputSchema:z.strictObject({}),...(name==='schema_read_failure'?{outputSchema:z.strictObject({requiredSuccessField:z.string()})}:{}),annotations:{readOnlyHint}},run);
  const [a,b]=InMemoryTransport.createLinkedPair();await server.connect(b);await client.connect(a);
  await client.listTools();
  for(const [name,code,effect] of [['read_failure','READ_UNAVAILABLE','none'],['schema_read_failure','READ_UNAVAILABLE','none'],['write_failure','IO_ERROR','unknown'],['support_prepare','READ_UNAVAILABLE','none'],['domain_none','CONFLICT','none'],['domain_unknown','UNREADABLE_OPERATION','unknown'],['delivery_failure','DRIVE_UNSUPPORTED','none']]){
    const result=await client.callTool({name,arguments:{}}),reply=result.structuredContent??JSON.parse(result.content[0].text);
    assert.equal(result.isError,true);assert.equal(reply.ok,false);assert.equal(reply.code,code);assert.equal(reply.effect,effect);
    assert.equal(reply.message,reply.personTexts.en);assert.equal(reply.personView.firstSentence,'/personTexts');assert.ok(reply.personTexts.sv);
    if(name==='write_failure')assert.deepEqual(reply.personTexts,{
      sv:'Det går inte att bekräfta en sparning just nu. Kontrollera filen i studiemappen innan du sparar igen. Behåll texten i chatten under tiden.',
      en:'A save cannot be confirmed just now. Check the file in your study folder before saving again. Keep the text in the chat meanwhile.',
    });
    assert.equal(JSON.stringify(result).includes(root),false);assert.doesNotMatch(JSON.stringify(result),/EACCES|syscall|Error:/);
    if(['support_prepare','schema_read_failure'].includes(name))assert.equal(Object.hasOwn(result,'structuredContent'),false);
  }
  assert.equal(await readFile(path,'utf8'),'Fabricated completed write.\n','Unknown is retained after an actual write');
  assert.deepEqual(await client.callTool({name:'formed',arguments:{}}),formed);
});
