import { useCallback, useEffect, useRef, useState } from "react";
import {
  currentAppVersion,
  hasDockVisibilitySetting,
  hasNativeAppLifecycle,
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
  const [version, setVersion] = useState("…");
  const [autostart, setAutostart] = useState<AutostartState>({ phase: "loading" });
  const autostartOperation = useRef<symbol | null>(null);
  const pendingAutostartWrite = useRef<Promise<void> | null>(null);
  const autostartLabel = t("开机启动");
  const autostartValue = autostart.phase === "ready" || autostart.phase === "saving" ? autostart.value : null;
  const [silentStart, setSilentStart] = useState(false);
  const [dockIconVisible, setDockIconVisible] = useState(true);
  const [loadingDesktopSettings, setLoadingDesktopSettings] = useState(native);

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
    let disposed = false;
    void currentAppVersion().then((next) => { if (!disposed) setVersion(next); });
    if (native) {
      void loadAutostart();
      void readDesktopSettings()
        .then((settings) => {
          if (disposed) return;
          setSilentStart(settings.silent_start);
          setDockIconVisible(settings.show_dock_icon);
        })
        .catch(() => {})
        .finally(() => {
          if (disposed) return;
          setLoadingDesktopSettings(false);
        });
    }
    return () => {
      disposed = true;
      // Invalidate UI results, not an already issued native write.
      autostartOperation.current = null;
    };
  }, [loadAutostart, native]);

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

  const toggleSilentStart = async (enabled: boolean) => {
    try {
      setLoadingDesktopSettings(true);
      await writeSilentStart(enabled);
      setSilentStart(enabled);
      message(enabled ? t("已开启静默启动") : t("已关闭静默启动"));
    } catch (cause) {
      message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoadingDesktopSettings(false);
    }
  };

  const toggleDockIcon = async (visible: boolean) => {
    try {
      setLoadingDesktopSettings(true);
      await writeDockIconVisibility(visible);
      setDockIconVisible(visible);
      message(visible ? t("已显示 Dock 栏图标") : t("已隐藏 Dock 栏图标"));
    } catch (cause) {
      message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoadingDesktopSettings(false);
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
        disabled={!native || loadingDesktopSettings}
        label={t("静默启动")}
        onChange={(enabled) => void toggleSilentStart(enabled)}
      />
    </div>}
    {dockVisibilitySetting && <div className={styles.row}>
      <div>
        <strong>{t("在 Dock 栏显示")}</strong>
        <small>{t("关闭后隐藏 Dock 栏图标，仍可通过菜单栏图标打开应用。")}</small>
      </div>
      <Switch
        checked={dockIconVisible}
        disabled={loadingDesktopSettings}
        label={t("在 Dock 栏显示")}
        onChange={(visible) => void toggleDockIcon(visible)}
      />
    </div>}
    <div className={styles.row}>
      <div>
        <strong>{t("软件更新")}</strong>
        <small>{availableVersion
          ? t("版本 {version} 可以安装", { version: availableVersion })
          : t("当前版本 {version}", { version })}</small>
      </div>
      {availableVersion
        ? <Button size="small" variant="primary" disabled={installing} onClick={() => void updateNow()}>
            {installing ? t("安装中…") : t("下载并安装")}
            <span className={styles.updateDot} aria-hidden="true" />
          </Button>
        : <Button size="small" disabled={!native || checking} onClick={() => void checkUpdate()}>
            {checking ? t("检查中…") : t("检查更新")}
          </Button>}
    </div>
  </TitledCard>;
}
