import { randomBytes, randomUUID } from 'node:crypto';
import { constants, realpath as nativePaths, type BigIntStats } from 'node:fs';
import { chmod, link, lstat, mkdir, open, readdir, rename, rmdir, unlink, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { createConnection, createServer } from 'node:net';

export type Words = { sv: string; en: string };
export type UsageTexts = {
  start: Words; reminder: Words; boxReminder: Words; stop: Words; offByChoice: Words;
  boxSetup?: Words;
};
export type UsageSettings = {
  serviceName: string;
  serviceVersion: string;
  enabled: boolean;
  explicit: boolean;
  box?: boolean;
  toolSuffix: string;
  usageFolderName: string;
  tools: readonly string[];
  writingTools: readonly string[];
  documentKinds: readonly string[];
  clients: readonly string[];
  outcomes: readonly string[];
  codes: readonly string[];
  fallbackCode: string;
  stateDirectory: string;
  logDirectory?: string;
  sharing: 'per-process' | 'process-safe';
  texts: UsageTexts;
  capacityBytes?: number;
  lockWaitMs?: number;
  check?: (folder: string) => Promise<void>;
  prepare?: (folder: string) => Promise<void>;
  permission?: () => Promise<'confirmed' | 'pending' | 'refused'>;
  now?: () => number;
  testHooks?: UsageTestHooks;
};
/** Internal test adapters; services never pass these. */
export type UsageTestHooks = {
  lockAcquire?: () => void;
  lockStep?: (step: 'claim' | 'bound' | 'contended' | 'recover' | 'release' | 'closed', pathname: string) => Promise<void>;
  choiceLockStep?: UsageTestHooks['lockStep'];
  choiceStep?: (step: 'capture' | 'captured' | 'removed', pathname: string) => Promise<void>;
  lockConnect?: (pathname: string) => Promise<string | undefined>;
  exportBytes?: number;
  reminderLockWaitMs?: number;
  platform?: NodeJS.Platform;
  lockPlatform?: NodeJS.Platform;
  localAppData?: string | undefined;
  inspect?: (pathname: string) => Promise<BigIntStats>;
  nativeRealpath?: (pathname: string) => Promise<string>;
  io?: (operation: string, pathname: string) => void;
  open?: typeof open;
  readdir?: typeof readdir;
  probe?: () => Promise<boolean>;
  write?: (file: FileHandle, bytes: Buffer, position: number, pathname: string) => Promise<number>;
  sync?: (file: FileHandle, pathname: string) => Promise<void>;
};
export type CheckedUsageSettings = UsageSettings & { capacityBytes: number; lockWaitMs: number };
export type UsageRoute = 'client' | 'shell';
export type UsageEnd = 'closed' | 'lost' | 'stopped' | 'unknown';
export type EditFacts = { act: 'added' | 'changed' | 'moved' | 'deleted'; documentKind: string };
export type CallFacts = { tool: string; outcome: string; code: string; durationMs: number; resultBytes: number };
type RowBase = {
  at: string; session: string; route: UsageRoute; client: string; serviceVersion: string;
};
export type UsageRow =
  | (RowBase & { kind: 'connection.open' })
  | (RowBase & { kind: 'connection.close'; end: UsageEnd; calls: number })
  | (RowBase & { kind: 'call' } & CallFacts)
  | (RowBase & { kind: 'edit' } & EditFacts);
type ErrorCode = 'USAGE_SETTINGS_INVALID' | 'USAGE_ROW_INVALID' | 'USAGE_FOLDER_UNUSABLE' | 'USAGE_LOCK_UNAVAILABLE';

export class UsageLogError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode) {
    super(code);
    this.name = 'UsageLogError';
    this.code = code;
  }
}

function requireUsage(condition: unknown, code: ErrorCode): asserts condition {
  if (!condition) throw new UsageLogError(code);
}
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const usageToken = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9._+-]{1,64}$/.test(value);
const suffixValid = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9]+$/.test(value);
const member = (values: readonly string[], value: unknown): value is string =>
  typeof value === 'string' && values.includes(value);
const exactFields = (value: Record<string, unknown>, fields: readonly string[]) =>
  Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
const noticeNames = ['start', 'reminder', 'boxReminder', 'stop', 'offByChoice'] as const;

export function checkUsageSettings(settings: UsageSettings): CheckedUsageSettings {
  const invalid = 'USAGE_SETTINGS_INVALID';
  requireUsage(record(settings) && usageToken(settings.serviceVersion), invalid);
  for (const name of ['tools', 'writingTools', 'documentKinds', 'clients', 'outcomes', 'codes'] as const) {
    const list = settings[name];
    requireUsage(Array.isArray(list) && list.every(usageToken) &&
      new Set(list).size === list.length, invalid);
    if (['tools', 'outcomes', 'codes'].includes(name)) requireUsage(list.length > 0, invalid);
  }
  requireUsage(settings.writingTools.every(tool => settings.tools.includes(tool)), invalid);
  requireUsage(member(settings.codes, settings.fallbackCode), invalid);
  requireUsage(suffixValid(settings.toolSuffix) && typeof settings.usageFolderName === 'string' &&
    /^[A-Za-z0-9-]+$/.test(settings.usageFolderName), invalid);
  requireUsage(settings.box === undefined || typeof settings.box === 'boolean', invalid);
  requireUsage(!settings.box || settings.explicit === true && text(settings.logDirectory) &&
    Object.hasOwn(settings.texts ?? {}, 'boxSetup'), invalid);
  if (settings.box) {
    try {
      requireUsage(!devicePath.test(settings.logDirectory!) && !networkPath.test(settings.logDirectory!), invalid);
      localFolder(settings.logDirectory, settings.testHooks?.platform ?? process.platform);
      if (lockPlatform(settings) === 'linux') {
        const state = localFolder(settings.stateDirectory, settings.testHooks?.platform ?? process.platform);
        usageSocketPath(usageSocketCandidate(folderPaths(state).join(state, usageChoiceMutexRoot, 'usage-log')));
      }
    } catch { throw new UsageLogError(invalid); }
  }
  requireUsage(record(settings.texts) && (exactFields(settings.texts, noticeNames) ||
    exactFields(settings.texts, [...noticeNames, 'boxSetup'])), invalid);
  for (const name of [...noticeNames, ...(Object.hasOwn(settings.texts, 'boxSetup') ? ['boxSetup'] as const : [])]) {
    const words = settings.texts[name];
    requireUsage(record(words) && exactFields(words, ['en', 'sv']) && text(words.en) && text(words.sv), invalid);
  }
  const capacityBytes = settings.capacityBytes ?? 64 * 1024 * 1024;
  const lockWaitMs = settings.lockWaitMs ?? 5000;
  requireUsage(Number.isSafeInteger(capacityBytes) && capacityBytes > 0, invalid);
  requireUsage(Number.isFinite(lockWaitMs) && lockWaitMs >= 50 && lockWaitMs <= 10000, invalid);
  return { ...settings, capacityBytes, lockWaitMs };
}

function toolName(prefix: string, suffix: string): string {
  requireUsage(suffixValid(suffix), 'USAGE_SETTINGS_INVALID');
  return prefix + suffix;
}
export function usageChoiceTool(suffix: string): string { return toolName('usage_log_choice_', suffix); }
export function usageExportTool(suffix: string): string { return toolName('usage_export_', suffix); }
export function usageStatusTool(suffix: string): string { return toolName('usage_log_status_', suffix); }

const rowFields = ['at', 'kind', 'session', 'route', 'client', 'serviceVersion'];
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const natural = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const timestamp = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
};

/** Stored shape is independent of a later service's lists and writing tools. */
function validateStoredUsageRow(row: unknown): UsageRow {
  const invalid = 'USAGE_ROW_INVALID';
  requireUsage(record(row), invalid);
  requireUsage(timestamp(row.at) && typeof row.session === 'string' && uuid.test(row.session) &&
    member(['client', 'shell'], row.route) && usageToken(row.client) && usageToken(row.serviceVersion), invalid);
  let extra: string[];
  switch (row.kind) {
    case 'connection.open': extra = []; break;
    case 'connection.close':
      extra = ['end', 'calls'];
      requireUsage(member(['closed', 'lost', 'stopped', 'unknown'], row.end) && natural(row.calls), invalid);
      break;
    case 'call':
      extra = ['tool', 'outcome', 'code', 'durationMs', 'resultBytes'];
      requireUsage(usageToken(row.tool) && usageToken(row.outcome) && usageToken(row.code) &&
        typeof row.durationMs === 'number' && Number.isFinite(row.durationMs) && row.durationMs >= 0 &&
        natural(row.resultBytes), invalid);
      break;
    case 'edit':
      extra = ['act', 'documentKind'];
      requireUsage(member(['added', 'changed', 'moved', 'deleted'], row.act) &&
        usageToken(row.documentKind) &&
        row.at.endsWith(':00.000Z'), invalid);
      break;
    default: throw new UsageLogError(invalid);
  }
  requireUsage(exactFields(row, [...rowFields, ...extra]), invalid);
  return row as UsageRow;
}

/** New rows also obey the service's current lists and writing-time rounding. */
export function validateUsageRow(settings: UsageSettings, row: unknown): UsageRow {
  const value = validateStoredUsageRow(row), invalid = 'USAGE_ROW_INVALID';
  requireUsage(value.client === 'unknown' || member(settings.clients, value.client), invalid);
  if (value.kind === 'call') {
    requireUsage((value.tool === 'unknown_tool' || member(settings.tools, value.tool)) &&
      member(settings.outcomes, value.outcome) && member(settings.codes, value.code), invalid);
    if (member(settings.writingTools, value.tool)) requireUsage(value.at.endsWith(':00.000Z'), invalid);
  } else if (value.kind === 'edit') {
    requireUsage(value.documentKind === 'unknown' || member(settings.documentKinds, value.documentKind), invalid);
  }
  return value;
}

/** One connection's row builders; no filesystem work occurs here. */
export function createUsageRows(settings: UsageSettings, route: UsageRoute, clientKind: string) {
  checkUsageSettings(settings);
  requireUsage(member(['client', 'shell'], route), 'USAGE_ROW_INVALID');
  const id = randomUUID();
  const now = settings.now ?? Date.now;
  const createdAt = now();
  const client = member(settings.clients, clientKind) ? clientKind : 'unknown';
  const base = (time = now(), rounded = false): RowBase => ({
    at: new Date(rounded ? Math.floor(time / 60_000) * 60_000 : time).toISOString(),
    session: id, route, client, serviceVersion: settings.serviceVersion,
  });
  const checked = <T extends UsageRow>(row: T): T => { validateUsageRow(settings, row); return row; };
  return {
    id,
    open: () => checked({ ...base(createdAt), kind: 'connection.open' }),
    close: (end: UsageEnd, calls: number) => checked({ ...base(), kind: 'connection.close', end, calls }),
    call: (facts: CallFacts, edits: readonly EditFacts[] = []) => {
      const tool = member(settings.tools, facts.tool) ? facts.tool : 'unknown_tool';
      const rounded = settings.writingTools.includes(tool) || edits.length > 0;
      return checked({ ...base(now(), rounded), kind: 'call', tool, outcome: facts.outcome,
        code: member(settings.codes, facts.code) ? facts.code : settings.fallbackCode,
        durationMs: facts.durationMs, resultBytes: facts.resultBytes });
    },
    edit: (facts: EditFacts) => checked({ ...base(now(), true), kind: 'edit', act: facts.act,
      documentKind: member(settings.documentKinds, facts.documentKind) ? facts.documentKind : 'unknown' }),
  };
}

export type UsageFolders = { resolved: string; parent: string; directory: string };
const usageProcessId = randomUUID();
const devicePath = /^[\\/]{2}[?.][\\/]/;
const networkPath = /^[\\/]{2}(?![?.][\\/])/;
const folderPaths = (value: string) => /^[a-z]:[\\/]/i.test(value) || value.startsWith('\\') ? path.win32 : path.posix;

