import { useLayoutEffect, useRef, type ComponentProps } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";

/** Destructive confirmation belongs to the plugin page that opened it. */
export function PluginDestructiveConfirm(props: ComponentProps<typeof ConfirmDialog>) {
  const { active } = useKeepAliveContext();
  const { open, busy, onCancel } = props;
  const cancel = useRef(onCancel);
  const opened = useRef(false);
  const abandoned = useRef(false);
  cancel.current = onCancel;

  useLayoutEffect(() => {
    opened.current = open;
    if (!open) {
      abandoned.current = false;
      return;
    }
    if (!active) abandoned.current = true;
    // Do not cancel an already-submitted operation or reset its busy lock.
    // After leaving the visit, even a failure consumed while fully hidden
    // must require a fresh confirmation; a never-abandoned failure can retry.
    if (abandoned.current && !busy) cancel.current();
  }, [active, open, busy]);

  useLayoutEffect(() => {
    if (!active) return;
    return () => {
      // React Activity stops layout effects while a cached page is hidden.
      // Its cleanup is the last committed boundary before that suspension.
      if (opened.current) abandoned.current = true;
    };
  }, [active]);

  return <ConfirmDialog {...props}
    open={active && open && (!abandoned.current || Boolean(busy))}
    returnFocus={active ? props.returnFocus : () => null}
    onConfirm={() => {
      if (active && open && !busy && !abandoned.current) props.onConfirm();
    }}
  />;
}
