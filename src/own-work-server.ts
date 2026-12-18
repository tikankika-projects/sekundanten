import { z } from 'zod';
import { ownWorkMissingTexts, missingSaveTexts } from './journal-record.js';
import { installToolFailureBoundary } from './tool-failures.js';
import { savedName } from './saved-file.js';
import { writerCallAlive } from './writer-calls.js';
import type { ConsumerRoute } from './launch-route.js';
import { carryResolvedRead } from './resolved-read.js';
import { firstSentenceView, markdownBody, markdownView, withPersonView, withSavedText } from './person-view.js';
import { installShellCredentialGuard } from './launch-route.js';
import { unsupportedDrive } from './platform.js';
import { olderOwnWork, morePartsDescription, partStatementDescription, courseFolderRequestInvalid, invalidSaveIdentifier, editUnresolved, saveOutcomeUnknown, unresolvedOperation, driveUnsupported, unreadableOperation, unreadableOperationLookup, saveNameUnavailable } from './person-texts.js';
import { savingRefusalTexts } from './python-lock.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { OwnWorkError, ownWorkProfile } from './own-work-document.js';
import { Actor, OwnWorkStore } from './own-work-store.js';
import type { CourseLocation } from './course-location.js';
import { validCourseName } from './course-name.js';
import { ownWorkCreateInput, ownWorkCreateToolInput, courseFolderCreateInput, courseFolderCreateToolInput, courseOverviewInput, courseOverviewToolInput, boundOperationLookupAction } from './shell-declarations.js';
import type { ServerIdentity } from './server.js';
import { emptyToolInput, ownWorkListToolInput, ownWorkReadToolInput, ownWorkOperationToolInput, ownWorkCommitInput, ownWorkCommitToolInput } from './tool-inputs.js';

const overviewFolderSchema = z.object({
  folder: z.string().nullable(), present: z.boolean(), truncated: z.boolean(),
  entries: z.array(z.object({ name: z.string(), type: z.enum(['file', 'folder']), modifiedAt: z.string(), ref: z.string() })).max(100),
}).passthrough();
const courseOverviewOutput = z.object({
  ok: z.boolean(), course: z.string().optional(), layout: z.enum(['1', '2']).optional(),
  kinds: z.array(overviewFolderSchema).optional(), ownFolders: z.array(overviewFolderSchema).max(200).optional(),
  ownFoldersTruncated: z.boolean().optional(), folderKindsReadable: z.boolean().optional(),
}).passthrough();

const operationDescription = 'operationId is a UUID that the caller generates, one per new operation; keep it and the request unchanged for lookups or retries of an unknown outcome. After UNRESOLVED_OPERATION, stop repeating and show personTexts in their language. After NOT_FOUND, save again only on their fresh decision, with a new operationId.';
/** Bare course names are a tool-input convenience; internal locations remain workspace-relative paths. */
function courseAtBoundary(course: string) {
  const name = course.normalize('NFC');
  return !course.includes('/') && validCourseName(name) ? `kurser/${name}` : course;
}
export function createOwnWorkServer(identity: ServerIdentity, store: OwnWorkStore, actor: Actor, checkCredential?: () => Promise<void>, readOnly = false) {
  const server = new McpServer(identity, { instructions: 'Native SEK own-work development tools for a separately provisioned synthetic workspace. No method delivery. Saving is explicit; a receipt is historical, not proof of current content or learning.' });
  installToolFailureBoundary(server);
  if (checkCredential) installShellCredentialGuard(server.server, checkCredential);
  registerOwnWorkTools(server, identity, async () => store, actor, 'synthetic', undefined, 'client', undefined, readOnly);
  return server;
}
/**
 * The own-work tools over one store. In her folder the store exists only once init has bound it, so `store` refuses
 * before then with the store's own WORKSPACE_NOT_PROVISIONED; her folder holds no immutable result, so it has no result
 * reader, and it alone can create a document.
 */
