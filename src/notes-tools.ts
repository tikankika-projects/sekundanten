import { z } from 'zod';
import { basename, dirname } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { NotesStore, type RequestOutcome, type RequestRow } from './notes-store.js';
import { OwnWorkError, hashBytes } from './own-work-document.js';
import { actionForm, fixedReadForm, form, inputLabels, type FieldLabels, type PersonLabel } from './input-labels.js';
import { firstSentenceView } from './person-view.js';
import { workspaceReadPath, workspaceReadRef } from './workspace-read.js';
import { workspaceExtension } from './workspace-contract.js';
import { memoLabels, memoNotices, memoRefusals, requestLabels, requestNotices, requestRefusals, notesRefusalTexts, fileRevisionUnavailable } from './notes-texts.js';
import type { Workspace } from './workspace.js';
import type { WorkspaceInit } from './init-workspace.js';
import { componentStateLabels, operationLookupInput } from './shell-declarations.js';
import { writerCallAlive } from './writer-calls.js';
import { unsupportedDrive } from './platform.js';
import { driveUnsupported } from './person-texts.js';

const uuid = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const workspaceRef = z.string().min(1).max(256);
const text = (max: number) => z.string().min(1).max(max);
const requestFields = { workspaceRef, operationId: uuid, text: text(20000) };
const requestFieldLabels = { '/text': requestLabels.text };
const memoFieldLabels = { '/text': memoLabels.text };
const componentFieldLabels = { '/scopeRef': inputLabels.scope!, '/componentId': requestLabels.component };
// These schemas use only common draft-07/2020-12 forms. Name the newer dialect
// so the family's fixed-argument checker can establish C45 binding completely.
function notesInput<T extends z.ZodType>(schema: T, labels: FieldLabels): T {
  return schema.meta({ ...form(schema, labels), $schema: 'https://json-schema.org/draft/2020-12/schema' });
}
export const requestAddInput = notesInput(z.strictObject({ ...requestFields, ref: z.string().min(1).max(4096), expectedRevision: hash,
  range: z.strictObject({ offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    length: z.number().int().nonnegative().max(1048576) }).nullable() }), requestFieldLabels);
export const workspaceRequestInput = notesInput(z.strictObject({ ...requestFields, scope: z.literal('scope:workspace') }), requestFieldLabels);
export const memoAddInput = notesInput(z.strictObject({ workspaceRef, operationId: uuid, text: text(8000) }), memoFieldLabels);
const componentInput = (component: 'memos' | 'ai-requests', box = false) => notesInput(z.strictObject({
  scopeRef: box ? z.enum(['scope:workspace']) : z.literal('scope:workspace'), componentId: box ? z.enum([component]) : z.literal(component),
  limit: z.number().int().min(1).max(100).optional(), cursor: z.string().max(512).optional(),
}), componentFieldLabels);
export const memosReadInput = componentInput('memos'), requestsReadInput = componentInput('ai-requests');
const boxMemosReadInput = componentInput('memos', true), boxRequestsReadInput = componentInput('ai-requests', true);
const readInput = (component: 'memos' | 'ai-requests', box: boolean) => component === 'memos'
  ? box ? boxMemosReadInput : memosReadInput : box ? boxRequestsReadInput : requestsReadInput;
export const nextStepInput = notesInput(z.strictObject({ limit: z.number().int().min(1).max(100).optional(),
  cursor: z.string().max(512).optional() }), {});
export const requestChangeInput = notesInput(z.strictObject({ workspaceRef, ref: z.string().min(1).max(4096),
  expectedRevision: hash, operationId: uuid }), {});
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const handOff = { action: 'ai-request.add', textInput: 'text' };
type WorkspaceConnection = { check: Workspace; init: WorkspaceInit; refresh?: () => Promise<void> };
type Binding = { path: string; ref: string };
const interpolate = (texts: PersonLabel, values: Record<string, string | number | boolean>) => Object.fromEntries(
  Object.entries(texts).map(([language, text]) => [language, text.replace(/\{(\w+)\}/g, (match, key: string) => String(values[key] ?? match))])) as PersonLabel;
const readAction = (component: 'memos' | 'ai-requests', args: Record<string, unknown> = {}, box = false) => {
  const fixed = { scopeRef: 'scope:workspace', componentId: component, ...args };
  const input = readInput(component, box);
  return { name: `${component}.read`, kind: 'read', tool: component === 'memos' ? 'memos_read_sek' : 'ai_requests_read_sek',
    label: component === 'memos' ? memoLabels.read : requestLabels.read,
    ...(box ? fixedReadForm(input, fixed, componentFieldLabels) : actionForm(input, componentFieldLabels)), args: fixed };
};

