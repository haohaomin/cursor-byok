import type { ModelInput } from "../../shared/api";
import type { CursorModelDraft } from "./CursorModelEditor";
import { parseCursorTokenLimit } from "./cursorTokenLimitDrafts.ts";

type OwnedFields = Pick<ModelInput, "system_prompt_enabled" | "system_prompt" | "system_prompt_position" | "max_completion_tokens">;

function promptEqual(a: OwnedFields, b: OwnedFields): boolean {
  return a.system_prompt_enabled === b.system_prompt_enabled &&
    a.system_prompt === b.system_prompt && a.system_prompt_position === b.system_prompt_position;
}

function maxTokenValue(draft: CursorModelDraft): number | null | undefined {
  const edit = draft.tokenLimitEdits.max_completion_tokens;
  return edit === undefined ? draft.model.max_completion_tokens : parseCursorTokenLimit(edit);
}

// Deliberately only these independent model-owned groups: the prompt tuple
// and OpenAI max-output tokens. Do not normalize/overwrite unrelated raw
// JSON, invalid numeric input, connection credentials or model identity.
export function rebaseModelOwnedDraft(base: OwnedFields, draft: CursorModelDraft, latest: OwnedFields): CursorModelDraft {
  let model = draft.model;
  let tokenLimitEdits = draft.tokenLimitEdits;
  if (promptEqual(base, draft.model) && !promptEqual(latest, draft.model)) {
    model = { ...model, system_prompt_enabled: latest.system_prompt_enabled,
      system_prompt: latest.system_prompt, system_prompt_position: latest.system_prompt_position };
  }
  const value = maxTokenValue(draft);
  if (value !== undefined && value === base.max_completion_tokens && value !== latest.max_completion_tokens) {
    model = { ...model, max_completion_tokens: latest.max_completion_tokens };
    if (tokenLimitEdits.max_completion_tokens !== undefined) {
      tokenLimitEdits = { ...tokenLimitEdits };
      delete tokenLimitEdits.max_completion_tokens;
    }
  }
  return model === draft.model && tokenLimitEdits === draft.tokenLimitEdits ? draft
    : { ...draft, model, tokenLimitEdits };
}


// A successful own receipt is different from an external concurrent edit.
// Preserve each field or raw input actually changed after dispatch, otherwise
// adopt the confirmed value, including the backing value for an invalid late
// numeric draft. This avoids resurrecting an old group during the next Save.
export function projectModelOwnedReceipt(submitted: CursorModelDraft, current: CursorModelDraft, receipt: OwnedFields): CursorModelDraft {
  const old = submitted.model;
  const live = current.model;
  const enabled = live.system_prompt_enabled === old.system_prompt_enabled ? receipt.system_prompt_enabled : live.system_prompt_enabled;
  const prompt = live.system_prompt === old.system_prompt ? receipt.system_prompt : live.system_prompt;
  const position = live.system_prompt_position === old.system_prompt_position ? receipt.system_prompt_position : live.system_prompt_position;
  const backingChanged = live.max_completion_tokens !== old.max_completion_tokens;
  const tokens = backingChanged ? live.max_completion_tokens : receipt.max_completion_tokens;
  const previousEdit = submitted.tokenLimitEdits.max_completion_tokens;
  const currentEdit = current.tokenLimitEdits.max_completion_tokens;
  const rawChanged = previousEdit?.value !== currentEdit?.value || previousEdit?.badInput !== currentEdit?.badInput ||
    (previousEdit === undefined) !== (currentEdit === undefined);
  let tokenLimitEdits = current.tokenLimitEdits;
  if (!rawChanged && !backingChanged && currentEdit && parseCursorTokenLimit(currentEdit) !== tokens) {
    tokenLimitEdits = { ...tokenLimitEdits };
    delete tokenLimitEdits.max_completion_tokens;
  }
  const model = enabled === live.system_prompt_enabled && prompt === live.system_prompt &&
    position === live.system_prompt_position && tokens === live.max_completion_tokens ? live : {
      ...live, system_prompt_enabled: enabled, system_prompt: prompt, system_prompt_position: position,
      max_completion_tokens: tokens,
    };
  return model === live && tokenLimitEdits === current.tokenLimitEdits ? current : { ...current, model, tokenLimitEdits };
}
