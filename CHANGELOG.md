# Changelog

All notable changes to Sekundanten are recorded here. “Box” names the connection that keeps ordinary study files read-only, supports bounded notes writes and records method deliveries in the folder’s delivery log.

## [Unreleased]

## [0.0.36] - 2026-12-16

- First local and box set-up adds a practice course with four made-up texts; adopting an existing folder adds nothing. A removed practice course is not restored by later starts or set-up. Box set-up also accepts a valid current local study folder with all its recorded folders present, without changing its contents or records.
- Box connections deliver method support and Teori and record deliveries while keeping ordinary study files read-only. The shell offers AI-request and memo saving, request/memo lists, request dropping and the read-only “About Sekundanten” service course. Box AI-client connections offer next-step and request/memo reads and request done/drop; direct local AI-client connections offer those reads and dispositions plus memo saving. The box introduction explains server storage and delivery logging. Shell and default box connections declare amendment 0.0.45; the separate opt-in elements profile (`--box-shape elements`) declares 0.0.49. Box routes bind the launcher's folder independently of saved pointers; a separate set-up entry prepares and recovers box folders from pinned Git source.
- Text imports accept exact UTF-8 content, preserving bytes, spaces and line endings. The file type is optional: Sekundanten derives it from the file name and bytes, or refuses without saving if unclear. New import receipts report the stored file type; earlier receipts stay unchanged. Import records written by this version carry version markers and cannot be read by earlier versions after a downgrade.
- Declared actions have input labels per language, with English schema titles and single-field authorship-choice labels. NOVA shows “Studiemappen” and “Teori”, or “Study folder” and “Theory”. Claude Desktop and ChatGPT installation files include the connection details NOVA needs for an unpacked release. Complete source checkouts can start after compilation with tsc alone.
- Developer mode is on by default in the Claude Desktop test files, the developer ChatGPT archive and new source-connection examples on every supported platform. The plain ChatGPT archive keeps logging off. You can choose logging off; existing connections keep their setting. Usage logging also covers bridged local AI-client and local shell connections after a study folder has been chosen. The supplied `box` and `box-developer` placements keep usage logging off; explicit box launches with `--service-mode developer` and `--usage-log-dir` can log after the notice is delivered through the AI-client connection. Stopping that log requests removal of stored entries.
- If a study folder has moved or is missing, you can reconnect an existing folder or choose a new one. Recovery proposals and refusals write nothing; reconnecting requires a fresh yes and never recreates the missing folder. Usage-log status and the choice to stop logging remain available while the study folder is missing. Clearer messages explain the connection and recovery choices. Corrected tool annotations describe which calls can write and which act on the study folder.
- Guidance clarifies that 0.0.34 was not released separately and its changes first reach users in 0.0.35; the 0.0.35 code has had no complete Windows rerun or standard-account run. Windows guidance identifies NOVA's Reader as the component corrected in 0.0.35. ChatGPT updating guidance links directly to the Windows usage-log copying step and names the default folder. Usage-log status explains that an unreadable logging choice is shown as off.
- The 0.0.36 installation files have not yet been tried by hand in Claude Desktop or ChatGPT on macOS or Windows.

## [0.0.35] - 2026-12-03

Includes all changes prepared for 0.0.34, which was not released separately:

- Replaces the old usage log with the shared family usage log. Developer mode logs only on the direct AI-client connection. If the log becomes unusable, later work stops until you choose to continue without it; you can turn logging on again, stop it or ask for its status. Box mode has no usage log.
- Exports contain only the new log; nothing is sent by itself. Earlier entries are retired at start-up as they reach 30 days. On Windows, copy any old usage-log files you want to keep before updating: the first start may remove them without copying.
- NOVA’s Reader offers course texts and method support, including Teori. It changes no study content; saving happens in the AI client. It still records calls and method deliveries. On Windows, it reads only files with one link, leaving texts from interrupted saves unavailable until a writing connection tidies them.
- Selected tests of 0.0.34 passed on Windows 11 Home on 2026-12-03 after corrections; the final code has had no complete Windows rerun or standard-account run. These changes first reach users in 0.0.35.
- Adds two ChatGPT plugin files to the release: an ordinary file without a usage log and a developer file that keeps a usage log on this computer. The two files have not yet been tried in ChatGPT on macOS or Windows. Nothing is sent by itself.
- Adds a guide for the ChatGPT desktop app: it starts with downloading, checking and installing a plugin file, and keeps the manual connection as a second route.
- On Windows, NOVA’s Reader no longer reads a record left behind by an interrupted save when it checks a study folder’s save format.

