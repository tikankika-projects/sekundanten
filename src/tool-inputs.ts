import { z } from 'zod';
import { form, titled, inputLabels, materialInputLabels, ownWorkInputLabels } from './input-labels.js';
import { partStatementDescription } from './person-texts.js';
import { isUuid, partStatementSchema } from './own-work-document.js';
import { courseLocationFields } from './course-location.js';

/** Shared dispatch schemas: action declarations use these same objects, including loose admission. */
export const emptyToolInput = z.strictObject({});
export const initWorkspaceToolInput = titled(z.strictObject({ root: z.string().min(1).max(4096).optional(),
  location: z.string().min(1).max(4096).optional(), confirm: z.union([z.boolean(), z.string().max(256)]).optional() }));
const loose = (fields: string[]) => titled(z.object(Object.fromEntries(fields.map(field => [field, z.unknown().optional()]))).passthrough());
// Mirrors the vendored context runner's REQUEST contract; course-replies exercises every key.
export const contextRequestKeys = new Set(['workspaceRef', 'operationId', 'confirm']);
export const upgradeWorkspaceToolInput = loose(['confirm']);
export const initContextToolInput = loose([...contextRequestKeys]);
export const initCourseToolInput = loose(['workspaceRef', 'name', 'operationId', 'confirm']);
export const materialAddToolInput = loose(['under', 'name', 'operationId', 'content', 'mediaType', 'source', 'encoding']).meta(form(z.object({
  under: z.string().min(1), name: z.string(), operationId: z.string(), content: z.string(), mediaType: z.string().max(255).optional(),
  source: z.object({ kind: z.enum(['own', 'excerpt']), note: z.string().optional() }).passthrough().optional(),
  encoding: z.enum(['base64', 'utf-8']).optional(),
}).passthrough(), materialInputLabels));

const uuidForm = 'Expected a UUID (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx).';
const uuid = z.string({ error: uuidForm }).refine(isUuid, { error: uuidForm });
const workspaceForm = 'Expected a UUID or workspace:<uuid> reference.';
const workspaceId = z.string({ error: workspaceForm })
  .refine(value => isUuid(value.startsWith('workspace:') ? value.slice(10) : value), { error: workspaceForm })
  .transform(value => value.startsWith('workspace:') ? value.slice(10) : value)
  .describe(workspaceForm);
const target = z.strictObject({ serviceId: z.string(), workspaceId, objectId: uuid });
export const ownWorkListToolInput = titled(z.strictObject({ workspaceId, ...courseLocationFields,
  limit: z.number().int().min(1).max(200).default(100), cursor: z.string().min(1).max(8192).optional(),
}));
export const ownWorkReadToolInput = titled(z.strictObject({ target, ...courseLocationFields }));
export const ownWorkOperationToolInput = titled(z.strictObject({ target, operationId: uuid, ...courseLocationFields }));
export const partStatementInputFields = {
  stated: partStatementSchema.shape.stated.describe(partStatementDescription.en)
    .meta({ title: inputLabels.stated!.en }),
  sources: partStatementSchema.shape.sources.describe('Sources in their own words, at most 20 notes of 1 to 500 characters without control characters.')
    .meta({ title: inputLabels.sources!.en }),
};
const blockTextInput = z.string().meta({ maxLength: 262144, title: inputLabels.text!.en }).describe('Use LF line breaks, or uniform CRLF when editing a CRLF document. Mixed line breaks and lone carriage returns are refused. A missing final newline is added in the document’s existing style.');
export const morePartsInput = (text: z.ZodString) => z.array(z.strictObject({ text: text.meta({ title: inputLabels.text!.en }), ...partStatementInputFields })).min(1).max(99)
  .describe('Following text parts, in order.');
const commitBlockInput = z.strictObject({ id: uuid, text: blockTextInput, ...partStatementInputFields, moreParts: morePartsInput(blockTextInput).optional() });
export const ownWorkCommitInput = z.strictObject({ target, operationId: uuid,
  ...courseLocationFields,
  expectedRevision: z.string({ error: 'Expected a 64-character lowercase hexadecimal revision.' })
    .regex(/^[a-f0-9]{64}$/, { error: 'Expected a 64-character lowercase hexadecimal revision.' }),
  changes: z.strictObject({
    // Keep the declared limit; the owning service supplies the size refusal and retains its byte limits.
    blocks: z.array(commitBlockInput).max(100).optional(),
    properties: z.strictObject({ set: z.record(z.string(), z.unknown()).optional(), unset: z.array(z.string()).max(50).optional() }).optional(),
  }),
});

// Optional statements and following runs reach the fixed bilingual refusal.
// The declared schema is shared by the tool and every shell form.
export const ownWorkCommitToolInput = ownWorkCommitInput.extend({
  changes: ownWorkCommitInput.shape.changes.extend({
    blocks: z.array(commitBlockInput.extend({ stated: z.unknown().optional(), sources: z.unknown().optional(), moreParts: z.unknown().optional() })).max(100).optional(),
  }),
}).meta(form(ownWorkCommitInput, ownWorkInputLabels));

/** Preserve the complete R12 declaration when an init reply crosses output validation. */
export const actionDeclarationSchema = z.object({ name: z.string(), kind: z.enum(['read', 'lookup', 'replay', 'operation']),
  label: z.union([z.string(), z.object({ sv: z.string(), en: z.string() })]), tool: z.string(),
  inputSchema: z.record(z.string(), z.unknown()), args: z.record(z.string(), z.unknown()).optional(),
  aliases: z.array(z.string()).optional(), operationId: z.string().optional(),
}).passthrough();
