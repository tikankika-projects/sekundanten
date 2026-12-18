import { NotesStore } from '../dist/notes-store.js';

process.once('message', async ({ root, request }) => {
  try {
    const store = new NotesStore({ root, workspaceRef: request.workspaceRef, language: 'en',
      caller: { route: 'shell', client: 'fabricated-reader' }, verifyWorkspace: async () => {} });
    process.send({ outcome: await store.add(request) }, () => process.disconnect());
  } catch (error) {
    process.send({ error: error.code ?? 'IO_ERROR' }, () => process.disconnect());
  }
});
