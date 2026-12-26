import { useLayoutEffect, useRef, type ComponentProps } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { ConfirmDialog } from "./ConfirmDialog";

/** A cached page owns an unconfirmed destructive action for one visit only. */
export function DestructiveConfirm(props: ComponentProps<typeof ConfirmDialog>) {
  const { active } = useKeepAliveContext();
  const { open, busy, onCancel, onConfirm, returnFocus } = props;

  const abandoned = useRef(false);
  useLayoutEffect(() => {
    // Activity disconnects layout effects while hidden. A request can settle
    // without an inactive render, or remain busy until after the user returns.
    if (!open) abandoned.current = false;
    else if (!active) abandoned.current = true;
    return () => { if (active && open) abandoned.current = true; };
  }, [active, open]);

  useLayoutEffect(() => {
    if (open && !busy && abandoned.current) onCancel();
  }, [active, open, busy, onCancel]);

  return <ConfirmDialog
    {...props}
    open={active && open && (!abandoned.current || Boolean(busy))}
    returnFocus={active ? returnFocus : () => null}
    onConfirm={() => { if (active && open && !busy && !abandoned.current) onConfirm(); }}
  />;
}
