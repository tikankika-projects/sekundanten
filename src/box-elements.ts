import { lstat, realpath } from 'node:fs/promises';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import { fixedReadForm, form, inputLabels } from './input-labels.js';
import { workspaceReadTexts } from './person-texts.js';
import { notesRefusalTexts, requestLabels } from './notes-texts.js';
import { withPersonView } from './person-view.js';
import { samePath, supportedIdentity, unsupportedDrive } from './platform.js';
import { carryResolvedRead } from './resolved-read.js';
import { componentStateLabels, fileOpenAction, folderOpenAction } from './shell-declarations.js';
import { workspaceContractVersion, workspaceExtension } from './workspace-contract.js';
import { ReadRefusal, WorkspaceRead, workspaceReadRef, workspaceTreeInput, type FolderObservation, type FolderStream, type WorkspaceTreePage } from './workspace-read.js';
import { validCourseName } from './course-name.js';

const labels = { '/scopeRef': { sv: 'Omfattning', en: 'Scope' }, '/componentId': { sv: 'Del', en: 'Part' } };
const pairInput = z.strictObject({ scopeRef: z.string().min(1).max(256), componentId: z.string().min(1).max(256) });
const readInput = pairInput.extend({ cursor: workspaceTreeInput.shape.cursor });
export const boxElementInput = readInput.meta({ ...form(readInput, labels), $schema: 'https://json-schema.org/draft/2020-12/schema' });
export const boxDescribeInput = z.strictObject({ cursor: workspaceTreeInput.shape.cursor });
type Pair = z.infer<typeof pairInput>;
type Binding = { path: string; ref: string; revision: string | undefined; generation: number };
type Offer = { folder: string; binding: Binding | undefined; identity: string | undefined;
  role: 'folder' | 'courses' | 'course' | 'files'; parent?: Offer; label?: string };
type Course = { scope: { ref: string; kind: string; parentRef: string; label: string }; offer: Offer; key: string };
type Description = Record<string, unknown> & { scopes: Record<string, unknown>[]; components: Record<string, unknown>[];
  navigation: { items: Record<string, unknown>[]; order: null | string[] } };
type Catalogue = { collection: Offer; pair: Pair; stream?: FolderStream; complete: boolean; courses: Course[];
  pending?: FolderObservation; pages: Map<string, () => Promise<Description>>; envelope: Record<string, unknown> };
const pairKey = (pair: Pair) => JSON.stringify([pair.scopeRef, pair.componentId]);
const byteSize = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');
const describeByteLimit = 128 * 1024;

async function folderIdentity(binding: Binding | undefined, folder: string) {
  if (!binding) return undefined;
  try {
    const stat = supportedIdentity(await lstat(join(binding.path, folder), { bigint: true }));
    return stat.isDirectory() && !stat.isSymbolicLink() && samePath((await realpath(join(binding.path, folder))).normalize('NFC'), join(binding.path, folder).normalize('NFC'))
      ? `${stat.dev}:${stat.ino}` : undefined;
  } catch (error) { if (unsupportedDrive(error)) throw error; return undefined; }
}
const sameBinding = (left: Binding | undefined, right: Binding | undefined) => !!left && !!right &&
  left.path === right.path && left.ref === right.ref && left.revision === right.revision && left.generation === right.generation;

/** Only the selected box profile issues these workspace-folder reads. No method is delivered here. */
export class BoxElements {
  private offers = new Map<string, Offer>();
  private references = new Map<string, string>();
  private referenceBinding: Binding | undefined;
  private catalogue: Catalogue | undefined;
  private readonly cursorKey = randomBytes(32);
  private describing: Promise<unknown> = Promise.resolve();
  constructor(private readonly reads: WorkspaceRead, private readonly binding: () => Promise<Binding | undefined>,
    private readonly generation: () => number) {}

  serialise<T>(work: () => Promise<T>): Promise<T> {
    const pending = this.describing.then(work);
    this.describing = pending.catch(() => undefined);
    return pending;
  }

  async close() { await this.catalogue?.stream?.close(); }

