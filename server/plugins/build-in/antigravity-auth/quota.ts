import type { LocalizedText } from "cursor-byok:plugin";
import type { ResourceMetric } from "cursor-byok:resource";

type QuotaBucket = {
  remainingPercent: number;
  resetAtMs: number | null;
  label: string | null;
  disabled?: boolean;
};

export type AccountQuota = {
  planLabel: string | null;
  limitReached: boolean;
  coolingUntilMs: number | null;
  updatedAtMs: number;
  buckets: Record<string, QuotaBucket>;
};

const LABELS = new Map<string, LocalizedText>([
  ["gemini-5h", { "en-US": "Gemini (5h)", "zh-CN": "Gemini（5 小时）" }],
  ["gemini-weekly", { "en-US": "Gemini (Weekly)", "zh-CN": "Gemini（每周）" }],
  ["3p-5h", { "en-US": "Claude (5h)", "zh-CN": "Claude（5 小时）" }],
  ["3p-weekly", { "en-US": "Claude (Weekly)", "zh-CN": "Claude（每周）" }],
]);

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function parseQuotaSummary(root: Record<string, unknown>): AccountQuota["buckets"] {
  if (!Array.isArray(root.groups)) throw new Error("Google quota response is missing groups");
  const buckets = new Map<string, QuotaBucket>();
  for (const group of root.groups) {
    const list = object(group)?.buckets;
    if (!Array.isArray(list)) throw new Error("Google quota response has an invalid group");
    for (const raw of list) {
      const bucket = object(raw);
      const id = typeof bucket?.bucketId === "string" ? bucket.bucketId.trim() : "";
      const fraction = bucket?.remainingFraction;
      if (
        !id || typeof fraction !== "number" || !Number.isFinite(fraction) ||
        fraction < 0 || fraction > 1 || buckets.has(id) ||
        (bucket?.disabled !== undefined && typeof bucket.disabled !== "boolean")
      ) {
        throw new Error("Google quota response has an invalid or duplicate bucket");
      }
      const resetAtMs = typeof bucket?.resetTime === "string" ? Date.parse(bucket.resetTime) : NaN;
      buckets.set(id, {
        remainingPercent: Math.round(fraction * 100),
        resetAtMs: Number.isFinite(resetAtMs) ? resetAtMs : null,
        label: typeof bucket?.displayName === "string" ? bucket.displayName.trim() || null : null,
        ...(bucket?.disabled === true ? { disabled: true } : {}),
      });
    }
  }
  return Object.fromEntries(buckets);
}

export function hasAllQuotaWindows(buckets: AccountQuota["buckets"]): boolean {
  return [...LABELS.keys()].every((id) => Object.hasOwn(buckets, id));
}

export function mergeQuotaBuckets(
  previous: AccountQuota["buckets"],
  next: AccountQuota["buckets"],
): AccountQuota["buckets"] {
  const buckets = new Map(Object.entries(previous));
  for (const [id, bucket] of Object.entries(next)) {
    const old = buckets.get(id);
    if (
      !old || (!old.disabled && (bucket.disabled || bucket.remainingPercent < old.remainingPercent))
    ) {
      buckets.set(id, bucket);
    }
  }
  return Object.fromEntries(buckets);
}

export function accountMetrics(quota: AccountQuota | null): ResourceMetric[] {
  const buckets = new Map(Object.entries(quota?.buckets ?? {}));
  const known = [...LABELS.keys()].filter((id) => buckets.has(id));
  const unknown = [...buckets.keys()].filter((id) => !LABELS.has(id)).sort();
  return [...known, ...unknown].map((id) => {
    const bucket = buckets.get(id)!;
    let label = LABELS.get(id) ?? bucket.label ?? id;
    if (bucket.disabled) {
      label = {
        "en-US": `${typeof label === "string" ? label : label["en-US"]} (Unavailable)`,
        "zh-CN": `${typeof label === "string" ? label : label["zh-CN"]}（不可用）`,
      };
    }
    return {
      id,
      label,
      unit: "percent",
      value: bucket.disabled ? 0 : bucket.remainingPercent,
      ...(bucket.resetAtMs !== null ? { resetAtMs: bucket.resetAtMs } : {}),
    };
  });
}
