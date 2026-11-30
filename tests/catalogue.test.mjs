import assert from "node:assert/strict";
import { test } from "node:test";
import { rm, writeFile, symlink, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { componentFixture, expectedBody, fixture, hash } from "./helpers.mjs";
import { loadCatalogue } from "../dist/catalogue.js";
import { componentDeclarationIds } from '../dist/component-declarations.js';

test('the frozen declaration list matches production sources in development and has explicit public-tree coverage', async t => {
  const { parse } = await import('yaml');
  const releases = [];
  for (const name of await readdir('.')) {
    if (!name.endsWith('-release.json')) continue;
    const value = JSON.parse(await readFile(name, 'utf8'));
    if (value.schemaVersion === 1 && Array.isArray(value.allow)) releases.push(value);
  }
  assert.ok(releases.length <= 1);
  const manifest = JSON.parse(await readFile('method-manifest.json', 'utf8'));
  const components = manifest.texts.filter(text => text.role === 'component');
  assert.equal(Object.isFrozen(componentDeclarationIds), true);
  assert.equal(componentDeclarationIds.length, 12);
  assert.equal(new Set(componentDeclarationIds).size, 12);
  for (const id of componentDeclarationIds) assert.ok(components.some(text => text.id === id), id);
  assert.equal(componentDeclarationIds.includes('reviewing-and-reworking-text'), false);
  const authored = await Promise.all(components.map(async text => {
    const source = await readFile(text.path, 'utf8');
    return { id: text.id, header: parse(/^---\r?\n([\s\S]*?)\r?\n---/.exec(source)[1]) };
  }));
  if (releases.length) {
    assert.deepEqual([...componentDeclarationIds].sort(), authored.filter(text => text.header.method === 'none').map(text => text.id).sort());
    assert.equal(authored.find(text => text.id === 'reviewing-and-reworking-text').header.method, 'own');
    t.diagnostic('Development tree: declaration list checked against authored method fields.');
  } else {
    for (const text of authored) assert.equal(Object.hasOwn(text.header, 'method'), false, text.id);
    t.diagnostic('Public tree: all twelve declaration roles checked; method is absent from all thirteen component headers.');
  }
});

for (const change of ['missing', 'wrong role']) test(`production refuses a ${change} declaration list member before serving`, async t => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const manifest = JSON.parse(await readFile('method-manifest.json', 'utf8'));
  if (change === 'missing') manifest.texts = manifest.texts.filter(text => text.id !== componentDeclarationIds[0]);
  else manifest.texts.find(text => text.id === componentDeclarationIds[0]).role = 'part';
  await writeFile(f.path, JSON.stringify(manifest));
  await assert.rejects(loadCatalogue(f.path), error => error.code === 'INVALID_MANIFEST'
    && error.message === `The listed component declaration ${componentDeclarationIds[0]} is missing or does not have the component role.`);
});

test('component declarations emit their method closure transitively while an owned method keeps its body', async t => {
  const f = await componentFixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const catalogue = await loadCatalogue(f.path);
  for (const [id, ids] of [
    ['making-content-intelligible', ['foundation', 'parent']],
    ['examine-a-claim', ['foundation', 'parent', 'part']],
    ['reviewing-and-reworking-text', ['foundation', 'parent', 'part', 'reviewing-and-reworking-text']],
  ]) {
    for (const operation of ['prepare', 'read']) {
      const reply = catalogue[operation](id, catalogue.releaseIdentity);
      const emitted = operation === 'read' && id === 'reviewing-and-reworking-text' ? [id] : ids;
      assert.deepEqual(reply.texts.map(text => text.id), emitted, `${operation}/${id}`);
      assert.equal(reply.totalBytes, reply.texts.reduce((bytes, text) => bytes + text.bytes, 0));
      for (const text of reply.texts) {
        const source = f.sources.get(text.id) ?? await readFile(join(f.bundle, `${text.id}.md`), 'utf8');
        assert.equal(text.body, expectedBody(source));
        assert.equal(text.sourceSha256, hash(source));
        assert.equal(text.sha256, hash(expectedBody(source)));
        assert.equal(text.bytes, Buffer.byteLength(expectedBody(source)));
        assert.doesNotMatch(text.body, /DECLARATION_BODY/);
      }
      if (operation === 'read') assert.deepEqual(reply.relatedIds,
        [...f.manifest.texts.find(text => text.id === id).dependencies, 'entry']);
    }
  }
});

