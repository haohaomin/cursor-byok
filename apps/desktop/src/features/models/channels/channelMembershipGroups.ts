// Index the catalogue membership snapshot once, keeping catalogue row order.
export function groupModelsByMembership<T extends { readonly model_hash: string }>(
  models: readonly T[],
  channels: readonly { readonly model_hashes: readonly string[] }[],
): { groups: T[][]; unassigned: T[] } {
  const groups = channels.map((): T[] => []);
  const byHash = new Map<string, number[]>();
  for (const [index, channel] of channels.entries()) {
    // Membership used to be an includes() predicate. Keep that boolean
    // meaning even if a snapshot supplies repeated membership entries.
    for (const hash of new Set(channel.model_hashes)) {
      const indexes = byHash.get(hash);
      if (indexes) indexes.push(index);
      else byHash.set(hash, [index]);
    }
  }
  const unassigned: T[] = [];
  for (const model of models) {
    const indexes = byHash.get(model.model_hash);
    if (!indexes) unassigned.push(model);
    else for (const index of indexes) groups[index].push(model);
  }
  return { groups, unassigned };
}
