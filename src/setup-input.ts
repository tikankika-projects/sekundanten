import { z } from "zod";
import { isUuid } from "./own-work-document.js";

export const inputErrorsSchema = z.array(z.object({
  field: z.enum(["workspaceRef", "operationId", "name", "confirm"]).nullable(),
  unknown: z.number().int().positive().optional(), message: z.string(),
}));

const instructions = {
  workspaceRef: "skicka workspaceRef från sekundanten_start.workspaceRef eller uppsättningssvarets workspace.ref som en textsträng",
  operationId: "skicka ett nytt operationId (ett nytt UUID med små bokstäver) för det här försöket; använd samma operationId när bekräftelsen skickas",
  name: "skicka name som kursens namn med personens ord, som en textsträng",
};
const englishInstructions = {
  workspaceRef: 'send workspaceRef from sekundanten_start.workspaceRef or the set-up reply’s workspace.ref as a string',
  operationId: 'send a new operationId (a new lower-case UUID) for this attempt; use the same operationId when returning confirmation',
  name: 'send name as the course name in their words, as a string',
};

/** Describe input faults using only authored field names; caller keys and values never enter the reply. */
export function setupInputRefusal(request: unknown, allowed: ReadonlySet<string>, language: 'sv' | 'en' = 'sv') {
  const fields = request !== null && typeof request === "object" && !Array.isArray(request) ? request as Record<string, unknown> : undefined;
  const required = (Object.keys(instructions) as (keyof typeof instructions)[]).filter(field => allowed.has(field));
  const inputErrors: z.infer<typeof inputErrorsSchema> = required.filter(field => typeof fields?.[field] !== "string" || field === "operationId" && !isUuid(fields[field]))
    .map(field => ({ field, message: language === 'sv' ? `${field} ${fields?.[field] === undefined ? "saknas" : typeof fields[field] === "string" ? "är ogiltigt" : "har fel typ"}: ${instructions[field]}.`
      : `${field} ${fields?.[field] === undefined ? 'is missing' : typeof fields[field] === 'string' ? 'is invalid' : 'has the wrong type'}: ${englishInstructions[field]}.` }));
  if (!fields) inputErrors.unshift({ field: null, message: language === 'sv' ? `Begäran har fel typ: skicka ett objekt med ${required.slice(0, -1).join(", ")} och ${required.at(-1)}.`
    : `The request has the wrong type: send an object with ${required.slice(0, -1).join(', ')} and ${required.at(-1)}.` });
  let unknown = 0;
  for (const field of Object.keys(fields ?? {})) if (!allowed.has(field)) unknown++;
  if (unknown) inputErrors.push({ field: null, unknown, message: language === 'sv' ? `${unknown} okända fält: ta bort fält som inte hör till verktyget.`
    : `${unknown} unknown fields: remove fields that do not belong to this tool.` });
  return { inputErrors, message: inputErrors.map(error => error.message).join(" ") + (language === 'sv' ? ' Ingen ändring utfördes.' : ' No change was made.') };
}
