import { useId, useState } from "react";
import type { CursorPromptMode, CursorPromptSettings } from "../../shared/api";
import { Button } from "../../shared/ui/Button";
import { Modal } from "../../shared/ui/Modal";
import { Select } from "../../shared/ui/Select";
import { Switch } from "../../shared/ui/Switch";
import { TitledCard } from "../../shared/ui/TitledCard";
import { useCursorPrompts } from "./useCursorPrompts";
import styles from "./CursorPromptsCard.module.scss";

export function CursorPromptsCard() {
  const state = useCursorPrompts();
  const [document, setDocument] = useState<CursorPromptMode | "common">("agent");
  const documentDescriptionId = useId();
  const { view, draft, saving } = state;
  const text = document === "common" ? draft?.common_prefix ?? "" : draft?.modes[document] ?? view?.defaults[document] ?? "";
  const bytes = new TextEncoder().encode(text).length;
  const limit = view?.max_document_bytes ?? 65_536;
  const blockers = oversizedPromptDocuments(draft, limit);
  const options = [
    { value: "common", label: t("公共前缀") },
    ...Object.keys(view?.defaults ?? {}).map((mode) => ({ value: mode, label: `${mode}/prompt.md` })),
  ];
  const documentLabel = options.find(option => option.value === document)?.label ?? document;
  const changeText = (value: string) => {
    if (!draft) return;
    state.setDraft(document === "common" ? { ...draft, common_prefix: value } : { ...draft, modes: { ...draft.modes, [document]: value } });
  };
  const restore = () => {
    if (!draft) return;
    const modes = { ...draft.modes };
    if (document !== "common") delete modes[document];
    state.setDraft(document === "common" ? { ...draft, common_prefix: "" } : { ...draft, modes });
  };
  return <>
    <TitledCard title={t("Cursor 模式提示词")} action={<Button size="small" disabled={state.loading} onClick={() => void state.open()}>{state.loading ? t("加载中…") : t("编辑提示词")}</Button>}>
      <div className={styles.summary}>
        <span role="status">{view ? view.settings.enabled ? t("自定义注入已启用") : t("使用默认提示词") : state.loading ? t("加载中…") : t("来源不可用")}</span>
        <small>{t("编辑公共前缀及各模式的完整系统提示词。保存只影响新任务，正在运行的任务保持原有指令。")}</small>
      </div>
    </TitledCard>
    {/* Browser Back can leave a cached Settings page with an existing draft.
        Hide the portal without discarding that draft or interrupting its save. */}
    <Modal open={state.active && draft !== null} title={t("Cursor 模式提示词")} wide fullHeight scrollBody={false} busy={saving}
      onClose={state.close} onSubmit={() => void state.save()} submitDisabled={Boolean(blockers)}
      secondaryAction={<Button disabled={saving} onClick={restore}>{t("恢复当前文档默认值")}</Button>}>
      {draft && <div className={styles.editor}>
        <div className={styles.enable}><strong>{t("启用提示词自定义注入")}</strong><Switch label={t("启用提示词自定义注入")} checked={draft.enabled} disabled={saving} onChange={(enabled) => state.setDraft({ ...draft, enabled })} /></div>
        <small>{t("关闭时保留草稿。模式文档会完整替换原指令；清空内容也会生效。公共前缀用于对话模式，不用于压缩、审批、标题或 Commit。")}</small>
        <div className={styles.toolbar}>
          <Select ariaLabel={t("提示词文档")} value={document} options={options} describeSelectedValue disabled={saving} onChange={(value) => setDocument(value as typeof document)} />
          <span>{document === "common" || Object.hasOwn(draft.modes, document) ? t("自定义内容") : t("默认模板")}</span>
        </div>
        <span id={documentDescriptionId} hidden>{documentLabel}</span>
        <textarea className={styles.textarea} aria-label={t("模式提示词内容")} aria-describedby={documentDescriptionId} spellCheck={false} value={text} disabled={saving} onChange={(event) => changeText(event.target.value)} />
        <div className={styles.details}>
          <small>{document === "compaction" ? t("未覆盖压缩模式时，继续使用压缩提示词文件或默认配置。此处展示内置模板。") : t("可使用 {placeholder} 插入模型显示名称。工具权限与每轮上下文保持原有规则。", { placeholder: "{{FAKE_MODEL_NAME}}" })}</small>
          <span className={bytes > limit ? styles.error : undefined}>{t("{bytes} / {limit} UTF-8 字节", { bytes, limit })}</span>
        </div>
        {blockers && <small className={styles.error} role="alert">{t("提示词文档不能超过 {limit} UTF-8 字节", { limit })}{" "}
          {blockers.map(id => options.find(option => option.value === id)?.label ?? `${id}/prompt.md`).join(" · ")}
        </small>}
      </div>}
    </Modal>
  </>;
}

function oversizedPromptDocuments(draft: CursorPromptSettings | null, limit: number) {
  if (!draft) return null;
  const encoder = new TextEncoder();
  const blockers = Object.entries(draft.modes)
    .filter(([, text]) => encoder.encode(text).length > limit)
    .map(([id]) => id);
  if (encoder.encode(draft.common_prefix).length > limit) blockers.unshift("common");
  return blockers.length ? blockers : null;
}
