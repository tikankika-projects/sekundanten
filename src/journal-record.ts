import { isUuid, OwnWorkError } from './own-work-document.js';
import { olderStudyFolder, unreadableOperation } from './person-texts.js';

/** Recognise only the retired envelope, without trusting its request, bytes or target. */
export function isOlderSaveRecord(value: unknown, unversioned?: 'creation' | 'change') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const legacyKeys = ['state', 'operationId', 'actor', 'requestDigest', 'target'];
  let optionalKeys: string[] = [];
  if (unversioned === 'creation') legacyKeys.push('name', 'revision', 'bytes');
  // Retired refusals and digest-only conflicts held no request or document bytes.
  else if (record.state === 'refused') legacyKeys.push('code', 'effect');
  else if (record.state === 'conflict' && !Object.hasOwn(record, 'request')) {
    legacyKeys.push('beforeRevision', 'proposedRevision');
    optionalKeys = ['observedRevision'];
  } else {
    legacyKeys.push('request', 'beforeRevision', 'resultingRevision', 'beforeBytes', 'afterBytes');
    optionalKeys = ['receipt', 'observedRevision'];
  }
  const legacy = unversioned && !Object.hasOwn(record, 'format') && legacyKeys.every(key => Object.hasOwn(record, key)) &&
    Object.keys(record).every(key => legacyKeys.includes(key) || optionalKeys.includes(key));
  return record.format === 1 || !!legacy;
}
export function refuseOlderSaveRecord(value: unknown, effect: 'none' | 'unknown', unversioned?: 'creation' | 'change') {
  if (isOlderSaveRecord(value, unversioned))
    throw Object.assign(new OwnWorkError('UNREADABLE_OPERATION', effect), { message: olderStudyFolder.sv, personTexts: olderStudyFolder });
}
export interface DeletedRecord { format: 2; state: 'deleted'; operationId: string }
export const deletedRecord = (operationId: string): DeletedRecord => ({ format: 2, state: 'deleted', operationId });
export function isDeletedRecord(value: unknown, operationId: string): value is DeletedRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as DeletedRecord;
  return Object.keys(record).length === 3 && record.format === 2 && record.state === 'deleted' && record.operationId === operationId && isUuid(operationId);
}


export { ownWorkMissingTexts } from './person-texts.js';

export const operationTexts = (error: unknown) =>
  error instanceof OwnWorkError && 'personTexts' in error ? error.personTexts as typeof unreadableOperation : unreadableOperation;

/** Missing save evidence says nothing about the document's current existence or bytes. */
export const missingSaveTexts = {
  sv: 'Den sparningen går inte att hitta. Det säger inte om ditt dokument har ändrats. Titta i din studiemapp innan du sparar igen.',
  en: 'That save cannot be found. This does not tell whether your document changed. Look in your study folder before you save again.',
};

export { missingSaveTexts as deletedJournalTexts };
