import { useMemo, useRef, useState } from "react";
import type { Model, ModelTokenPricing, TokenPricingSettings } from "../../shared/api";
import { appStore, DEFAULT_TOKEN_PRICING, useAppStore } from "../../shared/store/appStore";
import { Button } from "../../shared/ui/Button";
import { FormField, TextInput } from "../../shared/ui/FormControls";
import { TitledCard } from "../../shared/ui/TitledCard";
import { useMessage } from "../../shared/ui/message";
import { modelOverrides, overrideDrafts, rebasePricingDraft, toDraft, toSettings, type PricingDraft, type PricingDraftSnapshot } from "./pricingDrafts";
import styles from "./PricingSettingsCard.module.scss";

type ModelPricingRow = {
  model_hash: string;
  display_name: string;
  model_id: string;
};

function formatPrice(value: number) {
  return `$${value}`;
}

function modelPricingRows(saved: Pick<ModelTokenPricing, "model_hash">[], models: Model[]): ModelPricingRow[] {
  const rows = models.map((model) => ({
    model_hash: model.model_hash,
    display_name: model.display_name,
    model_id: model.model_id,
  }));
  const known = new Set(rows.map((row) => row.model_hash));
  for (const entry of saved) {
    if (!known.has(entry.model_hash)) {
      known.add(entry.model_hash);
      rows.push({ model_hash: entry.model_hash, display_name: entry.model_hash, model_id: "" });
    }
  }
  return rows;
}

function modelPricingRowLabels(rows: ModelPricingRow[], models: Model[]) {
  const normalize = (value: string) => value.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();
  const names = new Map<string, number>();
  const ids = new Map<string, number>();
  const publicIdKey = (row: ModelPricingRow) => JSON.stringify([normalize(row.display_name), normalize(row.model_id)]);
  for (const row of rows) {
    const name = normalize(row.display_name);
    names.set(name, (names.get(name) ?? 0) + 1);
    const key = publicIdKey(row);
    ids.set(key, (ids.get(key) ?? 0) + 1);
  }

  const labels = new Map(rows.map(row => [row.model_hash, row.display_name]));
  // Reserve all original names, including uniquely named rows that happen to
  // look like a qualified label. Never rename those rows to resolve a collision.
  const used = new Set(names.keys());
  const unique = (row: ModelPricingRow) => names.get(normalize(row.display_name)) === 1;
  if (rows.every(unique)) return labels;
  const hashes = rows.map(row => normalize(row.model_hash));
  const credentials = models.flatMap(model => [model.api_key, model.base_url]).filter(Boolean);
  const readablePublicId = (id: string) =>
    id.length > 0 && id.length <= 96 &&
    /^[\p{L}\p{N}][\p{L}\p{N}._/+:@-]*$/u.test(id) &&
    !id.includes("://") && !/^www\./i.test(id) && !/^[0-9a-f]{16}$/i.test(id) &&
    !hashes.some(hash => hash && normalize(id).includes(hash)) &&
    !credentials.some(value => id.includes(value));

  // Public model ID is an existing user-facing model field, not an API key,
  // URL, private hash, header, or internal provider identity. Prefer it only
  // when readable and distinguishing within this same-name group.
  for (const row of rows) {
    if (unique(row) || ids.get(publicIdKey(row)) !== 1) continue;
    const id = row.model_id.trim();
    if (!readablePublicId(id)) continue;
    const label = `${row.display_name} · ${id}`;
    const key = normalize(label);
    if (used.has(key)) continue;
    labels.set(row.model_hash, label);
    used.add(key);
  }

  // Use the current displayed catalogue order for a persistent visible local
  // ordinal. Do not derive its text from the model hash (which contains
  // key-derived data). The same label is rendered in both summary and editor.
  for (const [index, row] of rows.entries()) {
    if (unique(row) || labels.get(row.model_hash) !== row.display_name) continue;
    const ordinalLabel = (number: number) => t("{name} · 模型 #{number}", { name: row.display_name, number });
    let number = index + 1;
    let label = ordinalLabel(number);
    while (used.has(normalize(label))) {
      number += rows.length;
      label = ordinalLabel(number);
    }
    labels.set(row.model_hash, label);
    used.add(normalize(label));
  }
  return labels;
}

const PRICE_FIELDS = Object.keys(DEFAULT_TOKEN_PRICING) as Array<keyof TokenPricingSettings>;

function hasPriceValues(rates: TokenPricingSettings | null | undefined) {
  return rates != null && PRICE_FIELDS.every((key) => Number.isFinite(rates[key]));
}

