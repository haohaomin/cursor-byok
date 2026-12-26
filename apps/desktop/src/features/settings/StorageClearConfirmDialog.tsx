import { useLayoutEffect, type ComponentProps } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";

// Unlike an ordinary editor, an unconfirmed destructive action must not be
// restored merely by returning to a cached page through browser history.
export function StorageClearConfirmDialog({ open, busy, onCancel, onConfirm, ...props }: ComponentProps<typeof ConfirmDialog>) {
  const { active } = useKeepAliveContext();
  useLayoutEffect(() => {
    // An already-confirmed request remains in flight. If it fails while the
    // page is inactive, retiring this confirmation requires an explicit reopen.
    if (!active && open && !busy) onCancel();
  }, [active, busy, open, onCancel]);
  return <ConfirmDialog
    {...props}
    open={active && open}
    busy={busy}
    onCancel={onCancel}
    onConfirm={() => { if (active) onConfirm(); }}
  />;
}