test('filtered component sources still undergo hash and dependency validation', async t => {
  const f = await componentFixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const entry = f.manifest.texts.find(text => text.id === 'making-content-intelligible');
  const original = entry.sourceSha256;
  entry.sourceSha256 = '0'.repeat(64); await f.save();
  await assert.rejects(loadCatalogue(f.path), error => error.code === 'CONTENT_MISMATCH');
  entry.sourceSha256 = original; entry.dependencies = ['examine-a-claim']; await f.save();
  await assert.rejects(loadCatalogue(f.path), error => error.code === 'INVALID_DEPENDENCY');
});

test('filtering a declaration body does not make an unavailable method closure available', async t => {
  const f = await componentFixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  delete f.manifest.deliveryPolicy;
  f.manifest.texts.find(text => text.id === 'making-content-intelligible').requires = ['unavailable.operation'];
  await f.save();
  const catalogue = await loadCatalogue(f.path);
  assert.equal(catalogue.discover().available.some(text => text.id === 'making-content-intelligible'), false);
  for (const operation of ['prepare', 'read']) assert.throws(
    () => catalogue[operation]('making-content-intelligible', catalogue.releaseIdentity), error => error.code === 'METHOD_UNAVAILABLE');
});

test('experiment profiles do not apply the production declaration list', async t => {
  const f = await componentFixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  f.manifest.purpose = 'experiment';
  f.manifest.experimentProfile = 'reviewing-and-reworking-text';
  delete f.manifest.entry;
  f.manifest.initial = 'making-content-intelligible';
  f.manifest.capabilityDeclaration = 'Fabricated experiment only.';
  f.manifest.texts.find(text => text.id === f.manifest.initial).role = 'part';
  await f.save();
  const catalogue = await loadCatalogue(f.path, 'reviewing-and-reworking-text');
  assert.deepEqual(catalogue.prepare(f.manifest.initial, catalogue.releaseIdentity).texts.map(text => text.id),
    ['foundation', 'parent', 'making-content-intelligible']);
  assert.deepEqual(catalogue.read(f.manifest.initial, catalogue.releaseIdentity).texts.map(text => text.id),
    ['making-content-intelligible']);
});

test("returns a complete versioned bundle, strips author sections and keeps fenced examples", async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const c = await loadCatalogue(f.path);
  const d = c.discover();
  assert.equal(d.purpose, "test-fixture");
  assert.deepEqual(
    d.available.map((x) => x.id),
    ["parent", "part"],
  );
  assert.deepEqual(
    d.texts.map((x) => x.id),
    ["foundation", "entry"],
  );
  assert.deepEqual(d.capabilities, ["method.discover", "method.prepare"]);
  const b = c.prepare("part", d.releaseIdentity);
  assert.deepEqual(
    b.texts.map((x) => x.id),
    ["foundation", "parent", "part"],
  );
  for (const text of b.texts) {
    assert.match(text.body, /Keep this fenced example/);
    assert.doesNotMatch(text.body, /Author-only|version:/);
    assert.equal(text.sha256, hash(text.body));
    assert.equal(text.bytes, Buffer.byteLength(text.body));
    assert.equal(text.version, "1.0.0");
  }
  assert.equal(
    b.totalBytes,
    b.texts.reduce((n, x) => n + x.bytes, 0),
  );
  await writeFile(join(f.bundle, "part.md"), "Changed after start");
  assert.deepEqual(
    c.prepare("part", d.releaseIdentity),
    b,
    "running catalogue is a snapshot",
  );
});