## [0.0.34] - 2026-12-02 (not released separately; included in 0.0.35)

- Adds a guide for connecting Sekundanten to the ChatGPT desktop app, with installation help clearly marked as not yet tried.
- NOVA’s Reader has a separate connection for reading course texts and method support, including Teori. Saving happens in the AI client. The Reader changes no study content; it still records tool calls and method deliveries.
- On Windows, NOVA’s Reader no longer shows or reads a text left behind by an interrupted save until a writing connection has tidied it.
- Developer mode keeps a usage log only when you use Sekundanten directly in the AI client. You can continue without an unusable log, turn it on again or stop logging, and ask for its status.
- Exports contain only the new usage log. Earlier entries are not exported and are removed at start-up as they reach 30 days. Nothing is sent by itself.
- Box mode has no usage log for now.
- The 0.0.33 Windows test file was installed and used in Claude Desktop on a Windows 11 work computer on 2026-12-02. Selected tests of 0.0.34, including the corrected usage-log tests, passed on Windows 11 Home on 2026-12-03; the final code has had no complete Windows rerun or standard-account run.

## [0.0.33] - 2026-12-01

- The runtime dependency `cross-spawn` is updated to 7.1 to close a security advisory. Only the MCP SDK's client part uses it, and Sekundanten does not load that part; the program's behaviour is unchanged.
- The [installation guide](docs/INSTALL.md) now states the route status near the top, says that double-clicking the file does not install it, and marks both update-only steps. The README explains why 24 method bodies are available although there are 23 method texts.
- The last full Windows 11 Home run was of the 0.0.30 code: 2,817 tests, 2,610 passed, 3 failed, 204 skipped and 0 cancelled; basis: 448 tests, 0 failed and 93 skipped. Version 0.0.33 has not been run on Windows; these earlier results do not establish bundle or client readiness.

## [0.0.32] - 2026-11-30

- Installation files are `sekundanten-0.0.32-macos-test.mcpb` for macOS and `sekundanten-0.0.32-windows-test.mcpb` for Windows, both test versions with Developer mode ticked by default; the macOS file now carries its platform and test label.
- A new [installation guide](docs/INSTALL.md) follows Settings → Desktop app → Extensions → Manage and ends with dropping the file on the installation line and choosing Install. Earlier entries name the route Desktop used then.
- Clarifies that 24 of the 36 method files have bodies available to the AI; the other 12 are component declarations. The trial guide states the local-stdio client restriction and that saving relies on the AI reporting your decision.
- The last full Windows 11 Home run was of the 0.0.30 code: 2,817 tests, 2,610 passed, 3 failed, 204 skipped and 0 cancelled; basis: 448 tests, 0 failed and 93 skipped. The cause of the three course failures is not yet known. Version 0.0.32 has not been run on Windows; these earlier results do not establish bundle or client readiness.
- A development-only dependency used to build the installation files now uses a fixed version of `tmp`. The program and its runtime dependencies are unchanged; the package files inside the installation file record the change.

## [0.0.31] - 2026-11-29

- Includes 0.0.21 to 0.0.30, none of which was released separately.
- This text-only round clarifies the Windows usage-log upgrade order, makes the teachers’ part of the README simpler and explains public contributions. Software behaviour is unchanged from 0.0.30.
- A full Windows 11 Home test-suite run under a standard account, without Python, of the 0.0.30 code (unchanged in 0.0.31) with the test corrections had 2,817 tests: 2,610 passed, 3 failed, 204 skipped and 0 cancelled; the basis suite had 448 tests, 0 failed and 93 skipped. The recurring course cases passed when that file ran alone (88 tests, 0 failed). The three failing cases concern course folder names on Windows, as in 0.0.29. It is not yet known whether the cause is in the tests or in Sekundanten. Until this is settled, use a short, ordinary course name on Windows and report a refusal in an issue. The run does not establish bundle or client readiness.

## [0.0.30] - 2026-11-26 (not released separately)

