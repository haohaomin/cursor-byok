import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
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
  const [opening, setOpening] = useState(false);
  const message = useMessage();
  useEffect(() => {
    let revision = 0;
    const refresh = async () => {
      const current = ++revision;
      try {
        const next = await api.compactionPromptFiles();
        if (current === revision) {
          setCatalog(next);
          setError(false);
        }
      } catch {
        if (current === revision) setError(true);
      }
    };
    void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      revision++;
      window.removeEventListener("focus", refresh);
    };
  }, []);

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
      {error ? <small role="alert">{t("无法刷新文件列表，请检查提示词目录。")}</small>
        : value && catalog && !catalog.files.includes(value) && <small role="status">{t("列表中没有所选文件。文件缺失时会使用内置提示词。")}</small>}
    </div>
    <div className={styles.control}>
      <Select value={value} options={options} ariaLabel={t("压缩提示词文件")} disabled={disabled} onChange={onChange} />
      <div className={styles.fileActions}>
        {isTauri() && <Button size="small" disabled={disabled || opening} onClick={() => void openFolder()}>{t("打开文件夹")}</Button>}
        <Button size="small" disabled={disabled || !value} onClick={() => onChange("")}>{t("恢复内置提示词")}</Button>
      </div>
    </div>
  </div>;
}
