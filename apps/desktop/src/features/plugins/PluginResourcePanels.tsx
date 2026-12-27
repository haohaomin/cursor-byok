import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  api,
  packagedDesktop,
  pluginText,
  type PluginAddMethod,
  type PluginDescriptor,
  type PluginOAuthBegin,
  type PluginOAuthPoll,
  type PluginProviderDescriptor,
  type PluginResourceAction,
  type PluginResourceActionCard,
  type PluginResourceActionResult,
  type PluginResourceDescriptor,
  type PluginResourceView,
} from "../../shared/api";
import { useI18n } from "../../i18n/store";
import { appStore } from "../../shared/store/appStore";
import { formatMetricCount, formatPercentageValue } from "../../shared/utils/numberFormat";
import { Button } from "../../shared/ui/Button";
import { Card } from "../../shared/ui/Card";
import { DestructiveConfirm } from "../../shared/ui/DestructiveConfirm";
import { TextInput } from "../../shared/ui/FormControls";
import fieldStyles from "../../shared/ui/FormControls.module.scss";
import { Modal } from "../../shared/ui/Modal";
import { Switch } from "../../shared/ui/Switch";
import { PluginAutomationControl } from "./PluginAutomationControl";
import { ResourceTime } from "./ResourceTime";
import { resourceKey, useResourceRefresh } from "./useResourceRefresh";
import styles from "./PluginResourcePanels.module.scss";

const PAGE_SIZE = 10;

export function PluginAddPanel({ plugin, isCurrentVisit, onConfigured }: { plugin: PluginDescriptor; isCurrentVisit: () => boolean; onConfigured: () => void }) {
  return <div className={styles.panel}>
    {plugin.resources.map((resource) => <ResourceAddSection
      key={resource.type}
      plugin={plugin}
      resource={resource}
      isCurrentVisit={isCurrentVisit}
      onConfigured={onConfigured}
    />)}
    {plugin.resources.length === 0 && <span className={styles.empty}>{t("该插件不需要添加资源")}</span>}
  </div>;
}

function ResourceAddSection({ plugin, resource, isCurrentVisit, onConfigured }: {
  plugin: PluginDescriptor;
  resource: PluginResourceDescriptor;
  isCurrentVisit: () => boolean;
  onConfigured: () => void;
}) {
  return <>
    {resource.add.map((method) => <OAuthMethodCard
      key={method.id}
      pluginId={plugin.id}
      resourceType={resource.type}
      method={method}
      isCurrentVisit={isCurrentVisit}
      onConfigured={onConfigured}
    />)}
  </>;
}

// Keep authorization side effects owned by the dialog visit that initiated
// them. A temporary route suspension does not invalidate the visit.
function authorizationApiForVisit(isCurrentVisit: () => boolean) {
  const requireVisit = () => {
    if (!isCurrentVisit()) throw new Error("authorization visit ended");
  };
  return {
    pluginOAuthBegin: async (...args: Parameters<typeof api.pluginOAuthBegin>) => {
      requireVisit();
      const result = await api.pluginOAuthBegin(...args);
      requireVisit();
      return result;
    },
    pluginOAuthPoll: api.pluginOAuthPoll,
    copyCursorText: async (text: string) => {
      requireVisit();
      await api.copyCursorText(text);
    },
    openExternalUrl: async (url: string) => {
      requireVisit();
      await api.openExternalUrl(url);
    },
  };
}