- Developer mode starts enabled in the bundle’s installation settings, with a usage-log warning and an option to turn it off. New source installations state the choice explicitly; a source installation that does not set it still leaves it off. Clearer installation steps, a teacher and installer checklist and a route table separate recorded tests from checks still needed.
- You can ask for a local copy of your usage log and choose whether to send it. Reminders explain how to export without including your local log-folder path.
- Usage logging no longer needs Python on any system, and the opening notice explains how to switch developer mode off. On Linux, a stopped or crashed copy releases its usage lock.
- All copies using one usage-log folder must run on the same computer. Do not share that folder between computers, or between containers or sandboxes with separate networking. Do not share the log folder between a computer and a virtual machine on it (including Windows Subsystem for Linux), or between virtual machines.
- On Linux, stop all earlier copies before upgrading. If export keeps failing, ask your installer to stop all copies using that log folder and try again. If it still fails, your installer may need an administrator to check whether another account's program is holding the lock. Another account on the same Linux computer can deliberately block usage logging, export and clean-up by taking the lock the logging uses, though it gains no access to the log.
- Very long course names (over 255 bytes, which emoji and accented letters use up faster) are refused before checking the disk.
- On Windows, the default usage log moves to Local AppData. At the first start, old `usage-….jsonl` files in the `logs` folder under your state folder (by default `%USERPROFILE%\.local\state\sekundanten\logs`) and its subfolders, and `usage-export.jsonl` if there is one, may be removed without copying; copy any old usage files you want to keep before upgrading.
- A full Windows 11 Home run of the 0.0.30 code with the test corrections had three failures among 2,817 tests, in course tests; see 0.0.31.

## [0.0.29] - 2026-11-25 (not released separately)

- Installation and problem reporting are written for a public repository: clone the repository; open an issue without learner data to report a problem.
- Vulnerabilities go through the repository’s private vulnerability reporting, under Security → Report a vulnerability.
- Long saved-text file names prefer to end at a nearby whole word.
- Selected public method headers no longer show the author; the source files keep that information.
- Person-neutral wording and clearer guidance explain set-up, reading, connection and folder order.
- Min riktning stays a manifest draft: there is no repetition schedule or dedicated practice-attempt tool, and Sekundanten cannot save later changes into its two starting documents.
- Component declarations are no longer sent to the AI through method tools; it gets the method texts they name. Reviewing and reworking a text keeps its own method body.
- Install bundles through Settings → Extensions, uninstalling the earlier Sekundanten extension first. Licence files use LF line endings on Windows.

## [0.0.28] - 2026-11-22 (not released separately)

- Includes 0.0.21 to 0.0.27, none of which was released separately.
- An interrupted study-folder set-up can be finished in the local AI app after a fresh yes, when the folder holds only the original set-up files. The box cannot finish it.
- Optional developer mode keeps a usage log without text, file names or paths, locally and in a box. Nothing is sent automatically; box logging waits for your confirmation and can be stopped there.
- Local diagnostic logging waits for a recorded study-folder choice. A box refusal now attempts to undo a usage row still being written; a successful stop confirms removal, otherwise later starts and stop choices retry it. The wait for pending usage-log work at shutdown is limited to two seconds.
- The Windows credential step checks the existing owner and sets only the access rules, so it does not require administrator rights. Windows tests skip cases needing unavailable file-symlink privileges or a native Python backend.
- A manual Windows 11 test-suite run of 0.0.28's code passed. No GitHub Windows run of 0.0.28, Windows bundle build or trial, or trial in a chat client or NOVA is established. A test-suite pass does not establish client or bundle readiness. See the [validation evidence](docs/WINDOWS.md#validation-evidence).

## [0.0.27] - 2026-11-21 (not released separately)

- Optional developer mode keeps a usage log without text, file names or paths. Sekundanten sends nothing automatically.
- Entries older than 30 days are removed when Sekundanten next starts or records activity, at most hourly during activity. No expiry runs while it is stopped, and recording does not end after 30 days. Replies can carry a weekly reminder showing where the log lies; you choose whether to send its files.
- In a box, logging waits for your confirmation of the notice in the direct connection. You can stop it there and remove your earlier usage entries.
- On your own local connection, diagnostic logging now waits until you have chosen a study folder.

## [0.0.26] - 2026-11-21 (not released separately)

- If setting up your study folder was interrupted, Sekundanten can now offer to finish it in your local AI app after a fresh yes, when it can verify that the folder holds only what its set-up wrote.
- Earlier files stay unchanged. Another material file or an installation file cut short keeps the folder refused, with an explanation.
- The read-only box connection cannot finish an interrupted set-up.
- Windows support is still being tested.

## [0.0.25] - 2026-11-21 (not released separately)

- Includes 0.0.21, 0.0.22, 0.0.23 and 0.0.24, none of which was released separately; their entries in CHANGELOG.md list every change since 0.0.20.
- Since 0.0.20, in short: Claude Desktop and other AI chats no longer receive the large folder description (NOVA still does), saved-work lists and folder trees arrive in smaller pages, new course names follow stricter rules and cannot be the study folder's own names, and a refused course name explains the rules.
- When a course name is refused, the explanation now includes the study folder's own names in Swedish and English, such as mallar or inbox.
- Course naming rules are the same as in 0.0.24, and existing courses keep working.
- Internal check: a test for a refused set-up step now waits for its log entry and confirms that no other files changed.

