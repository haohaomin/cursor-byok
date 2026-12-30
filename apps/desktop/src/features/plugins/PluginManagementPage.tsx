import { useEffect, useRef, useState } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { api, packagedDesktop, pluginText, type PluginDescriptor, type PluginImportFile, type PluginRuntimePhase, type PluginRuntimeStatus } from "../../shared/api";
import { useI18n } from "../../i18n/store";
import { DestructiveConfirm } from "../../shared/ui/DestructiveConfirm";
import { PageActions } from "../../shell/PageActions";
import { PageContent } from "../../shell/layout/PageContent";
import { appStore, pluginListStatus, useAppStore, type BatchActionTarget, type PluginListRead } from "../../shared/store/appStore";
import { ActionMenu, type ActionMenuItem } from "../../shared/ui/ActionMenu";
import { Button } from "../../shared/ui/Button";
import { Card } from "../../shared/ui/Card";
import { Modal } from "../../shared/ui/Modal";
import { useMessage } from "../../shared/ui/message";
import { TruncatedButton } from "../../shared/ui/TruncatedButton";
import { PluginAddPanel, PluginSettingsPanel } from "./PluginResourcePanels";
import styles from "./PluginManagementPage.module.scss";
import { batchActionLabel, PluginBatchAction } from "./PluginBatchAction";
import { PluginInstallAction } from "./PluginInstallAction";