test("blocked, unknown and stale requests return no partial body and do not echo input", async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const c = await loadCatalogue(f.path);
  for (const [id, revision, code] of [
    ["blocked", c.releaseIdentity, "METHOD_UNAVAILABLE"],
    ["private-content", c.releaseIdentity, "UNKNOWN_METHOD"],
    ["part", "old-release", "RELEASE_MISMATCH"],
  ])
    assert.throws(
      () => c.prepare(id, revision),
      (e) => e.code === code && !e.message.includes(id),
    );
});

for (const [name, change, code] of [
  [
    "hash mismatch",
    (f) => {
      f.manifest.texts[3].sourceSha256 = "0".repeat(64);
    },
    "CONTENT_MISMATCH",
  ],
  [
    "null delivery without the explicit policy",
    (f) => { f.manifest.texts[3].delivery = null; },
    "INVALID_MANIFEST",
  ],
  [
    "duplicate identifier",
    (f) => {
      f.manifest.texts.push(f.manifest.texts[0]);
    },
    "INVALID_MANIFEST",
  ],
  [
    "missing dependency",
    (f) => {
      f.manifest.texts[3].dependencies = ["absent"];
    },
    "INVALID_DEPENDENCY",
  ],
  [
    "dependency cycle",
    (f) => {
      f.manifest.texts[2].dependencies = ["part"];
    },
    "INVALID_DEPENDENCY",
  ],
  [
    "blocked foundation",
    (f) => {
      f.manifest.texts[0].delivery = "blocked";
      f.manifest.texts[0].reason = "Not ready";
    },
    "BUNDLE_NOT_READY",
  ],
  [
    "path escape",
    (f) => {
      f.manifest.texts[3].path = "../secret.md";
    },
    "INVALID_MANIFEST",
  ],
  [
    "missing foundation dependency",
    (f) => {
      f.manifest.texts[2].dependencies = [];
    },
    "INVALID_DEPENDENCY",
  ],
  [
    "part without parent",
    (f) => {
      f.manifest.texts[3].dependencies = ["foundation"];
    },
    "INVALID_DEPENDENCY",
  ],
  [
    "foundation with prerequisites",
    (f) => {
      f.manifest.texts[0].dependencies = ["entry"];
    },
    "INVALID_DEPENDENCY",
  ],
])
  test(`fails before serving for ${name}`, async (t) => {
    const f = await fixture();
    t.after(() => rm(f.root, { recursive: true, force: true }));
    change(f);
    await f.save();
    await assert.rejects(loadCatalogue(f.path), (e) => e.code === code);
  });

test("preserves the authored body bytes, including CRLF and spacing", async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  f.manifest.texts[3].stripSections = ["State", "Working Log"];
  for (const tail of ["", "## State\r\nPrivate author note\r\n", "  ## wOrKiNg LoG ###\r\nPrivate author note\r\n"]) {
    const body = "\r\n# Exact text  \r\n\r\n````md\r\n## State\r\n```\r\n## Working Log\r\n````\r\n~~~\r\n## State\r\n~~~\r\nInline ## State stays.\r\nNo reflow: å" + (tail ? "\r\n\r\n" : "");
    const source = '---\r\nversion: "1.0.0"\r\n---\r\n' + body + tail;
    assert.equal(expectedBody(source), body);
    await writeFile(join(f.bundle, "part.md"), source);
    f.manifest.texts[3].sourceSha256 = hash(source);
    await f.save();
    const c = await loadCatalogue(f.path);
    assert.equal(c.prepare("part", c.releaseIdentity).texts.at(-1).body, body);
  }
});

test("version mismatches and invalid UTF-8 fail even when the raw hash matches", async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const path = join(f.bundle, "part.md");
  const source = (await readFile(path, "utf8")).replace("1.0.0", "2.0.0");
  await writeFile(path, source);
  f.manifest.texts[3].sourceSha256 = hash(source);
  await f.save();
  await assert.rejects(
    loadCatalogue(f.path),
    (e) => e.code === "CONTENT_MISMATCH",
  );
  const invalid = Buffer.from([0xff, 0xfe]);
  await writeFile(path, invalid);
  f.manifest.texts[3].sourceSha256 = hash(invalid);
  await f.save();
  await assert.rejects(loadCatalogue(f.path), (e) => e.code === "INVALID_TEXT");
});