  async declare(components: Record<string, unknown>[]) {
    await this.close();
    this.catalogue = undefined;
    const binding = await this.binding(), offers = new Map<string, Offer>();
    if (!sameBinding(binding, this.referenceBinding)) this.references.clear();
    this.referenceBinding = binding;
    const declarations = await Promise.all(components.map(async component => {
      const { id, folder } = component;
      if (typeof id !== 'string' || typeof folder !== 'string') throw new Error('A box folder element needs its declared id and folder.');
      const pair = { scopeRef: 'scope:workspace', componentId: id }, key = pairKey(pair);
      if (offers.has(key)) throw new Error('Duplicate box folder element.');
      const offer: Offer = { folder, binding, identity: undefined, role: component.kind === 'courses' ? 'courses' : 'folder' };
      offers.set(key, offer);
      offer.identity = await folderIdentity(binding, folder);
      return { ...component, presentation: [], actions: [], operations: [this.action(pair)] };
    }));
    this.offers = offers;
    return declarations;
  }

  /** Refreshes and native reads must still agree with the exact current issued offer. */
  private async current(pair: Pair, offer: Offer) {
    const binding = await this.binding();
    return this.offers.get(pairKey(pair)) === offer &&
      sameBinding(binding, offer.binding) && offer.identity !== undefined &&
      (!offer.parent || await folderIdentity(binding, offer.parent.folder) === offer.parent.identity) &&
      await folderIdentity(binding, offer.folder) === offer.identity && offer.binding!.generation === this.generation();
  }

  private course(folder: FolderObservation, collection: Offer): Course {
    const key = JSON.stringify([folder.path, folder.identity]);
    let ref = this.references.get(key);
    if (!ref) { ref = `scope:course:${randomUUID()}`; this.references.set(key, ref); }
    return { key, scope: { ref, kind: 'course', parentRef: 'scope:workspace', label: folder.name },
      offer: { folder: folder.path, identity: folder.identity, binding: collection.binding, role: 'course', parent: collection, label: folder.name } };
  }

  private courseDeclarations(course: Course) {
    const scope = { ref: course.scope.ref, kind: course.scope.kind }, observed = { state: 'present', stateLabel: componentStateLabels.present };
    return [
      { id: 'course', kind: 'course', label: course.scope.label, parts: ['files'], partsOrder: 'service', ...observed,
        fieldMeanings: [{ key: 'folder', label: inputLabels.course, valueKind: 'text' }], scope, presentation: [],
        operations: [this.action({ scopeRef: scope.ref, componentId: 'course' })] },
      { id: 'files', kind: 'files', label: inputLabels.under, scope, presentation: [], ...observed,
        operations: [this.action({ scopeRef: scope.ref, componentId: 'files' })] },
    ];
  }

  private navigation(course: Course) {
    return this.courseDeclarations(course).map(component => ({ id: `${course.scope.ref}/${component.id}`, label: component.label,
      scopeRef: course.scope.ref, componentId: component.id }));
  }

  /** A describe page is a catalogue observation; it never delivers method text. */
  async describe(base: Description, generation = this.generation()): Promise<Description> {
    const entry = [...this.offers.entries()].find(([, offer]) => offer.role === 'courses'), collection = entry?.[1];
    if (generation !== this.generation() || collection?.binding &&
        (collection.binding.generation !== generation || base.workspace !== collection.binding.ref)) {
      await this.close();
      this.offers.clear();
      this.catalogue = undefined;
      return this.describeRefusal(base);
    }
    if (!collection?.binding || !collection.identity) return base;
    const { scopes: _scopes, components: _components, navigation: _navigation, catalogue: _catalogue, ...envelope } = base;
    const [scopeRef, componentId] = JSON.parse(entry![0]) as [string, string];
    const catalogue: Catalogue = { collection, pair: { scopeRef, componentId }, complete: false, courses: [], pages: new Map(), envelope };
    this.catalogue = catalogue;
    try { catalogue.stream = await this.reads.folderStream(collection.folder, collection.binding); }
    catch (error) {
      this.offers.clear();
      this.catalogue = undefined;
      return this.describeRefusal(base, unsupportedDrive(error) ? 'DRIVE_UNSUPPORTED' : 'NOT_FOUND');
    }
    return this.describePage(catalogue, base);
  }

  async continueDescription(cursor: string): Promise<Record<string, unknown>> {
    const catalogue = this.catalogue, page = catalogue?.pages.get(cursor);
    if (!catalogue || !page || !await this.current(catalogue.pair, catalogue.collection))
      return this.describeRefusal(catalogue?.envelope ?? {}, 'BAD_CURSOR');
    return page();
  }

