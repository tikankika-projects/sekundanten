import { testTime } from './time.mjs';
import { pathToFileURL } from 'node:url';
import { protectCredential } from '../tools/fixture-credential.mjs';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, cp, link, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js';
import { readSchemaArtefact } from './contract-processes/declaration-schema.mjs';
import { schemaRestricts } from './contract-processes/declared-actions.mjs';
import { nova } from './nova-reader-fixture.mjs';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { initConfig } from '../dist/init-workspace.js';
import { initWorkspace } from '../vendor/init-basis/basis.mjs';
import { publicationName } from '../dist/publication-temporary.js';
import { workspaceReadRef } from '../dist/workspace-read.js';
import { rows as readRows, cleanupAfterTest, methodReply, methodTools, chosenRootFixture, snapshotWithoutCallLog, temporaryDirectory } from './helpers.mjs';
import { sessionRefusal, setupTools, call, credentialBytes, provision, connect, refusedLaunch } from './consumer-route-fixture.mjs';

for (const preset of [true, false]) test(`a root chosen by a second client process stops the running shell before reads or saves (preset: ${preset})`, { timeout: testTime(process.platform === 'win32' ? 120_000 : 20_000) }, async t => {
  const f = await provision(t, true, await chosenRootFixture(t, 'shell-later'));
  if (!preset) {
    await writeFile(join(f.state, 'allowed-root'), f.allowed);
    const at = f.args.indexOf('--workspace-parent'); f.args.splice(at, 2);
  }
  const { client: shell } = await connect(t, f, ['--route', 'shell']);
  assert.equal((await call(shell, 'describe_workspace_sek')).route, 'shell');
  const { client } = await connect(t, f);
  const proposed = await call(client, 'init_workspace_sek', { root: f.parent });
  assert.equal(proposed.code, 'NEEDS_CONFIRMATION');
  const chosen = await call(client, 'init_workspace_sek', { root: f.parent, confirm: proposed.confirmation.token });
  assert.equal(chosen.ok, true); assert.equal(chosen.rootChosen, true);
  assert.equal(await readFile(join(f.state, 'allowed-root'), 'utf8'), f.parent);
  const before = await snapshotWithoutCallLog(f.location);
  for (const [name, args] of [
    ['describe_workspace_sek', {}],
    ['workspace_tree_sek', { scope: 'scope:workspace', depth: 3 }],
    ['own_work_create', { operationId: randomUUID(), title: 'Fabricated refused save', text: 'Must never be saved.\n' }],
  ]) {
    const reply = await shell.callTool({ name, arguments: args });
    assert.equal(reply.isError, true, name);
    assert.equal(reply.structuredContent.code, 'SHELL_CREDENTIAL_INVALID');
    assert.equal(reply.structuredContent.effect, 'none');
    assert.equal(reply.structuredContent.message, sessionRefusal);
    assert.equal(reply.structuredContent.personView.firstSentence, '/message');
    assert.equal(JSON.stringify(reply).includes(f.credential), false);
  }
  await shell.close();
  assert.deepEqual(await snapshotWithoutCallLog(f.location), before);
});

for (const defect of ['removed', 'replaced', 'rewritten', 'hardlink', ...(process.platform === 'win32' ? [] : ['permissions'])]) {
  test(`running shell refuses every call after credential ${defect}, without saving`, async t => {
    const f = await provision(t), { client } = await connect(t, f, ['--route', 'shell']);
    assert.equal((await call(client, 'describe_workspace_sek')).route, 'shell');
    const before = await snapshotWithoutCallLog(f.location);
    if (defect === 'removed') await rm(f.credential);
    if (defect === 'replaced') {
      const replacement = join(f.parent, 'replacement');
      await writeFile(replacement, await readFile(f.credential), { mode: 0o600 });
      await protectCredential(replacement);
      await rename(replacement, f.credential);
    }
    if (defect === 'rewritten') await writeFile(f.credential, Buffer.alloc(32, 120));
    if (defect === 'hardlink') await link(f.credential, join(f.parent, 'linked'));
    if (defect === 'permissions') await chmod(f.credential, 0o644);
    for (const [name, args] of [
      ['describe_workspace_sek', {}], ['support_discover', {}],
      ['support_prepare', { id: 'foundation', releaseIdentity: 'a'.repeat(64) }],
      ['method_read_sek', { id: 'foundation', releaseIdentity: 'a'.repeat(64) }],
      ['workspace_tree_sek', { scope: 'scope:workspace' }],
      ['own_work_create', { operationId: randomUUID(), title: 'Fabricated invalid credential', text: 'Must never be saved.\n' }],
    ]) {
      const reply = await client.callTool({ name, arguments: args });
      assert.equal(reply.isError, true, name);
      const data = methodTools.includes(name) ? methodReply(reply) : reply.structuredContent;
      assert.deepEqual(data, { ok: false, code: 'SHELL_CREDENTIAL_INVALID',
        message: sessionRefusal, effect: 'none',
        personView: { textFields: ['/message'], firstSentence: '/message', initialView: 'generic' } });
      assert.equal(JSON.stringify(reply).includes(f.credential), false);
    }
    await client.close();
    assert.deepEqual(await snapshotWithoutCallLog(f.location), before);
  });
}