test("required unavailable operations block delivery; optional ones do not", async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  f.manifest.texts[2].optionalCapabilities = ["journal.save"];
  f.manifest.texts[3].requires = ["journal.save"];
  await f.save();
  const c = await loadCatalogue(f.path);
  assert.deepEqual(
    c.discover().available.map((x) => x.id),
    ["parent"],
  );
  assert.throws(
    () => c.prepare("part", c.releaseIdentity),
    (e) => e.code === "METHOD_UNAVAILABLE",
  );
});

for (const [profile, operation] of [
  ["making-content-intelligible", "content.read"],
  ["reviewing-and-reworking-text", "workspace.initialise"],
]) {
  test(`advertised ${operation} satisfies a required operation in its profile`, async (t) => {
    const f = await fixture();
    t.after(() => rm(f.root, { recursive: true, force: true }));
    f.manifest.purpose = "experiment";
    f.manifest.experimentProfile = profile;
    delete f.manifest.entry;
    f.manifest.initial = "part";
    f.manifest.capabilityDeclaration = "Fabricated profile capability test.";
    if (operation === "workspace.initialise") f.manifest.workspaceInitialisation = true;
    f.manifest.texts[3].requires = [operation];
    await f.save();
    const catalogue = await loadCatalogue(f.path, profile);
    const discovery = catalogue.discover();
    assert.ok(discovery.capabilities.includes(operation));
    assert.ok(discovery.available.some(entry => entry.id === "part"));
    const prepared = catalogue.prepare("part", discovery.releaseIdentity);
    assert.deepEqual(prepared.capabilities, discovery.capabilities);
    assert.equal(prepared.texts.at(-1).id, "part");
    // The other profile's operation must still be unavailable.
    f.manifest.texts[3].requires = [operation === "content.read" ? "workspace.initialise" : "content.read"];
    await f.save();
    await assert.rejects(loadCatalogue(f.path, profile), { code: "BUNDLE_NOT_READY" });
  });
}

