import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { setupStdio } from './setup-stdio-fixture.mjs';

const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

for(const language of ['sv','en'])test(`real stdio start explains connecting a folder in plain ${language}`,async t=>{
  const f=await setupStdio(t),peer=await f.connect(language),start=await peer.call('sekundanten_start');
  assert.equal(start.folder.binding,'unbound');
  assert.equal(peer.client.getServerVersion().version, version);
  assert.equal(start.say[1], `Version ${version}.`);
  assert.doesNotMatch(start.say.join(' '),/init_workspace_sek/);
  assert.match(start.say[2],language==='sv'?/mapp.*var.*finns/i:/folder.*where.*is/i);
  assert.match(start.instructions,/init_workspace_sek/);
  assert.equal((await peer.client.listTools()).tools.some(tool=>tool.name==='init_workspace_sek'),true);
});
