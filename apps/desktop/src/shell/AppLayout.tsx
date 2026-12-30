import { useCallback, useId, useState } from "react";
import type { IconifyIcon } from "@iconify/react/offline";
import KeepAliveRouteOutlet from "keepalive-for-react-router";
import { NavLink, useLocation } from "react-router-dom";
import cursorIconUrl from "../shared/assets/icons/cursor.svg";
import { api, packagedDesktop } from "../shared/api";
import { PageLayout } from "./layout/PageLayout";
import { registerModalBackground } from "../shared/ui/modalIsolation";
import { Card } from "../shared/ui/Card";
import { ConfirmDialog } from "../shared/ui/ConfirmDialog";
import controls from "../shared/ui/Controls.module.scss";
import { Icon } from "../shared/ui/Icon";
import { TooltipTrigger } from "../shared/ui/TooltipTrigger";
import { flatColorAboutIcon, flatColorAreaChartIcon, flatColorCrystalOscillatorIcon, flatColorSalesPerformanceIcon, flatColorSettingsIcon, refreshIcon } from "../shared/ui/icons";
import { useMessage } from "../shared/ui/message";
import { ScrollArea } from "../shared/scrollable/ScrollArea";
import { appStore, useAppStore } from "../shared/store/appStore";
import { useUpdateStore } from "../shared/store/updateStore";
import styles from "./AppLayout.module.scss";
import { PageActionsTarget } from "./PageActions";

type MenuItem =
  | { kind: "page"; path: string; label: string; icon: IconifyIcon | string }
  | { kind: "external"; id: string; label: string; icon: IconifyIcon | string }
  | { kind: "group"; label: string };

const keptAlivePages = ["/", "/calls", "/settings", "/harness/cursor", "/plugins", "/model-groups", "/mcp"];
const tutorialReadStorageKey = "cursor-byok:tutorial-read";
const tutorialUrl = "https://docs.leokun.cn";

function registerNavigationBackground(node: HTMLElement | null) {
  return registerModalBackground(node?.closest("aside") ?? node);
}

