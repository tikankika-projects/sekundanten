# First trial and optional workspace reader

One launch for you in Claude Desktop gives you method delivery from the reviewed production bundle and your folder, created only after you say yes. The ChatGPT desktop app was also tried on macOS with Sekundanten 0.0.33 on 2 December 2026; see the [ChatGPT desktop guide](CHATGPT.md). A log in that folder records which texts Sekundanten prepared; it does not establish receipt by the AI. NOVA is a separate, optional program that can read your Sekundanten workspace. You can use Sekundanten in your chat client without it.

For now, Sekundanten is only for pupils aged 18 and over. Connecting the service is the teacher’s act.

## Claude Desktop bundles on macOS and Windows

Ask your teacher to set it up with you; Sekundanten is for pupils aged 18 and over. Follow the [installation guide](INSTALL.md): on Windows, before you install the new version, copy any old usage-log files you want to keep as described in step 2. Sekundanten may delete them at its first start without copying them. Open **Settings → Desktop app → Extensions → Manage**; if you are updating, uninstall the earlier extension first. Drag the file onto **“Drag .MCPB or .DXT files here to install”** and click **Install**, accepting the unsigned publisher warning; read the usage-log warning and untick Developer mode if you do not want it; quit Desktop completely and reopen it with a new chat. Ask **“Start Sekundanten and tell me its version.”** Check **0.0.35** and the logging notice, then choose a study folder on the computer’s own disk. Developer mode starts ticked in this test version. There is one file per platform: `sekundanten-0.0.35-macos-test.mcpb` for macOS and `sekundanten-0.0.35-windows-test.mcpb` for Windows, both test versions with Developer mode ticked by default.

