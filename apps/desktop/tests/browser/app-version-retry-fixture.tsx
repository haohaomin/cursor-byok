import { useState } from "react";
import { createRoot } from "react-dom/client";
import { installDemoApi } from "../../src/demo/api";
import { AppLifecycleSettingsCard } from "../../src/features/settings/AppLifecycleSettingsCard";
import { initializeI18n } from "../../src/i18n/store";
import { MessageProvider } from "../../src/shared/ui/MessageProvider";
import "../../src/styles/globals.scss";

installDemoApi();
localStorage.setItem("cursor-byok.locale", "zh-CN");
document.documentElement.dataset.platform = "windows";
initializeI18n();

const mode = new URLSearchParams(location.search).get("mode");
const pending = new Map<number, { resolve: (v: string) => void; reject: (e: Error) => void }>();
const fixture = {
  reads: 0, updateChecks: 0, unexpected: 0, unhandled: [] as string[],
  get pendingIds() { return [...pending.keys()]; },
  finish(id: number, value: string | null) {
    const read = pending.get(id);
    if (!read) throw new Error("missing version request " + id);
    pending.delete(id);
    if (value === null) read.reject(new Error("fixture deferred version failure"));
    else read.resolve(value);
  },
};

window.addEventListener("unhandledrejection", event => {
  fixture.unhandled.push(event.reason instanceof Error ? event.reason.message : String(event.reason));
});
Object.assign(window, {
  isTauri: mode !== "web",
  appVersionRetryFixture: fixture,
  __TAURI_INTERNALS__: {
    async invoke(command: string) {
      switch (command) {
        case "plugin:app|version": {
          const id = ++fixture.reads;
          if (mode === "recover" && id === 1) throw new Error("fixture initial version failure");
          if (mode === "deferred" || mode === "recover" || mode === "available") {
            if (mode === "available") throw new Error("fixture available case version failure");
            return new Promise<string>((resolve, reject) => pending.set(id, { resolve, reject }));
          }
          return "1.2.64";
        }
        case "plugin:autostart|is_enabled":
          return false; // unrelated bridge call deliberately healthy, never written
        case "check_portable_update":
          fixture.updateChecks++;
          return mode === "available" ? { version: "9.8.7" } : null;
        default:
          fixture.unexpected++;
          throw new Error("unexpected fixture native command");
      }
    },
  },
});

function Fixture() {
  const [mounted, mount] = useState(true);
  return <>
    <button type="button" onClick={() => mount(value => !value)}>{mounted ? "Unmount fake card" : "Mount fake card"}</button>
    {mounted && <AppLifecycleSettingsCard />}
    <MessageProvider />
  </>;
}

createRoot(document.getElementById("root")!).render(<Fixture />);
