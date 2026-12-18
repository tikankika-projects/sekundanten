import { publishedUsageEdit } from './usage-observation.js';
import { withHostConfirmationFallback } from './confirmation.js';
import { contextMethodAction } from './shell-declarations.js';
import { supportedLocation, unsupportedDrive } from './platform.js';
import { driveUnsupported, personLanguage } from './person-texts.js';
import { workspaceContractVersion } from './workspace-contract.js';
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { fail } from "./errors.js";
import { inputErrorsSchema, setupInputRefusal } from "./setup-input.js";
import type { InitConfig } from "./init-workspace.js";

import { contextRequestKeys } from './tool-inputs.js';
export { contextRequestKeys } from './tool-inputs.js';

/** Supplied by the service only when the connected host declares elicitation support. */
export type AskContext = (question: { workspaceRef: string; documents: { id: string; label: string }[]; selectedText?: string }) => Promise<"accept" | "decline" | "cancel">;
const completenessSchema = z.object({ state: z.enum(["not_started", "draft", "complete", "unknown"]), missing: z.array(z.string()) });
const documentSchema = z.object({ id: z.string(), label: z.string(), kind: z.string() });
const textSchema = z.object({ sv: z.string(), en: z.string() });
const guideSchema = z.array(z.object({ text: textSchema, actionName: z.string().optional() }));
const actionsSchema = z.array(z.object({ name: z.string(), kind: z.enum(['read', 'operation', 'lookup', 'replay']),
  label: textSchema, tool: z.string(), inputSchema: z.record(z.string(), z.unknown()),
  fieldLabels: z.record(z.string(), textSchema), args: z.record(z.string(), z.unknown()).optional() }));
/** The runner's context.init reply row, with actionable input detail and the service instance. */
export const contextReplySchema = z.object({
  personTexts: textSchema.optional(),
  loggingNotice: textSchema.optional(),
  ok: z.boolean(), service: z.string(), version: z.string(), extension: z.string(), contractVersion: z.string(),
  recordedMode: z.enum(["local", "box"]).nullable().optional(),
  instance: z.string().optional(), mode: z.enum(["local", "box"]), workspace: z.object({ ref: z.string().nullable() }),
  created: z.array(documentSchema), existing: z.array(documentSchema), completeness: completenessSchema,
  guide: guideSchema.optional(), actions: actionsSchema.optional(), personLanguage: z.string().nullable().optional(), language: z.string().optional(),
  confirmedBy: z.enum(["host", "token"]).optional(), confirmation: z.object({ token: z.string() }).optional(),
  code: z.string().optional(), step: z.string().optional(), message: z.string().optional(), effect: z.enum(["none", "unknown"]).optional(),
  inputErrors: inputErrorsSchema.optional(),
});
export type ContextReply = z.infer<typeof contextReplySchema>;
export interface ContextDescription {
  completeness: z.infer<typeof completenessSchema>;
  component: { id: "context"; kind: "context"; label: string; folder: string; documents: (z.infer<typeof documentSchema> & { present: boolean })[];
    guide?: z.infer<typeof guideSchema>; actions?: z.infer<typeof actionsSchema> };
}
/** The guide's arguments in the file are completed with the running release identity, which support_prepare needs. */
const declarationSchema = z.object({
  component: z.object({ id: z.literal("context"), kind: z.literal("context"), label: z.string(), folder: z.string() }),
  documents: z.array(z.object({ id: z.string(), label: z.string(), kind: z.string(), path: z.string(), template: z.string(), required: z.boolean(), approvalRequired: z.boolean() })),
  creationPolicy: z.object({ trigger: z.literal('missing-required'), include: z.literal('all-missing') }),
  approvalPolicy: z.object({ missing: z.literal('pending'), nonBoolean: z.literal('pending'), error: z.literal('unknown') }),
  presencePolicy: z.object({ unreadableInDescribe: z.literal('missing') }),
  routePresentation: z.object({ label: textSchema, args: z.object({ id: z.string() }), routes: z.array(z.enum(["claude", "nova"])) }),
});
export async function loadContextDeclaration(packageRoot: string) {
  return declarationSchema.parse(JSON.parse(await readFile(join(packageRoot, 'context-declaration.json'), 'utf8')));
}
type Declaration = Omit<z.infer<typeof declarationSchema>, 'routePresentation'>;
interface Runner {
  validateDeclaration(declaration: object, config: object): object;
  initContext(config: object, root: string, declaration: object, request: unknown,
    host: { askHost?: AskContext; route?: "claude" | "nova" }): Promise<ContextReply>;
  describeContext(config: object, root: string, declaration: object, options: { route?: "claude" | "nova" }): Promise<ContextDescription>;
}

/**
 * Step 2, "Min riktning": the vendored context runner with Sekundanten's declaration from context-declaration.json.
 * The runner creates only her two starting documents from templates step 1 installed, on her explicit yes. No approval
 * record exists yet, so no approval callback is passed and completeness stops at draft.
 */
export class ContextInit {
  private pending: Promise<unknown> = Promise.resolve();
  private readonly contextConfig: InitConfig;
  private constructor(private readonly runner: Runner, private readonly config: InitConfig, readonly declaration: Declaration,
    private readonly presentation: z.infer<typeof declarationSchema>['routePresentation'], private readonly releaseIdentity: string) {
    // Keep context wording separate and the mutable session language live throughout confirmation.
    this.contextConfig = { ...config, get personLanguage() { return config.personLanguage; },
      personTexts: { ...config.personTexts, codes: config.personTexts.contextCodes } };
  }