test('credential invalidity stays latched after a transient read fault with the credential unchanged',async t=>{
  const f=await provision(t),flag=join(f.parent,'credential-read-fault'),probe=join(f.parent,'credential-read-probe.mjs');
  await writeFile(probe,`
    import fs from 'node:fs/promises';
    import { existsSync } from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const original=fs.open;
    fs.open=async function(path,...args){
      if(String(path)===${JSON.stringify(f.credential)}&&existsSync(${JSON.stringify(flag)}))throw Object.assign(Error('Fabricated transient read fault'),{code:'EACCES'});
      return original.call(this,path,...args);
    };
    syncBuiltinESMExports();
  `);
  f.args.unshift('--import',pathToFileURL(probe).href);
  const {client}=await connect(t,f,['--route','shell']);
  assert.equal((await call(client,'describe_workspace_sek')).route,'shell');
  const credential=await readFile(f.credential),before=await snapshotWithoutCallLog(f.location);
  await writeFile(flag,'Fabricated transient fault');
  assert.equal((await call(client,'describe_workspace_sek')).code,'SHELL_CREDENTIAL_INVALID');
  await rm(flag);
  for(const [name,args] of [['describe_workspace_sek',{}],['own_work_create',{operationId:randomUUID(),title:'Fabricated forbidden write',text:'Must remain unsaved.\n'}]]){
    const reply=await call(client,name,args);assert.equal(reply.code,'SHELL_CREDENTIAL_INVALID');assert.equal(reply.effect,'none');
  }
  assert.deepEqual(await readFile(f.credential),credential);assert.deepEqual(await snapshotWithoutCallLog(f.location),before);
  const fresh=await connect(t,f,['--route','shell']);assert.equal((await call(fresh.client,'describe_workspace_sek')).route,'shell');
});

test('Windows shell checks the ACL once before MCP, with no PowerShell on later calls', { skip: process.platform !== 'win32' }, async t => {
  const f = await provision(t), probe = join(f.parent, 'acl-probe.mjs'), count = join(f.parent, 'acl-count');
  // Observe the real child process without replacing the ACL check or its result.
  await writeFile(probe, `
    import children from 'node:child_process';
    import { appendFileSync } from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const original = children.execFile;
    children.execFile = function (file, ...args) {
      if (file === 'powershell.exe') appendFileSync(process.env.SEK_TEST_ACL_COUNT, 'check\\n');
      return original.call(this, file, ...args);
    };
    syncBuiltinESMExports();
  `);
  f.args.unshift('--import', pathToFileURL(probe).href); f.env.SEK_TEST_ACL_COUNT = count;
  const { client } = await connect(t, f, ['--route', 'shell']);
  assert.equal(await readFile(count, 'utf8'), 'check\n');
  for (let i = 0; i < 3; i++) {
    assert.equal((await call(client, 'describe_workspace_sek')).route, 'shell');
    assert.equal((await call(client, 'workspace_tree_sek', { scope: 'scope:workspace' })).ok, true);
  }
  assert.equal(await readFile(count, 'utf8'), 'check\n');
});

