import { useRef } from "react";
import type { ModelInput, ModelType } from "../../shared/api";
import { matchesPresetEndpoint, presetEndpoint, type ModelPreset } from "../../shared/utils/modelPresets";

type Generated = { preset: ModelPreset; type: ModelType; name: boolean; context: boolean; output: boolean };

// Only defaults set by a preset in the current editing session may track a sibling model.
export function usePresetModelMetadata<T extends { model: ModelInput }>(draft: T, commit: (next: T) => void) {
  const generated = useRef<Generated | null>(null);
  const rememberPreset = (preset: ModelPreset) => {
    const first = preset.models[0];
    generated.current = first ? { preset, type: draft.model.type, name: true,
      context: first.context_window_tokens !== null, output: first.max_output_tokens !== null } : null;
  };
  const onChange = (next: T) => {
    const owner = generated.current;
    if (!owner) return commit(next);
    const before = draft.model, after = next.model;
    if (after.type !== owner.type || !matchesPresetEndpoint(presetEndpoint(owner.preset, owner.type), after.base_url)) {
      generated.current = null;
      return commit(next);
    }
    const output = owner.type === "openai" ? "max_completion_tokens" : "anthropic_max_tokens";
    if (before.display_name !== after.display_name) owner.name = false;
    if (before.context_window_tokens !== after.context_window_tokens) owner.context = false;
    if (before[output] !== after[output]) owner.output = false;
    const selected = before.model_id !== after.model_id && owner.preset.models.find((item) => item.model_id === after.model_id);
    if (!selected) return commit(next);
    commit({ ...next, model: { ...after,
      ...(owner.name ? { display_name: selected.display_name } : {}),
      ...(owner.context ? { context_window_tokens: selected.context_window_tokens } : {}),
      ...(owner.output ? { [output]: selected.max_output_tokens } : {}),
    } });
  };
  const batchDrafts = (modelIds: string[]): T[] => modelIds.map((model_id) => {
    const model = { ...draft.model, model_id };
    const owner = generated.current;
    if (!owner) return { ...draft, model };
    const output = owner.type === "openai" ? "max_completion_tokens" : "anthropic_max_tokens";
    const selected = owner.preset.models.find((item) => item.model_id === model_id);
    // Apply only fields owned by this editing session. Unlike a manual model
    // rename, each discovered batch member needs its own generated defaults.
    // An unknown model must not inherit another model's advertised limits.
    return { ...draft, model: { ...model,
      ...(owner.name ? { display_name: selected?.display_name ?? model_id } : {}),
      ...(owner.context ? { context_window_tokens: selected?.context_window_tokens ?? null } : {}),
      ...(owner.output ? { [output]: selected?.max_output_tokens ?? null } : {}),
    } };
  });
  return { rememberPreset, onChange, batchDrafts };
}
