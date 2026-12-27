import type { AliasInput } from "../../shared/api";

function cloneTargets(targets: AliasInput["targets"]): AliasInput["targets"] {
  return targets.map(target => ({ ...target, source: { ...target.source } }));
}

export function cloneAliasInput(input: AliasInput): AliasInput {
  return { ...input, targets: cloneTargets(input.targets) };
}

// An ordered target list is one editor intent. Its stable target IDs, source,
// enabled flag and order matter, but object key order does not.
function targetsKey(targets: AliasInput["targets"]): string {
  return JSON.stringify(targets.map(target => [
    target.id ?? null, target.source.type,
    target.source.type === "api" ? target.source.model_hash : target.source.model_id,
    target.enabled,
  ]));
}

export function rebaseAliasDraft(base: AliasInput, draft: AliasInput, latest: AliasInput): AliasInput {
  return {
    display_name: draft.display_name === base.display_name ? latest.display_name : draft.display_name,
    description: draft.description === base.description ? latest.description : draft.description,
    enabled: draft.enabled === base.enabled ? latest.enabled : draft.enabled,
    sticky: draft.sticky === base.sticky ? latest.sticky : draft.sticky,
    return_mode: draft.return_mode === base.return_mode ? latest.return_mode : draft.return_mode,
    targets: cloneTargets(targetsKey(draft.targets) === targetsKey(base.targets) ? latest.targets : draft.targets),
  };
}
