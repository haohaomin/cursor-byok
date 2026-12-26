// Real KeepAlive Activity and Modal, inert controlled draft and busy props;
// no network, no speculative or initiated model operation.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { KeepAlive } from "keepalive-for-react";
import { initializeI18n } from "/src/i18n/store";
import { ChannelBulkDialog } from "/src/features/models/channels/useChannelControls";
import { TooltipProvider } from "/src/shared/ui/Tooltip";
import "/src/styles/globals.scss";

const kind = new URLSearchParams(location.search).get("kind") === "reasoning" ? "reasoning" : "move";
const title = kind === "reasoning" ? "Inert reasoning draft" : "Inert move draft";
const audit = { submits: 0, closes: 0 };
const controls = {
  audit,
  navigate: (_page: string) => {},
  busy: (_value: boolean) => {},
  settleSuccess: () => {},
};
Object.assign(window, { syntheticBulkDialog: controls });

function EditorFixture() {
  const [draft, setDraft] = useState("initial synthetic draft");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(true);
  controls.busy = setBusy;
  controls.settleSuccess = () => { setEditing(false); setBusy(false); };
  if (!editing) return <h1>Inert operation settled</h1>;
  return <ChannelBulkDialog open title={title} busy={busy} submitLabel="Confirm synthetic"
    onClose={() => { audit.closes++; setEditing(false); }}
    onSubmit={() => { audit.submits++; }}>
    <input aria-label="Inert controlled draft" value={draft} disabled={busy} onChange={event => setDraft(event.target.value)} />
  </ChannelBulkDialog>;
}

function Fixture() {
  const [page, setPage] = useState("editor");
  controls.navigate = setPage;
  return <KeepAlive activeCacheKey={page} include={["editor", "other"]} max={2} enableActivity>
    {page === "editor" ? <EditorFixture /> : <h1>Inert destination</h1>}
  </KeepAlive>;
}
localStorage.setItem("cursor-byok.locale", "zh-CN");
initializeI18n();
createRoot(document.getElementById("root")!).render(<TooltipProvider><Fixture /></TooltipProvider>);
