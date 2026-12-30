import { useId, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import type { CursorPromptMode, CursorPromptSettings } from "../../shared/api";
import { Button } from "../../shared/ui/Button";
import { Modal } from "../../shared/ui/Modal";
import { Select } from "../../shared/ui/Select";
import { Switch } from "../../shared/ui/Switch";
import { TitledCard } from "../../shared/ui/TitledCard";
import { useCursorPrompts } from "./useCursorPrompts";
import styles from "./CursorPromptsCard.module.scss";

type PromptOpenFocusSession = {
  opener: HTMLButtonElement | null;
  pending: boolean;
  opened: boolean;
  dispose: () => void;
};

export function CursorPromptsCard() {
  const state = useCursorPrompts();
  const [document, setDocument] = useState<CursorPromptMode | "common">("agent");
  const documentDescriptionId = useId();
  const { view, draft, saving } = state;
  const focusSession = useRef<PromptOpenFocusSession | null>(null);
  const hasDraft = draft !== null;

  useLayoutEffect(() => {
    const session = focusSession.current;
    if (state.active && hasDraft && session) {
      // The real accepted draft now owns its modal; do not observe the
      // modal's initial focus as a surrender of the pending opener.
      session.opened = true;
      session.pending = false;
      session.dispose();
    }
  }, [hasDraft, state.active]);

  useLayoutEffect(() => {
    return () => {
      const session = focusSession.current;
      session?.dispose();
      // Activity can retire this request without delivering its reply.
      // An already opened retained draft keeps its valid logical opener.
      if (!session?.opened) focusSession.current = null;
    };
  }, [state.active]);

  const openPrompt = (event?: MouseEvent<HTMLButtonElement>) => {
    // Mirror the visible open guards; don't replace an earlier pending
    // local focus session with a rapid second invocation.
    if (!state.active || state.loading || hasDraft || focusSession.current?.pending) return;
    focusSession.current?.dispose();
    const source = event?.currentTarget;
    const ownerDocument = source?.ownerDocument;
    const opener = source && source.isConnected && ownerDocument?.activeElement === source ? source : null;
    const session: PromptOpenFocusSession = {
      opener, pending: true, opened: false, dispose: () => {},
    };
    focusSession.current = session;
    if (opener) {
      const doc = opener.ownerDocument;
      const retire = () => {
        session.opener = null;
        session.dispose();
      };
      const onFocus = (focusEvent: FocusEvent) => {
        const target = focusEvent.target;
        // Native disabling may transiently leave focus on BODY; that is
        // not a user move. Any new concrete actual focus retires fallback.
        if (target instanceof HTMLElement && target.isConnected && target === doc.activeElement &&
          target !== opener && target !== doc.body && target !== doc.documentElement) retire();
      };
      const onPointer = (pointerEvent: PointerEvent) => {
        if (pointerEvent.isTrusted &&
          !(pointerEvent.target instanceof Node && opener.contains(pointerEvent.target))) retire();
      };
      const onKey = (keyboardEvent: KeyboardEvent) => {
        if (keyboardEvent.isTrusted && keyboardEvent.key === "Tab" &&
          !keyboardEvent.altKey && !keyboardEvent.ctrlKey && !keyboardEvent.metaKey) retire();
      };
      let listening = true;
      session.dispose = () => {
        if (!listening) return;
        listening = false;
        doc.removeEventListener("focusin", onFocus, true);
        doc.removeEventListener("pointerdown", onPointer, true);
        doc.removeEventListener("keydown", onKey, true);
      };
      doc.addEventListener("focusin", onFocus, true);
      doc.addEventListener("pointerdown", onPointer, true);
      doc.addEventListener("keydown", onKey, true);
    }

    let accepted = false;
    void state.open().then((didOpen) => { accepted = didOpen; }).finally(() => {
      // An accepted read may have scheduled the draft without committing it
      // yet. Keep observing user intent until the accepted draft layout.
      if (accepted || session.opened) return;
      session.pending = false;
      session.dispose();
      if (focusSession.current === session) focusSession.current = null;
    });
  };

  // Undefined (not () => null) lets the existing Modal capture/restore an
  // intentionally moved target. Current callback is evaluated on close, not
  // when this asynchronous GET starts.
  const returnPromptFocus = focusSession.current?.opener ? () => {
    const session = focusSession.current;
    const opener = session?.opener;
    if (!state.active || hasDraft || !session?.opened || !opener || !opener.isConnected ||
      opener.disabled || !opener.getClientRects().length || opener.closest("[hidden],[inert],[aria-hidden=true]")) return null;
    return opener;
  } : undefined;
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
    state.setDraft(current => document === "common" ? { ...current, common_prefix: value }
      : { ...current, modes: { ...current.modes, [document]: value } });
  };
  const restore = () => {
    state.setDraft(current => {
      if (document === "common") return { ...current, common_prefix: "" };
      const modes = { ...current.modes };
      delete modes[document];
      return { ...current, modes };
    });
  };
  return <>
    <TitledCard title={t("Cursor 模式提示词")} action={<Button size="small" disabled={state.loading} onClick={openPrompt}>{state.loading ? t("加载中…") : t("编辑提示词")}</Button>}>
      <div className={styles.summary}>
        <span role="status">{view ? view.settings.enabled ? t("自定义注入已启用") : t("使用默认提示词") : state.loading ? t("加载中…") : t("来源不可用")}</span>
        <small>{t("编辑公共前缀及各模式的完整系统提示词。保存只影响新任务，正在运行的任务保持原有指令。")}</small>
      </div>
    </TitledCard>
    {/* Browser Back can leave a cached Settings page with an existing draft.
        Hide the portal without discarding that draft or interrupting its save. */}
    <Modal open={state.active && draft !== null} title={t("Cursor 模式提示词")} wide fullHeight scrollBody={false} busy={saving}
      returnFocus={returnPromptFocus} onClose={state.close} onSubmit={() => void state.save()} submitDisabled={Boolean(blockers)}
      secondaryAction={<Button disabled={saving} onClick={restore}>{t("恢复当前文档默认值")}</Button>}>
      {draft && <div className={styles.editor}>
        <div className={styles.enable}><strong>{t("启用提示词自定义注入")}</strong><Switch label={t("启用提示词自定义注入")} checked={draft.enabled} disabled={saving} onChange={(enabled) => state.setDraft(current => ({ ...current, enabled }))} /></div>
        <small>{t("关闭时保留草稿。模式文档会完整替换原指令；清空内容也会生效。公共前缀用于对话模式，不用于压缩、审批、标题或 Commit。")}</small>
        {state.saveFailed && <small className={styles.error} role="alert">{t("保存失败")}</small>}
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
