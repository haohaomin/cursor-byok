import { useLayoutEffect, useRef, useState, type DragEvent, type MouseEvent } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { appStore } from "../../../shared/store/appStore";
import type { Model, ModelChannel, ModelChannelCatalog, PluginModelDescriptor } from "../../../shared/api";
import type { VirtualPageSection } from "../../../shell/layout/VirtualPage";
import { Card } from "../../../shared/ui/Card";
import { Icon } from "../../../shared/ui/Icon";
import { dragIcon } from "../../../shared/ui/icons";
import { ModelListRow, PluginModelRow } from "../CursorModelRows";
import type { CursorModelTestState } from "../CursorModelTestResult";
import type { CatalogMeasurement } from "./useChannelControls";
import styles from "./channels.module.scss";

type OrderDirection = "up" | "down";
type PendingOrderFocus = {
  hash: string;
  createdAt: number;
  type: Model["type"];
  direction: OrderDirection;
  origin: HTMLButtonElement;
  settled: boolean;
};

function canFocusOrderButton(button: HTMLButtonElement | null): button is HTMLButtonElement {
  if (!button?.isConnected || button.disabled || !button.getClientRects().length
      || button.closest('[inert],[aria-hidden="true"]')) return false;
  const rect = button.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  if (rect.width <= 0 || rect.height <= 0 || x < 0 || x >= innerWidth || y < 0 || y >= innerHeight) return false;
  const hit = document.elementFromPoint(x, y);
  return hit !== null && (hit === button || button.contains(hit));
}

