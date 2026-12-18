#!/usr/bin/env node
import { UsageStore, cleanUpLegacyUsage, type UsageEnd } from './usage-log.js';
import { buildIdentity } from './build-identity.js';
import { openUsageLog } from './vendor/usage-log/src/usage-log.js';
import { usageLogSettings, boxUsageLogSettings } from './usage-log-settings.js';
import { hasUsageControlAccess, type UsageLogConnection } from './usage-observer.js';
import { serviceConfiguration, readOnlyConfiguration, boxShapeConfiguration, boxUsageConfiguration } from './service-config.js';
import { bindBoxUsageLocation } from './box-usage-location.js';
import { BoxUsageRecovery } from './box-usage-recovery.js';
import { canonical, nativePath, unsupportedDrive } from './platform.js';
import { driveUnsupported } from './person-texts.js';
import { randomUUID } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { isAbsolute, resolve, join } from "node:path";
import { parseArgs } from "node:util";
import { StdioTransport } from "./stdio-transport.js";
import { pinSelectedSource } from "./selected-source.js";
import { loadCatalogue, type ExperimentProfile } from "./catalogue.js";
import { Diagnostics, pruneExpiredDiagnostics } from "./diagnostics.js";
import { validateDiagnosticDirectory } from "./diagnostic-directory.js";
import { missingObservedRoots } from './notes-texts.js';
import { DeliveryError, failTexts } from "./errors.js";
import { Workspace, canonicalWorkspaceDirectory } from "./workspace.js";
import { WorkspaceInit, stateDirectory } from "./init-workspace.js";
import { ContextInit } from "./init-context.js";
import { CourseInit } from "./init-course.js";
import { createServer } from "./server.js";
import { OwnWorkStore, type Actor } from "./own-work-store.js";
import { createOwnWorkServer } from "./own-work-server.js";
import { OwnWorkError } from "./own-work-document.js";
import { initialiseNodeLock } from './node-lock.js';
import { defaultUsageParent, validateUsageLocation } from './usage-location.js';
import { configureWriterLock } from './writer-lock.js';
import { credentialRequired, validateShellCredential, shellCredentialRefusal, boxCredentialRefusal, callerBinding, type ConsumerRoute, type ConnectionMode } from './launch-route.js';

/** EOF ends the host session, including outstanding confirmation requests. */
async function connectStdio(server: { connect(transport: StdioTransport): Promise<void>; close(): Promise<void> }, usage?: UsageLogConnection, maintainUsage?: () => Promise<void>) {
  let ending = false;
  let maintenance: Promise<void> = Promise.resolve();
  let completeStartup: () => void = () => {};
  const startup = new Promise<void>(resolve => { completeStartup = resolve; });
  const end = (reason: UsageEnd, code = 0) => {
    if (ending) return; ending = true;
    if (usage) usage.endReason = reason;
    void startup.then(async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try { await Promise.race([maintenance, new Promise<void>(resolve => { timer = setTimeout(resolve, 1000); })]); }
      finally { if (timer) clearTimeout(timer); }
      const shutdownStarted = performance.now();
      try { await server.close(); }
      finally { await usage?.log.shutdown(Math.max(0, 2000 - (performance.now() - shutdownStarted))); }
    }).catch(() => undefined).finally(() => process.exit(code));
  };
  const eof = () => end('closed');
  process.stdin.once('end', eof);
  process.once('SIGINT', () => end('stopped', 130));
  process.once('SIGTERM', () => end('stopped', 143));
  process.once('SIGHUP', () => end('stopped', 129));
  if (usage) {
    process.stdin.once('error', () => end('lost', 1));
    process.stdout.once('error', () => end('lost', 1));
  }
  try {
    await server.connect(new StdioTransport());
    maintenance = maintainUsage?.() ?? Promise.resolve();
    completeStartup();
    await maintenance;
  } catch (error) { process.stdin.off('end', eof); throw error; }
  finally { completeStartup(); }
}