  static async configure(packageRoot: string, config: InitConfig, releaseIdentity: string) {
    const runner = await import(pathToFileURL(join(packageRoot, "vendor/init-basis/context.mjs")).href) as Runner;
    const parsed = await loadContextDeclaration(packageRoot);
    const { routePresentation, ...declaration } = parsed;
    try { runner.validateDeclaration(declaration, config); }
    catch { fail("LAYOUT_INVALID", "The context declaration does not fit the workspace layout."); }
    return new ContextInit(runner, config, declaration, routePresentation, releaseIdentity);
  }

  /** Presentation stays outside the creation declaration and its confirmation digest. */
  private routePresentation(route: 'claude' | 'nova') {
    if (!this.presentation.routes.includes(route)) return { guide: [], actions: [] };
    return { guide: [{ text: this.presentation.label, actionName: 'support_prepare' }],
      actions: [contextMethodAction(this.presentation.label, this.presentation.args, this.releaseIdentity)] };
  }

  /** Calls within one instance run one at a time. Without a bound workspace the runner answers NOT_INITIALISED. */
  run(root: string | undefined, request: unknown, askHost?: AskContext): Promise<ContextReply> {
    const reply = this.pending.then(async () => {
      if (process.platform === 'win32') {
        try {
          for (const location of [this.config.stateDir, this.config.allowedRoot, root,
            ...(root ? [...this.config.layout.folders, ...this.declaration.documents.flatMap(doc => [doc.path, doc.template])].map(path => join(root, path)) : [])])
            if (location) await supportedLocation(location);
        } catch (error) {
          if (!unsupportedDrive(error)) throw error;
          return { ok: false, service: this.config.service, version: this.config.version, extension: this.config.extension,
            contractVersion: workspaceContractVersion, mode: this.config.mode, workspace: { ref: null }, created: [], existing: [],
            completeness: { state: "unknown" as const, missing: this.declaration.documents.filter(doc => doc.required).map(doc => doc.id) },
            code: "DRIVE_UNSUPPORTED", message: driveUnsupported.sv, effect: "none" as const };
        }
      }
      // Let the runner build its existing INVALID_INPUT reply before any confirmation or write.
      const checkedRequest = setupInputRefusal(request, contextRequestKeys).inputErrors.length ? {} : request;
      const result = { ...await withHostConfirmationFallback(host => this.runner.initContext(this.contextConfig,
        root ?? "", this.declaration, checkedRequest, host ? { askHost: host, route: "claude" } : { route: "claude" }), askHost, (request as { confirm?: unknown } | null)?.confirm),
        ...this.routePresentation('claude') };
      for (const created of result.created ?? []) {
        const declared = this.declaration.documents.find(document => document.id === created.id);
        if (declared) publishedUsageEdit('added', declared.kind === 'riktning-kontext' ? 'riktning-kontext' : declared.kind === 'manifest' ? 'manifest' : 'unknown');
      }
      if (result.code && ['NEEDS_CONFIRMATION', 'CONFIRMATION_TOKEN_REQUIRED', 'CONFIRMATION_INVALID', 'DECLINED'].includes(result.code))
        return { ...result, personTexts: result.personTexts ?? this.config.personTexts.contextCodes[result.code] };
      if (result.code === "DRIVE_UNSUPPORTED") return { ...result, message: driveUnsupported.sv, language: 'sv' };
      if (result.code !== "INVALID_INPUT") return result;
      // Add actionable detail to the runner's refusal without changing its validation or confirmation flow.
      const refusal = setupInputRefusal(request, contextRequestKeys), language = personLanguage(this.config.personLanguage);
      const personTexts = { sv: refusal.message, en: setupInputRefusal(request, contextRequestKeys, 'en').message };
      return { ...result, ...refusal, personTexts, message: personTexts[language], language };
    }).catch(error => {
      if (!unsupportedDrive(error)) throw error;
      // A runner failure may follow publication; no completed effect can be claimed.
      return { ok: false, service: this.config.service, version: this.config.version, extension: this.config.extension,
        contractVersion: workspaceContractVersion, mode: this.config.mode, workspace: { ref: null }, created: [], existing: [],
        completeness: { state: "unknown" as const, missing: this.declaration.documents.filter(doc => doc.required).map(doc => doc.id) },
        code: "DRIVE_UNSUPPORTED", message: driveUnsupported.sv, effect: "unknown" as const };
    });
    this.pending = reply.catch(() => undefined);
    return reply;
  }

  /** The same read-only judgement init returns; without a workspace it is not_started. The guide is offered on the claude route only. */
  async describe(root: string | undefined, route: "claude" | "nova"): Promise<ContextDescription> {
    const reply = await this.runner.describeContext(this.contextConfig, root ?? "", this.declaration, { route });
    return { ...reply, component: { ...reply.component, ...this.routePresentation(route) } };
  }

  /** Starting a conversation observes document presence, independently of approval. Unreadable is not missing. */
  async startPresence(root: string): Promise<'present' | 'missing' | 'unknown'> {
    try {
      const reply = await this.runner.describeContext(this.contextConfig, root,
        { ...this.declaration, presencePolicy: { unreadableInDescribe: 'unknown' } }, { route: 'nova' });
      if (reply.completeness.state === 'unknown') return 'unknown';
      return reply.component.documents.every(document => document.present) ? 'present' : 'missing';
    } catch { return 'unknown'; }
  }
}
