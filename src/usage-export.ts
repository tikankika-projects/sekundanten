/** Preserve each validated JSONL row's bytes, including whitespace and line endings. */
export function* usageLines(content: Buffer, validate: (value: unknown) => { at: string }) {
  new TextDecoder('utf-8', { fatal: true }).decode(content);
  let start = 0;
  while (start < content.length) {
    const offset = start, newline = content.indexOf(10, start), end = newline < 0 ? content.length : newline + 1;
    const line = content.subarray(start, end);
    start = end;
    if (!line.toString('utf8').trim()) continue;
    const row = validate(JSON.parse(line.toString('utf8')));
    yield { at: Date.parse(row.at), bytes: newline < 0 ? Buffer.concat([line, Buffer.from('\n')]) : line,
      start: offset, end, terminated: newline >= 0 };
  }
}

type Row<T> = { at: number; order: number; length: number; value: T };
const compare = <T>(a: Row<T>, b: Row<T>) => a.at - b.at || a.order - b.order;

/** Index the complete candidate set without retaining source buffers, then fill newest first. */
export class UsageExportRows<T> {
  private rows: Row<T>[] = [];
  private order = 0;
  constructor(private readonly maximum: number) {}
  add(row: { at: number; length: number; value: T }) { this.rows.push({ ...row, order: this.order++ }); }
  select() {
    const rows: Row<T>[] = [];
    let bytes = 0, truncated = false;
    for (const row of this.rows.sort((a, b) => compare(b, a))) {
      if (row.length > this.maximum - bytes) { truncated = true; continue; }
      rows.push(row); bytes += row.length;
    }
    return { rows: rows.sort(compare), entries: rows.length, bytes, truncated };
  }
}
