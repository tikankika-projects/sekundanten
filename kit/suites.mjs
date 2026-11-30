export function selectedSuites(suite) {
  if (!['all', 'init', 'read', 'shell-read', 'add'].includes(suite))
    throw new Error('Supply --source for the conformance kit checkout and --suite all, init, read, shell-read or add.');
  return suite === 'all' ? ['init', 'read', 'shell-read']
    : suite === 'read' ? ['read', 'shell-read'] : suite === 'add' ? [] : [suite];
}

export function suiteSurface(suite, profile, factory, makeFactory) {
  if (suite !== 'shell-read') return { profile, factory };
  const selected = { ...profile, ...profile.shellRead };
  return { profile: selected, factory: makeFactory(selected) };
}
