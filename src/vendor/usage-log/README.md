# Usage log

A shared usage-log mechanism for services that supply their own settings, tool registration and meaning. It records closed-list event facts, keeps a local source store, provides a replaceable export, and supports notice blocks and the three logging-choice actions. It sends nothing over a network and takes no workspace path, document content or file name as a call fact.

Read [the declaration](DECLARATION.md) and [the source](src/usage-log.ts). The implementation is one self-contained TypeScript file, with only `node:` imports and erasable syntax. Services compile it with their own TypeScript settings; its runtime APIs are available from Node 22.3. The tests use Node 24's type stripping. No runtime dependency or package installation is needed for this piece.

`usage-log-0.0.11`, dated 8 December 2026, runs the macOS capability probe inside the calling process. This permits use inside [an AI client's built-in Node host](../../knowledge/setup/built-in-node.md) without starting another Node; the host itself has not been tested here.

## Settings

Pass `UsageSettings` to `openUsageLog(settings)`. Keep the lists as fixed service codes, never values taken from a person's content or paths. The service supplies state and log locations outside its workspaces.

| Setting | Meaning |
| --- | --- |
| `serviceName` | Service name used when constructing notice texts; it is not a row field. |
| `serviceVersion` | Service version string, 1–64 characters from `A-Za-z0-9._+-`. |
| `enabled` | The service's developer-mode setting. |
| `explicit` | Whether the person or installer explicitly supplied that setting; Linux logging requires this. |
| `box` | Optional boolean, default false. Selects the box rules below; requires `explicit: true`, a supplied absolute local `logDirectory` and `texts.boxSetup`, otherwise `USAGE_SETTINGS_INVALID`. |
| `toolSuffix` | Lower-case ASCII letters and digits, used by the three control-tool name helpers. |
| `usageFolderName` | ASCII letters, digits and hyphens; the Windows default folder name. |
| `tools` | Non-empty closed list of ordinary tool names. |
| `writingTools` | Subset of `tools` whose call timestamps are minute-rounded. |
| `documentKinds` | Closed list of document-kind codes; may be empty. |
| `clients` | Closed list of client-kind codes; may be empty. |
| `outcomes` | Non-empty closed list of outcome codes. |
| `codes` | Non-empty closed list of result codes. |
| `fallbackCode` | A member of `codes` used for an unlisted result code. |
| `stateDirectory` | Absolute local service state folder, containing `usage-choice.json`, the box's `usage-notice.json`, their atomic-publication temporaries and the box state entries listed below. In a Linux box the normalised state path is at most 43 UTF-8 bytes (39 with the Linux backend injected on macOS), checked lexically by `checkUsageSettings`; otherwise `USAGE_SETTINGS_INVALID`. The Service resolves a shorter box state directory or carries no usage log there. |
| `logDirectory` | Optional absolute local resolved folder; the module uses its `usage-log` subfolder. |
| `sharing` | `'process-safe'` writes segments in the parent; `'per-process'` writes in its process UUID child. Both use the same parent lock. |
| `texts` | Exactly `start`, `reminder`, `boxReminder`, `stop` and `offByChoice`, or those five plus `boxSetup`, each non-blank `{ en, sv }`. `familyTexts(serviceName, settingName?)` returns all six; see [family texts](#family-texts). |
| `capacityBytes` | Positive safe integer; default 64 MiB for source segments. Passing the capacity refuses the append, without size eviction. See the [measured append costs and capacity recommendation](#append-cost-and-capacity). |
| `lockWaitMs` | Acquisition budget, default 5,000 ms; finite values from 50 to 10,000 ms. |
| `check(folder)` | Optional async service check which throws to refuse the store parent or, for a choice or notice mutation, the state folder. Repeated at guarded mutation boundaries. |
| `prepare(folder)` | Optional async setup under the parent lock, after the check and before store payload. Successful preparation is reused per process and parent identity. |
| `permission()` | Optional async hook: `'confirmed'`, `'pending'` or `'refused'`. Absent means confirmed. Pending or refused permission gives no logging and is not itself a stop. A thrown error is a failure outside a box and silent non-logging in a box. In a box, refused is the Service's record that this person is not to be logged; their own no is `stop_log`, not the hook. |
| `now()` | Optional clock returning epoch milliseconds, for tests; otherwise `Date.now`. |
| `testHooks` | Internal filesystem and platform test adapters. Services never pass it. |

All six lists reject duplicates and non-strings. Every list value must match the token pattern `[A-Za-z0-9._+-]{1,64}`, as must stored tool, outcome, result, client-kind and document-kind codes. `writingTools` may be empty. Invalid settings throw `UsageLogError` with the fixed code `USAGE_SETTINGS_INVALID`; the supplied box log directory is checked lexically here, without filesystem access. Filesystem and lock failures reach the logging gate when it first runs.

Outside a box, without `logDirectory`, the resolved folder is `<stateDirectory>/logs` on POSIX and `%LOCALAPPDATA%/<usageFolderName>` on Windows. A missing, relative or remote Windows default is refused. A box has no default log place. The parent is always `<resolved>/usage-log`, with ownership marker `.usage-log-store` containing exactly `{"format":1}`. Older files in the resolved folder are not imported, moved or removed.

Relative paths, symlinked path components, Windows device paths, UNC paths and Windows ancestors resolving to UNC are refused. On POSIX, every existing directory from the supplied log or state directory down to the usage folder must belong to the process user or root and must not be group-writable or world-writable without the sticky bit; the nearest creation ancestor follows the same rule, while the usage folder and its own children must belong to the process user and require private `0700` permissions, so a supplied `0755` directory is accepted before and after creation. Directories are created with mode `0700` and files with `0600`. The service's `check` adds its own location rules; the module does not know which folders the service treats as workspaces.

## Calling order

1. Open the log and optionally call `maintain(workspaceReady)` at start-up.
2. Create one session per connection, with route `'client'` or `'shell'` and its client-kind code.
3. Before each ordinary handler, await `session.admit(workspaceReady)`. On `stop`, return its reply and do not run the handler.
4. Run the handler once, then await `session.settle(call, edits, workspaceReady)` before returning its own reply. Pass readiness again: this may be the call that chose the workspace.
5. Append the blocks from admission and settle in the service's reply format. A `cannot-write` result adds the stop block to that reply; it does not replace or replay the handler's result.
6. Close the session at disconnection. At process shutdown, call `log.shutdown(budgetMs)`.

`openUsageLog` and `log.session` do no filesystem reads or writes. Ordinary preparation, choice loading, maintenance and close are gated by workspace readiness. `admit(false)` and `maintain(false)` do no filesystem work. Outside a box, a ready admission or settle prepares a store that has not already been prepared by ready maintenance; box preparation waits for the notice below. Preparation performs the checks, choice handling, lock and capability probe as needed. Explicit `export`, `status` and `removeAll` have their own boundaries and do not need a session or workspace.

This fabricated example assumes that `/srv/fabricated` already exists as a private directory owned by the process user. The import names the compiled vendored file.

```ts
import { familyTexts, openUsageLog } from './vendor/usage-log/src/usage-log.js';

const log = await openUsageLog({
  serviceName: 'Fabricated Service', serviceVersion: '1.0.0',
  enabled: true, explicit: true, toolSuffix: 'xx',
  usageFolderName: 'fabricated-service',
  tools: ['inspect'], writingTools: [], documentKinds: ['draft'],
  clients: ['fabricated-client'], outcomes: ['ok'], codes: ['OK'],
  fallbackCode: 'OK', stateDirectory: '/srv/fabricated/state',
  logDirectory: '/srv/fabricated/logs', sharing: 'process-safe',
  texts: familyTexts('Fabricated Service'),
});

let workspaceReady = false;
await log.maintain(workspaceReady);
const session = log.session('client', 'fabricated-client');

async function handleInspect(choosesWorkspace: boolean) {
  const admission = await session.admit(workspaceReady);
  if (admission.kind === 'stop') return admission.reply;

  // The fabricated handler runs once and may choose the workspace.
  workspaceReady ||= choosesWorkspace;
  const ownReply = {
    ok: true, body: 'Fabricated result', blocks: admission.blocks ?? [],
    ...(admission.action ? { action: admission.action } : {}),
  };
  const settled = await session.settle({
    tool: 'inspect', outcome: 'ok', code: 'OK',
    durationMs: 1, resultBytes: Buffer.byteLength(JSON.stringify(ownReply)),
  }, [], workspaceReady);
  return { ...ownReply, blocks: [...ownReply.blocks, ...settled.blocks] };
}

await handleInspect(true);
await session.close('closed');
await log.shutdown(2000);
```

The service derives the metrics and edit facts; it never passes the handler's reply body to the logger. An edit fact is `{ act: 'added' | 'changed' | 'moved' | 'deleted', documentKind }`. Call facts are `{ tool, outcome, code, durationMs, resultBytes }`. There is no tool registration or reply renderer in the module.

## Box operation

From `usage-log-0.0.10`, `box: true` selects the following implementation of LEAD-PS's readings of 7 December 2026, overrulable by the owner. Without it, the 0.0.9 behaviour, including the optional `permission` hook, is unchanged. The owner's set-up notice, no and reminder rules are recorded in [the logging page](../../knowledge/logging.md#the-usage-log-in-developer-mode); the mechanics and wording here are LEAD-PS's readings, not new owner decisions.

The gates are developer mode, the stored choice, the notice marker, the optional permission hook, then the store. Off by choice is silent even after a failed resume: no `offByChoice` block, action, reminder or further question. An absent marker or pending/refused/throwing hook also suppresses a retained store stop. A thrown hook is silent at admission, settle, close and maintenance; a marker-present resume answers `stopped` with no blocks and stays off. The stop returns only when all earlier gates permit logging. Until this instance has successfully read a present marker, unsafe state paths and marker-read failures at admission, settle, close and maintenance give silent non-logging, with no stop or block. After such a present-marker read, the ordinary unsafe-state refusal applies. Only `ENOENT` means no notice. A safe regular marker means had regardless of its content. Its open and revision checks use the choice file's identity, single-link, ownership and permission guards.

Before the marker exists, no operation inspects, opens, creates, locks, prepares or writes under the supplied log directory, except the person's no and direct `log.removeAll()`. Admission returns `{ kind: 'run', logging: false }` with no blocks or action. Shell settles stay unlogged. A ready client settle with mode on, no off choice and confirmed permission (or no hook) returns `{ kind: 'not-logged', blocks: [texts.boxSetup] }` without writing anything in state or store. The session remembers that the block was returned and returns no second setup block. The first admission of that same session beginning after that settle returned, with the same gates passed, publishes `usage-notice.json` in state, exactly `{"format":1,"notice":"had","at":"<ISO>"}`, through a synced private temporary and rename. It answers `logging: true` only after successful publication. Failed publication is silent, creates no stop and retries on a later eligible admission, including a run-time mutex refusal. Until publication succeeds nothing is logged, and later connections repeat the setup notice. A session ending, shutdown or crash before that admission leaves no marker, so a later connection returns the notice again. The box never returns `start`; reminders use `boxReminder` even without a hook, at the ordinary weekly cadence.

Here, ‘returned’ means that the settle promise resolved to the Service; it does not mean that the Service sent the reply to the person. The module alone permits a concurrent admission beginning after resolution to publish before sending. Under LEAD-PS's reading, the Service must send the reply carrying the setup block before it admits another call on that connection. A Service admitting concurrently must hold further admissions on that connection until that reply is sent. The module cannot know that the Service rendered the block. The Service must place it as a text block in that person's reply; dropping it breaks the owner's rule. Another session or process may return its own notice. A peer process seeing the marker may log from then on. A call admitted before the marker may settle after publication and be logged: the block has by then resolved to the Service for that person's connection. No claim is made that every logged call began after rendering.

The person's no is `stop_log`, routed to `stopLog('yes')`. It makes the immediate off choice and then attempts the same removal as `log.removeAll()`, also for `already` and `persisted: false`. Its box reply adds `removed: boolean`: true means removal finished, including an absent folder; false means refusal or failure. A later no retries. An already-off explicit no republishes a fresh off revision, retaining the `already` reply shape. An absent log folder is never created. Choice publication remains bounded; removal is a separate awaited attempt and can take longer. A stored choice applies across processes; an unconfirmed choice keeps only this instance off and cannot promise to stop a peer.

With developer mode off, `stopLog('yes')` still records the off choice in the Service's state and attempts removal. Its reply is the same as with mode on: `{ status: 'continued', persisted, blocks: [], removed }`, or `{ status: 'already', blocks: [], removed }`. It calls no permission hook and delivers no notice. Under the supplied log directory it runs the explicit removal, including the lock and preparation side effects below. This is the route for the Service's duty to remove the person's lines on no even with mode off, kept by [contract v0.0.56 section 3](../../contracts/nova-ps-extension/CONTRACT-v0.0.56.md). The contract's mode-off sentence concerns that supplied directory; the remembered choice lies in the Service's state. Other ordinary mode-off operations retain their existing boundaries. An invalid answer remains `not-asked` with `removed: false`. Direct `log.removeAll()` removes irrespective of the marker and rejects a refusal or failure, also with mode off; it never creates an absent folder.

A box no arriving during session close or instance shutdown still switches off in memory, attempts choice publication and queues removal after accepted writes, within the remaining close/shutdown budget. Close supplies at most two seconds; shutdown supplies its own remaining budget. The choice attempt also retains its ordinary lock budget. `persisted: false` means no confirmed stored choice, and `removed: false` means removal was not confirmed complete, including an exhausted budget; partial removal may have happened. Each recognised-file deletion rechecks the deadline immediately before unlink; metadata reads crossing the deadline cause no new deletion. An operating-system mutation already in flight cannot be aborted; native lock cleanup still releases its own metadata. The Service retains the person's request and calls `stopLog('yes')` again on the next connection if persistence or removal was unconfirmed; it must do so before resuming ordinary calls. A no after the budget is spent stays off in that instance but cannot promise persistence or removal.

The removal takes the store lock and may run the Service's `check` and `prepare`. It can create or leave `.usage-log-store` and native lock entries under the supplied directory; on macOS acquisition may also create a `.usage-probe-<uuid>` file for its in-process probe. These are removal side effects even with mode off. Box removal does not recursively create its parent directories: if an administrator removes the supplied folder or usage parent between the existence check and lock acquisition, removal refuses rather than recreating it. The Service's hooks retain their own side effects.

Successful box removal deletes every recognised source segment, export, reminder and maintenance marker, and every safe pending file in the parent and UUID children, including young pending files that may hold retained or exported rows. No recognised row-bearing file remains. It preserves unknown files with their arbitrary bytes, the exact `{"format":1}` ownership marker, native lock files and socket metadata, and directories. The module writes no row payload into those lock or ownership files. In state, the off choice, notice, their temporaries and the mutex and held-choice entries below may remain; these contain only metadata, never a row. There is no rollback on partial removal; `removed: false` may leave rows. A row write already in progress finishes before the removal's lock is acquired; successful removal then removes it too. Removal cannot remove an administrator's earlier copy.

LEAD-PS's reading distinguishes failure from no: `continueWithoutLog('yes')` from a stop turns logging off but removes nothing. Lines remain until the person's `stop_log`, expiry at 30 days or the administrator's removal. `continueWithLog()` binds to the choice identities and revisions observed before it began waiting. With a notice present it checks the store and syncs any needed open row before clearing that choice. With no marker it touches no store and needs no permission-hook answer. It removes the authorised choice using state guards and returns `resumed`; the next eligible client settle returns the notice. Failure returns `stopped` with no blocks; subsequent off admissions and settles remain silent. Every later `continueWithLog()` in that instance immediately answers `stopped` too, until one of the following acts or an adopted file change clears the retained failure. Changes in read confidence alone do not release it. A `continueWithoutLog('yes')`, a new no through `stopLog('yes')`, or adoption of a changed choice file clears that retained failure. No question is shown to the person meanwhile; the Service must route any explicit recovery act.

Box resumes, notice publication and ordinary off publication use a native mutex wholly inside state, under `.usage-choice/usage-log`, with the same crash recovery as the store mutex. A resume unable to acquire it removes nothing and stays off. A no unable to acquire it still attempts atomic off publication without it, within the choice budget. The remaining overlap is a fallback off rename while an older resume holds that mutex. Resume checks the expected revision under the mutex, atomically renames each authorised choice aside, and verifies the captured identity, size and modification time before deleting it. If the rename captured a newer no, it restores that file without overwriting an even newer choice. Failed restoration or a crash leaves a recognised held choice that keeps box peers off; a later explicit resume can remove it if the file guards pass. Read failures also keep a box off. The box choice revision covers its complete returned off/known state as well as file metadata, so a no or failure observed by the primary-file check after the directory scan is adopted by that admission itself. Notice publication shares the state mutex; a marker-present resume holds the store lock during capture, so the temporary capture cannot authorise a peer's row write.

A fallback no arriving after resume's final absence check and before its reply can still let that reply say `resumed`. Its file survives; an admission or settle reading off adopts that result even across a concurrent choice-generation change and stays silent. A not-off reading is still discarded across such a change. This is the same observation-to-reply limit as the local gate, with no deletion of the newer no. A row write already past its choice check may finish before removal, as above. These guarantees concern cooperating box instances on one computer with the same state and settings. A non-box instance sharing a box's state directory is a misconfiguration; the non-box protocol is unchanged.

Before a notice, export returns `empty` and status reports no dates or rows. Maintenance and close also touch no store there. A successful present-marker read by box status or export also counts for the later unsafe-state refusal policy; it neither enables logging nor adopts an off choice. The Service still supplies `enabled` from the administrator's supplied mode, `logDirectory` from the supplied directory, and its location checks. It owns control-tool registration and routing, placing blocks in replies, and the administrator's reading. The module proves no person's request and sends nothing. These module tests prove no combined box deployment, actual reply rendering, or native Linux or Windows behaviour for this revision.

## Replies and choices outside a box

`admit` returns `{ kind: 'run', logging: boolean }`, optionally with `blocks` and an `action` for the first client-route admission while off by choice. Otherwise it returns `{ kind: 'stop', reply }`. The stop reply is:

```text
{ code: 'USAGE_LOG_UNUSABLE', question: texts.stop,
  action: { tool: usage_log_choice_<suffix>, action: 'continue_without_log' } }
```

`settle` returns `{ kind: 'recorded' | 'not-logged' | 'cannot-write', blocks }`. Logging is rechecked at every settle, including enabled, permission and the shared choice. A storage failure creates a sticky stop. Automatic recovery never clears it. A failed sync can leave bytes present: `cannot-write` does not say that an entry is absent.

With developer mode on, route the person's explicit yes to `session.continueWithoutLog('yes')`. When stopped, it turns logging off in memory at once and independently of a pending settle, then attempts checked atomic choice publication under the same parent lock. It returns `{ status: 'continued', persisted: boolean, blocks: [] }` after that bounded attempt. On persistence failure, this process continues without logging; a later process may ask again. If logging is already off, by the person's choice or because the stored choice could not be read, and no failed resume has brought the stop question back, it returns `already`. A choice made from a stop while a resume is still running follows the cancellation rule below instead. When logging is on and no question is pending, it returns `not-asked` and changes nothing.

To stop a working log at the person's request, route `stop_log` to `session.stopLog('yes')`. It uses the same immediate off choice, bounded persistence attempt and `{ status: 'continued', persisted, blocks: [] }` reply, with no pending question required. It also works after a logging failure or a failed resume. If logging is already off, by the person's choice or because the stored choice could not be read, and no failed resume has brought the stop question back, it returns `already`. A new stop while a resume is still running follows the cancellation rule below instead. `stopLog` returns `not-asked` and touches nothing when logging is not enabled for the platform, including Linux without an explicit setting. Both off methods return `not-asked` for an answer other than `'yes'`, or while the session is closing or the log is shutting down.

`persisted: true` states that the off choice is stored. `persisted: false` means that it was not confirmed stored within the choice's lock budget. The reply never waits beyond that budget. Once the publishing rename of `usage-choice.json` has been handed to the operating system, the budget can end before the choice write returns; the reply is then `persisted: false` although the off choice may be stored. If the choice write has returned successfully before the reply is given, the reply is `persisted: true`, including when the budget ends or the lock's release fails after the write.

With developer mode on, an explicit off choice from either method clears the previous stopped state to unchecked. A new `stopLog('yes')`, or `continueWithoutLog('yes')` from a stop, invalidates an older resume that is still running in the same instance. The older resume returns `stopped` and cannot turn logging on. The off method publishes the off choice again in either case; if the resume has not yet removed it, the stored choice stays in place throughout. The off method returns `continued` with the bounded `persisted` result. Failed publication still leaves this instance off.

The module routes a `'yes'` it is given and cannot tell who gave it: a Service's AI client can make the choice itself. By the family's rule no Service enforces the choice in code, so a Service states this limit plainly in its own documents.

A settle cancelled before its row write returns `not-logged` without a stop. A peer's settle rechecks the shared choice after acquiring the append lock, before its row write starts; if it finds a persisted stop, it adopts the off choice and returns `not-logged` without writing a row. Close makes the same check and writes no row while off. Once a row write starts, it completes under the existing lock and returns `recorded` only if append, sync and release succeed. Genuine write or sync failures still return `cannot-write`, and later calls follow the off choice. In words for the person: when you stop the log, anything already being written to it is finished, and kept if the writing succeeds. An entry not yet being written is not saved, and nothing more is logged until you turn the log on again.

With developer mode on, `session.continueWithLog()` requires a known ready workspace. It first checks the store and syncs this session's open row if needed, then removes the choice. Success returns `{ status: 'resumed', blocks: [] }`. Failure keeps the choice and returns `{ status: 'stopped', blocks: [texts.stop] }`. If logging is not off by choice it returns `already`. An acknowledged open row is not repeated if removing the choice fails.

The choice file is exactly `{"format":1,"choice":"off","at":"<ISO>"}`. A persisted choice applies to every process using the same `stateDirectory`. With logging enabled by the service and platform setting, every ready admission and settle rechecks the state path's safety and the file's identity, size and modification time. These shared-choice and state-path checks come before the `permission()` check in `admit` and `settle`. Once those checks succeed and permission is reached, `pending` or `refused` gives a silent `{ kind: 'run', logging: false }` admission or a `not-logged` settle before any retained stop is returned, including after a failed explicit resume. This leaves the stop pending; it returns once permission becomes `confirmed`. Unchanged metadata reuses the cached choice without rereading its payload; changed metadata or a previous read failure causes a fresh read. After this instance has adopted `none`, a peer's stop takes effect at this instance's next successful choice read; a read error preserves its known `none`. An observed off choice turns it off without another stop question. Removing it through another instance's `continueWithLog` lets the peer log again after checking its store afresh. Close also rechecks the choice before writing.

Only `ENOENT` (no such file) means that no choice is stored. A present regular choice file counts as off whatever its content, even if empty, malformed or of another shape; a file over 256 bytes counts as off without reading its payload. Until this instance's own logging check has accepted a successful read of the choice file, any other read failure, including `EPERM`, `EACCES` or an unsafe file kind, link count, owner or mode, turns logging off in memory and writes nothing to the choice file. Admission is off and settle returns `not-logged`, with no stop question. `status()` reports `choice: 'off'` even before the first admission, with writability unchanged. It is observational: it does not change the gate or adopt a choice read. A successful read by `status()`, or a read discarded because the choice generation changed, does not count as a read accepted by this instance's own logging check. The first ready client admission carries `texts.offByChoice` and the `continue_with_log` action once per session, just as for a stored off choice. After this instance's own logging check has accepted a successful read, a later read error preserves the instance's known in-memory choice. The person's `continue_with_log` can remove an unreadable file under the existing guards without reading its payload; refused removal returns `stopped` with `texts.stop`. A successful resume leaves no earlier read error standing: unless this instance's own logging check has accepted a successful read of the choice file, a later read error again means off. An operator's removal is followed as `ENOENT`, allowing logging again after the existing store check. A later successful read of a present file means off.

An instance already off by choice stays off through an unsafe state path unless an explicit resume has failed: `admit` gives the off admission and `settle` gives `not-logged`, without a new stop. Otherwise an unsafe state path refuses the gate, even if `permission()` would have silently denied logging. When paths are safe and permission is checked, `pending` or `refused` gives a silent non-logging admission or `not-logged` settle even after a failed resume; the stop returns when permission becomes `confirmed`. An explicit local off choice whose publication failed still keeps that process off.

While developer mode is off, none of the seven operations (`admit`, `settle`, `close`, `maintain` and all three choice methods) touches the file system, asks permission, prepares the store or changes the logging gate. They keep only in-memory bookkeeping: readiness, the call count, and the close of the session. `continueWithoutLog('yes')` and `stopLog('yes')` return `{ status: 'not-asked', blocks: [] }`; `continueWithLog()` returns `{ status: 'already', blocks: [] }`. Rows older than 30 days are removed at the next start with developer mode on, or by an operator who removes the log folder. A persisted off choice holds until the person's own `continue_with_log`, offered at the next enabled start's first ready client admission.

With developer mode on, a known off choice and no failed resume, `maintain(true)` still attempts the store's own upkeep: scan, retention, export upkeep and the maintenance marker. Failed store checks can leave status `writable: 'no'`, while `admit` and `settle` stay off without a stop. It adds no event rows.

Register `usage_log_choice_<suffix>` with input `{ action: 'continue_without_log' | 'continue_with_log' | 'stop_log' }`, plus `usage_export_<suffix>` and `usage_log_status_<suffix>`, in the service. A service using the 0.0.3 input with two action values may keep it when receiving 0.0.4; adding `stop_log` and routing it to `stopLog('yes')` offers the new voluntary stop. The helpers `usageChoiceTool`, `usageExportTool` and `usageStatusTool` return these names. All three control tools are excluded from event rows and call counts. The first ready client admission while off by choice carries `texts.offByChoice` and `{ tool: usage_log_choice_<suffix>, action: 'continue_with_log' }`, once per session; shell admissions carry neither.

## Rows, notices and stored files

The box rules above take precedence over the local notice and operation boundaries below.

The four row kinds are `connection.open`, `call`, `edit` and `connection.close`. Their common fields are `at`, `kind`, `session`, `route`, `client` and `serviceVersion`. A call adds its five call facts, an edit its two edit facts, and a close `end` and `calls`. Close reasons are `closed`, `lost`, `stopped` and `unknown`. Extra fields and invalid complete rows are refused.

Stored rows are checked by shape, independently of the service's current lists: renamed or removed codes remain readable, and a later change to `writingTools` does not invalidate an earlier call. Stored edit timestamps must still be minute-rounded; call rows carry no writing marker from which to recover an earlier rounding rule. New rows also obey the current lists and writing-time rounding.

Each connection gets a fresh session UUID and its creation time for its open row. An acknowledged open is not emitted again; an uncertain failed batch can remain on disk. The process-folder UUID is separate. Call counts include ordinary calls before workspace selection and calls that were not logged. An enabled, prepared zero-call session may close with an open and close row. Closing writes nothing while logging is disabled or off by choice.

Unlisted tools become `unknown_tool`, unlisted clients and document kinds become `unknown`, and unlisted result codes use `fallbackCode`. Call timestamps are minute-rounded for `writingTools` or any call with edits; all edit timestamps are minute-rounded. Other timestamps retain milliseconds. The service supplies only fixed outcome codes; an invalid outcome is refused. Duration is finite and non-negative; result size and call counts are non-negative safe integers. A service fact that breaks the row rules, such as a negative or `NaN` `durationMs` or an unlisted outcome, is refused when a row is built for writing and is treated like a write that cannot be confirmed: the work stops.

The start block appears once per client session on its first recorded settle. Shell has no start block; the service provides its standing notice in its declaration. With no reminder marker, a recorded settle sets `.usage-reminder.json` silently. The first reminder is due seven days later, and later reminders are due seven days after the last successful marker. The marker is published before its block is added. A configured `permission` hook selects the box wording.

A failed reminder write adds no reminder and creates no stop. Initial marker failure retries silently on a later recorded settle. The source result is fixed before reminder work; shutdown expiry or an off choice during that wait keeps the recorded reply and prevents a late block mutation. A published marker is not rolled back if cancellation happens before delivery. There is no reminder when no call is recorded.

| File or operation | Behaviour |
| --- | --- |
| State: `usage-choice.json`, `usage-notice.json`, `.usage-pending-<uuid>` | Choice, returned-notice record and synced publication temporaries; metadata only. The notice and box exceptions are described above. |
| State: `.usage-choice-held-<uuid>` | Choice atomically captured by a box resume. Presence means off even after a crash or failed restoration; contains only choice metadata. |
| State: `.usage-choice/usage-log/` | Box state mutex; no rows, preparation or `.usage-log-store`. macOS/Windows may retain `.usage.lock` and macOS `.usage-probe-<uuid>` probe files. Linux may retain `.usage-lock.d/` with `s-<hex>` socket and private `.ul-<hex>/` claim directories, under the same bounded cleanup rules as the store mutex. Parent directories remain. Linux box settings require a normalised state path of at most 43 UTF-8 bytes (39 with the Linux backend injected on macOS), otherwise `USAGE_SETTINGS_INVALID`. The Service resolves a shorter state directory or carries no usage log there. A run-time mutex refusal leaves logging off; later connections repeat the notice while it remains unrecorded. |
| `.usage-probe-<uuid>` | Fresh macOS capability-probe file, opened twice inside one process under the file guards. A refused second open has no handle to check; a successful second open is identity-checked and closed immediately. Cleanup verifies the held file, unlinks its name and closes its handle; failed verification of the held file also makes the probe answer no. Failed cleanup may leave the file. The same probe applies to the box state mutex. |
| `usage-<uuid>.jsonl` | Source segments, at most 512 KiB each. An append saves one batch of open, call and edit rows and syncs it before acknowledgement. Source capacity defaults to 64 MiB, with no size eviction. |
| Maintenance | At ready start-up and when due on activity, with an hourly cadence and `.usage-maintenance.json`. Removes rows older than 30 days, preserving younger row bytes exactly. A missing parent stays absent. With developer mode on, maintenance can expire retained rows while off by choice; with developer mode off, it does no file system work. |
| Incomplete source tail | Only bytes after the last newline may be repaired as unacknowledged. An invalid complete row or a source segment that is unsafe or oversized refuses use and stays untouched. |
| `log.export()` | Independent of enabled, permission and choice. Reads parent and UUID children; newest complete rows from the last 30 days fit within 16 MiB, preserving row bytes and ordering by timestamp, then source order. It never repairs source tails or removes source rows. |
| Export result | Exactly `{ status, file: 'usage-export.jsonl', entries }`, with status `exported`, `empty`, `truncated` or `failed`. Failed and empty exports have zero entries. No path is returned. An absent parent gives empty without creation. |
| `usage-export.jsonl` | One replaceable atomic private copy in the parent. Maintenance filters expired rows and removes a copy whose own file age exceeds 30 days, including an empty copy. Safe copies that are malformed, incomplete or oversized may be discarded; unsafe copies are skipped. A copy defect never stops logging. |
| `log.status()` | Exactly `{ enabled, choice, writable, oldestDay, newestDay, rows }`. Choice is `none` or `off`; writable is `yes`, `no` or `unknown`. Days are `YYYY-MM-DD` or null; counts include complete physical source rows awaiting expiry, excluding tails and exports. No preparation, writable open, repair or gate mutation. |
| `log.removeAll()` | Under the parent lock, removes recognised safe segments, export, reminder and maintenance markers and eligible `.usage-pending-<uuid>` files from parent and UUID children. Keeps unknown files, the ownership marker, directories and native lock file. Retains live local pending files and pending files at most one hour old. Unsafe entries, refused checks or races cause rejection; partial removal has no rollback and never clears a stop. |
| `session.close(end)` | Best effort, at most a 2 s wait, using available readiness and the enabled, permission and choice gates. No retry of an uncertain close. |
| `log.shutdown(budgetMs)` | Stops admissions immediately, drains accepted settles and attempts session closes within the remaining budget. A still-unacknowledged settle at expiry gives `cannot-write`; an acknowledged call waiting only for a reminder keeps `recorded`. |

Status reports whether logging is enabled, including the requirement for an explicit setting on Linux, and the current or stored off choice. An off choice the person made and an off state caused by an unreadable choice file both report `choice: 'off'`; the module does not tell them apart. A logging failure with no off choice reports `writable: 'no'` and `choice: 'none'`. A failed resume can retain `choice: 'off'` with `writable: 'no'`. Writable is unknown before preparation, yes for a usable prepared gate and no for a stopped gate. A recognised segment that disappears between listing and reading is skipped. On other source-read failures it returns no dates or counts, with writable unknown while unchecked and no otherwise; status does not itself stop or resume the log.

Source defects discovered during export's scan or revision checks mark the log unusable. Export timeout, a refused service check or derived-file publication failure returns the fixed failed result without a new stop. Refusals during folder checks, lock acquisition or preparation before the scan likewise leave its gate unchanged. Export never clears an existing stop. An unsafe or oversized previous export target is refused rather than overwritten.

### Family texts

`familyTexts(serviceName)` returns six notices, naming the setting “Developer mode” (“Utvecklarläge”). The five earlier notices keep their 0.0.5 wording. A Service that shows the setting under another name passes it as `familyTexts(serviceName, { en, sv })`, so that the teacher meets one name for one setting, and the name is the Service's. The `start`, `reminder` and `boxReminder` notices then open with `The setting "<name>" is on: ` and `Inställningen "<name>" är på: `, and `start` ends with `Turn it off with the setting "<name>".` and `Stäng av den med inställningen "<name>".`; the rest of each sentence is unchanged, and `stop` and `offByChoice` do not name the setting. The name is used as given, without case change or translation. Each name is a non-blank string of at most 60 characters (code points), with no leading or trailing white space, no control, format, private-use, surrogate or unassigned character (so one line, and nothing invisible), and no double quotation mark of any kind; the object has exactly `en` and `sv`; anything else throws `USAGE_SETTINGS_INVALID`.

LEAD-PS's `boxSetup` wording, overrulable by the owner, substitutes the service name for `[Service]`:

- English: “Developer mode is on in this box: from now on [Service] keeps a usage log of the calls you make here, with no content and no file names. The administrator of this box can read it and may send it to those who build [Service]. You can say no at any time: ask to stop the usage log, and what has been written about you is removed.”
- Swedish: “Utvecklarläget är på i den här boxen: från och med nu för [Service] en användningslogg över de anrop du gör här, utan innehåll och utan filnamn. Den som administrerar boxen kan läsa den och får skicka den vidare till dem som bygger [Service]. Du kan säga nej när som helst: be om att stoppa användningsloggen, så tas det som har skrivits om dig bort.”

With a setting name, only its opening changes to `The setting "<name>" is on in this box: ` or `Inställningen "<name>" är på i den här boxen: `.

## Locking and limits

Outside the box state exceptions above, all cooperating writers, retention, export, removal and choice mutations use the same parent lock under both sharing modes: `<parent>/.usage.lock` on macOS and Windows, or `<parent>/.usage-lock.d` on Linux. After the acknowledged append, the reminder first checks its marker without the lock; only a due reminder or an absent initial marker tries that same lock, with a 50 ms acquisition budget and another due check under the lock. Failed acquisition skips the reminder for this reply and backs off for 60 seconds in this process for that parent, without changing the saved result. Acquisition can retry a busy lock within its budget; a failed source batch or handler is not automatically retried or replayed.

| Platform | Lock |
| --- | --- |
| macOS | Exclusive open with `O_EXLOCK`, only after an in-process probe in that parent proves exclusion between two separate non-blocking exclusive opens of a fresh `.usage-probe-<uuid>` file. Only refusal of the second open with `EAGAIN` or `EWOULDBLOCK` proves capability; success, another error or an unknown result refuses use. Exclusion between processes is inferred from this observation, not observed by the probe. The module starts no child process. The native lock file stays on release. |
| Windows | Share-denying open `0x10000000`, with a second open required to fail `EBUSY` on every acquisition. The native lock file stays on release. |
| Linux | Only for an explicit setting: a pathname Unix socket listening in a fresh private directory, renamed into `.usage-lock.d` only when that target is absent or empty. Ownership ends when the holding process dies. Successful release unlinks only its own socket, then closes the listener, leaving the fixed directory empty. This version ignores a `.usage.lock` left by 0.0.1. The two versions do not exclude each other, so every 0.0.1 writer using the same log folder on this computer must be stopped before this version starts there. |
| Other | No lock backend; attempted logging is unusable. |

On a file system that keeps such locks per process rather than per open, for example some network file systems, the second open inside one process is not refused. The probe therefore answers no and the log is unusable there, although two processes might have excluded each other. No such macOS file system has been verified here. This limit fails closed.

On Linux, a crash can leave a socket file in the fixed directory, but the kernel closes the listener. The next acquisition connects to that socket; only `ECONNREFUSED` permits unlinking that unique socket name and retrying the directory rename. A live listener remains busy, and an unsafe entry refuses acquisition without removal. While contended, `ENOENT` retries immediately and `ETIMEDOUT` ends the wait; every other connect result except `ECONNREFUSED` is treated as busy and retried within the acquisition budget. No manual lock removal is needed after a crashed holder. Recovery permits a later acquisition; it does not clear an existing stopped session. A `.usage.lock` left by usage-log 0.0.1 is ignored: never read for ownership, written or removed.

On Linux, another process may claim the lock by renaming its own folder over the empty `.usage-lock.d` while this acquisition is checking it. When both observations of that folder are safe private directories with known identities, the replacement counts as a busy lock and the acquisition tries again within its existing budget, including when those observations follow a failed rename; an unsafe folder or socket still refuses at once. Two logs due their reminder at the same moment therefore no longer both lose it at once to such a replacement; a reminder whose own 50 ms budget expires still skips the reminder for this reply and backs off for 60 seconds, as described above.

During contention, a socket with a non-zero inode, safe ownership, private permissions and zero links is treated as a removed name: the acquisition retries immediately within the same acquisition budget, without connecting to or unlinking it. More than one link still refuses. A socket in the acquisition's own claim, in ownership verification or in a private leftover still requires exactly one link.

The lock alone checks private `.ul-<16 hex digits>` directories left before the rename. It removes a dead socket only when the directory's own ctime is more than 60 seconds old and the connection returns `ECONNREFUSED`, then removes the empty directory; an already empty directory is removed only when its mtime is more than one hour old. Other leftovers stay, and no successor claims those private directories. Unsafe private leftovers are kept and inspected on every acquisition. After stopping all processes that use this log folder, an operator may inspect a suspected leftover without following links and remove that exact `.ul-<16 hex digits>` entry only if it is confirmed abandoned; inspect any contents before removing them, and keep `.usage-lock.d` and other store files.

The Linux socket backend accepts a parent path of at most 67 UTF-8 bytes, including the `usage-log` component. It reserves another 40 bytes for the private directory, socket name and separators. With the terminating byte, the socket path must fit Linux's 108-byte limit. When this backend is injected into macOS tests, the corresponding limits are 63 and 104 bytes. An overlong path refuses acquisition before creating anything; socket paths are checked again before listening or connecting.

For a box the separate state mutex adds `/.usage-choice/usage-log` (24 UTF-8 bytes) to the normalised state directory and reserves the same 40 bytes for its private socket path. The resulting limit is **43 UTF-8 bytes** for `stateDirectory` on Linux, or 39 for the injected backend on macOS. `checkUsageSettings` refuses an overlong box state path with `USAGE_SETTINGS_INVALID`, without filesystem access, using the same socket limit and candidate path as acquisition. The Service must resolve a shorter state directory for that box route or carry no usage log there; it must not offer a setup notice for an invalid configuration. A later mutex refusal for another reason keeps publication silent; while it remains unrecorded, nothing is logged and a later connection returns the notice again.

The default Linux parent is `<stateDirectory>/logs/usage-log`. The suffix `/logs/usage-log` adds 15 UTF-8 bytes, leaving at most 52 bytes for the normalised state directory (67 minus 15); a long home path can therefore exceed the limit on its own. A connecting service can offer a shorter location by exposing `logDirectory` as an operator setting and documenting it in its own README. The chosen directory must satisfy the same ownership and permission rules; the module chooses no fallback location. A person whose path is too long meets the ordinary stop question for an unusable log.

One log folder belongs to one computer; do not share it across machines, containers, virtual machines or WSL. The module supplies no distributed locking, exclusion against uncooperating writers, or hostile-process isolation.

File opens check regular-file identity, one link, POSIX ownership and private permissions. Guarded changes recheck identities and revisions using file metadata. The service check runs before payload mutation boundaries; metadata needed to acquire and probe the lock precedes the after-lock payload check. The service's state-folder check also guards choice writes and removals.

Folder identity checks compare device and inode numbers on POSIX, and inode numbers alone on Windows; an inode number of zero never matches. A file system may reuse a freed inode number, so a folder that is removed and created again can pass an identity check as the original. This has been seen on Linux for the parent folder. On macOS that case was observed to refuse; this was observed, not guaranteed, and the module neither checks nor tests it. This is a known property of the check, not a guarantee against replacement.

Source append uses a single write followed by file sync under the lock. On failure it attempts truncation back to the segment's previous size under that lock. This can fail; earlier expiry may already have run, and uncertain bytes can remain. Export and choice publication sync a private temporary before rename. There is no multi-file transaction, general rollback, directory-sync or power-loss guarantee, automatic retry of a failed source batch or replay of a call. Later maintenance or reminder activity may try its own work again. Budgets bound waiting; they do not abort an operating-system write or sync already in flight.

`connection.close` is best effort. The module cannot prove that a person requested an export: the service guards that tool. The builder did not run this revision on native Windows or Linux. Its Linux lock changes were checked on macOS through the injected-Linux fixtures. Sekundanten ran the 0.0.7 tests natively on Windows 11 on 3 December 2026; the Windows skips in this revision come from that run. The Windows workflow runs them when invoked; POSIX tests with an injected platform do not prove Windows behaviour.

The service keeps tool registration and reply rendering, the export request and file transfer, the installation setting for developer mode and notice placement. Under LEAD-PS's box reading the Service must send the setup-block reply before admitting another call on that connection; if it admits concurrently, it must hold further admissions there until sending is complete. The module records resolution to the Service only. The Service's own state must not use the module's reserved names in `stateDirectory`: `usage-choice.json`, `usage-notice.json`, `.usage-pending-<uuid>`, `.usage-choice-held-<uuid>` and the `.usage-choice/` subtree. The mutex's native lock, probe and socket entries inside that subtree are listed in the stored-files table. Outside a box, refusal handling stays with the Service. In a box, the person's no uses `stopLog`; a refused hook only gates logging and never automatically deletes files. No governing method, permission decision or next human action is selected by this piece.

### Append cost and capacity

Append cost follows the source bytes retained from the last 30 days, rather than the capacity setting itself; capacity bounds the worst case.

The following settle times were measured on one fabricated store filled to about 90% of each capacity, on one macOS computer with 10 processors and Node 24.21.0. Each measurement timed 30 appends of one call row after preparation and an untimed initial settle. These figures are measurements, not a guarantee.

| Capacity | Median settle | 90th percentile settle |
| --- | --- | --- |
| 2 MiB | 28.8 ms | 32.5 ms |
| 4 MiB | 49.9 ms | 54.4 ms |
| 8 MiB | 94.7 ms | 103.1 ms |
| 16 MiB | 175.4 ms | 182.0 ms |
| 64 MiB | 690.4 ms | 697.9 ms |

For a service that wants a short append, set `capacityBytes` to `2 * 1024 * 1024` (2 MiB), about 30 ms at 90% fill in this measurement. Passing the capacity gives `cannot-write` and the stop, so a smaller capacity stops a heavy user sooner. At about 250 bytes a row, 2 MiB holds roughly 8,000 rows over 30 days, about 280 a day, against roughly 270,000 rows at 64 MiB. The default stays 64 MiB.

### Remaining work

- While developer mode is off, retained rows older than 30 days are not removed until the next start with developer mode on, or until an operator removes the log folder.
- Every append reads and validates the whole source store under the lock because equal metadata does not prove equal content; see [Append cost and capacity](#append-cost-and-capacity) for the figures.
- The macOS lock-test fixture replaces the module's socket-connect body with an adapter, leaving that body to the native Linux lock tests; the adapter's fixed 1 s timeout ignores the acquisition deadline.
- Real Windows delete-pending behaviour between a segment's name check and handle stat remains unproven, alongside the native Windows exclusion check skipped on other platforms. The fixture forces `nlink` to 0. `EPERM` in this source-read window refuses the read rather than skipping the segment. Only which code native Windows returns there remains unproven.
- When a peer off is observed during a local `continueWithLog`, that reply is `stopped`, while the instance stays off by choice; a later `continueWithoutLog('yes')` returns `already`.
- Behind `box: true`, notice, choice and permission gates now precede the store stop, and saying no removes recognised row-bearing files. Actual Service rendering of the set-up block, control routing, supplied mode and directory, administrator reading and combined deployment remain the Service's work; the module cannot prove delivery to the person.

## Vendoring a reviewed revision

Copy this complete folder to `vendor/usage-log/` or the service's conventional equivalent. Keep adapters outside the copy. Compile `src/usage-log.ts` with the service; the module's tests, README and declaration travel with the same reviewed revision. There is no runtime fetch.

Keep a neighbouring `SOURCE.md` recording the repository and source path, full source commit, date copied, declaration version and SHA-256 of every payload file, either directly or through a complete hash manifest. Compare copied bytes independently with the reviewed upstream bytes. Preserve received provenance as `UPSTREAM-SOURCE.md` when applicable and record local reception separately.

This example uses fabricated commit and hash values. Replace them with measured values for an actual reception.

```text
Source repository: practice-support
Source path: modules/usage-log/
Source commit: ffffffffffffffffffffffffffffffffffffffff
Date copied: 2026-01-01
Declaration version copied: usage-log-0.0.11
SHA-256 manifest: usage-log.sha256
Copy rule: Never edit this copy in place. Change practice-support by pull
request, or declare the fork as a fork.
```

The neighbouring `usage-log.sha256` covers every payload file; the fabricated example is:

```text
aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  DECLARATION.md
bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb  README.md
cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc  src/usage-log.ts
dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd  test/choices.test.mjs
eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee  test/export.test.mjs
ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff  test/folders.test.mjs
abababababababababababababababababababababababababababababababab  test/lifecycle.test.mjs
bcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbcbc  test/locks.test.mjs
cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd  test/notices.test.mjs
dededededededededededededededededededededededededededededededede  test/rows.test.mjs
efefefefefefefefefefefefefefefefefefefefefefefefefefefefefefefef  test/settings.test.mjs
fafafafafafafafafafafafafafafafafafafafafafafafafafafafafafafafa  test/storage.test.mjs
```

The manifest and every payload file are compared byte for byte, so a receiving repository keeps them with LF line endings on every system, for example with `* text=auto eol=lf` or a rule for the vendored folder in `.gitattributes`. A checkout that turns them into CRLF fails the comparison.

Move a pin only through a reviewed reception with a new full commit, declaration version and complete payload hashes.

Licence: PolyForm Noncommercial 1.0.0, the licence of the practice-support repository from which this piece is copied.

## Strict consumers

The source compiles unchanged under `strict`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `noUnusedLocals` and `noUnusedParameters`. The row `strict consumer: the source compiles unchanged under exactOptionalPropertyTypes and the strict flags` in `test/settings.test.mjs` checks this when `PS_TYPESCRIPT` names the absolute path of a TypeScript package folder, with Node's types in the `@types` folder beside it; it fails on any diagnostic or any other exit. Without `PS_TYPESCRIPT`, that row is skipped with a reason. The row asks the compiler's own help whether it offers `--ignoreConfig` and passes it when available, allowing TypeScript 7 to run with a `tsconfig.json` in the working directory. For this version the row was run with TypeScript 6.0.3 and 7.0.2, each with a `tsconfig.json` in the working directory.

## Checking the piece

From the full repository root with Node 24:

```sh
node --test "modules/usage-log/test/*.test.mjs"
```

Rows that need symbolic links are skipped on Windows without Developer Mode or the symlink privilege, with a reason when skipped. The row `a replaced state directory cannot publish a substituted temporary` is skipped on Windows because a folder holding an open file cannot be renamed there; proving the substitution after close is left for a round that can run on Windows.

The source also exports `checkUsageSettings`, `validateUsageRow`, `createUsageRows`, `resolveUsageFolders` and `createUsageLock` as the underlying mechanisms. The normal service integration uses `openUsageLog` and its sessions. This module introduces no Python or SDK test dependency; the full repository has additional requirements described in its root README.
