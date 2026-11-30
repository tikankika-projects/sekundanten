/** Bounded fabricated observations for v0.0.14.4's two folder rows. */
import {createHash, randomUUID} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {canonical, requestDigest, validTimestamp, hex, uuid} from './v008.mjs';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
// OS-metadata basenames; Office temporary lock files share the ~$ prefix.
export const OS_METADATA_NAMES = Object.freeze(['.DS_Store', 'Thumbs.db', '~$*']);
export const isOsMetadata = name => OS_METADATA_NAMES.slice(0, 2).includes(name) || name.startsWith('~$');
export const comparePaths = (left, right) => left < right ? -1 : left > right ? 1 : 0;
const metadata = entry => entry.kind === 'file' && isOsMetadata(entry.path.split('/').at(-1));
const ROOT = 'scope:workspace';
const EVIDENCE = {
  'folder.receipt_shape': 'Bound listed folder receipts and lookup preserve content-free target, counts and revision; OS metadata is recoverable, uncounted and absent from the per-file and folder delete log',
  'folder.revision_metadata': 'Sorted UTF-16 paths and JCS bind every non-metadata descendant; added, rewritten and locked OS metadata preserves deletion, while ordinary file changes conflict without effects'
};
const folderRevision = entries => sha(canonical(entries.filter(entry => !metadata(entry)).map(entry => ({
  path: entry.path, kind: entry.kind, revision: entry.kind === 'file' ? sha(Buffer.from(entry.bytes)) : null
})).sort((left, right) => comparePaths(left.path, right.path))));

// One rule for names and content: ordinary canaries search the whole evidence;
// syntax-colliding canaries search a projection removing only fixed keys at
// their contract-defined places and their fixed values. Other keys, nested
// values and opaque refs remain. Colliding fragments and one-character canaries
// also match substrings; only
// validated timestamps, digests, operation UUIDs and independently established
// identity/ref values at their fixed protocol positions are excluded from the
// projected fragment evidence. Diagnostic fields and arbitrary nested keys/values
// receive no such exemption.
const FOLDER_REPLY_SYNTAX = Object.freeze(['contractVersion', 'instance', 'workspace', 'ok', 'receipt',
  'actor', 'at', 'beforeRevision', 'code', 'counts', 'currentRevision', 'operation', 'operationId', 'outcome',
  'reason', 'requestDigest', 'revision', 'scan', 'target', 'ref', 'files', 'folders', 'kind',
  '0.0.11', 'folder.delete', 'confirmed', 'delete', 'teacher', 'learner', 'system']);
