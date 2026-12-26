import type { ComponentProps } from "react";
import { useKeepAliveContext } from "keepalive-for-react";
import { Modal } from "../../shared/ui/Modal";

/** Nested plugin dialogs are body portals; their owning view is kept alive. */
export function PluginNestedModal(props: ComponentProps<typeof Modal>) {
  const { active } = useKeepAliveContext();
  // Model choices and resource results live in the owning components, above
  // this wrapper. Hide only the inactive portal, not their drafts or requests.
  return <Modal {...props}
    open={active && props.open}
    returnFocus={active ? props.returnFocus : () => null}
  />;
}