export function useChannelSections({ models, catalog, pluginModels, disabled, testing, results, measurements, onAdd, onEditChannel, onDeleteChannel, onReasoning, onMeasure, onReorderChannels, onReorderModels, onEdit, onDuplicate, onDelete, onMove, onTest, onTestPlugin, onPluginSettings }: {
  models: Model[]; catalog: ModelChannelCatalog; pluginModels: PluginModelDescriptor[]; disabled: boolean;
  testing: Set<string>; results: Map<string, CursorModelTestState>; measurements: Record<string, CatalogMeasurement>;
  onAdd: (channel: ModelChannel) => void; onEditChannel: (channel: ModelChannel) => void; onDeleteChannel: (channel: ModelChannel) => void;
  onReasoning: (channel: ModelChannel) => void; onMeasure: (channel: ModelChannel) => void;
  onReorderChannels: (ids: string[]) => void; onReorderModels: (ids: string[]) => Promise<void>;
  onEdit: (model: Model) => void; onDuplicate: (model: Model) => void; onDelete: (model: Model) => void; onMove: (model: Model) => void;
  onTest: (model: Model) => void; onTestPlugin: (model: PluginModelDescriptor) => void; onPluginSettings: () => void;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  const { active, _cacheKey } = useKeepAliveContext();
  const routeActive = !_cacheKey || active;
  const pendingOrderFocus = useRef<PendingOrderFocus | null>(null);
  const [orderFocusTick, setOrderFocusTick] = useState(0);
  useLayoutEffect(() => {
    const retire = () => { pendingOrderFocus.current = null; };
    if (!routeActive) { retire(); return; }
    const moved = (event: FocusEvent) => {
      const review = pendingOrderFocus.current;
      // Native disabled-button blur is not a deliberate focus move.
      if (review && event.target !== review.origin && event.target !== document.body
          && event.target !== document.documentElement) retire();
    };
    const movedByKey = (event: KeyboardEvent) => {
      if (event.isTrusted && ["Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
        "Home", "End", "PageUp", "PageDown"].includes(event.key)) retire();
    };
    const movedByPointer = (event: PointerEvent) => { if (event.isTrusted) retire(); };
    document.addEventListener("focusin", moved, true);
    document.addEventListener("keydown", movedByKey, true);
    document.addEventListener("pointerdown", movedByPointer, true);
    window.addEventListener("blur", retire);
    return () => {
      // A hidden Activity/old visit never owns focus on a later return.
      retire();
      document.removeEventListener("focusin", moved, true);
      document.removeEventListener("keydown", movedByKey, true);
      document.removeEventListener("pointerdown", movedByPointer, true);
      window.removeEventListener("blur", retire);
    };
  }, [routeActive]);
  useLayoutEffect(() => {
    const review = pendingOrderFocus.current;
    if (!review || !review.settled || disabled) return;
    pendingOrderFocus.current = null;
    const sameModel = (model: Model) => model.model_hash === review.hash
      && model.created_at_ms === review.createdAt && model.type === review.type;
    // The actual accepted store can advance before the next React render.
    const latest = appStore.getSnapshot();
    if (!routeActive || latest.cursorBusy || !models.some(sameModel) || !latest.models.some(sameModel)) return;
    const focused = document.activeElement;
    if (focused === review.origin && !review.origin.disabled) return;
    if (focused && focused !== review.origin && focused !== document.body && focused !== document.documentElement) return;
    const row = document.querySelector('[data-cursor-model-focus="' + CSS.escape(review.hash) + '"]');
    const preferred = row?.querySelector<HTMLButtonElement>('button[data-model-order-direction="' + review.direction + '"]') ?? null;
    const other = review.direction === "up" ? "down" : "up";
    const opposite = row?.querySelector<HTMLButtonElement>('button[data-model-order-direction="' + other + '"]') ?? null;
    const target = canFocusOrderButton(preferred) ? preferred : canFocusOrderButton(opposite) ? opposite : null;
    // Never move the virtual list or revive a detached/offscreen row.
    target?.focus({ preventScroll: true });
  }, [routeActive, disabled, models, orderFocusTick]);
  const toggle = (id: string) => setCollapsed((old) => { const next = new Set(old); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const sections: VirtualPageSection[] = [];
  const channelIds = catalog.channels.map((c) => c.id);
  const move = (ids: string[], from: string, to: string) => {
    if (from === to || !ids.includes(from) || !ids.includes(to)) return;
    const next = ids.filter((id) => id !== from); next.splice(ids.indexOf(to), 0, from); return next;
  };
  const start = (event: DragEvent, key: string, id: string) => { event.dataTransfer.setData(key, id); event.dataTransfer.effectAllowed = "move"; };
  const dragOver = (event: DragEvent, key: string) => { if (!disabled && event.dataTransfer.types.includes(key)) event.preventDefault(); };
  const members = new Set(catalog.channels.flatMap((c) => c.model_hashes));
  const groups = [...catalog.channels.map((channel) => ({ id: channel.id, name: channel.name, channel, models: models.filter((m) => channel.model_hashes.includes(m.model_hash)) })),
    { id: "unassigned", name: t("未分配渠道"), channel: undefined, models: models.filter((m) => !members.has(m.model_hash)) }];
  for (const group of groups) {
    const channel = group.channel;
    const measurement = measurements[group.id];
    const active = catalog.selection.mode === "all" || (catalog.selection.mode === "channel" && catalog.selection.channel_id === group.id);
    const status = group.models.length
      ? active ? t("已发布") : t("未发布")
      : channel && t("待添加模型");
    sections.push({ key: `header:${group.id}`, estimatedHeight: 88, content: <Card className={styles.header} onDragOver={(e) => dragOver(e, "application/x-byok-channel")} onDrop={(e) => {
      e.preventDefault(); if (!channel || disabled) return;
      const next = move(channelIds, e.dataTransfer.getData("application/x-byok-channel"), group.id); if (next) onReorderChannels(next);
    }}>
      <div className={styles.identity}>
        {channel && <button draggable={!disabled} disabled={disabled} className={styles.drag} aria-label={t("拖动渠道 {name} 排序", { name: group.name })} onDragStart={(e) => start(e, "application/x-byok-channel", group.id)}><Icon icon={dragIcon} /></button>}
        <button className={styles.toggle} aria-expanded={!collapsed.has(group.id)} onClick={() => toggle(group.id)}>{group.name} · {group.models.length}</button>
        {status && <span className={styles.status}>{status}</span>}
      </div>
      {channel && <div className={styles.actions}>
        <button disabled={disabled} onClick={() => onAdd(channel)}>{t("添加模型")}</button>
        <button disabled={disabled} onClick={() => onEditChannel(channel)}>{t("编辑渠道")}</button>
        <button disabled={disabled} onClick={() => onReasoning(channel)}>{t("推理强度")}</button>
        <button disabled={disabled || measurement?.pending} onClick={() => onMeasure(channel)}>{measurement?.pending ? t("测速中…") : t("目录测速")}</button>
        <button disabled={disabled || channelIds.indexOf(group.id) === 0} aria-label={t("上移渠道 {name}", { name: group.name })} onClick={() => { const next = move(channelIds, group.id, channelIds[channelIds.indexOf(group.id) - 1]); if (next) onReorderChannels(next); }}>↑</button>
        <button disabled={disabled || channelIds.indexOf(group.id) === channelIds.length - 1} aria-label={t("下移渠道 {name}", { name: group.name })} onClick={() => { const next = move(channelIds, group.id, channelIds[channelIds.indexOf(group.id) + 1]); if (next) onReorderChannels(next); }}>↓</button>
        <button disabled={disabled} onClick={() => onDeleteChannel(channel)}>{t("删除渠道")}</button>
      </div>}
      {measurement?.elapsed !== undefined && <span className={styles.measurement}>{t("目录 {count} 个模型 · {ms} ms", { count: measurement.count ?? 0, ms: measurement.elapsed })}</span>}
      {measurement?.error && <span className={styles.error} role="alert">{measurement.error}</span>}
    </Card> });
    if (collapsed.has(group.id)) continue;
    if (!group.models.length) {
      const hint = !channel ? t("暂无模型；可手动添加或获取目录后选择添加。")
        : active ? t("点击“添加模型”选择要使用的模型，保存后刷新 Cursor 模型列表。")
        : t("点击“添加模型”保存模型，再在顶部选择此渠道或“全部 API 模型”。");
      sections.push({ key: `empty:${group.id}`, estimatedHeight: 48, content: <div className={styles.empty}>{hint}</div> });
      continue;
    }
    const hashes = group.models.map((m) => m.model_hash);
    const reorder = (from: string, to: string) => {
      const ordered = move(hashes, from, to); if (!ordered) return;
      const groupHashes = new Set(hashes);
      let i = 0; return onReorderModels(models.map((m) => groupHashes.has(m.model_hash) ? ordered[i++] : m.model_hash));
    };

    const reorderFromButton = (model: Model, to: string, direction: OrderDirection, event: MouseEvent<HTMLButtonElement>) => {
      // Native keyboard activation has detail=0 and owns the actual focused
      // arrow. Pointer/drag or a retained synthetic callback owns no focus.
      const review: PendingOrderFocus | null = routeActive && !disabled && event.nativeEvent.isTrusted
        && event.detail === 0 && event.currentTarget === document.activeElement
        ? { hash: model.model_hash, createdAt: model.created_at_ms, type: model.type,
          direction, origin: event.currentTarget, settled: false }
        : null;
      pendingOrderFocus.current = review;
      const completion = reorder(model.model_hash, to);
      if (!completion) {
        if (pendingOrderFocus.current === review) pendingOrderFocus.current = null;
        return;
      }
      if (!review) return;
      // Own exactly this receipt, rather than a future unrelated busy cycle.
      const settle = () => {
        if (pendingOrderFocus.current !== review) return;
        review.settled = true;
        setOrderFocusTick(current => current + 1);
      };
      void completion.then(settle, settle);
    };
    for (const [index, model] of group.models.entries()) {
      sections.push({ key: model.model_hash, estimatedHeight: 80, content: <Card className={styles.row} onDragOver={(e) => dragOver(e, "application/x-byok-model")} onDrop={(e) => { e.preventDefault(); if (!disabled) reorder(e.dataTransfer.getData("application/x-byok-model"), model.model_hash); }}>
        <div className={styles.order}>
          <button draggable={!disabled} disabled={disabled} className={styles.drag} aria-label={t("拖动模型 {name} 排序", { name: model.display_name })} onDragStart={(e) => start(e, "application/x-byok-model", model.model_hash)}><Icon icon={dragIcon} /></button>
          <button disabled={disabled || index === 0} data-model-order-direction="up" aria-label={t("上移模型 {name}", { name: model.display_name })} onClick={(event) => reorderFromButton(model, hashes[index - 1], "up", event)}>↑</button>
          <button disabled={disabled || index === hashes.length - 1} data-model-order-direction="down" aria-label={t("下移模型 {name}", { name: model.display_name })} onClick={(event) => reorderFromButton(model, hashes[index + 1], "down", event)}>↓</button>
        </div>
        <ModelListRow model={model} disabled={disabled} testing={testing.has(model.model_hash)} result={results.get(model.model_hash)} onTest={() => onTest(model)} onEdit={() => onEdit(model)} onDuplicate={() => onDuplicate(model)} onDelete={() => onDelete(model)} onMove={() => onMove(model)} />
      </Card> });
    }
  }
  const pluginIds = [...new Set(pluginModels.map((m) => m.pluginId))];
  for (const id of pluginIds) {
    const group = pluginModels.filter((m) => m.pluginId === id);
    sections.push({ key: `plugin:${id}`, estimatedHeight: 52, content: <Card className={styles.header}><span>{group[0].pluginName} · {t("插件模型")}</span></Card> });
    for (const model of group) sections.push({ key: model.id, estimatedHeight: 72, content: <Card><PluginModelRow model={model} disabled={disabled} testing={testing.has(model.id)} result={results.get(model.id)} onTest={() => onTestPlugin(model)} onSettings={onPluginSettings} /></Card> });
  }
  return sections;
}
