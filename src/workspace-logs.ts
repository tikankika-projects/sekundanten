import { isUuid } from './own-work-document.js';
import { constants } from 'node:fs';
import { lstat, mkdir, rename, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { creationFlags, directoryFlags, heldPath, openFile, openInHeldDirectory, pathHandleStat, replaceFile, sameIdentity, verifyComponent, verifyRegular, type Identity } from './platform.js';

export const workspaceLogLimit = 1024 * 1024;
export const methodTools = ['support_discover', 'support_prepare', 'method_read_sek'] as const;
// Keep retired usage tools so earlier call-log and usage rows remain readable.
export const loggedTools = [...methodTools, 'content_read', 'init_workspace_sek',
  'next_step_sek', 'ai_requests_read_sek', 'memos_read_sek', 'memo_add_sek',
  'ai_request_add_sek', 'ai_request_add_workspace_sek', 'ai_request_done_sek', 'ai_request_drop_sek',
  'upgrade_workspace_sek', 'init_context_sek', 'init_course', 'sekundanten_start', 'describe_workspace_sek', 'service_course_read_sek', 'workspace_tree_sek',
  'file_read_sek', 'workspace_file_sek', 'material_add_sek', 'operation_lookup_sek', 'own_work_describe', 'own_work_list', 'course_overview',
  'own_work_read', 'own_work_result_read', 'own_work_create', 'own_work_commit', 'own_work_operation_read', 'own_work_operation_recover', 'course_folder_create', 'usage_log_choice_sek', 'usage_log_status_sek', 'usage_export_sek', 'usage_notice_acknowledge_sek', 'usage_logging_stop_sek', 'unknown_tool'] as const;
const uuid = z.string().refine(isUuid);
// Historical callers retain their original route; new launches use client or shell.
export const callerSchema = z.strictObject({ route: z.enum(['teacher', 'ai', 'client', 'shell']), client: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/) });
export type Caller = z.infer<typeof callerSchema>;
// Direct store users have a provisioned default; MCP launches bind their own caller.
export const stdioCaller = Object.freeze({ route: 'client', client: 'stdio' } as const);
export const relativePath = z.string().min(1).max(4096).refine(value => !/[\\\p{Cc}]/u.test(value) && !/^[A-Za-z]:/.test(value) && value.split('/').every(part => !!part && part !== '.' && part !== '..'));
export const eventLineSchema = z.strictObject({
  eventRef: uuid, kind: z.enum(['create', 'write', 'add', 'setup', 'folder.create', 'direct']), ref: uuid, revision: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  unitRef: uuid.nullable(), at: z.iso.datetime({ precision: 3 }), route: z.enum(loggedTools).nullable(), caller: callerSchema.optional(),
  origin: z.enum(['teacher', 'learner', 'ai', 'system', 'source', 'mixed', 'unknown']), actor: z.enum(['teacher', 'learner', 'system']),
  operationId: uuid.nullable(), scan: z.literal('unscanned').nullable(), confirmedBy: z.enum(['host', 'token']).nullable(), path: relativePath,
}).refine(row => (row.kind === 'setup' || row.kind === 'folder.create' ? row.revision === null : row.revision !== null) &&
  (row.kind === 'direct' ? row.operationId === null && row.origin === 'unknown' : row.kind === 'setup' || row.operationId !== null));
