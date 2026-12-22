import { FormField, TextInput } from "../../shared/ui/FormControls";
import { Button } from "../../shared/ui/Button";
import { Switch } from "../../shared/ui/Switch";
import { TitledCard } from "../../shared/ui/TitledCard";
import styles from "./SettingsPage.module.scss";

export function ImageGenerationSettingsCard({ keepOriginals, onKeepOriginalsChange, enabled, directory, invalid, saving, loaded, changed, readError, onRetry, onChange, onDirectoryChange, onSave }: {
  keepOriginals: boolean; onKeepOriginalsChange: (value: boolean) => void;
  directory: string; invalid: boolean; onDirectoryChange: (value: string) => void;
  enabled: boolean; saving: boolean; loaded: boolean; changed: boolean;
  readError: string | null; onRetry: () => void;
  onChange: (enabled: boolean) => void; onSave: () => void;
}) {
  return <TitledCard title={t("Cursor 官方生图")} action={<Button size="small" variant="primary"
    disabled={!loaded || saving || invalid || !changed} onClick={onSave}>{saving ? t("保存中…") : t("保存")}</Button>}>
    {readError !== null && <div className={styles.settingRow}>
      <small role="alert">{t("Cursor 官方生图")}: {t("来源不可用")}{readError && <> ({readError})</>}</small>
      <Button size="small" onClick={onRetry}>{t("重试")}</Button>
    </div>}
    <div className={styles.settingRow}>
      <div>
        <strong>{t("在 BYOK 对话中使用官方生图")}</strong>
        <small>{t("默认关闭。需要 Cursor 官方登录及生图权限，使用该账号的官方默认模型，费用按 Cursor 账号规则计算。")}</small>
        <small>{t("批准后，描述和参考图片会发送给 Cursor。设置在下次发起 Agent 请求时生效。")}</small>
      </div>
      <Switch label={t("在 BYOK 对话中使用官方生图")} checked={enabled} disabled={!loaded || saving} onChange={onChange} />
    </div>
    <div className={styles.imageDirectory}>
      <FormField label={t("图片保存目录")}>
        <TextInput
          value={directory}
          disabled={!loaded || saving}
          placeholder="assets"
          spellCheck={false}
          aria-invalid={invalid}
          aria-describedby="image-directory-hint"
          onChange={(event) => onDirectoryChange(event.target.value)}
        />
      </FormField>
      <small id="image-directory-hint" role={invalid ? "alert" : undefined}>
        {invalid
          ? t("请输入有效的工作区相对目录，不能包含空目录名、上级目录或系统保留名称。")
          : t("相对于客户端工作区，例如 design/icons。默认保存在 assets。")}
      </small>
    </div>
    <div className={styles.settingRow}>
      <div>
        <strong>{t("在 BYOK 服务端保留原图")}</strong>
        <small>{t("开启后可在调用详情中浏览同一对话的图片并批量下载。原图占用服务端磁盘，关闭后已有副本仍会保留，清理详细记录可删除副本。")}</small>
      </div>
      <Switch label={t("在 BYOK 服务端保留原图")} checked={keepOriginals} disabled={!loaded || saving} onChange={onKeepOriginalsChange} />
    </div>
  </TitledCard>;
}
