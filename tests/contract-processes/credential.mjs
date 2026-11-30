// A fabricated route credential for a service's declared launch: random bytes only, written at run
// time in a private folder of its own. It never weakens or skips the service's own credential check.
import {mkdtemp, realpath, rm, writeFile} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {tmpdir} from 'node:os';
import {isAbsolute, join, relative, resolve, sep} from 'node:path';
// The client label the kit supplies where a launch requires one (^[a-z][a-z0-9-]{0,63}$ in both services).
export const FABRICATED_CLIENT_LABEL = 'kit-fabricated-reader';
const canonical = path => realpath(path).catch(error => {if (error.code === 'ENOENT') return resolve(path); throw error;});
const within = (parent, child) => {const path = relative(parent, child); return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);};
// Each folder is refused when it lies inside, equals or contains any path in outside, so the services'
// own outside-the-roots checks are met by construction, not assumed. With logDir the same helper also
// makes the launch's private diagnostics folder (--log-dir), and with stateDir its private state folder;
// each is a sibling made, checked and removed alike. base, for tests, holds them instead of the real
// temporary folder.
export async function fabricatedCredential({outside = [], logDir = false, stateDir = false, base} = {}) {
  const folders = [], parent = base ?? await realpath(tmpdir());
  const remove = async () => {for (const folder of folders) await rm(folder, {recursive: true, force: true});};
  const privateFolder = async prefix => {
    // mkdtemp makes the folder with mode 0700.
    const folder = await mkdtemp(join(parent, prefix));
    folders.push(folder);
    for (const path of outside) {
      const other = await canonical(path);
      if (within(other, folder) || within(folder, other)) throw new Error('BLOCKED: the fabricated credential folder would lie inside or around a service, workspace or fixture path');
    }
    return folder;
  };
  try {
    const file = join(await privateFolder('nova-ps-credential-'), 'credential');
    await writeFile(file, randomBytes(24).toString('hex') + '\n', {mode: 0o600, flag: 'wx'});
    return {file, remove, ...(logDir ? {logDir: await privateFolder('nova-ps-launch-log-')} : {}),
      ...(stateDir ? {stateDir: await privateFolder('nova-ps-launch-state-')} : {}), folders: [...folders]};
  } catch (error) {await remove(); throw error;}
}
