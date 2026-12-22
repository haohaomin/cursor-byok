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

const fixture = {
  latest: "1.2.65" as string | null,
  checks: 0,
  installs: [] as string[],
  deferCheck: false,
  deferInstall: false,
  failCheck: false,
  resolveCheck: null as (() => void) | null,
  resolveInstall: null as (() => void) | null,
};

Object.assign(window, {
  isTauri: true,
  updateRecheckFixture: fixture,
  __TAURI_INTERNALS__: {
    async invoke(command: string, args: { expectedVersion?: string } = {}) {
      switch (command) {
        case "plugin:app|version": return "1.2.64";
        case "plugin:autostart|is_enabled": return false;
        case "check_portable_update": {
          fixture.checks++;
          if (fixture.failCheck) throw new Error("fixture check unavailable");
          const available = fixture.latest ? { version: fixture.latest } : null;
          if (fixture.deferCheck) {
            await new Promise<void>((resolve) => { fixture.resolveCheck = resolve; });
          }
          return available;
        }
        case "install_portable_update": {
          const expected = args.expectedVersion ?? "";
          fixture.installs.push(expected);
          if (fixture.latest !== expected) {
            throw new Error(
              "available update changed from " + expected + " to " + fixture.latest,
            );
          }
          if (fixture.deferInstall) {
            await new Promise<void>((resolve) => { fixture.resolveInstall = resolve; });
          }
          return;
        }
        default: throw new Error("unexpected fixture native command: " + command);
      }
    },
  },
});

createRoot(document.getElementById("root")!).render(
  <>
    <AppLifecycleSettingsCard />
    <MessageProvider />
  </>,
);
