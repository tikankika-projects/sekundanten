// Operator configuration only; importing the kit never opens a service checkout.
import {isAbsolute, join, resolve} from 'node:path';
import {execFile as execFileCallback} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile as readBytes} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {FABRICATED_CLIENT_LABEL} from './credential.mjs';
export function configuredPath(key, env = process.env) {
  const value = env[key];
  if (typeof value !== 'string' || !value || !isAbsolute(value) || resolve(value) !== value)
    throw Object.assign(new Error('PS_CONFIG_REQUIRED: Ange '+key+' med en absolut normaliserad sökväg.'), {code:'PS_CONFIG_REQUIRED'});
  return value;
}

// The current AS checkout profile has its own attestation; legacy add profiles
// retain lib/runtime.mjs and their installed-target identities unchanged.
const execute=promisify(execFileCallback);
const AS_HEAD='9cb1328b8702cb84ac9e32b0efd48a360848429d';
export async function asPreflight(root=configuredPath('AS_ROOT'),{execFile=execute,readFile=readBytes,version=process.versions.node}={}) {
 if(!/^\d+\.\d+\.\d+/.test(version))throw new Error('BLOCKED: AS requires Node 22.12.0 or later');
 const [major,minor]=version.split('.').map(Number);
 if(major<22||major===22&&minor<12)throw new Error('BLOCKED: AS requires Node 22.12.0 or later');
 const head=(await execFile('git',['--no-optional-locks','-C',root,'rev-parse','HEAD'])).stdout.trim();
 const status=(await execFile('git',['--no-optional-locks','-C',root,'status','--porcelain'])).stdout.trim();
 if(head!==AS_HEAD||status)throw new Error('BLOCKED: AS pinned source identity or clean-status preflight failed; no build permitted');
 const entrySha256=createHash('sha256').update(await readFile(join(root,'packages/assessment-mcp/dist/server.js'))).digest('hex');
 return {kind:'dev-checkout',head,entrySha256,launch:[{cwd:root}]};
}
// The shell route (route 'shell') adds only what Assessment Suite's shell launch requires: the route,
// a client label, the fabricated credential file, a private diagnostics folder (logDir) and a private
// state folder (stateDir), since 9cb1328 refuses a state folder inside its visible roots, which include
// the workspace's parent. Without it the profile is today's client route.
export function asProfile(root,parent,workspace,{route,credentialFile,logDir,stateDir}={}) {
 const shell=route==='shell';
 if(shell&&[credentialFile,logDir,stateDir].some(value=>typeof value!=='string'||!value.trim()))throw new Error('The shell route requires credentialFile, logDir and stateDir to be non-blank strings.');
 return {profile:'as-current',service:'as',route:shell?'shell':'client',workspace,language:'en',launches:{
  assessment:{command:process.execPath,args:[join(root,'packages/assessment-mcp/dist/server.js'),'--workspace','{workspace}','--language','en',...(shell?['--route','shell','--client',FABRICATED_CLIENT_LABEL,'--log-dir',logDir]:[])],cwd:root,
   env:{ASSESSMENT_SUITE_STATE_DIR:shell?stateDir:join(parent,'state'),...(shell?{ASSESSMENT_SUITE_ROUTE_CREDENTIAL_FILE:credentialFile}:{})}},
 },operations:{
  describe:{server:'assessment',tool:'describe_workspace_as',args:{}},
  list:{server:'assessment',tool:'workspace_tree_as',args:{}},
  read:{server:'assessment',tool:'file_read_as',args:{ref:'{target}'}},
  write:{server:'assessment',tool:'file_write_as',args:{ref:'{target}',operationId:'{operationId}',expectedRevision:'{revision}',content:'Fabricated change.\n',encoding:'utf-8'}},
 }};
}
