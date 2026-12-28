import { useId, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import type { AliasInput, AliasSource } from "../../shared/api";
import { FormField, TextInput } from "../../shared/ui/FormControls";
import { ModelSelect, type ModelSelectOption } from "../../shared/ui/ModelSelect";
import { Modal } from "../../shared/ui/Modal";
import { Switch } from "../../shared/ui/Switch";
import { Button } from "../../shared/ui/Button";
import { VirtualList } from "../../shared/virtual/VirtualList";
import { useAliasSourceOptions } from "./useAliasSourceOptions";
import styles from "./Aliases.module.scss";

export const sourceId = (source: AliasSource): string | null => source.type === "api" ? source.model_hash : source.model_id;

export function AliasEditor({ initial, options, busy, error, onSave, onClose }: {
  initial: AliasInput; options: ModelSelectOption[]; busy: boolean; error: string | null;
  onSave: (input: AliasInput) => void; onClose: () => void;
}) {
  const { active } = useKeepAliveContext();
  const [draft, setDraft] = useState(initial);
  const nameErrorId = useId();
  const nameLength = Array.from(draft.display_name.trim()).length;
  const nameTooLong = nameLength > 128;
  const nameValid = nameLength > 0 && !nameTooLong;
  const [dragging, setDragging] = useState<number | null>(null);
  const pendingMoveFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const row = pendingMoveFocus.current;
    pendingMoveFocus.current = null;
    if (row?.isConnected) row.querySelector<HTMLButtonElement>("button[data-priority-move]:enabled")?.focus();
  }, [draft.targets]);
  const key = (target: AliasInput["targets"][number]) => target.id || sourceId(target.source)!;
  const { selected, allOptions, byValue } = useAliasSourceOptions(options, draft.targets, sourceId);
  const move = (from: number, to: number) => {
    if (to < 0 || to >= draft.targets.length || from === to) return;
    const targets = [...draft.targets]; const [target] = targets.splice(from, 1); targets.splice(to, 0, target);
    setDraft({ ...draft, targets });
  };
  const moveFromButton = (index: number, step: number, event: MouseEvent<HTMLButtonElement>) => {
    const to = index + step;
    // At the end the activated button becomes disabled. Return keyboard focus
    // to the same target's remaining move action after React updates the row.
    if (event.detail === 0 && event.currentTarget === document.activeElement && (to === 0 || to === draft.targets.length - 1)) {
      pendingMoveFocus.current = event.currentTarget.parentElement;
    }
    move(index, to);
  };
  const select = (values: string[]) => {
    const targets = draft.targets.filter((_, index) => values.includes(selected[index]));
    for (const value of values.filter((value) => !selected.includes(value))) {
      targets.push({ source: value.startsWith("plugin:") ? { type: "plugin", model_id: value } : { type: "api", model_hash: value }, enabled: true });
    }
    setDraft({ ...draft, targets });
  };
  // Keep the cached draft, but never portal its controls into another page.
  return <Modal open={active} title={t("编辑模型组")} busy={busy} onClose={onClose} onSubmit={() => { if (active && nameValid) onSave(draft); }} submitDisabled={!nameValid} wide scrollBody={false}>
    <div className={styles.editor}>
      {error && <p role="alert">{error}</p>}
      <div className={styles.fields}><div className={styles.nameField}><FormField label={t("模型组名称")}><TextInput value={draft.display_name} disabled={busy} aria-invalid={nameTooLong || undefined} aria-describedby={nameTooLong ? nameErrorId : undefined} onChange={(event) => setDraft({ ...draft, display_name: event.target.value })} /></FormField>
      {nameTooLong && <small id={nameErrorId} className={styles.nameError} role="alert">{t("模型组名称最多包含 128 个字符。")}</small>}</div>
      <FormField label={t("说明")}><TextInput value={draft.description} disabled={busy} onChange={(event) => setDraft({ ...draft, description: event.target.value })} /></FormField></div>
      <div className={styles.row}><span>{t("启用模型组")}</span><Switch label={t("启用模型组")} checked={draft.enabled} disabled={busy} onChange={(enabled) => setDraft({ ...draft, enabled })} /></div>
      <div className={styles.row}><span>{t("保留会话成功目标")}</span><Switch label={t("保留会话成功目标")} checked={draft.sticky} disabled={busy} onChange={(sticky) => setDraft({ ...draft, sticky })} /></div>
      <div className={styles.row}><span>{t("新一轮优先尝试首选目标")}</span><Switch label={t("新一轮优先尝试首选目标")} checked={draft.return_mode === "immediate"} disabled={busy} onChange={(immediate) => setDraft({ ...draft, return_mode: immediate ? "immediate" : "new_sessions" })} /></div>
      <ModelSelect label={t("选择模型")} emptyLabel={t("未选择模型")} mode="multiple" options={allOptions} value={selected} onChange={select} disabled={busy} />
      <small>{t("从上到下依次尝试；拖动或使用箭头调整优先级。")}</small>
      <VirtualList className={styles.targets} items={draft.targets} itemKey={key} estimatedItemHeight={50} empty={<p>{t("请选择至少一个目标；空组将停用。")}</p>}>
        {(target, index) => <div className={styles.target} draggable={!busy} onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", key(target)); setDragging(index); }} onDragEnd={() => setDragging(null)} onDragOver={(event) => { if (dragging !== null) event.preventDefault(); }} onDrop={(event) => { event.preventDefault(); if (dragging !== null && !busy) move(dragging, index); setDragging(null); }}>
          <span className={styles.name}>{index + 1}. {byValue.get(selected[index])?.label}</span>
          <Switch label={t("启用目标")} checked={target.enabled} disabled={busy} onChange={(enabled) => setDraft({ ...draft, targets: draft.targets.map((item, i) => i === index ? { ...item, enabled } : item) })} />
          <Button size="small" disabled={busy || index === 0} data-priority-move aria-label={t("上移")} onClick={(event) => moveFromButton(index, -1, event)}>↑</Button>
          <Button size="small" disabled={busy || index === draft.targets.length - 1} data-priority-move aria-label={t("下移")} onClick={(event) => moveFromButton(index, 1, event)}>↓</Button>
        </div>}
      </VirtualList>
    </div>
  </Modal>;
}
