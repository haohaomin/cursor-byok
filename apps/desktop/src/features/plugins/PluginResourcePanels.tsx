import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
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
import { appStore, pluginProviderPresenceKey, useAppStore } from "../../shared/store/appStore";
import { currentModelChoice, modelAuthorityStamp, pluginModelAuthorityKey, retainCurrentModelChoices,
  type PluginModelAuthorityMap, type PluginModelChoice } from "../../shared/store/pluginModelAuthority";
import { pluginAddMethodPresenceKey } from "../../shared/store/pluginAddMethodPresence";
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

// Only the manager's visible group names need disambiguation. Resource types
// are unique, validated manifest identifiers, not account identities.
function resourceManagerGroupLabels(resources: readonly PluginResourceDescriptor[], locale: string) {
  const originals = resources.map(resource => ({
    type: resource.type,
    name: pluginText(resource.displayName, locale),
  }));
  const normalized = (name: string) => name.normalize("NFKC").replace(/\s+/gu, " ").trim().toLocaleLowerCase(locale);
  const qualified = new Set<string>();
  for (;;) {
    const labels = new Map<string, string>();
    const peers = new Map<string, string[]>();
    for (const { type, name } of originals) {
      const label = qualified.has(type) ? `${name.trim()} (${type})` : name;
      labels.set(type, label);
      const key = normalized(label);
      const matching = peers.get(key) ?? [];
      matching.push(type);
      peers.set(key, matching);
    }
    const before = qualified.size;
    // A literal display name can itself equal another group's qualified
    // label. Repeat until those final collisions are resolved as well.
    for (const matching of peers.values()) {
      if (matching.length > 1) for (const type of matching) qualified.add(type);
    }
    if (qualified.size === before) return labels;
  }
}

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
    {resource.add.map((method) => {
      const key = pluginAddMethodPresenceKey(plugin.id, resource.type, method.id, method.type);
      const presence = appStore.getSnapshot().pluginAddMethodPresence.get(key);
      if (presence === undefined) return null;
      const isCurrentMethodVisit = () => isCurrentVisit() && appStore.getSnapshot().pluginAddMethodPresence.get(key) === presence;
      return <OAuthMethodCard
        key={presence}
        pluginId={plugin.id}
        resourceType={resource.type}
        method={method}
        isCurrentVisit={isCurrentMethodVisit}
        onConfigured={onConfigured}
      />;
    })}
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
    pluginOAuthPoll: async (...args: Parameters<typeof api.pluginOAuthPoll>) => {
      requireVisit();
      return api.pluginOAuthPoll(...args);
    },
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
    if (!isCurrentVisit()) return;
    const attempt = ++copyAttempt.current;
    window.clearTimeout(copyTimer.current);
    setCopied(false);
    setCopyStatus("copying");
    try {
      if (packagedDesktop) await api.copyCursorText(code);
      else await navigator.clipboard.writeText(code);
      if (!isCurrentVisit() || stopped.current || copyAttempt.current !== attempt) return;
      setCopied(true);
      setCopyStatus("idle");
      copyTimer.current = window.setTimeout(() => {
        if (copyAttempt.current === attempt) setCopied(false);
      }, 2000);
    } catch {
      if (isCurrentVisit() && !stopped.current && copyAttempt.current === attempt) {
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
    const liveEffect = () => !retired && !stopped.current;
    const current = () => liveEffect() && isCurrentVisit();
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
          // A successful poll has recovered any previous transport failure.
          setError(null);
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
          // A confirmed terminal result may itself remove the add method.
          if (!liveEffect()) return;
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
    if (!isCurrentVisit()) return;
    const active = activeSession.current;
    if (!active || active.id !== session.sessionId || active.opening) return;
    active.attempted = true;
    active.opening = true;
    setOpening(true);
    const current = () => isCurrentVisit() && activeSession.current === active;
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
    if (!isCurrentVisit()) return;
    activeSession.current = null;
    setStatus("starting");
    setError(null);
    setOpenError(null);
    setOpening(false);
    try {
      const next = await api.pluginOAuthBegin(pluginId, resourceType, method.id);
      if (!isCurrentVisit()) return;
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

function directResourcePreviewGroupLabel(
  resources: readonly PluginResourceDescriptor[],
  target: ResourceActionSelection,
  locale: string,
): string | null {
  const comparisonKey = (value: string) =>
    value.normalize("NFKC").replace(/\s+/g, " ").trim().toLocaleLowerCase(locale);
  const accountName = target.item.displayName;
  const accountKey = comparisonKey(accountName);
  const actionName = (action: PluginResourceAction) =>
    pluginText(action.displayName, locale) || t("确认");
  const actionKey = comparisonKey(actionName(target.action));
  const peers = resources.filter((resource) =>
    resource.resources.some((item) => comparisonKey(item.displayName) === accountKey) &&
    resource.actions.some((action) =>
      action.target === "resource" && action.destructive &&
      comparisonKey(actionName(action)) === actionKey));
  if (peers.length < 2) return null;

  const groupName = (resource: PluginResourceDescriptor) =>
    pluginText(resource.displayName, locale).replace(/\s+/g, " ").trim() || resource.type;
  // Qualify all ambiguous peers if their public group names collide. This also
  // prevents a literal group name ending in another resource type from looking
  // like the qualified name of that other group.
  const needsType = new Set(peers.map((resource) => comparisonKey(groupName(resource)))).size !== peers.length;
  const label = groupName(target.resource);
  return needsType ? `${label} (${target.resource.type})` : label;
}

export function PluginSettingsPanel({ plugin }: { plugin: PluginDescriptor }) {
  const { locale } = useI18n();
  const resourceGroupLabels = resourceManagerGroupLabels(plugin.resources, locale);
  const [busy, setBusy] = useState<string | null>(null);
  const automaticRefresh = useResourceRefresh(plugin, busy !== null);
  const [error, setError] = useState<string | null>(null);
  const { pluginModelAuthority, pluginProviderPresence } = useAppStore();
  const [modelProviderVisit, setModelProviderVisit] = useState<{ id: string; presence: symbol } | null>(null);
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
  const pendingPreviewGroupLabel = pendingResource && pendingItem && pendingAction
    ? directResourcePreviewGroupLabel(plugin.resources, { resource: pendingResource, item: pendingItem, action: pendingAction }, locale)
    : null;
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
  const modelProvider = modelProviderVisit &&
    pluginProviderPresence.get(pluginProviderPresenceKey(plugin.id, modelProviderVisit.id)) === modelProviderVisit.presence
    ? plugin.providers.find((provider) => provider.id === modelProviderVisit.id) ?? null : null;
  useEffect(() => {
    // Observe accepted absence even when the hidden Settings panel missed it.
    if (modelProviderVisit && !modelProvider) setModelProviderVisit((current) => current === modelProviderVisit ? null : current);
  }, [modelProvider, modelProviderVisit]);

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
  // A card report belongs to the account generation that produced it.
  const currentItem = currentResource?.resources.find((item) =>
    item.id === resourceAction?.item.id && item.createdAtMs === resourceAction?.item.createdAtMs);
  const cardActions = currentResource && currentItem
    ? currentResource.actions.filter((action) => action.target === "card") : [];

  return <div className={styles.panel}>
    {plugin.providers.map((provider) => <ProviderRow
      key={provider.id}
      provider={provider}
      busy={busy !== null}
      syncing={busy === `sync:${provider.id}`}
      onManageModels={(trigger) => {
        const key = pluginProviderPresenceKey(plugin.id, provider.id);
        const presence = pluginProviderPresence.get(key);
        if (!presence || appStore.getSnapshot().pluginProviderPresence.get(key) !== presence) return;
        rememberOpener(trigger);
        setError(null);
        setModelProviderVisit({ id: provider.id, presence });
      }}
      onSync={() => void run(`sync:${provider.id}`, async () => {
        await api.syncPluginModels(plugin.id, provider.id);
      })}
    />)}
    {plugin.resources.map((resource) => <ResourceList
      key={resource.type}
      pluginId={plugin.id}
      resource={resource}
      groupLabel={resourceGroupLabels.get(resource.type) ?? pluginText(resource.displayName, locale)}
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
        await automaticRefresh.refresh(resource.type, item.id, item.createdAtMs);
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
      pluginId={plugin.id}
      provider={modelProvider}
      authority={pluginModelAuthority}
      returnFocus={restoreNestedFocus}
      busy={busy !== null}
      error={error}
      onClose={() => setModelProviderVisit((current) => current === modelProviderVisit ? null : current)}
      onSubmit={(enabledByModel) => {
        const key = pluginProviderPresenceKey(plugin.id, modelProvider.id);
        if (!modelProviderVisit || appStore.getSnapshot().pluginProviderPresence.get(key) !== modelProviderVisit.presence) {
          setModelProviderVisit((current) => current === modelProviderVisit ? null : current);
          return;
        }
        void run("models", async () => {
          try {
            // The provider can be replaced while an earlier write is pending.
            // Only send choices that still belong to this provider and model.
            for (const { id } of modelProvider.models) {
              const latest = appStore.getSnapshot();
              if (latest.pluginProviderPresence.get(key) !== modelProviderVisit.presence) break;
              const provider = latest.plugins.find(p => p.id === plugin.id)?.providers.find(p => p.id === modelProvider.id);
              if (!provider) break;
              const model = provider.models.find(m => m.id === id);
              if (!model) continue;
              const choice = currentModelChoice(plugin.id, provider.id, model, latest.pluginModelAuthority, enabledByModel);
              if (choice) await api.setPluginModelEnabled(plugin.id, provider.id, model.modelId, choice.enabled);
            }
          } catch (cause) {
            // Model writes are individual operations. Even if a later one
            // fails, re-read the authority so already confirmed choices stop
            // being pending and retry sends only remaining differences.
            try { await appStore.refreshPlugins(); }
            finally { throw cause; }
          }
        });
      }}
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
      {pendingPreviewGroupLabel && <p><strong>{pendingPreviewGroupLabel}</strong></p>}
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
        const latestPlugin = appStore.getSnapshot().plugins.find((candidate) => candidate.id === plugin.id);
        const latestResource = latestPlugin?.resources.find((candidate) => candidate.type === resourceAction.resource.type);
        const latestItem = latestResource?.resources.find((item) =>
          item.id === resourceAction.item.id && item.createdAtMs === resourceAction.item.createdAtMs);
        const latestAction = latestResource?.actions.find((candidate) =>
          candidate.target === "card" && candidate.id === action.id && candidate.destructive === action.destructive);
        const latestCard = resourceActionResult?.cards.find((candidate) => candidate.id === card.id && candidate.status === "available");
        if (!latestResource || !latestItem || !latestAction || !latestCard) {
          setResourceActionError(t("来源不可用"));
          return;
        }
        void executeResourceAction({ resource: latestResource, item: latestItem }, latestAction, { cardId: latestCard.id });
      }}
    />}
  </div>;
}

function modelRowIdentities(models: PluginProviderDescriptor["models"]) {
  const labelKey = (label: string) => label.normalize("NFKC").replace(/\s+/gu, " ").trim();
  const counts = new Map<string, number>();
  for (const model of models) {
    const key = labelKey(model.displayName);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  // Existing names own their text, including literal names that already
  // contain a model identifier. Never add an indistinguishable switch name.
  const occupied = new Set(models.map(model => labelKey(model.displayName)));
  const identities = new Map<string, { qualifier: string; label: string }>();
  models.forEach((model, index) => {
    if (counts.get(labelKey(model.displayName)) === 1) return;
    // Only use the public catalogue modelId, not the canonical internal id
    // or connection metadata. For unusually shaped values show position.
    const id = model.modelId.trim();
    const key = labelKey(id);
    const readable = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,127}$/u.test(id) &&
      !/^[0-9a-f]{16,}$/i.test(key) &&
      !/^(?:www\.|sk[-_]|pk[-_]|rk[-_]|ak[-_]|gh[pousr]_|xox[baprs][-_]|api[-_]?key[-_.]|token[-_.]|secret[-_.]|bearer[-_.]|AIza|ya29\.|eyJ)/i.test(key);
    const base = readable ? id : "#" + (index + 1);
    let qualifier = base;
    let label = model.displayName + " · " + qualifier;
    for (let suffix = 1; occupied.has(labelKey(label)); suffix++) {
      qualifier = base + " · #" + suffix;
      label = model.displayName + " · " + qualifier;
    }
    occupied.add(labelKey(label));
    identities.set(model.id, { qualifier, label });
  });
  return identities;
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

function ModelManagementModal({ pluginId, provider, authority, busy, error, returnFocus, onClose, onSubmit }: {
  returnFocus: () => HTMLElement | null;
  pluginId: string;
  provider: PluginProviderDescriptor;
  authority: PluginModelAuthorityMap;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (enabledByModel: ReadonlyMap<string, PluginModelChoice>) => void;
}) {
  const { locale } = useI18n();
  const [enabledByModel, setEnabledByModel] = useState<ReadonlyMap<string, PluginModelChoice>>(() => new Map());

  useEffect(() => {
    // An accepted authority stamp also records transitions missed by hidden
    // Activity. Render and dispatch independently validate surviving choices.
    setEnabledByModel(current => retainCurrentModelChoices(pluginId, provider.id, provider.models, authority, current));
  }, [pluginId, provider.id, provider.models, authority]);

  const setAll = (enabled: boolean) => {
    const latest = appStore.getSnapshot().pluginModelAuthority;
    const next = new Map<string, PluginModelChoice>();
    for (const model of provider.models) {
      const stamp = modelAuthorityStamp(pluginId, provider.id, model, authority);
      const key = pluginModelAuthorityKey(pluginId, provider.id, model.id);
      if (stamp && latest.get(key)?.token === stamp.token && enabled !== stamp.enabled) {
        next.set(model.id, { enabled, token: stamp.token });
      }
    }
    setEnabledByModel(next);
  };

  const identities = modelRowIdentities(provider.models);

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
              {identities.has(model.id) && <span className={styles.modelQualifier}>{identities.get(model.id)?.qualifier}</span>}
              {model.description && <span>{model.description}</span>}
            </div></td>
            <td><Switch
              checked={currentModelChoice(pluginId, provider.id, model, authority, enabledByModel)?.enabled ?? model.enabled}
              disabled={busy}
              label={t("启用 {model}", { model: identities.get(model.id)?.label ?? model.displayName })}
              onChange={(enabled) => {
                const stamp = modelAuthorityStamp(pluginId, provider.id, model, authority);
                const key = pluginModelAuthorityKey(pluginId, provider.id, model.id);
                if (!stamp || appStore.getSnapshot().pluginModelAuthority.get(key)?.token !== stamp.token) return;
                setEnabledByModel((current) => {
                  const next = new Map(current);
                  if (enabled === stamp.enabled) next.delete(model.id);
                  else next.set(model.id, { enabled, token: stamp.token });
                  return next;
                });
              }}
            /></td>
          </tr>)}
        </tbody>
      </table>
      {provider.models.length === 0 && <span className={styles.empty}>{t("尚未同步模型")}</span>}
    </div>
  </Modal>;
}

function ResourceList({ pluginId, resource, groupLabel, busy, refreshing, onAction, onEnabledChange, onSelect, onAutoSwitchChange, onRefresh, onDelete }: {
  resource: PluginResourceDescriptor;
  groupLabel: string;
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
  const labelId = useId();
  const labelRef = useRef<HTMLDivElement>(null);
  const pageIndicator = useRef<HTMLSpanElement>(null);
  const focusAfterPage = useRef<{ page: number; trigger: HTMLButtonElement } | null>(null);
  const [query, setQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [page, setPage] = useState(1);
  // Canonically equivalent public names should match regardless of how they were entered.
  const queryText = query.trim().normalize("NFC").toLowerCase();
  const filtered = useMemo(
    () => resource.resources.filter((item) => item.displayName.normalize("NFC").toLowerCase().includes(queryText)),
    [resource.resources, queryText],
  );
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const visiblePage = Math.min(page, pageCount);
  const visible = filtered.slice((visiblePage - 1) * PAGE_SIZE, visiblePage * PAGE_SIZE);

  useEffect(() => setPage(1), [query]);
  useEffect(() => {
    setPage((current) => Math.min(current, pageCount));
  }, [pageCount]);
  useLayoutEffect(() => {
    const pending = focusAfterPage.current;
    focusAfterPage.current = null;
    if (!pending || pending.page !== visiblePage || !pending.trigger.disabled) return;
    const active = document.activeElement;
    if (active !== pending.trigger && active !== document.body) return;
    const indicator = pageIndicator.current;
    if (indicator?.getClientRects().length) indicator.focus({ preventScroll: true });
  }, [visiblePage, pageCount]);

  const movePage = (event: MouseEvent<HTMLButtonElement>, step: -1 | 1) => {
    const target = Math.min(pageCount, Math.max(1, visiblePage + step));
    // A keyboard-activated boundary button disables itself. Keep the reader in the pager.
    focusAfterPage.current = event.detail === 0 && document.activeElement === event.currentTarget
      && target !== visiblePage && (step === -1 ? target === 1 : target === pageCount)
      ? { page: target, trigger: event.currentTarget } : null;
    setPage((current) => Math.min(pageCount, Math.max(1, Math.min(current, pageCount) + step)));
  };

  return <div role="group" aria-labelledby={labelId} className={fieldStyles.field}>
    <div id={labelId} ref={labelRef} tabIndex={-1} className={fieldStyles.label}>{groupLabel}</div>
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
        <Button size="small" disabled={visiblePage <= 1} onClick={(event) => movePage(event, -1)}>{t("上一页")}</Button>
        <span ref={pageIndicator} tabIndex={-1}>{t("第 {page} / {total} 页", { page: visiblePage, total: pageCount })}</span>
        <Button size="small" disabled={visiblePage >= pageCount} onClick={(event) => movePage(event, 1)}>{t("下一页")}</Button>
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
  const rowTitleId = useId();
  return <Card className={styles.resourceRow}>
    <div>
      <strong id={rowTitleId}>{item.displayName}</strong>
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
      {actions.map((action) => <Button key={action.id} className={styles.resourceAction} size="small" disabled={disabled} onClick={(event) => onAction(action, event.currentTarget)}>{pluginText(action.displayName, locale)}</Button>)}
      {canRefresh && <Button size="small" disabled={disabled} aria-busy={refreshing} onClick={onRefresh}>{refreshing ? t("正在刷新…") : t("刷新")}</Button>}
      <Button size="small" disabled={disabled} aria-describedby={rowTitleId} onClick={(event) => onDelete(event.currentTarget)}>{t("删除")}</Button>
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
