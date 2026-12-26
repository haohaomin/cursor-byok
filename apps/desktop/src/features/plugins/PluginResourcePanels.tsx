import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  api,
  pluginText,
  type PluginAddMethod,
  type PluginDescriptor,
  type PluginOAuthBegin,
  type PluginProviderDescriptor,
  type PluginResourceAction,
  type PluginResourceActionCard,
  type PluginResourceActionResult,
  type PluginResourceDescriptor,
  type PluginResourceView,
} from "../../shared/api";
import { useI18n } from "../../i18n/store";
import { appStore } from "../../shared/store/appStore";
import { formatPercentageValue } from "../../shared/utils/numberFormat";
import { Button } from "../../shared/ui/Button";
import { Card } from "../../shared/ui/Card";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";
import { TextInput } from "../../shared/ui/FormControls";
import fieldStyles from "../../shared/ui/FormControls.module.scss";
import { Modal } from "../../shared/ui/Modal";
import { Switch } from "../../shared/ui/Switch";
import { PluginAutomationControl } from "./PluginAutomationControl";
import { ResourceTime } from "./ResourceTime";
import { resourceKey, useResourceRefresh } from "./useResourceRefresh";
import styles from "./PluginResourcePanels.module.scss";

const PAGE_SIZE = 10;

export function PluginAddPanel({ plugin, onConfigured }: { plugin: PluginDescriptor; onConfigured: () => void }) {
  return <div className={styles.panel}>
    {plugin.resources.map((resource) => <ResourceAddSection
      key={resource.type}
      plugin={plugin}
      resource={resource}
      onConfigured={onConfigured}
    />)}
    {plugin.resources.length === 0 && <span className={styles.empty}>{t("该插件不需要添加资源")}</span>}
  </div>;
}

function ResourceAddSection({ plugin, resource, onConfigured }: {
  plugin: PluginDescriptor;
  resource: PluginResourceDescriptor;
  onConfigured: () => void;
}) {
  return <>
    {resource.add.map((method) => <OAuthMethodCard
      key={method.id}
      pluginId={plugin.id}
      resourceType={resource.type}
      method={method}
      onConfigured={onConfigured}
    />)}
  </>;
}

