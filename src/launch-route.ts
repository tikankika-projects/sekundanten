import { homedir } from 'node:os';
import { toolFailureResult } from './tool-failures.js';
import { validateWindowsLocationOutsideAppData } from './init-workspace.js';
import { execFile } from 'node:child_process';
import { withPersonView } from './person-view.js';
import { resolve } from 'node:path';
import type { BigIntStats } from 'node:fs';
import { promisify } from 'node:util';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { canonical, openRegular, sameIdentity, verifyRegular, withinPath } from './platform.js';
import { callerSchema, methodTools, type Caller } from './workspace-logs.js';
import { OwnWorkError } from './own-work-document.js';
import { DeliveryError, failTexts } from './errors.js';

export type ConsumerRoute = 'client' | 'shell';
export type ConnectionMode = 'local-stdio' | 'bridged';
export const offersPersonActions = (route: ConsumerRoute, connectionMode: ConnectionMode) => route === 'client' && connectionMode === 'local-stdio';
export const credentialRequired = (route: ConsumerRoute, mode: 'local' | 'box') => route === 'shell' || mode === 'box';
export const shellCredentialVariable = 'SEKUNDANTEN_SHELL_CREDENTIAL_FILE';
export const shellCredentialRefusal = {
  sv: 'Shellanslutningen kan inte starta utan en giltig extern behörighetsfil utanför paketet, tillståndsmappen och arbetsytans rötter. Ingen anslutning eller verktygslista öppnades. Starta klientanslutningen separat om du vill använda den.',
  en: 'The shell route cannot start without a valid external credential file outside the package, state folder and workspace roots. No connection or tool inventory was opened. Launch the client route separately if you want to use it.',
};

export const shellSessionRefusal = {
  sv: 'Shellanslutningens behörighetsfil är inte längre giltig. Inget gjordes.',
  en: 'The shell route’s credential file is no longer valid. Nothing was done.',
};

export const boxCredentialRefusal = {
  sv: 'Boxanslutningen kan inte starta utan en giltig extern behörighetsfil utanför paketet, tillståndsmappen och arbetsytans rötter. Ingen anslutning eller verktygslista öppnades.',
  en: 'The box connection cannot start without a valid external credential file outside the package, state folder and workspace roots. No connection or tool inventory was opened.',
};
export const boxSessionRefusal = {
  sv: 'Boxanslutningens behörighetsfil är inte längre giltig. Inget gjordes.',
  en: 'The box connection’s credential file is no longer valid. Nothing was done.',
};

/** Check before dispatch, including method calls which need no workspace binding. */
export function installShellCredentialGuard(protocol: Server, check: () => Promise<void>) {
  const original = protocol.setRequestHandler.bind(protocol);
  protocol.setRequestHandler = (schema, handler) => original(schema, async (request, extra) => {
    if (request.method === 'tools/call') {
      try { await check(); }
      catch (error) {
        if (!(error instanceof DeliveryError) || error.code !== 'SHELL_CREDENTIAL_INVALID')
          return toolFailureResult(error, { read: true, structured: false, effect: 'none' });
        const reply = withPersonView({ ok: false, code: error.code, message: error.message, effect: 'none' });
        const name = (request as { params?: { name?: string } }).params?.name;
        const method = methodTools.some(method => method === name);
        return { isError: true, ...(method ? {} : { structuredContent: reply }), content: [{ type: 'text', text: JSON.stringify(reply) }] };
      }
    }
    return handler(request, extra);
  });
}

// Fixed code, not a command supplied by a request. Only the environment names the file.
const windowsOwnerOnly = `
$ErrorActionPreference = 'Stop'
$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$acl = [System.IO.File]::GetAccessControl($env:SEKUNDANTEN_SHELL_CREDENTIAL_FILE)
if ($acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -ne $sid) { exit 1 }
if (-not $acl.AreAccessRulesProtected) { exit 1 }
$read = $false
foreach ($rule in $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {
  if ($rule.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow) {
    if ($rule.IdentityReference.Value -ne $sid) { exit 1 }
    if (($rule.FileSystemRights -band [System.Security.AccessControl.FileSystemRights]::ReadData) -ne 0) { $read = $true }
  }
}
if (-not $read) { exit 1 }
`;

