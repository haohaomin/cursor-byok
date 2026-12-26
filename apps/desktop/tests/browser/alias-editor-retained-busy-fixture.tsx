// Real retained React editors and local busy props only. No request or mock write.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { KeepAlive } from "keepalive-for-react";
import { initializeI18n } from "/src/i18n/store";
import { AliasEditor } from "/src/features/aliases/AliasEditor";
import { AliasSettingsEditor } from "/src/features/aliases/AliasSettingsEditor";
import { TooltipProvider } from "/src/shared/ui/Tooltip";
import "/src/styles/globals.scss";

const audit = { saves: 0, closes: 0 };
const controls = {
  audit,
  navigate: (_key: string) => {},
  busy: (_busy: boolean) => {},
};
Object.assign(window, { syntheticAliasEditorBusy: controls });
const settingsEditor = new URLSearchParams(location.search).get("kind") === "settings";

function EditorFixture() {
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(true);
  controls.busy = setBusy;
  const onSave = () => { audit.saves++; };
  const onClose = () => { audit.closes++; setEditing(false); };
  if (!editing) return <h1>Inert editor closed</h1>;
  return settingsEditor
    ? <AliasSettingsEditor settings={{ rate_limit_seconds: 60, transient_seconds: 30, authorization_seconds: 600,
      connect_timeout_seconds: 10, first_token_timeout_seconds: 60 }} busy={busy} error={null} onSave={onSave} onClose={onClose} />
    : <AliasEditor initial={{ display_name: "Inert existing group", description: "", enabled: false, sticky: true,
      return_mode: "new_sessions", targets: [] }} options={[]} busy={busy} error={null} onSave={onSave} onClose={onClose} />;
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