  private async describePage(catalogue: Catalogue, base?: Description): Promise<Description> {
    const page: Description = base ?? { ...catalogue.envelope, scopes: [], components: [], navigation: { items: [], order: null } };
    const admitted: Course[] = [];
    try {
      for (let inspected = 0; inspected < 2000 && admitted.length < 100; inspected++) {
        const next = catalogue.pending ? { done: false, folder: catalogue.pending } : await catalogue.stream!.next();
        delete catalogue.pending;
        if (next.done) { catalogue.complete = true; break; }
        if (!next.folder || !validCourseName(next.folder.name)) continue;
        const course = this.course(next.folder, catalogue.collection);
        const candidate = { ...page, scopes: [...page.scopes, course.scope],
          components: [...page.components, ...this.courseDeclarations(course)],
          navigation: { items: [...page.navigation.items, ...this.navigation(course)], order: null } };
        // Reserve room for the continuation metadata and the outer person view.
        if (byteSize(candidate) > describeByteLimit - 1024) { catalogue.pending = next.folder; break; }
        page.scopes.push(course.scope);
        page.components.push(...this.courseDeclarations(course));
        page.navigation.items.push(...this.navigation(course));
        admitted.push(course);
      }
      if (this.catalogue !== catalogue || !await this.current(catalogue.pair, catalogue.collection))
        throw new ReadRefusal('NOT_FOUND');
      for (const course of admitted) {
        catalogue.courses.push(course);
        this.offers.set(pairKey({ scopeRef: course.scope.ref, componentId: 'course' }), course.offer);
        this.offers.set(pairKey({ scopeRef: course.scope.ref, componentId: 'files' }), { ...course.offer, role: 'files' });
      }
      const nextCursor = catalogue.complete ? null : randomUUID();
      if (nextCursor) {
        // The promise starts only on a call with this issued token; replay returns the same page.
        let pending: Promise<Description> | undefined;
        catalogue.pages.set(nextCursor, () => pending ??= this.describePage(catalogue));
      } else {
        const retained = new Set(catalogue.courses.map(course => course.key));
        for (const key of this.references.keys()) if (!retained.has(key)) this.references.delete(key);
      }
      return { ...page, catalogue: { complete: catalogue.complete, nextCursor } };
    } catch (error) {
      await catalogue.stream?.close();
      this.offers.clear();
      this.catalogue = undefined;
      return this.describeRefusal(catalogue.envelope, unsupportedDrive(error) ? 'DRIVE_UNSUPPORTED' : 'NOT_FOUND');
    }
  }

  private describeRefusal(base: Record<string, unknown>, code: 'NOT_FOUND' | 'DRIVE_UNSUPPORTED' | 'BAD_CURSOR' = 'NOT_FOUND'): Description {
    const { scopes: _scopes, components: _components, navigation: _navigation, catalogue: _catalogue, ...envelope } = base;
    return { ...envelope, ...this.refusal(undefined, code), contractVersion: workspaceContractVersion,
      scopes: [], components: [], navigation: { items: [], order: null }, catalogue: { complete: false, nextCursor: null } };
  }

  private refusal(pair?: Pair, code: 'NOT_FOUND' | 'DRIVE_UNSUPPORTED' | 'BAD_CURSOR' = 'NOT_FOUND') {
    return { contractVersion: workspaceExtension, instance: this.reads.instance, ...pair,
      ok: false, code, effect: 'none', actions: [], message: workspaceReadTexts[code].sv, personTexts: workspaceReadTexts[code] };
  }

  private revision(reply: Record<string, unknown>) {
    return { ...reply, revision: createHash('sha256').update(JSON.stringify(reply)).digest('hex') };
  }

  private courseCursor(stamp: string, offset: number) {
    const data = Buffer.from(JSON.stringify({ stamp, offset })).toString('base64url');
    return data + '.' + createHmac('sha256', this.cursorKey).update(data).digest('base64url');
  }

