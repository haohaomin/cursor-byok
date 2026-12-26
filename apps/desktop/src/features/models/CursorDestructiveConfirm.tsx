import { useLayoutEffect, useRef, type ComponentProps } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";

/** An abandoned Cursor destructive confirmation must not survive its owning route. */
export function CursorDestructiveConfirm(props: ComponentProps<typeof ConfirmDialog>) {
  const { active } = useKeepAliveContext();
  const { open, busy, onCancel, onConfirm } = props;
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  const opened = useRef(open);
  const abandoned = useRef(false);

  useLayoutEffect(() => {
    opened.current = open;
    if (!open) abandoned.current = false;
    else if (!active) abandoned.current = true;
    // Keep an already-confirmed request running. After departure, a failure
    // must require a fresh review even if it arrives after the next visit.
    if (open && !busy && abandoned.current) cancel.current();
  }, [active, open, busy]);

  useLayoutEffect(() => {
    if (!active) return;
    // React Activity disconnects effects while hidden. Remember retirement
    // in cleanup as well as the inactive render, so a hidden busy=false
    // update cannot rearm a confirmation on activation.
    return () => { if (opened.current) abandoned.current = true; };
  }, [active]);

  return <ConfirmDialog
    {...props}
    open={active && open}
    onConfirm={() => { if (active && !abandoned.current) onConfirm(); }}
  />;
}
