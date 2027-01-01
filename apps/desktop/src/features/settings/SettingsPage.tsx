import { useCallback, useEffect, useRef, useState } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { api, type CompactionSettings, type PortSettings, type ProxySettings, type ProxySettingsInput, type StatisticsStorage, type StatisticsStorageScope, type TabSettings } from "../../shared/api";
import { PageContent } from "../../shell/layout/PageContent";
import { useManualSettingsRefreshRevision } from "../../shell/PageActions";
import { LegacyModelImport } from "../models/LegacyModelImport";
import { ConversationStorageRow } from "./ConversationStorageRow";
import { AppLifecycleSettingsCard } from "./AppLifecycleSettingsCard";
import { CursorPromptsCard } from "./CursorPromptsCard";
import { CommitSettingsCard } from "./CommitSettingsCard";
import { CompactionSettingsCard, type CompactionDraft } from "./CompactionSettingsCard";
import { parseCompactionInteger } from "./compactionInput";
import { parseCompactionReserveTokens } from "./compactionReserveInput";
import { AppApiSettingsCard } from "./AppApiSettingsCard";
import { useAppApiSettings } from "./useAppApiSettings";
import { useImageGenerationSettings } from "./useImageGenerationSettings";
import { ImageGenerationSettingsCard } from "./ImageGenerationSettingsCard";
import { ExternalApiSettingsCard } from "./ExternalApiSettingsCard";
import { ExploreSettingsCard } from "./ExploreSettingsCard";
import { PricingSettingsCard } from "./PricingSettingsCard";
import { ProxySettingsCard } from "./ProxySettingsCard";
import { TabSettingsCard } from "./TabSettingsCard";
import { Button } from "../../shared/ui/Button";
import { Checkbox } from "../../shared/ui/Checkbox";
import { DestructiveConfirm } from "../../shared/ui/DestructiveConfirm";
import { FormField, TextInput } from "../../shared/ui/FormControls";
import { Select } from "../../shared/ui/Select";
import { TitledCard } from "../../shared/ui/TitledCard";
import { setLocalePreference, useI18n, type LocalePreference } from "../../i18n/store";
import { useMessage } from "../../shared/ui/message";
import { appStore, UNCONFIRMED_PORT_SETTINGS, useAppStore } from "../../shared/store/appStore";
import { themeOptions } from "../../shared/theme/theme";
import styles from "./SettingsPage.module.scss";

function proxyDraftOf(settings: ProxySettings): ProxySettingsInput {
  return {
    mode: settings.mode,
    address: settings.address,
    auth_enabled: settings.auth_enabled,
    username: settings.username,
    password: "",
  };
}

function compactionDraftOf(settings: CompactionSettings): CompactionDraft {
  return {
    promptFile: settings.auto_compaction_prompt_file,
    timeoutSecs: String(settings.auto_compaction_timeout_secs),
    outputTokens: String(settings.auto_compaction_output_tokens),
    reserveTokens: settings.auto_compaction_reserve_tokens === null ? "" : String(settings.auto_compaction_reserve_tokens),
  };
}