  private async coursesRead(pair: Pair, offer: Offer, cursor?: string) {
    const catalogue = this.catalogue;
    if (!catalogue || catalogue.collection !== offer) return this.refusal(pair);
    const stamp = createHash('sha256').update(JSON.stringify([pair, offer.binding, catalogue.complete,
      catalogue.courses.map(course => [course.scope.ref, course.offer.identity])])).digest('hex');
    let offset = 0;
    if (cursor) {
      try {
        const [data, signature, extra] = cursor.split('.');
        if (!data || !signature || extra !== undefined) throw Error();
        const mac = createHmac('sha256', this.cursorKey).update(data).digest(), given = Buffer.from(signature, 'base64url');
        if (mac.length !== given.length || !timingSafeEqual(mac, given)) throw Error();
        const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as { stamp: string; offset: number };
        if (parsed.stamp !== stamp || !Number.isSafeInteger(parsed.offset) || parsed.offset < 0 || parsed.offset >= catalogue.courses.length) throw Error();
        offset = parsed.offset;
      } catch { return this.refusal(pair, 'BAD_CURSOR'); }
    }
    const entries: Record<string, unknown>[] = [];
    for (; offset < catalogue.courses.length; offset++) {
      const course = catalogue.courses[offset]!;
      if (!await this.current({ scopeRef: course.scope.ref, componentId: 'course' }, course.offer)) return this.refusal(pair);
      const entry = { label: course.scope.label, ref: course.scope.ref, actions: [this.action({ scopeRef: course.scope.ref, componentId: 'course' })] };
      if (entries.length && byteSize([...entries, entry]) > 27000) break;
      entries.push(entry);
    }
    const nextCursor = offset < catalogue.courses.length ? this.courseCursor(stamp, offset) : null;
    return this.revision({ contractVersion: workspaceExtension, instance: this.reads.instance, workspace: { ref: offer.binding!.ref },
      ok: true, ...pair, format: 'json', content: { entries }, membersOrder: 'service',
      actions: nextCursor ? [this.action(pair, nextCursor)] : [],
      ...(nextCursor || !catalogue.complete ? { partial: true, coverage: notesRefusalTexts.LIST_BYTE_LIMIT } : {}) });
  }

  private action(pair: Pair, cursor?: string) {
    const args = { ...pair, ...(cursor === undefined ? {} : { cursor }) };
    return { name: cursor === undefined ? 'element.read' : 'element.continue', kind: 'read', tool: 'box_element_read_sek',
      label: cursor === undefined ? { sv: 'Öppna mapp', en: 'Open folder' } : requestLabels.more,
      ...fixedReadForm(boxElementInput, args, labels), args };
  }

  private present(page: WorkspaceTreePage, pair: Pair) {
    const { entries, ...rest } = page;
    const reply = { ...rest, ...pair, format: 'json', content: { entries: entries.map(entry => ({
      ...entry, label: entry.name, internal: false,
      actions: [entry.kind === 'file' ? fileOpenAction(entry.ref, true) : folderOpenAction(entry.ref, true)],
    })) }, actions: page.nextCursor ? [this.action(pair, page.nextCursor)] : [],
    ...(page.nextCursor ? { partial: true, coverage: notesRefusalTexts.LIST_BYTE_LIMIT } : {}) };
    return carryResolvedRead(page, { ...reply, revision: createHash('sha256').update(JSON.stringify(reply)).digest('hex') });
  }

  async read({ cursor, ...pair }: z.infer<typeof readInput>): Promise<Record<string, unknown>> {
    const offer = this.offers.get(pairKey(pair));
    const refusal = (code: 'NOT_FOUND' | 'DRIVE_UNSUPPORTED' = 'NOT_FOUND') => this.refusal(pair, code);
    let reply: Record<string, unknown>;
    try {
      if (!offer?.binding || !await this.current(pair, offer)) reply = refusal();
      else if (offer.role === 'courses') reply = await this.coursesRead(pair, offer, cursor);
      else if (offer.role === 'course') reply = cursor ? this.refusal(pair, 'BAD_CURSOR') : this.revision({
        contractVersion: workspaceExtension, instance: this.reads.instance, workspace: { ref: offer.binding.ref }, ok: true,
        ...pair, format: 'json', state: 'present', stateLabel: componentStateLabels.present,
        content: { entries: [{ label: offer.label, ref: pair.scopeRef, folder: workspaceReadRef(offer.folder) }] }, actions: [],
      });
      else {
        const request = { scope: 'scope:workspace', under: workspaceReadRef(offer.folder), ...(cursor === undefined ? {} : { cursor }) };
        const page = await this.reads.tree(request, page => JSON.stringify(this.present(page, pair)).length, offer.binding);
        reply = !await this.current(pair, offer) ? refusal()
          : page.ok && 'entries' in page ? this.present(page, pair) : { ...page, ...pair };
      }
      if (offer && !await this.current(pair, offer)) reply = refusal();
    } catch (error) { if (!unsupportedDrive(error)) throw error; reply = refusal('DRIVE_UNSUPPORTED'); }
    const presented = withPersonView(reply);
    // These are folder collections on the new shape; retain text pointers without old layout authority.
    const { initialView: _initialView, ...personView } = presented.personView as Record<string, unknown>;
    return carryResolvedRead(presented, { ...presented, personView });
  }
}
