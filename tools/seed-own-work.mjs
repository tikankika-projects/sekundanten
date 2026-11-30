import { fixtureTemporaryParent } from './fixture-directory.mjs';
import { withinPath } from '../dist/platform.js';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { stringify } from 'yaml';
import { hashBytes } from '../dist/own-work-document.js';
import { exclusiveFile, serviceId, synchroniseDirectory } from '../dist/own-work-store.js';

export async function seedOwnWork(parent) {
  parent = await realpath(resolve(parent));
  const temporary = await realpath(process.platform === 'win32' ? await fixtureTemporaryParent() : tmpdir());
  const alternate = process.platform === 'win32' ? undefined : await realpath('/private/tmp').catch(() => '/tmp');
  if ((process.platform === 'win32' ? (!withinPath(temporary, parent) || parent === temporary) : (!parent.startsWith(temporary + '/') && !parent.startsWith(alternate + '/'))) || !basename(parent).startsWith('sek-native-') || (await readdir(parent)).length) throw new Error('Use a NEW empty temporary parent named sek-native-*');
  const root = join(parent, 'sek-own-work');
  await mkdir(root, { mode: 0o700 });
  await mkdir(join(root, 'own-work'), { mode: 0o700 });
  await mkdir(join(root, '.journal'), { mode: 0o700 });
  const workspaceId = randomUUID(), masterId = randomUUID(), snapshotId = randomUUID(), resultId = randomUUID(), sourceId = randomUUID();
  const workBlock = randomUUID(), sourceBlock = randomUUID();
  const sourceText = 'Fabricated observation: eighteen leaves beside a bush, seven on a path.\n';
  const sourceRef = { serviceId, workspaceId, objectId: sourceId, revision: hashBytes(sourceText) };
  const working = 'My synthetic working question — leaves 🍂.\n';
  function document(objectId, role) {
    const metadata = { ps: { id: objectId, origin: 'unknown', actor: 'learner', operation: randomUUID(),
      updated: '2026-10-14T00:00:00.000Z', created: '2026-10-14T00:00:00.000Z', metadata: 1, writer: 'sekundanten 0.0.11', normalisation: 'none' }, parts: [
      { id: workBlock, sha256: hashBytes(working), bytes: Buffer.byteLength(working), stated: 'unknown', basis: 'synthetic_fixture', sources: [] },
      { id: sourceBlock, sha256: hashBytes(sourceText), bytes: Buffer.byteLength(sourceText), stated: 'source', basis: 'seeded_exact_excerpt', sources: [sourceRef] },
    ] };
    return Buffer.from('---\n# Fabricated document for a disposable development workspace.\ndocument_id: "synthetic.leaves"\nartifact_role: ' + role + '\nrevision: 7\ntitle: "Synthetic leaves — 🍂" # preserve comment\ntags:\n  - woods\n  - questions\nupdated: 2026-10-14\nchecked: false\ncount: 0\nexplicit_null: null\nunknown_field:\n  nested: ["keep", "all"]\n' + stringify(metadata, { lineWidth: 0 }).trimEnd() + '\n---\n\n# Own work\n\n' + working + '\n' + sourceText);
  }
  const master = document(masterId, 'master'), snapshot = document(snapshotId, 'snapshot');
  const result = Buffer.from(JSON.stringify({ schema: 'sek.synthetic-claim-result/1', synthetic: true, recordedDocument: { objectId: masterId, revision: hashBytes(master) }, observation: 'The counts are observations; they do not establish a cause.', source: sourceRef }, null, 2) + '\n');
  const marker = { format: 1, purpose: 'synthetic-development', serviceId, storeId: workspaceId, root,
    documents: [{ objectId: masterId, path: 'own-work/master.md', role: 'master', editable: true }, { objectId: snapshotId, path: 'own-work/snapshot.md', role: 'snapshot', editable: false }],
    source: { path: 'synthetic-source.txt', sha256: hashBytes(sourceText), reference: sourceRef },
    result: { objectId: resultId, path: 'synthetic-result.json', sha256: hashBytes(result) } };
  for (const [path, bytes] of [['own-work/master.md', master], ['own-work/snapshot.md', snapshot], ['synthetic-source.txt', Buffer.from(sourceText)], ['synthetic-result.json', result]]) await exclusiveFile(join(root, path), bytes);
  await synchroniseDirectory(join(root, 'own-work')); await synchroniseDirectory(join(root, '.journal'));
  await exclusiveFile(join(root, '.sekundanten-workspace.json'), Buffer.from(JSON.stringify(marker, null, 2) + '\n'));
  await synchroniseDirectory(root); await synchroniseDirectory(parent);
  return { root, workspaceId, masterId, snapshotId, resultId, workBlock, sourceBlock };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({ options: { parent: { type: 'string' } }, strict: true });
    if (!values.parent) throw new Error('Pass --parent with a NEW empty sek-native-* temporary folder');
    process.stdout.write(JSON.stringify(await seedOwnWork(values.parent)) + '\n');
  } catch (error) { process.stderr.write('Synthetic setup refused: ' + error.message + '\n'); process.exitCode = 1; }
}
