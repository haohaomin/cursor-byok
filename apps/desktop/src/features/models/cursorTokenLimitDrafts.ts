export type CursorTokenLimitField = "context_window_tokens" | "max_completion_tokens" | "anthropic_max_tokens" | "thinking_budget_tokens";

export type CursorTokenLimitEdit = { value: string; badInput: boolean };

export function isPositiveSafeTokenLimit(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

// undefined is an invalid edit; null is an intentional use of the default.
export function parseCursorTokenLimit({ value, badInput }: CursorTokenLimitEdit): number | null | undefined {
  if (badInput) return undefined;
  if (value === "") return null;

  const parsed = Number(value);
  if (!isPositiveSafeTokenLimit(parsed)) return undefined;

  // Number can round a fractional spelling to a safe integer. Check that
  // every decimal place remaining after the exponent is actually zero.
  const parts = /^\+?(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(value);
  if (!parts) return undefined;
  const fraction = parts[2] ?? parts[3] ?? "";
  const digits = (parts[1] ?? "") + fraction;
  const decimalPlaces = fraction.length - Number(parts[4] ?? 0);
  let end = digits.length;
  while (end > 0 && digits[end - 1] === "0") end--;
  return decimalPlaces <= digits.length - end ? parsed : undefined;
}