export function SettingsPage() {
  const { active, _cacheKey } = useKeepAliveContext();
  const routeActive = !_cacheKey || active;
  const manualSettingsRefreshRevision = useManualSettingsRefreshRevision();
  const handledStorageRefresh = useRef(manualSettingsRefreshRevision);
  const { busy, detailed, ports, theme, themeSaving } = useAppStore();
  const portsReady = ports !== UNCONFIRMED_PORT_SETTINGS;
  const appApi = useAppApiSettings();
  const imageGeneration = useImageGenerationSettings();
  const { preference, locale } = useI18n();
  const message = useMessage();
  const [proxyPort, setProxyPort] = useState(String(ports.proxy_port));
  const [servicePort, setServicePort] = useState(String(ports.service_port));
  const [portEditBase, setPortEditBase] = useState<PortSettings | null>(null);
  const [savingPorts, setSavingPorts] = useState(false);
  const { detailedSaving } = useAppStore();
  const [storage, setStorage] = useState<
    { phase: "loading"; retrying: boolean } | { phase: "failed" } | { phase: "ready"; counts: StatisticsStorage }
  >({ phase: "loading", retrying: false });
  const storageRead = useRef<symbol | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearScope, setClearScope] = useState<StatisticsStorageScope>("details");
  const clearingScope = useRef<StatisticsStorageScope | null>(null);
  const [clearing, setClearing] = useState(false);
  const readStorage = useCallback(async (retrying = false) => {
    if (storageRead.current !== null || clearingScope.current !== null) return;
    const request = Symbol();
    storageRead.current = request;
    setStorage({ phase: "loading", retrying });
    try {
      const counts = await api.statisticsStorage();
      if (storageRead.current === request) setStorage({ phase: "ready", counts });
    } catch (cause) {
      if (storageRead.current !== request) return;
      setStorage({ phase: "failed" });
      message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (storageRead.current === request) storageRead.current = null;
    }
  }, [message]);
  useEffect(() => {
    void readStorage();
    return () => { storageRead.current = null; };
  }, [readStorage]);
  useEffect(() => {
    if (handledStorageRefresh.current === manualSettingsRefreshRevision) return;
    handledStorageRefresh.current = manualSettingsRefreshRevision;
    // Keep activation and manual refresh independent without canceling an active read.
    if (routeActive) void readStorage();
  }, [manualSettingsRefreshRevision, readStorage, routeActive]);

  const [outboundProxy, setOutboundProxy] = useState<ProxySettings | null>(null);
  const confirmedProxy = useRef<ProxySettings | null>(null);
  const [proxyReadFailed, setProxyReadFailed] = useState(false);
  const proxyRead = useRef<symbol | null>(null);
  const [proxyDraft, setProxyDraft] = useState<ProxySettingsInput>({ mode: "default", address: "", auth_enabled: false, username: "", password: "" });
  const proxyDraftEdited = useRef(false);
  const [editingProxy, setEditingProxy] = useState(false);
  const [savingProxy, setSavingProxy] = useState(false);
  const proxySavePending = useRef(false);
  const [tabSettings, setTabSettings] = useState<TabSettings | null>(null);
  const [tabReadFailed, setTabReadFailed] = useState(false);
  const tabRead = useRef<symbol | null>(null);
  const [tabDraft, setTabDraft] = useState<TabSettings>({ mode: "public", address: "" });
  const [editingTab, setEditingTab] = useState(false);
  const [savingTab, setSavingTab] = useState(false);
  const tabSavePending = useRef(false);
  const [compaction, setCompaction] = useState<CompactionSettings | null>(null);
  const [compactionReadPhase, setCompactionReadPhase] = useState<"loading" | "retrying" | "failed" | "ready">("loading");
  const [compactionDraft, setCompactionDraft] = useState<CompactionDraft>({ promptFile: "", timeoutSecs: "", outputTokens: "", reserveTokens: "" });
  const [compactionEditBase, setCompactionEditBase] = useState<CompactionSettings | null>(null);
  const [savingCompaction, setSavingCompaction] = useState(false);
  const compactionRead = useRef<symbol | null>(null);
  const compactionSavePending = useRef(false);
  const readProxySettings = useCallback(async () => {
    if (proxyRead.current !== null || proxySavePending.current) return;
    const request = Symbol();
    proxyRead.current = request;
    setProxyReadFailed(false);
    try {
      const next = await api.proxySettings();
      if (proxyRead.current === request) {
        confirmedProxy.current = next;
        setOutboundProxy(next);
        // A clean editor follows the whole accepted connection configuration.
        // Explicit local connection/credential edits keep their original ownership.
        if (!proxyDraftEdited.current) setProxyDraft(proxyDraftOf(next));
      }
    } catch (cause: unknown) {
      if (proxyRead.current !== request) return;
      setProxyReadFailed(true);
      message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (proxyRead.current === request) proxyRead.current = null;
    }
  }, [message]);
  const readCompactionSettings = useCallback(async (retrying = false) => {
    if (compactionRead.current !== null || compactionSavePending.current) return;
    const request = Symbol();
    compactionRead.current = request;
    setCompactionReadPhase(retrying ? "retrying" : "loading");
    try {
      const next = await api.compactionSettings();
      if (compactionRead.current !== request) return;
      // The refresh updates confirmed data only, not the open editor.
      setCompaction(next);
      setCompactionReadPhase("ready");
    } catch (cause: unknown) {
      if (compactionRead.current !== request) return;
      setCompactionReadPhase("failed");
      message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (compactionRead.current === request) compactionRead.current = null;
    }
  }, [message]);
  useEffect(() => {
    void readProxySettings();
    void readCompactionSettings();
    return () => { proxyRead.current = null; compactionRead.current = null; };
  }, [readProxySettings, readCompactionSettings]);
  const readTabSettings = useCallback(async () => {
    if (tabRead.current !== null || tabSavePending.current) return;
    const request = Symbol();
    tabRead.current = request;
    setTabReadFailed(false);
    try {
      const next = await api.tabSettings();
      if (tabRead.current !== request) return;
      // Refresh only the confirmed settings. The open editor owns its draft.
      setTabSettings(next);
    } catch (cause: unknown) {
      if (tabRead.current !== request) return;
      setTabReadFailed(true);
      message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (tabRead.current === request) tabRead.current = null;
    }
  }, [message]);
  useEffect(() => {
    void readTabSettings();
    return () => { tabRead.current = null; };
  }, [readTabSettings]);
  const parsePort = (value: string, label: string) => {
    const port = Number(value);
    if (value.trim() === "" || !Number.isInteger(port) || port < 0 || port > 65_535) {
      throw new Error(`${label}${t("必须是 0–65535 之间的整数")}`);
    }
    return port;
  };
  const savePorts = async () => {
    if (!portEditBase || !portsReady || savingPorts) return;
    try {
      const proxy = parsePort(proxyPort, t("代理端口"));
      const service = parsePort(servicePort, t("服务端口"));
      const proxyChanged = proxy !== portEditBase.proxy_port;
      const serviceChanged = service !== portEditBase.service_port;
      if (!proxyChanged && !serviceChanged) {
        setPortEditBase(null);
        return;
      }
      // The draft stays tied to its starting values; preserve newer reads for untouched fields.
      const next = {
        proxy_port: proxyChanged ? proxy : ports.proxy_port,
        service_port: serviceChanged ? service : ports.service_port,
      };
      setSavingPorts(true);
      if (await appStore.updatePorts(next)) {
        setPortEditBase(null);
        message(t("端口设置已保存，重启软件后生效"), { duration: 4_000 });
      }
    } catch (cause) {
      message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSavingPorts(false);
    }
  };
  const editPorts = () => {
    if (!portsReady) return;
    setProxyPort(String(ports.proxy_port));
    setServicePort(String(ports.service_port));
    setPortEditBase(ports);
  };
  const cancelPortEdit = () => setPortEditBase(null);
  const clearStorage = async () => {
    if (clearingScope.current !== null) return;
    const scope = clearScope;
    clearingScope.current = scope;
    setClearing(true);
    try {
      const counts = await api.clearStatisticsStorage(scope);
      storageRead.current = null;
      setStorage({ phase: "ready", counts });
      setConfirmClear(false);
      if (scope === "all") appStore.discardClearedCalls();
      await appStore.refresh();
      message(scope === "all" ? t("全部统计数据已清理") : t("详细记录已清理"));
    } catch (cause) {
      setClearScope(scope);
      // If hiding the page invalidated a pending count read, failure to clear
      // must not leave the count status loading without a request in flight.
      if (storageRead.current === null) setStorage(current => current.phase === "loading" ? { phase: "failed" } : current);
      message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      clearingScope.current = null;
      setClearing(false);
    }
  };
  const editProxy = () => {
    const confirmed = confirmedProxy.current;
    if (!confirmed) return;
    proxyDraftEdited.current = false;
    setProxyDraft(proxyDraftOf(confirmed));
    setEditingProxy(true);
  };
  const cancelProxyEdit = () => {
    proxyDraftEdited.current = false;
    const confirmed = confirmedProxy.current;
    if (confirmed) setProxyDraft(proxyDraftOf(confirmed));
    setEditingProxy(false);
  };
  const changeProxyDraft = (draft: ProxySettingsInput) => {
    proxyDraftEdited.current = true;
    setProxyDraft(draft);
  };
  const saveProxy = async () => {
    const confirmed = confirmedProxy.current;
    if (proxySavePending.current || !confirmed) return;
    // The accepted read can settle before React renders. A clean Save uses
    // that current entire confirmed public bundle, never the old render.
    const submitted = proxyDraftEdited.current ? proxyDraft : proxyDraftOf(confirmed);
    proxySavePending.current = true;
    proxyRead.current = null; // An older read must not replace the save's confirmed result.
    try {
      setSavingProxy(true);
      const saved = await api.setProxySettings({ ...submitted, password: submitted.password || undefined });
      confirmedProxy.current = saved;
      proxyDraftEdited.current = false;
      setOutboundProxy(saved);
      setProxyDraft(proxyDraftOf(saved));
      setEditingProxy(false);
      message(t("代理设置已保存"));
    } catch (cause) {
      message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      proxySavePending.current = false;
      setSavingProxy(false);
    }
  };
  const editTab = () => {
    if (!tabSettings) return;
    setTabDraft(tabSettings);
    setEditingTab(true);
  };
  const cancelTabEdit = () => {
    if (tabSettings) setTabDraft(tabSettings);
    setEditingTab(false);
  };
  const saveTab = async () => {
    if (tabSavePending.current) return;
    tabSavePending.current = true;
    try {
      if (tabDraft.mode === "custom" && !tabDraft.address.trim()) throw new Error(t("TAB 服务地址不能为空"));
      tabRead.current = null; // A pre-save read cannot overwrite the receipt.
      setSavingTab(true);
      const saved = await api.setTabSettings({ ...tabDraft, address: tabDraft.address.trim() });
      setTabSettings(saved);
      setTabDraft(saved);
      setEditingTab(false);
      message(t("TAB 设置已保存"));
    } catch (cause) {
      message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      tabSavePending.current = false;
      setSavingTab(false);
    }
  };
  const editCompaction = () => {
    if (!compaction) return;
    setCompactionDraft(compactionDraftOf(compaction));
    setCompactionEditBase(compaction);
  };
  const cancelCompactionEdit = () => {
    if (compaction) setCompactionDraft(compactionDraftOf(compaction));
    setCompactionEditBase(null);
  };
  const saveCompaction = async () => {
    if (compactionSavePending.current || !compactionEditBase) return;
    const reserveTokens = parseCompactionReserveTokens(compactionDraft.reserveTokens);
    if (reserveTokens === undefined) {
      message(t("自动压缩预留空间须留空或填写 1 到 1000000 之间的整数"));
      return;
    }
    const seconds = parseCompactionInteger(compactionDraft.timeoutSecs, 30, 3600);
    if (seconds === null) {
      message(t("自动压缩超时必须是 30 到 3600 之间的整数"));
      return;
    }
    const outputTokens = parseCompactionInteger(compactionDraft.outputTokens, 1024, 65536);
    if (outputTokens === null) {
      message(t("自动压缩摘要输出上限必须是 1024 到 65536 之间的整数"));
      return;
    }
    const changes: Partial<CompactionSettings> = {};
    if (compactionDraft.promptFile !== compactionEditBase.auto_compaction_prompt_file) changes.auto_compaction_prompt_file = compactionDraft.promptFile;
    if (reserveTokens !== compactionEditBase.auto_compaction_reserve_tokens) changes.auto_compaction_reserve_tokens = reserveTokens;
    if (seconds !== compactionEditBase.auto_compaction_timeout_secs) changes.auto_compaction_timeout_secs = seconds;
    if (outputTokens !== compactionEditBase.auto_compaction_output_tokens) changes.auto_compaction_output_tokens = outputTokens;
    if (Object.keys(changes).length === 0) {
      setCompactionEditBase(null);
      return;
    }
    compactionSavePending.current = true;
    compactionRead.current = null;
    try {
      setSavingCompaction(true);
      const saved = await api.setCompactionSettings(changes);
      setCompaction(saved);
      setCompactionDraft(compactionDraftOf(saved));
      setCompactionEditBase(null);
      message(t("自动压缩设置已保存"));
    } catch (cause) {
      message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      compactionSavePending.current = false;
      setSavingCompaction(false);
    }
  };
  const clearTitle = clearScope === "all" ? t("确定要清理全部统计数据吗？") : t("确定要清理详细记录吗？");
  const clearDescription = clearScope === "all"
    ? t("所有调用汇总、详细内容、追踪记录和生图原图副本都会被删除。模型配置、CA 和应用设置不会受到影响，此操作无法撤销。")
    : t("删除请求、响应、追踪附件和生图原图副本，保留调用汇总、统计指标和配置。");
  const content = (
    <div className={styles.page}>
      <ImageGenerationSettingsCard {...imageGeneration} />
      <TitledCard title={t("调用观测")}>
        <div className={styles.settingRow}>
          <div>
            <strong>{t("详细模式")}</strong>
            <small>
              {t("额外保存完整请求和流响应；默认只保存时间、状态与用量。")}
            </small>
          </div>
          {detailed === null ? (
            <small role="status">{busy ? t("正在加载…") : t("详细模式状态未确认，请刷新。")}</small>
          ) : (
            <Checkbox label={t("详细模式")} checked={detailed} disabled={detailedSaving} onChange={(checked) => void appStore.updateDetailed(checked)} />
          )}
        </div>
      </TitledCard>
      <TitledCard title={t("端口设置")} action={portEditBase ? (
        <div className={styles.cardActions}>
          <Button size="small" disabled={savingPorts} onClick={cancelPortEdit}>{t("取消")}</Button>
          <Button variant="primary" size="small" disabled={savingPorts} onClick={() => void savePorts()}>{savingPorts ? t("保存中…") : t("保存")}</Button>
        </div>
      ) : (
        <button type="button" className={styles.textButton} disabled={!portsReady} onClick={editPorts}>{t("编辑")}</button>
      )}>
        <div className={styles.portSettings}>
          <div className={styles.portFields}>
            {!portsReady ? <small role="status">{busy ? t("加载中…") : t("来源不可用")}</small> : portEditBase ? <><FormField
              label={t("代理端口")}
              hint={t("Cursor 使用的本地代理端口；填写 0 时启动时随机选择。")}
            >
              <TextInput
                type="number"
                min={0}
                max={65535}
                step={1}
                disabled={savingPorts}
                value={proxyPort}
                onChange={(event) => setProxyPort(event.target.value)}
              />
            </FormField>
            <FormField
              label={t("服务端口")}
              hint={t(
                "桌面前端连接的本地管理服务端口；填写 0 时启动时随机选择。",
              )}
            >
              <TextInput
                type="number"
                min={0}
                max={65535}
                step={1}
                disabled={savingPorts}
                value={servicePort}
                onChange={(event) => setServicePort(event.target.value)}
              />
            </FormField></> : <>
              <div className={styles.portValue}><strong>{t("代理端口")}</strong><span>{ports.proxy_port}</span></div>
              <div className={styles.portValue}><strong>{t("服务端口")}</strong><span>{ports.service_port}</span></div>
            </>}
          </div>
          <div className={styles.portFooter}>
            <small>
              {t(
                "端口被占用时会自动选择新的随机端口并保存。修改后需要重启软件才会生效。",
              )}
            </small>
          </div>
        </div>
      </TitledCard>
      <ExternalApiSettingsCard servicePort={ports.service_port} />
      <AppApiSettingsCard baseUrl={new URL("/byok/app/v1", window.location.href).href} {...appApi} />
      <ProxySettingsCard settings={outboundProxy} draft={proxyDraft} editing={editingProxy} saving={savingProxy}
        retryRead={!outboundProxy && proxyReadFailed ? () => void readProxySettings() : undefined}
        onDraftChange={changeProxyDraft} onEdit={editProxy} onCancel={cancelProxyEdit} onSave={() => void saveProxy()} />
      <TabSettingsCard settings={tabSettings} readFailed={tabReadFailed} onRetry={() => void readTabSettings()}
        draft={tabDraft} editing={editingTab} saving={savingTab} onDraftChange={setTabDraft}
        onEdit={editTab} onCancel={cancelTabEdit} onSave={() => void saveTab()} />
      <CompactionSettingsCard settings={compaction} readPhase={compactionReadPhase} onRetry={() => void readCompactionSettings(true)} draft={compactionDraft} editing={compactionEditBase !== null} saving={savingCompaction} onDraftChange={setCompactionDraft} onEdit={editCompaction} onCancel={cancelCompactionEdit} onSave={() => void saveCompaction()} />
      <CursorPromptsCard />
      <CommitSettingsCard />
      <ExploreSettingsCard />
      <PricingSettingsCard />
      <AppLifecycleSettingsCard />
      <LegacyModelImport>{({ busy, previewing, open }) => <TitledCard title={t("导入")}>
        <div className={styles.importRow}>
          <div>
            <strong>{t("旧版配置")}</strong>
            <small>{t("从本机旧版配置读取模型；确认前会显示新增和已存在的模型。")}</small>
          </div>
          <Button size="small" disabled={busy} onClick={open}>
            {previewing ? t("读取中…") : t("查看并导入")}
          </Button>
        </div>
      </TitledCard>}</LegacyModelImport>
      <TitledCard title={t("语言")}>
        <div className={styles.settingRow}>
          <div>
            <strong>{t("界面语言")}</strong>
            <small>{t("默认跟随操作系统；不支持的系统语言使用英文。当前：{language}", {
              language:
                locale === "zh-CN" ? "简体中文"
                : locale === "pt-BR" ? "Português (Brasil)"
                : locale === "ru-RU" ? "Русский"
                : "English",
            })}</small>
          </div>
          <div className={styles.languageControl}>
            <Select
              value={preference}
              ariaLabel={t("界面语言")}
              describeSelectedValue
              options={[
                { value: "system", label: t("跟随系统") },
                { value: "zh-CN", label: "简体中文" },
                { value: "en-US", label: "English" },
                { value: "pt-BR", label: "Português (Brasil)" },
                { value: "ru-RU", label: "Русский" },
              ]}
              onChange={(value) => setLocalePreference(value as LocalePreference)}
            />
          </div>
        </div>
      </TitledCard>
      <TitledCard title={t("主题")}>
        <div className={styles.themeActions}>
          {themeOptions.map(({ id }) => (
            <button
              className={theme === id ? styles.selected : ""}
              aria-pressed={theme === id}
              disabled={themeSaving}
              key={id}
              onClick={() => appStore.selectTheme(id)}
            >
              {id === "system" ? t("跟随系统主题") : id === "default-dark" ? t("深色") : t("浅色")}
            </button>
          ))}
        </div>
      </TitledCard>
      <TitledCard title={t("存储管理")}>
        <div className={styles.storageRow}>
          <div>
            <strong>{t("统计数据")}</strong>
            <small role="status">{storage.phase === "ready"
              ? t("调用记录 {calls} 条 · 追踪记录 {traces} 条", { calls: storage.counts.call_count, traces: storage.counts.trace_count })
              : storage.phase === "failed" ? t("来源不可用") : t("计算中…")}</small>
            {(storage.phase === "failed" || (storage.phase === "loading" && storage.retrying)) &&
              <Button size="small" disabled={clearing || storage.phase === "loading"} onClick={() => void readStorage(true)}>{t("刷新")}</Button>}
          </div>
          <button
            type="button"
            className={styles.textButton}
            disabled={clearing}
            onClick={() => {
              if (clearingScope.current !== null) return;
              setClearScope("details");
              setConfirmClear(true);
            }}
          >
            {t("清理存储空间")}
          </button>
        </div>
        <ConversationStorageRow disabled={clearing} />
      </TitledCard>
      <DestructiveConfirm
        open={confirmClear}
        title={clearTitle}
        busy={clearing}
        cancelLabel={t("取消")}
        confirmLabel={t("确认清理")}
        onCancel={() => { if (clearingScope.current === null) setConfirmClear(false); }}
        onConfirm={() => void clearStorage()}
      >
        <div className={styles.confirmContent}>
          <Select
            value={clearScope}
            disabled={clearing}
            ariaLabel={t("清理范围")}
            options={[
              { value: "details", label: t("仅清理详细记录") },
              { value: "all", label: t("清理全部统计数据") },
            ]}
            onChange={(value) => {
              if (clearingScope.current === null) setClearScope(value as StatisticsStorageScope);
            }}
          />
          <small>{clearDescription}</small>
        </div>
      </DestructiveConfirm>
    </div>
  );
  return <PageContent title={t("设置")} sections={[{ key: "settings", estimatedHeight: 1200, content }]} />;
}
