import { usageSetupNotice, usageExportTexts, personLanguage } from './person-texts.js';
import { missingRecordedFolder, repointAnswers } from './notes-texts.js';
import { usageExportSchema, usageClient } from './usage-log.js';
import { installUsageLogging, withUsageControlAccess, type UsageLogConnection } from './usage-observer.js';
import { usageChoiceTool, usageExportTool, usageStatusTool } from './vendor/usage-log/src/usage-log.js';
import { boxUsageTexts } from './box-usage-texts.js';
import { boxShapeConfiguration, type BoxShape, type ServiceMode } from './service-config.js';
import { hasSetupProposal } from './setup-proposal.js';
import { refusalTexts, releaseMismatch, unknownMethod, withSetupFailureTexts, courseSavingNotice } from './person-texts.js';
import { installToolFailureBoundary } from './tool-failures.js';
import { boxDescriptionAddition, boxStorage } from './notes-texts.js';
import { probePublication } from './publication-probe.js';
import { coursePath } from './course-location.js';
import { newTextSavingUnavailable, newTextSavingUnchecked } from './person-texts.js';
import { join } from 'node:path';
import { Confirmation } from './confirmation.js';
import { firstSentenceView, personViewSchema, withPersonView } from './person-view.js';
import type { ConsumerRoute, ConnectionMode } from './launch-route.js';
import { callerBinding, installShellCredentialGuard, offersPersonActions } from './launch-route.js';
import { initialisationBusy, workspaceLoggingNotice, stateFolderNotice, olderStudyFolder, olderStudyFolderLoggingNotice, olderStudyFolderDataLocationText } from './person-texts.js';
import { inspectStudyFolder } from './older-study-folder.js';
import { installCallLogging } from './call-logging.js';
import { appendLog, changeLine, type EventLine, type LogDestination } from './workspace-logs.js';
import { unsupportedDrive } from './platform.js';
import { driveUnsupported } from './person-texts.js';
import { basisPlatform } from './basis-platform.js';
import { workspaceContractVersion, workspaceExtension } from "./workspace-contract.js";
import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { SelectedSource, SelectedContent } from "./selected-source.js";
import type { Catalogue, ExperimentProfile } from "./catalogue.js";
import { catalogueMetadataShape } from './catalogue.js';
import { methodWorkspaceRequired } from './person-texts.js';
import { Diagnostics, FolderLog, initOutcomes, type DiagnosticEvent } from "./diagnostics.js";
import { Workspace, ownWorkDestination, workspaceCheckSchema, type WorkspaceCheck } from "./workspace.js";
import { initReplySchema, upgradeReplySchema, type InitReply, type WorkspaceInit } from "./init-workspace.js";
import { DeliveryError } from "./errors.js";
import { OwnWorkStore } from "./own-work-store.js";
import { ReadRefusal } from "./workspace-read.js";
import { OwnWorkError, refuse, isUuid } from "./own-work-document.js";
import { registerOwnWorkTools } from "./own-work-server.js";
import { workspaceOperations, methodInput, serviceIntroduction, readerIntroduction, readerLoggingNotice } from "./shell-declarations.js";
import { registerNovaSurface, versionNotice } from "./nova-surface.js";
import { contextReplySchema, type ContextInit } from "./init-context.js";
import { courseReplySchema, type CourseInit } from "./init-course.js";
import { emptyToolInput, initWorkspaceToolInput, upgradeWorkspaceToolInput, initContextToolInput, initCourseToolInput } from "./tool-inputs.js";

export interface ServerIdentity {
  name: string;
  version: string;
  build: string;
}

