import { z } from 'zod';
import { form, titled, actionForm, fixedReadForm, toolInputLabels, toolValueLabels } from './input-labels.js';
import { partStatementInputFields, morePartsInput, emptyToolInput, initWorkspaceToolInput, upgradeWorkspaceToolInput, initContextToolInput, initCourseToolInput, materialAddToolInput, ownWorkListToolInput, ownWorkReadToolInput, ownWorkOperationToolInput, ownWorkCommitToolInput } from './tool-inputs.js';
import { partStatementDescription, courseFolderDescription, stateFolderNotice, loggedToolUse, boxReadingSummary } from './person-texts.js';
import { workspaceFileInput, workspaceTreeInput } from './workspace-read.js';
import { courseLocationFields } from './course-location.js';

/** Supplied service wording, independent of envelope and declaration versions. */
export const serviceIntroduction = {
  serviceName: { sv: 'Sekundanten', en: 'Sekundanten' },
  description: { sv: 'Sekundanten ger metodstöd för ditt lärande och kan spara dina egna texter.',
    en: 'Sekundanten provides method support for your learning and can save your own texts.' },
  dataLocationText: { sv: `Filer lagras där Sekundanten körs. Ny sparad text börjar med AI:ns uppfattning om vem som skrivit varje textdel och källor du nämnt; det är inget bevis. Programmet sparar när AI:n säger att du valt att spara, utan ny fråga. Importer får normalt en liten fil bredvid sig med .ps.json efter namnet: tidpunkt, digitalt fingeravtryck, inget innehåll. Handändringar loggas vid en senare sparning, ibland inte alls. Kursens sparningar, ändringar och nya mappar loggas i kursens _system/logs; övriga ändringar och uppgifter om ${loggedToolUse.sv} i studiemappens _system/logs. Metodleveranser loggas i vald kurs om det går, annars i studiemappen. Kursvalet ändrar inte metodtexten. Leveransloggen följer med kursmappen om du delar eller flyttar den. Loggar kan ha filnamn och sökvägar vid lyckad fil- eller mappläsning, aldrig text, argument eller svar. Avslag och fel loggar inga filnamn. Undvik elevers namn i filnamn. ${stateFolderNotice.sv} Kontrollen använder kända mappar även utan klientens uppgifter om öppna mappar. Filer i chatten når AI-klienten; klienten och modellleverantören ansvarar för sin lagring.`,
    en: `Files are stored where Sekundanten runs. New saved text starts with the AI’s understanding of who wrote each passage and the sources you named; this is not proof. The program saves when the AI says you decided, without asking again. Imports normally get a small file beside them with .ps.json added to the name: time added, a file fingerprint, no content. Hand edits are logged at a later save, sometimes not at all. Course saves, changes and new folders go in that course’s _system/logs; other changes and records of ${loggedToolUse.en} in the study folder’s _system/logs. Method deliveries go in the chosen course’s log if possible, otherwise the study folder’s. Course selection does not change the method text. The delivery log travels with the course folder if you share or move it. Logs may hold file names and paths for successful file or folder reads, never text, arguments or replies. Refusals and errors log no file name. Avoid pupils’ names in file names. ${stateFolderNotice.en} Checks use known folders even without a client folder list. Files in chat reach the AI client; the client and model provider handle their own retention.` },
  authenticationText: { sv: 'Sekundanten läser ingen inloggningsuppgift för denna anslutning. Värden ansvarar för åtkomsten till anslutningen.',
    en: 'Sekundanten reads no credential for this connection. The host controls access to the connection.' },
  summary: { sv: 'Metodstöd, en vald arbetsyta och dina egna texter.', en: 'Method support, a selected workspace and your own texts.' },
};

