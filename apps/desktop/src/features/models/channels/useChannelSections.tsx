import { useState, type DragEvent } from "react";
import type { Model, ModelChannel, ModelChannelCatalog, PluginModelDescriptor } from "../../../shared/api";
import type { VirtualPageSection } from "../../../shell/layout/VirtualPage";
import { Card } from "../../../shared/ui/Card";
import { Icon } from "../../../shared/ui/Icon";
import { dragIcon } from "../../../shared/ui/icons";
import { ModelListRow, PluginModelRow } from "../CursorModelRows";
import type { CursorModelTestState } from "../CursorModelTestResult";
import type { CatalogMeasurement } from "./useChannelControls";
import styles from "./channels.module.scss";

export function useChannelSections({ models, catalog, pluginModels, disabled, testing, results, measurements, onAdd, onEditChannel, onDeleteChannel, onReasoning, onMeasure, onReorderChannels, onReorderModels, onEdit, onDuplicate, onDelete, onMove, onTest, onTestPlugin, onPluginSettings }: {
  models: Model[]; catalog: ModelChannelCatalog; pluginModels: PluginModelDescriptor[]; disabled: boolean;
  testing: Set<string>; results: Map<string, CursorModelTestState>; measurements: Record<string, CatalogMeasurement>;
  onAdd: (channel: ModelChannel) => void; onEditChannel: (channel: ModelChannel) => void; onDeleteChannel: (channel: ModelChannel) => void;
  onReasoning: (channel: ModelChannel) => void; onMeasure: (channel: ModelChannel) => void;
  onReorderChannels: (ids: string[]) => void; onReorderModels: (ids: string[]) => void;
  onEdit: (model: Model) => void; onDuplicate: (model: Model) => void; onDelete: (model: Model) => void; onMove: (model: Model) => void;
  onTest: (model: Model) => void; onTestPlugin: (model: PluginModelDescriptor) => void; onPluginSettings: () => void;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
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
      let i = 0; onReorderModels(models.map((m) => groupHashes.has(m.model_hash) ? ordered[i++] : m.model_hash));
    };
    for (const [index, model] of group.models.entries()) {
      sections.push({ key: model.model_hash, estimatedHeight: 80, content: <Card className={styles.row} onDragOver={(e) => dragOver(e, "application/x-byok-model")} onDrop={(e) => { e.preventDefault(); if (!disabled) reorder(e.dataTransfer.getData("application/x-byok-model"), model.model_hash); }}>
        <div className={styles.order}>
          <button draggable={!disabled} disabled={disabled} className={styles.drag} aria-label={t("拖动模型 {name} 排序", { name: model.display_name })} onDragStart={(e) => start(e, "application/x-byok-model", model.model_hash)}><Icon icon={dragIcon} /></button>
          <button disabled={disabled || index === 0} aria-label={t("上移模型 {name}", { name: model.display_name })} onClick={() => reorder(model.model_hash, hashes[index - 1])}>↑</button>
          <button disabled={disabled || index === hashes.length - 1} aria-label={t("下移模型 {name}", { name: model.display_name })} onClick={() => reorder(model.model_hash, hashes[index + 1])}>↓</button>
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
