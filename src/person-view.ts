import { callLineSchema } from './workspace-logs.js';
import { OwnDocument } from './own-work-document.js';
import { savedFileText, withRefusalTexts } from './person-texts.js';
import { notesRefusalTexts } from './notes-texts.js';
import { carryResolvedRead } from './resolved-read.js';
import { z } from 'zod';

const handOff = z.strictObject({ action: z.string().min(1), textInput: z.string().min(1) }).optional();
export const personViewSchema = z.strictObject({
  textFields: z.array(z.string()).max(64), firstSentence: z.string().optional(),
  initialView: z.enum(['generic', 'document']),
  document: z.union([
    z.strictObject({ field: z.string().max(256), format: z.enum(['markdown', 'text', 'table']), view: z.enum(['rendered', 'source']),
      bodyField: z.string().max(256).optional(), titleField: z.string().max(256).optional(), propertiesField: z.string().max(256).optional(), handOff }),
    z.strictObject({ propertiesField: z.string().max(256), titleField: z.string().max(256).optional(), handOff }),
  ]).optional(),
});

export const firstSentenceView = (field: string) => ({ textFields: [field], firstSentence: field, initialView: 'generic' });
const genericView = { textFields: [], initialView: 'generic' };
export const markdownView = (field: string, bodyField?: string) => ({ textFields: [], initialView: 'document',
  document: { field, format: 'markdown', view: 'rendered', ...(bodyField === undefined ? {} : { bodyField }) } });
export const textView = (field: string) => ({ textFields: [], initialView: 'document',
  document: { field, format: 'text', view: 'source' } });
export const binaryView = (propertiesField: string) => ({ textFields: [], initialView: 'document', document: { propertiesField } });

/** Omit native metadata only when every declared block has an unambiguous binding and matching hash. */
export function markdownBody(content: string): string | undefined {
  try {
    const document = new OwnDocument(Buffer.from(content));
    if (!document.blocks.length || document.diagnostics.length || document.blocks.some(block => block.diagnostics.length)) return undefined;
    return content.slice(document.bodyOffset);
  } catch { return undefined; }
}

/** Point only at supplied prose. A missing plain reason keeps the generic view. */
export function withPersonView(reply: Record<string, unknown>): Record<string, unknown> {
  const suppliedMessageOnly = typeof reply.message === 'string' && reply.personTexts === undefined;
  reply = withRefusalTexts(reply);
  const notesTexts = typeof reply.code === 'string' ? notesRefusalTexts[reply.code] : undefined;
  if (notesTexts) reply = { ...reply, message: reply.message ?? notesTexts.sv, personTexts: reply.personTexts ?? notesTexts };
  let personView = reply.personView ?? genericView;
  if ((reply.ok === false || (reply.effect === 'none' || reply.effect === 'unknown') && reply.code) && typeof reply.message === 'string') {
    const texts = reply.personTexts;
    const bilingual = texts && typeof texts === 'object' && !Array.isArray(texts) &&
      Object.values(texts).length > 0 && Object.values(texts).every(value => typeof value === 'string');
    const matchingTranslation = bilingual && Object.values(texts as Record<string, string>).includes(reply.message);
    personView = firstSentenceView(bilingual && (!suppliedMessageOnly || matchingTranslation) ? '/personTexts' : '/message');
  }
  return carryResolvedRead(reply, { ...reply, personView });
}

export function withSavedText(reply: Record<string, unknown>, name: unknown): Record<string, unknown> {
  const checked = callLineSchema.shape.path.safeParse(name);
  const hasName = typeof checked.data === 'string';
  const savedText = savedFileText(checked.data);
  return { ...reply, ...(!hasName && typeof reply.message === 'string' ? { message: savedText.sv } : {}),
    savedText, personView: firstSentenceView('/savedText') };
}