for (const defect of ['absent', 'missing', 'short', 'newline-short', 'too-large', 'directory', 'symlink', 'ancestor-link', 'hardlink', 'package', 'visible', 'remembered-root', 'state', 'relative-file', ...(process.platform === 'win32' ? ['inherited-acl', 'extra-allow-rule', 'wrong-owner'] : ['permissions', 'group-read'])]) {
  test(`shell credential refuses ${defect} before MCP with fixed bilingual text`, { timeout: testTime(process.platform === 'win32' ? 120_000 : 30_000) }, async t => {
    const f = await provision(t);
    if (defect === 'absent') delete f.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE;
    if (defect === 'missing') f.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE += '-absent';
    if (defect === 'short' || defect === 'newline-short') await writeFile(f.credential, 'SECRET_SENTINEL'.padEnd(31, 'x') + (defect === 'newline-short' ? '\n' : ''));
    if (defect === 'too-large') await writeFile(f.credential, Buffer.alloc(4097, 120));
    if (defect === 'directory') f.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE = f.parent;
    if (defect === 'symlink') {
      const alias = join(f.parent, 'alias');
      try { await symlink(f.credential, alias); }
      catch (error) {
        if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
        t.skip('Windows file symlink privilege is unavailable (EPERM); enable Developer Mode or the required privilege');
        return;
      }
      f.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE = alias;
    }
    if (defect === 'ancestor-link') {
      const alias = join(f.parent, 'alias');
      try { await symlink(f.parent, alias, 'junction'); }
      catch (error) {
        if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
        t.skip('Windows symlink privilege is unavailable (EPERM); enable Developer Mode or the required privilege');
        return;
      }
      f.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE = join(alias, 'credential');
    }
    if (defect === 'hardlink') await link(f.credential, join(f.parent, 'linked'));
    if (defect === 'permissions') await chmod(f.credential, 0o644);
    if (defect === 'group-read') await chmod(f.credential, 0o640);
    if (defect === 'inherited-acl') await promisify(execFile)('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `
      $ErrorActionPreference = 'Stop'
      $acl = [System.IO.File]::GetAccessControl($env:SEKUNDANTEN_SHELL_CREDENTIAL_FILE)
      $acl.SetAccessRuleProtection($false, $true)
      [System.IO.File]::SetAccessControl($env:SEKUNDANTEN_SHELL_CREDENTIAL_FILE, $acl)
    `], { env: f.env, timeout: testTime(30000), windowsHide: true });
    if (defect === 'extra-allow-rule' || defect === 'wrong-owner') {
      try {
        await promisify(execFile)('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `
          $ErrorActionPreference = 'Stop'
          $acl = [System.IO.File]::GetAccessControl($env:SEKUNDANTEN_SHELL_CREDENTIAL_FILE)
          if ('${defect}' -eq 'extra-allow-rule') {
            $sid = New-Object System.Security.Principal.SecurityIdentifier('S-1-1-0')
            $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'Read', 'Allow')))
          } else {
            $sid = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-544')
            $acl.SetOwner($sid)
          }
          try { [System.IO.File]::SetAccessControl($env:SEKUNDANTEN_SHELL_CREDENTIAL_FILE, $acl) }
          catch {
            $cause = $_.Exception
            while ($null -ne $cause.InnerException) { $cause = $cause.InnerException }
            if ('${defect}' -eq 'wrong-owner' -and ($cause -is [System.UnauthorizedAccessException] -or
                $cause -is [System.Security.AccessControl.PrivilegeNotHeldException] -or $cause -is [System.Security.SecurityException] -or
                ($cause -is [System.InvalidOperationException] -and
                 $cause.Message -match '^The security identifier is not allowed to be the owner of this object\\.?$'))) { exit 77 }
            throw
          }
          $changed = [System.IO.File]::GetAccessControl($env:SEKUNDANTEN_SHELL_CREDENTIAL_FILE)
          if (-not $changed.AreAccessRulesProtected) { throw 'Fabricated credential protection was lost' }
          if ('${defect}' -eq 'wrong-owner' -and $changed.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -ne $sid.Value) {
            throw 'Fabricated credential owner was not changed'
          }
          if ('${defect}' -eq 'extra-allow-rule') {
            $found = $false
            foreach ($rule in $changed.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {
              if ($rule.IdentityReference.Value -eq $sid.Value -and $rule.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow) { $found = $true }
            }
            if (-not $found) { throw 'Fabricated credential extra allow rule was not added' }
          }
        `], { env: f.env, timeout: testTime(30000), windowsHide: true });
      } catch (error) {
        if (defect !== 'wrong-owner' || error.code !== 77) throw error;
        t.diagnostic('Windows refused to set the credential owner to Administrators; the wrong-owner refusal was not exercised.');
        t.skip('Windows refused the wrong-owner fixture mutation');
        return;
      }
    }
    if (defect === 'package' || defect === 'visible') {
      let directory = f.allowed;
      if (defect === 'package') {
        directory = await mkdtemp(join(f.parent, 'package-'));
        cleanupAfterTest(t, () => rm(directory, { recursive: true, force: true }));
        // Credential admission precedes loading the method bundle or workspace layout.
        await cp(resolve('dist'), join(directory, 'dist'), { recursive: true });
        await cp(resolve('package.json'), join(directory, 'package.json'));
        await symlink(resolve('node_modules'), join(directory, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
        f.args[0] = join(directory, 'dist/index.js');
      }
      const file = join(directory, 'credential');
      await writeFile(file, credentialBytes(), { mode: 0o600 }); cleanupAfterTest(t, () => rm(file, { force: true })); f.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE = file;
    }
    if (defect === 'remembered-root') {
      await writeFile(join(f.state, 'allowed-root'), f.allowed);
      const file = join(f.allowed, 'credential'); await writeFile(file, credentialBytes(), { mode: 0o600 }); f.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE = file;
      const at = f.args.indexOf('--workspace-parent'); f.args.splice(at, 2);
    }
    if (defect === 'state') {
      const file = join(f.state, 'credential'); await writeFile(file, credentialBytes(), { mode: 0o600 }); f.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE = file;
    }
    if (defect === 'relative-file') f.env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE = 'fabricated-relative-credential-file';
    const stderr = await refusedLaunch(t, f);
    assert.match(stderr, /SHELL_CREDENTIAL_INVALID/); assert.match(stderr, /Shellanslutningen/); assert.match(stderr, /The shell route/);
    assert.match(stderr, /No connection or tool inventory was opened/);
  });
}

for (const ending of ['', '\n', '\r\n']) test(`32 credential bytes excluding trailing ${JSON.stringify(ending)} serve shell`, async t => {
  const f = await provision(t, false); await writeFile(f.credential, Buffer.concat([credentialBytes(), Buffer.from(ending)]));
  const { client } = await connect(t, f, ['--route', 'shell']);
  assert.equal((await call(client, 'describe_workspace_sek')).route, 'shell');
});

for (const extra of [['--route', 'ai'], ['--route', 'teacher'], ['--route', ''], ['--connection-mode', 'unknown']]) {
  test(`invalid launch selector is refused: ${extra.join(' ')}`, async t => {
    assert.match(await refusedLaunch(t, await provision(t, false), extra), /INCOMPATIBLE_OPTIONS/);
  });
}

for (const [name, expected] of [
  [' 42 My_CLIENT / v2---', 'my-client-v2'], ['ÅÄÖ É 中文', 'unknown-client'],
  ['9--ABC---', 'abc'], ['-'.repeat(70), 'unknown-client'],
  ['A'.repeat(63) + ' / tail', 'a'.repeat(63)], ['B'.repeat(70), 'b'.repeat(64)],
  ['NOVA', 'nova'], ['', 'unknown-client'], ['K_İ_ABC', 'abc'],
]) test(`real stdio clientInfo label: ${JSON.stringify(name)}`, async t => {
  const f = await provision(t);
  const client = new Client({ name, version: '1' }); cleanupAfterTest(t, () => client.close(), 'close');
  await client.connect(new StdioClientTransport({ command: process.execPath, args: f.args, env: f.env, cwd: process.cwd(), stderr: 'pipe' }));
  const saved = await call(client, 'own_work_create', { operationId: randomUUID(), title: 'Fabricated normalisation', text: 'Fixture.\n' });
  assert.deepEqual(saved.receipt?.caller, { route: 'client', client: expected });
  await client.close();
  const rows = await readRows(join(f.location, '_system/logs/events.jsonl'));
  assert.deepEqual(rows.at(-1).caller, { route: 'client', client: expected });
});

test('two real stdio routes refuse cross-route history and retain same-route receipts after restart', { timeout: testTime(300_000) }, async t => {
  const f = await provision(t);
  const connections = {};
  for (const route of ['client', 'shell']) connections[route] = (await connect(t, f, ['--route', route, '--client-label', 'fixture-' + route])).client;
  const histories = [];
  for (const route of ['client', 'shell']) {
    const author = connections[route], stranger = connections[route === 'client' ? 'shell' : 'client'];
    const create = { operationId: randomUUID(), title: 'Fabricated ' + route, text: 'Constructed.\n' };
    const saved = await call(author, 'own_work_create', create);
    const doc = (await call(author, 'own_work_read', { target: saved.target })).document;
    const edit = { target: saved.target, operationId: randomUUID(), expectedRevision: doc.revision,
      changes: { properties: { set: { title: 'Edited ' + route } } } };
    const edited = await call(author, 'own_work_commit', edit);
    const add = { operationId: randomUUID(), under: workspaceReadRef('Osorterat'),
      name: 'fixture-' + route + '.txt', mediaType: 'text/plain', content: Buffer.from('Fixture.\n').toString('base64') };
    const added = await call(author, 'material_add_sek', add);
    const records = [];
    for (const [folder, id] of [['created', create.operationId], ['journal', edit.operationId], ['material', add.operationId]]) {
      const path = join(f.location, '_system/own-work', folder, id + '.json'); records.push([path, await readFile(path)]);
    }
    for (const [tool, args] of [
      ['operation_lookup_sek', { operationId: create.operationId }], ['own_work_create', create],
      ['operation_lookup_sek', { operationId: edit.operationId }], ['own_work_commit', edit],
      ['own_work_operation_read', { target: saved.target, operationId: edit.operationId }],
      ['own_work_operation_recover', { target: saved.target, operationId: edit.operationId }],
      ['operation_lookup_sek', { operationId: add.operationId }], ['material_add_sek', add],
    ]) {
      const reply = await call(stranger, tool, args);
      assert.equal(reply.code, 'NOT_FOUND', route + ' ' + tool); assert.equal(reply.effect, 'none');
      assert.equal(reply.receipt, undefined);
      if (tool.startsWith('own_work_') || tool === 'operation_lookup_sek') assert.match(reply.personTexts.en, /That save cannot be found/);
      if (['operation_lookup_sek', 'own_work_operation_read', 'own_work_operation_recover'].includes(tool)) {
        const unseen = await call(stranger, tool, { ...args, operationId: randomUUID() });
        assert.deepEqual(unseen, reply, 'unseen and foreign-route histories must have identical envelopes: ' + tool);
        assert.equal(JSON.stringify(unseen), JSON.stringify(reply), 'payload bytes: ' + tool);
      }
    }
    for (const [path, bytes] of records) assert.deepEqual(await readFile(path), bytes);
    histories.push({ route, create, saved, edit, edited, add, added });
  }
  for (const client of Object.values(connections)) await client.close();
  for (const history of histories) {
    const { client } = await connect(t, f, ['--route', history.route, '--client-label', 'different-connection']);
    for (const [tool, args, receipt] of [
      ['own_work_create', history.create, history.saved.receipt], ['own_work_commit', history.edit, history.edited.receipt],
      ['material_add_sek', history.add, history.added.receipt],
      ...[[history.create, history.saved], [history.edit, history.edited], [history.add, history.added]].map(([request, reply]) =>
        ['operation_lookup_sek', { operationId: request.operationId }, reply.receipt]),
    ]) assert.deepEqual((await call(client, tool, args)).receipt, receipt);
  }
});

for (const extra of [
  ['--route', 'shell'], ['--mode', 'box'], ['--mode', 'box', '--route', 'shell'],
  ...['', 'Upper', '9first', 'with_space', 'a'.repeat(65), 'é', 'a/b'].map(label => ['--client-label', label]),
  ['--client', 'stdio'],
]) test(`caller label refuses before MCP: ${JSON.stringify(extra)}`, async t => {
  assert.match(await refusedLaunch(t, await provision(t), extra), /INCOMPATIBLE_OPTIONS|START_FAILED/);
});

for (const historical of [undefined, { route: 'ai', client: 'historical-client' }, { route: 'teacher', client: 'historical-shell' }]) {
  test(`real stdio history without current route authority is refused unchanged: ${JSON.stringify(historical)}`, async t => {
    const f = await provision(t), { client: original } = await connect(t, f);
    const creation = { operationId: randomUUID(), title: 'Fabricated older save', text: 'Fixture.\n' };
    const saved = await call(original, 'own_work_create', creation);
    const commit = { target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision, changes: { properties: { set: { title: 'Fabricated later title' } } } };
    await call(original, 'own_work_commit', commit);
    const imported = { operationId: randomUUID(), under: workspaceReadRef('Osorterat'),
      name: 'fabricated-old.txt', mediaType: 'text/plain', content: Buffer.from('Fixture.\n').toString('base64') };
    await call(original, 'material_add_sek', imported); await original.close();
    const records = [];
    for (const [folder, operationId] of [['created', creation.operationId], ['journal', commit.operationId], ['material', imported.operationId]]) {
      const path = join(f.location, '_system/own-work', folder, operationId + '.json'), record = JSON.parse(await readFile(path));
      if (historical) record.caller = historical; else delete record.caller;
      if (record.receipt) { if (historical) record.receipt.caller = historical; else delete record.receipt.caller; }
      const bytes = JSON.stringify(record); await writeFile(path, bytes); records.push([path, bytes]);
    }
    const { client } = await connect(t, f, ['--route', 'shell', '--client-label', 'new-reader']);
    for (const reply of [
      await call(client, 'operation_lookup_sek', { operationId: creation.operationId }),
      await call(client, 'own_work_create', creation),
      await call(client, 'operation_lookup_sek', { operationId: commit.operationId }),
      await call(client, 'own_work_operation_read', { target: saved.target, operationId: commit.operationId }),
      await call(client, 'own_work_commit', commit),
      await call(client, 'operation_lookup_sek', { operationId: imported.operationId }),
      await call(client, 'material_add_sek', imported),
    ]) {
      assert.equal(reply.code, 'NOT_FOUND'); assert.equal(reply.effect, 'none'); assert.equal(reply.receipt, undefined);
    }
    for (const [path, bytes] of records) assert.equal(await readFile(path, 'utf8'), bytes);
  });
}

for (const label of ['a', 'x'.repeat(64), 'free-label-9-']) {
  test(`a supplied valid label wins unchanged: ${label}`, async t => {
    const f = await provision(t), { client } = await connect(t, f, ['--client-label', label], {}, 'SHELL person metadata');
    const saved = await call(client, 'own_work_create', { operationId: randomUUID(), title: 'Fabricated supplied label', text: 'Fixture.\n' });
    assert.deepEqual(saved.receipt.caller, { route: 'client', client: label });
    assert.equal((await client.listTools()).tools.some(tool => tool.name === 'describe_workspace_sek'), false);
  });
}

test('init confirmation points its first sentence at both supplied languages', async t => {
  const f = await provision(t, false), { client } = await connect(t, f, ['--route', 'client']);
  const reply = await call(client, 'init_workspace_sek', { location: f.location });
  assert.equal(reply.code, 'NEEDS_CONFIRMATION');
  assert.equal(typeof reply.personTexts?.sv, 'string');
  assert.equal(typeof reply.personTexts?.en, 'string');
  assert.equal(reply.personView.firstSentence, '/personTexts');
});

test('R12 every offered action uses a real tool schema across routes, modes, scopes, components and documents', async t => {
  const artefact = await readSchemaArtefact('0.0.45');
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  ajv.compile(artefact.schema);
  const mappedOperation = ajv.getSchema(artefact.schema.$id + '#/$defs/mappedOperation');
  for (const mode of ['local', 'box']) for (const route of ['client', 'shell']) {
    const f = await provision(t), { client } = await connect(t, f, ['--route', route, '--mode', mode]);
    const tools = (await client.listTools()).tools, offered = new Map(tools.map(tool => [tool.name, tool]));
    const plainEnums = (node, path) => {
      if (!node || typeof node !== 'object') return;
      assert.equal(Object.hasOwn(node, 'oneOf'), false, `${path}: unsupported oneOf`);
      for (const [key, child] of Object.entries(node)) plainEnums(child, `${path}/${key}`);
    };
    for (const tool of tools) plainEnums(tool.inputSchema, `${mode}/${route}/${tool.name}`);
    const seen = { scope: 0, component: 0, document: 0 }, failures = [];
    const walk = (node, path = '', owner = '') => {
      if (Array.isArray(node)) { node.forEach((value, index) => walk(value, `${path}/${index}`, owner)); return; }
      if (!node || typeof node !== 'object') return;
      for (const [key, value] of Object.entries(node)) {
        if (key === 'inputSchema') continue;
        const location = `${mode}/${route}${path}/${key}`;
        if (key === 'actions' || key === 'operations') {
          assert.ok(Array.isArray(value), location);
          for (const action of value) {
            if (key === 'operations' && !Object.hasOwn(action, 'kind')) {
              assert.equal(mappedOperation(action), true, location);
              assert.ok(offered.has(action.tool), location);
              for (const alias of action.aliases ?? []) assert.ok(offered.has(alias), location);
              continue;
            }
            if (owner) seen[owner]++;
            const where = `${location}/${action.name}`;
            try {
              assert.equal(typeof action.name, 'string', where);
              assert.ok(['read', 'operation', 'lookup', 'replay'].includes(action.kind), where + ' kind');
              assert.ok(typeof action.label === 'string' ? action.label.length : action.label?.sv && action.label?.en, where + ' label');
              const tool = offered.get(action.tool); assert.ok(tool, where + ' tool');
              assert.equal(action.inputSchema?.type, 'object', where + ' inputSchema');
              if (mode === 'box' && (['workspace_tree_sek', 'memos_read_sek', 'ai_requests_read_sek', 'service_course_read_sek'].includes(action.tool)
                || action.tool === 'file_read_sek' && action.args?.ref !== undefined)) {
                assert.equal(action.inputSchema.additionalProperties, false, where + ' closed read');
                const fixed = Object.keys(action.args).sort();
                assert.deepEqual(Object.keys(action.inputSchema.properties).sort(), fixed, where + ' fixed fields');
                assert.deepEqual([...action.inputSchema.required].sort(), fixed, where + ' required fields');
                assert.equal(schemaRestricts(action.inputSchema, tool.inputSchema, '0.0.45'), true, where + ' schema restriction');
                if (nova) assert.equal(nova.restricts(action.inputSchema, tool.inputSchema, '0.0.45'), true, where + ' NOVA restriction');
              } else assert.deepEqual(action.inputSchema, tool.inputSchema, where + ' schema drift');
              plainEnums(action.inputSchema, where);
              for (const alias of action.aliases ?? []) assert.ok(offered.has(alias), where + ' alias');
              for (const fixed of Object.keys(action.args ?? {})) assert.ok(Object.hasOwn(action.inputSchema.properties ?? {}, fixed), where + ' binding');
              if (['lookup', 'replay'].includes(action.kind)) assert.match(action.operationId, /^[0-9a-f-]{36}$/);
            } catch (error) { failures.push(error.message); }
          }
        } else walk(value, `${path}/${key}`, key === 'scopes' ? 'scope' : key === 'components' ? 'component'
          : ['documents', 'items', 'entries'].includes(key) ? 'document' : owner);
      }
    };
    const canInitialise = mode === 'local' && route === 'client';
    const description = !canInitialise ? await call(client, 'describe_workspace_sek') : undefined;
    if (description) walk(description);
    else assert.equal(offered.has('describe_workspace_sek'), false);
    assert.equal(offered.has('init_workspace_sek'), canInitialise);
    if (canInitialise) {
      const initialised = await call(client, 'init_workspace_sek', { location: f.location });
      assert.equal(initialised.ok, true); walk(initialised, '/init');
    }
    walk(await call(client, 'workspace_tree_sek'), '/tree');
    if (mode === 'local') {
      const saved = await call(client, 'own_work_create', { operationId: randomUUID(), title: 'Fabricated schema check', text: 'Fabricated text.\n' });
      assert.equal(saved.ok, true);
      walk(await call(client, 'own_work_describe'), '/own-work');
      walk(await call(client, 'own_work_list', { workspaceId: saved.target.workspaceId }), '/list');
      walk(await call(client, 'own_work_read', { target: saved.target }), '/read');
    }
    assert.ok(seen.scope > 0 && seen.document > 0, JSON.stringify({ mode, route, seen }));
    if (mode === 'box') assert.equal(seen.component, (route === 'shell' ? 4 : 3) + description.components.filter(component => component.folder).length,
      'Both box routes declare folder actions, Teori and notes reads; shell also declares the service course');
    else if (route === 'shell') assert.ok(seen.component > 0);
    else assert.equal(seen.component, 0, 'The local client supplies no describe component actions');
    assert.deepEqual(failures, [], `${mode}/${route}: every declared action must be usable`);
  }
});

const readerTools = ['describe_workspace_sek', 'workspace_tree_sek', 'file_read_sek', 'workspace_file_sek',
  'sekundanten_start', 'support_discover', 'support_prepare', 'method_read_sek', 'own_work_describe',
  'own_work_list', 'course_overview', 'own_work_read', 'own_work_operation_read', 'operation_lookup_sek'];
const readerWriters = ['own_work_create', 'course_folder_create', 'own_work_commit', 'own_work_operation_recover', 'material_add_sek'];
test('Reader own-work descriptions offer only reading and historical lookup', async t => {
  const { client } = await connect(t, await provision(t, false), ['--route', 'shell', '--read-only', 'true']);
  const tools = (await client.listTools()).tools;
  for (const name of ['own_work_describe', 'own_work_read', 'own_work_operation_read']) {
    const description = tools.find(tool => tool.name === name).description;
    assert.doesNotMatch(description, /\bsav(?:e|es|ing)\b|\bspara\b|own_work_create|own_work_commit/i, name);
    assert.match(description, /read|lookup/i, name);
  }
});

for (const tool of ['own_work_list', 'own_work_read']) test(`Reader ${tool} reports no editable text or properties`, async t => {
  const f = await provision(t), { client: writer } = await connect(t, f, ['--route', 'shell']);
  const saved = await call(writer, 'own_work_create', { operationId: randomUUID(), title: 'Fabricated capabilities', text: 'Fabricated editable text.\n' });
  assert.equal(saved.ok, true);
  const args = tool === 'own_work_list' ? { workspaceId: saved.target.workspaceId } : { target: saved.target };
  const ordinary = await call(writer, tool, args);
  const documents = reply => tool === 'own_work_list' ? reply.documents : [reply.document];
  assert.ok(documents(ordinary).every(document => document.editable === true));
  if (tool === 'own_work_read') assert.ok(Object.values(ordinary.document.propertyEditable).some(Boolean));
  const { client } = await connect(t, f, ['--route', 'shell', '--read-only', 'true']);
  const reply = await call(client, tool, args);
  assert.equal(reply.ok, true);
  for (const document of documents(reply)) {
    assert.equal(document.editable, false);
    assert.ok(Object.values(document.propertyEditable ?? {}).every(value => value === false));
    assert.ok((document.blocks ?? []).every(block => block.editable === false));
  }
});

for (const language of ['sv', 'en']) for (const readOnly of [true, false]) test(`${readOnly ? 'Reader' : 'ordinary'} start reports a differing recorded structure: ${language}`, async t => {
  const f = await provision(t, false);
  const config = await initConfig(process.cwd(), f.allowed, 'fixture', { stateDir: f.state });
  config.layout.folders = config.layout.folders.map(folder => folder === 'Eget material' ? 'Earlier own material' : folder);
  config.layout.components = config.layout.components.map(component => component.kind === 'own' ? { ...component, folder: 'Earlier own material' } : component);
  const proposal = await initWorkspace(config, { location: f.location });
  assert.equal((await initWorkspace(config, { location: f.location, confirm: proposal.confirmation.token })).ok, true);
  const { client } = await connect(t, f, ['--route', 'shell', '--read-only', String(readOnly)], {
    experimental: { 'nova-ps-extension': { personLanguage: language } },
  });
  const start = await call(client, 'sekundanten_start');
  assert.equal(start.folder.binding, 'bound');
  assert.equal(start.tools.own_work, 'unavailable');
  assert.equal(start.say[2], language === 'en'
    ? `Your folder is connected, but its recorded structure differs from this version. Sekundanten cannot read${readOnly ? '' : ' or save'} your material in that folder.`
    : `Din mapp är ansluten, men dess sparade struktur skiljer sig från den här versionens. Sekundanten kan inte läsa${readOnly ? '' : ' eller spara'} ditt material i den mappen.`);
});

for (const option of ['workspace', 'experiment']) test(`Reader refuses --${option} before credentials or state work`, async t => {
  const root = await temporaryDirectory(t, 'sek-reader-incompatible-');
  const env = { ...process.env, SEKUNDANTEN_STATE_DIR: join(root, 'state') };
  delete env.SEKUNDANTEN_SHELL_CREDENTIAL_FILE;
  const result = spawnSync(process.execPath, ['dist/index.js', '--route', 'shell', '--client-label', 'fixture-reader', '--read-only', 'true',
    `--${option}`, option === 'workspace' ? join(root, 'workspace') : 'reviewing-and-reworking-text'],
  { env, encoding: 'utf8', input: '', timeout: testTime(5000) });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'INCOMPATIBLE_OPTIONS\n');
  assert.deepEqual(await readdir(root), []);
});

for (const bound of [false, true]) test(`read-only Reader keeps exactly the read tools and Teori, bound ${bound}`, async t => {
  const f = await provision(t, bound);
  const { client } = await connect(t, f, ['--route', 'shell', '--read-only', 'true']);
  const tools = (await client.listTools()).tools;
  assert.deepEqual(tools.map(tool => tool.name).sort(), [...readerTools].sort());
  const description = await call(client, 'describe_workspace_sek');
  assert.equal(description.readOnly, true);
  assert.equal(description.mode, 'local');
  assert.equal(description.serviceMode, 'ordinary');
  assert.equal(description.capabilities.includes('material.add'), false);
  assert.equal(description.capabilities.includes('lookup'), bound);
  assert.equal(description.receiptRetention, undefined);
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    assert.equal(Object.hasOwn(node, 'addTarget'), false);
    for (const action of [...node.actions ?? [], ...node.operations ?? []]) {
      assert.equal(readerWriters.includes(action.tool), false);
      assert.ok(tools.some(tool => tool.name === action.tool), action.tool);
    }
    for (const [key, value] of Object.entries(node)) if (key !== 'inputSchema') walk(value);
  };
  walk(description);
  const theory = description.components.find(component => component.label === 'Teori');
  assert.equal(theory.operations[0].tool, 'method_read_sek');
  if (bound) {
    assert.deepEqual(description.callLog.files, ['_system/logs/calls.jsonl', '_system/logs/calls.1.jsonl']);
    const own = await call(client, 'own_work_describe');
    for (const capability of ['create', 'commit', 'operationRecover']) assert.equal(own.capabilities[capability], false);
  }
  assert.match(description.description.en, /saving happens in the AI client/i);
  assert.doesNotMatch(description.dataLocationText.en, /program saves|later save|new saved text/i);
  assert.match(description.dataLocationText.en, /call log.*method-delivery log/);
  const start = await call(client, 'sekundanten_start');
  assert.doesNotMatch(start.say.join(' '), /can save|saved in|before continuing to save/i);
  const prepare = tools.find(tool => tool.name === 'support_prepare');
  assert.doesNotMatch(prepare.description, /Use own_work_create only/);
  assert.match(prepare.description, /saving happens in the AI client/i);
  if (bound) {
    const method = methodReply(await client.callTool({ name: 'method_read_sek', arguments: {
      id: 'entry', releaseIdentity: description.components.find(component => component.id === 'methods').releaseIdentity,
    } }));
    assert.equal(method.ok, true);
    assert.ok((await readRows(join(f.location, '_system/logs/delivery.jsonl'))).length > 0);
    assert.ok((await readRows(join(f.location, '_system/logs/calls.jsonl'))).length > 0);
  }
});

test('read-only Reader refuses every writer as unknown with no document, journal or lock effect', async t => {
  const f = await provision(t), { client: writer } = await connect(t, f, ['--route', 'shell']);
  const saved = await call(writer, 'own_work_create', { operationId: randomUUID(), title: 'Fabricated kept text', text: 'Fabricated content.\n' });
  assert.equal(saved.ok, true);
  const { client } = await connect(t, f, ['--route', 'shell', '--read-only', 'true']);
  const read = await call(client, 'own_work_read', { target: saved.target });
  assert.equal(read.ok, true);
  assert.ok(read.document.content.includes('Fabricated content.'));
  const listed = await call(client, 'own_work_list', { workspaceId: saved.target.workspaceId });
  assert.ok(listed.documents.some(document => document.target.objectId === saved.target.objectId));
  const before = await snapshotWithoutCallLog(f.location);
  for (const [name, args] of [
    ['own_work_create', { operationId: randomUUID(), title: 'Refused creation', text: 'Fixture.\n' }],
    ['course_folder_create', { operationId: randomUUID(), course: 'Fixture', name: 'Refused folder' }],
    ...[{ set: { title: 'Refused title' } }, { unset: ['title'] }].map(properties => ['own_work_commit', {
      target: saved.target, operationId: randomUUID(), expectedRevision: saved.revision, changes: { properties },
    }]),
    ['own_work_operation_recover', { target: saved.target, operationId: randomUUID() }],
    ['material_add_sek', { operationId: randomUUID(), under: workspaceReadRef('Osorterat'), name: 'refused.txt', mediaType: 'text/plain', content: 'Rml4dHVyZS4=' }],
    ...setupTools.map(name => [name, {}]), ['usage_export_sek', {}],
  ]) {
    const reply = await client.callTool({ name, arguments: args });
    assert.equal(reply.isError, true, name);
    assert.match(reply.content[0].text, /not found|unknown tool/i, name);
    assert.deepEqual(await snapshotWithoutCallLog(f.location), before, name);
  }
  const unseen = randomUUID();
  assert.equal((await call(client, 'operation_lookup_sek', { operationId: unseen })).code, 'NOT_FOUND');
  assert.equal((await call(client, 'own_work_operation_read', { target: saved.target, operationId: unseen })).code, 'NOT_FOUND');
});

for (const tool of ['workspace_tree_sek', 'file_read_sek', 'workspace_file_sek', 'own_work_list', 'own_work_read']) for (const readOnly of [true, false]) {
  test(`${readOnly ? 'read-only' : 'ordinary'} ${tool} ${readOnly ? 'preserves' : 'cleans'} a publication pair`, async t => {
    const f = await provision(t), { client: writer } = await connect(t, f, ['--route', 'shell']);
    const saved = await call(writer, 'own_work_create', { operationId: randomUUID(), title: 'Fabricated publication pair', text: 'Fabricated bytes.\n' });
    await writer.close();
    const directory = join(f.location, 'Eget material'), name = (await readdir(directory)).find(name => name.endsWith('.md'));
    const path = join(directory, name), temporary = join(directory, publicationName(name, randomUUID()));
    await link(path, temporary);
    const lock = join(f.location, '_system/own-work/journal/workspace.lock'), beforeLock = await stat(lock);
    const { client } = await connect(t, f, ['--route', 'shell', '--read-only', String(readOnly)]);
    const before = await snapshotWithoutCallLog(f.location);
    const args = tool === 'workspace_tree_sek' ? { under: workspaceReadRef('Eget material') }
      : tool === 'own_work_list' ? { workspaceId: saved.target.workspaceId }
      : tool === 'own_work_read' ? { target: saved.target } : { ref: workspaceReadRef('Eget material/' + name) };
    const reply = await call(client, tool, args);
    if (readOnly && ['file_read_sek', 'workspace_file_sek', 'own_work_read'].includes(tool)) {
      assert.equal(reply.code, 'NOT_FOUND');
      assert.equal(reply.effect, 'none');
    } else {
      assert.equal(reply.ok, true, JSON.stringify(reply));
      const entries = tool === 'own_work_list' ? reply.documents : reply.entries;
      if (readOnly) assert.equal(entries.some(entry => entry.name === name), false);
      else if (tool === 'own_work_list' || tool === 'workspace_tree_sek') assert.ok(entries.some(entry => entry.name === name));
    }
    if (!readOnly) {
      assert.equal((await stat(path)).nlink, 1);
      await assert.rejects(stat(temporary), { code: 'ENOENT' });
      return;
    }
    assert.equal((await stat(path)).nlink, 2);
    assert.equal((await stat(temporary)).nlink, 2);
    const afterLock = await stat(lock);
    for (const field of ['ino', 'size', 'mtimeMs', 'ctimeMs']) assert.equal(afterLock[field], beforeLock[field], field);
    assert.deepEqual(await snapshotWithoutCallLog(f.location), before);
  });
}

for (const tool of ['own_work_operation_read', 'operation_lookup_sek']) test(`Reader ${tool} withholds a publication pair without changing history or its writer lock`, async t => {
  const f = await provision(t), { client: writer } = await connect(t, f, ['--route', 'shell']);
  const saved = await call(writer, 'own_work_create', { operationId: randomUUID(), title: 'Fabricated history pair', text: 'Fabricated bytes.\n' });
  const operationId = randomUUID();
  assert.equal((await call(writer, 'own_work_commit', { target: saved.target, operationId, expectedRevision: saved.revision,
    changes: { properties: { set: { title: 'Fabricated updated title' } } } })).state, 'confirmed');
  await writer.close();
  const path = join(f.location, 'Eget material', saved.name), temporary = join(f.location, 'Eget material', publicationName(saved.name, randomUUID()));
  await link(path, temporary);
  const lock = join(f.location, '_system/own-work/journal/workspace.lock'), beforeLock = await stat(lock);
  const { client } = await connect(t, f, ['--route', 'shell', '--read-only', 'true']);
  const before = await snapshotWithoutCallLog(f.location);
  const args = { operationId, ...(tool === 'own_work_operation_read' ? { target: saved.target } : {}) };
  const reply = await call(client, tool, args);
  assert.equal(reply.code, 'NOT_FOUND', JSON.stringify(reply));
  assert.equal(reply.effect, 'none');
  assert.deepEqual(await snapshotWithoutCallLog(f.location), before);
  const afterLock = await stat(lock);
  for (const field of ['ino', 'size', 'mtimeMs', 'ctimeMs']) assert.equal(afterLock[field], beforeLock[field], field);
  await rm(temporary);
  assert.equal((await call(client, tool, args)).state, 'confirmed');
});

for (const value of ['', 'TRUE', 'yes', '1']) test(`invalid --read-only ${JSON.stringify(value)} refuses strictly`, async t => {
  assert.match(await refusedLaunch(t, await provision(t, false), ['--read-only', value]), /INCOMPATIBLE_OPTIONS/);
});
for (const extra of [['--route', 'client'], ['--route', 'shell', '--mode', 'box']]) {
  test(`read-only refuses incompatible launch ${extra.join(' ')}`, async t => {
    assert.match(await refusedLaunch(t, await provision(t, false), ['--read-only', 'true', ...extra]), /INCOMPATIBLE_OPTIONS/);
  });
}

test('explicit read-only false preserves the ordinary writable shell', async t => {
  const f = await provision(t), { client } = await connect(t, f, ['--route', 'shell', '--read-only', 'false']);
  const tools = (await client.listTools()).tools.map(tool => tool.name);
  for (const name of readerWriters) assert.ok(tools.includes(name), name);
  assert.equal((await call(client, 'describe_workspace_sek')).readOnly, false);
});
