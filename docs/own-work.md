# Own-work tools

The production local launch provides native MCP operations to save and edit texts
in the learner's confirmed folder. See [the production folder contract](#the-learners-folder-in-the-production-launch)
and the [trial guide](TRIAL.md) for that route. Saving uses a local file system on macOS, Linux or Windows. See the [Windows validation evidence](WINDOWS.md#validation-evidence); the manual Linux trial remains pending.

Developers can also use a separate `--workspace` route with freshly seeded
synthetic workspaces. The setup below is for that developer route, which has no
method delivery. On a development computer, use fabricated data only.

## Developer runtime and setup

Build with `npm run build`. Use Node.js 24.11 or later (the LTS line) on a local file system. On macOS, saving uses the Node lock when its runtime check succeeds, with the Python helper as a fallback; Linux keeps the Python helper. Windows saving uses Node and does not need Python. The Windows writer uses a share-denying open; macOS and Linux use advisory locks. All
file parsing, validation, publication and MCP operations belong to Sekundanten.

Windows saving uses a share-denying open and does not need Python. A scanner or another reader can hold the lock file for a moment, so wait and retry if the folder is busy. Requests sent at once through one connection wait their turn, including course saves and course folder creation. A long wait ends in the busy message, usually within about 35 seconds, but a reply can come later because one connection admits eight calls at a time and the wait counts from admission. Cloud folders and network drives remain unsupported. See the [Windows validation evidence](WINDOWS.md#validation-evidence).

Create a NEW empty parent in the system temporary directory, with a basename matching `sek-native-*`, then run:

```sh
node tools/seed-own-work.mjs --parent <new-temporary-parent>
```

The seed refuses an existing destination. It creates `sek-own-work/` with a
synthetic-development marker, one existing editable master, a read-only snapshot,
a separate immutable source and a separate immutable result. It returns the
workspace path and identifiers. This is explicit test provisioning, not a generic
create/adoption operation. Keep this seeded development workspace separate from the folder you use for real study work.

Launch the actual built Sekundanten binary through MCP stdio. Replace the diagnostics placeholder with a full canonical path outside the package and all known workspace roots:

```sh
sekundanten_logs="/absolute/private/diagnostics"
mkdir -p -m 700 "$sekundanten_logs"
chmod 700 "$sekundanten_logs"
node dist/index.js --workspace <seeded-workspace> --own-work-actor learner \
  --log-dir "$sekundanten_logs"
```

`observer` and `ai` permit reads of the same connected content. The trusted local
host selects the process actor; only the configured learner actor may write. This is test credential provisioning, not production
authentication. No actor argument in a tool payload can grant permissions.
`--workspace` and `--bundle` are mutually exclusive. No method catalogue,
registration, delivery or consent operation runs in workspace mode.
Workspace mode accepts the explicit host log directory but emits no application
diagnostic records and does not instantiate method-delivery diagnostics. The
host may capture stderr in that directory. The durable operation journal lives
inside the synthetic workspace and is separate from diagnostic logs.

## Native MCP contract for the developer route

All targets are exactly `{serviceId, workspaceId, objectId}`. The service is
`sekundanten`; the workspace ID is the persisted marker's `storeId`. Process
runtime identity is separate. Catalogued paths are server-owned locators, never
client arguments. Shared logical `document_id` does not select a mutable object;
master and snapshot have distinct `ps.id`/API object IDs. Catalogue
permissions, not editable `artifact_role` or owner declarations, decide writes.

| Tool | Input beyond the tool name | Behaviour |
| --- | --- | --- |
| `own_work_describe` | `{}` | Persistent IDs, runtime/build/profile, capabilities, limits and method availability |
| `own_work_list` | `{workspaceId, course?, folder?, limit?, cursor?}` | Permitted document references, titles and editable status directly in one selected folder |
| `own_work_read` | `{target, course?, folder?}` | Current whole-file revision, text, free properties, stated authorship, origin diagnostics and related result |
| `own_work_commit` | `{target, expectedRevision, operationId, changes, course?, folder?}` | Explicit combined named changes and durable historical outcome |
| `own_work_operation_read` | `{target, operationId, course?, folder?}` | Pure historical outcome lookup; an unseen or unadmitted id gives NOT_FOUND, effect none; a prepared record stays unknown |
| `own_work_operation_recover` | `{target, operationId, course?, folder?}` | Explicit journal-only recovery; never republishes document bytes |
| `own_work_create` | `{operationId, title, text, stated?, sources?, moreParts?, course?, folder?}` | Learner-folder route only: save one new document, from one text or several runs |
| `course_folder_create` | `{course, folder?, name, operationId, kind?}` | Learner-folder route only: create one folder inside an existing course and parent, on her decision, with an optional kind |
| `course_overview` | `{course}` | Learner-folder route only: read folders by kind and date, at most 100 entries per folder, newest first among the inspected entries (at most 2,000 per folder), and at most 200 own folders; `truncated` marks entries omitted by either per-folder limit, `ownFoldersTruncated` marks own folders omitted or possibly unseen, and `present: false` marks a kind without a folder; writes nothing |
| `operation_lookup_sek` | `{operationId}` | Learner-folder route only: pure creation, edit or import lookup without a target or text |
| `own_work_result_read` | `{target}` | Separate immutable synthetic domain-result representation |

Profile is `sek-own-work/0.2-development`. Requests reject unexpected fields.
Course selection is available only on the learner-folder route. Omit both optional fields for Eget material; `folder` is relative to `course`, and an omitted or empty folder selects the course itself.
Listing covers that one folder directly, in stable NFC path order. A page has at most `limit` rows (1 to 200, default 100); `truncated` says whether more remain. Pass `nextCursor` unchanged as `cursor` with the same location and limit to continue. It does not search subfolders: use `workspace_tree_sek` with the course’s issued folder ref as `under` to find the other folders, then call `own_work_list` with the chosen relative folder.
`changes` contains optional `blocks: [{id, text, stated?, sources?, moreParts?}]` and/or
`properties: {set: {key: value}, unset: [key]}`. Create text and edits of an LF document use LF. An existing CRLF document accepts either LF or uniform CRLF block text, including a block returned by read. Mixed input line endings and lone carriage returns (`CR`) are refused with `INVALID_LINE_ENDINGS` and plain Swedish and English text. A missing final newline is added; commit uses the existing document’s line-ending style for the replacement block, and leaves surrounding bytes untouched. One full-file lowercase SHA-256 equality token
covers text and properties. Checkpoints, mtime and declared content/schema
versions never substitute for this token. One explicit Save changes one document.

Creation and each edited block accept optional `stated` (`learner`, `ai`, `source`, `mixed`, `unknown`) and `sources` (at most 20 strings, each 1–500 characters without control characters). Source notes are retained as her words, without path checks or lookups. Invalid values return `INVALID_PART_STATEMENT` with fixed Swedish and English text before a save record or document write. Both fields enter the request digest: changing either on a retry is `OPERATION_CONFLICT`. The complete frontmatter counts towards the 256 KiB document limit; an oversized result is refused before document publication.

An optional `moreParts: [{text, stated?, sources?}]` adds 1–99 following runs after the required `text`. The top-level statement and sources describe that first run. Paragraphs by one writer stay in one run. Every run uses the existing text normalisation, with exactly one empty line between runs; creation applies the title-heading rule only to the first text. The combined text retains the existing limit, and the document has at most 100 rows. Invalid following rows or an excessive total return `INVALID_PART_STATEMENT` before document publication.

On commit, `{id, text, stated?, sources?, moreParts?}` replaces the selected run and adds its following runs. The first keeps the selected ID; other IDs are chosen once while preparing the resulting bytes. For a split, an omitted statement becomes `unknown` with `basis: user_edit_unproven`; a supplied statement has `basis: own_work_commit`. Omitted sources keep the selected run's old list on the first replacement and become `[]` on each later run. Other runs, untracked text and separating empty lines remain byte for byte. New metadata rows use ordinary YAML block mappings at the existing list indent, retaining unrelated first-row values and comments; a flow list or another unsupported list form gives `AMBIGUOUS_PATCH` without rewriting it. Removing runs and joining runs are not available in this step.

Shell and tool forms share one schema. Every previously required field, including `text`, stays required; `moreParts` is additive and optional. Tool descriptions say to use following runs for different writers, retain one text for one writer, use `unknown` if unsure and ask no extra question. Request digests include all following runs; replay and recovery retain the prepared IDs, hashes and bytes.

Responses have `ok`, `profile`, build/runtime identity and their tool-specific
fields. A confirmed commit has `state: confirmed` and a historical `receipt`
binding target, operation ID, actor, request digest and
before/resulting revisions. A no-op returns `state: no_change`, `effect: none`.
Known pre-publication refusals return `ok: false`, a code and `effect: none`.
For a refused commit, `recorded: true` means a synchronised refusal record;
`recorded: false` proves that no record exists for that ID. An omitted field
makes no claim about recording. Lookup and recovery never carry `recorded`.

| Code | Meaning | Recorded or not |
| --- | --- | --- |
| `INVALID_UTF8`, `DUPLICATE_KEY`, `MALFORMED_YAML` | Invalid UTF-8, a duplicate YAML key or a YAML parse error | Eligible commit refusal; see below |
| `FRONTMATTER_MISSING`, `FRONTMATTER_UNCLOSED`, `UNSUPPORTED_YAML`, `ALIAS_REFUSED`, `NON_STRING_KEY` | Missing or unclosed frontmatter, unsupported YAML, an alias or a non-string mapping key | Eligible commit refusal |
| `SERVICE_MAPPING_UNSUPPORTED`, `IDENTITY_CHANGED`, `MAPPING_UNAVAILABLE` | Unsupported service metadata, a changed document identity or unavailable source ranges | Eligible commit refusal |
| `DOCUMENT_TOO_LARGE`, `PROPERTY_LIMIT` | Document or property-count limit exceeded | Eligible commit refusal |
| `INVALID_PROPERTIES`, `INVALID_PROPERTY_KEY`, `INVALID_PROPERTY_VALUE` | Conflicting property changes, an invalid key or an unsupported value | Eligible commit refusal |
| `PROPERTY_UNSUPPORTED`, `RESERVED_PROPERTY` | Setting an unsupported existing value or changing a protected name | Eligible commit refusal |
| `INVALID_PART_STATEMENT` | An invalid stated value or source notes outside the declared bounds | Before a journal write |
| `INVALID_BLOCK`, `INVALID_BLOCK_TEXT` | An invalid, repeated or uneditable block selection, or invalid replacement text | Eligible commit refusal |
| `EMPTY_CHANGE`, `AMBIGUOUS_PATCH`, `PATCH_VALIDATION_FAILED` | No requested edit, ambiguous byte ranges or a failed check of the resulting edit | Eligible commit refusal |
| `INVALID_LINE_ENDINGS` | Caller text mixes line endings, contains a lone carriage return, or uses CRLF outside an existing CRLF document | Eligible commit refusal; no file is changed |
| `DUPLICATE_IDENTITY` | The same document identity occurs in more than one file | Eligible after the digest; omitted before lookup |
| `IMMUTABLE_RESULT_CHANGED` | The separate immutable result no longer matches its pinned hash | Read refusal creates no record; also an allowed historical refusal code |
| `REQUEST_TOO_LARGE` | Request size or nesting limit exceeded | Eligible after the digest; `false` before it |
| `NOT_SAVED` | The before revision remains and no pending publication file is left; the edit was not saved | Settled refusal, replayed without publishing |
| `IO_ERROR` | A storage operation failed | Eligible before a journal write; omitted with `effect: unknown` after an attempted write |
| `UNRESOLVED_OPERATION` | A create finds different bytes at its recorded name; historical commit refusals remain readable | No new commit refusal; create retains its prepared record |
| `JOURNAL_CAPACITY`, `UNSUPPORTED_FILE` | Journal capacity exhausted, or a bounded read/journal entry is not a supported regular file | No new refusal record; recovery retains pending evidence at capacity |
| `FORBIDDEN`, `WRITER_BUSY`, `WRITER_UNAVAILABLE` | The actor cannot write, or the writer lock cannot be obtained | No new record; omitted |
| `SCOPE_MISMATCH`, `NOT_FOUND`, `READ_ONLY_RESOURCE`, `WORKSPACE_BINDING_CHANGED` | Wrong service/workspace, missing target or unavailable save history, read-only target or changed workspace binding | No new record; omitted before lookup |
| `UNSAFE_PATH`, `UNSAFE_ROOT` | An unsafe locator, linked path or non-canonical root | Omitted before lookup or after a journal write is attempted; otherwise `false` if absence is proven |
| `OPERATION_CONFLICT` | An admitted operation ID has a different request or target; another actor or consumer route gets NOT_FOUND | Existing record unchanged; omitted |
| `UNREADABLE_OPERATION` | An operation record cannot be read or does not have its required fields and values | No new record; omitted with `effect: unknown` |
| `READ_UNAVAILABLE` | An uncaught store failure reached the server, including raw I/O while locating the lock | No refusal record; omitted with `effect: none` |
| `PS_NOT_READY` (material add/lookup) | No connected learner workspace, including a store refusal of `WORKSPACE_NOT_PROVISIONED` | No new operation record |
| `WORKSPACE_NOT_PROVISIONED`, `INVALID_CATALOGUE`, `JOURNAL_UNAVAILABLE` | No connected store, an invalid synthetic catalogue or an unavailable journal directory | No new record; omitted |
| `CREATE_UNSUPPORTED`, `NAME_UNAVAILABLE`, `INVALID_OPERATION_ID` | Creation is unsupported, no free derived filename was found or the operation ID is invalid | No new refusal record; omitted |
| `CONFLICT` | The expected revision differs from the document revision, including the final Windows replacement recheck | A conflict record and complete conflict receipt, rather than a refusal record |

An eligible refusal is recorded only for a new commit ID after the actor, lock,
target and request digest are established, before any journal write is attempted.
It keeps the operation ID, target, actor, request digest, code and `effect: none`,
without request text or document bytes. If there is no room, or writing fails
before the record is renamed, `recorded` is `false`; lookup reports `NOT_FOUND` with no known save under that id. Read the document separately to see its current state. Once
renamed, a directory synchronisation failure leaves `recorded` omitted: lookup
may see the refusal although persistence is unconfirmed. An unsafe journal path
while starting a write also omits the field, even if no record was created.

Permission, lock, scope, editability and workspace binding are checked before
lookup. After those checks, a known ID is answered before a new request/document
check: an identical refused replay carries `recorded: true`, and a different
request gives `OPERATION_CONFLICT`, even if it exceeds the nesting limit.
Lookup and recovery return a stored refusal as `ok: true`, `state: refused`,
`effect: none` and its code. Records must have exactly their required fields,
a learner actor, a well-formed target and an allowed refusal code.

Each refusal must fit the remaining byte bound. After a prepared
record exists, raw I/O returns an unknown effect unless the unchanged before revision and absence of pending publication files establish `NOT_SAVED`; otherwise the prepared record remains
until replaced. If a conflict or confirmed record has been renamed but directory
synchronisation fails, lookup may see that terminal state with persistence still
unconfirmed. Creation uses its separate journal and does not report `recorded`.

A durable conflict outcome returns `ok: false`, `state: conflict`,
`code: CONFLICT`, `effect: none`, `currentRevision`, a historical conflict receipt
and plain Swedish and English text. The top-level `revision` is absent: no edit
was saved. The receipt's `revision` equals its `beforeRevision`; it carries no
resulting revision or `semanticRequest`. The client keeps its own request and
reads again before choosing a fresh save with a new operation ID. Its record keeps
the request digest, before/current/proposed revisions and original receipt metadata, with no
request text and no document bytes. A damaged save record or an unsupported record format returns `UNREADABLE_OPERATION` with fixed Swedish and English text; its contents are never returned. A new save refused before any write has `effect: none`; an unreadable record for a retained own-work operation leaves that earlier outcome unknown. There is no start-time old-folder guard and no automatic record migration. Consumers must inspect state, not just MCP/transport success.
Uncertain persistence returns `effect: unknown`; retain the original request.
Read current content separately after confirmation. A receipt never asserts
currentness, review, understanding or approval.

## File and metadata rules

UTF-8 Markdown plus YAML frontmatter is authoritative. Preserve BOM, LF/CRLF,
unknown/nested fields, comments and all unrequested bytes. The pinned `yaml`
library supplies source ranges; writes splice the original bytes and revalidate
the result. Full-document parse/stringify is not a preservation mechanism.
Ambiguous/unsupported input is refused, not flattened. Free writable values are
strings, finite safe numbers, booleans, null and flat lists. Nested values remain
readable, and their unrequested bytes are preserved. `propertyEditable: false`
marks values without supported UI editing; the consumer should also disable UI
removal for these fields. The service nevertheless accepts an explicitly requested
`properties.unset` of an unprotected nested free field. This flag is not a
service-enforced removal restriction. Protected suite names and `ps`, `parts` and `sek` remain
protected by the service from both setting and removal. Tags are string lists;
wikilinks remain literal values.

`ps`, `parts`, `sek` and existing suite-owned names `type`, `author`, `date`, `note_format`,
`note_id`, `edited_by`, `provenance` are protected from free-property operations.
These protected names do not require learner documents to follow another service’s schema.
Methodology metadata is not required. Date meanings are separately declared, never guessed from a field value.

Saved passages have no markers. Each `parts` row records its required non-negative safe integer `bytes` length and SHA-256 over the stored run, including its final line ending. Runs follow declaration order with one empty line between them, outside every run. One leading `# ` heading line and its following blank line are also outside the runs, including after a hand edit to that heading; a second heading belongs to the text.

Binding first checks the complete ordered byte walk, which can distinguish identical runs. Otherwise it searches paragraph starts for unique windows of the declared length and hash that end at a line end. Conflicting or repeated candidates are not selected. Search hashes at most 16 MiB, and more than 100 rows makes every binding ambiguous. A single unlocated row between located anchors receives the gap's non-empty text with `content_changed`; outer empty lines stay outside it. Several unlocated rows in one gap stay ambiguous and uneditable, while an empty gap is missing. Healthy neighbouring runs remain editable. Consequently a hand-edited single run remains editable except when its gap is empty or a binding budget is exhausted. Untracked Markdown is legal and remains untouched.

The old `<!-- sek:block:` marker is still refused in submitted text to prevent copying markers from an older file. Import admission retains its whole-file marker check. Marker lines already present in a `ps` file are ordinary text; neither binding nor the document view interprets or strips them. Reads never rewrite a file to repair its bindings.
External changes make affected bindings effectively unknown; read never repairs origin. Reading never adds a `direct` event row for a hand edit; a later save may record an observed hand edit to another file, without its text. The event log is not a complete history of file changes. Each `parts` entry contains `id`, `sha256`, `bytes`, `stated`, `basis` and `sources`. New parts use the supplied `stated` value, defaulting to `unknown`, and `basis: own_work_create`. A text change uses its supplied `stated` and `basis: own_work_commit`; without a supplied statement it resets to `stated: unknown` and `basis: user_edit_unproven`. Omitted sources retain the previous list; an explicit empty list clears it.

Read replies expose `stated` separately: a matching, unambiguous part gives its stored statement; a changed hash or unclear binding gives `unknown`. A hash mismatch gives `content_changed`. `sourceRefs` can contain source-note strings as well as seeded reference objects; non-empty unverified references give `sourceRelation: historical_or_unverified`. Effective origin remains `unknown` unless a part stated as `source` has a matching hash and its bytes and source reference verify against the seeded, hash-checked source; that verified part reports `origin: source` and `sourceRelation: exact_excerpt`. Stored authorship alone never establishes origin, and `recordedOrigin` is never returned. File self-consistency and ordinary typing are not authenticated proof of authorship.

A same-text block request with a different statement or source list is a real edit: revision, operation and update time change. When the stored hash and length match, the part hash stays fixed. When they no longer match after a hand edit, supplying either field binds the declaration to the current text: its hash and length are refreshed, omitted authorship becomes `unknown`, and its basis follows the text-change rule. A later hand restore of the original text therefore reads as `content_changed` with `stated: unknown`. On a matching row, a changed statement sets `basis: own_work_commit`; a sources-only same-text edit retains the existing basis. Equal values on a matching row, or both fields omitted with unchanged text, leave all bytes unchanged. A property-only commit leaves part declarations untouched. Reads never update the stored declaration to account for a hand edit.

Every newly saved text has a protected `ps` mapping with exactly nine fields: `id`, `origin`, `actor`, `operation`, `updated`, `created`, `metadata`, `writer` and `normalisation`. Revision is derived from whole-file bytes and never stored under `ps`. The identity and creation time stay fixed; each changed save updates the operation, UTC timestamp with milliseconds, trusted actor and software writer. Times are chosen before the journal record and the proposed byte hash is retained; replay and recovery never regenerate the document or its timestamps. An unchanged edit leaves all bytes intact. No Unicode normalisation is applied to text (`normalisation: none`); line-ending handling is described above.

The title heading is added once, outside the tracked part. If the supplied text opens with exactly `# title`, that first heading is placed outside the part rather than doubled. Later title-property edits leave the heading as it was. Neither `ps` nor `parts` is returned as an editable property.

Readable older files carrying the `sek` key are listed with their identity, title, name, `format: older` and `editable: false`. The separate read-only parser removes the old frontmatter and only a single ordered, non-overlapping start/end pair for an ID declared in `sek.blocks`, and only when the enclosed stored UTF-8 bytes match that block's `content_sha256`. The hash includes the original line endings and is checked before LF conversion. Repeated, unpaired, reversed, nested and crossing delimiters remain in the body. It keeps unrelated marker-shaped text, both whole lines in fenced examples and inline text, along with hand edits outside the former blocks. Read replies use LF line endings, `blocks: []`, `revision: null`, and `origin` and `stated` set to `unknown`; no stored authorship claim is reported as fact. Free properties exclude `sek` and are read only. List, read and commit refusal supply the same Swedish and English explanation. A malformed older mapping remains a damaged candidate without a target. Duplicate identities, including older/current pairs, select neither file. Damaged `ps` or `parts` candidates keep their protection against false deletion.

An older file is never converted in place. Commit and recovery refuse with `OLD_DOCUMENT_FORMAT` before making a journal entry; the saving parser still refuses the older format. The register has no older-file row. Only on her request, pass the returned visible body to ordinary `own_work_create` in her chosen folder, using a new operation ID. It chooses a new identity and an unoccupied filename, leaving the old bytes and modification time unchanged. Existing interrupted older records are not settled by this reader or used to republish text.

A hand edit inside an older block no longer matches its stored hash, so its markers stay in the read along with every edited line. A hand edit outside a matching block does not affect that block's delimiters. To save a hand-edited passage anew, the AI must pass the actual text without those markers, on her request, as the existing Swedish and English refusal explains. If the visible text contains other marker-shaped examples, reading preserves them. An ordinary fresh save then refuses with `INVALID_BLOCK_TEXT` and its supplied explanation; it does not silently remove that text. The original file remains unchanged. A readable older text near the file-size limit can also exceed the limit once new metadata is added to a fresh save; that save is explicitly refused and the original is kept.

## Publication and recovery

All participating writers share an operating-system workspace lock: a share-denying open on Windows and an advisory lock on macOS and Linux. The operating system releases it when the holding process ends; the Python helper also exits if its requesting process dies. Revalidate scope and identity under it.
Persist a closed format-2 commit record containing only identities, request digest and revisions, then prepare/synchronise a staged
file, recheck the revision, replace and synchronise the document/directory, then
confirm the compact record. No request, title property or document bytes are journalled. New commit records also retain the original filename, file ref, receipt time and producing instance as text-free receipt metadata. Older commit records lack that metadata and their receipts leave it null. For native filenames that cannot be represented by an admitted workspace ref, only ref and name are null; the receipt time and producing instance remain present, and native saving remains available. Creation records retain the original filename and file ref for their receipts, plus receipt time and producing instance. Do not return confirmed before both publications complete.

Same-ID requests must match actor, target and exact semantic request. Confirmed
replay returns the historical receipt without replacing current content. Prepared
replay stays unknown. Startup and pure lookup never repair journals or documents.
Explicit recovery confirms only a matching resulting SHA-256 and operation marker,
after sync, or settles `NOT_SAVED` when the before revision remains and no pending publication file is left; otherwise it retains unknown, or returns `UNREADABLE_DOCUMENT` when damaged service metadata prevents inspection. Proven deletion returns `NOT_FOUND`, `effect: none`, and replay or recovery of that operation under its owning store’s writer lock replaces the record with only `{format: 2, state: "deleted", operationId}`. Pure lookup reports absence without rewriting records. A fresh commit whose expected revision matches the current file proceeds without a document block. Before its publication, under the writer lock, it closes each earlier prepared record for that document using the current bytes: proved publication is confirmed, proved unchanged-before bytes with no pending publication become `NOT_SAVED`, and other evidence closes as internal `unconfirmed`, exposed as an unknown outcome with no receipt. Original target, caller and request digest remain. This internal closure does not grant another route permission to inspect or recover the old id. Stale revisions still conflict and current bytes are checked again before replacement.

On every write’s acquisition of the writer lock, cleanup removes identified service temporaries on all platforms: `.replacement-*` and `.p-*` in the own folder, `.pending-*` and `.p-*` in the commit and creation journals, and `<id>.json.pending-*` and `.p-*` in the material journal; a two-link publication temporary is removed only when its recognised name and matching regular-file identities prove its destination, while arbitrary multi-link entries and cleanup failures are skipped silently. Cleanup never refuses a save. Ordinary dotfiles stay. A local material read that encounters a proved completed publication pair takes the existing writer lock and removes only that extra temporary link before listing or reading the file. Clean reads create no save-journal structure; no read confirms or rewrites save history, and box reads remain read-only. If the pair cannot be removed, the read reports unavailable rather than claiming the complete file is absent.

There is no record sweep. A deleted file’s text-free record stays until that operation is replayed or recovered by its owning store. A prepared create whose name is occupied or whose file was edited retains its prepared record and name until replay can resolve it; an unrelated save does not clear it. Unreadable service documents, matching duplicate identities and broken bindings never prove deletion; a rename preserves the native identity. Ordinary notes without a `ps`, `parts` or old `sek` key, PDFs and subfolders do not prevent proof of absence. A folder replaced between sessions by an empty folder of the same name looks like deletion to a replay. The recovery and fresh-save settlement above apply to interrupted edits. A client draft held only in the AI client can be lost in a crash or restart.

The commit journal retains at most 1,000 operation records and 32 MiB without pruning. Count actual stored bytes, excluding identified service temporaries, and admit the closed prepared or terminal record before publication; confirmation shrinks prepared records. Refuse capacity without a document
write. Limits: 256 KiB per document, 512 KiB per request, 50 free properties,
128 characters per property name and 100 list items. A missing/corrupt journal
cannot be treated as permission to duplicate a write.

The writing model uses a local file system, cooperating service writers and
external editing while service writers are stopped. See the [Windows validation evidence](WINDOWS.md#validation-evidence). See the [platform boundaries](WORKSPACE.md#platform-boundaries) for its link and durability limits. Arbitrary simultaneous
Obsidian/sync writing, power-loss guarantees, distributed roots, production actor
provisioning and hostile filesystem/journal tampering are not established.
General create/move/adoption, real AI, course setup and metadata-family adoption
are outside the synthetic developer route. Never connect an existing trial folder to that route.

## The learner's folder in the production launch

The production local launch with `--bundle method-manifest.json` (see `TRIAL.md`) serves the own-work tools over the learner's folder once `init_workspace_sek` has created and bound it; `--workspace-parent` is optional. The seed tool and `--workspace` mode remain a separate developer route. The learner's folder has no synthetic marker: the vendored init basis lists `.sekundanten-workspace.json` among the service markers and scans the whole folder tree for them, so such a file anywhere inside would make the workspace read as an overlap. Instead:

- With `course` and optional `folder`, documents are the regular managed Markdown files directly in that course folder. Without those fields, they are directly in the layout's own-material folder, whose name the server reads from the init configuration (component `own`, folder `Eget material`, meaning own material). A writable document carries the service's `ps` and `parts` mappings; readable older `sek` documents are listed separately as read only. An ordinary file the learner writes by hand without that mapping and a hidden file are not listed. A damaged service-mapping candidate, including an unclosed header or an oversized document with a service key in its bounded prefix, stays named with its relative path, `editable: false`, a bounded diagnostic code and Swedish/English advice to check it in an editor. Its row invents no target, revision or title. A read of an identity that cannot safely be ruled out returns `UNREADABLE_DOCUMENT`, rather than claiming the saved file is absent; healthy neighbours remain readable. Listing and reading do not repair files or rewrite history. A document identity found in two files (a copy made in Finder) selects neither; only that target is refused as `DUPLICATE_IDENTITY`, and unrelated saves remain available.
- The workspace ID is the UUID of the init marker's workspace identity. The verified inbox upgrade refreshes the running connection and save stores automatically; other changes to `.sekundanten.json` refuse further operations as `WORKSPACE_BINDING_CHANGED`.
- The commit journal is `_system/own-work/journal/` and the create records are `_system/own-work/created/`, created with mode 0o700 on the first authorised write. Connection and reads create no save-journal entries; local calls after binding write the separate call log; an absent journal is empty for historical lookup.
- The creation journal has separate limits of 1,000 records and 32 MiB, reported as `limits.creationJournalRecords` and `limits.creationJournalBytes`; `journalRecords` and `journalBytes` describe the commit journal. Both count stored bytes excluding identified service temporaries; creation capacity reserves the full prepared record before publication, including retained receipt metadata and a prepared-only marker that makes confirmation shrink; that reservation survives interruption and other saves. Capacity is refused before publishing a new document, without pruning records; an exact confirmed replay remains available at capacity.
- `own_work_create {operationId, title, text}` saves a new text as one document with a free title property and one or more tracked passages whose origin is `unknown` (basis `own_work_create`): text arriving through the model does not establish authorship. The create record names the trusted `learner` actor and binds the AI's request with a digest; it does not record independent confirmation of the learner's decision. The program takes the AI's word that she decided to save and asks no further question. Save events keep `confirmedBy: null`. A confirmed result establishes the file write, not her decision. The method texts govern when a save should be requested, one document per call. The file name keeps Unicode letters, including å, ä and ö, in NFC form. Characters that cannot be used in portable file names become spaces; format controls and lone surrogates are removed. Leading dots and spaces, trailing dots and spaces, and the metadata prefix `~$` are removed. The base is bounded to 100 characters and 240 UTF-8 bytes, with `Utan titel` when nothing is left; Windows device stems gain the prefix `file `. The final destination passes the writer’s name checks before a record is written; a refused name has `effect: none` and leaves no prepared record. NFC-normalised, case-insensitive comparisons and a native file-system check detect collisions, which gain ` 2`, ` 3` and so on rather than replace a file. Names already on disk are never renamed. The create records sit beside the commit journal, not in it. A text-free format-2 record is prepared first, the first call creates the file exclusively from memory and synchronises it, and the record is then confirmed with its original filename and file ref retained as receipt metadata. A replay resolves the live name by document identity and never republishes: it confirms only an existing matching prepared file, or returns the historical confirmed outcome while the object exists; a missing prepared file returns `NOT_FOUND`, `effect: none`, with a bare tombstone. An unchanged replay never recreates a deleted file; the same ID with another request is `OPERATION_CONFLICT`, and a different file already at the recorded name is `UNRESOLVED_OPERATION` with `effect: unknown`.
- There is no immutable result, so `own_work_result_read` is not offered there, and no seeded source, so no block is verified as an exact excerpt.
- The process actor is `learner`. A chat client acts for the learner on an explicit request. The AI route can list and read the learner's own texts; `observer` cannot save. `--own-work-actor` stays refused outside workspace mode.

Before the learner's folder exists, or after the runtime check reports it unbound, every own-work tool answers the store's `WORKSPACE_NOT_PROVISIONED` with `effect: none` and no runtime ID; a folder reported `bound-degraded` answers `WORKSPACE_BINDING_CHANGED`.

A lost save reply can now be settled by its retained `operationId` alone through `operation_lookup_sek`, the same tool used for imports, covering both new texts and edits. No save reply or document target is needed. When the folder is connected and saving or importing is offered, shell describe declares one `name: "lookup"`, `kind: "read"` action in the workspace scope's `operations` list, with the `{operationId}` input schema. This interim read kind allows discovery before an operation ID exists. Shell describe keeps the new-save operation declaration (`operationIdField: "operationId"`). A creation reply with an unknown effect also declares a bound `kind: "lookup"` action for `operation_lookup_sek`, carrying the retained `operationId` and binding that same id in `args`.

Edit lookup returns the original native receipt and caller from its recorded target, with no text and without replacing the caller with the current connection. Confirmed edits, conflicts, unchanged edits and recorded refusals are settled; a prepared or closed-unconfirmed edit stays `UNKNOWN`. A reused ID found in more than one journal stays `UNKNOWN` rather than selecting the wrong receipt. Native request digests stay native; lookup does not reclassify them as family file-write digests.

Creation lookup returns the historical confirmed ID, target and revision, with no document text or another actor's evidence. New creations also carry a durable family-shaped `receipt` on save, replay and lookup: the original operation ID, native request digest, `outcome: "confirmed"`, stored-file SHA-256 as `revision`, original file `ref` and `name`, actor, preparation timestamp, producing instance and workspace. The record retains this metadata, never document text or a title property. Receipt names and refs remain unchanged after a rename; the native structured `target` resolves the live document, and native reply fields remain for existing clients. The other nullable receipt fields, including `scan`, are null. A tombstone retains no filename or ref. Legacy receipts use only a recorded selector and its exact final name segment, with `at` and `instance` null when absent; older structured identity targets cannot yield a file ref, so those records keep their native confirmation with `receiptUnavailable` instead of invented history. Lookup never upgrades records.

A never-seen ID returns `NOT_FOUND`, `effect: none`; a prepared record returns `UNKNOWN`, `effect: unknown`, because publication may still be in progress. A confirmed record with an absent file or a tombstone returns `NOT_FOUND`. An unreadable record returns `UNREADABLE_OPERATION`, `effect: unknown`, rather than claiming absence. Unrelated additions during a settled lookup do not invalidate a valid document mapping; a changing snapshot cannot prove absence. Duplicate identity or another failure to establish the outcome returns `UNKNOWN`, `effect: unknown`, with a bound lookup action and fixed Swedish and English text. Lookup never publishes or rewrites a record and takes no writer lock; a prepared save therefore cannot be declared absent. The separate local call log may still record the lookup call. With imports enabled, lookup preserves import readiness and validation: before set-up it returns `PS_NOT_READY`, even for malformed input; connected malformed requests return `INVALID_INPUT`, `effect: none`, with workspace and reason. Import-owned outcomes retain their existing precedence when the save store cannot connect. When both journals can be read, a matching native save makes the ID ambiguous and the lookup stays unknown. Otherwise, a store-wide failure that may hide a saved creation returns `UNKNOWN`, `effect: unknown`. Without imports, native validation supplies Swedish/English person text.

Own-work tools accept either a bare workspace UUID or the `workspace:<uuid>` reference returned by init and the tree surface, both in `workspaceId` and in `target.workspaceId`. The server normalises the reference before looking up documents or operations, so retries using either form have the same meaning. `operationId` is a UUID generated by the caller, one per new operation; preserve it and the request for retries and historical lookups. Malformed identifiers and revisions receive a plain refusal.

Course selection accepts either a bare course name such as `Biologi 1` or its canonical folder `kurser/Biologi 1`; replies and receipts use the canonical folder. It uses the optional `course` and `folder` fields on creation, listing, reading, commits and native operation tools; see [course work and folder creation](WORKSPACE.md#work-and-folders-in-a-course). The course’s save receipts include `course` and `folder`, and id-only lookup resolves their retained destination. Receipt `folder` is relative to `course`, as in the request: an empty string means the course itself, and null means no course folder applies or no original ref is retained. Folder-creation receipts name the relative parent in `folder`; their `ref` names the created folder. These historical fields are derived from retained refs and do not change journal records. The text-free native journals and writer lock remain shared in the study folder. `course_folder_create` has its own bounded journal in `_system/own-work/folders/` and never recreates a deleted folder. It is a native action, separate from the proposed family `folder.create`. Optional `kind` names an id from the repository-root `course-kinds.json`, whose names and descriptions can be changed without a code change. Kinds are stored in `<course>/_system/folder-kinds.json`, ignored by older versions. An untyped folder works as before. After a kind write error, the reply reports the kind as recorded only if a single read-back confirms it, and the created folder stays usable in every case.

New courses use the English folders listed in the [course layout](WORKSPACE.md#courses-init_course), with `layout: "2"` in `_system/kurs.json`. Earlier courses keep their Swedish folder names and work as before; nothing is moved or renamed. Each course protects its own top-level reserved folders: `_system`, `method`, `context` and `manifesto` for a new course, and `_system`, `metod`, `kontext` and `manifest` for an earlier one. The study-folder level remains `kurser`, `mallar`, `min-riktning`, `portfolio`, `Eget material` and `Osorterat`. A course's `journal` holds the learner's own writing; the operations journal remains under the study folder's `_system/own-work/journal`.

A new study folder installs all 36 method library files in `mallar`; a new course copies them into `method`, keeping the ten flat destinations and using library subfolders for the other 26. Existing study folders and courses are not changed and keep what they have; a new course in an older study folder copies only its recorded templates. Saves remain refused throughout the reserved `method` folder, at every depth.

`course_overview` lists a selected course by kind and date, with at most 100 entries per folder, newest first among those inspected. For its listing, it inspects at most 2,000 directory entries per folder, including withheld names. It reports `truncated` when the scan or the 100-entry reply limit leaves entries out, and `present: false` for a kind without a folder. It expands at most 200 own folders; `ownFoldersTruncated` is true when own folders are omitted or the course-folder scan could not establish that all were seen, and false otherwise. These limits apply to the overview listing; checking the course location first still reads all names in the study folder and in its courses folder (`kurser`). In a truncated folder, names are checked for ambiguity only among the inspected entries; reading with `file_read_sek` still refuses an ambiguous name. It writes nothing, and its call-log line holds no path. Use the same Sekundanten version on every computer that shares a study folder. In a study folder set up by 0.0.20 or later (its `mallar` folder has subfolders such as `processes`), Sekundanten 0.0.19 can read files and can create a course, which then gets only ten method texts, but it refuses to save your work, at the study-folder level and in every course. Sekundanten 0.0.19 was a test candidate that was never released. This was tested with 0.0.19; earlier versions were not run and are expected to behave the same. In a study folder set up before 0.0.20, earlier versions read and save as before. There, versions before 0.0.19, including the released 0.0.16, can also save into the `method`, `context` and `manifesto` folders, and their subfolders, of courses created by 0.0.19 or later, which 0.0.19 and later keep closed.

In a connected learner folder, a confirmed `own_work_create` adds the factual Swedish `message` “Sparat: <filename> i Eget material.” A confirmed `own_work_commit` adds “Ändringarna är sparade i Eget material.” These lines also accompany historical confirmed replays while the document still exists; they describe the recorded save without asserting that its content is unchanged. A direct own-work read returning `NOT_FOUND` says “Filen hittades inte.” / “The file was not found.” A save, edit or historical lookup returning `NOT_FOUND` instead says the save cannot be found and asks her to look in the study folder. That wording covers unseen ids, tombstones and confirmed saves whose files are absent: it does not deny a known earlier save or infer whether the document changed. A fresh save needs the learner’s new decision and a new operation ID. Conflicts, refusals, unknown outcomes and `no_change` carry no save-confirmation line. With a selected course, these messages name the selected course folder instead. Synthetic workspaces do not claim to be Eget material.

If import records cannot be read or validated, tree listing still lists admitted files and gives a fixed `UNREADABLE_OPERATION` warning. File reads give the same warning and use evidence record by record: a valid record still supplies its scan and media-type markings, while a file without valid markings is returned byte-for-byte as an opaque base64 attachment. If the whole journal is unreadable, no record supplies markings. No invalid record supplies fields or text. Saves and historical lookup that require that evidence refuse with `UNREADABLE_OPERATION`; unrelated files remain readable.

## AI requests and memos

The box shell can save an AI request about an opened ordinary file or the whole study folder, save a memo and drop an open request. The box AI-client connection reads the same bound study folder and can mark a request done or dropped. The direct local AI-client connection offers those reads and dispositions and can save memos in its connected folder. Ordinary local shell, Reader, experiments and other bridges gain no notes tools. General study-file saving, importing, set-up and course creation remain unavailable in box mode. The supplied `box` and `box-developer` placements record no new usage log; explicit box logging has a separate [notice and choice contract](../README.md#box-connections).

The study-root folders are `AI-uppdrag` or `AI requests`, and `Memon` or `Memos`. The first authorised write records the language-selected names in `_system/notes/config.json`. Later language changes do not rename the folders. Reads and describe create no notes folders or private notes records. These folders are separate from a course's `notes` folder. Missing notes folders give an empty list; unsafe existing folders are refused. Their files are also visible through ordinary workspace reads.

An AI request is a neutrally named timestamp-and-UUID `.md` file. Its header, between `---` lines, is JSON in the YAML-compatible subset, with `format: "sek-ai-request-1"`, `id`, `createdAt`, `state`, `target` and `provenance`. A file target holds its workspace-relative path, full raw-file SHA-256 revision and the viewed byte range, or `range: null` for a whole read. A workspace target holds the workspace reference. Provenance records the writing tool, route and client label; it does not prove a person's identity or authorship. The submitted words follow the header exactly, preserving Unicode, spaces, CR/LF and the absence of a final newline. The original file is neither copied nor changed. Partial viewing is disclosed: “Only part of the file is shown. The request records which part you saw and the file's revision. The rest of the file is not copied.”

A memo is a neutrally named timestamp-and-UUID `.txt` file containing only the submitted UTF-8 words, unchanged. Its private sidecar is `_system/notes/memos/<id>.json`, with `format: "sek-memo-1"`, id, creation time, content hash and writing provenance. This sidecar is inside service metadata, separate from the visible text; it is not an adjacent `.ps.json` import sidecar. No title, heading, authorship statement or source statement is added.

Requests begin `open` and can become `done` or `dropped`. A state change checks the request file's current revision and replaces only its header metadata, retaining its exact words and target. Closed requests remain stored and readable. The supplied explanation for done is: “The AI request is marked as done. Its words are kept. Marking it does not change the file it concerns.” Done records a disposition; it certifies no educational result and permits no other operation. Dropping asks: “Drop this AI request? Its words are kept, but it will no longer appear among open requests.” The alternative is “Keep open”.

`next_step_sek` reads open requests oldest first, showing complete words, recorded target revision/range and evidence of a changed or missing target. It changes no state and calls no other tool. Request lists include all states; memo lists show newest saved first. Each list returns 1–100 rows, default 50, with coverage and a continuation where available. It inspects at most 1,000 candidates and reads at most 512 KiB per call, with at most 64 KiB per note. Unreadable, invalid or oversized entries are counted, never silently truncated into replacement words. Incomplete coverage does not establish that there are no open requests or that the first displayed request is globally oldest. Unknown ordinary files remain available through workspace reads.

Keep the save ID when a reply is lost. Identical replay on the original route returns the retained outcome without another copy, even if a target has since changed. Changed words, target, revision, range, workspace or operation type with the same ID conflict. A fresh request about a file checks its current revision before publication; an external program can still change it after that check. `operation_lookup_sek` checks the same ID on the original route. A different route cannot replay or look up that operation; the AI client instead reads the requests in the shared study folder.

Private `_system/notes/operations/<operationId>.json` records retain the request digest, destination, before/output hashes, route and prepared or settled outcome, without the submitted text. A notes-only Node lock coordinates cooperating writers on the same host and namespace. These records are separate from own-work save journals. Recovery verifies complete existing bytes and never republishes a missing or deleted note or invents its words. An ambiguous publication remains `unknown`. A confirmed memo body with an unconfirmed sidecar is reported explicitly: “The memo's text is saved at {path}, but its supporting save record could not be confirmed. Check the same save ID before saving again.” Other uncertain saves say: “It is not possible to tell whether the save completed. Keep the text and check the same save ID before choosing to save again.” The placeholders are replaced by the service; these sentences come from [notes-texts.ts](../src/notes-texts.ts).

New notes publications have content-free events. Event recording and publication are separate, so interruption can leave an event gap. Local direct client calls also join the ordinary call log and, when eligible in developer mode, the existing usage log as `unknown` document kind. The supplied `box` and `box-developer` placements add no usage rows; explicit box logging follows the separate [notice and choice contract](../README.md#box-connections), recording notes publications as `unknown` too. Request words are saved in the visible request file, never in the private operation or call/event records. A successful SDK check establishes software behaviour; [the intended-client trial](TRIAL.md#ai-request-and-memo-trial) must still check the hand-off controls and the same-workspace next step.

## Material imports

If the AI does not hold a file’s exact bytes from the client, it asks you to put the file in `Osorterat` yourself. The AI must never retype or re-encode a file. Strict base64 remains available for clients that send exact bytes. A file you place yourself has no entry in the event log; later reads can still appear in the call log. Saving your own text through `own_work_create` works as before.

The normal local reviewed-bundle launch on the shell route declares `material.add` on Osorterat
through `material_add_sek` only when the connected destination would accept an add.
Before setup, or when the destination is unavailable, it omits the add operation and accepting limits; the inbox
reference remains declared. Once the folder is connected and saving or importing is offered, it declares `lookup` on the workspace through `operation_lookup_sek` for both saved texts and imports. Completed receipts for earlier imports in Eget material remain
readable through lookup; new imports use only Osorterat. The local client can list and read the learner's own texts; it uses the issued inbox folder ref from `workspace_tree_sek` for an import's `under`, without calling describe.
The box entry offers reads and the separate bounded notes operations above; it
offers no material import. That tool selection does not protect or hide learner content. Where adding is available,
shell describe returns the
opaque `addTarget`, `createNames: "derived"`, a 1 MiB `addLimit`, seven-day
`receiptRetention` and the explicit `accepts` list. The accepted types are
plain text, Markdown, CSV, TSV, HTML, JSON, PDF, XML, YAML, PNG, JPEG, GIF,
SVG and application/octet-stream. Other well-formed media types receive
`UNSUPPORTED_FORMAT`; ordinary format and destination checks still apply.

With no [gatekeeper](../README.md#data-and-privacy) running, an otherwise valid
import is accepted with
`scan: "unscanned"`. Shell and box describe declare `cleanupAmendment: "0.0.14"`, identifying
the shared import-policy revision that permits imports without a running
gatekeeper and requires the unscanned marking and notice. It is a policy
revision, separate from the Sekundanten software version. Shell and box describe supply
`personTexts.gateNotRunning` in Swedish and English; confirmed import and lookup
replies include the same fixed contract notice. It informs without requesting confirmation. The teacher and pupil are responsible for the real data they choose to use.

`PS_NOT_READY` means that no learner workspace is connected; add and lookup
return it before setup, without creating an operation record. This code also
maps a store refusal of `WORKSPACE_NOT_PROVISIONED`.

No gatekeeper is connected in this implementation, so `GATE_UNAVAILABLE` is
never returned. The shared contract reserves it for a running gatekeeper that
fails to return a valid verdict, for example after a timeout or an error.
Tests use fabricated data. Scan markings and
receipts survive replay, process restart and lookup; historical profile evidence
remains in old records without controlling acceptance. No run profile or developer
bypass mode is required or displayed. The optional `--add-hash-limit 1` lowers the
read hash limit for bounded probes and accepts integers from 0 to 1048576.

Imports require a lower-case UUID, the unchanged `addTarget` as `under`, an NFC
name without path/control characters or a leading dot/underscore, and exact file bytes.
`encoding` accepts `base64` (the default) or `utf-8` for well-formed Unicode text,
preserving spaces and line endings. The optional `mediaType` is a lower-case bare
type; when omitted, it follows the [import type rules](WORKSPACE.md#import-types). Optional `source` accepts exactly `own` or
`excerpt`, with an optional string note. Source notes are digested and discarded.
Unverified excerpts retain origin `unknown`. Native `ps`, `parts` and older `sek` mappings and block
markers are protected; imported bytes cannot mint managed document identities.

Binary, plain-text and Markdown imports are stored byte-for-byte as ordinary files
in `Osorterat`. Imported names retain their extension only when it is on the fixed list of ordinary document, image, audio, video and data extensions, or matches the declared media type. Otherwise the declared type’s extension is appended (for example, an opaque `k.zip` becomes `k.zip.bin`); names without an extension stay unchanged. Admitted names keep å, ä, ö and punctuation; collisions receive a numeric suffix. Windows reserved names and trailing dots are refused. `application/octet-stream` stores other file types unchanged as opaque, inert bytes. Photograph metadata, including Exif and GPS, is stored unchanged. Publication is exclusive
and never overwrites. A prepared retry never republishes: it confirms only an existing file with the recorded hash. A present file with different bytes gives `OPERATION_DRIFT`, `effect: unknown`, and a retained receipt with reason `INCOMPLETE_PUBLICATION`. The reply names the possibly incomplete file and leaves its bytes untouched; a new id can save a complete copy under a different name. A proven missing file, directory collision or oversized replacement instead gives `NOT_FOUND`, `effect: none`, and a bare tombstone. The material store clears names and refs only on replay, never during an unrelated save or pure lookup. Added files are reached through `workspace_tree_sek` and
`file_read_sek`, using the receipt's stored name and opaque ref. They do not join
`own_work_list` or the managed Markdown editing tools.

Imports share the native workspace writer lock. Content-free pending evidence,
origin `unknown`, historical profile evidence where present and receipts live under
`_system/own-work/material/`, withheld by the read surface. Neither submitted
bytes nor source notes are journalled. Limits are 1000 records, 32 MiB excluding identified service temporaries and 16 KiB
per record, with receipt space reserved before publication. Receipts remain after
seven days as expiry evidence; expired IDs never execute again.

Same-ID replay binds the JSON Canonicalisation Scheme SHA-256 digest, including ignored extension members.
A different request is `OPERATION_MISMATCH`. Lookup of an unsettled ID is
`UNKNOWN`; identical replay confirms only matching existing bytes and never republishes.
A readable prepared file with different bytes returns `OPERATION_DRIFT` with an unknown outcome and is kept. Only a proven missing file, a directory collision or an oversized replacement returns `NOT_FOUND`, `effect: none`, and a bare tombstone; an unreadable file retains its plan with an unknown outcome.
A competing import is `BUSY` while a plan is pending. If the first publication meets an occupied destination with
different bytes, the operation is refused as `NOT_WRITABLE`, `effect: none`; no submitted bytes are saved. Lookup returns settled receipts with
`ok: true` even for refusals and drift; check `receipt.outcome` before showing a
save confirmation. Historical access rechecks authority, target and result
admission; inaccessible records are indistinguishable from never-seen IDs.

Imported names retain their extension only when it is on the fixed list of ordinary document, image, audio, video and data extensions, or matches the declared media type. Otherwise the declared type’s extension is appended (for example, an opaque `k.zip` becomes `k.zip.bin`); names without an extension stay unchanged. Imports store bytes unchanged. `application/octet-stream` imports are served as inert attachments. Compatible text declarations and text suffixes read as text, as do extensionless text imports; other filename/media-type mismatches are served conservatively as inert bytes.
HTML files with a `.html` or `.htm` suffix and SVG files remain accepted, but file reads serve them as `text/plain` with
`disposition: "attachment"` and `inert: true`. Consumers must keep them as text
or attachments and must never render them as active HTML or inline SVG. Shell and box describe
declare this policy in `importedMedia`. Imported text remains untrusted input
for AI consumers. Bytes are stored unchanged. Encoded input longer than the
maximum base64 representation of `addLimit` is refused as `INVALID_INPUT` before
decoding, digest calculation or journal creation. A decoded size beyond the limit
within that encoded bound remains a recorded `TOO_LARGE` refusal.

On macOS and Linux, material imports open every ancestor in Node with `O_DIRECTORY` and the
platform no-follow flag. They retain workspace and import-destination directory
identities from binding and check the held and named directory identities immediately before and after
exclusive creation and journal rename. Darwin uses `O_NOFOLLOW_ANY` for opening
paths; other platforms use `O_NOFOLLOW`. A mismatch after publication leaves the
operation unknown and keeps its evidence. On Windows, imports check ancestor directory identities before and after publication without holding directory handles; see the [platform boundaries](WORKSPACE.md#platform-boundaries). No additional runtime dependency is introduced.

This remains the store's cooperating-writer and sequential-external-edit model.
Node exposes no descriptor-relative rename: a same-user process can still swap
an ancestor between the final check and the rename syscall. The subsequent
check detects the mismatch and returns `UNKNOWN`, but cannot undo a redirected
rename. On platforms without Darwin's ancestor no-follow flag, the corresponding
check-to-open window also remains. This is not an unconditional invariant against
a concurrent local adversary.


## Actions in declarations and file listings

On the local shell route, `describe_workspace_sek` offers `own_work_create` as an
operation action only while the same checked own-material destination required
by the writer is established. Its Swedish and English wording describes saving
her text, a fresh caller-generated UUID for each new act, the same request and ID
only for a retry, a fresh decision and ID after `NOT_FOUND`, and stopping to ask
her after `UNRESOLVED_OPERATION`. The existing confirmed creation reply contains
`target`, `revision`, `name` and `folder`; it does not use the import receipt envelope.

Each available folder component in local shell and default box describe has a labelled `tree.list` action bound to its issued
folder reference and workspace scope. Box describe also offers browsing from the study-folder root. Each listed file has a labelled
`file.read` action bound to that file's issued reference, with `internal: false`
on public local listing entries. Folder and file listing actions remain available on both routes. The voluntary context method guide comes through `init_context_sek` on the local client route; shell and box describe carry no context method action. The existing local workspace read and save forms retain JSON Schema
draft-07 input schemas matching their tool inventory schemas. Schema titles are
English; action `fieldLabels` supply Swedish and English separately. Notes and
bound box read forms use JSON Schema 2020-12. Fixed box read forms restrict the
inventory schema to the properties used by their bound arguments. The save
action carries a separate bilingual save-policy description and also supplies
`operationIdField: "operationId"` and `effectClass: "change"`; older readers may
ignore those optional fields. Existing name-only scope inventories are retained.
These additions do not declare full
v0.0.17 adoption. The box shell offers separate actions to save AI requests and memos and drop requests; its AI-client route offers request done/drop. Both box routes offer request and memo reads, and the shell also offers the read-only service course. These bounded notes actions do not permit general study-file saving. The synthetic route offers no new save action.

New material imports also attempt an adjacent visible `.ps.json` sidecar without altering the imported bytes. Its chosen metadata and confirmed receipt status are described in [workspace reading and sidecars](WORKSPACE.md#imported-file-sidecars). These JSON files never become native own-work documents, and earlier imports are not migrated.

The private [workspace register](WORKSPACE.md#derived-workspace-register) is rebuilt after confirmed writes and never decides whether a text can be saved or read. A later save may record an observed hand edit in another file as a `direct` event; the original block and bytes remain untouched. A hand edit followed by no save has no such line, and read flows add none. Repeated edits before a tool writes that file give at most one uninterrupted observation; the log is not a complete list of hand edits. A hand edit in the file currently being saved cannot be reconstructed after its write and receives no invented line. Concurrent rebuilds or an interruption between a direct line and register publication may duplicate an observation. Register limits or failures leave the completed save and its reply unchanged.