function localFolder(value: unknown, platform: NodeJS.Platform): string {
  const invalid = 'USAGE_FOLDER_UNUSABLE';
  requireUsage(typeof value === 'string' && value.length > 0, invalid);
  if (platform === 'win32') {
    requireUsage(!devicePath.test(value), invalid);
    requireUsage(!networkPath.test(value), invalid);
    // POSIX temporary fixtures remain usable with an injected Windows policy.
    if (process.platform === 'win32') requireUsage(/^[a-z]:[\\/]/i.test(value), invalid);
  }
  const paths = folderPaths(value);
  requireUsage(paths.isAbsolute(value), invalid);
  const components = value.split(paths === path.win32 ? /[\\/]/ : /\//);
  requireUsage(!components.some(part => part === '.' || part === '..'), invalid);
  return paths.normalize(value);
}

/** Pure path selection; folder checks and all I/O wait for workspace readiness. */
export function resolveUsageFolders(settings: UsageSettings): UsageFolders {
  const hooks = settings.testHooks;
  const platform = hooks?.platform ?? process.platform;
  const localAppData = hooks && Object.hasOwn(hooks, 'localAppData') ? hooks.localAppData : process.env.LOCALAPPDATA;
  let resolved: string;
  if (settings.logDirectory !== undefined) resolved = localFolder(settings.logDirectory, platform);
  else if (platform === 'win32') {
    const base = localFolder(localAppData, platform);
    resolved = folderPaths(base).join(base, settings.usageFolderName);
  } else {
    const base = localFolder(settings.stateDirectory, platform);
    resolved = folderPaths(base).join(base, 'logs');
  }
  const paths = folderPaths(resolved);
  const parent = paths.join(resolved, 'usage-log');
  return { resolved, parent, directory: settings.sharing === 'per-process' ? paths.join(parent, usageProcessId) : parent };
}

const nativeRealpath = (pathname: string): Promise<string> => new Promise((resolve, reject) => {
  nativePaths.native(pathname, (error, resolved) => { if (error) reject(error); else resolve(resolved); });
});

function privateUsageDirectory(stat: BigIntStats) {
  requireUsage(typeof process.getuid === 'function' && stat.uid === BigInt(process.getuid()) &&
    (stat.mode & 0o077n) === 0n, 'USAGE_FOLDER_UNUSABLE');
}

function safeUsageAncestor(stat: BigIntStats) {
  requireUsage(typeof process.getuid === 'function' && (stat.uid === BigInt(process.getuid()) || stat.uid === 0n) &&
    ((stat.mode & 0o022n) === 0n || (stat.mode & 0o1000n) !== 0n), 'USAGE_FOLDER_UNUSABLE');
}

/** Read-only guard, repeated before later guarded filesystem operations. */
async function checkUsagePath(settings: UsageSettings, directory: string, privateFolders: string[], serviceCheck = true) {
  const hooks = settings.testHooks, platform = hooks?.platform ?? process.platform;
  if (serviceCheck) await settings.check?.(privateFolders[0] ?? directory);
  const paths = folderPaths(directory), root = paths.parse(directory).root;
  const policyRoot = platform === 'win32' ? root : paths.resolve(privateFolders.length
    ? localFolder(settings.logDirectory ?? settings.stateDirectory, platform) : directory);
  const ancestors = [root];
  for (const component of directory.slice(root.length).split(paths === path.win32 ? /[\\/]/ : /\//).filter(Boolean)) {
    ancestors.push(paths.join(ancestors[ancestors.length - 1]!, component));
  }
  let nearest: { pathname: string; stat: BigIntStats } | undefined;
  let inScope = false;
  for (const pathname of ancestors) {
    hooks?.io?.('lstat', pathname);
    const stat = await (hooks?.inspect ? hooks.inspect(pathname) : lstat(pathname, { bigint: true })).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    });
    if (!stat) break;
    requireUsage(stat.isDirectory() && !stat.isSymbolicLink(), 'USAGE_FOLDER_UNUSABLE');
    if (pathname === policyRoot) inScope = true;
    if (platform !== 'win32' && inScope) safeUsageAncestor(stat);
    if (platform !== 'win32' && privateFolders.includes(pathname)) privateUsageDirectory(stat);
    nearest = { pathname, stat };
  }
  requireUsage(nearest, 'USAGE_FOLDER_UNUSABLE');
  if (platform === 'win32') {
    hooks?.io?.('realpath', nearest.pathname);
    localFolder(await (hooks?.nativeRealpath ?? nativeRealpath)(nearest.pathname), platform);
  } else if (!inScope) { safeUsageAncestor(nearest.stat); }
}
async function checkUsageFolders(settings: UsageSettings): Promise<UsageFolders> {
  const folders = resolveUsageFolders(settings);
  await checkUsagePath(settings, folders.directory, [folders.parent, folders.directory]);
  return folders;
}

export type StopReply = {
  code: 'USAGE_LOG_UNUSABLE'; question: Words;
  action: { tool: string; action: 'continue_without_log' };
};
export type Admission = { kind: 'run'; logging: boolean; blocks?: Words[];
  action?: { tool: string; action: 'continue_with_log' } } | { kind: 'stop'; reply: StopReply };

const lockFailure = () => new UsageLogError('USAGE_LOCK_UNAVAILABLE');
const lockPlatform = (settings: UsageSettings) => settings.testHooks?.lockPlatform ?? process.platform;
const sameFile = (a: BigIntStats, b: BigIntStats, platform: NodeJS.Platform) =>
  a.ino !== 0n && a.ino === b.ino && (platform === 'win32' || a.dev === b.dev);
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
const namedUsageFileMissing = () => Object.assign(new Error('USAGE_NAMED_FILE_MISSING'), { code: 'ENOENT' });

async function inspectUsageFile(settings: UsageSettings, pathname: string) {
  settings.testHooks?.io?.('lstat', pathname);
  return (settings.testHooks?.inspect ? settings.testHooks.inspect(pathname) : lstat(pathname, { bigint: true }))
    .catch(error => { if (missing(error)) return undefined; throw error; });
}
function regularUsageFile(stat: BigIntStats, unlinked = false) {
  requireUsage(stat.isFile() && !stat.isSymbolicLink() && (stat.nlink === 1n || unlinked && stat.nlink === 0n) &&
    stat.ino !== 0n, 'USAGE_LOCK_UNAVAILABLE');
  if (process.platform !== 'win32') privateUsageDirectory(stat);
}
async function verifyUsageFile(settings: UsageSettings, pathname: string, handle: FileHandle, skipMissing = false) {
  const named = await inspectUsageFile(settings, pathname), held = await handle.stat({ bigint: true });
  if (skipMissing && (!named || held.nlink === 0n && !await inspectUsageFile(settings, pathname))) {
    regularUsageFile(held, true); throw namedUsageFileMissing();
  }
  requireUsage(named, 'USAGE_LOCK_UNAVAILABLE');
  regularUsageFile(named); regularUsageFile(held);
  requireUsage(sameFile(named, held, process.platform), 'USAGE_LOCK_UNAVAILABLE');
  return held;
}
async function openUsageFile(settings: UsageSettings, pathname: string, flags: number, skipMissing = false,
  onOpenError?: (error: unknown) => void) {
  const before = await inspectUsageFile(settings, pathname);
  if (before) regularUsageFile(before);
  settings.testHooks?.io?.('open', pathname);
  const handle = await (settings.testHooks?.open ?? open)(pathname, flags | (constants.O_NOFOLLOW ?? 0) |
    (constants.O_NONBLOCK ?? 0), 0o600).catch(error => { onOpenError?.(error); throw error; });
  try {
    const after = await verifyUsageFile(settings, pathname, handle, skipMissing);
    if (before) requireUsage(sameFile(before, after, process.platform), 'USAGE_LOCK_UNAVAILABLE');
    return handle;
  } catch (error) { await handle.close(); throw error; }
}
const darwinFlags = () => constants.O_RDWR | constants.O_CREAT |
  ((constants as unknown as Record<string, number>).O_EXLOCK ?? 0x20) | (constants.O_NONBLOCK ?? 0);

/** Observe exclusion between two separate opens in this process and parent. */
async function probeUsageLock(settings: UsageSettings, parent: string): Promise<boolean> {
  const pathname = folderPaths(parent).join(parent, `.usage-probe-${randomUUID()}`);
  let held: FileHandle | undefined;
  try {
    held = await openUsageFile(settings, pathname, darwinFlags());
    settings.testHooks?.io?.('probe', pathname);
    let second: FileHandle, excluded = false;
    try { second = await openUsageFile(settings, pathname, darwinFlags(), false, error => {
      const code = (error as NodeJS.ErrnoException)?.code;
      excluded = code === 'EAGAIN' || code === 'EWOULDBLOCK';
    }); }
    catch { return excluded; }
    await second.close();
    return false;
  } catch { return false; }
  finally {
    if (held) {
      try { await verifyUsageFile(settings, pathname, held); await unlink(pathname); }
      finally { await held.close(); }
    }
  }
}

export type UsageLockRelease = (() => Promise<void>) & { verify: () => Promise<void> };
const preparedUsageParents = new Map<string, BigIntStats>();
const usageReminderRetryAt = new Map<string, number>();

const usageChoiceMutexRoot = '.usage-choice';
const usageLockDirectory = '.usage-lock.d';
const usageSocketLimit = process.platform === 'darwin' ? 103 : 107;
const usageSocketCandidate = (parent: string) => folderPaths(parent).join(parent, '.ul-' + '0'.repeat(16), 's-' + '0'.repeat(16));
const usageLockClaim = (name: string) => /^\.ul-[0-9a-f]{16}$/.test(name);
const usageLockSocket = (name: string) => /^s-[0-9a-f]{16}$/.test(name);
// Reserve 40 bytes for /<20-byte private directory>/<18-byte socket>.
function usageSocketPath(pathname: string) {
  requireUsage(Buffer.byteLength(pathname) <= usageSocketLimit, 'USAGE_LOCK_UNAVAILABLE');
}
async function connectUsageSocket(settings: UsageSettings, pathname: string, deadline: number): Promise<string | undefined> {
  usageSocketPath(pathname);
  if (settings.testHooks?.lockConnect) return settings.testHooks.lockConnect(pathname);
  return new Promise(resolve => {
    const peer = createConnection(pathname);
    const timer = setTimeout(() => finish('ETIMEDOUT'), Math.max(0, deadline - performance.now()));
    const finish = (code?: string) => { clearTimeout(timer); peer.destroy(); resolve(code); };
    peer.once('connect', () => finish());
    peer.once('error', error => finish((error as NodeJS.ErrnoException).code ?? 'UNKNOWN'));
  });
}

