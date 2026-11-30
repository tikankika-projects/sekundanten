/** Private delivery evidence from the resolved save; never added to a receipt or record. */
const names = new WeakMap<object, string>();
export function namedSave<T extends object>(reply: T, name: string | undefined): T {
  if (name !== undefined) names.set(reply, name);
  return reply;
}
export const savedName = (reply: object): string | undefined => names.get(reply);
