// Same retained React Activity boundary as the Settings page; no native execution.
import { Activity, useState } from "react";
import { createRoot } from "react-dom/client";
import { AppLifecycleSettingsCard } from "../../src/features/settings/AppLifecycleSettingsCard";
import { initializeI18n } from "../../src/i18n/store";
import { MessageProvider } from "../../src/shared/ui/MessageProvider";
import "../../src/styles/globals.scss";

localStorage.setItem("cursor-byok.locale", "zh-CN");
document.documentElement.dataset.platform = new URLSearchParams(location.search).get("platform") === "macos" ? "macos" : "windows";
initializeI18n();

type Settings = { silent_start: boolean; show_dock_icon: boolean };
const fixture = {
  saved: { silent_start: false, show_dock_icon: true },
  reads: [] as Settings[], writes: [] as Partial<Settings>[],
  nativeVisibility: [] as boolean[],
  holdRead: false,
  releaseRead: null as (() => void) | null,
  releaseWrite: null as ((ok: boolean) => void) | null,
};
Object.assign(window, {
  isTauri: true,
  desktopActivationFixture: fixture,
  __TAURI_INTERNALS__: {
    async invoke(command: string, parameters?: { visible: boolean }) {
      if (command === "plugin:app|version") return "1.2.69";
      if (command === "plugin:autostart|is_enabled") return true;
      if (command === "plugin:app|set_dock_visibility" && typeof parameters?.visible === "boolean") {
        fixture.nativeVisibility.push(parameters.visible);
        return;
      }
      throw Error("Unexpected synthetic native command: " + command);
    },
  },
});
window.fetch = async (input, init) => {
  const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
  if (path !== "/__byok-api__/api/settings/desktop") throw Error("Unexpected management route");
  if (!init?.method || init.method === "GET") {
    const snapshot = { ...fixture.saved };
    fixture.reads.push(snapshot);
    if (fixture.holdRead) await new Promise<void>(resolve => fixture.releaseRead = resolve);
    return Response.json(snapshot);
  }
  if (init.method !== "PATCH") throw Error("Unexpected synthetic settings request");
  const patch = JSON.parse(String(init.body)) as Partial<Settings>;
  if (Object.keys(patch).length !== 1) throw Error("Expected a single desktop preference");
  fixture.writes.push(patch);
  const ok = await new Promise<boolean>(resolve => fixture.releaseWrite = resolve);
  if (!ok) return Response.json({ message: "Fixture desktop preference save failed" }, { status: 503 });
  fixture.saved = { ...fixture.saved, ...patch };
  return Response.json(fixture.saved);
};

function Fixture() {
  const [shown, setShown] = useState(true);
  return <>
    <button type="button" onClick={() => setShown(value => !value)}>{shown ? "Hide fake settings" : "Show fake settings"}</button>
    <Activity mode={shown ? "visible" : "hidden"}><AppLifecycleSettingsCard /></Activity>
    <MessageProvider />
  </>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