/** Unique socket names make a delayed dead-listener unlink harmless to successors. */
async function acquireUsageSocket(settings: UsageSettings, parent: string, identity: BigIntStats,
  live: () => void, deadline: number): Promise<UsageLockRelease> {
  const fixed = folderPaths(parent).join(parent, usageLockDirectory);
  const claim = folderPaths(parent).join(parent, `.ul-${randomBytes(8).toString('hex')}`);
  const name = `s-${randomBytes(8).toString('hex')}`, original = folderPaths(parent).join(claim, name);
  usageSocketPath(original);
  const binding = async () => {
    requireUsage(resolveUsageFolders(settings).parent === parent, 'USAGE_LOCK_UNAVAILABLE');
    await usageDirectory(settings, parent, identity);
  };
  const contents = async (directory: string, contended = false) => {
    const initial = await usageDirectory(settings, directory);
    const names = await readdir(directory);
    const before = await usageDirectory(settings, directory, contended ? undefined : initial.stat);
    requireUsage(initial.stat.ino !== 0n && before.stat.ino !== 0n &&
      names.length <= 1 && names.every(usageLockSocket), 'USAGE_LOCK_UNAVAILABLE');
    // Discard a replaced folder's listing; only a fresh rename can win the lock.
    if (contended && !sameFile(initial.stat, before.stat, process.platform)) return { directory: before, socket: undefined };
    if (!names.length) return { directory: before, socket: undefined };
    const pathname = folderPaths(parent).join(directory, names[0]!);
    usageSocketPath(pathname);
    const stat = await inspectUsageFile(settings, pathname);
    if (!stat) return { directory: before, socket: undefined };
    requireUsage(stat.isSocket() && stat.ino !== 0n, 'USAGE_LOCK_UNAVAILABLE');
    privateUsageDirectory(stat);
    // An in-flight lstat can observe the holder's socket after its name is unlinked.
    // Discard it only during contention; an owned socket still needs a linked name.
    if (contended && stat.nlink === 0n) return { directory: before, socket: undefined };
    requireUsage(stat.nlink === 1n, 'USAGE_LOCK_UNAVAILABLE');
    return { directory: before, socket: { pathname, stat } };
  };
  const recover = async (pathname: string) => {
    await settings.testHooks?.lockStep?.('recover', pathname);
    await binding(); live();
    settings.testHooks?.io?.('unlink', pathname);
    await unlink(pathname).catch(error => { if (!missing(error)) throw error; });
  };
  // Only this lock examines its private pre-rename leftovers. Never rename them.
  for (const entry of await readdir(parent)) {
    if (!usageLockClaim(entry)) continue;
    const directory = folderPaths(parent).join(parent, entry);
    try {
      const found = await contents(directory);
      if (found.socket) {
        const age = Math.trunc((settings.now ?? Date.now)()) - Number(found.directory.stat.ctimeMs);
        if (!(age > 60_000)) continue;
        live();
        if (await connectUsageSocket(settings, found.socket.pathname, deadline) !== 'ECONNREFUSED') continue;
        await recover(found.socket.pathname);
      } else if ((settings.now ?? Date.now)() - Number(found.directory.stat.mtimeMs) <= 3600_000) continue;
      await binding(); live();
      await rmdir(directory); // rmdir refuses a non-empty directory, including a late listener.
    } catch { live(); } // Unsafe, live or concurrently changed leftovers stay untouched.
  }
  const server = createServer(peer => peer.destroy());
  let created = false, won = false, handedOver = false, bound: BigIntStats | undefined;
  const close = () => new Promise<void>((resolve, reject) => server.close(error => {
    if (error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') reject(error); else resolve();
  }));
  const ownPath = () => won ? folderPaths(parent).join(fixed, name) : original;
  const cleanup = async () => {
    try {
      if (won && bound) {
        await checkUsageFolders(settings); await binding();
        await settings.testHooks?.lockStep?.('release', ownPath());
        const named = await inspectUsageFile(settings, ownPath());
        if (named && sameFile(named, bound, process.platform)) {
          await binding();
          settings.testHooks?.io?.('unlink', ownPath()); await unlink(ownPath()).catch(error => { if (!missing(error)) throw error; });
        }
      }
    } finally {
      try { await close(); }
      finally {
        if (created && !won) await rmdir(claim).catch(error => { if (!missing(error)) throw error; });
        await settings.testHooks?.lockStep?.('closed', ownPath());
      }
    }
  };
  try {
    await binding(); live();
    await mkdir(claim, { mode: 0o700 }); created = true;
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(original, resolve); });
    server.on('error', () => {}); // Verification and release still check the bound socket.
    server.unref();
    await chmod(original, 0o600);
    bound = (await contents(claim)).socket?.stat;
    requireUsage(bound, 'USAGE_LOCK_UNAVAILABLE');
    await settings.testHooks?.lockStep?.('bound', original);
    while (!won) {
      await binding(); live();
      // A peer's claim may replace the empty fixed folder here; a verified safe replacement is contention.
      const existing = await inspectUsageFile(settings, fixed);
      if (existing) {
        requireUsage(existing.isDirectory() && !existing.isSymbolicLink() && existing.ino !== 0n, 'USAGE_LOCK_UNAVAILABLE');
        privateUsageDirectory(existing);
        const current = await usageDirectory(settings, fixed);
        requireUsage(current.stat.ino !== 0n, 'USAGE_LOCK_UNAVAILABLE');
        if (!sameFile(existing, current.stat, process.platform)) continue;
      }
      try { await rename(claim, fixed); won = true; }
      catch (error) {
        if (!['ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
        await settings.testHooks?.lockStep?.('contended', fixed);
        try {
          const found = await contents(fixed, true);
          if (!found.socket) continue;
          const code = await connectUsageSocket(settings, found.socket.pathname, deadline);
          if (code === 'ECONNREFUSED') { await recover(found.socket.pathname); continue; }
          if (code === 'ENOENT') continue;
          if (code === 'ETIMEDOUT') throw lockFailure();
        } catch (error) { if (missing(error)) continue; throw error; }
        await new Promise(resolve => setTimeout(resolve, Math.min(20, Math.max(0, deadline - performance.now()))));
      }
    }
    let released = false, releasing: Promise<void> | undefined;
    const release = Object.assign(() => { released = true; return releasing ??= cleanup(); }, { verify: async () => {
      if (released || !server.listening) throw lockFailure();
      await binding();
      const found = await contents(fixed);
      requireUsage(found.socket && found.socket.pathname === ownPath() &&
        sameFile(found.socket.stat, bound!, process.platform), 'USAGE_LOCK_UNAVAILABLE');
    } });
    await release.verify(); live(); handedOver = true;
    return release;
  } finally { if (!handedOver) await cleanup(); }
}

/** One manager per store in the process, shared by all its filesystem operations. */
export function createUsageLock(settings: UsageSettings) {
  const checked = checkUsageSettings(settings);
  let capability: Promise<boolean> | undefined;
  let boundParent: string | undefined;
  let boundIdentity: BigIntStats | undefined;
  const assertParent = () => {
    if (resolveUsageFolders(settings).parent !== boundParent) throw lockFailure();
  };
  const capable = (parent: string) => capability ??= (settings.testHooks?.probe
    ? settings.testHooks.probe() : probeUsageLock(settings, parent)).catch(() => false).then(value => {
    if (!value) capability = undefined;
    return value;
  });
  const acquire = async (budgetMs = checked.lockWaitMs, existingOnly = false): Promise<UsageLockRelease> => {
    const platform = lockPlatform(settings);
    if (!['darwin', 'win32', 'linux'].includes(platform) || platform === 'linux' && !settings.explicit) throw lockFailure();
    settings.testHooks?.lockAcquire?.();
    const waitMs = Math.min(checked.lockWaitMs, budgetMs), deadline = performance.now() + waitMs;
    let expired = false, handedOver = false, held: FileHandle | undefined;
    let release: UsageLockRelease | undefined;
    const live = () => { if (expired || performance.now() >= deadline) throw lockFailure(); };
    const work = async () => {
      try {
        const folders = await checkUsageFolders(settings);
        if (boundParent && boundParent !== folders.parent) throw lockFailure();
        boundParent = folders.parent;
        assertParent();
        live();
        if (platform === 'linux') {
          requireUsage(process.platform !== 'win32', 'USAGE_LOCK_UNAVAILABLE');
          usageSocketPath(usageSocketCandidate(folders.parent));
        }
        if (!(settings.box && existingOnly)) {
          settings.testHooks?.io?.('mkdir', folders.parent);
          await mkdir(folders.parent, { recursive: true, mode: 0o700 });
        }
        live();
        const identity = await inspectUsageFile(settings, folders.parent);
        requireUsage(identity && identity.isDirectory(), 'USAGE_LOCK_UNAVAILABLE');
        if (boundIdentity && !sameFile(boundIdentity, identity, process.platform)) throw lockFailure();
        boundIdentity = identity;
        if (platform === 'darwin' && !await capable(folders.parent)) throw lockFailure();
        live();
        const pathname = folderPaths(folders.parent).join(folders.parent, '.usage.lock');
        await settings.testHooks?.lockStep?.('claim', pathname); live();
        if (platform === 'linux') release = await acquireUsageSocket(settings, folders.parent, identity, live, deadline);
        else {
          const flags = platform === 'win32' ? constants.O_RDWR | constants.O_CREAT | 0x10000000 : darwinFlags();
          while (!held) {
            live();
            try { held = await openUsageFile(settings, pathname, flags); }
            catch (error) {
              const code = (error as NodeJS.ErrnoException).code;
              if (!(platform === 'win32' ? code === 'EBUSY' : code === 'EAGAIN' || code === 'EWOULDBLOCK')) throw error;
              await settings.testHooks?.lockStep?.('contended', pathname);
              await new Promise(resolve => setTimeout(resolve, Math.min(20, Math.max(0, deadline - performance.now()))));
            }
          }
          const owned = held;
          let released = false, releasing: Promise<void> | undefined;
          release = Object.assign(() => releasing ??= (async () => {
            released = true;
            try { await settings.testHooks?.lockStep?.('release', pathname); }
            finally { await owned.close(); await settings.testHooks?.lockStep?.('closed', pathname); }
          })(), { verify: async () => {
            if (released) throw lockFailure();
            await verifyUsageFile(settings, pathname, owned);
          } });
          await settings.testHooks?.lockStep?.('bound', pathname); live();
          if (platform === 'win32') {
            let second: FileHandle | undefined;
            try {
              second = await openUsageFile(settings, pathname, flags);
              throw lockFailure();
            } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EBUSY') throw lockFailure(); }
            finally { await second?.close(); }
          }
        }
        live();
        await checkUsageFolders(settings);
        assertParent();
        await release.verify();
        live();
        handedOver = true;
        return release;
      } catch { throw lockFailure(); }
      finally { if (!handedOver) { if (release) await release(); else await held?.close(); } }
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([work(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => { expired = true; reject(lockFailure()); }, waitMs);
      })]);
    } finally { clearTimeout(timer); }
  };
  const underLock = async <T>(work: (guard: () => Promise<void>) => Promise<T>,
    allowed: () => boolean = () => true, budgetMs = checked.lockWaitMs, onAcquired?: () => void, existingOnly = false): Promise<T> => {
    requireUsage(allowed(), 'USAGE_LOCK_UNAVAILABLE');
    const release = await acquire(budgetMs, existingOnly);
    try {
      onAcquired?.();
      assertParent();
      const guard = async () => {
        requireUsage(allowed(), 'USAGE_LOCK_UNAVAILABLE');
        await checkUsageFolders(settings); assertParent(); await release.verify();
        requireUsage(allowed(), 'USAGE_LOCK_UNAVAILABLE');
      };
      return await work(guard);
    } finally { await release(); }
  };
  const withLock = <T>(work: (guard: () => Promise<void>) => Promise<T>, allowed: () => boolean = () => true,
    budgetMs = checked.lockWaitMs, onAcquired?: () => void, existingOnly = false) =>
    underLock(async guard => {
      const folders = resolveUsageFolders(settings);
      const pathname = folderPaths(folders.parent).join(folders.parent, '.usage-log-store');
      const existing = await inspectUsageFile(settings, pathname);
      if (existing) {
        const file = await openUsageFile(settings, pathname, constants.O_RDONLY);
        try {
          requireUsage((await file.stat()).size <= 64 && (await file.readFile('utf8')) === '{"format":1}', 'USAGE_LOCK_UNAVAILABLE');
        } finally { await file.close(); }
      } else {
        const names = await readdir(folders.parent);
        requireUsage(names.every(name => name === '.usage.lock' || lockPlatform(settings) === 'linux' &&
          (name === usageLockDirectory || usageLockClaim(name))), 'USAGE_LOCK_UNAVAILABLE');
        for (const name of names.filter(name => name !== '.usage.lock')) {
          await usageDirectory(settings, folderPaths(folders.parent).join(folders.parent, name));
        }
      }
      requireUsage(boundIdentity, 'USAGE_LOCK_UNAVAILABLE');
      const previousPreparation = preparedUsageParents.get(folders.parent);
      if (!previousPreparation || !sameFile(previousPreparation, boundIdentity, process.platform)) {
        await guard();
        await settings.prepare?.(folders.parent);
        preparedUsageParents.set(folders.parent, boundIdentity);
      }
      if (!existing) {
        await guard();
        const file = await openUsageFile(settings, pathname, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY);
        try {
          await guard();
          settings.testHooks?.io?.('write', pathname);
          await file.writeFile('{"format":1}'); await file.sync();
        }
        finally { await file.close(); }
      }
      requireUsage(allowed(), 'USAGE_LOCK_UNAVAILABLE');
      return await work(guard);
    }, allowed, budgetMs, onAcquired, existingOnly);
  return { acquire, underLock, withLock };
}

const usageSegmentBytes = 512 * 1024;
const usageExportBytes = 16 * 1024 * 1024;
const usageExportName = 'usage-export.jsonl';
export type UsageStatus = { enabled: boolean; choice: 'none' | 'off'; writable: 'yes' | 'no' | 'unknown';
  oldestDay: string | null; newestDay: string | null; rows: number };
export type UsageExport = { status: 'exported' | 'empty' | 'truncated' | 'failed'; file: 'usage-export.jsonl'; entries: number };
const usageRetentionMs = 30 * 86400_000;
const usageMaintenanceMs = 3600_000;
const liveUsageTemporaries = new Set<string>();
const segmentName = (name: string) => name.startsWith('usage-') && name.endsWith('.jsonl') && uuid.test(name.slice(6, -6));
const pendingName = (name: string) => name.startsWith('.usage-pending-') && uuid.test(name.slice(15));
type UsageLine = { row: UsageRow; bytes: Buffer };
type UsageDirectory = { pathname: string; stat: BigIntStats };
type UsageSegment = { pathname: string; stat: BigIntStats; directory: UsageDirectory;
  rows: UsageLine[]; completeBytes: number; bytes: number };
