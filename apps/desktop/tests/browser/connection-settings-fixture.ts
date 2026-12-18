// Real settings UI, with delayed synthetic management responses only.
import { installDemoApi } from "/src/demo/api";

type FixtureSettings = { mode: string; address: string; auth_enabled?: boolean; username?: string; has_password?: boolean };
type PendingSave = { body: FixtureSettings; respond: (ok: boolean) => void };

installDemoApi();
const demoFetch = window.fetch;
const settings: Record<"proxy" | "tab", FixtureSettings> = {
  proxy: { mode: "custom", address: "http://previous-proxy.invalid:7890", auth_enabled: true, username: "fixture", has_password: false },
  tab: { mode: "custom", address: "https://previous-tab.invalid" },
};
const requests = window.connectionSettingsFixture = { proxy: [] as PendingSave[], tab: [] as PendingSave[] };
window.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input, location.href);
  const kind = url.pathname === "/__byok-api__/api/settings/proxy" ? "proxy"
    : url.pathname === "/__byok-api__/api/settings/tab" ? "tab" : null;
  if (!kind) return demoFetch(input, init);
  if (init?.method !== "PUT") return Promise.resolve(Response.json(settings[kind]));
  const body = JSON.parse(String(init.body)) as FixtureSettings;
  return new Promise<Response>((resolve) => requests[kind].push({
    body,
    respond: (ok) => {
      if (ok) {
        settings[kind] = { ...settings[kind], ...body };
        resolve(Response.json(settings[kind]));
      } else {
        resolve(Response.json({ message: "Fixture persistence unavailable" }, { status: 503 }));
      }
    },
  }));
};

localStorage.setItem("cursor-byok.locale", "zh-CN");
void import("/src/index");
