import { useLayoutEffect, useRef, useState } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { api } from "../../shared/api";
import { Button } from "../../shared/ui/Button";
import { Switch } from "../../shared/ui/Switch";
import { TitledCard } from "../../shared/ui/TitledCard";
import { useMessage } from "../../shared/ui/message";
import styles from "./SettingsPage.module.scss";

type ReadState =
  | { status: "loading" }
  | { status: "failed"; detail: string }
  | { status: "ready"; enabled: boolean };

export function ExploreSettingsCard() {
  const { active } = useKeepAliveContext();
  const message = useMessage();
  const [read, setRead] = useState<ReadState>({ status: "loading" });
  const [saving, setSaving] = useState(false);
  const pendingSave = useRef(false);
  const [readAttempt, setReadAttempt] = useState(0);

  useLayoutEffect(() => {
    // This cached page may have been left while another console changed the
    // setting. Confirm it on each activation, unless our write is still pending.
    if (!active || pendingSave.current) return;
    setRead({ status: "loading" });
    let current = true;
    void api.cheaperExplore().then((enabled) => {
      if (current) setRead({ status: "ready", enabled });
    }).catch((cause: unknown) => {
      if (current) setRead({ status: "failed", detail: cause instanceof Error ? cause.message : String(cause) });
    });
    return () => { current = false; };
  }, [active, readAttempt]);

  const save = async (value: boolean) => {
    if (read.status !== "ready" || pendingSave.current) return;
    pendingSave.current = true;
    setSaving(true);
    try {
      setRead({ status: "ready", enabled: await api.setCheaperExplore(value) });
    } catch (cause) {
      message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      pendingSave.current = false;
      setSaving(false);
    }
  };

  return <TitledCard title={t("搜索子代理")}>
    <div className={styles.settingRow}>
      <div>
        <strong>{t("为 Explore 自动选择单价更低的模型")}</strong>
        <small>{t("仅对新建的 Explore 任务生效。Cursor 的明确设置和手动指定的模型优先，普通文件搜索不受影响。")}</small>
        <small>{t("仅比较同一渠道内由 Cursor 提供且设有模型级定价的模型。输入或输出至少一项更低，其余单价均不高于父模型时才切换。")}</small>
      </div>
      {read.status === "ready" ? <Switch label={t("为 Explore 自动选择单价更低的模型")} checked={read.enabled}
        disabled={saving} onChange={(value) => void save(value)} />
        : read.status === "failed" ? <div>
          <small role="alert">{read.detail}</small>
          <Button size="small" onClick={() => { setRead({ status: "loading" }); setReadAttempt((attempt) => attempt + 1); }}>{t("重试")}</Button>
        </div>
        : <small role="status">{t("加载中…")}</small>}
    </div>
  </TitledCard>;
}