type UsageGuard = () => Promise<void>;
const storageFailure = () => new UsageLogError('USAGE_LOCK_UNAVAILABLE');

/** Keep the original bytes, including whitespace and line endings. */
function usageLines(content: Buffer): { rows: UsageLine[]; completeBytes: number } {
  const completeBytes = content.lastIndexOf(10) + 1;
  const complete = content.subarray(0, completeBytes);
  new TextDecoder('utf-8', { fatal: true }).decode(complete);
  const rows: UsageLine[] = [];
  for (let start = 0; start < completeBytes;) {
    const end = complete.indexOf(10, start) + 1;
    const bytes = complete.subarray(start, end);
    const row = validateStoredUsageRow(JSON.parse(bytes.toString('utf8')));
    rows.push({ row, bytes });
    start = end;
  }
  return { rows, completeBytes };
}

function usageCutoff(now: () => number): number {
  const at = new Date(now()).toISOString();
  requireUsage(timestamp(at), 'USAGE_LOCK_UNAVAILABLE');
  return Date.parse(at) - usageRetentionMs;
}

/** An oldest-first heap bounds the selected bytes; row buffers are never changed. */
function createUsageExportRows(cutoff: number, exportBytes: number) {
  type Entry = { at: number; order: number; bytes: Buffer };
  const selected: Entry[] = [];
  const compare = (a: Entry, b: Entry) => a.at - b.at || a.order - b.order;
  let bytes = 0, order = 0, truncated = false;
  const add = (row: UsageLine) => {
    const at = Date.parse(row.row.at);
    if (at < cutoff) return;
    const value = { at, order: order++, bytes: Buffer.from(row.bytes) };
    let index = selected.length;
    selected.push(value); bytes += value.bytes.length;
    while (index) {
      const parent = Math.floor((index - 1) / 2);
      if (compare(selected[parent]!, value) <= 0) break;
      selected[index] = selected[parent]!; index = parent;
    }
    selected[index] = value;
    while (bytes > exportBytes) {
      truncated = true;
      const oldest = selected[0]!, last = selected.pop()!;
      bytes -= oldest.bytes.length;
      if (!selected.length) continue;
      let position = 0;
      while (position * 2 + 1 < selected.length) {
        let child = position * 2 + 1;
        if (child + 1 < selected.length && compare(selected[child + 1]!, selected[child]!) < 0) child++;
        if (compare(last, selected[child]!) <= 0) break;
        selected[position] = selected[child]!; position = child;
      }
      selected[position] = last;
    }
  };
  const finish = () => ({ content: Buffer.concat(selected.sort(compare).map(row => row.bytes), bytes), entries: selected.length, truncated });
  return { add, finish };
}

async function writeUsageBytes(settings: UsageSettings, file: FileHandle, bytes: Buffer, position: number, pathname: string) {
  settings.testHooks?.io?.('write', pathname);
  const written = settings.testHooks?.write ? await settings.testHooks.write(file, bytes, position, pathname)
    : (await file.write(bytes, 0, bytes.length, position)).bytesWritten;
  if (written !== bytes.length) throw storageFailure();
}
async function syncUsageFile(settings: UsageSettings, file: FileHandle, pathname: string) {
  settings.testHooks?.io?.('sync', pathname);
  if (settings.testHooks?.sync) await settings.testHooks.sync(file, pathname);
  else await file.sync();
}
async function unchangedUsageFile(settings: UsageSettings, pathname: string, before: BigIntStats, skipMissing = false) {
  const current = await inspectUsageFile(settings, pathname);
  if (!current && skipMissing) throw namedUsageFileMissing();
  requireUsage(current && sameFile(current, before, process.platform) && current.size === before.size &&
    current.mtimeNs === before.mtimeNs && current.ctimeNs === before.ctimeNs, 'USAGE_LOCK_UNAVAILABLE');
  regularUsageFile(current);
}

async function usageDirectory(settings: UsageSettings, pathname: string, before?: BigIntStats,
  privateFolder = true): Promise<UsageDirectory> {
  const stat = await inspectUsageFile(settings, pathname);
  requireUsage(stat && stat.isDirectory() && !stat.isSymbolicLink(), 'USAGE_LOCK_UNAVAILABLE');
  if (process.platform !== 'win32') (privateFolder ? privateUsageDirectory : safeUsageAncestor)(stat);
  if (before) requireUsage(sameFile(before, stat, process.platform), 'USAGE_LOCK_UNAVAILABLE');
  return { pathname, stat };
}

async function publishUsageFile(settings: UsageSettings, pathname: string, bytes: Buffer, guard: UsageGuard,
  expected?: BigIntStats | null, allowed: () => boolean = () => true) {
  // null preserves an observed absence; undefined inspects the current destination.
  const before = expected === null ? undefined : expected ?? await inspectUsageFile(settings, pathname);
  if (before) regularUsageFile(before);
  const temporary = folderPaths(pathname).join(folderPaths(pathname).dirname(pathname), `.usage-pending-${randomUUID()}`);
  liveUsageTemporaries.add(temporary);
  try {
    await guard();
    const file = await openUsageFile(settings, temporary, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR);
    try { await guard(); await writeUsageBytes(settings, file, bytes, 0, temporary); await syncUsageFile(settings, file, temporary); }
    finally { await file.close(); }
    await guard();
    if (before) await unchangedUsageFile(settings, pathname, before);
    else if (await inspectUsageFile(settings, pathname)) throw storageFailure();
    requireUsage(allowed(), 'USAGE_LOCK_UNAVAILABLE');
    settings.testHooks?.io?.('rename', pathname);
    await rename(temporary, pathname);
  } finally {
    try {
      await guard();
      if (await inspectUsageFile(settings, temporary)) { await guard(); await unlink(temporary); }
    } catch { /* A refused cleanup leaves an identifiable temporary for a later pass. */ }
    liveUsageTemporaries.delete(temporary);
  }
}

