import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Optional read-only proof against the owner's NOVA checkout. Ordinary
// envelope, schema and paging assertions still run when it is absent.
const shell = join(homedir(), 'AIED_EdTech_projects/nova-lada/shell');
let available = false;
try {
  await access(join(shell, 'web/modules/declaration-model.mjs'));
  available = true;
} catch (error) { if (error.code !== 'ENOENT') throw error; }
export let nova;
if (available) {
  const modules = await Promise.all(['web/modules/declaration-model.mjs', 'web/modules/declaration-enhancements.mjs',
    'server/declaration-reader.mjs', 'web/modules/below-pane.mjs'].map(path => import(pathToFileURL(join(shell, path)))));
  nova = Object.assign({}, ...modules);
}

/** Seed the description facts retained by NOVA before checking read replies. */
export function retainedNovaReader(description) {
  if (!nova) return;
  const reader = new nova.DeclarationReader({}, {});
  reader.workspace = description.workspace;
  reader.instance = description.instance;
  reader.description = description;
  return reader;
}
