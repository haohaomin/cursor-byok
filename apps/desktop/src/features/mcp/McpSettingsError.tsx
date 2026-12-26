import { staleSettingsError } from "./useMcpGateway";
import styles from "./McpGateway.module.scss";

export function McpSettingsError({ error, retry }: { error: string; retry?: string }) {
  if (!error) return null;
  const stale = error === staleSettingsError;
  return <>
    <p className={styles.error} role="alert">{stale ? t("MCP 配置已变更，请刷新后再试。") : error}</p>
    {stale && retry && <p className={styles.hint}>{t("取消")} → {t("刷新")} → {retry}</p>}
  </>;
}