export function PricingSettingsCard() {
  const { pricing, modelPricing, models, busy } = useAppStore();
  // The startup fallback is the shared object; an accepted API snapshot can have identical values.
  const pricingReady = pricing !== DEFAULT_TOKEN_PRICING && hasPriceValues(pricing) && Array.isArray(modelPricing)
    && modelPricing.every((entry) => hasPriceValues(entry) && typeof entry.model_hash === "string" && entry.model_hash.trim() !== "");
  const message = useMessage();
  const confirmed = useMemo<PricingDraftSnapshot>(() => ({
    global: toDraft(pricingReady ? pricing : DEFAULT_TOKEN_PRICING),
    models: pricingReady ? overrideDrafts(modelPricing) : {},
  }), [pricingReady, pricing, modelPricing]);
  const [editor, setEditor] = useState<{ base: PricingDraftSnapshot; draft: PricingDraftSnapshot } | null>(null);
  const editing = editor !== null;
  const { global: draft, models: modelDrafts } = useMemo(() =>
    editor ? rebasePricingDraft(editor.base, editor.draft, confirmed) : confirmed, [editor, confirmed]);
  const [saving, setSaving] = useState(false);
  const savePending = useRef(false);
  const modelRows = pricingReady ? modelPricingRows([
    ...modelPricing, ...Object.keys(modelDrafts).map(model_hash => ({ model_hash })),
  ], models) : [];
  const modelRowLabels = modelPricingRowLabels(modelRows, models);

  const edit = () => {
    if (pricingReady) setEditor({ base: confirmed, draft: confirmed });
  };

  const cancel = () => setEditor(null);
  const updateDraft = (change: (current: PricingDraftSnapshot) => PricingDraftSnapshot) => {
    setEditor(current => current
      ? { base: confirmed, draft: change(rebasePricingDraft(current.base, current.draft, confirmed)) } : null);
  };
  const changeGlobal = (field: keyof PricingDraft, value: string) => {
    updateDraft(current => ({ ...current, global: { ...current.global, [field]: value } }));
  };
  const changeModel = (modelHash: string, field: keyof PricingDraft, value: string) => {
    updateDraft(current => ({
      ...current,
      models: { ...current.models, [modelHash]: { ...(current.models[modelHash] ?? current.global), [field]: value } },
    }));
  };

  const save = async () => {
    if (!pricingReady || !editing || savePending.current) return;
    savePending.current = true;
    setSaving(true);
    try {
      const global = toSettings(draft);
      const models = modelOverrides(modelDrafts);
      if (!await appStore.updateTokenPricing({ global, models })) return;
      setEditor(null);
      message(t("定价设置已保存"));
    } catch (cause) {
      message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      savePending.current = false;
      setSaving(false);
    }
  };

  const restoreDefault = () => {
    updateDraft(current => ({ ...current, global: toDraft(DEFAULT_TOKEN_PRICING) }));
  };

  const clearModelOverride = (modelHash: string) => {
    updateDraft(current => {
      const models = { ...current.models };
      delete models[modelHash];
      return { ...current, models };
    });
  };

  const action = pricingReady && editing ? (
    <div className={styles.actionGroup}>
      <Button size="small" disabled={saving} onClick={restoreDefault}>{t("恢复默认")}</Button>
      <Button size="small" disabled={saving} onClick={cancel}>{t("取消")}</Button>
      <Button variant="primary" size="small" disabled={saving} onClick={() => void save()}>
        {saving ? t("保存中…") : t("保存")}
      </Button>
    </div>
  ) : (
    <button type="button" className={styles.headerAction} disabled={!pricingReady} onClick={edit}>{t("编辑")}</button>
  );

  return (
    <TitledCard title={t("Token 定价")} action={action}>
      <div className={styles.content}>
        <small>{t("用于首页价值估算的 Token 单价，单位：美元 / 百万 Token。")}</small>
        {!pricingReady ? (
          <small role="status">{busy ? t("加载中…") : t("暂无数据")}</small>
        ) : editing ? (
          <>
            <div className={styles.customFields}>
              <FormField label={t("输入价格（$/1M）")}>
                <TextInput
                  type="number"
                  disabled={saving}
                  min={0}
                  step="any"
                  value={draft.input_per_million}
                  onChange={(event) => changeGlobal("input_per_million", event.target.value)}
                />
              </FormField>
              <FormField label={t("输出价格（$/1M）")}>
                <TextInput
                  type="number"
                  disabled={saving}
                  min={0}
                  step="any"
                  value={draft.output_per_million}
                  onChange={(event) => changeGlobal("output_per_million", event.target.value)}
                />
              </FormField>
              <FormField label={t("缓存读取价格（$/1M）")}>
                <TextInput
                  type="number"
                  disabled={saving}
                  min={0}
                  step="any"
                  value={draft.cache_read_per_million}
                  onChange={(event) => changeGlobal("cache_read_per_million", event.target.value)}
                />
              </FormField>
              <FormField label={t("缓存写入价格（$/1M）")}>
                <TextInput
                  type="number"
                  disabled={saving}
                  min={0}
                  step="any"
                  value={draft.cache_write_per_million}
                  onChange={(event) => changeGlobal("cache_write_per_million", event.target.value)}
                />
              </FormField>
            </div>
            <div className={styles.modelSection}>
              <div className={styles.modelHeader}>
                <strong>{t("模型级覆盖")}</strong>
                <small>{t("未设置覆盖的模型使用全局单价；插件模型暂不提供单独定价。")}</small>
              </div>
              {modelRows.length === 0 ? <small>{t("暂无已配置模型")}</small> : modelRows.map((row) => {
                const explicit = Object.hasOwn(modelDrafts, row.model_hash);
                const rowDraft = explicit ? modelDrafts[row.model_hash] : draft;
                const rowLabel = modelRowLabels.get(row.model_hash) ?? row.display_name;
                return <div className={styles.modelRow} key={row.model_hash} role="group" aria-label={rowLabel}>
                  <div className={styles.modelIdentity}>
                    <strong title={row.model_id}>{rowLabel}</strong>
                    <code>{row.model_hash}</code>
                    {explicit && <Button
                      className={styles.useGlobalPrice}
                      size="small"
                      disabled={saving}
                      onClick={() => clearModelOverride(row.model_hash)}
                    >{t("使用全局单价")}</Button>}
                  </div>
                  <div className={styles.modelFields}>
                    {[
                      ["input_per_million", t("输入")],
                      ["output_per_million", t("输出")],
                      ["cache_read_per_million", t("缓存读取")],
                      ["cache_write_per_million", t("缓存写入")],
                    ].map(([key, label]) => {
                      const field = key as keyof PricingDraft;
                      return <label className={styles.modelField} key={key}>
                        <span>{label}</span>
                        <TextInput
                          type="number"
                          disabled={saving}
                          min={0}
                          step="any"
                          value={rowDraft[field]}
                          onChange={(event) => changeModel(row.model_hash, field, event.target.value)}
                        />
                      </label>;
                    })}
                  </div>
                </div>;
              })}
            </div>
          </>
        ) : (
          <>
            <div className={styles.row}>
              <strong>{t("输入价格（$/1M）")}</strong>
              <span className={styles.value}>{formatPrice(pricing.input_per_million)}</span>
            </div>
            <div className={styles.row}>
              <strong>{t("输出价格（$/1M）")}</strong>
              <span className={styles.value}>{formatPrice(pricing.output_per_million)}</span>
            </div>
            <div className={styles.row}>
              <strong>{t("缓存读取价格（$/1M）")}</strong>
              <span className={styles.value}>{formatPrice(pricing.cache_read_per_million)}</span>
            </div>
            <div className={styles.row}>
              <strong>{t("缓存写入价格（$/1M）")}</strong>
              <span className={styles.value}>{formatPrice(pricing.cache_write_per_million)}</span>
            </div>
            <div className={styles.modelSection}>
              <div className={styles.modelHeader}>
                <strong>{t("模型级覆盖")}</strong>
                <small>{t("未设置覆盖的模型使用全局单价；插件模型暂不提供单独定价。")}</small>
              </div>
              {modelPricing.length === 0 ? <small>{t("暂无模型级覆盖")}</small> : modelPricing.map((entry) => {
                const row = modelRows.find((candidate) => candidate.model_hash === entry.model_hash);
                const rowLabel = modelRowLabels.get(entry.model_hash) ?? row?.display_name ?? entry.model_hash;
                return <div className={styles.row} key={entry.model_hash}>
                  <strong title={row?.model_id} className={row && rowLabel !== row.display_name ? styles.qualifiedModelName : undefined}>{rowLabel}</strong>
                  <span className={styles.value} title={entry.model_hash}>
                    ${entry.input_per_million} / ${entry.output_per_million} / ${entry.cache_read_per_million} / ${entry.cache_write_per_million}
                  </span>
                </div>;
              })}
            </div>
          </>
        )}
      </div>
    </TitledCard>
  );
}
