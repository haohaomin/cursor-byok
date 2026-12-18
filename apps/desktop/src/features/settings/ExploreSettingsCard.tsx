import { useEffect, useState } from "react";
import { api } from "../../shared/api";
import { Switch } from "../../shared/ui/Switch";
import { TitledCard } from "../../shared/ui/TitledCard";
import { useMessage } from "../../shared/ui/message";
import styles from "./SettingsPage.module.scss";

export function ExploreSettingsCard() {
  const message = useMessage();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true;
    void api.cheaperExplore().then((value) => {
      if (active) setEnabled(value);
    }).catch((cause: unknown) => {
      if (active) message(cause instanceof Error ? cause.message : String(cause));
    });
    return () => { active = false; };
  }, [message]);

  const save = async (value: boolean) => {
    setSaving(true);
    try {
      setEnabled(await api.setCheaperExplore(value));
    } catch (cause) {
      message(cause instanceof Error ? cause.message : String(cause));
    } finally {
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
      <Switch label={t("为 Explore 自动选择单价更低的模型")} checked={enabled === true}
        disabled={enabled === null || saving} onChange={(value) => void save(value)} />
    </div>
  </TitledCard>;
}
