import {mkdtemp, realpath, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {OwnedStdioTransport} from './lib/owned-stdio.mjs';
import {requireSdk} from './lib/sdk.mjs';
import {REFUSAL_CODES} from './v008.mjs';

const phases = ['launch', 'handshake', 'inventory', 'init', 'describe', 'probe', 'close'];
const requestKeys = ['confirm', 'content', 'location', 'mediaType', 'name', 'operationId', 'ref', 'source', 'under'];
const codes = new Set([...REFUSAL_CODES, 'LOCATION_NOT_ALLOWED_IN_BOX', 'NEEDS_CONFIRMATION', 'FOREIGN_FOLDER',
  'CONFIRMATION_TOKEN_REQUIRED', 'CONFIRMATION_INVALID', 'NOT_INITIALISED', 'PARTIAL', 'PS_CONFIG_REQUIRED', 'PS_SDK_REQUIRED',
  'ENOENT', 'EACCES', 'EPERM', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT',
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ValidationError', 'AbortError', 'TimeoutError']);
const fixedCode = value => codes.has(value) ? value : null;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const summaryLine = line => fixedCode(line) ?? (line === '<secret>' ? line : '<withheld>');
// Closed lifecycle records keep their public shape; only failure reporting reads stderr.
const closedStderr = new WeakMap();
const safeStderr = (input = {}) => {
  const value = input && typeof input === 'object' ? input : {};
  return {bytes: count(value.bytes), lines: count(value.lines),
  capturedBytes: Math.min(4096, count(value.capturedBytes)),
  truncated: value.truncated === true || count(value.bytes) > Math.min(4096, count(value.capturedBytes))
    || count(value.lines) > 16 || (Array.isArray(value.summary) && value.summary.length > 16),
  summary: Array.isArray(value.summary) ? value.summary.slice(0, 16).map(summaryLine) : []};
};

// Redact resolved meta values just as service-run does, then withhold all arbitrary text.
// Only exact fixed codes and the redaction marker survive; neither paths nor content do.
export function summariseStderr(snapshot = {}, secrets = []) {
  let text = Buffer.from(typeof snapshot.text === 'string' ? snapshot.text : '').subarray(0, 4096).toString('utf8');
  for (const secret of secrets) if (typeof secret === 'string' && secret.length) text = text.replaceAll(secret, '<secret>');
  const lines = text ? text.replace(/\n$/, '').split('\n') : [];
  return safeStderr({...snapshot, summary: lines.map(line => summaryLine(line.trim()))});
}
export const setupObservation = (phase, request = {}, reply) => ({phase,
  requestShape: requestKeys.filter(key => Object.hasOwn(request ?? {}, key)),
  replyCode: fixedCode(reply?.code ?? reply?.error_code ?? reply?.error?.type)});

// Thrown values may be primitive or frozen. Decorate a fresh Error and retain the cause.
export function normaliseError(thrown) {
  const error = new Error(typeof thrown?.message === 'string' ? thrown.message : 'Session operation failed', {cause: thrown});
  if (typeof thrown?.name === 'string') error.name = thrown.name;
  if (thrown?.code !== undefined) error.code = thrown.code;
  if (thrown?.failure !== undefined) error.failure = thrown.failure;
  if (thrown?.retainWorkspace === true) error.retainWorkspace = true;
  return error;
}

// Evidence an adapter's close result offers: a stderr summary and the closed lifecycle record.
export const closeEvidence = closed => ({stderr: closed?.stderr ?? closed?.lifecycle?.stderr, lifecycle: closed?.lifecycle ?? closed});

// Rebuild even supplied diagnostic objects, so injected adapters cannot export raw fields.
export function failureEvidence(error, {phase, lastObservation, stderr, lifecycle} = {}) {
  const previous = error?.failure, observed = lastObservation ?? previous?.lastObservation;
  const reached = phase ?? previous?.phase;
  return {phase: phases.includes(reached) ? reached : 'launch',
    code: fixedCode(previous?.code) ?? fixedCode(error?.code) ?? fixedCode(error?.name) ?? 'Error',
    stderr: safeStderr(stderr ?? closedStderr.get(lifecycle)?.() ?? previous?.stderr),
    lastObservation: observed && phases.includes(observed.phase) ? {phase: observed.phase,
      requestShape: requestKeys.filter(key => Array.isArray(observed.requestShape) && observed.requestShape.includes(key)),
      replyCode: fixedCode(observed.replyCode)} : null};
}

export const hash = value => createHash('sha256').update(value).digest('hex');
export function substitute(value, context) {
  if (typeof value === 'string') {
    const match = /^\{([A-Za-z]+)\}$/.exec(value);
    if (match && Object.hasOwn(context, match[1])) return structuredClone(context[match[1]]);
    return value.replace(/\{([A-Za-z]+)\}/g, (_, key) => {
      if (typeof context[key] !== 'string') throw new Error(`Unresolved string placeholder: ${key}`);
      return context[key];
    });
  }
  if (Array.isArray(value)) return value.map(item => substitute(item, context));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, substitute(item, context)]));
  return value;
}

// A launch's meta, { '<key>': { env: '<VARIABLE>' } }: each value read from the environment at launch. A missing
// variable refuses before launch; the message names the variable, never a value.
export function resolveMeta(spec, env = process.env) {
  if (spec === undefined) return undefined;
  return Object.fromEntries(Object.entries(spec).map(([key, {env: variable}]) => {
    const value = env[variable];
    if (typeof value !== 'string' || !value) throw Object.assign(new Error(`PS_CONFIG_REQUIRED: Ange ${variable} för ${key}.`), {code: 'PS_CONFIG_REQUIRED'});
    return [key, value];
  }));
}
// One tool call's params; a session with meta sends it as _meta on every call. The audit keeps the arguments only.
export const callParams = (name, args, meta) => ({name, arguments: args, ...(meta ? {_meta: structuredClone(meta)} : {})});

