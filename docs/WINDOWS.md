# Setting up Sekundanten on Windows

## Validation evidence

The whole automated suite passed on the project's Linux test machine for 0.0.19, 0.0.20 and 0.0.21. The manual Linux trial remains pending.

The project's Linux test machine also passed the whole automated suite on 0.0.28's code, matching the code in the Windows 11 run below. This is automated-suite evidence; the manual Linux trial remains pending.

Version 0.0.16 passed the whole automated suite on GitHub’s Windows Server (2,419 passed, 0 failed, 235 skipped; result recorded on 11 November 2026) on its second attempt, after the first attempt stopped at the job’s 120-minute limit with no failures. A later manual run of 0.0.27’s code on Windows 11 under a standard account had 371 failures. Investigation traced them to test fixtures and the documented shell-credential PowerShell instructions. Both are corrected in 0.0.28.

A complete manual run of 0.0.28's code on Windows 11 Home under a standard account, without Python, used Node v24.22.3 and the project's Windows test script: 2,670 tests, 2,493 passed, 0 failed, 0 cancelled and 177 skipped; the basis suite completed with 448 tests and 0 failed. The 177 skips cover cases needing file-symlink privileges, a native Python backend or POSIX-only behaviour. The box and usage tests ran apart from those skips. The 0.0.28 Windows test bundle was installed and used through Claude Desktop on Windows 11 Home with a standard account on 25 November 2026. The 0.0.33 Windows test file (`.mcpb`) was installed and used in Claude Desktop on a Windows 11 work computer on 2 December 2026. These observations do not establish full readiness. No GitHub Windows run of 0.0.28 or NOVA trial is established. A test-suite pass does not establish client or bundle readiness.

The full Windows 11 run of 0.0.29 on 26 November 2026 had four failures: three involving long or temporary-shaped course folder names in `course-own-work`, and one involving a course name of 64 emoji. 0.0.29 was not released. Both test files passed when run alone.

An earlier full Windows 11 run of 0.0.30 code, before the test corrections, had 36 failures among 2,793 tests. It ran on Windows 11 Home under a standard account, without Python, using Node v24.22.3: 2,567 passed, 0 cancelled and 190 skipped; the basis suite completed with 448 tests and 0 failed. Of the failures, 24 packaging tests shared a cache-location error, nine usage tests assumed different platform paths, pointer files, directory renaming or folder creation and timing, and three course failures recurred from 0.0.29. The packaging fixtures now retain npm's original cache location while keeping service usage data isolated. Usage tests assert the platform paths and actual workspace pointer, create retained usage data's separate folder in ordinary mode, wait for queued usage writes, and assert that a held Windows lock prevents its parent directory from being renamed. A separate changed-root test swaps the directory before the lock is acquired.

A later full Windows 11 Home run under a standard account, without Python, of the 0.0.30 code (unchanged in 0.0.31) with the test corrections had 2,817 tests: 2,610 passed, 3 failed, 204 skipped and 0 cancelled; the basis suite had 448 tests, 0 failed and 93 skipped. The failures were the recurring `course-own-work` cases. That file passed when run alone (88 tests, 0 failed). The three failing cases concern course folder names on Windows, as in 0.0.29. It is not yet known whether the cause is in the tests or in Sekundanten. Until this is settled, use a short, ordinary course name on Windows and report a refusal in an issue. This is test-suite evidence for that code only and does not establish bundle or client readiness.

Selected tests of 0.0.34 passed on Windows 11 Home on 2026-12-03 after corrections. The 0.0.35 code has not had a complete Windows rerun, and no standard-account run was made. 0.0.34 was not released separately; its changes first reach users in 0.0.35.

- The tests used Node 24.22.3 and an administrator account without elevated permissions. Windows Developer Mode was off; this is a Windows setting, separate from Sekundanten's developer mode for usage logging.
- The first full run failed because of the default temporary folder under AppData (where Sekundanten refuses state), outdated tests, line endings and a fault in NOVA’s Reader fixed in 0.0.35. That fault could show a text left by an interrupted save.
- With temporary files outside AppData, shared folder set-up had 448 tests, 0 failed and 93 skipped. Packaging had 24 tests, direct client usage logging 28, and shutdown and interrupted set-up 7, all with 0 failed.
- Reader, platform and import tests passed on corrected code.
- The corrected usage-log tests passed: 66 tests, 65 passed, 0 failed and 1 skipped because creating file symbolic links needs extra Windows permission.
- All four tests of the usage log's new folder passed. Export from the default Windows folder also passed with Sekundanten's developer mode both on and off.
- The separate usage-log component's own tests still fail with Windows Developer Mode off because they create symbolic links. This has been reported to its maintainer.

