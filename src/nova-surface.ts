import { usageSummary } from './person-texts.js';
import { shellUsageActions, shellUsageSummary } from './shell-usage.js';
import { boxDescriptionAddition, boxStorage, filePropertyLabels } from './notes-texts.js';
import { NotesTools } from './notes-tools.js';
import { registerServiceCourse, serviceCourseCodes, serviceCourseLabel } from './service-course.js';
import { inboxComponent } from './workspace-components.js';
import { BoxElements, boxDescribeInput, boxElementInput } from './box-elements.js';
import { emptyToolInput, materialAddToolInput } from './tool-inputs.js';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { hasVisiblePublicationPair } from './publication-pair.js';
import { coursePath, courseFolderPath } from './course-location.js';
import { boxConnectionNotice, refusalTexts, personLanguage, olderStudyFolder, olderStudyFolderLoggingNotice, olderStudyFolderDataLocationText, wordImportNotice } from './person-texts.js';
import { hasPracticeCourse, practiceCourseBox } from './practice-course.js';
import type { Caller } from './workspace-logs.js';
import { boxShapeConfiguration, type BoxShape, type ServiceMode } from './service-config.js';
import { binaryView, firstSentenceView, markdownBody, markdownView, textView, withPersonView, withSavedText } from './person-view.js';
import { carryResolvedRead } from './resolved-read.js';
import { offersPersonActions, type ConsumerRoute, type ConnectionMode } from './launch-route.js';
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ServerIdentity } from "./server.js";
import type { Catalogue } from "./catalogue.js";
import { ownWorkDestination, type Workspace } from "./workspace.js";
import type { WorkspaceInit } from "./init-workspace.js";
import type { ContextInit } from "./init-context.js";
import { MaterialAdd, accepts, addLimit, receiptRetention } from "./material-add.js";
import type { OwnWorkStore } from "./own-work-store.js";
import { operationLookup } from './operation-lookup.js';
import { operationLookupToolInput } from './shell-declarations.js';
import { WorkspaceRead, workspaceHashLimit, workspaceReadRef, type WorkspaceTreePage } from "./workspace-read.js";
import { workspaceContractVersion, workspaceExtension } from "./workspace-contract.js";
import { samePath, supportedIdentity, unsupportedDrive } from "./platform.js";
import { invalidLineEndings, editConflict, editNotSaved, saveOutcomeUnknown, duplicateIdentity, releaseMismatch, driveUnsupported, gateNotRunning, workspaceReadTexts, workspaceFolderEmpty, confirmationTimeout, confirmationCancelled, workspaceNotSetUp } from "./person-texts.js";
import { fail } from "./errors.js";
import { serviceIntroduction, readerIntroduction, boxIntroduction, workspaceListing, componentStateLabels, readActions, treeReadAction, methodReadAction, workspaceOperations, ownWorkCreateAction, courseFolderCreateAction, componentListingAction, fileOpenAction, folderOpenAction, listingContinuationAction, methodScopeOperations, materialAddOperations, boxWorkspaceTreeToolInput, workspaceTreeToolInput, workspaceFileToolInput } from './shell-declarations.js';

export const boxTestVersionNotice = "Det här är en testversion av Sekundanten. Den kan ändras och innehålla fel.";
export const testVersionNotice = `${boxTestVersionNotice} Om AI:n inte har hela filen oförändrad lägger du den själv i Osorterat.`;
export function versionNotice(language: string | null | undefined, readOnly: boolean) {
  if (personLanguage(language) === 'sv') return readOnly ? boxTestVersionNotice : testVersionNotice;
  const notice = 'This is a test version of Sekundanten. It may change and contain faults.';
  return readOnly ? notice : notice + ' If the AI does not have the whole file unchanged, put it in Osorterat yourself.';
}


