import { useId, type ReactNode } from "react";
import { Modal } from "./Modal";

export function ConfirmDialog({ id, open, title, children, busy, wide, confirmDisabled, returnFocus, confirmHref, cancelLabel = t("取消"), confirmLabel = t("确认"), onCancel, onConfirm }: {
  id?: string;
  open: boolean;
  title: string;
  children: ReactNode;
  busy?: boolean;
  wide?: boolean;
  returnFocus?: () => HTMLElement | null;
  cancelLabel?: string;
  confirmLabel?: string;
  confirmDisabled?: boolean;
  confirmHref?: `https://${string}`;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const contentId = useId();
  return <Modal
    id={id}
    open={open}
    title={title}
    busy={busy}
    wide={wide}
    role="alertdialog"
    ariaDescribedBy={contentId}
    initialFocus="submit"
    returnFocus={returnFocus}
    closeLabel={cancelLabel}
    submitLabel={confirmLabel}
    submitDisabled={confirmDisabled}
    submitHref={confirmHref}
    onClose={onCancel}
    onSubmit={onConfirm}
    onSubmitKeyDown={(event) => {
      // Holding Enter to open the dialog must not also confirm it.
      if (event.key === "Enter" && event.repeat) event.preventDefault();
    }}
  >
    <div id={contentId}>{children}</div>
  </Modal>;
}