/** Wording for the local Reader; ordinary and box launches retain their existing text. */
export const readerIntroduction = {
  ...serviceIntroduction,
  description: { sv: 'Sekundanten visar kursens texter och metodstödet här. Du sparar i AI-klienten.',
    en: "Sekundanten shows the course's texts and method support here; saving happens in the AI client." },
  dataLocationText: {
    sv: 'Sekundanten ändrar inget i dina studiefiler. Den för fortfarande logg över verktygsanrop och levererade metodtexter. Vid lyckad läsning loggas filens eller den namngivna mappens sökväg i arbetsytan, aldrig text, argument eller svar. Metodleveranser loggas i vald kurs om det går, annars i studiemappen. Leveransloggen följer med kursmappen om du delar eller flyttar den. Undvik elevers namn i filnamn. Teknisk diagnostik lagras separat från studiemappen. Klienten och modellleverantören ansvarar för sin lagring.',
    en: "Sekundanten changes none of your study files. It still writes the call log and the method-delivery log. Successful reads of files or named folders record the workspace-relative path, never text, arguments or replies. Method deliveries go in the chosen course's log if possible, otherwise the study folder's. The delivery log travels with the course folder if you share or move it. Avoid pupils' names in file names. Technical diagnostics are stored separately from the study folder. The client and model provider handle their own retention.",
  },
  summary: { sv: 'Kursens texter och metodstöd. Du sparar i AI-klienten.',
    en: 'Course texts and method support; saving happens in the AI client.' },
};

/** The box has its own introduction; local storage and logging wording does not apply. */
export const boxIntroduction = {
  serviceName: { sv: 'Sekundanten', en: 'Sekundanten' },
  description: { sv: 'Här läser du din studiemapp och Sekundantens metodtexter.',
    en: "Here you read your study folder and Sekundanten's method texts." },
  dataLocationText: {
    sv: 'Din studiemapp ligger i lådan, på servern där tjänsten körs. Den här anslutningen ändrar inget av ditt innehåll. När du läser en metodtext skrivs en rad i mappens leveranslogg om vilken text som lämnades och när.',
    en: "Your study folder is kept in the box, on the server where this service runs. This connection changes none of your content. When you read a method text, a line is written to the folder's delivery log saying which text was delivered and when.",
  },
  authenticationText: {
    sv: 'Sekundanten har inte kontrollerat vem du är. Anslutningen ger dig ingen särskild roll i Sekundanten.',
    en: 'Sekundanten has not verified who you are. This connection gives you no special role in Sekundanten.',
  },
  summary: boxReadingSummary,
};

export const readerLoggingNotice = {
  sv: 'I studiemappens _system/logs loggar Sekundanten vilka verktyg som används och när. Metodleveranser loggas i vald kurs om det går, annars i studiemappen. Vid lyckad läsning av en fil eller en namngiven mapp loggas sökvägen i arbetsytan. Loggarna innehåller aldrig text, argument eller svar. Undvik elevers namn i filnamn.',
  en: 'In the study folder’s _system/logs, Sekundanten logs which tools are used and when. Method deliveries go in the chosen course’s log if possible, otherwise the study folder’s. Successful reads of files or named folders record the workspace-relative path. Logs never hold text, arguments or replies. Avoid pupils’ names in file names.',
};

export const workspaceListing = { order: {
  sv: 'Mappar visas före filer. Namnen följer en fast teckenordning: A–Z före a–z och till exempel ä, å och ö efter z. Innehållet i en mapp följer direkt efter mappen.',
  en: 'Folders come before files. Names follow a fixed character order: A–Z before a–z, and for example ä, å and ö after z. Each folder is followed immediately by its contents.',
} };

export const componentStateLabels = {
  unknown: { sv: 'Inte kontrollerad', en: 'Not established' },
  missing: { sv: 'Mappen saknas', en: 'Folder missing' },
  incomplete: { sv: 'Delar saknas', en: 'Parts missing' },
  present: { sv: 'Mappen finns', en: 'Folder present' },
};

export const methodInput = titled(z.strictObject({
  id: z.string().min(1).max(128).describe('A method or component identifier from this release, including foundation or entry. Component declarations return their declared method texts without declaration bodies.'),
  releaseIdentity: z.string().min(1).max(128),
  course: z.string().max(4096).optional().describe('Optional workspace-relative course folder, for example kurser/Biologi 1. This only selects where the delivery is logged; it does not select or change the text. An unavailable or invalid course falls back to the study log without blocking delivery.'),
}));

// The read surface still judges malformed requests and returns the family's refusal envelope.
// Metadata describes the same admitted requests without moving validation into SDK dispatch.
export const workspaceTreeToolInput = z.object({ scope: z.unknown().optional(), under: z.unknown().optional(),
  depth: z.unknown().optional(), limit: z.unknown().optional(), cursor: z.unknown().optional() }).passthrough().meta(form(workspaceTreeInput));