export function registerOwnWorkTools(server: McpServer, identity: ServerIdentity, store: () => Promise<OwnWorkStore>, actor: Actor, kind: 'synthetic' | 'folder', instance?: string, route: ConsumerRoute = 'client', language?: () => string | null, readOnly = false) {
  function reply(outcome: Record<string, unknown>, runtimeId?: string, present = true) {
    const data = { ...outcome, profile: ownWorkProfile, server: identity, ...(instance ? { instance } : {}), ...(runtimeId ? { runtimeId } : {}) };
    const result = present || outcome.ok === false ? withPersonView(data) : data;
    return { ...(outcome.ok ? {} : { isError: true }), structuredContent: result, content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
  }
  async function execute(action: (store: OwnWorkStore) => Promise<unknown>, saveId?: string, present = true, lookup = false, edit = false, location?: CourseLocation) {
    let outcome: Record<string, unknown>;
    let runtimeId: string | undefined;
    try {
      const original = await store();
      const current = location?.course !== undefined || location?.folder !== undefined
        ? await original.atLocation({ ...location, course: location.course === undefined ? undefined : courseAtBoundary(location.course) }) : original;
      runtimeId = current.runtimeId; outcome = { ok: true, ...await action(current) as object };
    }
    catch (error) {
      outcome = unsupportedDrive(error) ? { ok: false, code: 'DRIVE_UNSUPPORTED', message: driveUnsupported.sv, effect: (error as { effect?: string }).effect === 'unknown' ? 'unknown' : 'none' } : error instanceof OwnWorkError ? { ok: false, code: error.code, effect: error.effect, ...('personTexts' in error ? { message: error.message, personTexts: error.personTexts } : {}), ...(error.recorded === undefined ? {} : { recorded: error.recorded }), ...(error.blockingOperationId ? { blockingOperationId: error.blockingOperationId } : {}) } : { ok: false, code: 'READ_UNAVAILABLE', effect: 'none' };
      const texts = savingRefusalTexts(error);
      if (texts) outcome = { ...outcome, message: texts.sv, personTexts: texts };
    }
    if (outcome.state === 'unknown' && !outcome.personTexts) outcome = { ...outcome, message: saveOutcomeUnknown.sv, personTexts: saveOutcomeUnknown, personView: firstSentenceView('/personTexts') };
    if (outcome.code === 'NOT_FOUND' && !outcome.message) {
      const texts = saveId || edit || lookup ? missingSaveTexts : ownWorkMissingTexts;
      outcome = { ...outcome, message: texts.sv, personTexts: texts };
    }
    if (outcome.code === 'UNREADABLE_OPERATION' && !outcome.personTexts) outcome = { ...outcome, message: unreadableOperation.sv, personTexts: unreadableOperation };
    if (lookup && outcome.code === 'UNREADABLE_OPERATION') {
      const personTexts = unreadableOperationLookup(outcome.personTexts as typeof unreadableOperation);
      outcome = { ...outcome, message: personTexts.sv, personTexts };
    }
    if (outcome.code === 'UNRESOLVED_OPERATION' && !outcome.personTexts) {
      const personTexts = saveId && !edit ? unresolvedOperation : editUnresolved;
      outcome = { ...outcome, message: personTexts.sv, personTexts };
    }
    if (saveId && outcome.effect === 'unknown') outcome = { ...outcome, actions: [boundOperationLookupAction(saveId)] };
    return reply(outcome, runtimeId, present);
  }
  const statementDescription = partStatementDescription.sv + ' / ' + partStatementDescription.en + ' ' + morePartsDescription.sv + ' / ' + morePartsDescription.en;
  const reads = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  const writes = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  const folder = kind === 'folder';
  server.registerTool('own_work_describe', { description: readOnly ? 'Describe the default own-work folder and the reading capabilities of this connection. Refused until their folder exists. Does not request or register methodology.' : folder ? 'Describe the default own-work folder and what this process may do. The save tools can also select an existing course and relative folder. Refused until their folder exists. Does not request or register methodology.' : 'Describe the pinned synthetic SEK workspace and this process actor’s capabilities. Does not request or register methodology.', inputSchema: emptyToolInput, annotations: reads }, () => execute(async store => {
    const description = await store.describe(actor, language?.());
    return readOnly ? { ...description, capabilities: { ...description.capabilities, create: false, commit: false, operationRecover: false } } : description;
  }));
  server.registerTool('own_work_list', { description: folder ? 'Lists a stable page of their saved own-work documents directly in one folder (limit 1 to 200, default 100; nextCursor continues as cursor for more): the selected course and relative folder, or Eget material when course and folder are omitted. Subfolders are not searched. workspace_tree_sek locates work elsewhere using the course’s issued folder ref as under; own_work_list lists the chosen relative folder.' : 'Lists a stable page of permitted existing own-work documents in the exact workspace (limit 1 to 200, default 100; nextCursor continues as cursor for more).', inputSchema: ownWorkListToolInput, annotations: reads }, request => execute(store => store.list(request.workspaceId, actor, request), undefined, true, false, false, request));
  if (folder) server.registerTool('course_overview', {
    description: "Read-only overview of one course's folders by kind and date. For the overview listing, inspects at most 2,000 directory entries per folder and returns at most 100, newest first among those inspected; truncated is true when either limit omits entries. Expands at most 200 own folders; ownFoldersTruncated is true when more may remain. These listing limits do not bound the earlier course-location check, which reads all names in the study folder and in its courses folder (kurser). A kind whose folder does not exist is returned with present false. Writes nothing.",
    inputSchema: courseOverviewToolInput, outputSchema: courseOverviewOutput, annotations: reads,
  }, request => {
    const parsed = courseOverviewInput.safeParse(request);
    if (!parsed.success) return reply({ ok: false, code: 'INVALID_INPUT', effect: 'none' });
    return execute(store => store.courseOverview(courseAtBoundary(parsed.data.course)), undefined, false);
  });
  server.registerTool('own_work_read', { description: readOnly ? 'Read the current authoritative document, properties and effective block origins. For course work, supply its course and relative folder. Text and properties are read only on this connection.' : 'Read the current authoritative document, properties and effective block origins. For course work, supply the same course and relative folder used to save it. En äldre text kan bara läsas; spara den som en ny text endast när personen ber om det. / An older text is read only; save it as a new text only when the person asks.', inputSchema: ownWorkReadToolInput, annotations: reads }, request => execute(async store => {
    const { target } = request;
    const document = await store.read(target, actor, { includeContent: route === 'shell' });
    if ('format' in document && document.format === 'older') return { document, personTexts: olderOwnWork, message: olderOwnWork.sv,
      personView: route === 'shell' ? { ...markdownView('/document/body'), textFields: ['/personTexts'], firstSentence: '/personTexts' } : firstSentenceView('/personTexts'),
      ...(route === 'shell' ? { format: 'markdown' } : {}) };
    if (route !== 'shell') return { document };
    const body = markdownBody(document.content!);
    const { body: _nativeBody, ...raw } = document;
    return { document: carryResolvedRead(document, { ...raw, ...(body === undefined ? {} : { body }) }),
      format: 'markdown', personView: markdownView('/document/content', body === undefined ? undefined : '/document/body') };
  }, undefined, route === 'shell', false, false, request));
  if (!folder) server.registerTool('own_work_result_read', { description: 'Read the separate immutable synthetic domain result; no save-back is available.', inputSchema: ownWorkReadToolInput, annotations: reads }, ({ target }) => execute(store => store.result(target, actor)));
  if (folder && !readOnly) server.registerTool('own_work_create', {
    description: operationDescription + ' Save one text of their own in an existing course and relative folder, or in Eget material when course and folder are omitted. Never replaces an existing file. Saves only when the person has decided to save it, one item per call; never on your own initiative. Give a title and the text with a new operationId; inspect an unknown outcome with the same operationId. Read it back with own_work_read and the same course and folder. ' + statementDescription,
    inputSchema: ownWorkCreateToolInput, annotations: writes,
  }, request => {
    const parsed = ownWorkCreateInput.safeParse(request);
    if (!parsed.success) {
      if (parsed.error.issues.every(issue => issue.path.at(-1) === 'text' && issue.code === 'too_big'))
        return reply({ ok: false, code: 'DOCUMENT_TOO_LARGE', effect: 'none' });
      if (parsed.error.issues.some(issue => ['stated', 'sources', 'moreParts'].includes(String(issue.path[0]))))
        return reply({ ok: false, code: 'INVALID_PART_STATEMENT', effect: 'none' });
      const personTexts = parsed.error.issues.some(issue => issue.path[0] === 'title')
        ? { sv: 'Rubriken måste vara text med 1 till 200 tecken.', en: 'The title must be text between 1 and 200 characters long.' }
        : parsed.error.issues.some(issue => issue.path[0] === 'operationId')
          ? invalidSaveIdentifier
          : { sv: 'Uppgifterna för sparningen är ogiltiga.', en: 'The save request is invalid.' };
      return reply({ ok: false, code: 'INVALID_INPUT', effect: 'none', message: personTexts.sv, personTexts });
    }
    return execute(async store => {
      try {
        const saved = await store.create(parsed.data, actor, instance);
        return saved.state === 'confirmed' ? withSavedText({ ...saved, message: `Sparat: ${saved.name} i ${saved.folder}.` }, saved.name) : saved;
      } catch (error) {
        if (error instanceof OwnWorkError && error.effect === 'none' && error.code === 'NAME_UNAVAILABLE')
          Object.assign(error, { message: saveNameUnavailable.sv, personTexts: saveNameUnavailable });
        throw error;
      }
    }, parsed.data.operationId, true, false, false, parsed.data);
  });
  if (folder && !readOnly) server.registerTool('course_folder_create', {
    description: operationDescription + ' Create one folder inside an existing course, only when the person has decided to create it. Give course, an optional existing relative parent folder, one name and a new operationId. An optional kind id comes from the course kinds; a folder without a kind works as before. A refusal for an unknown kind lists the kinds. Never creates missing parents or replaces an existing folder. This is a native tool; it does not declare the proposed family folder.create operation.',
    inputSchema: courseFolderCreateToolInput, annotations: writes,
  }, request => {
    const parsed = courseFolderCreateInput.safeParse(request);
    if (!parsed.success) {
      const personTexts = courseFolderRequestInvalid;
      return reply({ ok: false, code: 'INVALID_INPUT', effect: 'none', message: personTexts.sv, personTexts });
    }
    return execute(store => store.createFolder(parsed.data, actor, instance), parsed.data.operationId, true, false, false, parsed.data);
  });
  if (!readOnly) server.registerTool('own_work_commit', {
    description: operationDescription + ' Save one explicit combined named text/property intention against the exact whole-file revision. For course work, supply the same course and relative folder used to save it. Retain operationId and request on an unknown outcome. ' + statementDescription,
    inputSchema: ownWorkCommitToolInput, annotations: { ...writes, destructiveHint: true },
  }, request => {
    const parsed = ownWorkCommitInput.safeParse(request);
    if (!parsed.success) return reply({ ok: false, code: 'INVALID_PART_STATEMENT', effect: 'none' });
    return execute(async store => {
      const saved = await store.commit(parsed.data, actor, instance);
      return folder && saved.state === 'confirmed'
        ? withSavedText({ ...saved, message: `Ändringarna är sparade i ${store.ownFolder}.` }, savedName(saved)) : saved;
    }, folder ? parsed.data.operationId : undefined, true, false, true, parsed.data);
  });
  server.registerTool('own_work_operation_read', { description: (readOnly ? 'Use the original operationId for a historical lookup. After UNRESOLVED_OPERATION, stop repeating and show personTexts in their language.' : operationDescription) + ' Pure historical lookup of this actor’s exact original operation on the same consumer route and selected course and folder. Another route or an older record without current route evidence returns NOT_FOUND. A never-seen id is NOT_FOUND; prepared evidence stays unknown.', inputSchema: ownWorkOperationToolInput, annotations: reads }, async request => {
    const { operationId } = request;
    const unknown = () => reply({ ok: false, state: 'unknown', code: 'UNKNOWN', effect: 'unknown',
      message: saveOutcomeUnknown.sv, personTexts: saveOutcomeUnknown, ...(folder ? { actions: [boundOperationLookupAction(operationId)] } : {}) });
    if (writerCallAlive(operationId)) return unknown();
    const result = await execute(store => store.inspect(request.target, operationId, actor), undefined, true, true, false, request);
    return writerCallAlive(operationId) ? unknown() : result;
  });
  if (!readOnly) server.registerTool('own_work_operation_recover', { description: operationDescription + ' Explicit recovery in the selected course and folder may synchronise files and finalise private journal state. An unseen or unadmitted id returns NOT_FOUND before acquiring a writer lock. It never replaces, recreates or repairs document content.', inputSchema: ownWorkOperationToolInput, annotations: writes }, request => execute(store => store.recover(request.target, request.operationId, actor), undefined, true, false, true, request));
}
