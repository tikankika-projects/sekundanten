import assert from 'node:assert/strict';
import {test} from 'node:test';
import {rm} from 'node:fs/promises';
import {join} from 'node:path';
import {logFixture} from './log-fixture.mjs';

for(const language of ['sv','en'])test(`degraded describe follows announced person language: ${language}`,async t=>{
  const f=await logFixture(t);await f.initialise();f.init.setPersonLanguage(language);
  await rm(join(f.root,'portfolio'),{recursive:true});
  const reply=await f.describe();
  assert.equal(reply.ok,false);assert.equal(reply.effect,'none');assert.equal(reply.language,language);
  assert.match(reply.message,language==='en'?/^The connected folder/:/^Den anslutna mappen/);
});
