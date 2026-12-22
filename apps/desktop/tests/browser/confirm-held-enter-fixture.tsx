// The real dialog components, with local counters in place of every action.
import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { initializeI18n } from "/src/i18n/store";
import { ConfirmDialog } from "/src/shared/ui/ConfirmDialog";
import { Modal } from "/src/shared/ui/Modal";
import "/src/styles/globals.scss";

const hits = { opens: 0, confirms: 0, cancels: 0, ordinarySubmits: 0, ordinaryCancels: 0 };
const keys: Array<{ key: string; repeat: boolean; trusted: boolean; label: string; prevented: boolean }> = [];
// Record after React's portal handler, not in a capture-phase microtask.
window.addEventListener("keydown", (event) => {
  keys.push({ key: event.key, repeat: event.repeat, trusted: event.isTrusted,
    label: event.target instanceof Element ? event.target.textContent?.trim() ?? "" : "", prevented: event.defaultPrevented });
});

Object.assign(window, { readSyntheticConfirmHold: () => ({
  hits: { ...hits }, keys: keys.map(key => ({ ...key })), focus: (document.activeElement as HTMLElement | null)?.id ?? "",
}) });

function Fixture() {
  const [active, setActive] = useState<"confirm" | "busy" | "override" | "ordinary" | "ordinary-disabled" | null>(null);
  const restore = useRef<HTMLButtonElement>(null);
  const restoreWanted = useRef(false);
  function open(next: Exclude<typeof active, null>) {
    restoreWanted.current = next === "override";
    hits.opens++;
    setActive(next);
  }
  return <main>
    <p>Inert fixture. Buttons only count local interactions.</p>
    <button type="button" id="synthetic-confirm-open" onClick={() => open("confirm")}>Open synthetic confirmation</button>
    <button type="button" id="synthetic-busy-open" onClick={() => open("busy")}>Open synthetic busy confirmation</button>
    <button type="button" id="synthetic-override-open" onClick={() => open("override")}>Open synthetic focus override</button>
    <button type="button" id="synthetic-ordinary-open" onClick={() => open("ordinary")}>Open synthetic ordinary dialog</button>
    <button type="button" id="synthetic-disabled-open" onClick={() => open("ordinary-disabled")}>Open synthetic disabled-submit dialog</button>
    <button type="button" id="synthetic-restore-focus" ref={restore}>Alternate synthetic focus destination</button>
    <ConfirmDialog id="synthetic-confirm-dialog" open={active === "confirm" || active === "busy" || active === "override"}
      title="Synthetic confirmation" confirmLabel="Confirm fixture action" cancelLabel="Cancel fixture action"
      busy={active === "busy"} returnFocus={restoreWanted.current ? () => restore.current : undefined}
      onConfirm={() => { hits.confirms++; setActive(null); }} onCancel={() => { hits.cancels++; setActive(null); }}>
      <p>This confirmation changes no state outside the test counter.</p>
    </ConfirmDialog>
    <Modal id="synthetic-ordinary-dialog" open={active === "ordinary" || active === "ordinary-disabled"}
      title="Synthetic ordinary dialog" initialFocus="submit" submitLabel="Run ordinary fixture action" closeLabel="Leave ordinary fixture"
      submitDisabled={active === "ordinary-disabled"}
      onSubmit={() => { hits.ordinarySubmits++; setActive(null); }}
      onClose={() => { hits.ordinaryCancels++; setActive(null); }}>
      <p>This ordinary action also changes only its test counter.</p>
    </Modal>
  </main>;
}

localStorage.setItem("cursor-byok.locale", "en-US");
initializeI18n();
createRoot(document.getElementById("root")!).render(<Fixture />);