const boxTreeLabels = { '/scopeRef': { sv: 'Omfattning', en: 'Scope' }, '/componentId': { sv: 'Del', en: 'Part' } };
const boxTreeFields = workspaceTreeInput.extend({ scopeRef: z.string().optional(), componentId: z.string().optional() });
const boxTreeInput = boxTreeFields.meta({ ...form(boxTreeFields, boxTreeLabels), $schema: 'https://json-schema.org/draft/2020-12/schema' });
export const boxWorkspaceTreeToolInput = workspaceTreeToolInput.extend({ scopeRef: z.string().optional(), componentId: z.string().optional() })
  .meta(form(boxTreeInput, boxTreeLabels));
export const workspaceFileToolInput = z.object({ ref: z.unknown().optional(), range: z.unknown().optional() }).passthrough().meta(form(workspaceFileInput));
const boxFileInput = workspaceFileInput.meta({ ...form(workspaceFileInput), $schema: 'https://json-schema.org/draft/2020-12/schema' });

const saveDescription = {
  sv: 'Spara en text när du har valt att spara den. Välj kursen och en mapp i den för kursarbete; utan ett kursval sparas texten i Eget material. Om svaret saknas eller sparningen är osäker, behåll texten och be AI:n kontrollera filen innan du väljer att spara igen.',
  en: 'Save a text when you have chosen to save it. Choose the course and a folder inside it for course work; without a course selection the text is saved in Eget material. If the reply is missing or the save is uncertain, keep the text and ask the AI to check the file before choosing to save again.',
};
const uuidForm = 'Expected a UUID (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx).';
export const ownWorkCreateInput = titled(z.strictObject({
  ...courseLocationFields,
  operationId: z.string({ error: uuidForm }).regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, { error: uuidForm }),
  ...partStatementInputFields,
  moreParts: morePartsInput(z.string().max(262144).describe('Use LF line breaks; carriage returns are refused. A missing final LF newline is added.')).optional(),
  title: z.string().min(1).max(200), text: z.string().max(262144).describe('Use LF line breaks; carriage returns are refused. A missing final LF newline is added.'),
}).describe(`${saveDescription.en} ${partStatementDescription.en}`));
export const ownWorkCreateToolInput = z.object({ operationId: z.unknown().optional(),
  title: z.unknown().optional(), text: z.unknown().optional(), moreParts: z.unknown().optional(),
  stated: z.unknown().optional(), sources: z.unknown().optional() }).passthrough().meta(form(ownWorkCreateInput));

export const courseOverviewInput = titled(z.strictObject({ course: z.string().min(1).max(4096).describe('An existing course name or folder, for example Biologi 1 or kurser/Biologi 1.') }));
export const courseOverviewToolInput = z.object({ course: z.unknown().optional() }).passthrough().meta(form(courseOverviewInput));

export const courseFolderCreateInput = titled(z.strictObject({ ...courseLocationFields,
  course: z.string().min(1).max(4096), name: z.string().min(1).max(255), operationId: ownWorkCreateInput.shape.operationId,
  kind: z.string().max(64).optional().describe('An optional kind id from the course kinds. A folder without a kind works as before. A refusal for an unknown kind lists the kinds.'),
}).describe(courseFolderDescription.en));
export const courseFolderCreateToolInput = z.object({ course: z.unknown().optional(), folder: z.unknown().optional(),
  name: z.unknown().optional(), operationId: z.unknown().optional(), kind: z.unknown().optional() }).passthrough().meta(form(courseFolderCreateInput));
export const courseFolderCreateAction = {
  name: 'course_folder_create', kind: 'operation', label: { sv: 'Skapa en mapp i kursen', en: 'Create a folder in the course' },
  tool: 'course_folder_create', ...actionForm(courseFolderCreateInput), operationIdField: 'operationId', effectClass: 'change',
  description: courseFolderDescription,
};
export const ownWorkCreateAction = {
  name: 'own_work_create', kind: 'operation', label: { sv: 'Spara min text', en: 'Save my text' },
  tool: 'own_work_create', ...actionForm(ownWorkCreateInput), fieldValueLabels: toolValueLabels.own_work_create,
  description: { sv: saveDescription.sv + ' ' + partStatementDescription.sv, en: saveDescription.en + ' ' + partStatementDescription.en }, operationIdField: 'operationId', effectClass: 'change',
};

