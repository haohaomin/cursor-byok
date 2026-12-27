import type { CursorPromptMode, CursorPromptSettings } from "../../shared/api";

export type CursorPromptDraftSession = {
  base: CursorPromptSettings;
  draft: CursorPromptSettings;
};

function copySettings(settings: CursorPromptSettings): CursorPromptSettings {
  return {
    enabled: settings.enabled,
    common_prefix: settings.common_prefix,
    modes: { ...settings.modes },
  };
}

export function createCursorPromptDraft(settings: CursorPromptSettings): CursorPromptDraftSession {
  return { base: copySettings(settings), draft: copySettings(settings) };
}

const missingMode = Symbol("missing cursor prompt override");
type ModeValue = string | typeof missingMode;

function modeValue(modes: CursorPromptSettings["modes"], mode: CursorPromptMode): ModeValue {
  return Object.hasOwn(modes, mode) ? modes[mode]! : missingMode;
}

function retainEdited<T>(base: T, draft: T, latest: T): T {
  return draft === base ? latest : draft;
}

export function rebaseCursorPromptDraft(
  { base, draft }: CursorPromptDraftSession,
  latest: CursorPromptSettings,
): CursorPromptDraftSession {
  const keys = new Set([
    ...Object.keys(base.modes),
    ...Object.keys(draft.modes),
    ...Object.keys(latest.modes),
  ] as CursorPromptMode[]);
  const modes: CursorPromptSettings["modes"] = {};
  for (const mode of keys) {
    const value = retainEdited(modeValue(base.modes, mode), modeValue(draft.modes, mode), modeValue(latest.modes, mode));
    if (value !== missingMode) modes[mode] = value;
  }
  return {
    base: copySettings(latest),
    draft: {
      enabled: retainEdited(base.enabled, draft.enabled, latest.enabled),
      common_prefix: retainEdited(base.common_prefix, draft.common_prefix, latest.common_prefix),
      modes,
    },
  };
}
