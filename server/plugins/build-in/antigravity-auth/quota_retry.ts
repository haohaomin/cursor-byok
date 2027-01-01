import { retryAfterDelayMs } from "cursor-byok:provider";

/** Numeric rate-limit hints are durations, even when they look like epoch timestamps. */
export function quotaRetryAtMs(
  error: string | undefined,
  previous: number | null | undefined,
  nowMs: number,
  retryAfter?: string,
): number {
  let longestDelay = 0;
  const add = (delay: number | null) => {
    if (delay !== null && delay > 0 && Number.isSafeInteger(nowMs + delay)) {
      longestDelay = Math.max(longestDelay, delay);
    }
  };
  add(retryAfterDelayMs(retryAfter, nowMs));
  let message = error ?? "";
  try {
    const root = object(JSON.parse(message));
    const status = object(root?.error) ?? root;
    message = typeof status?.message === "string" ? status.message : "";
    if (typeof status?.retry_after === "number") add(durationMs(String(status.retry_after)));
    for (const raw of Array.isArray(status?.details) ? status.details : []) {
      const detail = object(raw);
      if (detail?.["@type"] !== "type.googleapis.com/google.rpc.RetryInfo") continue;
      const delay = detail.retryDelay;
      // google.protobuf.Duration JSON is a seconds string with up to nine fractional digits.
      if (typeof delay === "string" && /^\d+(?:\.\d{1,9})?s$/.test(delay)) add(durationMs(delay));
    }
  } catch {
    // Non-JSON provider errors carry the reset hint in their text.
  }

  const hints =
    /\b(?:retry(?:_after|\s+after|\s+in)|resets?\s+(?:after|in))\s*[:=]?\s*((?:\d+(?:\.\d+)?\s*(?:ms|d|h|m|s)\s*)+|\d+(?:\.\d+)?)(?!\w|\.\d)/gi;
  for (const match of message.matchAll(hints)) add(durationMs(match[1].trim()));

  // A short retry suggestion cannot shorten a later reset or an existing cooldown.
  const delay = longestDelay || 60_000;
  const existing =
    typeof previous === "number" && Number.isSafeInteger(previous) && previous > nowMs
      ? previous
      : nowMs;
  return Math.max(existing, nowMs + Math.max(5_000, delay));
}

function durationMs(value: string): number | null {
  let milliseconds = 0;
  if (/^\d+(?:\.\d+)?$/.test(value)) {
    milliseconds = Number(value) * 1000;
  } else {
    if (!/^(?:\d+(?:\.\d+)?\s*(?:ms|d|h|m|s)\s*)+$/i.test(value)) return null;
    const units: Record<string, number> = {
      ms: 1,
      s: 1000,
      m: 60_000,
      h: 3_600_000,
      d: 86_400_000,
    };
    for (const match of value.matchAll(/(\d+(?:\.\d+)?)\s*(ms|d|h|m|s)/gi)) {
      milliseconds += Number(match[1]) * units[match[2].toLowerCase()];
    }
  }
  const rounded = Math.ceil(milliseconds);
  return Number.isSafeInteger(rounded) && rounded > 0 ? rounded : null;
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}
