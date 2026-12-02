import { useI18n } from "../../i18n/store";
import styles from "./PluginResourcePanels.module.scss";

/** Show the last reported deadline without inferring fresh quota from the clock. */
export function ResourceTime({ value, kind }: { value?: number | null; kind: "reset" | "cooling" | "expiry" }) {
  const { locale } = useI18n();
  const date = typeof value === "number" && Number.isFinite(value) ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) {
    return <span className={styles.resourceTime}>
      {kind === "reset" ? t("重置时间未知") : kind === "cooling" ? t("冷却截止时间未知") : t("到期时间未知")}
    </span>;
  }
  const time = date.toLocaleString(locale);
  return <span className={styles.resourceTime}>
    <time dateTime={date.toISOString()}>
      {kind === "reset" ? t("重置时间：{time}", { time }) : kind === "cooling" ? t("冷却截止：{time}", { time }) : t("已知最近到期：{time}", { time })}
    </time>
  </span>;
}
