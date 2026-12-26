// Exercise actual KeepAlive Activity and the confirmation component with local
// React props only. No API, credentials, backend, or simulated write.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { KeepAlive } from "keepalive-for-react";
import { initializeI18n } from "/src/i18n/store";
import { CursorDestructiveConfirm } from "/src/features/models/CursorDestructiveConfirm";
import "/src/styles/globals.scss";

const audit = { cancellations: 0, confirmations: 0 };
const controls = {
  audit,
  navigate: (_key: string) => {},
  open: (_busy: boolean) => {},
  settle: (_success: boolean) => {},
};
Object.assign(window, { syntheticCursorConfirmLifecycle: controls });

function ConfirmFixture() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  controls.open = (pending) => { setBusy(pending); setOpen(true); };
  controls.settle = (success) => { if (success) setOpen(false); setBusy(false); };
  return <>
    <button type="button" onClick={() => controls.open(false)}>Open inert confirmation</button>
    <CursorDestructiveConfirm open={open} busy={busy} title="Inert destructive confirmation"
      onCancel={() => { audit.cancellations++; setOpen(false); }}
      onConfirm={() => { audit.confirmations++; }}>
      Inert contents, no operations.
    </CursorDestructiveConfirm>
  </>;
}
function Fixture() {
  const [page, setPage] = useState("cursor");
  controls.navigate = setPage;
  return <KeepAlive activeCacheKey={page} include={["cursor", "other"]} max={2} enableActivity>
    {page === "cursor" ? <ConfirmFixture /> : <h1>Inert destination page</h1>}
  </KeepAlive>;
}
localStorage.setItem("cursor-byok.locale", "zh-CN");
initializeI18n();
createRoot(document.getElementById("root")!).render(<Fixture />);
