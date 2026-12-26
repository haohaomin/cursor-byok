import { useLayoutEffect, useRef, type ComponentProps } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";

/** Destructive confirmation belongs to the plugin page that opened it. */
export function PluginDestructiveConfirm(props: ComponentProps<typeof ConfirmDialog>) {
  const { active } = useKeepAliveContext();
  const { open, busy, onCancel } = props;
  const cancel = useRef(onCancel);
  cancel.current = onCancel;

  useLayoutEffect(() => {
    // Do not cancel an already-submitted operation or reset its busy lock.
    // An unsubmitted or settled confirmation must not be revived on return.
    if (!active && open && !busy) cancel.current();
  }, [active, open, busy]);

  return <ConfirmDialog {...props}
    open={active && open}
    returnFocus={active ? props.returnFocus : () => null}
    onConfirm={() => {
      if (active && open && !busy) props.onConfirm();
    }}
  />;
}