export const operationLookupInput = titled(z.strictObject({ operationId: ownWorkCreateInput.shape.operationId }));
export const operationLookupToolInput = z.object({ operationId: z.unknown().optional() }).passthrough().meta(form(operationLookupInput));
export const operationLookupAction = {
  name: 'lookup', kind: 'read', label: { sv: 'Kontrollera en sparning eller ändring', en: 'Check a save or edit' },
  tool: 'operation_lookup_sek', ...actionForm(operationLookupInput),
};
export const boundOperationLookupAction = (operationId: string) => ({
  ...operationLookupAction, kind: 'lookup', operationId, args: { operationId },
});

export const readActions = [
  { name: 'tree.list', kind: 'read', label: { sv: 'Visa mappar och filer', en: 'Show folders and files' },
    tool: 'workspace_tree_sek', ...actionForm(workspaceTreeInput), args: { scope: 'scope:workspace' } },
  { name: 'file.read', kind: 'read', label: { sv: 'Läs en fil', en: 'Read a file' },
    tool: 'file_read_sek', aliases: ['workspace_file_sek'], ...actionForm(workspaceFileInput) },
];

export function methodReadAction(releaseIdentity: string) {
  return { name: 'method.read', kind: 'operation', label: { sv: 'Läs metodstöd och logga leveransen', en: 'Read method support and log the delivery' }, tool: 'method_read_sek',
    ...actionForm(methodInput),
    args: { releaseIdentity } };
}

export function componentListingAction(ref: string, box = false, componentId?: string) {
  return folderOpenAction(ref, box, componentId);
}

export function fileOpenAction(ref: string, box = false) {
  const args = { ref };
  return { ...readActions[1]!, ...(box ? fixedReadForm(boxFileInput, args) : {}), args };
}

export function treeReadAction(args: Record<string, unknown>, box = false) {
  return { ...readActions[0]!, ...(box ? fixedReadForm(boxTreeInput, args, boxTreeLabels) : {}), args };
}

export function folderOpenAction(ref: string, box = false, componentId?: string) {
  return { ...treeReadAction({ scope: 'scope:workspace', under: ref,
    ...(box && componentId ? { scopeRef: 'scope:workspace', componentId } : {}) }, box), label: { sv: 'Öppna mapp', en: 'Open folder' } };
}

export function listingContinuationAction(input: unknown, cursor: string, box = false) {
  return { ...treeReadAction({ ...(box ? boxTreeInput : workspaceTreeInput).parse(input), cursor }, box), name: 'tree.continue', label: { sv: 'Visa fler', en: 'Show more' } };
}

export function contextMethodAction(label: { sv: string; en: string }, args: Record<string, unknown>, releaseIdentity: string) {
  return { name: 'support_prepare', kind: 'operation' as const, label, tool: 'support_prepare',
    ...actionForm(methodInput), args: { ...args, releaseIdentity } };
}

/** Each declaration serialises the same schema object registered by the native tool. */
const operationInputs = {
  init_workspace_sek: initWorkspaceToolInput, upgrade_workspace_sek: upgradeWorkspaceToolInput,
  workspace_tree_sek: workspaceTreeToolInput, file_read_sek: workspaceFileToolInput,
  support_discover: emptyToolInput, support_prepare: methodInput, method_read_sek: methodInput,
  operation_lookup_sek: operationLookupToolInput, sekundanten_start: emptyToolInput,
  init_context_sek: initContextToolInput, init_course: initCourseToolInput,
  own_work_describe: emptyToolInput, own_work_list: ownWorkListToolInput, own_work_read: ownWorkReadToolInput,
  own_work_create: ownWorkCreateToolInput, own_work_commit: ownWorkCommitToolInput,
  course_folder_create: courseFolderCreateToolInput, course_overview: courseOverviewToolInput,
  own_work_operation_read: ownWorkOperationToolInput, own_work_operation_recover: ownWorkOperationToolInput,
  material_add_sek: materialAddToolInput,
};
function operation(name: string, label: { sv: string; en: string }, tool: keyof typeof operationInputs,
  kind: 'read' | 'operation', bindings: { args?: Record<string, unknown>; aliases?: string[] } = {}) {
  return { name, kind, label, tool, ...actionForm(operationInputs[tool], toolInputLabels[tool]),
    ...(toolValueLabels[tool] ? { fieldValueLabels: toolValueLabels[tool] } : {}), ...bindings };
}

