import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, useState } from "react";
import { Icon } from "../shared/ui/Icon";
import { useMessage } from "../shared/ui/message";
import {
  windowCloseIcon,
  windowMaximizeIcon,
  windowMinimizeIcon,
  windowRestoreIcon,
} from "../shared/ui/icons";
import styles from "./WindowControls.module.scss";

export function WindowControls() {
  const [maximized, setMaximized] = useState(false);
  const [maximizing, setMaximizing] = useState(false);
  const maximizePending = useRef(false);
  const message = useMessage();
  const readMaximized = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    const appWindow = getCurrentWindow();
    let disposed = false;
    let unlisten: (() => void) | undefined;

    let latestRead = 0;
    const updateMaximized = async () => {
      if (disposed) return;
      const read = ++latestRead;
      try {
        const next = await appWindow.isMaximized();
        if (!disposed && read === latestRead) setMaximized(next);
      } catch {
        // Keep the last known state; a later resize can retry the read.
      }
    };

    readMaximized.current = updateMaximized;

    const trackMaximized = async () => {
      try {
        const stop = await appWindow.onResized(() => void updateMaximized());
        if (disposed) {
          stop();
          return;
        }
        unlisten = stop;
      } catch {
        // Still ask for the current state if resize events are unavailable.
      }
      await updateMaximized();
    };
    void trackMaximized();

    return () => {
      disposed = true;
      readMaximized.current = null;
      unlisten?.();
    };
  }, []);

  const appWindow = getCurrentWindow();
  const toggleMaximized = async () => {
    if (maximizePending.current) return;
    maximizePending.current = true;
    setMaximizing(true);
    const read = readMaximized.current;
    try {
      await appWindow.toggleMaximize();
      await read?.();
    } finally {
      maximizePending.current = false;
      setMaximizing(false);
    }
  };
  const runWindowAction = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (cause) {
      message(cause instanceof Error ? cause.message : String(cause));
    }
  };
  const maximizeLabel = maximized ? t("还原窗口") : t("最大化窗口");

  return <div className={styles.root}>
    <button
      type="button"
      className={styles.button}
      aria-label={t("最小化窗口")}
      title={t("最小化窗口")}
      onClick={() => void runWindowAction(() => appWindow.minimize())}
    >
      <Icon icon={windowMinimizeIcon} size="1.1em" />
    </button>
    <button
      type="button"
      className={styles.button}
      aria-label={maximizeLabel}
      aria-disabled={maximizing || undefined}
      aria-busy={maximizing || undefined}
      title={maximizeLabel}
      onClick={() => void runWindowAction(toggleMaximized)}
    >
      <Icon icon={maximized ? windowRestoreIcon : windowMaximizeIcon} size="1.1em" />
    </button>
    <button
      type="button"
      className={[styles.button, styles.close].join(" ")}
      aria-label={t("关闭窗口")}
      title={t("关闭窗口")}
      onClick={() => void runWindowAction(() => appWindow.close())}
    >
      <Icon icon={windowCloseIcon} size="1.1em" />
    </button>
  </div>;
}
