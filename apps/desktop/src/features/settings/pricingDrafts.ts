import type { ModelTokenPricing, TokenPricingSettings } from "../../shared/api";

export type PricingDraft = {
  input_per_million: string;
  output_per_million: string;
  cache_read_per_million: string;
  cache_write_per_million: string;
};

export function toDraft(pricing: TokenPricingSettings): PricingDraft {
  return {
    input_per_million: String(pricing.input_per_million),
    output_per_million: String(pricing.output_per_million),
    cache_read_per_million: String(pricing.cache_read_per_million),
    cache_write_per_million: String(pricing.cache_write_per_million),
  };
}

export function isValidPrice(value: string) {
  const price = Number(value);
  return value.trim() !== "" && Number.isFinite(price) && price >= 0;
}

function parsePrice(value: string, label: string) {
  if (!isValidPrice(value)) {
    throw new Error(t("{label}必须是非负数", { label }));
  }
  return Number(value);
}

export function toSettings(draft: PricingDraft): TokenPricingSettings {
  return {
    input_per_million: parsePrice(draft.input_per_million, t("输入价格")),
    output_per_million: parsePrice(draft.output_per_million, t("输出价格")),
    cache_read_per_million: parsePrice(draft.cache_read_per_million, t("缓存读取价格")),
    cache_write_per_million: parsePrice(draft.cache_write_per_million, t("缓存写入价格")),
  };
}

// An absent key inherits the live global draft; only editing a row creates an override.
export function overrideDrafts(saved: ModelTokenPricing[]): Record<string, PricingDraft> {
  return Object.fromEntries(saved.map(entry => [entry.model_hash, toDraft(entry)]));
}

export function modelOverrides(drafts: Record<string, PricingDraft>): ModelTokenPricing[] {
  return Object.entries(drafts)
    .map(([model_hash, draft]) => ({ model_hash, ...toSettings(draft) }));
}

export type PricingDraftSnapshot = {
  global: PricingDraft;
  models: Record<string, PricingDraft>;
};

const pricingFields: Array<keyof PricingDraft> = [
  "input_per_million", "output_per_million", "cache_read_per_million", "cache_write_per_million",
];

function samePrice(first: string, second: string) {
  if (first === second) return true;
  const a = Number(first), b = Number(second);
  return first.trim() !== "" && second.trim() !== "" && Number.isFinite(a) && a >= 0 && a === b;
}

function rebasePrices(base: PricingDraft, edited: PricingDraft, confirmed: PricingDraft | undefined) {
  if (!confirmed) return edited;
  const result = { ...confirmed };
  for (const field of pricingFields) {
    // Keep the exact typed representation while the confirmed price has
    // not changed. On a conflicting refresh, a formatting-only edit is not
    // a request to restore the earlier numeric value.
    if (samePrice(base[field], confirmed[field]) || !samePrice(base[field], edited[field])) result[field] = edited[field];
  }
  return result;
}

// Apply the editor's changes to the latest known snapshot before rendering
// and saving the full atomic payload. Absence is an intentional clear only
// when the editor began with that override.
export function rebasePricingDraft(base: PricingDraftSnapshot, edited: PricingDraftSnapshot, confirmed: PricingDraftSnapshot): PricingDraftSnapshot {
  const keys = new Set([...Object.keys(base.models), ...Object.keys(edited.models), ...Object.keys(confirmed.models)]);
  const rows: Array<[string, PricingDraft]> = [];
  for (const key of keys) {
    const before = Object.hasOwn(base.models, key) ? base.models[key] : undefined;
    const local = Object.hasOwn(edited.models, key) ? edited.models[key] : undefined;
    const remote = Object.hasOwn(confirmed.models, key) ? confirmed.models[key] : undefined;
    if (!before) {
      const next = local ?? remote;
      if (next) rows.push([key, next]);
    } else if (local) {
      const changed = pricingFields.some(field => !samePrice(before[field], local[field]));
      const next = remote ? rebasePrices(before, local, remote) : changed ? local : undefined;
      if (next) rows.push([key, next]);
    }
  }
  return { global: rebasePrices(base.global, edited.global, confirmed.global), models: Object.fromEntries(rows) };
}
