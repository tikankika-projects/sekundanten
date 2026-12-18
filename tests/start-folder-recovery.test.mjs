import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { hash, methodReply, snapshotWithoutCallLog } from './helpers.mjs';
import { setupStdio } from './setup-stdio-fixture.mjs';

async function savedFixture(t){
  const f=await setupStdio(t);await f.initialise();
  const saved=await f.call('own_work_create',{operationId:randomUUID(),title:'Fabricated retained work',text:'Constructed text retained elsewhere.\n'});
  assert.equal(saved.ok,true);return {...f,saved};
}
async function reconnect(peer,location){
  const proposal=await peer.call('init_workspace_sek',{location});assert.ok(proposal.confirmation?.token);
  const reply=await peer.call('init_workspace_sek',{location,confirm:proposal.confirmation.token});assert.equal(reply.ok,true);
  const start=await peer.call('sekundanten_start');assert.equal(start.folder.binding,'bound');
  assert.equal(start.tools.init_workspace_sek,'done');
}

for(const language of ['sv','en'])for(const damage of ['deleted','moved','marker-only loss','POINTER_MISSING','POINTER_INVALID']){
  test(`real stdio ${damage} leads through confirmed folder connection in ${language}`,async t=>{
    const f=await savedFixture(t),peer=await f.connect(language),pointer=join(f.state,hash(f.parent));
    const preserved=damage==='deleted'||damage==='moved'?join(f.parent,'retained-study'):f.root;
    if(damage==='deleted'){await cp(f.root,preserved,{recursive:true});await rm(f.root,{recursive:true});}
    else if(damage==='moved')await rename(f.root,preserved);
    else if(damage==='POINTER_MISSING')await rm(pointer);
    else if(damage==='marker-only loss')await rm(join(f.root,'.sekundanten.json'));
    else await writeFile(pointer,'../fabricated-invalid\n');
    const before=await snapshotWithoutCallLog(preserved),path=join(preserved,f.saved.folder,f.saved.name),bytes=await readFile(path);
    const start=await peer.call('sekundanten_start');assert.equal(start.folder.binding,'unbound');
    assert.equal(start.tools.init_workspace_sek,'available');
    const missingChoice=['deleted','moved'].includes(damage);
    // Reconnection changes only the pointer; new setup has its own proposal and yes.
    if(missingChoice)assert.match(start.instructions,/where it is now.*set up a new study folder/);
    else assert.match(start.instructions,/first step is init_workspace_sek/);
    assert.doesNotMatch(start.instructions,/cannot determine/);
    assert.doesNotMatch(start.say.join(' '),/Min riktning|My direction/);
    const say=start.say.join(' ');
    if(missingChoice){
      assert.match(say,language==='sv'?/valda studiemapp kan inte hittas.*mappen finns nu.*ny studiemapp.*sagt ja/s:/chosen study folder cannot be found.*where it is now.*new study folder.*said yes/s);
      assert.doesNotMatch(start.instructions,/create a new|first step/i);
      const missingBefore=await snapshotWithoutCallLog(f.parent);
      const noLocation=await peer.call('init_workspace_sek');
      assert.equal(noLocation.code,'NEEDS_CONFIRMATION');assert.ok(noLocation.confirmation?.token);
      assert.ok(noLocation.proposal?.path);assert.notEqual(noLocation.proposal.path,f.root);
      assert.equal((await peer.call('init_workspace_sek',{location:noLocation.proposal.path,confirm:false})).code,'DECLINED');
      assert.deepEqual(await snapshotWithoutCallLog(f.parent),missingBefore);
      const newLocation=await peer.call('init_workspace_sek',{location:join(f.parent,'new-study')});
      assert.equal(newLocation.ok,false);assert.equal(newLocation.code,'NEEDS_CONFIRMATION');
      assert.ok(newLocation.confirmation?.token);assert.equal(newLocation.proposal?.path,join(f.parent,'new-study'));
      assert.equal((await peer.call('init_workspace_sek',{location:newLocation.proposal.path,confirm:false})).code,'DECLINED');
      assert.deepEqual(await snapshotWithoutCallLog(f.parent),missingBefore);
      await assert.rejects(readFile(join(f.parent,'new-study','.sekundanten.json')),{code:'ENOENT'});
    }else assert.match(say,language==='sv'?/ansluta.*skapa/s:/connect.*create/s);
    if(damage==='marker-only loss'){
      assert.match(say,language==='sv'?/studiemapp är inte ansluten här.*flyttats.*tagits bort.*kontrollera/s:/study folder is not connected here.*moved.*removed.*check/s);
    }
    else if(damage==='POINTER_INVALID')assert.match(say,language==='sv'?/sparade anslutningen.*inte.*använda/s:/saved connection.*cannot be used/s);
    const refused=methodReply(await peer.client.callTool({name:'support_discover',arguments:{}}));
    assert.equal(refused.code,'NOT_INITIALISED');assert.equal(refused.ok,false);
    const location=missingChoice||damage==='POINTER_INVALID'?preserved:join(f.parent,'new-study');
    await reconnect(peer,location);
    assert.equal(await readFile(path).then(value=>value.equals(bytes)),true);
    assert.deepEqual(await snapshotWithoutCallLog(preserved),before);
    assert.equal(methodReply(await peer.client.callTool({name:'support_discover',arguments:{}})).ok,true);
    assert.equal(await readFile(path).then(value=>value.equals(bytes)),true);
  });
}

for(const language of ['sv','en'])test(`real stdio unsupported drive gives ${language} drive advice and can select a supported folder`,async t=>{
  const f=await savedFixture(t),preloader=join(f.parent,'unsupported-drive.mjs'),flag=join(f.parent,'unsupported');
  await writeFile(preloader,`
import {createRequire,syncBuiltinESMExports} from 'node:module';
import {existsSync} from 'node:fs';
const fs=createRequire(import.meta.url)('node:fs/promises'),lstat=fs.lstat;
fs.lstat=async(path,...args)=>{
  if(String(path)===process.env.SEK_UNSUPPORTED_ROOT&&existsSync(process.env.SEK_UNSUPPORTED_FLAG))
    throw Object.assign(new Error('Fabricated unsupported drive'),{code:'DRIVE_UNSUPPORTED'});
  return lstat(path,...args);
};syncBuiltinESMExports();
`);
  const peer=await f.connect(language,{import:preloader,env:{SEK_UNSUPPORTED_ROOT:f.root,SEK_UNSUPPORTED_FLAG:flag}});
  const before=await snapshotWithoutCallLog(f.root);await writeFile(flag,'on');
  const start=await peer.call('sekundanten_start');
  assert.equal(start.ok,false);assert.equal(start.code,'DRIVE_UNSUPPORTED');assert.equal(start.effect,'none');
  assert.match(start.instructions,/drive.*not supported/i);assert.doesNotMatch(start.instructions,/cannot determine/);
  assert.doesNotMatch(start.say.join(' '),/Min riktning|My direction/);
  assert.match(start.say.join(' '),language==='sv'?/enhet stöds inte.*datorns egen disk/s:/drive is not supported.*computer's own disk/s);
  assert.equal(start.message,language==='sv'?'Den här typen av enhet stöds inte. Välj en mapp på datorns egen disk.':"This kind of drive is not supported. Choose a folder on the computer's own disk.");
  assert.equal(start.folder.message,start.message);
  await reconnect(peer,join(f.parent,'supported-study'));
  assert.deepEqual(await snapshotWithoutCallLog(f.root),before);
  assert.equal(methodReply(await peer.client.callTool({name:'support_discover',arguments:{}})).ok,true);
});
