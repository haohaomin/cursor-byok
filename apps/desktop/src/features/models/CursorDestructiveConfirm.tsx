import { useLayoutEffect, useRef, type ComponentProps } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";

/** An abandoned Cursor destructive confirmation must not survive its owning route. */
export function CursorDestructiveConfirm(props: ComponentProps<typeof ConfirmDialog>) {
  const { active } = useKeepAliveContext();
  const { open, busy, onCancel } = props;
  const cancel = useRef(onCancel);
  cancel.current = onCancel;

  useLayoutEffect(() => {
    // Leave a previously confirmed request in flight. If it settles while
    // away, retire its now-unconfirmed UI rather than rearming an old prompt.
    if (!active && open && !busy) cancel.current();
  }, [active, open, busy]);

  return <ConfirmDialog {...props} open={active && open} />;
}