## [0.0.24] - 2026-11-20 (not released separately)

- New courses cannot take the study folder's own names, in Swedish or English, regardless of capitalisation.
- Existing courses with these names keep working.
- A refused course name gives fuller naming guidance, including reserved names and emoji that look shorter than the program counts.
- Claude Desktop and other AI chats no longer receive the large folder description; NOVA still does.

## [0.0.23] - 2026-11-20 (not released separately)

- Includes 0.0.21 and 0.0.22, which were not released separately; read their entries below for changes since 0.0.20.
- Saving work reuses unchanged file readings while still checking for edits made outside Sekundanten.
- Saved-work lists and folder trees arrive in smaller pages, and the folder description carries shorter method entries.
- New course names follow the same rules on every computer: at most 64 characters (and 255 bytes, where an emoji counts as four), no `< > : " / \ | ? *`, no control characters or line breaks, no space or other blank character at either end, no full stop at the end, no `.`, `_` or `~` at the start, and no reserved Windows names such as `NUL` or system-file names `Thumbs.db` and `desktop.ini` (in any mix of capitals and lower-case letters). Existing courses keep their names and work as before; the AI may name a course without `kurser/`.
- Repeating a completed set-up puts back a missing internal file (`_system/ps-manifest.json`) using only the templates recorded for that study folder; a set-up left half-done is not changed.

## [0.0.22] - 2026-11-17 (not released separately)

- Includes 0.0.21, which was not released separately; read its entry below for changes since 0.0.20.
- The introduction now says how many entries and folders a course overview looks at, and when it leaves some out.
- The installation guides give the same account of the two Desktop files and who builds them; the Windows file is still for testing only.
- The guides now point to one account of Linux test results and make clear that later versions have had no full Windows run.
- The introduction tells you where to report problems and where to find the security reporting route.
- When a course name is refused, the message now says that it may have at most 64 characters and no colon or slash.

## [0.0.21] - 2026-11-16 (not released separately)

- The first answer when setting up a study folder is no longer shown as an error, and it is much shorter.
- Course overviews inspect at most 2,000 entries per folder and show at most 200 own folders, saying when more may remain.
- The guides clarify which versions were released, when state-folder settings need attention, and why existing study folders keep their method texts. The tester introduction explains course folders in plain words, and the glossary distinguishes macOS lock settings.
- A release can carry two unsigned files for Claude Desktop, one for macOS and one for Windows; Desktop warns about their publisher. The Windows file ends `-windows-test.mcpb` and has not yet been run on a Windows computer.
- Internal checks: the bundle build refuses files it must not include, and some tests were adjusted, including tests for Windows that have not yet been run on Windows. No production time limits changed.

## [0.0.20] - 2026-11-16

- Includes 0.0.17, 0.0.18 and 0.0.19, which were not released separately; read their entries below for changes since 0.0.16.
- At the start Sekundanten gives the AI the running version (“Version 0.0.20.”) and asks it to mention it once.
- A new study folder gets all 36 method library files in `mallar`, and a new course copies them into `method`. The ten files that earlier versions installed stay directly in the folder; the other 26 are in subfolders as in the library.
- Existing study folders and courses are not changed and keep what they have. New courses in older study folders copy only the templates those folders record as installed.
- If Sekundanten cannot confirm that a folder's kind was recorded, the reply now says that the kind could not be confirmed as recorded, where it used to say that it was not recorded.
- Use the same Sekundanten version on every computer that shares a study folder. In a study folder set up by 0.0.20 (its `mallar` folder has subfolders such as `processes`), Sekundanten 0.0.19 can read files and can create a course, which then gets only ten method texts, but it refuses to save your work, at the study-folder level and in every course. Sekundanten 0.0.19 was a test candidate that was never released. This was tested with 0.0.19; earlier versions were not run and are expected to behave the same. In a study folder set up before 0.0.20, earlier versions read and save as before. There, versions before 0.0.19, including the released 0.0.16, can also save into the `method`, `context` and `manifesto` folders, and their subfolders, of courses created by 0.0.19 or later, which 0.0.19 and 0.0.20 keep closed.

## [0.0.19] - 2026-11-13 (not released separately)

