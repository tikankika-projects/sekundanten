/** Private read evidence: never serialised into a tool reply or derived from raw arguments by the logger. */
const paths = new WeakMap<object, string>();
export function resolvedRead<T extends object>(reply: T, path: string | undefined): T {
  if (path) paths.set(reply, path);
  return reply;
}
export function resolvedReadPath(reply: unknown): string | undefined {
  return reply && typeof reply === 'object' ? paths.get(reply) : undefined;
}

export function carryResolvedRead<T extends object>(from: unknown, to: T): T {
  return resolvedRead(to, resolvedReadPath(from));
}
