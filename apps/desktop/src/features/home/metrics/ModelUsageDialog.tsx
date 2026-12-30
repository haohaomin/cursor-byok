import { useLayoutEffect, useMemo, useRef } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import type { ModelTokenPricing, ModelUsage, TokenPricingSettings } from "../../../shared/api";
import { formatFixedPercentage, formatInteger } from "../../../shared/utils/numberFormat";
import { modelProviderName } from "../../../shared/utils/modelProvider";
import { Modal } from "../../../shared/ui/Modal";
import { VirtualList } from "../../../shared/virtual/VirtualList";
import styles from "./ModelUsageDialog.module.scss";
import { costsForUsage, type TokenCosts } from "../../../shared/utils/tokenPricing";

export type UsageMetric = "calls" | "tokens" | "cache" | "cost";

// Use exactly the existing visible name and provider context. The additional
// identifier comes only from the existing public model_id, never the URL or hash.
function usageModelIdentifiers(rows: ModelUsage[]) {
  const normalize = (value: string) => value.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();
  const groups = new Map<string, ModelUsage[]>();
  for (const row of rows) {
    const provider = modelProviderName({ group_name: "", base_url: row.provider_url });
    const key = JSON.stringify([normalize(row.display_name), normalize(provider), normalize(row.provider_type)]);
    const peers = groups.get(key) ?? [];
    peers.push(row);
    groups.set(key, peers);
  }
  const identifiers = new Map<ModelUsage, { id: string; scope: string }>();
  // Keep every existing article label reserved, including a distinct literal
  // name that already looks like another row's composed public identity.
  const occupiedScopes = new Set(rows.map(row => normalize(row.display_name)));
  const hashes = new Set(rows.flatMap(row => row.model_hash ? [normalize(row.model_hash)] : []));
  for (const peers of groups.values()) {
    if (peers.length < 2) continue;
    const ids = new Map<string, number>();
    for (const row of peers) {
      const id = normalize(row.model_id);
      ids.set(id, (ids.get(id) ?? 0) + 1);
    }
    for (const row of peers) {
      const id = row.model_id.trim(), normalizedId = normalize(id);
      // The old title already contains this public field. Do not promote
      // an opaque or URL-shaped value, or a repeated ID, to a visible identity.
      if (ids.get(normalizedId) !== 1 || id.length === 0 || id.length > 128 ||
          !/^[\p{L}\p{N}][\p{L}\p{N}._/+:@-]*$/u.test(id) ||
          id.includes("://") || /^www\./i.test(id) || /^sk[-_]/i.test(id) ||
          /[0-9a-f]{16}/i.test(id) || hashes.has(normalizedId) ||
          (row.model_hash && normalizedId.includes(normalize(row.model_hash)))) continue;
      const baseScope = `${row.display_name} · ${id}`;
      let scope = baseScope;
      // A short presentation-only ordinal is used only when a literal label
      // already occupies the composed scope. No hidden identity is exposed.
      for (let index = 1; occupiedScopes.has(normalize(scope)); index++) {
        scope = `${baseScope} (#${index})`;
      }
      occupiedScopes.add(normalize(scope));
      identifiers.set(row, { id, scope });
    }
  }
  return identifiers;
}

export function ModelUsageDialog({ metric, rows, pricing, modelPricing, onClose }: {
  metric: UsageMetric | null;
  rows: ModelUsage[];
  pricing: TokenPricingSettings;
  modelPricing: ModelTokenPricing[];
  onClose: () => void;
}) {
  const { active } = useKeepAliveContext();
  const close = useRef(onClose);
  close.current = onClose;
  const identifiers = useMemo(() => usageModelIdentifiers(rows), [rows]);
  // The detail is a transient view, not a draft. A cached overview must
  // release its portal and selection when navigation leaves the page.
  useLayoutEffect(() => {
    if (!active && metric !== null) close.current();
  }, [active, metric]);
  const labels = { calls: t("LLM 调用"), tokens: t("Token 消耗"), cache: t("缓存命中率"), cost: t("价值估算") };
  const title = metric ? t("{metric} · 按模型统计", { metric: labels[metric] }) : "";
  const money = (cost: number) => `$${cost.toFixed(4)}`;
  const costHeading = (costs: TokenCosts) => {
    const total = Object.values(costs).reduce((sum, cost) => sum + cost, 0);
    // Preserve the previous rounding boundary unless the intermediate overflows.
    const scaled = total * 1_000_000;
    return money(Number.isFinite(scaled) ? scaled / 1_000_000 : total);
  };
  const details = (row: ModelUsage, costs: TokenCosts | null) => {
    const m = row.metrics;
    if (metric === "calls") return [
      [t("LLM 调用"), formatInteger(m.llm_calls)],
      [t("成功"), formatInteger(m.successful_calls)],
      [t("异常"), formatInteger(m.failed_calls)],
    ];
    if (metric === "cache") return [
      [t("缓存命中率"), m.cache_read_tokens + m.input_tokens > 0 ? formatFixedPercentage(100 * m.cache_read_tokens / (m.cache_read_tokens + m.input_tokens)) : t("暂无数据")],
      [t("非缓存输入"), formatInteger(m.input_tokens)],
      [t("缓存读取"), formatInteger(m.cache_read_tokens)],
      [t("缓存写入"), formatInteger(m.cache_write_tokens)],
    ];
    const labels = [t("非缓存输入"), t("输出"), t("缓存读取"), t("缓存写入")];
    const values = costs
      ? [costs.input, costs.output, costs.cacheRead, costs.cacheWrite].map(money)
      : [m.input_tokens, m.output_tokens, m.cache_read_tokens, m.cache_write_tokens].map(value => formatInteger(value));
    return labels.map((label, index) => [label, values[index]]);
  };
  return <Modal open={active && metric !== null} title={title} fullHeight scrollBody={false} closeLabel={t("关闭")} onClose={onClose} returnFocus={active ? undefined : () => null}
    banner={<div className={styles.note}>{metric === "cost" ? t("按当前全局及模型级单价估算，与首页筛选条件一致。") : t("与首页当前时间和模型筛选一致。")}</div>}>
    <VirtualList items={rows} itemKey={(row) => JSON.stringify([row.model_hash, row.model_id, row.provider_type, row.provider_url])}
      className={styles.list} keyboardScrollLabel={title} itemGap={12} estimatedItemHeight={130} empty={<div className={styles.empty}>{t("暂无数据")}</div>}>
      {(row) => {
        const costs = metric === "cost" ? costsForUsage(row, pricing, modelPricing) : null;
        const modelIdentity = identifiers.get(row);
        return <article className={styles.row} aria-label={modelIdentity?.scope ?? row.display_name}>
        <div className={styles.heading}>
          <strong title={row.model_id}>{row.display_name}</strong>
          {metric === "tokens" && <span title={t("Token 消耗")}>{formatInteger(row.metrics.token_usage)}</span>}
          {costs && <span title={t("价值估算")}>{costHeading(costs)}</span>}
        </div>
        {modelIdentity && <div className={styles.modelId}>{modelIdentity.id}</div>}
        <div className={styles.provider} title={`${row.provider_url}\n${row.model_hash ?? ""}`}>{modelProviderName({ group_name: "", base_url: row.provider_url })} · {row.provider_type}</div>
        <dl className={styles.values}>{details(row, costs).map(([label, value]) => <div key={label}>
          <dt title={label}>{label}</dt><dd title={value}>{value}</dd>
        </div>)}</dl>
        </article>;
      }}
    </VirtualList>
  </Modal>;
}
