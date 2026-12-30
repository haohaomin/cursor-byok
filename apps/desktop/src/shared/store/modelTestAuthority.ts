import type { Model } from "../api";

type TestScopeInput = Pick<Model, "model_hash" | "created_at_ms" | "type" | "max_completion_tokens" | "anthropic_max_tokens">;
export type OrdinaryModelTestScope = Readonly<{
  createdAtMs: number;
  type: Model["type"];
  maxOutputTokens: number;
}>;

export function configuredModelTestMax(model: TestScopeInput): number {
  return (model.type === "anthropic"
    ? model.anthropic_max_tokens ?? model.max_completion_tokens
    : model.max_completion_tokens) ?? 65_536;
}

export function reconcileModelTestScopes(
  previous: ReadonlyMap<string, OrdinaryModelTestScope>,
  models: readonly TestScopeInput[],
): ReadonlyMap<string, OrdinaryModelTestScope> {
  const next = new Map<string, OrdinaryModelTestScope>();
  for (const model of models) {
    const old = previous.get(model.model_hash);
    const maxOutputTokens = configuredModelTestMax(model);
    const scope = old && old.createdAtMs === model.created_at_ms
      && old.type === model.type && old.maxOutputTokens === maxOutputTokens
      ? old : { createdAtMs: model.created_at_ms, type: model.type, maxOutputTokens };
    next.set(model.model_hash, scope);
  }
  return previous.size === next.size
    && [...next].every(([id, scope]) => previous.get(id) === scope) ? previous : next;
}