function OAuthMethodCard({ pluginId, resourceType, method, isCurrentVisit, onConfigured }: {
  pluginId: string;
  resourceType: string;
  method: PluginAddMethod;
  isCurrentVisit: () => boolean;
  onConfigured: () => void;
}) {
  const api = authorizationApiForVisit(isCurrentVisit);
  const { locale } = useI18n();
  const [copyStatus, setCopyStatus] = useState<"idle" | "copying" | "manual">("idle");
  const copyAttempt = useRef(0);
  const copyTimer = useRef<number | undefined>(undefined);
  const manualCode = useRef<HTMLInputElement | null>(null);
  const codeButton = useRef<HTMLButtonElement | null>(null);
  const restoreManualFocus = useRef(false);
  const [status, setStatus] = useState<"idle" | "starting" | "polling" | "success" | "error">("idle");
  const [begun, setBegun] = useState<PluginOAuthBegin | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [copied, setCopied] = useState(false);
  const stopped = useRef(false);
  const activeSession = useRef<{ id: string; attempted: boolean; opening: boolean } | null>(null);

  const copyCode = async (code: string) => {
    const attempt = ++copyAttempt.current;
    window.clearTimeout(copyTimer.current);
    setCopied(false);
    setCopyStatus("copying");
    try {
      if (packagedDesktop) await api.copyCursorText(code);
      else await navigator.clipboard.writeText(code);
      if (stopped.current || copyAttempt.current !== attempt) return;
      setCopied(true);
      setCopyStatus("idle");
      copyTimer.current = window.setTimeout(() => {
        if (copyAttempt.current === attempt) setCopied(false);
      }, 2000);
    } catch {
      if (!stopped.current && copyAttempt.current === attempt) {
        // Native disabled buttons may have dropped focus while the clipboard
        // promise was pending. Do not steal it if the user moved elsewhere.
        restoreManualFocus.current = document.activeElement === document.body || document.activeElement === codeButton.current;
        setCopied(false);
        setCopyStatus("manual");
      }
    }
  };

  useEffect(() => {
    if (copyStatus === "manual" && restoreManualFocus.current) manualCode.current?.focus();
    restoreManualFocus.current = false;
  }, [copyStatus]);
  useEffect(() => {
    setCopied(false);
    setCopyStatus("idle");
    return () => {
      copyAttempt.current += 1;
      window.clearTimeout(copyTimer.current);
    };
  }, [begun?.sessionId]);
  useEffect(() => () => { stopped.current = true; }, []);
  const configured = useRef(onConfigured);
  configured.current = onConfigured;
  const pollRequest = useRef<{ sessionId: string; promise: Promise<PluginOAuthPoll> } | null>(null);

  useEffect(() => {
    // Activity can disconnect effects temporarily without unmounting this
    // card. A resumed authorization still owns its original session.
    stopped.current = false;
    if (!begun || status !== "polling") return;
    let timer = 0;
    let retired = false;
    const current = () => !retired && !stopped.current;
    const poll = async (intervalMs: number) => {
      if (!current()) return;
      let request = pollRequest.current;
      const consume = () => {
        if (pollRequest.current === request) pollRequest.current = null;
      };
      try {
        if (request?.sessionId !== begun.sessionId) {
          request = { sessionId: begun.sessionId, promise: api.pluginOAuthPoll(begun.sessionId) };
          pollRequest.current = request;
        }
        // The server consumes a terminal session when it replies. Do not
        // discard an in-flight reply or issue a duplicate poll on re-entry.
        const result = await request.promise;
        if (!current()) return;
        if (result.status === "pending") {
          consume();
          timer = window.setTimeout(() => void poll(result.pollIntervalMs), Math.max(1000, result.pollIntervalMs));
          return;
        }
        // A terminal result retires the authorization URL as well. Ignore
        // an opener response that may arrive after this session has ended.
        if (activeSession.current?.id === begun.sessionId) {
          activeSession.current = null;
          setOpening(false);
        }
        if (result.status === "completed") {
          await appStore.refreshPlugins();
          if (!current()) return;
          consume();
          if (result.modelSyncError) {
            setStatus("error");
            setError(t("账号已保存，但同步模型失败：{error}", { error: result.modelSyncError }));
            return;
          }
          setStatus("success");
          configured.current();
          return;
        }
        consume();
        setStatus("error");
        setError(result.message || t("授权被拒绝或已失败。"));
      } catch (cause) {
        if (!current()) return;
        consume();
        setError(errorText(cause));
        timer = window.setTimeout(() => void poll(intervalMs), Math.max(1000, intervalMs));
      }
    };
    if (pollRequest.current?.sessionId === begun.sessionId) {
      void poll(begun.pollIntervalMs);
    } else {
      timer = window.setTimeout(() => void poll(begun.pollIntervalMs), Math.max(1000, begun.pollIntervalMs));
    }
    return () => {
      retired = true;
      window.clearTimeout(timer);
    };
  }, [begun, status]);

  const openAuthorization = async (session: PluginOAuthBegin, keepPending = true) => {
    const active = activeSession.current;
    if (!active || active.id !== session.sessionId || active.opening) return;
    active.attempted = true;
    active.opening = true;
    setOpening(true);
    const current = () => activeSession.current === active;
    try {
      await api.openExternalUrl(session.verificationUrlComplete || session.verificationUrl);
      if (current()) setOpenError(null);
    } catch (cause) {
      if (current()) {
        // Opening the browser is separate from creating the grant. Keep the
        // existing desktop session alive so the user may open its URL again.
        if (keepPending) setOpenError(errorText(cause));
        else {
          setStatus("error");
          setError(errorText(cause));
        }
      }
    } finally {
      if (current()) {
        active.opening = false;
        setOpening(false);
      }
    }
  };

  const start = async () => {
    activeSession.current = null;
    setStatus("starting");
    setError(null);
    setOpenError(null);
    setOpening(false);
    try {
      const next = await api.pluginOAuthBegin(pluginId, resourceType, method.id);
      const active = { id: next.sessionId, attempted: false, opening: false };
      activeSession.current = active;
      setBegun(next);
      setStatus("polling");
      if (next.userCode) await api.copyCursorText(next.userCode).catch(() => undefined);
      // The user may already have opened or tried the page while clipboard
      // access was pending. Do not launch a second time after that settles.
      if (activeSession.current === active && !active.attempted) {
        await openAuthorization(next, packagedDesktop);
      }
    } catch (cause) {
      if (!isCurrentVisit()) return;
      setStatus("error");
      setError(errorText(cause));
    }
  };

  const userCode = begun?.userCode;
  return <Card className={styles.methodCard}>
    <strong>{pluginText(method.displayName, locale)}</strong>
    {method.description && <span>{pluginText(method.description, locale)}</span>}
    {userCode && status === "polling" && <>
      {copyStatus === "manual" && <span className={styles.error} role="alert">{t("请手动复制下方文本。")}</span>}
      <div className={styles.deviceCode}>
        <small>{t("设备验证码")}</small>
        {copyStatus === "manual" ? <input ref={manualCode} className={styles.deviceCodeValue} readOnly
          aria-label={t("设备验证码")} value={userCode} size={Math.max(1, userCode.length)}
          onFocus={(event) => event.currentTarget.select()} onClick={(event) => event.currentTarget.select()} />
          : <button ref={codeButton} type="button" disabled={copyStatus === "copying"} onClick={() => void copyCode(userCode)}>{userCode}</button>}
        <button type="button" className={styles.copy} disabled={copyStatus === "copying"} onClick={() => void copyCode(userCode)}>
          {copied ? t("已复制") : t("复制")}
        </button>
      </div>
    </>}
    <div className={styles.actions}>
      <Button variant="primary" disabled={status === "starting" || status === "polling"} onClick={() => void start()}>
        {status === "starting" ? t("正在申请授权码…") : status === "polling" ? t("等待网页端确认授权中…") : t("开始登录")}
      </Button>
      {begun && status === "polling" && <Button disabled={opening} onClick={() => void openAuthorization(begun)}>{t("打开授权网页")}</Button>}
    </div>
    {status === "success" && <span className={styles.success}>{t("账号已保存，模型目录已同步。")}</span>}
    {status === "polling" && openError && <span className={styles.error} role="alert">{openError}</span>}
    {error && <span className={styles.error} role="alert">{error}</span>}
  </Card>;
}

