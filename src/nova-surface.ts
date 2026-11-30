import { usageChoiceInput, type BoxUsage } from './usage-box.js';
import type { UsageSession } from './usage-log.js';
import { usageSummary, boxReadingSummary, usageChoiceDescriptions } from './person-texts.js';
import { inboxComponent } from './workspace-components.js';
import { emptyToolInput, materialAddToolInput } from './tool-inputs.js';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { hasVisiblePublicationPair } from './publication-pair.js';
import { coursePath, courseFolderPath } from './course-location.js';
import { boxConnectionNotice, refusalTexts, personLanguage, olderStudyFolder, olderStudyFolderLoggingNotice, olderStudyFolderDataLocationText, wordImportNotice } from './person-texts.js';
import type { Caller } from './workspace-logs.js';
import type { ServiceMode } from './service-config.js';
import { firstSentenceView, markdownBody, markdownView, withPersonView, withSavedText } from './person-view.js';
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
import { WorkspaceRead, workspaceReadRef, type WorkspaceTreePage } from "./workspace-read.js";
import { workspaceContractVersion, workspaceExtension } from "./workspace-contract.js";
import { samePath, supportedIdentity, unsupportedDrive } from "./platform.js";
import { invalidLineEndings, editConflict, editNotSaved, saveOutcomeUnknown, duplicateIdentity, releaseMismatch, driveUnsupported, gateNotRunning, workspaceReadTexts, workspaceFolderEmpty, confirmationTimeout, confirmationCancelled, workspaceNotSetUp } from "./person-texts.js";
import { fail } from "./errors.js";
import { serviceIntroduction, workspaceListing, componentStateLabels, readActions, methodReadAction, workspaceOperations, ownWorkCreateAction, courseFolderCreateAction, componentListingAction, fileOpenAction, folderOpenAction, listingContinuationAction, methodScopeOperations, materialAddOperations, workspaceTreeToolInput, workspaceFileToolInput } from './shell-declarations.js';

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
  launch: { boxUsage?: BoxUsage; usage?: UsageSession; serviceMode?: ServiceMode; route: ConsumerRoute; connectionMode: ConnectionMode; caller?: Caller; prepareMaterialRead?: (binding: { path: string; ref: string }, folder: string) => Promise<void> } = { route: 'client', connectionMode: 'local-stdio' }) {
  const serviceMode = launch.serviceMode ?? 'ordinary';
  const personActions = offersPersonActions(launch.route, launch.connectionMode);
  const earlierOwn = (workspace.init.config.layout.components as { kind?: string; folder?: string }[]).find(component => component.kind === 'own')?.folder;
  const prepareRead = launch.prepareMaterialRead;
  const readRevisions = new WeakMap<object, string | undefined>();
  const reads = new WorkspaceRead(instance, async () => {
    await workspace.refresh?.();
    const binding = await workspace.check.readBinding();
    if (binding) readRevisions.set(binding, workspace.check.bindingRevision);
    return binding;
  }, { hashLimit: additions?.hashLimit ?? 1048576,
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
  const imports = additions && new MaterialAdd({ ...(launch.caller ? { caller: launch.caller } : {}), instance, under: workspaceReadRef(additions.folder), store: additions.store, reads,
    lookupStore: additions.lookupStore ?? additions.store,
    lookupFolders: [additions.folder, ...earlierOwn === undefined ? [] : [earlierOwn]], workspaceRef: async () => {
    await workspace.refresh?.();
    const checked = await workspace.check.check();
    if (checked.code === "DRIVE_UNSUPPORTED") fail(checked.code, checked.message);
    return checked.ref;
  } });
  const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  const result = (supplied: Record<string, unknown>) => {
    const reply = withPersonView(supplied);
    return { ...(reply.ok === false ? { isError: true } : {}), structuredContent: reply,
      content: [{ type: "text" as const, text: JSON.stringify(reply) }] };
  };
  if (workspace.init.config.mode === 'box' && launch.route === 'shell' && launch.boxUsage && launch.usage) {
    for (const stop of [false, true]) server.registerTool(stop ? 'usage_logging_stop_sek' : 'usage_notice_acknowledge_sek', {
      description: stop ? usageChoiceDescriptions.stop : usageChoiceDescriptions.notice,
      inputSchema: usageChoiceInput, annotations: { ...annotations, readOnlyHint: false },
    }, async input => {
      const chosen = await launch.boxUsage!.choose(stop, input, launch.usage!.store);
      return result({ ok: chosen.ok, ...(chosen.code ? { code: chosen.code } : {}),
        message: chosen.words[personLanguage(workspace.init.config.personLanguage)], personTexts: chosen.words });
    });
  }
  if (workspace.init.config.mode === "box" || launch.route === "shell") server.registerTool("describe_workspace_sek", {
    description: "Show the connected study folder, its parts and what Sekundanten can do. Changes nothing. Replies use references issued by Sekundanten and contain no full file or folder paths. Before setup, the workspace reference is null; set-up actions require the local-stdio client route.",
    inputSchema: emptyToolInput, annotations,
  }, async () => {
    try {
      await workspace.refresh?.();
      const checked = await workspace.check.check();
      const older = checked.saveRecords === 'older';
      const destination = additions && ownWorkDestination(checked, additions.folder);
      const addsAvailable = !older && !!imports && destination?.ok === true;
      const savesAvailable = !older && production && earlierOwn !== undefined && ownWorkDestination(checked, earlierOwn).ok;
      const lookupAvailable = (!!imports || !!creations) && (addsAvailable || savesAvailable);
      const box = workspace.init.config.mode === "box";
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
        addTarget: workspaceReadRef(inbox), addScopes: [] }] : [])];
      const state = (folder: string) => {
        const entries = parts.filter(part => part.path === folder || part.path.startsWith(folder + "/"));
        if (!entries.length || entries.some(part => part.status === "unavailable")) return "unknown";
        if (entries.find(part => part.path === folder)?.status === "missing") return "missing";
        return entries.some(part => part.status === "missing") ? "incomplete" : "present";
      };
      const folderPresentation = (folder: string, actions: object[] = []) => { const folderState = state(folder);
        const canList = checked.binding !== 'unbound' && parts.some(part => part.kind === 'folder' && part.path === folder && part.status === 'present');
        return { ...(!box ? { actions: [...actions, ...(canList ? [componentListingAction(workspaceReadRef(folder))] : [])] } : {}), state: folderState, stateLabel: componentStateLabels[folderState], links: [{ rel: 'folder', ref: workspaceReadRef(folder) }] }; };
      const navigationItems = [...components, ...(context ? [context.component] : []), ...methodComponents]
        .filter((component): component is { id: string; label: string; scope?: { ref: string } } => !!component && typeof component === 'object'
          && typeof (component as { id?: unknown }).id === 'string' && typeof (component as { label?: unknown }).label === 'string')
        .map(component => ({ id: `${component.scope?.ref ?? 'scope:workspace'}/${component.id}`, label: component.label,
          scopeRef: component.scope?.ref ?? 'scope:workspace', componentId: component.id }));
      const usageStatus = await launch.boxUsage?.status();
      const usageActions = launch.route === 'shell' ? await launch.boxUsage?.actions() ?? [] : [];
      return result({ ...(checked.code === 'DRIVE_UNSUPPORTED' || checked.binding === 'bound-degraded'
        ? { ok: false, code: checked.code ?? checked.completion?.code ?? 'NOT_INITIALISED', effect: 'none',
          message: checked.code === 'DRIVE_UNSUPPORTED' ? checked.message : {
            sv: 'Den anslutna mappen har ändrats. Ingen ändring utfördes i det här anropet.',
            en: 'The connected folder has changed. This request made no change.',
          }[personLanguage(workspace.init.config.personLanguage)] } : { ok: true }), service: "sek", version: identity.version, extension: workspaceExtension, contractVersion: workspaceContractVersion,
        instance, notice: versionNotice(workspace.init.config.personLanguage, box || launch.route === 'shell'), workspace: checked.binding === "unbound" ? null : checked.ref ?? null,
        actor: "learner", purpose: "learner-support", objectKinds: ["file", "folder", "own-work"],
        declareAmendment: '0.0.19', serviceMode, mode: workspace.init.config.mode, readOnly: box, cleanupAmendment: "0.0.14",
        ...(box && checked.code !== 'DRIVE_UNSUPPORTED' ? { message: boxConnectionNotice[personLanguage(workspace.init.config.personLanguage)] } : {}),
        ...serviceIntroduction,
        ...(older ? { description: olderStudyFolder, summary: olderStudyFolder, loggingNotice: olderStudyFolderLoggingNotice,
          dataLocationText: olderStudyFolderDataLocationText } : {}),
        personView: firstSentenceView(older ? '/personTexts/olderStudyFolder' : checked.binding === 'unbound' ? '/personTexts/workspaceNotSetUp' : '/description'),
        // Exact locations only: concurrent copies currently have no enforced aggregate size or age bound.
        ...(production && !box && !older && checked.binding !== 'unbound' && checked.code !== 'DRIVE_UNSUPPORTED' ? {
          callLog: { base: 'workspace', files: ['_system/logs/calls.jsonl', '_system/logs/calls.1.jsonl'] },
        } : {}),
        ...(launch.route === 'shell' || box ? { authenticationText: {
          sv: 'Sekundanten har inte kontrollerat vem du är. Anslutningen ger dig ingen särskild roll i Sekundanten.',
          en: 'Sekundanten has not verified who you are. This connection gives you no special role in Sekundanten.',
        } } : {}),
        ...(checked.binding === 'unbound' && !personActions ? { message: workspaceNotSetUp.sv } : {}), ...(box ? {
          description: { sv: 'Denna anslutning läser filer i den valda arbetsytan.', en: 'This connection reads files in the selected workspace.' },
          summary: boxReadingSummary,
        } : {}), ...(serviceMode === 'developer' && (!box || launch.route === 'shell') && usageStatus !== 'refused' && usageStatus !== 'unavailable' ? { summary: usageSummary(box
          ? boxReadingSummary
          : older ? olderStudyFolder : serviceIntroduction.summary, box) } : {}), gate: { running: false }, personLanguage: workspace.init.config.personLanguage ?? null,
        navigation: { items: navigationItems, order: null }, catalogue: { complete: true, nextCursor: null },
        actions: [...readActions, ...usageActions, ...(methods ? [methodReadAction(methods.releaseIdentity)] : []), ...(savesAvailable ? [ownWorkCreateAction, courseFolderCreateAction] : [])],
        language: personLanguage(workspace.init.config.personLanguage), personTexts: { ...(older ? { olderStudyFolder } : {}), codes: { ...workspace.init.config.personTexts?.codes, ...refusalTexts, ...workspaceReadTexts, RELEASE_MISMATCH: releaseMismatch, CONFIRMATION_TIMEOUT: confirmationTimeout, CONFIRMATION_CANCELLED: confirmationCancelled, DUPLICATE_IDENTITY: duplicateIdentity, NOT_SAVED: editNotSaved, INVALID_LINE_ENDINGS: invalidLineEndings, CONFLICT: editConflict, UNRESOLVED_OPERATION: saveOutcomeUnknown }, gateNotRunning, workspaceNotSetUp, emptyFolder: workspaceFolderEmpty },
        capabilities: ["tree.list", "file.read", ...(addsAvailable ? ["material.add"] : []), ...(lookupAvailable ? ["lookup"] : [])], canonicalisation: "jcs", refs: "path-derived", route: launch.route, connectionMode: launch.connectionMode, hashLimit: reads.hashLimit,
        importedMedia: { extension: "accepted-media-type", opaque: "attachment", inert: ["text/html", "image/svg+xml", "application/xml"],
          inertRead: { mediaType: "text/plain", disposition: "attachment", inert: true } },
        importedFileMarking: { scan: "unscanned", source: "service-operation-records", surfaces: ["tree.list", "file.read"] },
        ...(imports ? { receiptRetention } : {}),
        scopes: [{ ref: "scope:workspace", kind: "workspace", listing: workspaceListing,
          ...(imports || creations ? { actions: [] } : {}), operations: workspaceOperations(production, box, lookupAvailable, personActions, { context: !older && !!workspace.context, course: !older && !!workspace.courses })
            .filter(operation => !older || !['upgrade_workspace_sek', 'own_work_create', 'own_work_commit', 'own_work_operation_recover', 'course_folder_create'].includes(operation.tool)) },
          ...(hasMethods ? [{ ref: "scope:methods", kind: "methods",
            operations: methodScopeOperations }] : [])],
        components: [...components.map(component => ({ ...component as object,
          ...folderPresentation((component as { folder: string }).folder),
          ...(addsAvailable && (component as { kind: string }).kind === "inbox" && (component as { folder: string }).folder === destination.folder ? { addTarget: workspaceReadRef(destination.folder), accepts, addLimit, createNames: "derived", addedFiles: { reader: "file_read_sek", nativeOwnWork: false, origin: "unknown" },
            operations: materialAddOperations } : {}) })), ...(context ? [{ ...context.component,
          ...folderPresentation(context.component.folder, older ? [] : context.component.actions),
          operations: older ? [] : context.component.actions ?? [],
          scope: { ref: "scope:workspace", kind: "workspace" }, presentation: ["tree"], completeness: context.completeness }] : []), ...methodComponents],
      });
    } catch (error) {
      if (!unsupportedDrive(error)) throw error;
      return result({ ok: false, code: 'DRIVE_UNSUPPORTED', message: driveUnsupported.sv, effect: 'none',
        service: 'sek', version: identity.version, extension: workspaceExtension, contractVersion: workspaceContractVersion, instance, serviceMode, declareAmendment: '0.0.19' });
    }
  });
  if (imports) {
    server.registerTool("material_add_sek", {
      description: "Lägg till en fil i Osorterat efter beslut att spara den. När ingen filkontroll körs accepteras giltiga filer med scan: unscanned. Ange addTarget oförändrat som under, ett nytt operationId, name och mediaType. Filen får vara högst 1 MiB. content måste vara filens exakta byte kodade som strikt base64. Skriv aldrig av eller koda om en fil själv; om du inte har dess exakta byte från klienten, be personen lägga filen i Osorterat själv. Never retype or re-encode a file yourself; if you do not hold its exact bytes from the client, ask the person to put the file in Osorterat. Base64 remains available for clients that send exact bytes. En fil som du lägger dit själv får ingen rad i händelseloggen. Dina egna texter kan du fortfarande be Sekundanten att spara. Ett bekräftat kvittos revision är sha256 för den sparade filen. Vid UNSUPPORTED_FORMAT sparades inte filen; filen kan sparas oförändrad utan att tolkas som application/octet-stream med ett nytt operationId. Vid okänt utfall: kontrollera operationId eller upprepa samma anrop oförändrat. Vid BUSY med reason.code UNRESOLVED_OPERATION: visa personTexts på personens språk; nya importer väntar tills den tidigare importen är klar, i högst sju dagar. Ett nytt namn häver inte väntan. Vid UNRESOLVED_OPERATION: sluta upprepa och fråga personen med den fasta frågan i personTexts på personens språk. Efter NOT_FOUND: spara igen bara efter ett nytt beslut och med ett nytt operationId." + ' ' + wordImportNotice.sv + ' / ' + wordImportNotice.en,
      inputSchema: materialAddToolInput,
      annotations: { ...annotations, readOnlyHint: false },
    }, async request => {
      const reply = await imports.add(request);
      const receipt = reply.receipt as { outcome?: string; name?: string } | undefined;
      return result(receipt?.outcome === 'confirmed' ? withSavedText(reply, receipt.name) : reply);
    });
  }
  if (imports || creations) server.registerTool("operation_lookup_sek", {
    description: "Kontrollera en tidigare sparning, ändring av en sparad text eller materialimport med enbart operationId. / Check a saved text, an edit or a material import by operationId alone. Ett okänt utfall är inte en bekräftad sparning. Inget textinnehåll returneras och inga sparningsposter ändras.",
    inputSchema: operationLookupToolInput, annotations,
  }, async request => result(await operationLookup(request, instance, creations, imports)));
  // Values are validated by the read surface so malformed calls receive the family's refusal envelope.
  const treePresentation = (reply: WorkspaceTreePage, request: unknown) => carryResolvedRead(reply, { ...reply,
    actions: reply.nextCursor ? [listingContinuationAction(request, reply.nextCursor)] : [],
    entries: reply.entries.map(entry => ({ ...entry, internal: false,
      actions: [entry.kind === 'file' ? fileOpenAction(entry.ref) : folderOpenAction(entry.ref)] })) });
  server.registerTool("workspace_tree_sek", {
    description: "Show folders and files in the connected study folder. Use only folder references returned by Sekundanten as under. The scope value is \"scope:workspace\", also the default when scope is omitted. Optional arguments: under chooses a folder, depth limits how far to look, limit sets the page size and cursor continues the list. Internal service files are not shown.",
    inputSchema: workspaceTreeToolInput, annotations,
  }, async request => {
    const reply = await reads.tree(request, page => JSON.stringify(withPersonView(treePresentation(page, request))).length);
    return result(!reply.ok || !('entries' in reply) ? reply : treePresentation(reply, request));
  });
  const fileDefinition = {
    description: "Open one listed file using the reference issued for it by Sekundanten. Returns text or encoded file content. Optional range is {offset,length} in bytes; a whole read or one range is at most 1 MiB.",
    inputSchema: workspaceFileToolInput, annotations,
  };
  const readFile = async (request: unknown) => {
    const reply = await reads.read(request);
    const markdown = launch.route === 'shell' && reply.ok && reply.encoding === 'utf-8' && reply.mediaType === 'text/markdown' && reply.range === null;
    const body = markdown ? markdownBody(reply.content) : undefined;
    return result(markdown ? carryResolvedRead(reply, { ...reply, format: 'markdown', ...(body === undefined ? {} : { body }),
      personView: markdownView(body === undefined ? '/content' : '/body') }) : reply);
  };
  server.registerTool("file_read_sek", fileDefinition, readFile);
  // Keep the former native name served, with identical behaviour, for one version.
  server.registerTool("workspace_file_sek", fileDefinition, readFile);
}
