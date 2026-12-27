import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEventHandler, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useKeepAliveContext } from "keepalive-for-react";
import { ScrollableContent } from "../virtual/ScrollableContent";
import controls from "./Controls.module.scss";
import styles from "./Modal.module.scss";
import { registerModalLayer, topDialog } from "./modalIsolation";

type ModalProps = {
  id?: string;
  open: boolean;
  unmountOnHide?: boolean;
  title: string;
  children: ReactNode;
  banner?: ReactNode;
  busy?: boolean;
  wide?: boolean;
  compact?: boolean;
  fullHeight?: boolean;
  scrollBody?: boolean;
  role?: "dialog" | "alertdialog";
  ariaDescribedBy?: string;
  initialFocus?: "first" | "submit";
  returnFocus?: () => HTMLElement | null;
  onClose: () => void;
  onSubmit?: () => void;
  onSubmitKeyDown?: KeyboardEventHandler<HTMLButtonElement | HTMLAnchorElement>;
  secondaryAction?: ReactNode;
  closeLabel?: string;
  submitLabel?: string;
  submitHref?: `https://${string}`;
  submitDisabled?: boolean;
};

const focusableSelector = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function focusableElements(root: HTMLElement) {
  return [...root.querySelectorAll<HTMLElement>(focusableSelector)]
    .filter((element) => element.getClientRects().length > 0);
}

export function Modal({ id, open, unmountOnHide, title, children, banner, busy, wide, compact, fullHeight, scrollBody = true, role = "dialog", ariaDescribedBy, initialFocus = "first", returnFocus, onClose, onSubmit, onSubmitKeyDown, secondaryAction, closeLabel = t("取消"), submitLabel = t("保存"), submitHref, submitDisabled = false }: ModalProps) {
  // Body portals outlive the route during Activity's hide transition. Hide
  // the mask immediately, keeping the mounted form and any pending requests.
  const { active, _cacheKey } = useKeepAliveContext();
  const routeActive = !_cacheKey || active;
  const visible = open && routeActive;
  const dialog = useRef<HTMLDivElement>(null);
  const submitControl = useRef<HTMLButtonElement | HTMLAnchorElement>(null);
  const rememberSubmit = (node: HTMLButtonElement | HTMLAnchorElement | null) => { submitControl.current = node; };
  const closeRef = useRef(onClose);
  const busyRef = useRef(Boolean(busy));
  const returnFocusRef = useRef(returnFocus);
  const titleId = useId();
  const openingFocus = useRef<HTMLElement | null | undefined>(undefined);
  closeRef.current = onClose;
  busyRef.current = Boolean(busy);
  returnFocusRef.current = routeActive ? returnFocus : () => null;
  useLayoutEffect(() => {
    if (!open) {
      openingFocus.current = undefined;
      return;
    }
    if (!visible || !dialog.current) return;
    // Capture the opener before the new layer makes its containing dialog inert.
    // Route suspension does not end the logical open session; on re-entry the
    // active element can belong to the intervening page instead of the opener.
    if (openingFocus.current === undefined) {
      openingFocus.current = document.activeElement as HTMLElement | null;
    }
    return registerModalLayer(dialog.current);
  }, [open, visible]);
  useEffect(() => {
    if (!visible) return;
    const previous = openingFocus.current;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || dialog.current !== topDialog()) return;
      if (event.key === "Escape" && !busyRef.current && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab" || event.defaultPrevented || !dialog.current) return;
      const focusable = focusableElements(dialog.current);
      if (!focusable.length) {
        event.preventDefault();
        dialog.current.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable.at(-1)!;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialog.current.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !dialog.current.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      const target = returnFocusRef.current ? returnFocusRef.current() : previous;
      const top = topDialog();
      if (target && document.contains(target) && (!top || top.contains(target))) target.focus();
    };
  }, [visible]);
  useEffect(() => {
    if (!visible) return;
    const focusFrame = requestAnimationFrame(() => {
      const currentDialog = dialog.current;
      if (!currentDialog || currentDialog !== topDialog()) return;
      const active = document.activeElement;
      if (active !== currentDialog && currentDialog.contains(active) && !active?.matches(":disabled")) return;
      const target = initialFocus === "submit" && !submitControl.current?.matches(":disabled")
        ? submitControl.current
        : focusableElements(currentDialog)[0];
      (target ?? currentDialog).focus();
    });
    return () => cancelAnimationFrame(focusFrame);
  }, [busy, initialFocus, visible]);
  // Controlled drafts can remove their portal and all inputs off-route.
  if (!open || (unmountOnHide && !visible)) return null;
  const submit = visible && !busy && !submitDisabled ? onSubmit : undefined;
  return createPortal(<div className={styles.mask} hidden={!visible}>
    <div className={styles.dragLayer} data-tauri-drag-region aria-hidden="true" />
    <div id={id} ref={dialog} className={[styles.dialog, wide && styles.wide, compact && styles.compact, fullHeight && styles.fullHeight].filter(Boolean).join(" ")} role={role} aria-modal="true" aria-labelledby={titleId} aria-describedby={ariaDescribedBy} tabIndex={-1}>
      <header id={titleId}>{title}</header>
      {banner && <div className={styles.banner}>{banner}</div>}
      {scrollBody
        ? <ScrollableContent alwaysShowVertical className={styles.body} contentClassName={styles.bodyContent}>{children}</ScrollableContent>
        : <div className={styles.fixedBody}>{children}</div>}
      <footer>
        <button type="button" className={controls.primary} disabled={busy} onClick={onClose}>{closeLabel}</button>
        {secondaryAction}
        {onSubmit && (submitHref && !busy && !submitDisabled
          ? <a ref={rememberSubmit} className={controls.primary} href={submitHref} target="_blank" rel="noopener noreferrer" onClick={submit} onKeyDown={onSubmitKeyDown}>{submitLabel}</a>
          : <button ref={rememberSubmit} type="button" className={controls.primary} disabled={busy || submitDisabled} onClick={submit} onKeyDown={onSubmitKeyDown}>{busy ? t("处理中…") : submitLabel}</button>)}
      </footer>
    </div>
  </div>, document.body);
}