type ResourceActionSelection = {
  resource: PluginResourceDescriptor;
  item: PluginResourceView;
  action: PluginResourceAction;
};

export function PluginSettingsPanel({ plugin }: { plugin: PluginDescriptor }) {
  const { locale } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  const automaticRefresh = useResourceRefresh(plugin, busy !== null);
  const [error, setError] = useState<string | null>(null);
  const [modelProviderId, setModelProviderId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ type: string; item: PluginResourceView; focusAnchor: HTMLElement | null; manager: HTMLElement | null } | null>(null);
  const deleteReturnFocus = useRef<HTMLElement | null>(null);
  const [resourceAction, setResourceAction] = useState<{
    resource: PluginResourceDescriptor;
    item: PluginResourceView;
    action: PluginResourceAction;
  } | null>(null);
  const [resourceActionResult, setResourceActionResult] = useState<PluginResourceActionResult | null>(null);
  const [resourceActionError, setResourceActionError] = useState<string | null>(null);
  const [pendingResourceAction, setPendingResourceAction] = useState<ResourceActionSelection | null>(null);
  const nestedFocus = useRef<{ trigger: HTMLButtonElement; manager: HTMLElement | null } | null>(null);
  const pendingResource = pendingResourceAction && plugin.resources.find((resource) => resource.type === pendingResourceAction.resource.type);
  const pendingItem = pendingResource && pendingResource.resources.find((item) =>
    item.id === pendingResourceAction?.item.id && item.createdAtMs === pendingResourceAction?.item.createdAtMs);
  const pendingAction = pendingResource && pendingResource.actions.find((action) =>
    action.id === pendingResourceAction?.action.id && action.target === "resource" && action.destructive);
  const pendingAvailable = Boolean(pendingResource && pendingItem && pendingAction);
  const pendingDeleteAvailable = Boolean(pendingDelete && plugin.resources.some((resource) =>
    resource.type === pendingDelete.type && resource.resources.some((item) =>
      item.id === pendingDelete.item.id && item.createdAtMs === pendingDelete.item.createdAtMs)));
  useEffect(() => {
    if (pendingResourceAction && !pendingAvailable) {
      setPendingResourceAction(null);
      setError(t("来源不可用"));
    }
  }, [pendingResourceAction, pendingAvailable]);
  useEffect(() => {
    // A submitted deletion still owns its busy state and failure receipt.
    if (pendingDelete && busy === null && !pendingDeleteAvailable) {
      setPendingDelete(null);
      setError((current) => current ?? t("来源不可用"));
    }
  }, [pendingDelete, pendingDeleteAvailable, busy]);

  const rememberOpener = (trigger: HTMLButtonElement) => {
    nestedFocus.current = { trigger, manager: trigger.closest<HTMLElement>('[role="dialog"]') };
  };
  const restoreNestedFocus = () => {
    const focus = nestedFocus.current;
    if (!focus) return null;
    if (focus.trigger.isConnected && !focus.trigger.disabled && focus.trigger.getClientRects().length) return focus.trigger;
    return focus.manager;
  };
  const modelProvider = modelProviderId ? plugin.providers.find((provider) => provider.id === modelProviderId) ?? null : null;
  useEffect(() => {
    // A removed provider ends this editor session, even if its ID later returns.
    if (modelProviderId !== null && !modelProvider) setModelProviderId(null);
  }, [modelProvider, modelProviderId]);

  const run = async (key: string, task: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await task();
      await appStore.refreshPlugins();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const executeResourceAction = async (
    target: { resource: PluginResourceDescriptor; item: PluginResourceView },
    action: PluginResourceAction,
    input: unknown = {},
  ) => {
    const key = `action:${target.item.id}:${action.id}`;
    setBusy(key);
    setResourceActionError(null);
    try {
      const result = await api.pluginResourceAction(
        plugin.id,
        target.resource.type,
        target.item.id,
        action.id,
        input,
      );
      setResourceActionResult(result);
      await appStore.refreshPlugins();
    } catch (cause) {
      setResourceActionError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };

  const showResourceAction = (target: ResourceActionSelection) => {
    setResourceAction(target);
    setResourceActionResult(null);
    setResourceActionError(null);
    void executeResourceAction(target, target.action);
  };

  const openResourceAction = (resource: PluginResourceDescriptor, item: PluginResourceView, action: PluginResourceAction, trigger: HTMLButtonElement) => {
    rememberOpener(trigger);
    const target = { resource, item, action };
    if (action.destructive) {
      setError(null);
      setPendingResourceAction(target);
      return;
    }
    showResourceAction(target);
  };

  const currentResource = plugin.resources.find((resource) => resource.type === resourceAction?.resource.type);
  const currentItem = currentResource?.resources.find((item) => item.id === resourceAction?.item.id);
  const cardActions = currentResource && currentItem
    ? currentResource.actions.filter((action) => action.target === "card") : [];

  return <div className={styles.panel}>
    {plugin.providers.map((provider) => <ProviderRow
      key={provider.id}
      provider={provider}
      busy={busy !== null}
      syncing={busy === `sync:${provider.id}`}
      onManageModels={(trigger) => {
        rememberOpener(trigger);
        setError(null);
        setModelProviderId(provider.id);
      }}
      onSync={() => void run(`sync:${provider.id}`, async () => {
        await api.syncPluginModels(plugin.id, provider.id);
      })}
    />)}
    {plugin.resources.map((resource) => <ResourceList
      key={resource.type}
      pluginId={plugin.id}
      resource={resource}
      busy={busy !== null}
      refreshing={automaticRefresh.pending}
      onAction={(item, action, trigger) => openResourceAction(resource, item, action, trigger)}
      onEnabledChange={(item, enabled) => void run(`enabled:${item.id}`, async () => {
        await api.setPluginResourceEnabled(plugin.id, resource.type, item.id, enabled);
      })}
      onSelect={(item) => void run(`select:${item.id}`, async () => {
        await api.selectPluginResource(plugin.id, resource.type, item.id);
      })}
      onAutoSwitchChange={(enabled) => void run(`auto-switch:${resource.type}`, async () => {
        await api.setPluginResourceAutoSwitch(plugin.id, resource.type, enabled);
      })}
      onRefresh={(item) => void run(`refresh:${item.id}`, async () => {
        await automaticRefresh.refresh(resource.type, item.id);
      })}
      onDelete={(item, trigger, focusAnchor) => {
        setError(null);
        deleteReturnFocus.current = trigger;
        setPendingDelete({ type: resource.type, item, focusAnchor, manager: trigger.closest<HTMLElement>('[role="dialog"]') });
      }}
    />)}
    {automaticRefresh.errors.map(([key, message]) => <span key={key} className={styles.error} role="alert">{message}</span>)}
    {error && !modelProvider && <span className={styles.error} role="alert">{error}</span>}
    {pendingDelete && <DestructiveConfirm open title={t("删除账号")} busy={busy !== null}
      returnFocus={() => {
        const target = deleteReturnFocus.current;
        if (target?.isConnected && !target.matches(":disabled") && target.getClientRects().length) return target;
        if (pendingDelete.focusAnchor?.isConnected && pendingDelete.focusAnchor.getClientRects().length) return pendingDelete.focusAnchor;
        return pendingDelete.manager;
      }}
      confirmLabel={t("删除")} onCancel={() => setPendingDelete(null)}
      onConfirm={() => {
        if (busy !== null) return;
        const latestResource = appStore.getSnapshot().plugins.find((candidate) => candidate.id === plugin.id)
          ?.resources.find((resource) => resource.type === pendingDelete.type);
        const latestItem = latestResource?.resources.find((item) =>
          item.id === pendingDelete.item.id && item.createdAtMs === pendingDelete.item.createdAtMs);
        if (!latestResource || !latestItem) {
          setPendingDelete(null);
          setError((current) => current ?? t("来源不可用"));
          return;
        }
        void run(`delete:${latestItem.id}`, async () => {
          await api.deletePluginResource(plugin.id, latestResource.type, latestItem.id);
          // The row's trigger will be removed by the confirmed snapshot, so
          // return to its persistent resource-list label rather than the body.
          deleteReturnFocus.current = pendingDelete.focusAnchor;
          setPendingDelete(null);
        });
      }}>
      <p>{t("确定删除 {name} 吗？删除当前账号后，将选择第一个剩余账号。", { name: pendingDelete.item.displayName })}</p>
      {error && <span className={styles.error} role="alert">{error}</span>}
    </DestructiveConfirm>}
    {modelProvider && <ModelManagementModal
      key={modelProvider.id}
      provider={modelProvider}
      returnFocus={restoreNestedFocus}
      busy={busy !== null}
      error={error}
      onClose={() => setModelProviderId(null)}
      onSubmit={(enabledByModel) => void run("models", async () => {
        try {
          for (const model of modelProvider.models) {
            const enabled = enabledByModel.get(model.id) ?? model.enabled;
            if (model.enabled !== enabled) await api.setPluginModelEnabled(plugin.id, modelProvider.id, model.modelId, enabled);
          }
        } catch (cause) {
          // Model writes are individual operations. Even if a later one
          // fails, re-read the authority so already confirmed choices stop
          // being pending and retry sends only remaining differences.
          try { await appStore.refreshPlugins(); }
          finally { throw cause; }
        }
      })}
    />}
    {pendingResourceAction && <DestructiveConfirm
      open
      title={pluginText((pendingAction ?? pendingResourceAction.action).displayName, locale) || t("确认")}
      busy={busy !== null}
      returnFocus={restoreNestedFocus}
      onCancel={() => setPendingResourceAction(null)}
      onConfirm={() => {
        setPendingResourceAction(null);
        const latestResource = appStore.getSnapshot().plugins.find((candidate) => candidate.id === plugin.id)
          ?.resources.find((resource) => resource.type === pendingResourceAction.resource.type);
        const latestItem = latestResource?.resources.find((item) =>
          item.id === pendingResourceAction.item.id && item.createdAtMs === pendingResourceAction.item.createdAtMs);
        const latestAction = latestResource?.actions.find((action) =>
          action.id === pendingResourceAction.action.id && action.target === "resource" && action.destructive);
        if (latestResource && latestItem && latestAction && busy === null) {
          showResourceAction({ resource: latestResource, item: latestItem, action: latestAction });
        } else {
          setError(t("来源不可用"));
        }
      }}
    >
      <p>{t("确认对 {name} 执行此操作？此操作可能无法撤销。", { name: (pendingItem ?? pendingResourceAction.item).displayName })}</p>
      {(pendingAction ?? pendingResourceAction.action).description && <p>{pluginText((pendingAction ?? pendingResourceAction.action).description, locale)}</p>}
    </DestructiveConfirm>}
    {resourceAction && <ResourceActionModal
      action={resourceAction.action}
      cardActions={cardActions}
      result={resourceActionResult}
      busy={busy !== null}
      error={resourceActionError}
      returnFocus={restoreNestedFocus}
      onClose={() => setResourceAction(null)}
      onCardAction={(action, card) => {
        const latestAction = cardActions.find((candidate) =>
          candidate.id === action.id && candidate.destructive === action.destructive);
        const latestCard = resourceActionResult?.cards.find((candidate) => candidate.id === card.id && candidate.status === "available");
        if (!currentResource || !currentItem || !latestAction || !latestCard) {
          setResourceActionError(t("来源不可用"));
          return;
        }
        void executeResourceAction({ resource: currentResource, item: currentItem }, latestAction, { cardId: latestCard.id });
      }}
    />}
  </div>;
}

function ProviderRow({ provider, busy, syncing, onManageModels, onSync }: {
  provider: PluginProviderDescriptor;
  busy: boolean;
  syncing: boolean;
  onManageModels: (trigger: HTMLButtonElement) => void;
  onSync: () => void;
}) {
  const { locale } = useI18n();
  return <Card className={styles.providerRow}>
    <div>
      <strong>{pluginText(provider.displayName, locale)}</strong>
      <span>
        {provider.providerType}
        {" · "}
        {provider.models.length > 0 ? t("{count} 个模型", { count: provider.models.length }) : t("尚未同步模型")}
        {" · "}
        {provider.configured ? t("已配置") : t("未配置")}
      </span>
    </div>
    {provider.hasModels && <div className={styles.actions}>
      <Button size="small" disabled={busy || provider.models.length === 0} onClick={(event) => onManageModels(event.currentTarget)}>{t("模型管理")}</Button>
      <Button size="small" disabled={busy} onClick={onSync}>
        {syncing ? t("正在同步…") : t("同步模型")}
      </Button>
    </div>}
  </Card>;
}

function ModelManagementModal({ provider, busy, error, returnFocus, onClose, onSubmit }: {
  returnFocus: () => HTMLElement | null;
  provider: PluginProviderDescriptor;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (enabledByModel: ReadonlyMap<string, boolean>) => void;
}) {
  const { locale } = useI18n();
  const [enabledByModel, setEnabledByModel] = useState(() => new Map<string, boolean>());

  useEffect(() => {
    // Polls replace the catalogue even if contents are identical. Keep only
    // unconfirmed choices for models still in this provider.
    setEnabledByModel((current) => {
      const pending = new Map<string, boolean>();
      for (const model of provider.models) {
        const draft = current.get(model.id);
        if (draft !== undefined && draft !== model.enabled) pending.set(model.id, draft);
      }
      return pending.size === current.size ? current : pending;
    });
  }, [provider.models]);

  const setAll = (enabled: boolean) => {
    setEnabledByModel(new Map(provider.models.flatMap((model) =>
      model.enabled === enabled ? [] : [[model.id, enabled] as const])));
  };

  return <Modal unmountOnHide
    fullHeight
    open
    returnFocus={returnFocus}
    title={t("{name} 模型管理", { name: pluginText(provider.displayName, locale) })}
    busy={busy}
    banner={error ? <div className={`${styles.error} ${styles.modelSaveError}`} role="alert" tabIndex={0}>{error}</div> : undefined}
    onClose={onClose}
    onSubmit={() => onSubmit(enabledByModel)}
    submitLabel={t("确定")}
  >
    <div className={styles.modelToolbar}>
      <Button size="small" disabled={busy || provider.models.length === 0} onClick={() => setAll(true)}>{t("全选")}</Button>
      <Button size="small" disabled={busy || provider.models.length === 0} onClick={() => setAll(false)}>{t("全不选")}</Button>
    </div>
    <div className={styles.modelTableWrap}>
      <table className={styles.modelTable}>
        <thead><tr><th scope="col">{t("模型名称")}</th><th scope="col">{t("启用")}</th></tr></thead>
        <tbody>
          {provider.models.map((model) => <tr key={model.id}>
            <td><div className={styles.modelName}>
              <strong>{model.displayName}</strong>
              {model.description && <span>{model.description}</span>}
            </div></td>
            <td><Switch
              checked={enabledByModel.get(model.id) ?? model.enabled}
              disabled={busy}
              label={t("启用 {model}", { model: model.displayName })}
              onChange={(enabled) => setEnabledByModel((current) => {
                const next = new Map(current);
                if (enabled === model.enabled) next.delete(model.id);
                else next.set(model.id, enabled);
                return next;
              })}
            /></td>
          </tr>)}
        </tbody>
      </table>
      {provider.models.length === 0 && <span className={styles.empty}>{t("尚未同步模型")}</span>}
    </div>
  </Modal>;
}

function ResourceList({ pluginId, resource, busy, refreshing, onAction, onEnabledChange, onSelect, onAutoSwitchChange, onRefresh, onDelete }: {
  resource: PluginResourceDescriptor;
  pluginId: string;
  busy: boolean;
  refreshing: string | null;
  onAction: (item: PluginResourceView, action: PluginResourceAction, trigger: HTMLButtonElement) => void;
  onEnabledChange: (item: PluginResourceView, enabled: boolean) => void;
  onSelect: (item: PluginResourceView) => void;
  onAutoSwitchChange: (enabled: boolean) => void;
  onRefresh: (item: PluginResourceView) => void;
  onDelete: (item: PluginResourceView, trigger: HTMLButtonElement, focusAnchor: HTMLElement | null) => void;
}) {
  const { locale } = useI18n();
  const labelId = useId();
  const labelRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [page, setPage] = useState(1);
  const queryText = query.trim().toLowerCase();
  const filtered = useMemo(
    () => resource.resources.filter((item) => item.displayName.toLowerCase().includes(queryText)),
    [resource.resources, queryText],
  );
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const visiblePage = Math.min(page, pageCount);
  const visible = filtered.slice((visiblePage - 1) * PAGE_SIZE, visiblePage * PAGE_SIZE);

  useEffect(() => setPage(1), [query]);
  useEffect(() => {
    setPage((current) => Math.min(current, pageCount));
  }, [pageCount]);

  const movePage = (step: -1 | 1) => {
    setPage((current) => Math.min(pageCount, Math.max(1, Math.min(current, pageCount) + step)));
  };

  return <div role="group" aria-labelledby={labelId} className={fieldStyles.field}>
    <div id={labelId} ref={labelRef} tabIndex={-1} className={fieldStyles.label}>{pluginText(resource.displayName, locale)}</div>
    <div className={styles.resourceSection}>
      {resource.selection && <div className={styles.selectionControl}>
        <label className={styles.toolbar}>
          <Switch checked={resource.selection.autoSwitch} disabled={busy || resource.resources.length === 0}
            label={t("自动切换账号")} onChange={onAutoSwitchChange} />
          <span>{t("自动切换账号")}</span>
        </label>
        <span>{t("默认使用当前账号；开启后，仅在模型开始输出前切换到其他可用账号。")}</span>
      </div>}
      {(resource.resources.length > PAGE_SIZE || queryText.length > 0 || searchFocused) && <div className={styles.toolbar}>
        <TextInput aria-label={t("搜索资源")} placeholder={t("搜索资源")} value={query}
          onFocus={() => setSearchFocused(true)} onBlur={() => setSearchFocused(false)}
          onChange={(event) => setQuery(event.target.value)} />
      </div>}
      <div className={styles.resourceList}>
        {visible.map((item) => <ResourceRow
          key={`${item.id}:${item.createdAtMs}`}
          pluginId={pluginId}
          resourceType={resource.type}
          item={item}
          actions={resource.actions.filter((action) => action.target === "resource")}
          canRefresh={resource.canRefresh}
          selectable={resource.selection !== null}
          selected={resource.selection?.resourceId === item.id}
          disabled={busy || refreshing === resourceKey(resource.type, item.id)}
          refreshing={refreshing === resourceKey(resource.type, item.id)}
          onEnabledChange={(enabled) => onEnabledChange(item, enabled)}
          onSelect={() => onSelect(item)}
          onAction={(action, trigger) => onAction(item, action, trigger)}
          onRefresh={() => onRefresh(item)}
          onDelete={(trigger) => onDelete(item, trigger, labelRef.current)}
        />)}
        {visible.length === 0 && <span className={styles.empty} role="status">{resource.resources.length === 0
          ? t("还没有资源，请先添加。")
          : t("筛选项：{label}，{summary}", { label: t("搜索资源"), summary: t("共 {count} 条", { count: filtered.length }) })
        }</span>}
      </div>
      {pageCount > 1 && <div className={styles.pagination}>
        <Button size="small" disabled={visiblePage <= 1} onClick={() => movePage(-1)}>{t("上一页")}</Button>
        <span>{t("第 {page} / {total} 页", { page: visiblePage, total: pageCount })}</span>
        <Button size="small" disabled={visiblePage >= pageCount} onClick={() => movePage(1)}>{t("下一页")}</Button>
      </div>}
    </div>
  </div>;
}

function ResourceRow({ pluginId, resourceType, item, actions, canRefresh, selectable, selected, disabled, refreshing, onAction, onEnabledChange, onSelect, onRefresh, onDelete }: {
  pluginId: string;
  resourceType: string;
  item: PluginResourceView;
  actions: PluginResourceAction[];
  canRefresh: boolean;
  selectable: boolean;
  selected: boolean;
  disabled: boolean;
  refreshing: boolean;
  onAction: (action: PluginResourceAction, trigger: HTMLButtonElement) => void;
  onEnabledChange: (enabled: boolean) => void;
  onSelect: () => void;
  onRefresh: () => void;
  onDelete: (trigger: HTMLButtonElement) => void;
}) {
  const { locale } = useI18n();
  return <Card className={styles.resourceRow}>
    <div>
      <strong>{item.displayName}</strong>
      {item.description && <span>{pluginText(item.description, locale)}</span>}
      {item.metrics.map((metric) => <div key={metric.id} className={styles.resourceMetric}>
        <span>{metric.unit === "percent"
          ? t("{label} 剩余 {percent}%", { label: pluginText(metric.label, locale), percent: formatPercentageValue(metric.value) })
          : `${pluginText(metric.label, locale)}: ${formatMetricCount(metric.value)}`}</span>
        {(metric.unit === "percent" || metric.resetAtMs != null) && <ResourceTime kind="reset" value={metric.resetAtMs} />}
        {metric.nextExpiryAtMs != null && <ResourceTime kind="expiry" value={metric.nextExpiryAtMs} />}
      </div>)}
      {actions.map((action) => <PluginAutomationControl key={action.id} pluginId={pluginId} resourceType={resourceType} resource={item}
        action={action} resourceAllowsScheduledRetry={item.enabled && item.state.status !== "invalid"}
        disabled={disabled} />)}
      {item.state.status === "cooling" && <ResourceTime kind="cooling" value={item.state.retryAtMs} />}
    </div>
    <div className={styles.actions}>
      {selectable && <Button size="small" disabled={disabled || selected}
        aria-label={selected ? t("当前账号：{name}", { name: item.displayName }) : t("使用账号 {name}", { name: item.displayName })}
        onClick={onSelect}>{selected ? t("当前账号") : t("使用此账号")}</Button>}
      {!item.enabled && <span>{t("已停用")}</span>}
      {(item.enabled || item.state.status !== "ready") && <StateBadge state={item.state} />}
      <Switch checked={item.enabled} disabled={disabled} label={t("启用 {name}", { name: item.displayName })} onChange={onEnabledChange} />
      {actions.map((action) => <Button key={action.id} size="small" disabled={disabled} onClick={(event) => onAction(action, event.currentTarget)}>{pluginText(action.displayName, locale)}</Button>)}
      {canRefresh && <Button size="small" disabled={disabled} aria-busy={refreshing} onClick={onRefresh}>{refreshing ? t("正在刷新…") : t("刷新")}</Button>}
      <Button size="small" disabled={disabled} onClick={(event) => onDelete(event.currentTarget)}>{t("删除")}</Button>
    </div>
  </Card>;
}

function ResourceActionModal({ action, cardActions, result, busy, error, returnFocus, onClose, onCardAction }: {
  action: PluginResourceAction | null;
  cardActions: readonly PluginResourceAction[];
  result: PluginResourceActionResult | null;
  busy: boolean;
  error: string | null;
  returnFocus: () => HTMLElement | null;
  onClose: () => void;
  onCardAction: (action: PluginResourceAction, card: PluginResourceActionCard) => void;
}) {
  const { locale } = useI18n();
  const [pendingCard, setPendingCard] = useState<{ actionId: string; cardId: string } | null>(null);
  const [cardError, setCardError] = useState<string | null>(null);
  const title = result ? pluginText(result.title, locale) : action ? pluginText(action.displayName, locale) : t("资源详情");
  const resetCards = cardActions.length === 1 && cardActions[0].id === "consume-reset-card";
  const pendingAction = pendingCard && cardActions.find((item) => item.id === pendingCard.actionId && item.destructive);
  const pendingTarget = pendingCard && result?.cards.find((item) => item.id === pendingCard.cardId && item.status === "available");
  const pendingAvailable = Boolean(pendingAction && pendingTarget);
  const usingResetCard = pendingAction?.id === "consume-reset-card";
  useEffect(() => {
    if (pendingCard && !pendingAvailable) {
      setPendingCard(null);
      setCardError(t("来源不可用"));
    }
  }, [pendingCard, pendingAvailable]);
  const description = result?.description ? pluginText(result.description, locale) : "";

  return <>
    <Modal unmountOnHide compact open title={title} busy={busy} returnFocus={returnFocus} onClose={onClose} submitLabel={t("关闭")} onSubmit={onClose}>
      <div className={styles.actionBody}>
        {description.trim() && <span className={styles.actionDescription}>{description}</span>}
        {busy && <span className={styles.empty}>{t("正在加载…")}</span>}
        {error && <span className={styles.error} role="alert">{error}</span>}
        {cardError && <span className={styles.error} role="alert">{cardError}</span>}
        {!busy && !error && result && result.cards.length === 0 && (cardActions.length > 0 || !description.trim()) &&
          <span className={styles.empty} role="status">{resetCards ? t("没有可用的重置卡。") : t("暂无数据")}</span>}
        {!busy && !error && result && result.cards.length > 0 && <div className={styles.actionCardList}>
        {result.cards.map((card) => <Card key={card.id} className={cardActions.length > 1 ? `${styles.actionCard} ${styles.multipleActionCard}` : styles.actionCard}>
          <div className={styles.actionCardMain}>
            <strong>{pluginText(card.title, locale)}</strong>
            {card.status && <span>{formatActionStatus(card.status, locale)}</span>}
            {card.grantedAtMs !== null && card.grantedAtMs !== undefined && <span>{t("发放时间：{time}", { time: formatActionDate(card.grantedAtMs, locale) })}</span>}
            {card.expiresAtMs !== null && card.expiresAtMs !== undefined && <span>{t("到期时间：{time}", { time: formatActionDate(card.expiresAtMs, locale) })}</span>}
            {card.fields.map((field) => <span key={field.id}>{pluginText(field.label, locale)}: {field.value}</span>)}
          </div>
          {cardActions.length > 0 && <div className={styles.actions}>
            {cardActions.map((cardActionItem) => <Button
              key={cardActionItem.id}
              size="small"
              disabled={busy || card.status !== "available"}
              onClick={() => {
                setCardError(null);
                if (cardActionItem.destructive) setPendingCard({ actionId: cardActionItem.id, cardId: card.id });
                else onCardAction(cardActionItem, card);
              }}
            >{pluginText(cardActionItem.displayName, locale)}</Button>)}
          </div>}
        </Card>)}
      </div>}
      </div>
    </Modal>
    {pendingCard && pendingAction && pendingTarget && <DestructiveConfirm
      open
      title={usingResetCard ? t("使用重置卡") : pluginText(pendingAction.displayName, locale)}
      busy={busy}
      confirmLabel={usingResetCard ? t("确认使用") : t("确认")}
      onCancel={() => setPendingCard(null)}
      onConfirm={() => {
        setPendingCard(null);
        if (busy) return;
        onCardAction(pendingAction, pendingTarget);
      }}
    >
      <p>{usingResetCard ? t("使用后会立即消耗这张重置卡，且无法恢复。确定继续吗？") : t("此卡片操作可能无法撤销。")}</p>
      <strong>{pluginText(pendingTarget.title, locale)}</strong>
      {!usingResetCard && pendingAction.description && <p>{pluginText(pendingAction.description, locale)}</p>}
    </DestructiveConfirm>}
  </>;
}

function formatActionStatus(status: PluginResourceActionCard["status"], locale: string) {
  const value = typeof status === "string" ? status : pluginText(status, locale);
  switch (value.toLowerCase()) {
    case "available": return t("可用");
    case "redeemed":
    case "used": return t("已使用");
    case "expired": return t("已过期");
    default: return value;
  }
}

function formatActionDate(value: number, locale: string) {
  return new Date(value).toLocaleString(locale);
}

function StateBadge({ state }: { state: PluginResourceView["state"] }) {
  if (state.status === "cooling") {
    return <span className={styles.cooling} title={state.message ?? undefined}>{t("冷却中")}</span>;
  }
  if (state.status === "invalid") {
    return <span className={styles.invalid} title={state.message ?? undefined}>{t("已失效")}</span>;
  }
  return <span className={styles.ready}>{t("可用")}</span>;
}

function errorText(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}