const syntaxCollision = value => FOLDER_REPLY_SYNTAX.some(token => token.includes(value));
const searchableCanary = value => value.length > 0;
// The bounded disclosure checks recognise only plain text and its base64 form.
export const canaryForms = value => [value, Buffer.from(value).toString('base64')];
// Exported for focused scanner tests only; this adds no adapter or service hook.
export const containsCanary = (value, canaries) => {
  if (typeof value === 'string') return canaries.some(canary => value.includes(canary));
  if (value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(child => containsCanary(child, canaries));
  return Object.entries(value).some(([key, child]) => containsCanary(key, canaries) || containsCanary(child, canaries));
};

// This projection never removes arbitrary diagnostic keys or their values.
export function folderEvidenceProjection(response, lookup, events) {
  const keys = {
    envelope: ['contractVersion', 'instance', 'workspace', 'ok', 'receipt'],
    receipt: ['actor', 'at', 'beforeRevision', 'code', 'contractVersion', 'counts', 'currentRevision', 'instance', 'operation', 'operationId', 'outcome', 'reason', 'requestDigest', 'revision', 'scan', 'target', 'workspace'],
    target: ['ref'], counts: ['files', 'folders'], event: ['kind', 'operationId', 'ref', 'revision']
  };
  const fixed = {envelope: {contractVersion: '0.0.11', ok: true},
    receipt: {contractVersion: '0.0.11', operation: 'folder.delete', outcome: 'confirmed', code: null, reason: null, currentRevision: null, scan: null},
    event: {kind: 'delete'}};
  const project = (value, place) => {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(child => project(child));
    const projected = [];
    for (const [key, child] of Object.entries(value)) {
      if (!keys[place]?.includes(key)) {projected.push([key, project(child)]); continue;}
      if (Object.hasOwn(fixed[place] ?? {}, key) && equal(child, fixed[place][key])) continue;
      if (place === 'receipt' && key === 'actor' && ['teacher', 'learner', 'system'].includes(child)) continue;
      const nested = place === 'envelope' && key === 'receipt' ? 'receipt' : place === 'receipt' && ['target', 'counts'].includes(key) ? key : undefined;
      projected.push(project(child, nested));
    }
    return projected;
  };
  return [project(response, 'envelope'), project(lookup, 'envelope'), events.map(event => project(event, 'event'))];
}

// A syntax-colliding or one-character fragment cannot establish a leak from
// incidental bytes in a valid
// protocol timestamp, digest or UUID, or an independently established identity
// or ref. Apply this only to those known positions, before the syntax projection;
// never recognise a diagnostic by its key alone.
const establishedFragmentEvidence = (response, lookup, events, established) => {
  const identity = entry => {
    const result = {...entry};
    for (const key of ['instance', 'workspace']) if (result[key] === established[key]) result[key] = null;
    return result;
  };
  const protocol = (entry, receipt = false) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return entry;
    const result = receipt ? identity(entry) : {...entry};
    for (const key of receipt ? ['beforeRevision', 'currentRevision', 'revision', 'requestDigest'] : ['revision'])
      if (hex(result[key])) result[key] = null;
    if (uuid(result.operationId)) result.operationId = null;
    if (receipt && validTimestamp(result.at)) result.at = null;
    if (receipt && result.target?.ref === established.targetRef) result.target = {...result.target, ref: null};
    if (!receipt && established.eventRefs.includes(result.ref)) result.ref = null;
    return result;
  };
  const envelope = value => value !== null && typeof value === 'object' && !Array.isArray(value)
    ? {...identity(value), ...(Object.hasOwn(value, 'receipt') ? {receipt: protocol(value.receipt, true)} : {})} : value;
  return [envelope(response), envelope(lookup), events.map(event => protocol(event))];
};

export function validFolderReceipt(receipt) {
  const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  const opaque = value => typeof value === 'string' && value.length > 0 && value.isWellFormed();
  const keys = ['actor', 'at', 'beforeRevision', 'code', 'contractVersion', 'counts', 'currentRevision', 'instance',
    'operation', 'operationId', 'outcome', 'reason', 'requestDigest', 'revision', 'scan', 'target', 'workspace'];
  return receipt != null && equal(Object.keys(receipt).sort(), keys.sort()) && receipt.operation === 'folder.delete' &&
    receipt.contractVersion === '0.0.11' && receipt.outcome === 'confirmed' && receipt.code === null && receipt.reason === null &&
    receipt.currentRevision === null && receipt.scan === null && hex(receipt.beforeRevision) && receipt.revision === receipt.beforeRevision &&
    hex(receipt.requestDigest) && typeof receipt.operationId === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(receipt.operationId) &&
    receipt.target != null && equal(Object.keys(receipt.target), ['ref']) && opaque(receipt.target.ref) &&
    receipt.counts != null && equal(Object.keys(receipt.counts).sort(), ['files', 'folders']) &&
    ['files', 'folders'].every(key => Number.isSafeInteger(receipt.counts[key]) && receipt.counts[key] >= 0) &&
    ['teacher', 'learner', 'system'].includes(receipt.actor) && opaque(receipt.instance) && opaque(receipt.workspace) &&
    validTimestamp(receipt.at);
}

class PrivateFolderEvidenceError extends Error {}
const privateEvidence = action => {
  try {return action();} catch {throw new PrivateFolderEvidenceError();}
};

