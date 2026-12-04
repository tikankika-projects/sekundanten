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
