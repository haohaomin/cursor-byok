import { useLayoutEffect, useRef, type ComponentProps } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";

/** A cached gateway page cannot own a destructive confirmation over another route. */
export function McpDestructiveConfirm(props: ComponentProps<typeof ConfirmDialog>) {
  const { active } = useKeepAliveContext();
  const { open, busy, onCancel } = props;
  const cancel = useRef(onCancel);
  cancel.current = onCancel;

  useLayoutEffect(() => {
    // An operation that the user already confirmed is not canceled in flight.
    // Retire an abandoned confirmation once it is no longer busy.
    if (!active && open && !busy) cancel.current();
  }, [active, open, busy]);

  return <ConfirmDialog {...props} open={active && open} />;
}
