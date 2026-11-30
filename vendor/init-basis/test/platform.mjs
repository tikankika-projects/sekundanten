import {COMMON_PERSON_TEXTS} from '../basis.mjs';
export const fixtureLanguage={language:'sv',personLanguage:null,personTexts:COMMON_PERSON_TEXTS,questionText:{sv:'Skapa de angivna dokumenten?',en:'Create the listed documents?'}};
import assert from 'node:assert/strict';
import {lstat, realpath, symlink} from 'node:fs/promises';
import {dirname, relative, isAbsolute} from 'node:path';

export const win32 = process.platform === 'win32';

// POSIX assertions run unchanged on POSIX. Windows reports the omitted assertion,
// while the surrounding test still checks bytes, replies and file placement.
export async function posixModes(t, check) {
  if (!win32) return check();
  await t.test('POSIX modes; skipped on win32', {skip:'Windows has no POSIX mode admission rule'}, check);
}

export async function stateLocation(file, stateDir) {
  const found = await lstat(file), directory = await lstat(stateDir), parent = await realpath(stateDir);
  assert.ok(directory.isDirectory() && !directory.isSymbolicLink(), 'State directory is unlinked');
  assert.ok(found.isFile() && !found.isSymbolicLink(), 'State is a regular, unlinked file');
  assert.equal(await realpath(dirname(file)), parent, 'State stays in the configured state directory');
  const rel = relative(parent, await realpath(file));
  assert.ok(rel && rel !== '..' && !rel.startsWith('..' + (win32 ? '\\' : '/')) && !isAbsolute(rel));
}

export function platformCases(name, {links=false, posixRoot=false}={}) {
  const reason = posixRoot ? 'POSIX root and mounted-volume fixture' : links ? 'native POSIX symlinks' : null;
  const cases = [{name:name + (reason && win32 ? ` (${reason}; skipped on win32)` : ''),
    skip:reason && win32 ? reason : false, junction:false}];
  if (links && !posixRoot) cases.push({name:name + ' (win32 junction counterpart)', skip:!win32 && 'Windows junction fixture', junction:true});
  return cases;
}

// Junctions need no symbolic-link privilege, but can redirect directories only.
// File-link cases retain their POSIX test and the injected reparse-point coverage.
export async function fixtureLink(t, target, path, junction) {
  if (junction && !(await lstat(target)).isDirectory()) {
    t.skip('Junctions redirect directories only; file reparse refusal is covered by injected-win32 tests');
    return false;
  }
  await symlink(target, path, junction ? 'junction' : undefined);
  return true;
}
