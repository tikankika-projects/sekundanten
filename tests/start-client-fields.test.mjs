import assert from 'node:assert/strict';
import { test } from 'node:test';
import Ajv from 'ajv';
import { credentialEnvironment } from './helpers.mjs';
import { setupStdio } from './setup-stdio-fixture.mjs';

test('real stdio client start carries the describe workspace ref and storage wording before setup, after setup and on reconnect', async t => {
  const f = await setupStdio(t);
  const shell = await f.connect('sv', { route: 'shell', env: await credentialEnvironment(t) });
  const schema = (await f.client.listTools()).tools.find(tool => tool.name === 'sekundanten_start').outputSchema;
  const validate = new Ajv().compile(schema);
  const check = async (peer, expected) => {
    const description = await shell.call('describe_workspace_sek');
    const start = await peer.call('sekundanten_start');
    assert.equal(start.workspaceRef, expected);
    assert.equal(start.workspaceRef, description.workspace);
    assert.deepEqual(start.dataLocationText, description.dataLocationText);
    assert.equal(validate(start), true, JSON.stringify(validate.errors));
    const shellStart = await shell.call('sekundanten_start');
    for (const field of ['workspaceRef', 'dataLocationText']) assert.equal(Object.hasOwn(shellStart, field), false);
  };
  await check(f, null);
  const made = await f.initialise();
  await check(f, made.workspace.ref);
  await f.client.close();
  await check(await f.connect('en'), made.workspace.ref);
});