// Generic launch adapter around the unit's owned transport. Owns only spawned children.
export class Session {
  inventory = []; audit = []; connected = false;
  #client; #transport; #directory; #malformed; #closing; #meta;
  #phase = 'launch'; #lastObservation = null;
  static async connect(launch, context) {
    const session = new Session();
    session.#directory = await mkdtemp(join(await realpath(tmpdir()), 'nova-ps-diagnostic-'));
    try {
      session.#meta = resolveMeta(launch.meta);
      const sdk = launch.sdkRoot ?? requireSdk();
      const {Client} = await import(pathToFileURL(join(sdk, 'dist/esm/client/index.js')));
      const {ReadBuffer, serializeMessage} = await import(pathToFileURL(join(sdk, 'dist/esm/shared/stdio.js')));
      const resolved = substitute(launch, {...context, diagnostics: session.#directory});
      session.launch = {command: resolved.command, args: resolved.args, cwd: resolved.cwd};
      session.#transport = new OwnedStdioTransport({launch: {...session.launch,
        env: {PATH: '/usr/bin:/bin', LANG: 'en_GB.UTF-8', PYTHONDONTWRITEBYTECODE: '1', ...resolved.env},
        stderrPath: join(session.#directory, 'stderr.log')}, ReadBuffer, serialise: serializeMessage,
        onExit: () => {session.connected = false;},
        onMalformed: error => {session.#malformed = Object.assign(new Error(error.message), {name: 'ValidationError'});},
      });
      session.#client = new Client({name: 'nova-ps-extension-conformance', version: '0.0.3'});
      session.#phase = 'handshake';
      session.#lastObservation = setupObservation('handshake');
      await session.#client.connect(session.#transport, {timeout: 10000});
      session.server = session.#client.getServerVersion();
      session.#phase = 'inventory';
      session.#lastObservation = setupObservation('inventory');
      const names = new Set(), cursors = new Set(); let cursor;
      do {
        const result = await session.#client.listTools(cursor ? {cursor} : undefined, {timeout: 10000});
        for (const tool of result.tools) {
          if (names.has(tool.name)) throw new Error('Duplicate tool name');
          names.add(tool.name);
          session.inventory.push({...tool, schemaSha256: hash(JSON.stringify(tool.inputSchema))});
        }
        cursor = result.nextCursor;
        if (cursor && cursors.has(cursor)) throw new Error('Repeated inventory cursor');
        if (cursor) cursors.add(cursor);
        if (names.size > 512 || cursors.size > 32) throw new Error('Inventory limit exceeded');
      } while (cursor);
      session.connected = !session.#transport.exitInfo;
      if (!session.connected) throw new Error('Connection closed during discovery');
      return session;
    } catch (error) {
      let cleanup;
      try {await session.close();} catch (failure) {cleanup = normaliseError(failure);}
      const actual = normaliseError(session.#malformed ?? error);
      const exit = session.#transport?.exitInfo;
      const phase = !session.#transport || exit?.notSpawned || exit?.pid === null ? 'launch' : session.#phase;
      const failure = failureEvidence(actual, {phase, lastObservation: phase === 'launch' ? null : session.#lastObservation,
        stderr: session.#stderrSummary()});
      if (cleanup) {
        actual.message += `; ${cleanup.message}`;
        actual.retainWorkspace = true;
      }
      throw Object.assign(actual, {failure});
    }
  }
  async call(name, args) {
    const entry = {index: this.audit.length + 1, tool: name, arguments: structuredClone(args)};
    this.audit.push(entry);
    try {
      const raw = await this.#client.callTool(callParams(name, args, this.#meta), undefined, {timeout: 10000});
      entry.replySha256 = hash(JSON.stringify(raw));
      return raw;
    } catch (error) {
      const actual = normaliseError(this.#malformed ?? error);
      entry.error = actual.message;
      throw Object.assign(actual, {failure: failureEvidence(actual, {phase: 'probe',
        lastObservation: setupObservation('probe', args), stderr: this.#stderrSummary()})});
    }
  }
  get processId() {return this.#transport?.processId;}
  killOwned() {this.#transport?.killOwned();}
  close() {
    if (!this.#closing) this.#closing = (async () => {
      this.connected = false;
      let failure;
      try { await this.#client?.close(); } catch (error) {failure = normaliseError(error);}
      await this.#transport?.close();
      const exit = this.#transport?.exitInfo;
      if (this.#transport && !exit?.observedChildClose && !exit?.notSpawned) throw new Error('Owned child close unconfirmed; diagnostics retained');
      await rm(this.#directory, {recursive: true});
      this.lifecycle = {directory: this.#directory, exit, removed: true};
      closedStderr.set(this.lifecycle, () => this.#stderrSummary());
      if (failure) throw failure;
      return this.lifecycle;
    })().catch(error => {
      const actual = normaliseError(error);
      throw Object.assign(actual, {failure: failureEvidence(actual, {stderr: this.#stderrSummary()})});
    });
    return this.#closing;
  }
  #stderrSummary() {return summariseStderr(this.#transport?.stderrSnapshot, Object.values(this.#meta ?? {}));}
}
