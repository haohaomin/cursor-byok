import { maxSystemPromptBytes, systemPromptBytes, trimSystemPrompt } from "../../shared/utils/modelSystemPrompt";
import { cloneElement, isValidElement, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { useNavigate } from "react-router-dom";
import { api, ApiRequestError, configuredPluginModels, type Model, type ModelBackup, type ModelInput, type ModelChannel } from "../../shared/api";
import { CursorCaGate, CursorCaProvider, CursorModelGate, CursorModelProvider } from "./CursorGates";
import { useChannelControls } from "./channels/useChannelControls";
import { useChannelSections } from "./channels/useChannelSections";
import { CursorModelEditor, emptyCursorModelDraft, type CursorModelDraft } from "./CursorModelEditor";
import { discoveryHeadersKey } from "./cursorDiscoveryHeaders";
import { rebaseModelOwnedDraft, projectModelOwnedReceipt } from "./modelOwnedDraftRebase";
import { isPositiveSafeTokenLimit, parseCursorTokenLimit } from "./cursorTokenLimitDrafts";
import { CursorModelTestResult, isModelTestCancellationState, type CursorModelTestState, type ModelTestCancellationStatus } from "./CursorModelTestResult";
import { CursorRemoteGuide } from "./CursorRemoteGuide";
import { DestructiveConfirm } from "../../shared/ui/DestructiveConfirm";
import styles from "./CursorSettings.module.scss";
import { PageContent } from "../../shell/layout/PageContent";
import { LegacyModelImport } from "./LegacyModelImport";
import { OpenCursorButton } from "./OpenCursorButton";
import { ActionMenu } from "../../shared/ui/ActionMenu";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";
import controls from "../../shared/ui/Controls.module.scss";
import { Icon } from "../../shared/ui/Icon";
import { Modal } from "../../shared/ui/Modal";
import { Switch } from "../../shared/ui/Switch";
import { TooltipTrigger } from "../../shared/ui/TooltipTrigger";
import { addIcon } from "../../shared/ui/icons";
import { useMessage } from "../../shared/ui/message";
import { PageActions } from "../../shell/PageActions";
import { appStore, useAppStore } from "../../shared/store/appStore";
import type { OrdinaryModelTestScope } from "../../shared/store/modelTestAuthority";

const SINGLE_CANCEL_SETTLE_MS = 12_000;
const EMPTY_DISCOVERY_OPTIONS: string[] = [];

// The server resolves a channel discovery against its current connection.
// Keep this private identity in memory; it includes credentials, never output.
function channelDiscoveryKey(channel: ModelChannel): string {
  return JSON.stringify([
    channel.id, channel.created_at_ms, channel.type, channel.base_url, channel.api_key,
    channel.custom_headers_enabled, discoveryHeadersKey(JSON.stringify(channel.custom_headers)),
  ]);
}
function currentDiscoveryChannel(opened: ModelChannel, channels: ModelChannel[]): ModelChannel | undefined {
  return channels.find(channel => channel.id === opened.id &&
    channel.created_at_ms === opened.created_at_ms && channel.type === opened.type);
}
type SingleTestCancellation = {
  status: ModelTestCancellationStatus;
  controller: AbortController;
  timer?: number;
  stoppedWaiting: boolean;
};
type ActiveModelTest = {
  testId: string;
  controller: AbortController;
  cancelling: boolean;
  batch: boolean;
  scope?: OrdinaryModelTestScope;
  singleCancellation?: SingleTestCancellation;
};
type ScopedModelTestResult = { state: CursorModelTestState; scope?: OrdinaryModelTestScope };
type TestModelIdentity = Pick<Model, "model_hash" | "display_name">;
type BatchTestOutcome = "success" | "failure" | "cancelled";
type SingleTestOutcome = BatchTestOutcome | "cancel_requested" | "not_started";

function isModelEditorFocusVisible(button: HTMLButtonElement | null | undefined): button is HTMLButtonElement {
  if (!button?.isConnected || button.disabled) return false;
  const rect = button.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 &&
    button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
}

function matchesModelDeleteReview(review: Model, catalogue: readonly Model[]): boolean {
  return catalogue.some(model => model.model_hash === review.model_hash &&
    model.created_at_ms === review.created_at_ms && model.type === review.type);
}

export function CursorSettingsPage() {
  const { models, modelTestScopes, cursorHarness, cursorBusy, plugins, modelChannels } = useAppStore();
  const channelControls = useChannelControls();
  const [draftChannel, setDraftChannel] = useState<ModelChannel | undefined>();
  const navigate = useNavigate();
  const message = useMessage();
  const [draft, setDraft] = useState<CursorModelDraft | null>(null);
  const currentDraft = useRef<CursorModelDraft | null>(null);
  const editAuthority = useRef<Model | null>(null);
  const ownedSavePending = useRef(false);
  const setEditorDraft = (next: CursorModelDraft | null) => {
    currentDraft.current = next;
    setDraft(next);
  };
  const draftRevision = useRef(0);
  const [editing, setEditing] = useState<Model | null>(null);
  const [catalogue, setCatalogue] = useState<{ options: string[]; owner: string | null }>({ options: [], owner: null });
  const scopedAdd = Boolean(draft && draftChannel && !editing);
  const acceptedChannel = scopedAdd && draftChannel
    ? currentDiscoveryChannel(draftChannel, modelChannels.channels) : undefined;
  const acceptedKey = acceptedChannel ? channelDiscoveryKey(acceptedChannel) : null;
  // Immediately retire obsolete options in the render that accepts a new
  // connection, including a cached route whose effects were disconnected.
  // Preserve array identity for the editor's same-source deferred focus path.
  const modelOptions = scopedAdd && (acceptedKey === null || catalogue.owner !== acceptedKey)
    ? EMPTY_DISCOVERY_OPTIONS : catalogue.options;
  const [discovering, setDiscovering] = useState(false);
  const discovery = useRef<AbortController | null>(null);
  const discoveryOwner = useRef<string | null>(null);
  useEffect(() => () => discovery.current?.abort(), []);
  const [batchAdding, setBatchAdding] = useState(false);
  const { active: caPageActive } = useKeepAliveContext();
  const caVisit = useRef({ active: caPageActive, revision: 0 });
  const [caVisitCommand, setCaCommand] = useState<string | null>(null);
  const caCommand = caPageActive ? caVisitCommand : null;
  const [caCopyStatus, setCaCopyStatus] = useState<"pending" | "copied" | "manual">("pending");
  const [waitingForCaRefresh, setWaitingForCaRefresh] = useState(false);
  const [deleting, setDeleting] = useState<Model | null>(null);
  const deleteReviewCurrent = deleting === null || matchesModelDeleteReview(deleting, models);
  const [confirmDisableTakeover, setConfirmDisableTakeover] = useState(false);
  const [remoteGuideOpen, setRemoteGuideOpen] = useState(false);
  const moreMenuButton = useRef<HTMLButtonElement>(null);
  const remoteGuideOpener = useRef<HTMLButtonElement>(null);
  const openRemoteGuide = () => {
    remoteGuideOpener.current = moreMenuButton.current;
    setRemoteGuideOpen(true);
  };
  const returnRemoteGuideFocus = () => {
    const button = remoteGuideOpener.current;
    // A route change can remove the toolbar or mount a different trigger.
    return button === moreMenuButton.current && button?.isConnected && !button.disabled && button.getClientRects().length > 0
      ? button
      : null;
  };
  const [testingModelHashes, setTestingModelHashes] = useState<Set<string>>(() => new Set());
  const [modelTestResults, setModelTestResults] = useState<Map<string, ScopedModelTestResult>>(() => new Map());
  const [savingAndTesting, setSavingAndTesting] = useState(false);
  const [batchTesting, setBatchTesting] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const activeModelTests = useRef(new Map<string, ActiveModelTest>());
  const addModelButton = useRef<HTMLButtonElement>(null);
  const modelEditorFocus = useRef<{ opener: HTMLButtonElement | null; originalHash?: string; savedHash?: string } | null>(null);
  const [modelSaveError, setModelSaveError] = useState<string | null>(null);
  const modelSaveAttempt = useRef(0);
  const backupInput = useRef<HTMLInputElement>(null);
  const caReady = cursorHarness?.ca === "ready";
  const degraded = cursorHarness?.integration === "degraded";
  const takeoverEnabled = degraded || cursorHarness?.integration === "enabled";
  const takeoverStatus = degraded ? t("接管未生效") : takeoverEnabled ? t("本机已接管") : t("本机未接管");
  const takeoverLabel = takeoverEnabled ? t("关闭接管Cursor") : t("开启接管Cursor");
  const pluginModels = configuredPluginModels(plugins);
  const testTargets = [
    ...models.map((model) => ({ model_hash: model.model_hash, display_name: model.display_name })),
    ...pluginModels.map((model) => ({ model_hash: model.id, display_name: model.displayName })),
  ];
  useLayoutEffect(() => {
    if (!deleting || deleteReviewCurrent) return;
    // Retire only the reviewed generation, not a later explicit opener.
    // The render already hides stale review controls, including on reentry.
    setDeleting(current => current === deleting ? null : current);
  }, [deleting, deleteReviewCurrent]);
  useLayoutEffect(() => {
    caVisit.current.active = caPageActive;
    if (!caPageActive) {
      caVisit.current.revision += 1;
      // The cached page no longer owns an unconfirmed installation prompt.
      setCaCommand(null);
      setCaCopyStatus("pending");
    }
  }, [caPageActive]);
  useEffect(() => {
    if (!caCommand) return;
    let active = true;
    void api.copyCursorText(caCommand).then(
      () => { if (active) setCaCopyStatus("copied"); },
      () => { if (active) setCaCopyStatus("manual"); },
    );
    return () => { active = false; };
  }, [caCommand]);

  const initializeCa = async () => {
    if (!caVisit.current.active) return;
    const revision = caVisit.current.revision;
    const status = await appStore.initializeCursorCa();
    if (caVisit.current.active && caVisit.current.revision === revision && status?.ca === "untrusted" && status.ca_install_command) {
      setCaCopyStatus("pending");
      setCaCommand(status.ca_install_command);
    }
  };
  const rememberModelEditorOpener = (originalHash?: string) => {
    modelSaveAttempt.current++;
    setModelSaveError(null);
    const active = document.activeElement;
    modelEditorFocus.current = { opener: active instanceof HTMLButtonElement ? active : null, originalHash };
  };
  const returnModelEditorFocus = () => {
    const session = modelEditorFocus.current;
    const opener = session?.opener;
    if ((!session?.savedHash || session.savedHash === session.originalHash) && isModelEditorFocusVisible(opener)) return opener;
    if (session?.savedHash) {
      // Rekeying a confirmed model destroys the old row and its opener.
      // Don't scroll a collapsed or offscreen virtual row into view.
      const row = document.querySelector(`[data-cursor-model-focus="${CSS.escape(session.savedHash)}"]`);
      const edit = [...(row?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])]
        .find((button) => button.textContent?.trim() === t("编辑"));
      if (isModelEditorFocusVisible(edit)) return edit;
    }
    return isModelEditorFocusVisible(addModelButton.current) ? addModelButton.current : null;
  };
  useLayoutEffect(() => {
    if (!scopedAdd || !draftChannel) return;
    if (acceptedKey === channelDiscoveryKey(draftChannel)) return;
    // An old result must not keep an outdated set of selectable model IDs.
    // A newer request (if any) already owns the accepted source.
    if (discovery.current && discoveryOwner.current !== acceptedKey) {
      discovery.current.abort();
      discovery.current = null;
      discoveryOwner.current = null;
      setDiscovering(false);
    }
    setCatalogue(current => current.owner === acceptedKey ? current : { options: [], owner: null });
    if (!acceptedChannel) return;
    setDraftChannel(acceptedChannel);
    // Only connection fields managed by the channel, not model-specific
    // names, notes, limits, or other local unsent editor values.
    setDraft(current => current && ({
      ...current, manualBatchIds: undefined,
      model: { ...current.model, type: acceptedChannel.type, base_url: acceptedChannel.base_url,
        use_full_url: acceptedChannel.use_full_url, api_key: acceptedChannel.api_key,
        openai_endpoint: acceptedChannel.openai_endpoint, custom_headers_enabled: acceptedChannel.custom_headers_enabled,
        custom_headers: { ...acceptedChannel.custom_headers }, group_name: acceptedChannel.name },
      customHeadersText: JSON.stringify(acceptedChannel.custom_headers, null, 2),
    }));
  }, [scopedAdd, draftChannel, acceptedChannel, acceptedKey]);

  const openNew = (channel?: ModelChannel) => {
    rememberModelEditorOpener();
    editAuthority.current = null;
    setDraftChannel(channel);
    const next = emptyCursorModelDraft();
    next.model.sort_order = models.length + 1;
    if (channel) {
      const { id: _id, sort_order: _order, name, model_hashes: _members, created_at_ms: _created, updated_at_ms: _updated, ...connection } = channel;
      next.model = { ...next.model, ...connection, group_name: name };
      next.providerId = `builtin/${channel.type}`;
      next.customHeadersText = JSON.stringify(channel.custom_headers, null, 2);
    }
    setEditing(null);
    setCatalogue({ options: [], owner: null });
    setEditorDraft(next);
  };
  const openEdit = (model: Model) => {
    rememberModelEditorOpener(model.model_hash);
    editAuthority.current = model;
    setDraftChannel(modelChannels.channels.find((c) => c.model_hashes.includes(model.model_hash)));
    setEditing(model);
    setCatalogue({ options: [model.model_id], owner: null });
    setEditorDraft({
      providerId: `builtin/${model.type}`,
      model: modelInput(model),
      tokenLimitEdits: {},
      openAIExtraParamsText: JSON.stringify(model.openai_extra_params, null, 2),
      customHeadersText: JSON.stringify(model.custom_headers, null, 2),
      anthropicExtraParamsText: JSON.stringify(model.anthropic_extra_params, null, 2),
    });
  };
  const changeDraft = (next: CursorModelDraft | null) => {
    draftRevision.current++;
    if (!draft || !next
      || draft.model.type !== next.model.type
      || draft.model.base_url !== next.model.base_url
      || draft.model.api_key !== next.model.api_key
      || draft.model.custom_headers_enabled !== next.model.custom_headers_enabled
      || (draft.customHeadersText !== next.customHeadersText
        && discoveryHeadersKey(draft.customHeadersText) !== discoveryHeadersKey(next.customHeadersText))) {
      discovery.current?.abort();
      discovery.current = null;
      discoveryOwner.current = null;
      setDiscovering(false);
      setCatalogue({ options: [], owner: null });
      if (next) next = { ...next, manualBatchIds: undefined };
    }
    if (!next) editAuthority.current = null;
    setEditorDraft(next);
  };
  const sameEditedModel = (opened: Model, catalogue: Model[]) => catalogue.find(model =>
    model.model_hash === opened.model_hash && model.created_at_ms === opened.created_at_ms && model.type === opened.type);
  const reconcileOwnedFields = (latest: Model, current: CursorModelDraft) => {
    const base = editAuthority.current;
    if (!base || base.model_hash !== latest.model_hash || base.created_at_ms !== latest.created_at_ms || base.type !== latest.type) return current;
    const rebased = rebaseModelOwnedDraft(base, current, latest);
    editAuthority.current = latest;
    if (rebased !== current) setEditorDraft(rebased);
    return rebased;
  };
  useLayoutEffect(() => {
    const current = currentDraft.current;
    // The measured workflow is an ordinary standalone OpenAI model editor.
    // Do not rebase channel-managed connection fields or protocol changes.
    if (!editing || draftChannel || !current || editing.type !== "openai" ||
        current.model.type !== editing.type || cursorBusy || savingAndTesting || ownedSavePending.current) return;
    const latest = sameEditedModel(editing, models);
    if (latest) reconcileOwnedFields(latest, current);
  }, [editing, draftChannel, models, cursorBusy, savingAndTesting]);

  const discover = async (): Promise<boolean> => {
    if (!draft) return false;
    const session = modelEditorFocus.current;
    const ownedChannel = scopedAdd ? draftChannel : undefined;
    const latestSource = ownedChannel
      ? currentDiscoveryChannel(ownedChannel, appStore.getSnapshot().modelChannels.channels) : undefined;
    const owner = latestSource ? channelDiscoveryKey(latestSource) : null;
    if (ownedChannel && (owner === null || owner !== acceptedKey)) return false;
    const controller = new AbortController();
    discovery.current?.abort();
    discovery.current = controller;
    discoveryOwner.current = owner;
    const { signal } = controller;
    const stillCurrent = () => {
      if (signal.aborted || discovery.current !== controller || modelEditorFocus.current !== session) return false;
      if (!ownedChannel) return true;
      const current = currentDiscoveryChannel(ownedChannel, appStore.getSnapshot().modelChannels.channels);
      return current !== undefined && channelDiscoveryKey(current) === owner;
    };
    setDiscovering(true);
    try {
      const result = draftChannel ? await api.discoverChannel(draftChannel.id, signal) : await api.discoverModels({
        type: draft.model.type,
        base_url: draft.model.base_url.trim(),
        api_key: draft.model.api_key.trim(),
        custom_headers_enabled: draft.model.custom_headers_enabled,
        custom_headers: draft.model.custom_headers_enabled ? parseHeaders(draft.customHeadersText) : {},
      }, signal);
      if (!stillCurrent()) return false;
      setCatalogue({ options: [...new Set(result.models)], owner });
      return true;
    } catch (cause) {
      if (stillCurrent()) message(errorText(cause));
      return false;
    } finally {
      if (discovery.current === controller) {
        discovery.current = null;
        discoveryOwner.current = null;
        setDiscovering(false);
      }
    }
  };
  const persist = async (): Promise<Model | null> => {
    if (!draft) return null;
    const session = modelEditorFocus.current;
    const attempt = ++modelSaveAttempt.current;
    setModelSaveError(null);
    // A failed receipt belongs to this attempt, not the global store error,
    // which can be replaced by unrelated refreshes while the modal is hidden.
    const reportFailure = (error: string) => {
      if (modelEditorFocus.current === session && modelSaveAttempt.current === attempt) {
        setModelSaveError(error || t("保存失败"));
      }
    };
    let ordinary = false;
    try {
      const standaloneEditing = Boolean(editing && !draftChannel && editing.type === "openai");
      let submitted = standaloneEditing ? currentDraft.current ?? draft : draft;
      ordinary = Boolean(standaloneEditing && editing?.type === submitted.model.type);
      if (ordinary && editing) {
        const latest = sameEditedModel(editing, appStore.getSnapshot().models);
        if (!latest) throw new Error(t("模型配置已发生变化，请刷新后重试"));
        submitted = reconcileOwnedFields(latest, submitted);
      }
      const input = draftInput(submitted);
      if (ordinary) ownedSavePending.current = true;
      const saved = editing ? await appStore.updateCursorModel(editing.model_hash, input, reportFailure)
        : (await appStore.createModels([input], draftChannel?.id, reportFailure))?.[0] ?? null;
      if (saved && modelEditorFocus.current === session) {
        if (session?.originalHash) session.savedHash = saved.model_hash;
        const current = currentDraft.current;
        // A successful receipt becomes the next baseline, including a re-key.
        // Retain user edits accepted during the request, but do not carry an
        // old, untouched group into the next Save.
        if (ordinary && current) {
          const rebased = projectModelOwnedReceipt(submitted, current, saved);
          if (rebased !== current) setEditorDraft(rebased);
        }
        editAuthority.current = saved;
      }
      return saved;
    } catch (cause) {
      reportFailure(errorText(cause));
      throw cause;
    } finally {
      // The store may publish the receipt before its Promise returns.
      // Keep ordinary catalog rebasing paused until receipt projection has
      // compared actual later edits to the submitted groups.
      if (ordinary) ownedSavePending.current = false;
    }
  };
  const batchAddModels = async (drafts: CursorModelDraft[]): Promise<boolean> => {
    if (!draft || drafts.length === 0) return false;
    setBatchAdding(true);
    try {
      const inputs = drafts.map((item, index) => draftInput({
        ...item,
        model: {
          ...item.model,
          sort_order: models.length + index + 1,
        },
      }));
      const created = await appStore.createModels(inputs, draftChannel?.id);
      if (!created) {
        message(appStore.getSnapshot().error || t("批量添加失败"));
        return false;
      }
      message(t("批量添加完成：新增 {count} 个模型", { count: created.length }));
      changeDraft(null);
      setEditing(null);
      return true;
    } catch (cause) {
      message(errorText(cause));
      return false;
    } finally {
      setBatchAdding(false);
    }
  };
  const save = async () => {
    const submittedRevision = draftRevision.current;
    const session = modelEditorFocus.current;
    try {
      const saved = await persist();
      if (!saved || modelEditorFocus.current !== session) return;
      if (draftRevision.current !== submittedRevision) {
        // The editor accepted further input during the request. Keep it, and
        // target the confirmed model on the next save (including a first create).
        setEditing(saved);
        message(t("已保存提交时的内容，请再次保存后续修改"));
        return;
      }
      changeDraft(null);
      setEditing(null);
    } catch (cause) {
      message(errorText(cause));
    }
  };
  const requestSingleTestCancellation = async (modelHash: string, active: ActiveModelTest) => {
    if (active.singleCancellation && active.singleCancellation.status !== "cancel_unconfirmed") return;
    const attempt: SingleTestCancellation = {
      status: "cancel_pending", controller: new AbortController(), stoppedWaiting: false,
    };
    active.singleCancellation = attempt;
    const current = () => activeModelTests.current.get(modelHash) === active && active.singleCancellation === attempt;
    const publish = (status: ModelTestCancellationStatus) => {
      attempt.status = status;
      setModelTestResults((results) => new Map(results).set(modelHash, { scope: active.scope, state: { status } }));
    };
    publish("cancel_pending");
    attempt.timer = window.setTimeout(() => {
      if (!current()) return;
      if (attempt.status === "cancel_pending") {
        // A lost acknowledgement does not mean the actual test was cancelled.
        publish("cancel_unconfirmed");
        attempt.controller.abort();
      } else if (attempt.status === "cancel_requested") {
        // The service accepted the request; we still did not observe a terminal result.
        attempt.stoppedWaiting = true;
        active.controller.abort();
      }
    }, SINGLE_CANCEL_SETTLE_MS);
    try {
      await api.cancelModelTest(modelHash, active.testId, attempt.controller.signal);
      if (current() && attempt.status === "cancel_pending") publish("cancel_requested");
    } catch (cause) {
      if (!current() || attempt.status !== "cancel_pending") return;
      window.clearTimeout(attempt.timer);
      publish("cancel_unconfirmed");
      message(t("取消测试失败：{error}", { error: errorText(cause) }), { duration: 5000 });
    }
  };
  const cancelModelTest = async (modelHash: string) => {
    const active = activeModelTests.current.get(modelHash);
    if (!active || active.cancelling) return;
    if (!active.batch) {
      await requestSingleTestCancellation(modelHash, active);
      return;
    }
    active.cancelling = true;
    active.controller.abort();
    try {
      await api.cancelModelTest(modelHash, active.testId);
    } catch (cause) {
      message(t("取消测试失败：{error}", { error: errorText(cause) }), { duration: 5000 });
    }
  };
  const cancelAllModelTests = async () => {
    await Promise.all([...activeModelTests.current.keys()].map((modelHash) => cancelModelTest(modelHash)));
  };
  function testModel(model: TestModelIdentity, notify: false): Promise<BatchTestOutcome>;
  function testModel(model: TestModelIdentity, notify?: true): Promise<SingleTestOutcome>;
  async function testModel(model: TestModelIdentity, notify = true): Promise<SingleTestOutcome> {
    const running = activeModelTests.current.get(model.model_hash);
    if (running) {
      await cancelModelTest(model.model_hash);
      return notify ? "not_started" : "cancelled";
    }
    const active: ActiveModelTest = {
      testId: crypto.randomUUID(), controller: new AbortController(), cancelling: false, batch: !notify,
      scope: appStore.getSnapshot().modelTestScopes.get(model.model_hash),
    };
    activeModelTests.current.set(model.model_hash, active);
    const scopeCurrent = () => activeModelTests.current.get(model.model_hash) === active
      && (!active.scope || appStore.getSnapshot().modelTestScopes.get(model.model_hash) === active.scope);
    const publishTerminal = (state: CursorModelTestState) => {
      if (!scopeCurrent()) return false;
      setModelTestResults((current) => new Map(current).set(model.model_hash, { scope: active.scope, state }));
      return true;
    };
    setModelTestResults((current) => {
      if (!isModelTestCancellationState(current.get(model.model_hash)?.state)) return current;
      const next = new Map(current);
      next.delete(model.model_hash);
      return next;
    });
    setTestingModelHashes((current) => new Set(current).add(model.model_hash));
    try {
      const result = await api.testModel(model.model_hash, active.testId, active.controller.signal);
      const published = publishTerminal({ status: "success", result });
      if (published && notify) message(t("模型 {model} 连通性测试成功（{duration} ms）", { model: model.display_name, duration: result.duration_ms }));
      return "success";
    } catch (cause) {
      if (active.singleCancellation) {
        if (cause instanceof ApiRequestError && cause.status === 409 && cause.code === "aborted") {
          publishTerminal({ status: "cancelled" });
          return "cancelled";
        }
        if (active.singleCancellation.stoppedWaiting && !(cause instanceof ApiRequestError)) return "cancel_requested";
      } else if (active.cancelling || active.controller.signal.aborted) {
        publishTerminal({ status: "cancelled" });
        return "cancelled";
      }
      const error = errorText(cause);
      const published = publishTerminal({ status: "error", error });
      if (published && notify) message(t("连通性测试失败：{error}", { error }), { duration: 5000 });
      return "failure";
    } finally {
      if (activeModelTests.current.get(model.model_hash) === active) {
        activeModelTests.current.delete(model.model_hash);
        setTestingModelHashes((current) => {
          const next = new Set(current);
          next.delete(model.model_hash);
          return next;
        });
      }
      const attempt = active.singleCancellation;
      if (attempt) {
        window.clearTimeout(attempt.timer);
        attempt.controller.abort();
      }
    }
  }
  const saveAndTest = async () => {
    setSavingAndTesting(true);
    let saved: Model | null = null;
    try {
      saved = await persist();
    } catch (cause) {
      message(errorText(cause));
    } finally {
      setSavingAndTesting(false);
    }
    if (!saved) return;
    setEditing(saved);
    await testModel(saved);
    await appStore.refresh();
  };
  const testAllModels = async () => {
    if (!testTargets.length || batchTesting || activeModelTests.current.size > 0) return;
    setBatchTesting(true);
    try {
      const results = await Promise.all(testTargets.map((model) => testModel(model, false)));
      const successful = results.filter((result) => result === "success").length;
      const failed = results.filter((result) => result === "failure").length;
      const cancelled = results.filter((result) => result === "cancelled").length;
      message(cancelled > 0
        ? t("连通性测试已取消：成功 {successful}，失败 {failed}", { successful, failed })
        : failed === 0
          ? t("全部 {count} 个模型连通性测试成功", { count: testTargets.length })
          : t("连通性测试完成：成功 {successful}，失败 {failed}", { successful, failed }),
      { duration: failed === 0 && cancelled === 0 ? 2400 : 5000 });
    } finally {
      setBatchTesting(false);
    }
  };
  const duplicateModel = async (model: Model) => {
    const names = new Set(models.map((item) => item.display_name));
    const baseName = t("{name} 副本", { name: model.display_name });
    let displayName = baseName;
    let suffix = 2;
    while (names.has(displayName)) {
      displayName = `${baseName} ${suffix}`;
      suffix += 1;
    }
    const created = await appStore.createModels([{
      ...modelInput(model),
      sort_order: models.length + 1,
      display_name: displayName,
    }], modelChannels.channels.find((c) => c.model_hashes.includes(model.model_hash))?.id);
    if (created) message(t("模型已复制"));
  };
  const reorderModels = useCallback(async (modelHashes: string[]) => {
    if (!await appStore.reorderCursorModels(modelHashes)) {
      message(appStore.getSnapshot().error || t("排序失败"));
    }
  }, [message]);

  const exportBackup = async () => {
    setBackupBusy(true);
    try {
      const backup = await api.exportModelBackup();
      const url = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `cursor-byok-models-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.append(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      message(t("渠道与模型配置已导出"));
    } catch (cause) { message(errorText(cause)); }
    finally { setBackupBusy(false); }
  };

  const importBackup = async (file: File) => {
    setBackupBusy(true);
    try {
      let value: unknown;
      try {
        value = JSON.parse(await file.text());
      } catch {
        throw new Error(t("配置备份不是有效 JSON"));
      }
      const backup = parseModelBackup(value);
      const result = await api.importModelBackup(backup);
      await appStore.refresh();
      message(t("导入完成：新增 {imported} 个模型，保留 {skipped} 个已有模型，并恢复渠道与发布范围。", { imported: result.imported, skipped: result.skipped }));
    } catch (cause) {
      message(errorText(cause), { duration: 5000 });
    } finally {
      setBackupBusy(false);
    }
  };

  const visibleModelTestResults = new Map<string, CursorModelTestState>();
  for (const [hash, entry] of modelTestResults) {
    if (!entry.scope || modelTestScopes.get(hash) === entry.scope
      || (testingModelHashes.has(hash) && isModelTestCancellationState(entry.state))) {
      visibleModelTestResults.set(hash, entry.state);
    }
  }

  const modelHashes = new Set(models.map((model) => model.model_hash));
  const channelSections = useChannelSections({
    models, catalog: modelChannels, pluginModels, disabled: cursorBusy || backupBusy,
    testing: testingModelHashes, results: visibleModelTestResults, measurements: channelControls.measurements,
    onAdd: openNew, onEditChannel: channelControls.edit, onDeleteChannel: channelControls.remove,
    onReasoning: channelControls.reasoning, onMeasure: (channel) => void channelControls.measure(channel),
    onReorderChannels: channelControls.reorder, onReorderModels: reorderModels,
    onEdit: openEdit, onDuplicate: (model) => void duplicateModel(model), onDelete: setDeleting, onMove: channelControls.move,
    onTest: (model) => void testModel(model), onTestPlugin: (model) => void testModel({ model_hash: model.id, display_name: model.displayName }),
    onPluginSettings: () => navigate("/plugins"),
  }).map((section) => modelHashes.has(section.key) && isValidElement<{ "data-cursor-model-focus"?: string }>(section.content)
    ? { ...section, content: cloneElement(section.content, { "data-cursor-model-focus": section.key }) }
    : section);

  const refreshCa = async () => {
    await appStore.refresh();
    if (appStore.getSnapshot().cursorHarness?.ca !== "ready") setWaitingForCaRefresh(false);
  };
  const openCaTerminal = () => {
    if (caCommand) void api.openCursorCaInstallTerminal(caCommand).catch((cause) => message(errorText(cause)));
    setCaCommand(null);
    setWaitingForCaRefresh(true);
  };
  const content = <CursorCaProvider><CursorCaGate busy={cursorBusy || backupBusy} waitingForRefresh={waitingForCaRefresh} onInitialize={() => void initializeCa()} onRefresh={() => void refreshCa()}>
    <div className={styles.page}>
      <LegacyModelImport afterImportFocusRef={addModelButton}>{({ busy: importingLegacyModels, previewing, open }) =>
        <CursorModelProvider><CursorModelGate busy={cursorBusy || backupBusy || importingLegacyModels} previewingImport={previewing} onAdd={() => openNew()} onImport={open}>{null}</CursorModelGate></CursorModelProvider>
      }</LegacyModelImport>
    </div>
  </CursorCaGate></CursorCaProvider>;

  const editorTestState = editing ? visibleModelTestResults.get(editing.model_hash) : undefined;
  const editorTesting = Boolean(editing && testingModelHashes.has(editing.model_hash));
  const editorCancelling = editorTesting && (editorTestState?.status === "cancel_pending" || editorTestState?.status === "cancel_requested");
  const confirmModelDeletion = () => {
    const review = deleting;
    if (!review) return;
    // An accepted directory change can arrive before React updates the dialog.
    if (!matchesModelDeleteReview(review, appStore.getSnapshot().models)) {
      setDeleting(current => current === review ? null : current);
      message(t("模型配置已发生变化，请刷新后重试"));
      return;
    }
    void appStore.deleteModel(review.model_hash);
    setDeleting(current => current === review ? null : current);
  };
  const closeModelEditor = () => {
    modelSaveAttempt.current++;
    setModelSaveError(null);
    // Closing has always asked to cancel an active test, but must not retry an
    // already attempted cancellation implicitly.
    if (editing) {
      const active = activeModelTests.current.get(editing.model_hash);
      if (active && !active.singleCancellation) void cancelModelTest(editing.model_hash);
    }
    changeDraft(null);
    setEditing(null);
  };

  return <>
    <PageActions position="left">
      <div className={styles.takeoverActions}>
        <span className={styles.takeoverStatus} title={degraded ? t("如需重新接管，请完全退出 Cursor，关闭接管后再开启。") : takeoverStatus}>{takeoverStatus}</span>
        <TooltipTrigger label={takeoverLabel} liveLabel>
          <Switch
            checked={takeoverEnabled}
            disabled={cursorBusy || backupBusy || (!takeoverEnabled && !caReady)}
            label={takeoverLabel}
            onChange={(enabled) => {
              if (enabled) void appStore.setCursorEnabled(true);
              else setConfirmDisableTakeover(true);
            }}
          />
        </TooltipTrigger>

      </div>
    </PageActions>
    <PageActions>
      <div className={styles.channelScope}><TooltipTrigger label={t("仅切换 API 模型；插件和模型组独立发布。已运行任务继续使用原模型。")}>{channelControls.publication}</TooltipTrigger></div>
      <button type="button" className={controls.secondary} disabled={!caReady || cursorBusy || backupBusy} onClick={channelControls.create}>{t("新建渠道")}</button>
      <input
        ref={backupInput}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void importBackup(file);
        }}
      />
      <ActionMenu label={t("更多")} triggerRef={moreMenuButton} items={[
        { id: "measure", label: channelControls.measuringAll ? t("测速中…") : t("全部目录测速"), disabled: cursorBusy || backupBusy || channelControls.measuringAll || modelChannels.channels.length === 0, onSelect: () => void channelControls.measureAll() },
        { id: "move", label: t("移动模型"), disabled: cursorBusy || backupBusy || models.length === 0, onSelect: () => channelControls.move() },
        { id: "test", label: batchTesting ? t("取消全部测试") : t("一键测试"), disabled: cursorBusy || backupBusy || testTargets.length === 0 || (!batchTesting && testingModelHashes.size > 0), onSelect: () => void (batchTesting ? cancelAllModelTests() : testAllModels()) },
        { id: "export", label: t("导出配置"), disabled: backupBusy || cursorBusy || (models.length === 0 && modelChannels.channels.length === 0), onSelect: () => void exportBackup() },
        { id: "import", label: t("导入配置"), disabled: backupBusy || cursorBusy, onSelect: () => backupInput.current?.click() },
        { id: "ssh", label: t("SSH / WSL 指南"), onSelect: openRemoteGuide },
        { id: "backup-info", type: "text", label: t("备份渠道、内置模型和发布范围；导出文件包含 API Key，请妥善保管") },
      ]} />
      <OpenCursorButton />

      <TooltipTrigger label={caReady ? t("添加模型") : t("请先初始化 CA")}><button ref={addModelButton} className={controls.iconButton} aria-label={t("添加模型")} disabled={!caReady || cursorBusy || backupBusy} onClick={() => openNew()}><Icon icon={addIcon} size="1.1em" /></button></TooltipTrigger>
    </PageActions>
    <PageContent title="Cursor" sections={caReady && (models.length > 0 || pluginModels.length > 0 || modelChannels.channels.length > 0) ? channelSections : [{ key: "cursor-settings", estimatedHeight: 380, content }]} />
    {channelControls.dialogs}
    <CursorRemoteGuide open={remoteGuideOpen} onClose={() => setRemoteGuideOpen(false)} returnFocus={returnRemoteGuideFocus} />
    <DestructiveConfirm
      open={confirmDisableTakeover}
      title={t("关闭接管Cursor？")}
      cancelLabel={t("取消")}
      confirmLabel={t("关闭接管")}
      onCancel={() => setConfirmDisableTakeover(false)}
      onConfirm={() => {
        setConfirmDisableTakeover(false);
        void appStore.setCursorEnabled(false);
      }}
    >
      <p>{t("请先保存工作并完全退出 Cursor。关闭接管后，BYOK 会恢复原代理设置和接管前的账号状态，保留你后来修改的设置、登录的账号或退出登录的选择。随后可重新打开 Cursor。")}</p>
    </DestructiveConfirm>
    <Modal fullHeight open={draft !== null} returnFocus={returnModelEditorFocus} title={editing ? t("编辑模型") : t("添加模型")} banner={draft && (modelSaveError || editorTesting || editorTestState) ? <>
      {modelSaveError && <div className={styles.saveError} role="alert" tabIndex={0}>
        <strong>{t("保存失败")}</strong>{modelSaveError === t("保存失败") ? null : <div>{modelSaveError}</div>}
      </div>}
      {(editorTesting || editorTestState) && <CursorModelTestResult state={editorTestState} testing={editorTesting} />}
    </> : undefined} busy={cursorBusy || backupBusy || savingAndTesting || batchAdding} onClose={closeModelEditor} onSubmit={() => void save()} submitLabel={t("保存")} secondaryAction={<button type="button" className={controls.secondary} disabled={cursorBusy || backupBusy || savingAndTesting || batchAdding || editorCancelling} onClick={() => void (editorTesting && editing ? cancelModelTest(editing.model_hash) : saveAndTest())}>{savingAndTesting ? t("处理中…") : editorTesting ? t("取消测试") : t("保存并测试")}</button>}>
      {draft && <>
        <CursorModelEditor channelName={acceptedChannel?.name ?? draftChannel?.name} draft={draft} modelOptions={modelOptions} discovering={discovering} onChange={changeDraft} onDiscover={discover} onBatchAdd={editing ? undefined : batchAddModels} batchAdding={batchAdding} />
      </>}
    </Modal>
    <ConfirmDialog open={caCommand !== null} title={t("安装本地 CA")} cancelLabel={t("关闭")} confirmLabel={t("打开终端")} onCancel={() => { setCaCommand(null); setCaCopyStatus("pending"); }} onConfirm={openCaTerminal}>
      <div className={styles.editor}>
        <strong>{t("需要授权安装证书")}</strong>
        <span role="status">{caCopyStatus === "copied"
          ? t("安装命令已自动复制。点击“打开终端”，将命令粘贴到终端中执行，并按提示输入密码。")
          : caCopyStatus === "manual" ? t("请手动复制下方文本。") : t("加载中…")}</span>
        <pre className={styles.command}>{caCommand}</pre>
      </div>
    </ConfirmDialog>
    <DestructiveConfirm open={deleting !== null && deleteReviewCurrent} title={t("删除模型")} cancelLabel={t("取消")} confirmLabel={t("删除")} onCancel={() => setDeleting(null)} onConfirm={confirmModelDeletion}><p>{t("确定删除这个模型吗？")}</p></DestructiveConfirm>
  </>;
}

function modelInput(model: Model): ModelInput {
  const { model_hash: _hash, created_at_ms: _created, updated_at_ms: _updated, ...input } = model;
  return input;
}

function parseModelBackup(value: unknown): ModelBackup {
  if (!value || typeof value !== "object") throw new Error(t("配置备份格式无效"));
  const record = value as Record<string, unknown>;
  if (record.format !== "cursor-byok-models" || record.version !== 2) throw new Error(t("仅支持版本 2 的渠道与模型备份"));
  if (!Array.isArray(record.models) || !Array.isArray(record.channels) || !record.selection) throw new Error(t("配置备份格式无效"));
  if (!record.models.length && !record.channels.length) throw new Error(t("备份必须包含至少一个模型或渠道"));
  return value as ModelBackup;
}

function draftInput(draft: CursorModelDraft): ModelInput {
  const modelId = draft.model.model_id.trim();
  const model = {
    ...draft.model,
    display_name: draft.model.display_name.trim() || modelId,
    base_url: draft.model.base_url.trim(),
    api_key: draft.model.api_key.trim(),
    tooltip_data: draft.model.tooltip_data.trim() || modelId,
    model_id: modelId,
    system_prompt: trimSystemPrompt(draft.model.system_prompt),
    openai_extra_params: parseJsonDraft(
      () => parseObject(draft.openAIExtraParamsText, t("OpenAI 额外参数")),
      draft.model.type === "openai" && draft.model.openai_extra_params_enabled,
      draft.model.openai_extra_params,
    ),
    custom_headers: parseJsonDraft(
      () => parseHeaders(draft.customHeadersText),
      draft.model.custom_headers_enabled,
      draft.model.custom_headers,
    ),
    anthropic_extra_params: parseJsonDraft(
      () => parseObject(draft.anthropicExtraParamsText, t("Anthropic 额外参数")),
      draft.model.type === "anthropic" && draft.model.anthropic_extra_params_enabled,
      draft.model.anthropic_extra_params,
    ),
  };
  if (systemPromptBytes(model.system_prompt) > maxSystemPromptBytes) throw new Error(t("自定义系统提示词不能超过 {limit} UTF-8 字节", { limit: maxSystemPromptBytes }));
  if (!model.base_url || !model.api_key || !model.model_id) throw new Error(t("请填写服务器地址或完整请求 URL、API Key 和模型名称"));
  for (const [field, label, visible] of [
    ["context_window_tokens", t("上下文窗口 Token"), true],
    ["max_completion_tokens", t("最大输出 Token"), model.type === "openai"],
    ["anthropic_max_tokens", t("最大输出 Token"), model.type === "anthropic"],
    ["thinking_budget_tokens", t("思考预算 Token"), model.type === "anthropic"],
  ] as const) {
    const edit = draft.tokenLimitEdits[field];
    const parsed = edit && parseCursorTokenLimit(edit);
    // An invalid edit for the other protocol must not erase its saved limit.
    if (parsed !== undefined) model[field] = parsed;
    const value = model[field];
    const checkStoredValue = visible || field === "thinking_budget_tokens";
    if ((visible && edit && parsed === undefined) || (checkStoredValue && value !== null && !isPositiveSafeTokenLimit(value))) {
      throw new Error(t("{label} 必须是大于 0 的整数", { label }));
    }
  }
  return model;
}

function parseJsonDraft<T>(parse: () => T, active: boolean, previous: T): T {
  try {
    return parse();
  } catch (cause) {
    if (active) throw cause;
    // A hidden invalid edit cannot block other changes or erase the last valid value.
    return previous;
  }
}

function parseHeaders(text: string): Record<string, string> {
  const parsed = parseObject(text, t("自定义 Headers"));
  if (Object.values(parsed).some((value) => typeof value !== "string")) throw new Error(t("自定义 Headers 的值必须都是字符串"));
  return parsed as Record<string, string>;
}

function parseObject(text: string, label: string): Record<string, unknown> {
  let parsed: unknown;
  try { parsed = JSON.parse(text || "{}"); } catch { throw new Error(t("{label} 必须是有效 JSON", { label })); }
  if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") throw new Error(t("{label} 必须是 JSON 对象", { label }));
  return parsed as Record<string, unknown>;
}

function errorText(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}
