import type { OwnWorkStore } from './own-work-store.js';
import type { MaterialAdd } from './material-add.js';
import { OwnWorkError } from './own-work-document.js';
import { operationTexts, missingSaveTexts } from './journal-record.js';
import { invalidSaveIdentifier, saveOutcomeUnknown, unreadableOperationLookup } from './person-texts.js';
import { unsupportedDrive } from './platform.js';
import { operationLookupInput, boundOperationLookupAction } from './shell-declarations.js';
import { workspaceExtension } from './workspace-contract.js';
import { writerCallAlive } from './writer-calls.js';

/** The save and import journals are read without a writer lock. Prepared records cannot prove publication or absence. */
export async function operationLookup(value: unknown, instance: string, saves?: () => Promise<OwnWorkStore>, imports?: MaterialAdd): Promise<Record<string, unknown>> {
  const envelope = { contractVersion: workspaceExtension, instance };
  const parsed = operationLookupInput.safeParse(value);
  if (!parsed.success) {
    // Preserve the import lookup's existing validation/readiness reply for malformed input.
    const imported = await imports?.lookup(value);
    if (imported) return imported;
    const personTexts = invalidSaveIdentifier;
    return { ...envelope, ok: false, code: 'INVALID_INPUT', effect: 'none', message: personTexts.sv, personTexts };
  }
  let workspace: string | undefined;
  const unknown = () => ({ ...envelope, ...(workspace ? { workspace } : {}), ok: false, code: 'UNKNOWN', effect: 'unknown',
    message: saveOutcomeUnknown.sv, personTexts: saveOutcomeUnknown,
    actions: [boundOperationLookupAction(parsed.data.operationId)] });
  if (writerCallAlive(parsed.data.operationId)) return unknown();
  // A live writer can still publish; inspect neither journal until its handler has settled.
  const imported = await imports?.lookup(value);
  if (writerCallAlive(parsed.data.operationId)) return unknown();
  if (imported?.code === 'PS_NOT_READY' && !imported.workspace) return imported;
  if (!saves) return imported ?? { ...envelope, ok: false, code: 'PS_NOT_READY', effect: 'none' };
  const importedOwned = !!imported && await imports!.ownsOperation(parsed.data.operationId).catch(() => false);
  try {
    const store = await saves();
    workspace = `workspace:${(await store.describe('learner')).workspaceId}`;
    const outcome = await store.inspectSavedOperation(parsed.data.operationId, 'learner');
    if (writerCallAlive(parsed.data.operationId)) return unknown();
    if (importedOwned) return outcome ? unknown() : imported!;
    if (!outcome) {
      if (!imported) return { ...envelope, workspace, ok: false, code: 'NOT_FOUND', effect: 'none',
        message: missingSaveTexts.sv, personTexts: missingSaveTexts };
      if (imported.code === 'NOT_FOUND') return { ...imported, message: missingSaveTexts.sv, personTexts: missingSaveTexts };
      if (imported.code === 'UNREADABLE_OPERATION' && imported.effect === 'unknown') return imported;
      return unknown();
    }
    if (outcome.state === 'unknown') return unknown();
    return { ...envelope, workspace, ...outcome, ok: true };
  } catch (error) {
    if (writerCallAlive(parsed.data.operationId)) return unknown();
    if (importedOwned) return imported!;
    if (unsupportedDrive(error)) return { ...unknown(), reason: { code: 'DRIVE_UNSUPPORTED' } };
    if (!(error instanceof OwnWorkError)) return unknown();
    if (error.code === 'NOT_FOUND') {
      const personTexts = 'personTexts' in error ? operationTexts(error) : missingSaveTexts;
      return { ...envelope, ...(workspace ? { workspace } : {}), ok: false, code: error.code,
        effect: 'none', message: personTexts.sv, personTexts };
    }
    if (error.code !== 'UNREADABLE_OPERATION') return unknown();
    const personTexts = unreadableOperationLookup(operationTexts(error));
    return { ...envelope, ...(workspace ? { workspace } : {}), ok: false, code: error.code,
      effect: 'unknown', message: personTexts.sv, personTexts };
  }
}