/** Family declarations describe existing delivery and storage, and the context component with the runner's own judgement. */
export function registerNovaSurface(server: McpServer, identity: ServerIdentity, instance: string,
  workspace: { check: Workspace; init: WorkspaceInit; refresh?: () => Promise<void>; context?: ContextInit; courses?: unknown }, production: boolean, additions?: { store: () => Promise<OwnWorkStore>; lookupStore?: () => Promise<OwnWorkStore>; folder: string; hashLimit?: number | undefined },
  methods?: Pick<Catalogue, "releaseIdentity" | "methodItems">, creations?: () => Promise<OwnWorkStore>,
  launch: { boxShape?: BoxShape; readOnly?: boolean; serviceMode?: ServiceMode; route: ConsumerRoute; connectionMode: ConnectionMode; caller?: Caller; usageKeeping?: () => Promise<boolean>; prepareMaterialRead?: (binding: { path: string; ref: string }, folder: string) => Promise<void> } = { route: 'client', connectionMode: 'local-stdio' }) {
  const serviceMode = launch.serviceMode ?? 'ordinary';
  const readOnly = launch.readOnly ?? false;
  const box = workspace.init.config.mode === 'box';
  const shellLogging = !box && !readOnly && launch.route === 'shell' ? launch.usageKeeping : undefined;
  const elementsProfile = boxShapeConfiguration(launch.boxShape, box ? 'box' : 'local') === 'elements';
  const declareAmendment = elementsProfile ? '0.0.49' : '0.0.45';
  const serviceCourse = box && launch.route === 'shell' ? registerServiceCourse(server, undefined, async () => {
    await workspace.refresh?.();
    const checked = await workspace.check.check();
    return { instance, workspace: checked.binding === 'unbound' || !checked.ref ? null : { ref: checked.ref } };
  }) : undefined;
  const personActions = offersPersonActions(launch.route, launch.connectionMode);
  const notes = methods && !readOnly && launch.caller && (box || production && personActions)
    ? new NotesTools(workspace, instance, { route: launch.route, client: launch.caller.client },
      box ? launch.route === 'shell' ? 'box-shell' : 'box-client' : 'local-client') : undefined;
  const earlierOwn = (workspace.init.config.layout.components as { kind?: string; folder?: string }[]).find(component => component.kind === 'own')?.folder;
  const prepareRead = readOnly ? undefined : launch.prepareMaterialRead;
  const readRevisions = new WeakMap<object, string | undefined>();
  const reads = new WorkspaceRead(instance, async () => {
    await workspace.refresh?.();
    const binding = await workspace.check.readBinding();
    if (binding) readRevisions.set(binding, workspace.check.bindingRevision);
    return binding;
  }, { hashLimit: additions?.hashLimit ?? (launch.route === 'shell' ? workspaceHashLimit : 1048576), readOnly,
    ...(production && prepareRead && earlierOwn ? { beforeAccess: async (binding: { path: string; ref: string }, folder: string) => {
      const revision = readRevisions.get(binding);
      const parts = folder.split('/'), course = parts.slice(0, 2).join('/');
      const inCourse = coursePath(course) && courseFolderPath(parts.slice(2).join('/'));
      if (!inCourse) {
        if (folder !== '' && folder !== earlierOwn) return;
        const own = await lstat(join(binding.path, earlierOwn)).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
        if (own) supportedIdentity(own);
        // A missing or inadmissible own folder does not prevent reading other surviving entries.
        if (!own?.isDirectory() || own.isSymbolicLink()) return;
        if (!await hasVisiblePublicationPair(join(binding.path, earlierOwn))) return;
      }
      if (workspace.check.bindingRevision !== revision)
        fail('READ_UNAVAILABLE', workspaceReadTexts.READ_UNAVAILABLE.sv);
      await prepareRead(binding, inCourse ? folder : earlierOwn);
      const current = await workspace.check.readBinding();
      if (!current || !samePath(current.path, binding.path) || current.ref !== binding.ref || workspace.check.bindingRevision !== revision)
        fail('READ_UNAVAILABLE', workspaceReadTexts.READ_UNAVAILABLE.sv);
    } } : {}),
  });
  const imports = additions && new MaterialAdd({ ...(launch.caller ? { caller: launch.caller } : {}), instance, under: workspaceReadRef(additions.folder), store: additions.store, reads, readOnly,
    lookupStore: additions.lookupStore ?? additions.store,
    lookupFolders: [additions.folder, ...earlierOwn === undefined ? [] : [earlierOwn]], workspaceRef: async () => {
    await workspace.refresh?.();
    const checked = await workspace.check.check();
    if (checked.code === "DRIVE_UNSUPPORTED") fail(checked.code, checked.message);
    return checked.ref;
  } });
  const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  const elements = elementsProfile ? new BoxElements(reads, async () => {
    await workspace.refresh?.();
    const generation = workspace.check.readGeneration;
    const binding = await workspace.check.readBinding();
    return binding && generation === workspace.check.readGeneration
      ? { ...binding, revision: workspace.check.bindingRevision, generation } : undefined;
  }, () => workspace.check.readGeneration) : undefined;
  if (elements) {
    const close = server.close.bind(server);
    server.close = async () => { await elements.close(); await close(); };
    const previousClose = server.server.onclose;
    server.server.onclose = () => { previousClose?.(); void elements.close().catch(() => undefined); };
  }
  if (elements) server.registerTool('box_element_read_sek', {
    description: 'Read one declared box workspace folder element using its exact scope and component pair. Changes no content.',
    inputSchema: boxElementInput, annotations,
  }, async pair => {
    const reply = await elements.serialise(() => elements.read(pair));
    return { ...(reply.ok === false ? { isError: true } : {}), structuredContent: reply,
      content: [{ type: 'text' as const, text: JSON.stringify(reply) }] };
  });
  const result = (supplied: Record<string, unknown>) => {
    const reply = withPersonView(supplied);
    return { ...(reply.ok === false ? { isError: true } : {}), structuredContent: reply,
      content: [{ type: "text" as const, text: JSON.stringify(reply) }] };
  };
  notes?.register(server, result);
  const describe = async (cursor?: string) => {
    try {
      if (elements && cursor !== undefined) return result({ ...await elements.continueDescription(cursor),
        service: 'sek', version: identity.version, extension: workspaceExtension, contractVersion: workspaceContractVersion,
        instance, declareAmendment, serviceMode });
      await workspace.refresh?.();
      const checked = await workspace.check.check();
      const descriptionGeneration = workspace.check.readGeneration;
      const older = checked.saveRecords === 'older';
      const keepsShellLog = shellLogging ? await shellLogging().catch(() => false) : false;
      const folderChanged = {
        sv: 'Den anslutna mappen har ändrats. Ingen ändring utfördes i det här anropet.',
        en: 'The connected folder has changed. This request made no change.',
      };
      const practicePresent = box && checked.binding !== 'unbound' && checked.code !== 'DRIVE_UNSUPPORTED'
        && await hasPracticeCourse(workspace.check.boundPath!, checked.ref);
      const introduction = box ? {
        ...boxIntroduction,
        description: {
          sv: boxIntroduction.description.sv + (practicePresent ? ` ${practiceCourseBox.sv}` : '') + (notes && launch.route === 'shell' ? ` ${boxDescriptionAddition.sv}` : ''),
          en: boxIntroduction.description.en + (practicePresent ? ` ${practiceCourseBox.en}` : '') + (notes && launch.route === 'shell' ? ` ${boxDescriptionAddition.en}` : ''),
        },
        ...(notes ? { dataLocationText: boxStorage } : {}),
        ...(!notes && checked.code !== 'DRIVE_UNSUPPORTED' && checked.binding !== 'bound-degraded' ? { message: boxConnectionNotice } : {}),
        notice: { sv: versionNotice('sv', true), en: versionNotice('en', true) },
        personView: firstSentenceView(checked.code === 'DRIVE_UNSUPPORTED' || checked.binding === 'bound-degraded' ? '/message' : '/description'),
      } : {
        ...(readOnly ? readerIntroduction : serviceIntroduction),
        ...(older ? { description: olderStudyFolder, summary: olderStudyFolder, loggingNotice: olderStudyFolderLoggingNotice,
          dataLocationText: olderStudyFolderDataLocationText } : {}),
        ...(launch.route === 'shell' ? { authenticationText: {
          sv: 'Sekundanten har inte kontrollerat vem du är. Anslutningen ger dig ingen särskild roll i Sekundanten.',
          en: 'Sekundanten has not verified who you are. This connection gives you no special role in Sekundanten.',
        } } : {}),
        ...(checked.binding === 'unbound' && !personActions ? { message: workspaceNotSetUp.sv } : {}),
        ...(keepsShellLog ? {
          summary: shellUsageSummary(older ? olderStudyFolder : serviceIntroduction.summary),
        } : serviceMode === 'developer' && personActions ? {
          summary: usageSummary(older ? olderStudyFolder : (readOnly ? readerIntroduction : serviceIntroduction).summary),
        } : {}),
        notice: versionNotice(workspace.init.config.personLanguage, launch.route === 'shell'),
        personView: firstSentenceView(older ? '/personTexts/olderStudyFolder' : checked.binding === 'unbound' ? '/personTexts/workspaceNotSetUp' : '/description'),
      };
      const destination = additions && ownWorkDestination(checked, additions.folder);
      const addsAvailable = !older && !!imports && destination?.ok === true;
      const savesAvailable = !older && production && earlierOwn !== undefined && ownWorkDestination(checked, earlierOwn).ok;
      const lookupAvailable = !!notes || (!!imports || !!creations) && (addsAvailable || savesAvailable);
      const hasMethods = methods !== undefined;
      const methodComponents = hasMethods ? [{ kind: "methods", id: "methods", label: "Teori",
        scope: { ref: "scope:methods", kind: "methods" }, operations: methodScopeOperations,
        state: "available", stateLabel: { sv: "Metodstödet är tillgängligt", en: "Method support is available" },
        presentation: ["list"], listing: { order: null }, releaseIdentity: methods.releaseIdentity, items: methods.methodItems().map(({ id, label, version, group }) => ({ id, label, version, ...(group === undefined ? {} : { group }) })) }] : [];
      // The same context judgement init_context_sek returns; its guide is reachable only on the local (claude) route.
      const context = workspace.context && await workspace.context.describe(checked.binding === "unbound" ? undefined : workspace.check.boundPath,
        box || !personActions ? "nova" : "claude");
      const parts = checked.binding === "unbound" ? [] : await workspace.init.inspectLayout(workspace.check.boundPath!);
      const recordedComponents = checked.binding === "unbound" ? workspace.init.config.layout.components
        : await workspace.init.inspectionComponents(workspace.check.boundPath!);
      const inbox = workspace.init.config.layout.inbox;
      const components = [...recordedComponents, ...(inbox ? [{ ...inboxComponent(inbox),
        scope: { ref: "scope:workspace", kind: "workspace" }, presentation: ["tree"], operations: [],
        ...(!readOnly ? { addTarget: workspaceReadRef(inbox), addScopes: [] } : {}) }] : [])];
      const state = (folder: string) => {
        const entries = parts.filter(part => part.path === folder || part.path.startsWith(folder + "/"));
        if (!entries.length || entries.some(part => part.status === "unavailable")) return "unknown";
        if (entries.find(part => part.path === folder)?.status === "missing") return "missing";
        return entries.some(part => part.status === "missing") ? "incomplete" : "present";
      };
      const folderPresentation = (folder: string, actions: object[] = [], componentId?: string) => { const folderState = state(folder);
        const canList = checked.binding !== 'unbound' && parts.some(part => part.kind === 'folder' && part.path === folder && part.status === 'present');
        return { actions: [...actions, ...(canList ? [componentListingAction(workspaceReadRef(folder), box, componentId)] : [])], state: folderState, stateLabel: componentStateLabels[folderState], links: [{ rel: 'folder', ref: workspaceReadRef(folder) }] }; };
      const personCodes = Object.fromEntries(Object.entries({ ...workspace.init.config.personTexts?.codes,
        ...refusalTexts, ...workspaceReadTexts, RELEASE_MISMATCH: releaseMismatch, CONFIRMATION_TIMEOUT: confirmationTimeout,
        CONFIRMATION_CANCELLED: confirmationCancelled, DUPLICATE_IDENTITY: duplicateIdentity, NOT_SAVED: editNotSaved,
        INVALID_LINE_ENDINGS: invalidLineEndings, CONFLICT: editConflict, UNRESOLVED_OPERATION: saveOutcomeUnknown,
        ...(serviceCourse ? serviceCourseCodes : {}),
      }).filter(([code]) => !box || !code.startsWith('USAGE_')));
      const navigationItems = [...components, ...(context ? [context.component] : []), ...methodComponents]
        .filter((component): component is { id: string; label: string; scope?: { ref: string } } => !!component && typeof component === 'object'
          && typeof (component as { id?: unknown }).id === 'string' && typeof (component as { label?: unknown }).label === 'string')
        .map(component => ({ id: `${component.scope?.ref ?? 'scope:workspace'}/${component.id}`, label: component.label,
          scopeRef: component.scope?.ref ?? 'scope:workspace', componentId: component.id }));
      const notesScope = notes?.scope(checked.binding === 'bound' ? checked.ref ?? null : null);
      const folderComponents = components.map(component => ({ ...component as object,
        ...folderPresentation((component as { folder: string }).folder, [], (component as { id: string }).id),
        ...(!readOnly && addsAvailable && (component as { kind: string }).kind === 'inbox' && (component as { folder: string }).folder === destination.folder ? { addTarget: workspaceReadRef(destination.folder), accepts, addLimit, createNames: 'derived', addedFiles: { reader: 'file_read_sek', nativeOwnWork: false, origin: 'unknown' },
          operations: materialAddOperations } : {}) }));
      const declaredFolders = elements ? await elements.declare(folderComponents) : folderComponents;
      const navigationOrder = box && !elements ? [
        ...navigationItems.filter(item => item.componentId === 'courses'),
        ...navigationItems.filter(item => item.componentId !== 'courses'),
      ].map(item => item.id) : null;
      const description = { ...(checked.code === 'DRIVE_UNSUPPORTED' || checked.binding === 'bound-degraded'
        ? { ok: false, code: checked.code ?? checked.completion?.code ?? 'NOT_INITIALISED', effect: 'none',
          message: checked.code === 'DRIVE_UNSUPPORTED' ? box ? driveUnsupported : checked.message
            : box ? folderChanged : folderChanged[personLanguage(workspace.init.config.personLanguage)] } : { ok: true }), service: "sek", version: identity.version, extension: workspaceExtension, contractVersion: workspaceContractVersion,
        instance, workspace: checked.binding === "unbound" ? null : checked.ref ?? null,
        actor: "learner", purpose: "learner-support", objectKinds: ["file", "folder", "own-work"],
        declareAmendment, serviceMode, mode: workspace.init.config.mode, readOnly: notes ? false : box || readOnly, cleanupAmendment: "0.0.14",
        ...introduction,
        // Exact locations only: concurrent copies currently have no enforced aggregate size or age bound.
        ...(production && !box && !older && checked.binding !== 'unbound' && checked.code !== 'DRIVE_UNSUPPORTED' ? {
          callLog: { base: 'workspace', files: ['_system/logs/calls.jsonl', '_system/logs/calls.1.jsonl'] },
        } : {}),
        gate: { running: false }, personLanguage: workspace.init.config.personLanguage ?? null,
        navigation: { items: navigationItems, order: navigationOrder }, catalogue: { complete: true, nextCursor: null },
        actions: [...(box ? [treeReadAction({ scope: 'scope:workspace' }, true)] : readActions), ...(methods ? [methodReadAction(methods.releaseIdentity)] : []), ...(!readOnly && savesAvailable ? [ownWorkCreateAction, courseFolderCreateAction] : []), ...(shellLogging ? shellUsageActions : [])],
        language: personLanguage(workspace.init.config.personLanguage), personTexts: { ...(older ? { olderStudyFolder } : {}), codes: personCodes, gateNotRunning, workspaceNotSetUp, emptyFolder: workspaceFolderEmpty },
        capabilities: ["tree.list", "file.read", ...(!readOnly && addsAvailable ? ["material.add"] : []), ...(lookupAvailable ? ["lookup"] : [])], canonicalisation: "jcs", refs: "path-derived", route: launch.route, connectionMode: launch.connectionMode, hashLimit: reads.hashLimit,
        importedMedia: { extension: "accepted-media-type", opaque: "attachment", inert: ["text/html", "image/svg+xml", "application/xml"],
          inertRead: { mediaType: "text/plain", disposition: "attachment", inert: true } },
        importedFileMarking: { scan: "unscanned", source: "service-operation-records", surfaces: ["tree.list", "file.read"] },
        ...(imports && !readOnly ? { receiptRetention } : {}),
        scopes: [{ ref: "scope:workspace", kind: "workspace", label: { sv: 'Studiemappen', en: 'Study folder' }, listing: workspaceListing,
          ...(imports || creations ? { actions: [] } : {}), operations: workspaceOperations(production, box, lookupAvailable, personActions, { context: !older && !!workspace.context, course: !older && !!workspace.courses }, readOnly)
            .filter(operation => !older || !['upgrade_workspace_sek', 'own_work_create', 'own_work_commit', 'own_work_operation_recover', 'course_folder_create'].includes(operation.tool)),
          ...notesScope,
          ...(serviceCourse || notesScope ? { topBar: [
            ...(serviceCourse ? [{ scopeRef: 'scope:workspace', componentId: serviceCourse.id, label: serviceCourseLabel }] : []),
            ...(notesScope?.topBar ?? []),
          ] } : {}) },
          ...(hasMethods ? [{ ref: "scope:methods", kind: "methods", label: { sv: 'Teori', en: 'Theory' },
            operations: methodScopeOperations }] : [])],
        components: [...declaredFolders, ...(context ? [{ ...context.component,
          ...folderPresentation(context.component.folder, older ? [] : context.component.actions, context.component.id),
          operations: older ? [] : context.component.actions ?? [],
          scope: { ref: "scope:workspace", kind: "workspace" }, presentation: ["tree"], completeness: context.completeness }] : []), ...(serviceCourse ? [serviceCourse] : []), ...(notes?.components() ?? []), ...methodComponents],
      };
      return result(elements ? await elements.describe(description, descriptionGeneration) : description);
    } catch (error) {
      if (!unsupportedDrive(error)) throw error;
      return result({ ok: false, code: 'DRIVE_UNSUPPORTED', message: box ? driveUnsupported : driveUnsupported.sv, effect: 'none',
        ...(box ? { personView: firstSentenceView('/message') } : {}),
        service: 'sek', version: identity.version, extension: workspaceExtension, contractVersion: workspaceContractVersion, instance, serviceMode, declareAmendment });
    }
  };
  if (workspace.init.config.mode === "box" || launch.route === "shell") server.registerTool("describe_workspace_sek", {
    description: "Show the connected study folder, its parts and what Sekundanten can do. Changes nothing. Replies use references issued by Sekundanten and contain no full file or folder paths. Before setup, the workspace reference is null; set-up actions require the local-stdio client route.",
    inputSchema: elements ? boxDescribeInput : emptyToolInput, annotations,
  }, async request => {
    const read = () => describe('cursor' in request && typeof request.cursor === 'string' ? request.cursor : undefined);
    return elements ? elements.serialise(read) : read();
  });
  if (imports && !readOnly) {
    server.registerTool("material_add_sek", {
      description: "Lägg till en fil i Osorterat efter beslut att spara den. När ingen filkontroll körs accepteras giltiga filer med scan: unscanned. Ange addTarget oförändrat som under, ett nytt operationId och name. mediaType kan utelämnas; om filtypen inte kan bestämmas av namn och byte avslås anropet utan att spara något. Filen får vara högst 1 MiB. content måste återge filens exakta byte: strikt base64 som standard, eller välformad UTF-8-text med encoding: utf-8 för en textfil. Skriv aldrig av eller koda om en fil själv; om du inte har dess exakta byte från klienten, be personen lägga filen i Osorterat själv. Never retype or re-encode a file yourself; if you do not hold its exact bytes from the client, ask the person to put the file in Osorterat. Strict base64 is the default. mediaType is optional; the service derives it from the name and bytes. If the file type cannot be determined unambiguously, the import is refused without saving. Text files also accept well-formed UTF-8 content with encoding: utf-8; bytes, spaces and line endings are preserved. En fil som du lägger dit själv får ingen rad i händelseloggen. Dina egna texter kan du fortfarande be Sekundanten att spara. Ett bekräftat kvittos revision är sha256 för den sparade filen. Vid UNSUPPORTED_FORMAT sparades inte filen; filen kan sparas oförändrad utan att tolkas som application/octet-stream med ett nytt operationId. Vid okänt utfall: kontrollera operationId eller upprepa samma anrop oförändrat. Vid BUSY med reason.code UNRESOLVED_OPERATION: visa personTexts på personens språk; nya importer väntar tills den tidigare importen är klar, i högst sju dagar. Ett nytt namn häver inte väntan. Vid UNRESOLVED_OPERATION: sluta upprepa och fråga personen med den fasta frågan i personTexts på personens språk. Efter NOT_FOUND: spara igen bara efter ett nytt beslut och med ett nytt operationId." + ' ' + wordImportNotice.sv + ' / ' + wordImportNotice.en,
      inputSchema: materialAddToolInput,
      annotations: { ...annotations, readOnlyHint: false },
    }, async request => {
      const reply = await imports.add(request);
      const receipt = reply.receipt as { outcome?: string; name?: string } | undefined;
      return result(receipt?.outcome === 'confirmed' ? withSavedText(reply, receipt.name) : reply);
    });
  }
  if (imports || creations || notes) server.registerTool("operation_lookup_sek", {
    description: notes
      ? "Kontrollera en tidigare sparning, ändring av en sparad text, materialimport eller anteckning med enbart operationId. / Check a saved text, an edit, a material import or a note by operationId alone. Ett okänt utfall är inte en bekräftad sparning. Inget textinnehåll returneras. Uppslag av anteckningar kan slutföra en avbruten sparning och ta bort dess tillfälliga fil, utan att ändra någon studiefil. / Notes lookup may finish an interrupted save and tidy its temporary file, changing no study file."
      : "Kontrollera en tidigare sparning, ändring av en sparad text eller materialimport med enbart operationId. / Check a saved text, an edit or a material import by operationId alone. Ett okänt utfall är inte en bekräftad sparning. Inget textinnehåll returneras och inga sparningsposter ändras.",
    inputSchema: operationLookupToolInput, annotations: notes ? { ...annotations, readOnlyHint: false } : annotations,
  }, async request => result(await operationLookup(request, instance, creations, imports, notes)));
  // Values are validated by the read surface so malformed calls receive the family's refusal envelope.
  const treePresentation = (reply: WorkspaceTreePage, request: unknown) => carryResolvedRead(reply, { ...reply,
    actions: reply.nextCursor ? [listingContinuationAction(request, reply.nextCursor, box)] : [],
    entries: reply.entries.map(entry => ({ ...entry, ...(box ? { label: entry.name } : {}), internal: false,
      actions: [entry.kind === 'file' ? fileOpenAction(entry.ref, box) : folderOpenAction(entry.ref, box)] })) });
  server.registerTool("workspace_tree_sek", {
    description: "Show folders and files in the connected study folder. Use only folder references returned by Sekundanten as under. The scope value is \"scope:workspace\", also the default when scope is omitted. Optional arguments: under chooses a folder, depth limits how far to look, limit sets the page size and cursor continues the list. Internal service files are not shown.",
    inputSchema: box ? boxWorkspaceTreeToolInput : workspaceTreeToolInput, annotations,
  }, async request => {
    // The box's pair binds navigation placement only. The issued under target
    // still goes through the native reader's unchanged strict validation.
    const nativeRequest = box ? Object.fromEntries(Object.entries(request).filter(([key]) => key !== 'scopeRef' && key !== 'componentId')) : request;
    const reply = await reads.tree(nativeRequest, page => JSON.stringify(withPersonView(treePresentation(page, request))).length);
    return result(!reply.ok || !('entries' in reply) ? reply : treePresentation(reply, request));
  });
  const fileDefinition = {
    description: "Open one listed file using the reference issued for it by Sekundanten. Returns text or encoded file content. Optional range is {offset,length} in bytes; a whole read or one range is at most 1 MiB.",
    inputSchema: workspaceFileToolInput, annotations,
  };
  const readFile = async (request: unknown) => {
    const reply = await reads.read(request);
    if (launch.route !== 'shell' || !reply.ok) return result(reply);
    const unavailable = notes ? await notes.document(reply) : undefined;
    if (!reply.revision) return result(carryResolvedRead(reply, { ...reply, ...unavailable }));
    const text = reply.encoding === 'utf-8' && !reply.inert;
    const markdown = text && reply.mediaType === 'text/markdown' && reply.range === null;
    const body = markdown ? markdownBody(reply.content) : undefined;
    const properties = text ? undefined : [
      { label: filePropertyLabels.name, value: reply.path.split('/').at(-1)! },
      { label: filePropertyLabels.type, value: reply.mediaType },
      { label: filePropertyLabels.size, value: reply.size, type: 'number' },
    ];
    const view = markdown ? markdownView('/content', body === undefined ? undefined : '/body')
      : text ? textView('/content') : binaryView('/properties');
    const documentAction = notes && box && !unavailable ? notes.documentAction({ workspaceRef: reply.workspace!.ref,
      ref: reply.ref, revision: reply.revision, range: reply.range }) : undefined;
    const dispositions = notes ? await notes.documentDisposition(reply) : [];
    const noticeView = unavailable?.personView ?? reply.personView;
    return result(carryResolvedRead(reply, { ...reply, ...unavailable, format: markdown ? 'markdown' : text ? 'text' : reply.mediaType,
      ...(body === undefined ? {} : { body }), ...(properties === undefined ? {} : { properties }),
      ...(documentAction || dispositions.length ? { actions: [...(documentAction ? [documentAction] : []), ...dispositions] } : {}),
      personView: { ...view, ...(noticeView ?? {}),
        initialView: 'document', document: { ...view.document, ...(documentAction ? { handOff: { action: 'ai-request.add', textInput: 'text' } } : {}) } } }));
  };
  server.registerTool("file_read_sek", fileDefinition, readFile);
  // Keep the former native name served, with identical behaviour, for one version.
  server.registerTool("workspace_file_sek", fileDefinition, readFile);
}
