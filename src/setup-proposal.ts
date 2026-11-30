/** Expected workspace questions retain their domain codes without presenting a failure. */
export function hasSetupProposal(reply?: { code?: unknown; proposal?: unknown; confirmation?: unknown }): boolean {
  if (!reply) return false;
  const confirmation = reply.confirmation;
  const hasToken = typeof confirmation === 'object' && confirmation !== null && 'token' in confirmation &&
    typeof confirmation.token === 'string' && confirmation.token.length > 0;
  if (reply.code === 'PARTIAL') return hasToken;
  return typeof reply.code === 'string' && ['ROOT_REQUIRED', 'LOCATION_REQUIRED', 'NEEDS_CONFIRMATION'].includes(reply.code) &&
    (typeof reply.proposal === 'object' && reply.proposal !== null || hasToken);
}
