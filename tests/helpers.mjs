import { testTime } from './time.mjs';
import { fixtureTemporaryParent } from '../tools/fixture-directory.mjs';
import assert from "node:assert/strict";
import { fixtureCredential } from '../tools/fixture-credential.mjs';
import { createHash } from "node:crypto";
import { lstat, mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const hash = (value) => createHash("sha256").update(value).digest("hex");

/** Retry only a writer's explicit no-effect busy refusal, preserving the exact request. */
export async function retryBusyWriter(call, request, { limitMs = testTime(180_000), now = () => performance.now(),
  wait = ms => new Promise(resolve => setTimeout(resolve, ms)), onBusy = () => {} } = {}) {
  const deadline = now() + limitMs;
  let lastReply;
  const expired = () => Object.assign(new Error(`Writer retry limit reached: ${writerReplyDiagnostic(lastReply)}`), { lastReply });
  while (true) {
    const remaining = deadline - now();
    if (remaining <= 0) throw expired();
    let timer;
    try {
      lastReply = await Promise.race([Promise.resolve().then(() => call(request)),
        new Promise((_, reject) => { timer = setTimeout(() => reject(expired()), remaining); })]);
    } finally { clearTimeout(timer); }
    const busy = lastReply?.effect === 'none' && (lastReply.code === 'WRITER_BUSY' ||
      lastReply.code === 'BUSY' && lastReply.reason?.code === 'WRITER_BUSY');
    if (busy) onBusy({ code: lastReply.code, ...(lastReply.reason?.code ? { reason: { code: lastReply.reason.code } } : {}), effect: lastReply.effect });
    if (now() >= deadline) throw expired();
    if (!busy) return lastReply;
    await wait(Math.min(25, deadline - now()));
  }
}

/** One bounded summary per test; diagnostic rows never include requests or text bodies. */
export function writerRetryForTest(t, { now = () => performance.now(), wait } = {}) {
  let count = 0, slowestCall = 0, longestRetry = 0, attempts = 0;
  const activeCalls = new Set(), activeRetries = new Set();
  const codesAndEffects = new Map();
  t.after(() => {
    const at = now(), elapsed = (completed, active) => Math.round(Math.max(completed, ...[...active].map(span => at - span.started)));
    t.diagnostic(JSON.stringify({ busyRefusals: count, codesAndEffects: [...codesAndEffects.values()],
      slowestCallMilliseconds: attempts ? elapsed(slowestCall, activeCalls) : null,
      longestRetryMilliseconds: attempts ? elapsed(longestRetry, activeRetries) : null,
      inFlightCalls: activeCalls.size, inFlightRetries: activeRetries.size }));
  });
  const record = reply => {
    if (reply?.code !== 'WRITER_BUSY' && !(reply?.code === 'BUSY' && reply.reason?.code === 'WRITER_BUSY')) return;
    count++;
    const fields = { code: reply.code, reasonCode: reply.reason?.code ?? null, effect: reply.effect };
    const key = JSON.stringify(fields), row = codesAndEffects.get(key) ?? { ...fields, count: 0 };
    row.count++; codesAndEffects.set(key, row);
  };
  return Object.assign(async (call, request) => {
    const retry = { started: now() }; activeRetries.add(retry);
    try {
      return await retryBusyWriter(async value => {
        const attempt = { started: now() }; activeCalls.add(attempt); attempts++;
        try { return await call(value); }
        finally { slowestCall = Math.max(slowestCall, now() - attempt.started); activeCalls.delete(attempt); }
      }, request, { onBusy: record, now, ...(wait ? { wait } : {}) });
    } finally { longestRetry = Math.max(longestRetry, now() - retry.started); activeRetries.delete(retry); }
  }, { record });
}

/** Retain reply evidence for failed assertions while omitting authored and fabricated text bodies. */
export const writerReplyDiagnostic = reply => JSON.stringify(reply, (key, value) =>
  ['text', 'content', 'personTexts', 'message', 'blocks', 'properties', 'title'].includes(key) ? '[omitted]' : value);

/** Consume the whole stderr pipe; retain at most 4 KiB for a failing test. */
export function drainStdioStderr(transport) {
  let bytes = 0, sample = Buffer.alloc(0);
  transport.stderr?.on('data', chunk => {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (sample.length < 4096) sample = Buffer.concat([sample, buffer.subarray(0, 4096 - sample.length)]);
  });
  return () => ({ bytes, capturedBytes: sample.length, truncated: bytes > sample.length, text: sample.toString('utf8') });
}

const cleanups = new WeakMap();

/** Close live services before removing fixtures; one failure must not skip later steps. */
export function cleanupAfterTest(t, action, phase = 'files') {
  if (!cleanups.has(t)) {
    const steps = { close: [], files: [] };
    cleanups.set(t, steps);
    t.after(async () => {
      const errors = [];
      for (const [phase, actions] of Object.entries(steps)) for (const action of actions) {
        try { await action(); } catch (error) {
          if (phase === 'files') {
            const code = error.code ?? 'UNKNOWN';
            t.diagnostic(`Test fixture clean-up failed (${code}).`);
            errors.push(Object.assign(new Error(`Test fixture clean-up failed (${code}).`), { code }));
          } else errors.push(error);
        }
      }
      if (errors.length) throw new AggregateError(errors, 'Test clean-up failed');
    });
  }
  cleanups.get(t)[phase].push(action);
}

export const methodTools = ['support_discover', 'support_prepare', 'method_read_sek'];
export function methodReply(reply) {
  assert.equal(Object.hasOwn(reply, 'structuredContent'), false);
  assert.equal(reply.content.length, 1);
  assert.equal(reply.content[0].type, 'text');
  const value = JSON.parse(reply.content[0].text);
  assert.ok(value && typeof value === 'object' && !Array.isArray(value));
  return value;
}

// Keep the complete body when neither author-only tail heading is present.
export function expectedBody(source) {
  const frontmatter = /^---\r?\n[\s\S]*?^---(?:\r?\n|$)/m.exec(source);
  assert.equal(frontmatter?.index, 0);
  const body = source.slice(frontmatter[0].length);
  let fence = "";
  for (const match of body.matchAll(/[^\n]*\n|[^\n]+$/g)) {
    const line = match[0].replace(/\r?\n$/, "");
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim())
        fence = "";
    } else if (mark) {
      fence = mark[1];
    } else if (/^ {0,3}##[ \t]+(?:State|Working Log)(?:[ \t]+#+)?[ \t]*$/i.test(line)) {
      return body.slice(0, match.index);
    }
  }
  return body;
}

