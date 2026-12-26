import type { RefObject } from "react";

/** Return focus to an open popup only when a focused virtual row actually leaves the DOM. */
export function restoreFocusOnRemoval(row: HTMLElement, owner: RefObject<HTMLElement | null>) {
  const popup = owner.current;
  if (!popup || !row.contains(document.activeElement)) return;
  queueMicrotask(() => {
    if (!row.isConnected && popup.isConnected && popup === owner.current && document.activeElement === document.body) {
      popup.focus({ preventScroll: true });
    }
  });
}