export function PluginManagementPage() {
  useI18n();
  const { active, _cacheKey } = useKeepAliveContext();
  const routeActive = !_cacheKey || active;
  const { pluginRuntime, plugins, pluginListRead, pluginPresence } = useAppStore();
  const [resetOpen, setResetOpen] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [resetting, setResetting] = useState(false);
  const message = useMessage();
  const [progressOpen, setProgressOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [selected, setSelected] = useState<{ pluginId: string; mode: "add" | "settings"; presence: symbol } | null>(null);
  // A cached route can disappear temporarily without canceling the selected
  // dialog. An explicit close or replacement retires that exact visit.
  const selectedVisit = useRef<typeof selected>(null);
  const selectPlugin = (next: typeof selected) => {
    selectedVisit.current = next;
    setSelected(next);
  };
  const isCurrentVisit = () => selected !== null && selectedVisit.current === selected &&
    appStore.getSnapshot().pluginPresence.get(selected.pluginId) === selected.presence;
  const cancelRequested = useRef(false);
  const cancelAttempt = useRef<symbol | null>(null);
  const [cancelRetryEpoch, setCancelRetryEpoch] = useState(0);
  const runtimePollPending = useRef(false);
  const selectedPlugin = selected && pluginPresence.get(selected.pluginId) === selected.presence
    ? plugins.find((plugin) => plugin.id === selected.pluginId) ?? null : null;

  useEffect(() => {
    // A successful disappearance retires the visit even if the same ID
    // returned while this route was hidden. Failed reads preserve presence.
    if (selected && !selectedPlugin && selectedVisit.current === selected) selectPlugin(null);
  }, [selected, selectedPlugin]);

  useEffect(() => {
    if (!pluginRuntime) void appStore.refreshPluginRuntime();
  }, [pluginRuntime]);

  useEffect(() => {
    // Reopen only an active page whose current runtime is still initializing.
    // A rejected cancellation received while hidden changes the local intent,
    // not the portal; the active visit can recover it when the user returns.
    if (routeActive && !resetting && pluginRuntime?.state === "initializing" && !cancelRequested.current) setProgressOpen(true);
  }, [routeActive, pluginRuntime?.state, resetting, cancelRetryEpoch]);

  useEffect(() => {
    if (resetting || pluginRuntime?.state !== "initializing") return;
    const timer = window.setInterval(() => {
      // A slow read may outlive this effect when the cached page is hidden.
      if (runtimePollPending.current) return;
      runtimePollPending.current = true;
      void appStore.refreshPluginRuntime().finally(() => { runtimePollPending.current = false; });
    }, 300);
    return () => window.clearInterval(timer);
  }, [pluginRuntime?.state, resetting]);

  const requestRuntimeCancel = async () => {
    if (!cancelRequested.current || cancelAttempt.current !== null ||
        appStore.getSnapshot().pluginRuntime?.state !== "initializing") return;
    const attempt = Symbol();
    cancelAttempt.current = attempt;
    const receipt = await appStore.cancelPluginRuntimeInitialization();
    // Acknowledgement can still say initializing. Do not reopen or send a
    // second cancellation for that successful intent while stopping settles.
    if (cancelAttempt.current !== attempt || receipt !== null) return;
    // A ready or otherwise terminal authoritative state needs no retry.
    if (appStore.getSnapshot().pluginRuntime?.state !== "initializing") return;
    cancelAttempt.current = null;
    cancelRequested.current = false;
    setCancelRetryEpoch(current => current + 1);
  };

  const initialize = async () => {
    if (starting || resetting) return;
    cancelAttempt.current = null;
    cancelRequested.current = false;
    setStarting(true);
    setProgressOpen(true);
    const status = await appStore.initializePluginRuntime();
    setStarting(false);
    if (!status) {
      setProgressOpen(false);
    } else if (cancelRequested.current && status.state === "initializing") {
      void requestRuntimeCancel();
    }
  };

  const closeProgress = () => {
    setProgressOpen(false);
    cancelRequested.current = true;
    if (pluginRuntime?.state === "initializing") {
      void requestRuntimeCancel();
    }
  };

  const reset = async () => {
    if (resetting) return;
    setResetting(true);
    setResetError(null);
    setProgressOpen(false);
    cancelAttempt.current = null;
    cancelRequested.current = true;
    const error = await appStore.resetPlugins();
    setResetting(false);
    setResetError(error);
    if (error === null) {
      selectPlugin(null);
      setResetOpen(false);
      message(t("插件已恢复到未初始化状态"));
    }
  };

  const content = pluginRuntime?.state === "ready"
    ? <PluginCards plugins={plugins} status={pluginListStatus(pluginListRead)}
      onOpen={(pluginId, mode) => {
        const presence = pluginPresence.get(pluginId);
        if (presence && appStore.getSnapshot().pluginPresence.get(pluginId) === presence) {
          selectPlugin({ pluginId, mode, presence });
        }
      }} />
    : <RuntimeGate status={pluginRuntime} starting={starting || resetting} onInitialize={() => void initialize()} />;
  const directoryHint = pluginRuntime?.state === "ready" && !packagedDesktop
    ? t("请在桌面应用中选择插件目录")
    : undefined;
  // This is one stable virtual section. Changing its estimate on a catalogue
  // refresh resets the virtual list's scroll position; the measured height
  // already follows the actual card content through ResizeObserver.
  const estimatedHeight = useRef(Math.max(320, Math.ceil(plugins.length / 3) * 180)).current;

  return <>
    <PageActions>
      <PluginInstallAction disabled={installing || resetting || starting || pluginRuntime?.state !== "ready"} onBusyChange={setInstalling} directoryHint={directoryHint} />
      <Button disabled={installing || resetting || starting || pluginRuntime === null} onClick={() => setResetOpen(true)}>
        {t("恢复未初始化状态")}
      </Button>
    </PageActions>
    <DestructiveConfirm
      open={resetOpen}
      title={t("恢复未初始化状态")}
      busy={resetting}
      confirmLabel={t("删除并重置")}
      onCancel={() => { setResetOpen(false); setResetError(null); }}
      onConfirm={() => void reset()}
    >
      <p>{t("将停止所有插件请求和登录，删除全部插件、账号、模型缓存和运行环境。再次使用时需要重新初始化并登录账号。")}</p>
      <p>{t("普通 API 模型配置和调用记录会保留。此操作无法撤销。")}</p>
      {resetError && <span className={styles.error} role="alert">{resetError}</span>}
    </DestructiveConfirm>
    <PageContent
      title={t("插件配置")}
      sections={[{ key: "installed-plugins", estimatedHeight,
        content: directoryHint ? <><p>{directoryHint}</p>{content}</> : content }]}
    />
    <RuntimeProgressModal
      open={progressOpen}
      status={pluginRuntime}
      starting={starting}
      onClose={closeProgress}
    />
    <Modal
      fullHeight
      open={selectedPlugin !== null}
      title={selected?.mode === "settings"
        ? selectedPlugin?.resources.length === 0
          ? t("{name} 模型管理", { name: selectedPlugin.name })
          : t("{name} 账号管理", { name: selectedPlugin?.name ?? "" })
        : t("添加 {name} 账号", { name: selectedPlugin?.name ?? "" })}
      onClose={() => selectPlugin(null)}
      onSubmit={() => selectPlugin(null)}
      submitLabel={t("确定")}
    >
      {selected?.mode === "add" && selectedPlugin && <PluginAddPanel plugin={selectedPlugin} isCurrentVisit={isCurrentVisit}
        onConfigured={() => { if (isCurrentVisit()) selectPlugin(null); }} />}
      {selected?.mode === "settings" && selectedPlugin && <PluginSettingsPanel key={selectedPlugin.id} plugin={selectedPlugin} />}
    </Modal>
  </>;
}

function RuntimeGate({ status, starting, onInitialize }: { status: PluginRuntimeStatus | null; starting: boolean; onInitialize: () => void }) {
  const checking = status === null;
  const initializing = starting || status?.state === "initializing";
  const failed = status?.state === "failed";
  const unsupported = status?.state === "unsupported";
  const title = checking
    ? t("正在检查插件运行时")
    : failed
      ? t("插件运行时初始化失败")
      : unsupported
        ? t("当前系统不支持插件运行时")
        : t("需要先初始化插件运行时");
  const description = failed
    ? t("请重试初始化")
    : unsupported
      ? status.error ?? t("当前操作系统或 CPU 架构暂不受支持")
      : t("初始化将下载并安装插件运行时。");

  return <div className={styles.gate}>
    <strong>{title}</strong>
    <span>{description}</span>
    {!unsupported && <Button variant="primary" disabled={checking || initializing} onClick={onInitialize}>
      {checking ? t("检查中…") : initializing ? t("初始化中…") : failed ? t("重新初始化插件") : t("初始化插件")}
    </Button>}
  </div>;
}

function PluginCards({ plugins, status, onOpen }: {
  plugins: PluginDescriptor[];
  status: PluginListRead["status"];
  onOpen: (pluginId: string, mode: "add" | "settings") => void;
}) {
  const pending = status === "pending";
  const unavailable = status === "unavailable";
  const retry = () => {
    if (pluginListStatus(appStore.getSnapshot().pluginListRead) === "unavailable") {
      void appStore.refreshPlugins();
    }
  };
  return <>
    {(status !== "ready" || plugins.length === 0) && <div className={plugins.length === 0 ? styles.empty : undefined}>
      <strong role={pending ? "status" : unavailable ? "alert" : undefined}>
        {pending ? t("正在加载…") : unavailable ? t("来源不可用") : t("暂无数据")}
      </strong>
      {unavailable && <Button size="small" aria-label={`${t("刷新")}: ${t("插件配置")}`} onClick={retry}>
        {t("刷新")}
      </Button>}
    </div>}
    {plugins.length > 0 && <div className={styles.pluginGrid}>
      {plugins.map((plugin) => <PluginCard key={plugin.id} plugin={plugin} onOpen={onOpen} />)}
    </div>}
  </>;
}

function PluginCard({ plugin, onOpen }: {
  plugin: PluginDescriptor;
  onOpen: (pluginId: string, mode: "add" | "settings") => void;
}) {
  const { locale } = useI18n();
  const { pluginBatches } = useAppStore();
  const message = useMessage();
  const importInputs = useRef(new Map<string, HTMLInputElement>());
  const importLocked = useRef(false);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const configured = plugin.providers.some((provider) => provider.configured);
  const hasResources = plugin.resources.length > 0;
  const hasInteractiveAdd = plugin.resources.some((resource) => resource.add.length > 0);
  const accountCount = plugin.resources.reduce((count, resource) => count + resource.resources.length, 0);
  const modelCount = plugin.providers.reduce((count, provider) => count + provider.models.length, 0);
  const canManage = configured || accountCount > 0 || modelCount > 0
    || plugin.providers.some((provider) => provider.hasModels && !provider.resourceType);
  const subtitle = plugin.providers.map((provider) => pluginText(provider.displayName, locale)).join(" · ") || plugin.id;
  const importResourcesAvailable = plugin.resources.filter((resource) => resource.import);
  const importGroups = importResourcesAvailable.map((resource) => ({
    type: resource.type,
    name: pluginText(resource.displayName, locale).replace(/\s+/g, " ").trim() || resource.type,
  }));
  const duplicateImportNames = new Set(importGroups.map(({ name }) => name.normalize("NFKC").toLocaleLowerCase(locale))).size !== importGroups.length;
  const primaryImportGroup = importGroups[0];
  const importLabel = (group: (typeof importGroups)[number]) => {
    const action = importing ? t("正在导入…") : t("批量导入");
    return importGroups.length === 1 ? action : `${action}: ${group.name}${duplicateImportNames ? ` (${group.type})` : ""}`;
  };
  const exportResourcesAvailable = plugin.resources.filter((resource) => resource.canExport && resource.resources.length > 0);
  const exportGroups = exportResourcesAvailable.map((resource) => ({
    type: resource.type,
    name: pluginText(resource.displayName, locale).replace(/\s+/g, " ").trim() || resource.type,
  }));
  // A displayed group name need not be unique, even in one plugin. Qualify
  // every multi-group name when there is a collision, including literal suffixes.
  const duplicateExportNames = new Set(exportGroups.map(({ name }) => name.normalize("NFKC").toLocaleLowerCase(locale))).size !== exportGroups.length;
  const moreButton = useRef<HTMLButtonElement>(null);
  const [batchAction, setBatchAction] = useState<{ target: BatchActionTarget; qualified: boolean } | null>(null);
  const batchTargets = (pluginBatches.get(plugin.id) ?? []).filter(({ resource }) => resource.resources.length);
  const qualifiedBatches = new Set<BatchActionTarget["identity"]>();
  // A collision can also be a literal action name matching a qualified label.
  // Only qualify colliding entries, using the stable resource/action pair.
  for (;;) {
    const byName = new Map<string, BatchActionTarget[]>();
    for (const target of batchTargets) {
      const label = batchActionLabel(target, locale, qualifiedBatches.has(target.identity));
      const name = label.normalize("NFKC").replace(/\s+/g, " ").trim().toLocaleLowerCase(locale);
      const peers = byName.get(name) ?? [];
      peers.push(target);
      byName.set(name, peers);
    }
    const before = qualifiedBatches.size;
    for (const peers of byName.values()) {
      if (peers.length > 1) for (const target of peers) qualifiedBatches.add(target.identity);
    }
    if (qualifiedBatches.size === before) break;
  }

  const currentImportResource = (resourceType: string) => appStore.getSnapshot().plugins
    .find((item) => item.id === plugin.id)?.resources.find((resource) => resource.type === resourceType && resource.import);
  const openImport = (resourceType: string) => {
    const input = importInputs.current.get(resourceType);
    if (!importLocked.current && currentImportResource(resourceType) && input?.isConnected) input.click();
  };
  const importFiles = async (resourceType: string, input: HTMLInputElement) => {
    const files = Array.from(input.files ?? []);
    if (!files.length) return;
    if (importLocked.current || importInputs.current.get(resourceType) !== input || !currentImportResource(resourceType)) {
      input.value = "";
      return;
    }
    importLocked.current = true;
    setImporting(true);
    try {
      const entries: PluginImportFile[] = await Promise.all(
        files.map(async (file) => ({ name: file.name, content: await file.text() })),
      );
      // A descriptor refresh may remove or replace the chosen input while files
      // are read. Its replacement, even with the same type, did not select them.
      if (importInputs.current.get(resourceType) !== input || !currentImportResource(resourceType)) return;
      const result = await api.importPluginResources(plugin.id, resourceType, entries);
      await appStore.refreshPlugins();
      const summary = t("导入完成：新增 {added}，更新 {updated}", { added: result.added, updated: result.updated });
      const notices = [...result.warnings];
      if (result.modelSyncError) {
        notices.push(t("账号已保存，但同步模型失败：{error}", { error: result.modelSyncError }));
      }
      if (notices.length > 0) {
        message(`${summary} · ${notices.join("; ")}`, { duration: 5000 });
      } else {
        message(summary);
      }
    } catch (cause) {
      message(cause instanceof Error ? cause.message : String(cause), { duration: 5000 });
    } finally {
      input.value = "";
      importLocked.current = false;
      setImporting(false);
    }
  };

  const exportResources = async (resourceType: string) => {
    const exportResource = appStore.getSnapshot().plugins.find((item) => item.id === plugin.id)?.resources
      .find((resource) => resource.type === resourceType && resource.canExport && resource.resources.length > 0);
    if (!exportResource || exporting) return;
    setExporting(true);
    try {
      if (packagedDesktop) {
        await api.openExternalUrl(api.pluginResourceExportUrl(plugin.id, exportResource.type));
      } else {
        // A standalone browser has no desktop bridge. Use its own management
        // origin, which may not be the same host or port as the service.
        const file = await api.downloadPluginResources(plugin.id, exportResource.type);
        const url = URL.createObjectURL(file);
        const link = document.createElement("a");
        link.href = url;
        link.download = `${plugin.id}-${exportResource.type}.json`;
        document.body.append(link);
        try {
          link.click();
        } finally {
          link.remove();
          window.setTimeout(() => URL.revokeObjectURL(url), 0);
        }
      }
    } catch (cause) {
      message(cause instanceof Error ? cause.message : String(cause), { duration: 5000 });
    } finally {
      setExporting(false);
    }
  };

  const moreItems: ActionMenuItem[] = [
    ...batchTargets.map((target) => {
      const qualified = qualifiedBatches.has(target.identity);
      return {
        id: `batch:${target.resource.type}:${target.action.id}`,
        label: batchActionLabel(target, locale, qualified),
        disabled: importing || batchAction !== null, onSelect: () => setBatchAction({ target, qualified }),
      };
    }),
    ...importGroups.map((group) => ({
      id: `import:${group.type}`,
      label: importLabel(group),
      disabled: importing,
      onSelect: () => openImport(group.type),
    })),
    ...exportGroups.map(({ type, name }) => ({
      id: `export:${type}`,
      label: exportGroups.length === 1 ? t("批量导出")
        : `${t("批量导出")}: ${name}${duplicateExportNames ? ` (${type})` : ""}`,
      disabled: exporting,
      onSelect: () => void exportResources(type),
    })),
    ...(plugin.version
      ? [{ id: "version", type: "text" as const, label: `v${plugin.version}` }]
      : []),
  ];

  return (
    <Card className={styles.pluginCard}>
      {batchAction && <PluginBatchAction pluginId={plugin.id} target={batchAction.target} qualified={batchAction.qualified} returnFocus={() => moreButton.current} onClose={() => setBatchAction(null)} />}
      <div className={styles.pluginCardTop}>
        <img className={styles.pluginIcon} src={plugin.icon} alt="" />
        <div className={styles.pluginIdentity}>
          <span className={styles.pluginName}>{plugin.name}</span>
          <span className={styles.pluginId}>{subtitle}</span>
        </div>
        <span
          className={`${styles.stateBadge} ${configured ? styles.stateReady : ""}`}
        >
          {configured ? t("已配置") : t("未配置")}
        </span>
      </div>
      <div className={styles.pluginMeta}>
        <span>
          {hasResources ? t("{accounts} 个账号 · {models} 个模型", {
            accounts: accountCount,
            models: modelCount,
          }) : t("{count} 个模型", { count: modelCount })}
        </span>
        {plugin.author && (
          <span className={styles.pluginAuthor}>{plugin.author}</span>
        )}
      </div>
      <div className={styles.cardActions}>
        {hasInteractiveAdd ? <TruncatedButton
          size="small"
          variant="primary"
          label={t("添加账号")}
          onClick={() => onOpen(plugin.id, "add")}
        /> : primaryImportGroup && <TruncatedButton
          size="small"
          variant="primary"
          label={importLabel(primaryImportGroup)}
          disabled={importing}
          onClick={() => openImport(primaryImportGroup.type)}
        />}
        {canManage && (
          <TruncatedButton
            size="small"
            variant={hasInteractiveAdd || primaryImportGroup ? "secondary" : "primary"}
            label={hasResources ? t("账号管理") : t("模型管理")}
            onClick={() => onOpen(plugin.id, "settings")}
          />
        )}
        {moreItems.length > 0 && (
          <span className={styles.moreAction}>
            <ActionMenu label={t("更多")} triggerRef={moreButton} items={moreItems} />
          </span>
        )}
        {importResourcesAvailable.map((resource) => (
          <input
            key={resource.type}
            ref={(input) => {
              if (input) importInputs.current.set(resource.type, input);
              else importInputs.current.delete(resource.type);
            }}
            type="file"
            hidden
            accept={resource.import?.accept.join(",")}
            multiple={resource.import?.multiple ?? false}
            onChange={(event) => void importFiles(resource.type, event.currentTarget)}
          />
        ))}
      </div>
    </Card>
  );
}

function RuntimeProgressModal({ open, status, starting, onClose }: { open: boolean; status: PluginRuntimeStatus | null; starting: boolean; onClose: () => void }) {
  const initializing = starting || status?.state === "initializing";
  const downloaded = status?.downloaded_bytes ?? 0;
  const total = status?.total_bytes ?? null;
  const percent = total && total > 0 ? Math.min(downloaded < total ? 99 : 100, Math.round((downloaded / total) * 100)) : null;
  const stage = status?.state === "ready"
    ? t("插件运行时初始化完成")
    : status?.state === "failed"
      ? t("插件运行时初始化失败")
      : phaseText(status?.phase ?? null);

  return <Modal
    open={open}
    title={t("初始化插件运行时")}
    closeLabel={status?.state === "ready" ? t("完成") : initializing ? t("取消") : t("关闭")}
    onClose={onClose}
  >
    <div className={styles.progressContent} aria-live="polite">
      <strong>{stage}</strong>
      {status?.phase === "downloading" && <>
        <div
          className={styles.progressBar}
          role="progressbar"
          aria-label={t("下载进度")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent ?? undefined}
        >
          <div
            className={styles.progressFill}
            style={{ width: `${percent ?? 100}%` }}
          />
        </div>
        <span>
          {total ? t("已下载 {downloaded} / {total}", { downloaded: formatBytes(downloaded), total: formatBytes(total) }) : t("已下载 {downloaded}", { downloaded: formatBytes(downloaded) })}
        </span>
      </>}
      {status?.state === "failed" && <span className={styles.error}>{t("请重试初始化")}</span>}
      {status?.state === "ready" && <span>{t("插件运行时 {version} 已安装，可以开始使用插件。", { version: status.version })}</span>}
    </div>
  </Modal>;
}

function phaseText(phase: PluginRuntimePhase | null) {
  switch (phase) {
    case "checking": return t("正在检查插件运行时");
    case "downloading": return t("正在下载插件运行时");
    case "verifying": return t("正在验证插件运行时下载文件");
    case "installing": return t("正在安装插件运行时");
    case "validating": return t("正在验证插件运行时");
    default: return t("正在准备插件运行时");
  }
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : value.toFixed(0)} ${units[unit]}`;
}
