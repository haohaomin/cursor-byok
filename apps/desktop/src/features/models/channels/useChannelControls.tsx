import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, ApiRequestError, type Model, type ModelChannel, type ModelChannelSelection } from "../../../shared/api";
import { appStore, useAppStore } from "../../../shared/store/appStore";
import { ModelSelect } from "../../../shared/ui/ModelSelect";
import { Select } from "../../../shared/ui/Select";
import { FormField } from "../../../shared/ui/FormControls";
import { Modal } from "../../../shared/ui/Modal";
import { DestructiveConfirm } from "../../../shared/ui/DestructiveConfirm";
import { useMessage } from "../../../shared/ui/message";
import { modelProviderName } from "../../../shared/utils/modelProvider";
import type { JsonEditorSession } from "../../../shared/ui/JsonEditor";
import { ChannelEditor, channelInput, emptyChannelDraft, type ChannelDraft } from "./ChannelEditor";
import { channelDraftBase, rebaseChannelDraft, sameChannelDraftConflicts, type ChannelDraftBase, type ChannelDraftConflict } from "./channelDraftRebase";
import styles from "../CursorSettings.module.scss";

export type CatalogMeasurement = { pending?: boolean; elapsed?: number; count?: number; error?: string };
type DeleteScope = Pick<ModelChannel, "id" | "model_hashes">;
function matchesDeleteScope(review: DeleteScope, channels: ModelChannel[]) {
  const current = channels.find((channel) => channel.id === review.id);
  if (!current || current.model_hashes.length !== review.model_hashes.length) return false;
  // A reorder is not a scope change, but replacing even one model is.
  const latest = [...current.model_hashes].sort();
  return [...review.model_hashes].sort().every((hash, index) => hash === latest[index]);
}
// A successful receipt covers the submitted values, not later draft edits.
// Monaco may also reformat the same valid Header map as Save takes focus.
function sameChannelDraft(submitted: ChannelDraft, latest: ChannelDraft) {
  if (submitted.config !== latest.config && JSON.stringify(submitted.config) !== JSON.stringify(latest.config)) return false;
  if (submitted.headers === latest.headers) return true;
  try {
    const headers = JSON.parse(submitted.headers);
    return headers !== null && typeof headers === "object" && !Array.isArray(headers)
      && Object.values(headers).every((value) => typeof value === "string")
      && JSON.stringify(headers) === JSON.stringify(JSON.parse(latest.headers));
  } catch {
    // Different malformed text is still an accepted edit to retain.
    return false;
  }
}
type MoveSourceReview = Pick<Model, "model_hash" | "created_at_ms" | "type">;
type MoveDraft = { target: string; targetCreatedAtMs?: number; lostTarget?: boolean; hashes: string[]; reviewedSources: ReadonlyMap<string, MoveSourceReview>; submitting?: boolean; lostSelection?: boolean };
const reviewMoveSource = (model: Model): MoveSourceReview => ({
  model_hash: model.model_hash, created_at_ms: model.created_at_ms, type: model.type,
});
function matchesMoveSource(review: MoveSourceReview | undefined, current: MoveSourceReview | undefined) {
  return review !== undefined && current !== undefined && review.model_hash === current.model_hash
    && review.created_at_ms === current.created_at_ms && review.type === current.type;
}
const moveModelMap = (models: readonly Model[]) => new Map(models.map(model => [model.model_hash, model] as const));
function availableMoveHashes(draft: MoveDraft, models: ReadonlyMap<string, Model>) {
  return draft.hashes.filter(hash => matchesMoveSource(draft.reviewedSources.get(hash), models.get(hash)));
}
function pruneMoveSources(draft: MoveDraft, models: ReadonlyMap<string, Model>): MoveDraft {
  const hashes = availableMoveHashes(draft, models);
  if (hashes.length === draft.hashes.length) return draft;
  return { ...draft, hashes, reviewedSources: new Map(hashes.map(hash => [hash, draft.reviewedSources.get(hash)!] as const)), lostSelection: true };
}
function matchesMoveTarget(draft: MoveDraft, channels: ModelChannel[]) {
  if (draft.target === "") return true;
  const current = channels.find((channel) => channel.id === draft.target);
  return current !== undefined && current.created_at_ms === draft.targetCreatedAtMs;
}
// Results belong to the measured settings, even when an older request finishes late.
const measurementKey = (channel: ModelChannel) => JSON.stringify([
  channel.name, channel.type, channel.base_url, channel.use_full_url, channel.api_key,
  channel.openai_endpoint, channel.custom_headers_enabled, channel.custom_headers,
]);
type ChannelEditorView = {
  id?: string;
  draft: ChannelDraft;
  headers: JsonEditorSession;
  saveError?: string;
  conflicts: readonly ChannelDraftConflict[];
};
type ChannelEditorSession = {
  id?: string;
  headers: JsonEditorSession;
  base?: ChannelDraftBase;
  readIdAtReceipt?: number;
  draft: ChannelDraft;
  conflicts: readonly ChannelDraftConflict[];
  saveError?: string;
  submitting: boolean;
  applyingRemoteHeaders: boolean;
};