export async function checkFolderRow(factory, element, {supports, observe}) {
  let checks = 0, passed = 0, unavailable = false, serviceFailed = false;
  const check = value => {checks++; if (value === true) passed++;};
  const finish = reason => ({element, status: passed < checks ? 'fail' : unavailable || !checks ? 'not testable' : 'pass', level: 'required',
    evidence: `${EVIDENCE[element]}; ${passed}/${checks} fabricated checks passed.${reason ? ' ' + reason : ''}`});
  if (!supports('tree.list')) {unavailable = true; return finish('The service does not declare tree.list; the listed folder revision cannot be observed.');}
  async function use(configuration, action) {
    const adapter = await factory.open({...configuration, folderRow: element});
    try {
      const description = await adapter.describe(), inventory = await adapter.listTools();
      const declarations = [...(description.scopes ?? []), ...(description.components ?? [])].flatMap(scope => scope.operations ?? []);
      const operation = declarations.find(value => value.name === 'folder.delete'), listing = declarations.find(value => value.name === 'tree.list'), lookup = declarations.find(value => value.name === 'lookup');
      if (![operation, listing, lookup].every(value => value && inventory.tools?.some(tool => tool.name === value.tool))) {check(false); return;}
      const hooks = ['folderState', 'folderRecovery', 'changeFolder'];
      if (!hooks.every(key => typeof adapter.model?.[key] === 'function')) throw new PrivateFolderEvidenceError();
      const model = Object.fromEntries(hooks.map(key => [key, (...args) => privateEvidence(() => adapter.model[key](...args))]));
      const call = async (tool, request) => observe(element, await adapter.callTool(tool, request));
      const list = () => call(listing.tool, {scope: ROOT});
      const tree = await list(), folder = tree.entries?.find(value => value.kind === 'folder' && value.deletable === true);
      check(tree.ok === true && typeof tree.instance === 'string' && tree.workspace === ROOT && folder != null);
      if (!folder) return;
      const before = model.folderState();
      check(before.live === true && folder.revision === folderRevision(before.entries));
      const request = {ref: folder.ref, operationId: randomUUID(), expectedRevision: folder.revision};
      await action({adapter, model, before, folder, request, tree, list,
        remove: () => call(operation.tool, request), lookup: () => call(lookup.tool, {operationId: request.operationId})});
    } finally {await adapter.close();}
  }
  try {
    if (element === 'folder.receipt_shape') {
      for (const lockedMetadata of [false, true]) await use({lockedMetadata}, async s => {
        const response = await s.remove(), receipt = response.receipt, after = s.model.folderState();
        const entries = s.before.entries.filter(entry => !metadata(entry));
        const counts = {files: entries.filter(entry => entry.kind === 'file').length, folders: entries.filter(entry => entry.kind === 'folder').length};
        check(response.ok === true && response.contractVersion === '0.0.11' && response.instance === s.tree.instance && response.workspace === s.tree.workspace && receipt != null);
        if (!receipt) return;
        check(equal(Object.keys(response).sort(), ['contractVersion', 'instance', 'ok', 'receipt', 'workspace']));
        check(validFolderReceipt(receipt));
        check(equal(receipt.target, {ref: s.request.ref}) && receipt.operationId === s.request.operationId &&
          receipt.beforeRevision === s.request.expectedRevision && equal(receipt.counts, counts) &&
          receipt.instance === s.tree.instance && receipt.workspace === s.tree.workspace &&
          receipt.requestDigest === requestDigest({target: s.request.ref, expectedRevision: s.request.expectedRevision, changes: {operation: 'folder.delete'}}));
        const lookup = await s.lookup();
        check(lookup.ok === true && lookup.contractVersion === '0.0.11' && lookup.instance === s.tree.instance && lookup.workspace === s.tree.workspace && equal(lookup.receipt, receipt));
        check(after.live === false && after.entries.length === 0 && equal(s.model.folderRecovery(), {ref: s.request.ref, entries: s.before.entries}));
        const expectedEvents = [...entries.filter(entry => entry.kind === 'file').map(entry => ({kind: 'delete', operationId: s.request.operationId, ref: entry.ref, revision: sha(Buffer.from(entry.bytes))})),
          {kind: 'delete', operationId: s.request.operationId, ref: s.request.ref, revision: s.request.expectedRevision}];
        const byRef = values => [...values].sort((left, right) => comparePaths(left.ref, right.ref));
        check(after.events.length === counts.files + 1 && equal(byRef(after.events), byRef(expectedEvents)));
        const names = [s.folder.name, ...s.before.entries.flatMap(entry => [entry.path, entry.path.split('/').at(-1)])].filter(searchableCanary);
        const content = s.before.entries.filter(entry => entry.kind === 'file').flatMap(entry => {
          const bytes = Buffer.from(entry.bytes), decoded = bytes.toString('utf8');
          const fragments = new Set([decoded, decoded.trim(), ...decoded.split(/\r?\n/).map(line => line.trim())]);
          // Latin-1 keeps each stored byte intact when deriving base64 line
          // fragments, including binary data that is not valid UTF-8.
          const byteText = bytes.toString('latin1');
          const byteFragments = [byteText.trim(), ...byteText.split(/\r?\n/).flatMap(line => [line, line.trim()])].filter(value => value.length > 0);
          return [bytes.toString('base64'), ...byteFragments.map(value => Buffer.from(value, 'latin1').toString('base64')),
            ...[...fragments].filter(value => value.length > 0)
            .flatMap(canaryForms)];
        }).filter(searchableCanary);
        const canaries = [...names, ...content];
        const disclosed = (evidence, fragments) => containsCanary(evidence, fragments.filter(value => !syntaxCollision(value))) ||
          containsCanary(folderEvidenceProjection(...evidence), fragments.filter(syntaxCollision));
        check(!disclosed([response, lookup, after.events], canaries.filter(value => value.length > 1 && !syntaxCollision(value))) &&
          !disclosed(establishedFragmentEvidence(response, lookup, after.events, {instance: s.tree.instance, workspace: s.tree.workspace,
            targetRef: s.request.ref, eventRefs: expectedEvents.map(event => event.ref)}), canaries.filter(value => value.length === 1 || syntaxCollision(value))));
      });
    } else {
      for (const metadataAction of ['add', 'rewrite', 'lock']) for (let metadataIndex = 0; metadataIndex < OS_METADATA_NAMES.length; metadataIndex++)
        await use({metadataAction, metadataIndex}, async s => {
          s.model.changeFolder('metadata-' + metadataAction, metadataIndex);
          const tree = await s.list(), current = tree.entries?.find(entry => entry.ref === s.folder.ref);
          check(tree.ok === true && current?.revision === s.folder.revision);
          const changed = s.model.folderState(); check(folderRevision(changed.entries) === s.folder.revision);
          const response = await s.remove();
          check(response.ok === true && response.code !== 'CONFLICT' && response.receipt?.beforeRevision === s.request.expectedRevision &&
            response.receipt?.revision === s.request.expectedRevision && s.model.folderState().live === false);
        });
      for (const action of ['file-add', 'file-remove', 'file-rename', 'file-edit']) await use({}, async s => {
        s.model.changeFolder(action);
        const changed = s.model.folderState(), expected = folderRevision(changed.entries), tree = await s.list();
        check(expected !== s.folder.revision && tree.ok === true && tree.entries?.find(entry => entry.ref === s.folder.ref)?.revision === expected);
        const response = await s.remove();
        check(response.ok === false && response.code === 'CONFLICT' && response.effect === 'none' && response.currentRevision === expected &&
          equal(changed, s.model.folderState()));
      });
    }
  } catch (error) {
    if (error instanceof PrivateFolderEvidenceError) unavailable = true;
    else {check(false); serviceFailed = true;}
  }
  return finish(unavailable ? 'The kit private folder evidence is unavailable.'
    : serviceFailed ? 'A service operation failed while checking the folder row.' : null);
}
