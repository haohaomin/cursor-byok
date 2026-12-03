export const maxSystemPromptBytes = 32 * 1024;

// Match Rust str::trim (Unicode White_Space); preserve a literal BOM.
export function trimSystemPrompt(text: string): string {
  return text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
}

export function systemPromptBytes(text: string): number {
  return new TextEncoder().encode(trimSystemPrompt(text)).length;
}