export function AppLayout() {
  const { busy, cursorHarness } = useAppStore();
  const { availableVersion } = useUpdateStore();
  const updateNoticeId = useId();
  const message = useMessage();
  const location = useLocation();
  const [leftActionTarget, setLeftActionTarget] = useState<HTMLDivElement | null>(null);
  const [rightActionTarget, setRightActionTarget] = useState<HTMLDivElement | null>(null);
  const [manualRefreshRevision, setManualRefreshRevision] = useState(0);
  const [manualSettingsRefreshRevision, setManualSettingsRefreshRevision] = useState(0);
  const [confirmTutorial, setConfirmTutorial] = useState(false);
  const [tutorialRead, setTutorialRead] = useState(() => {
    try {
      return localStorage.getItem(tutorialReadStorageKey) === "true";
    } catch {
      return false;
    }
  });
  const menuItems: MenuItem[] = [
    { kind: "page", path: "/", label: t("数据概览"), icon: flatColorAreaChartIcon },
    { kind: "page", path: "/calls", label: t("调用详细"), icon: flatColorSalesPerformanceIcon },
    { kind: "group", label: t("模型配置") },
    { kind: "page", path: "/harness/cursor", label: "Cursor", icon: cursorIconUrl },
    { kind: "page", path: "/model-groups", label: t("模型组"), icon: flatColorCrystalOscillatorIcon },
    { kind: "group", label: t("设置") },
    { kind: "page", path: "/plugins", label: t("插件配置"), icon: flatColorCrystalOscillatorIcon },
    { kind: "page", path: "/mcp", label: t("MCP 网关"), icon: flatColorCrystalOscillatorIcon },
    { kind: "page", path: "/settings", label: t("系统设置"), icon: flatColorSettingsIcon },
    { kind: "external", id: "tutorial", label: t("使用教程"), icon: flatColorAboutIcon },
  ];

  const openTutorial = useCallback(async () => {
    setConfirmTutorial(false);
    if (packagedDesktop) {
      try {
        await api.openExternalUrl(tutorialUrl);
      } catch (cause) {
        message(cause instanceof Error ? cause.message : String(cause));
        return;
      }
    }
    // On the Web the confirm control is a real link; no desktop bridge is present.
    setTutorialRead(true);
    try {
      localStorage.setItem(tutorialReadStorageKey, "true");
    } catch {
      // Read state remains valid for the current session when storage is unavailable.
    }
  }, [message]);

  const refresh = () => {
    if (location.pathname === "/calls") setManualRefreshRevision((revision) => revision + 1);
    else if (location.pathname === "/settings") setManualSettingsRefreshRevision((revision) => revision + 1);
    void appStore.refresh();
  };

  // Reuse the portal targets, but start a different route at the beginning
  // of its own action strip. Ordinary store/poll updates keep scroll position.
  const resetActionScroll = useCallback((region: HTMLDivElement | null) => {
    const actions = region?.firstElementChild;
    if (actions instanceof HTMLElement) actions.scrollLeft = 0;
  }, [location.pathname]);

  return <PageLayout className={styles.root}>
    <Card as="aside" className={styles.menuCard}>
      <nav ref={registerNavigationBackground} className={styles.navigation} aria-label={t("主菜单")}>
        {/* Keep every navigation target mounted for Tab and Shift+Tab. */}
        <ScrollArea className={`${styles.navigationList} scroll-shadow-bottom`} scrollbarSize={7}>
          <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            {menuItems.map((item) => item.kind === "group"
            ? <div className={styles.navigationGroup} key={`group-${item.label}`}>{item.label}</div>
            : item.kind === "external"
            ? <div className={styles.navigationRow} key={item.id}>
              <button
                type="button"
                aria-label={`${item.label}${tutorialRead ? "" : `，${t("未读")}`}`}
                onClick={() => setConfirmTutorial(true)}
              >
                {typeof item.icon === "string"
                  ? <Icon src={item.icon} size="1.3em" />
                  : <Icon icon={item.icon} size="1.3em" />}
                <span>{item.label}</span>
                {!tutorialRead && <span className={styles.menuIndicatorDot} aria-hidden="true" />}
              </button>
            </div>
            : <div className={styles.navigationRow} key={item.path}>
              <NavLink to={item.path} end={item.path === "/"} aria-describedby={item.path === "/settings" && availableVersion ? updateNoticeId : undefined}>
                {typeof item.icon === "string"
                  ? <Icon src={item.icon} size="1.3em" />
                  : <Icon icon={item.icon} size="1.3em" />}
                <span>{item.label}</span>
                {item.path === "/harness/cursor" && cursorHarness && <span
                  className={styles.menuStatusTag}
                  data-taken={cursorHarness.integration === "enabled" || undefined}
                >
                  {cursorHarness.integration === "degraded" ? t("未生效") : cursorHarness.settings_applied ? t("已接管") : t("未接管")}
                </span>}
                {item.path === "/settings" && availableVersion && <>
                  <span className={styles.menuIndicatorDot} aria-hidden="true" />
                  <span id={updateNoticeId} hidden>{t("发现新版本 {version}", { version: availableVersion })}</span>
                </>}
              </NavLink>
            </div>)}
          </div>
        </ScrollArea>
      </nav>
    </Card>
    <ConfirmDialog
      id="open-tutorial-dialog"
      open={confirmTutorial}
      title={t("打开使用教程？")}
      cancelLabel={t("取消")}
      confirmLabel={t("打开教程")}
      confirmHref={packagedDesktop ? undefined : tutorialUrl}
      onCancel={() => setConfirmTutorial(false)}
      onConfirm={openTutorial}
    >
      <p>{t("将在系统浏览器中打开使用教程，是否继续？")}</p>
    </ConfirmDialog>
    <main ref={registerModalBackground} className={styles.content}>
      <div className={styles.actionRegion} ref={resetActionScroll}>
        <Card className={location.pathname === "/" ? styles.actions : `${styles.actions} ${styles.scrollableActions}`}>
          <div ref={setLeftActionTarget} className={styles.pageActions} />
          {location.pathname !== "/" && location.pathname !== "/mcp" && <TooltipTrigger label={t("刷新")}><button className={controls.iconButton} aria-label={t("刷新")} disabled={busy} onClick={refresh}>
            <Icon className={busy ? controls.spin : ""} icon={refreshIcon} size="1.1em" />
          </button></TooltipTrigger>}
          <div ref={setRightActionTarget} className={styles.pageActions} />
        </Card>
      </div>
      <PageActionsTarget.Provider value={{ left: leftActionTarget, right: rightActionTarget, manualRefreshRevision, manualSettingsRefreshRevision }}>
        <KeepAliveRouteOutlet
          activeCacheKey={location.pathname}
          include={keptAlivePages}
          max={keptAlivePages.length}
          enableActivity
          containerClassName={styles.keepAliveContainer}
          cacheNodeClassName={styles.keepAlivePage}
        />
      </PageActionsTarget.Provider>
    </main>
  </PageLayout>;
}