function OAuthMethodCard({ pluginId, resourceType, method, onConfigured }: {
  pluginId: string;
  resourceType: string;
  method: PluginAddMethod;
  onConfigured: () => void;
}) {
  const { locale } = useI18n();
  const [status, setStatus] = useState<"idle" | "starting" | "polling" | "success" | "error">("idle");
  const [begun, setBegun] = useState<PluginOAuthBegin | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const stopped = useRef(false);

  const copyCode = async (code: string) => {
    await api.copyCursorText(code).catch(() => undefined);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  useEffect(() => () => { stopped.current = true; }, []);

  useEffect(() => {
    if (!begun || status !== "polling") return;
    let timer = 0;
    const poll = async (intervalMs: number) => {
      if (stopped.current) return;
      try {
        const result = await api.pluginOAuthPoll(begun.sessionId);
        if (stopped.current) return;
        if (result.status === "pending") {
          timer = window.setTimeout(() => void poll(result.pollIntervalMs), Math.max(1000, result.pollIntervalMs));
          return;
        }
        if (result.status === "completed") {
          await appStore.refreshPlugins();
          if (result.modelSyncError) {
            setStatus("error");
            setError(t("账号已保存，但同步模型失败：{error}", { error: result.modelSyncError }));
            return;
          }
          setStatus("success");
          onConfigured();
          return;
        }
        setStatus("error");
        setError(result.message || t("授权被拒绝或已失败。"));
      } catch (cause) {
        if (stopped.current) return;
        setError(errorText(cause));
        timer = window.setTimeout(() => void poll(intervalMs), Math.max(1000, intervalMs));
      }
    };
    timer = window.setTimeout(() => void poll(begun.pollIntervalMs), Math.max(1000, begun.pollIntervalMs));
    return () => window.clearTimeout(timer);
  }, [begun, onConfigured, status]);

  const start = async () => {
    setStatus("starting");
    setError(null);
    try {
      const next = await api.pluginOAuthBegin(pluginId, resourceType, method.id);
      setBegun(next);
      setStatus("polling");
      if (next.userCode) await api.copyCursorText(next.userCode).catch(() => undefined);
      await api.openExternalUrl(next.verificationUrlComplete || next.verificationUrl);
    } catch (cause) {
      setStatus("error");
      setError(errorText(cause));
    }
  };

  const userCode = begun?.userCode;
  return <Card className={styles.methodCard}>
    <strong>{pluginText(method.displayName, locale)}</strong>
    {method.description && <span>{pluginText(method.description, locale)}</span>}
    {userCode && status === "polling" && <div className={styles.deviceCode}>
      <small>{t("设备验证码")}</small>
      <button type="button" onClick={() => void copyCode(userCode)}>{userCode}</button>
      <button type="button" className={styles.copy} onClick={() => void copyCode(userCode)}>
        {copied ? t("已复制") : t("复制")}
      </button>
    </div>}
    <div className={styles.actions}>
      <Button variant="primary" disabled={status === "starting" || status === "polling"} onClick={() => void start()}>
        {status === "starting" ? t("正在申请授权码…") : status === "polling" ? t("等待网页端确认授权中…") : t("开始登录")}
      </Button>
      {begun && status === "polling" && <Button onClick={() => void api.openExternalUrl(begun.verificationUrlComplete || begun.verificationUrl)}>{t("打开授权网页")}</Button>}
    </div>
    {status === "success" && <span className={styles.success}>{t("账号已保存，模型目录已同步。")}</span>}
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
  const [pendingDelete, setPendingDelete] = useState<{ type: string; item: PluginResourceView } | null>(null);
  const [resourceAction, setResourceAction] = useState<{
    resource: PluginResourceDescriptor;
    item: PluginResourceView;
    action: PluginResourceAction;
  } | null>(null);
  const [resourceActionResult, setResourceActionResult] = useState<PluginResourceActionResult | null>(null);
  const [resourceActionError, setResourceActionError] = useState<string | null>(null);
  const [pendingResourceAction, setPendingResourceAction] = useState<ResourceActionSelection | null>(null);
  const resourceActionFocus = useRef<{ trigger: HTMLButtonElement; manager: HTMLElement | null } | null>(null);
  const pendingResource = pendingResourceAction && plugin.resources.find((resource) => resource.type === pendingResourceAction.resource.type);
  const pendingItem = pendingResource && pendingResource.resources.find((item) => item.id === pendingResourceAction?.item.id);
  const pendingAction = pendingResource && pendingResource.actions.find((action) =>
    action.id === pendingResourceAction?.action.id && action.target === "resource" && action.destructive);
  const pendingAvailable = Boolean(pendingResource && pendingItem && pendingAction);
  useEffect(() => {
    if (pendingResourceAction && !pendingAvailable) {
      setPendingResourceAction(null);
      setError(t("来源不可用"));
    }
  }, [pendingResourceAction, pendingAvailable]);

  const restoreResourceActionFocus = () => {
    const focus = resourceActionFocus.current;
    if (!focus) return null;
    if (focus.trigger.isConnected && !focus.trigger.disabled) return focus.trigger;
    return focus.manager;
  };
  const modelProvider = modelProviderId ? plugin.providers.find((provider) => provider.id === modelProviderId) ?? null : null;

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
    resourceActionFocus.current = {
      trigger, manager: trigger.closest<HTMLElement>('[role="dialog"]'),
    };
    const target = { resource, item, action };
    if (action.destructive) {
      setError(null);
      setPendingResourceAction(target);
      return;
    }
    showResourceAction(target);
  };

  return <div className={styles.panel}>
    {plugin.providers.map((provider) => <ProviderRow
      key={provider.id}
      provider={provider}
      busy={busy !== null}
      syncing={busy === `sync:${provider.id}`}
      onManageModels={() => setModelProviderId(provider.id)}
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
      onDelete={(item) => setPendingDelete({ type: resource.type, item })}
    />)}
    {automaticRefresh.errors.map(([key, message]) => <span key={key} className={styles.error} role="alert">{message}</span>)}
    {error && <span className={styles.error} role="alert">{error}</span>}
    {pendingDelete && <ConfirmDialog open title={t("删除账号")} busy={busy !== null}
      confirmLabel={t("删除")} onCancel={() => setPendingDelete(null)}
      onConfirm={() => void run(`delete:${pendingDelete.item.id}`, async () => {
        await api.deletePluginResource(plugin.id, pendingDelete.type, pendingDelete.item.id);
        setPendingDelete(null);
      })}>
      <p>{t("确定删除 {name} 吗？删除当前账号后，将选择第一个剩余账号。", { name: pendingDelete.item.displayName })}</p>
      {error && <span className={styles.error} role="alert">{error}</span>}
    </ConfirmDialog>}
    {modelProvider && <ModelManagementModal
      key={modelProvider.id}
      provider={modelProvider}
      busy={busy !== null}
      onClose={() => setModelProviderId(null)}
      onSubmit={(enabledByModel) => void run("models", async () => {
        for (const model of modelProvider.models) {
          const enabled = enabledByModel.get(model.id) ?? model.enabled;
          if (model.enabled !== enabled) await api.setPluginModelEnabled(plugin.id, modelProvider.id, model.modelId, enabled);
        }
      })}
    />}
    {pendingResourceAction && <ConfirmDialog
      open
      title={pluginText((pendingAction ?? pendingResourceAction.action).displayName, locale) || t("确认")}
      busy={busy !== null}
      returnFocus={restoreResourceActionFocus}
      onCancel={() => setPendingResourceAction(null)}
      onConfirm={() => {
        setPendingResourceAction(null);
        if (pendingResource && pendingItem && pendingAction && busy === null) {
          showResourceAction({ resource: pendingResource, item: pendingItem, action: pendingAction });
        } else {
          setError(t("来源不可用"));
        }
      }}
    >
      <p>{t("确认对 {name} 执行此操作？此操作可能无法撤销。", { name: (pendingItem ?? pendingResourceAction.item).displayName })}</p>
      {(pendingAction ?? pendingResourceAction.action).description && <p>{pluginText((pendingAction ?? pendingResourceAction.action).description, locale)}</p>}
    </ConfirmDialog>}
    {resourceAction && <ResourceActionModal
      action={resourceAction.action}
      cardAction={resourceAction.resource.actions.find((item) => item.target === "card") ?? null}
      result={resourceActionResult}
      busy={busy !== null}
      error={resourceActionError}
      returnFocus={restoreResourceActionFocus}
      onClose={() => setResourceAction(null)}
      onCardAction={(action, card) => void executeResourceAction(resourceAction, action, { cardId: card.id })}
    />}
  </div>;
}

