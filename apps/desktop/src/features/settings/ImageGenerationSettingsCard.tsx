import { Button } from "../../shared/ui/Button";
import { Switch } from "../../shared/ui/Switch";
import { TitledCard } from "../../shared/ui/TitledCard";
import styles from "./SettingsPage.module.scss";

export function ImageGenerationSettingsCard({ enabled, saving, loaded, changed, onChange, onSave }: {
  enabled: boolean; saving: boolean; loaded: boolean; changed: boolean;
  onChange: (enabled: boolean) => void; onSave: () => void;
}) {
  return <TitledCard title={t("Cursor 官方生图")} action={<Button size="small" variant="primary"
    disabled={!loaded || saving || !changed} onClick={onSave}>{saving ? t("保存中…") : t("保存")}</Button>}>
    <div className={styles.settingRow}>
      <div>
        <strong>{t("在 BYOK 对话中使用官方生图")}</strong>
        <small>{t("默认关闭。需要 Cursor 官方登录及生图权限，使用该账号的官方默认模型，费用按 Cursor 账号规则计算。")}</small>
        <small>{t("审批后，描述和参考图片会发送给 Cursor；生成的图片由 Cursor 保存到当前工作区的 assets 目录。设置在下次发起 Agent 请求时生效。")}</small>
      </div>
      <Switch label={t("在 BYOK 对话中使用官方生图")} checked={enabled} disabled={!loaded || saving} onChange={onChange} />
    </div>
  </TitledCard>;
}
