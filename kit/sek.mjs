import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';
import { fixtureCredential } from '../tools/fixture-credential.mjs';
import { join } from 'node:path';

/** Native mapping only: the pinned kit owns every probe and row classification. */
export function sekFactory({ profile, checkout, sdkRoot, Session, decode, additions = false }) {
  return {
    async open({ root, parent, mode }) {
      const resources = await realpath(await mkdtemp(join(await fixtureTemporaryParent(), 'sek-kit-launch-')));
      // Report only names within this private root, never launch paths or environment values.
      const withRetainedFolders = error => Object.assign(error, { retainedFolders: ['credential', 'logs'] });
      const closeSession = async session => {
        try { await session.close(); }
        catch (error) { throw withRetainedFolders(Object.assign(error, { retainWorkspace: true })); }
      };
      try {
      const diagnostics = join(resources, 'logs'), credential = await fixtureCredential(resources);
      const stateDir = join(parent, 'state');
      const launch = launchMode => ({
        command: process.execPath,
        args: [join(checkout, 'dist/index.js'), '--mode', launchMode,
          '--route', launchMode === 'box' ? (profile.routes?.box ?? profile.route) : profile.route,
          '--bundle', join(checkout, 'method-manifest.json'),
          '--workspace-parent', parent, '--log-dir', diagnostics, '--client-label', 'fixture-kit',
          ...(additions ? ['--add-hash-limit', '1'] : [])],
        cwd: checkout,
        env: { ...credential, [profile.stateEnv]: stateDir },
        sdkRoot,
      });
      const call = async (connection, name, request) => {
        const raw = await connection.call(name, request);
        try { return decode(raw); } catch { return { nativeEnvelope: raw }; }
      };
      const at = async (stage, operation) => {
        try { return await operation(); }
        catch (error) { error.message = `${stage}: ${error.message}`; throw error; }
      };
      const details = connection => ({
        server: connection.server, launch: connection.launch,
        inventory: connection.inventory.map(tool => ({ name: tool.name, schemaSha256: tool.schemaSha256,
          ...(tools.includes(tool.name) ? { inputSchema: tool.inputSchema } : {}) })),
        audit: connection.audit, lifecycle: connection.lifecycle,
      });
      const tools = ['tool', 'describe', 'tree', 'read'].map(role => profile[role]);
      let prepared, fixturePreparation;
      if (mode === 'box') {
        // Box selects an existing pointer and is read-only. Only the local fixture
        // session creates it, through the real native token round trip.
        const local = await at('Local fixture connection', () => Session.connect(launch('local'), {}));
        const ask = { location: root };
        let asked;
        try {
          asked = await at('Local fixture proposal', () => call(local, profile.tool, ask));
          if (asked.code !== 'NEEDS_CONFIRMATION' || typeof asked.confirmation?.token !== 'string')
            throw new Error('The local box-fixture preparation did not issue a token.');
          const confirmed = { location: root, confirm: asked.confirmation.token };
          prepared = await at('Local fixture confirmation', () => call(local, profile.tool, confirmed));
          if (prepared.ok !== true || prepared.pointer !== 'written')
            throw new Error('The local box-fixture preparation did not create a remembered workspace.');
          fixturePreparation = { mode: 'local', purpose: 'Create the fresh fixture and pointer before read-only box probes.',
            observations: [{ request: ask, response: asked }, { request: confirmed, response: prepared }] };
        } finally {
          await closeSession(local);
        }
        fixturePreparation.session = details(local);
      }
      const session = await at(`${mode} connection`, () => Session.connect(launch(mode), {}));
      const required = mode === 'box' ? tools.slice(1) : tools.filter(name => name !== profile.describe);
      if (required.some(name => !session.inventory.some(tool => tool.name === name))) {
        await closeSession(session);
        throw new Error('A mapped native tool is absent from the live inventory.');
      }
      return {
        workspaceRoot: root,
        location: root,
        allowedRoot: parent,
        stateDir,
        route: mode === 'box' ? (profile.routes?.box ?? profile.route) : profile.route,
        inventory: session.inventory,
        listTools: async () => ({ tools: session.inventory }),
        readTools: { tree: profile.tree, read: profile.read },
        callTool: (name, request) => call(session, name, request),
        marker: profile.marker,
        protectedPath: profile.protected,
        refFor: path => profile.refFor.prefix + Buffer.from(path.normalize(profile.refFor.normalisation), 'utf8').toString(profile.refFor.encoding),
        observe: reply => ({ ok: reply.ok === true, already: reply.alreadyInitialised === true, identity: reply.workspace?.ref }),
        init: request => mode === 'box' ? Promise.resolve(prepared) : call(session, profile.tool, request),
        ...(session.inventory.some(tool => tool.name === profile.describe)
          ? { describe: () => call(session, profile.describe, {}) } : {}),
        tree: request => call(session, profile.tree, request ?? {}),
        read: request => call(session, profile.read, request ?? {}),
        async close() {
          await closeSession(session);
          await rm(resources, { recursive: true, force: true });
          return {
            mode, tool: profile.tool, workspaceRoot: root,
            ...details(session), ...(fixturePreparation ? { fixturePreparation } : {}),
          };
        },
      };
      } catch (error) {
        if (error?.retainWorkspace === true) throw withRetainedFolders(error);
        await rm(resources, { recursive: true, force: true });
        throw error;
      }
    },
  };
}
