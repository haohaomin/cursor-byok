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

function parsePrice(value: string, label: string) {
  const price = Number(value);
  if (!Number.isFinite(price) || price < 0) {
    throw new Error(t("{label}必须是非负数", { label }));
  }
  return price;
}

export function toSettings(draft: PricingDraft): TokenPricingSettings {
  return {
    input_per_million: parsePrice(draft.input_per_million, t("输入价格")),
    output_per_million: parsePrice(draft.output_per_million, t("输出价格")),
    cache_read_per_million: parsePrice(draft.cache_read_per_million, t("缓存读取价格")),
    cache_write_per_million: parsePrice(draft.cache_write_per_million, t("缓存写入价格")),
  };
}

function samePricing(left: TokenPricingSettings, right: TokenPricingSettings) {
  return left.input_per_million === right.input_per_million
    && left.output_per_million === right.output_per_million
    && left.cache_read_per_million === right.cache_read_per_million
    && left.cache_write_per_million === right.cache_write_per_million;
}

// An absent key inherits the live global draft; only editing a row creates an override.
export function overrideDrafts(saved: ModelTokenPricing[]): Record<string, PricingDraft> {
  return Object.fromEntries(saved.map(entry => [entry.model_hash, toDraft(entry)]));
}

export function modelOverrides(drafts: Record<string, PricingDraft>, global: TokenPricingSettings): ModelTokenPricing[] {
  return Object.entries(drafts)
    .map(([model_hash, draft]) => ({ model_hash, ...toSettings(draft) }))
    .filter(entry => !samePricing(entry, global));
}
