# Install Sekundanten in the ChatGPT desktop app

For a teacher and a pupil aged 18 or over. Connecting the service is the teacher’s act.

**Status:** A hand-built plugin archive for Sekundanten 0.0.33 was installed and started Sekundanten on macOS on 2026-12-02. The tool-built files of 0.0.35 have not yet been tried on macOS or Windows. Developer mode and its logging choices have not yet been tried in ChatGPT. Claude Desktop remains the main tested client and has an [installation file](INSTALL.md).

## Install a plugin file

You need the ChatGPT desktop app with plugin archive upload available and Node.js 24 (24.11 minimum) installed. The plugin runs `node`; it does not include Node.js. ChatGPT’s [Work guide](https://learn.chatgpt.com/docs/get-started-with-work) explains how to choose and use plugins.

1. **Choose and download a file.** From the [0.0.35 release page](https://github.com/tikankika-projects/sekundanten/releases/tag/v0.0.35), choose one:

   | File | Usage log |
   | --- | --- |
   | `sekundanten-0.0.35-chatgpt-test.zip` | Ordinary: developer mode off, no usage log. |
   | `sekundanten-0.0.35-chatgpt-developer-test.zip` | Developer: keeps a usage log on this computer and tells you at start. |

   In developer mode, you can ask to stop logging, turn it on again, check its status or export it. Sekundanten asks about logging only if the log cannot be written; work then stops until you choose to continue without it. The log records tool activity without your text or file names. Nothing is sent by itself. Read the [usage-log warning and rules](../README.md#usage-log-in-developer-mode) before choosing the developer file.

2. **Check the download.** Compare its SHA-256 with the value on the release page. On macOS, run `shasum -a 256 <downloaded-file.zip>`; in Windows PowerShell, run `Get-FileHash -Algorithm SHA256 <downloaded-file.zip>`. If the values differ, do not open it; download a fresh copy and compare again. If they still differ, use the manual route below.

3. **Upload and install.** In ChatGPT, choose **Customise → Plugins → Add → Upload plugin archive** (**Anpassa → Pluginer → Lägg till → Ladda upp pluginarkiv**). Choose the ZIP file, then **Add plugin** and **Install plugin**.

4. **Restart and check.** Quit ChatGPT completely: on macOS press **Cmd-Q**; on Windows quit from the tray. Reopen it and start a new chat in **Work** mode with the Sekundanten plugin chosen. Ask **“Starta Sekundanten och berätta vilken version den har.”** Check that it reports version **0.0.35**. With the developer file, also check that it tells you about the usage log.

5. **Choose your study folder.** The folder questions appear as ChatGPT dialogues with **Ja/Nej** and **Accept** (**Acceptera**). Read the proposed location before accepting. Nothing is created before your yes. After the study folder is created or connected, Sekundanten offers **Min riktning** if its starting documents are missing; you may say no. You can then ask to create a course. Creating Min riktning or a course also needs your yes.

**Updating:** remove the old Sekundanten plugin, upload the new file and follow the restart and version check above. If you are updating an earlier Windows installation, first [copy any old usage-log files you want to keep](INSTALL.md). Sekundanten may delete them at its first start without copying them. Your study folder stays as it is.

**Removing:** remove the Sekundanten plugin. Your study folder stays yours. The state folder and any usage-log files stay on the computer.

If Sekundanten’s tools are not available in the chat, ChatGPT in Work mode may try to start Sekundanten itself through the terminal. Do not accept that; check the installed plugin and restart the app instead.

## Manual MCP connection

Use this route if you build from source. You need Git, Node.js 24 (24.11 minimum) and local MCP servers under **Settings → Plugins → MCPs** (**Inställningar → Pluginer → MCP:er**). This form was used on macOS on 2026-12-02 with 0.0.33; the manual route has not yet been tried on Windows or with 0.0.35.

1. **Fetch and build.** In a terminal, run:

   ```sh
   git clone --branch v0.0.35 https://github.com/tikankika-projects/sekundanten.git sekundanten
   cd sekundanten
   npm ci --ignore-scripts
   npm run build
   ```

   Keep the program folder separate from your study folder. Run `node -p "process.execPath"` to find the full path of Node.

2. **Add the connection.** In ChatGPT’s MCP settings, choose **Add → Add MCP server** (**Lägg till → Lägg till MCP-server**). Name it `Sekundanten`, choose **STDIO** and set **Command** to the full path of `node`.

   Enter these arguments in order, **one per field**. Replace `<installation>` with the full path of the program folder, without `~` or shell variables. Do not include the backticks.

   | Argument field | Value |
   | --- | --- |
   | 1 | `<installation>/dist/index.js` |
   | 2 | `--mode` |
   | 3 | `local` |
   | 4 | `--bundle` |
   | 5 | `<installation>/method-manifest.json` |
   | 6 | `--developer-mode` |
   | 7 | `false` for no usage log, or `true` for the developer log described above |

   Leave the working directory empty. If your installer uses `SEKUNDANTEN_STATE_DIR`, keep its full path; otherwise leave it unset. See the [state-folder guidance](../README.md#developer-installation-from-github). Choose **Save**, quit ChatGPT completely and reopen it. Start a new **Work** chat with Sekundanten chosen and ask **“Starta Sekundanten och berätta vilken version den har.”** Check that it reports version **0.0.35**, then choose your study folder as above.

**Updating a source installation:** in the program folder, run `git fetch --tags`, `git checkout v0.0.35`, `npm ci --ignore-scripts` and `npm run build`. In Windows PowerShell use `npm.cmd` for the npm commands. Keep the same MCP paths and state setting, quit ChatGPT completely, reopen it and check the version in a new Work chat. For an earlier Windows installation, copy any old usage-log files you want to keep before updating, as described above.

**Removing a manual connection:** remove the Sekundanten entry from ChatGPT’s MCP settings. You can then delete the built program folder. Your study folder stays yours; the state folder and any usage-log files stay on the computer.