try {
  await initialiseNodeLock();
  const { values, tokens } = parseArgs({
    tokens: true,
    options: {
      "developer-mode": { type: "string" }, "read-only": { type: "string" }, bundle: { type: "string" }, "log-dir": { type: "string" },
      experiment: { type: "string" }, source: { type: "string" },
      "source-origin": { type: "string" }, "workspace-parent": { type: "string" },
      mode: { type: "string", default: "local" },
      "box-workspace": { type: "string" },
      "box-shape": { type: "string" },
      "service-mode": { type: "string" }, "usage-log-dir": { type: "string" },
      "client-label": { type: "string" },
      route: { type: "string", default: "client" },
      "connection-mode": { type: "string", default: "local-stdio" },
      "add-hash-limit": { type: "string" },
      "writer-lock": { type: "string", default: "auto" },
      workspace: { type: "string" }, "own-work-actor": { type: "string" }, "own-work-test-fault": { type: "string" },
    },
    strict: true,
  });
  for (const name of ['service-mode', 'usage-log-dir'])
    if (tokens.filter(token => token.kind === 'option' && token.name === name).length > 1) throw new OwnWorkError('INCOMPATIBLE_OPTIONS');
  const boxUsage = boxUsageConfiguration({ mode: values.mode!, serviceMode: values['service-mode'],
    usageDirectory: values['usage-log-dir'], developerMode: values['developer-mode'] });
  if (boxUsage) try {
    // Provisioned state must predate the connection; workspace configuration
    // must not silently create its substitute before we bind the allocation.
    const state = stateDirectory();
    await canonical(state);
    if (!(await lstat(state)).isDirectory()) throw Error();
  } catch { throw new OwnWorkError('INCOMPATIBLE_OPTIONS'); }
  if (!['auto', 'node-only'].includes(values['writer-lock']!)) throw new OwnWorkError('INCOMPATIBLE_OPTIONS');
  configureWriterLock(values['writer-lock'] as 'auto' | 'node-only');
  // Package options have the same meaning for a direct launch from any working folder.
  const packageRoot = fileURLToPath(new URL('..', import.meta.url));
  for (const option of ['bundle', 'log-dir', 'source', 'workspace-parent', 'workspace', 'box-workspace'] as const)
    if (values[option] === '') throw new OwnWorkError('INCOMPATIBLE_OPTIONS');
  const clientLabel = values['client-label'];
  if (!['client', 'shell'].includes(values.route!) || !['local-stdio', 'bridged'].includes(values['connection-mode']!))
    throw new OwnWorkError('INCOMPATIBLE_OPTIONS');
  const route = values.route as ConsumerRoute, connectionMode = values['connection-mode'] as ConnectionMode;
  if (!['local', 'box'].includes(values.mode!)) throw new DeliveryError('INVALID_MODE', 'Choose local or box mode.');
  const boxShape = boxShapeConfiguration(values['box-shape'], values.mode!);
  if (values['box-workspace'] !== undefined && values.mode !== 'box') throw new OwnWorkError('INCOMPATIBLE_OPTIONS');
  const boxRoot = values['box-workspace'] === undefined ? undefined : await canonicalWorkspaceDirectory(values['box-workspace']);
  const readOnly = readOnlyConfiguration(values['read-only']);
  if (readOnly && (route !== 'shell' || values.mode !== 'local' || values.workspace !== undefined || values.experiment !== undefined || values['developer-mode'] === 'true'))
    throw new OwnWorkError('INCOMPATIBLE_OPTIONS');
  const binding = callerBinding(route, values.mode as 'local' | 'box', clientLabel);
  const needsCredential = credentialRequired(route, values.mode as 'local' | 'box');
  const credentialRoots = needsCredential
    ? [values.workspace, values['workspace-parent'], boxRoot, stateDirectory()].filter((root): root is string => root !== undefined) : [];
  const checkCredential = needsCredential ? await validateShellCredential(packageRoot, credentialRoots, process.env, values.mode === 'box') : undefined;
  if (values.bundle !== undefined) values.bundle = resolve(packageRoot, values.bundle);
  if (values['log-dir'] !== undefined) values['log-dir'] = resolve(packageRoot, values['log-dir']);
  if (process.platform === 'win32') for (const candidate of [values.workspace, values['workspace-parent']]) if (candidate !== undefined) nativePath(candidate);
  const configuration = boxUsage ?? serviceConfiguration(values['developer-mode']);
  const profile = values.experiment;
  if (configuration.serviceMode === 'developer' && profile !== undefined)
    throw new DeliveryError('DEVELOPER_MODE_EXPERIMENT', 'Developer mode cannot be combined with an experiment.');
  const addHashLimit = values['add-hash-limit'] === undefined ? undefined : Number(values['add-hash-limit']);
  if (addHashLimit !== undefined && (!/^(?:0|[1-9][0-9]*)$/.test(values['add-hash-limit']!) || !Number.isSafeInteger(addHashLimit) || addHashLimit < 0 || addHashLimit > 1048576))
    throw new OwnWorkError('INCOMPATIBLE_OPTIONS');
  const mode = values.mode as "local" | "box";
  if (mode === "box" && (profile !== undefined || values.workspace !== undefined || values.bundle === undefined))
    throw new DeliveryError("INCOMPATIBLE_OPTIONS", "Box mode requires a reviewed bundle and a provisioned workspace.");
  // Workspace mode serves the native own-work tools for a separately provisioned synthetic workspace. It is separate from
  // method delivery and from the experiment profiles, so it accepts none of their options, and its own options need it.
  const ownWork = values.workspace !== undefined;
  if (ownWork && (values.bundle !== undefined || profile !== undefined || values.source !== undefined || values["source-origin"] !== undefined || values["workspace-parent"] !== undefined))
    throw new OwnWorkError('INCOMPATIBLE_OPTIONS');
  if (!ownWork && (values['own-work-actor'] !== undefined || values['own-work-test-fault'] !== undefined)) throw new OwnWorkError('INCOMPATIBLE_OPTIONS');
  // Workspace authority belongs to a production launch with a reviewed bundle, or to the explicit text review experiment.
  if (values["workspace-parent"] !== undefined && profile !== "reviewing-and-reworking-text" && (profile !== undefined || values.bundle === undefined))
    throw new DeliveryError("INVALID_EXPERIMENT", "Workspace authority is available only with --bundle or the explicit text review experiment.");
  if (profile !== undefined) {
    if (values.bundle !== undefined || !values["log-dir"] ||
        !["making-content-intelligible", "reviewing-and-reworking-text"].includes(profile))
      throw new DeliveryError("INVALID_EXPERIMENT", "Choose a known experiment with an explicit private --log-dir and no --bundle.");
    if (profile === "making-content-intelligible" && (!values.source || !values["source-origin"]))
      throw new DeliveryError("INVALID_EXPERIMENT", "Making content intelligible requires --source and --source-origin.");
    if (profile === "reviewing-and-reworking-text") {
      if (values.source !== undefined || values["source-origin"] !== undefined)
        throw new DeliveryError("INVALID_EXPERIMENT", "Reviewing and reworking a text uses conversational material; source arguments are not accepted.");
    }
  }
  if (profile === undefined && (values.source !== undefined || values["source-origin"] !== undefined))
    throw new DeliveryError("EXPERIMENT_REQUIRED", "Selected content is available only through the explicit experiment profile.");
  if (!values.bundle && profile === undefined && !ownWork)
    throw new DeliveryError(
      "BUNDLE_REQUIRED",
      "Pass --bundle with a reviewed manifest, or run npm run demo for the software test fixture.",
    );
  const identity = await buildIdentity();
  if (ownWork) {
    // Workspace mode emits no application diagnostic records. The host may
    // capture stderr under its explicit log directory; no shared default is used.
    const actor = values['own-work-actor'] ?? 'observer';
    if (!['learner', 'observer', 'ai'].includes(actor)) throw new OwnWorkError('INVALID_ACTOR');
    const phase = values['own-work-test-fault'];
    if (phase && !['after_prepared', 'after_published', 'after_confirmed', 'after_refusal_recorded', 'after_refusal_renamed'].includes(phase)) throw new OwnWorkError('INVALID_TEST_FAULT');
    // The process stops at the named phase; after_refusal_renamed instead fails the step that follows it, the journal directory synchronisation.
    const store = await OwnWorkStore.connect(values.workspace!, phase ? current => { if (current !== phase) return; if (phase === 'after_refusal_renamed') throw new Error('TEST_FAULT'); process.exit(73); } : undefined, binding.caller);
    const server = createOwnWorkServer(identity, store, actor as Actor, checkCredential, readOnly);
    server.server.oninitialized = () => binding.initialise(server.server.getClientVersion()?.name);
    await connectStdio(server);
  } else {
    const catalogue = await loadCatalogue(
      profile
        ? fileURLToPath(new URL(profile === "reviewing-and-reworking-text"
            ? values["workspace-parent"] !== undefined ? "../workspace-init-experiment-manifest.json" : "../reviewing-text-experiment-manifest.json" : "../experiment-manifest.json", import.meta.url))
        : values.bundle!,
      profile ? profile as ExperimentProfile : "production",
    );
    // The operator-permitted root bounds every location; the layout itself is package data.
    let root = values["workspace-parent"];
    if (root !== undefined) {
      const onDisk = isAbsolute(root) && resolve(root) === root && (await lstat(root).catch(() => undefined))?.isDirectory()
        ? await realpath(root) : undefined;
      if (onDisk === undefined || onDisk.normalize("NFC") !== root.normalize("NFC"))
        throw new DeliveryError("WORKSPACE_INVALID", "Choose an existing canonical workspace parent without links.");
      root = onDisk;
    }
    const init = root !== undefined || mode === "box" || (profile === undefined && catalogue.discover().purpose === "learner-support")
      ? await WorkspaceInit.configure(fileURLToPath(new URL("..", import.meta.url)), root, identity.version, { mode, ...(boxRoot === undefined ? {} : { boxRoot }) }) : undefined;
    let workspace: NonNullable<Parameters<typeof createServer>[3]>['workspace'];
    let refreshCredential: (() => Promise<void>) | undefined = checkCredential;
    const knownRoots = async () => {
      if (boxRoot !== undefined) return [boxRoot];
      // Missing remembered roots remain forbidden storage destinations.
      const allowed = await init?.allowedRoot(), remembered = await init?.rememberedRoot(true);
      return [...(allowed ? [allowed] : []), ...(remembered ? [remembered] : []),
        ...(workspace?.check.boundPath ? [workspace.check.boundPath] : [])];
    };
    if (init) {
      const check = await Workspace.configure(boxRoot === undefined ? root : undefined, init.config.layout, location => init.describe(location), { readOnly: readOnly || boxRoot !== undefined });
      let previousPointer: string | undefined;
      const refreshOnce = async () => {
        if (boxRoot !== undefined) {
          check.setDriveUnsupported(false);
          await check.refreshAmendment();
          if (check.boundPath === undefined) {
            const described = await init.describe(boxRoot);
            if (described.code === 'DRIVE_UNSUPPORTED') throw new DeliveryError(described.code, driveUnsupported.sv);
            await check.bind(boxRoot, described.workspace ?? '');
          }
          return;
        }
        const pointer = await init.readPointer();
        check.setDriveUnsupported(!pointer.ok && pointer.code === "DRIVE_UNSUPPORTED");
        const state = JSON.stringify(pointer), changed = state !== previousPointer;
        previousPointer = state;
        if (!pointer.ok) {
          // A local choice survives an unchanged pointer refusal. A changed judgement still
          // discards the old binding, including when a pointer we followed disappears.
          if (mode === "box" || changed) check.unbind();
          return;
        }
        await check.refreshAmendment();
        // An unchanged OK pointer may name a workspace the basis refuses to bind.
        // Preserve an explicit local choice until the shared pointer state changes.
        if ((mode === "box" || changed) && pointer.location !== check.boundPath) {
          check.unbind();
          const described = await init.describe(pointer.location);
          if (described.code === "DRIVE_UNSUPPORTED") throw new DeliveryError(described.code, driveUnsupported.sv);
          await check.bind(pointer.location, described.workspace ?? "", true);
        }
      };
      let refreshing: Promise<void> | undefined;
      const refresh = (): Promise<void> => {
        // Share the whole refresh, including binding, so an older pointer read cannot
        // finish after a newer one and overwrite its state or binding.
        return refreshing ??= refreshOnce().catch(error => {
          if (!unsupportedDrive(error)) throw error;
          check.setDriveUnsupported(true);
          // Retry the pointer and binding next time, even if the saved pointer has not changed.
          previousPointer = undefined;
        }).finally(() => { refreshing = undefined; });
      };
      // Min riktning and courses belong to the reviewed production bundle; experiment profiles keep their own surface.
      const packageRoot = fileURLToPath(new URL("..", import.meta.url));
      const steps = profile === undefined ? {
        context: await ContextInit.configure(packageRoot, init.config, catalogue.releaseIdentity),
        ...(mode === "local" ? { courses: await CourseInit.configure(packageRoot, init.config) } : {}),
      } : {};
      if (checkCredential) refreshCredential = async () => checkCredential(await knownRoots());
      const trustedRefresh = async () => {
        await refreshCredential?.();
        await refresh();
      };
      // Runtime refresh callers are tool handlers behind the credential dispatch guard.
      workspace = { init, check, refresh, ...steps };
      try { await trustedRefresh(); }
      catch (error) {
        // This root check still precedes MCP, even though it uses the session checker.
        if (error instanceof DeliveryError && error.code === 'SHELL_CREDENTIAL_INVALID') {
          const texts = mode === 'box' ? boxCredentialRefusal : shellCredentialRefusal;
          failTexts(error.code, texts);
        }
        throw error;
      }
    }
    const selectedSource = profile === "making-content-intelligible"
      ? await pinSelectedSource(values.source!, values["source-origin"]!)
      : undefined;
    if (values['log-dir'] === undefined && (route !== 'client' || mode !== 'local' || connectionMode !== 'local-stdio'))
      throw new DeliveryError('DIAGNOSTICS_REQUIRED', 'Ange --log-dir för den här anslutningen.\nSupply --log-dir for this connection.');
    const logDirectory = values['log-dir'] ?? join(stateDirectory(), 'logs');
    const processLogDirectory = values['log-dir'] ?? join(logDirectory, randomUUID());
    const deferDiagnostics = values['log-dir'] === undefined && profile === undefined && route === 'client' && mode === 'local' && connectionMode === 'local-stdio';
    const missingChoice = async () => mode === 'local' && !!init && await init.missingRecordedWorkspace(false);
    // C44 §2 per the PS ruling of 2026-12-09. Known paths alone do not
    // establish a current observation: inspect the recorded marker/reservation.
    const observedRoots = async () => mode === 'local' && init && await init.hasRecordedWorkspaceChoice()
      ? init.observedWorkspaceRoots() : knownRoots();
    const canRecordDiagnostics = async () => !await missingChoice() &&
      (!deferDiagnostics || !!init && await init.hasRecordedWorkspaceChoice()) && await observedRoots() !== undefined;
    let diagnosticsPruned = false;
    let diagnostics: Diagnostics;
    const checkDiagnostics = async (atStart = false) => {
      const observed = atStart ? await observedRoots().catch(() => undefined) : await observedRoots();
      if (!observed) {
        if (atStart) return; // A lost observation disables logging, while MCP still starts.
        failTexts('DIAGNOSTICS_LOCATION_INVALID', missingObservedRoots);
      }
      await validateDiagnosticDirectory(processLogDirectory, packageRoot, [...(root ? [root] : []), ...observed, ...await knownRoots()]);
      if (!diagnosticsPruned) {
        diagnosticsPruned = true;
        void pruneExpiredDiagnostics(logDirectory, diagnostics.path, values['log-dir'] === undefined);
      }
    };
    diagnostics = new Diagnostics(processLogDirectory, process.platform, () => checkDiagnostics(), canRecordDiagnostics);
    let diagnosticsReady = false;
    try { diagnosticsReady = await canRecordDiagnostics(); }
    catch { /* Unavailable choice evidence defers diagnostics without refusing the service. */ }
    if (diagnosticsReady) await checkDiagnostics(true);
    const knownUsageRoots = await knownRoots();
    const windowsDefaultUsage = process.platform === 'win32' && values['log-dir'] === undefined;
    const usageParent = values['log-dir'] === undefined ? defaultUsageParent(stateDirectory()) : logDirectory;
    const usageDirectory = windowsDefaultUsage && usageParent ? join(usageParent, randomUUID()) : processLogDirectory;
    const checkUsage = async () => {
      if (await missingChoice()) throw Error('Recorded workspace missing');
      if (!usageParent) throw Error('Usage location unavailable');
      await validateUsageLocation(usageParent); await validateUsageLocation(usageDirectory);
      await validateDiagnosticDirectory(usageDirectory, packageRoot, await knownRoots());
      await validateDiagnosticDirectory(usageParent, packageRoot, await knownRoots());
    };
    const usageReady = async () => !await missingChoice() && mode === 'local' && init !== undefined && profile === undefined && await init.hasRecordedWorkspaceChoice();
    const boxLocation = boxUsage ? await bindBoxUsageLocation({ usageDirectory: boxUsage.usageDirectory,
      stateDirectory: stateDirectory(), diagnostics: logDirectory, packageRoot,
      roots: async () => {
        const bound = await workspace?.check.readBinding();
        if (!bound || !init) return undefined;
        // Inspect the completion marker and reservation afresh, including a
        // degraded installation whose ordinary content remains readable.
        const described = await init.describe(bound.path);
        if (described.legacy || described.workspace !== bound.ref ||
            !(described.ok || described.code === 'PARTIAL' && described.step === 'installed')) return undefined;
        return [...await knownRoots(), bound.path];
      },
    }) : undefined;
    const recovery = boxLocation ? new BoxUsageRecovery(stateDirectory(), boxLocation.verify) : undefined;
    const boxSettings = boxUsage && boxLocation && recovery ? boxUsageLogSettings({ version: identity.version,
      stateDirectory: stateDirectory(), logDirectory: boxUsage.usageDirectory, serviceMode: boxUsage.serviceMode,
      check: boxLocation.check, permission: () => recovery.permission() }) : undefined;
    const boxLog = boxSettings ? await openUsageLog(boxSettings) : undefined;
    const usageLog: UsageLogConnection | undefined = boxLog && recovery ? {
      log: boxLog, endReason: 'unknown', ready: async () => {
        await boxLocation!.verify(); return workspace?.check.boundPath !== undefined;
      }, box: { setup: boxSettings!.texts.boxSetup, recovery,
        beforeCall: () => recovery.beforeCall(usageLog!.session ??= boxLog.session(route, 'unknown')) },
    } : mode === 'local' && !readOnly && init && profile === undefined
      ? { log: await openUsageLog(usageLogSettings({ version: identity.version, stateDirectory: stateDirectory(),
        ...(values['log-dir'] !== undefined ? { logDirectory: values['log-dir'] } : {}), developerMode: values['developer-mode'], mode,
        check: async folder => {
          if (!hasUsageControlAccess() && await missingChoice()) throw Error('Recorded workspace missing');
          const missingAncestor = hasUsageControlAccess() ? await init.missingWorkspaceAncestor() : undefined;
          await validateUsageLocation(folder);
          await validateDiagnosticDirectory(folder, packageRoot, [...await knownRoots(), ...(missingAncestor ? [missingAncestor] : [])]);
        } })), ready: usageReady, endReason: 'unknown' } : undefined;
    const server = createServer(catalogue, diagnostics, identity, profile
      ? { ...configuration, readOnly, clientLabel, route, connectionMode, ...(refreshCredential ? { checkCredential: refreshCredential } : {}), profile: profile as ExperimentProfile, ...(selectedSource ? { selectedSource } : {}), ...(workspace ? { workspace } : {}) }
      : { ...configuration, ...(mode === 'box' ? { boxShape } : {}), readOnly, clientLabel, route, connectionMode, ...(refreshCredential ? { checkCredential: refreshCredential } : {}), ...(workspace ? { workspace, addHashLimit } : {}) }, usageLog);
    await connectStdio(server, usageLog, async () => {
      if (recovery && boxLog) {
        const recoverySession = boxLog.session(route, 'unknown');
        // This helper is not a client connection. Pin readiness false so even
        // overlapping client activity cannot give its close synthetic rows.
        await recoverySession.admit(false);
        try { await recovery.beforeCall(recoverySession); }
        finally { await recoverySession.close('unknown'); }
      }
      if (await missingChoice()) return;
      await usageLog?.log.maintain(await usageReady().catch(() => false));
      // Expiry applies even in ordinary mode. A missing parent remains absent, and a
      // durable refusal retries removal of all usage, independently of developer mode.
      // Any supplied --log-dir skips retirement, including the old parent or a
      // child of it. Other processes' supplied directories cannot be detected.
      if (windowsDefaultUsage && usageParent && init && profile === undefined) try {
        await checkUsage();
        await new UsageStore(logDirectory, logDirectory,
          () => validateDiagnosticDirectory(logDirectory, packageRoot, knownUsageRoots)).retire();
      } catch { /* Usage-only relocation cleanup is best effort; diagnostics and pointers stay. */ }
      await cleanUpLegacyUsage({ parent: usageParent, directory: usageDirectory,
        ...(mode === 'box' ? { boxStateDirectory: stateDirectory() } : {}) },
        async folder => {
          if (await missingChoice()) throw Error('Recorded workspace missing');
          await validateDiagnosticDirectory(folder, packageRoot, await knownRoots());
        });
    });
  }
} catch (error) {
  const message =
    error instanceof OwnWorkError
      ? error.code
      : error instanceof DeliveryError
      ? `${error.code}: ${error.message}`
      : "START_FAILED: Check the build, command options and bundle.";
  process.stderr.write(message + "\n");
  process.exitCode = 1;
}