Version 0.0.12 passed the whole automated suite on GitHub’s Windows Server (result recorded on 6 November 2026) and was run by a tester on Windows 11 with Node 24.15. The Windows 11 smoke test passed on its own; the full Windows 11 suite finished with failures and time-outs. Windows support is still being tested. These observations do not establish that every AI client or drive works.

The Windows workflow divides the suite into three disjoint parts balanced by measured file times in `tests/windows-timings.json`, assigning the longest files first to the least-loaded part. Unknown files use the median measured time. Windows test steps set `SEK_TEST_TIME_FACTOR=3`, so explicit test allowances, polling limits and subprocess allowances are multiplied by three; production limits retain their authored values, while some deliberate expiry scenarios scale with their outer waits. The 120-second Node default remains in place for tests without an explicit allowance. The whole-file watchdog is capped at 4200 seconds (70 minutes), exceeding the longest scaled per-test allowance of 3600 seconds at factor 3 and leaving room below each job’s 120-minute outer limit. A manual selection of test files runs in one part without sharding. See the [trial guide](TRIAL.md#build) for the workflow details and the command to refresh the timing table from a successful run's `windows-tests.jsonl` artefacts; keep those results outside Git.

For a local Windows test-suite run, clone with `core.autocrlf=false` and, before running tests, set `TEMP` and `TMP` to a private folder outside AppData, such as `%USERPROFILE%\sek-temp`, and `SEK_TEST_TIME_FACTOR=3`; the [PowerShell recipe](TRIAL.md#build) gives the commands. Sekundanten refuses state folders under AppData, so the workflow uses a similar temporary-folder arrangement.

## Windows today (0.0.36)

The 0.0.36 installation files have not yet been tried by hand in Claude Desktop on macOS or Windows. This version has had no complete Windows rerun or standard-account run.

A release can carry one `.mcpb` file per platform: `sekundanten-0.0.36-macos-test.mcpb` for Claude Desktop on macOS and `sekundanten-0.0.36-windows-test.mcpb` for Claude Desktop on Windows. Both are test versions with Developer mode ticked by default. On 2026-11-25, the 0.0.28 Windows test bundle was installed and used through Claude Desktop on Windows 11 Home with a standard account. The 0.0.33 Windows test file (`.mcpb`) was installed and used in Claude Desktop on a Windows 11 work computer on 2026-12-02. These observations do not establish full readiness. Both files are unsigned, so Desktop warns about their publisher. For a Windows bundle trial, choose that file and follow the [plain installation steps](../README.md#claude-desktop-bundles-on-macos-and-windows) and the [teacher’s checksum and runtime checklist](TRIAL.md#teacher-and-installer-checklist). After the SHA-256 matches and before you install the new version, copy elsewhere any old usage-log files you want to keep: the `usage-….jsonl` files in the `logs` folder under your state folder (by default `%USERPROFILE%\.local\state\sekundanten\logs`) and its subfolders, and `usage-export.jsonl` if there is one. Sekundanten may delete them at its first start without copying them. For an update, uninstall the earlier Sekundanten extension: installing over it can leave the old version running without a message. Then follow the [installation guide](INSTALL.md): open **Settings → Desktop app → Extensions → Manage**, drag the file onto **“Drag .MCPB or .DXT files here to install”** and click **Install**. The Plugins page does not install `.mcpb` files. Read the usage-log warning: Developer mode starts ticked; untick it if you do not want the log. Quit Desktop completely through the tray icon → **Quit**, since closing the window is not enough. Start Desktop, open a new chat and ask “Start Sekundanten and tell me its version”; check 0.0.36 and the logging notice, then choose your study folder on the computer’s own disk. The source installation steps follow below.

> Windows support is still being tested.
>
> 1. **Install Node 24.11 or later (the LTS line)** from nodejs.org. Node 22 is below this release’s minimum requirement of Node 24.11.
> 2. **Get the code.** If you are upgrading, first copy elsewhere any old usage-log files you want to keep: the `usage-….jsonl` files in the `logs` folder under your state folder (by default `%USERPROFILE%\.local\state\sekundanten\logs`) and its subfolders, and `usage-export.jsonl` if there is one. Sekundanten may delete them at its first start without copying them. Then clone tag `v0.0.36` as shown below. Git now keeps the method files unchanged. Alternatively, choose **Code → Download ZIP** at that tag and unpack it under your user folder.
> 3. **Install and build** in that folder: `npm.cmd ci --ignore-scripts`, then `npm.cmd run build`. Use PowerShell or Command Prompt.
> 4. **Check Node:** run `node --version`. This release requires Node 24.11 or later (the LTS line).
> 5. **Locate the client entry through Settings → Developer → Edit Config, then quit Claude Desktop completely through the tray icon → Quit before editing; closing the window is not enough.** Use the full path of `node`, for example `"C:\\Program Files\\nodejs\\node.exe"` in JSON. Follow section 3 below, including removal of the old connector entry when upgrading.
> 6. **Choose the state folder:** the default state is `%USERPROFILE%\.local\state\sekundanten`; `SEKUNDANTEN_STATE_DIR` can select another folder outside AppData. Store-installed apps keep a separate copy of AppData.
> 7. **Check the connection:** set up a workspace, add a file, read it back, quit Claude Desktop through the tray icon → **Quit** (closing the window is not enough), then start it again. Open a new chat and check the version with `sekundanten_start`. Report failures with the code Sekundanten shows in an issue in this repository.

On Windows, Sekundanten runs on **your own computer**: the AI client starts Sekundanten there and talks to it directly. For a remotely hosted connection, follow that connector's own instructions instead.

The steps below use Sekundanten's installation values. Its **[README](../README.md)** names the current release.

For now, Sekundanten is only for pupils aged 18 and over. Connecting the service is the teacher’s act.

## Before you start

- Windows 11, with your own user account.
- The AI client installed, for example Claude Desktop.
- [Sekundanten's README](../README.md) at hand.
- A folder on **the computer's own disk** for your Sekundanten workspace. Use a folder under your user folder outside cloud synchronisation, for example `C:\Users\<you>\Study`, or another private folder on the same disk.

These places are **not supported**. Set-up refuses the ones it can detect; a mapped network drive it cannot always detect, so do not choose one:

| Place | Why |
| --- | --- |
| A USB stick or memory card formatted as FAT or exFAT | Such drives give files no lasting identity, so the service cannot protect your files against being swapped. Sekundanten says: "Den här typen av enhet stöds inte. Välj en mapp på datorns egen disk." This means: "This type of drive is not supported. Choose a folder on the computer's own disk." |
| A cloud-synchronised folder, including OneDrive | Saving across synchronised copies has not been validated. |
| A network share (`\\server\share`) or a mapped network drive | Network drives can lock files, go offline and give files no lasting identity. |
| The top of a drive (`C:\`), the Windows folder, Program Files or ProgramData | These belong to the system. |
| A path longer than 260 characters, or a name longer than 255 | Windows cannot handle them reliably. Choose a shorter folder. Some characters, such as many emoji, count as two. |

## 1. Install what Sekundanten runs on

Sekundanten's README names what it needs and the exact versions. On Windows, it needs Node:

- **Node.js**: Install Node.js 24.11 or later (the LTS line) from nodejs.org with the Windows installer, and keep the option that adds Node to the PATH. Node 22 is below this release’s minimum requirement of Node 24.11.
Windows saving uses Node and does not need Python. Choose the `local-windows` placement when your client uses the launch declaration.

**Check:** open a new **Terminal** (PowerShell) window and run `node --version`. It prints the version you installed. If the command is not found, close every Terminal window and open a new one; if it is still not found, run the Node installer again and keep its PATH option.

Windows saving uses a share-denying open and does not need Python. A scanner or another reader can hold the lock file for a moment, so wait and retry if the folder is busy. Requests sent at once through one connection wait their turn, including course saves and course folder creation. A long wait ends in the busy message, usually within about 35 seconds, but a reply can come later because one connection admits eight calls at a time and the wait counts from admission. Cloud folders and network drives remain unsupported. See the [Windows validation evidence](#validation-evidence).

## 2. Install Sekundanten

Before you install or first start the new version, copy elsewhere any old usage-log files you want to keep: the `usage-….jsonl` files in the `logs` folder under your state folder (by default `%USERPROFILE%\.local\state\sekundanten\logs`) and its subfolders, and `usage-export.jsonl` if there is one. Sekundanten may delete them at its first start without copying them. Follow Sekundanten's README: download or clone Sekundanten into a folder of its own, for example `C:\Users\<you>\Apps\sekundanten`, then run the install and build commands it gives, in Terminal, in that folder.

Clone the repository by running these commands in PowerShell. The clone tag is the version named in the README:

```powershell
git clone --branch v0.0.36 https://github.com/tikankika-projects/sekundanten.git sekundanten
cd sekundanten
npm.cmd ci --ignore-scripts
npm.cmd run build
```

If PowerShell reports that `npm.ps1` cannot run because scripts are disabled, use `npm.cmd` as above, or run the commands in Command Prompt.

Keep Sekundanten's own folder separate from your workspace folder. Sekundanten's folder holds its program; the workspace holds your material.

## 3. Add Sekundanten's entry to Claude Desktop

Claude Desktop keeps its connectors in `claude_desktop_config.json`. A classic installation uses `%APPDATA%\Claude`; a Microsoft Store or MSIX installation keeps its configuration under `%LOCALAPPDATA%\Packages`. Open and edit it only through **Settings → Developer → Edit Config**, so you reach the configuration used by your installation.

1. **Locate the file.** In Claude Desktop, open **Settings**, then **Developer**, then **Edit Config**; this opens the folder with the file. Keep that folder open.
2. **Quit Claude Desktop completely before editing.** It writes its configuration back when it closes, so an edit made while it is running can be lost. Closing the window is not enough: right-click Claude in the system tray, by the clock, and choose **Quit**. If unsure, check in Task Manager that Claude Desktop has stopped.
3. **Add Sekundanten's entry** inside `"mcpServers"`, exactly as the README gives it, and keep any entries that are already there. If the file does not exist yet, create it with `{}` as its contents first. The entry uses the key `Sekundanten`, a `command` and its `args`. If upgrading, remove `--log-dir` and its following path if they point inside the installation (such as `.dev-local/diagnostics`); your own local client then uses `logs` under the state folder. Remove the old `sek` entry after adding `Sekundanten`, while keeping every other connector. Keep a valid existing state setting; the current Windows default is shown above, and old folders are not moved automatically. Keep using your study folder unless Sekundanten says at start that it uses an earlier save-record format; only then follow the steps below to set up a new folder and copy your material without the old internal records. If you have not yet done so, do the usage-log copy from section 2 before you first start the new version.
4. **Write Windows paths with doubled backslashes.** In this file a backslash must be written twice, so the folder `C:\Users\<you>\Apps\sekundanten` is written `"C:\\Users\\<you>\\Apps\\sekundanten"`. An alternative spelling uses forward slashes (`"C:/Users/<you>/Apps/sekundanten"`); check the saved entry and running release in the steps below. Write every path in full, starting with the drive letter. Find Node with `(Get-Command node).Source` in PowerShell and use that full executable path as `command`, for example `"C:\\Program Files\\nodejs\\node.exe"`.
5. **Save the file and start Claude Desktop.**
6. **Check that the change took.** Open **Edit Config** again and check that the `Sekundanten` entry still has the new executable and program paths and that the old `sek` entry is gone. In a new chat, check that Sekundanten and its tools are listed; ask it to call `sekundanten_start` and report `server.version`: it must be `0.0.36`. Its separate `release` field identifies the method manifest (a `first-trial-candidate-*` value), not the program version. If the old entry has returned, repeat the edit with the app fully closed.

A Windows 11 tester reported making the configuration file read-only during the restart. That is an observed workaround, not a verified requirement or a general fix. Keep the file writable for the procedure above; changing its read-only attribute does not establish that Claude loaded the new entry. Check the entry and the running release as described above.

Example settings: replace `C:/Users/<you>/Apps/sekundanten` with the full path of your installation folder. This new entry explicitly enables developer mode; read the [usage-log warning](../README.md#usage-log-in-developer-mode) and use `"--developer-mode", "false"` if you do not want this log:

```json
{
  "mcpServers": {
    "Sekundanten": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": [
        "C:/Users/<you>/Apps/sekundanten/dist/index.js",
        "--mode", "local",
        "--bundle", "C:/Users/<you>/Apps/sekundanten/method-manifest.json",
        "--developer-mode", "true"
      ]
    }
  }
}
```


Other AI clients keep their settings elsewhere; follow your client’s instructions for adding a local MCP connector.

## 4. Set up the workspace

### Upgrading a study folder from an earlier release

Your existing study folder keeps the method texts it has (ten if it was set up by 0.0.16), and new courses there copy only those. This version has no step that adds the other 26 to an existing folder; a newly set-up study folder gets all 36.

After quitting your AI client completely and before starting it again, remove `--log-dir` and the folder path after it from its Sekundanten entry if it points inside the installation, for example `--log-dir <installation>/.dev-local/diagnostics` from 0.0.8. Remove both arguments. For the complete quit, follow section 3, step 2. Diagnostics will use `logs` under the resolved state folder. The Windows default is unchanged; an explicit `SEKUNDANTEN_STATE_DIR` selects another folder. On macOS and Linux, the current default replaces the former default unless an override selects that old path; see the trial guide’s state-folder note. An installation-local path is refused. Shell, bridge and box launches still require an explicit private diagnostics directory outside the package and known workspace roots.

Keep using your study folder unless Sekundanten says at start that it uses an earlier save-record format. Only then set up a new folder and copy your files over. On Windows and every other platform, 0.0.13 names a folder with recognised earlier save-record formats at start and in its descriptions. Asking to set up a new folder proposes an unused sibling with the old name plus a number, such as `Study 2`; check and confirm it, or choose another place. The old folder is left unchanged. Its files and method support remain available, but no new call or method-delivery log entries are written there; separate technical diagnostics continue. Recognition is bounded and can be inconclusive. Current format-2 records remain compatible, including folders labelled 0.0.9 or 0.0.10. When a new folder is needed, copy your material without old internal records; earlier save history is not migrated.

1. Before you install or first start the new version, copy elsewhere any old usage-log files you want to keep: the `usage-….jsonl` files in the `logs` folder under your state folder (by default `%USERPROFILE%\.local\state\sekundanten\logs`) and its subfolders, and `usage-export.jsonl` if there is one. Sekundanten may delete them at its first start without copying them. Then follow the [upgrade procedure](TRIAL.md#upgrading-a-study-folder-from-an-earlier-release) for an existing clone or ZIP installation. Follow the [warning about supplied log folders](../README.md#usage-log-in-developer-mode) too. Keep your existing state setting: the Windows default `%USERPROFILE%\.local\state\sekundanten` is unchanged. The state-folder change described in the [trial guide](TRIAL.md) applies only to macOS and Linux.
2. After upgrading Sekundanten in Claude Desktop, if the chat says a tool does not exist, open **Settings → Connectors → Sekundanten**. Set each tool group to **Needs approval**, then back to **Always allow**, and start a new chat. This brought the 9 hidden tools back in the upgrade trial.
3. Keep using your study folder unless Sekundanten says at start that it uses an earlier save-record format. Only then, in your AI app, ask to set up a new study folder. Check and confirm the new path, separate from your old folder; follow steps 4 and 5 only for this new folder.
4. In File Explorer, copy the saved `.md` files you want to keep into the new folder's `Eget material`. Copy other personal files, such as images, into `Osorterat`. Copy each whole file: keep the Markdown header and block markers. Copy your material only; leave the old folder's `_system`, markers and internal records behind, and keep the new folder's own structure.
5. List the new folder and read back the copied texts; open images in your usual app. Save a new text beside the copies. Keep the old folder while you check your copies.

Hand copying adds no event line and brings no earlier save history into the new folder. The copied files keep their bytes, including a saved Markdown file's header. This is a file copy, with no conversion or migration of old save records.

Continue with [your Sekundanten workspace set-up](WORKSPACE.md). On Windows:

- After the parent folder is confirmed, Sekundanten remembers it in the state folder and creates any missing `.local`, `state` and `sekundanten` folders for the default `%USERPROFILE%\.local\state\sekundanten`. This also applies to an explicit setting equal to that default. For another `SEKUNDANTEN_STATE_DIR`, first create the folder two levels above it: for `C:\Study\state\sekundanten`, create `C:\Study`. Fallback diagnostic directories and files wait for a recorded study-folder choice. Without a supplied log directory, starting, choosing only a parent folder, viewing a proposal or declining creates no fallback diagnostic directory or file. A remembered study-folder choice still counts on later starts. Supplied-directory launches and experiments retain their earlier diagnostic behaviour.

- Choose a folder on the computer's own disk, as above.
- If the service answers that the drive is not supported, choose a folder on the computer's own disk instead, for example under your user folder.
- If the folder is busy, wait a moment and try again; if it keeps happening, close a program that has the file open, such as Word, Excel or a preview window.

## Where Sekundanten keeps its own files

- **Your workspace** holds your material, in the folder you chose.
- **Sekundanten's own state**, such as its remembered workspace and its internal markers, lies in a state folder that the service names, under `%USERPROFILE%\.local\state\sekundanten` for Sekundanten. `SEKUNDANTEN_STATE_DIR` overrides this default, but a folder inside `%USERPROFILE%\AppData`, `%LOCALAPPDATA%` or `%APPDATA%` is refused; it is never silently moved. The MCP log shows `STATE_UNDER_APPDATA`, and the error message names `SEKUNDANTEN_STATE_DIR`. Store-installed apps keep a separate copy of AppData. Do not move or edit the state folder.
- A missing `USERPROFILE` refuses the default. A non-absolute `USERPROFILE` is refused even when `SEKUNDANTEN_STATE_DIR` is set; correct it to the full path of your user folder first. State locations and AppData settings must be absolute and verifiable. A case or short-name alias is accepted only when it names the same entry in the same canonical parent.
- **Usage log and export:** Without `--log-dir`, they now live under `%LOCALAPPDATA%\sekundanten\usage-log`, separately from workspace state. With `--log-dir`, use its `usage-log` child. Exports contain only the new log; earlier entries are not exported and are removed by the separate start-up clean-up as they reach 30 days, with the old Windows retirement described above still applying. The supplied `box` and `box-developer` placements have no usage log; explicit box logging follows the separate [notice and choice contract](../README.md#box-connections). A Microsoft Store installation may instead use `%LOCALAPPDATA%\Packages\<Claude package>\LocalCache\Local\sekundanten\usage-log`; replace `<Claude package>` with the Claude package folder. This Store location has not yet been checked on a Windows computer. Follow the [export folder instructions](../README.md#export-a-usage-log) and confirm the location in the [trial](TRIAL.md#developer-mode-and-the-usage-log-trial).
- **Connection credentials:** Only Sekundanten’s local client connection needs no separate credential file. Every local shell connection and every box connection, including the read-only box client route, requires an external credential file named by `SEKUNDANTEN_SHELL_CREDENTIAL_FILE`; see the [credential requirements](../README.md#for-developers) and [Windows provisioning commands](TRIAL.md#shell-credential-on-windows).

## What "supported on Windows" means

A service says it is supported on Windows only when both of these have passed for its current release, and its README says so:

1. **An automated run** of its tests on Windows, on GitHub's Windows Server runner (`windows-latest`).
2. **A manual run** on a real Windows 11 computer, by a person, following this page: install, add the entry, set up a workspace, add a file, read it back, quit through the tray icon → **Quit** (closing the window is not enough), then start it again, open a new chat and check the version with `sekundanten_start`.

See the [Windows validation evidence](#validation-evidence) for Windows and Linux results. Automated results apply only to their named candidates.

Windows support is still being tested. The teacher and pupil are responsible for the material they use.

## When it fails

| What you see | What it usually means | What to do |
| --- | --- | --- |
| `node` is not recognised | The program is not installed, or not on the PATH | Install it again with the PATH option, then open a new Terminal window |
| The service is not listed after a restart | The entry has a mistake, often a single backslash, or Claude Desktop was not fully quit | Quit through the system tray → **Quit** (closing the window is not enough); check that every backslash is doubled and every path starts with the drive letter, and correct the entry before starting again. Open a new chat and check the version with `sekundanten_start` |
| The service is listed, but its tools show an error | The service is not built, or a path in the entry is wrong | Repeat the README's build step; check the path in the entry |
| "Den här typen av enhet stöds inte." ("This type of drive is not supported.") | The folder lies on a drive that gives files no lasting identity, such as a USB stick or memory card formatted as FAT or exFAT, or a network drive | Choose a folder on the computer's own disk |
| An error naming `SEKUNDANTEN_STATE_DIR` and AppData; `STATE_UNDER_APPDATA` in the MCP log | The state folder is inside AppData | Set `SEKUNDANTEN_STATE_DIR` to a folder outside AppData, for example under your user folder |
| `STATE_LOCATION_INVALID` | A state or AppData setting is not a verifiable full path, or `USERPROFILE` is invalid | Check that `USERPROFILE` names your user folder with a drive letter and that configured state and AppData locations are full paths; setting `SEKUNDANTEN_STATE_DIR` alone cannot fix a non-absolute `USERPROFILE` |
| A message that another program has the file open | A program, the antivirus or the search indexer holds the file | Wait a moment and try again; if it keeps happening, close a program that has the file open, such as Word, Excel or a preview window |
| A refusal that names 260 or 255 characters | The path or a name is too long | Choose a folder with a shorter path, or shorten the name |
