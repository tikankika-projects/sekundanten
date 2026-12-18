import { callerSchema } from './workspace-logs.js';
import { isUuid } from './own-work-document.js';
import { z } from 'zod';
export const mediaTypeTokenPattern = /^[a-z0-9!#$%&'*+.^_`|~-]+\/[a-z0-9!#$%&'*+.^_`|~-]+$/;
const uuid = z.string().refine(isUuid);
const name = z.string().refine(value => Buffer.from(value, 'utf8').toString('utf8') === value && value === value.normalize('NFC') && Buffer.byteLength(value) >= 1 && Buffer.byteLength(value) <= 255 && !/^[._]|[/\\\p{Cc}\p{Cf}]/u.test(value));
const reasonSchema = z.strictObject({ code: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/), detail: z.strictObject({ key: z.enum(['ps', 'parts', 'sek']) }).optional() });
const revision = z.string().regex(/^[a-f0-9]{64}$/);
const storedMediaType = z.string().max(255).regex(mediaTypeTokenPattern);
export const importSidecarSchema = z.strictObject({ ps: z.strictObject({ id: uuid, origin: z.literal('unknown'), actor: z.literal('learner'),
  operation: uuid, updated: z.string().datetime({ precision: 3 }), created: z.string().datetime({ precision: 3 }), metadata: z.literal(1),
  writer: z.string().min(1).max(128), normalisation: z.literal('none') }),
file: z.strictObject({ sha256: revision, bytes: z.number().int().nonnegative().max(1048576) }),
}).refine(value => value.ps.updated === value.ps.created);
export type ImportSidecar = z.infer<typeof importSidecarSchema>;
const receiptSchema = z.strictObject({
  changes: z.strictObject({ mediaType: storedMediaType }).optional(),
  sidecar: z.enum(['saved', 'unavailable']).optional(),
  caller: callerSchema.optional(), operationId: uuid, requestDigest: revision, outcome: z.enum(['confirmed', 'refused', 'unknown']),
  code: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/).nullable(), reason: reasonSchema.nullable(),
  currentRevision: z.null(), beforeRevision: z.null(), revision: revision.nullable(),
  ref: z.string().min(1).max(1024).nullable(), name: name.nullable(),
  at: z.string().datetime({ precision: 3 }), actor: z.literal('learner'), instance: z.string().min(1).max(128),
  workspace: z.string().min(1).max(128), scan: z.literal('unscanned').nullable(),
});
export const materialRecordSchema = z.strictObject({ caller: callerSchema.optional(), format: z.literal(2), workspace: z.string().min(1).max(128),
  confirmationVersion: z.literal(1).optional(),
  digestVersion: z.literal(1).optional(),
  runProfile: z.union([
    z.strictObject({ mode: z.literal('developer'), gate: z.literal('bypassed'), dataClass: z.literal('fabricated') }),
    z.strictObject({ mode: z.literal('production'), gate: z.literal('absent'), dataClass: z.literal('real') }),
  ]).optional(),
  authority: z.string().min(1).max(128), under: z.string().min(1).max(1024).nullable(),
  expires: z.number().finite(), operationId: uuid, requestDigest: revision,
  plan: z.strictObject({ name, ref: z.string().min(1).max(1024), revision, scan: z.literal('unscanned'), origin: z.literal('unknown'), mediaType: z.string().max(255).optional(), sidecar: importSidecarSchema.optional() }).nullable(),
  receipt: receiptSchema.nullable(),
}).refine(record => (!record.plan?.sidecar || record.plan.sidecar.ps.operation === record.operationId && record.plan.sidecar.file.sha256 === record.plan.revision &&
    (!record.receipt || record.receipt.outcome !== 'confirmed' || record.receipt.at === record.plan.sidecar.ps.created)) &&
  (!record.receipt?.sidecar || record.receipt.outcome === 'confirmed' && record.plan?.sidecar !== undefined) &&
  // Only a confirmation under the stored-type rules may carry this closed observation.
  (record.confirmationVersion === 1
    ? record.receipt?.outcome === 'confirmed' && record.receipt.changes !== undefined && record.receipt.changes.mediaType === record.plan?.mediaType
    : record.receipt?.changes === undefined));

