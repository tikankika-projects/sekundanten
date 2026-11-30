/** Keep the first failure; a later cleanup failure is available only as non-enumerable diagnostic evidence. */
export async function withCleanup<T>(action: () => Promise<T>, cleanup: () => Promise<unknown>): Promise<T> {
  let failed = false, original: unknown;
  try { return await action(); }
  catch (error) { failed = true; original = error; throw error; }
  finally {
    try { await cleanup(); }
    catch (cleanupError) {
      if (!failed) throw cleanupError;
      if (original instanceof Error) {
        try { Object.defineProperty(original, 'cleanupError', { value: cleanupError, configurable: true }); }
        catch { /* Frozen errors still retain the original failure. */ }
      }
    }
  }
}
