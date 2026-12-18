import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { logFixture } from './log-fixture.mjs';
import { destinationMatches } from './filesystem-destination.mjs';
import { WorkspaceRead, workspaceReadRef } from '../dist/workspace-read.js';
import { newTextSavingUnchecked, newTextSavingUnavailable } from '../dist/person-texts.js';
const fs=createRequire(import.meta.url)('node:fs/promises');

for(const route of ['token','host'])for(const phase of ['publication','occupied destination'])test(`new ${route}-confirmed setup warns plainly if its post-yes probe fails at ${phase}`,async t=>{
  let yes=false,probes=0,manifests=0;
  const f=await logFixture(t,{personLanguage:route==='host'?'en':undefined,elicitation:route==='host'?async()=>yes?{action:'accept',content:{confirm:true}}:{action:'decline'}:undefined});
  const init=f.init,location=f.root,run=request=>f.call('init_workspace_sek',request);
  const original=fs.link;
  fs.link=async(from,to)=>{
    if(await fs.realpath(dirname(String(to)))!==join(location,'_system') || phase==='occupied destination' && from!==to)return original(from,to);
    assert.equal(yes,true,'No transient capability write before her yes');
    assert.equal(await fs.realpath(dirname(String(to))),join(location,'_system'));
    if(await destinationMatches(to,join(location,'_system/ps-manifest.json')))manifests++;else probes++;
    throw Object.assign(new Error('Fabricated unavailable hard links'),{code:'ENOTSUP'});
  };syncBuiltinESMExports();
  try{
    const proposal=await run({location});assert.ok(proposal.confirmation?.token);assert.equal(probes,0);assert.equal(manifests,0);
    assert.doesNotMatch(proposal.personTexts?.sv??'',/studiemapp.*skapad/s);
    for(const confirm of [false,true,'fabricated-invalid']){
      assert.equal((await run({location,confirm})).ok,false);assert.equal(probes,0);assert.equal(manifests,0);
      await assert.rejects(fs.stat(location),{code:'ENOENT'});
    }
    const fresh=await run({location});yes=true;
    const reply=await run(route==='token'?{location,confirm:fresh.confirmation.token}:{location});
    assert.equal(reply.ok,true);assert.equal(reply.alreadyInitialised,false);assert.equal(probes,1);
    if(phase==='publication'){
      assert.equal(manifests,1,'The optional manifest is a separate post-yes publication attempt');
      assert.equal(reply.metadataWarning,'METHOD_MANIFEST_UNAVAILABLE');
      assert.equal(reply.created.includes('_system/ps-manifest.json'),false);
      assert.ok(reply.personTexts.sv.includes(newTextSavingUnavailable.sv));
      assert.ok(reply.personTexts.en.includes(newTextSavingUnavailable.en));
      assert.match(reply.personTexts.sv,/studiemapp.*skapad.*läsas.*nya texter.*annan mapp/s);
      assert.match(reply.personTexts.en,/study folder.*created.*read.*new texts.*another folder/s);
    }else{
      assert.equal(manifests,0);
      assert.equal(reply.metadataWarning,undefined);
      assert.equal(reply.created.includes('_system/ps-manifest.json'),true);
    }
    const warning=phase==='publication'?newTextSavingUnavailable:newTextSavingUnchecked;
    for(const language of ['sv','en']) assert.equal(reply.personTexts[language],`${warning[language]} ${reply.practiceCourse.personTexts[language]}`);
    assert.equal(reply.personView.firstSentence,'/personTexts');
    assert.equal(reply.message,reply.personTexts[route==='host'?'en':'sv']);
    assert.equal((await init.describe(location)).ok,true);
    const system=await fs.readdir(join(location,'_system'));assert.equal(system.some(name=>name.startsWith('.')),false);
    await fs.writeFile(join(location,'Eget material/Fabricated.txt'),'Fabricated readable bytes.\n');
    const reads=new WorkspaceRead('fabricated',async()=>({path:location,ref:reply.workspace.ref}));
    assert.equal((await reads.read({ref:workspaceReadRef('Eget material/Fabricated.txt')})).content,'Fabricated readable bytes.\n');
    assert.equal((await run({location})).alreadyInitialised,true);assert.equal(probes,1,'Read-only recognition adds no new probe');assert.equal(manifests,phase==='publication'?2:0,'A missing manifest is retried without repeating the capability probe');
  }finally{fs.link=original;syncBuiltinESMExports();}
});

test('a successful post-yes capability probe leaves no scratch entry and never changes confirmation authority',async t=>{
  const f=await logFixture(t),location=f.root,run=request=>f.call('init_workspace_sek',request);
  const asked=await run({location}),reply=await run({location,confirm:asked.confirmation.token});
  assert.equal(reply.ok,true);assert.equal(reply.confirmedBy,'token');
  assert.equal(reply.practiceCourse.state,'added');assert.deepEqual(reply.personTexts,reply.practiceCourse.personTexts);
  assert.equal((await fs.readdir(join(location,'_system'))).some(name=>name.startsWith('.')),false);
  const other=join(f.allowed,'other-study'),replay=await run({location:other,confirm:asked.confirmation.token});
  assert.equal(replay.ok,false);assert.equal(replay.code,'CONFIRMATION_INVALID');await assert.rejects(fs.stat(other),{code:'ENOENT'});
});