test("production manifest retains Foundation, Entry and the original companion relationships", async () => {
  const c = await loadCatalogue("method-manifest.json");
  const d = c.discover();
  assert.equal(d.purpose, "learner-support");
  assert.deepEqual(d.texts.map((x) => x.id), ["foundation", "entry"]);
  const ids = ["appropriation", "making-sense", "developing-orientation", "surveying", "setting-direction", "re-orienting", "finding-relevance"];
  const declared = JSON.parse(await readFile("method-manifest.json", "utf8"));
  assert.deepEqual(d.available.map((x) => x.id), declared.texts.filter(text => !["foundation", "entry"].includes(text.id)).map(text => text.id));
  const foundation = d.texts[0];
  const source = await readFile("methodology/foundation.md");
  const raw = source.toString("utf8");
  const expected = expectedBody(raw);
  assert.equal(foundation.version, "0.2.2");
  assert.equal(foundation.sourceSha256, hash(source));
  assert.equal(foundation.body, expected);
  assert.match(foundation.body, /Everything in her study folder is hers: what she chooses to save, and a log of which texts reached you\./);
  assert.doesNotMatch(foundation.body, /## State|What is kept there today/);
  for (const id of ids.slice(2)) {
    const bundle = c.prepare(id, c.releaseIdentity).texts.map((x) => x.id);
    assert.deepEqual(bundle, id === "developing-orientation" ? ["foundation", id] : ["foundation", "developing-orientation", id]);
  }
});

test("a symlink cannot read outside the declared bundle", { skip: process.platform === 'win32' }, async (t) => {
  const f = await fixture();
  t.after(() => rm(f.root, { recursive: true, force: true }));
  const original = join(f.bundle, "part.md");
  const secret = join(f.root, "secret.md");
  await writeFile(secret, "Private material");
  await rm(original);
  await symlink(secret, original);
  await assert.rejects(loadCatalogue(f.path), (e) => e.code === "UNSAFE_PATH");
});

test('the production library validates and lists every source while emitting method bodies with acyclic companions', async () => {
  const { parse } = await import('yaml');
  const inventory = JSON.parse(await readFile('method-library-inventory.json', 'utf8'));
  const manifest = JSON.parse(await readFile('method-manifest.json', 'utf8'));
  assert.equal(manifest.texts.length, inventory.fileCount);
  assert.equal(manifest.deliveryPolicy, 'all-declared');
  const catalogue = await loadCatalogue('method-manifest.json'), discovery = catalogue.discover();
  assert.equal(new Set([...discovery.texts, ...discovery.available].map(text => text.id)).size, 36,
    'Production validates and lists exactly the declared 36 files');
  assert.deepEqual(discovery.texts.map(text => text.id), ['foundation', 'entry']);
  assert.deepEqual(discovery.available.map(text => text.id), manifest.texts.filter(text => !['foundation', 'entry'].includes(text.id)).map(text => text.id));
  assert.equal(catalogue.methodItems().length, inventory.fileCount);
  for (const source of inventory.files) {
    const raw = await readFile(source.path, 'utf8'), authored = parse(/^---\r?\n([\s\S]*?)\r?\n---/.exec(raw)[1]);
    const declaration = manifest.texts.find(text => text.path === source.path); assert.ok(declaration, source.path);
    assert.equal(declaration.delivery, authored.delivery ?? null);
    const prepared = catalogue.prepare(authored.id, catalogue.releaseIdentity), text = prepared.texts.find(text => text.id === authored.id);
    const declarationOnly = componentDeclarationIds.includes(authored.id);
    const publicKeys = ['kind', 'summary', 'status', 'delivery', 'delivery_reason', 'situation', 'not_when',
      'method', 'method_version', 'method_status', 'method_texts', 'related_support', 'tools', 'exits'];
    if (declarationOnly) assert.equal(text, undefined, authored.id);
    else {
      assert.ok(text, authored.id); assert.equal(text.sourceSha256, source.sha256);
      assert.equal(text.body, expectedBody(raw));
      assert.deepEqual(text.authored, Object.fromEntries(Object.entries(authored).filter(([key]) => publicKeys.includes(key))));
      assert.equal(text.version, String(authored.version));
    }
    assert.equal(prepared.totalBytes, prepared.texts.reduce((bytes, text) => bytes + text.bytes, 0));
    assert.equal(prepared.texts.some(text => componentDeclarationIds.includes(text.id)), false);
    if (!['foundation', 'entry'].includes(authored.id)) {
      const entry = discovery.available.find(text => text.id === authored.id); assert.ok(entry, authored.id);
      for (const key of ['kind', 'summary', 'status']) assert.equal(entry[key], authored[key], authored.id + '/' + key);
      for (const key of ['delivery', 'delivery_reason']) assert.equal(Object.hasOwn(entry, key), false, authored.id + '/' + key);
      if (source.path.startsWith('methodology/components/')) {
        assert.equal(entry.situation, authored.situation); assert.equal(entry.not_when, authored.not_when);
        assert.deepEqual(entry.tools, authored.tools); assert.equal(entry.method, authored.method);
        for (const key of ['tools', 'method', 'method_texts'])
          if (Object.hasOwn(authored, key)) assert.deepEqual(entry[key], authored[key], authored.id + '/' + key);
          else assert.equal(Object.hasOwn(entry, key), false, authored.id + '/' + key);
        for (const dependency of declaration.dependencies)
          assert.equal(prepared.texts.some(text => text.id === dependency), !componentDeclarationIds.includes(dependency), dependency);
        assert.deepEqual(entry.exits, authored.exits);
        for (const reference of authored.method_texts ?? []) assert.ok(prepared.texts.some(text => text.id === reference.split('@')[0]), reference);
        for (const exit of authored.exits ?? []) {
          assert.equal(prepared.texts.some(text => text.id === exit), false, 'An exit is not a preparation dependency');
          assert.equal(catalogue.prepare(exit, catalogue.releaseIdentity).texts.some(text => text.id === exit), !componentDeclarationIds.includes(exit));
        }
      }
    }
  }
});
