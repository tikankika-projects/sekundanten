import {fixtureLanguage} from './platform.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, realpath, mkdir, writeFile, readFile, rm, readdir, lstat, stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join, dirname, basename, win32 as windowsPath} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {win32, posixModes, stateLocation, platformCases, fixtureLink} from './platform.mjs';
const here = dirname(fileURLToPath(import.meta.url));
/** 22 characters of base64url: 16 random bytes. */
const TOKEN = /^[A-Za-z0-9_-]{22}$/;
const vectors = JSON.parse(await readFile(join(here, 'vectors.json')));
/** Root limits for a fixture: no system folders, and everything strictly inside the fixture parent counts as inside a mounted volume. */
const fixtureLimits = parent => ({system:[], volumes:[{base:parent, depth:0}]});
// Node remaps Windows defaults from C:\ to the chosen drive; Python's fixture input stays unchanged.
const fixtureSystemFolder = (path,engine,platform=process.platform) => platform==='win32' && engine==='node'
  ? windowsPath.join('C:\\',windowsPath.relative(windowsPath.parse(path).root,path)) : path;
const substitute = (value, vars) => {
  if (typeof value === 'string') {
    const replaced = value.replace(/\{(\w+)\}/g, (_, k) => vars[k]);
    // Path-valued placeholders use native separators without normalising away invalid dot segments.
    return win32 && /^\{(?:root|source|parent|stateDir|home|other)\}/.test(value) ? replaced.replaceAll('/', '\\') : replaced;
  }
  if (Array.isArray(value)) return value.map(v => substitute(v, vars));
  return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k,v]) => [k,substitute(v,vars)])) : value;
};
// A deep or long fixture is generated from a small descriptor rather than stored in full.
const generate = ({kind, size}) => '{"profession": "fabricated", ' + (kind === 'deep' ? '"nest": ' + '['.repeat(size) + ']'.repeat(size) : '"number": ' + '7'.repeat(size)) + '}';
async function snapshot(root) {
  const entries = [];
  async function walk(dir, prefix = '') {
    for (const name of (await readdir(dir)).sort()) {
      const p = join(dir, name), rel = prefix + name, s = await lstat(p);
      if (s.isSymbolicLink()) entries.push([rel, 'link']);
      else if (s.isDirectory()) {entries.push([rel, 'folder']); await walk(p, rel + '/');}
      else entries.push([rel, (await readFile(p)).toString('base64')]);
    }
  }
  await walk(root); return entries;
}
/** Whether a folder made with an NFD name keeps that name and is reached by its NFC spelling; the probe folder is removed again. */
async function keepsNfdName(parent) {
  const probe = join(parent, 'probe-é');
  await mkdir(probe);
  try {
    const kept = (await readdir(parent)).includes('probe-é');
    const reached = await Promise.all([stat(probe), stat(join(parent, 'probe-é'))]).then(([a,b]) => a.dev === b.dev && a.ino === b.ino, () => false);
    return kept && reached;
  } finally {await rm(probe, {recursive:true});}
}
const posixRoots = new Set(['a chosen root at the whole disk is refused', 'a platform system folder is refused as a chosen root', 'an aliased system folder is refused as a chosen root', 'the temporary folder is refused as a chosen root']);
const hasLinks = vector => Boolean(vector.linkEntry || vector.linkRoot || vector.setup?.some(e => e.linkTo) || vector.steps.some(s => s.action === 'link'));
for (const runtime of ['node', 'python', 'node-python', 'python-node']) for (const vector of vectors.filter(v => !runtime.includes('-') || (v.crossRuntime || ['local confirmed creation and repeat','box creation and repeat'].includes(v.name)))) for (const variant of platformCases(`${runtime}: ${vector.name}`, {links:hasLinks(vector), posixRoot:posixRoots.has(vector.name) || vector.rootLimits !== undefined})) test(variant.name, {skip:variant.skip}, async t => {
  const parent = await mkdtemp(join(await realpath(tmpdir()), 'nova-init-vector-'));
  t.after(() => rm(parent, {recursive:true, force:true}));
  // A vector that needs an NFD folder name runs where the filesystem keeps one and reaches it by its NFC spelling, as APFS does.
  if (vector.needs === 'nfd-name' && !await keepsNfdName(parent)) {t.skip('this filesystem does not keep an NFD folder name that its NFC spelling reaches'); return;}
  if (win32 && vector.missingHome) {t.skip('on Windows an absent profile refuses before a token is offered: see the Windows refusal test'); return;}
  // The state folder, at parent/state unless a vector places it elsewhere under the parent.
  const root = join(parent, vector.rootName ?? 'work'), source = join(parent, 'source.txt'), stateDir = join(parent, vector.stateName ?? 'state');
  // The fixture home, at parent/home unless a vector places it elsewhere under the parent.
  const home = join(parent,vector.home ?? 'home');
  const vars = {root, source, parent, stateDir, home, other: join(parent, 'other'), pointerName: createHash('sha256').update(parent).digest('hex')};
  if (!vector.missingSource) await writeFile(source, 'Fabricated methodology.\n');
  for (const entry of substitute(vector.setup ?? [], vars)) { const p = join(parent, entry.path); await mkdir(dirname(p),{recursive:true}); if (entry.folder) await mkdir(p,{recursive:true}); else if (entry.linkTo) {if (!await fixtureLink(t,join(parent,entry.linkTo),p,variant.junction)) return;} else await writeFile(p, entry.base64 ? Buffer.from(entry.base64,'base64') : entry.generated ? generate(entry.generated) : entry.text); }
  // Ordinary vectors need a real profile for Windows state-location checks, before any snapshot is taken.
  if (!vector.missingHome) await mkdir(home,{recursive:true});
  if (vector.linkEntry) {await mkdir(root);if (!await fixtureLink(t,source,join(root,'foreign-link'),variant.junction)) return;}
  if (vector.linkRoot) {await mkdir(join(parent,'linked')); if (!await fixtureLink(t,join(parent,'linked'),root,variant.junction)) return;}
  const config = {...fixtureLanguage,service:'fixture', version:'1.0.0', extension:'0.0.4', mode:vector.mode ?? 'local', allowedRoot:parent, boxRoot:root,
    marker:'.fixture.json', markers:[{service:'fixture',path:'.fixture.json'},{service:'other',path:'.other.json'},{service:'third',path:'.third.json'}],
    layout:{folders:['library','work','meta'], files:[{path:'library/guide.txt',source}], scopes:[{ref:'scope:root',kind:'workspace'}],
      components:[{id:'library',label:'Metodik',kind:'library',folder:'library',scope:{ref:'scope:root',kind:'workspace'},presentation:['tree']}],...substitute(vector.layoutPatch ?? {},vars)},...substitute(vector.configPatch ?? {},vars)};
  for (const field of vector.omitConfig ?? []) delete config[field];
  let identity, callNumber=0;
  for (const raw of vector.steps) {
    const step = substitute(raw, vars);
    if (step.action === 'write') {if (step.folder) await mkdir(join(root,step.path)); else await writeFile(join(root, step.path),step.text);continue;}
    if (step.action === 'remove') {await rm(join(root,step.path),{recursive:step.folder === true});continue;}
    if (step.action === 'reservation') {
      const file=join(root,'.init-workspace-reservation.json'), record=JSON.parse(await readFile(file));
      Object.assign(record,step.patch??{});
      await writeFile(file,JSON.stringify(step.reverse ? Object.fromEntries(Object.entries(record).reverse()) : record,null,step.spaces ? 2 : undefined)+'\n');continue;
    }
    if (step.action === 'link') {if (!await fixtureLink(t,join(parent,step.linkTo),join(root,step.path),variant.junction)) return;continue;}
    Object.assign(config,step.configPatch??{});
    const before = await snapshot(parent);
    const request = {...(config.mode === 'local' && !vector.noLocation ? {location:vector.outside ? dirname(parent) : root} : {}),...(step.request ?? {})};
    const operation = {operation:step.action ?? 'init', failAfter:step.failAfter, crashAfter:step.crashAfter, askHost:step.askHost, appear:step.appear};
    // A token round trip needs one process: the sequence form asks first, then confirms with the token the first reply carried.
    // askFirst also asks first, so a token exists for this root, then sends the step's own confirmation.
    const {confirm, ...plain} = request;
    const input = step.operations ? {config,operations:step.operations.map(op=>({request,...op}))} : step.token || step.tokenFor || step.askFirst
      ? {config, operations:[{operation:'init', request:step.firstRequest ?? (step.tokenFor ? {...plain, location:step.tokenFor} : plain)}, {...operation, request:step.askFirst ? request : plain, ...(step.askFirst ? {} : {confirmFrom:0})}]}
      : {config, ...(step.omitRequest ? {} : {request}), ...operation};
    input.home=home;
    if (!vector.missingHome) assert.ok((await lstat(home)).isDirectory(),'The fabricated home exists before either engine is called');
    // Test-only root limits, as the home is: by default the fixture parent counts as a mounted volume with no system folders, so
    // roots chosen under it stay allowed; a vector may name its own limits, or null for the platform's own data.
    const limits = vector.rootLimits === undefined ? fixtureLimits(parent) : substitute(vector.rootLimits, vars);
    if (limits !== null) input.rootLimits = limits;
    const engine = runtime.includes('-') ? runtime.split('-')[Math.min(callNumber++,1)] : runtime;
    const result = spawnSync(engine === 'node' ? process.execPath : (process.env.PYTHON312 ?? 'python3.12'),[join(here, engine === 'node' ? '../driver.mjs' : '../driver.py')],{input:JSON.stringify(input),encoding:'utf8',env:{...process.env,...(win32 ? {USERPROFILE:home} : {}),PYTHONDONTWRITEBYTECODE:'1'}});
    if (step.expectExit) {
      assert.equal(result.status,step.expectExit,result.stderr);
      const saved=JSON.parse(await readFile(join(root,'.init-workspace-reservation.json')));identity=saved.workspace;
      const after=await snapshot(parent);
      assert.equal(after.some(([p])=>p==='work/.fixture.json'),step.expect.marker);
      continue;
    }
    assert.equal(result.status,0,result.stderr);
    const output = JSON.parse(result.stdout), e = step.expect;
    if (input.operations && !step.operations) {
      // The first operation offers the token: a request for confirmation, a proposal, or a recognised workspace whose pointer was not written.
      const asked = output.results[0].reply;
      if (asked.ok) assert.equal(asked.pointer,'not-written',JSON.stringify(asked)); else assert.ok(['NEEDS_CONFIRMATION','ROOT_REQUIRED','LOCATION_REQUIRED','PARTIAL'].includes(asked.code),JSON.stringify(asked));
      assert.match(asked.confirmation?.token ?? '',TOKEN);
    }
    const {reply,events} = input.operations ? output.results.at(-1) : output;
    for (const [i,expected] of (step.expectResults??[]).entries()) for(const [key,value] of Object.entries(expected)) assert.deepEqual(output.results[i].reply[key],value,JSON.stringify(output.results[i]));
    if (step.action === 'pointer') {
      for (const field of ['ok','code','relative']) if (Object.hasOwn(e,field)) assert.equal(reply[field],e[field],JSON.stringify(reply));
      assert.equal(JSON.stringify(reply).includes(parent),false);
      if (e.unchanged) assert.deepEqual(await snapshot(parent),before);
      continue;
    }
    assert.equal(reply.contractVersion,'0.0.4');
    if (Object.hasOwn(e,'extension')) assert.equal(reply.extension,e.extension);
    // Every refusal names the workspace it speaks of in its operation's form: init's object {ref, path?}, describe's opaque ref or null.
    if (step.action === 'describe') assert.ok(reply.workspace === null || typeof reply.workspace === 'string',JSON.stringify(reply));
    else {assert.ok(reply.workspace && typeof reply.workspace === 'object',JSON.stringify(reply)); assert.ok(Object.hasOwn(reply.workspace,'ref'));}
    if (Object.hasOwn(e,'workspaceRef')) assert.equal(step.action === 'describe' ? reply.workspace : reply.workspace.ref, e.workspaceRef === 'identity' ? identity : e.workspaceRef, JSON.stringify(reply));
    // Every refusal states its effect: none, unless the call failed after its first write (a fault the step injects, or one the vector
    // names); a success carries none.
    if (reply.ok === false) assert.equal(reply.effect, e.effect ?? (step.failAfter ? 'unknown' : 'none'), JSON.stringify(reply)); else assert.equal(Object.hasOwn(reply,'effect'),false);
    assert.equal(reply.mode,config.mode);
    if (Object.hasOwn(e,'recordedMode')) e.recordedMode === 'absent' ? assert.equal(Object.hasOwn(reply,'recordedMode'),false) : assert.equal(reply.recordedMode,e.recordedMode);
    if (step.action === 'describe') {
      if (e.code) {assert.equal(reply.code,e.code);if(Object.hasOwn(e,'step')) assert.equal(reply.step,e.step);assert.equal(reply.ok,false);assert.equal(reply.legacy,false);assert.equal(JSON.stringify(reply).includes(parent),false);if(e.unchanged) assert.deepEqual(await snapshot(parent),before);continue;}
      if (e.legacy) {const l=config.legacy.find(l=>'legacy:'+l.id===e.ref);assert.equal(reply.legacy,true);assert.equal(reply.workspace,e.ref);assert.deepEqual(reply.scopes,l.scopes);assert.deepEqual(reply.components,l.components ?? []);}
      else {assert.equal(reply.legacy,false);assert.deepEqual(reply.scopes, config.layout.scopes);assert.equal(reply.components[0].folder,'library');}
      assert.equal(JSON.stringify(reply).includes(parent),false);
      if (e.unchanged) assert.deepEqual(await snapshot(parent),before);
      continue;
    }
    if (config.mode === 'local') assert.equal(reply.allowedRoot,e.allowedRoot,JSON.stringify(reply));
    else assert.equal(Object.hasOwn(reply,'allowedRoot'),false,JSON.stringify(reply));
    for (const field of ['rootChosen','proposal']) if (Object.hasOwn(e,field)) assert.deepEqual(reply[field],e[field],JSON.stringify(reply));
    // A root the yes created: one empty real folder of mode 0700 at the remembered path.
    if (e.rootFolder) {
      const made=await lstat(e.rootLine);
      assert.ok(made.isDirectory(),'Missing root folder'); await posixModes(t, () => assert.equal(made.mode & 0o777,0o700)); assert.deepEqual(await readdir(e.rootLine),[]);
    }
    if (Object.hasOwn(e,'rootLine')) {
      const file=join(stateDir,'allowed-root');
      assert.deepEqual(await readFile(file),Buffer.from(e.rootLine,'utf8'));
      await posixModes(t, async () => {
        assert.equal((await lstat(file)).mode & 0o777,0o600);
        assert.equal((await stat(stateDir)).mode & 0o777,0o700);
      });
      if (win32) await stateLocation(file,stateDir);
      assert.deepEqual(await readdir(stateDir),['allowed-root']);
      assert.deepEqual(reply.created,[]); assert.equal(reply.alreadyInitialised,false);
    }
    for (const field of ['ok','code','alreadyInitialised']) if (Object.hasOwn(e,field)) assert.equal(reply[field], e[field], JSON.stringify(reply));
    if (Object.hasOwn(e,'created')) assert.deepEqual(reply.created,e.created);
    for (const field of ['ok','service','version','extension','mode','workspace','created','alreadyInitialised','scopes','contractVersion','legacy']) assert.ok(Object.hasOwn(reply,field),`Missing ${field}`);
    if (e.legacy) {assert.equal(reply.legacy,true);assert.equal(reply.workspace.ref,e.ref);assert.deepEqual(reply.created,[]);assert.deepEqual(reply.scopes,config.legacy.find(l=>'legacy:'+l.id===e.ref).scopes);} else assert.equal(reply.legacy,false,JSON.stringify(reply));
    assert.equal(reply.service,config.service); assert.equal(reply.mode,config.mode);
    assert.ok(Array.isArray(reply.created)); assert.ok(Array.isArray(reply.scopes));
    if (!reply.ok) {assert.ok(reply.code); assert.equal(typeof reply.message,'string');}
    if (['PARTIAL','UNKNOWN'].includes(reply.code)) assert.match(reply.step ?? '',/^(reserved|folders|files:\d+|before-marker|installed|marker|reservation|inspection)$/);
    else assert.equal(Object.hasOwn(reply,'step'),false);
    if (Object.hasOwn(e,'step')) assert.equal(reply.step,e.step);
    if (Object.hasOwn(e,'effect')) assert.equal(reply.effect,e.effect);
    // confirmedBy names how a creation was confirmed; null means the field is absent.
    if (Object.hasOwn(e,'confirmedBy')) e.confirmedBy === null ? assert.equal(Object.hasOwn(reply,'confirmedBy'),false) : assert.equal(reply.confirmedBy,e.confirmedBy);
    // Without a host hook, a request for confirmation always carries a fresh token, and so does a repeat that offers one to remember the workspace; no other reply carries one.
    if (((['NEEDS_CONFIRMATION','ROOT_REQUIRED'].includes(reply.code) || (reply.code === 'LOCATION_REQUIRED' && reply.proposal?.path)) && !step.askHost) || e.offered) {
      assert.match(reply.confirmation?.token ?? '',TOKEN,JSON.stringify(reply));
      if (typeof request.confirm === 'string') assert.notEqual(reply.confirmation.token,request.confirm);
    } else assert.equal(Object.hasOwn(reply,'confirmation'),false,JSON.stringify(reply));
    if (Object.hasOwn(e,'asked')) assert.deepEqual(events.filter(v=>v.startsWith('ask:')),e.asked ? ['ask:'+(request.root ?? root)] : []);
    // The purpose the host was asked for: 'remember' on a repeat; a creation asks without one. null means none was given.
    if (Object.hasOwn(e,'purpose')) assert.deepEqual(events.filter(v=>v.startsWith('purpose:')),e.purpose ? ['purpose:'+e.purpose] : []);
    // The pointer field appears only on a success in local mode with a state directory, never for a legacy form; null means absent.
    if (!(reply.ok && config.mode === 'local' && config.stateDir !== undefined && !reply.legacy && !reply.rootChosen)) assert.equal(Object.hasOwn(reply,'pointer'),false,JSON.stringify(reply));
    if (Object.hasOwn(e,'pointerReply')) e.pointerReply === null ? assert.equal(Object.hasOwn(reply,'pointer'),false) : assert.equal(reply.pointer,e.pointerReply,JSON.stringify(reply));
    if (Object.hasOwn(e,'pointer')) {
      const file = join(stateDir,vars.pointerName), found = await lstat(file).catch(()=>null);
      if (e.pointer === false) assert.equal(found,null); else {
        assert.ok(found?.isFile(),'Missing pointer'); assert.deepEqual(await readFile(file),Buffer.from(e.pointer,'utf8'));
        await posixModes(t, async () => {assert.equal(found.mode & 0o777,0o600); assert.equal((await stat(stateDir)).mode & 0o777,0o700);});
        if (win32) await stateLocation(file,stateDir);
      }
    }
    for (const k of e.kept ?? []) assert.equal(await readFile(join(parent,k.path),'utf8'),k.text);
    // Folders the call made: each a real folder, never a link, with the named mode.
    for (const f of e.folders ?? []) {const s=await lstat(join(parent,f.path)); assert.ok(s.isDirectory(),f.path); await posixModes(t, () => assert.equal('0'+(s.mode & 0o777).toString(8),f.mode,f.path));}
    if (config.mode === 'box') assert.equal(JSON.stringify(reply).includes(parent),false);
    if (reply.rootChosen) assert.equal(Object.hasOwn(reply,'pointer'),false);
    if (e.path === true) assert.equal(reply.workspace.path,root);
    if (e.path === false) assert.equal(Object.hasOwn(reply.workspace,'path'),false);
    if (e.sameIdentity) assert.equal(reply.workspace.ref,identity);
    if (e.pairIdentity) {
      const reservation=JSON.parse(await readFile(join(root,'.init-workspace-reservation.json'))), marker=JSON.parse(await readFile(join(root,'.fixture.json')));
      for (const key of ['workspace','createdAt','version','extension','mode']) assert.equal(marker[key],reservation[key],key);
      assert.equal(reply.workspace.ref,reservation.workspace);
    }
    identity ??= reply.workspace.ref;
    const after = await snapshot(parent);
    if (e.unchanged) assert.deepEqual(after,before);
    for (const [key,path] of [['marker','work/.fixture.json'],['reservation','work/.init-workspace-reservation.json']]) if (Object.hasOwn(e,key)) assert.equal(after.some(([p])=>p===path),e[key]);
    if (e.markerLast) {
      assert.equal(events.at(-1),'marker');
      const marker = JSON.parse(await readFile(join(root,'.fixture.json')));
      for (const field of ['service','version','extension','mode','workspace','createdAt','layout']) assert.ok(Object.hasOwn(marker,field),field);
      assert.equal(marker.extension,config.extension);
      assert.equal(reply.recordedMode,config.mode);
      assert.deepEqual(marker.layout.folders,config.layout.folders);
      assert.deepEqual(marker.layout.files.map(f=>f.path),['library/guide.txt']);
      assert.equal((await readFile(join(root,'library/guide.txt'),'utf8')),'Fabricated methodology.\n');
    }
  }
});
for (const mode of ['local','box']) test(`node and python write identical reservation, marker and pointer bytes: ${mode}`, async t => {
  const written = [], pointers = [], remembered = [];
  for (const engine of ['node','python']) {
    const parent = await mkdtemp(join(await realpath(tmpdir()), 'nova-init-bytes-'));
    t.after(() => rm(parent, {recursive:true, force:true}));
    const root = join(parent, 'work'), source = join(parent, 'source.txt');
    await writeFile(source, 'Fabricated methodology.\n');
    const stateDir = join(parent, 'state');
    const config = {...fixtureLanguage,service:'fixture', version:'1.0.0', extension:'0.0.4', mode, allowedRoot:parent, boxRoot:root, stateDir,
      marker:'.fixture.json', markers:[{service:'fixture',path:'.fixture.json'},{service:'other',path:'.other.json'}],
      layout:{folders:['library','work'], files:[{path:'library/guide.txt',source}], scopes:[{ref:'scope:root',kind:'workspace'}],
        components:[{id:'library',label:'Metodik och läromedel',kind:'library',folder:'library',scope:{ref:'scope:root',kind:'workspace'},presentation:['tree']}]}};
    // Local mode confirms with the token the first reply issued, in the same process.
    const input = mode === 'local' ? {config, operations:[{operation:'init', request:{location:root}}, {operation:'init', request:{location:root}, confirmFrom:0}]} : {config, request:{}, operation:'init'};
    const result = spawnSync(engine === 'node' ? process.execPath : (process.env.PYTHON312 ?? 'python3.12'),[join(here, engine === 'node' ? '../driver.mjs' : '../driver.py')],{input:JSON.stringify(input),encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal((output.results?.at(-1) ?? output).reply.ok, true, result.stdout);
    written.push(await Promise.all(['.init-workspace-reservation.json','.fixture.json'].map(f => readFile(join(root, f)))));
    // The pointer is named by the digest of the allowed root's real path; box mode writes none.
    const pointer = join(stateDir, createHash('sha256').update(parent).digest('hex'));
    if (mode === 'box') {assert.equal(await lstat(stateDir).catch(() => null), null); continue;}
    // The pointer is the only entry, with no temporary file left beside it.
    assert.deepEqual(await readdir(stateDir), [basename(pointer)]);
    if (win32) await stateLocation(pointer,stateDir);
    pointers.push({bytes:await readFile(pointer), file:(await lstat(pointer)).mode & 0o777, folder:(await lstat(stateDir)).mode & 0o777});
    // A repeat writes a missing pointer only with the token it offered, in the same process, and writes the same bytes.
    await rm(pointer);
    const again = spawnSync(engine === 'node' ? process.execPath : (process.env.PYTHON312 ?? 'python3.12'),[join(here, engine === 'node' ? '../driver.mjs' : '../driver.py')],
      {input:JSON.stringify({config, operations:[{operation:'init', request:{location:root}}, {operation:'init', request:{location:root}, confirmFrom:0}]}),encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
    assert.equal(again.status, 0, again.stderr);
    assert.deepEqual(JSON.parse(again.stdout).results.map(r => r.reply.pointer), ['not-written','written'], again.stdout);
    assert.deepEqual(await readdir(stateDir), [basename(pointer)]);
    if (win32) await stateLocation(pointer,stateDir);
    remembered.push({bytes:await readFile(pointer), file:(await lstat(pointer)).mode & 0o777, folder:(await lstat(stateDir)).mode & 0o777});
  }
  if (mode === 'local') {
    await posixModes(t, () => {
      assert.deepEqual(pointers[0], {bytes:Buffer.from('work','utf8'), file:0o600, folder:0o700});
      assert.deepEqual(pointers[1], pointers[0]);
      assert.deepEqual(remembered, [pointers[0], pointers[0]]);
    });
    if (win32) for (const item of [...pointers,...remembered]) assert.deepEqual(item.bytes,Buffer.from('work','utf8'));
  }
  // The identity and the creation time belong to each run; every other byte must agree.
  const [node, python] = written, ours = JSON.parse(node[0]), theirs = JSON.parse(python[0]);
  for (const [i, bytes] of python.entries()) assert.deepEqual(Buffer.from(bytes.toString('utf8').replace(theirs.workspace, ours.workspace).replace(theirs.createdAt, ours.createdAt)), node[i]);
});
// A used token, and a token bound to another configuration object, never create: one process, with the tree emptied in between.
const singleUse = {
  node: `const b=await import(process.argv[1]); const {rm}=await import('node:fs/promises'); const [config,root]=JSON.parse(process.argv[2]); const codes=[];
const asked=await b.initWorkspace(config,{location:root}); codes.push(asked.code);
codes.push((await b.initWorkspace(config,{location:root,confirm:asked.confirmation.token})).confirmedBy);
await rm(root,{recursive:true}); codes.push((await b.initWorkspace(config,{location:root,confirm:asked.confirmation.token})).code);
const again=await b.initWorkspace(config,{location:root}); codes.push((await b.initWorkspace(structuredClone(config),{location:root,confirm:again.confirmation.token})).code);
process.stdout.write(JSON.stringify(codes));`,
  python: `import copy, json, shutil, sys
sys.path.insert(0, sys.argv[1])
from basis import init_workspace
config, root = json.loads(sys.argv[2])
asked = init_workspace(config, {'location': root})
codes = [asked['code'], init_workspace(config, {'location': root, 'confirm': asked['confirmation']['token']}).get('confirmedBy')]
shutil.rmtree(root)
codes.append(init_workspace(config, {'location': root, 'confirm': asked['confirmation']['token']})['code'])
again = init_workspace(config, {'location': root})
codes.append(init_workspace(copy.deepcopy(config), {'location': root, 'confirm': again['confirmation']['token']})['code'])
print(json.dumps(codes), end='')`,
};
for (const engine of ['node','python']) test(`${engine}: a token is single use and bound to its configuration`, async t => {
  const parent = await mkdtemp(join(await realpath(tmpdir()), 'nova-init-token-'));
  t.after(() => rm(parent, {recursive:true, force:true}));
  const root = join(parent, 'work'), source = join(parent, 'source.txt');
  await writeFile(source, 'Fabricated methodology.\n');
  const config = {...fixtureLanguage,service:'fixture', version:'1.0.0', extension:'0.0.4', mode:'local', allowedRoot:parent, marker:'.fixture.json', markers:[{service:'fixture',path:'.fixture.json'}],
    layout:{folders:['library'], files:[{path:'library/guide.txt',source}], scopes:[{ref:'scope:root',kind:'workspace'}], components:[]}};
  const result = engine === 'node'
    ? spawnSync(process.execPath,['--input-type=module','-e',singleUse.node,pathToFileURL(join(here,'../basis.mjs')).href,JSON.stringify([config,root])],{encoding:'utf8'})
    : spawnSync(process.env.PYTHON312 ?? 'python3.12',['-c',singleUse.python,join(here,'..'),JSON.stringify([config,root])],{encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), ['NEEDS_CONFIRMATION','token','CONFIRMATION_INVALID','CONFIRMATION_INVALID']);
  // The refused reuse wrote nothing: the emptied root stays absent.
  assert.equal(await lstat(root).catch(() => null), null);
});
// On a repeat, too, a token is single use: once it has written the pointer, the same token never writes it again, and a fresh one is offered.
const repeatUse = {
  node: `const b=await import(process.argv[1]); const {rm}=await import('node:fs/promises'); const [config,root,pointer]=JSON.parse(process.argv[2]); const seen=[];
const asked=await b.initWorkspace(config,{location:root}); await b.initWorkspace(config,{location:root,confirm:asked.confirmation.token});
await rm(pointer); const first=await b.initWorkspace(config,{location:root}); seen.push(first.pointer);
const used=first.confirmation.token; seen.push((await b.initWorkspace(config,{location:root,confirm:used})).pointer);
await rm(pointer); const again=await b.initWorkspace(config,{location:root,confirm:used}); seen.push(again.pointer, again.alreadyInitialised, again.confirmation.token !== used);
process.stdout.write(JSON.stringify(seen));`,
  python: `import json, os, sys
sys.path.insert(0, sys.argv[1])
from basis import init_workspace
config, root, pointer = json.loads(sys.argv[2])
asked = init_workspace(config, {'location': root})
init_workspace(config, {'location': root, 'confirm': asked['confirmation']['token']})
os.unlink(pointer)
first = init_workspace(config, {'location': root})
used = first['confirmation']['token']
seen = [first['pointer'], init_workspace(config, {'location': root, 'confirm': used})['pointer']]
os.unlink(pointer)
again = init_workspace(config, {'location': root, 'confirm': used})
seen += [again['pointer'], again['alreadyInitialised'], again['confirmation']['token'] != used]
print(json.dumps(seen), end='')`,
};
for (const engine of ['node','python']) test(`${engine}: a token is single use on a repeat`, async t => {
  const parent = await mkdtemp(join(await realpath(tmpdir()), 'nova-init-repeat-'));
  t.after(() => rm(parent, {recursive:true, force:true}));
  const root = join(parent, 'work'), source = join(parent, 'source.txt'), stateDir = join(parent, 'state');
  await writeFile(source, 'Fabricated methodology.\n');
  const config = {...fixtureLanguage,service:'fixture', version:'1.0.0', extension:'0.0.4', mode:'local', allowedRoot:parent, stateDir, marker:'.fixture.json', markers:[{service:'fixture',path:'.fixture.json'}],
    layout:{folders:['library'], files:[{path:'library/guide.txt',source}], scopes:[{ref:'scope:root',kind:'workspace'}], components:[]}};
  const pointer = join(stateDir, createHash('sha256').update(parent).digest('hex'));
  const result = engine === 'node'
    ? spawnSync(process.execPath,['--input-type=module','-e',repeatUse.node,pathToFileURL(join(here,'../basis.mjs')).href,JSON.stringify([config,root,pointer])],{encoding:'utf8'})
    : spawnSync(process.env.PYTHON312 ?? 'python3.12',['-c',repeatUse.python,join(here,'..'),JSON.stringify([config,root,pointer])],{encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), ['not-written','written','not-written',true,true]);
  // The refused reuse wrote nothing: the pointer stays absent.
  assert.equal(await lstat(pointer).catch(() => null), null);
});
// Root selection persists across driver processes; tokens themselves remain within one process.
async function rootFixture(t) {
  const parent=await mkdtemp(join(await realpath(tmpdir()),'nova-init-root-'));
  t.after(()=>rm(parent,{recursive:true,force:true}));
  const home=join(parent,'home'), root=join(home,'Workspace'), next=join(parent,'next'), stateDir=join(parent,'state');
  await mkdir(root,{recursive:true}); await mkdir(next);
  const config={...fixtureLanguage,service:'fixture',version:'1.0.0',extension:'0.0.4',mode:'local',stateDir,marker:'.fixture.json',markers:[{service:'fixture',path:'.fixture.json'}],
    layout:{folders:['library'],files:[],scopes:[{ref:'scope:root',kind:'workspace'}],components:[]}};
  const drive=(engine,input)=>{
    const result=spawnSync(engine==='node'?process.execPath:(process.env.PYTHON312??'python3.12'),[join(here,engine==='node'?'../driver.mjs':'../driver.py')],
      {input:JSON.stringify({config,home,rootLimits:fixtureLimits(parent),...input}),encoding:'utf8',env:{...process.env,...(win32 ? {USERPROFILE:input.home ?? home} : {}),PYTHONDONTWRITEBYTECODE:'1'}});
    assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);
  };
  return {parent,home,root,next,stateDir,config,drive};
}
for (const engine of ['node','python']) test(`${engine}: a remembered root survives a process and a change preserves its workspace`,async t=>{
  const {parent,root,next,stateDir,config,drive}=await rootFixture(t);
  const chosen=drive(engine,{operations:[{request:{}},{request:{root},confirmFrom:0}]}).results;
  assert.equal(chosen[0].reply.code,'ROOT_REQUIRED');assert.deepEqual(chosen[0].reply.proposal,{root});
  assert.equal(chosen[1].reply.rootChosen,true);assert.equal(chosen[1].reply.allowedRoot,root);
  assert.deepEqual(chosen[1].reply.created,[]);assert.equal(chosen[1].reply.alreadyInitialised,false);
  assert.equal(await lstat(join(root,'.fixture.json')).catch(()=>null),null);
  const proposed=drive(engine,{request:{}}).reply;
  assert.equal(proposed.code,'LOCATION_REQUIRED');assert.equal(proposed.allowedRoot,root);
  const location=proposed.proposal.path;assert.equal(dirname(location),root);assert.match(proposed.confirmation.token,TOKEN);
  const refused=drive(engine,{request:{location:next}}).reply;
  assert.equal(refused.code,'LOCATION_INVALID');assert.equal(refused.allowedRoot,root);assert.equal(refused.effect,'none');
  const made=drive(engine,{operations:[{request:{location}},{request:{location},confirmFrom:0}]}).results[1].reply;
  assert.equal(made.ok,true);assert.equal(made.confirmedBy,'token');assert.equal(made.pointer,'written');
  // A root may hold several workspaces: its pointer remembers the last, but every old workspace remains recognisable.
  const second=join(root,'second');
  assert.equal(drive(engine,{operations:[{request:{location:second}},{request:{location:second},confirmFrom:0}]}).results[1].reply.ok,true);
  const oldPointer=join(stateDir,createHash('sha256').update(root).digest('hex'));
  const oldBytes=await snapshot(root), pointerBytes=await readFile(oldPointer);
  const changed=drive(engine,{operations:[{request:{root:next}},{request:{root:next},confirmFrom:0}]}).results[1].reply;
  assert.equal(changed.ok,true);assert.equal(changed.rootChosen,true);assert.equal(changed.allowedRoot,next);
  assert.deepEqual(await readFile(join(stateDir,'allowed-root')),Buffer.from(next));
  assert.deepEqual(await snapshot(root),oldBytes);assert.deepEqual(await readFile(oldPointer),pointerBytes);
  const before=await snapshot(parent);
  const old=drive(engine,{request:{location},askHost:'accept'}).reply;
  assert.equal(old.ok,true);assert.equal(old.alreadyInitialised,true);assert.equal(old.workspace.ref,made.workspace.ref);
  assert.equal(old.allowedRoot,next);assert.deepEqual(await snapshot(parent),before);
  const described=drive(engine,{operation:'describe',request:{location}}).reply;
  assert.equal(described.ok,true);assert.equal(described.workspace,made.workspace.ref);assert.equal(JSON.stringify(described).includes(parent),false);
  const fresh=drive(engine,{request:{}}).reply;assert.equal(fresh.allowedRoot,next);assert.equal(dirname(fresh.proposal.path),next);
  const preset=drive(engine,{config:{...config,allowedRoot:root},request:{}}).reply;
  assert.equal(preset.allowedRoot,root);assert.equal(dirname(preset.proposal.path),root);
});
// A home that is the whole disk, or no absolute folder at all, puts nothing inside the home: the root rule still refuses.
for (const engine of ['node','python']) for (const home of ['/','']) test(`${engine}: a home of ${JSON.stringify(home)} lets no chosen root count as inside it` + (win32 ? ' (POSIX root fixture; skipped on win32)' : ''), {skip:win32},async t=>{
  const {next,drive}=await rootFixture(t);
  const reply=drive(engine,{home,rootLimits:{system:[],volumes:[]},askHost:'accept',request:{root:next}}).reply;
  assert.equal(reply.code,'ROOT_INVALID',JSON.stringify(reply));
});
for (const engine of ['node','python']) test(`${engine}: a whole-disk home refuses a chosen root even inside a mounted volume` + (win32 ? ' (POSIX root fixture; skipped on win32)' : ''), {skip:win32},async t=>{
  const {parent,next,drive}=await rootFixture(t), before=await snapshot(parent);
  const {reply,events}=drive(engine,{home:'/',askHost:'accept',request:{root:next}});
  assert.equal(reply.code,'ROOT_INVALID',JSON.stringify(reply));assert.equal(reply.effect,'none');
  assert.deepEqual(events,[]);assert.deepEqual(await snapshot(parent),before);
});
for (const engine of ['node','python']) test(`${engine}: an unknown home still permits a chosen root inside a mounted volume` + (win32 ? ' (POSIX home fixture; skipped on win32)' : ''), {skip:win32},async t=>{
  const {next,drive}=await rootFixture(t);
  assert.equal(drive(engine,{home:'fabricated-relative-home',askHost:'accept',request:{root:next}}).reply.rootChosen,true);
});
// A home reached through a link proposes the root's real path, and the yes to that proposal is accepted.
for (const engine of ['node','python']) for (const variant of platformCases(`${engine}: a linked home proposes the real root and accepts it`, {links:true})) test(variant.name, {skip:variant.skip},async t=>{
  const {parent,home,root,drive}=await rootFixture(t), linked=join(parent,'linked-home');
  if (!await fixtureLink(t,home,linked,variant.junction)) return;
  const {results}=drive(engine,{home:linked,operations:[{request:{}},{request:{root},confirmFrom:0}]});
  assert.deepEqual(results[0].reply.proposal,{root},JSON.stringify(results[0].reply));
  assert.equal(results[1].reply.rootChosen,true,JSON.stringify(results[1].reply));
});
// A home reached through a link is still the home: the real home is refused, a folder strictly inside it is allowed.
for (const engine of ['node','python']) for (const variant of platformCases(`${engine}: a linked home is the home by identity`, {links:true})) test(variant.name, {skip:variant.skip},async t=>{
  const {parent,home,drive}=await rootFixture(t), linked=join(parent,'linked-home'), inside=join(home,'Teaching');
  if (!await fixtureLink(t,home,linked,variant.junction)) return; await mkdir(inside);
  const limits={system:[],volumes:[]};
  assert.equal(drive(engine,{home:linked,rootLimits:limits,askHost:'accept',request:{root:home}}).reply.code,'ROOT_INVALID');
  assert.equal(drive(engine,{home:linked,rootLimits:limits,askHost:'accept',request:{root:inside}}).reply.rootChosen,true);
});
// A system folder listed in another case: on a case-insensitive volume it names the same folder and is refused by its
// identity; on a case-sensitive one it names no folder, so a root inside the mounted volume is allowed.
test('node: a fixture system folder stays protected after remapping to another Windows drive',()=>{
  const listed=fixtureSystemFolder('D:\\Fabricated\\SYSTEM','node','win32');
  const script=`import fs from 'node:fs/promises';import {syncBuiltinESMExports} from 'node:module';
    Object.defineProperty(process,'platform',{value:'win32'});process.env.HOME='C:\\\\Users\\\\Fixture';process.env.USERPROFILE=process.env.HOME;
    fs.stat=async()=>{throw Object.assign(new Error('Absent fixture'),{code:'ENOENT'});};syncBuiltinESMExports();
    const basis=await import(${JSON.stringify(pathToFileURL(join(here,'../basis.mjs')).href)});
    basis.ROOT_LIMITS.win32={system:[${JSON.stringify(listed)}],volumes:[]};
    console.log(JSON.stringify(await basis.chosenRootAllowed('D:\\\\Fabricated\\\\System\\\\Library')));`;
  const result=spawnSync(process.execPath,['--input-type=module','--eval',script],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);assert.equal(JSON.parse(result.stdout),false);
});
for (const engine of ['node','python']) test(`${engine}: a system folder listed in another case is decided by identity`,async t=>{
  const {parent,drive}=await rootFixture(t), library=join(parent,'Volumes','Disk','System','Library');
  await mkdir(library,{recursive:true});
  const insensitive=await lstat(join(parent,'HOME')).then(()=>true,()=>false);
  const reply=drive(engine,{rootLimits:{system:[fixtureSystemFolder(join(parent,'Volumes','Disk','SYSTEM'),engine)],volumes:[{base:join(parent,'Volumes'),depth:1}]},askHost:'accept',request:{root:library}}).reply;
  if (insensitive) assert.equal(reply.code,'ROOT_INVALID',JSON.stringify(reply)); else assert.equal(reply.rootChosen,true,JSON.stringify(reply));
});
// The platform data agree across the runtimes, and Linux counts /run/media/<user>/<volume> as a mounted volume beneath its system folder /run.
test('node and python list the same root limits, with /run/media as a Linux volume base',async()=>{
  const {ROOT_LIMITS}=await import('../basis.mjs');
  const result=spawnSync(process.env.PYTHON312 ?? 'python3.12',['-c','import json, sys\nsys.path.insert(0, sys.argv[1])\nimport basis\nprint(json.dumps(basis.ROOT_LIMITS), end="")',join(here,'..')],{encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout),ROOT_LIMITS);
  assert.ok(ROOT_LIMITS.linux.system.includes('/run'));
  assert.deepEqual(ROOT_LIMITS.linux.volumes.filter(v=>v.base==='/run/media'),[{base:'/run/media',depth:2}]);
});
test('node and python write identical allowed-root bytes and modes, without temporary files',async t=>{
  const {root,stateDir,drive}=await rootFixture(t), saved=[];
  for(const engine of ['node','python']) {
    const {results}=drive(engine,{operations:[{request:{root}},{request:{root},confirmFrom:0}]});
    assert.equal(results[1].reply.rootChosen,true);
    const file=join(stateDir,'allowed-root');
    if (win32) await stateLocation(file,stateDir);
    saved.push({bytes:await readFile(file),file:(await lstat(file)).mode & 0o777,folder:(await lstat(stateDir)).mode & 0o777});
    assert.deepEqual(await readdir(stateDir),['allowed-root']);await rm(stateDir,{recursive:true});
  }
  await posixModes(t, () => {assert.deepEqual(saved[0],{bytes:Buffer.from(root.normalize('NFC')),file:0o600,folder:0o700});assert.deepEqual(saved[1],saved[0]);});
  if (win32) for (const item of saved) assert.deepEqual(item.bytes,Buffer.from(root.normalize('NFC')));
});
// A root typed in another spelling of its folder: Python remembers the folder's spelling on disk, the line Node writes for that folder
// (Node takes the root only as spelt on disk). Where this filesystem does not reach the folder by the other spelling, the row is skipped.
for (const {spelling,name,typed} of [{spelling:'another case',name:'Teaching',typed:'TEACHING'},{spelling:'NFD',name:'Bedömning',typed:'Bedömning'}]) test(`node and python write identical allowed-root bytes for a root typed in ${spelling}`,async t=>{
  const {home,stateDir,drive}=await rootFixture(t), onDisk=join(home,name), other=join(home,typed);
  await mkdir(onDisk);
  const same=await Promise.all([stat(onDisk),stat(other)]).then(([a,b])=>a.dev===b.dev&&a.ino===b.ino,()=>false);
  if (!same) {t.skip(`this filesystem does not reach the folder by its ${spelling} spelling`);return;}
  const saved=[];
  for(const [engine,root] of [['node',onDisk],['python',other]]) {
    const {results}=drive(engine,{operations:[{request:{root}},{request:{root},confirmFrom:0}]});
    assert.equal(results[1].reply.rootChosen,true,JSON.stringify(results[1].reply));
    assert.equal(results[1].reply.allowedRoot,onDisk.normalize('NFC'),engine);
    saved.push(await readFile(join(stateDir,'allowed-root')));await rm(stateDir,{recursive:true});
  }
  assert.deepEqual(saved[0],Buffer.from(onDisk.normalize('NFC')));assert.deepEqual(saved[1],saved[0]);
});
const rootUse={
  node:`const b=await import(process.argv[1]);const {rm}=await import('node:fs/promises');const [c,root,next,home,limits]=JSON.parse(process.argv[2]);const codes=[];
process.env.HOME=home;b.ROOT_LIMITS[process.platform]=limits;
const ask=await b.initWorkspace(c,{root});const token=ask.confirmation.token;
codes.push((await b.initWorkspace(structuredClone(c),{root,confirm:token})).code);
codes.push((await b.initWorkspace(c,{root:next,confirm:token})).code);
codes.push((await b.initWorkspace(c,{root,confirm:token})).rootChosen);
await rm(c.stateDir,{recursive:true});codes.push((await b.initWorkspace(c,{root,confirm:token})).code);
const again=await b.initWorkspace(c,{root});codes.push((await b.initWorkspace(c,{location:root,confirm:again.confirmation.token})).code);process.stdout.write(JSON.stringify(codes));`,
  python:`import copy,json,shutil,sys
sys.path.insert(0,sys.argv[1])
import os
import basis
from basis import init_workspace
c,root,next_root,home,limits=json.loads(sys.argv[2])
os.environ['HOME']=home
basis.ROOT_LIMITS[sys.platform]=limits
token=init_workspace(c,{'root':root})['confirmation']['token']
codes=[init_workspace(copy.deepcopy(c),{'root':root,'confirm':token})['code'],init_workspace(c,{'root':next_root,'confirm':token})['code'],init_workspace(c,{'root':root,'confirm':token})['rootChosen']]
shutil.rmtree(c['stateDir'])
codes.append(init_workspace(c,{'root':root,'confirm':token})['code'])
again=init_workspace(c,{'root':root})
codes.append(init_workspace(c,{'location':root,'confirm':again['confirmation']['token']})['code'])
print(json.dumps(codes),end='')`,
};
for(const engine of ['node','python']) test(`${engine}: a root token is single use, path-bound and configuration-bound`,async t=>{
  // The fixture home and root limits, as the drivers take them: the operator's own home is never consulted.
  const {parent,home,root,next,config}=await rootFixture(t), fixture=JSON.stringify([config,root,next,home,fixtureLimits(parent)]);
  const result=engine==='node'
    ?spawnSync(process.execPath,['--input-type=module','-e',rootUse.node,pathToFileURL(join(here,'../basis.mjs')).href,fixture],{encoding:'utf8',env:{...process.env,...(win32 ? {USERPROFILE:home} : {})}})
    :spawnSync(process.env.PYTHON312??'python3.12',['-c',rootUse.python,join(here,'..'),fixture],{encoding:'utf8',env:{...process.env,...(win32 ? {USERPROFILE:home} : {}),PYTHONDONTWRITEBYTECODE:'1'}});
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout),['CONFIRMATION_INVALID','CONFIRMATION_INVALID',true,'CONFIRMATION_INVALID','ROOT_REQUIRED']);
});

for (const engine of ['node','python']) {
  test(`${engine}: win32 drive-letter root and system folders are refused without writes`, {skip:!win32 && 'Windows drive-root fixture'}, async t => {
    const {parent,drive}=await rootFixture(t), driveRoot=parent.slice(0,3);
    assert.match(driveRoot,/^[A-Za-z]:\\$/);
    for (const root of [driveRoot, process.env.SystemRoot]) {
      assert.ok(root, 'A Windows runner supplies SystemRoot');
      const before=await snapshot(parent);
      const reply=drive(engine,{request:{root},askHost:'accept'}).reply;
      assert.equal(reply.code,'ROOT_INVALID',JSON.stringify(reply));
      assert.equal(reply.effect,'none');assert.deepEqual(await snapshot(parent),before);
    }
  });
  test(`${engine}: win32 drive-root home admits no chosen root beneath it`, {skip:!win32 && 'Windows drive-root home fixture'}, async t => {
    const {parent,next,drive}=await rootFixture(t), home=parent.slice(0,3), before=await snapshot(parent);
    assert.match(home,/^[A-Za-z]:\\$/);
    const {reply,events}=drive(engine,{home,request:{root:next},askHost:'accept'});
    assert.equal(reply.code,'ROOT_INVALID',JSON.stringify(reply));assert.equal(reply.effect,'none');
    assert.deepEqual(events,[]);assert.deepEqual(await snapshot(parent),before);
  });
  test(`${engine}: win32 absent profile refuses before a token is offered`, {skip:!win32 && 'Windows absent-profile fixture'}, async t => {
    const {parent,drive}=await rootFixture(t), before=await snapshot(parent);
    const {reply,events}=drive(engine,{home:join(parent,'absent-home'),request:{}});
    assert.equal(reply.code,'LOCATION_INVALID',JSON.stringify(reply));assert.equal(reply.effect,'none');assert.equal(reply.confirmation,undefined);
    assert.deepEqual(events,[]);assert.deepEqual(await snapshot(parent),before);
  });
  test(`${engine}: win32 drive folder outside the home uses the location rule`, {skip:!win32 && 'Windows drive-location fixture'}, async t => {
    const {next,stateDir,drive}=await rootFixture(t);
    const reply=drive(engine,{request:{root:next},askHost:'accept'}).reply;
    assert.equal(reply.rootChosen,true,JSON.stringify(reply));
    assert.equal(reply.allowedRoot,next);await stateLocation(join(stateDir,'allowed-root'),stateDir);
  });
}

// Independent fixed canaries exercise language selection through public operations.
const LANGUAGE_CODES=['POINTER_MISSING','LOCATION_INVALID','LOCATION_NOT_ALLOWED_IN_BOX','ROOT_REQUIRED','NOT_INITIALISED','LAYOUT_INVALID','NEEDS_CONFIRMATION','DECLINED','UNKNOWN','CONFIRMATION_INVALID'];
const CANARY_TEXTS={codes:Object.fromEntries(LANGUAGE_CODES.map(code=>[code,{fr:'fr:'+code,en:'en:'+code,'en-GB':'gb:'+code,sv:'sv:'+code}])),
  questions:{root:{fr:'Racine fixe ?',en:'Fixed root?'},location:{fr:'Emplacement fixe ?',en:'Fixed location?'},remember:{fr:'Mémoriser ?',en:'Remember?'}}};
async function languageFixture(t,engine,patch={}) {
  const parent=await mkdtemp(join(await realpath(tmpdir()),'init-language-'));t.after(()=>rm(parent,{recursive:true,force:true}));
  const root=join(parent,'workspace');
  const config={...fixtureLanguage,service:'fixture',version:'1.0.0',extension:'0.0.4',mode:'box',boxRoot:root,allowedRoot:parent,marker:'.fixture.json',markers:[{service:'fixture',path:'.fixture.json'}],
    layout:{folders:['records'],files:[],scopes:[{ref:'scope:root',kind:'workspace'}],components:[]},language:'fr',personLanguage:null,personTexts:structuredClone(CANARY_TEXTS),...patch};
  const call=(operations,c=config)=>{const result=spawnSync(engine==='node'?process.execPath:process.env.PYTHON312??'python3.12',[join(here,engine==='node'?'../driver.mjs':'../driver.py')],
    {input:JSON.stringify({config:c,operations,home:parent,rootLimits:{system:[],volumes:[{base:parent,depth:0}]}}),encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout).results;};
  return {parent,root,config,call};
}
for(const engine of ['node','python']) {
  for(const [personLanguage,expected] of [['EN-gb','gb:LOCATION_NOT_ALLOWED_IN_BOX'],['de','fr:LOCATION_NOT_ALLOWED_IN_BOX'],[null,'fr:LOCATION_NOT_ALLOWED_IN_BOX'],['sv-SE','fr:LOCATION_NOT_ALLOWED_IN_BOX']]) test(`${engine}: language exact tag or declared fallback ${personLanguage}`,async t=>{
    const f=await languageFixture(t,engine,{personLanguage});const [{reply}]=f.call([{request:{location:'forbidden'}}]);
    assert.equal(reply.code,'LOCATION_NOT_ALLOWED_IN_BOX');assert.equal(reply.message,expected);assert.equal(reply.effect,'none');assert.equal(reply.personLanguage,personLanguage);assert.equal(reply.language,personLanguage==='EN-gb'?'en-GB':'fr');await assert.rejects(lstat(f.root),{code:'ENOENT'});
  });
  test(`${engine}: language regional tag is never reduced to English`,async t=>{
    const f=await languageFixture(t,engine,{personLanguage:'en-GB'});delete f.config.personTexts.codes.LOCATION_NOT_ALLOWED_IN_BOX['en-GB'];
    assert.equal(f.call([{request:{location:'forbidden'}}])[0].reply.message,'fr:LOCATION_NOT_ALLOWED_IN_BOX');
  });
  for(const language of ['en','sv']) test(`${engine}: language explicit ${language} selects its fixed entry`,async t=>{
    const f=await languageFixture(t,engine,{language});assert.equal(f.call([{request:{location:'forbidden'}}])[0].reply.message,language+':LOCATION_NOT_ALLOWED_IN_BOX');
  });
  for(const language of [undefined,null,42,'not_a_tag']) test(`${engine}: language unknown or malformed ${language} writes nothing`,async t=>{
    const f=await languageFixture(t,engine,{language});const [{reply}]=f.call([{request:{},askHost:'accept'}]);
    assert.equal(reply.code,'LAYOUT_INVALID');assert.equal(reply.effect,'none');assert.equal(Object.hasOwn(reply,'message'),false);assert.equal(Object.hasOwn(reply,'language'),false);await assert.rejects(lstat(f.root),{code:'ENOENT'});
  });
  test(`${engine}: language plain supplied legacy string has no invented language`,async t=>{
    const f=await languageFixture(t,engine,{language:undefined,personTexts:{codes:{LAYOUT_INVALID:'Supplied unchanged.'}}});const [{reply}]=f.call([{request:{}}]);
    assert.equal(reply.message,'Supplied unchanged.');assert.equal(Object.hasOwn(reply,'language'),false);
  });
  for(const keys of [{'en':'English','EN':'Collision'},...['en_US','en-a','en-US-US','en-1901-1901','en-a-foo-a-bar','x','en\n','x-K'].map(tag=>({[tag]:'Malformed'}))]) test(`${engine}: language malformed or colliding inventory refuses before writes ${Object.keys(keys)}`,async t=>{
    const f=await languageFixture(t,engine);f.config.personTexts.codes.LOCATION_NOT_ALLOWED_IN_BOX=keys;
    const [{reply}]=f.call([{request:{},askHost:'accept'}]);assert.equal(reply.code,'LAYOUT_INVALID');assert.equal(reply.effect,'none');assert.equal(reply.message,'fr:LAYOUT_INVALID');await assert.rejects(lstat(f.root),{code:'ENOENT'});
  });
  for(const tag of ['x-fixture','i-klingon','en-a-foo','en-1901','en-x-a']) test(`${engine}: language well-formed complete tag selects only its exact entry ${tag}`,async t=>{
    const f=await languageFixture(t,engine,{personLanguage:tag.toUpperCase()});f.config.personTexts.codes.LOCATION_NOT_ALLOWED_IN_BOX[tag]='Exact supplied tag.';
    const [{reply}]=f.call([{request:{location:'forbidden'}}]);assert.equal(reply.code,'LOCATION_NOT_ALLOWED_IN_BOX');assert.equal(reply.message,'Exact supplied tag.');assert.equal(reply.effect,'none');await assert.rejects(lstat(f.root),{code:'ENOENT'});
  });
  test(`${engine}: language absent wording remains code only`,async t=>{
    const f=await languageFixture(t,engine);f.config.personTexts.codes.LOCATION_NOT_ALLOWED_IN_BOX={en:'English only'};
    const [{reply}]=f.call([{request:{location:'forbidden'}}]);assert.equal(reply.code,'LOCATION_NOT_ALLOWED_IN_BOX');assert.equal(Object.hasOwn(reply,'message'),false);
  });
  for(const operation of ['init','describe','upgrade']) test(`${engine}: language ${operation} refusal before a workspace`,async t=>{
    const f=await languageFixture(t,engine,{mode:'local',stateDir:undefined,allowedRoot:undefined});f.config.stateDir=join(f.parent,'state');
    const [{reply}]=f.call([{operation,request:operation==='describe'?{location:f.root}:{}}]);
    const expected=operation==='init'?'fr:ROOT_REQUIRED':operation==='describe'?'fr:LOCATION_INVALID':'fr:LAYOUT_INVALID';assert.equal(reply.message,expected);assert.equal(reply.personLanguage,null);assert.equal(reply.language,'fr');
  });
  for(const purpose of ['root','location','remember']) test(`${engine}: language ${purpose} hook preserves the question object and bindings`,async t=>{
    const f=await languageFixture(t,engine,{mode:'local',questionSchema:{type:'object',properties:{answer:{type:'boolean'}}},questionBindings:{ref:'binding:fixed'}});
    let operation={request:{location:f.root},askHost:'accept',captureQuestions:true};
    if(purpose==='root') {delete f.config.allowedRoot;f.config.stateDir=join(f.parent,'state');operation.request={root:join(f.parent,'chosen')};await mkdir(operation.request.root);}
    if(purpose==='remember') {f.config.stateDir=join(f.parent,'state');f.call([{request:{location:f.root},askHost:'accept'}]);await rm(f.config.stateDir,{recursive:true});}
    const [{questions,reply}]=f.call([operation]);assert.equal(reply.ok,true,JSON.stringify(reply));assert.equal(questions.length,1);
    const q=questions[0];assert.equal(q.personLanguage,null);assert.equal(q.language,'fr');assert.deepEqual(q.questionText,CANARY_TEXTS.questions[purpose]);assert.deepEqual(q.questionSchema,f.config.questionSchema);assert.deepEqual(q.questionBindings,f.config.questionBindings);assert.equal(q.path,purpose==='root'?operation.request.root:f.root);
    assert.equal(q.selectedText,{root:'Racine fixe ?',location:'Emplacement fixe ?',remember:'Mémoriser ?'}[purpose]);
  });
  for(const replaceConfig of [false,true]) test(`${engine}: language change invalidates an outstanding workspace token (${replaceConfig?'replacement':'in place'})`,async t=>{
    const f=await languageFixture(t,engine,{mode:'local'});const results=f.call([{request:{location:f.root}},{request:{location:f.root},confirmFrom:0,configPatch:{language:'en'},replaceConfig}]);
    assert.equal(results[0].reply.code,'NEEDS_CONFIRMATION');assert.equal(results[1].reply.code,'CONFIRMATION_INVALID');assert.equal(results[1].reply.effect,'none');await assert.rejects(lstat(f.root),{code:'ENOENT'});
  });
}

for(const engine of ['node','python']) test(`${engine}: language pointer refusal uses the explicit text context`,async t=>{
  const f=await languageFixture(t,engine,{personLanguage:'de'});
  const [{reply}]=f.call([{operation:'pointer',request:{stateDir:join(f.parent,'state'),allowedRoot:f.parent,marker:f.config.marker}}]);
  assert.equal(reply.code,'POINTER_MISSING');assert.equal(reply.message,'fr:POINTER_MISSING');assert.equal(reply.language,'fr');assert.equal(reply.personLanguage,'de');
});
for(const engine of ['node','python']) for(const [value,code,expected] of [['bad\n','POINTER_INVALID','fr:POINTER_INVALID'],['absent','POINTER_TARGET_MISSING','fr:POINTER_TARGET_MISSING']]) test(`${engine}: language pointer ${code} keeps the same selection`,async t=>{
  const f=await languageFixture(t,engine),state=join(f.parent,'state');await mkdir(state);
  f.config.personTexts.codes[code]={fr:expected,en:'English pointer canary'};
  await writeFile(join(state,createHash('sha256').update(f.parent).digest('hex')),value);
  const [{reply}]=f.call([{operation:'pointer',request:{stateDir:state,allowedRoot:f.parent,marker:f.config.marker}}]);
  assert.equal(reply.code,code);assert.equal(reply.message,expected);
});
for(const engine of ['node','python']) test(`${engine}: language configuration must explicitly supply its text inventory before writing`,async t=>{
  const f=await languageFixture(t,engine,{personTexts:undefined});
  const [{reply}]=f.call([{request:{},askHost:'accept'}]);
  assert.equal(reply.code,'LAYOUT_INVALID');assert.equal(reply.effect,'none');assert.equal(Object.hasOwn(reply,'message'),false);await assert.rejects(lstat(f.root),{code:'ENOENT'});
});
for(const engine of ['node','python']) test(`${engine}: language change while a host question is open invalidates its answer and preserves its text`,async t=>{
  const f=await languageFixture(t,engine,{mode:'local'});
  const [{reply,questions}]=f.call([{request:{location:f.root},askHost:'accept',captureQuestions:true,mutateDuringAsk:true}]);
  assert.equal(reply.code,'CONFIRMATION_INVALID');assert.equal(reply.effect,'none');await assert.rejects(lstat(f.root),{code:'ENOENT'});
  assert.equal(questions[0].language,'fr');assert.deepEqual(questions[0].questionText,CANARY_TEXTS.questions.location);assert.equal(questions[0].selectedText,'Emplacement fixe ?');
});

for (const mode of ['local','box']) for (const kind of ['marker','layout']) test(`legacy describe preserves full language parity: ${mode} ${kind}`,async t=>{
  const scopes=[{ref:'scope:root',kind:'workspace'}], components=[{id:'notes',label:'Notes',kind:'notes',folder:'notes',scope:scopes[0],presentation:['tree']}];
  const legacy={id:'fabricated-old',kind,scopes,components,...(kind==='marker'?{path:'.old.json',fields:['version']}:{folders:['notes']})};
  const f=await languageFixture(t,'node',{mode,personLanguage:'EN-gb',legacy:[legacy]});
  await mkdir(join(f.root,'notes'),{recursive:true});
  if(kind==='marker') await writeFile(join(f.root,'.old.json'),JSON.stringify({version:'fabricated'}));
  const before=await snapshot(f.parent), replies=[];
  for(const engine of ['node','python']) {
    const result=spawnSync(engine==='node'?process.execPath:process.env.PYTHON312??'python3.12',[join(here,engine==='node'?'../driver.mjs':'../driver.py')],
      {input:JSON.stringify({config:f.config,operation:'describe',request:mode==='local'?{location:f.root}:{}}),encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
    assert.equal(result.status,0,result.stderr);replies.push(JSON.parse(result.stdout).reply);
  }
  assert.deepEqual(replies[1],replies[0]);
  if(mode==='local' && kind==='layout') {assert.equal(replies[0].code,'LAYOUT_INVALID');assert.equal(replies[0].effect,'none');assert.deepEqual(await snapshot(f.parent),before);return;}
  assert.equal(replies[0].ok,true);assert.equal(replies[0].legacy,true);assert.equal(replies[0].workspace,'legacy:fabricated-old');
  assert.equal(replies[0].personLanguage,'EN-gb');assert.equal(replies[0].language,'fr');
  assert.deepEqual(replies[0].scopes,scopes);assert.deepEqual(replies[0].components,components);assert.deepEqual(await snapshot(f.parent),before);
});

for(const engine of ['node','python']) for(const personLanguage of ['EN-gb','de']) {
  for(const purpose of ['root','location','remember']) test(`${engine}: selected language labels the ${purpose} question (${personLanguage})`,async t=>{
    const f=await languageFixture(t,engine,{mode:'local',personLanguage});
    f.config.personTexts.questions[purpose]['en-GB']='Exact question: '+purpose;
    let operation={request:{location:f.root},askHost:'accept',captureQuestions:true};
    if(purpose==='root') {delete f.config.allowedRoot;f.config.stateDir=join(f.parent,'state');operation.request={root:join(f.parent,'chosen')};await mkdir(operation.request.root);}
    if(purpose==='remember') {f.config.stateDir=join(f.parent,'state');f.call([{request:{location:f.root},askHost:'accept'}]);await rm(f.config.stateDir,{recursive:true});}
    const [{questions,reply}]=f.call([operation]);assert.equal(reply.ok,true,JSON.stringify(reply));assert.equal(questions.length,1);
    const q=questions[0];assert.equal(q.personLanguage,personLanguage);assert.equal(q.language,personLanguage==='EN-gb'?'en-GB':'fr');
    assert.equal(q.selectedText,personLanguage==='EN-gb'?'Exact question: '+purpose:CANARY_TEXTS.questions[purpose].fr);
    assert.deepEqual(q.questionText,f.config.personTexts.questions[purpose]);assert.equal(f.config.language,'fr');
  });
  test(`${engine}: selected language labels every failure detail (${personLanguage})`,async t=>{
    const codes=['DRIVE_UNSUPPORTED','STATE_UNDER_APPDATA','FILE_OPEN','PATH_LIMIT','UNC_UNSUPPORTED'];
    const config={language:'fr',personLanguage,personTexts:{initDetails:Object.fromEntries(codes.map(code=>[code,{fr:'fr:'+code,'en-GB':'gb:'+code}]))}};
    const result=engine==='node'?spawnSync(process.execPath,['--input-type=module','-e',
      `import {failureDetail} from ${JSON.stringify(pathToFileURL(join(here,'../basis.mjs')).href)};const [c,codes]=JSON.parse(process.argv[1]);console.log(JSON.stringify(codes.map(code=>failureDetail({code},c))));`,JSON.stringify([config,codes])],{encoding:'utf8'}):
      spawnSync(process.env.PYTHON312??'python3.12',['-c',
        `import sys,json;sys.path.insert(0,sys.argv[1]);import basis;c=json.loads(sys.argv[2]);classes=[basis.UnsupportedDriveError,basis.StateUnderAppDataError,basis.FileOpenError,basis.PathLimitError,basis.UnsupportedUncError];print(json.dumps([basis.failure_detail(cls(),c) for cls in classes]))`,
        join(here,'..'),JSON.stringify(config)],{encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
    assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),codes.map(code=>({personLanguage,language:personLanguage==='EN-gb'?'en-GB':'fr',message:(personLanguage==='EN-gb'?'gb:':'fr:')+code})));
  });
}
