import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

/** Fabricated credentials for executable checks, never for a person's connection. */
export async function fixtureCredential(directory) {
  const file = join(directory, 'credential');
  await writeFile(file, randomBytes(32).toString('hex'), { mode: 0o600 });
  await protectCredential(file);
  return { SEKUNDANTEN_SHELL_CREDENTIAL_FILE: file };
}

/** Apply the same owner-only ACL to fabricated credentials with custom bytes. */
export async function protectCredential(file) {
  const env = { SEKUNDANTEN_SHELL_CREDENTIAL_FILE: file };
  if (process.platform === 'win32') await promisify(execFile)('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    $existing = [System.IO.File]::GetAccessControl($env:SEKUNDANTEN_SHELL_CREDENTIAL_FILE)
    if ($existing.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -ne $sid.Value) {
        throw 'The credential file must already be owned by the user who launches Sekundanten.'
    }
    $acl = New-Object System.Security.AccessControl.FileSecurity
    $acl.SetAccessRuleProtection($true, $false)
    $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'Allow')))
    [System.IO.File]::SetAccessControl($env:SEKUNDANTEN_SHELL_CREDENTIAL_FILE, $acl)
  `], { env: { ...process.env, ...env }, timeout: 30000, windowsHide: true });
}