- Includes 0.0.17 and 0.0.18, which were not released separately.
- Newly set-up courses use English folder names: method, context, manifesto (with earlier), saved (with intentions), notes, texts, material, finished, hand-ins, journal and reflections, plus private _system/logs. Their course record carries layout 2. The course journal is the pupil's own writing; Sekundanten's operations journal stays separate under the study folder's _system/own-work/journal.
- Earlier courses keep their Swedish folders and work as before; nothing is moved or renamed. The study-folder level is unchanged.
- The repository's course-kinds.json lists each kind of place with its id, name, one-line description and folder, plus its earlier folder where one exists. Names and descriptions can be changed there without a code change.
- Course-folder creation accepts an optional kind, stored separately in the course's _system/folder-kinds.json, which older versions ignore. Untyped folders work as before. If saving a folder's kind fails, Sekundanten checks once whether it was saved anyway; the reply says the kind is recorded only when that check finds it, and the folder can be used either way.
- The new read-only course_overview lists folders by kind and date, at most 100 entries per folder, newest first. It marks longer lists as truncated and kinds without a folder as present: false. It writes nothing; its call-log line contains no path.
- If the same study folder is synchronised with a computer running an earlier version, such as the released 0.0.16 or the 0.0.18 candidate, that computer can still read and save in new courses, and it can save texts into a new course's `method`, `context` and `manifesto` folders, which 0.0.19 protects as reserved. Courses set up with an earlier version are not affected.

## [0.0.18] - 2026-11-13 (not released separately)

- Includes 0.0.17, which was pushed to GitHub but never released after its Windows run timed out.
- Sekundanten can now be packaged as one file (`.mcpb`) that Claude Desktop on macOS opens directly. A release has the file only when it is attached; until then the GitHub installation is the route. The file is unsigned, so Desktop warns about it.
- The maintainer builds that file from the release candidate only, and the build refuses texts that still carry authors' working notes.
- Windows automated tests now multiply their explicit time allowances by three and are divided into three parts balanced by measured file times (a few new files use estimates), so a slow test machine is less likely to fail a run. This does not guarantee a pass.
- A hung Windows test file is stopped after 70 minutes, before the job's own limit.

## [0.0.17] - 2026-11-11 (not released separately)

- Windows automated tests now run in three parts to fit within each job’s time limit.
- Course and Min riktning set-up now require the AI to send a fresh identifier for each attempt. If it sends a wrong one, it is asked to try again and nothing is written.
- The upgrade guide gives the commands for an existing clone and explains how to replace a ZIP installation and check the running version.
- The workspace guide corrects the file-list update watchdog to 10 seconds on every platform.
- The guidance then was that maintainers added the security label to vulnerability reports; reporters did not need to set it. The current reporting route is in [SECURITY.md](SECURITY.md).

## [0.0.16] - 2026-11-10

- This release is published together with 0.0.13 and 0.0.14; the 0.0.15 candidate was never published. Readable headers in saved texts give the AI's understanding of passage writers and named sources, not proof; saving relies on the AI saying the pupil decided. Files can hold passages by different writers; imports normally get small fingerprint files beside them; later saves may note hand edits. Folders with earlier save-record formats are recognised at start.
- Saving refuses a text or passage that starts with its own metadata header and asks the AI to write those details as ordinary lines. Nothing is saved or rewritten by that refused request. A passage saved by 0.0.14 with its own header block still permits property edits; to continue its text, save a new text with those details written as ordinary lines. If the AI supplies invalid authorship information, the save refusal asks the pupil to keep the text and ask the AI to try again; the input limits are explained to the AI.
- New courses include Connecting. Older study folders keep their nine method templates and can still create courses from them; existing courses stay unchanged. Course replies first confirm that the course was created or already exists. They explain that Sekundanten cannot save into its kontext or manifest folders; the pupil can ask for a text of her own in anteckningar or paste the information herself. The AI is told to claim a save only after confirmation.
- Tool guidance distinguishes reading or explaining one named method text from preparing support for the pupil's current work. The logging notice explains which tools were used and when, and that file names and paths are recorded. The logs never contain what the pupil writes.
- Clarifies that Word files (.docx) can be stored unchanged, but Sekundanten cannot read their contents. Accepted file types are unchanged. Unreadable older texts receive damaged-file advice. Readable older texts remain read only and can be saved as a new file on the pupil's request, leaving the original unchanged. The guides give one route for this.
- On Linux, saving still uses a small Python helper; macOS (normal installation) and Windows save with Node alone and do not need Python. On Linux, a slow Python start now has its own message asking the pupil to try again, rather than saying Python was not found, and Python is reused once found.
- After a Sekundanten upgrade, Claude Desktop hid 9 of its 22 tools whose definitions had changed, including `own_work_create` and `init_course`. The guides give the step that brought them back: in Settings → Connectors → Sekundanten, set each tool group to “Needs approval”, then back to “Always allow”, then start a new chat.
- On Windows, setting up a study folder now writes its method manifest; before, it was silently left out. After a save, the folder's file list may take up to 10 seconds to update, instead of 2.5. On a slow Windows computer the save reply can wait that long; in a very large folder the list can still lag behind until a later save. The saved text is never affected.