export const callLineSchema = z.strictObject({
  at: z.iso.datetime({ precision: 3 }), callId: uuid, tool: z.enum(loggedTools), caller: callerSchema.optional(), outcome: z.enum(['ok', 'error']),
  code: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/).nullable(), durationMs: z.number().finite().nonnegative(),
  path: relativePath.refine(value => !/[\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)).optional(), resultBytes: z.number().int().nonnegative(), methodologyVersion: z.string().regex(/^[a-f0-9]{64}$/),
});
export type EventLine = z.infer<typeof eventLineSchema>;
export type CallLine = z.infer<typeof callLineSchema>;
export type LogDestination = { path: string; identity?: Identity; ref?: string; under?: string };
type Options = { sync?: boolean; archive?: string; beforeWrite?: () => Promise<void> };
/** Best effort, one O_APPEND write, without a writer lock or a helper process. Linux never falls back from the held parent. */
export async function appendLog(destination: LogDestination, name: 'events.jsonl' | 'calls.jsonl' | 'delivery.jsonl', input: object,
  options: Options = {}): Promise<'recorded' | 'unavailable'> {
  const handles: FileHandle[] = [];
  try {
    const row = name === 'events.jsonl' ? eventLineSchema.parse(input) : name === 'calls.jsonl' ? callLineSchema.parse(input) : input;
    const line = Buffer.from(JSON.stringify(row) + '\n');
    if (line.length > workspaceLogLimit) return 'unavailable';
    const guards: { path: string; handle: FileHandle | undefined; identity: Identity }[] = [];
    const verify = async () => {
      for (const guard of guards) {
        const named = await verifyComponent(guard.path);
        if (!named.isDirectory() || !sameIdentity(guard.identity, named)) throw Error('Changed log folder');
        if (guard.handle) {
          const held = await guard.handle.stat({ bigint: true });
          const current = process.platform === 'win32' ? await pathHandleStat(guard.path, true) : named;
          if (!held.isDirectory() || held.nlink === 0n || !sameIdentity(current, held)) throw Error('Changed log folder');
        }
      }
    };
    // Admission covers directory creation, rotation and O_CREAT as well as the append.
    const beforeWrite = async () => { await options.beforeWrite?.(); await verify(); };
    let path = destination.path;
    for (const part of ['', ...(destination.under ? relativePath.parse(destination.under).split('/') : []), '_system', 'logs']) {
      if (part) {
        await beforeWrite();
        const parent = guards.at(-1)!.handle;
        path = join(path, part);
        await mkdir(process.platform === 'linux' ? heldPath(parent!.fd, part) : path, { mode: 0o700 })
          .catch(error => { if (error.code !== 'EEXIST') throw error; });
      }
      const before = await verifyComponent(path);
      let handle: FileHandle | undefined;
      try { handle = await openFile(path, directoryFlags()); handles.push(handle); }
      catch (error) {
        if (process.platform !== 'win32' || !['EPERM', 'EISDIR', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      }
      if (!before.isDirectory() || !part && destination.identity && !sameIdentity(destination.identity, before)) throw Error('Changed log folder');
      guards.push({ path, handle, identity: before });
      await verify();
    }
    const parent = guards.at(-1)!.handle;
    const entry = (leaf: string) => process.platform === 'linux' ? heldPath(parent!.fd, leaf) : join(path, leaf);
    const current = await lstat(entry(name), { bigint: true }).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
    if (current && (!current.isFile() || current.isSymbolicLink() || current.nlink !== 1n)) return 'unavailable';
    if (current && current.size + BigInt(line.length) > BigInt(workspaceLogLimit)) {
      const archive = options.archive ?? name.replace('.jsonl', '.1.jsonl');
      const older = await lstat(entry(archive), { bigint: true }).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
      if (older && (!older.isFile() || older.isSymbolicLink() || older.nlink !== 1n)) return 'unavailable';
      const verifyRotation = async () => {
        await beforeWrite();
        const latest = await lstat(entry(name), { bigint: true });
        if (!latest.isFile() || latest.isSymbolicLink() || latest.nlink !== 1n || !sameIdentity(current, latest)) throw Error('Changed log segment');
      };
      await verifyRotation();
      if (process.platform === 'win32') await replaceFile(entry(name), entry(archive), process.platform, undefined, undefined, verifyRotation);
      else await rename(entry(name), entry(archive));
      await verify();
    }
    const flags = creationFlags(constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NONBLOCK ?? 0), true);
    await beforeWrite();
    const output = process.platform === 'linux' ? await openInHeldDirectory(parent!, name, flags) : await openFile(entry(name), flags, 0o600);
    handles.push(output);
    await beforeWrite();
    await verifyRegular(entry(name), output);
    const written = await output.write(line);
    if (written.bytesWritten !== line.length) return 'unavailable';
    if (options.sync) await output.sync();
    return 'recorded';
  } catch { return 'unavailable'; }
  finally { for (const handle of handles.reverse()) await handle.close().catch(() => undefined); }
}
export function changeLine(input: Pick<EventLine, 'eventRef' | 'kind' | 'ref' | 'revision' | 'path' | 'route' | 'operationId'> & Partial<EventLine>): EventLine {
  return { at: new Date().toISOString(), unitRef: null, caller: stdioCaller, origin: 'unknown', actor: 'learner', scan: null, confirmedBy: null, ...input };
}

/** A retained caller establishes only its own consumer route; old unbound routes prove none. */
export const sameCallerRoute = (recorded: Caller | undefined, current: Caller) =>
  (recorded?.route === 'client' || recorded?.route === 'shell') && recorded.route === current.route;
