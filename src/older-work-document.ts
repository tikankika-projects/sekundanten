import { isAlias, isMap, visit } from 'yaml';
import { documentLimit, hashBytes, isUuid, ownWorkFrontmatter, refuse } from './own-work-document.js';

/** Read-only view of the former sek mapping. Never supplies mutation or save evidence. */
export class OlderWorkDocument {
  readonly id: string;
  readonly body: string;
  readonly properties: Record<string, unknown>;
  constructor(bytes: Buffer) {
    if (bytes.length > documentLimit) refuse('DOCUMENT_TOO_LARGE');
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { refuse('INVALID_UTF8'); }
    const { yaml, bodyOffset } = ownWorkFrontmatter(text);
    if (yaml.errors.length || yaml.warnings.length || !isMap(yaml.contents)) refuse('OLD_DOCUMENT_FORMAT');
    visit(yaml, (_, node) => {
      if (isAlias(node) || isMap(node) && node.items.some(pair => !pair.key || typeof (pair.key as { value?: unknown }).value !== 'string')) refuse('OLD_DOCUMENT_FORMAT');
    });
    const values = yaml.toJS({ maxAliasCount: 0 }) as Record<string, unknown>;
    const metadata = values.sek;
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) refuse('OLD_DOCUMENT_FORMAT');
    const old = metadata as Record<string, unknown>;
    if (old.format !== 1n || !isUuid(old.document_id) || !Array.isArray(old.blocks)) refuse('OLD_DOCUMENT_FORMAT');
    for (const block of old.blocks) {
      if (!block || typeof block !== 'object' || Array.isArray(block) || !isUuid(block.id) || typeof block.content_sha256 !== 'string' ||
          typeof block.origin !== 'string' || typeof block.basis !== 'string' || !Array.isArray(block.source_refs)) refuse('OLD_DOCUMENT_FORMAT');
    }
    this.id = old.document_id;
    // A declared ID needs one ordered pair. Repeats, missing halves and overlapping pairs remain authored text.
    const declared = new Map<string, string | undefined>();
    for (const block of old.blocks) declared.set(block.id, declared.has(block.id) ? undefined : block.content_sha256);
    const body = text.slice(bodyOffset), marker = /^<!-- sek:block:([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}):(start|end) -->(?:\r?\n|$)/gm;
    const lines = new Map<string, { id: string; kind: string; start: number; end: number }[]>();
    for (const match of body.matchAll(marker)) {
      if (!declared.has(match[1]!)) continue;
      const entries = lines.get(match[1]!) ?? [];
      entries.push({ id: match[1]!, kind: match[2]!, start: match.index, end: match.index + match[0].length }); lines.set(match[1]!, entries);
    }
    const pairs = [...lines.values()].filter(entries => entries.length === 2 && entries[0]!.kind === 'start' && entries[1]!.kind === 'end');
    const ambiguous = new Set<number>();
    for (let left = 0; left < pairs.length; left++) for (let right = left + 1; right < pairs.length; right++) {
      const a = pairs[left]!, b = pairs[right]!;
      if (a[0]!.start < b[1]!.end && b[0]!.start < a[1]!.end) { ambiguous.add(left); ambiguous.add(right); }
    }
    // Hash before line-ending conversion, exactly as the former reader hashed the stored UTF-8 content.
    const structural = new Set(pairs.flatMap((pair, index) => !ambiguous.has(index) &&
      hashBytes(body.slice(pair[0]!.end, pair[1]!.start)) === declared.get(pair[0]!.id) ? pair.map(line => line.start) : []));
    this.body = body.replace(marker, (line, _id: string, _kind: string, offset: number) => structural.has(offset) ? '' : line).replaceAll('\r\n', '\n');
    if (this.body.includes('\r')) refuse('OLD_DOCUMENT_FORMAT');
    this.properties = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(values).filter(([key]) => key !== 'sek')), (_key, value) =>
      typeof value === 'bigint' ? value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : { unsupportedInteger: String(value) }
        : typeof value === 'number' && !Number.isFinite(value) ? { unsupportedScalar: String(value) } : value));
  }
  validateIdentity(id: string) { if (this.id !== id) refuse('IDENTITY_CHANGED'); }
}
