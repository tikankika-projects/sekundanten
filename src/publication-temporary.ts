import { createHash } from 'node:crypto';

const destinationDigest = (destination: string) => createHash('sha256').update(destination).digest();
const shortDigest = (destination: string) => destinationDigest(destination).subarray(0, 16).toString('base64url');
// The prefix withholds private files; a UUID nonce prevents competing writers sharing a name.
// A 128-bit destination digest binds the publication pair; held file identities still prove ownership.
export const publicationName = (destination: string, token: string) =>
  `.p-${Buffer.from(token.replaceAll('-', ''), 'hex').toString('base64url')}-${shortDigest(destination)}`;
export const temporaryName = (name: string) => /^[0-9a-f-]{36}\.json\.pending-[0-9a-f-]{36}$/i.test(name) || /^\.p-[A-Za-z0-9_-]{22}-[A-Za-z0-9_-]{22}$/i.test(name) || /^\.(?:pending|replacement)-[0-9a-f-]{36}(?:-[A-Za-z0-9_-]+)?$/i.test(name);
export const publicationTemporary = (name: string, destination: string) => {
  const compact = /^\.p-[A-Za-z0-9_-]{22}-([A-Za-z0-9_-]{22})$/i.exec(name)?.[1];
  if (compact) return compact === shortDigest(destination);
  const suffix = /^\.pending-[0-9a-f-]{36}-([A-Za-z0-9_-]+)$/i.exec(name)?.[1];
  return suffix === 'sha256-' + destinationDigest(destination).toString('base64url') || suffix === Buffer.from(destination).toString('base64url');
};