export async function fixture(prefix = "sekundanten-test-", { production = false } = {}) {
  const root = await realpath(await mkdtemp(join(await fixtureTemporaryParent(), prefix)));
  const bundle = join(root, "bundle");
  await mkdir(bundle);
  const texts = [];
  const declarations = production ? (await import('../dist/component-declarations.js')).componentDeclarationIds : [];
  for (const [id, role, dependencies] of [
    ["foundation", "foundation", []],
    ["entry", "entry", []],
    ["parent", "parent", ["foundation"]],
    ["part", "part", ["parent"]],
    ["blocked", "part", ["parent"]],
    ...declarations.map(id => [id, 'component', ['parent']]),
  ]) {
    const body = `---\nversion: "1.0.0"\nstatus: draft\n${role === 'component' ? 'method: none\n' : ''}---\n\n# ${id}\n\nFabricated ${id} for software tests only.\n\n\`\`\`md\n## State\nKeep this fenced example.\n\`\`\`\n\n## State\nAuthor-only material must not be delivered.\n`;
    await writeFile(join(bundle, `${id}.md`), body);
    texts.push({
      id,
      role,
      path: `${id}.md`,
      version: "1.0.0",
      sourceSha256: hash(body),
      delivery: id === "blocked" ? "blocked" : "ready",
      ...(id === "blocked"
        ? { reason: "Record support is not implemented." }
        : {}),
      dependencies,
      requires: [],
      optionalCapabilities: [],
      stripSections: ["State"],
      ...(['parent', 'part', 'component'].includes(role)
        ? { situation: "Fabricated delivery test only." }
        : {}),
    });
  }
  const manifest = {
    schemaVersion: 1,
    release: "fixture-1",
    purpose: production ? 'learner-support' : 'test-fixture',
    source: "Fabricated test content; not educational methodology.",
    foundation: "foundation",
    entry: "entry",
    surfaces: {
      instructions:
        "Software test fixture. Discover support, then prepare an identifier using the returned release identity.",
      discoverDescription:
        "Discover this release and its available method bundles. No learner content is needed.",
      prepareDescription:
        "Prepare a declared method bundle with its dependencies using an identifier and release identity.",
    },
    texts,
  };
  const path = join(bundle, "manifest.json");
  const save = () => writeFile(path, JSON.stringify(manifest, null, 2) + "\n");
  await save();
  return { root, bundle, path, manifest, save, logs: join(root, "logs") };
}