function createUsageStore(settings: UsageSettings, lock: ReturnType<typeof createUsageLock>) {
  const checked = checkUsageSettings(settings), now = settings.now ?? Date.now;
  const exportBytes = settings.testHooks?.exportBytes ?? usageExportBytes;
  let initialised = false, maintenanceAt: number | undefined;
  let current = `usage-${randomUUID()}.jsonl`;
  const scan = async (visit?: (row: UsageLine) => void, skipMissing = false) => {
    const folders = resolveUsageFolders(settings), directories = [await usageDirectory(settings, folders.parent)];
    const readDirectory = settings.testHooks?.readdir ?? readdir;
    for (const entry of (await readDirectory(folders.parent, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!uuid.test(entry.name)) continue;
      const pathname = folderPaths(folders.parent).join(folders.parent, entry.name);
      directories.push(await usageDirectory(settings, pathname));
    }
    const segments: UsageSegment[] = [], temporaries: { pathname: string; stat: BigIntStats; directory: UsageDirectory }[] = [];
    for (const directory of directories) {
      await usageDirectory(settings, directory.pathname, directory.stat);
      for (const name of (await readDirectory(directory.pathname)).sort()) {
        const pathname = folderPaths(directory.pathname).join(directory.pathname, name);
        if (pendingName(name)) {
          const stat = await inspectUsageFile(settings, pathname);
          if (stat && !liveUsageTemporaries.has(pathname) && now() - Number(stat.mtimeMs) > usageMaintenanceMs) {
            regularUsageFile(stat); temporaries.push({ pathname, stat, directory });
          }
          continue;
        }
        if (!segmentName(name)) continue;
        let file: FileHandle | undefined;
        try {
          file = await openUsageFile(settings, pathname, constants.O_RDONLY, skipMissing);
          const stat = await verifyUsageFile(settings, pathname, file, skipMissing);
          requireUsage(stat.size <= BigInt(usageSegmentBytes), 'USAGE_LOCK_UNAVAILABLE');
          const content = await file.readFile();
          await unchangedUsageFile(settings, pathname, stat, skipMissing);
          await usageDirectory(settings, directory.pathname, directory.stat);
          const lines = usageLines(content);
          if (visit) for (const row of lines.rows) visit(row);
          segments.push({ pathname, stat, directory, rows: visit ? [] : lines.rows, completeBytes: lines.completeBytes, bytes: content.length });
        } catch (error) { if (!skipMissing || !missing(error)) throw error; }
        finally { await file?.close(); }
      }
    }
    return { segments, temporaries, directories };
  };
  const readExport = async () => {
    const parent = resolveUsageFolders(settings).parent, pathname = folderPaths(parent).join(parent, usageExportName);
    if (!await inspectUsageFile(settings, pathname)) return undefined;
    const file = await openUsageFile(settings, pathname, constants.O_RDONLY);
    try {
      const stat = await verifyUsageFile(settings, pathname, file);
      requireUsage(stat.size <= BigInt(exportBytes), 'USAGE_LOCK_UNAVAILABLE');
      const content = await file.readFile();
      await unchangedUsageFile(settings, pathname, stat);
      return { pathname, stat, content };
    } finally { await file.close(); }
  };
  const maintainExportCopy = async (guard: UsageGuard): Promise<boolean> => {
    try {
      const parent = resolveUsageFolders(settings).parent, pathname = folderPaths(parent).join(parent, usageExportName);
      const before = await inspectUsageFile(settings, pathname);
      if (!before) return true;
      regularUsageFile(before);
      await guard();
      const cutoff = usageCutoff(now);
      let remove = Number(before.mtimeMs) < cutoff || before.size > BigInt(exportBytes);
      let kept: UsageLine[] | undefined;
      if (!remove) {
        const copy = await readExport();
        if (!copy) return true;
        await unchangedUsageFile(settings, pathname, before);
        try {
          const parsed = usageLines(copy.content);
          remove = parsed.completeBytes !== copy.content.length;
          if (!remove) {
            kept = parsed.rows.filter(value => Date.parse(value.row.at) >= cutoff);
            if (kept.length === parsed.rows.length) return true;
            remove = !kept.length;
          }
        } catch { remove = true; }
      }
      if (remove) {
        await guard(); await unchangedUsageFile(settings, pathname, before);
        settings.testHooks?.io?.('unlink', pathname); await unlink(pathname);
      } else if (kept) {
        await publishUsageFile(settings, pathname, Buffer.concat(kept.map(value => value.bytes)), guard, before);
      }
      return true;
    } catch { return false; } // A derived copy never stops logging.
  };
  const maintenanceDue = async () => {
    if (maintenanceAt === undefined) return true;
    const folders = resolveUsageFolders(settings);
    const pathname = folderPaths(folders.parent).join(folders.parent, '.usage-maintenance.json');
    const file = await openUsageFile(settings, pathname, constants.O_RDONLY).catch(error => {
      if (missing(error)) return undefined; throw error;
    });
    let last = maintenanceAt;
    if (file) try {
      requireUsage((await file.stat()).size <= 256, 'USAGE_LOCK_UNAVAILABLE');
      try {
        const value: unknown = JSON.parse(await file.readFile('utf8'));
        if (record(value) && exactFields(value, ['at']) && timestamp(value.at)) last = Math.max(last, Date.parse(value.at));
      } catch { /* A malformed marker cannot postpone a due pass. */ }
    } finally { await file.close(); }
    return now() - last >= usageMaintenanceMs;
  };
  const maintainLocked = async (guard: UsageGuard, expire: boolean) => {
    // Validate every complete row before making any retention or repair change.
    const scanned = await scan(), keptSegments: UsageSegment[] = [];
    const cutoff = usageCutoff(now);
    for (const segment of scanned.segments) {
      const segmentGuard = async () => { await guard(); await usageDirectory(settings, segment.directory.pathname, segment.directory.stat); };
      const kept = expire ? segment.rows.filter(value => Date.parse(value.row.at) >= cutoff) : segment.rows;
      if (expire && !kept.length && (segment.rows.length > 0 || segment.bytes === 0)) {
        await segmentGuard(); await unchangedUsageFile(settings, segment.pathname, segment.stat);
        settings.testHooks?.io?.('unlink', segment.pathname); await unlink(segment.pathname);
        continue;
      }
      if (kept.length !== segment.rows.length) {
        const bytes = Buffer.concat(kept.map(value => value.bytes));
        await publishUsageFile(settings, segment.pathname, bytes, segmentGuard, segment.stat);
        segment.stat = (await inspectUsageFile(settings, segment.pathname))!;
        segment.rows = kept; segment.bytes = bytes.length; segment.completeBytes = bytes.length;
      } else if (segment.completeBytes < segment.bytes) {
        await segmentGuard(); await unchangedUsageFile(settings, segment.pathname, segment.stat);
        const file = await openUsageFile(settings, segment.pathname, constants.O_RDWR);
        try {
          await segmentGuard(); await unchangedUsageFile(settings, segment.pathname, segment.stat);
          await verifyUsageFile(settings, segment.pathname, file);
          settings.testHooks?.io?.('truncate', segment.pathname);
          await file.truncate(segment.completeBytes); await file.sync();
        } finally { await file.close(); }
        segment.bytes = segment.completeBytes;
        segment.stat = (await inspectUsageFile(settings, segment.pathname))!;
      }
      keptSegments.push(segment);
    }
    if (expire) {
      const copyGuard = async () => {
        await guard();
        const parent = scanned.directories[0]!;
        await usageDirectory(settings, parent.pathname, parent.stat);
      };
      if (!await maintainExportCopy(copyGuard)) {
        // A refused copy operation must not conceal a changed source store.
        for (const directory of scanned.directories) await usageDirectory(settings, directory.pathname, directory.stat);
        for (const segment of keptSegments) await unchangedUsageFile(settings, segment.pathname, segment.stat);
      }
      for (const temporary of scanned.temporaries) {
        await guard(); await usageDirectory(settings, temporary.directory.pathname, temporary.directory.stat);
        await unchangedUsageFile(settings, temporary.pathname, temporary.stat);
        settings.testHooks?.io?.('unlink', temporary.pathname); await unlink(temporary.pathname);
      }
      if (scanned.segments.length) {
        const parent = resolveUsageFolders(settings).parent;
        await publishUsageFile(settings, folderPaths(parent).join(parent, '.usage-maintenance.json'),
          Buffer.from(JSON.stringify({ at: new Date(now()).toISOString() })), guard);
      }
      maintenanceAt = now();
    }
    initialised = true;
    return keptSegments;
  };
  const initialise = (allowed?: () => boolean) => lock.withLock(async guard => { await maintainLocked(guard, true); }, allowed);
  const append = (build: () => UsageRow[], allowed?: () => boolean, after?: (guard: UsageGuard) => Promise<void>,
    beforeWrite?: () => void, cancelledBeforeWrite?: () => boolean, recheck?: UsageGuard) => {
    let cleaning = false;
    return lock.withLock(async guard => {
      if (recheck) { await recheck(); requireUsage(!allowed || allowed(), 'USAGE_LOCK_UNAVAILABLE'); }
      const segments = await maintainLocked(guard, !initialised || await maintenanceDue());
      const batch = Buffer.from(build().map(row => { validateUsageRow(settings, row); return JSON.stringify(row) + '\n'; }).join(''));
      requireUsage(batch.length <= usageSegmentBytes, 'USAGE_LOCK_UNAVAILABLE');
      const total = segments.reduce((sum, segment) => sum + segment.bytes, 0);
      requireUsage(total + batch.length <= checked.capacityBytes, 'USAGE_LOCK_UNAVAILABLE');
      if (!batch.length) { await after?.(guard); return; }
      const folders = resolveUsageFolders(settings), paths = folderPaths(folders.directory);
      let target = paths.join(folders.directory, current);
      const previous = segments.find(segment => segment.pathname === target);
      if (previous && previous.bytes + batch.length > usageSegmentBytes) {
        current = `usage-${randomUUID()}.jsonl`; target = paths.join(folders.directory, current);
      }
      await guard();
      settings.testHooks?.io?.('mkdir', folders.directory);
      await mkdir(folders.directory, { recursive: true, mode: 0o700 });
      await guard();
      const file = await openUsageFile(settings, target, constants.O_RDWR | constants.O_CREAT);
      try {
        const before = await verifyUsageFile(settings, target, file), size = Number(before.size);
        try {
          await guard(); await unchangedUsageFile(settings, target, before);
          beforeWrite?.();
          await writeUsageBytes(settings, file, batch, size, target);
          await syncUsageFile(settings, file, target);
          await verifyUsageFile(settings, target, file);
        } catch (error) {
          try {
            await guard(); await verifyUsageFile(settings, target, file);
            settings.testHooks?.io?.('truncate', target);
            await file.truncate(size); await file.sync();
          } catch { /* The fixed stop text makes no claim that uncertain bytes are absent. */ }
          throw error;
        }
      } finally {
        let empty: BigIntStats | undefined;
        if (cancelledBeforeWrite?.()) {
          try { const stat = await verifyUsageFile(settings, target, file); if (stat.size === 0n) empty = stat; } catch { /* Preserve an unsafe or changed file. */ }
        }
        await file.close();
        if (empty) {
          try {
            // Setting cleaning bypasses the caller's expired and alive() checks in the
            // lock predicate, so unlink may run after the shutdown deadline. Only this
            // cancelled append's verified empty segment is removed: no acknowledged rows
            // are lost, and the service check, lock ownership and file identity still apply.
            cleaning = true;
            await guard(); await unchangedUsageFile(settings, target, empty);
            settings.testHooks?.io?.('unlink', target); await unlink(target);
          } catch { /* Cleanup still honours the service check and file identity. */ }
        }
      }
      await after?.(guard);
    }, () => cleaning || !allowed || allowed());
  };
  const exportSnapshot = async (): Promise<{ reply: UsageExport; unusable: boolean }> => {
    let unusable = false;
    const reply = (status: UsageExport['status'], entries = 0): UsageExport => ({ status, file: usageExportName, entries });
    try {
      const folders = await checkUsageFolders(settings);
      if (!await inspectUsageFile(settings, folders.parent)) return { reply: reply('empty'), unusable };
      const result = await lock.withLock(async guard => {
        const selectedRows = createUsageExportRows(usageCutoff(now), exportBytes);
        let scanned: Awaited<ReturnType<typeof scan>>;
        try { scanned = await scan(selectedRows.add); } catch (error) { unusable = true; throw error; }
        const previous = await readExport();
        const verifySource = async () => {
          try {
            for (const directory of scanned.directories) await usageDirectory(settings, directory.pathname, directory.stat);
            for (const segment of scanned.segments) await unchangedUsageFile(settings, segment.pathname, segment.stat);
          } catch (error) { unusable = true; throw error; }
        };
        const pathname = folderPaths(folders.parent).join(folders.parent, usageExportName);
        const publicationGuard = async () => {
          try { await guard(); } catch (error) { await verifySource(); throw error; }
          await verifySource();
        };
        const selected = selectedRows.finish();
        await publishUsageFile(settings, pathname, selected.content, publicationGuard, previous?.stat ?? null);
        return reply(selected.truncated ? 'truncated' : selected.entries ? 'exported' : 'empty', selected.entries);
      });
      return { reply: result, unusable };
    } catch { return { reply: reply('failed'), unusable }; }
  };
  const reminderSnapshot = async () => {
    const { parent } = await checkUsageFolders(settings), directory = await usageDirectory(settings, parent);
    const pathname = folderPaths(parent).join(parent, '.usage-reminder.json');
    const before = await inspectUsageFile(settings, pathname), at = new Date(now()).toISOString();
    requireUsage(timestamp(at), 'USAGE_LOCK_UNAVAILABLE');
    let due = true;
    if (before) {
      const file = await openUsageFile(settings, pathname, constants.O_RDONLY);
      try {
        requireUsage(before.size <= 256n, 'USAGE_LOCK_UNAVAILABLE');
        const value: unknown = JSON.parse(await file.readFile('utf8'));
        await unchangedUsageFile(settings, pathname, before);
        requireUsage(record(value) && exactFields(value, ['at']) && timestamp(value.at), 'USAGE_LOCK_UNAVAILABLE');
        due = Date.parse(at) - Date.parse(value.at) >= 7 * 86400_000;
      } finally { await file.close(); }
    }
    return { parent, directory, pathname, before, at, due };
  };
  const remind = async (allowed: () => boolean, permitted: () => Promise<boolean>): Promise<boolean> => {
    let parent: string | undefined, trying = false, acquired = false;
    try {
      parent = resolveUsageFolders(settings).parent;
      if (now() < (usageReminderRetryAt.get(parent) ?? -Infinity)) return false;
      usageReminderRetryAt.delete(parent);
      if (!allowed() || !await permitted() || !(await reminderSnapshot()).due) return false;
      trying = true;
      return await lock.withLock(async guard => {
        if (!await permitted()) return false;
        const snapshot = await reminderSnapshot();
        if (!snapshot.due) return false;
        const { parent, directory, pathname, before, at } = snapshot;
        const publicationGuard = async () => { await guard(); await usageDirectory(settings, parent, directory.stat); };
        await publishUsageFile(settings, pathname, Buffer.from(JSON.stringify({ at })), publicationGuard, before ?? null);
        return !!before; // The first successful marker starts the weekly interval silently.
      }, allowed, settings.testHooks?.reminderLockWaitMs ?? 50, () => { acquired = true; });
    } catch {
      if (parent && trying && !acquired && allowed()) usageReminderRetryAt.set(parent, now() + 60_000);
      return false; // Reminder failure never changes a recorded reply or its gate.
    }
  };
  const removeAll = async (control?: { allowed: () => boolean; budgetMs: number }) => {
    if (control) requireUsage(control.allowed(), 'USAGE_LOCK_UNAVAILABLE');
    const folders = await checkUsageFolders(settings);
    if (control) requireUsage(control.allowed(), 'USAGE_LOCK_UNAVAILABLE');
    if (!await inspectUsageFile(settings, folders.parent)) return;
    await lock.withLock(async guard => {
      const directories = [await usageDirectory(settings, folders.parent)];
      for (const entry of await readdir(folders.parent, { withFileTypes: true })) {
        if (uuid.test(entry.name)) directories.push(await usageDirectory(settings, folderPaths(folders.parent).join(folders.parent, entry.name)));
      }
      const files: { pathname: string; stat: BigIntStats }[] = [];
      for (const directory of directories) {
        for (const name of await readdir(directory.pathname)) {
          if (!segmentName(name) && !pendingName(name) && ![usageExportName, '.usage-reminder.json', '.usage-maintenance.json'].includes(name)) continue;
          const pathname = folderPaths(directory.pathname).join(directory.pathname, name), stat = await inspectUsageFile(settings, pathname);
          requireUsage(stat, 'USAGE_LOCK_UNAVAILABLE'); regularUsageFile(stat);
          if (!settings.box && pendingName(name) && (liveUsageTemporaries.has(pathname) || Number(stat.mtimeMs) >= now() - usageMaintenanceMs)) continue;
          files.push({ pathname, stat });
        }
      }
      for (const file of files) {
        await guard();
        for (const directory of directories) await usageDirectory(settings, directory.pathname, directory.stat);
        await unchangedUsageFile(settings, file.pathname, file.stat);
        if (control) requireUsage(control.allowed(), 'USAGE_LOCK_UNAVAILABLE');
        settings.testHooks?.io?.('unlink', file.pathname); await unlink(file.pathname);
      }
    }, control?.allowed, control?.budgetMs, undefined, settings.box === true);
    initialised = false; maintenanceAt = undefined;
  };
  const statusRows = async () => {
    const folders = await checkUsageFolders(settings);
    if (!await inspectUsageFile(settings, folders.parent)) return { oldestDay: null, newestDay: null, rows: 0 };
    const marker = folderPaths(folders.parent).join(folders.parent, '.usage-log-store');
    const file = await openUsageFile(settings, marker, constants.O_RDONLY);
    try {
      const before = await verifyUsageFile(settings, marker, file);
      requireUsage(before.size <= 64n && await file.readFile('utf8') === '{"format":1}', 'USAGE_LOCK_UNAVAILABLE');
      await unchangedUsageFile(settings, marker, before);
    } finally { await file.close(); }
    let oldestDay: string | null = null, newestDay: string | null = null, rows = 0;
    const scanned = await scan(value => {
      const day = value.row.at.slice(0, 10); rows++;
      if (oldestDay === null || day < oldestDay) oldestDay = day;
      if (newestDay === null || day > newestDay) newestDay = day;
    }, true);
    for (const directory of scanned.directories) await usageDirectory(settings, directory.pathname, directory.stat);
    // A segment removed after reading remains part of the already-counted snapshot.
    for (const segment of scanned.segments) {
      try { await unchangedUsageFile(settings, segment.pathname, segment.stat, true); }
      catch (error) { if (!missing(error)) throw error; }
    }
    return { oldestDay, newestDay, rows };
  };
  return { initialise, append, exportSnapshot, remind, removeAll, statusRows };
}

export type SettleResult = { kind: 'recorded' | 'not-logged' | 'cannot-write'; blocks: Words[] };

export type ChoiceResult = ({ status: 'continued'; persisted: boolean; blocks: Words[] }
  | { status: 'already' | 'not-asked'; blocks: Words[] }) & { removed?: boolean };
export type ResumeResult = { status: 'resumed' | 'stopped' | 'already'; blocks: Words[] };

function createUsageChoice(settings: UsageSettings) {
  const stateFolder = () => localFolder(settings.stateDirectory, settings.testHooks?.platform ?? process.platform);
  const location = () => { const folder = stateFolder(); return { folder, pathname: folderPaths(folder).join(folder, 'usage-choice.json') }; };
  let cached: { pathname: string; stat?: BigIntStats | undefined; off: boolean; revision: number; known: true } | undefined, revision = 1, recheck = false;
  const snapshot = (pathname: string, stat?: BigIntStats) => cached && cached.pathname === pathname && (stat && cached.stat
    ? sameFile(stat, cached.stat, process.platform) && stat.size === cached.stat.size && stat.mtimeNs === cached.stat.mtimeNs
    : !stat && !cached.stat) ? cached : undefined;
  const read = async (known: () => boolean) => {
    const { folder, pathname } = location();
    await checkUsagePath(settings, folder, [], false);
    // Until the gate adopts a successful read, failure means off; only ENOENT means absence.
    try {
      let stat = await inspectUsageFile(settings, pathname);
      const off = !!stat;
      if (stat) regularUsageFile(stat);
      const previous = !recheck && snapshot(pathname, stat);
      if (previous) return previous;
      if (stat && stat.size <= 256n) {
        const file = await openUsageFile(settings, pathname, constants.O_RDONLY);
        try {
          stat = await verifyUsageFile(settings, pathname, file);
          requireUsage(stat.size <= 256n, 'USAGE_LOCK_UNAVAILABLE');
          await file.readFile('utf8');
          await unchangedUsageFile(settings, pathname, stat);
        } finally { await file.close(); }
      }
      recheck = false;
      const current = snapshot(pathname, stat);
      if (current && current.off === off) return current;
      return cached = { pathname, stat, off, revision: ++revision, known: true };
    } catch (error) {
      recheck = true;
      if (missing(error)) return cached = { pathname, off: false, revision: ++revision, known: true };
      // Repeated initial failures share a revision, so they cannot clear a failed resume.
      return { off: known() ? undefined : true, revision: 1, known: false };
    }
  };
  const mutation = async (parentGuard: UsageGuard, allowed: () => boolean, remove: boolean) => {
    const { folder, pathname } = location();
    let bound: BigIntStats | undefined;
    const guard = async () => {
      await parentGuard();
      await checkUsagePath(settings, folder, []);
      if (bound) await usageDirectory(settings, folder, bound, false);
      requireUsage(allowed(), 'USAGE_LOCK_UNAVAILABLE');
    };
    await guard();
    if (remove) {
      if (!await inspectUsageFile(settings, folder)) return;
    } else {
      settings.testHooks?.io?.('mkdir', folder);
      await mkdir(folder, { recursive: true, mode: 0o700 });
    }
    bound = (await usageDirectory(settings, folder, undefined, false)).stat;
    if (remove) {
      const existing = await inspectUsageFile(settings, pathname);
      if (!existing) return;
      regularUsageFile(existing);
      await guard(); await unchangedUsageFile(settings, pathname, existing);
      requireUsage(allowed(), 'USAGE_LOCK_UNAVAILABLE');
      settings.testHooks?.io?.('unlink', pathname); await unlink(pathname);
    } else {
      const bytes = Buffer.from(JSON.stringify({ format: 1, choice: 'off', at: new Date((settings.now ?? Date.now)()).toISOString() }));
      await publishUsageFile(settings, pathname, bytes, guard, undefined, allowed);
    }
  };
  return { read, write: (guard: UsageGuard, allowed: () => boolean) => mutation(guard, allowed, false),
    remove: (guard: UsageGuard, allowed: () => boolean) => mutation(guard, allowed, true) };
}

// A captured choice remains an off choice, including after a crash. Only a later
// explicit resume can remove it. Cooperating box resumes and notice publishers
// share the state mutex; an off publication may fall back without that mutex.
type UsageChoiceRevision = { pathname: string; stat: BigIntStats }[];
const heldChoiceName = (name: string) => name.startsWith('.usage-choice-held-') && uuid.test(name.slice(19));
function createUsageBoxChoice(settings: UsageSettings) {
  const writer = createUsageChoice(settings);
  const location = () => {
    const folder = localFolder(settings.stateDirectory, settings.testHooks?.platform ?? process.platform);
    return { folder, pathname: folderPaths(folder).join(folder, 'usage-choice.json') };
  };
  let observed: UsageChoiceRevision | undefined, filesObserved: UsageChoiceRevision | undefined, revision = 1, fileRevision = 1;
  let returned: { off: boolean; known: boolean } | undefined;
  const sameRevision = (a: UsageChoiceRevision, b: UsageChoiceRevision) => a.length === b.length && a.every((entry, i) => {
    const other = b[i]!;
    return entry.pathname === other.pathname && sameFile(entry.stat, other.stat, process.platform) &&
      entry.stat.size === other.stat.size && entry.stat.mtimeNs === other.stat.mtimeNs && entry.stat.ctimeNs === other.stat.ctimeNs;
  });
  const scan = async (): Promise<UsageChoiceRevision> => {
    const { folder, pathname } = location();
    await checkUsagePath(settings, folder, [], false);
    const names = await readdir(folder).catch(error => { if (missing(error)) return []; throw error; });
    const entries: UsageChoiceRevision = [];
    for (const name of ['usage-choice.json', ...names.filter(heldChoiceName)].sort()) {
      const target = name === 'usage-choice.json' ? pathname : folderPaths(folder).join(folder, name);
      const stat = await inspectUsageFile(settings, target);
      if (stat) { regularUsageFile(stat); entries.push({ pathname: target, stat }); }
    }
    return entries;
  };
  const verify = async (expected: UsageChoiceRevision | undefined, guard: UsageGuard) => {
    await guard();
    requireUsage(expected && sameRevision(expected, await scan()), 'USAGE_LOCK_UNAVAILABLE');
  };
  const read = async (_known: () => boolean) => {
    // Unsafe state paths retain the gate's existing refusal behaviour.
    await checkUsagePath(settings, location().folder, [], false);
    try {
      const current = await scan(), primary = await writer.read(() => false);
      const result = { off: current.length > 0 || primary.off !== false, known: primary.known };
      // Adoption includes read confidence; only a file change releases a failed resume.
      const filesChanged = !filesObserved || !sameRevision(filesObserved, current);
      if (filesChanged) fileRevision++;
      if (!observed || filesChanged || returned?.off !== result.off || returned?.known !== result.known) revision++;
      observed = current; filesObserved = current; returned = result;
      return { ...result, revision, fileRevision };
    } catch {
      await checkUsagePath(settings, location().folder, [], false);
      observed = undefined; return { off: true, revision: ++revision, fileRevision, known: false };
    }
  };
  const write = async (guard: UsageGuard, allowed: () => boolean) => {
    await writer.write(guard, allowed);
    // Publication has succeeded even if the following observational read fails.
    try { observed = await scan(); filesObserved = observed; fileRevision++; revision++; } catch { observed = undefined; }
  };
  const remove = async (expected: UsageChoiceRevision | undefined, guard: UsageGuard, allowed: () => boolean) => {
    const { folder } = location(), captured: { original: string; held: string; stat: BigIntStats }[] = [];
    const checkedGuard = async () => {
      await guard(); await checkUsagePath(settings, folder, []);
      requireUsage(allowed(), 'USAGE_LOCK_UNAVAILABLE');
    };
    const restore = async (entry: typeof captured[number]) => {
      // link is no-replace: restoration must never overwrite an even newer no.
      try {
        await checkedGuard();
        const stat = await inspectUsageFile(settings, entry.held);
        if (!stat || !sameFile(stat, entry.stat, process.platform)) return;
        regularUsageFile(stat);
        settings.testHooks?.io?.('link', entry.original);
        try { await link(entry.held, entry.original); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          const original = await inspectUsageFile(settings, entry.original);
          requireUsage(original, 'USAGE_LOCK_UNAVAILABLE'); regularUsageFile(original);
        }
        settings.testHooks?.io?.('unlink', entry.held); await unlink(entry.held);
      } catch { /* The recognised held entry keeps every box peer off. */ }
    };
    try {
      await verify(expected, checkedGuard);
      for (const entry of expected!) {
        await checkedGuard(); await unchangedUsageFile(settings, entry.pathname, entry.stat);
        await settings.testHooks?.choiceStep?.('capture', entry.pathname);
        const held = folderPaths(folder).join(folder, `.usage-choice-held-${randomUUID()}`);
        settings.testHooks?.io?.('rename', held); await rename(entry.pathname, held);
        const stat = await inspectUsageFile(settings, held);
        requireUsage(stat, 'USAGE_LOCK_UNAVAILABLE');
        captured.push({ original: entry.pathname, held, stat });
        regularUsageFile(stat);
        // Rename itself may change ctime. Identity, size and mtime must still be
        // the authorised revision, including when a fallback no won the rename.
        requireUsage(sameFile(stat, entry.stat, process.platform) && stat.size === entry.stat.size &&
          stat.mtimeNs === entry.stat.mtimeNs, 'USAGE_LOCK_UNAVAILABLE');
        await settings.testHooks?.choiceStep?.('captured', held);
      }
      const heldRevision = captured.map(entry => ({ pathname: entry.held, stat: entry.stat })).sort((a, b) => a.pathname.localeCompare(b.pathname));
      await verify(heldRevision, checkedGuard);
      for (const entry of captured) {
        await checkedGuard(); await unchangedUsageFile(settings, entry.held, entry.stat);
        settings.testHooks?.io?.('unlink', entry.held); await unlink(entry.held);
      }
      await settings.testHooks?.choiceStep?.('removed', location().pathname);
      requireUsage((await scan()).length === 0, 'USAGE_LOCK_UNAVAILABLE');
      observed = []; filesObserved = []; fileRevision++; revision++;
    } catch (error) { for (const entry of captured) await restore(entry); throw error; }
  };
  return { read, write, token: () => observed?.map(entry => ({ ...entry })), verify, remove };
}

// The notice lives wholly in state. Only an admission after the setup block was
// returned can publish it; its presence proves no actual Service rendering.
function createUsageNotice(settings: UsageSettings) {
  const location = () => {
    const folder = localFolder(settings.stateDirectory, settings.testHooks?.platform ?? process.platform);
    return { folder, pathname: folderPaths(folder).join(folder, 'usage-notice.json') };
  };
  const read = async () => {
    const { folder, pathname } = location();
    await checkUsagePath(settings, folder, [], false);
    try {
      const file = await openUsageFile(settings, pathname, constants.O_RDONLY);
      try {
        const stat = await verifyUsageFile(settings, pathname, file);
        // As for the choice, large payloads need no read; content never decides had.
        if (stat.size <= 256n) await file.readFile('utf8');
        await unchangedUsageFile(settings, pathname, stat);
        return true;
      } finally { await file.close(); }
    } catch (error) { if (missing(error)) return false; throw error; }
  };
  const write = async (allowed: () => boolean, recheck: UsageGuard) => {
    const { folder, pathname } = location();
    let bound: BigIntStats | undefined;
    const guard = async () => {
      requireUsage(allowed(), 'USAGE_LOCK_UNAVAILABLE');
      await checkUsagePath(settings, folder, []);
      if (bound) await usageDirectory(settings, folder, bound, false);
      await recheck();
      requireUsage(allowed(), 'USAGE_LOCK_UNAVAILABLE');
    };
    await guard();
    settings.testHooks?.io?.('mkdir', folder);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    bound = (await usageDirectory(settings, folder, undefined, false)).stat;
    const bytes = Buffer.from(JSON.stringify({ format: 1, notice: 'had', at: new Date((settings.now ?? Date.now)()).toISOString() }));
    await publishUsageFile(settings, pathname, bytes, guard, undefined, allowed);
  };
  return { read, write };
}

export async function openUsageLog(settings: UsageSettings) {
  const checked = checkUsageSettings(settings);
  const choice = createUsageChoice(settings), boxChoice = settings.box ? createUsageBoxChoice(settings) : undefined;
  const notice = createUsageNotice(settings);
  let boxNoticeSeen = false;
  const readNotice = async () => {
    const present = await notice.read();
    if (present) boxNoticeSeen = true;
    return present;
  };
  const quietBeforeNotice = () => settings.box && !boxNoticeSeen;
  const lock = createUsageLock(settings), store = createUsageStore(settings, lock);
  let stateMutex: ReturnType<typeof createUsageLock> | undefined;
  const underChoiceLock = async <T>(work: (guard: UsageGuard) => Promise<T>, allowed: () => boolean,
    budgetMs = checked.lockWaitMs) => {
    // Created lazily: ordinary pre-notice operations remain read-only in state.
    if (!stateMutex) {
      const testHooks: UsageTestHooks = { ...settings.testHooks,
        lockStep: async (step, pathname) => { await settings.testHooks?.choiceLockStep?.(step, pathname); } };
      delete testHooks.lockAcquire;
      const mutexSettings: UsageSettings = { ...settings,
        logDirectory: folderPaths(settings.stateDirectory).join(localFolder(settings.stateDirectory,
          settings.testHooks?.platform ?? process.platform), usageChoiceMutexRoot), sharing: 'process-safe', explicit: true,
        check: async () => { await settings.check?.(settings.stateDirectory); }, testHooks };
      delete mutexSettings.prepare;
      stateMutex = createUsageLock(mutexSettings);
    }
    return stateMutex.underLock(work, allowed, budgetMs);
  };
  const enabled = () => settings.enabled && !(lockPlatform(settings) === 'linux' && !settings.explicit);
  const permitted = async () => {
    try { return !settings.permission || await settings.permission() === 'confirmed'; }
    catch (error) { if (settings.box) return false; throw error; }
  };
  let pending: Promise<unknown> = Promise.resolve();
  const queue = <T>(work: () => Promise<T>): Promise<T> => {
    const result = pending.then(work); pending = result.catch(() => {}); return result;
  };
  let state: 'unchecked' | 'usable' | 'unusable' = 'unchecked';
  let offByChoice = false, forcedStop = false, choiceGeneration = 0;
  let localOff = false, loadedChoiceRevision = 0, loadedChoiceFileRevision = 0, choiceKnown = false, resuming = 0;
  let choicePending: Promise<unknown> = Promise.resolve();
  let shuttingDown = false, shutdownDeadline = Infinity, workspaceKnown = false;
  let shutdownResult: Promise<void> | undefined;
  const alive = () => performance.now() < shutdownDeadline;
  const silentOff = () => offByChoice && (settings.box || !forcedStop);
  const sessions = new Set<(end: UsageEnd, budgetMs?: number) => Promise<void>>();
  const unsettled = new Set<(byChoice?: boolean) => void>();
  const notLogged = (): SettleResult => ({ kind: 'not-logged', blocks: [] });
  const cannotWrite = (): SettleResult => ({ kind: 'cannot-write', blocks: [settings.texts.stop] });
  const bounded = async <T>(work: Promise<T>, deadline: number, expire: () => T): Promise<T> => {
    if (performance.now() >= deadline) return expire();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([work, new Promise<T>(resolve => {
        timer = setTimeout(() => resolve(expire()), Math.max(0, deadline - performance.now()));
      })]);
    } finally { clearTimeout(timer); }
  };
  const mutateChoice = async (until = Infinity): Promise<boolean> => {
    const deadline = Math.min(until, performance.now() + checked.lockWaitMs);
    let expired = false, published = false;
    const allowed = () => !expired && alive() && performance.now() < deadline;
    if (settings.box && !allowed()) return false;
    const write = async (guard: UsageGuard) => { await (boxChoice ?? choice).write(guard, allowed); published = true; };
    const work = choicePending.then(async () => {
      if (!settings.box) return lock.underLock(write, allowed);
      let acquired = false;
      try {
        await underChoiceLock(async guard => { acquired = true; await write(guard); }, allowed,
          Math.min(checked.lockWaitMs / 2, 250, Math.max(0, deadline - performance.now())));
      } catch (error) {
        if (acquired) throw error;
        await write(async () => {});
      }
    });
    choicePending = work.catch(() => {});
    return bounded(work.then(() => true, () => published), deadline, () => { expired = true; return published; });
  };
  const loadChoice = async () => {
    const generation = choiceGeneration;
    if (!enabled()) return;
    let stored;
    try {
      if (!settings.box) {
        const folders = resolveUsageFolders(settings);
        if ((settings.testHooks?.platform ?? process.platform) === 'win32') {
          await checkUsagePath(settings, folders.directory, [folders.parent, folders.directory], false);
        }
      }
      stored = await (boxChoice ?? choice).read(() => choiceKnown);
    } catch (error) { if ((localOff || offByChoice) && (settings.box || !forcedStop)) return; throw error; }
    if (generation !== choiceGeneration && !(settings.box && stored.off)) return;
    if (localOff || stored.off === undefined || stored.revision === loadedChoiceRevision) return;
    const fileRevision = 'fileRevision' in stored && typeof stored.fileRevision === 'number' ? stored.fileRevision : 0;
    const keepResumeFailure = settings.box && offByChoice && forcedStop && fileRevision === loadedChoiceFileRevision;
    loadedChoiceRevision = stored.revision; loadedChoiceFileRevision = fileRevision;
    choiceKnown ||= stored.known;
    if (stored.off) {
      offByChoice = true;
      if (!keepResumeFailure) { forcedStop = false; state = 'unchecked'; }
      choiceGeneration++;
      for (const expire of unsettled) expire(true);
    } else if (offByChoice) { offByChoice = false; forcedStop = false; state = 'unchecked'; }
  };
  const isStopped = () => state === 'unusable';
  const inspect = async () => {
    if (state === 'unusable') return false;
    if (state === 'usable') return true;
    const allowed = () => alive() && !offByChoice;
    try {
      await queue(() => store.initialise(allowed));
      if (!allowed() || isStopped()) return false;
      state = 'usable'; return true;
    }
    catch { state = 'unusable'; return false; }
  };
  return {
    get state() { return state; },
    session(route: UsageRoute, clientKind: string) {
      const rows = createUsageRows(settings, route, clientKind);
      let opened = false, startSent = false, offNoticeSent = false, closing = false, calls = 0, stopped = false;
      let noticeOffered = false, noticeReturned = false;
      let ready: boolean | undefined, closeResult: Promise<void> | undefined;
      let closeDeadline = Infinity;
      const offAdmission = (): Admission => {
        if (settings.box || route !== 'client' || offNoticeSent) return { kind: 'run', logging: false };
        offNoticeSent = true;
        return { kind: 'run', logging: false, blocks: [settings.texts.offByChoice],
          action: { tool: usageChoiceTool(settings.toolSuffix), action: 'continue_with_log' } };
      };
      const chooseOff = async (answer: 'yes', needsStop: boolean, until = Infinity): Promise<ChoiceResult> => {
        const boxNo = settings.box && !needsStop;
        if (!boxNo && (needsStop ? !settings.enabled : !enabled())) return { status: 'not-asked', blocks: [] };
        if (answer !== 'yes' || !boxNo && (shuttingDown || closing)) return { status: 'not-asked', blocks: [] };
        const already = offByChoice && !forcedStop && !resuming;
        if (already && (!settings.box || needsStop)) return { status: 'already', blocks: [] };
        if (needsStop && !stopped) return { status: 'not-asked', blocks: [] };
        offByChoice = true; localOff = true; forcedStop = false; stopped = false; state = 'unchecked';
        loadedChoiceRevision = 0;
        const generation = ++choiceGeneration;
        for (const expire of unsettled) expire(true);
        const persisted = await mutateChoice(until);
        if (persisted && generation === choiceGeneration) localOff = false;
        return already ? { status: 'already', blocks: [] } : { status: 'continued', persisted, blocks: [] };
      };
      const close = (end: UsageEnd, budgetMs = 2000): Promise<void> => {
        if (closeResult) return closeResult;
        closing = true;
        const deadline = Math.min(shutdownDeadline, performance.now() + Math.max(0, Math.min(2000, budgetMs)));
        closeDeadline = deadline;
        let expired = false;
        const allowed = () => !expired && alive() && !offByChoice && performance.now() < deadline;
        const work = queue(async () => {
          try {
            if (settings.box) {
              if (!(ready ?? workspaceKnown) || !enabled()) return;
              await loadChoice();
              if (offByChoice || !await readNotice()) return;
            }
            if (!(ready ?? workspaceKnown) || state !== 'usable' || !allowed() || !enabled() || !await permitted()) return;
            await loadChoice();
            if (!allowed()) return;
            await store.append(() => [...(opened ? [] : [rows.open()]), rows.close(end, calls)], allowed,
              undefined, undefined, undefined, loadChoice);
            opened = true;
          } catch { /* Closing metadata is best effort; uncertain bytes are never retried. */ }
        });
        closeResult = bounded(work, deadline, () => { expired = true; }).finally(() => { sessions.delete(close); });
        return closeResult;
      };
      const runSettle = async (call: CallFacts, edits: readonly EditFacts[], workspaceReady: boolean, delivery?: { offered: boolean }): Promise<SettleResult> => {
          if (shuttingDown || closing) return notLogged();
          if ([usageChoiceTool(settings.toolSuffix), usageExportTool(settings.toolSuffix), usageStatusTool(settings.toolSuffix)].includes(call.tool)) return notLogged();
          calls++;
          ready = workspaceReady; workspaceKnown ||= workspaceReady;
          if (!workspaceReady || !settings.enabled) return notLogged();
          let expired = false, writing = false, cancelledByChoice = false, boxLogging = false;
          let recorded: SettleResult | undefined, cancel: (result: SettleResult) => void = () => {};
          const cancelled = new Promise<SettleResult>(resolve => { cancel = resolve; });
          const expire = (byChoice = false) => {
            if (byChoice && !recorded) {
              if (writing) return;
              expired = true; cancelledByChoice = true; cancel(notLogged()); return;
            }
            expired = true;
            if (recorded) { cancel(recorded); return; }
            if (settings.box && !boxLogging) { cancel(notLogged()); return; }
            stopped = true; state = 'unusable'; cancel(cannotWrite());
          };
          const allowed = () => !expired && alive() && !offByChoice;
          const appendAllowed = () => !expired && alive() && (writing || !offByChoice);
          const failed = () => {
            if (cancelledByChoice || quietBeforeNotice()) return notLogged();
            stopped = true; state = 'unusable'; return cannotWrite();
          };
          unsettled.add(expire);
          const preflight = (async (): Promise<SettleResult | undefined> => {
            if (!enabled()) return notLogged();
            await loadChoice();
            if (silentOff()) return notLogged();
          })().catch(failed);
          // Reserve queue order now, while an off reply can finish before an older write.
          const work = queue(async (): Promise<SettleResult> => {
            const early = await preflight;
            if (early) return early;
            try {
              if (expired || !alive()) throw storageFailure();
              if (!enabled()) return notLogged();
              if (settings.box) {
                await loadChoice();
                if (offByChoice) return notLogged();
                if (!await readNotice()) {
                  if (route !== 'client' || !await permitted()) return notLogged();
                  await loadChoice();
                  if (!allowed() || shuttingDown || closing || noticeOffered) return notLogged();
                  noticeOffered = true; delivery!.offered = true;
                  return { kind: 'not-logged', blocks: [settings.texts.boxSetup!] };
                }
              }
              if (!await permitted()) return notLogged();
              await loadChoice();
              if (!enabled() || silentOff()) return notLogged();
              boxLogging = true;
              if (state === 'unusable' || forcedStop) throw storageFailure();
              await store.append(() => [...(opened ? [] : [rows.open()]), rows.call(call, edits), ...edits.map(edit => rows.edit(edit))],
                appendAllowed, undefined, () => { if (!appendAllowed()) throw storageFailure(); writing = true; }, () => cancelledByChoice, loadChoice);
              if (!appendAllowed()) throw storageFailure();
              opened = true;
              if (!isStopped() && !offByChoice) state = 'usable';
              const blocks = !settings.box && route === 'client' && !startSent ? [settings.texts.start] : [];
              startSent = true;
              recorded = { kind: 'recorded', blocks };
              const reminder = await store.remind(() => allowed() && enabled(), permitted);
              if (reminder && allowed()) blocks.push(settings.box || settings.permission ? settings.texts.boxReminder : settings.texts.reminder);
              return recorded;
            } catch { return failed(); }
          });
          return Promise.race([preflight.then(early => early ?? work), cancelled]).finally(() => { unsettled.delete(expire); });
      };
      if (!shuttingDown) sessions.add(close);
      return {
        id: rows.id,
        close(end: UsageEnd) { return close(end); },
        settle(call: CallFacts, edits: readonly EditFacts[], workspaceReady: boolean): Promise<SettleResult> {
          if (!settings.box) return runSettle(call, edits, workspaceReady);
          const delivery = { offered: false }, result = runSettle(call, edits, workspaceReady, delivery);
          // This reaction is registered before the Service receives the promise. Admission
          // captures it at entry, so a call begun while settle is pending cannot publish.
          void result.then(reply => {
            if (!delivery.offered) return;
            if (reply.blocks.includes(settings.texts.boxSetup!)) noticeReturned = true;
            else noticeOffered = false;
          }, () => { if (delivery.offered) noticeOffered = false; });
          return result;
        },
        continueWithoutLog(answer: 'yes'): Promise<ChoiceResult> { return chooseOff(answer, true); },
        async stopLog(answer: 'yes'): Promise<ChoiceResult> {
          const until = settings.box ? Math.min(shutdownDeadline, closing ? closeDeadline : Infinity) : Infinity;
          const result = await chooseOff(answer, false, until);
          if (!settings.box) return result;
          let removed = false;
          if (result.status !== 'not-asked') {
            const allowed = () => alive() && performance.now() < until;
            const removal = queue(() => store.removeAll({ allowed, budgetMs: Math.max(0, until - performance.now()) }));
            const result = removal.then(() => true, () => false);
            removed = Number.isFinite(until) ? await bounded(result, until, () => false) : await result;
          }
          return { ...result, removed };
        },
        async continueWithLog(): Promise<ResumeResult> {
          if (!settings.enabled) return { status: 'already', blocks: [] };
          if (!offByChoice) return { status: 'already', blocks: [] };
          const generation = choiceGeneration, expected = boxChoice?.token();
          const failed = (): ResumeResult => {
            if (generation === choiceGeneration) { stopped = true; forcedStop = true; state = 'unusable'; }
            return { status: 'stopped', blocks: settings.box ? [] : [settings.texts.stop] };
          };
          if (shuttingDown || closing || forcedStop || !(ready ?? workspaceKnown)) return failed();
          const allowed = () => alive() && !shuttingDown && generation === choiceGeneration;
          resuming++;
          return queue(async (): Promise<ResumeResult> => {
            if (!offByChoice) return { status: 'already', blocks: [] };
            if (forcedStop) return failed();
            try {
              await choicePending;
              if (boxChoice) return await underChoiceLock(async guard => {
                await boxChoice.verify(expected, guard);
                const hadNotice = await readNotice();
                if (!allowed() || !enabled() || hadNotice && !await permitted()) throw storageFailure();
                if (hadNotice) {
                  await store.append(() => opened ? [] : [rows.open()], allowed, async storeGuard => {
                    opened = true;
                    await boxChoice.remove(expected, async () => { await guard(); await storeGuard(); }, allowed);
                  }, undefined, undefined, () => boxChoice.verify(expected, guard));
                } else await boxChoice.remove(expected, guard, allowed);
                if (!allowed()) throw storageFailure();
                loadedChoiceRevision = 0;
                offByChoice = false; localOff = false; forcedStop = false; stopped = false; choiceGeneration++;
                state = hadNotice ? 'usable' : 'unchecked';
                return { status: 'resumed', blocks: [] };
              }, allowed);
              if (!allowed() || !enabled() || !await permitted()) throw storageFailure();
              await store.append(() => opened ? [] : [rows.open()], allowed, async guard => {
                opened = true; // The open row is synced even if removing the choice fails.
                await choice.remove(guard, allowed);
              });
              if (!allowed()) throw storageFailure();
              loadedChoiceRevision = 0;
              offByChoice = false; localOff = false; forcedStop = false; stopped = false; choiceGeneration++; state = 'usable';
              return { status: 'resumed', blocks: [] };
            } catch { return failed(); }
          }).finally(() => { resuming--; });
        },
        async admit(workspaceReady: boolean): Promise<Admission> {
          const canPublishNotice = noticeReturned;
          if (shuttingDown || closing) return { kind: 'run', logging: false };
          ready = workspaceReady; workspaceKnown ||= workspaceReady;
          if (!workspaceReady) return { kind: 'run', logging: false };
          try {
            if (!enabled()) return { kind: 'run', logging: false };
            await loadChoice();
            if (silentOff()) return offAdmission();
            if (settings.box && !await readNotice()) {
              if (!canPublishNotice || !await permitted()) return { kind: 'run', logging: false };
              try {
                const allowed = () => alive() && enabled() && !offByChoice && !shuttingDown && !closing;
                await underChoiceLock(guard => notice.write(allowed, async () => { await guard(); await loadChoice(); }), allowed);
              }
              catch { return { kind: 'run', logging: false }; }
              if (!await readNotice()) return { kind: 'run', logging: false };
              await loadChoice();
              if (silentOff()) return offAdmission();
            }
            if (!await permitted()) return { kind: 'run', logging: false };
            if (shuttingDown || closing) return { kind: 'run', logging: false };
            if (!enabled()) return { kind: 'run', logging: false };
            if (silentOff()) return offAdmission();
            const usable = await inspect();
            if (shuttingDown || closing || !enabled()) return { kind: 'run', logging: false };
            if (silentOff()) return offAdmission();
            if (usable) return { kind: 'run', logging: true };
          } catch {
            if (quietBeforeNotice()) return { kind: 'run', logging: false };
            state = 'unusable';
          }
          if (shuttingDown || closing) return { kind: 'run', logging: false };
          stopped = true;
          return { kind: 'stop', reply: { code: 'USAGE_LOG_UNUSABLE', question: settings.texts.stop,
            action: { tool: usageChoiceTool(settings.toolSuffix), action: 'continue_without_log' } } };
        },
      };
    },
    shutdown(budgetMs: number): Promise<void> {
      if (shutdownResult) return shutdownResult;
      shuttingDown = true;
      shutdownDeadline = performance.now() + (Number.isFinite(budgetMs) ? Math.max(0, budgetMs) : 0);
      const work = (async () => {
        await pending;
        for (const close of sessions) {
          if (!alive()) break;
          await close('stopped', Math.max(0, shutdownDeadline - performance.now()));
        }
      })();
      shutdownResult = bounded(work, shutdownDeadline, () => {
        shutdownDeadline = Math.min(shutdownDeadline, performance.now());
        for (const expire of unsettled) expire();
      });
      return shutdownResult;
    },
    export(): Promise<UsageExport> {
      return queue(async () => {
        if (settings.box) {
          try { if (!await readNotice()) return { status: 'empty', file: usageExportName, entries: 0 }; }
          catch { return { status: 'failed', file: usageExportName, entries: 0 }; }
        }
        const result = await store.exportSnapshot();
        if (result.unusable) state = 'unusable';
        return result.reply;
      });
    },
    removeAll(): Promise<void> { return queue(() => store.removeAll()); },
    status(): Promise<UsageStatus> {
      return queue(async () => {
        const current: UsageStatus = { enabled: enabled(), choice: offByChoice ? 'off' : 'none',
          writable: state === 'unusable' ? 'no' : state === 'usable' ? 'yes' : 'unknown', oldestDay: null, newestDay: null, rows: 0 };
        try {
          const stored = await (boxChoice ?? choice).read(() => choiceKnown);
          current.choice = localOff || (stored.off ?? offByChoice) ? 'off' : 'none';
          if (settings.box && !await readNotice()) return current;
          return { ...current, ...await store.statusRows() };
        } catch { return { ...current, writable: state === 'unchecked' ? 'unknown' : 'no' }; }
      });
    },
    async maintain(workspaceReady: boolean) {
      if (!settings.enabled || shuttingDown) return;
      workspaceKnown ||= workspaceReady;
      if (workspaceReady && !(lockPlatform(settings) === 'linux' && !settings.explicit)) {
        try {
          if (settings.box) {
            await loadChoice();
            if (!await readNotice()) return;
          }
          if (!await permitted()) return;
          await loadChoice();
          const folders = resolveUsageFolders(settings);
          if (await inspectUsageFile(settings, folders.parent)) {
            await queue(() => store.initialise(alive));
            if (state !== 'unusable' && alive() && enabled() && !offByChoice) state = 'usable';
          }
        } catch { if (!quietBeforeNotice()) state = 'unusable'; }
      }
    },
  };
}

