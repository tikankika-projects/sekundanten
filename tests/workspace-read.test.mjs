import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs";
import { link, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { test } from "node:test";
import { WorkspaceRead, workspaceReadAdmitted, workspaceHashLimit, workspaceReadLimit, workspaceReadRef } from "../dist/workspace-read.js";

import { workspaceExtension } from "../dist/workspace-contract.js";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");

test('file revisions bind the complete raw bytes for empty, BOM, binary and ranged reads', async t => {
  const { reader, put } = await fixture(t);
  for (const [name, bytes] of [
    ['empty.txt', Buffer.alloc(0)],
    ['bom.md', Buffer.from('\ufeff# Fabricated\r\n')],
    ['opaque.bin', Buffer.from([0, 0xff, 0x41, 0x42])],
  ]) {
    await put(name, bytes);
    for (const range of [undefined, { offset: 0, length: Math.min(1, bytes.length) }]) {
      const reply = await reader.read({ ref: workspaceReadRef(name), ...(range ? { range } : {}) });
      assert.equal(reply.ok, true);
      assert.equal(reply.revision, hash(bytes));
      assert.equal(reply.revision, reply.sha256);
      assert.match(reply.revision, /^[a-f0-9]{64}$/);
      assert.equal(Object.hasOwn(reply, 'revisionUnavailable'), false);
    }
  }
  await put('bom.md', 'Changed fabricated bytes.');
  assert.equal((await reader.read({ ref: workspaceReadRef('bom.md') })).revision, hash('Changed fabricated bytes.'));
});

test('a revision beyond the hashing bound has an explicit reason and supplied person text', async t => {
  const { reader, put } = await fixture(t, { hashLimit: 3 });
  await put('above.txt', 'four');
  for (const range of [undefined, { offset: 1, length: 1 }]) {
    const reply = await reader.read({ ref: workspaceReadRef('above.txt'), ...(range ? { range } : {}) });
    assert.equal(reply.ok, true);
    assert.equal(reply.revision, null);
    assert.equal(reply.sha256, null);
    assert.equal(reply.revisionUnavailable.reason, 'HASH_LIMIT');
    assert.equal(reply.revisionUnavailable.limitBytes, 3);
    assert.match(reply.revisionUnavailable.personTexts.en, /revision.*read limit/);
    assert.ok(reply.revisionUnavailable.personTexts.sv.length > 0);
    assert.equal(reply.personView.firstSentence, '/revisionUnavailable/personTexts');
  }
  assert.throws(() => new WorkspaceRead('instance', async () => undefined, { hashLimit: workspaceHashLimit + 1 }));
});

test('XML and every opaque read are inert attachments, regardless of suffix', async t => {
  const { reader, put } = await fixture(t);
  for (const name of ['document.xml', 'opaque.bin', 'opaque.unknown', 'opaque']) {
    await put(name, '<fabricated/>');
    const reply = await reader.read({ ref: workspaceReadRef(name) });
    assert.equal(reply.ok, true); assert.equal(reply.disposition, 'attachment'); assert.equal(reply.inert, true);
    assert.equal(reply.mediaType, name.endsWith('.xml') ? 'text/plain' : 'application/octet-stream');
  }
});
const ref = workspaceReadRef;
const workspace = { ref: "workspace:fabricated-read-proof" };
async function fixture(t, options = {}) {
  const parent = await mkdtemp(join(await realpath(tmpdir()), "sek-read-proof-"));
  const root = join(parent, "workspace"), outside = join(parent, "outside");
  await mkdir(root); await mkdir(outside);
  for (const folder of ["kurser", "mallar", "portfolio", "Eget material"]) await mkdir(join(root, folder));
  t.after(() => rm(parent, { recursive: true, force: true }));
  let bound = { path: root, ref: workspace.ref };
  return { root, outside, reader: new WorkspaceRead("instance:fabricated-read-proof", async () => bound, options),
    bind: value => { bound = value; }, put: (path, bytes) => writeFile(join(root, path), bytes) };
}
async function pages(reader, args = {}) {
  const result = []; let cursor;
  do {
    const reply = await reader.tree({ ...args, ...(cursor ? { cursor } : {}) });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    result.push(reply); cursor = reply.nextCursor;
    assert.ok(result.length < 100);
  } while (cursor);
  return result;
}
function refusal(reply, code) {
  assert.equal(reply.ok, false);
  assert.equal(reply.code, code);
  assert.equal(reply.effect, "none");
  assert.equal(reply.instance, "instance:fabricated-read-proof");
  assert.equal(reply.contractVersion, workspaceExtension);
  assert.ok(reply.message.length > 0);
  assert.equal(Object.hasOwn(reply, "path"), false);
  assert.equal(Object.hasOwn(reply, "name"), false);
}

test('empty text belongs only to a wholly observed empty folder, never a continuation page', async t => {
  const { reader, root, put } = await fixture(t);
  const args = { under: ref('portfolio'), limit: 1 };
  const empty = await reader.tree(args);
  assert.deepEqual(empty.emptyText, { sv: 'Mappen är tom.', en: 'This folder is empty.' });
  await put('portfolio/a.txt', 'Fabricated first entry.');
  await put('portfolio/b.txt', 'Fabricated last entry.');
  const first = await reader.tree(args);
  assert.ok(first.nextCursor); assert.equal(Object.hasOwn(first, 'emptyText'), false);
  await rm(join(root, 'portfolio/b.txt'));
  const tail = await reader.tree({ ...args, cursor: first.nextCursor });
  assert.deepEqual(tail.entries, []); assert.equal(tail.nextCursor, null); assert.equal(tail.withheld, 0);
  assert.equal(Object.hasOwn(tail, 'emptyText'), false);
  await rm(join(root, 'portfolio/a.txt'));
  await put('portfolio/.sekundanten.json', 'Fabricated withheld entry.');
  const partial = await reader.tree(args);
  assert.deepEqual(partial.entries, []); assert.equal(partial.withheld, 1);
  assert.equal(Object.hasOwn(partial, 'emptyText'), false);
  await rm(join(root, 'portfolio'), { recursive: true });
  const missing = await reader.tree(args);
  refusal(missing, 'NOT_FOUND'); assert.equal(Object.hasOwn(missing, 'emptyText'), false);
});

test("read surface lists ordinary root entries and descendants in code-point folder preorder", async t => {
  const { reader, root, put } = await fixture(t);
  await mkdir(join(root, "portfolio", "b-folder"));
  await mkdir(join(root, "portfolio", "a-folder"));
  await put("portfolio/a-folder/z.txt", "first subtree\n");
  await put("portfolio/b-folder/a.txt", "second subtree\n");
  await put("portfolio/\ue000.txt", "private-use code point\n");
  await put("portfolio/😀.txt", "supplementary code point\n");
  await put("ordinary-root.txt", "An ordinary file.\r\n");
  const reply = await reader.tree({ depth: 8 });
  assert.equal(reply.ok, true);
  assert.deepEqual(reply.workspace, workspace);
  assert.equal(reply.scope, "scope:workspace");
  assert.equal(reply.under, null);
  assert.deepEqual(reply.entries.map(entry => entry.path), ["Eget material", "kurser", "mallar", "portfolio", "portfolio/a-folder",
    "portfolio/a-folder/z.txt", "portfolio/b-folder", "portfolio/b-folder/a.txt", "portfolio/\ue000.txt", "portfolio/😀.txt", "ordinary-root.txt"]);
  const entry = reply.entries.at(-1), stat = await lstat(join(root, entry.path));
  assert.deepEqual(entry, { ref: ref("ordinary-root.txt"), kind: "file", name: "ordinary-root.txt", path: "ordinary-root.txt",
    revision: null, modifiedAt: stat.mtime.toISOString(), size: stat.size, sha256: hash(await readFile(join(root, entry.path))) });
  assert.deepEqual(Object.keys(reply.entries[0]).sort(), ["kind", "modifiedAt", "name", "path", "ref", "revision"]);
  assert.equal(JSON.stringify(reply).includes(root), false);
  for (const entry of reply.entries) {
    const read = await reader.read({ ref: entry.ref });
    if (entry.kind === "folder") refusal(read, "NOT_A_FILE"); else assert.equal(read.ok, true);
  }
});

test("one admission hides service internals, links and multiply linked files from every page and read", { skip: process.platform === 'win32' }, async t => {
  const { reader, root, outside, put } = await fixture(t);
  await put(".sekundanten.json", "Fabricated marker.");
  await put(".init-workspace-reservation.json", "Fabricated reservation.");
  await mkdir(join(root, "_system")); await put("_system/internal.txt", "Fabricated private data.");
  await mkdir(join(root, "portfolio", ".journal")); await put("portfolio/.journal/operation.json", "{}");
  await put("portfolio/.sekundanten.json", "Fabricated nested marker.");
  await writeFile(join(outside, "secret.txt"), "Fabricated outside content.");
  await symlink(outside, join(root, "portfolio", "linked-folder"));
  await symlink(join(outside, "secret.txt"), join(root, "linked-file.txt"));
  await link(join(outside, "secret.txt"), join(root, "portfolio", "hard-linked.txt"));
  const result = await pages(reader, { depth: 8, limit: 2 });
  assert.ok(result.length > 1);
  for (const page of result.slice(0, -1)) assert.equal(page.withheld, 0);
  assert.equal(result.at(-1).withheld, 8);
  const all = result.flatMap(page => page.entries).map(entry => entry.path);
  assert.deepEqual(all, ["Eget material", "kurser", "mallar", "portfolio"]);
  for (const path of [".sekundanten.json", ".init-workspace-reservation.json", "_system", "_system/internal.txt",
    "portfolio/.journal", "portfolio/.journal/operation.json", "portfolio/.sekundanten.json", "portfolio/linked-folder/secret.txt", "linked-file.txt", "portfolio/hard-linked.txt"]) {
    const reply = await reader.read({ ref: ref(path) });
    refusal(reply, "NOT_FOUND");
    assert.equal(JSON.stringify(reply).includes(path), false);
  }
  refusal(await reader.tree({ under: ref("portfolio/.journal") }), "NOT_FOUND");
});

test('pupil-related names and nested metadata remain readable beside internal service folders', async t => {
  const { reader, root, put } = await fixture(t);
  await mkdir(join(root, 'portfolio', 'pupil-records'));
  await mkdir(join(root, 'portfolio', '_system'));
  const content = '{"pupil":{"notes":{"assessment":"Fabricated example only"}}}';
  await put('portfolio/pupil-records/assessment.json', content);
  await put('portfolio/_system/private.json', '{"internal":true}');
  const listed = await pages(reader, { under: ref('portfolio'), depth: 8, limit: 1 });
  assert.deepEqual(listed.flatMap(page => page.entries).map(entry => entry.path),
    ['portfolio/pupil-records', 'portfolio/pupil-records/assessment.json']);
  assert.equal((await reader.read({ ref: ref('portfolio/pupil-records/assessment.json') })).content, content);
  refusal(await reader.read({ ref: ref('portfolio/_system/private.json') }), 'NOT_FOUND');
});

test("tree scope, under and depth accept only the declared scope and admitted folders", async t => {
  const { reader, root, put } = await fixture(t);
  await mkdir(join(root, "portfolio", "nested"));
  await put("portfolio/nested/item.txt", "item"); await put("portfolio/a.txt", "a");
  assert.deepEqual((await reader.tree({ under: ref("portfolio"), depth: 1 })).entries.map(entry => entry.path), ["portfolio/nested", "portfolio/a.txt"]);
  assert.deepEqual((await reader.tree({ under: "scope:workspace" })).entries.map(entry => entry.path), ["Eget material", "kurser", "mallar", "portfolio"]);
  refusal(await reader.tree({ under: ref("portfolio/a.txt") }), "NOT_A_FOLDER");
  refusal(await reader.tree({ under: ref("missing") }), "NOT_FOUND");
  refusal(await reader.tree({ scope: "scope:undeclared" }), "NOT_FOUND");
  refusal(await reader.read({ ref: "scope:workspace" }), "NOT_A_FILE");
});

test("refs are opaque canonical UTF-8 base64url and path-shaped input is refused without echoes", async t => {
  const { reader, root, put } = await fixture(t);
  await put("portfolio/text.txt", "text");
  assert.equal(ref("portfolio/text.txt"), "sek-entry:cG9ydGZvbGlvL3RleHQudHh0");
  assert.equal((await reader.read({ ref: ref("portfolio/text.txt") })).ok, true);
  for (const value of [join(root, "portfolio/text.txt"), "/portfolio/text.txt", "portfolio/text.txt", "../text.txt", "C:\\text.txt", "sek-entry:!",
    "sek-entry:" + Buffer.from("portfolio/../text.txt").toString("base64url"), "sek-entry:" + Buffer.from([0xff]).toString("base64url")]) {
    const reply = await reader.read({ ref: value });
    refusal(reply, "INVALID_INPUT");
    assert.equal(reply.message.includes(value), false);
    assert.equal(JSON.stringify(reply).includes(root), false);
  }
  refusal(await reader.read({ ref: ref("portfolio/missing.txt") }), "NOT_FOUND");
});

test("schema refusals and range refusals are distinct and carry no caller values", async t => {
  const { reader, put } = await fixture(t);
  await put("text.txt", "text");
  for (const input of [null, [], { path: "fabricated-path" }, { depth: 0 }, { depth: 9 }, { depth: 1.5 }, { limit: 0 }, { limit: 501 }, { cursor: "" }, { extra: "fabricated-value" }]) {
    refusal(await reader.tree(input), "INVALID_INPUT");
  }
  for (const input of [null, [], {}, { ref: 1 }, { ref: ref("text.txt"), extra: "fabricated-value" }]) refusal(await reader.read(input), "INVALID_INPUT");
  for (const range of [null, {}, { offset: -1, length: 1 }, { offset: 0, length: -1 }, { offset: 0.5, length: 1 }, { offset: 0, length: workspaceReadLimit + 1 }, { offset: 4, length: 1 }]) {
    refusal(await reader.read({ ref: ref("text.txt"), range }), "BAD_RANGE");
  }
  assert.equal((await reader.read({ ref: ref("text.txt"), range: { offset: 4, length: 0 } })).content, "");
});

test("UTF-8 text preserves line endings, strips the BOM with evidence, and binary or invalid UTF-8 stays base64", async t => {
  const { reader, put } = await fixture(t);
  const text = Buffer.from("\ufeffFabricated text.\r\nÅäö\n", "utf8");
  await put("portfolio/text.md", text); await put("data.json", "{}\r\n"); await put("data.yaml", "item: value\n");
  await put("empty.txt", ""); await put("invalid.txt", Buffer.from([0xff, 0xfe, 0x41])); await put("binary.bin", Buffer.from("Valid UTF-8 bytes"));
  const reply = await reader.read({ ref: ref("portfolio/text.md") });
  assert.equal(reply.encoding, "utf-8"); assert.equal(reply.bom, true); assert.equal(reply.content, "Fabricated text.\r\nÅäö\n");
  assert.equal(reply.sha256, hash(text)); assert.equal(reply.size, text.length); assert.equal(reply.range, null);
  for (const path of ["data.json", "data.yaml", "empty.txt"]) { const answer = await reader.read({ ref: ref(path) }); assert.equal(answer.encoding, "utf-8"); assert.equal(answer.bom, false); }
  for (const path of ["invalid.txt", "binary.bin"]) { const answer = await reader.read({ ref: ref(path) }); assert.equal(answer.encoding, "base64"); assert.equal(Object.hasOwn(answer, "bom"), false); }
  await put("split.txt", "å");
  const split = await reader.read({ ref: ref("split.txt"), range: { offset: 1, length: 1 } });
  assert.equal(split.encoding, "base64"); assert.equal(split.content, Buffer.from("å").subarray(1).toString("base64"));
});

test("whole and ranged reads have the exact 1 MiB bound and byte offsets", async t => {
  const { reader, put } = await fixture(t);
  const bytes = Buffer.alloc(workspaceReadLimit + 1, 65); bytes[bytes.length - 1] = 66;
  await put("large.txt", bytes); await put("exact.txt", bytes.subarray(0, workspaceReadLimit));
  assert.equal((await reader.read({ ref: ref("exact.txt") })).size, workspaceReadLimit);
  const large = await reader.read({ ref: ref("large.txt") }); refusal(large, "TOO_LARGE"); assert.equal(large.size, bytes.length);
  const first = await reader.read({ ref: ref("large.txt"), range: { offset: 0, length: workspaceReadLimit } });
  assert.equal(first.ok, true); assert.equal(first.content.length, workspaceReadLimit); assert.equal(first.sha256, hash(bytes));
  assert.deepEqual(first.range, { offset: 0, length: workspaceReadLimit });
  const last = await reader.read({ ref: ref("large.txt"), range: { offset: workspaceReadLimit, length: 1 } });
  assert.equal(last.content, "B"); assert.equal(last.size, bytes.length);
  refusal(await reader.read({ ref: ref("large.txt"), range: { offset: bytes.length + 1, length: 0 } }), "BAD_RANGE");
});

test("declared hash limit is applied to listings, whole reads and ranged reads", async t => {
  const { reader, put } = await fixture(t, { hashLimit: 3 });
  await put("above.txt", "four"); await put("below.txt", "two");
  assert.equal(reader.hashLimit, 3); assert.equal(workspaceHashLimit, 16 * workspaceReadLimit);
  const listed = (await reader.tree({})).entries;
  assert.equal(listed.find(entry => entry.path === "above.txt").sha256, null);
  assert.equal(listed.find(entry => entry.path === "below.txt").sha256, hash("two"));
  assert.equal((await reader.read({ ref: ref("above.txt") })).sha256, null);
  assert.equal((await reader.read({ ref: ref("above.txt"), range: { offset: 0, length: 1 } })).sha256, null);
  assert.throws(() => new WorkspaceRead("instance", async () => undefined, { hashLimit: -1 }));
});

test("key-based paging survives removal of the previous entry and rejects foreign or changed cursors", async t => {
  const { reader, root, put } = await fixture(t);
  for (const name of ["a.txt", "b.txt", "c.txt", "d.txt", "e.txt"]) await put(`portfolio/${name}`, name);
  const args = { under: ref("portfolio"), limit: 2 }, first = await reader.tree(args);
  assert.deepEqual(first.entries.map(entry => entry.name), ["a.txt", "b.txt"]);
  await rm(join(root, "portfolio", "a.txt")); await rm(join(root, "portfolio", "b.txt"));
  const second = await reader.tree({ ...args, cursor: first.nextCursor });
  assert.deepEqual(second.entries.map(entry => entry.name), ["c.txt", "d.txt"]);
  const third = await reader.tree({ ...args, cursor: second.nextCursor });
  assert.deepEqual(third.entries.map(entry => entry.name), ["e.txt"]); assert.equal(third.nextCursor, null);
  for (const changed of [{ limit: 3 }, { depth: 2 }, { under: ref("kurser") }]) refusal(await reader.tree({ ...args, cursor: first.nextCursor, ...changed }), "BAD_CURSOR");
  refusal(await reader.tree({ ...args, cursor: "fabricated-foreign-cursor" }), "BAD_CURSOR");
  const altered = Buffer.from(first.nextCursor, 'base64url');
  altered[0] ^= 1;
  refusal(await reader.tree({ ...args, cursor: altered.toString('base64url') }), 'BAD_CURSOR');
  const foreign = new WorkspaceRead("instance:other", async () => ({ path: root, ref: workspace.ref }));
  assert.equal((await foreign.tree({ ...args, cursor: first.nextCursor })).code, "BAD_CURSOR");
});

test("NFC names and refs read the bytes stored under decomposed filesystem names", async t => {
  const { reader, put } = await fixture(t);
  await put("portfolio/ra\u0308kna.txt", "Fabricated NFC proof.");
  const entry = (await reader.tree({ under: ref("portfolio") })).entries[0];
  assert.equal(entry.name, "räkna.txt"); assert.equal(entry.path, "portfolio/räkna.txt");
  assert.equal(entry.ref, ref("portfolio/räkna.txt"));
  assert.equal((await reader.read({ ref: entry.ref })).content, "Fabricated NFC proof.");
});

test("unbound or replaced roots never serve a previous binding", async t => {
  const { reader, root, bind, put } = await fixture(t);
  await put("text.txt", "Original bytes.");
  assert.equal((await reader.read({ ref: ref("text.txt") })).ok, true);
  await rename(root, `${root}-old`); await mkdir(root); await writeFile(join(root, "text.txt"), "Replacement bytes.");
  refusal(await reader.read({ ref: ref("text.txt") }), "NOT_FOUND");
  refusal(await reader.tree({}), "NOT_FOUND");
  bind(undefined);
  const unbound = await reader.tree({}); refusal(unbound, "NOT_FOUND"); assert.equal(Object.hasOwn(unbound, "workspace"), false);
});

test("a directory swapped to a link during enumeration is refused before names can escape", { concurrency: false, skip: process.platform === 'win32' }, async t => {
  const { reader, root, outside } = await fixture(t);
  await writeFile(join(outside, "fabricated-secret-name.txt"), "Fabricated secret bytes.");
  const target = join(root, "portfolio"), original = fs.promises.readdir;
  let swapped = false;
  fs.promises.readdir = async function(path, options) {
    if (path === target && !swapped) { swapped = true; await rename(target, `${target}-original`); await symlink(outside, target); }
    return original.call(this, path, options);
  };
  syncBuiltinESMExports();
  try {
    const reply = await reader.tree({ under: ref("portfolio"), depth: 8 });
    refusal(reply, "NOT_FOUND");
    assert.equal(JSON.stringify(reply).includes("fabricated-secret-name"), false);
    assert.equal(JSON.stringify(reply).includes(outside), false);
  } finally { fs.promises.readdir = original; syncBuiltinESMExports(); }
});

test("directory and file symlinks are never followed, including a symlink as the bound root", { skip: process.platform === 'win32' }, async t => {
  const { reader, root, outside } = await fixture(t);
  await writeFile(join(outside, "secret.txt"), "Fabricated outside text.");
  await symlink(outside, join(root, "portfolio", "link"));
  refusal(await reader.read({ ref: ref("portfolio/link/secret.txt") }), "NOT_FOUND");
  const linkedRoot = join(root, "linked-root"); await symlink(outside, linkedRoot);
  const linked = new WorkspaceRead("instance:fabricated-read-proof", async () => ({ path: linkedRoot, ref: workspace.ref }));
  refusal(await linked.tree({}), "NOT_FOUND");
  if (process.platform !== 'win32') assert.ok(constants.O_NOFOLLOW);
});

test("an unenumerable child is withheld at every depth without hiding readable siblings", { concurrency: false }, async t => {
  const { reader, root, put } = await fixture(t);
  const blocked = join(root, 'portfolio', 'blocked');
  await mkdir(blocked);
  await put('portfolio/blocked/note.md', 'Fabricated withheld text.');
  await put('portfolio/readable.md', 'Fabricated readable text.');
  const original = fs.promises.readdir;
  fs.promises.readdir = async function(path, options) {
    if (path === blocked) throw Object.assign(new Error('Fabricated enumeration refusal.'), { code: 'EACCES' });
    return original.call(this, path, options);
  };
  syncBuiltinESMExports();
  try {
    for (const depth of [1, 2, 8]) {
      const listed = await reader.tree({ under: ref('portfolio'), depth });
      assert.equal(listed.ok, true);
      assert.deepEqual(listed.entries.map(entry => entry.path), ['portfolio/readable.md']);
      assert.equal(listed.withheld, 1);
      assert.equal((await reader.read({ ref: listed.entries[0].ref })).ok, true);
    }
    const recursive = await reader.tree({ depth: 8 });
    assert.equal(recursive.ok, true);
    assert.ok(recursive.entries.some(entry => entry.path === 'portfolio/readable.md'));
    assert.equal(recursive.entries.some(entry => entry.path.startsWith('portfolio/blocked')), false);
    assert.equal(recursive.withheld, 1);
    refusal(await reader.tree({ under: ref('portfolio/blocked') }), 'NOT_FOUND');
    refusal(await reader.read({ ref: ref('portfolio/blocked') }), 'NOT_FOUND');
    refusal(await reader.read({ ref: ref('portfolio/blocked/note.md') }), 'NOT_FOUND');
  } finally { fs.promises.readdir = original; syncBuiltinESMExports(); }
});

test('small pages enumerate each needed directory once and hash only returned files', { concurrency: false }, async t => {
  const { reader, root, put } = await fixture(t);
  for (let index = 0; index < 100; index++) await put(`portfolio/${String(index).padStart(3, '0')}.txt`, 'Fabricated page bytes.');
  const originalNames = fs.promises.readdir, originalOpen = fs.promises.open, originalStat = fs.promises.lstat;
  // Windows also opens metadata-only identity handles; count content reads to bound hashing work.
  let enumerations = 0, reads = 0, stats = 0, bytes = 0;
  fs.promises.readdir = async function(...args) { enumerations++; return originalNames.apply(this, args); };
  fs.promises.lstat = async function(...args) {
    // Repeated ancestor identity guards vary with platform and folder depth.
    // Bound the per-entry work so a one-file page cannot inspect all 100 files.
    if (String(args[0]).startsWith(join(root, 'portfolio') + sep)) stats++;
    return originalStat.apply(this, args);
  };
  fs.promises.open = async function(...args) {
    const handle = await originalOpen.apply(this, args), read = handle.read;
    handle.read = async function(...args) { reads++; const result = await read.apply(this, args); bytes += result.bytesRead; return result; };
    return handle;
  };
  syncBuiltinESMExports();
  try {
    const args = { under: ref('portfolio'), limit: 1 };
    const first = await reader.tree(args);
    assert.equal(first.ok, true);
    assert.deepEqual(first.entries.map(entry => entry.path), ['portfolio/000.txt']);
    assert.equal(reads, 1);
    assert.equal(bytes, Buffer.byteLength('Fabricated page bytes.'));
    assert.ok(enumerations <= 3, `First page enumerations: ${enumerations}`);
    assert.ok(stats < 40, `First page stats: ${stats}`);
    enumerations = reads = stats = bytes = 0;
    const second = await reader.tree({ ...args, cursor: first.nextCursor });
    assert.deepEqual(second.entries.map(entry => entry.path), ['portfolio/001.txt']);
    assert.equal(reads, 1);
    assert.equal(bytes, Buffer.byteLength('Fabricated page bytes.'));
    assert.ok(enumerations <= 3, `Second page enumerations: ${enumerations}`);
    assert.ok(stats < 40, `Second page stats: ${stats}`);
    await mkdir(join(root, 'portfolio/a-folder'));
    await mkdir(join(root, 'portfolio/z-folder'));
    await put('portfolio/z-folder/later.txt', 'Fabricated later subtree.');
    enumerations = reads = stats = bytes = 0;
    const recursive = await reader.tree({ ...args, depth: 8 });
    assert.deepEqual(recursive.entries.map(entry => entry.path), ['portfolio/a-folder']);
    assert.equal(reads, 0);
    assert.ok(enumerations <= 3, `Recursive page enumerations: ${enumerations}`);
    assert.ok(stats < 40, `Recursive page stats: ${stats}`);
  } finally {
    fs.promises.readdir = originalNames; fs.promises.open = originalOpen; fs.promises.lstat = originalStat;
    syncBuiltinESMExports();
  }
});

for (const platform of ['darwin', 'linux', 'win32']) test(`service temporaries are withheld at every depth on ${platform}`, async t => {
  const { reader, root, put } = await fixture(t);
  const temporary = ['.pending-11111111-1111-4111-8111-111111111111', '.replacement-11111111-1111-4111-8111-111111111111', '.p-' + 'a'.repeat(22) + '-' + 'b'.repeat(22)];
  for (const name of temporary) for (const prefix of ['', 'portfolio/']) {
    const path = prefix + name;
    assert.equal(workspaceReadAdmitted(path, platform), false);
    await put(path, 'Fabricated temporary');
    refusal(await reader.read({ ref: ref(path) }), 'NOT_FOUND');
  }
  for (const name of ['.notes', '.gitignore']) {
    assert.equal(workspaceReadAdmitted(name, platform), true);
    await put(name, 'Fabricated ordinary file');
    assert.equal((await reader.read({ ref: ref(name) })).ok, true);
  }
  const entries = (await reader.tree({ depth: 8 })).entries;
  assert.equal(entries.some(entry => temporary.some(name => entry.path.includes(name))), false);
  for (const name of ['.notes', '.gitignore']) assert.ok(entries.some(entry => entry.path === name));
});

test('unbound plain paths explain the absent study folder after schema and range validation', async t => {
  const { reader, bind } = await fixture(t);
  bind(undefined);
  for (const ref of ['portfolio/text.txt', '/fabricated/path', 'scope:workspace']) {
    const reply = await reader.read({ ref });
    refusal(reply, 'NOT_FOUND');
    assert.equal(reply.message, 'Ingen studiemapp är ansluten.');
    assert.equal(reply.personTexts.en, 'No study folder is connected.');
  }
  refusal(await reader.read({ ref: 'plain', range: { offset: -1, length: 1 } }), 'BAD_RANGE');
  refusal(await reader.read({ ref: 3 }), 'INVALID_INPUT');
});
