import { useEffect, useMemo, useRef, useState } from "react";
import { api, type Model, type ModelChannel, type ModelChannelSelection } from "../../../shared/api";
import { appStore, useAppStore } from "../../../shared/store/appStore";
import { ModelSelect } from "../../../shared/ui/ModelSelect";
import { Select } from "../../../shared/ui/Select";
import { FormField } from "../../../shared/ui/FormControls";
import { Modal } from "../../../shared/ui/Modal";
import { ConfirmDialog } from "../../../shared/ui/ConfirmDialog";
import { useMessage } from "../../../shared/ui/message";
import { modelProviderName } from "../../../shared/utils/modelProvider";
import { ChannelEditor, channelInput, emptyChannelDraft, type ChannelDraft } from "./ChannelEditor";
import styles from "../CursorSettings.module.scss";

export type CatalogMeasurement = { pending?: boolean; elapsed?: number; count?: number; error?: string };
// Results belong to the measured settings, even when an older request finishes late.
const measurementKey = (channel: ModelChannel) => JSON.stringify([
  channel.name, channel.type, channel.base_url, channel.use_full_url, channel.api_key,
  channel.openai_endpoint, channel.custom_headers_enabled, channel.custom_headers,
]);
export function useChannelControls() {
  const { modelChannels, models, cursorBusy } = useAppStore();
  const message = useMessage();
  const [editor, setEditor] = useState<{ id?: string; draft: ChannelDraft } | null>(null);
  const [deleting, setDeleting] = useState<ModelChannel | null>(null);
  const [moving, setMoving] = useState<{ target: string; hashes: string[]; lostSelection?: boolean } | null>(null);
  const knownModelHashes = useMemo(() => new Set(models.map((model) => model.model_hash)), [models]);
  const movingHashes = moving?.hashes.filter((hash) => knownModelHashes.has(hash)) ?? [];
  const selectionChanged = moving !== null && movingHashes.length !== moving.hashes.length;
  useEffect(() => {
    if (!selectionChanged) return;
    // The store retains the last known catalog after a failed read. Prune
    // against the available snapshot, not an empty list while refreshing.
    setMoving((draft) => {
      if (!draft) return draft;
      const hashes = draft.hashes.filter((hash) => knownModelHashes.has(hash));
      return hashes.length === draft.hashes.length ? draft : { ...draft, hashes, lostSelection: true };
    });
  }, [knownModelHashes, selectionChanged]);
  const [reasoning, setReasoning] = useState<{ channel: ModelChannel; effort: string } | null>(null);
  const [attempts, setAttempts] = useState<Record<string, CatalogMeasurement & { key: string }>>({});
  const measurements = Object.fromEntries(modelChannels.channels.flatMap((channel) => {
    const result = attempts[channel.id];
    return result?.key === measurementKey(channel) ? [[channel.id, result]] : [];
  }));
  const [measuringAll, setMeasuringAll] = useState(false);
  const pendingMeasurements = useRef(new Map<string, { key: string; request: Promise<void> }>());
  const change = async (task: () => Promise<unknown>) => {
    const success = await appStore.changeChannels(task);
    if (!success) message(appStore.getSnapshot().error || t("保存失败"));
    return success;
  };
  const measure = async (channel: ModelChannel) => {
    const current = appStore.getSnapshot().modelChannels.channels.find((item) => item.id === channel.id);
    if (!current) return;
    const key = measurementKey(current);
    // Manual and batch checks can target the same unchanged channel at once.
    const existing = pendingMeasurements.current.get(channel.id);
    if (existing?.key === key) return existing.request;

    const pending = { key, pending: true };
    setAttempts((old) => ({ ...old, [channel.id]: pending }));
    const finish = (result: CatalogMeasurement) => setAttempts((old) => old[channel.id] === pending ? { ...old, [channel.id]: { key, ...result } } : old);
    const request = api.discoverChannel(channel.id).then(
      (result) => finish({ elapsed: result.elapsed_ms, count: result.models.length }),
      (cause) => finish({ error: cause instanceof Error ? cause.message : String(cause) }),
    );
    const entry = { key, request };
    pendingMeasurements.current.set(channel.id, entry);
    try {
      await request;
    } finally {
      if (pendingMeasurements.current.get(channel.id) === entry) pendingMeasurements.current.delete(channel.id);
    }
  };
  const measureAll = async () => {
    setMeasuringAll(true);
    try { for (const channel of modelChannels.channels) await measure(channel); }
    finally { setMeasuringAll(false); }
  };
  const save = async () => {
    if (!editor) return;
    try {
      const input = channelInput(editor.draft);
      if (await change(() => editor.id ? api.updateChannel(editor.id, input) : api.createChannel(input))) setEditor(null);
    } catch (cause) { message(cause instanceof Error ? cause.message : String(cause)); }
  };
  const selection = modelChannels.selection;
  const publication = <Select ariaLabel={t("发布到 Cursor 的 API 模型")} value={selection.mode === "channel" ? selection.channel_id : selection.mode} disabled={cursorBusy} options={[
    { value: "all", label: t("全部 API 模型") }, { value: "none", label: t("不发布 API 模型") },
    ...modelChannels.channels.map((c) => ({ value: c.id, label: c.name })),
  ]} onChange={(value) => { const next: ModelChannelSelection = value === "all" || value === "none" ? { mode: value } : { mode: "channel", channel_id: value }; void change(() => api.selectChannel(next)); }} />;
  const dialogs = <>
    <Modal open={editor !== null} title={editor?.id ? t("编辑渠道") : t("新建渠道")} busy={cursorBusy} onClose={() => setEditor(null)} onSubmit={() => void save()} submitLabel={t("保存")}>
      {editor && <ChannelEditor value={editor.draft} onChange={(draft) => setEditor({ ...editor, draft })} />}
    </Modal>
    <ConfirmDialog open={deleting !== null} title={t("删除渠道")} busy={cursorBusy} onCancel={() => setDeleting(null)} confirmLabel={t("删除")} onConfirm={() => { if (deleting) void change(() => api.deleteChannel(deleting.id)).then((ok) => { if (ok) setDeleting(null); }); }}>
      <p>{t("将删除渠道及其 {count} 个模型，保留调用历史。删除当前渠道后会停止发布 API 模型。", { count: deleting?.model_hashes.length ?? 0 })}</p>
    </ConfirmDialog>
    <Modal open={moving !== null} title={t("移动模型")} busy={cursorBusy} onClose={() => setMoving(null)} submitLabel={t("移动")} submitDisabled={movingHashes.length === 0} onSubmit={() => {
      if (moving && movingHashes.length) {
        void change(() => api.moveChannelModels(moving.target || null, movingHashes)).then((ok) => { if (ok) setMoving(null); });
      }
    }}>
      {moving && <div className={styles.editor}>
        <ModelSelect mode="multiple" label={t("选择模型")} emptyLabel={t("未选择模型")} options={models.map((m) => ({ value: m.model_hash, label: m.display_name, group: modelProviderName(m) }))} value={movingHashes} onChange={(hashes) => setMoving((draft) => draft ? { ...draft, hashes } : draft)} />
        {(selectionChanged || moving.lostSelection) && <small role="status">{t("模型不可用")}</small>}
        <FormField label={t("目标渠道")} hint={t("移入渠道时使用该渠道的连接设置；移出后保留现有连接设置。") }><Select ariaLabel={t("目标渠道")} value={moving.target} options={[{ value: "", label: t("未分配渠道") }, ...modelChannels.channels.map((c) => ({ value: c.id, label: c.name }))]} onChange={(target) => setMoving((draft) => draft ? { ...draft, target } : draft)} /></FormField>
      </div>}
    </Modal>
    <Modal open={reasoning !== null} title={t("批量设置推理强度")} busy={cursorBusy} onClose={() => setReasoning(null)} submitLabel={t("应用到全部成员")} onSubmit={() => { if (reasoning) void change(() => api.channelReasoning(reasoning.channel.id, reasoning.effort || null)).then((ok) => { if (ok) setReasoning(null); }); }}>
      {reasoning && <FormField label={reasoning.channel.name}><Select ariaLabel={t("推理强度")} value={reasoning.effort} options={[{ value: "", label: t("不设置") }, ...["low", "medium", "high", "xhigh"].map((value) => ({ value, label: value }))]} onChange={(effort) => setReasoning({ ...reasoning, effort })} /></FormField>}
    </Modal>
  </>;
  return { publication, dialogs, measurements, measuringAll, measure, measureAll,
    create: () => setEditor({ draft: emptyChannelDraft() }),
    edit: (channel: ModelChannel) => setEditor({ id: channel.id, draft: { config: channel, headers: JSON.stringify(channel.custom_headers, null, 2) } }),
    remove: setDeleting,
    move: (model?: Model) => setMoving({ target: "", hashes: model ? [model.model_hash] : [] }),
    reasoning: (channel: ModelChannel) => setReasoning({ channel, effort: "" }),
    reorder: (ids: string[]) => void change(() => api.reorderChannels(ids)),
  };
}
