import { useLayoutEffect, useRef, type ComponentProps } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";

// Unlike an ordinary editor, an unconfirmed destructive action must not be
// restored merely by returning to a cached page through browser history.
export function StorageClearConfirmDialog({ open, busy, onCancel, onConfirm, ...props }: ComponentProps<typeof ConfirmDialog>) {
  const { active } = useKeepAliveContext();
  const opened = useRef(open);
  const abandoned = useRef(false);
  useLayoutEffect(() => {
    opened.current = open;
    if (!open) abandoned.current = false;
    else if (!active) abandoned.current = true;
    // Let a previously confirmed request finish. If it fails, even just
    // after returning, require a fresh review of the destructive action.
    if (open && !busy && abandoned.current) onCancel();
  }, [active, busy, open, onCancel]);
  useLayoutEffect(() => {
    if (!active) return;
    // React Activity disconnects effects while a cached page is hidden. It
    // may never run a busy=false effect there, so remember the departure
    // when the active effect is torn down, not only on an inactive render.
    return () => { if (opened.current) abandoned.current = true; };
  }, [active]);
  return <ConfirmDialog
    {...props}
    open={active && open}
    busy={busy}
    onCancel={onCancel}
    onConfirm={() => { if (active && !abandoned.current) onConfirm(); }}
  />;
}