// A Service's own display name for its setting: at most 60 code points, trimmed, with nothing a
// person cannot see (control, format, surrogate, private-use or unassigned, or a line or paragraph
// separator) and no double quotation mark of any kind, since the notices quote the name.
const settingLabel = (value: unknown): value is string => text(value) && [...value].length <= 60 &&
  value.trim() === value &&
  !/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\u2028\u2029"\u00ab\u00bb\u201c-\u201f\u2033\u275d\u275e\u2e42\u301d-\u301f\uff02\u{1f676}-\u{1f678}]/u.test(value);

export function familyTexts(serviceName: string, settingName?: { en: string; sv: string }): UsageTexts & { boxSetup: Words } {
  const named = settingName !== undefined;
  if (named) requireUsage(record(settingName) && exactFields(settingName, ['en', 'sv']), 'USAGE_SETTINGS_INVALID');
  // Read each name once, so a getter cannot pass the check with one value and reach a notice with another.
  const { en, sv } = named ? settingName : { en: '', sv: '' };
  if (named) requireUsage(settingLabel(en) && settingLabel(sv), 'USAGE_SETTINGS_INVALID');
  // Without a name the 0.0.5 texts stay byte for byte; with one, the teacher meets the Service's name.
  const on = named ? { en: `The setting "${en}" is on: `, sv: `Inställningen "${sv}" är på: ` }
    : { en: 'Developer mode is on: ', sv: 'Utvecklarläget är på: ' };
  const off = named ? { en: `Turn it off with the setting "${en}".`, sv: `Stäng av den med inställningen "${sv}".` }
    : { en: 'Turn it off with the setting Developer mode.', sv: 'Stäng av det med inställningen Utvecklarläge.' };
  return {
    // Explain local logging, its data limits and the setting that turns it off.
    start: {
      en: `${on.en}${serviceName} keeps a usage log on this computer, with no content and no file names. ${off.en}`,
      sv: `${on.sv}${serviceName} för en användningslogg på den här datorn, utan innehåll och utan filnamn. ${off.sv}`,
    },
    // Keep export and sending as explicit actions for the person.
    reminder: {
      en: `${on.en}${serviceName} keeps a usage log on this computer. To send it to those who build ${serviceName}, ask for a usage export, then send the file yourself.`,
      sv: `${on.sv}${serviceName} för en användningslogg på den här datorn. Vill du skicka den till dem som bygger ${serviceName}, be om en export av användningsloggen och skicka sedan filen själv.`,
    },
    // Explain administrator access and the log's data limits.
    boxReminder: {
      en: `${on.en}the administrator of this box can read ${serviceName}'s usage log, which holds no content and no file names.`,
      sv: `${on.sv}den som administrerar den här boxen kan läsa användningsloggen för ${serviceName}, som inte innehåller något innehåll och inga filnamn.`,
    },
    // LEAD-PS's reading, overrulable by the owner: return before recording had in a box.
    boxSetup: {
      en: `${named ? `The setting "${en}" is on in this box: ` : 'Developer mode is on in this box: '}from now on ${serviceName} keeps a usage log of the calls you make here, with no content and no file names. The administrator of this box can read it and may send it to those who build ${serviceName}. You can say no at any time: ask to stop the usage log, and what has been written about you is removed.`,
      sv: `${named ? `Inställningen "${sv}" är på i den här boxen: ` : 'Utvecklarläget är på i den här boxen: '}från och med nu för ${serviceName} en användningslogg över de anrop du gör här, utan innehåll och utan filnamn. Den som administrerar boxen kan läsa den och får skicka den vidare till dem som bygger ${serviceName}. Du kan säga nej när som helst: be om att stoppa användningsloggen, så tas det som har skrivits om dig bort.`,
    },
    // Describe an unconfirmed write and ask before continuing without the log.
    stop: {
      en: `${serviceName} could not confirm that the usage log was written. Do you want to continue without it? If you answer yes, nothing more is logged until you turn the log on again.`,
      sv: `${serviceName} kunde inte bekräfta att användningsloggen skrevs. Vill du fortsätta utan den? Svarar du ja loggas inget mer förrän du slår på loggen igen.`,
    },
    // Reflect the person's choice and offer an explicit way to turn logging on.
    offByChoice: {
      en: 'The usage log is off by your choice. Say so if you want to turn it on again.',
      sv: 'Användningsloggen är avstängd av ditt val. Säg till om du vill slå på den igen.',
    },
  };
}