const unchanged = (a: BigIntStats, b: BigIntStats) => sameIdentity(a, b) && a.size === b.size &&
  a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.mode === b.mode && a.uid === b.uid && a.nlink === b.nlink;

/** Windows placement can be tested independently of the native ACL inspection. */
export async function validateCredentialLocation(path: string, environment = process.env, platform = process.platform, home = homedir()) {
  if (platform !== 'win32') return path;
  const { location, profile } = await validateWindowsLocationOutsideAppData(path, environment, home);
  if (!withinPath(profile, location, platform) || location.toLowerCase() === profile.toLowerCase()) throw Error('Credential must be below the profile.');
  return location;
}
/** Validate file and ACL once before MCP; retain metadata only for cheap session checks. */
export async function validateShellCredential(packageRoot: string, observedRoots: string[] = [], environment = process.env, box = false) {
  try {
    const path = await canonical(environment[shellCredentialVariable]);
    const checkRoots = async (observed: string[]) => {
      const roots = await Promise.all([...new Set([resolve(packageRoot), ...observedRoots, ...observed])].map(root => canonical(root, true)));
      await canonical(path);
      await validateCredentialLocation(path, environment);
      if (roots.some(root => withinPath(root, path))) throw Error();
    };
    await checkRoots([]);
    const handle = await openRegular(path, false, true);
    let identity: BigIntStats;
    try {
      const check = async () => {
        const stat = await verifyRegular(path, handle);
        if (!stat.isFile() || stat.nlink !== 1n || stat.size > 4096n || stat.size < 32n) throw Error();
        if (process.platform !== 'win32' && (stat.uid !== BigInt(process.getuid!()) || (stat.mode & 0o077n) !== 0n)) throw Error();
        return stat;
      };
      identity = await check();
      if (process.platform === 'win32') await promisify(execFile)('powershell.exe',
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', windowsOwnerOnly], { env: environment, timeout: 5000, maxBuffer: 1024, windowsHide: true });
      const bytes = Buffer.alloc(4097);
      try {
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
        const newline = bytesRead > 0 && bytes[bytesRead - 1] === 10 ? (bytesRead > 1 && bytes[bytesRead - 2] === 13 ? 2 : 1) : 0;
        if (bytesRead > 4096 || bytesRead - newline < 32) throw Error();
        if (!unchanged(identity, await check())) throw Error();
      } finally { bytes.fill(0); }
    } finally { await handle.close(); }
    let invalid = false;
    return async (roots: string[] = []) => {
      try {
        if (invalid) throw Error();
        await checkRoots(roots);
        const current = await openRegular(path, false, true);
        try { if (!unchanged(identity, await verifyRegular(path, current))) throw Error(); }
        finally { await current.close(); }
      } catch {
        invalid = true;
        const texts = box ? boxSessionRefusal : shellSessionRefusal;
        failTexts('SHELL_CREDENTIAL_INVALID', texts);
      }
    };
  } catch {
    const texts = box ? boxCredentialRefusal : shellCredentialRefusal;
    failTexts('SHELL_CREDENTIAL_INVALID', texts);
  }
}

/** A label records the consumer's claim only; route and authority stay launch-fixed. */
export function callerBinding(route: ConsumerRoute, mode: 'local' | 'box', label?: string) {
  if (label !== undefined ? !callerSchema.shape.client.safeParse(label).success : credentialRequired(route, mode))
    throw new OwnWorkError('INCOMPATIBLE_OPTIONS');
  const caller: Caller = { route, client: label ?? 'unknown-client' };
  return { caller, initialise(name?: string) {
    if (Object.isFrozen(caller)) return;
    if (label === undefined) caller.client = (name ?? '').replace(/[A-Z]/g, letter => letter.toLowerCase())
      .replace(/[^a-z0-9-]+/g, '-').replace(/^[^a-z]+/, '').replace(/-+$/, '').slice(0, 64).replace(/-+$/, '') || 'unknown-client';
    Object.freeze(caller);
  } };
}