function ProviderRow({ provider, busy, syncing, onManageModels, onSync }: {
  provider: PluginProviderDescriptor;
  busy: boolean;
  syncing: boolean;
  onManageModels: () => void;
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
      <Button size="small" disabled={busy || provider.models.length === 0} onClick={onManageModels}>{t("模型管理")}</Button>
      <Button size="small" disabled={busy} onClick={onSync}>
        {syncing ? t("正在同步…") : t("同步模型")}
      </Button>
    </div>}
  </Card>;
}

function ModelManagementModal({ provider, busy, onClose, onSubmit }: {
  provider: PluginProviderDescriptor;
  busy: boolean;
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

  return <Modal
    fullHeight
    open
    title={t("{name} 模型管理", { name: pluginText(provider.displayName, locale) })}
    busy={busy}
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
  onDelete: (item: PluginResourceView) => void;
}) {
  const { locale } = useI18n();
  const labelId = useId();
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
    <div id={labelId} className={fieldStyles.label}>{pluginText(resource.displayName, locale)}</div>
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
          key={item.id}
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
          onDelete={() => onDelete(item)}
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
  onDelete: () => void;
}) {
  const { locale } = useI18n();
  return <Card className={styles.resourceRow}>
    <div>
      <strong>{item.displayName}</strong>
      {item.description && <span>{pluginText(item.description, locale)}</span>}
      {item.metrics.map((metric) => <div key={metric.id} className={styles.resourceMetric}>
        <span>{metric.unit === "percent"
          ? t("{label} 剩余 {percent}%", { label: pluginText(metric.label, locale), percent: formatPercentageValue(metric.value) })
          : `${pluginText(metric.label, locale)}: ${metric.value}`}</span>
        {(metric.unit === "percent" || metric.resetAtMs != null) && <ResourceTime kind="reset" value={metric.resetAtMs} />}
        {metric.nextExpiryAtMs != null && <ResourceTime kind="expiry" value={metric.nextExpiryAtMs} />}
      </div>)}
      {actions.map((action) => <PluginAutomationControl key={action.id} pluginId={pluginId} resourceType={resourceType} resourceId={item.id}
        action={action} state={item.automations[action.id]} resourceAllowsScheduledRetry={item.enabled && item.state.status !== "invalid"}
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
      <Button size="small" disabled={disabled} onClick={onDelete}>{t("删除")}</Button>
    </div>
  </Card>;
}

function ResourceActionModal({ action, cardAction, result, busy, error, returnFocus, onClose, onCardAction }: {
  action: PluginResourceAction | null;
  cardAction: PluginResourceAction | null;
  result: PluginResourceActionResult | null;
  busy: boolean;
  error: string | null;
  returnFocus: () => HTMLElement | null;
  onClose: () => void;
  onCardAction: (action: PluginResourceAction, card: PluginResourceActionCard) => void;
}) {
  const { locale } = useI18n();
  const [pendingCard, setPendingCard] = useState<PluginResourceActionCard | null>(null);
  const title = result ? pluginText(result.title, locale) : action ? pluginText(action.displayName, locale) : t("资源详情");
  const cardActions = cardAction ? [cardAction] : [];
  const description = result?.description ? pluginText(result.description, locale) : "";

  return <>
    <Modal compact open title={title} busy={busy} returnFocus={returnFocus} onClose={onClose} submitLabel={t("关闭")} onSubmit={onClose}>
      <div className={styles.actionBody}>
        {description.trim() && <span className={styles.actionDescription}>{description}</span>}
        {busy && <span className={styles.empty}>{t("正在加载…")}</span>}
        {error && <span className={styles.error} role="alert">{error}</span>}
        {!busy && !error && result && result.cards.length === 0 && (cardAction || !description.trim()) &&
          <span className={styles.empty} role="status">{cardAction ? t("没有可用的重置卡。") : t("暂无数据")}</span>}
        {!busy && !error && result && result.cards.length > 0 && <div className={styles.actionCardList}>
        {result.cards.map((card) => <Card key={card.id} className={styles.actionCard}>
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
              onClick={() => cardActionItem.destructive ? setPendingCard(card) : onCardAction(cardActionItem, card)}
            >{pluginText(cardActionItem.displayName, locale)}</Button>)}
          </div>}
        </Card>)}
      </div>}
      </div>
    </Modal>
    {pendingCard && cardAction && <ConfirmDialog
      open
      title={t("使用重置卡")}
      busy={busy}
      confirmLabel={t("确认使用")}
      onCancel={() => setPendingCard(null)}
      onConfirm={() => {
        const card = pendingCard;
        setPendingCard(null);
        onCardAction(cardAction, card);
      }}
    >
      <p>{t("使用后会立即消耗这张重置卡，且无法恢复。确定继续吗？")}</p>
      <strong>{pluginText(pendingCard.title, locale)}</strong>
    </ConfirmDialog>}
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