const outputSchema = z.strictObject({
  personTexts: z.strictObject({ sv: z.string(), en: z.string() }).optional(),
  personView: personViewSchema.optional(),
  ok: z.boolean(),
  instance: z.string(),
  requestId: z.string(),
  server: z.strictObject({
    name: z.string(),
    version: z.string(),
    build: z.string(),
  }),
  diagnostics: z.strictObject({
    status: z.enum(["recorded", "unavailable"]),
    policy: z.strictObject({
      location: z.string(),
      maxBytes: z.number(),
      maxRecords: z.number(),
      maxAgeDays: z.number(),
      retentionApplied: z.string(),
      contents: z.string(),
    }),
  }),
  workspace: workspaceCheckSchema.optional(),
  folderLog: z.enum(["recorded", "unavailable"]).optional(),
  deliveryCourse: z.strictObject({ course: z.string().nullable(), tied: z.boolean() }).optional(),
  release: z.string().optional(),
  releaseIdentity: z.string(),
  purpose: z.enum(["test-fixture", "learner-support", "experiment"]).optional(),
  source: z.string().optional(),
  instructions: z.string().optional(),
  capabilities: z.array(z.string()).optional(),
  deliveryPolicy: z.literal('all-declared').optional(),
  capabilityDeclaration: z.string().optional(),
  selectedSource: z.strictObject({
    identity: z.string(),
    origin: z.string(),
    sha256: z.string(),
    bytes: z.number(),
    selection: z.literal("whole-file"),
  }).optional(),
  selectedContent: z.strictObject({
    identity: z.string(),
    origin: z.string(),
    sha256: z.string(),
    bytes: z.number(),
    selection: z.literal("whole-file"),
    status: z.enum(["available", "empty"]),
    body: z.string(),
  }).optional(),
  texts: z
    .array(
      z.strictObject({
        id: z.string(),
        version: z.string(),
        sourceSha256: z.string(),
        sha256: z.string(),
        bytes: z.number(),
        body: z.string(),
        authored: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .optional(),
  totalBytes: z.number().optional(),
  relatedIds: z.array(z.string()).optional(),
  available: z
    .array(
      z.strictObject({
        ...catalogueMetadataShape,
        id: z.string(),
        situation: z.string(),
        version: z.string(),
      }),
    )
    .optional(),
  code: z.string().optional(),
  message: z.union([z.string(), z.strictObject({ sv: z.string(), en: z.string() })]).optional(),
  effect: z.literal("none").optional(),
});

const availability = z.enum(["available", "done", "after-folder", "unavailable", "not-in-this-build"]);
const setupFirstInstructions = 'At the start, when no workspace is connected, the first step is init_workspace_sek. Method tools require a connected workspace. Once workspace setup succeeds, the next step is init_context_sek; the person may decline it. Each step writes only after their explicit yes.';
const contextNextInstructions = 'Workspace setup is complete. The next step is init_context_sek; the person may decline it. Ask for their explicit yes before creating the context documents. Method tools remain available if the person declines.';
const startSchema = z.strictObject({
  instructions: z.string(),
  ok: z.boolean(),
  code: z.literal("DRIVE_UNSUPPORTED").optional(),
  message: z.string().optional(),
  effect: z.literal("none").optional(),
  notice: z.string(),
  loggingNotice: z.object({ sv: z.string(), en: z.string() }),
  workspaceRef: z.string().nullable().optional(),
  dataLocationText: z.object({ sv: z.string(), en: z.string() }).optional(),
  instance: z.string(),
  server: z.strictObject({ name: z.string(), version: z.string(), build: z.string() }),
  release: z.string(),
  releaseIdentity: z.string(),
  folder: z.strictObject({ binding: z.enum(["unbound", "bound", "bound-degraded"]), message: z.string() }),
  methods: z.array(z.strictObject({ ...catalogueMetadataShape, id: z.string(), situation: z.string(), version: z.string() })),
  tools: z.strictObject({
    support_discover: availability, support_prepare: availability, method_read_sek: availability, init_workspace_sek: availability, own_work: availability,
    init_context_sek: availability.optional(), init_course: availability.optional(),
  }),
  say: z.array(z.string()),
});

export function createServer(
  catalogue: Catalogue,
  diagnostics: Diagnostics,
  identity: ServerIdentity,
  launch?: { boxShape?: BoxShape; readOnly?: boolean; serviceMode?: ServiceMode; clientLabel?: string | undefined; route?: ConsumerRoute; connectionMode?: ConnectionMode; checkCredential?: () => Promise<void>; addHashLimit?: number | undefined; profile?: ExperimentProfile; selectedSource?: SelectedSource;
    workspace?: { check: Workspace; init: WorkspaceInit; refresh?: () => Promise<void>; context?: ContextInit; courses?: CourseInit } },
  usageLog?: UsageLogConnection,
) {
  const selectedSource = launch?.selectedSource;
  const readOnly = launch?.readOnly ?? false;
  // Only trusted launch fixes the route; the optional label records the consumer claim.
  const route = launch?.route ?? 'client', connectionMode = launch?.connectionMode ?? 'local-stdio';
  const personActions = offersPersonActions(route, connectionMode);
  const binding = callerBinding(route, launch?.workspace?.init.config.mode ?? 'local', launch?.clientLabel);
  const caller = binding.caller;
  const workspace = launch?.workspace;
  // An experiment manifest declares its workspace contract; production takes the workspace from the operator's launch alone.
  if (catalogue.experimentProfile !== launch?.profile ||
      Boolean(selectedSource) !== (launch?.profile === "making-content-intelligible") ||
      (catalogue.experimental && catalogue.workspaceInitialisation !== Boolean(workspace)))
    throw new Error("The server needs the selected experimental profile and its exact source contract.");
  const instanceId = randomUUID();
  const box = workspace?.init.config.mode === "box";
  const boxShape = boxShapeConfiguration(launch?.boxShape, box ? 'box' : 'local');
  const boxNotes = box;
  const methodDelivery = !catalogue.experimental && workspace !== undefined;
  const production = methodDelivery && !box;
  const folderLogs = new FolderLog();
  // The declaration identifies the own component; routing below requires the bound record to agree.
  const declaredOwn = methodDelivery
    ? (workspace!.init.config.layout.components as { kind?: unknown; folder?: unknown }[]).find(component => component.kind === "own")?.folder : undefined;
  if (production && typeof declaredOwn !== "string") throw new Error("The workspace layout declares no own-material folder.");
  function cached() {
    let key: string | undefined, value: Promise<OwnWorkStore> | undefined;
    return {
      clear() { value = undefined; },
      get(binding: string, connect: () => Promise<OwnWorkStore>) {
        if (binding !== key) { value = undefined; key = binding; }
        return value ??= connect().catch(error => { value = undefined; throw error; });
      },
    };
  }
  const ownStore = cached(), importedStore = cached(), lookupStore = cached();
  let pendingInit = false;
  const initDestinations = new WeakMap<object, LogDestination>();
  /** Her yes through the host, only when the connected host declares form elicitation. */
  function asker(confirmation: Confirmation) {
    if (!personActions) return undefined;
    const elicitation = server.server.getClientCapabilities()?.elicitation;
    if (!elicitation || !("form" in elicitation)) return undefined;
    return confirmation.asker((params, options) => server.server.elicitInput(params, options));
  }
  function questionText(sv: string, en: string) {
    return workspace?.init.config.personLanguage?.toLowerCase() === 'en' ? en : sv;
  }
  // Do not retain an unbounded queue of calls behind a five-minute host question.
  async function serialiseInit<T>(run: () => Promise<T>, busy: () => T): Promise<T> {
    if (pendingInit) return busy();
    pendingInit = true;
    try { return await run(); } finally { pendingInit = false; }
  }
  function busyInit(): InitReply {
    return { ok: false, service: 'sek', version: identity.version, extension: workspaceExtension,
      contractVersion: workspaceContractVersion, instance: instanceId, mode: workspace!.init.config.mode,
      workspace: { ref: null }, created: [], alreadyInitialised: false, legacy: false, scopes: [],
      code: 'BUSY', effect: 'none', message: initialisationBusy.sv, personTexts: initialisationBusy };
  }
  async function checkedWorkspace(): Promise<WorkspaceCheck> {
    try {
      await workspace!.refresh?.();
      return await workspace!.check.check();
    } catch (error) {
      if (!unsupportedDrive(error)) throw error;
      return { binding: 'unbound', code: 'DRIVE_UNSUPPORTED', message: driveUnsupported.sv };
    }
  }
  async function setupEvent(tool: EventLine['route'], reply: { ok: boolean; created: unknown[]; workspace?: { ref: string | null }; confirmedBy?: 'host' | 'token' | null | undefined },
    path: string, operationId?: unknown, course = false, captured?: LogDestination) {
    if (!production || !reply.ok || !reply.created.length) return;
    try {
      const destination = captured;
      if (!destination || !reply.workspace?.ref || destination.ref !== reply.workspace.ref) return;
      const trustedId = z.string().refine(isUuid).safeParse(operationId);
      const id = trustedId.success ? trustedId.data : randomUUID();
      await appendLog(course ? { ...destination, under: path } : destination, 'events.jsonl', changeLine({
        caller, eventRef: id, operationId: trustedId.success ? trustedId.data : null, confirmedBy: reply.confirmedBy ?? null,
        kind: 'setup', ref: reply.workspace.ref.replace(/^workspace:/, ''), revision: null, path, route: tool,
      }), { sync: true });
    } catch { /* Logging never changes a completed set-up reply. */ }
  }
  async function initialise(request: { root?: string; location?: string; confirm?: boolean | string }, signal: AbortSignal): Promise<InitReply> {
    let completed: InitReply | undefined;
    try {
      await workspace!.refresh?.();
      const confirmation = new Confirmation(signal), ask = asker(confirmation);
      const basisReply = await workspace!.init.run(request, ask ? {
        askHost: ({ path, purpose, selectedText }) =>
          ask(purpose === 'remember' && selectedText ? selectedText : `${selectedText ?? questionText(purpose === "root" ? "Välj rotmapp" : purpose === "remember" ? "Anslut mapp" : "Skapa mapp", purpose === "root" ? "Choose a root folder" : purpose === "remember" ? "Connect a folder" : "Create a folder")}: ${path}`, purpose === 'remember' && selectedText ? questionText(repointAnswers.sv.yes, repointAnswers.en.yes) : questionText("Ja, använd den här mappen", "Yes, use this folder")),
      } : undefined);
      const reply = basisReply;
      completed = reply;
      if (basisReply.ok && !reply.legacy && reply.workspace.ref !== null && reply.workspace.path !== undefined) {
        const previous = workspace!.check.boundPath;
        // A different current workspace requires her explicit yes, recorded by the basis pointer writer.
        if (!previous || reply.pointer === "written" || previous.normalize("NFC") === reply.workspace.path.normalize("NFC")) {
          await workspace!.check.bind(reply.workspace.path, reply.workspace.ref, reply.pointer === "written");
          if (previous !== workspace!.check.boundPath) ownStore.clear();
        }
      }
      const destination = workspace!.check.logDestination();
      if (!reply.alreadyInitialised) await setupEvent('init_workspace_sek', reply, '.sekundanten.json', undefined, false, destination);
      let savingWarning: typeof newTextSavingUnavailable | undefined;
      if (production && reply.ok && !reply.alreadyInitialised && !reply.legacy && reply.created.length && !reply.confirmation && reply.workspace.path) {
        const path = reply.workspace.path, revision = workspace!.check.bindingRevision;
        try {
          await probePublication(join(path, '_system'), async () => {
            const current = await workspace!.check.readBinding();
            if (!current || current.path !== path || current.ref !== reply.workspace.ref || workspace!.check.bindingRevision !== revision) refuse('WORKSPACE_BINDING_CHANGED');
          });
        } catch (error) {
          if (unsupportedDrive(error)) throw error;
          savingWarning = error instanceof OwnWorkError && error.code === 'WRITER_UNAVAILABLE' ? newTextSavingUnavailable : newTextSavingUnchecked;
        }
      }
      const setupTexts = savingWarning ? {
        sv: [savingWarning.sv, reply.practiceCourse?.personTexts?.sv].filter(Boolean).join(' '),
        en: [savingWarning.en, reply.practiceCourse?.personTexts?.en].filter(Boolean).join(' '),
      } : undefined;
      const result = { ...reply, instance: instanceId,
        ...(setupTexts ? { personTexts: setupTexts, message: questionText(setupTexts.sv, setupTexts.en) } : {}),
        ...(reply.practiceCourse?.personTexts ? { personView: firstSentenceView('/personTexts') } : {}),
        ...(reply.ok && !reply.confirmation && !reply.legacy && reply.workspace.ref !== null && personActions && workspace!.context
          ? { instructions: contextNextInstructions } : {}),
        ...(production ? { scopes: reply.scopes.map(scope => ({ ...scope, operations: workspaceOperations(true, box, true, personActions, { context: !!workspace!.context, course: !!workspace!.courses }) })) } : {}) };
      if (workspace!.init.isRepointReply?.(reply)) repointResults.add(result);
      else if (destination && destination.ref === reply.workspace.ref) initDestinations.set(result, destination);
      return result;
    } catch (error) {
      if (!unsupportedDrive(error)) throw error;
      return { service: 'sek', version: identity.version, extension: workspaceExtension,
        contractVersion: workspaceContractVersion, mode: workspace!.init.config.mode, workspace: { ref: null },
        created: [], alreadyInitialised: false, legacy: false, scopes: [],
        ok: false, code: 'DRIVE_UNSUPPORTED', message: driveUnsupported.sv, effect: completed?.ok ? 'unknown' : 'none', instance: instanceId };
    }
  }
  async function folderStore() {
    await workspace!.refresh?.();
    const check = await workspace!.check.check();
    const binding = JSON.stringify([workspace!.check.boundPath, check.ref, workspace!.check.bindingRevision]);
    const destination = ownWorkDestination(check, declaredOwn as string);
    if (!destination.ok) refuse(destination.code);
    return ownStore.get(binding, () => OwnWorkStore.connectFolder(workspace!.check.boundPath!, destination.folder, check.ref!, undefined, caller, { readOnly: box || readOnly }));
  }
  async function prepareMaterialRead(binding: { path: string; ref: string }, folder: string) {
    const current = await workspace!.check.readBinding(), revision = workspace!.check.bindingRevision;
    if (!current || current.path !== binding.path || current.ref !== binding.ref) refuse('READ_UNAVAILABLE');
    const key = JSON.stringify([binding.path, binding.ref, revision]);
    const store = await ownStore.get(key, () => OwnWorkStore.connectFolder(binding.path, declaredOwn as string, binding.ref, undefined, caller, { readOnly }));
    if (folder === declaredOwn) await store.prepareMaterialRead();
    else {
      const parts = folder.split('/');
      try { await (await store.atLocation({ course: parts.slice(0, 2).join('/'), folder: parts.slice(2).join('/') })).prepareMaterialRead(); }
      catch (error) {
        if (error instanceof OwnWorkError && error.code === 'COURSE_RENAMED') throw new ReadRefusal('COURSE_RENAMED');
        // Reserved or unadmitted course folders remain ordinary read-only entries.
        if (!(error instanceof OwnWorkError) || error.code !== 'COURSE_DESTINATION_REFUSED') throw error;
      }
    }
    const after = await workspace!.check.readBinding();
    if (!after || after.path !== binding.path || after.ref !== binding.ref || workspace!.check.bindingRevision !== revision) refuse('READ_UNAVAILABLE');
  }
  async function inboxStore() {
    await workspace!.refresh?.();
    const check = await workspace!.check.check();
    const destination = ownWorkDestination(check, workspace!.init.config.layout.inbox!);
    if (!destination.ok) refuse(destination.code);
    const binding = JSON.stringify([workspace!.check.boundPath, check.ref, workspace!.check.bindingRevision]);
    return importedStore.get(binding, () => OwnWorkStore.connectFolder(workspace!.check.boundPath!, destination.folder, check.ref!, undefined, caller, { readOnly }));
  }
  /** Historical lookup follows the intact recorded destination without granting admission to a new add. */
  async function importLookupStore() {
    await workspace!.refresh?.();
    const check = await workspace!.check.check();
    if (check.code === "DRIVE_UNSUPPORTED") refuse(check.code);
    if (check.binding === "unbound") refuse("WORKSPACE_NOT_PROVISIONED");
    if (check.binding !== "bound") refuse("WORKSPACE_BINDING_CHANGED");
    const root = workspace!.check.boundPath!;
    const components = await workspace!.init.inspectionComponents(root) as { kind?: string; folder?: string }[];
    const folder = components.find(component => component.kind === "own")?.folder;
    if (folder === undefined) refuse("WORKSPACE_NOT_PROVISIONED");
    const binding = JSON.stringify([root, check.ref, folder, workspace!.check.bindingRevision]);
    return lookupStore.get(binding, () => OwnWorkStore.connectFolder(root, folder, check.ref!, undefined, caller, { readOnly }));
  }
  const methodInstructions = catalogue.surfaces.instructions.replace(
    'method_read_sek returns exactly one requested text and related ids for separate reads',
    'method_read_sek returns one requested method text, or the declared method closure for a component declaration without declaration bodies, and related ids for separate reads');
  const readerInstructions = 'This is a read-only study-folder connection. Discover method support with support_discover before preparing or reading a method from this release; use an identifier and the release identity it returns. A connected study folder is required for support_discover, support_prepare and method_read_sek. Call describe_workspace_sek to check the connection; if no study folder is connected, use the local client connection to choose or connect one. Read saved texts with own_work_read. Saving happens in the AI client. Ask her to place files in Osorterat herself when you do not hold their exact bytes; never retype or re-encode a file. Files she places there herself can be found through the workspace tree; file_read_sek returns admitted files as bytes, decoding text, and Sekundanten cannot yet read PDF or image content. Each method tool reply is one text block containing the complete reply. method_read_sek returns one requested method text, or the declared method closure for a component declaration without declaration bodies, and related ids for separate reads; support_prepare returns its complete declared dependency bundle.';
  const server = new McpServer(identity, {
    instructions: (box ? 'This connection reads the study folder and delivers method support, recording delivered texts in its delivery log. Call describe_workspace_sek for the connected folder and supplied person texts. Use workspace_tree_sek and file_read_sek with issued references. Discover methods with support_discover; use its release identity with support_prepare or method_read_sek. Follow declared actions and display supplied warnings in their announced language. If no study folder is connected, ask the administrator to connect it.' : readOnly ? readerInstructions : methodInstructions) +
      (workspace && (box || route === 'shell') ? ' Mention the test-version notice returned by describe_workspace_sek once at the start, in their announced language' +
        (production ? ', and state the version reported by sekundanten_start.' : '.')
        : production ? ' Mention the test-version notice returned by sekundanten_start once at the start, in their announced language, and state the version reported by sekundanten_start.'
        : ` Mention this notice to the person once at the start: ${versionNotice(undefined, box || route === 'shell')}`) +
      (boxNotes ? ` ${route === 'shell' ? boxDescriptionAddition.en + ' ' : ''}${boxStorage.en} Set-up, upgrade, context, ordinary study-file editing and course creation are unavailable.`
        : box ? ' Set-up, upgrade, context, saving and course actions are unavailable.'
        : !personActions && !readOnly ? ' Set-up, upgrade, context and course actions are unavailable on this connection.' : ''),
  });
  installToolFailureBoundary(server, () => workspace?.init.config.personLanguage);
  const repointResults = new WeakSet<object>();
  const usageSession = () => usageLog!.session ??= usageLog!.log.session(route, usageClient(server.server.getClientVersion()?.name ?? ''));
  const usageEnabled = usageLog && (box ? !!usageLog.box : !readOnly && launch?.serviceMode === 'developer');
  const shellLogging = !!usageEnabled && !box && route === 'shell';
  const usageDisclosure = !!usageEnabled && !shellLogging;
  const usageLogging = usageEnabled ? installUsageLogging(server.server, usageLog, usageSession,
    () => personLanguage(workspace?.init.config.personLanguage), reply => {
      const data = (reply as { structuredContent?: object })?.structuredContent;
      return !!data && repointResults.has(data);
    }, shellLogging) : undefined;
  if (launch?.checkCredential) installShellCredentialGuard(server.server, launch.checkCredential);
  const missingWorkspace = async () => {
    try { return await workspace?.init.missingRecordedWorkspace?.(); }
    catch (error) {
      if (!unsupportedDrive(error)) throw error;
      // The offered handler retains its route-specific unsupported-drive reply.
      return false;
    }
  };
  if (workspace && !box) {
    // Intercept only offered tools; absent route tools retain the SDK's unknown-tool refusal.
    const offered = new Map<string, boolean>(), register = server.registerTool.bind(server);
    server.registerTool = (name, config, callback) => { offered.set(name, !!config.outputSchema); return register(name, config, callback); };
    const original = server.server.setRequestHandler.bind(server.server);
    server.server.setRequestHandler = (schema, handler) => original(schema, async (request, extra) => {
      if (request.method === 'tools/call') {
        const name = (request as { params?: { name?: string } }).params?.name;
        if (name && offered.has(name) && [usageStatusTool('sek'), usageChoiceTool('sek')].includes(name)) {
          const resumes = name === usageChoiceTool('sek') &&
            (request as { params?: { arguments?: { action?: string } } }).params?.arguments?.action === 'continue_with_log';
          return resumes ? handler(request, extra) : withUsageControlAccess(() => handler(request, extra));
        }
        if (name && offered.has(name) && name !== 'sekundanten_start' && name !== 'init_workspace_sek' && await missingWorkspace()) {
          const personTexts = workspace.init.missingWorkspaceTexts(personActions);
          const reply = withPersonView({ ok: false, code: 'NOT_INITIALISED', effect: 'none',
            message: questionText(personTexts.sv, personTexts.en), personTexts });
          const textOnly = offered.get(name) || ['support_discover', 'support_prepare', 'method_read_sek'].includes(name);
          return { isError: true, ...(textOnly ? {} : { structuredContent: reply }), content: [{ type: 'text', text: JSON.stringify(reply) }] };
        }
      }
      return handler(request, extra);
    });
  }
  installCallLogging(server.server, result => {
    if (!production) return undefined;
    if (result) {
      const reply = (result as { structuredContent?: object }).structuredContent;
      return reply ? initDestinations.get(reply) : undefined;
    }
    return workspace!.check.logDestination();
  }, catalogue.releaseIdentity, async (target, row) => {
    // Logging stays best effort, including when retired records appeared after the call began.
    // C44 §2 per the PS ruling of 2026-12-09: revalidate at the actual
    // write boundary, keeping a captured destination bound to that observation.
    const verify = async () => {
      const init = workspace!.init;
      if (init.observedWorkspaceRoots && (!target.ref || !await init.observedWorkspaceRoots({ path: target.path, ref: target.ref })))
        throw Error('Recorded roots unavailable');
    };
    if (!await workspace!.init.missingRecordedWorkspace?.(false) && await inspectStudyFolder(target.path, target.ref, { readOnly }) !== 'older') {
      await verify();
      await appendLog(target, 'calls.jsonl', row, { beforeWrite: verify });
    }
  }, caller);
  server.server.oninitialized = () => {
    binding.initialise(server.server.getClientVersion()?.name);
    if (usageEnabled) usageSession();
    const extension = server.server.getClientCapabilities()?.experimental?.['nova-ps-extension'];
    const choice = extension && typeof extension === 'object' ? (extension as Record<string, unknown>).personLanguage : null;
    const language = basisPlatform().languageTag(choice) ? choice : null;
    workspace?.init.setPersonLanguage?.(language);
  };
  const annotations = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  };
  async function execute(
    operation: Exclude<DiagnosticEvent["operation"], "init_workspace_sek" | "init_context_sek" | "init_course">,
    action: () =>
      ReturnType<Catalogue["discover"]> | ReturnType<Catalogue["prepare"]> | ReturnType<Catalogue["read"]>
      | Promise<ReturnType<Catalogue["discover"]> & { selectedContent: SelectedContent }>,
    course?: string,
  ) {
    const shown = operation === "method_read_sek";
    const requestId = randomUUID();
    let result;
    let methodWorkspace: WorkspaceCheck | undefined;
    let workspaceChecked = false;
    let outcome: DiagnosticEvent["outcome"] = "prepared";
    try {
      if (methodDelivery) { workspaceChecked = true; methodWorkspace = await checkedWorkspace(); }
      if (methodDelivery && methodWorkspace?.binding === 'unbound') {
        outcome = 'NOT_INITIALISED';
        const personTexts = box ? {
          sv: 'Ingen studiemapp är ansluten. Be den som sköter lådan att ansluta en.',
          en: 'No study folder is connected. Ask whoever manages the box to connect one.',
        } : methodWorkspaceRequired;
        result = { ok: false, code: outcome, effect: 'none' as const, releaseIdentity: catalogue.releaseIdentity,
          message: box ? personTexts : questionText(personTexts.sv, personTexts.en), personTexts,
          ...(box ? { personView: firstSentenceView('/message') } : {}),
          instructions: box ? 'Ask the administrator to connect a study folder first. This route cannot perform setup.' : personActions ? 'Start setup with init_workspace_sek. Show the proposed folder and ask for their explicit yes. If the person declines, create nothing and offer setup again next time.'
            : 'Use the local client connection and init_workspace_sek to connect a workspace first. This route cannot perform setup.' };
      } else result = { ok: true, ...(await action()) };
    } catch (error) {
      const codes = [
        "RELEASE_MISMATCH",
        "UNKNOWN_METHOD",
        "METHOD_UNAVAILABLE",
        "SOURCE_MISSING",
        "SOURCE_CHANGED",
        "SOURCE_UNAVAILABLE",
        "SOURCE_INVALID",
        "DRIVE_UNSUPPORTED",
      ] as const;
      const known =
        error instanceof DeliveryError &&
        codes.some((code) => code === error.code);
      outcome = known
        ? (error.code as (typeof codes)[number])
        : "INTERNAL_ERROR";
      result = {
        ok: false,
        releaseIdentity: catalogue.releaseIdentity,
        code: outcome,
        message: outcome === "DRIVE_UNSUPPORTED" ? driveUnsupported.sv : known ? error.message : refusalTexts.INTERNAL_ERROR!.sv,
        ...(outcome === 'INTERNAL_ERROR' ? { personTexts: refusalTexts.INTERNAL_ERROR } : {}),
        ...(outcome === "RELEASE_MISMATCH" ? { message: releaseMismatch.sv, personTexts: releaseMismatch } : {}),
        ...(outcome === "UNKNOWN_METHOD" ? { message: unknownMethod.sv, personTexts: unknownMethod } : {}),
        effect: "none" as const,
        ...(catalogue.experimental
          ? {
              purpose: "experiment" as const,
              capabilityDeclaration: catalogue.discover().capabilityDeclaration,
            }
          : {}),
      };
    }
    const prepared =
      "texts" in result
        ? result.texts.map(({ id, version, sha256, bytes }) => ({
            id,
            version,
            sha256,
            bytes,
          }))
        : [];
    const status = await diagnostics.append({
      timestamp: new Date().toISOString(),
      requestId,
      instanceId,
      operation,
      outcome,
      build: identity.build,
      releaseIdentity: catalogue.releaseIdentity,
      prepared,
    });
    const checked = workspaceChecked ? methodWorkspace : workspace ? await checkedWorkspace() : undefined;
    const workspaceCheck = result.ok || 'code' in result && result.code === 'NOT_INITIALISED' ? checked : undefined;
    // The delivered texts promise her a log, in her folder, of which texts reached the AI.
    const capturedDelivery = (methodDelivery || shown) && workspaceCheck?.binding === "bound" ? workspace!.check.logDestination() : undefined;
    const folder = capturedDelivery?.ref === workspaceCheck?.ref ? capturedDelivery : undefined;
    const deliveryCourse = course === undefined ? undefined : { course: coursePath(course) ? course : null, tied: false };
    let folderLog: 'recorded' | 'unavailable' | undefined;
    if (folder !== undefined && prepared.length > 0 && operation !== 'content_read') {
      const row = {
          timestamp: new Date().toISOString(), requestId, releaseIdentity: catalogue.releaseIdentity,
          texts: prepared.map(({ id, version, sha256 }) => ({ id, version, sha256 })),
          ...(shown ? { operation, use: "shown" as const } : { operation }),
        };
      if (deliveryCourse) try {
        const selected = await (await folderStore()).atLocation({ course: course! });
        const described = await selected.describe('learner');
        if (selected.root === folder.path && `workspace:${described.workspaceId}` === folder.ref) {
          folderLog = await folderLogs.append({ ...folder, under: course! }, row, () => selected.verify());
          deliveryCourse.tied = folderLog === 'recorded';
        }
      } catch { /* Course selection and logging must never block method text. */ }
      if (!deliveryCourse?.tied) folderLog = await folderLogs.append(folder, row);
    }
    const structuredContent = {
      ...(workspaceCheck ? { workspace: workspaceCheck } : {}),
      ...(folderLog ? { folderLog } : {}),
      ...(deliveryCourse ? { deliveryCourse } : {}),
      ...result,
      instance: instanceId,
      ...(selectedSource ? { selectedSource: selectedSource.metadata } : {}),
      requestId,
      server: { ...identity },
      diagnostics: { status, policy: diagnostics.describe() },
    };
    // Method replies retain the schema check without advertising a second payload.
    if (operation !== "content_read") outputSchema.parse(structuredContent);
    const presented = result.ok ? structuredContent : withPersonView(structuredContent);
    return {
      ...(result.ok ? {} : { isError: true }),
      ...(operation === "content_read" ? { structuredContent: presented } : {}),
      content: [
        { type: "text" as const, text: JSON.stringify(presented) },
      ],
    };
  }
  server.registerTool(
    "support_discover",
    {
      description: catalogue.surfaces.discoverDescription.replace(
        'Read one listed text with method_read_sek', 'Read a listed method or component with method_read_sek') +
        ' Reading a listed component declaration returns the method texts it names, with the texts they depend on, without its own text.',
      inputSchema: emptyToolInput,
      annotations: { ...annotations, readOnlyHint: !methodDelivery, idempotentHint: !methodDelivery },
    },
    async () => execute("support_discover", () => catalogue.discover()),
  );
  const courseSavingDescription = readOnly ? readerIntroduction.description.sv + ' / ' + readerIntroduction.description.en : courseSavingNotice.sv + ' / ' + courseSavingNotice.en + ' Use own_work_create only on their decision. Say something is saved only after a reply confirms it was saved.';
  server.registerTool(
    "support_prepare",
    {
      description: "Use support_prepare to prepare support for what the person wants to do now. Use method_read_sek to read or explain a named method or component the person asks about. Component declarations supply their declared method texts, without the declaration bodies. " + catalogue.surfaces.prepareDescription.replace(
        'Obtain any declared method or component text with its declared parent and method-text companions',
        'Obtain a declared method with its companions, or the method closure for a component declaration without declaration bodies') + (production ? ' ' + courseSavingDescription : ''),
      inputSchema: methodInput,
      annotations: { ...annotations, readOnlyHint: !methodDelivery, idempotentHint: !methodDelivery },
    },
    async ({ id, releaseIdentity, course }) =>
      execute("support_prepare", () => catalogue.prepare(id, releaseIdentity), course),
  );
  server.registerTool(
    "method_read_sek",
    {
      description: "Use method_read_sek to read or explain a named method or component the person asks about. Use support_prepare to prepare support for what the person wants to do now. Read exactly the one method text identified by id, with its own authored metadata and status. A component declaration instead returns its declared method closure without declaration bodies. relatedIds names the requested item's declared parent or method-text companions and authored exits; fetch any other text separately with method_read_sek. This does not start a method. Each successful read records only the emitted texts as shown in their folder's log when their folder is connected.",
      inputSchema: methodInput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ id, releaseIdentity, course }) =>
      execute("method_read_sek", () => catalogue.read(id, releaseIdentity), course),
  );
  if (workspace && !box && personActions) server.registerTool(
    "init_workspace_sek",
    {
      description: "Step 1 at the start when no workspace is connected: set up or connect Sekundanten's workspace before using method support. After success, the next step is init_context_sek; the person may decline it. " + (production ? "Present sekundanten_start's dataLocationText and loggingNotice in the person's language at set-up." : "Present the set-up reply's supplied person texts and loggingNotice in the person's language.") + " Call without a location first. In local mode, show the proposed root or workspace path and collect the person's explicit yes, then send the issued confirmation token as confirm together with root or location. A bare true cannot confirm. The proposed root may be created on its own yes; another chosen root must already exist strictly inside the home or a mounted volume. Several workspaces beneath it are allowed and the latest confirmed choice is current. A repeat preserves their files. If the remembered study folder is missing, offer both choices: pass location for an existing initialised folder inside the remembered root to reconnect it after a fresh yes, changing only the pointer; or call without arguments to propose an unused new folder, pass a new location, or choose root to use the ordinary set-up flow. For new set-up, return the proposed location or root with the issued token only after the person says yes. Never reuse the missing folder or a missing ancestor. Box mode follows the saved pointer, accepts no location or confirmation token and asks nothing. An eligible interrupted set-up can be finished after a fresh yes in the local app. Other interrupted folders are left unchanged; foreign or overlapping folders are reported without repair. Each step writes only on their yes. If no accepted true arrives through the host, ask the person directly using the returned proposal and token. Send the token only after their explicit yes; if the person says no, send confirm:false or do not send the token.",
      inputSchema: initWorkspaceToolInput,
      outputSchema: initReplySchema.extend({ personView: personViewSchema.optional() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ root, location, confirm }, extra) => {
      // Keep the basis call and binding together; overlapping calls must retry.
      const work = serialiseInit(() => initialise({ ...(root !== undefined ? { root } : {}), ...(location !== undefined ? { location } : {}), ...(confirm !== undefined ? { confirm } : {}) }, extra.signal), busyInit);
      const reply = await work;
      reply.loggingNotice = usageSetupNotice(workspaceLoggingNotice, usageDisclosure);
      const presented = withPersonView(withSetupFailureTexts(reply.ok ? reply : { ...reply, scopes: [] }, workspace!.init.config.personLanguage));
      if (repointResults.has(reply)) repointResults.add(presented);
      const destination = initDestinations.get(reply);
      if (destination) initDestinations.set(presented, destination);
      if (!repointResults.has(reply)) await diagnostics.append({
        timestamp: new Date().toISOString(), requestId: randomUUID(), instanceId, operation: "init_workspace_sek",
        outcome: !reply.ok ? initOutcomes.find(code => code === reply.code) ?? "INTERNAL_ERROR"
          : reply.legacy ? "legacy-recognised" : reply.alreadyInitialised ? "already-initialised" : "created",
        build: identity.build, releaseIdentity: catalogue.releaseIdentity, prepared: [],
      });
      return {
        // A confirmation request is the expected first answer, not a failure; the basis reply itself is unchanged.
        ...(reply.ok || hasSetupProposal(reply) ? {} : { isError: true }),
        structuredContent: presented,
        content: [{ type: "text" as const, text: JSON.stringify(presented) }],
      };
    },
  );
  if (workspace) registerNovaSurface(server, identity, instanceId, workspace, production, production && workspace.init.config.layout.inbox !== undefined
    ? { store: inboxStore, lookupStore: importLookupStore, folder: workspace.init.config.layout.inbox, hashLimit: launch?.addHashLimit } : undefined,
    catalogue, production ? importLookupStore : undefined, { ...(box ? { boxShape } : {}), readOnly, serviceMode: launch?.serviceMode ?? 'ordinary', route, connectionMode, caller,
      ...(shellLogging ? { usageKeeping: async () => {
        if (!await usageLogging!.ready()) return false;
        const status = await usageLog!.log.status();
        return status.enabled && status.choice === 'none' && status.writable === 'yes';
      } } : {}), ...(production && !readOnly ? { prepareMaterialRead } : {}) });
  /**
   * Steps after setup act on an intact current binding only: the bound root itself, its marker, reservation, mode and every
   * recorded folder as the runtime check judges them. A diverged binding is refused before any write; the reply never carries its path.
   */
  async function boundRoot(): Promise<{ root?: string; refusal?: { code: string; message: string; effect: "none"; workspace: { ref: string | null } } }> {
    try {
      await workspace!.refresh?.();
      const check = await workspace!.check.check();
      if (check.code === "DRIVE_UNSUPPORTED") return { refusal: { code: check.code, message: check.message, effect: "none", workspace: { ref: check.ref ?? null } } };
      return check.binding === "unbound" ? {} : check.binding === "bound" ? { root: workspace!.check.boundPath! }
        : { refusal: { ...diverged, workspace: { ref: check.ref! } } };
    } catch (error) {
      if (!unsupportedDrive(error)) throw error;
      return { refusal: { code: 'DRIVE_UNSUPPORTED', message: driveUnsupported.sv, effect: 'none', workspace: { ref: null } } };
    }
  }
  const diverged = { code: "WORKSPACE_BINDING_CHANGED", message: "Anslutningen till din mapp fungerar inte som den ska. Ingen ändring utfördes.", effect: "none" as const };
  async function record(operation: "init_context_sek" | "init_course", reply: { ok: boolean; code?: string | undefined; created: unknown[] }) {
    await diagnostics.append({
      timestamp: new Date().toISOString(), requestId: randomUUID(), instanceId, operation,
      outcome: !reply.ok ? initOutcomes.find(code => code === reply.code) ?? "INTERNAL_ERROR" : reply.created.length ? "created" : "already-initialised",
      build: identity.build, releaseIdentity: catalogue.releaseIdentity, prepared: [],
    });
  }
  const answer = (reply: { ok: boolean; code?: string | undefined; inputErrors?: unknown }) => {
    if (reply.code !== "INVALID_INPUT") delete reply.inputErrors;
    const presented = withPersonView(withSetupFailureTexts(reply, workspace!.init.config.personLanguage));
    return {
      // A confirmation request is the expected first answer, not a failure.
      ...(reply.ok || reply.code === "NEEDS_CONFIRMATION" || "confirmation" in reply ? {} : { isError: true }),
      structuredContent: presented, content: [{ type: "text" as const, text: JSON.stringify(presented) }],
    };
  };
  const stepAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  // Fields are checked by the operation itself, so a location, root, source or other extra field gets its INVALID_INPUT refusal.
  if (workspace && !box && personActions) server.registerTool("upgrade_workspace_sek", {
    description: "Add the empty Osorterat inbox to the current connected workspace after the person's explicit yes. Only the inbox folder and the marker's recorded folders may change; existing material is preserved. Call without confirm, explain the change, then return confirmation.token as confirm after their yes. The token belongs to this session and workspace and is single-use. With supported host elicitation the host asks instead. A bare true is refused. Does not choose a root, write a pointer or create a workspace. Available before context and course setup. If no accepted true arrives through the host, ask the person directly using the returned proposal and token. Send the token only after their explicit yes; if the person says no, send confirm:false or do not send the token.",
    inputSchema: upgradeWorkspaceToolInput, outputSchema: upgradeReplySchema.extend({ personView: personViewSchema.optional() }), annotations: stepAnnotations,
  }, async (request, extra) => {
    const work = serialiseInit(async () => {
      const { root, refusal } = await boundRoot();
      const parsed = z.strictObject({ confirm: z.union([z.boolean(), z.string().max(256)]).optional() }).safeParse(request);
      const base = { service: "sek", version: identity.version, extension: workspaceExtension,
        contractVersion: workspaceContractVersion, instance: instanceId, upgrade: { folder: "Osorterat" } };
      if (!parsed.success || refusal || !root) return { ...base, ok: false,
        code: !parsed.success ? "INVALID_INPUT" : refusal?.code ?? "NOT_INITIALISED",
        alreadyUpgraded: false, created: [], effect: "none" as const };
      const checked = await workspace.check.check();
      const confirmation = new Confirmation(extra.signal), ask = asker(confirmation);
      let reply;
      try {
        reply = await workspace.init.upgrade(root, parsed.data,
          ask ? () => ask(questionText("Lägg till en tom Osorterat-mapp i din anslutna arbetsyta. Dina befintliga filer bevaras.", "Add an empty Osorterat folder to your connected workspace. Your existing files will be kept."), questionText("Ja, lägg till Osorterat", "Yes, add Osorterat")) : undefined);
        if (reply.ok) {
          await workspace.check.bind(root, checked.ref!, true);
          ownStore.clear(); importedStore.clear(); lookupStore.clear();
        }
      } catch (error) {
        reply = { ok: false, code: unsupportedDrive(error) ? "DRIVE_UNSUPPORTED" : "UNKNOWN",
          effect: "unknown" as const, alreadyUpgraded: false, created: [] };
      }
      await setupEvent('upgrade_workspace_sek', { ...reply, workspace: { ref: checked.ref ?? null } }, '.sekundanten.json', undefined, false, workspace.check.logDestination());
      return { ...base, ...reply, workspace: { ref: checked.ref ?? null } };
    }, () => ({ service: "sek", version: identity.version, extension: workspaceExtension, contractVersion: workspaceContractVersion,
      instance: instanceId, upgrade: { folder: "Osorterat" }, ok: false, code: "BUSY", effect: "none" as const,
      alreadyUpgraded: false, created: [], message: initialisationBusy.sv, personTexts: initialisationBusy }));
    return answer(await work);
  });
  if (production && workspace!.context && personActions) server.registerTool(
    "init_context_sek",
    {
      description: "Min riktning: create the person's two starting documents, their context and the first draft of their manifest, in the min-riktning folder of the connected study folder. Voluntary; only on their explicit yes. Pass workspaceRef from sekundanten_start.workspaceRef or the set-up reply's workspace.ref. operationId is required: make a new lower-case UUID for each new attempt, and use the same operationId when sending back the confirmation. The first call returns NEEDS_CONFIRMATION with a token: tell the person what will be created, and only after their yes send the token back as confirm. A bare true is refused. The yes starts the step and approves nothing. Use the setting-direction guide returned with the reply to review the documents; no approval is recorded. This version has no repetition schedule or dedicated practice-attempt tool; Min riktning remains a draft, and Sekundanten cannot save later changes into its two starting documents. A chosen text can still be saved elsewhere with own_work_create. A repeat keeps every existing document and asks nothing. No location, root or source is accepted.",
      inputSchema: initContextToolInput,
      outputSchema: contextReplySchema.extend({ personView: personViewSchema.optional() }),
      annotations: stepAnnotations,
    },
    async (request, extra) => {
      const confirmation = new Confirmation(extra.signal), ask = asker(confirmation), context = workspace!.context!, { root, refusal } = await boundRoot();
      const eventDestination = workspace!.check.logDestination();
      // A diverged binding carries the runner's own refusal shape for no workspace, naming the bound workspace.
      const basisReply = refusal ? { ...await context.run(undefined, request), ...refusal, language: 'sv', instance: instanceId }
        : { ...await context.run(root, request, ask ? ({ selectedText }) => {
          if (selectedText === undefined) throw new DeliveryError("INVALID_INPUT", "Confirmation text is unavailable.");
          return ask(selectedText, questionText("Ja, skapa", "Yes, create"));
        } : undefined),
          instance: instanceId };
      const reply = basisReply;
      // An older valid completion can lack parts of today's installation. Report a specific read-only diagnosis.
      if (root && reply.effect === "none" && ["UNKNOWN", "TEMPLATE_MISSING"].includes(reply.code ?? "")) {
        try {
          const parts = await workspace!.init.inspectLayout(root);
          const declaration = context.declaration;
          const missing = parts.find(part => part.kind === "folder" && part.path === declaration.component.folder && part.status === "missing")
            ?? parts.find(part => part.kind === "template" && declaration.documents.some(doc => doc.template === part.path) && part.status === "missing");
          if (missing) {
            reply.code = missing.kind === "folder" ? "CONTEXT_FOLDER_MISSING" : "TEMPLATE_MISSING";
            reply.step = `${missing.kind}:${missing.path}`;
            reply.message = `${missing.kind === "folder" ? "Mappen" : "Mallen"} ${missing.path} saknas. Ingen ändring utfördes.`;
            reply.language = 'sv';
          }
        } catch (error) {
          if (!unsupportedDrive(error)) throw error;
          reply.code = 'DRIVE_UNSUPPORTED'; reply.message = driveUnsupported.sv; reply.language = 'sv';
          delete reply.step;
        }
      }
      reply.extension = workspaceExtension;
      if (eventDestination?.path === root) await setupEvent('init_context_sek', reply, context.declaration.component.folder, request.operationId, false, eventDestination);
      await record("init_context_sek", reply);
      return answer(reply);
    },
  );
  if (production && workspace!.courses && personActions) server.registerTool(
    "init_course",
    {
      description: "Create one course folder under kurser in the connected study folder, using the person's course name. It holds their own copies of the method texts from mallar and folders for course work, notes and information about the course and their direction, plus the course log. Pass workspaceRef from sekundanten_start.workspaceRef or the set-up reply's workspace.ref and name as the course name in their words. operationId is required: make a new lower-case UUID for each new attempt, and use the same operationId when sending back the confirmation. Only on their explicit yes: the first call returns NEEDS_CONFIRMATION with a token; tell the person the course name and send the token back as confirm after their yes. A bare true is refused. A repeat with the same name answers the existing course and changes nothing. The name is one folder name; nothing is created outside kurser or in their own material. If no accepted true arrives through the host, ask the person directly using the returned proposal and token. Send the token only after their explicit yes; if the person says no, send confirm:false or do not send the token." + " " + courseSavingDescription,
      inputSchema: initCourseToolInput,
      outputSchema: courseReplySchema.extend({ personView: personViewSchema.optional() }),
      annotations: stepAnnotations,
    },
    async (request, extra) => {
      const confirmation = new Confirmation(extra.signal), ask = asker(confirmation), { root, refusal } = await boundRoot();
      const eventDestination = workspace!.check.logDestination();
      const basisReply = refusal ? { ...await workspace!.courses!.run(undefined, request), ...refusal, instance: instanceId }
        : { ...await workspace!.courses!.run(root, request, ask ? ({ name }) => ask(`${questionText("Skapa kursen", "Create the course")}: ${name}`, questionText("Ja, skapa kursen", "Yes, create the course")) : undefined),
          instance: instanceId };
      const reply = basisReply;
      if (reply.course && eventDestination?.path === root) await setupEvent('init_course', reply, reply.course.folder, request.operationId, true, eventDestination);
      await record("init_course", reply);
      return answer(reply);
    },
  );
  if (production) server.registerTool(
    "sekundanten_start",
    {
      description: "Show what the person can do with Sekundanten when a conversation begins or they ask. No input. Reports the connected study folder, the running version, the available methods and when they can help, and the tools available now. If no study folder is connected, offer init_workspace_sek first; after it succeeds, offer init_context_sek if either starting document is missing; the person may decline. If the remembered study folder is missing, offer both choices: reconnect an existing initialised folder or propose a new study folder, using init_workspace_sek and a fresh confirmation. This reply includes no method text: call support_discover for Foundation and Entry. The test-version notice and the version are the first two say lines; mention both once at the start. The say lines are facts in the person's language that you may pass on. This version has no repetition schedule or dedicated practice-attempt tool; Min riktning remains a draft, and Sekundanten cannot save later changes into its two starting documents.",
      inputSchema: emptyToolInput,
      outputSchema: startSchema,
      annotations,
    },
    async () => {
      const check = await checkedWorkspace();
      const discovered = catalogue.discover();
      const folder = check.binding;
      const older = check.saveRecords === 'older';
      const pointer = folder === 'unbound' ? await workspace!.init.readPointer() : undefined;
      const pointerCode = pointer && !pointer.ok ? pointer.code : undefined;
      const driveUnavailable = check.code === 'DRIVE_UNSUPPORTED' || pointerCode === 'DRIVE_UNSUPPORTED';
      const unavailableTarget = pointerCode === 'POINTER_TARGET_MISSING' || check.root === 'missing';
      const missingChoice = !box && await missingWorkspace();
      const missingTexts = missingChoice ? workspace!.init.missingWorkspaceTexts(personActions) : missingRecordedFolder;
      const unreadableConnection = folder === 'bound-degraded' && check.root !== 'missing';
      const reconnectAdvice = personActions
        ? questionText('Du kan be Sekundanten ansluta en studiemapp där den finns eller skapa en ny. Du får först se platsen och bekräfta den.', 'You can ask Sekundanten to connect a study folder where it is or create a new one. You see the location first and confirm it.')
        : questionText('Använd klientanslutningen lokalt för att ansluta en studiemapp eller skapa en ny.', 'Use the local client connection to connect a study folder or create a new one.');
      const driveInstructions = personActions
        ? "The drive is not supported. Ask for a folder on the computer's own disk and check the connection settings before init_workspace_sek. Ask for their explicit yes before any write."
        : "The drive is not supported. Use the local client connection to choose a folder on the computer's own disk and check the connection settings. This route offers no setup action.";
      const setupStatus = older ? 'unavailable' as const : folder === "bound" ? "available" as const : folder === "unbound" ? "after-folder" as const : "unavailable" as const;
      const own = check.layout === "current" ? check.folders?.find(folder => folder.path === declaredOwn)?.path : undefined;
      const contextPresence = folder === 'bound' && own !== undefined && workspace!.context
        ? await workspace!.context.startPresence(workspace!.check.boundPath!) : 'unknown';
      const contextInstructions = contextPresence === 'missing' ? contextNextInstructions
        : contextPresence === 'present' ? 'Workspace setup is complete and both context documents are present. Follow their request; method tools remain available.'
        : 'Sekundanten cannot determine whether the context documents are present. Check the folder connection before offering context setup.';
      const result = {
        instructions: missingChoice ? missingTexts.en + (personActions
          ? ' Use init_workspace_sek with location to reconnect an existing initialised folder after a fresh yes, or without arguments to propose a new study folder. Confirm the returned proposal only after the person says yes.'
          : ' Use the local client connection to reconnect an existing study folder or set up a new study folder; this route offers no setup action.') : older ? olderStudyFolder.en + (personActions
          ? ' Use init_workspace_sek to propose a new folder; create it only after their confirmation.'
          : ' Use the local client connection to choose or create a new study folder.') : driveUnavailable ? driveInstructions
          : personActions ? folder === 'bound' ? contextInstructions : unreadableConnection ? contextInstructions : setupFirstInstructions
          : 'Use the local client connection for setup; this route offers no setup action. Method reads remain available where offered.',
        ...(driveUnavailable ? { ok: false, code: 'DRIVE_UNSUPPORTED' as const, message: questionText(driveUnsupported.sv, driveUnsupported.en), effect: 'none' as const } : { ok: true }),
        instance: instanceId, server: { ...identity }, release: discovered.release, releaseIdentity: discovered.releaseIdentity,
        ...(route === 'client' && !box ? { workspaceRef: folder === 'unbound' ? null : check.ref ?? null,
          dataLocationText: older ? olderStudyFolderDataLocationText : serviceIntroduction.dataLocationText } : {}),
        notice: versionNotice(workspace!.init.config.personLanguage, route === 'shell'),
        loggingNotice: usageSetupNotice(older ? olderStudyFolderLoggingNotice : readOnly ? readerLoggingNotice : workspaceLoggingNotice, usageDisclosure),
        folder: { binding: folder, message: missingChoice ? questionText(missingTexts.sv, missingTexts.en) : older ? questionText(olderStudyFolder.sv, olderStudyFolder.en) : driveUnavailable ? questionText(driveUnsupported.sv, driveUnsupported.en) : check.message },
        methods: discovered.available,
        tools: {
          support_discover: missingChoice || folder === 'unbound' ? 'after-folder' as const : 'available' as const,
          support_prepare: missingChoice || folder === 'unbound' ? 'after-folder' as const : 'available' as const,
          method_read_sek: missingChoice || folder === 'unbound' ? 'after-folder' as const : 'available' as const,
          init_workspace_sek: !personActions ? 'unavailable' as const : older ? 'available' as const : folder === "bound" ? "done" as const : "available" as const,
          own_work: !older && folder === "bound" && own !== undefined ? "available" as const : folder === "unbound" ? "after-folder" as const : "unavailable" as const,
          ...(workspace!.context && personActions ? { init_context_sek: setupStatus } : {}),
          ...(workspace!.courses && personActions ? { init_course: setupStatus } : {}),
        },
        say: older ? [versionNotice(workspace!.init.config.personLanguage, route === 'shell'),
          questionText(`Version ${identity.version}.`, `Version ${identity.version}.`),
          questionText(olderStudyFolder.sv, olderStudyFolder.en), questionText(olderStudyFolderLoggingNotice.sv, olderStudyFolderLoggingNotice.en),
          questionText(stateFolderNotice.sv, stateFolderNotice.en)] : [
          versionNotice(workspace!.init.config.personLanguage, route === 'shell'),
          questionText(`Version ${identity.version}.`, `Version ${identity.version}.`),
          missingChoice ? questionText(missingTexts.sv, missingTexts.en) : driveUnavailable ? questionText(driveUnsupported.sv, driveUnsupported.en)
            : unavailableTarget ? questionText(`Din studiemapp är inte ansluten här. Den kan ha flyttats eller tagits bort, eller så går den inte att kontrollera. ${reconnectAdvice}`, `Your study folder is not connected here. It may have moved, been removed or be impossible to check. ${reconnectAdvice}`)
            : pointerCode === 'POINTER_INVALID' ? questionText(`Den sparade anslutningen till studiemappen går inte att använda. ${reconnectAdvice}`, `The saved connection to the study folder cannot be used. ${reconnectAdvice}`)
            : folder === 'unbound' && !personActions ? questionText('Den här Sekundanten har ingen mapp ansluten än. Använd klientanslutningen lokalt för att välja eller skapa en mapp.', 'This Sekundanten has no folder connected yet. Use the local client route to choose or create a folder.')
            : folder === "unbound" ? questionText("Den här Sekundanten har ingen mapp ansluten än. Om du redan har en mapp kan du be Sekundanten ansluta den och berätta var den finns. Annars kan Sekundanten skapa en mapp på din dator om du säger ja. Först får du se var den hamnar.", 'This Sekundanten has no folder connected yet. If you already have a folder, ask Sekundanten to connect it and say where it is. Otherwise, Sekundanten can create a folder on your computer if you say yes. You see where it will be first.')
            : folder === "bound" && own === undefined ? readOnly
              ? questionText('Din mapp är ansluten, men dess sparade struktur skiljer sig från den här versionens. Sekundanten kan inte läsa ditt material i den mappen.', 'Your folder is connected, but its recorded structure differs from this version. Sekundanten cannot read your material in that folder.')
              : questionText("Din mapp är ansluten, men dess sparade struktur skiljer sig från den här versionens. Sekundanten kan inte läsa eller spara ditt material i den mappen.", 'Your folder is connected, but its recorded structure differs from this version. Sekundanten cannot read or save your material in that folder.')
            : folder === "bound" && readOnly ? questionText(readerIntroduction.description.sv, readerIntroduction.description.en)
            : folder === "bound" ? questionText(`Din mapp finns på din dator. Du kan spara arbetet i en kurs och välja mapp i kursen. Utan kursval sparas det i ${own}.`, `Your folder is on your computer. You can save work in a course and choose a folder inside it. Without a course selection it is saved in ${own}.`)
            : readOnly ? questionText('Anslutningen till din mapp fungerar inte som den ska. Filer som fortfarande kan kontrolleras går att läsa. Du sparar i AI-klienten. Metodleveranser kan loggas när anslutningen fungerar igen.', 'The connection to your folder is not working correctly. Files that can still be checked remain readable. Saving happens in the AI client. Method deliveries can be logged when the connection works again.')
            : questionText("Anslutningen till din mapp fungerar inte som den ska. Filer som fortfarande kan kontrolleras går att läsa. Sekundanten kan inte spara ditt material eller skriva listan över levererade texter förrän anslutningen fungerar igen.", 'The connection to your folder is not working correctly. Files that can still be checked remain readable. Sekundanten cannot save your material or record the delivered texts until the connection works again.'),
          driveUnavailable ? questionText('Om anslutningen fortfarande inte kan användas, be den som satte upp Sekundanten kontrollera inställningarna.', 'If the connection still cannot be used, ask whoever set up Sekundanten to check its settings.')
            : unreadableConnection ? questionText('Sekundanten kan inte avgöra om dokumenten i Min riktning finns där. Kontrollera anslutningen till mappen.', 'Sekundanten cannot determine whether the My direction documents are there. Check the folder connection.')
            : folder === 'unbound' || unavailableTarget ? questionText(methodWorkspaceRequired.sv, methodWorkspaceRequired.en)
            : folder === 'bound' && own !== undefined ? contextPresence === 'missing'
              ? questionText('Din mapp är ansluten. Nästa steg är att gå igenom Min riktning; du kan säga nej.', 'Your folder is connected. The next step is My direction; you may say no.')
              : contextPresence === 'present' ? questionText('Din mapp är ansluten och de båda dokumenten i Min riktning finns där.', 'Your folder is connected and both My direction documents are there.')
              : questionText('Din mapp är ansluten, men Sekundanten kan inte avgöra om dokumenten i Min riktning finns där. Kontrollera anslutningen till mappen.', 'Your folder is connected, but Sekundanten cannot determine whether the My direction documents are there. Check the folder connection.')
              : readOnly ? questionText('Kontrollera anslutningen till mappen. Du sparar i AI-klienten.', 'Check the folder connection. Saving happens in the AI client.')
              : questionText('Kontrollera anslutningen till mappen innan du fortsätter med att spara.', 'Check the folder connection before continuing to save.'),
          questionText(usageSetupNotice(readOnly ? readerLoggingNotice : workspaceLoggingNotice, usageDisclosure).sv, usageSetupNotice(readOnly ? readerLoggingNotice : workspaceLoggingNotice, usageDisclosure).en), questionText(stateFolderNotice.sv, stateFolderNotice.en),
        ],
      };
      return { ...(result.ok ? {} : { isError: true }), structuredContent: result, content: [{ type: "text" as const, text: JSON.stringify(result) }] };
    },
  );
  if (usageEnabled && (!box || route === 'client')) server.registerTool(usageChoiceTool('sek'), {
    description: 'Change usage logging only on the person’s request. Continue without a failed log, turn logging on again, or stop logging. The service cannot prove that the person, rather than the AI alone, asked.' + (box ? ' Stopping requests removal of stored log entries.' : ''),
    inputSchema: z.strictObject({ action: z.enum(['continue_without_log', 'continue_with_log', 'stop_log']) }),
    annotations: { readOnlyHint: false, destructiveHint: box, idempotentHint: false, openWorldHint: false },
  }, async ({ action }) => {
    const session = usageSession();
    const recovery = usageLog?.box?.recovery;
    const ordinary = box && launch?.serviceMode === 'ordinary' && action === 'continue_with_log';
    const { blocks, ...result } = await (ordinary ? { status: 'not-asked' as const, blocks: [] }
      : action === 'continue_without_log' ? session.continueWithoutLog('yes')
      : action === 'continue_with_log' ? recovery ? recovery.resume(session, await usageLogging!.ready()) : session.continueWithLog()
      : recovery ? recovery.stop(session) : session.stopLog('yes'));
    const words = {
      continued: 'persisted' in result && !result.persisted ? {
        sv: 'Du kan fortsätta utan användningsloggen i den här anslutningen, men valet kunde inte sparas. Användningsloggen kan slås på igen efter en omstart.',
        en: 'You can continue without the usage log in this connection, but the choice could not be saved. Usage logging may start again after a restart.',
      } : { sv: 'Du kan fortsätta utan användningsloggen.', en: 'You can continue without the usage log.' },
      already: action === 'continue_with_log'
        ? { sv: 'Användningsloggen är redan på.', en: 'Usage logging is already on.' }
        : { sv: 'Användningsloggen är redan avstängd.', en: 'Usage logging is already off.' },
      'not-asked': {
        sv: 'Det går inte att göra det här valet nu, så användningsloggen har inte ändrats.',
        en: 'This choice is not available now, so usage logging has not changed.',
      },
      resumed: { sv: 'Användningsloggen är på igen.', en: 'Usage logging is on again.' },
      stopped: { sv: 'Användningsloggen kunde inte slås på.', en: 'The usage log could not be turned on.' },
    };
    const language = personLanguage(workspace?.init.config.personLanguage);
    const boxWords = ordinary ? boxUsageTexts.ordinary : box && action === 'stop_log'
      ? 'requested' in result && !result.requested ? boxUsageTexts.requestFailed
        : !('persisted' in result && result.persisted) ? boxUsageTexts.choicePending
        : 'removed' in result && result.removed ? boxUsageTexts.removed : boxUsageTexts.removalPending
      : undefined;
    return { structuredContent: result, content: [{ type: 'text' as const, text: JSON.stringify(result) },
      { type: 'text' as const, text: (boxWords ?? words[result.status])[language] },
      ...blocks.map(words => ({ type: 'text' as const, text: words[language] }))] };
  });
  // A chat client acts for her on her explicit request: only the learner actor may save (docs/own-work.md).
  if (production && personActions && !box && usageLog) server.registerTool(usageExportTool('sek'), {
    description: "Call only when the person asks for a usage-log export. Make a local copy named usage-export.jsonl in Sekundanten's usage-log folder, replacing any earlier export; send nothing. No destination or recipient can be supplied. On macOS use Finder’s Go → Go to Folder; on Windows use File Explorer’s address bar. The installation guide names the default or installer-selected usage folder. The person sends the file themselves. The service cannot prove that the person, rather than the AI alone, asked. Pass on the supplied export status text in the person's language.",
    inputSchema: emptyToolInput, outputSchema: usageExportSchema,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, async () => {
    await usageLogging?.settle();
    const result = await usageLog.log.export();
    return { ...(result.status === 'failed' ? { isError: true } : {}), structuredContent: result,
      content: [{ type: 'text' as const, text: JSON.stringify(result) },
        { type: 'text' as const, text: usageExportTexts[result.status][personLanguage(workspace!.init.config.personLanguage)] }] };
  });
  if (production && personActions && !box && usageLog) server.registerTool(usageStatusTool('sek'), {
    description: 'Read usage-log status without changing logging or stored rows. Pass on the supplied status text in the person’s language.',
    inputSchema: emptyToolInput,
    outputSchema: z.strictObject({ enabled: z.boolean(), choice: z.enum(['none', 'off']), writable: z.enum(['yes', 'no', 'unknown']),
      oldestDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(), newestDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(), rows: z.number().int().nonnegative() }),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
  }, async () => {
    const result = await usageLog.log.status();
    const words = {
      en: `Usage log: Developer mode is ${result.enabled ? 'on' : 'off'}. Can write: ${result.writable}. ${result.choice === 'off' ? 'Logging is off. An unreadable logging choice is also shown as off.' : 'No choice to stop logging is known to this connection.'} Stored rows: ${result.rows}. Oldest day: ${result.oldestDay ?? 'none'}. Newest day: ${result.newestDay ?? 'none'}.`,
      sv: `Användningslogg: Utvecklarläge är ${result.enabled ? 'på' : 'av'}. Kan skrivas: ${{ yes: 'ja', no: 'nej', unknown: 'okänt' }[result.writable]}. ${result.choice === 'off' ? 'Loggningen är avstängd. Ett loggningsval som inte kan läsas visas också som avstängt.' : 'Den här anslutningen känner inte till något val att stänga av loggningen.'} Sparade poster: ${result.rows}. Äldsta dag: ${result.oldestDay ?? 'ingen'}. Nyaste dag: ${result.newestDay ?? 'ingen'}.`,
    };
    return { structuredContent: result, content: [{ type: 'text' as const, text: JSON.stringify(result) },
      { type: 'text' as const, text: words[personLanguage(workspace!.init.config.personLanguage)] }] };
  });
  if (production) registerOwnWorkTools(server, identity, folderStore, "learner", "folder", instanceId, route, () => workspace!.init.config.personLanguage, readOnly);
  if (selectedSource) server.registerTool(
    "content_read",
    {
      description: "Read the whole content file selected by the operator at launch, together with complete experimental Foundation, Appropriation and Making Sense bodies and factual capabilities. No filesystem path, question, attempt or learner category is accepted. A changed or missing source is refused; ask the operator to select and launch the intended revision.",
      inputSchema: emptyToolInput,
      outputSchema,
      annotations,
    },
    async () => execute("content_read", async () => ({
      ...catalogue.discover(),
      selectedContent: await selectedSource.read(),
    })),
  );
  return server;
}
