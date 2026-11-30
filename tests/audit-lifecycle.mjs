// Awaiting a cancelled Node subtest alone does not wait for its async callback.
export async function settledAuditTest(t, name, options, action) {
  t.signal.throwIfAborted();
  let pending;
  try {
    await t.test(name, options, context => {
      pending = Promise.resolve().then(() => action(context));
      return pending;
    });
  } finally {
    // The runner records callback failures. Wait for cleanup without reporting them twice.
    await pending?.catch(() => undefined);
  }
  t.signal.throwIfAborted();
}
