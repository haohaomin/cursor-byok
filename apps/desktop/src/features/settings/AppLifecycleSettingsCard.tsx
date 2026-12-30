import { useCallback, useEffect, useRef, useState } from "react";
import {
  currentAppVersion,
  hasDockVisibilitySetting,
  hasNativeAppLifecycle,
  hasQuitSetting,
  quitApp,
  readAutostart,
  readDesktopSettings,
  writeAutostart,
  writeDockIconVisibility,
  writeSilentStart,
} from "../../shared/native/appLifecycle";
import { updateStore, useUpdateStore } from "../../shared/store/updateStore";
import { Button } from "../../shared/ui/Button";
import { Switch } from "../../shared/ui/Switch";
import { TitledCard } from "../../shared/ui/TitledCard";
import { useMessage } from "../../shared/ui/message";
import styles from "./AppLifecycleSettingsCard.module.scss";

type AutostartState =
  | { phase: "loading" | "error" }
  | { phase: "ready" | "saving"; value: boolean };

export function AppLifecycleSettingsCard() {
  const message = useMessage();
  const native = hasNativeAppLifecycle();
  const dockVisibilitySetting = hasDockVisibilitySetting();
  const { availableVersion, checking, installing } = useUpdateStore();
  const [version, setVersion] = useState<
    { phase: "loading" } | { phase: "ready"; value: string } | { phase: "error" }
  >({ phase: "loading" });
  const versionRead = useRef<symbol | null>(null);
  const [autostart, setAutostart] = useState<AutostartState>({ phase: "loading" });
  const autostartOperation = useRef<symbol | null>(null);
  const pendingAutostartWrite = useRef<Promise<void> | null>(null);
  const autostartLabel = t("开机启动");
  const autostartValue = autostart.phase === "ready" || autostart.phase === "saving" ? autostart.value : null;
  const [silentStart, setSilentStart] = useState(false);
  const [dockIconVisible, setDockIconVisible] = useState(true);
  const [dockRollbackError, setDockRollbackError] = useState<string | null>(null);
  const [savingDesktopSettings, setSavingDesktopSettings] = useState(false);
  const pendingDesktopWrite = useRef<Promise<void> | null>(null);
  const [desktopLoad, setDesktopLoad] = useState<{ phase: "loading" | "ready" } | { phase: "error"; detail: string }>({ phase: "loading" });
  const desktopRead = useRef<symbol | null>(null);
  const desktopSettingsDisabled = desktopLoad.phase !== "ready" || savingDesktopSettings;
  const [quitting, setQuitting] = useState(false);

  const loadAutostart = useCallback(async () => {
    if (!native || autostartOperation.current !== null) return;
    const operation = Symbol();
    autostartOperation.current = operation;
    setAutostart({ phase: "loading" });
    try {
      // A native write can finish after this view was hidden. Read only after
      // that write settles, so a returning view cannot confirm the old value.
      const pendingWrite = pendingAutostartWrite.current;
      if (pendingWrite) await pendingWrite.catch(() => {});
      if (autostartOperation.current !== operation) return;
      const value = await readAutostart();
      if (autostartOperation.current === operation) setAutostart({ phase: "ready", value });
    } catch (cause) {
      if (autostartOperation.current === operation) {
        setAutostart({ phase: "error" });
        message(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (autostartOperation.current === operation) autostartOperation.current = null;
    }
  }, [message, native]);

  useEffect(() => {
    void loadAutostart();
    return () => {
      // Invalidate UI results, not an already issued native write.
      autostartOperation.current = null;
    };
  }, [loadAutostart]);

  const loadDesktopSettings = useCallback(async () => {
    if (!native || desktopRead.current !== null) return;
    const read = Symbol();
    desktopRead.current = read;
    setDesktopLoad({ phase: "loading" });
    try {
      // A return visit must read after any retained preference write, not
      // capture a pre-write snapshot that can arrive after its receipt.
      const pendingWrite = pendingDesktopWrite.current;
      if (pendingWrite) await pendingWrite.catch(() => {});
      if (desktopRead.current !== read) return;
      const settings = await readDesktopSettings();
      if (desktopRead.current !== read) return;
      setSilentStart(settings.silent_start);
      setDockIconVisible(settings.show_dock_icon);
      setDesktopLoad({ phase: "ready" });
    } catch (cause) {
      if (desktopRead.current === read) {
        setDesktopLoad({ phase: "error", detail: cause instanceof Error ? cause.message : String(cause) });
      }
    } finally {
      if (desktopRead.current === read) desktopRead.current = null;
    }
  }, [native]);

  useEffect(() => {
    void loadDesktopSettings();
    return () => { desktopRead.current = null; };
  }, [loadDesktopSettings]);

  const loadVersion = useCallback(async () => {
    if (versionRead.current !== null) return;
    const read = Symbol();
    versionRead.current = read;
    setVersion({ phase: "loading" });
    try {
      const value = await currentAppVersion();
      if (versionRead.current === read) setVersion({ phase: "ready", value });
    } catch {
      if (versionRead.current === read) setVersion({ phase: "error" });
    } finally {
      if (versionRead.current === read) versionRead.current = null;
    }
  }, []);

  useEffect(() => {
    void loadVersion();
    return () => { versionRead.current = null; };
  }, [loadVersion, native]);

  const toggleAutostart = async (enabled: boolean) => {
    if (!native || autostart.phase !== "ready" || autostartOperation.current !== null || pendingAutostartWrite.current !== null) return;
    const operation = Symbol();
    autostartOperation.current = operation;
    setAutostart({ phase: "saving", value: autostart.value });
    try {
      const write = writeAutostart(enabled);
      pendingAutostartWrite.current = write;
      try {
        await write;
      } finally {
        if (pendingAutostartWrite.current === write) pendingAutostartWrite.current = null;
      }
      if (autostartOperation.current !== operation) return;
      const confirmed = await readAutostart();
      if (autostartOperation.current !== operation) return;
      setAutostart({ phase: "ready", value: confirmed });
      if (confirmed !== enabled) {
        message(t("保存失败"));
        return;
      }
      message(confirmed ? t("已开启开机启动") : t("已关闭开机启动"));
    } catch (cause) {
      if (autostartOperation.current === operation) {
        setAutostart({ phase: "error" });
        message(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (autostartOperation.current === operation) autostartOperation.current = null;
    }
  };

  const saveDesktopPreference = async (write: () => Promise<void>, confirm: () => void) => {
    if (!native || desktopLoad.phase !== "ready" || pendingDesktopWrite.current !== null) return;
    let request: Promise<void> | null = null;
    try {
      setSavingDesktopSettings(true);
      request = write();
      pendingDesktopWrite.current = request;
      await request;
      confirm();
    } catch (cause) {
      message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (pendingDesktopWrite.current === request) pendingDesktopWrite.current = null;
      setSavingDesktopSettings(false);
    }
  };

  const toggleSilentStart = (enabled: boolean) => saveDesktopPreference(() => writeSilentStart(enabled), () => {
    setSilentStart(enabled);
    message(enabled ? t("已开启静默启动") : t("已关闭静默启动"));
  });

  const toggleDockIcon = (visible: boolean) => saveDesktopPreference(() => writeDockIconVisibility(visible, (cause) => {
    setDockRollbackError(cause instanceof Error ? cause.message : String(cause));
  }), () => {
    setDockIconVisible(visible);
    setDockRollbackError(null);
    message(visible ? t("已显示 Dock 栏图标") : t("已隐藏 Dock 栏图标"));
  });

  const quit = async () => {
    setQuitting(true);
    try {
      await quitApp();
    } catch (cause) {
      setQuitting(false);
      message(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const checkUpdate = async () => {
    try {
      const nextVersion = await updateStore.check();
      message(nextVersion ? t("发现新版本 {version}", { version: nextVersion }) : t("当前已是最新版本"));
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause);
      message(t("检查更新失败：{error}", { error }));
    }
  };

  const updateNow = async () => {
    try {
      await updateStore.install();
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause);
      message(t("安装更新失败：{error}", { error }));
    }
  };

  return <TitledCard title={t("应用设置")}>
    <div className={styles.row}>
      <div>
        <strong>{autostartLabel}</strong>
        <small>{t("登录系统后自动启动 Cursor BYOK。")}</small>
        {native && autostart.phase === "loading" && <small role="status">{t("加载中…")}</small>}
        {native && autostart.phase === "saving" && <small role="status">{t("保存中…")}</small>}
        {native && autostart.phase === "error" && <small role="alert">{t("来源不可用")}</small>}
      </div>
      {(!native || autostartValue !== null) && <Switch
        checked={native && autostartValue === true}
        disabled={!native || autostart.phase !== "ready"}
        label={autostartLabel}
        onChange={(enabled) => void toggleAutostart(enabled)}
      />}
      {native && autostart.phase === "error" && (
        <Button size="small" aria-label={`${t("刷新")}: ${autostartLabel}`} onClick={() => void loadAutostart()}>
          {t("刷新")}
        </Button>
      )}
    </div>
    {native && autostartValue === true && <div className={styles.row}>
      <div>
        <strong>{t("静默启动")}</strong>
        <small>{t("开机启动时不显示主窗口，仅保留系统托盘图标。")}</small>
      </div>
      <Switch
        checked={silentStart}
        disabled={!native || desktopSettingsDisabled}
        label={t("静默启动")}
        onChange={(enabled) => void toggleSilentStart(enabled)}
      />
    </div>}
    {dockVisibilitySetting && <div className={styles.row}>
      <div>
        <strong>{t("在 Dock 栏显示")}</strong>
        <small>{t("关闭后隐藏 Dock 栏图标，仍可通过菜单栏图标打开应用。")}</small>
        {dockRollbackError !== null && <small role="alert">{t("当前开关显示已保存设置，Dock 栏实际显示状态未确认，请重试保存：{error}", { error: dockRollbackError })}</small>}
      </div>
      <Switch
        checked={dockIconVisible}
        disabled={desktopSettingsDisabled}
        label={t("在 Dock 栏显示")}
        onChange={(visible) => void toggleDockIcon(visible)}
      />
    </div>}
    {native && desktopLoad.phase === "error" && <div className={styles.row}>
      <small role="alert">{t("应用设置")}: {t("来源不可用")}{desktopLoad.detail && <> ({desktopLoad.detail})</>}</small>
      <Button size="small" onClick={() => void loadDesktopSettings()}>{t("重试")}</Button>
    </div>}
    <div className={styles.row}>
      <div>
        <strong>{t("软件更新")}</strong>
        {availableVersion && <small>{t("版本 {version} 可以安装", { version: availableVersion })}</small>}
        {!native ? <small>{t("网页管理界面未提供版本号")}</small> : version.phase === "error" ? (
          <small role="alert">{t("当前版本 {version}", { version: t("来源不可用") })}</small>
        ) : !availableVersion && (
          <small>{t("当前版本 {version}", { version: version.phase === "ready" ? version.value : "…" })}</small>
        )}
      </div>
      <div className={styles.updateActions}>
        {version.phase === "error" && <Button size="small" onClick={() => void loadVersion()}>{t("重试")}</Button>}
        <Button size="small" disabled={!native || checking || installing || quitting} onClick={() => void checkUpdate()}>
          {checking ? t("检查中…") : t("检查更新")}
        </Button>
        {availableVersion && (
          <Button size="small" variant="primary" disabled={!native || checking || installing || quitting} onClick={() => void updateNow()}>
            {installing ? t("安装中…") : t("下载并安装")}
            <span className={styles.updateDot} aria-hidden="true" />
          </Button>
        )}
      </div>
    </div>
    {hasQuitSetting() && <div className={styles.row}>
      <div>
        <strong>{t("退出 Cursor BYOK")}</strong>
        <small>{t("退出会停止本地服务并中断正在进行的请求。")}</small>
      </div>
      <Button size="small" disabled={installing || quitting} onClick={() => void quit()}>
        {t("退出")}
      </Button>
    </div>}
  </TitledCard>;
}