The [route table](../README.md#status-and-maturity) records which installation tests are established. Building and automated checks do not establish readiness in Desktop.

## Teacher and installer checklist

Follow the [checksum, runtime and installation checklist](../README.md#teacher-and-installer-checklist) before giving the installation file to the learner. The release page supplies the attached file and its SHA-256; compare with `shasum -a 256 <downloaded-file.mcpb>` on macOS or `Get-FileHash -Algorithm SHA256 <downloaded-file.mcpb>` in Windows PowerShell. If the values differ, do not open the file; download a fresh copy and compare again. If it still differs, use the [GitHub source installation](../README.md#developer-installation-from-github).

The [MCPB 2.1.2 documentation](https://github.com/modelcontextprotocol/mcpb/blob/v2.1.2/README.md#language-choice-recommendation) says Desktop includes Node.js, without specifying Node 24. This bundle declares Node 24.11 or later; use Node 24. If Desktop’s built-in runtime is older, install Node 24 and ensure the extension launches it. The compatibility declaration does not install or upgrade Node. If your Desktop version cannot select a suitable runtime, use the GitHub source installation and [launch line](#launch-line) with the full path of your Node 24 executable. A successful build or SDK smoke check does not establish that the extension works in Desktop.

Both files use the local client route with the Node writer lock, infer the client label from MCP client information, and keep diagnostics under the resolved state folder. At installation, both bundles start with Developer mode ticked and show the usage-log warning. Read it and untick the option if you do not want this log. Both files are test versions with Developer mode ticked by default. The GitHub source installation remains the developer route. The maintainer can build a checkout of the candidate with `npm run package` for macOS and `npm run package -- --platform win32` for Windows.

## Build

From the checkout root, with Node.js 24.11 or later (the LTS line):

```sh
npm ci --ignore-scripts
npm run build
sekundanten_logs="${SEKUNDANTEN_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/sekundanten}/logs"
mkdir -p -m 700 "$sekundanten_logs"
chmod 700 "$sekundanten_logs"
```

The `chmod` also corrects an existing diagnostics directory; `mkdir -p` alone does not change its permissions.

Use Node 24 for production (24.11 minimum). Later major versions are allowed by the package but have not been checked. Node 22 is below this release’s minimum requirement of Node 24.11. The service connects through local stdio. Windows support is still being tested. On macOS, placement `local-macos` passes `--writer-lock node-only` and needs only Node: an inconclusive or failed Node lock check, or a failed native open, refuses saving with `WRITER_UNAVAILABLE` rather than using Python. Contention retains `WRITER_BUSY`, and reading remains available. Direct launches default to `--writer-lock auto`: the Python helper is then a fallback if the Node check is inconclusive or the native open fails without contention. Windows saving uses Node and does not need Python. Linux keeps the Python helper. On Linux and in the macOS fallback the service resolves `python3` from PATH before execution. When using Python it validates the interpreter with isolated imports (`-I -S`) in a private service-created temporary directory. For the Python route, set `SEKUNDANTEN_PYTHON` to an installed Python executable to select it explicitly; an invalid override refuses saving rather than choosing another executable. No interpreter is installed automatically. When the Python route has no usable interpreter, saving returns `WRITER_UNAVAILABLE`. Linux also requires procfs mounted and access to `/proc/self/fd`, so saving can use its open folder handle; without that route it returns `WRITER_UNAVAILABLE`, with no fallback to a named path.

On Windows the state default is `%USERPROFILE%\.local\state\sekundanten`; follow the [Windows set-up guide](WINDOWS.md). Store-installed apps keep a separate copy of AppData, so `SEKUNDANTEN_STATE_DIR` must also stay outside AppData on Windows. The default creates missing `.local` and `.local\state` parent folders automatically. On macOS and Linux it is `$XDG_CONFIG_HOME/sekundanten`, otherwise `~/.config/sekundanten`; `SEKUNDANTEN_STATE_DIR` overrides the default. Windows folder privacy relies on the user profile's default ACL; use a private installation and study folder. The service skips the POSIX mode-bit test on Windows and keeps the remaining diagnostics checks.

After building and applying the Windows temporary-folder settings below, run the native Windows smoke test from the checkout root:

```sh
node --test tests/windows-smoke.test.mjs
```

It exercises setup, context and course creation, method delivery, diagnostics, workspace reads, create/edit/replay, competing stdio writers, hard links and junction refusal. It uses fabricated data with a temporary home and state directory, and supplies an explicit external temporary diagnostics path. It is skipped elsewhere. `node --test tests/platform.test.mjs` also checks interpreter failures, retry limits and native lock contention and release after helper death. See [platform boundaries](WORKSPACE.md#platform-boundaries) for the filesystem guarantees.

The `Windows` GitHub Actions workflow runs on `windows-latest` (Windows Server). On pull requests and pushes to `main`, the full suite runs in three disjoint parts on the newest Node 24, each with the npm cache and a 120-minute job timeout. Files are balanced by measured Windows execution time from `tests/windows-timings.json`: longest first, assigned to the least-loaded part, with path order breaking equal-time ties. Unknown files use the table's median; without the table the runner uses the previous sorted file-index split. Only part 1 runs the shared set-up component tests. The workflow installs with `npm ci --ignore-scripts`, builds, type-checks and runs every test, including the native Windows smoke above.

The test steps set `SEK_TEST_TIME_FACTOR=3`, multiplying explicit test allowances and test polling or subprocess limits by three. The helper defaults to 1 and accepts finite factors from 1 to 10. Simulated clocks and production time-limit assertions retain their authored values; some deliberate expiry scenarios scale with their outer waits. The workflow still forwards a 120-second default per-test timeout to Node; explicit test allowances override it. At factor 3, the context runner vectors allow 1800 seconds and the Windows identity-site audit allows 3600 seconds. The independent whole-file watchdog scales from 2400 seconds on Windows, capped at 4200 seconds (70 minutes); at factor 3 it exceeds the longest scaled allowance of 3600 seconds and leaves room below the 120-minute job limit. Its unscaled default elsewhere is 1020 seconds, leaving 180 seconds beyond the longest 840-second allowance. At factor 3 those figures are 3060 and 2520 seconds, leaving nine minutes for the rest of the file. It bounds the runner's wait for a hung file and its cleanup, attempts to end the root and reachable processes, and reports unconfirmed exits. It does not log the test worker or detached grandchildren. With two concurrent files, the 120-minute job timeout remains an outer cancellation limit; measured balance and allowances do not guarantee completion. The theoretical maximum is the file count divided by test concurrency, rounded up, multiplied by the whole-file timeout, plus installation and other work.

Temporary homes and state stay under the runner's user profile. The job summary lists every skipped test; its artefact preserves the JSON-line results and summary even after failure. To refresh the timing table, download and extract all three `windows-node-<node>-part-<part>` artefacts from one successful full run at the same Node version into a private folder outside the checkout. From the checkout root, collect their result files and run this PowerShell command, replacing `<artefacts>` with that folder:

```powershell
$resultFiles = @(Get-ChildItem -LiteralPath '<artefacts>' -Filter windows-tests.jsonl -Recurse | ForEach-Object { $_.FullName })
node tools/refresh-windows-timings.mjs tests/windows-timings.json @resultFiles
```

The table currently includes estimates for package, release-tree, time, windows-shards and windows-timings tests: 500 seconds for packaging, and three times their macOS elapsed times with a five-second minimum for the others. Replace these estimates when refreshing from measured Windows results. The tool uses whole-file summaries in seconds, takes the median when a file has repeated samples, and refuses root failures or cancellations and files with test events but no successful file summary. Review the table diff and run `node --test tests/windows-shards.test.mjs tests/windows-timings.test.mjs` before committing it. Keep the extracted results outside Git.

A separate job builds on Node 24.x and checks MCP initialise and `tools/list` at the declared Node floor (24.11). Manual dispatch (**Actions → Windows → Run workflow**) keeps the `node` and `tests` choices: select floor, newest Node 24 or both, and optionally test files, which run in one part without sharding. The information-only native Windows Node lock probe runs only on manual dispatch; saving uses the Node backend on Windows; see the [Windows validation evidence](WINDOWS.md#validation-evidence).

The `macOS lock` workflow checks native lock behaviour at the Node floor, 24.21.0 and 24.x. The `Linux` workflow runs the full check on Ubuntu with Node 24.x. See the [Windows validation evidence](WINDOWS.md#validation-evidence). The manual Linux trial remains pending.

Windows support is still being tested. A Windows 11 tester checks that they can connect Sekundanten, create a workspace, save a text and read it back. These checks cover the reported Windows connection, workspace and saved-text failures. They then build and run `node --test tests/windows-smoke.test.mjs` from the checkout root. The tester records the Windows and Node versions and checks the skipped-test summary. To reproduce the complete job locally, use this PowerShell recipe in a private folder under your user profile, cloning with `core.autocrlf=false` to preserve the checked bytes. Sekundanten refuses state folders under AppData, so the workflow uses a similar temporary-folder arrangement outside it.

```powershell
git clone --config core.autocrlf=false --branch v0.0.35 https://github.com/tikankika-projects/sekundanten.git sekundanten
cd sekundanten
$fixtureTemp = Join-Path $env:USERPROFILE 'sek-temp'
New-Item -ItemType Directory -Force $fixtureTemp | Out-Null
$env:TEMP = $fixtureTemp
$env:TMP = $fixtureTemp
$env:SEK_TEST_TIME_FACTOR = '3'
npm.cmd ci --ignore-scripts
npm.cmd run build
npm.cmd run typecheck
npm.cmd test
```

For an existing checkout, keep these temporary-folder and time-factor settings before running either Windows test command. `node tools/stdio-smoke.mjs` reproduces the start-up smoke with a temporary home and state directory and explicit external temporary diagnostics.

The own local AI-client path uses `logs` under the resolved state folder when `--log-dir` is omitted. Without a supplied log directory, diagnostics begin only after an agreed study-folder choice has been recorded. Starting, choosing only a parent folder, viewing a proposal or declining creates no fallback log directory or diagnostic file. A remembered study-folder choice still counts on later starts. Supplied-directory launches and experiments retain their earlier diagnostic behaviour. An explicit log directory must be outside the package and known workspace roots. A supplied directory wins unchanged. The launcher checks all its explicitly observed visible roots; Sekundanten checks the package, remembered allowed root and bound workspace, and cannot observe the AI client's MCP roots. If a later root contains the diagnostics folder, appends report `unavailable` while replies and outcomes stay unchanged. Each copy writes a separate diagnostic file; copies can use the same supplied directory.

On macOS and Linux, the state default changed in 0.0.11 (not released separately) to `$XDG_CONFIG_HOME/sekundanten` when set, otherwise `~/.config/sekundanten`. If you are upgrading from 0.0.10 or earlier and want to keep the former `~/.local/state/sekundanten` state folder, set `SEKUNDANTEN_STATE_DIR` to its full path. From 0.0.12 on, including 0.0.16 and 0.0.20, no state-setting change is needed. Without an override, Sekundanten ignores the old folder, reading and moving nothing there; if you start with fresh state, choose the permitted parent and workspace again. `SEKUNDANTEN_STATE_DIR` still selects an explicit state directory; prepare the folder two levels above a custom directory if absent. The Windows state default is unchanged.

## Upgrading a study folder from an earlier release

Your existing study folder keeps the method texts it has (ten if it was set up by 0.0.16), and new courses there copy only those. This version has no step that adds the other 26 to an existing folder; a newly set-up study folder gets all 36.

After quitting your AI client completely and before starting it again, remove `--log-dir` and the folder path after it from its Sekundanten entry if it points inside the installation, for example `--log-dir <installation>/.dev-local/diagnostics` from 0.0.8. Remove both arguments. For the complete quit, follow step 1 of the upgrade procedure below. Diagnostics will use `logs` under the resolved state folder: the current default or the explicit `SEKUNDANTEN_STATE_DIR`. On macOS and Linux this does not automatically reuse the former default; check the state-folder note above before restarting. An installation-local path is refused. Shell, bridge and box launches still require an explicit private diagnostics directory outside the package and known workspace roots.

Keep using your study folder unless Sekundanten says at start that it uses an earlier save-record format. Only then set up a new folder and copy your files as described below; earlier save records are not migrated. Such a folder is described as older: own-work saving is unavailable and no new call or method-delivery rows are written there. Reading files and method support remain available. Folders with current format-2 save records, including those from 0.0.12 and 0.0.13, remain compatible. Older saved texts can be read without changing them. To continue working on one, ask the AI to list and read it with the own-work tools, then save its visible text as a new file on your decision. Earlier courses and imports are not converted into the new file records.

1. Quit the AI client completely. In Claude Desktop on Windows, use the tray icon → **Quit**; closing the window is not enough. On macOS, choose **Quit** from the Claude menu or press **Command-Q**. On Linux, stop every earlier Sekundanten copy before upgrading. On Windows, before you install or first start the new version, copy elsewhere any old usage-log files you want to keep: the `usage-….jsonl` files in the `logs` folder under your state folder (by default `%USERPROFILE%\.local\state\sekundanten\logs`) and its subfolders, and `usage-export.jsonl` if there is one. Sekundanten may delete them at its first start without copying them. Follow the [warning about supplied log folders](../README.md#usage-log-in-developer-mode) too. For an existing Git clone, open a terminal in your existing `sekundanten` folder and run:

   ```sh
   git fetch --tags
   git checkout v0.0.35
   npm ci --ignore-scripts
   npm run build
   ```

   In Windows PowerShell, the npm commands are `npm.cmd ci --ignore-scripts` and `npm.cmd run build`.

   Keep the client entry and your existing state setting as they are, apart from the installation-local diagnostics correction above. Before starting on macOS or Linux, check the state-folder note above: only upgrades from 0.0.10 or earlier need `SEKUNDANTEN_STATE_DIR` to keep the former default folder. From 0.0.12 on, including 0.0.16 and 0.0.20, no state-setting change is needed. This is separate from choosing a new study folder. On Windows, keep your existing state setting; its default is unchanged. If the installation came from a ZIP download, unpack the new version's ZIP into a new folder, open a terminal there and run `npm ci --ignore-scripts` and `npm run build` (in Windows PowerShell: `npm.cmd ci --ignore-scripts` and `npm.cmd run build`). Then change both installation paths in the client entry: `dist/index.js` and `method-manifest.json` (on Windows, use the [Windows guide](WINDOWS.md#3-add-sekundantens-entry-to-claude-desktop)). Start the client again after the complete quit in step 1, start a new chat and ask it to call `sekundanten_start`; check that `server.version` is `0.0.35`.
2. After upgrading Sekundanten in Claude Desktop, if the chat says a tool does not exist, open **Settings → Connectors → Sekundanten**. Set each tool group to **Needs approval**, then back to **Always allow**, and start a new chat. This brought the 9 hidden tools back in the upgrade trial.
3. Keep using your study folder unless Sekundanten says at start that it uses an earlier save-record format. Only then, in your AI app, ask to set up a new study folder. Check and confirm the new path, separate from your old folder; follow steps 4 and 5 only for this new folder.
4. In Finder, File Explorer or your file manager, copy personal files such as images into `Osorterat` and whole older saved Markdown texts into `Eget material`. Leave the old folder's `_system`, workspace markers and save records behind, and keep the new folder's structure.
5. Ask the AI to list and read an older text with the own-work tools, then save its visible text as a new file on your decision. Read back the new file and keep the original until you have checked it. Open images in your usual app, and keep the old folder while you check the results.

Hand copying adds no event line and brings no earlier save history into the new folder. The copied files keep their bytes, including a saved Markdown file's header. This is a file copy, with no conversion or migration of old save records.

At first use you confirm the proposed root (the parent folder that will hold your study workspaces), or choose an existing permitted folder for that purpose. The proposed root may be created on its own yes; another chosen root must be a real folder without a symbolic link, strictly inside your home or a mounted volume. A root choice and a workspace choice are separate. An operator (the person who installs and configures the server for you) may preset that root with `--workspace-parent`, for example `"$HOME/Studier"`; otherwise the service asks and remembers your choice.

## Launch line

Generate the entry from the checkout you just built. The generator enables developer mode on macOS and Windows and writes false on Linux. Read the [usage-log warning](#developer-mode-and-the-usage-log-trial); pass `--developer-mode true` on Linux only if you deliberately choose to turn the log on, or `--developer-mode false` on any platform to leave it off. Then choose and confirm your parent folder in the AI client. This records the choice for the declared client and shell routes too:

```sh
node tools/trial-client-entry.mjs
```

The generated settings use the connector key `Sekundanten`. Locate Claude Desktop's configuration (`~/Library/Application Support/Claude/claude_desktop_config.json`), then quit the app completely before editing: choose **Quit** from the Claude menu or press **Command-Q** on macOS; on Windows use the tray icon → **Quit**, since closing the window is not enough. It writes the configuration back when it closes. Add the generated entry. If your entry is still named `sek`, remove it after adding `Sekundanten`; keep every other connector and review the state-folder note above. On macOS and Linux, upgrades from 0.0.10 or earlier need an explicit `SEKUNDANTEN_STATE_DIR` to keep the former default folder; from 0.0.12 on, including 0.0.16 and 0.0.20, no state-setting change is needed. Keep using your study folder unless Sekundanten says at start that it uses an earlier save-record format; only then follow the new-folder and copying steps above. Earlier save history is not migrated. Save the configuration, start the client, open a new chat and ask the AI to call `sekundanten_start`; check that `server.version` is `0.0.35`. The generator prints the current Node executable and full paths to this checkout's built entry point and manifest. It leaves `--log-dir` absent, using `logs` under the resolved state folder. It writes no configuration file and launches no server. Use the same state folder for each connection. An operator’s optional `--workspace-parent` presets one process’s parent and does not remember it as your chosen root; the declared routes do not supply that override. To share a folder first created with a preset parent, regenerate this entry without the override, then choose that existing parent and connect the existing study folder in the AI client. No files need moving.

The maintainer substitutes the full path of whichever checkout runs; regenerate the entry when switching checkout. The client does not expand `~`: every path in the pasted entry must be written out in full. The shell expands `$HOME` in the command above. `--workspace-parent` must be the full canonical path of an existing folder. `--log-dir` chooses a private directory outside the package and workspace roots; the own local client may omit it to use state-relative `logs`. Shell, bridge and box launches must supply it. For a direct launch from the current checkout root, use:

```sh
sekundanten_logs="${SEKUNDANTEN_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/sekundanten}/logs"
node dist/index.js --mode local --bundle "$PWD/method-manifest.json" \
  --developer-mode true --log-dir "$sekundanten_logs"
```

On Linux, use `--developer-mode false` in this direct-launch command unless you deliberately choose to turn the usage log on.

Absolute and relative `--bundle` paths both work; relative values are resolved from the installed package root, regardless of the client’s starting folder. For `--log-dir`, use a full canonical path to a private directory outside the package and all known workspace roots, without symbolic links. Checkout-local diagnostics are refused. The workspace `location` still needs a full path.

The route arguments need no change after removing any obsolete installation-local diagnostics arguments: `--route client --connection-mode local-stdio` are the defaults. A direct shell consumer uses `--route shell`; a bridge adds `--connection-mode bridged` explicitly. These options do not change `--mode local|box` or the `--client-label` recording label. Shell and box describe report the route and connection mode fixed at launch. A request, a client name or the label cannot change them.

Supply `--client-label fixture-reader` for a shell connection and for every box connection. Replace the fabricated example with a provisioned program label: 1 to 64 lower-case ASCII letters, digits and hyphens, starting with a letter. Invalid labels refuse start-up; the former `--client` option is no longer accepted. The label never supplies a route, person identity or authority. On a local client route it is optional: the supplied label wins, otherwise MCP `clientInfo.name` is normalised as described in the [README](../README.md), falling back to `unknown-client` when unusable.

Receipts for saves and imports retain `caller: {route, client}` from the original act. Look up or replay the same operation through a differently labelled connection on the same consumer route and after restart: the receipt keeps that original caller. The digest excludes caller. Earlier records without current route and actor evidence do not provide a receipt. Old log lines are left unchanged; this does not migrate their authority into current save history. Confirmed-change events and enabled call logs carry caller too.

For the shell route, the launcher or operator sets `SEKUNDANTEN_SHELL_CREDENTIAL_FILE` to an absolute canonical external file. Provision cryptographically random bytes for that route and session: at least 32 bytes excluding one trailing LF or CRLF, at most 4096 bytes in the whole file. The service checks the file's form, permissions and place, without comparing its contents with a trusted secret value. Under the current contract, anyone able to launch the program with `--route shell` can create a file that passes these checks.

On POSIX use an owner-only file mode such as 0600. On Windows remove ACL inheritance and grant access only to the current user, as shown below. The file must be regular, with no symbolic or hard links, outside this package, the state folder, the remembered allowed root and the bound workspace. The service checks both its launch root and the remembered root, including later choices made by another process. If no allowed root is remembered yet, keep the credential outside the root she will later choose too. File contents and permissions, including the Windows PowerShell ACL check, are checked once before MCP. Later calls and workspace refreshes check the roots and unchanged file identity and metadata; they read no credential contents and run no PowerShell. A failed session check says in Swedish and English that the credential is no longer valid and nothing was done, refusing every subsequent tool call and `effect: none`, before reads or saves.

Never put the credential value in the command, AI-client entry, request or logs. Missing or invalid credentials stop shell startup before MCP with fixed Swedish and English text and no inventory; launch the client route separately rather than expecting a downgrade. Continue to supply the explicit external `--log-dir` shown above for this development trial.

Set-up, upgrade, context and course tools and actions are offered only on the `local-stdio` client route; only that route may ask through host elicitation. They are absent on shell and on a bridged client, including when that consumer claims elicitation. If shell describe says the folder is not set up, return to the local client to choose or create it. Reads, saves, lookup and exact-byte `material_add_sek` remain available under their usual workspace rules; box serving mode remains read-only. No gate runs and no `gateOverride` is declared. Launch declaration version 2 now supplies complete route arguments, client labels, credential requirements and diagnostics. Choose `local-macos` (Node 24), `local-windows` for Windows (Node 24), `local` for Linux (Node 24 and Python 3), or read-only `box` (Node 24). The schema has no operating-system or optional-runtime field. The `local-macos` and `local-windows` placements pass `--writer-lock node-only`. Windows has no Python fallback; the macOS placement also refuses saving if its Node lock check or native open fails. A direct macOS launch with `--writer-lock auto` may fall back to Python. Technical diagnostics use a separate file for each running copy on every platform, without a cross-process lock or Python helper. Shell and box describe declare v0.0.19 with the known gaps documented in the [README](../README.md). Windows observations and their limits are recorded in the [validation evidence](WINDOWS.md#validation-evidence); the manual Linux trial remains pending. Windows saving uses a share-denying open and does not need Python. A scanner or another reader can hold the lock file for a moment, so wait and retry if the folder is busy. Cloud folders and network drives remain unsupported. See the [Windows validation evidence](WINDOWS.md#validation-evidence).

At the start without a connected workspace, init_workspace_sek is step 1. Once it succeeds, init_context_sek is the next step; you may say no. Both write only after your explicit yes, and method tools require the connected workspace; context remains optional.

After reconnecting through your own local-stdio client route, call `sekundanten_start` for its notice, version, opaque `workspaceRef` (`null` before setup) and existing bilingual `dataLocationText`. Use that reference, or `workspace.ref` from the setup reply, for context and course requests. Describe remains available on shell and box connections; it is neither listed nor callable on the local client route. Shell and bridged routes omit set-up, upgrade, context and course creation. The table also names the shell and box describe tool:

| Tool | Available |
| --- | --- |
| `support_discover`, `support_prepare` | registered in local mode; returns a folder-first refusal until a workspace is connected |
| `method_read_sek` | local mode only; returns one requested method text; for a component declaration, returns the method texts it names, with the texts they depend on, without declaration bodies; retains related ids and does not start a method |
| `init_workspace_sek` | local mode, local-stdio client route only; it writes only after you confirm the full path |
| `upgrade_workspace_sek` | local mode, local-stdio client route only; adds only the empty Osorterat inbox and its marker entry to an existing connected workspace, after your explicit yes |
| `describe_workspace_sek` | shell route and box mode only; reports the workspace and its operations |
| `workspace_tree_sek`, `file_read_sek`, `workspace_file_sek` (compatibility alias) | both routes; need a verified workspace root and marker |
| `sekundanten_start` | local mode; no input; local clients also receive `workspaceRef` and `dataLocationText` |
| `init_context_sek`, `init_course` | local mode, local-stdio client route only; each writes only after your yes, in your verified workspace; before that each answers `NOT_INITIALISED`, and a diverged binding answers `WORKSPACE_BINDING_CHANGED` |
| `own_work_describe`, `own_work_list`, `own_work_read`, `own_work_create`, `own_work_commit`, `own_work_operation_read`, `own_work_operation_recover` | once your folder exists; before that each answers `WORKSPACE_NOT_PROVISIONED` |
| `course_folder_create` | once your folder exists; creates one folder inside a course on your explicit decision, with a fresh operation ID and optional `kind` |
| `course_overview` | local mode, once your folder exists; reads one course’s folders by kind and date, at most 100 entries per folder, newest first among the inspected entries (at most 2,000 per folder), and at most 200 own folders; `truncated` marks entries omitted by either per-folder limit, `ownFoldersTruncated` marks own folders omitted or possibly unseen, and `present: false` marks a kind without a folder; writes nothing and its call-log line holds no path |
| `material_add_sek` | registered in local mode; shell describe offers `material.add` only when the connected Osorterat inbox accepts imports; valid imports without a [gatekeeper](../README.md#data-and-privacy) are marked `unscanned` |
| `operation_lookup_sek` | registered in local mode, including before setup; reads a text creation, edit, course-folder creation or import’s recorded outcome by operation ID on the same consumer route and actor authority; before setup it answers `PS_NOT_READY`, meaning that no workspace is connected |
| `usage_log_choice_sek` | direct local client route with developer mode on; continue without an unusable log, turn logging on again or stop logging |
| `usage_log_status_sek`, `usage_export_sek` | direct local client route only, with logging on or off; inspect status or export only the new log |

The own-work tools act as `learner`. The program saves when the AI reports that you decided to save; it does not independently confirm your decision.

### Shell credential on Windows

Create the credential file as the user who will launch Sekundanten, then set SEKUNDANTEN_SHELL_CREDENTIAL_FILE to its full path. Run these commands as that user in Windows PowerShell 5.1 (`powershell.exe`), which Sekundanten also uses to check the file. They check ownership, remove inherited access and grant access only to you. You can safely run them again on the same file. In PowerShell 7 the static file-access methods below are not available and the commands fail.

```powershell
$ErrorActionPreference = 'Stop'
$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$existing = [System.IO.File]::GetAccessControl($env:SEKUNDANTEN_SHELL_CREDENTIAL_FILE)
if ($existing.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -ne $sid.Value) {
    throw 'The credential file must already be owned by the user who launches Sekundanten.'
}
$acl = New-Object System.Security.AccessControl.FileSecurity
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'Allow')))
[System.IO.File]::SetAccessControl($env:SEKUNDANTEN_SHELL_CREDENTIAL_FILE, $acl)
```

## Developer mode and the usage-log trial

The Desktop bundle starts with **Developer mode** ticked and shows its usage-log warning at installation; untick it to turn it off. Source entries record the choice explicitly. The generator accepts `--developer-mode true` or `--developer-mode false`, choosing true on macOS and Windows and false on Linux by default. Linux usage logging requires an explicit true. Omitted or literal false selects ordinary mode. The four `-developer` placements select the same setting with existing credentials and diagnostics rules; neither box route has a usage log, notice, reminder or usage controls. Developer mode with `--experiment` or `--read-only true` is refused. The usage log is kept only for the direct local AI-client connection (`--route client --connection-mode local-stdio`). NOVA and other programs on the shell route, and bridged client connections, have no usage session, usage rows or logging stop, even with developer mode on.

Sekundanten keeps a usage log on this computer: which tools are called, how they go and which kinds of document change; never what you write, no file names, no names. Entries older than 30 days are removed when Sekundanten next starts in the AI client with developer mode on, and nothing is sent by itself; you are reminded to send it to those who build Sekundanten. If the log cannot be written, the work stops until you choose to continue without it. With developer mode off, the new log removes nothing by itself; rows wait for the next enabled start in the AI client, or its usage folder can be removed after stopping all copies. The separate clean-up of earlier log entries runs at start-up in either mode, removing them as they reach 30 days. Earlier entries and exports are never exported again; previously stored box refusals still trigger earlier-entry removal.

All copies using one usage-log folder must run on the same computer. Do not share it between computers, containers, sandboxes, virtual machines or Windows Subsystem for Linux. Stop all earlier copies before upgrading because old and new lock protocols do not exclude one another. If export keeps failing, ask your installer to stop all copies using the folder and try again.

Usage logging needs only Node, independently of the document writer’s Python fallback. The new usage folder uses a checked kernel lock on macOS, a checked share-denying open on Windows and a private pathname Unix socket in `.usage-lock.d` on Linux. On native Linux, check exclusion while a first process holds that lock. Kill the holder and require a later acquisition to recover a refused leftover socket without manual removal; a live listener must remain busy. An already stopped session must still require the logging choice. The separate earlier-entry clean-up has its own legacy lock. A macOS fixture cannot prove Linux kernel behaviour. Windows trials must refuse UNC, device paths and mapped drives Node reports as remote, without an external drive query. These are software checks, not client-readiness evidence.

The new usage folder is `<state>/logs/usage-log` on macOS and Linux, `%LOCALAPPDATA%\sekundanten\usage-log` on Windows, or `<log-dir>/usage-log` with an explicit directory. Linux’s full usage-folder path must be at most 67 UTF-8 bytes: with the default state folder, the home-folder path can be at most 32 UTF-8 bytes. Otherwise use a short, private, canonical `--log-dir` outside the installation and all known workspace roots. An overlong path gives the ordinary stop question, with no fallback. macOS and Windows have no such socket-path limit.

On Windows without `--log-dir`, check that retirement removes recognised private usage files from the old state folder’s `logs` and UUID children, preserving diagnostics, preferences and unrelated files. Copy any old files you want to keep elsewhere before updating; they are not copied automatically. New exports read only the new usage folder; the separate legacy pass still expires earlier rows. Do not supply the old default `logs` folder, or a folder inside it, as `--log-dir` in any entry sharing this state folder: a launch supplying it skips retirement, but a later launch without `--log-dir` removes the recognised old usage files there. Choose another supplied folder and retain old exports elsewhere. Missing or refused Local AppData provides no usage fallback. Pointers, workspace-choice state and diagnostics retain their existing folders.

Read the [usage-log fields, bounds, choices and long notice](../README.md#usage-log-in-developer-mode) before the trial. The AI client can make the logging choice on your behalf, because the program cannot tell who said yes.

Use fabricated material and an isolated private state folder for the software trial. Building and SDK checks do not establish how the intended client presents the notices:

1. In the bundle installation dialogue, try default true and explicit false. Confirm the value reaches the server; an unresolved placeholder or a value other than true/false must refuse launch. Check the longer developer disclosure in start and init logging notices on the direct local AI-client connection. Shell and bridged replies must carry no usage-log notice. The first recorded local client tool reply after a study folder is connected carries the short start notice separately, once per connection. Test both languages and reconnect. Before connection, in box replies and in server instructions, that short notice must be absent.
2. Without `--log-dir`, begin with no remembered workspace. Starting, reading the set-up proposal, choosing only a parent or declining must create no fallback `logs` directory or diagnostic file. Usage logging, including connection entries, waits for a recorded workspace choice even with a supplied log directory. Reconnect with the same state folder and check the recorded choice. Supplied-directory launches and experiments keep their existing diagnostic behaviour.
3. On shell routes and bridged client connections, turn developer mode on and require no usage rows, controls or logging stop, even with an unusable log. Require `--read-only true --developer-mode true` to refuse before any state work; the `local-reader` placement must create no usage-log folder or rows. In ordinary mode, require no new usage rows and no new-log expiry. On the direct local AI-client connection in developer mode, inspect `usage-*.jsonl` in the new folder’s UUID children, excluding the export when counting source rows. Check fixed fields and codes, fresh sessions, rounded document-writing times and no fabricated names, paths, refs or content. Sidecars, replays, unchanged results, recovery and folder creation add no document edit. Check the 2 MiB source cap stops work without size eviction, 30-day expiry with developer mode on, and preservation of an invalid complete row. Automated stdio checks do not establish a client’s idle-connection behaviour.
4. Check that the first recorded call sets the reminder silently and that no immediate reminder appears. With a fabricated marker older than seven days, check that a separate reminder block reaches the AI client’s model and is passed on plainly. Reconnect and require no repeat before seven days. Neither language may name a folder or path: it explains how to ask for an export and send the file yourself. A failed reminder must not stop work. Nothing is sent by itself.
5. Make the new log unusable with a fabricated fault. Check that a completed call retains its reply with the stop question, including a completed save, while later ordinary calls stop before their work begins. On the direct local client route, `usage_log_choice_sek` with `continue_without_log` continues without logging; reconnect and require the off choice to persist. `continue_with_log` checks the store before turning logging on; failure returns the stop question. `stop_log` stops a working log and keeps earlier entries. An entry already being written finishes and is kept if successful; an entry not yet being written is not saved. Check `usage_log_status_sek` reports `enabled`, `choice`, `writable`, `oldestDay`, `newestDay` and `rows` without preparing, repairing or changing the gate. Choice, status and export calls add no usage rows or call counts.
6. In box mode, test both client and shell routes, with and without earlier provisioning files. Require no usage tool, action, notice, reminder or new usage entry. Earlier provisioning and choice files must stay unchanged; the separate start-up pass may expire earlier rows or remove them after a stored refusal. Learner files remain read-only.

On the direct local client route, ask for a usage export with developer mode on, then off while retained new-log rows remain. The result of `usage_export_sek` has only `status`, literal `file: "usage-export.jsonl"` and `entries`; the separate person text and JSON contain no path. Find it using the [usage-folder instructions](../README.md#export-a-usage-log) and send it yourself if you choose. Windows uses `%LOCALAPPDATA%\sekundanten\usage-log`; a Microsoft Store installation may instead use `%LOCALAPPDATA%\Packages\<Claude package>\LocalCache\Local\sekundanten\usage-log`. This Store location is untested: locate the actual export in a Store-installed client and confirm the person can find it. The service cannot prove who asked. Try an empty log, recent earlier-store rows with no new rows, a busy lock and concurrent logging. Only validated new-log rows within 30 days may appear, unchanged, at most 16 MiB with `truncated` if needed. Earlier Sekundanten-log rows, diagnostics, preferences and earlier exports must be absent. Shell, bridge, box and experimental inventories must omit all usage controls. These software checks still need an intended-client trial.

The current exact-name mapping recognises `NOVA` as `nova` from a repository fixture. Claude Desktop yields `unknown`; both actual client names still need observation in the intended hosts. The allowed client outputs are `claude-desktop`, `nova` and `unknown`. No log proves that a model received a tool result or that learning occurred.

## The first conversation

If your client cannot show its own confirmation question, the AI asks for your yes. It then returns the confirmation code (called a `token` in tool replies) that Sekundanten issued for that proposed action in this conversation. Your explicit yes is the safeguard for setup, context creation and course creation; the code does not prove that you agreed.

From 0.0.26, if setting up a study folder was interrupted, your local AI app can offer to finish it after a fresh yes. Sekundanten must first verify that the folder holds its own original set-up reservation and only the folders and matching files that this software version could have written up to the interruption; ordinary operating-system housekeeping files are left alone. The question is “Setting up the study folder was interrupted. Should Sekundanten finish it? Nothing else in the folder changes.” If your app cannot ask directly, the AI shows that question and the full path, then returns the separate resume token only after your yes. If you say no, or the answer is no longer valid, the folder stays untouched. Sekundanten says the folder is incomplete and “Sekundanten will not continue the installation there”, then offers another location or a completed study folder. You can also ask it to continue the interrupted set-up later: it checks the folder again and, if it still meets the conditions, asks the resume question again before a fresh yes can finish it. A host decline or dismissal can return a token for a later direct question; it is not permission to continue.

On your yes, Sekundanten checks again and writes only the missing parts, preserving the earlier files and original folder identity. If it finds another material file, an installation file cut short or changed, or cannot prove the reservation, it refuses with the same incomplete-folder advice and leaves the folder untouched. The read-only box connection cannot finish an interrupted set-up. See the [workspace guide](WORKSPACE.md) for the checks and replies.

At the start, the AI mentions the test-version notice once: “Det här är en testversion av Sekundanten. Den kan ändras och innehålla fel. Om AI:n inte har hela filen oförändrad lägger du den själv i Osorterat.” The read-only box connection omits the sentence about files; the shell connection does too.

1. **Start.** The AI calls `sekundanten_start`. It reports whether this instance has a folder connected, the release, the methods available with their situations, and which tools are available now. The service remembers the most recently confirmed workspace in its state directory. If the connected folder no longer matches its recorded structure, saving and the folder delivery log are unavailable until those checks match again. Workspace tree and file reads can still inspect the remaining admitted entries while the workspace root and marker are verified. Method delivery remains available. Its first two `say` lines are the test-version notice and the running version; the AI is asked to state both once at the start. All `say` lines follow the announced language: English for `en` (ignoring case), otherwise Swedish, including when no language is announced. The AI may pass on the remaining `say` lines.
2. **Your folder first, on your yes.** The AI calls `init_workspace_sek`, shows the proposed parent folder and study workspace, and asks for your explicit yes to each. You can choose an existing folder. Nothing is created if you say no; setup is offered again next time. Method tools wait until your workspace is connected. The [workspace guide](WORKSPACE.md) gives the choices and folder list.
3. **Min riktning (my direction), step 2.** After workspace setup, the AI offers `init_context_sek` if either of your two starting documents is missing. You may say no. Skipping this step does not stop method support. A course under `kurser` is a separate choice, also requiring your yes. Repeating a completed action keeps what is already there.
4. **Discover.** `support_discover` delivers Foundation and Entry and lists the other declared texts once the workspace is connected.
5. **Read or prepare.** `method_read_sek` reads one method text and names related ids for separate reads. For one of the twelve component declarations it supplies the method texts it names, with the texts they depend on, without declaration bodies. `support_prepare` supplies the requested method and its companions, also omitting component declaration bodies. Reviewing and reworking a text retains its own method body.
6. **Save and read back.** When you decide to keep a text, choose its course and folder. The AI passes `course` (for example `kurser/Fabricated course`) and a relative `folder` (for example `saved`, or `sparat` in an earlier course) to the own-work tools. Without either, the default is `Eget material`; with a course but no folder, the text goes directly in that course. You can ask the AI to create a folder whose parent already exists. The course tree shows your saved work. Ask the AI to read it back or list it, and check the result.

   The program takes the AI's word that you decided to save. It does not ask you again; a saved result confirms the file write, not your decision. Open the new Markdown file in an editor: a header between `---` lines comes first, then the heading and text. The header holds document details, the AI's understanding of who wrote each passage, and any sources you named. These statements are not proof of authorship. Several writers' passages can stay in one file, without embedded passage markers. The heading keeps your words; the filename keeps Swedish letters such as å, ä and ö while replacing characters it cannot use.

   An imported file keeps its bytes and normally gets a small `.ps.json` file beside it, holding the time added and a file fingerprint, no content. If that extra file cannot be written, the original can still be saved. A change you make by hand may be noted in the log only when something is saved later, and may not be noted at all. Reads add no such event. Do not edit by hand while the AI is saving.

   Older saved texts are read only. Ask the AI to list and read one; its old header and embedded markers are omitted from the returned text. If you then ask to continue, the AI saves that text as a new file in your chosen folder. The old original remains unchanged; keep it until you have checked the new file. A file you write directly can be read through the workspace tools, but is not a text saved through Sekundanten. A copied current-format file with the same identity leaves both copies visible with a warning; neither is selected for an own-work read or edit. See the [saving guide](own-work.md).

If you close the chat or app while a save is being sent, it may not reach Sekundanten. A save that has already started may finish without a reply reaching you. No reply means that the outcome needs checking: reopen the chat, ask the AI to read the file and check the same save id before choosing a new save. A confirmed save remains in your folder after you close the chat or app. A crash can interrupt a save; Sekundanten checks the existing file and save record rather than publishing an abandoned temporary. Text kept only in the chat can be lost when it closes or crashes, or when the app restarts. Keep a separate copy of a draft you need to retain.

The native `own_work_describe` declares `cooperating_local_writers_and_sequential_external_edits`. A hand edit that lands between the final re-read and the replacement can be overwritten while the commit reports confirmed. On Windows the revision recheck is inside the replacement, before each rename attempt; that final gap still exists. Do not edit a file by hand while the AI is saving it.

If the AI does not hold a file’s exact bytes from the client, it asks you to put the file in `Osorterat` yourself. The AI must never retype or re-encode a file. Strict base64 remains available for clients that send exact bytes. A file you place yourself has no entry in the event log; later reads can still appear in the call log. Saving your own text through `own_work_create` works as before.

A course set up from 0.0.19 on has `method`, `context`, `manifesto` (with `earlier`), `saved` (with `intentions`), `notes`, `texts`, `material`, `finished`, `hand-ins`, `journal`, `reflections` and `_system` (with `logs`); its `_system/kurs.json` records `layout: "2"`. Earlier courses keep `metod`, `kontext`, `manifest`, `manifest/tidigare`, `sparat`, `sparat/avsikt` and `anteckningar` and work as before. Nothing is moved or renamed. The study-folder level stays `kurser`, `mallar`, `min-riktning`, `portfolio`, `Eget material` and `Osorterat`. A new study folder has all 36 method library files in `mallar`, and a new course copies them into `method`. The existing ten destinations stay flat; the other 26 use their paths below `methodology/`, including subfolders. Existing study folders and courses are not changed and keep what they have; a new course in an older study folder copies only its recorded templates.

Each course protects its own reserved folders: `_system`, `method`, `context` and `manifesto` in a new course; `_system`, `metod`, `kontext` and `manifest` in an earlier one. The course's `journal` is your own writing, separate from Sekundanten's operations journal under the study folder's `_system/own-work/journal`. The repository-root `course-kinds.json` lists each kind's id, name, one-line description and folder, plus its earlier folder where one exists; names and descriptions can be changed there without a code change. An optional `kind` on `course_folder_create` is kept in `<course>/_system/folder-kinds.json`, which older versions ignore. A folder without a kind works as before; if recording its kind fails, the folder stays and the reply says so.

## Known limitations in 0.0.35

For this trial:

- **Usage-log limits.** All copies using one log folder must run on the same computer; do not share it with another computer, container, sandbox, virtual machine or Windows Subsystem for Linux. Linux needs a usage-folder path of at most 67 UTF-8 bytes; with the default state folder, the home-folder path can be at most 32 UTF-8 bytes. Use a short external `--log-dir` otherwise. An overlong path gives the logging stop question; macOS and Windows have no such socket-path limit. The source cap is 2 MiB with no size eviction. See the [usage-log limits](../README.md#usage-log-in-developer-mode).
- **Sharing a study folder between versions.** Use the same Sekundanten version on every computer that shares a study folder. In a study folder set up by 0.0.20 or later (its `mallar` folder has subfolders such as `processes`), Sekundanten 0.0.19 can read files and can create a course, which then gets only ten method texts, but it refuses to save your work, at the study-folder level and in every course. Sekundanten 0.0.19 was a test candidate that was never released. This was tested with 0.0.19; earlier versions were not run and are expected to behave the same. In a study folder set up before 0.0.20, earlier versions read and save as before. There, versions before 0.0.19, including the released 0.0.16, can also save into the `method`, `context` and `manifesto` folders, and their subfolders, of courses created by 0.0.19 or later, which 0.0.19 and later keep closed.
- **Added files are not checked.** No [gatekeeper](../README.md#data-and-privacy) runs in this test version, so a file you add is accepted and marked as not yet checked. The teacher and pupil are responsible for the material they add.
- **Folder connection after a reconnect.** The service remembers the most recently confirmed workspace in its state directory. Before a workspace is connected, the own-work tools return `WORKSPACE_NOT_PROVISIONED`. A completed workspace can be recognised through `init_workspace_sek` with its full path, but changing the remembered pointer requires your yes, as described above.
- **The AI keeps each save’s identifier.** `init_context_sek` and `init_course` require `operationId` to be a new lower-case UUID; anything else is refused as `INVALID_INPUT` with nothing written. A malformed save identifier receives `INVALID_INPUT` with plain Swedish and English advice to ask the AI to correct the details and try again. The AI generates a new UUID for each new save; you do not need to type it. If a save's outcome is unknown, check its id before deciding what to do. After a failed create, repeating its id can return `NOT_FOUND`: no save is known to be available under that id. Read or list the folder, retain the text in the chat, and use a new operation id for a fresh decision to save. Repeating the old id does not create a missing file.
- **Folder locations must be full paths.** A relative `location` in `init_workspace_sek` is refused with `LOCATION_INVALID`. Call init without a location to obtain the proposed workspace path, then confirm it with its returned token, as described above.

## The log in your folder

Once your folder is bound, every delivery is normally recorded in the study folder's `_system/logs/delivery.jsonl`: one JSON line per `support_discover` or `support_prepare` that delivered texts. Each successful `method_read_sek` also appends one row, marked `use: "shown"`. Both kinds of row name only emitted method bodies; reading a component declaration records the method texts it names, with the texts they depend on, without declaration bodies. A row without `use` is a delivery. Existing delivery rows are unchanged and are never rewritten or migrated. You can pass an optional workspace-relative `course`, such as `kurser/Fabricated course`, to `support_prepare` or `method_read_sek`. It selects only the log, never the text: a successful tie writes that row in the course’s `_system/logs/delivery.jsonl` and none in the study log. A bad course or an unwritable course log never blocks the text; the row falls back to the study log. With a supplied selection, `deliveryCourse: {course, tied}` says whether it was tied; unsafe course strings are represented by null. Without one, the reply is unchanged. **This log travels with the course folder if you share or move it.**

| Field | Content |
| --- | --- |
| `timestamp` | ISO time of the delivery or read |
| `requestId` | the reply's request id |
| `operation` | `support_discover`, `support_prepare` or `method_read_sek` |
| `use` | `"shown"` for `method_read_sek`; absent for deliveries |
| `releaseIdentity` | SHA-256 of the running manifest |
| `texts` | each returned text's `id`, `version` and `sha256` of the delivered body |

No text content, nothing you wrote, and no paths. The delivery file is created on the first delivery or successful method read after binding. The same log folder also holds event and call files and can already exist. On macOS and Linux it uses owner-only permissions; Windows relies on your user profile’s default ACL. Before a row would take the file past 1 MiB, the full file is kept as `delivery-<time>-<id>.jsonl` and a new one is started; nothing is deleted. Before the first recorded workspace choice, the own local client fallback writes no diagnostics. Supplied-directory launches and experiments keep their earlier diagnostic recording, including pre-setup refusals. The reply says `folderLog: "recorded"` or `"unavailable"`; an unavailable log never blocks delivery or reading.

The diagnostics contain operation, outcome and text metadata. Each copy writes its own `delivery-<UUID>.jsonl` within the supplied `--log-dir`, or within a UUID subfolder under the state folder’s `logs` when no directory is supplied. Each successful append removes entries older than seven days from that copy’s file. On the own local fallback, best-effort clean-up runs at start if a workspace choice is already recorded, or on first diagnostic use after a new choice. Supplied-directory launches run it at start. Clean-up in the log directory actually in use removes other `delivery-<UUID>.jsonl` files and a stranded `delivery.jsonl` when their modification time is older than seven days. Only the fallback also removes UUID subfolders when all their recognised diagnostic files are that old. The unchanged prune skips folders containing usage segments, so delivery diagnostics in mixed folders can remain beyond seven days; a successful append to that diagnostic file still applies its seven-day row retention. The current process’s file is always kept. Links, non-UUID folders, empty folders, nested folders and unexpected entries stay. An idle copy whose old file is removed recreates it on its next append. Clean-up never holds up or changes a reply; nothing is deleted while every copy is stopped.

## What else is in your folder

`_system/own-work/journal/` and `_system/own-work/created/` hold the record of each text save; `_system/own-work/folders/` retains native course-folder receipts. These shared study-folder journals retain the outcome without text, so that a repeated request never writes twice. Each relevant journal is created on its first authorised write after your folder is connected. Connecting and workspace file reads create no save-journal entry. In local mode, calls after binding, including reads, append a content-free line to `_system/logs/calls.jsonl` and may create its log folders. Successful file reads and listings of named folders include the workspace-relative path resolved by Sekundanten; refusals and errors name no file. Method texts are named only in the delivery log. Course creation, saves, edits and new folders append to the course’s `_system/logs/events.jsonl`. Other changes append to the study folder’s `_system/logs/events.jsonl`. Reads and all calls still use the study folder’s call log. Each event and call log rotates at a 1 MiB threshold and keeps one older file; two running copies can briefly exceed the threshold. File names may be logged: do not put pupils’ names in file names. These logs stay on your computer; your own view of their lines will come later. Method reads also append the shown delivery row described above. See the [logging limits](../README.md#what-is-logged).

## Optional NOVA connection

NOVA, the optional workspace-reading program, launches the same executable in local mode with `SEKUNDANTEN_STATE_DIR` set to the same state directory as the Desktop entry (POSIX default `$XDG_CONFIG_HOME/sekundanten` or `~/.config/sekundanten`). First choose the root and confirm a workspace in local mode. NOVA then finds the remembered root and follows the workspace pointer, so saving within a confirmed workspace needs no new confirmation. Choose or create a workspace in your own local AI client; the shell route offers no set-up action. Do not repoint it by editing the pointer. After your yes, Sekundanten creates the state directory and the folder directly above it where absent; create the folder two levels above it first.

Box mode remains operator-preset and declares describe, tree and file reads for each operation. It exposes the same connected files as local mode, with internal service files excluded. This tool selection supplies no additional protection; init and own-work writes are offered by the local entry.

The local entry accepts otherwise valid material imports when no [gatekeeper](../README.md#data-and-privacy) is running, marks them `unscanned` and supplies the fixed Swedish and English notice in `personTexts.gateNotRunning`. The notice informs and never asks for an add confirmation. The teacher and pupil are responsible for the real data they choose to use. No developer bypass switch or manual level is required. See [material imports](own-work.md#material-imports) for receipts and limits.

From the current checkout root, using a private directory outside the package and workspace roots. Each running copy keeps a separate `delivery-<UUID>.jsonl` in that directory, even when the directory is shared:

```sh
sekundanten_logs="${SEKUNDANTEN_STATE_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/sekundanten}/logs"
mkdir -p -m 700 "$sekundanten_logs"
chmod 700 "$sekundanten_logs"
node dist/index.js --mode local --bundle "$PWD/method-manifest.json" \
  --log-dir "$sekundanten_logs"
```

Use this service entry in NOVA, replacing each placeholder with the full path from the built checkout and its existing Node executable. Configuration files do not expand shell variables. Set the state variable to the same directory as the Desktop entry.

```json
{
  "command": "/absolute/path/to/node",
  "cwd": "/absolute/checkout",
  "args": [
    "/absolute/checkout/dist/index.js",
    "--mode", "local",
    "--route", "shell",
    "--client-label", "workspace-reader",
    "--bundle", "/absolute/checkout/method-manifest.json",
    "--log-dir", "/absolute/private/diagnostics"
  ],
  "env": {
    "SEKUNDANTEN_STATE_DIR": "/absolute/path/to/sekundanten-state",
    "SEKUNDANTEN_SHELL_CREDENTIAL_FILE": "/absolute/private/session-credential"
  }
}
```

NOVA can list and read ordinary files in your connected workspace. Internal service files stay private. In local mode, its “Teori” (theory) view can list the available method metadata before workspace setup; reading a method body requires the connected workspace in local production. The read-only box connection offers workspace reading; use the local connection for method texts and saving. See the [workspace guide](WORKSPACE.md) for the tool arguments and declarations.

## Not in this trial

- The interval file in the template and the course, and the teacher's selection file.
- An approval record for your manifest draft, so "Min riktning" stays at `draft`.
- The course context and the tools specific to each kind of course material; general course saving and folder creation are available.
- The watcher that keeps earlier versions when you edit a file directly.
- The thin tools per kind of material: saved items, practice attempts, what is due, your journal and your manifesto.
- A catalogue derived directly from component-file metadata, or a start-tool summary of work that is due.
- Registration or teacher access.

What your client sends to its model provider is outside Sekundanten.

Material imports accept at most 1 MiB. `content` must contain the file’s exact bytes in strict base64. A confirmed import receipt’s `revision` is the sha256 of the stored file. Sekundanten says when it has saved a file whose contents it cannot yet read as text.
