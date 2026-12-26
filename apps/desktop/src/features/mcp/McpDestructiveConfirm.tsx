import { useLayoutEffect, useRef, type ComponentProps } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";

/** A cached gateway page cannot own a destructive confirmation over another route. */
export function McpDestructiveConfirm(props: ComponentProps<typeof ConfirmDialog>) {
  const { active } = useKeepAliveContext();
  const { open, busy, onCancel } = props;
  const cancel = useRef(onCancel);
  cancel.current = onCancel;

  const opened = useRef(open);
  const abandoned = useRef(false);

  useLayoutEffect(() => {
    opened.current = open;
    if (!open) abandoned.current = false;
    else if (!active) abandoned.current = true;
    // A submitted operation remains in flight. Once it fails after leaving,
    // require an explicit fresh review rather than rearm the old confirmation.
    if (open && !busy && abandoned.current) cancel.current();
  }, [active, open, busy]);
  useLayoutEffect(() => {
    if (!active) return;
    // A hidden React Activity can disconnect layout effects before the
    // operation settles. Remember the departure in the active cleanup too.
    return () => { if (opened.current) abandoned.current = true; };
  }, [active]);

  return <ConfirmDialog {...props}
    open={active && open}
    onConfirm={() => {
      if (active && open && !busy && !abandoned.current) props.onConfirm();
    }}
  />;
}
