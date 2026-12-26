import { isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type CompactionPromptFiles } from "../../shared/api";
import { Button } from "../../shared/ui/Button";
import { Select } from "../../shared/ui/Select";
import { useMessage } from "../../shared/ui/message";
import styles from "./CompactionSettingsCard.module.scss";

export function CompactionPromptFile({ value, disabled, onChange }: {
  value: string;
  disabled: boolean;
  onChange: (name: string) => void;
}) {
  const [catalog, setCatalog] = useState<CompactionPromptFiles | null>(null);
  const [error, setError] = useState(false);
  const [reading, setReading] = useState(false);
  const [opening, setOpening] = useState(false);
  const activeRead = useRef<symbol | null>(null);
  const message = useMessage();
  const refresh = useCallback(async () => {
    const request = Symbol();
    activeRead.current = request;
    setReading(true);
    try {
      const next = await api.compactionPromptFiles();
      if (activeRead.current === request) {
        setCatalog(next);
        setError(false);
      }
    } catch {
      if (activeRead.current === request) setError(true);
    } finally {
      if (activeRead.current === request) {
        activeRead.current = null;
        setReading(false);
      }
    }
  }, []);
  useEffect(() => {
    void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      activeRead.current = null;
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);

  const openFolder = async () => {
    setOpening(true);
    try {
      await api.openCompactionPrompts();
    } catch (cause) {
      message(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setOpening(false);
    }
  };
  const options = [
    { value: "", label: t("内置默认提示词") },
    ...(catalog?.files ?? []).map(name => ({ value: name, label: name })),
  ];
  return <div className={styles.row}>
    <div className={styles.description}>
      <strong>{t("压缩提示词文件")}</strong>
      <small>{t("手动和自动压缩共用。已在模式编辑器中覆盖压缩提示词时，优先使用编辑器内容。")}</small>
      {catalog && <small className={styles.path}>{catalog.directory}</small>}
      {error ? <small role={reading ? "status" : "alert"}>{reading ? t("加载中…") : t("无法刷新文件列表，请检查提示词目录。")}</small>
        : value && catalog && !catalog.files.includes(value) && <small role="status">{t("列表中没有所选文件。文件缺失时会使用内置提示词。")}</small>}
    </div>
    <div className={styles.control}>
      <Select value={value} options={options} ariaLabel={t("压缩提示词文件")} disabled={disabled} onChange={onChange} />
      <div className={styles.fileActions}>
        {error && <Button size="small" disabled={disabled || reading} onClick={() => {
          if (!activeRead.current) void refresh();
        }}>{t("重试")}</Button>}
        {isTauri() && <Button size="small" disabled={disabled || opening} onClick={() => void openFolder()}>{t("打开文件夹")}</Button>}
        <Button size="small" disabled={disabled || !value} onClick={() => onChange("")}>{t("恢复内置提示词")}</Button>
      </div>
    </div>
  </div>;
}