/** Fabricated bodies exercise declaration filtering without changing authored product files. */
export async function componentFixture() {
  const f = await fixture();
  f.manifest.deliveryPolicy = 'all-declared';
  const sources = new Map();
  for (const [id, method, dependencies] of [
    ['making-content-intelligible', 'none', ['parent']],
    ['examine-a-claim', 'none', ['making-content-intelligible', 'part']],
    ['reviewing-and-reworking-text', 'own', ['examine-a-claim']],
  ]) {
    const source = `---\nversion: "1.0.0"\nkind: component\nstatus: draft\nsummary: Fabricated component summary.\nmethod: ${method}\nsituation: Fabricated situation.\nnot_when: Fabricated exclusion.\nexits: [entry]\n---\n# ${id}\n\nFabricated ${method === 'none' ? 'DECLARATION_BODY' : 'METHOD_BODY'} for ${id}.\n`;
    sources.set(id, source);
    await writeFile(join(f.bundle, `${id}.md`), source);
    f.manifest.texts.push({ ...f.manifest.texts[2], id, role: 'component', path: `${id}.md`,
      sourceSha256: hash(source), dependencies });
  }
  await f.save();
  return { ...f, sources };
}

/** Chosen roots must be inside the home, regardless of the checkout's location. */
export async function chosenRootFixture(t, prefix) {
  return temporaryDirectory(t, `.sek-test-${prefix}-`, homedir());
}

/** Isolated directories are removed even when an assertion fails. */
export async function temporaryDirectory(t, prefix, parent) {
  const path = await realpath(await mkdtemp(join(parent ?? await fixtureTemporaryParent(), prefix)));
  cleanupAfterTest(t, () => rm(path, { recursive: true, force: true }));
  return path;
}

/** Even launches expected to refuse get isolated state, never the person's default. */
export async function serviceEnvironment(t) {
  const path = await realpath(await mkdtemp(join(await fixtureTemporaryParent(), "sek-test-state-")));
  cleanupAfterTest(t, () => rm(path, { recursive: true, force: true }));
  return { ...process.env, SEKUNDANTEN_STATE_DIR: join(path, "state") };
}

/** Diagnostics stay outside the package and are removed after each test. */
export async function checkoutDiagnostics(t, prefix) {
  return temporaryDirectory(t, `${prefix}-`);
}

export async function snapshot(root) {
  const entries = [];
  async function walk(directory, prefix) {
    for (const name of (await readdir(directory)).sort()) {
      const path = join(directory, name), stat = await lstat(path), rel = prefix + name;
      if (stat.isSymbolicLink()) entries.push([rel, "link"]);
      else if (stat.isDirectory()) { entries.push([rel, "folder"]); await walk(path, rel + "/"); }
      else entries.push([rel, (await readFile(path)).toString("base64")]);
    }
  }
  await walk(root, "");
  return entries;
}

/** Live append polling counts only newline-terminated rows; settled reads stay strict. */
export function parseRows(input, { completeLinesOnly = false } = {}) {
  const text = input.toString();
  const lines = completeLinesOnly ? text.split('\n').slice(0, -1) : text.trim().split('\n');
  return lines.map(JSON.parse);
}

export async function rows(path, options) {
  return parseRows(await readFile(path, 'utf8'), options);
}

/** NFD fixtures need both the stored spelling and NFC access, as in the basis vectors. */
export async function keepsNfdName(parent) {
  const name = 'probe-e\u0301', probe = join(parent, name);
  await mkdir(probe);
  try {
    const kept = (await readdir(parent)).includes(name);
    const reached = await Promise.all([stat(probe), stat(join(parent, name.normalize('NFC')))])
      .then(([a, b]) => a.dev === b.dev && a.ino === b.ino, () => false);
    return kept && reached;
  } finally { await rm(probe, { recursive: true }); }
}

/** Only the two declared call-log segments and their otherwise empty parents may differ in a read snapshot. */
export async function snapshotWithoutCallLog(root) {
  let entries = (await snapshot(root)).filter(([path]) => !/(^|\/)_system\/logs\/calls(?:\.1)?\.jsonl$/.test(path));
  for (const suffix of ['_system/logs', '_system']) entries = entries.filter(([path, value]) => value !== 'folder' ||
    !(path === suffix || path.endsWith('/' + suffix)) || entries.some(([child]) => child.startsWith(path + '/')));
  return entries;
}

/** A fabricated external credential for declared box and shell routes. */
export async function credentialEnvironment(t) {
  return fixtureCredential(await temporaryDirectory(t, 'sek-route-credential-'));
}

/** Supplied folders hold per-copy files; the local fallback owns a UUID subfolder too. */
export async function diagnosticFile(parent) {
  const entries = await readdir(parent, { withFileTypes: true });
  const files = entries.filter(entry => entry.isFile() && /^delivery-[a-f0-9-]{36}\.jsonl$/.test(entry.name));
  if (files.length) { assert.equal(files.length, 1, 'Expected one diagnostic file'); return join(parent, files[0].name); }
  const copies = entries.filter(entry => entry.isDirectory() && /^[a-f0-9-]{36}$/.test(entry.name));
  assert.equal(copies.length, 1, 'Expected one launched diagnostics copy');
  return diagnosticFile(join(parent, copies[0].name));
}