## [0.0.14] - (not released separately; published with 0.0.16)

- Saved Markdown files have a readable header with the AI's understanding of who wrote each passage and any named sources. This is not proof of authorship. Saving relies on the AI saying you decided; the program does not ask again.
- One file can hold passages by different writers, with their sources, or one passage can be split. New texts have no embedded passage markers. Removing or joining passages is not available.
- New courses and method copies get their own records without changing copied method text. Imported files keep every byte and normally get a small `.ps.json` file beside them with the time added and a file fingerprint, no content. An import's missing extra file does not undo its save; workspace metadata failures do not stop setup.
- A private index is rebuilt after writes. A later save may note a hand edit without rewriting your file; reads add no such event, and the log is incomplete. Index failures leave saves confirmed.
- Existing files are not converted. Older saved texts can be listed and read with their old header and markers omitted. They remain read only; on your request, the AI can save the visible text as a new file, leaving the old one unchanged. Older courses and imports remain usable. `.sekundanten.json` and `min-riktning/` files have no shared metadata header.

## [0.0.13] - (not released separately; published with 0.0.16)

- Shares the bounded older-folder judgement across calls for one minute; a recognised older folder stays recognised for that process.
- Windows test fixtures skip only when file symlink creation lacks the required privilege, wait for completed call-log rows, allow longer individual slow-machine runs and clean their private process folders.
- Corrects the Windows settings-folder notice and recognises retired refusal and conflict records with the older-folder explanation. Updates the method inventory and [Windows validation evidence](docs/WINDOWS.md#validation-evidence).

- On every platform, start and folder descriptions name a study folder with recognised earlier save-record formats and explain setting up a new one. A new-folder request proposes an unused numbered sibling, created only after confirmation; you can choose another place. The old folder stays unchanged, with no new call or method-delivery log entries. Reading and method support remain available. Current format-2 folders remain compatible; an inconclusive bounded check does not label a folder as older.

## [0.0.12] - 2026-11-05

- Includes the changes listed under 0.0.11, which was not published separately.
- Save and edit texts in a chosen course and folder, or use Eget material without a course selection. Create a course folder on your decision; missing parents are not created and existing folders are never replaced.
- Settlement uses the same location, keeping copies’ histories separate; a changed course binding after publication reports uncertainty.
- Receipts and lookup include the course and relative folder. Saves, edits and folder creation use the course’s event log; calls remain in the study log. Method preparation and reads can also tie their delivery row to a chosen course; the delivery log travels with a shared or moved course folder. A bad course or unavailable course log keeps the text available and uses the study log.
- Folder replies give both languages, moved texts and renamed courses explain what to do next, and listing explains its one-folder scope. Temporary-shaped folder names are refused.
- Windows saving uses Node without Python; Linux keeps Python.
- A scanner or reader can briefly make saving busy. Several saves, imports or course folder creations sent at once through one connection now wait their turn. Cloud folders and network drives remain unsupported.
- Windows saving has so far been seen working only on GitHub's Windows Server runners, not on Windows 11, and no run has yet passed the whole test suite in one go.

## [0.0.11] - 2026-11-04 (not released separately)

- On a local connection, choose or connect your study folder on your explicit yes before using method support. Min riktning is offered next and may be declined. The read-only box uses the administrator’s prepared folder. Save and edit texts in a chosen course and folder, or use Eget material without a course selection. Create a course folder on your decision; missing parents are not created and existing folders are never replaced.
- All 36 explicitly declared texts are delivered with their authored status intact. Reading one text returns only that text and names related texts for separate reads; preparing a complete method bundle remains available.
- A new saved text appears only as a complete file. After an interrupted edit, a fresh save against the current file can proceed; an abandoned draft is never published. Keep your draft until you have checked a missing or uncertain save reply. Settlement uses the same location, keeping copies’ histories separate; a changed course binding after publication reports uncertainty.
- A lost save or edit reply can be checked through the same connection without exposing your text in the save history. Successful file and named-folder reads record their path in the local call log; keep pupils’ names out of file names. Receipts and lookup include the course and relative folder. Saves, edits and folder creation use the course’s event log; calls remain in the study log. Method preparation and reads can also tie their delivery row to a chosen course; the delivery log travels with a shared or moved course folder. A bad course or unavailable course log keeps the text available and uses the study log.
- Refusals give supplied Swedish and English explanations, including what to do with oversized text or files. The first start line gives the test-version notice in the chosen language. Folder replies give both languages, moved texts and renamed courses explain what to do next, and listing explains its one-folder scope. Temporary-shaped folder names are refused.
- A saved document is limited to 256 KiB; imports are limited to 1 MiB and require exact file bytes. If the AI lacks those bytes, put the original in Osorterat yourself. New saved-file names keep å, ä and ö. A new folder warns after setup if its drive cannot safely publish new texts.
- Start a new study folder for material from any earlier release, including 0.0.9 and 0.0.10, and copy your files without old internal records. Earlier save history is not migrated. Starting ignores the former settings folder rather than refusing the connection.
- Folder controls and continued listings also work in read-only box mode. Production uses Node 24; later major versions are unchecked. Validation so far is on macOS; Windows Server and Ubuntu automated suites, and manual Windows 11 and Linux trials, remain pending. Windows support was still pending at this release.

## [0.0.10] - 2026-11-02

- Compatible local clients can offer a labelled action to save your own text once your folder is connected and intact.
- Each listed file carries its own open action; folder listing controls carry their component labels and references, and form fields have Swedish and English titles.
- Repeating a save keeps its ID and request. Saving again after a deleted file needs your new decision and a new ID; an unresolved save asks you before continuing.
- Folder set-up uses the updated shared component without changing workspaces made with 0.0.9. Full checks for 0.0.10 ran on macOS only. Native Windows performance has not been measured.
- The Windows Server and Ubuntu automated test suites, and manual Windows 11 and Linux trials, are pending for 0.0.10. The GitHub Actions results recorded for 0.0.8 apply to their named candidates only.

## [0.0.9] - 2026-11-02

- Saved texts no longer have copies in save records, even before confirmation. Repeating a save never recreates a deleted file.
- Changes and tool calls have local logs of acts and outcomes, never document text. Set-up and start explain where they are kept and warn against pupils’ names in file names. In local mode, reads add one call-log line after binding and may create `_system/logs`; box mode writes no call log.
- Imported names keep å, ä and ö; other file types can be stored unchanged as opaque bytes. Photograph metadata is kept unchanged too. The [name and privacy rules](README.md#data-and-privacy) explain which extensions are kept.
- Host confirmation questions wait up to five minutes. A timed-out or cancelled question makes no change in that step; overlapping workspace set-up or upgrade calls ask you to try again later.
- Start a new test folder. Earlier save records are incompatible and must not be copied into the new workspace; there is no migration. Before deleting the old test workspace, copy any work you want to keep to a safe location. Delete the old test workspace, which still holds copies of texts.
- Limits: photographs over 1 MiB are refused; interrupted saves can stay blocked and interrupted imports can hold new imports for up to seven days. A client that closes its input at once drops requests still in flight. See [saving and import limits](README.md#data-and-privacy) for retained file names, temporary files and what to do after a crash.
- Logs can miss or repeat lines after a crash, omit edits outside the tools and have no personal viewing screen yet. See [logging limits](README.md#what-is-logged) for rotation, retained file names and workspace-level calls. Windows and Linux checks have not yet run on this version.

## [0.0.8] - 2026-11-01

These results were recorded on 1 November 2026 for the 0.0.8 release candidates.

- Full Windows suite in GitHub Actions, on an earlier 0.0.8 release candidate: Node 24.22 (12 minutes) and Node 24.11 (26 minutes) each had 672 passed, 92 skipped by design and 0 failed; both completed without a hang.
- Full Linux suite in GitHub Actions, on the later 0.0.8 release candidate: 1306 tests, 1280 passed, 0 failed and 26 skipped by design. The first native Linux run of the held-folder code in GitHub Actions, on the earlier 0.0.8 candidate, had 1305 tests, 1262 passed, 17 failed and 26 skipped; all 17 failures were test fault injections that missed the held-folder path, fixed in test files only.
- Windows test selection in GitHub Actions, on the later 0.0.8 candidate, ran the four changed test files on Node 24.11 and 24.22: each had 70 passed, 25 skipped by design and 0 failed. No manual Windows 11 or Linux run of this release has been made; Windows support is still being tested.
- Supported Node versions are 24.11 and later, the LTS line; older Node 24 releases are no longer supported.
- A full save journal refuses new operations before opening all earlier records, preserving existing outcomes without pruning.
- Private temporary names are shorter.
- Linux creation of own-work journal records, creation records, own-material documents, course copies and course records is now anchored to the held folder so a swapped ancestor cannot redirect submitted bytes outside the workspace.
- Method reads declare that they log delivery; an empty diagnostic-log option is refused, and the guides clarify path limits and the separately distributed conformance kit.

## [0.0.7] - 2026-11-01

- A glossary explains the method’s structure and the words used in the guides.
- Compatible clients can read the launch declaration in the shared format and use service descriptions, navigation and named read actions to show the workspace and method texts.
- Set-up component 0.4.24 refuses a chosen root beneath a home folder that is the whole drive.
- After you add the Osorterat inbox, other running copies refresh their connection without a restart.
- Saving texts with long titles now works within Windows file-name limits.
- Relative launch paths for the method declaration and diagnostic log resolve from the installed package folder; full paths still work.
- Automated Linux checks run on Ubuntu with Node 24; no manual Linux run of this release has been made.
- Windows support is still being tested; no manual Windows 11 run of this release has been made.

## [0.0.6] - 2026-10-30

- Windows support is still being tested; use Node 24 LTS, with file checks that work throughout Node 24. Automated Windows checks also verify that installed method files keep their exact bytes.
- On Windows, the state folder stays outside the whole AppData folder, including when other AppData locations are configured; invalid state settings receive a distinct error.
- Add an empty Osorterat inbox to an existing workspace after your confirmation, without moving or changing your files.
- On macOS, saving needs no Python; Windows and Linux still need it.
- Clearer guides explained installation, folder choices and the teacher’s and pupil’s responsibility for real data; the reporting route then was an issue titled "Security" with no details. The current reporting route is in [SECURITY.md](SECURITY.md).
- Add a launch declaration so compatible hosts can start the local and read-only box connections.

## [0.0.5] - 2026-10-30

- On Windows, the state folder now lives under your user folder, not AppData, so that Sekundanten also works when Claude Desktop comes from the Microsoft Store.
- Install Node 24 LTS for this test release.
- Cloning with Git on Windows keeps method files byte-exact.
- The Windows guide explains first-time Python, terminal and client configuration steps; Windows support is still being tested.
- When upgrading, remove the old `sek` connector entry after adding `Sekundanten`.
- Corrected guides explain save journals, the Windows state folder, the reported Windows connection and saving failures, and which test release receives security fixes.

## [0.0.4] - 2026-10-29

- The connector is now named `Sekundanten` in your AI client's settings.
- XML and other files that are not plain text are now marked as inert attachments when your AI reads them.
- Safer locking and file handling protect saved work when files are open or folders change.
- Windows support is being prepared; a Windows set-up guide is available, and a real Windows 11 run is still required.
- Clearer guides explain installation, saving and where your personal details go.

## [0.0.3] - 2026-10-29

- You can add files to your folder once it is set up; added files are marked as not yet checked.
- Your AI can list and read the texts you have saved in your folder.
- For safer file handling, Sekundanten no longer writes its log into a file that is also stored somewhere else, and it leaves out saved texts that are also stored in another folder.
- The vulnerability reporting route then was through issues labelled `security` in this repository, as explained by the security and conduct guides at the time. The current reporting route is in [SECURITY.md](SECURITY.md).
- The workspace and saving guides now explain adding files and reading saved texts, and give the current method versions.
- The installation guide now prepares the folder needed to remember your choice on a fresh Mac.

## [0.0.2] - 2026-10-27

- A clearer GitHub installation guide helps you set up the test version and your AI client's connection.
- The guide now explains that saving needs Python 3 on macOS or Linux with a POSIX file system; Windows does not work for saving.
- The security guide tells you whom to contact privately if you find a vulnerability.

## [0.0.1] - 2026-10-27

- The first test version: it can change and contain faults, and it asks the AI to tell you so at the start.
- Sekundanten gives your AI chat method texts that support you as you make sense of material, find your way in a subject and set a direction.
- You choose a folder for your work and say yes before anything is created in it; Sekundanten remembers your choice.
- You can write, save and read back your own texts there. Each new text is its own file; changing a saved text replaces it.
- You can set your direction, create a course and read the method texts themselves.
- Not yet: adding files (the option is shown but refused) and saving in hosted (box) mode.
- A log in your folder records which method texts were given to the AI or shown to you, never their text. Your teacher is responsible for the material you use.