export const materialAddOperations = [operation('material.add', { sv: 'Lägg till material', en: 'Add material' }, 'material_add_sek', 'operation')];
export const methodScopeOperations = [operation('method.read', { sv: 'Läs', en: 'Read' }, 'method_read_sek', 'operation')];

/** The same scope declaration accompanies init and describe, limited to tools this service offers. */
export function workspaceOperations(production: boolean, box?: false, lookup?: boolean, personActions?: boolean,
  setup?: { context: boolean; course: boolean }, readOnly?: boolean): ReturnType<typeof operation>[];
export function workspaceOperations(production: boolean, box: boolean, lookup?: boolean, personActions?: boolean,
  setup?: { context: boolean; course: boolean }, readOnly?: boolean): (ReturnType<typeof operation> | { name: string; tool: string; aliases: string[] })[];
export function workspaceOperations(production: boolean, box = false, lookup = production && !box, personActions = true,
  setup = { context: true, course: true }, readOnly = false) {
  return [
    ...(!box && personActions ? [
      operation('init_workspace_sek', { sv: 'Välj eller anslut en mapp', en: 'Choose or connect a folder' }, 'init_workspace_sek', 'operation', { args: {} }),
      operation('upgrade_workspace_sek', { sv: 'Lägg till Osorterat', en: 'Add Unsorted' }, 'upgrade_workspace_sek', 'operation', { args: {} }),
    ] : []),
    box ? treeReadAction({ scope: 'scope:workspace' }, true)
      : operation('tree.list', { sv: 'Visa mappar och filer', en: 'Show folders and files' }, 'workspace_tree_sek', 'read'),
    box ? { name: 'file.read', tool: 'file_read_sek', aliases: ['workspace_file_sek'] }
      : operation('file.read', { sv: 'Läs en fil', en: 'Read a file' }, 'file_read_sek', 'read', { aliases: ['workspace_file_sek'] }),
    operation('support_discover', { sv: 'Börja med Sekundanten', en: 'Start with Sekundanten' }, 'support_discover', 'operation', { args: {} }),
    operation('support_prepare', { sv: 'Hämta metodstöd', en: 'Get method support' }, 'support_prepare', 'operation'),
    ...(production ? [
      ...(lookup ? [operation('lookup', { sv: 'Kontrollera en sparning eller ändring', en: 'Check a save or edit' }, 'operation_lookup_sek', 'read')] : []),
      operation('sekundanten_start', { sv: 'Vad kan jag göra?', en: 'What can I do?' }, 'sekundanten_start', 'read', { args: {} }),
      // Service-owned steps after setup; neither has preset personal answers or a confirmation.
      ...(personActions && setup.context ? [operation('init_context_sek', { sv: 'Min riktning', en: 'My direction' }, 'init_context_sek', 'operation')] : []),
      ...(personActions && setup.course ? [operation('init_course', { sv: 'Skapa en kurs', en: 'Create a course' }, 'init_course', 'operation')] : []),
      operation('own_work_describe', { sv: 'Visa mitt material', en: 'Show my material' }, 'own_work_describe', 'read'),
      operation('own_work_list', { sv: 'Lista mitt material', en: 'List my material' }, 'own_work_list', 'read'),
      operation('course_overview', { sv: 'Visa kursens innehåll', en: 'Show what the course holds' }, 'course_overview', 'read'),
      operation('own_work_read', { sv: 'Läs mitt material', en: 'Read my material' }, 'own_work_read', 'read'),
      ...(!readOnly ? [
        operation('own_work_create', { sv: 'Spara en ny text', en: 'Save a new text' }, 'own_work_create', 'operation'),
        operation('course_folder_create', { sv: 'Skapa en mapp i kursen', en: 'Create a folder in the course' }, 'course_folder_create', 'operation'),
        operation('own_work_commit', { sv: 'Spara mina ändringar', en: 'Save my changes' }, 'own_work_commit', 'operation'),
      ] : []),
      operation('own_work_operation_read', { sv: 'Kontrollera en sparning', en: 'Check a save' }, 'own_work_operation_read', 'read'),
      ...(!readOnly ? [operation('own_work_operation_recover', { sv: 'Slutför en sparning', en: 'Complete a save' }, 'own_work_operation_recover', 'operation')] : []),
    ] : []),
  ];
}
