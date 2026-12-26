import { useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { useKeepAliveContext } from "keepalive-for-react";
import { Modal } from "../../../shared/ui/Modal";
import { ChannelEditor, type ChannelDraft } from "./ChannelEditor";

export function ChannelEditorDialog({ id, draft, busy, onChange, onClose, onSubmit }: {
  id?: string;
  draft: ChannelDraft;
  busy: boolean;
  onChange: (draft: ChannelDraft) => void;
  onClose: () => void;
  onSubmit: () => void;
}) {
  const { active } = useKeepAliveContext();
  // One host for the whole draft session. Detach it from the document on
  // route exit instead of destroying the editor (including Monaco's undo
  // history). Closing or saving the actual session still unmounts it.
  const [host] = useState(() => document.createElement("div"));
  const attachHost = useCallback((parent: HTMLDivElement | null) => {
    if (parent) parent.appendChild(host);
    else host.remove();
  }, [host]);

  return <>
    {createPortal(<ChannelEditor value={draft} onChange={onChange} />, host)}
    <Modal
      open={active}
      title={id ? t("编辑渠道") : t("新建渠道")}
      busy={busy}
      onClose={onClose}
      onSubmit={() => { if (active) onSubmit(); }}
      submitLabel={t("保存")}
    >
      <div ref={attachHost} />
    </Modal>
  </>;
}