export function useChannelControls() {
  const { modelChannels, modelChannelsReadId, models, cursorBusy, busy } = useAppStore();
  const modelChannelsConfirmed = modelChannelsReadId > 0;
  const message = useMessage();
  const [editor, setEditor] = useState<ChannelEditorView | null>(null);
  const editorSession = useRef<ChannelEditorSession | null>(null);

  const publishEditor = (session: ChannelEditorSession) => {
    if (editorSession.current !== session) return;
    setEditor(current => {
      if (!current || current.headers !== session.headers) return current;
      if (current.id === session.id && current.draft === session.draft &&
          current.saveError === session.saveError && sameChannelDraftConflicts(current.conflicts, session.conflicts)) return current;
      return { id: session.id, headers: session.headers, draft: session.draft,
        saveError: session.saveError, conflicts: session.conflicts };
    });
  };

  const openEditor = (draft: ChannelDraft, channel?: ModelChannel) => {
    const session: ChannelEditorSession = {
      id: channel?.id, base: channel ? channelDraftBase(channel) : undefined,
      draft, headers: {}, conflicts: [], submitting: false, applyingRemoteHeaders: false,
    };
    editorSession.current = session;
    setEditor({ id: session.id, draft, headers: session.headers, conflicts: session.conflicts });
  };

  const closeEditor = () => {
    const session = editorSession.current;
    if (!editor || !session || session.headers !== editor.headers) return;
    editorSession.current = null;
    session.headers.model?.dispose();
    setEditor(current => current?.headers === session.headers ? null : current);
  };

  const setSessionSaveError = (session: ChannelEditorSession, saveError?: string) => {
    if (editorSession.current !== session) return;
    session.saveError = saveError;
    publishEditor(session);
  };

  const reconcileEditor = (session: ChannelEditorSession) => {
    if (editorSession.current !== session || !session.base || session.submitting) return;
    // A failed refresh retains the pre-save catalog. Only a newer accepted
    // read can contradict the receipt, even if model membership changed locally.
    const { modelChannels: catalog, modelChannelsReadId } = appStore.getSnapshot();
    if (session.readIdAtReceipt === modelChannelsReadId) return;
    const before = session.draft;
    const rebased = rebaseChannelDraft(session.base, before, catalog.channels.find(channel => channel.id === session.id));
    session.base = rebased.base;
    session.draft = rebased.draft;
    session.conflicts = rebased.conflicts;

    // Hidden Activity retains session.model but may remount JsonEditor before
    // its prop sync effect sees a modelRef. Align an adopted untouched Header
    // map in the SAME session. No disposal/recreation and no locally dirty
    // Header replaced. Suppress synchronous model change callback.
    if (before.headers !== rebased.draft.headers) {
      const model = session.headers.model;
      if (model && !model.isDisposed() && model.getValue() !== rebased.draft.headers) {
        session.applyingRemoteHeaders = true;
        try { model.setValue(rebased.draft.headers); }
        finally { session.applyingRemoteHeaders = false; }
      }
    }
    publishEditor(session);
  };

  useLayoutEffect(() => {
    const session = editorSession.current;
    if (session && !session.submitting) reconcileEditor(session);
  }, [modelChannelsReadId, editor?.headers]);
  const [deleting, setDeleting] = useState<DeleteScope | null>(null);
  const deleteScopeCurrent = deleting === null || matchesDeleteScope(deleting, modelChannels.channels);
  useEffect(() => {
    if (!deleting || deleteScopeCurrent || cursorBusy) return;
    setDeleting((current) => current === deleting ? null : current);
    message(t("模型配置已发生变化，请刷新后重试"));
  }, [deleting, deleteScopeCurrent, cursorBusy, message]);
  const [moving, setMoving] = useState<MoveDraft | null>(null);
  const moveTargetHintId = useId();
  const moveTargetErrorId = `${moveTargetHintId}-error`;
  const submittedMove = useRef<MoveDraft | null>(null);
  const movePending = moving?.submitting === true;
  const targetAvailable = !moving || matchesMoveTarget(moving, modelChannels.channels);
  const targetInvalid = moving !== null && (!targetAvailable || moving.lostTarget === true);
  useEffect(() => {
    if (!moving || movePending || targetAvailable || moving.lostTarget) return;
    // An observed removal or replacement retires this choice, not the unassigned option.
    // A later directory update must not silently reauthorize the old target.
    setMoving((draft) => draft === moving ? { ...draft, lostTarget: true } : draft);
  }, [moving, movePending, targetAvailable]);
  const knownModels = useMemo(() => moveModelMap(models), [models]);
  const movingHashes = moving ? availableMoveHashes(moving, knownModels) : [];
  const selectionChanged = moving !== null && movingHashes.length !== moving.hashes.length;
  useEffect(() => {
    if (!selectionChanged || movePending) return;
    // Retain generations selected by the user, never silently bind a
    // replacement with the same deterministic hash. Failed reads retain
    // the last accepted model catalogue, so they do not retire a selection.
    setMoving(draft => !draft || draft.submitting ? draft : pruneMoveSources(draft, knownModels));
  }, [knownModels, selectionChanged, movePending]);
  const [reasoning, setReasoning] = useState<{ channel: ModelChannel; effort: string } | null>(null);
  const [attempts, setAttempts] = useState<Record<string, CatalogMeasurement & { key: string }>>({});
  const measurements = Object.fromEntries(modelChannels.channels.flatMap((channel) => {
    const result = attempts[channel.id];
    return result?.key === measurementKey(channel) ? [[channel.id, result]] : [];
  }));
  const [measuringAll, setMeasuringAll] = useState(false);
  const pendingMeasurements = useRef(new Map<string, { key: string; request: Promise<void> }>());
  const change = async (task: () => Promise<unknown>, onFailure?: (error: string) => void) => {
    const { error } = await appStore.changeChannels(task);
    if (error === null) return true;
    const reason = error || t("保存失败");
    message(reason);
    onFailure?.(reason);
    return false;
  };
  const confirmDelete = () => {
    if (!deleting) return;
    const snapshot = appStore.getSnapshot();
    if (snapshot.cursorBusy) return;
    // Also check at the event boundary, before the next UI render/effect.
    if (!matchesDeleteScope(deleting, snapshot.modelChannels.channels)) {
      setDeleting(null);
      message(t("模型配置已发生变化，请刷新后重试"));
      return;
    }
    void change(async () => {
      try {
        await api.deleteChannel(deleting);
      } catch (cause) {
        if (!(cause instanceof ApiRequestError && (cause.status === 404
          || (cause.status === 409 && cause.code === "channel_members_changed")))) throw cause;
        // Another client changed the server state after the latest local read.
        setDeleting((current) => current === deleting ? null : current);
        await appStore.refresh();
        throw new Error(t("模型配置已发生变化，请刷新后重试"), { cause });
      }
    }).then((ok) => {
      if (ok) setDeleting((current) => current === deleting ? null : current);
    });
  };
  const submitMove = async () => {
    const snapshot = appStore.getSnapshot();
    if (!moving || !movingHashes.length || submittedMove.current || snapshot.cursorBusy) return;
    if (moving.lostTarget || !matchesMoveTarget(moving, snapshot.modelChannels.channels)) {
      setMoving((draft) => draft === moving ? { ...draft, lostTarget: true } : draft);
      return;
    }
    const currentModels = moveModelMap(snapshot.models);
    const currentHashes = availableMoveHashes(moving, currentModels);
    // A catalogue publication may precede React's next render. Never
    // move a different subset from the one the user just saw selected.
    if (currentHashes.length !== movingHashes.length || currentHashes.some((hash, index) => hash !== movingHashes[index])) {
      setMoving(draft => draft === moving ? pruneMoveSources(draft, currentModels) : draft);
      return;
    }
    const currentReview = pruneMoveSources(moving, currentModels);
    const submitted: MoveDraft = { ...currentReview, hashes: [...currentHashes],
      reviewedSources: new Map(currentReview.reviewedSources), submitting: true };
    submittedMove.current = submitted;
    setMoving((draft) => draft === moving ? submitted : draft);
    let success = false;
    try {
      success = await change(() => api.moveChannelModels(submitted.target || null, submitted.hashes));
    } finally {
      if (submittedMove.current === submitted) submittedMove.current = null;
      setMoving((draft) => draft !== submitted ? draft : success ? null : { ...submitted, submitting: false });
    }
  };
  const editMove = (edit: (draft: MoveDraft) => MoveDraft) => {
    if (submittedMove.current) return;
    setMoving((draft) => draft && !draft.submitting ? edit(draft) : draft);
  };
  const changeMoveSources = (hashes: string[]) => {
    const selected = new Set(movingHashes);
    const requested = [...new Set(hashes)];
    const latestModels = moveModelMap(appStore.getSnapshot().models);
    editMove(draft => {
      const reviewedSources = new Map<string, MoveSourceReview>();
      for (const hash of requested) {
        let review: MoveSourceReview | undefined;
        if (selected.has(hash)) {
          // ModelSelect sends the whole new selection, not the clicked key.
          // An old selected entry must keep exactly its reviewed generation.
          review = moving?.reviewedSources.get(hash);
          if (!matchesMoveSource(review, draft.reviewedSources.get(hash))) continue;
        } else {
          // This entry was not selected in the actual rendered picker.
          // Capture that displayed model, then validate its generation
          // against the accepted store at the explicit selection event.
          const displayed = knownModels.get(hash);
          if (displayed) review = reviewMoveSource(displayed);
        }
        if (review && matchesMoveSource(review, latestModels.get(hash))) {
          reviewedSources.set(hash, review);
        }
      }
      return { ...draft, hashes: [...reviewedSources.keys()], reviewedSources,
        lostSelection: draft.lostSelection || reviewedSources.size !== requested.length };
    });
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
    const session = editorSession.current;
    if (!editor || !session || session.headers !== editor.headers || session.submitting) return;
    const snapshot = appStore.getSnapshot();
    if (snapshot.cursorBusy) return;
    reconcileEditor(session);
    if (session.conflicts.length > 0) return; // no actual PUT if current target/conflict changed
    setSessionSaveError(session);
    const submittedDraft = session.draft;
    const submittedId = session.id;
    session.submitting = true;
    try {
      const input = channelInput(submittedDraft);
      let receipt: ModelChannel | undefined;
      const saved = await change(async () => {
        receipt = submittedId ? await api.updateChannel(submittedId, input) : await api.createChannel(input);
        session.readIdAtReceipt = appStore.getSnapshot().modelChannelsReadId;
      }, error => setSessionSaveError(session, error));
      if (!saved || !receipt || editorSession.current !== session) return;
      if (sameChannelDraft(submittedDraft, session.draft)) {
        closeEditor();
        return;
      }
      // Retain edits and the same Monaco model. A completed create now owns
      // the returned channel, so the next save updates it instead of creating again.
      session.id = receipt.id;
      session.base = channelDraftBase(receipt);
      session.draft = {
        ...session.draft,
        config: { ...session.draft.config, custom_headers: receipt.custom_headers },
      };
      publishEditor(session);
      message(t("已保存提交时的内容，请再次保存后续修改"));
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause);
      setSessionSaveError(session, error);
      message(error);
    } finally {
      session.submitting = false;
      if (editorSession.current === session) reconcileEditor(session);
    }
  };
  const selection = modelChannels.selection;
  const publication = <Select fullOptionLabels ariaLabel={t("发布到 Cursor 的 API 模型")}
    value={modelChannelsConfirmed ? (selection.mode === "channel" ? selection.channel_id : selection.mode) : ""}
    disabled={cursorBusy || !modelChannelsConfirmed}
    describeSelectedValue={!modelChannelsConfirmed}
    options={modelChannelsConfirmed ? [
      { value: "all", label: t("全部 API 模型") }, { value: "none", label: t("不发布 API 模型") },
      ...modelChannels.channels.map((c) => ({ value: c.id, label: c.name })),
    ] : [{ value: "", label: busy ? t("加载中…") : t("来源不可用") }]}
    onChange={(value) => {
      const latest = appStore.getSnapshot();
      if (!modelChannelsConfirmed || !latest.modelChannelsReadId || latest.cursorBusy) return;
      const next: ModelChannelSelection = value === "all" || value === "none" ? { mode: value } : { mode: "channel", channel_id: value };
      void change(() => api.selectChannel(next));
    }} />;
  const dialogs = <>
    {editor && <Modal unmountOnHide open title={editor.id ? t("编辑渠道") : t("新建渠道")} busy={cursorBusy}
      submitDisabled={editor.conflicts.length > 0}
      banner={editor.conflicts.length > 0
        ? <div className={styles.saveError} role="alert" tabIndex={0}>
            <strong>{t("模型配置已发生变化，请刷新后重试")}</strong>
            {editor.saveError && <div>{editor.saveError}</div>}
          </div>
        : editor.saveError ? <div className={styles.saveError} role="alert" tabIndex={0}>
            <strong>{t("保存失败")}</strong>{editor.saveError === t("保存失败") ? null : <div>{editor.saveError}</div>}
          </div> : undefined}
      onClose={closeEditor} onSubmit={() => void save()} submitLabel={t("保存")}>
      <ChannelEditor value={editor.draft} headers={editor.headers} onChange={(draft) => {
        const session = editorSession.current;
        if (!session || session.headers !== editor.headers || session.applyingRemoteHeaders) return;
        session.draft = draft;
        if (!session.submitting) reconcileEditor(session);
        publishEditor(session);
      }} />
    </Modal>}
    <DestructiveConfirm open={deleting !== null && (deleteScopeCurrent || cursorBusy)} title={t("删除渠道")} busy={cursorBusy} onCancel={() => setDeleting(null)} confirmLabel={t("删除")} onConfirm={confirmDelete}>
      <p>{t("将删除渠道及其 {count} 个模型，保留调用历史。删除当前渠道后会停止发布 API 模型。", { count: deleting?.model_hashes.length ?? 0 })}</p>
    </DestructiveConfirm>
    <Modal unmountOnHide open={moving !== null} title={t("移动模型")} busy={cursorBusy || movePending} submitLabel={t("移动")} submitDisabled={movingHashes.length === 0 || targetInvalid}
      onClose={() => { if (!submittedMove.current) setMoving(null); }} onSubmit={() => void submitMove()}>
      {moving && <div className={styles.editor}>
        {/* Remount both pickers so an already-open portal cannot remain interactive while submitting. */}
        <ModelSelect key={movePending ? "submitted-models" : "draft-models"} disabled={movePending}
          mode="multiple" label={t("选择模型")}
          emptyLabel={movePending ? t("已选 {count} 项", { count: moving.hashes.length }) : t("未选择模型")}
          options={models.map((m) => ({ value: m.model_hash, label: m.display_name, group: modelProviderName(m) }))}
          value={movePending ? [] : movingHashes}
          onChange={changeMoveSources} />
        {(selectionChanged || moving.lostSelection) && <small role="status">{t("模型不可用")}</small>}
        <FormField label={t("目标渠道")} hintElementId={moveTargetHintId} hint={t("移入渠道时使用该渠道的连接设置；移出后保留现有连接设置。")}>
          <Select key={movePending ? "submitted-target" : "draft-target"} disabled={movePending}
            ariaLabel={t("目标渠道")} value={moving.target}
            unavailableValueLabel={targetInvalid ? t("来源不可用") : undefined}
            ariaInvalid={targetInvalid || undefined} ariaDescribedBy={targetInvalid ? `${moveTargetHintId} ${moveTargetErrorId}` : moveTargetHintId}
            options={[{ value: "", label: t("未分配渠道") }, ...modelChannels.channels.map((c) => ({ value: c.id, label: c.name }))]}
            onChange={(target) => editMove((draft) => ({ ...draft, target, lostTarget: false,
              targetCreatedAtMs: appStore.getSnapshot().modelChannels.channels.find((channel) => channel.id === target)?.created_at_ms,
            }))} />
          {targetInvalid && <small id={moveTargetErrorId} role="alert">{t("目标渠道")} · {t("来源不可用")}</small>}
        </FormField>
      </div>}
    </Modal>
    <Modal unmountOnHide open={reasoning !== null} title={t("批量设置推理强度")} busy={cursorBusy}
      onClose={() => { if (!appStore.getSnapshot().cursorBusy) setReasoning(null); }} submitLabel={t("应用到全部成员")}
      onSubmit={() => {
        if (!reasoning || appStore.getSnapshot().cursorBusy) return;
        const submitted = reasoning;
        void change(() => api.channelReasoning(submitted.channel.id, submitted.effort || null)).then((ok) => {
          if (ok) setReasoning(current => current === submitted ? null : current);
        });
      }}>
      {reasoning && <FormField label={reasoning.channel.name}><Select describeSelectedValue disabled={cursorBusy} ariaLabel={t("推理强度")} value={reasoning.effort} options={[
        { value: "", label: t("不设置") },
        ...(reasoning.channel.type === "openai" ? [{ value: "none", label: t("不传入") }] : []),
        ...["low", "medium", "high", "xhigh", "max"].map((value) => ({ value, label: value })),
      ]} onChange={(effort) => {
        // A submitted bulk operation owns the selected value until its receipt.
        if (appStore.getSnapshot().cursorBusy) return;
        setReasoning(current => current === reasoning ? { ...current, effort } : current);
      }} /></FormField>}
    </Modal>
  </>;
  return { publication, dialogs, measurements, measuringAll, measure, measureAll,
    create: () => openEditor(emptyChannelDraft()),
    edit: (channel: ModelChannel) => openEditor({ config: channel, headers: JSON.stringify(channel.custom_headers, null, 2) }, channel),
    remove: (channel: ModelChannel) => setDeleting({ id: channel.id, model_hashes: [...channel.model_hashes] }),
    move: (model?: Model) => {
      if (submittedMove.current) return;
      const reviewedSources = new Map<string, MoveSourceReview>();
      if (model) {
        const review = reviewMoveSource(model);
        const current = appStore.getSnapshot().models.find(item => item.model_hash === review.model_hash);
        if (matchesMoveSource(review, current)) reviewedSources.set(review.model_hash, review);
      }
      setMoving({ target: "", hashes: [...reviewedSources.keys()], reviewedSources,
        lostSelection: Boolean(model && reviewedSources.size === 0) });
    },
    reasoning: (channel: ModelChannel) => setReasoning({ channel, effort: "" }),
    reorder: (ids: string[]) => void change(() => api.reorderChannels(ids)),
  };
}
