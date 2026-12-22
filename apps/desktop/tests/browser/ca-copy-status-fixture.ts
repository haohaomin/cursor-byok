import { installDemoApi } from "../../src/demo/api";
import { api, type CursorHarnessStatus } from "../../src/shared/api";
installDemoApi();
const previous = window.fetch;
const mode = new URLSearchParams(location.search).get("mode");
const dummyStatus: CursorHarnessStatus = {
  platform: "macos", ca: "missing", configured_models: 0, enabled_models: 0,
  integration: "disabled", settings_applied: false, proxy_url: null, ca_install_command: null,
};
const fixture = {
  fakeInit: 0, copies: 0, completedCopies: 0, terminals: 0,
  pending: [] as Array<{ finish: (ok: boolean) => void }>, rejections: [] as string[],
};
Object.assign(window, { caCopyHonestyFixture: fixture });
window.addEventListener("unhandledrejection", event => {
  fixture.rejections.push(event.reason instanceof Error ? event.reason.message : String(event.reason));
});
window.fetch = (input, init) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
  if (url.pathname === "/__byok-api__/api/harness/cursor/status") return Promise.resolve(Response.json(dummyStatus));
  if (url.pathname === "/__byok-api__/api/harness/cursor/ca/initialize" && init?.method === "POST") {
    fixture.fakeInit++;
    return Promise.resolve(Response.json({ ...dummyStatus, ca: "untrusted", ca_install_command: "[INERT DISPLAY PLACEHOLDER]" }));
  }
  if (url.pathname.startsWith("/__byok-api__/api/harness/cursor/ca/")) {
    return Promise.resolve(new Response(null, { status: 405 }));
  }
  return previous(input, init);
};
api.openCursorCaInstallTerminal = async () => { fixture.terminals++; throw new Error("terminal disabled in fixture"); };
if (mode !== "web-fail") {
  api.copyCursorText = async () => {
    fixture.copies++;
    await new Promise<void>((resolve, reject) => {
      fixture.pending.push({ finish: ok => ok ? resolve() : reject(new Error("Fixture clipboard rejected")) });
    });
    fixture.completedCopies++;
  };
}
localStorage.setItem("cursor-byok.locale", "zh-CN");
void import("../../src/index");
