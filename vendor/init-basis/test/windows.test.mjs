import {fixtureLanguage} from './platform.mjs';
import {win32} from './platform.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtemp,realpath,mkdir,readFile,writeFile,rm,symlink,link,readdir,lstat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const folder=fileURLToPath(new URL('../',import.meta.url));
async function fixture(t) {
  const parent=await mkdtemp(join(await realpath(tmpdir()),'init-platform-'));
  t.after(()=>rm(parent,{recursive:true,force:true}));
  const root=join(parent,'workspace'),stateDir=join(parent,'state');
  return {parent,root,stateDir,config:{...fixtureLanguage,service:'fixture',version:'1.0.0',extension:'0.0.4',mode:'local',allowedRoot:parent,stateDir,
    marker:'.fixture.json',markers:[{service:'fixture',path:'.fixture.json'}],
    layout:{folders:['own'],files:[],scopes:[{ref:'scope:root',kind:'workspace'}],components:[]}}};
}
function drive(engine,config,operations,injection={}) {
  const node=`import native from 'node:fs';import fs from 'node:fs/promises'; import {syncBuiltinESMExports} from 'node:module';
    const injection=${JSON.stringify(injection)};
    Object.assign(process.env,injection.env??{});
    const attempts=[],moves=[],faults=[],renaming=fs.rename;
    fs.rename=async function(from,to,...args) {
      moves.push([String(from).replaceAll(String.fromCharCode(92),'/'),String(to).replaceAll(String.fromCharCode(92),'/')]);
      if(injection.renameTarget===String(to)) {attempts.push(performance.now());if(attempts.length<=injection.failRenames) throw Object.assign(new Error('Injected sharing violation'),{code:injection.renameError});}
      return renaming(from,to,...args);
    };
    if(injection.trace) process.on('exit',()=>native.writeFileSync(injection.trace,JSON.stringify({attempts,moves,faults})));
    if(injection.platform) Object.defineProperty(process,'platform',{value:injection.platform});
    if(injection.noModes) fs.chmod=async()=>{};
    let sequence=0,driveArmed=!injection.zeroAfterOpen,heldOpens=0,armingOpens=0,zeroSeen=false,wrongOpens=0;
    const originalLstat=fs.lstat;
    fs.lstat=async function(path,...args) {
      if(injection.unreadable===String(path)) throw Object.assign(new Error('Fabricated unreadable component'),{code:'EACCES'});
      const value=await originalLstat(path,...args);
      if(injection.reparse===String(path)) {value.fileAttributes=0x400;value.isSymbolicLink=()=>true;}
      if(injection.cloud?.includes(String(path))) value.fileAttributes=0x400;
      if(driveArmed&&(injection.zeroIno===true||injection.zeroIno===String(path))) {
        if(!injection.zeroOnRecheck||zeroSeen) {value.ino=typeof value.ino==='bigint'?0n:0;value.dev=typeof value.dev==='bigint'?BigInt(++sequence):++sequence;}
        zeroSeen=true;
      }
      return value;
    };
    const realPath=fs.realpath;fs.realpath=async(path,...args)=>{if(injection.unresolvable===String(path)) throw Object.assign(new Error('Fabricated resolution failure'),{code:'EACCES'});return injection.redirect===String(path)?injection.outside:realPath(path,...args);};
    let swapped=false;
    const swap=async path=>{if(!swapped&&injection.swap===String(path)) {swapped=true;await fs.rename(path,path+'.held');await fs.symlink(injection.outside,path);}};
    const originalRead=fs.readFile;
    fs.readFile=async function(path,...args) {await swap(path);return originalRead(path,...args);};
    const original=fs.open;
    fs.open=async function(path,...args) {
      const directory=(await fs.lstat(path).catch(()=>null))?.isDirectory() ?? false;
      const refused=directory=== (injection.target!=='file');
      const error=()=>{faults.push(injection.stage);return Object.assign(new Error('Injected sync refusal'),{code:injection.error});};
      if(injection.error&&refused&&injection.stage==='open') throw error();
      await swap(path);
      if(injection.noFollow) args[0]&=~(await import('node:fs')).constants.O_NOFOLLOW;
      const handle=await original(path,...args);
      if(injection.zeroAfterOpen===String(path)&&++armingOpens>=(injection.zeroAfterOpenFromOpen??1)) driveArmed=true;
      const zeroHeld=injection.zeroHeld===String(path)&&++heldOpens>=(injection.zeroHeldFromOpen??1);
      if(injection.zeroIno===true||injection.zeroIno===String(path)||zeroHeld) {const heldStat=handle.stat.bind(handle);handle.stat=async(...args)=>{const value=await heldStat(...args);if(driveArmed) {value.ino=typeof value.ino==='bigint'?0n:0;value.dev=typeof value.dev==='bigint'?BigInt(++sequence):++sequence;}return value;};}
      if(injection.wrongInode===String(path)&&++wrongOpens%2===0) {const heldStat=handle.stat.bind(handle);handle.stat=async(...args)=>{const value=await heldStat(...args);value.ino+=typeof value.ino==='bigint'?1n:1;return value;};}
      if(injection.noModes) handle.chmod=undefined;
      if(injection.error&&refused&&injection.stage==='sync') handle.sync=async()=>{throw error();};
      if(injection.error&&refused&&injection.stage==='stat') handle.stat=async()=>{throw error();};
      if(injection.error&&refused&&injection.stage==='close') {const closing=handle.close.bind(handle);handle.close=async()=>{await closing();throw error();};}
      return handle;
    };
    syncBuiltinESMExports(); await import(${JSON.stringify(pathToFileURL(join(folder,'driver.mjs')).href)});`;
  const python=`import os, sys, stat, runpy, errno
injection=${JSON.stringify(JSON.stringify(injection))}
import json
injection=json.loads(injection)
os.environ.update(injection.get('env', {}))
if injection.get('platform'): sys.platform=injection['platform']
if injection.get('noModes'):
    if hasattr(os, 'fchmod'): del os.fchmod
    os.chmod=lambda *args, **kwargs: None
if injection.get('noFollow') and hasattr(os, 'O_NOFOLLOW'): del os.O_NOFOLLOW
original_lstat=os.lstat
sequence=0
drive_armed=not injection.get('zeroAfterOpen')
held_opens=0
arming_opens=0
wrong_opens=0
zero_seen=False
class InjectedStat:
    def __init__(self, value, reparse=False, wrong=False, cloud=False, zero=False):
        self.value=value
        self.zero=zero
        self.wrong=wrong
        self.st_file_attributes=0x400 if reparse or cloud else getattr(value, 'st_file_attributes', 0)
        self.st_reparse_tag=injection.get('reparseTag', 0xa000000c) if reparse else 0x9000001a if cloud else getattr(value, 'st_reparse_tag', 0)
    def __getattr__(self, key):
        global sequence
        if self.wrong and key == 'st_ino': return self.value.st_ino+1
        if drive_armed and (injection.get('zeroIno') is True or self.zero) and key == 'st_ino': return 0
        if drive_armed and (injection.get('zeroIno') is True or self.zero) and key == 'st_dev':
            sequence+=1
            return sequence
        return getattr(self.value, key)
def lstating(path, *args, **kwargs):
    global zero_seen
    if injection.get('unreadable') == str(path): raise PermissionError('Fabricated unreadable component')
    zero=injection.get('zeroIno') == str(path)
    if zero and drive_armed and injection.get('zeroOnRecheck'):
        zero,zero_seen=zero_seen,True
    return InjectedStat(original_lstat(path, *args, **kwargs), injection.get('reparse') == str(path), cloud=str(path) in injection.get('cloud', []), zero=zero)
os.lstat=lstating
original_realpath=os.path.realpath
def realpath(path, *args, **kwargs):
    if injection.get('unresolvable') == str(path): raise PermissionError('Fabricated resolution failure')
    return injection['outside'] if injection.get('redirect') == str(path) else original_realpath(path, *args, **kwargs)
os.path.realpath=realpath
swapped=False
def swap(path):
    global swapped
    if not swapped and injection.get('swap') == str(path):
        swapped=True
        os.rename(path, str(path)+'.held')
        os.symlink(injection['outside'], path)
import io
original_read=io.open
def reading(path, *args, **kwargs):
    swap(path)
    return original_read(path, *args, **kwargs)
io.open=reading
import atexit,time
attempts=[]
moves=[]
faults=[]
original_rename,original_replace=os.rename,os.replace
def renaming(method, source, target, *args, **kwargs):
    moves.append([str(source).replace(chr(92),'/'),str(target).replace(chr(92),'/')])
    if injection.get('renameTarget') == str(target):
        attempts.append(time.monotonic()*1000)
        if len(attempts) <= injection.get('failRenames', 0):
            raise OSError(getattr(errno, injection['renameError']), 'Injected sharing violation')
    return method(source, target, *args, **kwargs)
def rename(source, target, *args, **kwargs):
    if injection.get('windowsRename') and os.path.exists(target): raise FileExistsError('Injected Windows rename semantics')
    return renaming(original_rename, source, target, *args, **kwargs)
os.rename=lambda *args, **kwargs: rename(*args, **kwargs)
os.replace=lambda *args, **kwargs: renaming(original_replace, *args, **kwargs)
def trace():
    if injection.get('trace'):
        with original_read(injection['trace'], 'w', encoding='utf-8', newline='\\n') as stream: json.dump({'attempts':attempts,'moves':moves,'faults':faults}, stream)
atexit.register(trace)
original_open, original_sync, original_fstat=os.open, os.fsync, os.fstat
wrong_fds=set()
zero_fds=set()
directory_fds={}
next_directory_fd=-1
def descriptor_stat(fd):
    return directory_fds[fd] if fd in directory_fds else original_fstat(fd)
def fault(stage):
    faults.append(stage)
    raise OSError(getattr(errno, injection['error']), 'Injected '+stage+' refusal')
def fstating(fd):
    value=descriptor_stat(fd)
    if injection.get('error') and injection.get('stage') == 'stat' and stat.S_ISDIR(value.st_mode): fault('stat')
    return InjectedStat(value, wrong=fd in wrong_fds, zero=fd in zero_fds)
os.fstat=fstating
original_close=os.close
def closing(fd):
    directory=stat.S_ISDIR(descriptor_stat(fd).st_mode)
    if fd in directory_fds: del directory_fds[fd]
    else: original_close(fd)
    if injection.get('error') and injection.get('stage') == 'close' and directory: fault('close')
os.close=closing
def opening(path, *args, **kwargs):
    global drive_armed,held_opens,arming_opens,wrong_opens,next_directory_fd
    directory=os.path.isdir(path)
    refused=directory == (injection.get('target') != 'file')
    if injection.get('error') and refused and injection.get('stage') == 'open':
        fault('open')
    swap(path)
    # An explicit successful directory-open model reaches later fault hooks on every host.
    # The native branch, including its Windows refusal, remains available without this option.
    if directory and injection.get('directoryOpen'):
        fd=next_directory_fd
        next_directory_fd-=1
        directory_fds[fd]=original_lstat(path)
        return fd
    if directory and injection.get('nativeDirectoryError'):
        raise OSError(getattr(errno, injection['nativeDirectoryError']), 'Injected native directory-open refusal')
    fd=original_open(path, *args, **kwargs)
    if injection.get('zeroAfterOpen') == str(path):
        arming_opens+=1
        if arming_opens>=injection.get('zeroAfterOpenFromOpen',1): drive_armed=True
    if injection.get('zeroHeld') == str(path): held_opens+=1
    zero_held=injection.get('zeroHeld') == str(path) and held_opens>=injection.get('zeroHeldFromOpen',1)
    if zero_held or injection.get('zeroIno') == str(path): zero_fds.add(fd)
    else: zero_fds.discard(fd)
    if injection.get('wrongInode') == str(path): wrong_opens+=1
    if injection.get('wrongInode') == str(path) and wrong_opens%2==0: wrong_fds.add(fd)
    else: wrong_fds.discard(fd)
    return fd
def syncing(fd):
    refused=stat.S_ISDIR(os.fstat(fd).st_mode) == (injection.get('target') != 'file')
    if injection.get('error') and refused and injection.get('stage') == 'sync':
        fault('sync')
    if fd in directory_fds: return
    return original_sync(fd)
os.open, os.fsync=opening, syncing
runpy.run_path(${JSON.stringify(join(folder,'driver.py'))},run_name='__main__')`;
  const result=spawnSync(engine==='node'?process.execPath:process.env.PYTHON312??'python3.12',
    engine==='node'?['--input-type=module','--eval',node]:['-c',python],
    {cwd:injection.cwd,input:JSON.stringify({config,operations,...(injection.home?{home:injection.home}:{})}),encoding:'utf8',env:{...process.env,...(win32 && injection.home ? {USERPROFILE:injection.home} : {}),PYTHONPATH:folder,PYTHONDONTWRITEBYTECODE:'1'}});
  assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout).results;
}
for(const engine of ['node','python']) {
  for(const error of ['EPERM','EISDIR','EACCES']) for(const stage of ['open','sync']) {
    test(`${engine}: win32 set-up and upgrade tolerate directory ${stage} ${error}`,async t=>{
      const f=await fixture(t),request={location:f.root},injection={platform:'win32',error,stage};
      const [{reply}]=drive(engine,f.config,[{request,askHost:'accept'}],injection);
      assert.equal(reply.ok,true,JSON.stringify(reply));assert.equal(reply.pointer,'written');
      f.config.layout={...f.config.layout,inbox:'Osorterat',folders:['own','Osorterat']};
      const [upgraded]=drive(engine,f.config,[{operation:'upgrade',request}],injection);
      assert.equal(upgraded.reply.ok,true,JSON.stringify(upgraded.reply));
    });
    test(`${engine}: POSIX refuses directory ${stage} ${error}` + (win32 ? ' (POSIX filesystem fixture; skipped on win32)' : ''), {skip:win32},async t=>{
      const f=await fixture(t);
      const [{reply}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'linux',error,stage});
      assert.equal(reply.ok,false);assert.equal(reply.effect,'unknown');
    });
  }
  test(`${engine}: win32 file fsync still fails closed`,async t=>{
    const f=await fixture(t);
    const [{reply}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32',error:'EPERM',stage:'sync',target:'file'});
    assert.equal(reply.ok,false);assert.equal(reply.code,'UNKNOWN');assert.equal(reply.effect,'unknown');
    await assert.rejects(readFile(join(f.root,f.config.marker)),{code:'ENOENT'});
  });
  test(`${engine}: win32 unexpected directory I/O failure stays closed`,async t=>{
    const f=await fixture(t),trace=join(f.parent,'faults.json');
    const [{reply}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32',error:'EIO',stage:'sync',trace,directoryOpen:engine==='python',...(engine==='python'?{nativeDirectoryError:'EACCES'}:{})});
    assert.equal(reply.ok,false);assert.equal(reply.code,'PARTIAL');
    assert.ok(JSON.parse(await readFile(trace,'utf8')).faults.includes('sync'),'The directory sync fault hook ran');
  });
}

for(const engine of ['node','python']) test(`${engine}: win32 internal state needs no POSIX chmod support`,async t=>{
  const f=await fixture(t);
  const [{reply}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32',noModes:true});
  assert.equal(reply.ok,true);assert.equal(reply.pointer,'written');
  const [pointer]=drive(engine,f.config,[{operation:'pointer',request:{stateDir:f.stateDir,allowedRoot:f.parent,marker:f.config.marker}}],{platform:'win32',noModes:true});
  assert.equal(pointer.reply.ok,true);assert.equal(pointer.reply.relative,'workspace');
});

for(const engine of ['node','python']) {
  test(`${engine}: win32 set-up works without O_NOFOLLOW`,async t=>{
    const f=await fixture(t);
    const [{reply}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32',noFollow:true});
    assert.equal(reply.ok,true,JSON.stringify(reply));assert.equal(reply.pointer,'written');
  });
  for(const kind of ['file','parent']) test(`${engine}: win32 refuses a ${kind} name-surrogate reparse point`,async t=>{
    const f=await fixture(t),source=join(f.parent,'source.txt');await writeFile(source,'Fabricated source.\n');
    f.config.layout.files=[{path:'own/source.txt',source}];
    const [{reply}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32',noFollow:true,reparse:kind==='file'?source:f.parent,reparseTag:kind==='file'?0xa000000c:0xa0000003});
    assert.equal(reply.ok,false);assert.equal(reply.effect,'none');
    await assert.rejects(readFile(join(f.root,f.config.marker)),{code:'ENOENT'});
  });
  test(`${engine}: win32 refuses a source swapped to a link before opening` + (win32 ? ' (file symlinks need privilege; no junction for files; skipped on win32)' : ''), {skip:win32},async t=>{
    const f=await fixture(t),source=join(f.parent,'source.txt'),outside=join(f.parent,'outside.txt');
    await writeFile(source,'Fabricated source.\n');await writeFile(outside,'Fabricated outside bytes.\n');
    f.config.layout.files=[{path:'own/source.txt',source}];
    const [{reply}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32',noFollow:true,swap:source,outside});
    assert.equal(reply.ok,false);assert.equal(reply.code,'LAYOUT_INVALID');assert.equal(reply.effect,'none');
    await assert.rejects(readFile(join(f.root,f.config.marker)),{code:'ENOENT'});
  });
  test(`${engine}: win32 refuses a volume with zero inode identities`,async t=>{
    const f=await fixture(t);
    const [{reply}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32',zeroIno:true});
    assert.equal(reply.ok,false,JSON.stringify(reply));assert.equal(reply.code,'DRIVE_UNSUPPORTED');assert.equal(Object.hasOwn(reply,'step'),false,'a drive refusal carries no step');assert.equal(reply.effect,'none');
  });
  test(`${engine}: win32 refuses a junction in the state directory`,async t=>{
    const f=await fixture(t),outside=join(f.parent,'outside-state');await mkdir(outside);await symlink(outside,f.stateDir,'junction');
    const [{reply}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32',noFollow:true});
    assert.equal(reply.ok,true);assert.equal(reply.pointer,'not-written');
    await assert.rejects(readFile(join(outside,'allowed-root')),{code:'ENOENT'});
  });
}

for(const engine of ['node','python']) test(`${engine}: win32 context refuses an existing reparse file`,async t=>{
  const f=await fixture(t),source=join(f.parent,'template.txt');await writeFile(source,'Fabricated template.\n');
  f.config.layout.files=[{path:'own/template.txt',source}];
  const [{reply:created}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32'});
  assert.equal(created.ok,true);
  const path=join(f.root,'own/context.md');await writeFile(path,'Fabricated existing document.\n');
  const declaration={creationPolicy:{trigger:'missing-required',include:'all-missing'},approvalPolicy:{missing:'pending',nonBoolean:'pending',error:'unknown'},presencePolicy:{unreadableInDescribe:'missing'},component:{id:'context',kind:'context',label:'Own',folder:'own'},documents:[
    {id:'context',kind:'context',label:'Context',path:'own/context.md',template:'own/template.txt',required:true,approvalRequired:false},
    {id:'statement',kind:'draft',label:'Statement',path:'own/statement.md',template:'own/template.txt',required:true,approvalRequired:true}]};
  const [{reply}]=drive(engine,f.config,[{operation:'context',root:f.root,declaration,request:{workspaceRef:created.workspace.ref,operationId:'fixture-context'}}],{platform:'win32',reparse:path});
  assert.equal(reply.ok,false);assert.equal(reply.code,'UNKNOWN');assert.equal(reply.effect,'none');assert.deepEqual(reply.created,[]);
});

for(const engine of ['node','python']) {
  for(const name of ['CON.txt','trailing.','trailing ']) test(`${engine}: win32 refuses workspace name ${JSON.stringify(name)} before writing`,async t=>{
    const f=await fixture(t),location=join(f.parent,name);
    const [{reply}]=drive(engine,f.config,[{request:{location},askHost:'accept'}],{platform:'win32'});
    assert.equal(reply.code,'LOCATION_INVALID');assert.equal(reply.effect,'none');
    await assert.rejects(readFile(join(location,f.config.marker)),{code:'ENOENT'});
  });
  for(const kind of ['folders','files','marker','registry']) test(`${engine}: win32 refuses a case-insensitive ${kind} collision`,async t=>{
    const f=await fixture(t),source=join(f.parent,'source.txt');await writeFile(source,'Fabricated source.\n');
    if(kind==='folders') f.config.layout.folders.push('OWN');
    if(kind==='files') f.config.layout.files=[{path:'own/one.txt',source},{path:'own/ONE.txt',source}];
    if(kind==='marker') f.config.layout.files=[{path:'.FIXTURE.JSON',source}];
    if(kind==='registry') f.config.markers.push({service:'other',path:'.FIXTURE.JSON'});
    const [{reply}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32'});
    assert.equal(reply.code,'LAYOUT_INVALID');assert.equal(reply.effect,'none');
    await assert.rejects(readFile(join(f.root,f.config.marker)),{code:'ENOENT'});
  });
}

for(const engine of ['node','python']) test(`${engine}: win32 context refuses case-insensitive document collisions`,async t=>{
  const f=await fixture(t),source=join(f.parent,'template.txt');await writeFile(source,'Fabricated template.\n');
  f.config.layout.files=[{path:'own/template.txt',source}];
  const [{reply:created}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32'});
  const declaration={creationPolicy:{trigger:'missing-required',include:'all-missing'},approvalPolicy:{missing:'pending',nonBoolean:'pending',error:'unknown'},presencePolicy:{unreadableInDescribe:'missing'},component:{id:'context',kind:'context',label:'Own',folder:'own'},documents:[
    {id:'context',kind:'context',label:'Context',path:'own/context.md',template:'own/template.txt',required:true,approvalRequired:false},
    {id:'statement',kind:'draft',label:'Statement',path:'own/CONTEXT.md',template:'own/template.txt',required:true,approvalRequired:true}]};
  const [{reply}]=drive(engine,f.config,[{operation:'context',root:f.root,declaration,request:{workspaceRef:created.workspace.ref,operationId:'fixture-context'}}],{platform:'win32'});
  assert.equal(reply.thrown,'Invalid configuration');
});

for(const engine of ['node','python']) {
  for(const error of ['EBUSY','EPERM','EACCES']) for(const temporary of [true,false]) test(`${engine}: win32 ${temporary?'retries transient':'bounds persistent'} rename ${error}`,async t=>{
    const f=await fixture(t),request={location:f.root};
    f.config.language='en';
    assert.equal(drive(engine,f.config,[{request,askHost:'accept'}])[0].reply.ok,true);
    const marker=join(f.root,f.config.marker),before=await readFile(marker),trace=join(f.parent,'trace.json');
    f.config.layout={...f.config.layout,inbox:'Osorterat',folders:['own','Osorterat']};
    const [{reply}]=drive(engine,f.config,[{operation:'upgrade',request}],{platform:'win32',renameTarget:marker,renameError:error,failRenames:temporary?2:99,trace});
    assert.equal(reply.ok,temporary,JSON.stringify(reply));
    const {attempts}=JSON.parse(await readFile(trace,'utf8'));assert.equal(attempts.length,temporary?3:4);
    for(let i=1;i<attempts.length;i++) assert.ok(attempts[i]-attempts[i-1]>=8*2**(i-1),'bounded backoff between attempts');
    if(!temporary) {assert.equal(reply.code,'PARTIAL');assert.equal(reply.message,'Another program has the file open.');assert.deepEqual(await readFile(marker),before);}
  });
  test(`${engine}: replacement works when Windows rename cannot overwrite an existing file`,async t=>{
    const f=await fixture(t),request={location:f.root};
    assert.equal(drive(engine,f.config,[{request,askHost:'accept'}])[0].reply.ok,true);
    f.config.layout={...f.config.layout,inbox:'Osorterat',folders:['own','Osorterat']};
    const [{reply}]=drive(engine,f.config,[{operation:'upgrade',request}],{platform:'win32',windowsRename:true});
    assert.equal(reply.ok,true,JSON.stringify(reply));
  });
  test(`${engine}: POSIX rename errors get no Windows retry` + (win32 ? ' (POSIX filesystem fixture; skipped on win32)' : ''), {skip:win32},async t=>{
    const f=await fixture(t),request={location:f.root};
    assert.equal(drive(engine,f.config,[{request,askHost:'accept'}])[0].reply.ok,true);
    f.config.layout={...f.config.layout,inbox:'Osorterat',folders:['own','Osorterat']};
    const trace=join(f.parent,'trace.json');
    const [{reply}]=drive(engine,f.config,[{operation:'upgrade',request}],{platform:'linux',renameTarget:join(f.root,f.config.marker),renameError:'EPERM',failRenames:99,trace});
    assert.equal(reply.ok,false);assert.equal(reply.code,'PARTIAL');assert.equal(JSON.parse(await readFile(trace,'utf8')).attempts.length,1);
  });
  for(const kind of ['pointer','allowed-root']) test(`${engine}: win32 reports a held-open ${kind} without replacing it`,async t=>{
    const f=await fixture(t),request={location:f.root};
    f.config.language='en';
    assert.equal(drive(engine,f.config,[{request,askHost:'accept'}])[0].reply.ok,true);
    const file=join(f.stateDir,kind==='pointer'?createHash('sha256').update(f.parent).digest('hex'):'allowed-root');
    await writeFile(file,kind==='pointer'?'other-workspace':f.parent);const before=await readFile(file);
    const chosen=join(f.parent,'chosen');await mkdir(chosen);
    if(kind==='allowed-root') delete f.config.allowedRoot;
    const [{reply}]=drive(engine,f.config,[{request:kind==='pointer'?request:{root:chosen},askHost:'accept'}],{platform:'win32',home:f.parent,renameTarget:file,renameError:'EBUSY',failRenames:99});
    assert.equal(reply.message,'Another program has the file open.');assert.deepEqual(await readFile(file),before);
    if(kind==='pointer') {assert.equal(reply.ok,true);assert.equal(reply.pointer,'not-written');} else {assert.equal(reply.ok,false);assert.equal(reply.code,'UNKNOWN');}
  });
}

for(const engine of ['node','python']) {
  test(`${engine}: win32 writes generated documents with LF and preserves installed template bytes`,async t=>{
    const f=await fixture(t),source=join(f.parent,'template.txt'),bytes=Buffer.from('Fabricated template.\r\nSecond line.\r\n');
    await writeFile(source,bytes);f.config.layout.files=[{path:'own/template.txt',source}];
    const [{reply:created}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32'});
    assert.equal(created.ok,true);assert.deepEqual(await readFile(join(f.root,'own/template.txt')),bytes);
    for(const file of [f.config.marker,'.init-workspace-reservation.json']) assert.equal((await readFile(join(f.root,file))).includes(13),false);
    const declaration={creationPolicy:{trigger:'missing-required',include:'all-missing'},approvalPolicy:{missing:'pending',nonBoolean:'pending',error:'unknown'},presencePolicy:{unreadableInDescribe:'missing'},component:{id:'context',kind:'context',label:'Own',folder:'own'},documents:[
      {id:'context',kind:'context',label:'Context',path:'own/context.md',template:'own/template.txt',required:true,approvalRequired:false},
      {id:'statement',kind:'draft',label:'Statement',path:'own/statement.md',template:'own/template.txt',required:true,approvalRequired:true}]};
    const [{reply}]=drive(engine,f.config,[{operation:'context',root:f.root,declaration,request:{workspaceRef:created.workspace.ref,operationId:'fixture-context'},askHost:'accept'}],{platform:'win32'});
    assert.equal(reply.ok,true,JSON.stringify(reply));
    assert.equal(await readFile(join(f.root,'own/context.md'),'utf8'),'Fabricated template.\nSecond line.\n');
    assert.equal(await readFile(join(f.root,'own/statement.md'),'utf8'),'Fabricated template.\nSecond line.\n');
    const pointer=join(f.stateDir,createHash('sha256').update(f.parent).digest('hex'));
    assert.equal(await readFile(pointer,'utf8'),'workspace');
    assert.deepEqual(await readFile(source),bytes);assert.deepEqual(await readFile(join(f.root,'own/template.txt')),bytes);
  });
  test(`${engine}: win32 JSON readers accept CRLF and upgrades preserve existing formatting`,async t=>{
    const f=await fixture(t),request={location:f.root};assert.equal(drive(engine,f.config,[{request,askHost:'accept'}])[0].reply.ok,true);
    let before;
    for(const file of [f.config.marker,'.init-workspace-reservation.json']) {
      const path=join(f.root,file),text=JSON.stringify(JSON.parse(await readFile(path,'utf8')),null,2).replaceAll('\n','\r\n')+'\r\n';
      await writeFile(path,text);if(file===f.config.marker) before=text;
    }
    const [{reply:described}]=drive(engine,f.config,[{operation:'describe',request}],{platform:'win32'});assert.equal(described.ok,true);
    f.config.layout={...f.config.layout,inbox:'Osorterat',folders:['own','Osorterat']};
    const [{reply}]=drive(engine,f.config,[{operation:'upgrade',request}],{platform:'win32'});assert.equal(reply.ok,true);
    assert.equal((await readFile(join(f.root,f.config.marker),'utf8')).replace(',"Osorterat"',''),before);
  });
  for(const ending of ['\n','\r\n']) test(`${engine}: win32 state lines retain their strict no-newline format (${JSON.stringify(ending)})`,async t=>{
    const f=await fixture(t);assert.equal(drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}])[0].reply.ok,true);
    const pointer=join(f.stateDir,createHash('sha256').update(f.parent).digest('hex'));await writeFile(pointer,'workspace'+ending);
    const [{reply}]=drive(engine,f.config,[{operation:'pointer',request:{stateDir:f.stateDir,allowedRoot:f.parent,marker:f.config.marker}}],{platform:'win32'});
    assert.equal(reply.code,'POINTER_INVALID');
  });
}

for(const engine of ['node','python']) {
  test(`${engine}: win32 refuses an unreadable path component before writing`,async t=>{
    const f=await fixture(t);
    const [{reply}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32',unreadable:f.parent});
    assert.equal(reply.code,'LOCATION_INVALID');assert.equal(reply.effect,'none');
  });
  test(`${engine}: win32 refuses a hard-linked package source`,async t=>{
    const f=await fixture(t),source=join(f.parent,'source.txt');await writeFile(source,'Fabricated source.\n');await link(source,join(f.parent,'alias'));
    f.config.layout.files=[{path:'own/source.txt',source}];
    const [{reply}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32'});
    assert.equal(reply.code,'LAYOUT_INVALID');assert.equal(reply.effect,'none');
  });
  test(`${engine}: win32 retains non-zero opened-file inode checks`,async t=>{
    const f=await fixture(t),source=join(f.parent,'source.txt');await writeFile(source,'Fabricated source.\n');f.config.layout.files=[{path:'own/source.txt',source}];
    const [{reply}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32',wrongInode:source});
    assert.equal(reply.code,'LAYOUT_INVALID');assert.equal(reply.effect,'none');
  });
}
for(const [creator,reader] of [['node','python'],['python','node']]) test(`win32 ${creator}-${reader}: recognition and inbox upgrade preserve engine parity`,async t=>{
  const f=await fixture(t),request={location:f.root},injection={platform:'win32',noFollow:true,noModes:true,error:'EPERM',stage:'open'};
  const [{reply:created}]=drive(creator,f.config,[{request,askHost:'accept'}],injection);assert.equal(created.ok,true);assert.equal(created.pointer,'written');
  const [{reply:described}]=drive(reader,f.config,[{operation:'describe',request}],injection);assert.equal(described.ok,true);assert.equal(described.workspace,created.workspace.ref);
  f.config.layout={...f.config.layout,inbox:'Osorterat',folders:['own','Osorterat']};
  const [{reply:upgraded}]=drive(reader,f.config,[{operation:'upgrade',request}],injection);assert.equal(upgraded.ok,true);assert.deepEqual(upgraded.created,['Osorterat']);
  const marker=join(f.root,f.config.marker),before=await readFile(marker);
  const [{reply:reopened}]=drive(creator,f.config,[{operation:'describe',request}],injection);assert.equal(reopened.ok,true);assert.equal(reopened.workspace,created.workspace.ref);assert.deepEqual(await readFile(marker),before);
});

for(const engine of ['node','python']) {
  for(const kind of ['file','parent']) test(`${engine}: win32 permits a ${kind} cloud placeholder with an unchanged realpath`,async t=>{
    const f=await fixture(t),source=join(f.parent,'source.txt');await writeFile(source,'Fabricated source.\n');f.config.layout.files=[{path:'own/source.txt',source}];
    const [{reply}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32',cloud:[kind==='file'?source:f.parent]});
    assert.equal(reply.ok,true,JSON.stringify(reply));assert.equal(reply.pointer,'written');assert.equal(await readFile(join(f.root,'own/source.txt'),'utf8'),'Fabricated source.\n');
  });
  test(`${engine}: win32 refuses a redirected parent even when lstat reports no symbolic link`,async t=>{
    const f=await fixture(t),parent=join(f.parent,'source-folder'),outside=join(f.parent,'outside');await mkdir(parent);await mkdir(outside);
    const source=join(parent,'source.txt');await writeFile(source,'Fabricated source.\n');f.config.layout.files=[{path:'own/source.txt',source}];
    const [{reply}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32',cloud:[parent],redirect:parent,outside});
    assert.equal(reply.code,'LAYOUT_INVALID');assert.equal(reply.effect,'none');
  });
}

for(const engine of ['node','python']) for(const stage of ['stat','close']) test(`${engine}: win32 directory ${stage} failures are outside the sync exception`,async t=>{
  const f=await fixture(t),trace=join(f.parent,'faults.json');
  const [{reply}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32',error:'EPERM',stage,trace,directoryOpen:engine==='python',...(engine==='python'?{nativeDirectoryError:'EACCES'}:{})});
  assert.equal(reply.ok,false);assert.equal(reply.code,'PARTIAL');assert.equal(reply.effect,'unknown');
  assert.ok(JSON.parse(await readFile(trace,'utf8')).faults.includes(stage),`The directory ${stage} fault hook ran`);
});

for(const engine of ['node','python']) {
  test(`${engine}: win32 refuses a workspace path beyond 260 characters with fixed text`,async t=>{
    const f=await fixture(t),location=join(f.parent,'x'.repeat(270-f.parent.length));
    const [{reply}]=drive(engine,f.config,[{request:{location},askHost:'accept'}],{platform:'win32'});
    assert.equal(reply.ok,false);assert.equal(reply.effect,'none');assert.match(reply.message,/260/);assert.deepEqual(reply.created,[]);
  });
  test(`${engine}: win32 checks installed paths before the first write`,async t=>{
    const f=await fixture(t),source=join(f.parent,'source.txt');await writeFile(source,'Fabricated source.\n');
    f.config.layout.files=[{path:'own/'+'x'.repeat(270-f.root.length),source}];
    const [{reply}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32'});
    assert.equal(reply.ok,false);assert.equal(reply.effect,'none');assert.match(reply.message,/260/);assert.deepEqual(reply.created,[]);
  });
  test(`${engine}: win32 keeps replacement temporaries short and in the destination folder`,async t=>{
    const f=await fixture(t),request={location:f.root},trace=join(f.parent,'trace.json');
    assert.equal(drive(engine,f.config,[{request,askHost:'accept'}],{platform:'win32',trace})[0].reply.ok,true);
    const pointer=JSON.parse(await readFile(trace,'utf8')).moves;
    const chosen=join(f.parent,'chosen');await mkdir(chosen);const chosenConfig={...f.config};delete chosenConfig.allowedRoot;
    assert.equal(drive(engine,chosenConfig,[{request:{root:chosen},askHost:'accept'}],{platform:'win32',home:f.parent,trace})[0].reply.ok,true);
    const allowedRoot=JSON.parse(await readFile(trace,'utf8')).moves;
    f.config.layout={...f.config.layout,inbox:'Osorterat',folders:['own','Osorterat']};
    assert.equal(drive(engine,f.config,[{operation:'upgrade',request}],{platform:'win32',trace})[0].reply.ok,true);
    const marker=JSON.parse(await readFile(trace,'utf8')).moves;
    for(const group of [pointer,allowedRoot,marker]) {assert.equal(group.length,1);for(const [source,target] of group) {assert.equal(source.slice(0,source.lastIndexOf('/')),target.slice(0,target.lastIndexOf('/')));assert.ok(source.split('/').at(-1).length<=26);assert.match(source,/\.tmp$/);}}
  });
  for(const source of ['antivirus','indexer']) test(`${engine}: win32 ${source} locks use bounded sharing retries`,async t=>{
    const f=await fixture(t),request={location:f.root};assert.equal(drive(engine,f.config,[{request,askHost:'accept'}])[0].reply.ok,true);
    f.config.language='en';
    f.config.layout={...f.config.layout,inbox:'Osorterat',folders:['own','Osorterat']};
    const trace=join(f.parent,'trace.json');
    const [{reply}]=drive(engine,f.config,[{operation:'upgrade',request}],{platform:'win32',renameTarget:join(f.root,f.config.marker),renameError:source==='antivirus'?'EPERM':'EACCES',failRenames:99,trace});
    assert.equal(reply.code,'PARTIAL');assert.equal(reply.message,'Another program has the file open.');assert.equal(JSON.parse(await readFile(trace,'utf8')).attempts.length,4);
  });
}

for(const engine of ['node','python']) test(`${engine}: win32 context rejects a long document path before creating anything`,async t=>{
  const f=await fixture(t),source=join(f.parent,'template.txt');await writeFile(source,'Fabricated template.\n');f.config.layout.files=[{path:'own/template.txt',source}];
  const [{reply:created}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32'});assert.equal(created.ok,true);
  const declaration={creationPolicy:{trigger:'missing-required',include:'all-missing'},approvalPolicy:{missing:'pending',nonBoolean:'pending',error:'unknown'},presencePolicy:{unreadableInDescribe:'missing'},component:{id:'context',kind:'context',label:'Own',folder:'own'},documents:[
    {id:'context',kind:'context',label:'Context',path:'own/'+'x'.repeat(270-f.root.length),template:'own/template.txt',required:true,approvalRequired:false},
    {id:'statement',kind:'draft',label:'Statement',path:'own/statement.md',template:'own/template.txt',required:true,approvalRequired:true}]};
  const [{reply}]=drive(engine,f.config,[{operation:'context',root:f.root,declaration,request:{workspaceRef:created.workspace.ref,operationId:'fixture-context'},askHost:'accept'}],{platform:'win32'});
  assert.equal(reply.ok,false);assert.equal(reply.effect,'none');assert.match(reply.message,/260/);assert.deepEqual(reply.created,[]);
});

for(const engine of ['node','python']) {
  test(`${engine}: win32 pointer readers name the 260-character limit`,async t=>{
    const f=await fixture(t),stateDir=join(f.parent,'s'.repeat(205-f.parent.length));
    const [{reply}]=drive(engine,f.config,[{operation:'pointer',request:{stateDir,allowedRoot:f.parent,marker:f.config.marker}}],{platform:'win32'});
    assert.equal(reply.ok,false);assert.match(reply.message,/260/);
  });
  test(`${engine}: POSIX retains paths beyond the Windows limit` + (win32 ? ' (POSIX filesystem fixture; skipped on win32)' : ''), {skip:win32},async t=>{
    const f=await fixture(t),location=join(f.parent,'x'.repeat(270-f.parent.length));
    const [{reply}]=drive(engine,f.config,[{request:{location},askHost:'accept'}],{platform:'linux'});
    assert.equal(reply.ok,true,JSON.stringify(reply));
  });
}

for(const engine of ['node','python']) for(const field of ['root','location']) test(`${engine}: win32 refuses UNC ${field} paths with an explicit refusal`,async t=>{
  const f=await fixture(t);
  const [{reply}]=drive(engine,f.config,[{request:{[field]:'\\\\server\\share\\Work'},askHost:'accept'}],{platform:'win32'});
  assert.equal(reply.ok,false);assert.equal(reply.effect,'none');assert.match(reply.message,/UNC/);assert.deepEqual(reply.created,[]);
});

for(const engine of ['node','python']) {
  test(`${engine}: win32 refuses a UNC profile proposal without an uncaught error`,async t=>{
    const f=await fixture(t);delete f.config.allowedRoot;
    const [{reply}]=drive(engine,f.config,[{request:{}}],{platform:'win32',home:'\\\\server\\share\\Fixture'});
    assert.equal(reply.ok,false);assert.match(reply.message,/UNC/);assert.equal(reply.effect,'none');
  });
  test(`${engine}: win32 pointer readers refuse UNC state paths without an uncaught error`,async t=>{
    const f=await fixture(t);
    const [{reply}]=drive(engine,f.config,[{operation:'pointer',request:{stateDir:'\\\\server\\share\\state',allowedRoot:f.parent,marker:f.config.marker}}],{platform:'win32'});
    assert.equal(reply.ok,false);assert.match(reply.message,/UNC/);
  });
}

for(const engine of ['node','python']) for(const timing of ['existing','appeared']) test(`${engine}: win32 context refuses a redirected ${timing} document leaf`,async t=>{
  const f=await fixture(t),source=join(f.parent,'template.txt'),outside=join(f.parent,'outside.txt');
  await writeFile(source,'Fabricated template.\n');await writeFile(outside,'Fabricated outside.\n');f.config.layout.files=[{path:'own/template.txt',source}];
  const [{reply:created}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32'});assert.equal(created.ok,true);
  const declaration={creationPolicy:{trigger:'missing-required',include:'all-missing'},approvalPolicy:{missing:'pending',nonBoolean:'pending',error:'unknown'},presencePolicy:{unreadableInDescribe:'missing'},component:{id:'context',kind:'context',label:'Own',folder:'own'},documents:[
    {id:'context',kind:'context',label:'Context',path:'own/context.md',template:'own/template.txt',required:true,approvalRequired:false},
    {id:'statement',kind:'draft',label:'Statement',path:'own/statement.md',template:'own/template.txt',required:true,approvalRequired:true}]};
  const target=join(f.root,'own/context.md'),injection={platform:'win32',redirect:target,outside};
  if(timing==='existing') {
    await writeFile(target,'Fabricated existing.\n');
    const [{reply:described}]=drive(engine,f.config,[{operation:'describe_context',root:f.root,declaration}],injection);
    assert.equal(described.component.documents[0].present,false);
  }
  const [{reply}]=drive(engine,f.config,[{operation:'context',root:f.root,declaration,request:{workspaceRef:created.workspace.ref,operationId:'fixture-context'},askHost:'accept',
    ...(timing==='appeared'?{appear:{at:'confirmed',path:'own/context.md',text:'Fabricated concurrent.\n'}}:{})}],injection);
  assert.equal(reply.ok,false);assert.equal(reply.code,'UNKNOWN');assert.equal(reply.effect,timing==='existing'?'none':'unknown');assert.deepEqual(reply.existing,[]);
  await assert.rejects(readFile(join(f.root,'own/statement.md')),{code:'ENOENT'});assert.equal(await readFile(outside,'utf8'),'Fabricated outside.\n');
});

for(const engine of ['node','python']) test(`${engine}: win32 accepts a relative package source`,async t=>{
  const f=await fixture(t);await writeFile(join(f.parent,'README.md'),'Fabricated package source.\n');
  f.config.layout.files=[{path:'own/source.txt',source:'README.md'}];
  const [{reply}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32',cwd:f.parent});
  assert.equal(reply.ok,true,JSON.stringify(reply));assert.equal(await readFile(join(f.root,'own/source.txt'),'utf8'),'Fabricated package source.\n');
});

for(const engine of ['node','python']) test(`${engine}: win32 accepts the proposed root with lower-case spelling`,async t=>{
  const f=await fixture(t);delete f.config.allowedRoot;
  const [{reply}]=drive(engine,f.config,[{request:{root:join(f.parent,'workspace')},askHost:'accept'}],{platform:'win32',home:f.parent});
  assert.equal(reply.ok,true,JSON.stringify(reply));assert.equal(reply.rootChosen,true);assert.equal(reply.allowedRoot,join(f.parent,'Workspace'));
});

for(const engine of ['node','python']) test(`${engine}: win32 recognises an already recorded inbox regardless of case`,async t=>{
  const f=await fixture(t),request={location:f.root};f.config.layout={...f.config.layout,inbox:'osorterat',folders:['own','osorterat']};
  assert.equal(drive(engine,f.config,[{request,askHost:'accept'}],{platform:'win32'})[0].reply.ok,true);
  await mkdir(join(f.root,'Osorterat'),{recursive:true});await writeFile(join(f.root,'Osorterat','fabricated.txt'),'Fabricated material.\n');
  f.config.layout={...f.config.layout,inbox:'Osorterat',folders:['own','Osorterat']};
  const marker=join(f.root,f.config.marker),reservation=join(f.root,'.init-workspace-reservation.json'),before=await readFile(marker),pair=await readFile(reservation);
  const [{reply,events}]=drive(engine,f.config,[{operation:'upgrade',request}],{platform:'win32'});
  assert.equal(reply.ok,true,JSON.stringify(reply));assert.equal(reply.alreadyUpgraded,true);assert.deepEqual(reply.created,[]);assert.deepEqual(events,[]);
  assert.deepEqual(await readFile(marker),before);assert.deepEqual(await readFile(reservation),pair);assert.equal(await readFile(join(f.root,'Osorterat','fabricated.txt'),'utf8'),'Fabricated material.\n');
});

const WINDOWS_LIMIT_TEXT='Windows paths are limited to 260 characters and names to 255 characters; extended-length paths are not supported.';
for(const engine of ['node','python']) for(const field of ['folder','file','inbox','marker','rootName','workspaceName']) test(`${engine}: win32 names the fixed limits for an overlong declared ${field}`,async t=>{
  const f=await fixture(t),name='x'.repeat(256),source=join(f.parent,'source.txt');await writeFile(source,'Fabricated source.\n');
    f.config.language='en';
  if(field==='folder') f.config.layout.folders.push(name);
  if(field==='file') f.config.layout.files=[{path:'own/'+name,source}];
  if(field==='inbox') {f.config.layout.inbox=name;f.config.layout.folders.push(name);}
  if(field==='marker') {f.config.marker=name;f.config.markers=[{service:'fixture',path:name}];}
  if(['rootName','workspaceName'].includes(field)) f.config[field]=name;
  const [{reply}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32'});
  assert.equal(reply.ok,false);assert.equal(reply.effect,'none');assert.equal(reply.message,WINDOWS_LIMIT_TEXT);assert.deepEqual(reply.created,[]);
  await assert.rejects(readFile(join(f.root,'.init-workspace-reservation.json')),{code:'ENOENT'});
});
for(const engine of ['node','python']) for(const field of ['path','template']) test(`${engine}: win32 names the fixed limits for an overlong context ${field}`,async t=>{
  const f=await fixture(t),source=join(f.parent,'template.txt');await writeFile(source,'Fabricated template.\n');f.config.layout.files=[{path:'own/template.txt',source}];
    f.config.language='en';
  const [{reply:created}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32'});assert.equal(created.ok,true);
  const declaration={creationPolicy:{trigger:'missing-required',include:'all-missing'},approvalPolicy:{missing:'pending',nonBoolean:'pending',error:'unknown'},presencePolicy:{unreadableInDescribe:'missing'},component:{id:'context',kind:'context',label:'Own',folder:'own'},documents:[
    {id:'context',kind:'context',label:'Context',path:'own/context.md',template:'own/template.txt',required:true,approvalRequired:false},
    {id:'statement',kind:'draft',label:'Statement',path:'own/statement.md',template:'own/template.txt',required:true,approvalRequired:true}]};
  declaration.documents[0][field]='own/'+'x'.repeat(256);
  const [{reply}]=drive(engine,f.config,[{operation:'context',root:f.root,declaration,request:{workspaceRef:created.workspace.ref,operationId:'fixture-context'},askHost:'accept'}],{platform:'win32'});
  assert.equal(reply.ok,false);assert.equal(reply.effect,'none');assert.equal(reply.message,WINDOWS_LIMIT_TEXT);assert.deepEqual(reply.created,[]);
  await assert.rejects(readFile(join(f.root,'own/statement.md')),{code:'ENOENT'});
});

for(const engine of ['node','python']) test(`${engine}: win32 declared-name limits are independent of the process working folder`,async t=>{
  const f=await fixture(t),cwd=join(f.parent,'d'.repeat(100),'d'.repeat(100));await mkdir(cwd,{recursive:true});
  const [{reply}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32',cwd});
  assert.equal(reply.ok,true,JSON.stringify(reply));
});

const DRIVE_TEXT={sv:'Den här typen av enhet stöds inte. Välj en mapp på datorns egen disk.',en:"This kind of drive is not supported. Choose a folder on the computer's own disk."};
for(const engine of ['node','python']) for(const language of ['sv','en']) for(const target of ['root','workspace','state','state-file']) test(`${engine}: win32 refuses zero inode ${target} with fixed ${language} text before writing`,async t=>{
  const f=await fixture(t);f.config.language=language;
  await mkdir(f.root);await mkdir(f.stateDir);
  const stateFile=join(f.stateDir,'allowed-root');await writeFile(stateFile,f.parent);
  let request={location:f.root},path=target==='root'?f.parent:target==='workspace'?f.root:target==='state'?f.stateDir:stateFile;
  if(target==='root') request={root:f.parent};
  if(target==='state-file') delete f.config.allowedRoot;
  const [{reply}]=drive(engine,f.config,[{request,askHost:'accept'}],{platform:'win32',zeroIno:path});
  assert.equal(reply.ok,false,JSON.stringify(reply));assert.equal(reply.code,'DRIVE_UNSUPPORTED');assert.equal(Object.hasOwn(reply,'step'),false,'a drive refusal carries no step');assert.equal(reply.message,DRIVE_TEXT[language]);assert.equal(reply.effect,'none');assert.deepEqual(reply.created,[]);
  await assert.rejects(readFile(join(f.root,f.config.marker)),{code:'ENOENT'});
});

test('unsupported-drive texts match the specification byte for byte',async()=>{
  const spec=await readFile(new URL('../../INIT-SPEC.md',import.meta.url),'utf8');
  const match=spec.match(/The fixed text is Swedish “([^”]+)” or English “([^”]+)”/);
  assert.ok(match,'the identity paragraph names both fixed texts');
  for(const [index,language] of ['sv','en'].entries()) assert.deepEqual(Buffer.from(match[index+1],'utf8'),Buffer.from(DRIVE_TEXT[language],'utf8'));
});

for(const engine of ['node','python']) for(const language of ['sv','en']) for(const remembered of [false,true]) test(`${engine}: win32 preflights a zero-inode pointer under a ${remembered?'remembered':'configured'} root before creating anything (${language})`,async t=>{
  const f=await fixture(t);f.config.language=language;
  await mkdir(f.stateDir);
  const pointer=join(f.stateDir,createHash('sha256').update(f.parent).digest('hex'));
  await writeFile(pointer,'previous-workspace');
  if(remembered) {await writeFile(join(f.stateDir,'allowed-root'),f.parent);delete f.config.allowedRoot;}
  const before=await readdir(f.parent),stateBefore=await readdir(f.stateDir);
  const [{reply,events}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32',zeroIno:pointer});
  assert.equal(reply.code,'DRIVE_UNSUPPORTED',JSON.stringify(reply));assert.equal(Object.hasOwn(reply,'step'),false,'a drive refusal carries no step');assert.equal(reply.effect,'none');assert.equal(reply.message,DRIVE_TEXT[language]);assert.deepEqual(reply.created,[]);assert.deepEqual(events,[]);
  assert.deepEqual(await readdir(f.parent),before);assert.deepEqual(await readdir(f.stateDir),stateBefore);assert.equal(await readFile(pointer,'utf8'),'previous-workspace');
});

for(const engine of ['node','python']) test(`${engine}: win32 preflights an existing allowed-root line before creating a chosen root`,async t=>{
  const f=await fixture(t);await mkdir(f.stateDir);
  const line=join(f.stateDir,'allowed-root');await writeFile(line,f.parent);
  const [{reply,events}]=drive(engine,f.config,[{request:{root:join(f.parent,'Workspace')},askHost:'accept'}],{platform:'win32',zeroIno:line,home:f.parent});
  assert.equal(reply.code,'DRIVE_UNSUPPORTED',JSON.stringify(reply));assert.equal(Object.hasOwn(reply,'step'),false,'a drive refusal carries no step');assert.equal(reply.effect,'none');assert.equal(reply.message,DRIVE_TEXT.sv);assert.deepEqual(reply.created,[]);assert.deepEqual(events,[]);
  assert.deepEqual(await readdir(f.parent),['state']);assert.equal(await readFile(line,'utf8'),f.parent);
});

for(const engine of ['node','python']) for(const language of ['sv','en']) for(const operation of ['init','describe','upgrade']) for(const target of ['reservation','held-reservation','held-marker']) test(`${engine}: ${operation} preserves the ${language} drive refusal for ${target}`,async t=>{
  const f=await fixture(t),request={location:f.root};f.config.language=language;
  assert.equal(drive(engine,f.config,[{request,askHost:'accept'}])[0].reply.ok,true);
  const marker=join(f.root,f.config.marker),reservation=join(f.root,'.init-workspace-reservation.json');
  const before=await readFile(marker),pair=await readFile(reservation),entries=await readdir(f.root);
  if(operation==='upgrade') f.config.layout={...f.config.layout,inbox:'Osorterat',folders:['own','Osorterat']};
  const injection={platform:'win32',...(target==='reservation'?{zeroIno:reservation}:{zeroHeld:target==='held-marker'?marker:reservation})};
  const [{reply,events}]=drive(engine,f.config,[{operation,request}],injection);
  assert.equal(reply.code,'DRIVE_UNSUPPORTED',JSON.stringify(reply));assert.equal(Object.hasOwn(reply,'step'),false,'a drive refusal carries no step');assert.equal(reply.message,DRIVE_TEXT[language]);assert.equal(reply.effect,'none');assert.deepEqual(events,[]);
  if(operation!=='describe') assert.deepEqual(reply.created,[]);
  assert.deepEqual(await readFile(marker),before);assert.deepEqual(await readFile(reservation),pair);assert.deepEqual(await readdir(f.root),entries);
});

for(const engine of ['node','python']) for(const operation of ['init','describe','upgrade']) for(const target of ['reservation','progress-folder','progress-file']) test(`${engine}: ${operation} preserves a drive refusal while recognising partial ${target}`,async t=>{
  const f=await fixture(t),request={location:f.root},source=join(f.parent,'source.txt');await writeFile(source,'Fabricated source.\n');
  f.config.layout.files=[{path:'own/source.txt',source}];
  const [{reply:partial}]=drive(engine,f.config,[{request,askHost:'accept',failAfter:'file:own/source.txt'}]);assert.equal(partial.code,'PARTIAL');
  const reservation=join(f.root,'.init-workspace-reservation.json');
  if(operation==='upgrade') {f.config.layout={...f.config.layout,inbox:'Osorterat',folders:['own','Osorterat']};await mkdir(join(f.root,'Osorterat'));}
  const injection={platform:'win32',...(target==='reservation'?{zeroHeld:reservation}:{zeroIno:join(f.root,target==='progress-folder'?'own':'own/source.txt'),zeroAfterOpen:reservation})};
  const [{reply}]=drive(engine,f.config,[{operation,request}],injection);
  assert.equal(reply.code,'DRIVE_UNSUPPORTED',JSON.stringify(reply));assert.equal(Object.hasOwn(reply,'step'),false,'a drive refusal carries no step');assert.equal(reply.message,DRIVE_TEXT.sv);assert.equal(reply.effect,'none');
});

for(const engine of ['node','python']) for(const operation of ['init','describe','upgrade']) test(`${engine}: ${operation} preserves a drive refusal when checking installed folders`,async t=>{
  const f=await fixture(t),request={location:f.root};assert.equal(drive(engine,f.config,[{request,askHost:'accept'}])[0].reply.ok,true);
  if(operation==='upgrade') f.config.layout={...f.config.layout,inbox:'Osorterat',folders:['own','Osorterat']};
  const [{reply}]=drive(engine,f.config,[{operation,request}],{platform:'win32',zeroIno:join(f.root,'own'),zeroAfterOpen:join(f.root,f.config.marker)});
  assert.equal(reply.code,'DRIVE_UNSUPPORTED',JSON.stringify(reply));assert.equal(Object.hasOwn(reply,'step'),false,'a drive refusal carries no step');assert.equal(reply.message,DRIVE_TEXT.sv);assert.equal(reply.effect,'none');
});

for(const engine of ['node','python']) for(const operation of ['init','describe','upgrade']) for(const kind of ['marker','layout']) test(`${engine}: ${operation} preserves a drive refusal during legacy ${kind} recognition`,async t=>{
  const f=await fixture(t);await mkdir(f.root);await mkdir(join(f.root,'own'));
  const path=kind==='marker'?'.legacy.json':'own/legacy.json';await writeFile(join(f.root,path),'{"fixture":true,"mode":"local"}');
  f.config.legacy=[{id:'fixture-legacy',kind,scopes:f.config.layout.scopes,...(kind==='marker'?{path,fields:['fixture']}:{folders:['own'],requiredFiles:[{path,fields:['fixture']}]})}];
  let request={location:f.root};
  if(kind==='layout') {f.config.mode='box';f.config.boxRoot=f.root;request={};}
  if(operation==='upgrade') f.config.layout={...f.config.layout,inbox:'Osorterat',folders:['own','Osorterat']};
  const [{reply}]=drive(engine,f.config,[{operation,request}],{platform:'win32',zeroHeld:join(f.root,path)});
  assert.equal(reply.code,'DRIVE_UNSUPPORTED',JSON.stringify(reply));assert.equal(Object.hasOwn(reply,'step'),false,'a drive refusal carries no step');assert.equal(reply.message,DRIVE_TEXT.sv);assert.equal(reply.effect,'none');
});

for(const engine of ['node','python']) for(const operation of ['init','describe']) test(`${engine}: ${operation} preserves a drive refusal when identifying an overlapping workspace`,async t=>{
  const f=await fixture(t),request={location:f.root};assert.equal(drive(engine,f.config,[{request,askHost:'accept'}])[0].reply.ok,true);
  await mkdir(join(f.root,'nested'));await writeFile(join(f.root,'nested',f.config.marker),'{}');
  const [{reply}]=drive(engine,f.config,[{operation,request}],{platform:'win32',zeroHeld:join(f.root,f.config.marker)});
  assert.equal(reply.code,'DRIVE_UNSUPPORTED',JSON.stringify(reply));assert.equal(Object.hasOwn(reply,'step'),false,'a drive refusal carries no step');assert.equal(reply.message,DRIVE_TEXT.sv);assert.equal(reply.effect,'none');
});

for(const engine of ['node','python']) for(const operation of ['init','describe']) test(`${engine}: ${operation} preserves a drive refusal from a previous root pointer`,async t=>{
  const f=await fixture(t),old=join(f.parent,'old-root'),allowed=join(f.parent,'current-root'),location=join(old,'workspace');
  await mkdir(old);await mkdir(allowed);await mkdir(f.stateDir);f.config.allowedRoot=allowed;
  const pointer=join(f.stateDir,createHash('sha256').update(old).digest('hex'));await writeFile(pointer,'workspace');
  const [{reply}]=drive(engine,f.config,[{operation,request:{location}}],{platform:'win32',zeroHeld:pointer});
  assert.equal(reply.code,'DRIVE_UNSUPPORTED',JSON.stringify(reply));assert.equal(Object.hasOwn(reply,'step'),false,'a drive refusal carries no step');assert.equal(reply.message,DRIVE_TEXT.sv);assert.equal(reply.effect,'none');
});

for(const engine of ['node','python']) test(`${engine}: init preserves a drive refusal when a retained pointer becomes unreadable after workspace recognition`,async t=>{
  const f=await fixture(t),request={location:f.root};assert.equal(drive(engine,f.config,[{request,askHost:'accept'}])[0].reply.ok,true);
  const pointer=join(f.stateDir,createHash('sha256').update(f.parent).digest('hex'));
  const [{reply}]=drive(engine,f.config,[{request}],{platform:'win32',zeroHeld:pointer,zeroAfterOpen:join(f.root,f.config.marker)});
  assert.equal(reply.code,'DRIVE_UNSUPPORTED',JSON.stringify(reply));assert.equal(Object.hasOwn(reply,'step'),false,'a drive refusal carries no step');assert.equal(reply.message,DRIVE_TEXT.sv);assert.equal(reply.effect,'none');
});

for(const engine of ['node','python']) for(const language of ['sv','en']) for(const target of ['marker','inbox']) test(`${engine}: upgrade preserves a ${language} ${target} drive refusal in its partial-workspace explanation`,async t=>{
  const f=await fixture(t),request={location:f.root};f.config.language=language;
  f.config.layout={...f.config.layout,inbox:'Osorterat',folders:['own','Osorterat']};
  const [{reply:created}]=drive(engine,f.config,[{request,askHost:'accept'}]);assert.equal(created.ok,true);
  await rm(join(f.root,'own'),{recursive:true});
  const marker=join(f.root,f.config.marker);
  // A Windows file read now opens the path before, during and after the held read.
  // Arm on the second read, once the first has supplied the workspace identity.
  const injection={platform:'win32',...(target==='marker'?{zeroHeld:marker,zeroHeldFromOpen:4}:{zeroIno:join(f.root,'Osorterat'),zeroAfterOpen:marker,zeroAfterOpenFromOpen:4})};
  const [{reply}]=drive(engine,f.config,[{operation:'upgrade',request}],injection);
  assert.equal(reply.code,'DRIVE_UNSUPPORTED',JSON.stringify(reply));assert.equal(Object.hasOwn(reply,'step'),false,'a drive refusal carries no step');assert.equal(reply.message,DRIVE_TEXT[language]);assert.equal(reply.effect,'none');assert.deepEqual(reply.created,[]);
  assert.equal(reply.workspace.ref,created.workspace.ref);
});

for(const engine of ['node','python']) for(const recognised of [false,true]) test(`${engine}: init preserves a drive refusal raised by the host while ${recognised?'remembering':'creating'} a workspace`,async t=>{
  const f=await fixture(t),request={location:f.root};
  if(recognised) {
    assert.equal(drive(engine,f.config,[{request,askHost:'accept'}])[0].reply.ok,true);
    await writeFile(join(f.stateDir,createHash('sha256').update(f.parent).digest('hex')),'another-workspace');
  }
  const node=`import {initWorkspace} from ${JSON.stringify(new URL('../basis.mjs',import.meta.url).href)};
    Object.defineProperty(process,'platform',{value:'win32'});
    console.log(JSON.stringify(await initWorkspace(${JSON.stringify(f.config)},${JSON.stringify(request)},{askHost:async()=>{throw Object.assign(new Error('Fabricated unsupported drive'),{code:'DRIVE_UNSUPPORTED'});}})));`;
  const python=`import sys,json
sys.path.insert(0,${JSON.stringify(folder)})
import basis
sys.platform='win32'
def ask_host(question): raise basis.UnsupportedDriveError('Fabricated unsupported drive')
print(json.dumps(basis.init_workspace(json.loads(${JSON.stringify(JSON.stringify(f.config))}),json.loads(${JSON.stringify(JSON.stringify(request))}),ask_host)))`;
  const result=spawnSync(engine==='node'?process.execPath:process.env.PYTHON312??'python3.12',engine==='node'?['--input-type=module','--eval',node]:['-c',python],{encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
  assert.equal(result.status,0,result.stderr);const reply=JSON.parse(result.stdout);
  assert.equal(reply.code,'DRIVE_UNSUPPORTED',JSON.stringify(reply));assert.equal(Object.hasOwn(reply,'step'),false,'a drive refusal carries no step');assert.equal(reply.message,DRIVE_TEXT.sv);assert.equal(reply.effect,'none');assert.deepEqual(reply.created,[]);
});

for(const engine of ['node','python']) test(`${engine}: upgrade preserves a drive refusal when an existing inbox fails its directory guard`,async t=>{
  const f=await fixture(t),request={location:f.root};assert.equal(drive(engine,f.config,[{request,askHost:'accept'}])[0].reply.ok,true);
  const inbox=join(f.root,'Osorterat');await mkdir(inbox);
  f.config.layout={...f.config.layout,inbox:'Osorterat',folders:['own','Osorterat']};
  const marker=join(f.root,f.config.marker),before=await readFile(marker);
  const [{reply,events}]=drive(engine,f.config,[{operation:'upgrade',request}],{platform:'win32',zeroIno:inbox,zeroAfterOpen:join(f.root,'.init-workspace-reservation.json'),zeroOnRecheck:true});
  assert.equal(reply.code,'DRIVE_UNSUPPORTED',JSON.stringify(reply));assert.equal(Object.hasOwn(reply,'step'),false,'a drive refusal carries no step');assert.equal(reply.message,DRIVE_TEXT.sv);assert.equal(reply.effect,'none');assert.deepEqual(reply.created,[]);assert.deepEqual(events,[]);assert.deepEqual(await readFile(marker),before);
});

const APPDATA_TEXT={
  sv:'Inställningen stateDir får inte ligga under AppData. Välj en mapp utanför AppData.',
  en:'The stateDir setting must not lie under AppData. Choose a folder outside AppData.',
};
async function appDataFixture(t) {
  const f=await fixture(t),home=join(f.parent,'profile');
  const env={USERPROFILE:home,LOCALAPPDATA:join(home,'AppData','Local'),APPDATA:join(home,'AppData','Roaming')};
  for(const path of [env.LOCALAPPDATA,env.APPDATA,join(home,'.local','state')]) await mkdir(path,{recursive:true});
  f.config.layout={...f.config.layout,inbox:'Unsorted',folders:['own','Unsorted']};
  return {...f,home,env};
}
for(const engine of ['node','python']) {
  for(const variable of ['LOCALAPPDATA','APPDATA']) for(const language of ['sv','en']) for(const operation of ['init','describe','upgrade','pointer']) {
    test(`${engine}: win32 AppData state refuses ${variable}, ${language}, ${operation} before any write`,async t=>{
      const f=await appDataFixture(t);
      f.config.stateDir=join(f.env[variable],'Fabricated');f.config.language=language;
      const before=await readdir(f.parent),appDataBefore=await readdir(f.env[variable]);
      const [{reply,events}]=drive(engine,f.config,[{operation,request:operation==='pointer'?{stateDir:f.config.stateDir,allowedRoot:f.parent,marker:f.config.marker}:{location:f.root},askHost:'accept'}],{platform:'win32',env:f.env});
      assert.equal(reply.ok,false);assert.equal(reply.code,'STATE_UNDER_APPDATA',JSON.stringify(reply));
      assert.equal(reply.message,APPDATA_TEXT[language]);
      if(operation!=='pointer') {assert.equal(reply.effect,'none');assert.equal(Object.hasOwn(reply,'step'),false);}
      assert.deepEqual(events,[]);assert.deepEqual(await readdir(f.parent),before);assert.deepEqual(await readdir(f.env[variable]),appDataBefore);
    });
  }
  for(const variable of ['LOCALAPPDATA','APPDATA']) for(const spelling of ['case','alias','missing-child']) {
    test(`${engine}: win32 AppData state compares canonical ${variable} without case: ${spelling}`,async t=>{
      const f=await appDataFixture(t),state=join(f.env[variable],'Fabricated');await mkdir(state);
      const injection={platform:'win32',env:f.env};
      if(spelling==='case') injection.env={...f.env,[variable]:f.env[variable].toUpperCase()};
      if(spelling==='alias') {
        const alias=join(f.parent,'short-state');await mkdir(alias);
        f.config.stateDir=join(alias,'missing');injection.redirect=alias;injection.outside=state;
      } else f.config.stateDir=spelling==='missing-child'?join(state,'missing','nested'):state;
      const [{reply,events}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],injection);
      assert.equal(reply.code,'STATE_UNDER_APPDATA',JSON.stringify(reply));assert.equal(reply.effect,'none');assert.deepEqual(events,[]);
      assert.deepEqual(await readdir(state),[]);await assert.rejects(readFile(join(f.root,f.config.marker)),{code:'ENOENT'});
    });
  }
  for(const location of ['profile-default','prefix-sibling']) {
    test(`${engine}: win32 AppData state admits ${location} outside AppData`,async t=>{
      const f=await appDataFixture(t);
      f.config.stateDir=location==='profile-default'?join(f.home,'.local','state','Fabricated'):join(f.home,'AppData-other','Fabricated');
      if(location==='prefix-sibling') await mkdir(join(f.home,'AppData-other'));
      const [{reply}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32',env:f.env});
      assert.equal(reply.ok,true,JSON.stringify(reply));assert.equal(reply.pointer,'written');
      const pointer=join(f.config.stateDir,createHash('sha256').update(f.parent).digest('hex'));
      assert.equal(await readFile(pointer,'utf8'),'workspace');
    });
  }
  test(`${engine}: POSIX AppData-named state retains its existing behaviour${win32?' (POSIX fixture; skipped on win32)':''}`,{skip:win32&&'POSIX fixture'},async t=>{
    const f=await appDataFixture(t);f.config.stateDir=join(f.env.LOCALAPPDATA,'Fabricated');
    const [{reply}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{env:f.env});
    assert.equal(reply.ok,true,JSON.stringify(reply));assert.equal(reply.pointer,'written');
  });
}

for(const engine of ['node','python']) for(const kind of ['pointer','root']) {
  for(const missing of ['both','state-only']) test(`${engine}: win32 profile state creates ${missing} default ancestors for ${kind}`,async t=>{
    const f=await fixture(t),home=join(f.parent,'profile');await mkdir(home);
    if(missing==='state-only') await mkdir(join(home,'.local'));
    f.config.stateDir=join(home,'.local','state','Fabricated');
    const chosen=join(home,'Chosen');
    if(kind==='root') {delete f.config.allowedRoot;await mkdir(chosen);}
    const [{reply}]=drive(engine,f.config,[{request:kind==='root'?{root:chosen}:{location:f.root},askHost:'accept'}],{platform:'win32',home});
    assert.equal(reply.ok,true,JSON.stringify(reply));
    if(kind==='root') {
      assert.equal(reply.rootChosen,true);assert.equal(await readFile(join(f.config.stateDir,'allowed-root'),'utf8'),chosen);
    } else {
      assert.equal(reply.pointer,'written');
      assert.equal(await readFile(join(f.config.stateDir,createHash('sha256').update(f.parent).digest('hex')),'utf8'),'workspace');
    }
    for(const path of [join(home,'.local'),join(home,'.local','state'),f.config.stateDir]) {
      const found=await lstat(path);
      assert.equal(found.isDirectory(),true);assert.equal(found.isSymbolicLink(),false);
      if(!win32 && !(missing==='state-only' && path===join(home,'.local'))) assert.equal(found.mode&0o777,0o700);
    }
  });
  for(const shape of ['deeper','outside-profile']) test(`${engine}: win32 profile state refuses missing ${shape} ancestors for ${kind}`,async t=>{
    const f=await fixture(t),home=join(f.parent,'profile');await mkdir(home);
    const base=shape==='outside-profile'?join(f.parent,'outside'):home;
    if(shape==='outside-profile') await mkdir(base);
    f.config.stateDir=join(base,'.local','state',...(shape==='deeper'?['extra','Fabricated']:['Fabricated']));
    const chosen=join(home,'Chosen');
    if(kind==='root') {delete f.config.allowedRoot;await mkdir(chosen);}
    const [{reply}]=drive(engine,f.config,[{request:kind==='root'?{root:chosen}:{location:f.root},askHost:'accept'}],{platform:'win32',home});
    if(kind==='root') {assert.equal(reply.ok,false);assert.equal(reply.code,'UNKNOWN',JSON.stringify(reply));}
    else {assert.equal(reply.ok,true);assert.equal(reply.pointer,'not-written',JSON.stringify(reply));}
    await assert.rejects(realpath(join(base,'.local')),{code:'ENOENT'});
  });
}
for(const engine of ['node','python']) test(`${engine}: win32 profile state creates no ancestors before confirmation`,async t=>{
  const f=await fixture(t),home=join(f.parent,'profile');await mkdir(home);
  f.config.stateDir=join(home,'.local','state','Fabricated');
  const [{reply}]=drive(engine,f.config,[{request:{location:f.root}}],{platform:'win32',home});
  assert.equal(reply.code,'NEEDS_CONFIRMATION');await assert.rejects(realpath(join(home,'.local')),{code:'ENOENT'});
});

// Injection proves text selection and write/effect boundaries, not a native Windows pass.
for(const engine of ['node','python']) for(const personLanguage of [null,'de']) for(const detail of ['DRIVE_UNSUPPORTED','STATE_UNDER_APPDATA','FILE_OPEN','PATH_LIMIT','UNC_UNSUPPORTED']) test(`${engine}: win32 supplied French detail ${detail}, person ${personLanguage}`,async t=>{
  const f=await fixture(t);f.config.language='fr';f.config.personLanguage=personLanguage;
  f.config.personTexts={codes:{LAYOUT_INVALID:{fr:'Configuration fixe.',en:'Fixed configuration.'},UNKNOWN:{fr:'État fixe.',en:'Fixed state.'},PARTIAL:{fr:'Partiel fixe.',en:'Fixed partial.'}},
    questions:{location:{fr:'Emplacement fixe ?',en:'Fixed location?'},remember:{fr:'Mémoriser ?',en:'Remember?'}},
    initDetails:{[detail]:{fr:'Détail fixe '+detail,en:'Fixed detail '+detail}}};
  let operation={request:{location:f.root},askHost:'accept'},injection={platform:'win32'};
  if(detail==='DRIVE_UNSUPPORTED') injection.zeroIno=f.parent;
  if(detail==='STATE_UNDER_APPDATA') {const appData=join(f.parent,'AppData');await mkdir(appData);f.config.stateDir=join(appData,'state');injection.env={APPDATA:appData};operation={operation:'pointer',request:{stateDir:f.config.stateDir,allowedRoot:f.parent,marker:f.config.marker}};}
  if(detail==='FILE_OPEN') {assert.equal(drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32'})[0].reply.ok,true);f.config.layout={...f.config.layout,inbox:'Inbox',folders:['own','Inbox']};operation.operation='upgrade';injection={...injection,renameTarget:join(f.root,f.config.marker),failRenames:10,renameError:'EBUSY'};}
  if(detail==='PATH_LIMIT') {f.config.marker='x'.repeat(256);f.config.markers=[{service:'fixture',path:f.config.marker}];}
  if(detail==='UNC_UNSUPPORTED') f.config.allowedRoot='\\\\fabricated\\share\\records';
  const [{reply}]=drive(engine,f.config,[operation],injection);
  assert.equal(reply.ok,false,JSON.stringify(reply));assert.equal(reply.message,'Détail fixe '+detail);assert.equal(reply.personLanguage,personLanguage);assert.equal(reply.language,'fr');
  if(detail==='FILE_OPEN') {assert.equal(reply.code,'PARTIAL');assert.equal(reply.effect,'unknown');assert.deepEqual(reply.created,['Inbox']);}
  else if(detail!=='STATE_UNDER_APPDATA') {assert.equal(reply.effect,'none');assert.deepEqual(reply.created,[]);await assert.rejects(readFile(join(f.root,'.init-workspace-reservation.json')),{code:'ENOENT'});}
});
for(const engine of ['node','python']) test(`${engine}: win32 context nested detail uses the configured language`,async t=>{
  const f=await fixture(t),source=join(f.parent,'source.txt');await writeFile(source,'Fabricated template.\n');f.config.layout.files=[{path:'own/template.txt',source}];
  const [{reply:created}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],{platform:'win32'});assert.equal(created.ok,true);
  f.config.language='fr';f.config.personLanguage=null;f.config.personTexts={codes:{UNKNOWN:{fr:'Inconnu fixe.',en:'Fixed unknown.'}},initDetails:{PATH_LIMIT:{fr:'Limite fixe.',en:'Fixed limit.'}}};
  const declaration={creationPolicy:{trigger:'missing-required',include:'all-missing'},approvalPolicy:{missing:'pending',nonBoolean:'pending',error:'unknown'},presencePolicy:{unreadableInDescribe:'missing'},component:{id:'context',kind:'context',label:'Records',folder:'own'},documents:[
    {id:'item-a',label:'Record A',kind:'document',path:'own/'+'x'.repeat(270-f.root.length),template:'own/template.txt',required:true,approvalRequired:false}]};
  const [{reply,events}]=drive(engine,f.config,[{operation:'context',root:f.root,declaration,request:{workspaceRef:created.workspace.ref,operationId:'operation:fixed'},askHost:'accept'}],{platform:'win32'});
  assert.equal(reply.code,'UNKNOWN');assert.equal(reply.step,'item-a','The valid declared name reaches the nested destination guard');assert.equal(reply.message,'Limite fixe.');assert.equal(reply.effect,'none');assert.deepEqual(reply.created,[]);assert.deepEqual(events,[]);
});
for(const engine of ['node','python']) test(`${engine}: win32 legacy pointer without text configuration invents no Swedish`,async t=>{
  const f=await fixture(t),appData=join(f.parent,'AppData');await mkdir(appData);f.config.stateDir=join(appData,'state');
  const [{reply}]=drive(engine,f.config,[{operation:'pointer',legacyPointer:true,request:{stateDir:f.config.stateDir,allowedRoot:f.parent,marker:f.config.marker}}],{platform:'win32',env:{APPDATA:appData}});
  assert.equal(reply.code,'STATE_UNDER_APPDATA');assert.equal(Object.hasOwn(reply,'message'),false);assert.equal(Object.hasOwn(reply,'language'),false);
});

for(const engine of ['node','python']) {
  for(const scenario of ['LocalLow','direct','prefix-inside','overridden-profile','overridden-local','overridden-roaming','case','short-alias']) for(const operation of ['init','describe','upgrade','pointer']) test(`${engine}: win32 protects the whole profile AppData: ${scenario} ${operation}`,async t=>{
    const f=await appDataFixture(t),appData=join(f.home,'AppData'),injection={platform:'win32',env:{...f.env}};
    const local=join(f.parent,'separate-local'),roaming=join(f.parent,'separate-roaming');
    await mkdir(local);await mkdir(roaming);
    if(scenario.startsWith('overridden-')) Object.assign(injection.env,{LOCALAPPDATA:local,APPDATA:roaming});
    const parent=scenario==='LocalLow'?join(appData,'LocalLow'):scenario==='prefix-inside'?join(appData,'Local-other'):
      scenario==='overridden-local'?local:scenario==='overridden-roaming'?roaming:appData;
    await mkdir(parent,{recursive:true});f.config.stateDir=join(parent,'Fabricated');
    if(['case','short-alias'].includes(scenario)) {
      const alias=join(f.home,scenario==='case'?'aPpDaTa':'APPDAT~1');
      f.config.stateDir=join(alias,'Fabricated');injection.redirect=alias;injection.outside=appData;
    }
    const before=await readdir(f.parent),profileBefore=await readdir(f.home),appDataBefore=await readdir(appData);
    const request=operation==='pointer'?{stateDir:f.config.stateDir,allowedRoot:f.parent,marker:f.config.marker}:{location:f.root};
    const [{reply,events}]=drive(engine,f.config,[{operation,request,askHost:'accept'}],injection);
    assert.equal(reply.code,'STATE_UNDER_APPDATA',JSON.stringify(reply));assert.equal(reply.ok,false);assert.equal(reply.message,APPDATA_TEXT.sv);
    if(operation!=='pointer') {assert.equal(reply.effect,'none');assert.equal(Object.hasOwn(reply,'step'),false);}
    assert.deepEqual(events,[]);assert.deepEqual(await readdir(f.parent),before);assert.deepEqual(await readdir(f.home),profileBefore);assert.deepEqual(await readdir(appData),appDataBefore);
    assert.deepEqual(await readdir(local),[]);assert.deepEqual(await readdir(roaming),[]);
    await assert.rejects(readFile(join(f.root,f.config.marker)),{code:'ENOENT'});
  });
  for(const unresolved of ['profile','profile-missing','profile-relative','LOCALAPPDATA','APPDATA']) test(`${engine}: win32 state refuses an unresolved AppData protection root: ${unresolved}`,async t=>{
    const f=await appDataFixture(t),injection={platform:'win32',env:{...f.env}};
    if(unresolved==='profile-missing') injection.env.USERPROFILE=join(f.parent,'missing-profile');
    else if(unresolved==='profile-relative') injection.env.USERPROFILE='fabricated-profile';
    else injection.unresolvable=unresolved==='profile'?f.home:f.env[unresolved];
    const before=await readdir(f.parent);
    const [{reply,events}]=drive(engine,f.config,[{request:{location:f.root},askHost:'accept'}],injection);
    assert.equal(reply.code,'LOCATION_INVALID',JSON.stringify(reply));assert.equal(reply.effect,'none');assert.deepEqual(events,[]);assert.deepEqual(await readdir(f.parent),before);
  });
}

for(const engine of ['node','python']) for(const stage of ['reserved','folder:own','file:own/source.txt','verified']) test(`${engine}: win32 resumes safely after ${stage}`,async t=>{
  const f=await fixture(t),source=join(f.parent,'source.txt'),request={location:f.root};
  await writeFile(source,'Fabricated resume source.\n');
  f.config.layout.files=[{path:'own/source.txt',source}];
  const injection={platform:'win32',noFollow:true,noModes:true,error:'EPERM',stage:'open'};
  const [interrupted]=drive(engine,f.config,[{request,askHost:'accept',failAfter:stage}],injection);
  assert.equal(interrupted.reply.code,'PARTIAL');assert.equal(interrupted.reply.confirmation,undefined);
  const old=await readFile(join(f.root,'.init-workspace-reservation.json'));
  const [offered,finished,again]=drive(engine,f.config,[{request},{request,confirmFrom:0},{request}],injection);
  assert.match(offered.reply.confirmation?.token??'',/^[A-Za-z0-9_-]{22}$/);
  assert.equal(finished.reply.ok,true);assert.equal(finished.reply.confirmedBy,'token');assert.equal(finished.events.at(-1),'marker');
  assert.equal(finished.reply.created.includes('.init-workspace-reservation.json'),false);
  assert.equal(again.reply.alreadyInitialised,true);assert.deepEqual(await readFile(join(f.root,'.init-workspace-reservation.json')),old);
  const record=JSON.parse(old),marker=JSON.parse(await readFile(join(f.root,f.config.marker)));
  assert.equal(marker.workspace,record.workspace);assert.equal(marker.createdAt,record.createdAt);
});
for(const engine of ['node','python']) for(const fault of ['reparse','redirect','unreadable','wrongInode']) test(`${engine}: win32 resume proof refuses ${fault}`,async t=>{
  const f=await fixture(t),source=join(f.parent,'source.txt'),request={location:f.root};
  await writeFile(source,'Fabricated resume source.\n');f.config.layout.files=[{path:'own/source.txt',source}];
  const [interrupted]=drive(engine,f.config,[{request,askHost:'accept',failAfter:'verified'}],{platform:'win32'});assert.equal(interrupted.reply.code,'PARTIAL');
  const installed=join(f.root,'own/source.txt'), old=await readFile(join(f.root,'.init-workspace-reservation.json'));
  const [{reply,events}]=drive(engine,f.config,[{request,askHost:'accept'}],{platform:'win32',noFollow:true,[fault]:installed,outside:source});
  assert.equal(reply.code,fault==='unreadable'?'UNKNOWN':'PARTIAL');assert.equal(reply.confirmation,undefined);assert.deepEqual(reply.created,[]);assert.deepEqual(events,[]);
  assert.equal(await lstat(join(f.root,f.config.marker)).catch(()=>null),null);assert.deepEqual(await readFile(join(f.root,'.init-workspace-reservation.json')),old);
});