/** Narrow notes API on the explicitly selected surface; no ordinary study-file writer. */
export class NotesTools {
  private cached: { key: string; store: NotesStore } | undefined;
  constructor(private readonly workspace: WorkspaceConnection, private readonly instance: string,
    private readonly caller: { route: 'client' | 'shell'; client: string },
    private readonly surface: 'box-shell' | 'box-client' | 'local-client' = 'box-shell') {}
  private envelope() { return { contractVersion: workspaceExtension, instance: this.instance }; }
  private workspaceMember(ref: string) {
    return this.surface === 'local-client' ? {} : { workspace: { ref } };
  }
  private lookupAction(operationId?: string) {
    return { name: 'lookup', kind: operationId ? 'lookup' : 'read', tool: 'operation_lookup_sek', label: requestLabels.checkSave,
      ...actionForm(operationLookupInput), ...(operationId ? { operationId, args: { operationId } } : {}) };
  }
  private async binding(): Promise<Binding> {
    await this.workspace.refresh?.();
    const checked = await this.workspace.check.check(), path = this.workspace.check.boundPath;
    if (checked.code === 'DRIVE_UNSUPPORTED') throw new OwnWorkError('DRIVE_UNSUPPORTED');
    if (checked.binding !== 'bound' || !path || !checked.ref) throw new OwnWorkError('WORKSPACE_BINDING_CHANGED');
    return { path, ref: checked.ref };
  }
  async isMethod(path: string, binding: Binding): Promise<boolean> {
    // Installation declarations decide this, never words or frontmatter in the opened file.
    return this.workspace.init.isInstalledMethod(binding, path);
  }
  private async store() {
    const binding = await this.binding(), revision = this.workspace.check.bindingRevision;
    const key = JSON.stringify([binding.path, binding.ref, revision]);
    if (this.cached?.key === key) return this.cached.store;
    const store = new NotesStore({ root: binding.path, workspaceRef: binding.ref,
      language: this.workspace.init.config.personLanguage === 'en' ? 'en' : 'sv', caller: this.caller,
      verifyWorkspace: async () => {
        const current = await this.binding();
        if (current.path !== binding.path || current.ref !== binding.ref || this.workspace.check.bindingRevision !== revision)
          throw new OwnWorkError('WORKSPACE_BINDING_CHANGED');
      },
      admitTarget: async target => {
        if (target.kind === 'file' && await this.isMethod(target.path, binding)) throw new OwnWorkError('METHOD_EXCLUDED');
      },
    });
    this.cached = { key, store }; return store;
  }
  private failure(error: unknown, memo = false, lookup = false, disposition = false): Record<string, unknown> {
    const code = unsupportedDrive(error) ? 'DRIVE_UNSUPPORTED' : error instanceof OwnWorkError ? error.code : 'INVALID_INPUT';
    const effect = error instanceof OwnWorkError ? error.effect : 'none';
    const refusals = memo ? memoRefusals : requestRefusals;
    const personTexts = effect === 'unknown' ? requestRefusals.unknown : code === 'DRIVE_UNSUPPORTED' ? driveUnsupported : lookup ? requestRefusals.retainedUnavailable
      : ({ OPERATION_CONFLICT: requestRefusals.conflict, WORKSPACE_BINDING_CHANGED: requestRefusals.workspaceChanged,
        REVISION_CONFLICT: disposition ? requestRefusals.stateChanged : requestRefusals.targetChanged, METHOD_EXCLUDED: requestRefusals.methodExcluded,
        REVISION_UNAVAILABLE: requestRefusals.revisionUnavailable, TARGET_UNAVAILABLE: requestRefusals.targetUnavailable,
        JOURNAL_CAPACITY: requestRefusals.capacity, WRITER_BUSY: requestRefusals.writerUnavailable,
        WRITER_UNAVAILABLE: requestRefusals.writerUnavailable, REQUEST_TOO_LARGE: refusals.textLimit,
        INVALID_INPUT: disposition ? requestRefusals.invalidDisposition : refusals.invalid,
      } as Record<string, PersonLabel>)[code] ?? notesRefusalTexts[code] ?? refusals.folderUnavailable;
    return { ...this.envelope(), ok: false, code, effect, personTexts, message: personTexts.sv };
  }
  private outcome(outcome: RequestOutcome, workspaceRef: string, memo = false, lookup = false, workspaceTarget = false, state?: 'done' | 'dropped') {
    if (outcome.status === 'refused') return { ...this.failure(new OwnWorkError(outcome.code), memo, lookup, !!state), outcome };
    const { code, ...details } = outcome;
    let personTexts = outcome.status === 'unknown' ? requestRefusals.unknown : lookup ? requestNotices.replay : memo
      ? interpolate(memoNotices.saved, { path: outcome.path }) : state ? requestNotices[state]
      : interpolate(workspaceTarget ? requestNotices.savedWorkspace : requestNotices.savedFile, { folder: dirname(outcome.path) });
    if (code === 'MEMO_PARTIAL') personTexts = interpolate(memoRefusals.partial, { path: outcome.path });
    const fields = this.surface !== 'local-client' && outcome.status === 'confirmed' ? details : outcome;
    return { ...this.envelope(), ...this.workspaceMember(workspaceRef), ok: outcome.status === 'confirmed', ...fields, outcome,
      ref: workspaceReadRef(outcome.path), personTexts, message: personTexts.sv,
      ...(!memo && !lookup && !state && outcome.status === 'confirmed' ? { nextSteps: requestNotices.nextSteps } : {}),
      ...(outcome.status === 'unknown' ? { actions: [this.lookupAction(outcome.operationId)] } : {}) };
  }
  documentAction(binding: { workspaceRef: string; ref: string; revision: string; range: unknown }) {
    return { name: 'ai-request.add', kind: 'operation', label: requestLabels.handOff, tool: 'ai_request_add_sek',
      ...actionForm(requestAddInput, requestFieldLabels), operationIdField: 'operationId', revisionArg: 'expectedRevision',
      args: { workspaceRef: binding.workspaceRef, ref: binding.ref, expectedRevision: binding.revision, range: binding.range } };
  }
  private dispositionActions(row: RequestRow, workspaceRef: string) {
    if (row.state !== 'open') return [];
    return (this.surface === 'box-shell' ? ['dropped'] as const : ['done', 'dropped'] as const).map(state => ({
      name: state === 'done' ? 'ai-request.done' : 'ai-request.drop', kind: 'operation',
      label: state === 'done' ? requestLabels.done : requestLabels.drop,
      tool: state === 'done' ? 'ai_request_done_sek' : 'ai_request_drop_sek',
      ...actionForm(requestChangeInput), operationIdField: 'operationId', revisionArg: 'expectedRevision',
      args: { workspaceRef, ref: workspaceReadRef(row.path), expectedRevision: row.revision },
      ...(state === 'dropped' ? { confirm: { question: requestNotices.dropQuestion, yes: requestLabels.drop, no: requestNotices.keepOpen } } : {}),
    }));
  }
  async documentDisposition(reply: { path: string; revision: string | null; workspace?: { ref: string } }) {
    if (!reply.revision) return [];
    try {
      const binding = await this.binding();
      if (binding.ref !== reply.workspace?.ref) return [];
      const row = await (await this.store()).request(reply.path, reply.revision);
      return row ? this.dispositionActions(row, binding.ref) : [];
    } catch { return []; } // A failed control admission never refuses the ordinary file read.
  }
  async document(reply: { path: string; workspace?: { ref: string }; revision: string | null }) {
    // A readable surviving file remains readable in a degraded layout. New
    // saves still require the complete writer binding checked by store().
    await this.workspace.refresh?.();
    const binding = await this.workspace.check.readBinding();
    if (!binding || reply.workspace?.ref !== binding.ref) throw new OwnWorkError('WORKSPACE_BINDING_CHANGED');
    let personTexts;
    try { personTexts = await this.isMethod(reply.path, binding) ? requestRefusals.methodExcluded
      : reply.revision === null ? requestRefusals.revisionUnavailable : undefined; }
    catch (error) {
      if (!(error instanceof OwnWorkError) || error.code !== 'TARGET_UNAVAILABLE') throw error;
      personTexts = requestRefusals.targetUnavailable;
    }
    return personTexts ? { handOffUnavailable: { personTexts }, personView: firstSentenceView('/handOffUnavailable/personTexts') } : undefined;
  }
  scope(workspaceRef: string | null) {
    return { ...(workspaceRef && this.surface === 'box-shell' ? { handOff, actions: [{ name: 'ai-request.add', kind: 'operation', label: requestLabels.handOff,
      tool: 'ai_request_add_workspace_sek', ...actionForm(workspaceRequestInput, requestFieldLabels),
      operationIdField: 'operationId', args: { workspaceRef, scope: 'scope:workspace' } }, this.lookupAction()] } : {}),
      topBar: ['memos', 'ai-requests'].map(componentId => ({ scopeRef: 'scope:workspace', componentId,
        label: componentId === 'memos' ? memoLabels.plural : requestLabels.plural })) };
  }
  components() {
    return (['memos', 'ai-requests'] as const).map(id => ({ id, kind: id, scope: { ref: 'scope:workspace', kind: 'workspace' },
      label: id === 'memos' ? memoLabels.plural : requestLabels.plural, state: 'unknown', stateLabel: componentStateLabels.unknown,
      presentation: ['list'], operations: [readAction(id, {}, this.surface !== 'local-client')] }));
  }
  async lookup(id: string): Promise<Record<string, unknown>> {
    if (writerCallAlive(id)) return { ...this.failure(new OwnWorkError('UNKNOWN', 'unknown'), false, true), actions: [this.lookupAction(id)] };
    try {
      const store = await this.store();
      return this.outcome(await store.lookup(id), store.workspaceRef, false, true);
    }
    catch (error) {
      const drive = unsupportedDrive(error);
      const failure = this.failure(drive ? new OwnWorkError('UNKNOWN', 'unknown') : error, false, true);
      return { ...failure, ...(drive ? { reason: { code: 'DRIVE_UNSUPPORTED' } } : {}),
        ...(failure.effect === 'unknown' ? { actions: [this.lookupAction(id)] } : {}) };
    }
  }
  register(server: McpServer, result: (reply: Record<string, unknown>) => CallToolResult) {
    const writers = (this.surface === 'box-shell' ? [
      ['ai_request_add_sek', requestAddInput, requestLabels.handOff],
      ['ai_request_add_workspace_sek', workspaceRequestInput, requestLabels.handOff],
      ['memo_add_sek', memoAddInput, memoLabels.save],
    ] as const : this.surface === 'local-client' ? [['memo_add_sek', memoAddInput, memoLabels.save]] as const : []);
    for (const [name, inputSchema, label] of writers) server.registerTool(name, {
      description: label.en + '. Never replaces an existing file.', inputSchema, annotations: { ...annotations, readOnlyHint: false },
    }, async (request: unknown) => {
      const memo = name === 'memo_add_sek', workspaceTarget = name === 'ai_request_add_workspace_sek';
      try {
        const store = await this.store();
        let outcome: RequestOutcome;
        if (memo) outcome = await store.addMemo(memoAddInput.parse(request));
        else if (workspaceTarget) {
          const args = workspaceRequestInput.parse(request);
          outcome = await store.add({ workspaceRef: args.workspaceRef, operationId: args.operationId, text: args.text,
            target: { kind: 'workspace', workspaceRef: args.workspaceRef } });
        } else {
          const args = requestAddInput.parse(request);
          outcome = await store.add({ workspaceRef: args.workspaceRef, operationId: args.operationId, text: args.text,
            target: { kind: 'file', path: workspaceReadPath(args.ref), revision: args.expectedRevision, range: args.range } });
        }
        return result(this.outcome(outcome, store.workspaceRef, memo, false, workspaceTarget));
      } catch (error) {
        const failure = this.failure(error, memo), id = uuid.safeParse((request as { operationId?: unknown })?.operationId);
        return result({ ...failure, ...(failure.effect === 'unknown' && id.success ? { actions: [this.lookupAction(id.data)] } : {}) });
      }
    });
    for (const state of this.surface === 'box-shell' ? ['dropped'] as const : ['done', 'dropped'] as const) {
      server.registerTool(state === 'done' ? 'ai_request_done_sek' : 'ai_request_drop_sek', {
        description: (state === 'done' ? requestLabels.done : requestLabels.drop).en,
        inputSchema: requestChangeInput, annotations: { ...annotations, readOnlyHint: false, destructiveHint: true },
      }, async request => {
        try {
          const args = requestChangeInput.parse(request);
          const store = await this.store();
          const outcome = await store.change({ ...args, ref: workspaceReadPath(args.ref), state });
          return result(this.outcome(outcome, store.workspaceRef, false, false, false, state));
        } catch (error) {
          const failure = this.failure(error, false, false, true);
          return result({ ...failure, ...(failure.effect === 'unknown' ? { actions: [this.lookupAction(request.operationId)] } : {}) });
        }
      });
    }
    for (const component of ['memos', 'ai-requests'] as const) {
      const inputSchema = readInput(component, this.surface !== 'local-client');
      server.registerTool(
      component === 'memos' ? 'memos_read_sek' : 'ai_requests_read_sek', {
        description: (component === 'memos' ? memoLabels.read : requestLabels.read).en,
        inputSchema, annotations,
      }, async request => {
        const memo = component === 'memos', supplied = memo ? memoRefusals : requestRefusals;
        try {
          const { limit, cursor } = inputSchema.parse(request);
          const args = { ...(limit === undefined ? {} : { limit }), ...(cursor === undefined ? {} : { cursor }) };
          const store = await this.store(), page = memo ? await store.listMemos(args) : await store.list(args);
          const notices: PersonLabel[] = [];
          const texts = memo ? memoNotices : requestNotices;
          if (!page.items.length && page.coverage.complete) notices.push(texts.empty);
          else notices.push(page.coverage.complete ? texts.ordering : texts.partialOrdering);
          if (!page.coverage.complete) notices.push(interpolate(supplied.partialList, page.coverage));
          if (page.coverage.limited) notices.push(interpolate(supplied.readLimit, page.coverage));
          const content = page.items.map(row => ({ ...row, ref: workspaceReadRef(row.path), name: basename(row.path),
            ...(!memo ? { actions: this.dispositionActions(row as RequestRow, store.workspaceRef) } : {}) }));
          const actions = [readAction(component, args, this.surface !== 'local-client'), ...(page.nextCursor ? [{ ...readAction(component, { ...args, cursor: page.nextCursor }, this.surface !== 'local-client'),
            name: `${component}.continue`, label: requestLabels.more }] : []),
            ...(memo && this.surface !== 'box-client' ? [{ name: 'memo.add', kind: 'operation', label: memoLabels.save, tool: 'memo_add_sek',
              ...actionForm(memoAddInput, memoFieldLabels), operationIdField: 'operationId', args: { workspaceRef: store.workspaceRef } }] : [])];
          return result({ ...this.envelope(), ...this.workspaceMember(store.workspaceRef), ok: true, scopeRef: 'scope:workspace', componentId: component, format: 'list', content,
            revision: hashBytes(JSON.stringify(page)), coverage: page.coverage, nextCursor: page.nextCursor, notices, actions,
            personView: { textFields: ['/notices'], initialView: 'generic' } });
        } catch (error) {
          const failure = this.failure(error, memo);
          if (failure.code === 'DRIVE_UNSUPPORTED') return result(failure);
          const personTexts = supplied.listingUnavailable;
          return result({ ...failure, personTexts, message: personTexts.sv });
        }
      });
    }
    if (this.surface !== 'box-shell') server.registerTool('next_step_sek', {
      description: requestLabels.nextStep.en, inputSchema: nextStepInput, annotations,
    }, async request => {
      try {
        const { limit, cursor } = nextStepInput.parse(request), store = await this.store();
        const args = { ...(limit === undefined ? {} : { limit }), ...(cursor === undefined ? {} : { cursor }) };
        const page = await store.list({ ...args, openOnly: true });
        const content = [];
        for (const row of page.items) {
          const targetStatus = await store.targetStatus(row.target);
          const personTexts = targetStatus.state === 'changed' ? requestNotices.targetChanged
            : targetStatus.state === 'missing' ? requestNotices.targetMissing
            : targetStatus.state === 'revision-unavailable' ? fileRevisionUnavailable : undefined;
          content.push({ ...row, ref: workspaceReadRef(row.path), actions: this.dispositionActions(row, store.workspaceRef),
            targetStatus: { ...targetStatus, ...(personTexts ? { personTexts } : {}) } });
        }
        const notices = !content.length && page.coverage.complete ? [requestNotices.noOpen]
          : [page.coverage.complete ? requestNotices.ordering : requestNotices.partialOrdering];
        if (!page.coverage.complete) notices.push(interpolate(requestRefusals.partialList, page.coverage));
        if (page.coverage.limited) notices.push(interpolate(requestRefusals.readLimit, page.coverage));
        const actions = page.nextCursor ? [{ name: 'next-step.continue', kind: 'read', tool: 'next_step_sek',
          label: requestLabels.more, ...actionForm(nextStepInput), args: { ...args, cursor: page.nextCursor } }] : [];
        return result({ ...this.envelope(), ...this.workspaceMember(store.workspaceRef), ok: true, workspaceRef: store.workspaceRef, content, coverage: page.coverage, nextCursor: page.nextCursor, notices, actions,
          personView: { textFields: notices.map((_, i) => `/notices/${i}`), initialView: 'generic' } });
      } catch (error) {
        const failure = this.failure(error);
        if (failure.code === 'DRIVE_UNSUPPORTED') return result(failure);
        const personTexts = requestRefusals.listingUnavailable;
        return result({ ...failure, personTexts, message: personTexts.sv });
      }
    });
  }
}
